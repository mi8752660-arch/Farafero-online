// Vercel serverless function: /api/hq
// One read-only call that serves everything the HQ File needs, so the page
// never reaches a third-party origin from the browser (that is what failed
// with "Failed to fetch" on his phone).
//
// GET only. Token-gated: the caller sends the per-deployment token in the
// x-hq-token header. The token lives in public.hq_access, which only the
// service key can read. Without a matching token this answers 401 and never
// touches the orders table.
//
// Shape (fixed; the HQ reader depends on these names):
// {
//   at, catalogue:{total,active,outOfStock,categories:[{key,count}]},
//   orders:{count,last:{number,status,at,total,items:[{name,qty}]}},
//   sites:[{name,url,up}],
//   channels:{samir:[{id,title,link,at}], kids:[...]}
// }
// The newest order carries no customer name, phone or address: number, status,
// item names and quantities, total, time. One row, never a history.
// A block that fails comes back null instead of failing the whole call.
const crypto = require('crypto');

const SB = process.env.SUPABASE_URL || 'https://yoscwsjdiqprmchbmxvl.supabase.co';
const KEY = process.env.SUPABASE_SERVICE_KEY;
// The catalogue is public data: it is what the store itself shows every
// visitor, and this publishable key already ships inside the store page. The
// service key is read-only (service_ro) and holds no SELECT on public.products,
// so the catalogue read uses the public key and needs no new database grant.
const PUB = process.env.SUPABASE_ANON_KEY || 'sb_publishable_uPrm5l6Yw9U6nBiWQPWi7g_Ip634cKd';

const SITES = [
  { name: '\u0645\u062a\u062c\u0631 \u0641\u0631\u0641\u064a\u0631\u0648', url: 'https://farafero-online.vercel.app/' },
  { name: '\u0644\u0648\u062d\u0629 \u0625\u062f\u0627\u0631\u0629 \u0641\u0631\u0641\u064a\u0631\u0648', url: 'https://farafero-online.vercel.app/erp.html' },
  { name: 'opsbook', url: 'https://opsbook-erp-ten.vercel.app/' },
];

const CHANNELS = {
  samir: { id: 'UClq_W3Ps-yRs0GSm6rUyBgQ' },
  kids: { id: 'UCNMJcL1N183kl9SeqigWVOA' },
};

// The HQ File renders inside a per-revision iframe on *.instinctusercontent.com,
// sandboxed to an opaque origin, so the answer must be readable from any origin.
// That is safe here because the token, not the origin, is what unlocks the data.
function cors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'x-hq-token, content-type');
  res.setHeader('Access-Control-Max-Age', '600');
}

const WINDOW_MS = 60 * 1000;
const MAX_HITS = 60;
const hits = new Map();

let tokenCache = { token: '', at: 0 };
const cache = new Map();

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '');
  return fwd.split(',')[0].trim() || String((req.socket && req.socket.remoteAddress) || 'unknown');
}

function rateLimited(ip) {
  const now = Date.now();
  if (hits.size > 5000) hits.clear();
  const rec = hits.get(ip);
  if (!rec || now - rec.start > WINDOW_MS) {
    hits.set(ip, { start: now, n: 1 });
    return false;
  }
  rec.n += 1;
  return rec.n > MAX_HITS;
}

function sameToken(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length || x.length === 0) return false;
  return crypto.timingSafeEqual(x, y);
}

function sb(path) {
  return SB.replace(/\/+$/, '') + path;
}

// Best-effort cache: the page may poll, and the site probes and the channel
// feeds do not need to be re-fetched on every call.
async function cached(name, ttlMs, fn) {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  if (cache.size > 40) cache.clear();
  cache.set(name, { at: Date.now(), value });
  return value;
}

async function expectedToken() {
  if (tokenCache.token && Date.now() - tokenCache.at < 5 * 60 * 1000) return tokenCache.token;
  const r = await fetch(sb('/rest/v1/hq_access?select=token&id=eq.1&limit=1'), {
    headers: { apikey: KEY, Authorization: 'Bearer ' + KEY },
  });
  if (!r.ok) return '';
  const rows = await r.json();
  const t = Array.isArray(rows) && rows[0] ? String(rows[0].token || '') : '';
  if (t) tokenCache = { token: t, at: Date.now() };
  return t;
}

