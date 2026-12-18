const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
const express = require('express');
const fetch = require('node-fetch');
const sharp = require('sharp');
const config = require('./config');
const srModule = require('./sr/sr');
const app = express();

const KOMGA_API = config.KOMGA_API;
const TOKEN = config.TOKEN;
const VERBOSE_LOGS = config.VERBOSE_LOGS || false;
const SLOW_REQUEST_THRESHOLD = config.SLOW_REQUEST_THRESHOLD || 1000;
// Super resolution for the enhanced tier (sr/): needs sr/bin/k4ksr (sr/build.sh) and the model in sr/models/.
const SR = srModule.create({
  fetchPage: async (bookId, n) => (await fetchKomgaBinary(`/books/${bookId}/pages/${n}`)).buffer(),
  log: (m) => console.log(`[${new Date().toISOString()}] ${m}`),
  ...(config.SR || {})
});

// Unified logging function
// isDebug: true for debug level, false for info level
function log(message, isDebug = false) {
  if (isDebug && !VERBOSE_LOGS) {
    return; // Skip debug logs if verbose logging is disabled
  }
  console.log(`[${new Date().toISOString()}] ${message}`);
}

// Slow request reporting middleware
function slowRequestReporter(req, res, next) {
  const startTime = Date.now();

  // Override res.end to capture when the response finishes
  const originalEnd = res.end;
  res.end = function(...args) {
    const duration = Date.now() - startTime;

    if (duration > SLOW_REQUEST_THRESHOLD) {
      // Always log slow requests, regardless of verbose setting
      log(`SLOW REQUEST: ${req.method} ${req.originalUrl} from ${req.ip} took ${duration}ms (threshold: ${SLOW_REQUEST_THRESHOLD}ms)`);
    }

    originalEnd.apply(this, args);
  };

  next();
}

// Access log for device testing: ACCESS_LOG=1 logs every request (client, status, bytes, time until the
// last byte was handed to the network). Off by default.
if (process.env.ACCESS_LOG === '1') {
  app.use((req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      const bytes = res.getHeader('Content-Length') || '-';
      log(`ACCESS ${req.ip} ${req.method} ${req.originalUrl} ${res.statusCode} ${bytes}B ${ms.toFixed(0)}ms`);
    });
    next();
  });
}

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
// gzip for generated responses (HTML pages, JSON). Long lists are mostly repeated markup: a large library
// page is 290 KB, 39 KB gzipped. Static files and images are streamed and not touched.
app.use((req, res, next) => {
  const send = res.send;
  res.send = function (body) {
    if (typeof body === 'string' && body.length > 1024 && !this.get('Content-Encoding') &&
        /\bgzip\b/.test(req.get('Accept-Encoding') || '')) {
      if (!this.get('Content-Type')) this.type('html');
      this.set('Content-Encoding', 'gzip');
      this.vary('Accept-Encoding');
      return send.call(this, zlib.gzipSync(body));
    }
    return send.call(this, body);
  };
  next();
});

// Static files: views link them as asset('<file>'), /static/<file>?v=<hash of public/ at startup>, cached
// for a year; a changed file gets a new URL at the next restart (restart after editing public/).
const PUBLIC_DIR = path.join(__dirname, 'public');
const ASSET_VERSION = (() => {
  const hash = crypto.createHash('sha1');
  for (const file of fs.readdirSync(PUBLIC_DIR).sort()) {
    const full = path.join(PUBLIC_DIR, file);
    if (fs.statSync(full).isFile()) hash.update(file).update(fs.readFileSync(full));
  }
  return hash.digest('hex').slice(0, 10);
})();
app.locals.asset = (file) => `/static/${file}?v=${ASSET_VERSION}`;
app.use('/static', express.static(PUBLIC_DIR, {
  setHeaders: (res) => {
    if (res.req.query.v === ASSET_VERSION) res.set('Cache-Control', 'public, max-age=31536000, immutable');
  }
}));

// Parse JSON bodies for API requests
app.use(express.json());

// Add slow request reporting middleware
app.use(slowRequestReporter);

