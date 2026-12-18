# k4k — agent notes

Komga reader for e-ink and old browsers: Express + EJS, server-side rendering, ES5 client (`public/pages-app.js`).
Runs as a long-lived service (macOS LaunchAgent `local.k4k`, port 2560) in front of a Komga server; the
deployment's addresses and records are kept outside this repo.
Test changes on a second instance (`PORT=2561 node server.js`, `ACCESS_LOG=1` logs every request), never by
restarting the live one. Static files are versioned by a hash taken at startup: restart after editing `public/`.

## UI tiers (owner's decision, 2026-12-12)

- `basic`: Kindle's own browser, every Kindle (Scribe included). ES5, greyscale, light pages.
- `enhanced-eink`: any other e-ink browser (Android e-ink tablets, Kobo, ...): the e-ink theme with the full features.
- `enhanced`: every other browser: the full UI with blur and coloured backgrounds.
- Detected from the UA only (Fire tablets' Silk is not e-ink). The owner switches from the menu; the choice is a
  cookie (`k4k_tier`, via `/tier/:tier`), since the server renders pages and must see it.

## E-ink look (owner's rule, 2026-12-12)

- Binary: white ground, black text and lines, on the page root too (`html.eink`; the browser's own pickers
  take their colours from it). No grey text, no shadows. Grey only where it carries meaning (a splitter, a
  hierarchy level) and never light: #555 for splitters (.nav-separator, .detail-item), labels beside their
  values, the unread state and tag badges (genre badges are black); #888 only for the loading spinner's track. Inversions (black ground, white text) only for primary buttons and the
  current menu entry. Hierarchy comes from size and weight.
- No emoji on the e-ink tiers (`ui(fancy, plain)` in views: 📚 and 📖 become words). Plain Unicode symbols
  (← ⋯ › ✓ ○ ↑ ↓) stay on every tier; they always rendered on the Kindles.
- One menu for every page (the reader's dropdown); sort is the browser's own drop-down.

## Page images: device profiles (owner's decision, 2026-12-12; built the same day)

- **Low profile** — Kindle-class Carta (1000/1200/1300) panels, whose browser is not fullscreen. Every page is
  transcoded: 8-bit grayscale, resized (down or up) to the reader's measured viewport so it shows point-to-point
  and the device never scales it.
- **High profile** — Kindle Scribe, Android e-ink tablets, colour (colour-filter) screens: originals, untouched.
  Colour-screen tuning is a separate, later item.
- No "is this page grey?" detection: the profile decides.
- Encoder: sharp (libvips, in process; true greyscale JPEG, shrink-on-load). Not ffmpeg (owner, 2026-12-12).
- The low profile follows the UI tier: basic is transcoded, enhanced-eink and enhanced get originals.
- **No 16-level quantization or dithering on the server.** The device OS dithers from the higher bit depth
  itself; each vendor tunes its own dither and colour-to-grey conversion, and we don't tune for them. Our only
  job is not to hand them artifacts that fight their dithering (JPEG ringing and block noise, aliased screentone).

## Super resolution on the enhanced tier (2026-12-18)

- Menu "AI clean-up (2x)" (cookie `k4k_sr`) on the enhanced tier: pages under the size gate (short edge < 1200 px,
  ≤ 6 MP; size only, never quality, owner 2026-12-18) come back 2x with JPEG artifacts cleaned (IllustrationJaNai V3detail FDAT-M 2x, Core ML) through the `sr/bin/k4ksr` helper; the
  reader's page URLs carry `?sr=1`. How it works and how to set it up: `sr/README.md`.
- The owner's rule for the model: clean the compression, invent nothing. Models that redraw screentone (MangaJaNai,
  Manga Ora) were rejected for that.
- Memory: the helper stops itself at 85 % of 4 GB; measured 0.80 GB with k4k.