function num(v) {
  // PostgREST hands back JSON null for a column that was never filled in.
  // Number(null) is 0, which would read as "every product is sold out", so
  // an unrecorded value has to stay null here.
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (s === '' || s === 'null' || s === 'undefined') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

async function productRows() {
  // Slim projection first: it returns only what the counts need, so a big
  // catalogue cannot slow the call down. The full row is the fallback.
  // stock is its own integer column on public.products (the ERP reads and
  // writes it there), not a key inside data. Reading data->>stock returned
  // null for every row and made the whole catalogue look sold out.
  const slim = '/rest/v1/products?select=id,nm:data->>name,cat:data->>category,st:data->>status,stock,inStock:data->>inStock&limit=2000';
  const tries = [
    { mode: 'slim', path: slim, key: PUB },
    { mode: 'slim', path: slim, key: KEY },
    { mode: 'full', path: '/rest/v1/products?select=id,data,stock&limit=2000', key: KEY },
  ];
  const errs = [];
  for (const t of tries) {
    try {
      const k = t.key || KEY;
      const r = await fetch(sb(t.path), { headers: { apikey: k, Authorization: 'Bearer ' + k } });
      if (!r.ok) {
        let body = '';
        try { body = String(await r.text()).slice(0, 140); } catch (e) {}
        errs.push(t.mode + ' ' + r.status + ' ' + body);
        continue;
      }
      const rows = await r.json();
      if (!Array.isArray(rows)) { errs.push(t.mode + ' not-array'); continue; }
      return { mode: t.mode, rows, errs };
    } catch (e) {
      errs.push(t.mode + ' ' + String((e && e.message) || e).slice(0, 140));
    }
  }
  throw new Error(errs.join(' | ') || 'products read failed');
}

async function catalogue() {
  return cached('catalogue', 60 * 1000, async () => {
    const got = await productRows();
    const cats = new Map();
    let active = 0;
    let outOfStock = 0;
    let lowStock = 0;
    let stockRecorded = 0;
    const lowStockItems = [];
    for (const row of got.rows) {
      const d = got.mode === 'full' && row.data && typeof row.data === 'object' ? row.data : row;
      const stockValue = row.stock !== undefined && row.stock !== null ? row.stock : (got.mode === 'full' ? d.stock : undefined);
      const status = String((d.st !== undefined ? d.st : d.status) || 'active');
      if (status === 'active') active += 1;
      const stock = num(stockValue);
      const inStock = d.inStock;
      const flagOff = inStock === false || String(inStock) === 'false';
      if (stock !== null) stockRecorded += 1;
      if (flagOff || (stock !== null && stock <= 0)) outOfStock += 1;
      // 5 or fewer is the ERP's own red line for the low-stock alert.
      if (stock !== null && stock > 0 && stock <= 5) {
        lowStock += 1;
        const nm = (d.nm !== undefined ? d.nm : d.name) || '';
        lowStockItems.push({ name: String(nm).slice(0, 90), qty: stock });
      }
      const key = String((d.cat !== undefined ? d.cat : d.category) || '').trim() || 'other';
      cats.set(key, (cats.get(key) || 0) + 1);
    }
    const categories = Array.from(cats.entries())
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count);
    // stockTracked false means the catalogue carries no quantities at all, so
    // "sold out" would be a claim about the data that the data does not make.
    return {
      total: got.rows.length,
      active,
      outOfStock: stockRecorded === 0 ? 0 : outOfStock,
      lowStock: stockRecorded === 0 ? 0 : lowStock,
      lowStockItems: lowStockItems.sort((a, b) => a.qty - b.qty || a.name.localeCompare(b.name)),
      stockTracked: stockRecorded > 0,
      stockRecorded,
      categories,
    };
  });
}

async function ordersBlock() {
  return cached('orders', 20 * 1000, async () => {
    const [countRes, lastRes] = await Promise.all([
      fetch(sb('/rest/v1/orders?select=id'), {
        headers: {
          apikey: KEY,
          Authorization: 'Bearer ' + KEY,
          Prefer: 'count=exact',
          Range: '0-0',
          'Range-Unit': 'items',
        },
      }),
      fetch(sb('/rest/v1/orders?select=id,created_at,status,data&order=created_at.desc&limit=1'), {
        headers: { apikey: KEY, Authorization: 'Bearer ' + KEY },
      }),
    ]);
    let count = null;
    if (countRes.ok) {
      const total = Number(String(countRes.headers.get('content-range') || '').split('/')[1]);
      if (Number.isFinite(total)) count = total;
    }
    let last = null;
    if (lastRes.ok) {
      const rows = await lastRes.json();
      const row = Array.isArray(rows) ? rows[0] : null;
      if (row) {
        const d = row.data && typeof row.data === 'object' ? row.data : {};
        last = {
          number: String(row.id || ''),
          status: String(row.status || d.status || ''),
          at: String(row.created_at || ''),
          total: Number(d.total) || 0,
          items: (Array.isArray(d.items) ? d.items : []).slice(0, 12).map((it) => ({
            name: String((it && it.name) || '').slice(0, 90),
            qty: Number((it && it.quantity) || 1) || 1,
          })),
        };
      }
    }
    return { count, last };
  });
}

