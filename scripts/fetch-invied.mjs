#!/usr/bin/env node
/**
 * InvList — Ministry of Defence property auctions (INVIED O.A.).
 *
 *   node scripts/fetch-invied.mjs data/invied.json
 *
 * INVIED runs a few electronic auctions a year. While one is open, its "Subastas en curso"
 * page links the auction rules (PCA). Annex A of that PDF lists every property with its
 * province, town, title, deposit and the price of each successive round (each round is
 * 10% cheaper than the one before). We read that table and the closing date, and write
 * them in the same shape as our other auctions (src = "invied").
 *
 * When no auction is open the file still gets written, with an empty list, so the site
 * can say so. Content reuse: the INVIED legal notice allows reuse of its public
 * documents, including for commercial purposes, citing the source (Ley 37/2007).
 *
 * Needs pdfjs-dist (installed by the workflow: npm i --no-save pdfjs-dist@4.4.168).
 */
import fs from 'node:fs';

const OUT = process.argv[2] || 'data/invied.json';
const PAGE = 'https://www.defensa.gob.es/invied/02-ventas-inmuebles/subastas-en-curso/';
const UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)';
const SOURCE = 'INVIED O.A. — Ministerio de Defensa (defensa.gob.es/invied)';

const MONTHS = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };
const EXP = /^[A-Z]{2}-\d{2}-[\d\-\/]+$/;
const MONEY = /^[\d.]+,\d{2}\s*€$/;

const PROVS = ['A Coruña', 'Álava', 'Albacete', 'Alicante', 'Almería', 'Asturias', 'Ávila', 'Badajoz', 'Barcelona', 'Bizkaia', 'Burgos', 'Cáceres',
  'Cádiz', 'Cantabria', 'Castellón', 'Ceuta', 'Ciudad Real', 'Córdoba', 'Cuenca', 'Gipuzkoa', 'Girona', 'Granada', 'Guadalajara', 'Huelva', 'Huesca',
  'Illes Balears', 'Jaén', 'La Rioja', 'Las Palmas', 'León', 'Lleida', 'Lugo', 'Madrid', 'Málaga', 'Melilla', 'Murcia', 'Navarra', 'Ourense', 'Palencia',
  'Pontevedra', 'Salamanca', 'Santa Cruz de Tenerife', 'Segovia', 'Sevilla', 'Soria', 'Tarragona', 'Teruel', 'Toledo', 'Valencia', 'Valladolid', 'Zamora', 'Zaragoza'];
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const PROV_ALIAS = { 'la coruna': 'A Coruña', coruna: 'A Coruña', alava: 'Álava', araba: 'Álava', vizcaya: 'Bizkaia', guipuzcoa: 'Gipuzkoa', baleares: 'Illes Balears',
  'islas baleares': 'Illes Balears', 'tenerife': 'Santa Cruz de Tenerife', 'gerona': 'Girona', 'lerida': 'Lleida', 'orense': 'Ourense', 'castellon de la plana': 'Castellón' };
for (const p of PROVS) PROV_ALIAS[fold(p)] = p;
export const province = (s) => PROV_ALIAS[fold(s)] || titleCase(s);

