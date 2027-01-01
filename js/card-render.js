// Shared deal-card rendering for the homepage.
//
// Loaded two ways, so the live page and the prerendered snapshot produce
// IDENTICAL markup (no visible jump when live data replaces the snapshot):
//   - Browser: <script src="/js/card-render.js"> before the main inline
//     script in index.html. Top-level declarations become globals that the
//     rest of index.html calls (cardHTML, outboundLink, todayET, ...).
//   - Node: require('../js/card-render.js') in scripts/prerender-homepage.js.
//
// Keep this file free of DOM access and of page state (filters, sort,
// fetched maps) - everything it needs is passed in as arguments.
// api/winery.js still has its own card template (see "dual template" notes).

// discount_amount is TEXT and may be null/empty — always handled as a string,
// never parsed as a number. free_shipping never needs an amount; percentage/fixed
// with no amount (e.g. the live "LONGWKND" code) render the code alone, no label.
function affiliateCodeLabel(c) {
  const amt = c.discount_amount == null ? '' : String(c.discount_amount).trim();
  if (c.discount_type === 'free_shipping') return 'Free shipping';
  if (c.discount_type === 'percentage' && amt) return amt + '% off';
  if (c.discount_type === 'fixed' && amt) return '$' + amt + ' off';
  return '';
}

function affiliateOfferTypeRank(t) { return t === 'sitewide' ? 0 : t === 'welcome' ? 1 : 2; }

// sitewide before welcome (before anything else); within a group, soonest
// expiry_date first, NULL expiry sorts last.
function sortAffiliateCodes(codes) {
  return [...codes].sort((a, b) => {
    const rank = affiliateOfferTypeRank(a.offer_type) - affiliateOfferTypeRank(b.offer_type);
    if (rank !== 0) return rank;
    // String compare, not new Date(...) — YYYY-MM-DD sorts correctly as text
    // and avoids the UTC-midnight shift described above the expiry helpers.
    const ea = a.expiry_date || '9999-99-99';
    const eb = b.expiry_date || '9999-99-99';
    return ea < eb ? -1 : ea > eb ? 1 : 0;
  });
}

function affiliateCodeRowHTML(c) {
  const label = affiliateCodeLabel(c);
  return `<div class="affiliate-partner-code-row"><span class="affiliate-partner-code">${attr(c.code)}</span>${label ? `<span class="affiliate-partner-code-label">${attr(label)}</span>` : ''}</div>`;
}

function affiliatePartnerTile(r) {
  const href = safeAffiliateUrl(r.url);
  // banner_url only renders as an <img> when it's a valid http(s) URL — a
  // malformed value falls back to the text-only tile rather than an empty <img>.
  const bannerSrc = r.banner_url ? safeAffiliateUrl(r.banner_url) : '';
  const codes = Array.isArray(r.codes) ? r.codes : [];
  const codesHtml = codes.length
    ? `<div class="affiliate-partner-codes">${codes.map(affiliateCodeRowHTML).join('')}</div>`
    : '';
  const cardClass = 'affiliate-partner-card'
    + (bannerSrc ? ' affiliate-partner-card--banner' : '')
    + (codes.length ? ' affiliate-partner-card--with-codes' : '');
  // Fire-and-forget: onclick never calls preventDefault or awaits anything,
  // so the anchor's default navigation is completely unaffected either way.
  const trackAttr = ` onclick="trackAffiliateClick(${Number(r.id) || 0})"`;
  if (bannerSrc) {
    return `<a class="${cardClass}" href="${href}" target="_blank" rel="sponsored nofollow noopener"${trackAttr}><img class="affiliate-partner-banner" src="${bannerSrc}" alt="${attr(r.label)}" loading="lazy" onerror="affiliateBannerFallback(this)" onload="if(this.naturalWidth<10||this.naturalHeight<10)affiliateBannerFallback(this)"><span class="affiliate-partner-caption">${attr(r.label)}</span>${codesHtml}</a>`;
  }
  return `<a class="${cardClass}" href="${href}" target="_blank" rel="sponsored nofollow noopener"${trackAttr}>${attr(r.label)}${codesHtml}</a>`;
}

function toSlug(name) { return (name||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''); }

