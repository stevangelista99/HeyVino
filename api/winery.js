const SUPABASE_URL = process.env.SUPABASE_URL || 'https://lzeicurexdpludaltetf.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx6ZWljdXJleGRwbHVkYWx0ZXRmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc5NTY2NTMsImV4cCI6MjA5MzUzMjY1M30.94s0cX_FcJkUAJLT75MOo48ShZ0KZBRQUHVmdfSzf_8';
const { REGION_GROUPS } = require('../lib/regions');

// Old slugs that no longer match any wineries row — either the original seed
// migration's regex stripped accented characters (é, â, …) into stray hyphens
// instead of transliterating them, or a winery's slug was later renamed/
// corrected/merged. Google indexed these before the fix, so once a lookup by
// the incoming slug comes back empty, permanently redirect to the current
// slug instead of 404ing on an old indexed URL. Exported so it's inspectable
// (e.g. from a test) without duplicating the map.
const LEGACY_SLUGS = {
  'st-sup-ry': 'st-supery-estate',
  'st-sup-ry-estate': 'st-supery-estate',
  'ch-teau-sainte-marguerite': 'chateau-sainte-marguerite',
  'it-winery': 'ita-winery',
  'cobden-wini-wines': 'cobden-wini',
  'goldeneye-winery': 'goldeneye',
  'shannon-wine': 'shannon-family-of-wines',
  'lede-family-wines': 'clif-lede-vineyards',
  'grieve-winery': 'grieve-family-winery',
  'robert-mondavi': 'robert-mondavi-winery',
  'hall-family-wines': 'hall-wines',
  'alta-colina-vineyard-winery': 'alta-colina',
  'verite-wine': 'verite-wines',
  'ghost-block-estate-wines': 'ghost-block',
  'quilt-co': 'quilt-and-co',
  'longmeadow-ranch': 'long-meadow-ranch',
  'castello-banfi': 'banfi-wines',
  'fm-wine': 'force-majeure',
};

// Wineries deliberately removed from the site. These answer 410 Gone
// (instead of 404) so search engines drop the URL for good.
const GONE_SLUGS = new Set(['millesima', 'corra', 'rye-brook-wine-spirit-shop', 'wine-insiders']);

const COUNTRY_CODES = { us:'USA', usa:'USA', it:'Italy', fr:'France', es:'Spain', au:'Australia', nz:'New Zealand', ar:'Argentina', de:'Germany', gb:'UK', uk:'UK' };
function normalizeCountry(c) { return COUNTRY_CODES[(c||'').toLowerCase()] || c || 'USA'; }

// expiry_date is a plain "YYYY-MM-DD" string with no time/zone component.
// Never run it through new Date(...) for comparison — that parses it as
// midnight UTC, which is 8-9pm the PREVIOUS day in America/New_York, shifting
// both the expired check and the displayed date back one day. Compare and
// format it as a string against "today" in America/New_York instead.
const todayET = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); // "YYYY-MM-DD"
const isExpired = (exp) => !!exp && exp < todayET();          // string compare, YYYY-MM-DD sorts correctly
const daysLeft = (exp) => {
  const [y1,m1,d1] = todayET().split('-').map(Number);
  const [y2,m2,d2] = exp.split('-').map(Number);
  return Math.round((Date.UTC(y2,m2-1,d2) - Date.UTC(y1,m1-1,d1)) / 86400000);
};
const formatExp = (exp) => {
  const [y,m,d] = exp.split('-').map(Number);
  return new Date(Date.UTC(y,m-1,d)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
};

// Promos that apply automatically are stored with code 'No code necessary';
// those cards show the label with no Copy button.
function isNoCode(code) { return String(code || '').trim().toLowerCase() === 'no code necessary'; }
function esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#x27;'); }

// Maps a winery's DB region to its parent region landing page, when one
// exists. Accepted values come from lib/regions.js — the single shared
// source also used by api/region.js — so the two can't drift apart again.
const REGION_PAGE = (() => {
  const map = {};
  for (const [slug, group] of Object.entries(REGION_GROUPS)) {
    group.values.forEach(v => { map[v] = { slug, title: group.title }; });
  }
  return map;
})();

function expiryHTML(expiry) {
  if (!expiry) return '<span class="expiry"><span class="expiry-text-na">No current expiration</span></span>';
  if (isExpired(expiry)) return '<span class="expiry"><span class="dot dot-red"></span><span class="expiry-text-red">Expired</span></span>';
  const d = daysLeft(expiry);
  if (d === 0) return '<span class="expiry"><span class="dot dot-amber"></span><span class="expiry-text-amber">Ends today</span></span>';
  if (d <= 21) return `<span class="expiry"><span class="dot dot-amber"></span><span class="expiry-text-amber">⚠️ ${d}d left</span></span>`;
  return `<span class="expiry"><span class="dot dot-green"></span><span class="expiry-text-green">Exp ${formatExp(expiry)}</span></span>`;
}

function accentClass(t) { return { red:'accent-red', white:'accent-white', rose:'accent-rose', sparkling:'accent-sparkling' }[t] || 'accent-red'; }
function badgeClass(t)  { return { red:'badge-red',  white:'badge-white',  rose:'badge-rose',  sparkling:'badge-sparkling'  }[t] || 'badge-red'; }

const AFFILIATE_URLS = {
  'wineaccess.com': 'https://sovrn.co/18t2ocj',
  'wine.com': 'https://click.linksynergy.com/deeplink?id=fjvvkCj02UA&mid=2025&murl=https%3A%2F%2Fwww.wine.com',
};

function safeUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const override = AFFILIATE_URLS[u.hostname.replace(/^www\./, '')];
    return esc(override || url);
  } catch { return ''; }
}

