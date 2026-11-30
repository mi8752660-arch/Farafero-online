// /sitemap.xml: home page + every active, in-stock product page.
const SB = 'https://yoscwsjdiqprmchbmxvl.supabase.co';
const KEY = 'sb_publishable_uPrm5l6Yw9U6nBiWQPWi7g_Ip634cKd';
module.exports = async (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const origin = 'https://' + host;
  let ids = [];
  try {
    const r = await fetch(SB + '/rest/v1/products?select=id&stock=gt.0&order=sort.asc&limit=1000', { headers: { apikey: KEY } });
    const j = await r.json();
    if (Array.isArray(j)) ids = j.map((x) => x.id).filter((x) => /^[A-Za-z0-9_-]+$/.test(String(x)));
  } catch (e) {}
  const urls = [origin + '/'].concat(ids.map((id) => origin + '/p/' + encodeURIComponent(id)));
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
  res.end('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls.map((u) => '  <url><loc>' + u + '</loc></url>').join('\n') + '\n</urlset>\n');
};