async function probe(url) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': 'farafero-hq/1' } });
    return { up: r.ok, status: r.status, ms: Date.now() - started };
  } catch (e) {
    return { up: false, status: 0, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

async function sitesBlock() {
  return cached('sites', 45 * 1000, async () => {
    const rows = await Promise.all(SITES.map(async (s) => {
      const p = await probe(s.url);
      return { name: s.name, url: s.url, up: p.up, status: p.status, ms: p.ms };
    }));
    return rows;
  });
}

function decodeXml(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseFeed(xml) {
  const out = [];
  for (const raw of String(xml).split('<entry>').slice(1)) {
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(raw);
    if (!id) continue;
    const title = /<title>([^<]*)<\/title>/.exec(raw);
    const published = /<published>([^<]+)<\/published>/.exec(raw);
    out.push({
      id: id[1],
      title: title ? decodeXml(title[1]) : '',
      link: 'https://youtube.com/shorts/' + id[1],
      at: published ? published[1] : '',
    });
    if (out.length >= 5) break;
  }
  return out;
}

async function channelsBlock() {
  return cached('channels', 120 * 1000, async () => {
    const out = {};
    await Promise.all(Object.keys(CHANNELS).map(async (k) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      try {
        const r = await fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + CHANNELS[k].id, { signal: ctrl.signal });
        out[k] = r.ok ? parseFeed(await r.text()) : null;
      } catch (e) {
        out[k] = null;
      } finally {
        clearTimeout(timer);
      }
    }));
    return out;
  });
}

const ORG_MAX_CHARS = 200000;
const ORG_HISTORY = 8;

function cleanOrg(body) {
  let obj = body;
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj); } catch (e) { return null; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const out = {};
  for (const k of ['depts', 'people', 'tasks']) {
    if (!(k in obj)) continue;
    const v = obj[k];
    if (v === null) { out[k] = null; continue; }
    if (Array.isArray(v)) { out[k] = v.slice(0, 400); continue; }
    if (typeof v === 'object') { out[k] = v; continue; }
    return null;
  }
  if (JSON.stringify(out).length > ORG_MAX_CHARS) return null;
  return out;
}

// The saved board keeps its own history inside the same row, so a bad or
// accidental write can be put back without a second table: data holds
// { v, current, history: [{ at, org }] }, newest first, capped at ORG_HISTORY.
function shapeOf(raw) {
  const d = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const history = Array.isArray(d.history) ? d.history.filter((h) => h && typeof h === 'object').slice(0, ORG_HISTORY) : [];
  let current = d.current && typeof d.current === 'object' ? d.current : null;
  if (!current) {
    // A board saved before the history existed sits at the top level.
    const legacy = {};
    for (const k of ['depts', 'people', 'tasks']) if (k in d) legacy[k] = d[k];
    current = Object.keys(legacy).length ? legacy : {};
  }
  return { current, history };
}

async function readOrgRow() {
  const r = await fetch(sb('/rest/v1/hq_org?select=data,updated_at&id=eq.1&limit=1'), {
    headers: { apikey: KEY, Authorization: 'Bearer ' + KEY },
  });
  if (!r.ok) throw new Error('org read failed');
  const rows = await r.json();
  const row = Array.isArray(rows) ? rows[0] : null;
  const shaped = shapeOf(row && row.data);
  return { ...shaped, updatedAt: (row && row.updated_at) || null };
}

async function writeOrgData(payload) {
  const r = await fetch(sb('/rest/v1/hq_org?on_conflict=id'), {
    method: 'POST',
    headers: {
      apikey: KEY,
      Authorization: 'Bearer ' + KEY,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=representation',
    },
    body: JSON.stringify([{ id: 1, data: payload, updated_at: new Date().toISOString() }]),
  });
  if (!r.ok) throw new Error('org write failed ' + r.status);
  return true;
}

async function saveOrg(org) {
  const before = await readOrgRow();
  const prev = before.current && Object.keys(before.current).length ? before.current : null;
  const history = (prev ? [{ at: new Date().toISOString(), org: prev }] : []).concat(before.history).slice(0, ORG_HISTORY);
  await writeOrgData({ v: 1, current: org, history });
  return { org, updatedAt: new Date().toISOString(), history };
}

// Writes to the board are limited per address so a loop cannot churn the row.
const orgHits = new Map();
function orgWriteLimited(ip) {
  const now = Date.now();
  if (orgHits.size > 2000) orgHits.clear();
  const rec = orgHits.get(ip);
  if (!rec || now - rec.start > WINDOW_MS) { orgHits.set(ip, { start: now, n: 1 }); return false; }
  rec.n += 1;
  return rec.n > 12;
}

