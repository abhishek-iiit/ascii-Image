// The gift: an envelope, a book of days, a game, and a letter.
import { sound } from './sound.js';

const $ = s => document.querySelector(s);
const wait = ms => new Promise(r => setTimeout(r, ms));
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const scene = name => { if (name) document.body.dataset.scene = name; else delete document.body.dataset.scene; };

/* ---------- keys and links ---------- */
const toBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const toText = bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Opens the encrypted gift files. The key only ever exists in the link. */
export async function openGift(key) {
  const k = await crypto.subtle.importKey('raw', toBytes(key), 'AES-GCM', false, ['decrypt']);
  const read = async name => {
    const res = await fetch(`assets/gift/${name}`); if (!res.ok) throw new Error(`${name}: ${res.status}`);
    const data = await res.arrayBuffer();
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12), additionalData: new TextEncoder().encode(name) }, k, data.slice(12));
  };
  const split = async name => {
    const raw = await read(name), n = new DataView(raw).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(raw.slice(4, 4 + n))), at = 4 + n + head.split;
    return { ...head, photo: new Blob([raw.slice(4 + n, at)], { type: 'image/webp' }), depth: new Blob([raw.slice(at)], { type: 'image/png' }) };
  };
  const [words, art] = await Promise.all([read('book.bin'), split('portrait.bin')]);
  const [photo, maps] = await Promise.all([createImageBitmap(art.photo), createImageBitmap(art.depth)]);
  const kept = new Map();                            // each photo is fetched once, and again only if it failed
  const load = page => {
    if (!kept.has(page.file)) { const job = split(page.file); job.catch(() => kept.delete(page.file)); kept.set(page.file, job); }
    return kept.get(page.file);
  };
  return { book: { ...JSON.parse(new TextDecoder().decode(words)), load }, source: { photo, maps, meta: art.meta } };
}

/** "Open your gift": a phrase unlocks the key, on this device only. The button appears if there is a door. */
export async function setUpDoor() {
  const res = await fetch('assets/gift/door.bin').catch(() => null); if (!res?.ok) return;
  const data = await res.arrayBuffer(), box = $('#door'), form = box.querySelector('form'), input = form.elements.phrase, note = $('#door-note'), go = form.querySelector('.solid');
  const plain = s => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  $('#knock').hidden = false;
  $('#knock').addEventListener('click', () => { note.textContent = ''; box.showModal(); });
  $('#door-cancel').addEventListener('click', () => box.close());
  box.addEventListener('click', e => { if (e.target === box) box.close(); });
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (go.disabled) return;
    go.disabled = true; note.textContent = 'Opening…';
    try {
      const phrase = await crypto.subtle.importKey('raw', new TextEncoder().encode(plain(input.value)), 'PBKDF2', false, ['deriveKey']);
      const lock = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: data.slice(0, 16), iterations: 1_000_000 }, phrase, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      const key = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(16, 28), additionalData: new TextEncoder().encode('door') }, lock, data.slice(28));
      const p = new URLSearchParams(location.hash.slice(1)); p.set('for', new TextDecoder().decode(key)); location.hash = p;                 // the page reloads into the gift
    } catch {
      note.textContent = 'That isn’t it. Check the spelling and try again. Capitals and punctuation don’t matter.'; input.select();
    }
    go.disabled = false;
  });
}

const trim = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
export const cardLink = c => `${location.origin}${location.pathname}#card=${toText(new TextEncoder().encode(JSON.stringify(c)))}`;
export function readCard(raw) {
  const c = JSON.parse(new TextDecoder().decode(toBytes(raw)));
  return { to: trim(c.to, 40), from: trim(c.from, 40), letter: trim(c.letter, 1500), notes: Array.isArray(c.notes) ? c.notes.slice(0, 7).map(n => trim(n, 110)) : [] };
}

/* ---------- pieces ---------- */
function envelope(to) {
  scene('sealed'); $('#addressee').textContent = to ? `For ${to}` : 'For you'; $('#envelope').hidden = false; $('#seal').focus({ preventScroll: true });
  return new Promise(done => $('#seal').addEventListener('click', async () => {
    $('#envelope').classList.add('open'); await wait(still ? 0 : 1500); $('#envelope').hidden = true; $('#envelope').classList.remove('open'); done();
  }, { once: true }));
}

