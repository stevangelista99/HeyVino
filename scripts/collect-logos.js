// scripts/collect-logos.js
//
// Finds each active winery's logo on its own website, saves a cleaned-up PNG
// to images/logos/auto/<slug>.png, and writes logo-work/manifest.json plus a
// review page at logo-work/review.html. It does NOT touch the database or any
// site template: approved logos go live later through a separate SQL step.
//
// Setup (once):   npm install --no-save cheerio sharp
// Run:            node scripts/collect-logos.js
// Options:        --only slug-a,slug-b   retry specific wineries
//                 --force                re-download even if a logo file exists
//                 --limit 20             first N wineries only (quick test)
//                 --review-only          rebuild review.html from the manifest
//                 --retry-failed         retry only wineries with no logo yet (slower, longer timeout)
//                 --relight              redo white/light logos, looking for a dark version

const fs = require('fs');
const path = require('path');

let cheerio, sharp;
try {
  cheerio = require('cheerio');
  sharp = require('sharp');
} catch (e) {
  console.error('Missing packages. Run: npm install --no-save cheerio sharp');
  process.exit(1);
}

const SUPABASE_URL = 'https://lzeicurexdpludaltetf.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx6ZWljdXJleGRwbHVkYWx0ZXRmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc5NTY2NTMsImV4cCI6MjA5MzUzMjY1M30.94s0cX_FcJkUAJLT75MOo48ShZ0KZBRQUHVmdfSzf_8';

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'images', 'logos', 'auto');
const WORK_DIR = path.join(ROOT, 'logo-work');
const MANIFEST = path.join(WORK_DIR, 'manifest.json');
const REVIEW = path.join(WORK_DIR, 'review.html');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CONCURRENCY = 6;
const MAX_BYTES = 5 * 1024 * 1024;

const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const FORCE = args.includes('--force');
const REVIEW_ONLY = args.includes('--review-only');
const ONLY = argVal('--only') ? new Set(argVal('--only').split(',').map(s => s.trim()).filter(Boolean)) : null;
const LIMIT = argVal('--limit') ? parseInt(argVal('--limit'), 10) : null;
const RETRY_FAILED = args.includes('--retry-failed');
const RELIGHT = args.includes('--relight');
const TIMEOUT_MS = RETRY_FAILED ? 30000 : 15000;

// ---------- helpers ----------

async function fetchWithTimeout(url, accept, ms = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, 'Accept': accept || '*/*', 'Accept-Language': 'en-US,en;q=0.9' },
    });
  } finally {
    clearTimeout(t);
  }
}

async function getWineries() {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const url = `${SUPABASE_URL}/rest/v1/wineries?select=id,name,slug,website_url&is_active=eq.true&website_url=not.is.null&order=id`;
    const res = await fetch(url, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, Range: `${from}-${from + 999}` },
    });
    if (!res.ok) throw new Error(`Supabase wineries fetch failed: ${res.status} ${await res.text()}`);
    const rows = await res.json();
    all.push(...rows);
    if (rows.length < 1000) break;
  }
  return all.filter(w => w.slug && w.website_url);
}

function abs(u, base) {
  if (!u) return null;
  u = String(u).trim();
  if (!u || u.startsWith('javascript:')) return null;
  if (u.startsWith('data:')) return u;
  try { return new URL(u, base).href; } catch { return null; }
}

function largestFromSrcset(srcset) {
  if (!srcset) return null;
  let best = null, bestVal = -1;
  for (const part of srcset.split(',')) {
    const [u, d] = part.trim().split(/\s+/);
    if (!u) continue;
    const v = d ? parseFloat(d) : 1;
    if (v > bestVal) { bestVal = v; best = u; }
  }
  return best;
}

const BAD_HINT = /(hero|banner|slide|carousel|bottle|award|medal|badge|payment|visa|mastercard|amex|paypal|social|facebook|instagram|twitter|youtube|pinterest|tiktok|cart|search|close|menu-icon|hamburger|arrow|chevron|spinner|loader|placeholder|pixel|tracking)/;

// ---------- candidate discovery ----------

