import { createPortrait, LOOKS } from './engine.js';
import { sound } from './sound.js';
import { createGame, NOTES } from './play.js';
import { tell, openGift, readCard, setUpCards, setUpDoor, swipe, developed } from './story.js';

const $ = s => document.querySelector(s);
const canvas = $('#stage'), words = $('#words'), hint = $('#hint'), status = $('#status');

let hideStatus;
function say(message) {
  status.textContent = message; status.classList.add('on');
  clearTimeout(hideStatus); hideStatus = setTimeout(() => status.classList.remove('on'), 2400);
}

// Her portrait is encrypted. Without the key from the link or the phrase, there is nothing of her on this page.
const key = new URLSearchParams(location.hash.slice(1)).get('for');
addEventListener('hashchange', () => location.reload());
let gift = null;
if (key) gift = await openGift(key).catch(error => { console.error(error); say('This gift link is incomplete. Use the whole link, or the secret phrase.'); return null; });
if (!gift) { document.body.dataset.scene = 'locked'; setUpDoor(); }
else canvas.setAttribute('aria-label', 'Her portrait: smiling, long dark hair, a blue top, head resting on one hand, drawn entirely in text characters');

try {
  start(await createPortrait(canvas, { still: matchMedia('(prefers-reduced-motion: reduce)').matches, source: gift?.source }));
} catch (error) {
  console.error(error);
  canvas.hidden = hint.hidden = true; if (gift) $('#ui').hidden = true;
  const picture = $('#fallback'); picture.src = 'assets/heart.jpg'; picture.hidden = false;
}