module.exports = async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const isOrg = String((req.query && req.query.org) || '') !== '' || /\/api\/hq\/org\/?$/.test(String(req.url || ''));
  if (!isOrg && req.method !== 'GET') return send(res, 405, { error: 'method' });
  if (isOrg && req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { error: 'method' });
  if (rateLimited(clientIp(req))) return send(res, 429, { error: 'too many requests' });
  if (!KEY) return send(res, 500, { error: 'not configured' });

  let expected = '';
  try {
    expected = await expectedToken();
  } catch (e) {
    return send(res, 502, { error: 'read failed' });
  }
  if (!expected) return send(res, 500, { error: 'not configured' });
  if (!sameToken(req.headers['x-hq-token'] || '', expected)) return send(res, 401, { error: 'unauthorized' });

  if (isOrg) {
    const ip = clientIp(req);
    if (req.method === 'GET') {
      try {
        const got = await readOrgRow();
        const wantHistory = String((req.query && req.query.history) || '');
        if (wantHistory === '1' || wantHistory === 'list') {
          return send(res, 200, {
            ok: true,
            at: new Date().toISOString(),
            org: got.current,
            updatedAt: got.updatedAt,
            versions: got.history.map((h, i) => ({ index: i, at: h.at })),
          });
        }
        if (wantHistory !== '') {
          const i = Number(wantHistory);
          const h = Number.isInteger(i) && i >= 0 && i < got.history.length ? got.history[i] : null;
          if (!h) return send(res, 404, { error: 'no such version' });
          return send(res, 200, { ok: true, at: new Date().toISOString(), org: h.org, versionAt: h.at, index: i });
        }
        return send(res, 200, { ok: true, at: new Date().toISOString(), org: got.current, updatedAt: got.updatedAt });
      } catch (e) {
        return send(res, 502, { error: 'read failed' });
      }
    }
    if (orgWriteLimited(ip)) return send(res, 429, { error: 'too many writes' });
    const restore = String((req.query && req.query.restore) || '');
    if (restore !== '') {
      try {
        const got = await readOrgRow();
        const i = Number(restore);
        const h = Number.isInteger(i) && i >= 0 && i < got.history.length ? got.history[i] : null;
        if (!h) return send(res, 404, { error: 'no such version' });
        const saved = await saveOrg(h.org);
        return send(res, 200, { ok: true, at: new Date().toISOString(), restored: i, org: saved.org });
      } catch (e) {
        return send(res, 502, { error: 'write failed' });
      }
    }
    const org = cleanOrg(req.body);
    if (!org) return send(res, 400, { error: 'bad org' });
    try {
      const saved = await saveOrg(org);
      return send(res, 200, { ok: true, at: new Date().toISOString(), org: saved.org, versions: saved.history.map((h, idx) => ({ index: idx, at: h.at })) });
    } catch (e) {
      return send(res, 502, { error: 'write failed' });
    }
  }

  const catOut = await catalogue().then((v) => ({ v })).catch((e) => ({ e: String((e && e.message) || e).slice(0, 300) }));
  const cat = catOut.v || null;
  const [ord, sites, channels] = await Promise.all([
    ordersBlock().catch(() => null),
    sitesBlock().catch(() => null),
    channelsBlock().catch(() => null),
  ]);

  const last = ord && ord.last ? ord.last : null;

  return send(res, 200, {
    ok: true,
    at: new Date().toISOString(),
    catalogue: cat,
    ...(catOut.e ? { _debug: { catalogue: catOut.e } } : {}),
    orders: ord,
    sites,
    channels,
    // Aliases kept from the first version of this endpoint, so an older reader
    // does not break: order = newest order, probes = site list keyed by role,
    // feed = channels as an array.
    order: last,
    probes: sites
      ? { store: { ok: sites[0].up, status: sites[0].status, ms: sites[0].ms },
          erp: { ok: sites[1].up, status: sites[1].status, ms: sites[1].ms },
          opsbook: { ok: sites[2].up, status: sites[2].status, ms: sites[2].ms } }
      : null,
    feed: channels
      ? [{ key: 'samir', name: '\u064A\u0648\u0645\u064A\u0627\u062A \u0633\u0645\u064A\u0631 \u0648\u0641\u062A\u0648\u062D', ok: !!channels.samir, videos: channels.samir || [] },
         { key: 'kids', name: '\u0628\u0646\u062F\u0642 \u0648\u062A\u0648\u062A\u0629', ok: !!channels.kids, videos: channels.kids || [] }]
      : null,
  });
};