function findCandidates(html, baseUrl) {
  const $ = cheerio.load(html);
  const origin = new URL(baseUrl).origin;
  const cands = [];
  const push = (url, score, method, inlineSvg) => {
    if (!url && !inlineSvg) return;
    cands.push({ url, score, method, inlineSvg: inlineSvg || null });
  };

  // 1. schema.org JSON-LD "logo"
  $('script[type="application/ld+json"]').each((_, el) => {
    let data;
    try { data = JSON.parse($(el).contents().text()); } catch { return; }
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) return o.forEach(walk);
      if (o.logo) {
        const l = typeof o.logo === 'string' ? o.logo : (o.logo.url || o.logo.contentUrl);
        if (l) push(abs(l, baseUrl), 85, 'schema');
      }
      Object.values(o).forEach(walk);
    };
    walk(data);
  });

  // 2. <img> tags that look like the site logo
  $('img').each((i, el) => {
    const $el = $(el);
    const a = (n) => ($el.attr(n) || '');
    const own = [a('class'), a('id'), a('alt'), a('src'), a('data-src'), a('title')].join(' ').toLowerCase();
    const parentHay = $el.parents().slice(0, 4).map((_, p) => [$(p).attr('class') || '', $(p).attr('id') || ''].join(' ')).get().join(' ').toLowerCase();
    let score = 0;
    if (/logo/.test(own)) score += 60;
    else if (/logo|brand|site-title|navbar-brand/.test(parentHay)) score += 45;
    if ($el.closest('header, [class*="header"], [id*="header"], nav').length) score += 20;
    if ($el.closest('footer, [class*="footer"], [id*="footer"]').length) score -= 15;
    if (i < 5) score += 10;
    if (BAD_HINT.test(own)) score -= 40;
    if (/(white|light|reverse|inverse|knockout)/.test(own)) score -= 5;
    if (score < 40) return;
    const src = largestFromSrcset(a('srcset') || a('data-srcset')) || a('data-src') || a('data-lazy-src') || a('src');
    push(abs(src, baseUrl), score, 'img');
  });

  // 3. inline <svg> inside a logo / brand container
  const svgEl = $('[class*="logo"] svg, [id*="logo"] svg, [class*="brand"] svg, header a[href="/"] svg').first();
  if (svgEl.length) {
    let svg = $.html(svgEl);
    if (svg && svg.length > 200) {
      if (!/xmlns=/.test(svg)) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
      push(null, 55, 'inline-svg', svg);
    }
  }

  // 4. image inside the header's home link
  const homeImg = $(`header a[href="/"] img, header a[href="${origin}"] img, header a[href="${origin}/"] img`).first();
  if (homeImg.length) {
    const src = largestFromSrcset(homeImg.attr('srcset')) || homeImg.attr('data-src') || homeImg.attr('src');
    push(abs(src, baseUrl), 50, 'home-link');
  }

  // 5. app icons (square marks; lower priority than a real wordmark)
  $('link[rel~="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]').each((_, el) => {
    push(abs($(el).attr('href'), baseUrl), 30, 'touch-icon');
  });
  $('link[rel~="icon"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const sizes = ($(el).attr('sizes') || '').split(/\s+/).map(s => parseInt(s, 10) || 0);
    const big = Math.max(0, ...sizes);
    if (/\.svg(\?|$)/i.test(href) || ($(el).attr('type') || '').includes('svg') || big >= 96) {
      push(abs(href, baseUrl), 20, 'icon');
    }
  });
  push(origin + '/apple-touch-icon.png', 10, 'touch-icon-default');

  // sort by score, drop duplicates and junk
  const seen = new Set();
  return cands
    .filter(c => c.inlineSvg || (c.url && !/\.ico(\?|$)/i.test(c.url)))
    .sort((x, y) => y.score - x.score)
    .filter(c => {
      const k = c.inlineSvg ? 'svg:' + c.inlineSvg.length : c.url;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

// ---------- image processing ----------

async function loadCandidate(c) {
  if (c.inlineSvg) return { buf: Buffer.from(c.inlineSvg), isSvg: true };
  if (c.url.startsWith('data:')) {
    const m = c.url.match(/^data:([^;,]+)(;base64)?,(.*)$/s);
    if (!m) throw new Error('bad data url');
    const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
    return { buf, isSvg: m[1].includes('svg') };
  }
  const res = await fetchWithTimeout(c.url, 'image/avif,image/webp,image/png,image/svg+xml,image/*,*/*;q=0.8');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (type.includes('icon')) throw new Error('ico skipped');
  if (type.includes('text/html')) throw new Error('not an image');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('too large');
  const head = buf.subarray(0, 200).toString('utf8').trimStart();
  const isSvg = type.includes('svg') || /\.svg(\?|$)/i.test(c.url) || head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
  return { buf, isSvg };
}

async function processImage(buf, isSvg) {
  const input = () => sharp(buf, isSvg ? { density: 300 } : { animated: false });
  const meta = await input().metadata();
  if (!meta.width || !meta.height) throw new Error('unreadable image');
  if (!isSvg && (meta.width < 24 || meta.height < 24)) throw new Error('too small');
  // stats() reads the source image as-is, so only look for an alpha channel if the file has one
  const st = await input().stats();
  const hadTransparency = !!meta.hasAlpha && st.channels[st.channels.length - 1].min < 250;

  let pipeline = input().ensureAlpha();
  try {
    const trimmed = await pipeline.clone().trim({ threshold: 12 }).png().toBuffer();
    pipeline = sharp(trimmed);
  } catch { /* uniform image; keep untrimmed */ }

  const out = await pipeline
    .resize({ width: 320, height: 160, fit: 'inside', withoutEnlargement: true })
    .png({ compressionLevel: 9 })
    .toBuffer({ resolveWithObject: true });

  // stats on the final image
  const { data, info } = await sharp(out.data).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error(`unexpected channel count ${info.channels}`);
  let opaque = 0, lumSum = 0;
  const colors = new Set();
  for (let p = 0; p < data.length; p += 4) {
    if (data[p + 3] > 128) {
      opaque++;
      lumSum += (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
      colors.add(((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4));
    }
  }
  const total = info.width * info.height;
  const opaqueFrac = opaque / total;
  const avgLum = opaque ? lumSum / opaque : 0;

  const flags = [];
  if (opaque === 0) throw new Error('fully transparent');
  if (avgLum > 0.85 && (hadTransparency || opaqueFrac < 0.97)) flags.push('light-logo');
  if (opaqueFrac > 0.97 && colors.size > 1500) flags.push('photo-like');
  if (!isSvg && Math.max(meta.width, meta.height) < 96) flags.push('low-res');
  if (info.width / info.height > 6) flags.push('very-wide');

  return { png: out.data, width: info.width, height: info.height, flags };
}

// ---------- per winery ----------

async function collectOne(w) {
  const rec = { id: w.id, slug: w.slug, name: w.name, website_url: w.website_url, status: 'failed', method: null, source_url: null, width: null, height: null, flags: [], error: null };
  let html = null, finalUrl = w.website_url;
  for (const u of [w.website_url, (() => { try { return new URL(w.website_url).origin + '/'; } catch { return null; } })()].filter(Boolean)) {
    try {
      const res = await fetchWithTimeout(u, 'text/html,application/xhtml+xml');
      const text = await res.text();
      if (!res.ok) { rec.error = `homepage HTTP ${res.status}`; continue; }
      if (/<title>\s*(Just a moment|Attention Required|Access denied)/i.test(text)) { rec.error = 'blocked by bot protection'; continue; }
      html = text; finalUrl = res.url || u; break;
    } catch (e) {
      rec.error = `homepage ${e.name === 'AbortError' ? 'timeout' : e.message}`;
    }
  }
  if (!html) return rec;

  const cands = findCandidates(html, finalUrl);
  let fallback = null, light = null;
  const errs = [];
  const tryCand = async (c) => {
    const { buf, isSvg } = await loadCandidate(c);
    return { c, img: await processImage(buf, isSvg) };
  };
  for (const c of cands.slice(0, 10)) {
    // once a white/light logo is in hand, only a real logo candidate can replace it
    if (light && c.score < 40) break;
    try {
      const result = await tryCand(c);
      const flags = result.img.flags;
      if (flags.includes('photo-like')) { if (!fallback) fallback = result; continue; }
      if (flags.includes('light-logo')) {
        if (!light) {
          light = result;
          // guess a dark version of the same file (logo-white.png -> logo-black.png, etc.)
          if (c.url && !c.url.startsWith('data:')) {
            const variants = new Set();
            for (const [re, to] of [[/white/gi, 'black'], [/white/gi, 'dark'], [/light/gi, 'dark'], [/[-_]?white/gi, ''], [/[-_]?light/gi, '']]) {
              if (re.test(c.url)) variants.add(c.url.replace(re, to));
            }
            for (const v of [...variants].slice(0, 4)) {
              if (v === c.url) continue;
              try {
                const r = await tryCand({ url: v, score: c.score, method: c.method + '-dark' });
                if (!r.img.flags.includes('light-logo') && !r.img.flags.includes('photo-like')) return save(rec, r);
              } catch { /* variant doesn't exist */ }
            }
          }
        }
        continue;
      }
      return save(rec, result);
    } catch (e) {
      errs.push(`${c.method}: ${e.message}`);
      rec.error = errs.slice(0, 3).join(' | ');
    }
  }
  if (light) return save(rec, light);
  if (fallback) return save(rec, fallback);
  rec.error = rec.error || 'no logo candidates found';
  return rec;
}

function save(rec, { c, img }) {
  fs.writeFileSync(path.join(OUT_DIR, `${rec.slug}.png`), img.png);
  return Object.assign(rec, {
    status: 'ok', method: c.method, source_url: c.inlineSvg ? '(inline svg)' : (c.url.startsWith('data:') ? '(data url)' : c.url),
    width: img.width, height: img.height, flags: img.flags, error: null,
  });
}

// ---------- review page ----------

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])); }