// Device context: e-ink detection, the browser's viewport and the UI tier.
//
// Every page loads /static/vp.js, which keeps the viewport in the cookie k4k_vp
// ("<width>x<height>@<dpr>_<screenWidth>x<screenHeight>", CSS px). A cookie, not a header:
// <img> loads and page navigations can't carry custom headers, and they need it most.
//
// res.locals for every view and route:
//   tier      'basic'          Kindle's own browser (every Kindle, Scribe included): ES5, greyscale, no covers
//             'enhanced-eink'  any other e-ink browser (Android e-ink tablets, Kobo, ...): e-ink theme, full features
//             'enhanced'       every other browser: the full UI with blur and coloured backgrounds
//   viewport  { width, height, dpr, screenWidth, screenHeight } or null (first visit, no JS)
//   isEink    tier !== 'enhanced' (the e-ink theme); isKindle is the same flag, kept for the existing views
// The owner switches tiers from the menu: /tier/:tier stores the choice in the cookie k4k_tier, which
// wins over detection. A cookie, not localStorage: the server renders the page and must see it.
const TIERS = ['basic', 'enhanced-eink', 'enhanced'];
// Kindle e-reader browsers say "Kindle"; Fire tablets (LCD, Silk browser) are not e-ink.
const KINDLE_UA = /kindle/i;
const FIRE_UA = /silk/i;
const EINK_UA = /e-ink|eink|kobo|nook|boox|onyx|remarkable|supernote/i;

function readCookie(req, name) {
  const match = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
  if (!match) return null;
  try { return decodeURIComponent(match[1]); } catch (e) { return null; }
}

function customEinkPattern(pattern, userAgent) {
  if (typeof pattern !== 'string' || !pattern) return false;
  const regex = pattern.match(/^\/(.+)\/([a-z]*)$/); // "/pattern/flags"
  if (regex) {
    try {
      return new RegExp(regex[1], regex[2]).test(userAgent);
    } catch (e) {
      log(`Invalid regex pattern in CUSTOM_EINK_UA_PATTERNS: ${pattern}`);
      return false;
    }
  }
  return userAgent.toLowerCase().includes(pattern.toLowerCase());
}

function detectTier(userAgent) {
  if (KINDLE_UA.test(userAgent) && !FIRE_UA.test(userAgent)) return 'basic';
  if (EINK_UA.test(userAgent)) return 'enhanced-eink';
  if ((config.CUSTOM_EINK_UA_PATTERNS || []).some((p) => customEinkPattern(p, userAgent))) return 'enhanced-eink';
  return 'enhanced';
}

function parseViewport(value) {
  const m = /^(\d{1,5})x(\d{1,5})@(\d{1,2}(?:\.\d{1,3})?)(?:_(\d{1,5})x(\d{1,5}))?$/.exec(value || '');
  if (!m) return null;
  const vp = {
    width: +m[1], height: +m[2], dpr: +m[3],
    screenWidth: m[4] ? +m[4] : null, screenHeight: m[5] ? +m[5] : null
  };
  if (!vp.width || !vp.height || vp.dpr < 0.5 || vp.dpr > 8) return null;
  return vp;
}


// One log line when a client is first seen or its viewport or tier changes, not per request.
const seenClients = new Map();
function logClientChange(req, userAgent, viewport, tier, override) {
  const key = `${req.ip}|${userAgent}`;
  const vp = viewport
    ? `${viewport.width}x${viewport.height}@${viewport.dpr}` +
      (viewport.screenWidth ? ` screen=${viewport.screenWidth}x${viewport.screenHeight}` : '')
    : 'unknown';
  const state = `tier=${tier}${override ? ' (override)' : ''} viewport=${vp}`;
  if (seenClients.get(key) === state) return;
  if (seenClients.size > 500) seenClients.clear();
  seenClients.set(key, state);
  log(`Client ${req.ip}: ${state} ua="${userAgent}"`);
}

