import { SCREEN_VS, CELL_FS, GLYPH_VS, GLYPH_FS, BLUR_FS, FINISH_FS } from './shaders.js';

const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
const CELL_RATIO = 0.6;           // width / height of a character
const RELIEF = 0.42;              // how deep the sculpture is
const GW = 48, GH = 80;           // one glyph in the atlas, px
const FOV = 0.5;
const DUST = 900, SPARKS = 256;
export const SHAPE = { heart: 0, flower: 1, star: 2 };
export const LOOKS = ['colour', 'candle', 'ink', 'depth', 'rose'];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (from, to, rate, dt) => from + (to - from) * (1 - Math.exp(-rate * dt));

/** Without the key there is no portrait here at all: just warm colours for the characters to carry. */
function placeholder() {
  const paint = (stops) => {
    const c = document.createElement('canvas'); c.width = 128; c.height = 96; const g = c.getContext('2d'), f = g.createLinearGradient(0, 0, 128, 96);
    stops.forEach((s, i) => f.addColorStop(i / (stops.length - 1), s)); g.fillStyle = f; g.fillRect(0, 0, 128, 96); return c;
  };
  return { photo: paint(['#3f9aa0', '#e0526a', '#f0c48a']), maps: paint(['#ff8000', '#ff8000']), meta: { aspect: 4 / 3, eyes: [], face: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 } } };
}

