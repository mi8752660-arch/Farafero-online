// Vercel serverless function: /api/hq
// Read-only. Returns ONLY the newest order's number, status, item names,
// quantities, total and time. No customer data (no name, phone, address,
// governorate) and no order history: the query is fixed to one row.
// Uses the service key already configured for /api/secure (server side only).
const SB = process.env.SUPABASE_URL || 'https://yoscwsjdiqprmchbmxvl.supabase.co';
const KEY = process.env.SUPABASE_SERVICE_KEY;

const send = (res, code, obj) => {
    res.statusCode = code;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.end(JSON.stringify(obj));
};

module.exports = async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    if (req.method !== 'GET') return send(res, 405, { error: 'method' });
    if (!KEY) return send(res, 500, { error: 'not configured' });

    const url = SB.replace(/\/+$/, '') + '/rest/v1/orders?select=id,created_at,status,data&order=created_at.desc&limit=1';
    try {
        const r = await fetch(url, {
            headers: { apikey: KEY, Authorization: 'Bearer ' + KEY },
        });
        if (!r.ok) {
            const t = await r.text();
            return send(res, 502, { error: 'read failed', up: r.status, why: String(t).slice(0, 300) });
        }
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
        return send(res, 502, { error: 'read failed', why: String(e && e.message ? e.message : e).slice(0, 300), key: KEY ? 'set' : 'missing' });
    }
};