function deviceContext(req, res, next) {
  const userAgent = req.get('User-Agent') || '';
  const viewport = parseViewport(readCookie(req, 'k4k_vp'));
  const override = readCookie(req, 'k4k_tier');
  const detectedTier = detectTier(userAgent);
  const tier = TIERS.includes(override) ? override : detectedTier;

  res.locals.tier = tier;
  res.locals.viewport = viewport;
  res.locals.isEink = tier !== 'enhanced';
  res.locals.isKindle = res.locals.isEink;
  res.locals.detectedTier = detectedTier;
  // The tier chosen through /tier/:tier, or null when detected (the menu shows which).
  res.locals.tierOverride = TIERS.includes(override) ? override : null;
  // Cover thumbnails on enhanced-eink and enhanced; basic stays light.
  res.locals.showCovers = tier !== 'basic';
  // 'kindle-mode' (the e-ink theme) on e-ink tiers, plus 'tier-<tier>'.
  res.locals.bodyClass = (res.locals.isEink ? 'kindle-mode ' : '') + 'tier-' + tier;
  // The query the reader adds to page URLs: on the basic tier the viewport in device pixels (the page comes
  // back transcoded to fit it); nothing elsewhere, or before vp.js has reported a viewport.
  // Enhanced tier with super resolution switched on (cookie k4k_sr, menu): page URLs carry ?sr=1, so the browser
  // caches the enhanced and the original page apart.
  res.locals.srAvailable = SR.available;
  res.locals.srOn = SR.available && tier === 'enhanced' && readCookie(req, 'k4k_sr') === '1';
  res.locals.pageQuery = tier === 'basic' && viewport
    ? `?w=${Math.round(viewport.width * viewport.dpr)}&h=${Math.round(viewport.height * viewport.dpr)}`
    : res.locals.srOn ? '?sr=1' : '';
  // Text for e-ink, symbol or emoji elsewhere: e-ink fonts lack many of them.
  res.locals.ui = (fancy, plain) => (res.locals.isEink ? plain : fancy);
  res.locals.userAgent = userAgent;

  if (!req.path.startsWith('/static/')) logClientChange(req, userAgent, viewport, tier, TIERS.includes(override));
  next();
}

app.use(deviceContext);

// Back to the page a menu link was clicked on (Referer), on this site only.
function backTo(req) {
  let target = '/';
  try {
    const url = new URL(req.get('Referer') || '/', `http://${req.get('Host')}`);
    if (url.host === req.get('Host')) target = url.pathname + url.search;
  } catch (e) { /* keep "/" */ }
  return target;
}

// Super resolution on/off for this browser (enhanced tier): /sr/on, /sr/off.
app.get('/sr/:state', (req, res) => {
  const { state } = req.params;
  if (state === 'on') res.append('Set-Cookie', 'k4k_sr=1; Path=/; Max-Age=31536000; SameSite=Lax');
  else if (state === 'off') res.append('Set-Cookie', 'k4k_sr=; Path=/; Max-Age=0; SameSite=Lax');
  else return res.status(404).render('error', { error: 'Page not found' });
  res.redirect(backTo(req));
});
app.get('/api/sr/status', (req, res) => res.json(SR.status()));
// The reader is leaving a book (pagehide beacon): stop that visit's run.
app.post('/api/sr/cancel/:bookId', (req, res) => {
  const rid = /^[0-9a-f]{12}$/.test(req.query.r || '') ? req.query.r : null;
  res.json({ cancelled: rid ? SR.cancel(req.params.bookId, rid) : false });
});

// Tier override for this browser (a menu link, or testing): /tier/basic|enhanced-eink|enhanced, /tier/auto clears it.
app.get('/tier/:tier', (req, res) => {
  const { tier } = req.params;
  if (tier === 'auto') {
    res.append('Set-Cookie', 'k4k_tier=; Path=/; Max-Age=0; SameSite=Lax');
  } else if (TIERS.includes(tier)) {
    res.append('Set-Cookie', `k4k_tier=${tier}; Path=/; Max-Age=31536000; SameSite=Lax`);
  } else {
    return res.status(404).render('error', { error: 'Page not found' });
  }
  res.redirect(backTo(req));
});

// Route ids go into Komga URLs. Komga ids are alphanumeric; anything else (e.g. "..%2Fusers")
// skips the route and ends in the 404 handler, so it never reaches Komga.
const KOMGA_ID = /^[A-Za-z0-9]+$/;
['libId', 'seriesId', 'bookId'].forEach((name) => {
  app.param(name, (req, res, next, value) => (KOMGA_ID.test(value) ? next() : next('route')));
});
app.param('pageNumber', (req, res, next, value) => (/^\d+$/.test(value) ? next() : next('route')));

// Sort orders the views offer; any other value falls back to the default.
const SERIES_SORTS = new Set([
  'metadata.titleSort,asc', 'metadata.titleSort,desc', 'created,desc', 'created,asc',
  'lastModified,desc', 'booksCount,desc', 'booksCount,asc'
]);
const BOOK_SORTS = new Set(['metadata.numberSort,asc', 'metadata.numberSort,desc']);

