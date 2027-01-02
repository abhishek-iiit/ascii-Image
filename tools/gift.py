# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["pillow", "pillow-heif", "numpy", "scipy", "onnxruntime", "huggingface-hub", "cryptography"]
# ///
"""Build the private gift: photos and words in, encrypted files out.

    uv run tools/gift.py            words only when the photos haven't changed (seconds)

Reads   gift/words.toml, gift/photos/, gift/portrait/      never committed
Writes  assets/gift/*.bin                  encrypted, safe to publish
Prints  the link that opens it. The key is only in the link and in gift/key.txt.

Optional: a secret phrase in gift/phrase.txt adds an "Open your gift" button to the page.
assets/gift/door.bin then holds the key, locked with that phrase. The phrase itself is never stored or printed.
"""
import base64, hashlib, io, json, os, struct, sys, tomllib, unicodedata
from pathlib import Path

import numpy as np
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
GIFT, OUT, CACHE = ROOT / "gift", ROOT / "assets/gift", ROOT / "gift/cache"
OUT.mkdir(parents=True, exist_ok=True); CACHE.mkdir(exist_ok=True)
SITE = "https://abhishek-iiit.github.io/ascii-Image/"

keyfile = GIFT / "key.txt"
if not keyfile.exists():
    keyfile.write_text(base64.urlsafe_b64encode(os.urandom(16)).decode().rstrip("="))
KEY = keyfile.read_text().strip()
box = AESGCM(base64.urlsafe_b64decode(KEY + "=="))
session = None


def depth_of(photo):
    """Near = 1, far = 0."""
    global session
    if session is None:
        import onnxruntime as ort
        from huggingface_hub import hf_hub_download
        session = ort.InferenceSession(hf_hub_download("onnx-community/depth-anything-v2-small", "onnx/model.onnx"), providers=["CPUExecutionProvider"])
    w, h = photo.size; k = 616 / max(w, h)
    size = (round(w * k / 14) * 14, round(h * k / 14) * 14)
    x = (np.asarray(photo.resize(size, Image.LANCZOS), np.float32) / 255 - [.485, .456, .406]) / [.229, .224, .225]
    d = session.run(None, {session.get_inputs()[0].name: x.transpose(2, 0, 1)[None].astype(np.float32)})[0].squeeze()
    lo, hi = np.percentile(d, [1, 99.5]); return np.clip((d - lo) / (hi - lo), 0, 1)


def page(p):
    src = GIFT / "photos" / p["photo"]
    tag = hashlib.sha256(src.read_bytes() + json.dumps(p["crop"]).encode() + b"v1").hexdigest()[:20]
    cached = CACHE / f"{tag}.bin"
    if not cached.exists():
        import pillow_heif; pillow_heif.register_heif_opener()
        print("  preparing", p["photo"])
        photo = ImageOps.exif_transpose(Image.open(src)).convert("RGB").crop(p["crop"])
        photo.thumbnail((1500, 1500), Image.LANCZOS)
        clean = Image.fromarray(np.asarray(photo)); w, h = clean.size          # pixels only, no metadata
        d = (depth_of(clean) * 255).astype(np.uint8)
        maps = Image.merge("RGB", [Image.new("L", d.shape[::-1], 255), Image.fromarray(d), Image.new("L", d.shape[::-1], 0)])
        a, b = io.BytesIO(), io.BytesIO()
        clean.save(a, "WEBP", quality=84); maps.resize((w // 3, h // 3), Image.LANCZOS).save(b, "PNG", optimize=True)
        tint = np.asarray(clean.resize((16, 16)), float).mean((0, 1)) / 255
        head = json.dumps(dict(aspect=w / h, tint=tint.round(3).tolist(), split=len(a.getvalue()))).encode()
        cached.write_bytes(struct.pack("<I", len(head)) + head + a.getvalue() + b.getvalue())
    return cached.read_bytes()


def seal(name, data):
    """AES-GCM; the file name is authenticated so files can't be swapped. Skips files that haven't changed."""
    path = OUT / name
    if path.exists():
        old = path.read_bytes()
        try:
            if box.decrypt(old[:12], old[12:], name.encode()) == data: return
        except Exception: pass
    iv = os.urandom(12); path.write_bytes(iv + box.encrypt(iv, data, name.encode()))


ROUNDS = 1_000_000                                       # makes every guess slow; must match src/story.js


def plain(text):
    """Only letters and digits count, so capitals, punctuation and spacing can't lock her out."""
    text = unicodedata.normalize("NFKC", text).lower()
    return " ".join("".join(c if unicodedata.category(c)[0] in "LMN" else " " for c in text).split())


def door(words):
    path, file = OUT / "door.bin", GIFT / "phrase.txt"
    lines = [l for l in file.read_text().splitlines() if l.strip() and not l.lstrip().startswith("#")] if file.exists() else []
    if not lines:
        path.unlink(missing_ok=True); return False
    phrase = plain(" ".join(lines))
    easy = set(plain(words["to"] + " " + words["from"]).split())
    strong = {w for w in phrase.split() if w not in easy and not w.isdigit()}
    if len(strong) < 4 or sum(map(len, strong)) < 14:
        sys.exit("The phrase in gift/phrase.txt is too easy to guess. Use at least four different words, not counting names and numbers.")
    lock = lambda salt: AESGCM(hashlib.pbkdf2_hmac("sha256", phrase.encode(), salt, ROUNDS, 32))
    if path.exists():
        old = path.read_bytes()
        try:
            if lock(old[:16]).decrypt(old[16:28], old[28:], b"door") == KEY.encode(): return True
        except Exception: pass
    salt, iv = os.urandom(16), os.urandom(12)
    path.write_bytes(salt + iv + lock(salt).encrypt(iv, KEY.encode(), b"door")); return True


words = tomllib.loads((GIFT / "words.toml").read_text())
has_door = door(words)
names = []
for i, p in enumerate(words["pages"]):
    names.append(f"{i:02}.bin"); seal(names[-1], page(p))
words["pages"] = [dict(file=n, **{k: p.get(k, "") for k in ("date", "text", "weather")}, face=p["face"]) for n, p in zip(names, words["pages"])]
art = GIFT / "portrait"
photo, maps = (art / "colour.webp").read_bytes(), (art / "maps.png").read_bytes()
head = json.dumps(dict(split=len(photo), meta=json.loads((art / "meta.json").read_text()))).encode()
seal("portrait.bin", struct.pack("<I", len(head)) + head + photo + maps)
seal("book.bin", json.dumps(words, ensure_ascii=False).encode())
for old in OUT.glob("*.bin"):
    if old.name not in names + ["book.bin", "door.bin", "portrait.bin"]: old.unlink()
print(f"{len(names)} pages, {sum(f.stat().st_size for f in OUT.glob('*.bin')) / 1e6:.1f} MB, encrypted\n\nThe gift:    {SITE}#for={KEY}\nTry it here: http://localhost:8000/#for={KEY}")
print("Button:      " + ("on, opens with the phrase in gift/phrase.txt" if has_door else "off, gift/phrase.txt is empty"))
