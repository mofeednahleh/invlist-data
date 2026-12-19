#!/usr/bin/env node
/**
 * Street-level locations for listings that have no exact point (Solvia/Haya homes, and auctions
 * without a usable land-registry reference), from CartoCiudad — Spain's official address service
 * (IGN/CNIG, free to use with attribution, CC BY 4.0).
 *
 *   node scripts/geo-streets.mjs data raw/geo-street.json
 *
 * Each address is looked up once and cached in raw/geo-street.json:
 *   "<address|town|province>": [lat, lng, 1, muni]   street found (1 = street, 2 = street number found)
 *                               -<day>          not found that day; asked again after 60 days
 * The point is only kept when the street name, town and province all match (see street-lib.mjs).
 * It is written as `sl` ("street location") into the detail files data/b/<id>.json and
 * data/a/<id>-<lot>.json — never as lat/lng, which stay reserved for exact locations.
 * Time budget: STREET_BUDGET_MIN minutes (default 15); the rest continues next run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { lookupStreet, streetKey, townCheck, inSpain } from './street-lib.mjs';

const [, , dataDir = 'data', cachePath = 'raw/geo-street.json'] = process.argv;
const BUDGET = (process.env.STREET_BUDGET_MIN ? +process.env.STREET_BUDGET_MIN : 15) * 60 * 1000;
const WORKERS = 2;
const UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = Math.floor(Date.now() / 86400000);

const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const cache = fs.existsSync(cachePath) ? read(cachePath) : {};
const save = () => { fs.mkdirSync(path.dirname(cachePath), { recursive: true }); fs.writeFileSync(cachePath, JSON.stringify(cache)); };

let refused = false, errors = 0, calls = 0;
async function get(url) {
  for (let i = 1; i <= 3; i++) {
    calls++;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
      if (r.status === 401 || r.status === 403) { refused = true; throw Object.assign(new Error('HTTP ' + r.status + ' (access refused)'), { final: true }); }
      if (r.status === 204 || r.status === 404) return null;
      if (r.status === 429) { await sleep(30000 * i); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const t = await r.text();
      return t ? JSON.parse(t) : null;
    } catch (e) {
      if (e.final || i === 3) throw e;
      await sleep(1500 * i);
    }
  }
  return null;
}

// listings without an exact point
const bank = fs.existsSync(path.join(dataDir, 'bank.json')) ? read(path.join(dataDir, 'bank.json')).items : [];
const auctions = read(path.join(dataDir, 'auctions.json')).items;
const need = [...bank, ...auctions].filter((x) => x.lat == null && x.addr && x.town);
const todo = new Map();
for (const x of need) {
  const k = streetKey(x);
  const c = cache[k];
  if ((Array.isArray(c) && c.length >= 4) || (typeof c === 'number' && today + c < 60)) continue; // found (checked with today's rules), or missed recently
  if (!todo.has(k)) todo.set(k, x);
}
console.log(`streets: ${need.length} listings without an exact point, ${todo.size} addresses to look up, ${Object.keys(cache).length} cached`);

const started = Date.now();
const queue = [...todo.entries()];
let found = 0, missed = 0, done = 0;
async function worker() {
  while (queue.length && !refused && errors <= 30) {
    if (Date.now() - started > BUDGET) return;
    const [k, x] = queue.shift();
    try {
      const r = await lookupStreet(x.addr, x.town, x.prov, get);
      if (r) { cache[k] = [r.lat, r.lng, r.kind === 'portal' ? 2 : 1, r.muni]; found++; } else { cache[k] = -today; missed++; }
    } catch (e) {
      errors++;
      if (e.final) console.log('::warning::CartoCiudad refused the request (' + e.message + ') — street locations not updated this run');
    }
    if (++done % 500 === 0) { save(); console.log(`  ${done} done (${found} found) in ${Math.round((Date.now() - started) / 60000)} min`); }
  }
}
await Promise.all(Array.from({ length: WORKERS }, worker));
save();
if (queue.length) console.log(`time budget reached, ${queue.length} addresses left for the next run`);
if (errors > 30) console.log('::warning::Too many CartoCiudad errors — stopping for this run');
console.log(`streets: looked up ${found + missed} (${found} found, ${missed} not found) with ${calls} requests, ${errors} errors`);

// write `sl` into detail files (and remove it where the listing now has an exact point or no match)
let written = 0;
const keep = townCheck([...bank, ...auctions].filter((x) => x.lat != null && inSpain(x.lat, x.lng)));
function apply(file, x) {
  if (!fs.existsSync(file)) return;
  const d = read(file);
  const c = x.lat == null && x.addr ? cache[streetKey(x)] : null;
  const sl = Array.isArray(c) && keep(x, c) ? [c[0], c[1], c[2]] : null;
  if (JSON.stringify(d.sl || null) === JSON.stringify(sl)) return;
  if (sl) d.sl = sl; else delete d.sl;
  fs.writeFileSync(file, JSON.stringify(d));
  written++;
}
for (const x of bank) apply(path.join(dataDir, 'b', x.id + '.json'), x);
for (const x of auctions) apply(path.join(dataDir, 'a', x.id + '-' + (x.lot || 1) + '.json'), x);
const placed = need.filter((x) => { const c = cache[streetKey(x)]; return Array.isArray(c) && keep(x, c); }).length;
console.log(`streets: ${placed} of ${need.length} listings have a street point; ${written} detail files updated`);
