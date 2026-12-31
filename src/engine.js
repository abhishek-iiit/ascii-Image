import { SCREEN_VS, CELL_FS, GLYPH_VS, GLYPH_FS, BLUR_FS, FINISH_FS } from './shaders.js';

const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
const CELL_RATIO = 0.6;           // width / height of a character
const GW = 48, GH = 80;           // one glyph in the atlas, px
const FOV = 0.5;
const DUST = 900;
export const LOOKS = ['colour', 'candle', 'ink', 'depth'];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (from, to, rate, dt) => from + (to - from) * (1 - Math.exp(-rate * dt));
const loadImage = async src => { const i = new Image(); i.src = src; await i.decode(); return i; };

export async function createPortrait(canvas, { still = false } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 is not available');
  const [photo, maps, meta] = await Promise.all([
    loadImage('assets/colour.webp'), loadImage('assets/maps.png'),
    fetch('assets/meta.json').then(r => r.json()),
    document.fonts.load('700 40px "JetBrains Mono"'),
  ]);
  const aspect = meta.aspect;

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
  const photoTex = picture(photo), mapsTex = picture(maps);

  // ---- glyphs ----
  let glyphs = null;
  function buildGlyphs(chars, sequence) {
    const ax = 16, ay = Math.ceil(chars.length / ax);
    const c = document.createElement('canvas'); c.width = ax * GW; c.height = ay * GH;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#fff';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `700 ${GH * 0.86}px "JetBrains Mono", "Noto Sans", sans-serif`;
    chars.forEach((ch, i) => {
      g.save(); g.beginPath(); g.rect((i % ax) * GW, Math.floor(i / ax) * GH, GW, GH); g.clip();
      g.fillText(ch, (i % ax + 0.5) * GW, (Math.floor(i / ax) + 0.54) * GH, GW * 1.02); g.restore();
    });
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
  let W = 0, H = 0, dpr = 1, scale = 1, cells, scene, glowA, glowB;
  let density = 1, look = 0, wave = 9, time = 0, intro = still ? 99 : 0, view, slow = 0;
  const cam = { yaw: 0, pitch: 0, dragYaw: 0, dragPitch: 0, zoom: 1, zoomTo: 1 };
  const pointer = { x: 0.5, y: 0.4, active: false, last: -99 };
  const lamp = { x: 0.3, y: 0.2, z: 0.36, power: 2.2 }, gaze = { x: 0, y: 0 };
  const blink = { at: 6, value: 0 }, ripples = Array.from({ length: 4 }, () => [0, 0, -99]);
  let ripple = 0, dragging = false;

  // World units: the portrait is 1 tall and `aspect` wide, centred on the origin.
  function frame() {
    const ar = W / H, h = Math.max(1.03, 0.86 / ar);
    const narrow = clamp((aspect - h * ar) / (aspect * 0.5), 0, 1);
    return { h, x: (meta.face.x - 0.5) * aspect * narrow, y: h > 1.03 ? -0.12 * (h - 1) : (h - 1) / 2 };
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
    cells?.free(); cells = target(cols, rows, 2, gl.NEAREST);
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

  function update(dt) {
    if (!still) { time += dt; intro += dt; }
    if (wave < 1.6) wave += dt * 1.1;
    const idle = !pointer.active || time - pointer.last > 6;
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
    const opening = intro < 5 ? 1 + 0.7 * Math.pow(1 - clamp(intro / 5, 0, 1), 3) : 1;
    cam.zoom = ease(cam.zoom, cam.zoomTo * opening, intro < 0.1 ? 1e3 : 5, dt);
    if (!still) {
      const t = time - blink.at;
      blink.value = t < 0 ? 0 : t < 0.09 ? t / 0.09 : t < 0.13 ? 1 : t < 0.3 ? 1 - (t - 0.13) / 0.17 : 0;
      if (t > 0.3) blink.at = time + (Math.random() < 0.18 ? 0.12 : 2.2 + Math.random() * 3.8);
    }
  }

  function draw() {
    view = matrix();
    const pass = (prog, to) => { gl.useProgram(prog.p); gl.bindFramebuffer(gl.FRAMEBUFFER, to?.fb ?? null); gl.viewport(0, 0, to?.w ?? W, to?.h ?? H); };
    const tri = () => gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);

    let q = P.cell; pass(q, cells);
    bind(q, 'uPhoto', 0, photoTex); bind(q, 'uMaps', 1, mapsTex); bind(q, 'uShapes', 2, glyphs.shapes); bind(q, 'uWords', 3, glyphs.words);
    gl.uniform2f(q.u('uGrid'), cells.w, cells.h); gl.uniform1i(q.u('uLook'), look);
    for (const [n, v] of Object.entries({ uAspect: aspect, uTime: time, uBlink: blink.value, uLampPower: lamp.power, uEyeCount: meta.eyes.length,
      uGlyphs: glyphs.chars.length, uWordLen: glyphs.wordLen, uWave: wave, uMotion: still ? 0 : 1 })) gl.uniform1f(q.u(n), v);
    gl.uniform3f(q.u('uLamp'), lamp.x, lamp.y, lamp.z); gl.uniform2f(q.u('uGaze'), gaze.x, gaze.y);
    gl.uniform4fv(q.u('uEyeA'), meta.eyes.flatMap(e => [e.x, e.y / aspect, e.w, e.h]));
    gl.uniform4fv(q.u('uEyeB'), meta.eyes.flatMap(e => [Math.cos(e.angle), Math.sin(e.angle), e.ix, e.iy]));
    tri();

    q = P.glyph; pass(q, scene); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    bind(q, 'uInk', 0, cells.tex[0]); bind(q, 'uShape', 1, cells.tex[1]); bind(q, 'uAtlasTex', 2, glyphs.atlas);
    gl.uniformMatrix4fv(q.u('uView'), false, view.m); gl.uniform2f(q.u('uGrid'), cells.w, cells.h); gl.uniform2f(q.u('uAtlas'), glyphs.ax, glyphs.ay);
    for (const [n, v] of Object.entries({ uAspect: aspect, uTime: time, uIntro: intro, uGlyphs: glyphs.chars.length, uMotion: still ? 0 : 1, uRelief: 0.42 })) gl.uniform1f(q.u(n), v);
    gl.uniform1i(q.u('uLook'), look); gl.uniform3fv(q.u('uRipple'), ripples.flat()); gl.uniform2f(q.u('uFace'), meta.face.x, meta.face.y);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cells.w * cells.h + DUST);
    gl.disable(gl.BLEND);

    q = P.blur; let src = scene.tex[0];
    for (const [to, x, y] of [[glowA, 1, 0], [glowB, 0, 1], [glowA, 2.5, 0], [glowB, 0, 2.5]]) {
      pass(q, to); bind(q, 'uTex', 0, src); gl.uniform2f(q.u('uStep'), x / to.w, y / to.h); tri(); src = to.tex[0];
    }
    q = P.finish; pass(q, null); bind(q, 'uTex', 0, scene.tex[0]); bind(q, 'uGlow', 1, src);
    gl.uniform1f(q.u('uTime'), still ? 0 : time); gl.uniform1i(q.u('uLook'), look);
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
    replay() { if (!still) { intro = 0; blink.at = time + 5; } },
    setWords(text) {
      const clean = text.replace(/\s+/g, ' ').trim();
      if (!clean) buildGlyphs(ASCII, []);
      else {
        const parts = [...new Intl.Segmenter().segment(clean + ' ')].map(s => s.segment).slice(0, 400);
        const set = [...new Set(parts)].slice(0, 250);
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