/** One handwritten line with one or two ways forward. Resolves with the number of the button pressed. */
function line(text, ...choices) {
  $('#line p').textContent = text; const row = $('#line div');
  return new Promise(done => {
    row.replaceChildren(...choices.map((c, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = c; if (!i) b.className = 'solid';
      b.addEventListener('click', () => { $('#line').hidden = true; done(i); }); return b;
    }));
    $('#line').hidden = false; row.firstChild.focus({ preventScroll: true });
  });
}

let flip = null;                                     // set while the book is open
export const swipe = way => flip?.(way);
export const developed = () => { $('#tip').classList.add('gone'); };

function book(portrait, pages, load) {
  const ready = new Map(), total = pages.length; let at = -1, busy = false, queued = 0;
  const get = i => {
    if (!ready.has(i)) {
      const job = load(pages[i]).then(d => portrait.addPage(d.photo, d.depth, { aspect: d.aspect, tint: d.tint, face: pages[i].face, weather: pages[i].weather }));
      job.catch(() => ready.delete(i)); ready.set(i, job);
    }
    return ready.get(i);
  };
  return new Promise(done => {
    const go = async way => {
      if (busy) { queued = way; return; }               // a tap during a turn counts for the next one
      const to = at + way; if (to < 0) return;
      if (to >= total) { flip = null; $('#book').hidden = true; done(); return; }
      busy = true; const slow = setTimeout(() => { $('#next').textContent = 'Fetching the page…'; }, 500);
      try {
        const page = await get(to).finally(() => clearTimeout(slow)); at = to; $('#words-on-page').classList.remove('on');
        const turned = portrait.show(page, way); sound.turn();
        await wait(still ? 0 : 1150);
        $('#date').textContent = pages[to].date; $('#caption').textContent = pages[to].text; $('#count').textContent = `${to + 1} of ${total}`;
        $('#back').disabled = to === 0; $('#next').textContent = to === total - 1 ? 'Close the book' : 'Turn the page';
        $('#book').hidden = false; $('#words-on-page').classList.add('on');
        await turned; if (to + 1 < total) get(to + 1).catch(() => {});
      } catch (error) {
        console.error(error); $('#next').textContent = 'Try again'; $('#caption').textContent = 'This page is stuck. Check your connection, then turn it again.'; $('#book').hidden = false; $('#words-on-page').classList.add('on');
      }
      busy = false; if (queued) { const way = queued; queued = 0; go(way); }
    };
    flip = go; $('#next').onclick = () => go(1); $('#back').onclick = () => go(-1);
    scene('book'); $('#tip').classList.remove('gone'); get(0).catch(() => {}); go(1).then(() => $('#next').focus({ preventScroll: true }));
  });
}

async function letter(portrait, { to, from, letter: text }) {
  scene('letter'); portrait.aside(true); if (to) portrait.setWords(to);
  const chars = [...new Intl.Segmenter().segment(text.trim())].map(s => s.segment);
  $('#dear').textContent = to ? `Dear ${to},` : ''; $('#dear').hidden = !to; $('#signed').textContent = from; $('#signed').classList.remove('on');
  const seen = $('#seen'), unseen = $('#unseen'), paper = $('#paper'); let i = still ? chars.length : 0;
  $('#letter').hidden = false; paper.scrollTop = 0;
  const paint = () => { seen.textContent = chars.slice(0, i).join(''); unseen.textContent = chars.slice(i).join(''); };
  paint(); paper.focus({ preventScroll: true });
  const finish = () => { i = chars.length; }; paper.addEventListener('click', finish, { once: true });
  await wait(still ? 0 : 1300);
  let follow = true; paper.addEventListener('wheel', () => { follow = false; }, { once: true, passive: true }); paper.addEventListener('touchmove', () => { follow = false; }, { once: true, passive: true });
  while (i < chars.length) {
    i++; paint();
    if (follow) { const pen = seen.getClientRects(), box = paper.getBoundingClientRect(), y = pen.length ? pen[pen.length - 1].bottom : 0; if (y > box.bottom - 60) paper.scrollTop += y - box.bottom + 60; }
    await wait(/[.!?।\n]/.test(chars[i - 1]) ? 260 : chars[i - 1] === ',' ? 130 : 34);
  }
  paint(); $('#signed').classList.add('on'); $('#after').classList.add('on'); if (!still) portrait.celebrate();
}

