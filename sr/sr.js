// Page super resolution for the enhanced tier: 2x, JPEG-artifact clean-up, through the k4ksr helper (Core ML).
//
// Which pages: by size only: a short edge under maxShortEdge and at most maxInputMP megapixels.
// Larger pages are high-resolution scans, good enough as they are, and are served as the original. The size comes
// from Komga's page list, so nothing is downloaded to decide; it is checked again on the downloaded image, and
// k4ksr refuses anything over --max-input-mp itself. The reader applies the same rule (eligible()) to its page URLs.
//
// One run per chapter: when the reader asks for a page, one k4ksr process is started for every eligible page of the
// book not yet cached: that page, the next 2, then forward and back alternately, nearest first. It is started as soon as the first page is downloaded; the others
// are dropped into its input dir (by rename) as they arrive, and k4ksr waits for each (--wait-for-inputs). k4ksr
// reports each page the moment it is written; this module moves it into the cache and answers whoever waits for it.
// The run in progress is kept in a registry (one at a time). It is killed when the reader leaves the book (cancel,
// with the reader visit's id), when another book is opened, and when the reader jumps to a page the run won't reach
// soon (a new run starts from there; pages already done stay cached). The run's temp dir is removed when it ends;
// the temp root is swept at startup.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const sharp = require('sharp');

const BIN = path.join(__dirname, 'bin', 'k4ksr');
const MODEL = path.join(__dirname, 'models', 'fdatm2_detail_512.mlmodelc'); // IllustrationJaNai V3detail FDAT-M 2x
const MODEL_ID = 'fdatm2_detail';

