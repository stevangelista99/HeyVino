// Prerenders the homepage deal grid into index.html so crawlers, link
// previews and the first paint show real deals instead of empty space.
//
// It uses the SAME rendering code as the live page (js/card-render.js) and
// the same Supabase queries, so when index.html's loadCodes() swaps in live
// data a moment later the markup is identical and nothing jumps.
//
// Fills three marker pairs in index.html (idempotent, safe to re-run):
//   PRERENDER-FEATURED:START/END  inside #featuredGroup   (Featured Partnerships)
//   PRERENDER-AFFILIATE:START/END inside #affiliatePartnersGrid (Affiliate Partners)
//   PRERENDER:START/END           inside #cardGroups      (Site-Wide + Welcome)
// and shows/hides #affiliatePartnersSection to match.
//
// Runs automatically via .github/workflows/rebuild-site.yml; by hand:
//   node scripts/prerender-homepage.js

const fs = require('fs');
const path = require('path');
const R = require('../js/card-render.js');

const SUPABASE_URL = 'https://lzeicurexdpludaltetf.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx6ZWljdXJleGRwbHVkYWx0ZXRmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc5NTY2NTMsImV4cCI6MjA5MzUzMjY1M30.94s0cX_FcJkUAJLT75MOo48ShZ0KZBRQUHVmdfSzf_8';
const HEADERS = { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` };
// Comfortably above the current ~100-300 active codes; explicit so this
// doesn't silently depend on PostgREST's own default row cap.
const FETCH_LIMIT = 1000;

async function getJson(url, label) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${label}: Supabase HTTP ${res.status}`);
  return res.json();
}

// Same queries as index.html: loadCodes(), fetchWineryAffiliateMap(),
// fetchWineryLogoMap() and loadAffiliatePartners().
async function fetchAll() {
  const [rows, affRows, logoRows, linkRows] = await Promise.all([
    getJson(`${SUPABASE_URL}/rest/v1/promo_codes?select=*&is_active=eq.true&order=is_featured.desc,winery_name.asc,id.asc&limit=${FETCH_LIMIT}`, 'promo_codes'),
    getJson(`${SUPABASE_URL}/rest/v1/wineries?select=name,affiliate_url&affiliate_url=not.is.null&is_active=eq.true&order=name.asc`, 'affiliate map'),
    getJson(`${SUPABASE_URL}/rest/v1/wineries?select=id,logo_url,logo_bg&logo_url=not.is.null&is_active=eq.true`, 'logo map'),
    getJson(`${SUPABASE_URL}/rest/v1/affiliate_links?select=id,label,url,banner_url,sort_order,winery_id&is_active=eq.true&order=sort_order.asc,label.asc`, 'affiliate_links'),
  ]);

  const affMap = {};
  (affRows || []).filter(r => r.name && r.affiliate_url).forEach(r => { affMap[r.name.toLowerCase()] = r.affiliate_url; });
  const logoMap = {};
  (logoRows || []).forEach(r => { if (r.id != null && r.logo_url) logoMap[r.id] = { url: r.logo_url, bg: r.logo_bg || 'white' }; });

  const links = (Array.isArray(linkRows) ? linkRows : []).filter(r => r.label && r.url);
  const ids = R.affiliateCodeWineryIds(links);
  const codeRows = ids.length
    ? await getJson(`${SUPABASE_URL}/rest/v1/promo_codes?select=winery_id,code,discount_type,discount_amount,offer_type,expiry_date&winery_id=in.(${ids.join(',')})&is_active=eq.true`, 'affiliate codes')
    : [];

  return { rows, affMap, logoMap, links, codeRows };
}

function replaceBetween(html, start, end, content, label) {
  const s = html.indexOf(start);
  const e = html.indexOf(end);
  if (s === -1 || e === -1 || e < s) throw new Error(`${label} markers not found (or malformed) in index.html - aborting without writing.`);
  return html.slice(0, s + start.length) + content + html.slice(e);
}

async function main() {
  const indexPath = path.join(__dirname, '..', 'index.html');
  let html = fs.readFileSync(indexPath, 'utf8');

  const { rows, affMap, logoMap, links, codeRows } = await fetchAll();

  // Default homepage view: no filters, "Featured" sort (applySort leaves the
  // fetched order unchanged), exactly what loadCodes() -> render() shows.
  const cards = R.rowsToCards(rows, affMap, logoMap);
  if (cards.length === 0) throw new Error('No active promo codes returned - refusing to prerender an empty page.');
  const { featured, groups } = R.sectionsHTML(cards);

  const tiles = R.buildAffiliateLinks(links, codeRows).map(R.affiliatePartnerTile).join('');

  html = replaceBetween(html, '<!-- PRERENDER-FEATURED:START -->', '<!-- PRERENDER-FEATURED:END -->', featured, 'PRERENDER-FEATURED');
  html = replaceBetween(html, '<!-- PRERENDER-AFFILIATE:START -->', '<!-- PRERENDER-AFFILIATE:END -->', tiles, 'PRERENDER-AFFILIATE');
  html = replaceBetween(html, '<!-- PRERENDER:START -->', '<!-- PRERENDER:END -->', '\n' + groups + '\n', 'PRERENDER');

  // Show the Affiliate Partners section only when there are tiles, matching
  // renderAffiliatePartners() (it sets display:none for zero rows).
  const sectionRe = /<section id="affiliatePartnersSection" class="affiliate-partners"(?: style="display:none;")? aria-label="Affiliate partners">/;
  if (!sectionRe.test(html)) throw new Error('affiliatePartnersSection opening tag not found - aborting without writing.');
  html = html.replace(sectionRe, tiles
    ? '<section id="affiliatePartnersSection" class="affiliate-partners" aria-label="Affiliate partners">'
    : '<section id="affiliatePartnersSection" class="affiliate-partners" style="display:none;" aria-label="Affiliate partners">');

  fs.writeFileSync(indexPath, html);
  const f = cards.filter(c => c.featured).length;
  const s = cards.filter(c => !c.featured && c.offer_type === 'sitewide').length;
  console.log(`Prerendered ${cards.length} deal cards into index.html (featured ${f}, site-wide ${s}, welcome ${cards.length - f - s}) and ${links.length} affiliate tiles`);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
