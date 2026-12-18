# Super resolution (enhanced tier)

Menu → "AI clean-up (2x)" → On (cookie `k4k_sr`, enhanced tier only). Small pages then come back 2x larger with the
JPEG artifacts cleaned; the browser fits them to the screen. Large pages load as they are.

- **Model:** IllustrationJaNai V3detail FDAT-M 2x (a transformer; the-database/MangaJaNai release 3.0.0,
  CC BY-NC-SA 4.0, personal use), Core ML, 512-pixel tiles, on the GPU. Chosen on 2026-12-18 over MangaJaNai V1 and
  2x Manga Ora, which redraw screentone that isn't in the page (and add noise on flat greys).
- **Which pages, by size only** (a high-resolution scan is good enough as it is): a short edge
  under 1200 px and at most 6 megapixels. Checked three times: the reader adds `?sr=1` only to such pages (Komga's
  page sizes, in `READER_DATA`); the server refuses others from the same sizes before anything is downloaded, and
  again on the downloaded image (`X-K4K-SR: original: large (…)`); `k4ksr --max-input-mp 6` refuses from the image
  header before decoding. Large pages never reach the model.
- **One run per chapter:** when the reader asks for a page, one `sr/bin/k4ksr` process is started for every eligible
  page of the book not yet cached: that page, the next 2, then forward and back alternately, nearest first
  (10, 11, 12, 9, 13, 8, 14, 7 …). Opening a chapter in the middle works the same; going back is soon instant too. It starts as soon as the first page is downloaded; the
  rest are dropped into its input dir (by rename) as they arrive, and k4ksr waits for each (`--wait-for-inputs`).
  k4ksr reports each page the moment it is written; k4k moves it into the cache and answers whoever waits for it.
  No batch size to tune: the GPU is already saturated with one tile at a time (tested 2026-12-18: batching 16 tiles
  gained 4 % and cost 5x the memory).
- **Registry and cancelling:** `sr/sr.js` keeps the one run in progress. It is killed when the reader leaves the book
  (a `pagehide` beacon to `POST /api/sr/cancel/:book?r=<visit id>`; each reader visit has its own id, so a stale
  beacon can't kill the run a reload just started), when another book is opened, and when the reader asks for a page
  more than 2 places ahead in the run's order (a new run starts there; finished pages stay cached). The run's temp dir
  is removed when it ends; the temp root is swept at startup.
- **Cache:** `~/Library/Caches/k4k/sr/fdatm2_detail/`, capped at 1 GB (~950 pages at ~1.05 MB each, 4–5 volumes): by space only, least recently used first (a cache hit refreshes a file's date), checked when a
  run ends, at most once a minute. Was 300 MB (~285 pages), too small once a run covers the whole book: one 200-page
  volume is ~210 MB, so two volumes read in turn pushed each other out.
- **Memory:** k4ksr's own watchdog stops it at 85 % of 4 GB; measured peak with k4k: 0.80 GB.
- **Measured (2026-12-18):** first page of a chapter 0.68–0.83 s; pages after it a few ms (done ahead); a far jump
  0.70 s; an 18-page chapter done in 8.5 s;
  opened at page 12 of 29, pages 13, 11, 10, 14, 9 were then 2–3 ms each, the whole chapter done in 13.6 s; leaving the reader killed its run within 1 ms of the beacon.
- **Speed (M5 Max, 2026-12-18):** ~0.45 s per page in the model.
- **Status:** `GET /api/sr/status`. Response header `X-K4K-SR` on each page says what was served.
- **Settings** (all optional), `config.js`: `SR: { cacheDir, cacheMaxMB, maxFootprintGB, maxShortEdge, maxInputMP,
  waitAhead, fetchConcurrency }`.

## Setup on a new machine

1. `sr/build.sh` builds `sr/bin/k4ksr` (Xcode command line tools, macOS 15+, Apple silicon).
2. Put the compiled model at `sr/models/fdatm2_detail_512.mlmodelc`: convert
   `2x_IllustrationJaNai_V3detail_FDAT_M_unshuffle_40k_fp16.safetensors` (the-database/MangaJaNai release 3.0.0)
   with `sr/convert.py <safetensors> fdatm2_detail_512.mlpackage` (torch 2.7 + coremltools 9 + spandrel; FDAT's
   `qkv.unbind(0)` replaced by `qkv[0], qkv[1], qkv[2]`), then
   `xcrun coremlcompiler compile fdatm2_detail_512.mlpackage sr/models/`.
3. Without both files the feature stays off and the menu entry is hidden.
