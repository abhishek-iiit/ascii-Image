import { sound } from './sound.js';

export const NOTES = [
  'Rooms get warmer when you walk in.',
  'Your laugh is my favourite sound.',
  'You make ordinary days worth remembering.',
  'The way you listen is rare.',
  'You are kind even when nobody is watching.',
  'I smile at my phone when it’s you.',
  'If I had to find you in the dark, I would.',
];
const COUNT = 7, SHY = 3;
const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5C5 15 2.5 11.6 2.5 8.2 2.5 5.4 4.7 3.5 7.2 3.5c2 0 3.7 1.1 4.8 3 1.1-1.9 2.8-3 4.8-3 2.5 0 4.7 1.9 4.7 4.7 0 3.4-2.5 6.8-9.5 12.3z"/></svg>';
const $ = s => document.querySelector(s);
const clockText = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const wait = ms => new Promise(r => setTimeout(r, ms));

/** Lights out. Seven hearts are hiding on the portrait and only the lamp can find them. */
export function createGame(portrait) {
  let found = 0, started = 0, last = 0, tick, finish = null, notes = NOTES;
  const show = text => { $('#note').textContent = text; $('#note').classList.add('on'); };

  function end(result) {
    clearInterval(tick); portrait.clearHidden(); portrait.lights(1);
    $('#note').classList.remove('on'); $('#game').hidden = true; document.body.classList.remove('playing');
    const done = finish; finish = null; done?.(result);
  }
  async function win() {
    const mine = finish, ms = performance.now() - started; clearInterval(tick);
    await wait(2300); if (finish !== mine) return;
    $('#note').classList.remove('on'); portrait.lights(1); portrait.heart(true); sound.play('finish'); sound.beat(true);
    await wait(3600); portrait.heart(false); sound.beat(false); portrait.celebrate();
    await wait(1500); if (finish !== mine) return;
    let best = Infinity; try { best = +localStorage.getItem('best') || Infinity; } catch { /* private mode */ }
    const record = ms < best; if (record) try { localStorage.setItem('best', ms); } catch { /* private mode */ }
    end({ time: clockText(ms), best: clockText(Math.min(best, ms)), record });
  }
  const api = {
    get on() { return finish !== null; },
    /** Resolves with the time once all seven are found, or null if she stops early. */
    play(lines) {
      notes = NOTES.map((n, i) => lines?.[i]?.trim() || n); found = 0;
      $('#hearts').innerHTML = HEART.repeat(COUNT); $('#hearts').setAttribute('aria-label', `0 of ${COUNT} found`); $('#clock').textContent = '0:00';
      $('#game').hidden = false; document.body.classList.add('playing');
      portrait.settle(); portrait.lights(0); portrait.hide(COUNT, SHY); sound.play('open');
      show('Seven hearts are hiding in the dark. Move your light to find them, then tap.');
      started = last = performance.now();
      tick = setInterval(() => {
        const now = performance.now(); $('#clock').textContent = clockText(now - started);
        portrait.hint(now - last > 11000);
      }, 250);
      return new Promise(r => { finish = r; });
    },
    pick(x, y) {
      if (found >= COUNT || !portrait.pick(x, y)) return;
      last = performance.now(); portrait.hint(false); sound.found(found);
      $('#hearts').children[found].classList.add('on'); show(notes[found]); found++;
      $('#hearts').setAttribute('aria-label', `${found} of ${COUNT} found`);
      portrait.lights(found / COUNT * 0.55); if (found === COUNT) win();
    },
    stop() { portrait.heart(false); sound.beat(false); end(null); },
  };
  $('#leave').addEventListener('click', api.stop);
  return api;
}