// True when website_url's hostname is a key in AFFILIATE_URLS — i.e. safeUrl()
// rewrote it to a retailer affiliate link, regardless of that entry's destination
// host (linksynergy, sovrn, or any future addition). Membership-based, not a
// hardcoded hostname list, so it keeps working as the map grows.
function isAffiliateMapOverride(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    return Object.prototype.hasOwnProperty.call(AFFILIATE_URLS, u.hostname.replace(/^www\./, ''));
  } catch { return false; }
}

// A winery's own affiliate_url (from the wineries table) is used verbatim —
// it must NOT go through the AFFILIATE_URLS hostname override above, which
// exists only to redirect known retailer domains for the website_url fallback.
function safeAffiliateUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return esc(url);
  } catch { return ''; }
}

// Governing rule: a winery is an affiliate partner iff affiliate_url IS NOT NULL.
// Outbound links use affiliate_url when present (rel="sponsored nofollow noopener"),
// falling back to website_url (existing rel, unchanged) when null.
function outboundLink(affiliateUrl, websiteUrl) {
  const aff = safeAffiliateUrl(affiliateUrl);
  if (aff) return { href: aff, rel: 'sponsored nofollow noopener' };
  const site = safeUrl(websiteUrl);
  if (site) return { href: site, rel: isAffiliateMapOverride(websiteUrl) ? 'sponsored nofollow noopener' : 'noopener' };
  return null;
}

