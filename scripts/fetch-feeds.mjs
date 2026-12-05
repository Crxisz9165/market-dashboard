// Downloads every feed in feeds.json into data/<id>.xml and writes data/status.json.
// Used by the GitHub Actions workflow; needs Node 20+ (built-in fetch).
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const feeds = JSON.parse(await readFile(new URL('../feeds.json', import.meta.url), 'utf8'));
const out = new URL('../data/', import.meta.url);
await mkdir(out, { recursive: true });

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MarketDashboard/1.0';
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
    // keep the previous file (if any) so the page still shows older items
    status.push({ id: f.id, ok: false, at, err: String(e.message || e) });
  }
}

// a few at a time, to be polite to the sources
for (let i = 0; i < feeds.length; i += 6) await Promise.all(feeds.slice(i, i + 6).map(grab));

await writeFile(new URL('status.json', out), JSON.stringify(status));
const bad = status.filter(s => !s.ok);
console.log(`${status.length - bad.length}/${status.length} feeds OK`);
for (const b of bad) console.log(`  FAIL ${b.id}: ${b.err}`);