async function start(portrait) {
  window.portrait = portrait;                       // for the curious, in the console
  if (!gift) {                                       // locked: a heart gathers out of the dark, and waits
    portrait.hold(true); portrait.setDensity(0.72); setTimeout(() => portrait.heart(true), 900);
    addEventListener('pointermove', e => portrait.point(e.clientX / innerWidth, e.clientY / innerHeight));
    return;
  }

  // ---- words and look live in the link, never on a server ----
  const params = new URLSearchParams(location.hash.slice(1));
  const remember = () => {
    const p = new URLSearchParams(), look = document.body.dataset.look;
    if (words.value.trim()) p.set('say', words.value.trim());
    if (look !== LOOKS[0]) p.set('look', look);
    for (const k of ['card', 'for']) if (params.get(k)) return;         // never write over a gift link
    history.replaceState(null, '', p.size ? '#' + p : location.pathname + location.search);
  };
  const setLook = name => {
    document.body.dataset.look = name; portrait.setLook(name);
    document.querySelectorAll('#looks button').forEach(b => b.setAttribute('aria-pressed', b.dataset.look === name));
  };
  if (LOOKS.includes(params.get('look'))) setLook(params.get('look'));
  if (params.get('say')) { words.value = params.get('say').slice(0, 200); portrait.setWords(words.value); }

  // ---- the game ----
  const game = createGame(portrait);
  async function play(notes) {
    const before = document.body.dataset.look; setLook('candle'); hint.classList.add('gone');
    const result = await game.play(notes);
    setLook(before); return result;
  }
  $('#play').addEventListener('click', async () => {
    const result = await play(); if (result) say(`All seven in ${result.time}. ${result.record ? 'Your best yet.' : `Your best is ${result.best}.`}`);
  });

  // ---- a gift or a card in the link ----
  const card = params.get('card');
  const quietSound = () => { const on = sound.toggle(); for (const b of ['#sound', '#hush']) $(b).setAttribute('aria-pressed', on); };
  setUpCards(say, NOTES);
  let data = gift.book;
  if (card) try { data = readCard(card); } catch (error) { console.error(error); }
  tell({ portrait, play, data, leave: name => { words.value = name; sound.music(false); wake(); } });

  let typing;
  words.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => { portrait.setWords(words.value); remember(); }, 140); });
  $('#write').addEventListener('submit', e => { e.preventDefault(); words.blur(); });
  // typing anywhere writes on the portrait
  addEventListener('keydown', e => {
    if (game.on) { if (e.key === 'Escape') game.stop(); return; }
    if (document.body.dataset.scene || e.target.closest?.('dialog')) { if (e.key === 'ArrowRight') swipe(1); if (e.key === 'ArrowLeft') swipe(-1); return; }
    if (e.key === 'Escape') { words.value = ''; words.dispatchEvent(new Event('input')); words.blur(); return; }
    if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.target.closest?.('input')) words.focus();
  });

  // ---- light, turn, scatter, zoom ----
  const fingers = new Map(); let travelled = 0, pinch = 0, holding = false, holdTimer, began = [0, 0];
  const at = e => [e.clientX / innerWidth, e.clientY / innerHeight];
  const gap = () => { const [a, b] = [...fingers.values()]; return Math.hypot((a[0] - b[0]) * innerWidth, (a[1] - b[1]) * innerHeight); };
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, at(e)); travelled = 0; began = at(e); words.blur();
    portrait.point(...at(e)); if (fingers.size === 2) pinch = gap();
    clearTimeout(holdTimer);
    if (fingers.size === 1 && !game.on && !portrait.onPage) holdTimer = setTimeout(() => { if (travelled < 0.012) { holding = true; portrait.heart(true); sound.beat(true); } }, 420);
  });
  addEventListener('pointermove', e => {
    const now = at(e), before = fingers.get(e.pointerId); portrait.point(...now); wake();
    if (!before) return;
    fingers.set(e.pointerId, now);
    if (game.on || portrait.onPage) return;
    if (fingers.size === 2) { const g = gap(); portrait.zoom(g / pinch); pinch = g; travelled = 1; return; }
    travelled += Math.hypot(now[0] - before[0], now[1] - before[1]);
    if (travelled > 0.012 && !holding) portrait.drag(now[0] - before[0], now[1] - before[1]);
  });
  const lift = e => {
    if (!fingers.delete(e.pointerId)) return;
    clearTimeout(holdTimer);
    if (game.on) { if (e.type === 'pointerup') game.pick(...at(e)); return; }
    if (portrait.onPage) {                             // swipe to turn, tap to bring to life
      const dx = at(e)[0] - began[0], dy = at(e)[1] - began[1];
      if (e.type !== 'pointerup') return;
      if (Math.abs(dx) > 0.09 && Math.abs(dx) > Math.abs(dy)) swipe(dx < 0 ? 1 : -1);
      else if (Math.hypot(dx, dy) < 0.02) { portrait.develop(); developed(); sound.play('hair'); }
      return;
    }
    if (holding) { holding = false; portrait.heart(false); sound.beat(false); }
    else if (e.type === 'pointerup' && travelled <= 0.012) {
      const touched = portrait.react(...at(e));
      if (touched) sound.play(touched); else { portrait.touch(...at(e)); sound.play('ripple'); }
    }
    if (!fingers.size) portrait.release();
    hint.classList.add('gone');
  };
  addEventListener('pointerup', lift); addEventListener('pointercancel', lift);
  document.documentElement.addEventListener('pointerleave', () => portrait.leave());
  canvas.addEventListener('wheel', e => { e.preventDefault(); if (!game.on) portrait.zoom(Math.exp(-e.deltaY * 0.0016)); }, { passive: false });

  let resting;
  function wake() {
    document.body.classList.remove('quiet'); clearTimeout(resting);
    if (matchMedia('(hover: hover)').matches) resting = setTimeout(() => document.body.classList.add('quiet'), 5000);
  }
  addEventListener('focusin', wake); wake();
  setTimeout(() => hint.classList.add('gone'), 14000);

  // ---- controls ----
  $('#looks').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { setLook(b.dataset.look); remember(); } });
  $('#detail input').addEventListener('input', e => portrait.setDensity(+e.target.value));
  $('#replay').addEventListener('click', () => { portrait.replay(); sound.play('open'); });
  $('#sound').setAttribute('aria-pressed', sound.on);
  $('#hush').setAttribute('aria-pressed', sound.on);
  for (const b of ['#sound', '#hush']) $(b).addEventListener('click', quietSound);
  const copy = async (value, done) => {
    try { await navigator.clipboard.writeText(value); say(done); } catch { say('Your browser blocked copying'); }
  };
  $('#link').addEventListener('click', () => { remember(); copy(location.origin + location.pathname, 'Link copied. They need the secret phrase to open it.'); });
  $('#text').addEventListener('click', () => copy(portrait.text(), 'Portrait copied as text. Paste it in a monospace font.'));
  $('#image').addEventListener('click', async () => {
    const url = URL.createObjectURL(await portrait.snapshot());
    Object.assign(document.createElement('a'), { href: url, download: 'portrait.png' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); say('Image saved');
  });
}