export async function createPortrait(canvas, { still = false, source = null } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 is not available');
  const { photo: photo0, maps: maps0, meta: meta0 } = source || placeholder();
  await document.fonts.load('700 40px "JetBrains Mono"');

  // ---- GL helpers ----
  const program = (vs, fs) => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const at = {}; return { p, u: n => (n in at ? at[n] : (at[n] = gl.getUniformLocation(p, n))) };
  };
  const texture = (filter, min = filter) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const target = (w, h, count, filter) => {
    const fb = gl.createFramebuffer(), tex = []; gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    for (let i = 0; i < count; i++) {
      tex.push(texture(filter)); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex[i], 0);
    }
    gl.drawBuffers(tex.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    return { fb, tex, w, h, free() { tex.forEach(t => gl.deleteTexture(t)); gl.deleteFramebuffer(fb); } };
  };
  const bind = (prog, name, unit, tex) => {
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(prog.u(name), unit);
  };
  const picture = img => {
    const t = texture(gl.LINEAR, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D); return t;
  };

  const P = {
    cell: program(SCREEN_VS, CELL_FS), glyph: program(GLYPH_VS, GLYPH_FS),
    blur: program(SCREEN_VS, BLUR_FS), finish: program(SCREEN_VS, FINISH_FS),
  };
  gl.bindVertexArray(gl.createVertexArray());

  const sparkTex = texture(gl.NEAREST), sparkData = new Float32Array(SPARKS * 8);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, SPARKS, 2, 0, gl.RGBA, gl.FLOAT, sparkData);

  // the maps again, readable from here: where the person is, how near, what is hair
  const pixelsOf = maps => {
    const c = document.createElement('canvas'); c.width = maps.width; c.height = maps.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(maps, 0, 0);
    return g.getImageData(0, 0, c.width, c.height).data;
  };
  const mapAt = (u, v) => {
    if (u < 0 || v < 0 || u >= 1 || v >= 1) return { person: 0, depth: 0, hair: 0 };
    const i = (Math.floor(v * maps.height) * maps.width + Math.floor(u * maps.width)) * 4;
    return { person: mapPixels[i] / 255, depth: mapPixels[i + 1] / 255, hair: mapPixels[i + 2] / 255 };
  };
  // nose and cheeks, worked out from the eyes so they follow the tilt of the head
  const spotsOf = (meta, aspect) => {
    const [a, b] = meta.eyes.map(e => [e.x, e.y / aspect]), d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const r = [(b[0] - a[0]) / d, (b[1] - a[1]) / d], down = [-r[1], r[0]];
    const from = (p, x, y) => [p[0] + (r[0] * x + down[0] * y) * d, p[1] + (r[1] * x + down[1] * y) * d];
    return { d, nose: from([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 0, 0.6), cheeks: [from(a, -0.08, 0.66), from(b, 0.16, 0.66)] };
  };

  // ---- scenes: her portrait, and any pages of a book ----
  let S, meta, aspect, photoTex, mapsTex, maps, mapPixels, spots, cells;
  const makeScene = (photo, maps, meta, extra = {}) => ({ meta, aspect: meta.aspect, photoTex: picture(photo), mapsTex: picture(maps),
    maps: { width: maps.width, height: maps.height }, mapPixels: pixelsOf(maps), spots: meta.eyes.length > 1 ? spotsOf(meta, meta.aspect) : null,
    cells: null, page: false, real: 0, realTo: 0, weather: 0, tint: [0, 0, 0], ...extra });
  const use = s => { S = s; ({ meta, aspect, photoTex, mapsTex, maps, mapPixels, spots, cells } = s); };
  const home = makeScene(photo0, maps0, meta0); use(home);

  // ---- glyphs ----
  // three drawn shapes sit after the letters in the atlas; they are never used to draw the portrait
  function drawShape(g, kind, x, y) {
    g.save(); g.translate(x, y); g.beginPath();
    if (kind === 0) { g.moveTo(0, 21); g.bezierCurveTo(-34, -2, -20, -25, 0, -10); g.bezierCurveTo(20, -25, 34, -2, 0, 21); g.fill(); }
    else if (kind === 1) {
      for (let i = 0; i < 5; i++) { const a = i * Math.PI * 0.4 - Math.PI / 2; g.moveTo(0, 0); g.ellipse(Math.cos(a) * 12, Math.sin(a) * 12, 9.5, 7, a, 0, 7); }
      g.fill(); g.globalCompositeOperation = 'destination-out'; g.beginPath(); g.arc(0, 0, 4, 0, 7); g.fill();
    } else { for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, r = i % 2 ? 5 : 22; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); } g.fill(); }
    g.restore();
  }
  let glyphs = null;
  function buildGlyphs(chars, sequence) {
    const ax = 16, ay = Math.ceil((chars.length + 3) / ax);
    const c = document.createElement('canvas'); c.width = ax * GW; c.height = ay * GH;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#fff';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `700 ${GH * 0.86}px "JetBrains Mono", "Noto Sans", sans-serif`;
    chars.forEach((ch, i) => {
      g.save(); g.beginPath(); g.rect((i % ax) * GW, Math.floor(i / ax) * GH, GW, GH); g.clip();
      g.fillText(ch, (i % ax + 0.5) * GW, (Math.floor(i / ax) + 0.54) * GH, GW * 1.02); g.restore();
    });
    for (let k = 0; k < 3; k++) { const i = chars.length + k; drawShape(g, k, (i % ax + 0.5) * GW, (Math.floor(i / ax) + 0.5) * GH); }
    // how much ink each glyph puts in each sixth of its cell
    const px = g.getImageData(0, 0, c.width, c.height).data, ink = [];
    chars.forEach((_, i) => {
      const s = new Array(6).fill(0), ox = (i % ax) * GW, oy = Math.floor(i / ax) * GH;
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++)
        s[Math.min(2, Math.floor(y * 3 / GH)) * 2 + (x * 2 >= GW ? 1 : 0)] += px[((oy + y) * c.width + ox + x) * 4];
      ink.push(s);
    });
    const max = Math.max(1, ...ink.flat()), data = new Float32Array(chars.length * 8);
    ink.forEach((s, i) => s.forEach((v, k) => { data[(k < 4 ? i : chars.length + i) * 4 + k % 4] = v / max; }));
    if (glyphs) [glyphs.atlas, glyphs.shapes, glyphs.words].forEach(t => gl.deleteTexture(t));
    const atlas = picture(c), shapes = texture(gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, chars.length, 2, 0, gl.RGBA, gl.FLOAT, data);
    const words = texture(gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, sequence.length || 1, 1, 0, gl.RED, gl.FLOAT, new Float32Array(sequence.length ? sequence : [0]));
    glyphs = { chars, atlas, shapes, words, ax, ay, wordLen: sequence.length };
  }

  // ---- state ----
  let W = 0, H = 0, dpr = 1, scale = 1, scene, glowA, glowB;
  let density = 1, look = 0, wave = 9, time = 0, intro = still ? 99 : 0, view, slow = 0;
  const cam = { yaw: 0, pitch: 0, dragYaw: 0, dragPitch: 0, zoom: 1, zoomTo: 1 };
  const pointer = { x: 0.5, y: 0.4, active: false, last: -99 };
  const lamp = { x: 0.3, y: 0.2, z: 0.36, power: 2.2 }, gaze = { x: 0, y: 0 };
  const blink = { at: 6, value: 0 }, ripples = Array.from({ length: 4 }, () => [0, 0, -99]);
  let ripple = 0, dragging = false, sparks = [], held = false;
  let leaving = null, turn = 0, direction = 1, turned = null;
  const air = { page: 0, tint: [0, 0, 0], aside: 0, asideTo: 0 };
  const fx = { heart: 0, heartTo: 0, blush: 0, blushTo: 0, dark: 0, darkTo: 0, winkAt: -9 };

  // World units: the portrait is 1 tall and `aspect` wide, centred on the origin.
  function frame() {
    if (S.page) {                                                // right half of the book, or the top of a phone
      const ar = W / H, wide = ar > 1, [x0, y0, x1, y1] = wide ? [0.45, 0.07, 0.96, 0.91] : [0.05, 0.08, 0.95, 0.63];
      const h = Math.max(1 / (y1 - y0), aspect / ((x1 - x0) * ar));
      return { h, x: -((wide ? x0 + aspect / (h * ar) / 2 : (x0 + x1) / 2) - 0.5) * h * ar, y: ((y0 + y1) / 2 - 0.5) * h };
    }
    const ar = W / H, h = Math.max(1.03, 0.86 / ar);
    const narrow = clamp((aspect - h * ar) / (aspect * 0.5), 0, 1);
    const side = ar > 1 ? air.aside * 0.15 * h * ar : 0, up = ar > 1 ? 0 : air.aside * 0.2 * h;
    return { h, x: (meta.face.x - 0.5) * aspect * narrow + side, y: (h > 1.03 ? -0.12 * (h - 1) : (h - 1) / 2) - up };
  }
  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2) * scale;
    W = Math.max(2, Math.round(canvas.clientWidth * dpr)); H = Math.max(2, Math.round(canvas.clientHeight * dpr));
    canvas.width = W; canvas.height = H;
    [scene, glowA, glowB].forEach(t => t?.free());
    scene = target(W, H, 1, gl.LINEAR);
    const gw = Math.max(1, W >> 3), gh = Math.max(1, H >> 3);
    glowA = target(gw, gh, 1, gl.LINEAR); glowB = target(gw, gh, 1, gl.LINEAR);
    regrid();
  }
  function regrid() {
    const css = canvas.clientHeight / frame().h, size = canvas.clientWidth < 700 ? 4.4 : 5.6;
    const rows = Math.round(clamp(css / size * density * (glyphs?.wordLen ? 0.68 : 1), 40, 260)), cols = Math.round(rows * aspect / CELL_RATIO);
    if (cells && cells.w === cols && cells.h === rows) return;
    cells?.free(); cells = S.cells = target(cols, rows, 2, gl.NEAREST);
  }

  function matrix() {
    const f = frame(), z = cam.zoom, close = clamp((z - 1) / 1.2, 0, 1);
    const tx = f.x + ((meta.face.x - 0.5) * aspect - f.x) * close, ty = f.y + (0.5 - meta.face.y - f.y) * close;
    const d = f.h / z / 2 / Math.tan(FOV / 2), yaw = cam.yaw + cam.dragYaw, pitch = cam.pitch + cam.dragPitch;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const R = [[cy, 0, sy], [sp * sy, cp, -sp * cy], [-cp * sy, sp, cp * cy]];
    const t = R.map((r, i) => -(r[0] * tx + r[1] * ty) - (i === 2 ? d : 0));
    const k = 1 / Math.tan(FOV / 2), n = 0.05, fr = 20, a = (fr + n) / (n - fr), b = 2 * fr * n / (n - fr);
    const m = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      const v = c < 3 ? R.map(r => r[c]) : t;
      m[c * 4] = v[0] * k * H / W; m[c * 4 + 1] = v[1] * k; m[c * 4 + 2] = v[2] * a + (c === 3 ? b : 0); m[c * 4 + 3] = -v[2];
    }
    return { m, tx, ty, h: f.h / z };
  }
  // screen fraction -> portrait plane
  const toWorld = (sx, sy) => { const v = view || matrix(); return [v.tx + (sx - 0.5) * v.h * W / H, v.ty + (0.5 - sy) * v.h]; };

  // a point on the portrait -> screen fraction
  const project = p => {
    const m = (view || matrix()).m, at = r => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r], w = at(3);
    return [0.5 + at(0) / w / 2, 0.5 - at(1) / w / 2];
  };
  const surface = (u, v, lift = 0) => [(u - 0.5) * aspect, 0.5 - v, (mapAt(u, v).depth - 0.5) * RELIEF + lift];
  const pixels = (a, x, y) => Math.hypot((a[0] - x) * canvas.clientWidth, (a[1] - y) * canvas.clientHeight);

  function burst(p, { count = 18, shape = 0, speed = 0.5, size = 0.03, fall = 0.25, life = 1.8 } = {}) {
    if (still) return;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * 6.283, v = speed * (0.35 + Math.random() * 0.65);
      sparks.push({ p: [...p], v: [Math.cos(a) * v, Math.sin(a) * v + speed * 0.35, Math.random() * speed * 0.5], fall, shape: Array.isArray(shape) ? shape[i % shape.length] : shape,
        size: size * (0.6 + Math.random() * 0.8), alpha: 0, spin: (Math.random() - 0.5) * 0.9, turn: (Math.random() - 0.5) * 2.5, hue: Math.random() * 0.7, age: 0, life: life * (0.7 + Math.random() * 0.6) });
    }
  }

  // ---- hide and seek: hearts that only show up in lamplight ----
  const HIDE_REACH = 0.15;
  function hidingPlace(taken) {
    let best = null, score = -1;
    for (let i = 0; i < 260; i++) {
      const u = 0.04 + Math.random() * 0.92, v = 0.1 + Math.random() * 0.72, p = surface(u, v, 0.035);
      if (mapAt(u, v).person < 0.95) continue;
      const [x, y] = project(p); if (x < 0.07 || x > 0.93 || y < 0.14 || y > 0.76) continue;
      const room = Math.min(1, ...taken.map(t => Math.hypot(t[0] - p[0], t[1] - p[1])));
      if (room > score) { score = room; best = p; }
      if (room > 0.24 && i > 40) break;
    }
    return best || surface(meta.face.x, meta.face.y, 0.035);
  }
  function seek(s, dt) {
    if (s.flee) {
      s.flee = Math.min(1, s.flee + dt * 1.5); const k = s.flee * s.flee * (3 - 2 * s.flee);
      s.p = s.from.map((a, i) => a + (s.to[i] - a) * k); s.p[2] += Math.sin(k * Math.PI) * 0.12; s.alpha = Math.max(s.alpha, 0.6);
      if (s.flee === 1) s.flee = 0;
      return;
    }
    const [x, y] = project(s.p), reach = Math.max(80, canvas.clientHeight * HIDE_REACH);
    const near = clamp(1.25 - pixels([x, y], pointer.x, pointer.y) / reach, 0, 1);
    const whisper = s.hint ? 0.32 + 0.3 * Math.sin(s.age * 5) : 0;
    s.alpha = ease(s.alpha, Math.max(near, whisper), 9, dt); s.spin = Math.sin(s.age * 2.2) * 0.16;
    s.size = 0.05 + 0.006 * Math.sin(s.age * 6);
    s.lit = near > 0.35 ? s.lit + dt : 0;
    if (s.shy && !still && s.lit > 0.35) {                       // a shy one runs away, once
      s.shy = false; s.from = [...s.p]; s.to = hidingPlace(sparks.filter(o => o.held && o !== s).map(o => o.p).concat([s.p])); s.flee = 0.001;
      burst(s.p, { count: 6, shape: 2, speed: 0.25, size: 0.02, life: 1 });
    }
  }

  function update(dt) {
    if (!still) { time += dt; intro = held ? Math.min(intro + dt, 0.5) : intro + dt; }
    if (leaving && (turn += dt / 1.5) >= 1) { leaving.real = leaving.realTo; leaving = null; turned?.(); turned = null; }
    for (const s of [S, leaving]) if (s) s.real = still ? s.realTo : clamp(s.real + Math.sign(s.realTo - s.real) * dt / 1.5, Math.min(s.real, s.realTo), Math.max(s.real, s.realTo));
    air.page = ease(air.page, S.page ? 1 : 0, still ? 1e3 : 3, dt); air.aside = ease(air.aside, air.asideTo, still ? 1e3 : 2.5, dt);
    air.tint = air.tint.map((v, i) => ease(v, S.tint[i], 3, dt));
    if (wave < 1.6) wave += dt * 1.1;
    const idle = fx.darkTo > 0 ? false : !pointer.active || time - pointer.last > 6;
    const px = idle ? 0.5 + 0.27 * Math.sin(time * 0.43) : pointer.x;
    const py = idle ? 0.36 + 0.2 * Math.sin(time * 0.61 + 1) : pointer.y;
    const move = still ? 0 : 1;
    if (!idle || !still) {
      const [wx, wy] = toWorld(px, py);
      lamp.x = ease(lamp.x, wx / aspect + 0.5, 6, dt); lamp.y = ease(lamp.y, 0.5 - wy, 6, dt);
      const ex = wx / aspect + 0.5 - meta.face.x, ey = 0.5 - wy - meta.face.y;
      gaze.x = ease(gaze.x, clamp(ex * 2.2, -1, 1), 5, dt); gaze.y = ease(gaze.y, clamp(ey * 1.8, -0.8, 0.8), 5, dt);
    }
    cam.yaw = ease(cam.yaw, (px - 0.5) * 0.34 * move, 2.5, dt); cam.pitch = ease(cam.pitch, (py - 0.45) * 0.2 * move, 2.5, dt);
    if (!dragging) { cam.dragYaw = ease(cam.dragYaw, 0, 1.4, dt); cam.dragPitch = ease(cam.dragPitch, 0, 1.4, dt); }
    const opening = intro < 5 && home.spots ? 1 + 0.7 * Math.pow(1 - clamp(intro / 5, 0, 1), 3) : 1;
    cam.zoom = ease(cam.zoom, cam.zoomTo * opening, intro < 0.1 ? 1e3 : 5, dt);
    const step = still ? 1e3 : 1;
    fx.heart = still ? (home.spots ? 0 : fx.heartTo) : clamp(fx.heart + Math.sign(fx.heartTo - fx.heart) * dt * 0.75, Math.min(fx.heart, fx.heartTo), Math.max(fx.heart, fx.heartTo));
    fx.blush = ease(fx.blush, fx.blushTo, (fx.blushTo ? 5 : 0.8) * step, dt); if (fx.blush > 0.97) fx.blushTo = 0;
    fx.dark = ease(fx.dark, fx.darkTo, 1.8 * step, dt);
    for (const s of sparks) {
      s.age += dt; if (s.held) { seek(s, dt); continue; }
      s.v[1] -= s.fall * dt; for (let i = 0; i < 3; i++) { s.v[i] *= Math.exp(-1.1 * dt); s.p[i] += s.v[i] * dt; }
      s.spin += s.turn * dt; s.alpha = Math.min(1, s.age * 8) * clamp((s.life - s.age) / (s.life * 0.45), 0, 1);
    }
    sparks = sparks.filter(s => s.held || s.age < s.life);
    if (!still) {
      const t = time - blink.at;
      blink.value = t < 0 ? 0 : t < 0.09 ? t / 0.09 : t < 0.13 ? 1 : t < 0.3 ? 1 - (t - 0.13) / 0.17 : 0;
      if (t > 0.3) blink.at = time + (Math.random() < 0.18 ? 0.12 : 2.2 + Math.random() * 3.8);
    }
  }

  function draw() {
    // while a page turns, the sheet being turned lies on top of the other one
    const now = S, stack = !leaving ? [[S, 0]] : direction > 0 ? [[S, 0], [leaving, turn]] : [[leaving, 0], [S, 1 - turn]];
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    stack.forEach(([s, t], i) => { use(s); regrid(); drawScene(Math.max(t, 0), i === stack.length - 1); });
    use(now); view = matrix(); finish();
  }
  const tri = () => gl.drawArrays(gl.TRIANGLES, 0, 3);
  const pass = (prog, to) => { gl.useProgram(prog.p); gl.bindFramebuffer(gl.FRAMEBUFFER, to?.fb ?? null); gl.viewport(0, 0, to?.w ?? W, to?.h ?? H); };

  function drawScene(bend, last) {
    view = matrix(); const style = S.page ? 0 : look, words = S.page ? 0 : glyphs.wordLen;
    gl.disable(gl.BLEND);

    let q = P.cell; pass(q, cells);
    bind(q, 'uPhoto', 0, photoTex); bind(q, 'uMaps', 1, mapsTex); bind(q, 'uShapes', 2, glyphs.shapes); bind(q, 'uWords', 3, glyphs.words);
    gl.uniform2f(q.u('uGrid'), cells.w, cells.h); gl.uniform1i(q.u('uLook'), style);
    for (const [n, v] of Object.entries({ uAspect: aspect, uTime: time, uBlush: spots ? fx.blush : 0, uDark: S.page ? 0 : fx.dark, uPage: +S.page, uCheekSize: spots ? spots.d * 0.3 : 1, uLampPower: lamp.power, uEyeCount: meta.eyes.length,
      uGlyphs: glyphs.chars.length, uWordLen: words, uWave: wave, uMotion: still ? 0 : 1 })) gl.uniform1f(q.u(n), v);
    gl.uniform3f(q.u('uLamp'), lamp.x, lamp.y, lamp.z); gl.uniform2f(q.u('uGaze'), gaze.x, gaze.y);
    const w = time - fx.winkAt, wink = w < 0 || w > 0.75 ? 0 : Math.min(1, w / 0.1, (0.75 - w) / 0.2);
    gl.uniform2f(q.u('uLids'), blink.value, Math.max(blink.value, wink)); gl.uniform4fv(q.u('uCheeks'), spots ? spots.cheeks.flat() : [0, 0, 0, 0]);
    if (meta.eyes.length) gl.uniform4fv(q.u('uEyeA'), meta.eyes.flatMap(e => [e.x, e.y / aspect, e.w, e.h]));
    if (meta.eyes.length) gl.uniform4fv(q.u('uEyeB'), meta.eyes.flatMap(e => [Math.cos(e.angle), Math.sin(e.angle), e.ix, e.iy]));
    tri();

    q = P.glyph; pass(q, scene);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    bind(q, 'uInk', 0, cells.tex[0]); bind(q, 'uShape', 1, cells.tex[1]); bind(q, 'uAtlasTex', 2, glyphs.atlas);
    gl.uniformMatrix4fv(q.u('uView'), false, view.m); gl.uniform2f(q.u('uGrid'), cells.w, cells.h); gl.uniform2f(q.u('uAtlas'), glyphs.ax, glyphs.ay);
    for (const [n, v] of Object.entries({ uAspect: aspect, uTime: time, uIntro: intro, uGlyphs: glyphs.chars.length, uMotion: still ? 0 : 1, uRelief: RELIEF, uDust: DUST, uHeart: fx.heart, uPage: +S.page, uTurn: bend, uReal: S.real })) gl.uniform1f(q.u(n), v);
    bind(q, 'uPhoto', 4, photoTex); gl.uniform1i(q.u('uWeather'), S.weather); gl.uniform2f(q.u('uLampAt'), lamp.x * aspect, lamp.y);
    gl.uniform1i(q.u('uLook'), style); gl.uniform3fv(q.u('uRipple'), ripples.flat()); gl.uniform2f(q.u('uFace'), meta.face.x, meta.face.y);
    gl.uniform2f(q.u('uCentre'), view.tx, view.ty + view.h * 0.05);
    sparkData.fill(0);
    sparks.slice(-SPARKS).forEach((s, i) => { sparkData.set([...s.p, s.size], i * 4); sparkData.set([s.shape, s.alpha, s.spin, s.hue], (SPARKS + i) * 4); });
    bind(q, 'uSparks', 3, sparkTex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SPARKS, 2, gl.RGBA, gl.FLOAT, sparkData);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cells.w * cells.h + (last ? DUST + SPARKS : 0));
    gl.disable(gl.BLEND);
  }

  function finish() {
    let q;

    q = P.blur; let src = scene.tex[0];
    for (const [to, x, y] of [[glowA, 1, 0], [glowB, 0, 1], [glowA, 2.5, 0], [glowB, 0, 2.5]]) {
      pass(q, to); bind(q, 'uTex', 0, src); gl.uniform2f(q.u('uStep'), x / to.w, y / to.h); tri(); src = to.tex[0];
    }
    q = P.finish; pass(q, null); bind(q, 'uTex', 0, scene.tex[0]); bind(q, 'uGlow', 1, src);
    gl.uniform1f(q.u('uTime'), still ? 0 : time); gl.uniform1i(q.u('uLook'), look);
    gl.uniform1f(q.u('uPage'), air.page); gl.uniform3fv(q.u('uTint'), air.tint);
    gl.uniform2f(q.u('uLampScreen'), ((lamp.x - 0.5) * aspect - view.tx) / (view.h * W / H) + 0.5, (0.5 - lamp.y - view.ty) / view.h + 0.5);
    tri();
  }

  let previous = 0, raf = 0;
  function loop(now) {
    raf = requestAnimationFrame(loop);
    const gap = previous ? now - previous : 16; previous = now;
    update(Math.min(gap / 1000, 0.05)); draw();
    // on slow machines, render fewer pixels rather than drop frames
    slow = gap > 30 && gap < 250 ? slow + 1 : Math.max(0, slow - 0.5);
    if (slow > 45 && scale > 0.5) { scale *= 0.75; slow = 0; resize(); }
  }

  buildGlyphs(ASCII, []); resize();
  new ResizeObserver(resize).observe(canvas);
  canvas.addEventListener('webglcontextlost', () => cancelAnimationFrame(raf));
  canvas.addEventListener('webglcontextrestored', () => location.reload());
  raf = requestAnimationFrame(loop);

  return {
    canvas,
    point(x, y) { Object.assign(pointer, { x, y, active: true, last: time }); },
    leave() { pointer.active = false; },
    touch(x, y) { if (still) return; const [wx, wy] = toWorld(x, y); ripples[ripple++ % 4] = [wx, wy, time]; },
    drag(dx, dy) { dragging = true; cam.dragYaw = clamp(cam.dragYaw + dx * 2.2, -0.85, 0.85); cam.dragPitch = clamp(cam.dragPitch + dy * 1.5, -0.45, 0.45); },
    release() { dragging = false; },
    zoom(factor) { cam.zoomTo = clamp(cam.zoomTo * factor, 1, 4); },
    setDensity(v) { density = v; regrid(); },
    setLook(name) { look = Math.max(0, LOOKS.indexOf(name)); wave = 0; },
    /** Touch the portrait and find out what was touched: 'nose', 'cheek', 'hair' or null. */
    react(x, y) {
      if (!spots) return null;
      const reach = Math.max(20, (spots?.d ?? 0) * aspect * canvas.clientHeight / view.h * 0.3);
      const near = s => pixels(project(surface(s[0], s[1] * aspect)), x, y) < reach;
      const [wx, wy] = toWorld(x, y), here = [wx, wy, 0.2];
      if (near(spots.nose)) { fx.winkAt = time; burst(surface(spots.nose[0], spots.nose[1] * aspect, 0.05), { count: 14, speed: 0.42 }); return 'nose'; }
      if (spots.cheeks.some(near)) { fx.blushTo = 1; burst(here, { count: 7, speed: 0.25, size: 0.022 }); return 'cheek'; }
      if (mapAt(wx / aspect + 0.5, 0.5 - wy).hair > 0.4) { burst(here, { count: 12, shape: [1, 1, 2], speed: 0.3, size: 0.034, fall: 0.12, life: 3 }); return 'hair'; }
      return null;
    },
    /** Make a page from a photo and its depth map (both blobs). */
    async addPage(photo, depth, { aspect, tint, face, weather }) {
      const grey = (tint[0] + tint[1] + tint[2]) / 3; tint = tint.map(v => clamp(grey * 0.75 + (v - grey) * 3.2, 0.02, 1));   // the photo's mood, a little stronger
      const [a, b] = await Promise.all([createImageBitmap(photo), createImageBitmap(depth)]);
      return makeScene(a, b, { aspect, eyes: [], face: { x: face[0], y: face[1], w: 0.1, h: 0.1 } },
        { page: true, tint, weather: ['', 'snow', 'rain', 'petals', 'hearts', 'sparkles', 'flags'].indexOf(weather || '') });
    },
    /** Turn to a page, or back to the portrait with no page. Resolves once it lies flat. */
    show(page, way = 1) {
      const next = page || home; if (next === S) return Promise.resolve();
      turned?.(); leaving = S; direction = way; turn = still ? 1 : 0; use(next); regrid(); cam.zoomTo = 1; view = matrix();
      return new Promise(done => { turned = done; });
    },
    /** Bring the page to life as the real photo, or send it back to characters. */
    develop(on = !S.realTo) { S.realTo = on ? 1 : 0; return on; },
    get onPage() { return S.page; },
    /** Hold the opening as a drifting cloud of characters until released. */
    hold(on) { held = on; if (on) intro = still ? 99 : 0; else blink.at = time + 5; },
    aside(on) { air.asideTo = on ? 1 : 0; },
    /** The current frame, and where her face is in it. */
    shot() { draw(); return { canvas, face: project(surface(meta.face.x, meta.face.y)) }; },
    /** Turn the lights down (0 dark, 1 normal). */
    lights(level) { fx.darkTo = 1 - level; },
    hide(count, shy) {
      sparks = sparks.filter(s => !s.held); const taken = [];
      for (let i = 0; i < count; i++) {
        const p = hidingPlace(taken); taken.push(p);
        sparks.push({ held: true, p, v: [0, 0, 0], shape: 0, size: 0.05, alpha: 0, spin: 0, hue: 0.05, age: Math.random() * 9, lit: 0, shy: i < shy, hint: false, flee: 0 });
      }
    },
    /** Whisper where one of the hidden hearts is. */
    hint(on) { sparks.filter(s => s.held).forEach((s, i) => { s.hint = on && i === 0; }); },
    /** Try to pick up a heart here. */
    pick(x, y) {
      const reach = matchMedia('(hover: none)').matches ? 62 : 44;
      const [d, s] = sparks.filter(s => s.held && s.alpha > 0.2).map(s => [pixels(project(s.p), x, y), s]).sort((a, b) => a[0] - b[0])[0] || [];
      if (!s || d > reach) return false;
      sparks.splice(sparks.indexOf(s), 1); burst(s.p, { count: 24, shape: [0, 0, 2], speed: 0.6 }); return true;
    },
    clearHidden() { sparks = sparks.filter(s => !s.held); },
    hidden: () => sparks.filter(s => s.held).map(s => project(s.p)),
    settle() { cam.zoomTo = 1; },
    /** Gather every character into a heart, or let them go home. */
    heart(on) { fx.heartTo = on ? 1 : 0; },
    celebrate() { for (let i = 0; i < 5; i++) setTimeout(() => burst([view.tx + (Math.random() - 0.5) * 0.9 * view.h * W / H, view.ty + (Math.random() - 0.2) * 0.6 * view.h, 0.2], { count: 26, shape: [0, 0, 1, 2], speed: 0.8, size: 0.036, life: 2.6 }), i * 260); },
    replay() { if (!still) { intro = 0; blink.at = time + 5; } },
    setWords(text) {
      const clean = text.replace(/\s+/g, ' ').trim();
      if (!clean) buildGlyphs(ASCII, []);
      else {
        const parts = [...new Intl.Segmenter().segment(clean + ' ')].map(s => s.segment).slice(0, 400);
        const set = [...new Set(parts)].slice(0, 240);
        buildGlyphs(set, parts.map(c => Math.max(0, set.indexOf(c))));
      }
      regrid(); wave = 0;
    },
    /** The current frame as real, pasteable text. */
    text() {
      const { w, h } = cells, ink = new Uint8Array(w * h * 4), shape = new Uint8Array(w * h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, cells.fb);
      gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, ink);
      gl.readBuffer(gl.COLOR_ATTACHMENT1); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, shape);
      const lines = [];
      for (let y = 0; y < h; y++) {
        let s = '';
        for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; s += shape[i] < 40 ? ' ' : glyphs.chars[ink[i + 3]] ?? ' '; }
        lines.push(s.trimEnd());
      }
      return lines.join('\n').replace(/^\n+|\n+$/g, '');
    },
    snapshot() { draw(); return new Promise(done => canvas.toBlob(done, 'image/png')); },
    stats: () => ({ characters: cells.w * cells.h, grid: [cells.w, cells.h], scale, error: gl.getError() }),
  };
}
