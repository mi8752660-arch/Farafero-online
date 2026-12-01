// Vercel serverless function: verifies a Cloudflare Turnstile token, then calls the
// Supabase function with the SERVICE key (so the public key can no longer place orders
// or spin the wheel directly). Env vars (Vercel > Settings > Environment Variables):
//   TURNSTILE_SECRET      (optional) Cloudflare Turnstile secret key; when unset, no captcha check
//   SUPABASE_URL          https://yoscwsjdiqprmchbmxvl.supabase.co
//   SUPABASE_SERVICE_KEY  Supabase service_role / secret key (never put it in the page)
const crypto = require('crypto');
const send = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(obj)); };
module.exports = async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { error: 'method' });
  const { TURNSTILE_SECRET, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return send(res, 500, { error: '\u0627\u0644\u062e\u062f\u0645\u0629 \u063a\u064a\u0631 \u0645\u0636\u0628\u0648\u0637\u0629. \u0643\u0644\u0645 \u0627\u0644\u0645\u062a\u062c\u0631.' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object') return send(res, 400, { error: '\u0637\u0644\u0628 \u063a\u064a\u0631 \u0635\u0627\u0644\u062d' });
  const fn = body.fn, token = String(body.token || ''), payload = body.payload && typeof body.payload === 'object' ? body.payload : null;
  if ((fn !== 'order' && fn !== 'wheel') || !payload || (TURNSTILE_SECRET && !token) || token.length > 2048) return send(res, 400, { error: '\u0623\u0643\u062f \u0625\u0646\u0643 \u0645\u0634 \u0631\u0648\u0628\u0648\u062a \u0627\u0644\u0623\u0648\u0644.' });
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || '';
  if (TURNSTILE_SECRET) try {
    const v = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ secret: TURNSTILE_SECRET, response: token, remoteip: ip }) });
    const vj = await v.json();
    if (!vj.success) return send(res, 403, { error: '\u0641\u0634\u0644 \u0627\u0644\u062a\u062d\u0642\u0642. \u062d\u062f\u0651\u062b \u0627\u0644\u0635\u0641\u062d\u0629 \u0648\u062d\u0627\u0648\u0644 \u062a\u0627\u0646\u064a.' });
  } catch (e) { return send(res, 502, { error: '\u062a\u0639\u0630\u0631 \u0627\u0644\u062a\u062d\u0642\u0642. \u062d\u0627\u0648\u0644 \u0645\u0631\u0629 \u0623\u062e\u0631\u0649.' }); }
  const base = SUPABASE_URL.replace(/\/+$/, '');
  let rpc, args;
  if (fn === 'order') { rpc = 'place_order'; args = { p: payload }; }
  else { rpc = 'wheel_spin'; const dv = String(payload.device || '').slice(0, 64); args = { p_device: 'i' + crypto.createHash('sha256').update(ip + '|' + dv).digest('hex').slice(0, 32) }; }
  try {
    const r = await fetch(base + '/rest/v1/rpc/' + rpc, { method: 'POST', headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: 'Bearer ' + SUPABASE_SERVICE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
    if (!r.ok) return send(res, r.status >= 500 ? 502 : 400, { error: (j && (j.message || j.error)) || '\u062d\u062f\u062b \u062e\u0637\u0623. \u062d\u0627\u0648\u0644 \u0645\u0631\u0629 \u0623\u062e\u0631\u0649.' });
    return send(res, 200, j);
  } catch (e) { return send(res, 502, { error: '\u062a\u0639\u0630\u0631 \u0627\u0644\u0627\u062a\u0635\u0627\u0644 \u0628\u0627\u0644\u062e\u0627\u062f\u0645.' }); }
};