// Partner logos (promo_codes.logo_url) may be a site path under /images/
// or an https URL; anything else is ignored so the card falls back to initials.
function safeLogoUrl(u){u=String(u||'').trim();return /^https:\/\/[^\s"'<>]+$/i.test(u)||/^\/images\/[\w.\/-]+$/.test(u)?u:'';}
function cardHTML(c) {
  const initials =(c.winery || '??').split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const country = normalizeCountry(c.country);
  const regionStr = c.region ? esc(c.region) + ', ' + esc(country) : esc(country);
  const outbound = outboundLink(c.affiliate_url, c.website_url);
  const siteLink = outbound ? outbound.href : '';
  const partnerBadge = c.affiliate_url ? ' <span class="partner-badge">Partner</span>' : '';
  // Partner logo (promo_codes.logo_url) wins; otherwise the winery's own logo (wineries.logo_url), on maroon when logo_bg says so.
  const logoSrc = c.logo_url || c.winery_logo;
  const logoDark = !c.logo_url && c.winery_logo_dark;
  return [
    `<div class="card${c.featured ? ' featured' : ''}">`,
    `  <div class="card-accent ${accentClass(c.type)}"></div>`,
    c.featured ? '  <div class="featured-tag">⭐ Featured</div>' : '',
    '  <div class="card-body">',
    logoSrc ? `    <div class="card-logo${logoDark ? ' dark' : ''}"><img src="${esc(logoSrc)}" alt="${esc(c.winery)} logo" loading="lazy" onload="if(this.naturalWidth/this.naturalHeight<1.5)this.classList.add('sq')" onerror="var h=this.parentNode.nextElementSibling,a=h&&h.querySelector('.winery-avatar');if(a)a.style.display='';this.parentNode.remove()"></div>` : '',
    '    <div class="card-head">',
    `      <div class="winery-avatar"${logoSrc ? ' style="display:none"' : ''}>${esc(initials)}</div>`,
    `      <div><div class="winery-name">${esc(c.winery)}${partnerBadge}</div><div class="winery-region">${regionStr}</div></div>`,
    '    </div>',
    `    <span class="badge ${badgeClass(c.type)}">${esc(c.varietal)}</span>`,
    isNoCode(c.code)
      ? '    <div class="code-block code-block--none"><span class="code-text code-text--none">No code necessary</span></div>'
      : [
          '    <div class="code-block">',
          `      <span class="code-text">${esc(c.code)}</span>`,
          `      <button class="copy-btn" data-code="${esc(c.code)}" data-winery="${esc(c.winery)}" onclick="copyCode(this,this.dataset.code)">Copy</button>`,
          '    </div>',
        ].join('\n'),
    `    <div class="trust-row">${addedLabel(c.created_at)}<span class="fb-wrap" data-codeid="${esc(c.id || '')}">Worked? <button class="fb-btn" onclick="sendFeedback(this,'up')" aria-label="Code worked">👍</button><button class="fb-btn" onclick="sendFeedback(this,'down')" aria-label="Code did not work">👎</button></span></div>`,
    c.description ? `    <p class="card-description">${esc(c.description)}</p>` : '',
    `    <div class="card-footer">${expiryHTML(c.expiry)}<span class="discount">${esc(c.discount)}${c.conditions ? '<span class="conditions"> · ' + esc(c.conditions) + '</span>' : ''}</span></div>`,
    siteLink ? `    <a class="visit-site-link" href="${siteLink}" target="_blank" rel="${outbound.rel}" data-winery="${esc(c.winery)}" data-code="${esc(c.code)}" onclick="track('visit_site',this.dataset.winery,this.dataset.code)">Visit Site →</a>` : '',
    '  </div>',
    '</div>'
  ].filter(Boolean).join('\n');
}

function addedLabel(iso) {
  if (!iso) return '<span class="added-date"></span>';
  const d = new Date(iso);
  if (isNaN(d)) return '<span class="added-date"></span>';
  const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
  return `<span class="added-date">✓ Added ${label}</span>`;
}

function buildMetaDescription(displayName, description) {
  const fallback = 'Save on ' + esc(displayName) + ' wines. Find the latest promo codes, discounts and deals — updated daily on HeyVino.';
  if (!description || !description.trim()) return fallback;

  // Derive a unique, search-friendly description from the winery's actual
  // description text so each page has distinct content (avoids duplicate
  // meta descriptions across hundreds of pages, which hurts indexing).
  const clean = description.trim().replace(/\s+/g, ' ');
  const maxLen = 155;
  if (clean.length <= maxLen) {
    return esc(clean) + ' Find current promo codes on HeyVino.';
  }
  // Cut at the last full sentence that fits, otherwise at the last word boundary.
  const truncated = clean.slice(0, maxLen);
  const lastPeriod = truncated.lastIndexOf('. ');
  const lastSpace = truncated.lastIndexOf(' ');
  const cut = lastPeriod > 60 ? truncated.slice(0, lastPeriod + 1) : truncated.slice(0, lastSpace) + '…';
  return esc(cut);
}

function buildPage({ slug, displayName, description, cards, wineryWebsiteUrl, wineryAffiliateUrl, wineryRegion, related }) {
  const regionPage = REGION_PAGE[wineryRegion || ''];
  const regionLinkHtml = regionPage
    ? `<p style="margin:0.5rem 0 0;font-size:0.82rem;"><a href="/region/${regionPage.slug}" style="color:var(--wine);text-decoration:none;border-bottom:1px solid rgba(201,168,76,0.5);">See all ${esc(regionPage.title)} wine promo codes \u2192</a></p>`
    : '';
  const title     = esc(displayName) + ' Promo Codes &amp; Discounts ' + new Date().getFullYear() + ' | HeyVino';
  const metaDesc  = buildMetaDescription(displayName, description);
  const canonical = 'https://www.heyvinowine.com/winery.html?slug=' + esc(slug);
  const countText = cards.length > 0 ? cards.length + ' active code' + (cards.length !== 1 ? 's' : '') : '';

  // Structured data: breadcrumbs + the winery as an Organization.
  // \u003c escaping prevents a "</script>" inside description from breaking out of the tag.
  const canonicalRaw = 'https://www.heyvinowine.com/winery.html?slug=' + slug;
  const orgEntity = { '@type': 'Organization', name: displayName };
  if (description) orgEntity.description = description.slice(0, 500);
  if (wineryWebsiteUrl && /^https?:\/\//.test(wineryWebsiteUrl)) orgEntity.url = wineryWebsiteUrl;
  const ldJson = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://www.heyvinowine.com/' },
        { '@type': 'ListItem', position: 2, name: 'All Wineries', item: 'https://www.heyvinowine.com/wineries.html' },
        { '@type': 'ListItem', position: 3, name: displayName, item: canonicalRaw },
      ]},
      orgEntity,
    ],
  }).replace(/</g, '\\u003c');

  const noCodesOutbound = outboundLink(wineryAffiliateUrl, wineryWebsiteUrl);
  const noCodesSiteLink = noCodesOutbound ? noCodesOutbound.href : '';
  const relatedHtml = (related && related.length > 0) ? `<div class="related-wrap">
  <h2 class="related-heading">Related Wineries</h2>
  <div class="related-grid">
    ${related.map(r => `<a class="related-card" href="/winery.html?slug=${esc(r.slug)}">
      <div class="winery-name">${esc(r.name)}</div>
      ${r.region ? `<div class="winery-region">${esc(r.region)}</div>` : ''}
    </a>`).join('\n')}
  </div>
</div>` : '';

  // Split into Site-Wide Deals / Welcome Offers — offer_type is exhaustively
  // either 'sitewide' or 'welcome' in the data, so "not sitewide" safely
  // covers 'welcome' and guarantees every card lands in exactly one group
  // (never silently dropped). A group with zero cards renders nothing —
  // header included.
  function groupBlockHTML(title, subtext, groupCards) {
    if (groupCards.length === 0) return '';
    return `<div class="group-header">
      <div class="group-header-top">
        <h2 class="group-header-title">${esc(title)}</h2>
        <span class="group-header-count">(${groupCards.length})</span>
      </div>
      <p class="group-header-sub">${esc(subtext)}</p>
    </div>
    <div class="cards-grid">${groupCards.map(cardHTML).join('\n')}</div>`;
  }

  const cardsInner = cards.length === 0
    ? `<div class="cards-grid" id="cards"><div style="text-align:center;padding:4rem 1rem;grid-column:1/-1">
        <div style="font-size:2.5rem;margin-bottom:1rem">🥾</div>
        <div style="font-size:1rem;font-weight:600;color:var(--ink);margin-bottom:0.5rem">No active codes right now</div>
        <div style="font-size:0.85rem;color:var(--muted)">Check back soon — we update daily.</div>
        ${noCodesSiteLink ? `<a href="${noCodesSiteLink}" target="_blank" rel="${noCodesOutbound.rel}" data-winery="${esc(displayName)}" onclick="track('visit_site',this.dataset.winery,'')" style="display:inline-block;margin-top:1.25rem;font-size:0.85rem;font-weight:600;color:var(--wine);text-decoration:none;border-bottom:1.5px solid var(--gold);padding-bottom:2px;">Visit ${esc(displayName)} →</a>` : ''}
      </div></div>`
    : [
        groupBlockHTML('Site-Wide Deals', 'Open to everyone', cards.filter(c => c.offer_type === 'sitewide')),
        groupBlockHTML('Welcome Offers', 'For first-time customers', cards.filter(c => c.offer_type !== 'sitewide')),
      ].filter(Boolean).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="description" content="${metaDesc}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${metaDesc}">
