// scripts/collect-logos-browser.js
//
// Second pass for winery logos, using a real (headless) Chrome so it gets past
// bot protection and JavaScript-built sites that the plain collector missed.
// Works on the wineries that still have no logo or whose logo was rejected,
// saves PNGs to images/logos/auto/<slug>.png and a header screenshot of every
// site to logo-work/headers/<slug>.jpg for review. Never touches the database.
//
// Setup (once):  npm install --no-save cheerio sharp playwright
//                npx playwright install chromium
// Run:           node scripts/collect-logos-browser.js
// Options:       --only slug-a,slug-b    just these wineries
//                --limit 5               first N only (quick test)
//                --exe <path-to-chrome>  use an installed Chrome instead of Playwright's
//                --retry-load-errors     only redo wineries whose page failed to load last time
//                --slugs-file <file>     only the wineries listed in this file (one slug per line)
//                --candidates <file>     JSON {slug: [url, url, ...]} of website addresses to try in order
//                                        (for wineries whose saved address is dead or has moved)
//                --headed                show the Chrome window (gets past more bot checks)

const fs = require('fs');
const path = require('path');

let sharp, chromium;
try {
  sharp = require('sharp');
  ({ chromium } = require('playwright'));
} catch (e) {
  console.error('Missing packages. Run: npm install --no-save cheerio sharp playwright  and then  npx playwright install chromium');
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'images', 'logos', 'auto');
const WORK_DIR = path.join(ROOT, 'logo-work');
const HEAD_DIR = path.join(WORK_DIR, 'headers');
const MANIFEST = path.join(WORK_DIR, 'manifest.json');
const BROWSER_MANIFEST = path.join(WORK_DIR, 'browser-manifest.json');
const REJECTED = path.join(WORK_DIR, 'rejected.txt');

const args = process.argv.slice(2);
const argVal = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const ONLY = argVal('--only') ? new Set(argVal('--only').split(',').map(s => s.trim()).filter(Boolean)) : null;
const LIMIT = argVal('--limit') ? parseInt(argVal('--limit'), 10) : null;
const EXE = argVal('--exe');
const RETRY_LOAD = args.includes('--retry-load-errors');
const SLUGS_FILE = argVal('--slugs-file');
const CANDIDATES = argVal('--candidates');
const HEADED = args.includes('--headed');
const PAGES = 3;

// ---------- image processing (same rules as collect-logos.js) ----------

async function processImage(buf, isSvg) {
  const input = () => sharp(buf, isSvg ? { density: 300 } : { animated: false });
  const meta = await input().metadata();
  if (!meta.width || !meta.height) throw new Error('unreadable image');
  if (!isSvg && (meta.width < 24 || meta.height < 24)) throw new Error('too small');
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
  if (opaque === 0) throw new Error('fully transparent');
  const opaqueFrac = opaque / (info.width * info.height);
  const avgLum = lumSum / opaque;
  const flags = [];
  if (avgLum > 0.85 && (hadTransparency || opaqueFrac < 0.97)) flags.push('light-logo');
  if (opaqueFrac > 0.97 && colors.size > 1500) flags.push('photo-like');
  if (!isSvg && Math.max(meta.width, meta.height) < 96) flags.push('low-res');
  if (info.width / info.height > 6) flags.push('very-wide');
  return { png: out.data, width: info.width, height: info.height, flags };
}