const FLAGS = { USA:"🇺🇸", us:"🇺🇸", France:"🇫🇷", france:"🇫🇷", Italy:"🇮🇹", italy:"🇮🇹", Spain:"🇪🇸", spain:"🇪🇸", Australia:"🇦🇺", australia:"🇦🇺", "New Zealand":"🇳🇿", Argentina:"🇦🇷", argentina:"🇦🇷", Germany:"🇩🇪", germany:"🇩🇪" };
const COUNTRY_CODES = { us:"USA", usa:"USA", it:"Italy", fr:"France", es:"Spain", au:"Australia", nz:"New Zealand", ar:"Argentina", de:"Germany", gb:"UK", uk:"UK" };
function normalizeCountry(c){ return COUNTRY_CODES[(c||'').toLowerCase()] || c || 'USA'; }
const AFFILIATE_URLS = { 'wineaccess.com': 'https://sovrn.co/18t2ocj', 'wine.com': 'https://click.linksynergy.com/deeplink?id=fjvvkCj02UA&mid=2025&murl=https%3A%2F%2Fwww.wine.com' };
function affiliateUrl(url){ try{ const u=new URL(url); if(u.protocol!=='https:'&&u.protocol!=='http:')return ''; return attr(AFFILIATE_URLS[u.hostname.replace(/^www\./,'')]||url); }catch{ return ''; } }
// True when website_url's hostname is a key in AFFILIATE_URLS — i.e. affiliateUrl()
// rewrote it to a retailer affiliate link, regardless of that entry's destination
// host (linksynergy, sovrn, or any future addition). Membership-based, not a
// hardcoded hostname list, so it keeps working as the map grows.
function isAffiliateMapOverride(url){ try{ const u=new URL(url); if(u.protocol!=='https:'&&u.protocol!=='http:')return false; return Object.prototype.hasOwnProperty.call(AFFILIATE_URLS, u.hostname.replace(/^www\./,'')); }catch{ return false; } }

function safeAffiliateUrl(url){ try{ const u=new URL(url); if(u.protocol!=='https:'&&u.protocol!=='http:')return ''; return attr(url); }catch{ return ''; } }
function outboundLink(affUrl, websiteUrl){
  const aff = safeAffiliateUrl(affUrl);
  if (aff) return { href: aff, rel: 'sponsored nofollow noopener' };
  const site = affiliateUrl(websiteUrl);
  if (site) return { href: site, rel: isAffiliateMapOverride(websiteUrl) ? 'sponsored nofollow noopener' : 'noopener' };
  return null;
}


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

function expiryHTML(expiry) {
  if(!expiry) return `<span class="expiry"><span class="expiry-text-na">No current expiration</span></span>`;
  if(isExpired(expiry)) return `<span class="expiry"><span class="dot dot-red"></span><span class="expiry-text-red">Expired</span></span>`;
  const d=daysLeft(expiry);
  if(d===0) return `<span class="expiry"><span class="dot dot-amber"></span><span class="expiry-text-amber">Ends today</span></span>`;
  if(d<=21) return `<span class="expiry"><span class="dot dot-amber"></span><span class="expiry-text-amber">⚠️ ${d}d left</span></span>`;
  return `<span class="expiry"><span class="dot dot-green"></span><span class="expiry-text-green">Exp ${formatExp(expiry)}</span></span>`;
}

function accentClass(t){return{red:"accent-red",white:"accent-white",rose:"accent-rose",sparkling:"accent-sparkling"}[t]||"accent-red";}
function badgeClass(t){return{red:"badge-red",white:"badge-white",rose:"badge-rose",sparkling:"badge-sparkling"}[t]||"badge-red";}

