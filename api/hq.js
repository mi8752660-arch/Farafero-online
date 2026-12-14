// Vercel serverless function: /api/hq
// Read-only, GET only, and token-gated: the caller sends the per-deployment
// token in the x-hq-token header. The token lives in public.hq_access, which
// only the service key can read. Without a matching token this answers 401 and
// never touches the orders table.
//
// One call serves everything the HQ page needs, so the page never has to reach
// a third-party origin from the browser (that is what failed with "Failed to
// fetch" on his phone):
//   catalogue  — how many products, how many live, per-category counts
//   orders     — how many orders, plus the newest one (number, status, items,
//                total, time). No customer name, phone or address, ever.
//   probes     — is the store, the ERP and opsbook answering, and how fast
//   feed       — the newest videos of the two channels
//
// No write path exists in this file. Nothing here changes the store.
const crypto = require('crypto');

const SB = process.env.SUPABASE_URL || 'https://yoscwsjdiqprmchbmxvl.supabase.co';
const KEY = process.env.SUPABASE_SERVICE_KEY;

const STORE_URL = 'https://farafero-online.vercel.app/';
const ERP_URL = 'https://farafero-online.vercel.app/erp.html';
const OPSBOOK_URL = 'https://opsbook-erp-ten.vercel.app/';

const CHANNELS = [
  { key: 'samir', name: '\u064A\u0648\u0645\u064A\u0627\u062A \u0633\u0645\u064A\u0631 \u0648\u0641\u062A\u0648\u062D', id: 'UClq_W3Ps-yRs0GSm6rUyBgQ' },
  { key: 'kids', name: '\u0628\u0646\u062F\u0642 \u0648\u062A\u0648\u062A\u0629', id: 'UCNMJcL1N183kl9SeqigWVOA' },
];

// The HQ File renders inside a per-revision iframe on *.instinctusercontent.com,
// so the response is readable from any origin. That is safe here because the
// token, not the origin, is what unlocks the data: without it the answer is 401.
function cors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'x-hq-token, content-type');
  res.setHeader('Access-Control-Max-Age', '600');
}

const WINDOW_MS = 60 * 1000;
const MAX_HITS = 60;
const hits = new Map();

let tokenCache = { token: '', at: 0 };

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
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function latestOrder() {
  const r = await fetch(sb('/rest/v1/orders?select=id,created_at,status,data&order=created_at.desc&limit=1'), {
    headers: { apikey: KEY, Authorization: 'Bearer ' + KEY },
  });
  if (!r.ok) throw new Error('orders read failed');
  const rows = await r.json();
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) return null;
  const d = row.data && typeof row.data === 'object' ? row.data : {};
  const items = (Array.isArray(d.items) ? d.items : []).slice(0, 12).map((it) => ({
    name: String((it && it.name) || '').slice(0, 90),
    qty: Number((it && it.quantity) || 1) || 1,
  }));
  return {
    number: String(row.id || ''),
    status: String(row.status || d.status || ''),
    at: String(row.created_at || ''),
    total: Number(d.total) || 0,
    items,
  };
}

async function orderCount() {
  const r = await fetch(sb('/rest/v1/orders?select=id'), {
    headers: {
      apikey: KEY,
      Authorization: 'Bearer ' + KEY,
      Prefer: 'count=exact',
      Range: '0-0',
      'Range-Unit': 'items',
    },
  });
  const cr = String(r.headers.get('content-range') || '');
  const total = Number(cr.split('/')[1]);
  return Number.isFinite(total) ? total : null;
}

async function catalogue() {
  const r = await fetch(sb('/rest/v1/products?select=id,data&limit=2000'), {
    headers: { apikey: KEY, Authorization: 'Bearer ' + KEY },
  });
  if (!r.ok) throw new Error('products read failed');
  const rows = await r.json();
  const list = Array.isArray(rows) ? rows : [];
  const cats = new Map();
  let active = 0;
  let outOfStock = 0;
  for (const row of list) {
    const d = row.data && typeof row.data === 'object' ? row.data : {};
    const status = String(d.status || 'active');
    if (status === 'active') active += 1;
    const stock = num(d.stock);
    if (d.inStock === false || (stock !== null && stock <= 0)) outOfStock += 1;
    const cat = String(d.category || '').trim() || 'other';
    cats.set(cat, (cats.get(cat) || 0) + 1);
  }
  const categories = Array.from(cats.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  return { total: list.length, active, outOfStock, categories };
}

async function probe(url) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': 'farafero-hq/1' } });
    return { ok: r.ok, status: r.status, ms: Date.now() - started };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

function parseFeed(xml) {
  const out = [];
  const entries = String(xml).split('<entry>').slice(1);
  for (const raw of entries) {
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(raw);
    const title = /<title>([^<]*)<\/title>/.exec(raw);
    const published = /<published>([^<]+)<\/published>/.exec(raw);
    if (!id) continue;
    out.push({
      id: id[1],
      title: title ? title[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '',
      published: published ? published[1] : '',
      url: 'https://youtube.com/shorts/' + id[1],
    });
    if (out.length >= 5) break;
  }
  return out;
}

async function feed() {
  const rows = await Promise.all(
    CHANNELS.map(async (ch) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      try {
        const r = await fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + ch.id, { signal: ctrl.signal });
        if (!r.ok) return { key: ch.key, name: ch.name, ok: false, videos: [] };
        return { key: ch.key, name: ch.name, ok: true, videos: parseFeed(await r.text()) };
      } catch (e) {
        return { key: ch.key, name: ch.name, ok: false, videos: [] };
      } finally {
        clearTimeout(timer);
      }
    })
  );
  return rows;
}

module.exports = async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET') return send(res, 405, { error: 'method' });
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

  // Everything below is a read. A failing block degrades to null, never a 500,
  // so one slow third party cannot blank the whole page.
  const want = String(req.query && req.query.part ? req.query.part : 'all');
  const wantAll = want === 'all';

  const [cat, order, count, storeP, erpP, opsP, feeds] = await Promise.all([
    wantAll || want === 'catalogue' ? catalogue().catch(() => null) : Promise.resolve(undefined),
    wantAll || want === 'orders' ? latestOrder().catch(() => null) : Promise.resolve(undefined),
    wantAll || want === 'orders' ? orderCount().catch(() => null) : Promise.resolve(undefined),
    wantAll || want === 'probes' ? probe(STORE_URL) : Promise.resolve(undefined),
    wantAll || want === 'probes' ? probe(ERP_URL) : Promise.resolve(undefined),
    wantAll || want === 'probes' ? probe(OPSBOOK_URL) : Promise.resolve(undefined),
    wantAll || want === 'feed' ? feed() : Promise.resolve(undefined),
  ]);

  const body = { ok: true, at: new Date().toISOString() };

  if (cat !== undefined) body.catalogue = cat;
  if (order !== undefined || count !== undefined) {
    // `order` stays at the top level: the HQ page already reads it there.
    body.order = order || null;
    body.orders = { count: count === undefined ? null : count, latest: order || null };
  }
  if (storeP !== undefined) {
    body.probes = { store: storeP, erp: erpP, opsbook: opsP };
  }
  if (feeds !== undefined) body.feed = feeds;

  return send(res, 200, body);
};