// ---------- in-page candidate finder ----------
// Runs inside the page. Tags each candidate element with data-hv-cand="<n>" so
// it can be screenshotted later if downloading its image fails.
function findCandidatesInPage() {
  const hay = (el) => {
    let s = '', e = el;
    for (let i = 0; i < 4 && e; i++, e = e.parentElement) {
      const cn = e.className && e.className.baseVal !== undefined ? e.className.baseVal : (e.className || '');
      s += ' ' + cn + ' ' + (e.id || '') + ' ' + ((e.getAttribute && (e.getAttribute('alt') || e.getAttribute('aria-label') || e.getAttribute('title'))) || '');
    }
    return s.toLowerCase();
  };
  const O = location.origin, out = [];
  let n = 0;
  const docH = document.documentElement.scrollHeight;
  for (const el of document.querySelectorAll('img,svg,a[class*=logo],div[class*=logo],span[class*=logo],h1 a')) {
    if (el.tagName.toLowerCase() === 'svg' && el.parentElement && el.parentElement.closest('svg')) continue;
    const r = el.getBoundingClientRect();
    const inFooter = !!el.closest('footer,[class*=footer],[id*=footer]');
    if (r.width < 30 || r.height < 12) continue;
    if (!inFooter && (r.top > 450 || r.bottom <= 0)) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;
    const h = hay(el);
    let s = 0;
    if (/logo|brand|site-title|wordmark/.test(h)) s += 50;
    if (el.closest('header,nav,[class*=header],[id*=header]')) s += 20;
    if (el.closest(`a[href="/"],a[href="${O}/"],a[href="${O}"],a[href="./"],a[href="index.html"]`)) s += 25;
    if (/hero|banner|slide|carousel|bottle|award|medal|social|facebook|instagram|cart|search|menu|hamburger|close|arrow|chevron|badge|cookie|payment|certif|sustainab/.test(h)) s -= 40;
    if (r.width > 700 || r.height > 260) s -= 40;
    if (inFooter) s -= 10; else s -= Math.max(0, (r.top - 150) / 10);
    if (!inFooter && r.top < 160 && el.closest('a[href]') && /^https?:\/\/[^/]+\/?([?#].*)?$/.test(el.closest('a[href]').href) && el.closest('a[href]').href.startsWith(O)) s += 20;
    let src = null, kind = null;
    const tag = el.tagName.toLowerCase();
    if (tag === 'img') { src = el.currentSrc || el.src; kind = 'img'; }
    else if (tag === 'svg') { kind = 'svg'; }
    else { const m = cs.backgroundImage.match(/url\("?(.*?)"?\)/); if (m) { src = m[1]; kind = 'bg'; } }
    if (!kind) continue;
    if (s < 20) continue;
    el.setAttribute('data-hv-cand', String(n));
    out.push({ n, s: Math.round(s), kind, src, svg: kind === 'svg' && el.outerHTML.length < 200000 ? el.outerHTML : null, w: Math.round(r.width), h: Math.round(r.height), t: Math.round(r.top) });
    n++;
  }
  out.sort((a, b) => b.s - a.s);
  return out.slice(0, 6);
}

// ---------- per winery ----------

async function collectOne(context, w, prevSource) {
  const rec = { id: w.id, slug: w.slug, name: w.name, website_url: w.website_url, status: 'failed', method: null, source_url: null, width: null, height: null, flags: [], error: null, header: null };
  const page = await context.newPage();
  try {
    // try each candidate address (plus www / no-www and https variants) until one loads
    const tries = [];
    for (const u of (w.candidates && w.candidates.length ? w.candidates : [w.website_url])) {
      tries.push(u);
      try {
        const x = new URL(u);
        const alt = new URL(u); alt.hostname = x.hostname.startsWith('www.') ? x.hostname.slice(4) : 'www.' + x.hostname;
        tries.push(alt.href);
        if (x.protocol === 'http:') { const h = new URL(u); h.protocol = 'https:'; tries.push(h.href); }
      } catch { /* bad url */ }
    }
    let loaded = false;
    for (const u of [...new Set(tries)]) {
      try {
        const resp = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 });
        if (resp && resp.status() >= 500) { rec.error = `page load: HTTP ${resp.status()} at ${u}`; continue; }
        loaded = true; rec.loaded_url = page.url(); break;
      } catch (e) {
        rec.error = 'page load: ' + e.message.split('\n')[0];
        // a failed load leaves Chrome's error page navigating; settle on a blank page before the next try
        await page.waitForTimeout(800);
        await page.goto('about:blank').catch(() => {});
      }
    }
    if (!loaded) return rec;
    await page.waitForTimeout(3500);

    // bot checks ("Just a moment", "Performing security verification"): give them time to clear
    for (let i = 0; i < 6; i++) {
      const t = ((await page.title().catch(() => '')) + ' ' + (await page.evaluate(() => (document.body ? document.body.innerText : '').slice(0, 400)).catch(() => ''))).toLowerCase();
      if (!/just a moment|security verification|verify you are human|verifying you are|please wait a moment|attention required|checking your browser|verification required/.test(t)) break;
      await page.waitForTimeout(3000);
    }

    // parked or for-sale domains
    const bodyText = (await page.evaluate(() => (document.body ? document.body.innerText : '').slice(0, 2000)).catch(() => '')).toLowerCase();
    if (/buy this domain|domain (is|may be) for sale|is parked free|this domain is for sale|get this domain|related searches|site not available|web server is returning an unknown error/.test(bodyText)) {
      rec.error = 'parked, for-sale or broken site';
      try { await page.screenshot({ path: path.join(HEAD_DIR, `${w.slug}.jpg`), type: 'jpeg', quality: 70, clip: { x: 0, y: 0, width: 1366, height: 260 } }); rec.header = `headers/${w.slug}.jpg`; } catch {}
      return rec;
    }

    // age gates: click the "yes / I am 21 / enter" button if there is one
    try {
      const gate = page.locator('button, a, input[type=button], input[type=submit], [role=button]').filter({ hasText: /^\s*(yes|yes[,!.]? i am|i am( over)? 21|i'?m( over)? 21|i am of legal|over 21|21\+|enter( site| the site)?|affirm|confirm|i agree)\b/i });
      if (await gate.count()) { await gate.first().click({ timeout: 3000 }); await page.waitForTimeout(1500); }
    } catch { /* no age gate */ }

    // let lazy-loaded footer logos load
    try { await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(1500); await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(800); } catch {}
    try {
      await page.screenshot({ path: path.join(HEAD_DIR, `${w.slug}.jpg`), type: 'jpeg', quality: 70, clip: { x: 0, y: 0, width: 1366, height: 260 } });
      rec.header = `headers/${w.slug}.jpg`;
    } catch { /* screenshot is only a review aid */ }

    const cands = await page.evaluate(findCandidatesInPage);
    // last resort: the site's large app icon (square mark), if it has one
    const icon = await page.evaluate(() => {
      let best = null, bestSize = 0;
      for (const l of document.querySelectorAll('link[rel~="apple-touch-icon"],link[rel="apple-touch-icon-precomposed"],link[rel~="icon"]')) {
        const size = Math.max(0, ...((l.getAttribute('sizes') || '').split(/\s+/).map(x => parseInt(x, 10) || 0)));
        const isSvg = /\.svg(\?|$)/i.test(l.href) || (l.type || '').includes('svg');
        const score = isSvg ? 999 : (/apple-touch/.test(l.rel) ? Math.max(size, 180) : size);
        if (score >= 120 && score > bestSize && !/\.ico(\?|$)/i.test(l.href)) { best = l.href; bestSize = score; }
      }
      return best;
    }).catch(() => null);
    if (icon) cands.push({ n: -1, s: 0, kind: 'icon', src: icon, svg: null });
    if (!cands.length) { rec.error = 'no logo-like element in the page header'; return rec; }

    let light = null, photo = null;
    const errs = [];
    for (const c of cands) {
      if (c.src && prevSource.includes(c.src)) { errs.push('same image as the rejected one'); continue; }
      let result = null;
      try {
        let buf = null, isSvg = false;
        if (c.kind === 'svg' && c.svg) {
          let svg = c.svg;
          if (!/xmlns=/.test(svg)) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
          buf = Buffer.from(svg); isSvg = true;
        } else if (c.src && c.src.startsWith('data:')) {
          const m = c.src.match(/^data:([^;,]+)(;base64)?,(.*)$/s);
          if (m) { buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])); isSvg = m[1].includes('svg'); }
        } else if (c.src) {
          const res = await page.request.get(c.src, { timeout: 20000 });
          if (res.ok()) {
            buf = await res.body();
            const type = res.headers()['content-type'] || '';
            const head = buf.subarray(0, 200).toString('utf8').trimStart();
            isSvg = type.includes('svg') || /\.svg(\?|$)/i.test(c.src) || head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
            if (type.includes('icon')) buf = null;
          }
        }
        if (buf) {
          try { result = { c, img: await processImage(buf, isSvg), method: 'browser-' + c.kind }; }
          catch (e) { errs.push(`${c.kind}: ${e.message}`); }
        }
        if (!result && c.n < 0) throw new Error('icon download failed');
        if (!result) {
          // fall back to a screenshot of the element as it renders on the page
          const shot = await page.locator(`[data-hv-cand="${c.n}"]`).first().screenshot({ omitBackground: true, timeout: 10000 });
          result = { c, img: await processImage(shot, false), method: 'browser-screenshot' };
        }
      } catch (e) {
        errs.push(`${c.kind}: ${e.message.split('\n')[0]}`);
        continue;
      }
      const f = result.img.flags;
      if (f.includes('photo-like')) { if (!photo) photo = result; continue; }
      if (f.includes('light-logo')) { if (!light) light = result; continue; }
      return save(rec, result);
    }
    if (light) return save(rec, light);
    if (photo) return save(rec, photo);
    rec.error = errs.slice(0, 3).join(' | ') || 'no usable logo';
    return rec;
  } finally {
    await page.close().catch(() => {});
  }
}

function save(rec, { c, img, method }) {
  fs.writeFileSync(path.join(OUT_DIR, `${rec.slug}.png`), img.png);
  return Object.assign(rec, {
    status: 'ok', method, source_url: c.kind === 'svg' ? '(inline svg)' : (c.src && c.src.startsWith('data:') ? '(data url)' : c.src),
    width: img.width, height: img.height, flags: img.flags, error: null,
  });
}

// ---------- main ----------

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(HEAD_DIR, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const rejected = new Set(fs.existsSync(REJECTED) ? fs.readFileSync(REJECTED, 'utf8').split(/\s+/).filter(Boolean) : []);
  const bm = fs.existsSync(BROWSER_MANIFEST) ? JSON.parse(fs.readFileSync(BROWSER_MANIFEST, 'utf8')) : {};

  let todo = Object.values(manifest).filter(r => r.status !== 'ok' || rejected.has(r.slug));
  if (ONLY) todo = Object.values(manifest).filter(r => ONLY.has(r.slug));
  if (SLUGS_FILE) { const want = new Set(fs.readFileSync(SLUGS_FILE, 'utf8').split(/\s+/).filter(Boolean)); todo = Object.values(manifest).filter(r => want.has(r.slug)); }
  if (CANDIDATES) { const cand = JSON.parse(fs.readFileSync(CANDIDATES, 'utf8')); todo = todo.map(r => cand[r.slug] ? { ...r, candidates: cand[r.slug] } : r); }
  if (RETRY_LOAD) todo = todo.filter(r => bm[r.slug] && bm[r.slug].status !== 'ok' && /^page load/.test(bm[r.slug].error || '') && !/ERR_NAME_NOT_RESOLVED/.test(bm[r.slug].error || ''));
  if (LIMIT) todo = todo.slice(0, LIMIT);
  console.log(`Browser pass for ${todo.length} wineries...`);

  // real Chrome user agent, and HTTP/1.1 only: many sites dropped HTTP/2 connections on the first pass
  const browser = await chromium.launch({ headless: !HEADED, args: ['--disable-http2'], ...(EXE ? { executablePath: EXE } : {}) });
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 2, ignoreHTTPSErrors: true, locale: 'en-US' });

  let done = 0;
  const queue = [...todo];
  const worker = async () => {
    while (queue.length) {
      const w = queue.shift();
      // images already turned down for this winery, so they aren't picked again
      const prevSource = [rejected.has(w.slug) ? manifest[w.slug].source_url : null, SLUGS_FILE && bm[w.slug] && bm[w.slug].status === 'ok' ? bm[w.slug].source_url : null].filter(Boolean);
      let rec;
      try { rec = await collectOne(context, w, prevSource); }
      catch (e) { rec = { id: w.id, slug: w.slug, name: w.name, website_url: w.website_url, status: 'failed', flags: [], error: e.message.split('\n')[0] }; }
      bm[w.slug] = rec;
      done++;
      if (done % 10 === 0 || done === todo.length) {
        fs.writeFileSync(BROWSER_MANIFEST, JSON.stringify(bm, null, 2));
        console.log(`  ${done}/${todo.length}`);
      }
    }
  };
  await Promise.all(Array.from({ length: PAGES }, worker));
  await browser.close();
  fs.writeFileSync(BROWSER_MANIFEST, JSON.stringify(bm, null, 2));

  const rows = todo.map(w => bm[w.slug]);
  const ok = rows.filter(r => r.status === 'ok');
  const byMethod = {};
  ok.forEach(r => { byMethod[r.method] = (byMethod[r.method] || 0) + 1; });
  console.log('\nSUMMARY (browser pass)');
  console.log(`  wineries tried:  ${rows.length}`);
  console.log(`  logos found:     ${ok.length}  (${Object.entries(byMethod).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  console.log(`  still none:      ${rows.length - ok.length}`);
  console.log(`  header screenshots in logo-work/headers/, results in logo-work/browser-manifest.json`);
}

main().catch(e => { console.error(e); process.exit(1); });