function create(opts) {
  const {
    fetchPage,                          // async (bookId, pageNumber) => Buffer, the original from Komga
    log = console.log,
    cacheDir = path.join(os.homedir(), 'Library', 'Caches', 'k4k', 'sr'),
    cacheMaxMB = 1000,                  // ~950 pages (~1.05 MB each), 4-5 volumes: a run fills a whole book
    maxFootprintGB = 4,                 // k4ksr's own watchdog; measured peak 0.80 GB with k4k (2026-12-18)
    maxShortEdge = 1200,                // eligible: short edge under this ...
    maxInputMP = 6,                     // ... and at most this many megapixels (long webtoon strips stay out)
    waitAhead = 2,                      // a page at most this many places ahead in the run is waited for; further: restart
    fetchConcurrency = 4,
  } = opts;
  const eligible = (w, h) => !!(w && h) && Math.min(w, h) < maxShortEdge && w * h <= maxInputMP * 1e6;
  const available = fs.existsSync(BIN) && fs.existsSync(MODEL);
  const outDir = path.join(cacheDir, MODEL_ID);
  const tmpRoot = path.join(cacheDir, 'tmp');
  if (available) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.mkdirSync(tmpRoot, { recursive: true });
  }

  const key = (book, page) => `${book}_${page}`;
  const cached = (book, page) => path.join(outDir, `${key(book, page)}.jpg`);
  const skips = new Map();              // key -> why a page is served as it is (large on download, unreadable)
  const stats = { runs: 0, pages: 0, failed: 0, cancelled: 0, restarts: 0, cacheHits: 0, lastRun: null };
  let run = null;                       // the registry: the one run in progress

  function wait(r, n) {
    return new Promise((resolve) => { if (!r.waiters.has(n)) r.waiters.set(n, []); r.waiters.get(n).push(resolve); });
  }
  function answer(r, n, result) { (r.waiters.get(n) || []).forEach((f) => f(result)); r.waiters.delete(n); }

  // The same size rule on the image as downloaded (Komga's numbers could be missing or stale).
  async function qualifies(buf) {
    const meta = await sharp(buf, { failOn: 'none' }).metadata();
    if (!meta.width || !meta.height) return 'unreadable';
    return eligible(meta.width, meta.height) ? null : `large (${meta.width}x${meta.height})`;
  }

  function startRun(book, from, pages, rid, carry) {
    // The whole chapter, from the reader's page outwards: that page, the next 2, then forward and back alternately,
    // nearest first (10, 11, 12, 9, 13, 8, 14, 7 ...). Reading forward stays ahead, and going back is soon instant too.
    const todo = (p) => eligible(p.width, p.height) && !skips.has(key(book, p.number)) && !fs.existsSync(cached(book, p.number));
    const fwd = pages.filter((p) => p.number > from && todo(p)).map((p) => p.number).sort((a, b) => a - b);
    const back = pages.filter((p) => p.number < from && todo(p)).map((p) => p.number).sort((a, b) => b - a);
    const here = pages.find((p) => p.number === from);
    const order = [...(here && todo(here) ? [from] : []), ...fwd.splice(0, 2)];
    while (fwd.length || back.length) { if (fwd.length) order.push(fwd.shift()); if (back.length) order.push(back.shift()); }
    if (!order.length) return null;
    const tmp = fs.mkdtempSync(path.join(tmpRoot, 'run-'));
    const input = (n) => path.join(tmp, `${key(book, n)}.img`);
    const r = { book, rid, order, next: 0, done: new Set(), waiters: carry || new Map(), tmp, t0: Date.now(), ended: false, killed: null };
    r.proc = spawn(BIN, ['--model', MODEL, '--out', path.join(tmp, 'out'), '--units', 'gpu', '--format', 'jpg', '--quality', '0.92',
      '--max-footprint-gb', String(maxFootprintGB), '--max-input-mp', String(maxInputMP), '--wait-for-inputs', '30',
      ...order.map(input)]);
    const byInput = new Map(order.map((n) => [input(n), n]));
    let buf = '', err = '', model = null;
    r.proc.stdout.on('data', (d) => {
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let ev; try { ev = JSON.parse(line); } catch (e) { continue; }
        if (ev.event === 'model') model = ev;
        const n = byInput.get(ev.image);
        if (n === undefined) continue;
        r.next++;
        if (ev.event === 'page') {
          fs.renameSync(ev.output, cached(book, n)); r.done.add(n); stats.pages++;
          answer(r, n, { file: cached(book, n), info: `${MODEL_ID} ${ev.in.join('x')}->${ev.out.join('x')} ${Math.round(ev.total_ms)} ms` });
        } else if (ev.event === 'error') {
          if (!skips.has(key(book, n))) stats.failed++;
          answer(r, n, { skipped: skips.get(key(book, n)) || ev.error });
        }
      }
    });
    r.proc.stderr.on('data', (d) => { err += d; });
    r.proc.on('close', (code) => {
      r.ended = true;
      for (const n of [...r.waiters.keys()]) answer(r, n, { skipped: r.killed || `k4ksr exit ${code}` });
      fs.rmSync(tmp, { recursive: true, force: true });
      if (run === r) run = null;
      stats.lastRun = { book, pages: r.done.size, of: order.length, ms: Date.now() - r.t0, load_ms: model && model.load_ms,
                        exit: code, ended: r.killed || 'finished', at: new Date().toISOString() };
      if (code !== 0 && !r.killed) log(`SR run failed (exit ${code}): ${err.trim().split('\n').slice(-2).join(' | ')}`);
      sweepCache();
    });
    // Feed the originals in reading order, a few downloads at a time; each lands by rename so k4ksr never reads half a
    // file. A page that turns out large on download gets an empty file: k4ksr can't decode it and moves on.
    (async () => {
      let i = 0;
      const land = (n, b) => { fs.writeFileSync(input(n) + '.part', b); fs.renameSync(input(n) + '.part', input(n)); };
      const worker = async () => {
        while (i < order.length && !r.ended) {
          const n = order[i++];
          try {
            const b = await fetchPage(book, n);
            const why = await qualifies(b);
            if (why) { if (skips.size > 50000) skips.clear(); skips.set(key(book, n), why); }
            if (!r.ended) land(n, why ? Buffer.alloc(0) : b);
          } catch (e) {
            try { if (!r.ended) land(n, Buffer.alloc(0)); } catch (e2) { /* the run ended meanwhile */ }
          }
        }
      };
      await Promise.all(Array.from({ length: fetchConcurrency }, worker));
    })();
    stats.runs++;
    run = r;
    return r;
  }

  function kill(why) {
    if (!run) return;
    const r = run; run = null;
    r.killed = why; r.proc.kill('SIGKILL');
  }

  // The page the reader asked for. pages: Komga's page list ({ number, width, height }); rid: the reader visit's id.
  async function page(book, n, pages, rid) {
    const info = pages.find((p) => p.number === n);
    if (!info || !eligible(info.width, info.height)) return { skipped: info ? `large (${info.width}x${info.height})` : 'no such page' };
    if (skips.has(key(book, n))) return { skipped: skips.get(key(book, n)) };
    const f = cached(book, n);
    if (fs.existsSync(f)) { stats.cacheHits++; const now = new Date(); fs.utimes(f, now, now, () => {}); return { file: f, info: `${MODEL_ID} cached` }; }
    if (run && run.book === book) {
      if (rid) run.rid = rid;                                // a reload of the same book takes the run over
      const at = run.order.indexOf(n);
      if (at >= 0 && at - run.next <= waitAhead) return wait(run, n);
      // Out of the run's reach (far ahead of where it is in its order, or already passed and failed): restart from
      // this page, keeping whoever waits.
      const carry = run.waiters; run.waiters = new Map(); kill('restarted'); stats.restarts++;
      const r = startRun(book, n, pages, rid, carry);
      return r ? wait(r, n) : { skipped: 'nothing to do' };
    }
    if (run) { kill('another book'); stats.cancelled++; }
    const r = startRun(book, n, pages, rid);
    return r ? wait(r, n) : { skipped: 'nothing to do' };
  }

  // The reader left the book (its pagehide beacon): kill the run if it is still that visit's.
  function cancel(book, rid) {
    if (run && run.book === book && (!rid || run.rid === rid)) { kill('reader left'); stats.cancelled++; return true; }
    return false;
  }

  // Keep the disk cache under cacheMaxMB: least recently used first (a cache hit refreshes a file's date).
  let lastSweep = 0;
  function sweepCache() {
    if (Date.now() - lastSweep < 60000) return;
    lastSweep = Date.now();
    try {
      const files = fs.readdirSync(outDir).map((f) => { const p = path.join(outDir, f), s = fs.statSync(p); return { p, size: s.size, t: s.mtimeMs }; });
      let total = files.reduce((a, f) => a + f.size, 0);
      for (const f of files.sort((a, b) => a.t - b.t)) {
        if (total <= cacheMaxMB * 1048576) break;
        fs.rmSync(f.p, { force: true }); total -= f.size;
      }
    } catch (e) { log(`SR cache sweep: ${e.message}`); }
  }

  function status() {
    return { available, model: MODEL_ID, maxShortEdge, maxInputMP,
             run: run && { book: run.book, pid: run.proc.pid, done: run.done.size, of: run.order.length, next: run.order[run.next] || null,
                           waiting: [...run.waiters.keys()], seconds: Math.round((Date.now() - run.t0) / 100) / 10 },
             ...stats };
  }

  return { available, page, cancel, status, eligible, gate: { maxShortEdge, maxInputMP } };
}

module.exports = { create };
