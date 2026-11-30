// /p/<id> -> the store page with this product's title, description, image and JSON-LD
// already in the HTML (for Google, WhatsApp and Facebook previews). The browser then
// opens the normal product screen. No secrets: uses the public Supabase key (RLS shows
// only active products).
const SB = 'https://yoscwsjdiqprmchbmxvl.supabase.co';
const KEY = 'sb_publishable_uPrm5l6Yw9U6nBiWQPWi7g_Ip634cKd';
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
module.exports = async (req, res) => {
  const id = String((req.query && req.query.id) || '').slice(0, 80);
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const origin = 'https://' + host;
  const home = () => { res.statusCode = 302; res.setHeader('Location', '/'); res.end(); };
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return home();
  try {
    const pr = await fetch(SB + '/rest/v1/products?select=id,data,stock&id=eq.' + encodeURIComponent(id), { headers: { apikey: KEY } });
    const rows = await pr.json();
    const r = Array.isArray(rows) && rows[0];
    if (!r || !(Number(r.stock) > 0) || (r.data && r.data.status && r.data.status !== 'active')) return home();
    const pg = await fetch(origin + '/index.html');
    let html = await pg.text();
    const d = r.data || {}, name = String(d.name || ''), url = origin + '/p/' + encodeURIComponent(id);
    const desc = String(d.description || '').replace(/\s+/g, ' ').trim().slice(0, 155) || name;
    const imgs = (Array.isArray(d.images) && d.images.length ? d.images : [d.image]).filter((u) => /^https?:\/\//.test(String(u || '')));
    const title = name + ' | Farafero Store';
    const setMeta = (re, tag) => { html = re.test(html) ? html.replace(re, tag) : html.replace('</head>', tag + '</head>'); };
    html = html.replace(/<title>[\s\S]*?<\/title>/, '<title>' + esc(title) + '</title>');
    setMeta(/<meta name="description"[^>]*>/, '<meta name="description" content="' + esc(desc) + '">');
    setMeta(/<meta property="og:title"[^>]*>/, '<meta property="og:title" content="' + esc(title) + '">');
    setMeta(/<meta name="twitter:title"[^>]*>/, '<meta name="twitter:title" content="' + esc(title) + '">');
    setMeta(/<meta property="og:description"[^>]*>/, '<meta property="og:description" content="' + esc(desc) + '">');
    setMeta(/<meta property="og:url"[^>]*>/, '<meta property="og:url" content="' + esc(url) + '">');
    html = html.replace(/<link rel="canonical"[^>]*>/, '<link rel="canonical" href="' + esc(url) + '">');
    if (imgs[0]) {
      setMeta(/<meta property="og:image"[^>]*>/, '<meta property="og:image" content="' + esc(imgs[0]) + '">');
      setMeta(/<meta name="twitter:image"[^>]*>/, '<meta name="twitter:image" content="' + esc(imgs[0]) + '">');
    }
    const ld = { '@context': 'https://schema.org', '@type': 'Product', name, description: desc, sku: String(String(d.code || '').trim() || (d.codeNo ? 'F' + String(d.codeNo).padStart(4, '0') : id)), url, offers: { '@type': 'Offer', priceCurrency: 'EGP', price: String(d.price), availability: 'https://schema.org/InStock', url } };
    if (imgs.length) ld.image = imgs;
    html = html.replace('</head>', '<script type="application/ld+json" id="ldp">' + JSON.stringify(ld).replace(/</g, '\\u003c') + '</script></head>');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    res.end(html);
  } catch (e) { home(); }
};
