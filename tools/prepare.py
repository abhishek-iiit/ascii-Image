# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["pillow", "pillow-heif", "numpy", "scipy", "onnxruntime", "huggingface-hub"]
# ///
"""Turn a photo into the assets the page needs.

    uv run tools/prepare.py photo.heif

Writes to gift/portrait/, then run tools/gift.py to encrypt it for the page:
  colour.webp   the person, background removed, cropped
  maps.png      R = cut-out, G = depth (near = bright), B = hair
  meta.json     crop size, face box, eye positions

Everything runs locally. The original photo and its metadata (GPS etc.) are never copied.
"""
import json, sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import pillow_heif
from huggingface_hub import hf_hub_download
from PIL import Image, ImageOps
from scipy import ndimage as nd

pillow_heif.register_heif_opener()
OUT = Path(__file__).resolve().parent.parent / "gift/portrait"      # private; tools/gift.py encrypts it
OUT.mkdir(parents=True, exist_ok=True)
MEAN, STD = np.array([.485, .456, .406]), np.array([.229, .224, .225])


def run(repo, file, img, size):
    s = ort.InferenceSession(hf_hub_download(repo, file), providers=["CPUExecutionProvider"])
    x = (np.asarray(img.resize(size, Image.LANCZOS), np.float32) / 255 - MEAN) / STD
    return s.run(None, {s.get_inputs()[0].name: x.transpose(2, 0, 1)[None].astype(np.float32)})[0]


def resize(a, size):
    return np.asarray(Image.fromarray(a.astype(np.float32)).resize(size, Image.BICUBIC))


photo = ImageOps.exif_transpose(Image.open(sys.argv[1])).convert("RGB")
photo.thumbnail((2800, 2800), Image.LANCZOS)
W, H = photo.size

print("cut-out…")
m = run("onnx-community/BiRefNet_lite-ONNX", "onnx/model.onnx", photo, (1024, 1024)).squeeze()
if m.min() < 0 or m.max() > 1: m = 1 / (1 + np.exp(-m))
mask = np.clip(resize(m, (W, H)), 0, 1)
labels, n = nd.label(mask > .5)                         # keep only the largest shape
big = labels == 1 + np.argmax(nd.sum(mask > .5, labels, range(1, n + 1)))
mask *= nd.binary_dilation(big, iterations=12)

print("depth…")
dw = 14 * 56; dh = round(dw * H / W / 14) * 14
depth = resize(run("onnx-community/depth-anything-v2-small", "onnx/model.onnx", photo, (dw, dh)).squeeze(), (W, H))

print("face…")
def parse(box):
    x0, y0, x1, y1 = box
    logits = run("Xenova/face-parsing", "onnx/model.onnx", photo.crop(box), (512, 512))[0]
    up = np.stack([resize(c, (x1 - x0, y1 - y0)) for c in logits])
    p = np.exp(up - up.max(0)); p /= p.sum(0)
    full = np.zeros((p.shape[0], H, W), np.float32); full[:, y0:y1, x0:x1] = p
    return full

ys, xs = np.where(big)
def square(cx, cy, r):
    return [int(max(0, cx - r)), int(max(0, cy - r)), int(min(W, cx + r)), int(min(H, cy + r))]
r = max(np.ptp(xs), np.ptp(ys)) / 2
p = parse(square((xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2, r))
# labels: 1 skin 2 nose 3 glasses 4 l_eye 5 r_eye 6/7 brows 8/9 ears 10 mouth 11/12 lips 13 hair
fy, fx = np.where((p[[1, 2, 10, 11, 12]].sum(0) > .5) & big)
cx, cy, fr = np.median(fx), np.median(fy), max(np.ptp(fx), np.ptp(fy))
p = parse(square(cx, cy, fr * 1.15))                    # second look, zoomed on the head
hair = p[13] * mask
light = nd.gaussian_filter(np.asarray(photo.convert("L"), np.float32), 3)
hair *= np.clip((125 - light) / 45, 0, 1)                # hands resting in hair aren't hair
face = (p[[1, 2, 4, 5, 6, 7, 10, 11, 12]].sum(0) > .5) & big
fy, fx = np.where(face)

# frame: head and shoulders, wide enough for both arms
fh = np.ptp(fy)
x0, x1 = max(0, xs.min() - int(.12 * fh)), min(W, xs.max() + int(.12 * fh))
y0, y1 = max(0, ys.min() - int(.18 * fh)), min(H, fy.max() + int(.62 * fh))
cw, ch = x1 - x0, y1 - y0

grey = np.asarray(photo.convert("L"), np.float32)
eyes = []
for i in (4, 5):
    e = p[i] > .4
    if e.sum() < 20: continue
    parts, k = nd.label(e)                              # drop stray specks
    e = parts == 1 + np.argmax(nd.sum(e, parts, range(1, k + 1)))
    ey, ex = np.where(e)
    c = np.array([ex.mean(), ey.mean()])
    cov = np.cov(np.stack([ex, ey]).astype(float)); w, v = np.linalg.eigh(cov)
    ax = v[:, 1] * np.sign(v[0, 1])
    d = np.stack([ex, ey], 1) - c
    dark = np.clip(np.percentile(grey[e], 45) - grey[ey, ex], 0, None)
    iris = (np.stack([ex, ey], 1) * dark[:, None]).sum(0) / dark.sum()
    eyes.append(dict(x=(c[0] - x0) / cw, y=(c[1] - y0) / ch, angle=float(np.arctan2(ax[1], ax[0])),
                     w=float(np.abs(d @ ax).max() / cw), h=float(np.abs(d @ [-ax[1], ax[0]]).max() / cw),
                     ix=(iris[0] - x0) / cw, iy=(iris[1] - y0) / ch))
eyes.sort(key=lambda e: e["x"])

crop = np.s_[y0:y1, x0:x1]
d, a = depth[crop], mask[crop]
lo, hi = np.percentile(d[a > .8], [1, 99.5])
d = np.clip((d - lo) / (hi - lo), 0, 1)
# carry the body's depth outward, so edge characters don't fall back to the wall
idx = nd.distance_transform_edt(a < .85, return_distances=False, return_indices=True)
d = nd.gaussian_filter(d[tuple(idx)], 2)
rgb = np.asarray(photo)[crop]
# push the person's own colours past the outline, so no background tint rims the edge
inside = nd.binary_erosion(a > .95, iterations=5)
dist, idx = nd.distance_transform_edt(~inside, return_indices=True)
rgb = np.where((dist < 60)[..., None], rgb[tuple(idx)], 0).astype(np.uint8)

size = (1600, round(1600 * ch / cw))
Image.fromarray(rgb).resize(size, Image.LANCZOS).save(OUT / "colour.webp", quality=86)
maps = np.stack([a, d, hair[crop]], -1)
Image.fromarray((maps * 255).astype(np.uint8)).resize((800, size[1] // 2), Image.LANCZOS).save(OUT / "maps.png", optimize=True)
meta = dict(aspect=cw / ch, eyes=eyes, face=dict(
    x=(fx.mean() - x0) / cw, y=(fy.mean() - y0) / ch, w=np.ptp(fx) / 2 / cw, h=np.ptp(fy) / 2 / ch))
(OUT / "meta.json").write_text(json.dumps(meta, indent=1, default=float))
print(json.dumps(meta, indent=1, default=float))