// Partner logos (promo_codes.logo_url) may be a site path under /images/
// or an https URL; anything else is ignored so the card falls back to initials.
function safeLogoUrl(u){u=String(u||'').trim();return /^https:\/\/[^\s"'<>]+$/i.test(u)||/^\/images\/[\w.\/-]+$/.test(u)?u:'';}
function cardHTML(c) {
  const initials=(c.winery||'??').split(" ").slice(0,2).map(w=>w[0]).join("").toUpperCase();
  const country=normalizeCountry(c.country);
  const flag=FLAGS[country]||"🌍";
  const regionStr=c.region?`${c.region}, ${country}`:country;
  const partnerBadge=c.affiliate_url?' <span class="partner-badge">Partner</span>':'';
  // Partner logo (promo_codes.logo_url) wins; otherwise the winery's own logo (wineries.logo_url), on maroon when logo_bg says so.
  const logoSrc=c.logo_url||c.winery_logo;
  const logoDark=!c.logo_url&&c.winery_logo_dark;
  const logo=logoSrc?`<div class="card-logo${logoDark?' dark':''}"><img src="${attr(logoSrc)}" alt="${attr(c.winery)} logo" loading="lazy" onload="if(this.naturalWidth/this.naturalHeight<1.5)this.classList.add('sq')" onerror="var h=this.parentNode.nextElementSibling,a=h&&h.querySelector('.winery-avatar');if(a)a.style.display='';this.parentNode.remove()"></div>`:'';
  return `<div class="card${c.featured?" featured":""}">
    <div class="card-accent ${accentClass(c.type)}"></div>
    ${c.featured?'<div class="featured-tag">⭐ Featured</div>':""}
    <div class="card-body">
    ${logo}
      <div class="card-head">
        <div class="winery-avatar"${logoSrc?' style="display:none"':''}>${initials}</div>
        <div><div class="winery-name"><a href="winery.html?slug=${toSlug(c.winery)}">${c.winery}</a>${partnerBadge}</div><div class="winery-region">${regionStr}</div></div>
      </div>
      <span class="badge ${badgeClass(c.type)}">${c.varietal}</span>
      ${isNoCode(c.code)
        ? `<div class="code-block code-block--none"><span class="code-text code-text--none">No code necessary</span></div>`
        : `<div class="code-block">
        <span class="code-text">${c.code}</span>
        <button class="copy-btn" data-code="${attr(c.code)}" data-winery="${attr(c.winery)}" onclick="copyCode(this)">Copy</button>
      </div>`}
      <div class="trust-row">
        ${addedLabel(c.created_at)}
        <span class="fb-wrap" data-codeid="${attr(c.id)}">Worked?
          <button class="fb-btn" onclick="sendFeedback(this,'up')" aria-label="Code worked">👍</button>
          <button class="fb-btn" onclick="sendFeedback(this,'down')" aria-label="Code did not work">👎</button>
        </span>
      </div>
      ${c.description?`<p class="card-description">${c.description}</p>`:''}
      <div class="card-footer">${expiryHTML(c.offer_type==='welcome'?null:c.expiry)}<span class="discount">${c.discountLabel}${c.conditionsLabel?`<span class="conditions"> · ${c.conditionsLabel}</span>`:''}</span></div>
      ${(()=>{const ob=outboundLink(c.affiliate_url,c.website_url);return ob?`<a class="visit-site-link" href="${ob.href}" target="_blank" rel="${ob.rel}" data-winery="${attr(c.winery)}" data-code="${attr(c.code)}" onclick="track('visit_site',this.dataset.winery,this.dataset.code)">Visit Site →</a>`:'';})()}
    </div>
  </div>`;
}

function isNoCode(code){return String(code||'').trim().toLowerCase()==='no code necessary';}
function attr(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');}
function addedLabel(iso){
  if(!iso) return '<span class="added-date"></span>';
  const d=new Date(iso);
  if(isNaN(d)) return '<span class="added-date"></span>';
  return `<span class="added-date">✓ Added ${d.toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'America/New_York'})}</span>`;
}

// ---------------------------------------------------------------------------
// Pure builders used by both the live page (index.html) and the prerender.
// ---------------------------------------------------------------------------

// One Supabase promo_codes row -> the card object cardHTML() expects.
// affMap: lowercase winery name -> affiliate_url; logoMap: winery_id -> {url,bg}.
function rowToCard(row, affMap, logoMap) {
  affMap = affMap || {}; logoMap = logoMap || {};
  return {
    id:         row.id,
    winery:     row.winery_name      || row.winery   || '',
    code:       row.code             || '',
    affiliate_url: affMap[(row.winery_name || row.winery || '').toLowerCase()] || '',
    discountLabel: row.discount_type === 'free_shipping'                         ? 'Free shipping'
               : row.discount_type === 'percentage' && row.discount_amount       ? row.discount_amount + '% off'
               : row.discount_type === 'fixed'      && row.discount_amount       ? '$' + row.discount_amount + ' off'
               : row.description || '',
    conditionsLabel: row.conditions || '',
    type:       row.varietal_type    || row.type      || 'red',
    varietal:   row.varietal         || '',
    region:     row.region           || '',
    country:    normalizeCountry(row.country),
    expiry:     row.expiry_date      || row.expiry    || '',
    featured:   row.is_featured      || row.featured  || false,
    logo_url: safeLogoUrl(row.logo_url),
    winery_logo: safeLogoUrl((logoMap[row.winery_id] || {}).url),
    winery_logo_dark: (logoMap[row.winery_id] || {}).bg === 'maroon',
    website_url: row.website_url || row.website || '',
    description: row.description || '',
    offer_type: row.offer_type || '',
    created_at: row.created_at || '',
    discount_type: row.discount_type || '',
    discount_amount: row.discount_amount == null ? '' : String(row.discount_amount).trim()
  };
}

// Hide rows still is_active=true but already past expiry_date in ET, then map
// and remove duplicates (same winery + code + first 40 chars of the offer).
function rowsToCards(rows, affMap, logoMap) {
  const today = todayET();
  const seen = new Set();
  return (Array.isArray(rows) ? rows : [])
    .filter(row => !row.expiry_date || row.expiry_date >= today)
    .map(row => rowToCard(row, affMap, logoMap))
    .filter(c => {
      const key = c.winery.toLowerCase() + '|' + c.code.toLowerCase() + '|' + (c.description || '').toLowerCase().slice(0, 40);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// Filtered + sorted cards -> { featured, groups } HTML strings for
// #featuredGroup and #cardGroups, exactly as render() has always built them.
function sectionsHTML(filtered) {
  const featuredCards=filtered.filter(c=>c.featured);
  const featuredIds=new Set(featuredCards.map(c=>c.id));
  const remaining=filtered.filter(c=>!featuredIds.has(c.id));
  // offer_type is exhaustively 'sitewide' or 'welcome', so "not sitewide"
  // covers 'welcome' and every remaining card lands in exactly one group.
  const sitewideCards=remaining.filter(c=>c.offer_type==="sitewide");
  const welcomeCards=remaining.filter(c=>c.offer_type!=="sitewide");
  const featuredSection=featuredCards.length?`<div class="featured-section"><div class="section-header featured-section-header"><h2 class="section-title">⭐ Featured Partnerships</h2><span class="section-count">${featuredCards.length} code${featuredCards.length!==1?"s":""}</span></div><div class="cards-grid">${featuredCards.map(c=>cardHTML({...c,featured:true})).join("")}</div></div>`:"";
  const sitewideSection=sitewideCards.length?`<div class="group-header"><div class="group-header-top"><h2 class="section-title">Site-Wide Deals</h2><span class="section-count">(${sitewideCards.length})</span></div><p class="group-header-sub">Open to everyone</p></div><div class="cards-grid">${sitewideCards.map(cardHTML).join("")}</div>`:"";
  const welcomeSection=welcomeCards.length?`<div class="group-header"><div class="group-header-top"><h2 class="section-title">Welcome Offers</h2><span class="section-count">(${welcomeCards.length})</span></div><p class="group-header-sub">For first-time customers</p></div><div class="cards-grid">${welcomeCards.map(cardHTML).join("")}</div>`:"";
  return { featured: featuredSection, groups: sitewideSection + welcomeSection };
}

// affiliate_links rows (already filtered to label+url, in sort order) plus the
// active promo rows for their wineries -> the tile list renderAffiliatePartners()
// draws. Codes show only on each winery's first tile, up to 3, sitewide first.
function buildAffiliateLinks(links, codeRows) {
  const firstLinkIdByWinery = {};
  links.forEach(r => {
    if (r.winery_id != null && !(r.winery_id in firstLinkIdByWinery)) firstLinkIdByWinery[r.winery_id] = r.id;
  });
  const codesByWinery = {};
  (Array.isArray(codeRows) ? codeRows : []).forEach(c => {
    if (!c.winery_id || !c.code) return;
    (codesByWinery[c.winery_id] = codesByWinery[c.winery_id] || []).push(c);
  });
  Object.keys(codesByWinery).forEach(id => {
    codesByWinery[id] = sortAffiliateCodes(codesByWinery[id]).slice(0, 3);
  });
  return links.map(r => ({
    ...r,
    codes: (r.winery_id != null && firstLinkIdByWinery[r.winery_id] === r.id) ? (codesByWinery[r.winery_id] || []) : [],
  }));
}
// Affiliate link rows first need their winery ids to fetch codes.
function affiliateCodeWineryIds(links) {
  const ids = [];
  links.forEach(r => { if (r.winery_id != null && !ids.includes(r.winery_id)) ids.push(r.winery_id); });
  return ids;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    toSlug, normalizeCountry, attr, isNoCode, addedLabel, expiryHTML, todayET, isExpired, daysLeft, formatExp,
    accentClass, badgeClass, safeLogoUrl, safeAffiliateUrl, affiliateUrl, isAffiliateMapOverride, outboundLink,
    cardHTML, rowToCard, rowsToCards, sectionsHTML,
    affiliateCodeLabel, sortAffiliateCodes, affiliateCodeRowHTML, affiliatePartnerTile, buildAffiliateLinks, affiliateCodeWineryIds,
  };
}
