#!/usr/bin/env node
/**
 * InvList — turn raw BOE auction data into the site's data files.
 *
 *   node scripts/process-auctions.mjs <raw.json> [outDir]
 *
 * Input:  raw JSON produced by fetch-auctions.mjs (or the browser collector):
 *         { fetchedAt, source, items: [{ id, lot, lots, auth, estado, sub, v1:{...}, v3:{...} }] }
 * Output: <outDir>/auctions.json           compact list for cards, filters and stats
 *         <outDir>/a/<ID>-<lot>.json        full record for each listing page
 *
 * Market reference: MIVAU "valor tasado medio de la vivienda libre" by province (€/m², 2T 2026).
 */
import fs from 'node:fs';
import path from 'node:path';

const [, , rawPath, outDirArg] = process.argv;
if (!rawPath) { console.error('usage: process-auctions.mjs <raw.json> [outDir]'); process.exit(1); }
const outDir = outDirArg || 'data';

/* ── Province reference €/m² (MIVAU, valor tasado vivienda libre, 2T 2026) ── */
export const PROV_REF = {
  'Madrid': 4090, 'Illes Balears': 3981, 'Gipuzkoa': 3515, 'Barcelona': 3204, 'Málaga': 3084,
  'Bizkaia': 3025, 'Álava': 2531, 'Santa Cruz de Tenerife': 2297, 'Las Palmas': 2263, 'Ceuta': 2215,
  'Melilla': 2165, 'Girona': 2163, 'Cantabria': 2122, 'Cádiz': 2043, 'Alicante': 2021, 'Valencia': 1980,
  'Zaragoza': 1944, 'Navarra': 1936, 'Sevilla': 1890, 'Pontevedra': 1826, 'Tarragona': 1818,
  'Asturias': 1799, 'Guadalajara': 1755, 'A Coruña': 1750, 'Granada': 1673, 'Valladolid': 1658,
  'Huelva': 1567, 'Segovia': 1530, 'Salamanca': 1504, 'Burgos': 1500, 'Huesca': 1493, 'Almería': 1493,
  'La Rioja': 1477, 'Castellón': 1465, 'Murcia': 1350, 'Córdoba': 1307, 'Lleida': 1277, 'Toledo': 1261,
  'Albacete': 1236, 'Soria': 1193, 'Lugo': 1173, 'Ávila': 1167, 'Palencia': 1128, 'León': 1087,
  'Ourense': 1070, 'Teruel': 1052, 'Badajoz': 1029, 'Zamora': 1006, 'Cáceres': 951, 'Cuenca': 950,
  'Jaén': 913, 'Ciudad Real': 854,
};
export const REF_SOURCE = 'MIVAU — valor tasado medio vivienda libre, 2T 2026';

const strip = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const PROV_ALIASES = (() => {
  const m = {};
  for (const name of Object.keys(PROV_REF)) m[strip(name)] = name;
  Object.assign(m, {
    'araba': 'Álava', 'alava': 'Álava', 'araba/alava': 'Álava', 'balears': 'Illes Balears', 'baleares': 'Illes Balears',
    'illes balears': 'Illes Balears', 'alicante/alacant': 'Alicante', 'alacant': 'Alicante',
    'valencia/valencia': 'Valencia', 'castellon/castello': 'Castellón', 'castello': 'Castellón',
    'guipuzcoa': 'Gipuzkoa', 'vizcaya': 'Bizkaia', 'la coruna': 'A Coruña', 'coruna': 'A Coruña',
    'a coruna': 'A Coruña', 'lerida': 'Lleida', 'gerona': 'Girona', 'orense': 'Ourense',
    'region de murcia': 'Murcia', 'murcia (region de)': 'Murcia', 'tenerife': 'Santa Cruz de Tenerife',
    'palmas (las)': 'Las Palmas', 'rioja (la)': 'La Rioja', 'coruna (a)': 'A Coruña',
  });
  return m;
})();

export function normProv(p) {
  const s = strip(p).trim();
  if (!s) return '';
  if (PROV_ALIASES[s]) return PROV_ALIASES[s];
  const first = s.split('/')[0].trim();
  if (PROV_ALIASES[first]) return PROV_ALIASES[first];
  return String(p).split('/')[0].trim();
}

