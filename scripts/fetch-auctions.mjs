#!/usr/bin/env node
/**
 * InvList — collect live and upcoming property auctions from the BOE auction portal.
 *
 *   node scripts/fetch-auctions.mjs raw.json
 *
 * Output shape matches what process-auctions.mjs expects:
 *   { fetchedAt, source, count, items: [{ id, lot, lots, auth, estado, sub, v1: {...}, v3: {...} }] }
 *
 * No dependencies (Node 18+). Polite: a few parallel requests, retries with back-off,
 * and a User-Agent that says who we are.
 */
import fs from 'node:fs';

const OUT = process.argv[2] || 'raw.json';
const BASE = 'https://subastas.boe.es';
const UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)';
const CONCURRENCY = 4;

const SUB = { '501': 'vivienda', '502': 'local', '503': 'garaje', '504': 'trastero', '505': 'nave', '506': 'solar', '507': 'rustica', '599': 'otros' };
const PROVS = Array.from({ length: 52 }, (_, i) => String(i + 1).padStart(2, '0'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── tiny HTML helpers ── */
export function decode(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
const text = (html) => decode(String(html).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** All <th>key</th><td>value</td> rows on a detail page; first occurrence of each key wins. */
export function parseRows(html) {
  const o = {};
  const rx = /<tr[^>]*>\s*<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/gi;
  let m;
  while ((m = rx.exec(html))) { const k = text(m[1]); const v = text(m[2]); if (k && !(k in o)) o[k] = v; }
  return o;
}

/** Results list: id, number of lots and managing authority for each auction. */
export function parseResults(html) {
  const out = [];
  const parts = html.split('<li class="resultado-busqueda">').slice(1);
  for (const p of parts) {
    const h3 = text((p.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || '');
    const h4 = text((p.match(/<h4[^>]*>([\s\S]*?)<\/h4>/i) || [])[1] || '');
    const id = h3.replace(/^SUBASTA\s+/i, '').replace(/\(.*\)/, '').trim();
    if (!/^SUB-/.test(id)) continue;
    out.push({ id, lots: +((h3.match(/\((\d+) lotes\)/) || [])[1] || 1), auth: h4 });
  }
  return out;
}

/* ── HTTP with cookies + retries ── */
let cookie = '';
async function http(url, opts = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9', ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) } });
      const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
      if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
      if (r.ok) return await r.text();
      if (r.status === 404) return '';
    } catch (e) { /* retry */ }
    await sleep(1000 * (attempt + 1) ** 2);
  }
  throw new Error('failed ' + url);
}

async function search(prov, estado, sub) {
  const p = new URLSearchParams();
  const fields = ['SUBASTA.ORIGEN', 'SUBASTA.AUTORIDAD', 'SUBASTA.ESTADO.CODIGO', 'BIEN.TIPO', 'BIEN.SUBTIPO', 'BIEN.DIRECCION', 'BIEN.CODPOSTAL', 'BIEN.LOCALIDAD', 'BIEN.COD_PROVINCIA'];
  const vals = ['', '', estado, 'I', sub, '', '', '', prov];
  fields.forEach((f, i) => { p.append(`campo[${i}]`, f); p.append(`dato[${i}]`, vals[i]); });
  p.append('page_hits', '500'); p.append('sort_field[0]', 'SUBASTA.FECHA_FIN'); p.append('sort_order[0]', 'asc'); p.append('accion', 'Buscar');
  const html = await http(BASE + '/subastas_ava.php', { method: 'POST', body: p, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  return parseResults(html).map((r) => ({ ...r, estado, sub: SUB[sub] }));
}

async function pool(tasks, n, fn) {
  let i = 0; const results = [];
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < tasks.length) { const k = i++; results[k] = await fn(tasks[k]); await sleep(150); }
  }));
  return results;
}

async function main() {
  await http(BASE + '/subastas_ava.php'); // session cookie
  const idx = new Map();
  for (const sub of Object.keys(SUB)) {
    for (const estado of ['EJ', 'PU']) {
      let list = await search('', estado, sub);
      if (list.length >= 500) { list = []; for (const pv of PROVS) list.push(...await search(pv, estado, sub)); }
      for (const r of list) if (!idx.has(r.id)) idx.set(r.id, r);
      console.error(`search ${SUB[sub]} ${estado}: total ${idx.size}`);
    }
  }
  const auctions = [...idx.values()];
  if (auctions.length < 50) throw new Error('Suspiciously few auctions (' + auctions.length + ') — portal layout may have changed; not overwriting data.');

  const v1s = new Map();
  await pool(auctions, CONCURRENCY, async (a) => { v1s.set(a.id, parseRows(await http(`${BASE}/detalleSubasta.php?idSub=${encodeURIComponent(a.id)}&ver=1`))); });
  const tasks = []; for (const a of auctions) for (let l = 1; l <= Math.min(a.lots, 10); l++) tasks.push([a, l]);
  let done = 0;
  const items = await pool(tasks, CONCURRENCY, async ([a, l]) => {
    const q = a.lots > 1 ? `&idLote=${l}` : '';
    let v3 = {};
    try { v3 = parseRows(await http(`${BASE}/detalleSubasta.php?idSub=${encodeURIComponent(a.id)}&ver=3${q}`)); } catch (e) { console.error(String(e)); }
    if (++done % 100 === 0) console.error(`details ${done}/${tasks.length}`);
    return { id: a.id, lot: l, lots: a.lots, auth: a.auth, estado: a.estado, sub: a.sub, v1: v1s.get(a.id) || {}, v3 };
  });
  items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.lot - b.lot));
  fs.writeFileSync(OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), source: BASE, count: items.length, items }));
  console.error(`wrote ${items.length} lots from ${auctions.length} auctions to ${OUT}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