const SMALL = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'en', 'a']);
export function titleCase(s) {
  return String(s || '').toLowerCase().split(/(\s+|-|\/)/).map((w, i) => (i && SMALL.has(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join('');
}
const euro = (s) => +String(s).replace(/[^\d,]/g, '').replace(',', '.');

export function kind(title) {
  const t = fold(title);
  if (/\b(vivienda|viviendas|piso|pisos|casa|chalet|apartamento)\b/.test(t)) return 'vivienda';
  if (/\b(garaje|garajes|plaza de aparcamiento)\b/.test(t)) return 'garaje';
  if (/\btrastero/.test(t)) return 'trastero';
  if (/\b(local|locales)\b/.test(t)) return 'local';
  if (/\b(nave|naves)\b/.test(t)) return 'nave';
  if (/\brustic|\bfinca\b|campo de tiro|\bmonte\b/.test(t)) return 'rustica';
  if (/\b(solar|solares|parcela|parcelas|terreno|terrenos)\b/.test(t)) return 'solar';
  return 'otros';
}

/** Annex A rows from positioned text items [[str, x, y], ...] of one page. */
export function parseAnnex(items) {
  const cells = items.map(([s, x, y]) => [String(s).trim(), x, y]).filter((c) => c[0]);
  const anchors = cells.filter((c) => EXP.test(c[0]));
  const rows = anchors.map((a) => ({ exp: a[0], y: a[2], cells: [] }));
  for (const c of cells) {
    if (EXP.test(c[0])) continue;
    let best = null;
    for (const r of rows) {
      const d = r.y - c[2];   // text below the row (wrapped lines) belongs to it, never text above
      if (d >= -3 && d <= 14 && (!best || Math.abs(d) < Math.abs(best.y - c[2]))) best = r;
    }
    if (best) best.cells.push(c);
  }
  const out = [];
  for (const r of rows) {
    const byX = r.cells.sort((a, b) => (Math.abs(a[2] - b[2]) > 3 ? b[2] - a[2] : 0) || a[1] - b[1]);
    const money = byX.filter((c) => MONEY.test(c[0])).sort((a, b) => a[1] - b[1]).map((c) => euro(c[0]));
    const words = byX.filter((c) => !MONEY.test(c[0]) && !/^\d{1,3}$/.test(c[0]));
    // Columns: province, town, title (a wrapped title can add more pieces).
    const lead = words.filter((c) => Math.abs(c[2] - r.y) <= 3).sort((a, b) => a[1] - b[1]);
    const wrapped = words.filter((c) => Math.abs(c[2] - r.y) > 3).sort((a, b) => b[2] - a[2] || a[1] - b[1]);
    if (lead.length < 3 || money.length < 2) continue;
    const [prov, town, ...rest] = lead;
    const title = [...rest, ...wrapped.filter((c) => c[1] >= rest[0][1] - 5)].map((c) => c[0]).join(' ').replace(/\s+/g, ' ').trim();
    const no = byX.find((c) => /^\d{1,3}$/.test(c[0]) && c[1] < prov[1]);
    out.push({ n: no ? +no[0] : null, exp: r.exp, prov: prov[0], town: town[0], title, dep: money[0], rounds: money.slice(1) });
  }
  return out;
}

/** Closing date of the offer period, from the PCA text. */
export function deadline(text) {
  const t = text.replace(/\s+/g, ' ');
  const m = t.match(/finalizar[áa] a las (\d{1,2})[:.](\d{2}) horas del d[íi]a (\d{1,2}) de ([a-záéíóú]+) de (\d{4})/i);
  if (!m) return null;
  const mo = MONTHS[fold(m[4])];
  if (!mo) return null;
  const pad = (n) => String(n).padStart(2, '0');
  // Madrid time; CET (+01:00) Nov–Mar, CEST (+02:00) Apr–Oct is close enough for a deadline.
  const off = mo >= 4 && mo <= 10 ? '+02:00' : '+01:00';
  return `${m[5]}-${pad(mo)}-${pad(+m[3])}T${pad(+m[1])}:${m[2]}:00${off}`;
}

export function toItems(rows, meta) {
  return rows.map((r) => {
    const title = titleCase(r.title).replace(/\bNº\b/gi, 'nº');
    return {
      id: `INVIED-${r.exp.replace(/\//g, '_')}`, src: 'invied', st: meta.st, lot: r.n, code: meta.code,
      end: meta.end, val: r.rounds[0], min: r.rounds[0], rounds: r.rounds, dep: r.dep, cargas: 0,
      sub: kind(r.title), title, addr: title, town: titleCase(r.town), prov: province(r.prov), exp: r.exp,
      share: 100, pos: 'unknown', url: PAGE, pca: meta.pca,
    };
  });
}

async function get(url, as = 'text') {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (r.ok) return as === 'buf' ? new Uint8Array(await r.arrayBuffer()) : r.text();
      if (r.status === 404) return null;
    } catch (e) { /* retry */ }
    await new Promise((res) => setTimeout(res, 3000 * (i + 1)));
  }
  throw new Error(`fetch failed: ${url}`);
}

async function readPdf(buf) {
  const pdfjs = await import(process.env.PDFJS || 'pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: buf, useSystemFonts: true, disableFontFace: true, isEvalSupported: false }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const c = await (await doc.getPage(p)).getTextContent();
    pages.push(c.items.filter((i) => i.str && i.str.trim()).map((i) => [i.str, Math.round(i.transform[4]), Math.round(i.transform[5])]));
  }
  return pages;
}

async function main() {
  const now = new Date();
  const html = await get(PAGE);
  if (!html) throw new Error('INVIED page not found');
  const abs = (h) => new URL(h.replace(/&amp;/g, '&'), PAGE).href;
  const pdfs = [...html.matchAll(/href="([^"]+\.pdf)"/gi)].map((m) => abs(m[1]));
  const pcas = [...new Set([...pdfs.filter((u) => /PCA/i.test(u.split('/').pop())), ...(process.env.INVIED_PCA ? [process.env.INVIED_PCA] : [])])];
  const open = !/no hay subasta p[úu]blica en curso/i.test(html.replace(/<[^>]+>/g, ' '));

  const auctions = [], items = [];
  for (const pca of pcas) {
    const buf = await get(pca, 'buf');
    if (!buf) continue;
    const pages = await readPdf(buf);
    const text = pages.map((p) => p.map((i) => i[0]).join(' ')).join('\n');
    const end = deadline(text);
    const code = (pca.match(/SUBASTA[_ ]?(\d{1,2})[_ ](\d{4})/i) || []).slice(1).join('/') || null;
    const rows = pages.filter((p) => p.some((i) => /ANEXO\s*A/i.test(i[0])) || p.some((i) => EXP.test(String(i[0]).trim()))).flatMap(parseAnnex);
    const st = end && new Date(end) < now ? 'closed' : 'live';
    auctions.push({ code, pca, end, st, properties: rows.length });
    if (st === 'live' || process.env.INVIED_ALL) items.push(...toItems(rows, { st, code, end, pca }));
  }
  // Technical sheets (PPT) are named after each property's file number: link them when present.
  for (const it of items) {
    const ppt = pdfs.find((u) => u.includes(it.exp.replace(/\//g, '_')) || u.includes(it.exp));
    if (ppt) it.ppt = ppt;
  }
  const out = { meta: { updatedAt: now.toISOString(), source: SOURCE, page: PAGE, open: open || items.length > 0, auctions, count: items.length }, items };
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`INVIED: ${open ? 'auction page open' : 'no auction in progress'} · ${pcas.length} rule PDFs · ${items.length} live properties`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
