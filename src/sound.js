// A tiny music box. Nothing is loaded and nothing plays until the first touch.
let ctx, out, pulse, tune;
const saved = () => { try { return localStorage.getItem('sound') !== 'off'; } catch { return true; } };
const note = n => 440 * 2 ** ((n - 69) / 12);
const SCALE = [72, 74, 76, 79, 81, 84, 86, 88];      // C major pentatonic: any order sounds kind

function ready() {
  if (!sound.on) return false;
  if (!ctx) {
    const Audio = window.AudioContext || window.webkitAudioContext; if (!Audio) return false;
    ctx = new Audio(); out = ctx.createGain(); out.gain.value = 0.16; out.connect(ctx.destination);
    const echo = ctx.createDelay(1), back = ctx.createGain(); echo.delayTime.value = 0.27; back.gain.value = 0.3;
    out.connect(echo); echo.connect(back); back.connect(echo); back.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return true;
}
function chime(n, wait = 0, loud = 1, length = 1.4) {
  const t = ctx.currentTime + wait;
  for (const [ratio, level] of [[1, 1], [2, 0.32], [4.02, 0.12]]) {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = note(n) * ratio;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(level * loud * 0.5, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + length / ratio ** 0.4);
    o.connect(g).connect(out); o.start(t); o.stop(t + length);
  }
}
function thump(wait, loud) {
  const t = ctx.currentTime + wait, o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.setValueAtTime(95, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.16);
  g.gain.setValueAtTime(loud * 2.4, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.24); o.connect(g).connect(out); o.start(t); o.stop(t + 0.26);
}
const phrases = {
  nose: () => { chime(84); chime(88, 0.09); },
  cheek: () => { chime(76); chime(81, 0.12, 0.7); },
  hair: () => [79, 84, 86, 91].forEach((n, i) => chime(n, i * 0.07, 0.5)),
  ripple: () => chime(SCALE[Math.floor(Math.random() * 5)] - 12, 0, 0.5),
  open: () => [60, 67, 72, 76, 79, 84].forEach((n, i) => chime(n, i * 0.22, 0.7, 2.6)),
  finish: () => [72, 76, 79, 84, 83, 79, 81, 88].forEach((n, i) => chime(n, i * 0.2, 0.9, 2.4)),
};
export const sound = {
  on: saved(),
  play(name) { if (ready()) phrases[name]?.(); },
  /** One step up the scale per heart found. */
  found(i) { if (ready()) { chime(SCALE[i % 8]); chime(SCALE[i % 8] + 12, 0.1, 0.5); } },
  beat(on) {
    clearInterval(pulse); if (!on || !ready()) return;
    const once = () => { if (ready()) { thump(0, 0.9); thump(0.2, 0.55); } }; once(); pulse = setInterval(once, 1208);
  },
  /** Slow, sparse and never the same twice. */
  music(on) {
    clearInterval(tune); if (!on) return;
    let bar = 0; const chords = [[48, 55, 64], [45, 52, 60], [41, 48, 57], [43, 50, 59]];
    const play = () => {
      if (document.hidden || !ready()) return;
      const c = chords[bar++ % 4]; c.forEach((n, i) => chime(n + 12, i * 0.5, 0.16, 4));
      for (let i = 0; i < 2; i++) if (Math.random() < 0.75) chime(SCALE[Math.floor(Math.random() * 6)], 0.8 + i * 1.3 + Math.random() * 0.2, 0.15, 3);
    };
    play(); tune = setInterval(play, 3800);
  },
  turn() {
    if (!ready()) return;
    const n = ctx.createBufferSource(), b = ctx.createBuffer(1, ctx.sampleRate * 0.7, ctx.sampleRate), d = b.getChannelData(0), f = ctx.createBiquadFilter(), g = ctx.createGain(), t = ctx.currentTime;
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.sin(Math.PI * i / d.length) ** 2;
    n.buffer = b; f.type = 'bandpass'; f.Q.value = 0.7; f.frequency.setValueAtTime(900, t); f.frequency.exponentialRampToValueAtTime(3400, t + 0.6); g.gain.value = 0.5;
    n.connect(f).connect(g).connect(out); n.start();
  },
  toggle() {
    sound.on = !sound.on; if (!sound.on) clearInterval(pulse);
    try { localStorage.setItem('sound', sound.on ? 'on' : 'off'); } catch { /* private mode */ }
    if (sound.on) sound.play('cheek'); return sound.on;
  },
};
