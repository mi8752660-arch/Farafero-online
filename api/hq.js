// Vercel serverless function: /api/hq
// Read-only and owner-only. The caller must send the per-deployment token in
// the x-hq-token header; the token lives in public.hq_access, which only the
// service key can read. Without a matching token this returns 401 and never
// touches the orders table.
// Returns ONLY the newest order's number, status, item names, quantities,
// total and time. No customer data and no order history: one row, fixed.
const crypto = require('crypto');

const SB = process.env.SUPABASE_URL || 'https://yoscwsjdiqprmchbmxvl.supabase.co';
const KEY = process.env.SUPABASE_SERVICE_KEY;

// The HQ File renders inside a per-revision iframe on *.instinctusercontent.com,
// so allow that whole family plus the File host. The token is the real gate.
function originAllowed(origin) {
  if (!origin) return false;
  if (origin === 'https://files.instinct.com') return true;
  return /^https:\/\/[a-z0-9-]+\.instinctusercontent\.com$/.test(origin);
}
const WINDOW_MS = 60 * 1000;
const MAX_HITS = 30;
const hits = new Map();

let tokenCache = { token: '', at: 0 };

function cors(req, res) {
  const origin = req.headers.origin || '';
  if (originAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'x-hq-token, content-type');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '');
  return fwd.split(',')[0].trim() || String(req.socket && req.socket.remoteAddress || 'unknown');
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

async function expectedToken() {
  if (tokenCache.token && Date.now() - tokenCache.at < 5 * 60 * 1000) return tokenCache.token;
  const r = await fetch(SB.replace(/\/+$/, '') + '/rest/v1/hq_access?select=token&id=eq.1&limit=1', {
    headers: { apikey: KEY, Authorization: 'Bearer ' + KEY },
  });
  if (!r.ok) return '';
  const rows = await r.json();
  const t = Array.isArray(rows) && rows[0] ? String(rows[0].token || '') : '';
  if (t) tokenCache = { token: t, at: Date.now() };
  return t;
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

  const url = SB.replace(/\/+$/, '') + '/rest/v1/orders?select=id,created_at,status,data&order=created_at.desc&limit=1';
  try {
    const r = await fetch(url, {
      headers: { apikey: KEY, Authorization: 'Bearer ' + KEY },
    });
    if (!r.ok) return send(res, 502, { error: 'read failed' });
    const rows = await r.json();
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return send(res, 200, { order: null });
    const d = row.data && typeof row.data === 'object' ? row.data : {};
    const items = (Array.isArray(d.items) ? d.items : []).slice(0, 12).map((it) => ({
      name: String(it && it.name ? it.name : '').slice(0, 90),
      qty: Number(it && it.quantity ? it.quantity : 1) || 1,
    }));
    return send(res, 200, {
      order: {
        number: String(row.id || ''),
        status: String(row.status || d.status || ''),
        at: String(row.created_at || ''),
        total: Number(d.total) || 0,
        items,
      },
    });
  } catch (e) {
    return send(res, 502, { error: 'read failed' });
  }
};
