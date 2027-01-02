# A gift that opens with a phrase

A living 3D portrait made of tens of thousands of text characters. It breathes, blinks, watches
your cursor, and rewrites itself in whatever you type.

![A heart made of characters](assets/heart.jpg)

The public page shows only a beating heart. The portrait, the photos and the letter are encrypted, and open with a
secret phrase or a private link.

## Play with it, once it is open

| Do this | What happens |
|---|---|
| Move the cursor | You're holding a lamp. Light falls across the real shape of the face, and the eyes follow |
| Type anything | The portrait is rewritten in your words, in any language |
| Drag | Turn it in 3D |
| Click | Characters scatter in a ring and settle. The face has its own reactions |
| Scroll or pinch | Move closer |
| Colour, Candle, Ink, Depth, Rose | Five ways to see it |
| Copy as text | The current frame as real, pasteable text |

## Games and gifts

- **Touch the portrait.** Tap the nose for a wink, a cheek for a blush, the hair for flowers. Press and hold, and
  every character gathers into a beating heart.
- **Find the seven hearts.** The lights go out and your cursor is the only lamp. Each heart holds a note; some are shy.
- **Write a card.** Your letter and notes become a link. It opens as an envelope, then the game, then the letter.
  Nothing is stored anywhere: the whole card is inside the link, so anyone who has the link can read it.

### A private book of photos

`tools/gift.py` turns a folder of photos into a book of 3D pages that can be published safely in a public repo.
Every file is encrypted (AES-GCM) and the key exists only in the link it prints, after the `#`, which browsers
never send to a server.

1. Put photos in `gift/photos/` and words in `gift/words.toml`. The `gift/` folder is never committed.
2. Run `uv run tools/gift.py`.
3. Commit `assets/gift/` and send the link.

For an "Open your gift" button on the page itself, also put a secret phrase of at least four words in
`gift/phrase.txt`. The encrypted files are public, so a phrase that is easy to guess is easy to open.

The link is the lock and the key: anyone who has it can open the gift, and files already published can't be
locked again. Keep `gift/key.txt` private.

## Run it

No build step and no dependencies. It needs a local server because browsers won't load modules from `file://`:

```bash
python3 -m http.server 8000    # then open http://localhost:8000
```

## Use your own photo

With [uv](https://docs.astral.sh/uv/) installed:

```bash
uv run tools/prepare.py my-photo.heic
```

JPEG, PNG and HEIC work, and the background can be anything. The first run downloads three open models;
after that everything happens on your computer. Then run `uv run tools/gift.py`, which
encrypts the result into `assets/gift/` (see below), and update the image description in `src/main.js`.

**Privacy:** the original photo, its metadata and the cut-out stay in `gift/`, which is never committed.

## How it works

1. **Prepare** (`tools/prepare.py`). BiRefNet cuts the person out, Depth Anything V2 estimates depth, and a
   face parser finds the hair and eyes. The result is one colour image and one map.
2. **Choose** (`CELL_FS` in `src/shaders.js`). Every frame, the GPU relights the photo using the depth map, moves the
   eyes, and measures six regions of every cell. It picks the character whose *shape* fits best, so edges
   get slashes and brackets, not just lighter or darker letters.
3. **Place** (`GLYPH_VS`). Each character is its own object in 3D, which is what lets the portrait turn, scatter,
   catch the wind and fly together at the start.
4. **Finish** (`FINISH_FS`). Glow, vignette and grain.

It lowers its resolution on slow machines, holds still if you prefer reduced motion, and shows a picture
where WebGL2 isn't available.

## Credits

Inspired by [animated-ASCII-portrait](https://github.com/aiwithaarzoo/animated-ASCII-portrait); the code here is
written from scratch. Set in [JetBrains Mono](https://www.jetbrains.com/lp/mono/) and [Kalam](https://fonts.google.com/specimen/Kalam) (SIL Open Font License).