function writeReview(manifest) {
  const rows = Object.values(manifest).sort((a, b) => a.name.localeCompare(b.name));
  const ok = rows.filter(r => r.status === 'ok');
  const failed = rows.filter(r => r.status !== 'ok');
  const flagged = ok.filter(r => r.flags.length);
  const v = Date.now();
  const tile = (r) => `
  <div class="tile${r.flags.length ? ' flagged' : ''}" data-slug="${esc(r.slug)}" data-flagged="${r.flags.length ? 1 : 0}">
    <div class="previews">
      <div class="box white"><img src="../images/logos/auto/${esc(r.slug)}.png?v=${v}" alt=""></div>
      <div class="box dark"><img src="../images/logos/auto/${esc(r.slug)}.png?v=${v}" alt=""></div>
    </div>
    <div class="name">${esc(r.name)}</div>
    <div class="meta">${esc(r.slug)} · ${esc(r.method)} · ${r.width}×${r.height}</div>
    ${r.flags.length ? `<div class="flags">${r.flags.map(esc).join(', ')}</div>` : ''}
    <label class="rej"><input type="checkbox" class="reject"> Reject</label>
    <label class="rej"><input type="checkbox" class="dark-bg"${r.flags.includes('light-logo') ? ' checked' : ''}> Needs dark background</label>
  </div>`;
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>HeyVino logo review</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; background: #f6f2ec; color: #2b1d22; }
  h1 { font-size: 22px; margin: 0 0 4px; } .sub { color: #6b5a60; margin-bottom: 16px; }
  .bar { position: sticky; top: 0; background: #f6f2ec; padding: 10px 0; z-index: 2; display: flex; gap: 8px; flex-wrap: wrap; align-items: center; border-bottom: 1px solid #ddd; }
  button { padding: 6px 12px; border: 1px solid #4A1B2E; background: #fff; color: #4A1B2E; border-radius: 6px; cursor: pointer; }
  button.on { background: #4A1B2E; color: #fff; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; margin-top: 14px; }
  .tile { background: #fff; border: 1px solid #e4dcd3; border-radius: 8px; padding: 10px; font-size: 13px; }
  .tile.flagged { border-color: #d39b2a; }
  .tile.rejected { opacity: .45; outline: 2px solid #b3261e; }
  .previews { display: flex; gap: 8px; margin-bottom: 8px; }
  .box { width: 88px; height: 44px; border: 1px solid #e4dcd3; border-radius: 5px; display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 3px; box-sizing: border-box; }
  .box.white { background: #fff; } .box.dark { background: #4A1B2E; }
  .box img { max-width: 100%; max-height: 100%; object-fit: contain; }
  .name { font-weight: 600; } .meta { color: #7a6a70; font-size: 11px; word-break: break-all; }
  .flags { color: #9a6400; font-size: 11px; margin-top: 2px; }
  .rej { display: block; margin-top: 4px; font-size: 12px; }
  textarea { width: 100%; height: 110px; margin-top: 8px; font-family: monospace; font-size: 12px; }
  .failed { margin-top: 28px; } .failed li { font-size: 12px; margin: 2px 0; }
</style></head><body>
<h1>Logo review</h1>
<div class="sub">${ok.length} logos found, ${flagged.length} flagged for a closer look, ${failed.length} with no logo (they keep initials). Each logo is shown at real card size (88×44) on white and on the HeyVino maroon. Tick <b>Reject</b> for anything wrong; white logos come pre-ticked <b>Needs dark background</b> (they will sit on the maroon): untick any that read fine on white, tick any others that need it.</div>
<div class="bar">
  <button data-f="all" class="on">All (${ok.length})</button>
  <button data-f="flagged">Flagged (${flagged.length})</button>
  <span style="flex:1"></span>
  <span id="count">0 rejected, 0 dark</span>
</div>
<div class="grid">${ok.map(tile).join('')}</div>
<h2 style="font-size:16px;margin-top:24px">Paste this back to Claude</h2>
<textarea id="out" readonly></textarea>
<div class="failed"><h2 style="font-size:16px">No logo found (${failed.length})</h2><ul>
${failed.map(r => `<li><b>${esc(r.name)}</b> (${esc(r.slug)}): ${esc(r.error)}</li>`).join('\n')}
</ul></div>
<script>
  const out = document.getElementById('out'), count = document.getElementById('count');
  function update() {
    const rej = [...document.querySelectorAll('.tile')].filter(t => t.querySelector('.reject').checked).map(t => t.dataset.slug);
    const dark = [...document.querySelectorAll('.tile')].filter(t => t.querySelector('.dark-bg').checked && !t.querySelector('.reject').checked).map(t => t.dataset.slug);
    document.querySelectorAll('.tile').forEach(t => t.classList.toggle('rejected', t.querySelector('.reject').checked));
    out.value = 'REJECT: ' + (rej.join(', ') || 'none') + '\\nDARK_BG: ' + (dark.join(', ') || 'none');
    count.textContent = rej.length + ' rejected, ' + dark.length + ' dark';
  }
  document.addEventListener('change', update);
  document.querySelectorAll('.bar button').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.bar button').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('.tile').forEach(t => { t.style.display = (b.dataset.f === 'all' || t.dataset.flagged === '1') ? '' : 'none'; });
  }));
  update();
</script>
</body></html>`;
  fs.writeFileSync(REVIEW, html);
}

// ---------- main ----------

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : {};

  if (!REVIEW_ONLY) {
    let wineries = await getWineries();
    if (ONLY) wineries = wineries.filter(w => ONLY.has(w.slug));
    if (RETRY_FAILED) wineries = wineries.filter(w => !manifest[w.slug] || manifest[w.slug].status !== 'ok');
    else if (RELIGHT) wineries = wineries.filter(w => manifest[w.slug] && manifest[w.slug].status === 'ok' && (manifest[w.slug].flags || []).includes('light-logo'));
    else if (!FORCE && !ONLY) wineries = wineries.filter(w => !(manifest[w.slug] && manifest[w.slug].status === 'ok' && fs.existsSync(path.join(OUT_DIR, `${w.slug}.png`))));
    if (LIMIT) wineries = wineries.slice(0, LIMIT);
    console.log(`Collecting logos for ${wineries.length} wineries...`);

    let done = 0;
    const queue = [...wineries];
    const worker = async () => {
      while (queue.length) {
        const w = queue.shift();
        let rec;
        try { rec = await collectOne(w); } catch (e) { rec = { id: w.id, slug: w.slug, name: w.name, website_url: w.website_url, status: 'failed', flags: [], error: e.message }; }
        if (!(rec.status !== 'ok' && manifest[w.slug] && manifest[w.slug].status === 'ok')) manifest[w.slug] = rec;
        done++;
        if (done % 25 === 0 || done === wineries.length) {
          fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
          console.log(`  ${done}/${wineries.length}`);
        }
      }
    };
    await Promise.all(Array.from({ length: RETRY_FAILED ? 3 : CONCURRENCY }, worker));
    fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
  }

  writeReview(manifest);
  const rows = Object.values(manifest);
  const ok = rows.filter(r => r.status === 'ok');
  const byMethod = {};
  ok.forEach(r => { byMethod[r.method] = (byMethod[r.method] || 0) + 1; });
  console.log('\nSUMMARY');
  console.log(`  wineries checked: ${rows.length}`);
  console.log(`  logos found:      ${ok.length}  (${Object.entries(byMethod).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  console.log(`  flagged:          ${ok.filter(r => r.flags.length).length}`);
  console.log(`  no logo:          ${rows.length - ok.length}`);
  console.log(`\nReview page: ${REVIEW}`);
}

main().catch(e => { console.error(e); process.exit(1); });
