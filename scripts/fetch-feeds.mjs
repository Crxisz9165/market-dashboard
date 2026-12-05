// Downloads every feed in feeds.json into data/<id>.xml, then builds data/items.json:
// all items, newest first, with Traditional Chinese translations of titles and summaries.
// Used by the GitHub Actions workflow and by the local server (start.ps1). Needs Node 20+.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const out = new URL('data/', root);
const feeds = JSON.parse(await readFile(new URL('feeds.json', root), 'utf8'));
await mkdir(out, { recursive: true });

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MarketDashboard/1.0';
const PER_FEED = 25;          // items kept per source
const MAX_NEW = 300;          // new strings translated per run (the rest wait for the next run)

// ---------- 1. download ----------
const status = [];
async function grab(f) {
  const at = new Date().toISOString();
  try {
    const r = await fetch(f.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (!/<(item|entry)[\s>]/.test(buf.toString('latin1'))) throw new Error('no items in response');
    await writeFile(new URL(f.id + '.xml', out), buf);
    status.push({ id: f.id, ok: true, at });
  } catch (e) {
    // the previous file, if any, stays, so the page still shows older items
    status.push({ id: f.id, ok: false, at, err: String(e.message || e) });
  }
}
for (let i = 0; i < feeds.length; i += 6) await Promise.all(feeds.slice(i, i + 6).map(grab));

// ---------- 2. parse ----------
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', eacute: 'é', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£' };
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (NAMED[e.toLowerCase()] ?? m));
const cdata = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
const plain = s => decode(decode(cdata(s || '')).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const esc = n => n.replace(':', '\\:');
function tag(block, names) {
  for (const n of names) {
    const m = block.match(new RegExp(`<${esc(n)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(n)}>`, 'i'));
    if (m && m[1].trim()) return m[1];
  }
  return '';
}
function link(block) {
  for (const m of block.matchAll(/<link\b([^>]*?)\/?>(?:([^<]*)<\/link>)?/gi)) {
    const href = (m[1].match(/href=["']([^"']+)["']/i) || [])[1];
    const rel = (m[1].match(/rel=["']([^"']+)["']/i) || [])[1];
    if (href && (!rel || rel === 'alternate')) return decode(href);
    if (!href && m[2] && m[2].trim()) return decode(cdata(m[2]).trim());
  }
  const g = plain(tag(block, ['guid', 'id']));
  return /^https?:\/\//.test(g) ? g : '';
}
function text(buf) {
  const enc = (buf.subarray(0, 200).toString('latin1').match(/encoding=["']([\w-]+)["']/i) || [])[1] || 'utf-8';
  try { return new TextDecoder(enc).decode(buf); } catch { return buf.toString('utf8'); }
}

let items = [];
for (const f of feeds) {
  let xml;
  try { xml = text(await readFile(new URL(f.id + '.xml', out))); } catch { continue; }
  const blocks = (xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/g) || []).slice(0, PER_FEED);
  for (const b of blocks) {
    const title = plain(tag(b, ['title']));
    if (!title) continue;
    let sum = plain(tag(b, ['description', 'summary', 'content', 'content:encoded']))
      .replace(/^arXiv:\S+\s+Announce Type:\s*\S+\s+Abstract:\s*/i, '');
    if (sum.length > 220) sum = sum.slice(0, 220).replace(/\s\S*$/, '') + '…';
    if (sum === title) sum = '';
    const d = new Date(plain(tag(b, ['pubDate', 'published', 'updated', 'dc:date'])));
    items.push({ title, sum, link: link(b), date: isNaN(d) ? null : d.toISOString(), src: f.name, cat: f.cat, feed: f.id });
  }
}
const seen = new Set();
items = items.filter(x => { const k = x.link || x.title; if (seen.has(k)) return false; seen.add(k); return true; })
  .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

// ---------- 3. translate (cached) ----------
// Translations live in translations/zh.json, which is committed: the local server translates and pushes it,
// and GitHub Actions (where the free translator is blocked) only applies it (TRANSLATE=0).
const tFile = new URL('translations/zh.json', root);
await mkdir(new URL('translations/', root), { recursive: true });
let cache = {};
try { cache = JSON.parse(await readFile(tFile, 'utf8')); } catch {}
const TRANSLATE = process.env.TRANSLATE !== '0';
const hasCJK = s => /[㐀-鿿]/.test(s);
async function translate(s) {
  const u = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-TW&dt=t&q=' + encodeURIComponent(s);
  const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  return j[0].map(p => p[0]).join('').trim();
}
const todo = !TRANSLATE ? [] : [...new Set(items.flatMap(x => [x.title, x.sum]).filter(s => s && !hasCJK(s) && !(s in cache)))].slice(0, MAX_NEW);
// one at a time with a short pause; on a rate limit, wait and retry, and stop for this run after repeated limits
const sleep = ms => new Promise(r => setTimeout(r, ms));
let done = 0, failed = 0, lastErr = '';
for (const s of todo) {
  let ok = false;
  for (let attempt = 0; attempt < 3 && !ok; attempt++) {
    try { cache[s] = await translate(s); ok = true; done++; }
    catch (e) { lastErr = String(e.message || e); await sleep(3000 * (attempt + 1)); }
  }
  if (!ok && ++failed >= 5) break;
  await sleep(250);
}
if (failed) console.log('translation stopped early: ' + lastErr);
// keep only translations still in use, so the file stays small
const used = {};
for (const x of items) {
  for (const k of ['title', 'sum']) {
    const s = x[k];
    if (s && cache[s]) { used[s] = cache[s]; x[k + '_zh'] = cache[s]; }
  }
}
// only the local run rewrites the file, so a run that can't translate never drops entries
if (TRANSLATE) await writeFile(tFile, JSON.stringify(used, null, 0));

// ---------- 4. write ----------
await writeFile(new URL('status.json', out), JSON.stringify(status));
await writeFile(new URL('items.json', out), JSON.stringify({ updated: new Date().toISOString(), items, status }));
const bad = status.filter(s => !s.ok);
console.log(`${status.length - bad.length}/${status.length} feeds OK, ${items.length} items, translated ${done} new strings` + (failed ? `, ${failed} translation errors` : ''));
for (const b of bad) console.log(`  FAIL ${b.id}: ${b.err}`);
