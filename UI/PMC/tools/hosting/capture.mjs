// Capture the API's public answers for the hosted web copy (Vercel).
// Opens every public page of the running website (http://localhost:4200, live API at https://localhost:7041) like a
// visitor, records each GET answer the pages ask for, and writes it where the hosted build looks for it:
//   JSON answers  -> <out>/api-snapshot/<path>[__<sorted query>].json   (same rule as snapKey() in src/app/monitor/api.ts)
//   files         -> <out>/api-snapshot/<path>                          (drawing sheets, utility.json, site-state)
// Usage: node capture.mjs <out dir>      (needs puppeteer-core and Microsoft Edge)
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const OUT = path.resolve(process.argv[2] || 'snapshot-out'), WEB = 'http://localhost:4200', API = 'https://localhost:7041/api';
const snapKey = url => {
  const [p, q] = url.split('?');
  if (!q) return p + '.json';
  const ps = new URLSearchParams(q), keys = [...new Set([...ps.keys()])].sort();
  return `${p}__${keys.map(k => `${k}=${ps.getAll(k).join(',')}`).join('&').replace(/[^A-Za-z0-9=&,._-]/g, '_')}.json`;
};
const isFile = rel => /\/files\/|\/site-state$/.test(rel.split('?')[0]);
const got = new Map();   // rel url -> Buffer
const save = (rel, buf) => {
  const keys = [snapKey('/api-snapshot' + rel)];
  if (isFile(rel)) keys.push('/api-snapshot' + rel.split('?')[0]);
  for (const k of keys) { const f = path.join(OUT, ...k.split('/').filter(Boolean)); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); }
};
const fetchRel = async rel => { if (got.has(rel)) return; const r = await fetch(API + rel); if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); got.set(rel, b); save(rel, b); } };

// every item of the tree, every report, every stakeholder, every public page
const gantt = await (await fetch(`${API}/monitor/gantt?depth=10`)).json();
const summary = await (await fetch(`${API}/monitor/summary`)).json();
const site = ['5', '7', '8'].map(c => summary.phases.find(p => p.code === c)?.id).filter(Boolean);
const pages = ['/', '/brief', '/citizen', '/gantt', '/day', '/alerts', '/issues', '/about', '/organisation', '/contacts', '/authority', '/pmc', '/epc',
  '/documents', '/register', '/monthly', '/epc_scope', '/milestones', '/payment-schedule', '/drawings', '/physical', '/financial', '/bill_status', '/as_built', '/comments', '/gallery',
  ...['daily', 'weekly', 'monthly', 'lookahead', 'delayed', 'milestones', 'status'].map(t => `/reports?type=${t}`),
  ...['bwssb', 'bescom', 'kride', 'swr', 'defence'].map(s => `/stakeholder?s=${s}`),
  ...gantt.map(r => `/phase/${r.id}`),
  ...site.flatMap(id => ['plan', '3d', 'progress'].map(t => `/phase/${id}?tab=${t}`))];

const b = await puppeteer.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, defaultViewport: { width: 1366, height: 860 } });
const p = await b.newPage();
p.on('response', async r => {
  const u = r.url(); if (!u.startsWith(API) || r.request().method() !== 'GET' || (r.status() !== 200 && r.status() !== 204)) return;
  if (r.status() === 204) { const rel = u.slice(API.length); got.set(rel, Buffer.alloc(0)); save(rel, Buffer.alloc(0)); return; }   // "nothing saved": the page uses its published default
  const rel = u.slice(API.length); if (got.has(rel)) return;
  try { const buf = await r.buffer(); got.set(rel, buf); save(rel, buf); } catch { /* streamed / redirected */ }
});
let n = 0;
for (const u of pages) {
  try { await p.goto(WEB + u, { waitUntil: 'networkidle2', timeout: 60000 }); } catch { /* keep going */ }
  await new Promise(r => setTimeout(r, 700));
  if (++n % 25 === 0) console.log(`${n}/${pages.length} pages, ${got.size} answers`);
}
await b.close();

// answers a visitor can reach by clicking (not on first load): every drawing's files, every day of the work so far
for (const d of (await (await fetch(`${API}/drawings`)).json()).filter(d => d.state === 'Ready'))
  for (const f of ['utility.json', 'sheet.jpg', 'sheet-thumb.jpg', 'sheet-card.jpg']) { await fetchRel(`/drawings/${d.id}/files/${f}`); await fetchRel(`/drawings/latest/files/${f}`); }
await fetchRel('/drawings/site-state');
const dayRel = [...got.keys()].find(k => /\/day\/\d{4}-\d\d-\d\d/.test(k));
if (dayRel) {
  const today = new Date(Date.now() + 5.5 * 3600e3);
  for (let d = new Date('2026-06-01T00:00:00Z'); d <= today; d = new Date(d.getTime() + 864e5))
    await fetchRel(dayRel.replace(/\d{4}-\d\d-\d\d/, d.toISOString().slice(0, 10)));
}
const bytes = [...got.values()].reduce((a, x) => a + x.length, 0);
console.log(`captured ${got.size} answers (${(bytes / 1048576).toFixed(1)} MB) into ${OUT}`);
fs.writeFileSync(path.join(OUT, 'api-snapshot', 'index.txt'), [...got.keys()].sort().join('\n'));