/** The whole gift, start to finish. */
export async function tell({ portrait, play, data, leave }) {
  portrait.hold(true);
  // fetch the whole book in order while she is still at the envelope, so pages are ready when she turns them
  (async () => { for (const page of data.pages || []) await data.load(page).catch(() => {}); })();
  await envelope(data.to);
  scene('story'); portrait.hold(false); sound.play('open'); sound.music(true);
  await wait(still ? 0 : 4600);
  if (data.pages?.length) {
    await line(data.opening || 'I kept a few days of you. Come and see.', 'Open the book');
    await book(portrait, data.pages, data.load);
    scene('story'); sound.turn(); await portrait.show(null, 1);
  }
  const skip = await line(data.pages?.length ? 'One more thing. I hid seven hearts here for you.' : 'I hid seven hearts here for you.', 'Find them', 'Straight to the letter');
  if (!skip) await play(data.notes);
  $('#after').classList.remove('on');
  $('#keep').onclick = () => keepsake(portrait, data);
  $('#again').onclick = () => location.reload();
  $('#stay').onclick = () => { $('#letter').hidden = true; portrait.aside(false); scene(null); leave(data.to); };
  await letter(portrait, data);
}

/** Portrait and letter together, as one picture to keep. */
async function keepsake(portrait, { to, from, letter: text }) {
  const W = 1200, pad = 100, art = 900, c = document.createElement('canvas'), g = c.getContext('2d');
  await document.fonts.load('40px Kalam', text + to + from);
  const font = '40px Kalam, cursive', leading = 60; g.font = font;
  const lines = [];
  for (const para of [...(to ? [`Dear ${to},`, ''] : []), ...text.trim().split('\n')]) {
    let row = '';
    for (const word of para.split(' ')) { const next = row ? `${row} ${word}` : word; if (g.measureText(next).width > W - pad * 2 && row) { lines.push(row); row = word; } else row = next; }
    lines.push(row);
  }
  c.width = W; c.height = art + 70 + (lines.length + (from ? 2 : 0)) * leading + pad;
  g.fillStyle = '#f6ecd9'; g.fillRect(0, 0, W, c.height);
  const { canvas, face } = portrait.shot(), k = Math.min(canvas.width / W, canvas.height / art) * 0.98, sw = W * k, sh = art * k;
  const sx = Math.min(canvas.width - sw, Math.max(0, face[0] * canvas.width - sw / 2)), sy = Math.min(canvas.height - sh, Math.max(0, face[1] * canvas.height - sh * 0.48));
  g.drawImage(canvas, sx, sy, sw, sh, 0, 0, W, art);
  g.fillStyle = '#33232b'; g.font = font; g.textBaseline = 'top';
  lines.forEach((l, i) => g.fillText(l, pad, art + 70 + i * leading));
  if (from) { g.textAlign = 'right'; g.fillText(from, W - pad, art + 70 + (lines.length + 1) * leading); }
  const url = URL.createObjectURL(await new Promise(r => c.toBlob(r, 'image/png')));
  Object.assign(document.createElement('a'), { href: url, download: 'keepsake.png' }).click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- write a card ---------- */
export function setUpCards(say, defaults) {
  const box = $('#composer'), form = box.querySelector('form'), field = n => form.elements[n];
  const card = () => ({ to: field('to').value.trim(), from: field('from').value.trim(), letter: field('letter').value.trim(), notes: field('notes').value.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 7) });
  field('notes').value = defaults.join('\n');
  try { const d = JSON.parse(localStorage.getItem('draft')); if (d) for (const n of ['to', 'from', 'letter', 'notes']) if (typeof d[n] === 'string') field(n).value = d[n]; } catch { /* no draft */ }
  form.addEventListener('input', () => { try { localStorage.setItem('draft', JSON.stringify(Object.fromEntries(new FormData(form)))); } catch { /* private mode */ } });
  $('#compose').addEventListener('click', () => box.showModal());
  $('#cancel').addEventListener('click', () => box.close());
  box.addEventListener('click', e => { if (e.target === box) box.close(); });
  $('#preview').addEventListener('click', () => { if (form.reportValidity()) window.open(`${cardLink(card())}&for=${new URLSearchParams(location.hash.slice(1)).get('for')}`, '_blank'); });
  form.addEventListener('submit', async e => {
    e.preventDefault(); const url = cardLink(card());
    try {
      if (navigator.share && matchMedia('(hover: none)').matches) await navigator.share({ title: 'Something for you', url });
      else { await navigator.clipboard.writeText(url); say('Card link copied. They also need the secret phrase.'); box.close(); }
    } catch (error) { if (error.name !== 'AbortError') say('Your browser blocked copying. Use Preview and copy the address.'); }
  });
}