// JSON for an inline <script>: escape what could close the element or break JS parsing
// (metadata such as a title containing "</script>").
app.locals.scriptJson = (value) => JSON.stringify(value)
  .replace(/[<>&\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// Fetch JSON helper
async function fetchKomga(endpoint, options = {}) {
  const url = `${KOMGA_API}${endpoint}`;
  const headers = {
    'X-API-Key': TOKEN,
    'Accept': 'application/json',
    ...options.headers
  };

  try {
    const response = await fetch(url, { ...options, headers });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    return await response.json();
  } catch (error) {
    console.error(`Komga API Error (${endpoint}):`, error.message);
    throw error;
  }
}

// Fetch with POST for books/list endpoint
async function fetchKomgaPost(endpoint, body = {}, options = {}) {
  const url = `${KOMGA_API}${endpoint}`;
  const headers = {
    'X-API-Key': TOKEN,
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    ...options.headers
  };

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      ...options
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    return await response.json();
  } catch (error) {
    console.error(`Komga POST API Error (${endpoint}):`, error.message);
    throw error;
  }
}

// Fetch binary data (images) helper
async function fetchKomgaBinary(endpoint, options = {}) {
  const url = `${KOMGA_API}${endpoint}`;
  const headers = {
    'X-API-Key': TOKEN,
    'Accept': 'image/jpeg',
    ...options.headers
  };

  try {
    const response = await fetch(url, { ...options, headers });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    return response;
  } catch (error) {
    console.error(`Komga Binary API Error (${endpoint}):`, error.message);
    throw error;
  }
}

// Routes

// 1. GET / → list all libraries and recently section
app.get('/', async (req, res) => {
  try {
    const libraries = await fetchKomga('/libraries');

    // Fetch series count for each library
    const librariesWithCounts = await Promise.all(
      (libraries.content || libraries).map(async (library) => {
        try {
          const seriesResponse = await fetchKomga(`/series?library_id=${library.id}&size=0`);
          return {
            ...library,
            seriesCount: seriesResponse.totalElements || seriesResponse.length || 0
          };
        } catch (error) {
          console.warn(`Failed to fetch series count for library ${library.name}:`, error.message);
          return {
            ...library,
            seriesCount: 0
          };
        }
      })
    );

    // Fetch recently data
    let keepReading = [];
    let onDeck = [];

    try {
      // Keep Reading: books with read progress, sorted by read date desc
      // Use the same format as the official web app
      const libraryIds = librariesWithCounts.map(lib => lib.id);
      const keepReadingBody = {
        condition: {
          allOf: [
            {
              anyOf: libraryIds.map(libId => ({
                libraryId: { operator: "is", value: libId }
              }))
            },
            {
              readStatus: { operator: "is", value: "IN_PROGRESS" }
            }
          ]
        }
      };

      const keepReadingResponse = await fetchKomgaPost('/books/list?size=10&sort=readProgress.readDate,desc', keepReadingBody);
      keepReading = keepReadingResponse.content || [];
    } catch (error) {
      console.warn('Failed to fetch keep reading books:', error.message);
    }

    try {
      // On Deck: first unread book of series with at least one book read
      const libraryIds = librariesWithCounts.map(lib => lib.id);
      const libraryParams = libraryIds.map(id => `library_id=${id}`).join('&');
      const onDeckResponse = await fetchKomga(`/books/ondeck?size=10&${libraryParams}`);
      onDeck = onDeckResponse.content || [];
    } catch (error) {
      console.warn('Failed to fetch on deck books:', error.message);
    }

    res.render('libraries', {
      libraries: librariesWithCounts,
      keepReading,
      onDeck
    });
  } catch (error) {
    res.status(500).render('error', { error: 'Failed to load libraries' });
  }
});

// 2. GET /library/:libId → list series in a library
app.get('/library/:libId', async (req, res) => {
  try {
    const { libId } = req.params;
    const sort = SERIES_SORTS.has(req.query.sort) ? req.query.sort : '';

    const library = await fetchKomga(`/libraries/${libId}`);
    const sortParam = sort ? `&sort=${sort}` : '';
    const series = await fetchKomga(`/series?library_id=${libId}&size=1000${sortParam}`);
    res.render('series', {
      library,
      series: series.content || series,
      libId,
      currentSort: sort
    });
  } catch (error) {
    res.status(500).render('error', { error: 'Failed to load series' });
  }
});

// The book to continue in a series: the in-progress book read most recently; otherwise the first unread book
// after the last finished one (by number), or the first unread book at all; null when everything is read.
function findContinueBook(books) {
  const readAt = (b) => new Date(b.readProgress.readDate || b.readProgress.lastModified || 0).getTime();
  const inProgress = books.filter((b) => b.readProgress && !b.readProgress.completed);
  if (inProgress.length) return inProgress.sort((a, b) => readAt(b) - readAt(a))[0];
  const byNumber = books.slice().sort((a, b) => (a.metadata.numberSort || 0) - (b.metadata.numberSort || 0));
  let lastDone = -1;
  byNumber.forEach((b, i) => { if (b.readProgress && b.readProgress.completed) lastDone = i; });
  const unread = (b) => !b.readProgress;
  return byNumber.slice(lastDone + 1).find(unread) || byNumber.find(unread) || null;
}

// 3. GET /series/:seriesId → list books in a series
app.get('/series/:seriesId', async (req, res) => {
  try {
    const { seriesId } = req.params;
    const sort = BOOK_SORTS.has(req.query.sort) ? req.query.sort : 'metadata.numberSort,asc';

    const series = await fetchKomga(`/series/${seriesId}`);
    const books = await fetchKomga(`/series/${seriesId}/books?size=1000&sort=${sort}`);
    const bookList = books.content || books;
    res.render('books', {
      series,
      books: bookList,
      seriesId,
      currentSort: sort,
      continueBook: findContinueBook(bookList)
    });
  } catch (error) {
    res.status(500).render('error', { error: 'Failed to load books' });
  }
});

// 4. GET /book/:bookId → fetch pages list, render first page
app.get('/book/:bookId', async (req, res) => {
  try {
    const { bookId } = req.params;
    const { page } = req.query;
    const book = await fetchKomga(`/books/${bookId}`);
    const pages = await fetchKomga(`/books/${bookId}/pages`);

    // Determine starting page based on URL parameter, read progress, or default to 1
    let initialPage = 1;

    if (page && !isNaN(page)) {
      // URL parameter takes priority
      const requestedPage = parseInt(page);
      if (requestedPage >= 1 && requestedPage <= pages.length) {
        initialPage = requestedPage;
        log(`Opening book ${bookId} at requested page ${initialPage}`, true);
      } else {
        log(`Invalid page ${requestedPage} requested, using page 1`, true);
      }
    } else if (book.readProgress && book.readProgress.page) {
      // Fall back to read progress
      initialPage = book.readProgress.page;
      log(`Resuming book ${bookId} from page ${initialPage}`, true);
    } else {
      log(`Starting book ${bookId} from page 1`, true);
    }

    // Super resolution: only pages under the size gate get ?sr=1 (the same rule the server and k4ksr apply).
    // Each reader visit gets an id (r=) on its page URLs and in its leave beacon, so a beacon from a page being left
    // can only cancel the run that visit started, never the run a reload just started.
    const srPage = (n) => { const p = pages[n - 1]; return !!(p && SR.eligible(p.width, p.height)); };
    const srRid = res.locals.srOn ? crypto.randomBytes(6).toString('hex') : null;
    const srQuery = srRid ? `?sr=1&r=${srRid}` : null;
    res.render('pages', {
      book,
      pages,
      bookId,
      pageQuery: srQuery || res.locals.pageQuery,
      pageQueryFor: (n) => (srQuery ? (srPage(n) ? srQuery : '') : res.locals.pageQuery),
      srGate: srRid ? { ...SR.gate, rid: srRid } : null,
      initialPage: initialPage,
      totalPages: pages.length
    });
  } catch (error) {
    res.status(500).render('error', { error: 'Failed to load book pages' });
  }
});

// Series search: GET /search?q=<text>[&library=<libId>]. Komga's own full-text search of series.
const SEARCH_MAX_LENGTH = 100;
app.get('/search', async (req, res) => {
  const q = (typeof req.query.q === 'string' ? req.query.q : '').trim().slice(0, SEARCH_MAX_LENGTH);
  const libId = typeof req.query.library === 'string' && KOMGA_ID.test(req.query.library)
    ? req.query.library : null;
  try {
    // An unknown library id widens the search to all libraries instead of failing.
    const library = libId ? await fetchKomga(`/libraries/${libId}`).catch(() => null) : null;
    let series = [];
    let total = 0;
    if (q) {
      const libraryParam = library ? `&library_id=${library.id}` : '';
      const result = await fetchKomga(`/series?search=${encodeURIComponent(q)}&size=100${libraryParam}`);
      series = result.content || [];
      total = result.totalElements || series.length;
    }
    res.render('search', { q, library, series, total });
  } catch (error) {
    res.status(500).render('error', { error: 'Search failed' });
  }
});

// Recently section routes

// Keep Reading books
app.get('/recently/keep-reading', async (req, res) => {
  try {
    // Get all libraries first to build the condition
    const libraries = await fetchKomga('/libraries');
    const libraryIds = (libraries.content || libraries).map(lib => lib.id);

    const keepReadingBody = {
      condition: {
        allOf: [
          {
            anyOf: libraryIds.map(libId => ({
              libraryId: { operator: "is", value: libId }
            }))
          },
          {
            readStatus: { operator: "is", value: "IN_PROGRESS" }
          }
        ]
      }
    };

    const keepReadingResponse = await fetchKomgaPost('/books/list?size=50&sort=readProgress.readDate,desc', keepReadingBody);
    const keepReading = keepReadingResponse.content || [];

    res.render('recently', {
      title: 'Keep Reading',
      books: keepReading,
      type: 'keep-reading'
    });
  } catch (error) {
    res.status(500).render('error', { error: 'Failed to load keep reading books' });
  }
});

// On Deck books
app.get('/recently/on-deck', async (req, res) => {
  try {
    // Get all libraries first to build the library_id parameters
    const libraries = await fetchKomga('/libraries');
    const libraryIds = (libraries.content || libraries).map(lib => lib.id);
    const libraryParams = libraryIds.map(id => `library_id=${id}`).join('&');

    const onDeckResponse = await fetchKomga(`/books/ondeck?size=50&${libraryParams}`);
    const onDeck = onDeckResponse.content || [];

    res.render('recently', {
      title: 'On Deck',
      books: onDeck,
      type: 'on-deck'
    });
  } catch (error) {
    res.status(500).render('error', { error: 'Failed to load on deck books' });
  }
});

// API proxy endpoints for client-side navigation

// Cover thumbnails (Komga's poster images), streamed through untouched.
// Komga sends an ETag; it is passed on both ways so a revalidation costs a 304, not the image.
const THUMBNAIL_MAX_AGE = 7 * 24 * 3600;
async function proxyKomgaThumbnail(endpoint, req, res) {
  const headers = { 'X-API-Key': TOKEN, 'Accept': 'image/*' };
  if (req.get('If-None-Match')) headers['If-None-Match'] = req.get('If-None-Match');
  let upstream;
  try {
    upstream = await fetch(`${KOMGA_API}${endpoint}`, { headers });
  } catch (error) {
    console.error(`Komga thumbnail error (${endpoint}):`, error.message);
    return res.status(502).end();
  }
  const type = upstream.headers.get('content-type') || '';
  if (upstream.status === 304) {
    if (upstream.headers.get('etag')) res.set('ETag', upstream.headers.get('etag'));
    res.set('Cache-Control', `public, max-age=${THUMBNAIL_MAX_AGE}`);
    upstream.body.resume();
    return res.status(304).end();
  }
  if (!upstream.ok || !type.startsWith('image/')) {
    upstream.body.resume();
    if (upstream.status !== 404) {
      console.error(`Komga thumbnail error (${endpoint}): HTTP ${upstream.status} ${type}`);
    }
    return res.status(upstream.status === 404 ? 404 : 502).end();
  }
  res.set('Content-Type', type);
  if (upstream.headers.get('content-length')) res.set('Content-Length', upstream.headers.get('content-length'));
  if (upstream.headers.get('etag')) res.set('ETag', upstream.headers.get('etag'));
  res.set('Cache-Control', `public, max-age=${THUMBNAIL_MAX_AGE}`);
  upstream.body.on('error', (error) => {
    console.error(`Komga thumbnail stream error (${endpoint}):`, error.message);
    res.destroy(error);
  });
  // The browser went away (scrolled past, page left): stop reading from Komga.
  res.on('close', () => { if (!res.writableFinished) upstream.body.destroy(); });
  upstream.body.pipe(res);
}

app.get('/api/series/:seriesId/thumbnail', (req, res) =>
  proxyKomgaThumbnail(`/series/${req.params.seriesId}/thumbnail`, req, res));
app.get('/api/books/:bookId/thumbnail', (req, res) =>
  proxyKomgaThumbnail(`/books/${req.params.bookId}/thumbnail`, req, res));

// Get page image
// Basic tier (Kindle) page images: the reader asks for ?w=&h= (its viewport in device pixels) and gets the page
// as 8-bit greyscale JPEG fitted inside that box, down or up, so it shows point-to-point and the device never
// scales it. The device's own software dithers it; no quantization here. Other tiers get the original.
const PAGE_BOX_MIN = 200;
const PAGE_BOX_MAX = 4000;
const PAGE_JPEG_QUALITY = 90;
const PAGE_CACHE_MAX = 60; // transcoded pages kept in memory (~250 KB each): page-backs and preloads
const pageCache = new Map();
const pageInflight = new Map();

function pageBox(query) {
  const w = Number(query.w);
  const h = Number(query.h);
  const ok = (n) => Number.isInteger(n) && n >= PAGE_BOX_MIN && n <= PAGE_BOX_MAX;
  return ok(w) && ok(h) ? { w, h } : null;
}

async function transcodePage(bookId, pageNumber, box) {
  const key = `${bookId}/${pageNumber}/${box.w}x${box.h}`;
  if (pageCache.has(key)) {
    const hit = pageCache.get(key);
    pageCache.delete(key);
    pageCache.set(key, hit); // most recently used last
    return hit;
  }
  if (pageInflight.has(key)) return pageInflight.get(key);
  const job = (async () => {
    const upstream = await fetchKomgaBinary(`/books/${bookId}/pages/${pageNumber}`);
    const original = await upstream.buffer();
    const { data, info } = await sharp(original, { failOn: 'none' })
      .resize(box.w, box.h, { fit: 'inside', kernel: 'lanczos3' })
      .toColourspace('b-w')
      .jpeg({ quality: PAGE_JPEG_QUALITY })
      .toBuffer({ resolveWithObject: true });
    const result = { data, width: info.width, height: info.height };
    pageCache.set(key, result);
    while (pageCache.size > PAGE_CACHE_MAX) pageCache.delete(pageCache.keys().next().value);
    return result;
  })();
  pageInflight.set(key, job);
  try {
    return await job;
  } finally {
    pageInflight.delete(key);
  }
}

// Komga's page list per book ({ number, width, height }): the super-resolution size gate and look-ahead use it.
const pagesInfoCache = new Map();
async function pagesInfo(bookId) {
  if (!pagesInfoCache.has(bookId)) {
    const pages = await fetchKomga(`/books/${bookId}/pages`);
    if (pagesInfoCache.size > 2000) pagesInfoCache.clear();
    pagesInfoCache.set(bookId, pages.map((p) => ({ number: p.number, width: p.width, height: p.height })));
  }
  return pagesInfoCache.get(bookId);
}

app.get('/api/books/:bookId/pages/:pageNumber', async (req, res) => {
  const { bookId, pageNumber } = req.params;
  // Enhanced tier, super resolution on: the 2x clean-up of the page (or the original when it is already good).
  if (req.query.sr === '1' && SR.available) {
    try {
      const rid = /^[0-9a-f]{12}$/.test(req.query.r || '') ? req.query.r : null;
      const r = await SR.page(bookId, Number(pageNumber), await pagesInfo(bookId), rid);
      if (r.file) {
        res.set('Content-Type', 'image/jpeg');
        res.set('Cache-Control', 'public, max-age=3600');
        res.set('X-K4K-SR', r.info);
        return res.sendFile(r.file);
      }
      res.set('X-K4K-SR', r.skipped ? `original: ${r.skipped}` : `original: ${r.error}`);
    } catch (error) {
      console.error(`SR failed (${bookId}/${pageNumber}):`, error.message);
      res.set('X-K4K-SR', 'original: error');
    }
  }
  const box = pageBox(req.query);
  if (box) {
    try {
      const page = await transcodePage(bookId, pageNumber, box);
      res.set('Content-Type', 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=3600');
      res.set('X-K4K-Page', `${page.width}x${page.height} grey`);
      res.set('Content-Length', String(page.data.length));
      return res.end(page.data);
    } catch (error) {
      console.error(`Page transcode failed (${bookId}/${pageNumber} ${box.w}x${box.h}):`, error.message);
      // fall through to the original
    }
  }
  try {
    const response = await fetchKomgaBinary(`/books/${bookId}/pages/${pageNumber}`);

    // Forward headers
    res.set('Content-Type', response.headers.get('content-type'));
    res.set('Content-Length', response.headers.get('content-length'));
    res.set('Cache-Control', 'public, max-age=3600');

    // Pipe the image data
    response.body.pipe(res);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load page image' });
  }
});

// Get book info (for client-side navigation)
app.get('/api/books/:bookId', async (req, res) => {
  try {
    const { bookId } = req.params;
    const book = await fetchKomga(`/books/${bookId}`);
    res.json(book);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load book info' });
  }
});

// Update read progress
app.patch('/api/books/:bookId/read-progress', async (req, res) => {
  try {
    const { bookId } = req.params;
    const { page, completed } = req.body;

    const progressData = {};
    if (page !== undefined) progressData.page = page;
    if (completed !== undefined) progressData.completed = completed;

    const response = await fetch(`${KOMGA_API}/books/${bookId}/read-progress`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': TOKEN
      },
      body: JSON.stringify(progressData)
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    res.status(204).send(); // No content response like Komga API
  } catch (error) {
    console.error('Failed to update read progress:', error.message);
    res.status(500).json({ error: 'Failed to update read progress' });
  }
});

// Get next/previous book in series
app.get('/api/books/:bookId/next', async (req, res) => {
  try {
    const { bookId } = req.params;
    const nextBook = await fetchKomga(`/books/${bookId}/next`);
    res.json(nextBook);
  } catch (error) {
    res.status(404).json({ error: 'No next book found' });
  }
});

app.get('/api/books/:bookId/previous', async (req, res) => {
  try {
    const { bookId } = req.params;
    const prevBook = await fetchKomga(`/books/${bookId}/previous`);
    res.json(prevBook);
  } catch (error) {
    res.status(404).json({ error: 'No previous book found' });
  }
});

// TEMPORARY: Key spy endpoint for Kindle page turn button detection
app.post('/api/key-spy', async (req, res) => {
  try {
    const { keyCode, key, code, type, timestamp, userAgent } = req.body;

    console.log('🔍 KEY SPY EVENT:', {
      type: type,
      keyCode: keyCode,
      key: key,
      code: code,
      timestamp: new Date(timestamp).toISOString(),
      userAgent: userAgent || 'unknown'
    });

    res.status(200).json({ logged: true });
  } catch (error) {
    console.error('Key spy logging error:', error);
    res.status(500).json({ error: 'Failed to log key event' });
  }
});

// Client log endpoint for permission errors and other client-side issues
app.post('/api/client-log', async (req, res) => {
  try {
    const { level, type, message, context, userAgent, timestamp, url } = req.body;

    const logLevel = level || 'info';
    const logType = type || 'unknown';
    const logMessage = message || 'No message';
    const logContext = context || 'unknown';
    const logUrl = url || 'unknown';
    const logUserAgent = userAgent || 'unknown';

    // Format message using log() infrastructure
    if (logLevel === 'error') {
      log(`[client] [error] ${logMessage} (context: ${logContext}, url: ${logUrl}, userAgent: ${logUserAgent})`);
    } else {
      log(`[client] ${logMessage} (context: ${logContext}, url: ${logUrl})`, true);
    }

    res.status(200).json({ logged: true });
  } catch (error) {
    log(`[error] Client log endpoint error: ${error.message}`);
    res.status(500).json({ error: 'Failed to log client message' });
  }
});

// Error handling
app.use((req, res) => {
  res.status(404).render('error', { error: 'Page not found' });
});

app.use((err, req, res, next) => {
  console.error('Server error:', err);
  res.status(500).render('error', { error: 'Internal server error' });
});

const PORT = process.env.PORT || config.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  log(`Manga Reader running on http://localhost:${PORT}`);
  log(`Also accessible at http://<machine-IP>:${PORT}`);
  log(`Proxying Komga API: ${KOMGA_API}`);
});