/* ── Money "129.730,01 €" → 129730.01 ── */
export function euro(s) {
  if (s == null) return null;
  const m = String(s).match(/-?\d{1,3}(?:\.\d{3})*(?:,\d+)?|-?\d+(?:,\d+)?/);
  if (!m) return null;
  const n = parseFloat(m[0].replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}
const isoOf = (s) => { const m = String(s || '').match(/ISO:\s*([0-9T:+\-]+)/); return m ? m[1] : null; };

/* ── Title case for towns: "PILAR DE LA HORADADA" → "Pilar de la Horadada"; "ALBUERA (LA)" → "La Albuera" ── */
const SMALL = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'i', 'o', 'e', 'en', "d'", 'dels', 'les']);
export function titleTown(s, isTown = true) {
  let t = String(s || '').trim().replace(/\s+/g, ' ');
  const art = isTown && (t.match(/^(.*?)\s*\((LA|EL|LOS|LAS|L'|ELS|LES|A|O|OS|AS)\)$/i) || t.match(/^(.*?)\s+(A|O|OS|AS)$/));
  if (art) t = art[2] + ' ' + art[1].trim();
  return t.toLowerCase().split(' ').map((w, i) => {
    if (i > 0 && SMALL.has(w)) return w;
    return w.replace(/(^|[-'’(])(\p{L})/gu, (a, p, c) => p + c.toUpperCase());
  }).join(' ').replace(/\bL'(\p{L})/gu, (a, c) => "L'" + c.toUpperCase());
}

/* ── Spanish number words → number (for "ciento treinta y tres metros cuadrados") ── */
const NUM = {
  cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
  dieciocho: 18, diecinueve: 19, veinte: 20, veintiun: 21, veintiuno: 21, veintiuna: 21, veintidos: 22,
  veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28,
  veintinueve: 29, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80,
  noventa: 90, cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
  cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600,
  seiscientas: 600, setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800,
  novecientos: 900, novecientas: 900,
};
function wordsToNumber(tokens) {
  let total = 0, cur = 0, any = false;
  for (const t of tokens) {
    if (t === 'y') continue;
    if (t === 'mil') { cur = (cur || 1) * 1000; total += cur; cur = 0; any = true; continue; }
    if (t in NUM) { cur += NUM[t]; any = true; continue; }
    return null;
  }
  return any ? total + cur : null;
}

/* Find the main built surface in a registry description. Returns m² or null. */
export function parseSurface(desc) {
  const text = strip(desc).replace(/m\s*²|m\s*2\b|mts?\.?\s*2?\b|m\.\s*c\./g, ' metros cuadrados ')
    .replace(/[;:()]/g, ' , ');
  const tokens = text.match(/\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?|[a-z]+|,|\./g) || [];
  const cands = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== 'metros' && tokens[i] !== 'metro') continue;
    // the unit must be square metres: "metros cuadrados" or "metros <x> decimetros cuadrados" or "m2" (already mapped)
    const after = tokens.slice(i + 1, i + 12).join(' ');
    if (!/^(cuadrados|[^,.]*?decimetros cuadrados|[^,.]*?cuadrados)/.test(after)) continue;
    // collect the number right before "metros"
    let j = i - 1, val = null;
    if (j >= 0 && /^\d/.test(tokens[j])) {
      const raw = tokens[j];
      val = /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(raw) ? parseFloat(raw.replace(/\./g, '').replace(',', '.'))
        : parseFloat(raw.replace(',', '.'));
      j -= 1;
    } else {
      const words = [];
      while (j >= 0 && (tokens[j] in NUM || tokens[j] === 'y' || tokens[j] === 'mil')) { words.unshift(tokens[j]); j--; }
      while (words[0] === 'y') words.shift();
      val = wordsToNumber(words);
    }
    if (!val || !Number.isFinite(val)) continue;
    const ctx = tokens.slice(Math.max(0, j - 10), j + 1).join(' ');
    if (/hectarea|area|centiarea/.test(ctx) && !/construid/.test(ctx)) continue;
    let prio = 5;
    if (/total/.test(ctx) && /construid/.test(ctx)) prio = 0;
    else if (/construid/.test(ctx)) prio = 1;
    else if (/util/.test(ctx)) prio = 2;
    else if (/superficie|ocupa|mide|extension/.test(ctx)) prio = 3;
    if (/patio|terraza|porche|jardin|solar|parcela|terreno|trastero|garaje|sotano/.test(ctx.split(' ').slice(-6).join(' '))) prio += 3;
    cands.push({ val, prio, i });
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a.prio - b.prio || a.i - b.i);
  return Math.round(cands[0].val * 100) / 100;
}

/* Ownership share being auctioned, e.g. "50% PLENO DOMINIO", "41,50% INDIVISO", "mitad indivisa". */
export function parseShare(...texts) {
  const t = strip(texts.filter(Boolean).join(' . '));
  const m = t.match(/(\d{1,3}(?:[.,]\d+)?)\s*(?:%|por\s*ciento|por\s*100)\s*(?:del?\s+|de\s+la\s+|de\s+una\s+)?(?:pleno\s+dominio|indiviso|indivisa|propiedad|nuda|usufructo|de\s+la\s+finca|de\s+porcion|participacion)/);
  if (m) { const v = parseFloat(m[1].replace(',', '.')); if (v > 0 && v <= 100) return v; }
  const m2 = t.match(/subasta\s+(?:el|la)\s+(\d{1,3}(?:[.,]\d+)?)\s*%/);
  if (m2) { const v = parseFloat(m2[1].replace(',', '.')); if (v > 0 && v <= 100) return v; }
  if (/mitad\s+indivisa|una\s+mitad\s+de|50\s*por\s*ciento/.test(t)) return 50;
  if (/(una|1\/3)\s+tercera\s+parte/.test(t)) return 33.33;
  if (/cuarta\s+parte/.test(t)) return 25;
  return null;
}

/* The BOE subtype is set per auction and is sometimes wrong (a parking space filed as "vivienda").
   Re-check from the start of the registry description: whichever kind of property is named first wins. */
const KIND_RX = [
  ['vivienda', /\b(vivienda|piso|casa|apartamento|chalet|duplex|atico|estudio|unifamiliar|adosad[ao]|bungalow|habitatge)\b/],
  ['garaje', /\b(aparcamiento|plaza de garaje|plaza garaje|plaza de parking|parking|cochera|garaje)\b/],
  ['trastero', /\btrastero\b/],
  ['local', /\b(local comercial|local destinado|local en planta|oficina|nave)\b/],
  ['rustica', /\b(finca rustica|rustica|suerte de tierra|tierra de (secano|regadio|labor)|olivar|vina|huerta)\b/],
  ['solar', /\b(solar|porcion de terreno|parcela de terreno|terreno (apto|urbano|edificable)|parcela urbana)\b/],
];
export function kindFromText(desc) {
  const head = strip(desc).slice(0, 320);
  let best = null;
  for (const [k, rx] of KIND_RX) { const m = head.match(rx); if (m && (best == null || m.index < best.i)) best = { k, i: m.index }; }
  return best ? best.k : null;
}

/* Cadastral reference: urban "1234567AB1234C0001XY" or rustic "03064A002001280000HW" (first 14 chars locate the parcel). */
export function cleanRC(t) {
  const u = String(t || '').toUpperCase().replace(/[\s.\-]/g, '');
  const m = u.match(/\d{7}[A-Z]{2}\d{4}[A-Z](?:\d{4}[A-Z]{2})?|\d{5}[A-Z]\d{8}(?:\d{4}[A-Z]{2})?/);
  return m ? m[0] : null;
}

function srcOf(tipo) {
  const t = strip(tipo);
  if (t.includes('concursal')) return 'conc';
  if (t.includes('judicial')) return 'jud';
  if (t.includes('agencia tributaria')) return 'aeat';
  if (t.includes('recaudacion')) return 'rec';
  if (t.includes('notarial')) return 'not';
  if (t.includes('seguridad social')) return 'tgss';
  return 'adm';
}

function occupancy(pos) {
  const t = strip(pos);
  if (!t) return 'unknown';
  if (t.startsWith('sin ocupantes') || /no tiene ocupantes|libre de ocupantes|desocupad/.test(t)) return 'free';
  if (t.startsWith('ocupantes con derecho') || /arrendad|arrendamiento|alquilad|usufructo/.test(t)) return 'rights';
  if (t.startsWith('ocupantes sin derecho') || t.startsWith('ocupad') || t.startsWith('con ocupantes')) return 'occupied';
  return 'unknown';
}
const yesNo = (s) => { const t = strip(s); if (t.startsWith('si')) return 'yes'; if (t.startsWith('no consta') || !t) return 'unknown'; if (t.startsWith('no')) return 'no'; return 'unknown'; };
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

/* ── Score: a quick screening indicator (0–100), not a valuation ── */
function score(r) {
  let s = 50; const flags = [];
  if (r.disc != null) {
    if (r.disc >= 0.5) s += 25; else if (r.disc >= 0.3) s += 18; else if (r.disc >= 0.15) s += 10;
    else if (r.disc >= 0) s += 4; else s -= 8;
  }
  if (r.adisc != null) { if (r.adisc >= 0.3) s += 8; else if (r.adisc >= 0.1) s += 4; }
  if (r.cargas === 0) s += 6;
  else if (r.cargas != null && r.val) { if (r.cargas / r.val > 0.5) { s -= 12; flags.push('charges_high'); } else { s -= 5; flags.push('charges'); } }
  else if (r.cargasTxt) { s -= 2; flags.push('charges_check'); }
  if (r.pos === 'free') s += 8; else if (r.pos === 'rights') { s -= 15; flags.push('tenants'); } else if (r.pos === 'occupied') { s -= 10; flags.push('occupied'); }
  if (r.hab === true) { s -= 6; flags.push('main_home'); }
  if (r.visit === 'yes') s += 4;
  if (r.share != null && r.share < 100) { s -= 20; flags.push('partial'); }
  if (r.rights) { s -= 15; flags.push(r.rights); }
  if (r.rc) s += 2;
  return { score: Math.max(0, Math.min(100, Math.round(s))), flags };
}

/* ── Main ── */
const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
const items = raw.items || raw;
const out = [];
let skipped = 0;

for (const it of items) {
  const v1 = it.v1 || {}, v3 = it.v3 || {};
  const multi = (it.lots || 1) > 1;
  const pick = (k1, k3) => (multi && v3[k3] != null ? v3[k3] : v1[k1] != null ? v1[k1] : v3[k3]);
  const val = euro(pick('Valor subasta', 'Valor Subasta'));
  const desc = v3['Descripción'] || '';
  if (!val && !desc) { skipped++; continue; }

  const tasRaw = euro(pick('Tasación', 'Valor de tasación'));
  const minRaw = pick('Puja mínima', 'Puja mínima');
  const provName = normProv(v3['Provincia']);
  let sub = it.sub || 'otros';
  if (sub === 'vivienda' || sub === 'otros') { const k = kindFromText(desc); if (k && k !== sub) sub = k; }
  const cargTxt = v3['Cargas'] || '';
  const cargNum = /^\s*\d[\d.,]*\s*€\s*$/.test(cargTxt) ? euro(cargTxt) : (/no constan cargas/i.test(cargTxt) ? 0 : null);
  const tit = v3['Título jurídico'] || '';
  const share = parseShare(desc.slice(0, 220), v3['Información adicional'], tit);
  const rights = /nuda\s+propiedad/i.test(tit + ' ' + desc.slice(0, 120)) ? 'bare_ownership'
    : /^usufructo/i.test(tit.trim()) ? 'usufruct' : null;

  const r = {
    id: it.id, lot: it.lot || 1, lots: it.lots || 1,
    src: srcOf(v1['Tipo de subasta']), tipo: v1['Tipo de subasta'] || null,
    auth: it.auth || null, st: it.estado === 'PU' ? 'soon' : 'live',
    start: isoOf(v1['Fecha de inicio']), end: isoOf(v1['Fecha de conclusión']),
    val, tas: tasRaw && tasRaw > 0 ? tasRaw : null,
    min: /sin puja/i.test(String(minRaw || '')) ? null : euro(minRaw),
    dep: euro(pick('Importe del depósito', 'Importe del depósito')),
    step: euro(pick('Tramos entre pujas', 'Tramos entre pujas')),
    claim: euro(v1['Cantidad reclamada']),
    cargas: cargNum, cargasTxt: cargNum == null && cargTxt ? cut(cargTxt, 400) : null,
    sub, town: titleTown(v3['Localidad']), prov: provName || null, cp: v3['Código Postal'] || null,
    addr: v3['Dirección'] ? titleTown(v3['Dirección'], false) : null,
    rc: cleanRC(v3['Referencia catastral']) || cleanRC(desc) || cleanRC(v3['Información adicional']) || null,
    lat: it.geo && it.geo.lat != null ? +it.geo.lat : null, lng: it.geo && it.geo.lng != null ? +it.geo.lng : null,
    pos: occupancy(v3['Situación posesoria']), posTxt: cut(v3['Situación posesoria'], 400) || null,
    visit: yesNo(v3['Visitable']), hab: /^s[ií]/i.test(v3['Vivienda habitual'] || '') ? true : /^no/i.test(v3['Vivienda habitual'] || '') ? false : null,
    share, rights, title: cut(tit, 120) || null,
    m2: null, ref: null, mkt: null, disc: null, adisc: null,
    boe: v1['Anuncio BOE'] || null,
    desc: cut(desc, 1500), info: cut(v3['Información adicional'], 900) || null, reg: cut(v3['Inscripción registral'], 300) || null,
  };

  // Appraisal discount (official appraisal vs auction value)
  if (r.tas && r.val && r.tas > r.val) r.adisc = Math.round((1 - r.val / r.tas) * 1000) / 1000;

  // Market discount — homes only, needs a believable surface and a province reference
  if (sub === 'vivienda') {
    const m2 = parseSurface(desc);
    if (m2 && m2 >= 25 && m2 <= 1500) {
      r.m2 = m2;
      const ref = PROV_REF[provName];
      if (ref && r.val && (r.share == null || r.share >= 100) && !r.rights) {
        r.ref = ref; r.mkt = Math.round(m2 * ref);
        // what a buyer really pays: auction value plus registered charges they inherit (when declared as an amount)
        r.cost = Math.round(r.val + (r.cargas || 0));
        const d = 1 - r.cost / r.mkt;
        if (d > -1.5 && d < 0.9) r.disc = Math.round(d * 1000) / 1000;
      }
    }
  } else {
    const m2 = parseSurface(desc);
    if (m2 && m2 >= 5 && m2 <= 100000) r.m2 = m2;
  }

  Object.assign(r, score(r));
  out.push(r);
}

/* ── Write files ── */
fs.mkdirSync(path.join(outDir, 'a'), { recursive: true });
for (const f of fs.readdirSync(path.join(outDir, 'a'))) fs.unlinkSync(path.join(outDir, 'a', f));

const LIST_KEYS = ['id', 'lot', 'lots', 'src', 'st', 'start', 'end', 'val', 'tas', 'min', 'dep', 'cargas', 'sub', 'town', 'prov', 'addr', 'cp', 'rc', 'lat', 'lng',
  'pos', 'hab', 'share', 'rights', 'm2', 'disc', 'adisc', 'score', 'flags'];
const list = out.map((r) => { const o = {}; for (const k of LIST_KEYS) if (r[k] != null && !(Array.isArray(r[k]) && !r[k].length)) o[k] = r[k]; return o; });
const fileId = (r) => `${r.id}-${r.lot}`;
const updatedAt = raw.fetchedAt || new Date().toISOString();
for (const r of out) fs.writeFileSync(path.join(outDir, 'a', fileId(r) + '.json'), JSON.stringify({ ...r, updatedAt }));

const meta = {
  updatedAt: raw.fetchedAt || new Date().toISOString(),
  source: 'Portal de Subastas de la Agencia Estatal BOE (subastas.boe.es)',
  refSource: REF_SOURCE, provRef: PROV_REF,
  count: list.length, auctions: new Set(out.map((r) => r.id)).size,
};
fs.writeFileSync(path.join(outDir, 'auctions.json'), JSON.stringify({ meta, items: list }));

const withDisc = out.filter((r) => r.disc != null).length;
console.log(JSON.stringify({ lots: out.length, auctions: meta.auctions, skipped, withM2: out.filter((r) => r.m2).length, withDisc,
  withAdisc: out.filter((r) => r.adisc != null).length, listBytes: fs.statSync(path.join(outDir, 'auctions.json')).size }, null, 1));
