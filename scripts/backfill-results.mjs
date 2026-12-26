#!/usr/bin/env node
/**
 * Backfill the auction archive with auctions that ended before we started collecting.
 * The BOE portal keeps concluded auctions searchable, with their details and highest bid.
 *
 *   node scripts/backfill-results.mjs archive/auctions.jsonl raw/backfill.json
 *
 * Works through searches (status "concluded in the portal" / "finished by the authority", one property
 * type and province at a time, newest first, up to 500 each) and adds every lot not yet in the archive:
 * value, appraisal, minimum bid, deposit, dates, type, address, cadastral ref, description, occupancy,
 * and the result (highest bid, or no bids). Marked "bf": true. The search queue lives in raw/backfill.json,
 * so each night carries on where the last one stopped; when the queue is done it starts again,
 * which picks up newly ended auctions too.
 * Polite: one request at a time with a pause, time budget BACKFILL_MIN (default 40 minutes).
 */
import fs from 'node:fs';
import { parseRows, parseResults } from './fetch-auctions.mjs';
import { readResult } from './fetch-results.mjs';

const [, , archPath = 'archive/auctions.jsonl', statePath = 'raw/backfill.json'] = process.argv;
const BASE = 'https://subastas.boe.es';
const UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)';
const BUDGET = (+process.env.BACKFILL_MIN || 40) * 60 * 1000;
const PAUSE = 800;
const SUB = { '501': 'vivienda', '506': 'solar', '507': 'rustica', '502': 'local', '505': 'nave', '503': 'garaje', '504': 'trastero', '599': 'otros' };
const PROVS = Array.from({ length: 52 }, (_, i) => String(i + 1).padStart(2, '0'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = new Date().toISOString().slice(0, 10);

const decode = (s) => String(s).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const text = (html) => decode(String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
const euro = (s) => { if (s == null) return null; const m = String(s).match(/[\d.]+,\d{2}|[\d.]+/); if (!m) return null; const v = parseFloat(m[0].replace(/\./g, '').replace(',', '.')); return Number.isFinite(v) ? v : null; };
const iso = (s) => (String(s || '').match(/ISO:\s*([0-9T:+\-]+)/) || [])[1] || null;
const SRC = { 'JUDICIAL': 'judicial', 'NOTARIAL': 'notarial', 'AGENCIA TRIBUTARIA': 'aeat', 'ADMINISTRATIVA': 'admin', 'RECAUDACIÓN': 'tgss' };
const srcOf = (t) => { t = String(t || '').toUpperCase(); for (const k in SRC) if (t.includes(k)) return SRC[k]; return t ? t.toLowerCase().slice(0, 30) : null; };
const m2Of = (d) => { const m = String(d || '').match(/(\d{1,3}(?:\.\d{3})*(?:,\d+)?|\d+(?:[.,]\d+)?)\s*(?:m2|m²|metros cuadrados|mts)/i); return m ? parseFloat(m[1].replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')) : null; };

let cookie = '';
async function http(url, opts = {}) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES', ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) }, signal: AbortSignal.timeout(45000) });
      const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
      if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
      if (r.ok) return await r.text();
      if (r.status === 404) return '';
    } catch { /* retry */ }
    await sleep(3000 * (i + 1));
  }
  throw new Error('failed ' + url);
}

async function search(estado, sub, prov) {
  const p = new URLSearchParams();
  const f = ['SUBASTA.ORIGEN', 'SUBASTA.AUTORIDAD', 'SUBASTA.ESTADO.CODIGO', 'BIEN.TIPO', 'BIEN.SUBTIPO', 'BIEN.DIRECCION', 'BIEN.CODPOSTAL', 'BIEN.LOCALIDAD', 'BIEN.COD_PROVINCIA'];
  const v = ['', '', estado, 'I', sub, '', '', '', prov];
  f.forEach((k, i) => { p.append(`campo[${i}]`, k); p.append(`dato[${i}]`, v[i]); });
  p.append('page_hits', '500'); p.append('sort_field[0]', 'SUBASTA.FECHA_FIN'); p.append('sort_order[0]', 'desc'); p.append('accion', 'Buscar');
  return parseResults(await http(BASE + '/subastas_ava.php', { method: 'POST', body: p, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }));
}

function queue() {
  const q = [];
  for (const sub of Object.keys(SUB)) for (const estado of ['PC', 'FS']) for (const prov of PROVS) q.push([estado, sub, prov]);
  return q;
}

async function main() {
  const lines = fs.existsSync(archPath) ? fs.readFileSync(archPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const have = new Set(lines.map((r) => r.id));
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};
  if (!state.queue || !state.queue.length) { state.queue = queue(); state.round = (state.round || 0) + 1; }
  state.pending = state.pending || [];
  const started = Date.now();
  const timeLeft = () => BUDGET - (Date.now() - started);
  let added = 0, auctionsDone = 0, fails = 0;
  await http(BASE + '/subastas_ava.php');

  while (timeLeft() > 60000) {
    if (!state.pending.length) {
      if (!state.queue.length) break;
      const [estado, sub, prov] = state.queue.shift();
      try {
        const res = await search(estado, sub, prov);
        state.pending = res.filter((r) => !have.has(r.id)).map((r) => ({ ...r, sub: SUB[sub], estado }));
      } catch { if (++fails > 20) break; }
      await sleep(PAUSE);
      continue;
    }
    const a = state.pending.shift();
    if (have.has(a.id)) continue;
    try {
      const q = encodeURIComponent(a.id);
      const h1 = await http(`${BASE}/detalleSubasta.php?idSub=${q}&ver=1`); await sleep(PAUSE);
      const v1 = parseRows(h1);
      const t5 = text(await http(`${BASE}/detalleSubasta.php?idSub=${q}&ver=5`)); await sleep(PAUSE);
      const { st, per, none } = readResult(text(h1), t5, a.lots || 1);
      for (let lot = 1; lot <= Math.min(a.lots || 1, 10); lot++) {
        const v3 = parseRows(await http(`${BASE}/detalleSubasta.php?idSub=${q}&ver=3${a.lots > 1 ? '&idLote=' + lot : ''}`)); await sleep(PAUSE);
        const pick = (k1, k3) => (a.lots > 1 && v3[k3] != null ? v3[k3] : v1[k1] != null ? v1[k1] : v3[k3]);
        const desc = v3['Descripción'] || '';
        const bid = per[lot] ?? null;
        const r = {
          key: `${a.id}-${lot}`, id: a.id, lot, lots: a.lots || 1, bf: true, first: null,
          src: srcOf(v1['Tipo de subasta']), tipo: v1['Tipo de subasta'] || null, auth: a.auth || null, sub: a.sub,
          town: v3['Localidad'] || null, prov: v3['Provincia'] || null, addr: v3['Dirección'] || null, cp: v3['Código Postal'] || null,
          rc: (String(v3['Referencia catastral'] || '').match(/\b\d{7}[A-Z]{2}\d{4}[A-Z]\d{4}[A-Z]{2}\b|\b\d{5}[A-Z]\d{8}\d{4}[A-Z]{2}\b/) || [])[0] || null,
          m2: m2Of(desc), val: euro(pick('Valor subasta', 'Valor Subasta')), tas: euro(pick('Tasación', 'Valor de tasación')),
          min: /sin puja/i.test(String(pick('Puja mínima', 'Puja mínima') || '')) ? null : euro(pick('Puja mínima', 'Puja mínima')),
          dep: euro(pick('Importe del depósito', 'Importe del depósito')), claim: euro(v1['Cantidad reclamada']),
          cargasTxt: v3['Cargas'] ? String(v3['Cargas']).slice(0, 300) : null, posTxt: v3['Situación posesoria'] ? String(v3['Situación posesoria']).slice(0, 300) : null,
          visit: v3['Visitable'] || null, title: v3['Título jurídico'] ? String(v3['Título jurídico']).slice(0, 120) : null,
          start: iso(v1['Fecha de inicio']), end: iso(v1['Fecha de conclusión']), boe: v1['Anuncio BOE'] || null,
          desc: desc.slice(0, 700), states: [[today, a.estado === 'PC' ? 'closed' : 'finished']],
          result: { st, bid, bids: bid != null ? 1 : none && ['closed', 'finished'].includes(st) ? 0 : null, at: today, checks: 1 },
        };
        for (const k of Object.keys(r)) if (r[k] == null) delete r[k];
        lines.push(r); added++;
      }
      have.add(a.id); auctionsDone++;
    } catch { if (++fails > 20) break; }
  }
  lines.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  fs.writeFileSync(archPath + '.tmp', lines.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.renameSync(archPath + '.tmp', archPath);
  fs.writeFileSync(statePath, JSON.stringify(state));
  console.log(`backfill: ${auctionsDone} past auctions added (${added} lots), ${state.queue.length} searches left in round ${state.round}, ${fails} errors`);
}

main().catch((e) => { console.error(e); process.exit(1); });