<meta property="og:url" content="${canonical}">
<meta property="og:type" content="website">
<link rel="canonical" href="${canonical}">
<script type="application/ld+json">${ldJson}</script>
<script async src="https://www.googletagmanager.com/gtag/js?id=G-7KDQWZYYV5"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-7KDQWZYYV5');
</script>
<!-- Meta Pixel Code -->
<script>
!function(f,b,e,v,n,t,s)
{if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};
if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];
s.parentNode.insertBefore(t,s)}(window, document,'script',
'https://connect.facebook.net/en_US/fbevents.js');
fbq('init', '1011473105358234');
fbq('track', 'PageView');
</script>
<noscript><img height="1" width="1" style="display:none"
src="https://www.facebook.com/tr?id=1011473105358234&ev=PageView&noscript=1"
/></noscript>
<!-- End Meta Pixel Code -->
<title>${title}</title>
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,700;1,700&family=DM+Sans:wght@300;400;500;600&family=JetBrains+Mono:wght@800&display=swap" rel="stylesheet">
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --wine: #6B1E2A; --wine-deep: #3D0D14; --wine-light: #9B3A4A;
    --gold: #C9A84C; --gold-light: #E8D5A0; --cream: #FAF6EF;
    --stone: #E8E0D4; --ink: #1A0A0E; --muted: #7A6E64; --white: #fff;
  }
  html { scroll-behavior: smooth; overflow-x: hidden; }
  body { font-family: 'DM Sans', sans-serif; background: var(--cream); color: var(--ink); min-height: 100vh; overflow-x: hidden; }
  ::-webkit-scrollbar { width: 6px; } ::-webkit-scrollbar-thumb { background: var(--gold); border-radius: 3px; }

  nav { position: sticky; top: 0; z-index: 100; background: var(--wine-deep); border-bottom: 1px solid rgba(201,168,76,0.25); padding: 0 1rem; display: flex; align-items: center; justify-content: space-between; height: 62px; }
  .nav-logo { display: flex; align-items: center; gap: 10px; }
  .nav-logo img { height: 44px; width: 44px; border-radius: 8px; object-fit: cover; }
  .nav-logo-text { font-family: 'Playfair Display', serif; font-size: 1.4rem; color: var(--gold); font-style: italic; font-weight: 700; }
  .nav-logo small { display: none; font-style: italic; color: rgba(201,168,76,0.55); font-size: 0.78rem; font-weight: 400; }
  .nav-links { display: none; gap: 1.75rem; list-style: none; align-items: center; }
  .nav-links a { color: rgba(255,255,255,0.7); text-decoration: none; font-size: 0.8rem; font-weight: 500; letter-spacing: 0.08em; text-transform: uppercase; transition: color 0.2s; }
  .nav-links a:hover { color: var(--gold); }
  .nav-cta { background: var(--gold); color: var(--wine-deep); padding: 7px 18px; border-radius: 2px; font-size: 0.78rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; cursor: pointer; border: none; }

  .page-header { max-width: 1400px; margin: 0 auto; padding: 2rem 1rem 0; }
  .back-link { display: inline-flex; align-items: center; gap: 5px; color: var(--wine); font-size: 0.82rem; font-weight: 600; text-decoration: none; margin-bottom: 1.25rem; transition: color 0.15s; }
  .back-link:hover { color: var(--wine-light); }
  .page-h1 { font-family: 'Playfair Display', serif; font-size: clamp(1.6rem, 4vw, 2.6rem); color: var(--wine-deep); margin-bottom: 0.3rem; }
  .winery-description { font-size: 14px; color: #4a4040; line-height: 1.75; margin: 1rem 0 1.1rem; max-width: 760px; }
  .page-subtitle { color: var(--muted); font-size: 0.88rem; margin-bottom: 1.5rem; }

  .cards-wrap { max-width: 1400px; margin: 0 auto; padding: 1.25rem 1rem 3rem; }
  .cards-grid { display: grid; grid-template-columns: 1fr; gap: 1.1rem; margin-bottom: 1.75rem; }

  /* Offer-type group headers (Site-Wide Deals / Welcome Offers) — same
     Playfair Display / wine-deep styling already used by .related-heading
     below, plus a subtext line. */
  .group-header { margin-bottom: 1rem; }
  .group-header-top { display: flex; align-items: baseline; gap: 0.6rem; flex-wrap: wrap; }
  .group-header-title { font-family: 'Playfair Display', serif; font-size: 1.15rem; color: var(--wine-deep); }
  .group-header-count { font-size: 0.78rem; color: var(--muted); }
  .group-header-sub { font-size: 0.78rem; color: var(--muted); margin-top: 2px; }

  .card { background: var(--white); border: 3px solid var(--wine); border-radius: 18px; overflow: hidden; transition: box-shadow 0.2s, transform 0.2s; position: relative; animation: fadeUp 0.4s ease both; }
  .card:hover { box-shadow: 0 8px 28px rgba(107,30,42,0.1); transform: translateY(-2px); }
  .card.featured { border-color: var(--wine); box-shadow: 0 0 0 2px var(--gold); }
  .card-accent { height: 3px; }
  .accent-red { background: linear-gradient(90deg, var(--wine), var(--wine-light)); }
  .accent-white { background: linear-gradient(90deg, var(--gold), var(--gold-light)); }
  .accent-rose { background: linear-gradient(90deg, #E8739A, #F4A8C0); }
  .accent-sparkling { background: linear-gradient(90deg, #3C64A0, #6A8EC8); }
  .featured-tag { position: absolute; top: 10px; right: 12px; font-size: 0.63rem; color: var(--gold); font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; }
  .card-body { padding: 0.75rem; }
  .card-head { display: flex; align-items: flex-start; gap: 10px; margin-bottom: 0.7rem; }
  .winery-avatar { width: 44px; height: 44px; border-radius: 5px; border: 1px solid var(--stone); background: var(--cream); display: flex; align-items: center; justify-content: center; font-family: 'Playfair Display', serif; font-size: 1rem; color: var(--wine); font-weight: 700; flex-shrink: 0; }
  /* Winery logo band (wineries.logo_url): same band as partner tiles, shorter top padding when there is no Featured tag */
  .card:not(.featured) .card-logo { padding-top: 12px; height: 82px; }
  .card:not(.featured) .card-logo:has(img.sq) { height: 108px; }
  .card-logo.dark { background: #4A1B2E; border-bottom-color: #4A1B2E; }
  /* Partner logo band on featured partnership tiles (promo_codes.logo_url) */
  .card-logo { display: flex; align-items: center; justify-content: center; height: 92px; margin: -0.75rem -0.75rem 0.75rem; padding: 26px 14px 8px; background: var(--white); border-bottom: 1px solid var(--stone); }
  .card-logo img { max-height: 56px; max-width: 100%; width: auto; height: auto; object-fit: contain; display: block; }
  .card-logo img.sq { max-height: 84px; }
  .card-logo:has(img.sq) { height: 118px; }
  .winery-name { font-weight: 600; font-size: 0.88rem; color: var(--ink); line-height: 1.3; }
  .winery-region { font-size: 0.7rem; color: var(--muted); margin-top: 2px; }
  .badge { display: inline-block; padding: 3px 10px; border-radius: 100px; font-size: 0.68rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 0.7rem; }
  .badge-red { background: rgba(107,30,42,0.1); color: var(--wine); }
  .badge-white { background: rgba(201,168,76,0.15); color: #8B6914; }
  .badge-rose { background: rgba(232,115,154,0.12); color: #B5476F; }
  .badge-sparkling { background: rgba(60,100,160,0.1); color: #3C64A0; }
  .partner-badge { display: inline-block; padding: 2px 7px; margin-left: 6px; border-radius: 100px; font-size: 0.56rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; background: var(--wine); color: var(--gold); vertical-align: middle; }
  .code-block { background: var(--cream); border: 1.5px dashed var(--stone); border-radius: 5px; padding: 8px 10px; display: flex; align-items: center; gap: 8px; margin-bottom: 0.7rem; overflow: hidden; }
  .code-text { font-family: 'JetBrains Mono', 'Courier New', monospace; font-size: 0.9rem; font-weight: 800; color: var(--wine-deep); letter-spacing: 0.08em; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .copy-btn { flex-shrink: 0; background: var(--wine); color: var(--white); border: none; padding: 5px 10px; border-radius: 3px; font-size: 0.68rem; cursor: pointer; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; transition: background 0.15s; white-space: nowrap; }
  .copy-btn:hover { background: var(--wine-light); }
  .copy-btn.copied { background: #2D7A4F; }
  .code-text--none { font-family: inherit; letter-spacing: 0.02em; font-weight: 600; color: var(--muted); }
  .card-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.4rem; }
  .card-description { font-size: 0.85rem; color: #3D0D14; font-weight: 600; line-height: 1.5; margin: 0.5rem 0; }
  .expiry { display: flex; align-items: center; gap: 4px; font-size: 0.7rem; }
  .dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
  .dot-green { background: #2D7A4F; } .dot-amber { background: #D4831A; } .dot-red { background: #C0392B; }
  .expiry-text-green { color: var(--muted); } .expiry-text-amber { color: #D4831A; font-weight: 600; } .expiry-text-red { color: #C0392B; font-weight: 600; } .expiry-text-na { color: #9e9e9e; }
  .discount { font-weight: 700; color: var(--wine); font-size: 0.85rem; }
  .conditions { font-size: 0.7rem; font-weight: 400; color: var(--muted); }
  .visit-site-link { display: block; margin-top: 0.75rem; padding: 0.6rem 1rem; background: linear-gradient(180deg, #F3D27A 0%, #E0A82E 50%, #B07A1A 100%); border: 1px solid #9A6A16; box-shadow: inset 0 1px 0 rgba(255,255,255,0.5); color: var(--wine-deep); border-radius: 10px; text-align: center; font-size: 0.82rem; font-weight: 700; letter-spacing: 0.04em; text-decoration: none; transition: background 0.15s, color 0.15s, border-color 0.15s; }
  .visit-site-link:hover { background: var(--wine); border-color: var(--wine); color: var(--white); text-decoration: none; }

  .related-wrap { max-width: 1400px; margin: 0 auto; padding: 0 1rem 2.5rem; }
  .related-heading { font-family: 'Playfair Display', serif; font-size: 1.1rem; color: var(--wine-deep); margin-bottom: 0.85rem; }
  .related-grid { display: flex; flex-wrap: wrap; gap: 0.6rem; }
  .related-card { display: block; background: var(--white); border: 1px solid var(--stone); border-radius: 6px; padding: 0.6rem 0.85rem; text-decoration: none; flex: 1 1 150px; max-width: 240px; min-width: 0; transition: border-color 0.15s, box-shadow 0.15s; }
  .related-card:hover { border-color: var(--gold); box-shadow: 0 3px 10px rgba(107,30,42,0.08); }

  footer { background: var(--wine-deep); padding: 2rem 1rem 1.5rem; margin-top: 2rem; }
  .footer-grid { display: none; }
  .footer-tagline { color: rgba(255,255,255,0.38); font-size: 0.83rem; line-height: 1.7; }
  .footer-heading { font-size: 0.67rem; text-transform: uppercase; letter-spacing: 0.15em; color: var(--gold); margin-bottom: 0.85rem; font-weight: 600; }
  .footer-links { list-style: none; display: flex; flex-direction: column; gap: 7px; }
  .footer-links a { color: rgba(255,255,255,0.42); font-size: 0.82rem; text-decoration: none; transition: color 0.15s; }
  .footer-links a:hover { color: var(--gold-light); }
  .footer-social { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 4px; color: var(--gold); text-decoration: none; font-size: 0.75rem; }
  .footer-social:hover { color: var(--gold-light); }
  .footer-social svg { width: 22px; height: 22px; flex-shrink: 0; }
  .footer-social-mobile { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 4px; color: var(--gold); text-decoration: none; font-size: 0.75rem; }
  .footer-social-mobile:hover { color: var(--gold-light); }
  .footer-social-mobile svg { width: 22px; height: 22px; flex-shrink: 0; }
  .footer-bottom { border-top: 1px solid rgba(201,168,76,0.16); padding-top: 1.25rem; max-width: 1400px; margin: 0 auto; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 1rem; }
  .footer-copy { font-size: 0.7rem; color: rgba(255,255,255,0.26); }
  .footer-legal-links { font-size: 0.7rem; } .footer-legal-links a { color: rgba(255,255,255,0.4); text-decoration: none; } .footer-legal-links a:hover { color: var(--gold); }
  .trust-row { display: flex; align-items: center; justify-content: space-between; margin: -0.35rem 0 0.55rem; font-size: 0.66rem; color: #8a8580; }
  .added-date { letter-spacing: 0.02em; }
  .fb-wrap { display: inline-flex; align-items: center; gap: 4px; }
  .fb-btn { background: none; border: 1px solid rgba(0,0,0,0.12); border-radius: 4px; cursor: pointer; font-size: 0.72rem; padding: 1px 5px; line-height: 1.4; }
  .fb-btn:hover { border-color: var(--gold); }
  .fb-thanks { color: #2D7A4F; font-weight: 600; }
  .advertise-cta { background: transparent; border: 1px solid var(--gold); color: var(--gold); padding: 6px 16px; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.1em; cursor: pointer; border-radius: 2px; text-decoration: none; }

  @keyframes fadeUp { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: translateY(0); } }
  .card:nth-child(1){animation-delay:0.04s} .card:nth-child(2){animation-delay:0.08s} .card:nth-child(3){animation-delay:0.12s}
  .card:nth-child(4){animation-delay:0.16s} .card:nth-child(5){animation-delay:0.20s} .card:nth-child(6){animation-delay:0.24s}

  @media (min-width: 768px) {
    nav { padding: 0 2rem; }
    .nav-logo small { display: inline; }
    .nav-links { display: flex; }
    .page-header { padding: 2.5rem 2rem 0; }
    .cards-wrap { padding: 1.5rem 2rem 3rem; }
    .related-wrap { padding: 0 2rem 2.5rem; }
    .cards-grid { grid-template-columns: repeat(auto-fill, minmax(268px, 1fr)); }
    .card-body { padding: 1.1rem 1.25rem; }
    .card-logo { margin: -1.1rem -1.25rem 0.9rem; }
    .code-text { font-size: 1rem; letter-spacing: 0.08em; }
    .footer-grid { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap: 2.5rem; max-width: 1400px; margin: 0 auto 2rem; }
    .footer-social-mobile { display: none; }
    footer { padding: 2.5rem 2rem 1.5rem; }
  }

  @media (max-width: 768px) {
    .card { width: 100% !important; max-width: 100% !important; min-width: 0 !important; }
    .cards-grid { grid-template-columns: 1fr !important; width: 100% !important; padding: 0 !important; }
    .cards-wrap { padding: 0.75rem !important; overflow-x: hidden !important; }
    .code-block { display: flex !important; align-items: center !important; gap: 8px !important; width: 100% !important; }
    .code-text { flex: 1 !important; min-width: 0 !important; overflow: hidden !important; text-overflow: ellipsis !important; white-space: nowrap !important; }
    .copy-btn { flex-shrink: 0 !important; white-space: nowrap !important; }
  }
</style>
</head>
<body>

<nav>
  <div class="nav-logo">
    <a href="/index.html" style="display:flex;align-items:center;gap:10px;text-decoration:none;">
      <img src="/images/logo.png" alt="HeyVino Logo"/>
      <span class="nav-logo-text">HeyVino<sup style="font-size:0.5em;vertical-align:super;">&trade;</sup> <small>Wine deals, curated</small></span>
    </a>
  </div>
  <ul class="nav-links">
    <li><a href="/index.html">Home</a></li>
    <li><a href="/wineries.html">All Wineries</a></li>
    <li><a href="/partner.html">Partner With Us</a></li>
    <li><a href="/legacy.html">Legacy Promos</a></li>
    <li><a href="#" onclick="openAdvertiseModal();return false;">Advertise</a></li>
  </ul>
  <button class="nav-cta">Get Alerts</button>
</nav>

<div class="page-header">
  <a href="/wineries.html" class="back-link">&larr; All Wineries</a>
  <h1 class="page-h1">${esc(displayName)}</h1>
  ${description ? '<p class="winery-description">' + esc(description) + '</p>' : ''}
  ${countText ? '<p class="page-subtitle">' + countText + '</p>' : ''}
  ${regionLinkHtml}
</div>

<div class="cards-wrap">
  ${cardsInner}
</div>
${relatedHtml}
<footer>
  <div class="footer-grid">
    <div>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:0.5rem;">
        <img src="/images/logo.png" alt="HeyVino" style="width:40px;height:40px;border-radius:8px;object-fit:cover;"/>
        <span style="font-family:'Playfair Display',serif;font-size:1.4rem;color:var(--gold);font-style:italic;">HeyVino<sup style="font-size:0.5em;vertical-align:super;">&trade;</sup></span>
      </div>
      <p class="footer-tagline">The wine promo code aggregator — updated daily from 250+ winery newsletters worldwide.</p>
      <a class="footer-social" href="https://www.instagram.com/heyvinowine/" target="_blank" rel="noopener" aria-label="HeyVino on Instagram">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="4.6" stroke="currentColor" stroke-width="1.8"/><circle cx="17.4" cy="6.6" r="1.2" fill="currentColor"/></svg>
        Instagram
      </a>
    </div>
    <div>
      <div class="footer-heading">Browse</div>
      <ul class="footer-links">
        <li><a href="/index.html">All Deals</a></li>
        <li><a href="/wineries.html">By Winery</a></li>
        <li><a href="/index.html">Expiring Soon</a></li>
      </ul>
    </div>
    <div>
      <div class="footer-heading">Business</div>
      <ul class="footer-links">
        <li><a href="#" onclick="openAdvertiseModal();return false;">Advertise With Us</a></li>
        <li><a href="#" onclick="openAdvertiseModal();return false;">Partner Vineyards</a></li>
      </ul>
    </div>
    <div>
      <div class="footer-heading">Company</div>
      <ul class="footer-links">
        <li><a href="/privacy.html">Privacy Policy</a></li>
        <li><a href="/terms.html">Terms of Service</a></li>
        <li><a href="#" onclick="openAdvertiseModal();return false;">Contact</a></li>
      </ul>
    </div>
  </div>
  <div class="footer-bottom">
    <p style="font-size:0.72rem;color:rgba(255,255,255,0.4);text-align:center;width:100%;margin:0 0 0.5rem;line-height:1.5;">HeyVino may earn a commission when you purchase through links on this site. This does not affect the codes or wineries we feature.</p>
    <span class="footer-copy">&copy; ${new Date().getFullYear()} HeyVino<sup style="font-size:0.5em;vertical-align:super;">&trade;</sup> LLC &middot; HeyVinoWine.com &middot; Promotional codes sourced from publicly available winery communications.</span>
    <span class="footer-legal-links"><a href="/privacy.html">Privacy Policy</a> &nbsp;&middot;&nbsp; <a href="/terms.html">Terms of Use</a></span>
    <a class="advertise-cta" href="#" onclick="openAdvertiseModal();return false;">Advertise Here &rarr;</a>
    <a class="footer-social-mobile" href="https://www.instagram.com/heyvinowine/" target="_blank" rel="noopener" aria-label="HeyVino on Instagram">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="4.6" stroke="currentColor" stroke-width="1.8"/><circle cx="17.4" cy="6.6" r="1.2" fill="currentColor"/></svg>
      Instagram
    </a>
  </div>
</footer>

<script>
function copyCode(btn, code) {
  navigator.clipboard.writeText(code).then(function() {
    btn.textContent = '✓ Copied!';
    btn.classList.add('copied');
    setTimeout(function() { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 2000);
  });
  track('code_copy', btn.dataset.winery || '', code);
}
function track(event, winery, code) {
  try {
    var payload = JSON.stringify({ event: event, winery: winery || '', code: code || '', page: location.pathname + location.search });
    if (navigator.sendBeacon) { navigator.sendBeacon('/api/track', new Blob([payload], { type: 'application/json' })); }
    else { fetch('/api/track', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: payload }); }
  } catch (e) {}
  try {
    if (typeof fbq === 'function') {
      if (event === 'visit_site') fbq('trackCustom', 'OutboundClick', { winery: winery || '' });
      else if (event === 'code_copy') fbq('trackCustom', 'CodeCopy', { winery: winery || '', code: code || '' });
    }
  } catch (e) {}
}
function sendFeedback(btn, vote) {
  var wrap = btn.closest('.fb-wrap');
  var codeId = wrap && wrap.dataset.codeid;
  if (!codeId) return;
  wrap.innerHTML = '<span class="fb-thanks">Thanks!</span>';
  fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code_id: codeId, vote: vote }) }).catch(function(){});
}
function openAdvertiseModal() { document.getElementById('advertiseModal').style.display = 'flex'; }
function closeAdvertiseModal() { document.getElementById('advertiseModal').style.display = 'none'; }
function copyAdvertiseEmail() {
  navigator.clipboard.writeText('Stephen@heyvinowine.com');
  document.getElementById('copyEmailBtn').textContent = 'Copied!';
  setTimeout(function() { document.getElementById('copyEmailBtn').textContent = 'Copy'; }, 2000);
}
// The modal markup comes after this script, so attach once the page is parsed.
document.addEventListener('DOMContentLoaded', function () {
  var m = document.getElementById('advertiseModal');
  if (m) m.addEventListener('click', function (e) { if (e.target === this) closeAdvertiseModal(); });
});
</script>

<div id="advertiseModal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:1000;align-items:center;justify-content:center;">
  <div style="background:var(--cream);border-radius:8px;padding:2.5rem;max-width:420px;width:90%;text-align:center;position:relative;">
    <button onclick="closeAdvertiseModal()" style="position:absolute;top:12px;right:16px;background:none;border:none;font-size:1.4rem;cursor:pointer;color:var(--muted);">&times;</button>
    <div style="font-size:2.5rem;margin-bottom:1rem;">🍷</div>
    <h2 style="font-family:'Playfair Display',serif;color:var(--wine-deep);margin-bottom:0.75rem;font-size:1.3rem;">Work With HeyVino</h2>
    <p style="color:var(--muted);font-size:0.88rem;line-height:1.7;margin-bottom:1.5rem;">Interested in advertising or a promo code partnership? We'd love to hear from you. Reach out directly:</p>
    <div style="background:var(--wine-deep);border-radius:6px;padding:12px 16px;margin-bottom:1rem;display:flex;align-items:center;justify-content:space-between;gap:12px;">
      <span style="color:var(--gold);font-size:0.88rem;font-weight:600;">Stephen@heyvinowine.com</span>
      <button id="copyEmailBtn" onclick="copyAdvertiseEmail()" style="background:var(--gold);color:var(--ink);border:none;padding:6px 14px;border-radius:3px;font-size:0.75rem;font-weight:700;cursor:pointer;white-space:nowrap;">Copy</button>
    </div>
    <a href="mailto:Stephen@heyvinowine.com?subject=Advertise%20with%20HeyVino" style="display:block;background:var(--wine);color:white;padding:11px;border-radius:4px;font-size:0.85rem;font-weight:600;text-decoration:none;">Open in Email App &rarr;</a>
  </div>
</div>

</body>
</html>`;
}

async function handler(req, res) {
  const slug = (req.query.slug || '').trim().toLowerCase();

  if (!slug) {
    res.writeHead(302, { Location: '/wineries.html' });
    return res.end();
  }

  const searchName = slug.replace(/-/g, ' ');
  const headers = { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY };

  try {
    // Sequential, not parallel: the promo_codes lookup needs the winery's id,
    // which only exists once the wineries row comes back.
    const wineryRes = await fetch(SUPABASE_URL + '/rest/v1/wineries?select=id,name,description,website_url,region,related_slugs,affiliate_url,affiliate_network,logo_url,logo_bg&slug=eq.' + encodeURIComponent(slug) + '&is_active=eq.true&limit=1', { headers });
    const wineryData = wineryRes.ok ? await wineryRes.json() : [];
    const wineryId = (wineryData[0] || {}).id;

    // Look up by winery_id when the winery row was found — every active
    // promo_codes row has a correct winery_id, so this needs no name-based
    // fallback (a fallback would silently reintroduce the diacritic-mismatch
    // bug this replaces: ILIKE on an accent-stripped slug never matches a
    // real name like "Château Sainte Marguerite"). If the winery row itself
    // isn't found by slug, fall back to the old name-based lookup — same
    // behavior as before for that case (e.g. a deactivated/merged winery
    // whose codes still exist under the old name).
    const promoFilter = wineryId != null
      ? 'winery_id=eq.' + encodeURIComponent(wineryId)
      : 'winery_name=ilike.' + encodeURIComponent(searchName);
    const promoRes = await fetch(SUPABASE_URL + '/rest/v1/promo_codes?select=*&is_active=eq.true&' + promoFilter + '&order=is_featured.desc', { headers });

    const promoData  = promoRes.ok  ? await promoRes.json()  : [];

    // A deactivated/merged winery (e.g. a de-duped slug like the old
    // "ghost-block") has no active wineries row and, since its codes were
    // migrated to the real winery, no promo_codes rows either. Treat that
    // combination as "doesn't exist" rather than rendering a near-empty
    // page for a winery that was deliberately removed.
    if (wineryData.length === 0 && promoData.length === 0) {
      if (LEGACY_SLUGS[slug]) {
        res.writeHead(301, { Location: '/winery.html?slug=' + LEGACY_SLUGS[slug] });
        return res.end();
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(GONE_SLUGS.has(slug) ? 410 : 404).send('<!DOCTYPE html><html><head><title>Winery not found | HeyVino</title><meta name="robots" content="noindex"></head><body style="font-family:sans-serif;text-align:center;padding:4rem"><h1>Winery not found</h1><p><a href="/wineries.html">Browse all wineries</a></p></body></html>');
    }

    const description = (wineryData[0] || {}).description || '';
    const wineryWebsiteUrl = (wineryData[0] || {}).website_url || '';
    const wineryAffiliateUrl = (wineryData[0] || {}).affiliate_url || '';
    const wineryLogo = safeLogoUrl((wineryData[0] || {}).logo_url);
    const wineryLogoDark = (wineryData[0] || {}).logo_bg === 'maroon';
    const wineryRegion = (wineryData[0] || {}).region || (promoData[0] || {}).region || '';
    const displayName = (wineryData[0] || {}).name
      || (promoData.length > 0 ? promoData[0].winery_name : searchName.replace(/\b\w/g, c => c.toUpperCase()));

    // related_slugs order is editorial (curated by hand), so preserve it —
    // Supabase's `in.()` filter returns rows in its own order, not input order.
    let related = [];
    const relatedSlugs = (wineryData[0] || {}).related_slugs;
    if (Array.isArray(relatedSlugs) && relatedSlugs.length > 0) {
      const inList = relatedSlugs.map(s => encodeURIComponent(s)).join(',');
      const relRes = await fetch(SUPABASE_URL + '/rest/v1/wineries?select=name,slug,region,affiliate_url,affiliate_network&slug=in.(' + inList + ')&is_active=eq.true', { headers });
      const relData = relRes.ok ? await relRes.json() : [];
      const bySlug = new Map(relData.map(r => [r.slug, r]));
      related = relatedSlugs.map(s => bySlug.get(s)).filter(Boolean);
    }

    // A code can still be is_active=true but past its expiry_date in
    // America/New_York for up to ~24h until the next daily cleanup cron run
    // (api/cleanup.js) — don't display it as a card during that gap.
    const visiblePromoData = promoData.filter(row => !row.expiry_date || row.expiry_date >= todayET());

    const cards = visiblePromoData.map(row => ({
      winery:      row.winery_name     || '',
      code:        row.code            || '',
      discount:    row.discount_type === 'free_shipping' ? 'Free shipping'
                 : row.discount_type === 'percentage' && row.discount_amount ? row.discount_amount + '% off'
                 : row.discount_type === 'fixed'      && row.discount_amount ? '$' + row.discount_amount + ' off'
                 : row.discount_amount || row.discount || '',
      conditions:  row.conditions      || '',
      type:        row.varietal_type   || row.type       || 'red',
      varietal:    row.varietal        || '',
      region:      row.region          || '',
      country:     row.country         || '',
      expiry:      row.expiry_date     || row.expiry     || '',
      featured:    row.is_featured     || false,
      logo_url: safeLogoUrl(row.logo_url),
      winery_logo: wineryLogo,
      winery_logo_dark: wineryLogoDark,
      website_url: row.website_url     || '',
      affiliate_url: wineryAffiliateUrl,
      id:          row.id              || '',
      created_at:  row.created_at      || '',
      description: row.description     || '',
      offer_type:  row.offer_type      || ''
    }));

    const html = buildPage({ slug, displayName, description, cards, wineryWebsiteUrl, wineryAffiliateUrl, wineryRegion, related });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=60');
    return res.status(200).send(html);

  } catch (err) {
    console.error('winery SSR error:', err);
    const displayName = searchName.replace(/\b\w/g, c => c.toUpperCase());
    const html = buildPage({ slug, displayName, description: '', cards: [] });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  }
}

module.exports = handler;
module.exports.LEGACY_SLUGS = LEGACY_SLUGS;
