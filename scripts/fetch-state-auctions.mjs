#!/usr/bin/env node
/**
 * InvList — little-known State property auctions, read from the BOE's daily summary.
 *
 *   node scripts/fetch-state-auctions.mjs data/state-auctions.json raw/boe-5b.json
 *
 * Several public bodies sell property they no longer need, outside the BOE auction portal,
 * and announce it in section V-B ("Otros anuncios oficiales") of the BOE:
 *   - Patrimonio del Estado (Delegaciones de Economía y Hacienda), incl. inheritances with no heirs
 *   - Tesorería General de la Seguridad Social (TGSS)
 *   - INVIED (Ministerio de Defensa)
 *   - GIESE (Ministerio del Interior: old Guardia Civil and police buildings)
 *   - ADIF (railway)
 * We read the BOE open-data summary for each day (one request a day), keep the property
 * sale notices from these bodies, read each notice's text once, and pull out its lots:
 * description, price per round, deposit, cadastral reference, size and closing date.
 *
 * BOE content may be reused, including commercially, citing the source (aviso legal BOE).
 * No dependencies (Node 18+).
 */
import fs from 'node:fs';

const OUT = process.argv[2] || 'data/state-auctions.json';
const CACHE = process.argv[3] || 'raw/boe-5b.json';
const UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)';
const BACK_DAYS = +(process.env.STATE_BACK_DAYS || 60);   // first run looks this far back
const KEEP_DAYS = 120;                                      // forget notices older than this
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MONTHS = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };
export const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const PROVS = ['A Coruña', 'Álava', 'Albacete', 'Alicante', 'Almería', 'Asturias', 'Ávila', 'Badajoz', 'Barcelona', 'Bizkaia', 'Burgos', 'Cáceres',
  'Cádiz', 'Cantabria', 'Castellón', 'Ceuta', 'Ciudad Real', 'Córdoba', 'Cuenca', 'Gipuzkoa', 'Girona', 'Granada', 'Guadalajara', 'Huelva', 'Huesca',
  'Illes Balears', 'Jaén', 'La Rioja', 'Las Palmas', 'León', 'Lleida', 'Lugo', 'Madrid', 'Málaga', 'Melilla', 'Murcia', 'Navarra', 'Ourense', 'Palencia',
  'Pontevedra', 'Salamanca', 'Santa Cruz de Tenerife', 'Segovia', 'Sevilla', 'Soria', 'Tarragona', 'Teruel', 'Toledo', 'Valencia', 'Valladolid', 'Zamora', 'Zaragoza'];
const PROV_WORDS = [...PROVS.map((p) => [fold(p), p]),
  ['la coruna', 'A Coruña'], ['coruna', 'A Coruña'], ['alava', 'Álava'], ['vizcaya', 'Bizkaia'], ['pais vasco-bizkaia', 'Bizkaia'], ['guipuzcoa', 'Gipuzkoa'],
  ['baleares', 'Illes Balears'], ['islas baleares', 'Illes Balears'], ['gerona', 'Girona'], ['lerida', 'Lleida'], ['orense', 'Ourense'], ['tenerife', 'Santa Cruz de Tenerife'],
  ['galicia-a coruna', 'A Coruña'], ['principado de asturias', 'Asturias'], ['oviedo', 'Asturias']].sort((a, b) => b[0].length - a[0].length);

/** Which public body a section V-B notice comes from (null = not one we follow). */
export function bodyOf(dept, title) {
  const d = fold(dept), t = fold(title);
  if (!/subasta|enajenacion|venta/.test(t)) return null;
  if (/correccion de errores|se corrigen|se modifica|aplazamiento|suspension|anula|sin efecto|desestim|exclusion|excluye|rectific|desierta|resultado/.test(t)) return null;
  if (/contrat|servicio de |suministro|adjudicacion del contrato|licitacion del contrato/.test(t)) return null;
  if (/instituto de vivienda, infraestructura y equipamiento/.test(t)) return 'invied';
  if (/gerencia de infraestructuras y equipamiento de la seguridad/.test(t)) return 'giese';
  if (/tesoreria general de la seguridad social/.test(t)) return 'tgss';
  if (/administrador de infraestructuras ferroviarias|\badif\b/.test(t) || /adif|ferroviari/.test(d)) return 'adif';
  if (/hacienda/.test(d) && /economia y hacienda|patrimonio del estado/.test(t) && !/recaudacion|agencia (estatal )?tributaria/.test(t)) return 'patrimonio';
  return null;
}
export const BODY_NAMES = { patrimonio: 'Patrimonio del Estado (Ministerio de Hacienda)', tgss: 'Seguridad Social (TGSS)', invied: 'Ministerio de Defensa (INVIED)', giese: 'Ministerio del Interior (GIESE)', adif: 'ADIF' };

export function province(text) {
  const f = fold(text);
  let best = null;
  for (const [w, p] of PROV_WORDS) {
    const i = f.search(new RegExp(`(?:^|[^a-z])${w.replace(/[-]/g, '[- ]')}(?:[^a-z]|$)`));
    if (i >= 0 && (!best || i < best.i)) best = { i, p };
  }
  return best ? best.p : null;
}

const euro = (s) => +String(s).replace(/\./g, '').replace(',', '.');
const MONEY = '(\\d{1,3}(?:\\.\\d{3})*(?:,\\d{1,2})?|\\d+(?:,\\d{1,2})?)(?:\\.-)?\\s*(?:€|euros|eur\\b)';

export function kind(text) {
  const t = fold(text).slice(0, 400);
  if (/\b(vivienda|viviendas|piso|pisos|casa|chalet|apartamento|duplex|atico)\b/.test(t) && !/casa[- ]cuartel/.test(t)) return 'vivienda';
  if (/\b(plaza de garaje|garaje|garajes|aparcamiento)\b/.test(t)) return 'garaje';
  if (/\btrastero/.test(t)) return 'trastero';
  if (/\b(local|locales)\b/.test(t)) return 'local';
  if (/\b(nave|naves)\b/.test(t)) return 'nave';
  if (/\burbana\b/.test(t) && /\b(terreno|solar|parcela|suelo)\b/.test(t)) return 'solar';
  if (/\brustic|\bpoligono \d|\bparaje\b|\bparcela \d+ del poligono|no urbanizable/.test(t)) return 'rustica';
  if (/\b(solar|solares|parcela|parcelas|terreno|terrenos|suelo)\b/.test(t)) return 'solar';
  if (/casa[- ]cuartel|comisaria|comandancia|edificio|cuartel|acuartelamiento/.test(t)) return 'edificio';
  return 'otros';
}

function date(d, mo, y, h = 23, mi = 59) {
  const m = MONTHS[fold(mo)];
  if (!m) return null;
  const pad = (n) => String(n).padStart(2, '0');
  const off = m >= 4 && m <= 10 ? '+02:00' : '+01:00';
  return `${y}-${pad(m)}-${pad(+d)}T${pad(+h)}:${pad(+mi)}:00${off}`;
}

/** Closing date for offers (or the auction day if that's all the notice gives). */
const DAY_WORDS = { uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14,
  quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintidos: 22, veintitres: 23, veinticuatro: 24,
  veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29, treinta: 30, 'treinta y uno': 31 };
export function closing(text) {
  const t = text.replace(/\s+/g, ' ').replace(/\bd[ií]a ([a-zá-ú]+(?: y uno)?) de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)/gi,
    (all, w, mo) => (DAY_WORDS[fold(w)] ? `día ${DAY_WORDS[fold(w)]} de ${mo}` : all));
  let m = t.match(/hasta las (\d{1,2})(?:[:.,](\d{2}))? horas del d[ií]a (\d{1,2}) de ([a-zá-ú]+) de (\d{4})/i);
  if (m) return date(m[3], m[4], m[5], m[1], m[2] || '00');
  m = t.match(/(?:plazo[^.]{0,120}?(?:finalizar[áa]|termina[rá]*|concluir[áa])[^.]{0,40}?el d[ií]a|hasta el d[ií]a) (\d{1,2}) de ([a-zá-ú]+)(?: de (\d{4}))?/i);
  if (m) return date(m[1], m[2], m[3] || new Date().getFullYear());
  m = t.match(/(?:se celebrar[áa]|tendr[áa] lugar|celebraci[óo]n)[^.]{0,140}?(?:el )?(?:d[ií]a )?(\d{1,2}) de ([a-zá-ú]+) de (\d{4})/i);
  if (m) return date(m[1], m[2], m[3]);
  return null;
}

/** True when only part of the property is sold (a share of it, or bare ownership). */
export function partShare(text) {
  const t = fold(text).replace(/\s+/g, ' ');
  if (/cuota de participacion/.test(t) && !/titularidad|indivis|terceras? partes|mitad/.test(t)) return false;
  const pct = t.match(/titularidad (?:del?|de un|de una) (\d{1,2}(?:[.,]\d+)?) ?%|(?:^|[^\d])(\d{1,2}(?:[.,]\d+)?) ?% (?:de|del) (?:la|el|una|un|pleno|dominio|vivienda|finca|local|inmueble)/);
  if (pct && +String(pct[1] || pct[2]).replace(',', '.') < 100 && !/(garantia|fianza|deposito)[^.]{0,40}$/.test(t.slice(Math.max(0, pct.index - 60), pct.index + 1))) return true;
  return /\b(una|dos|tres|cuatro) (terceras?|cuartas?|quintas?|sextas?|octavas?) partes?\b|\bmitad indivisa\b|\bla mitad (de|del) (la|el)\b|proindivis|pro indiviso|participacion indivisa|cuota indivisa|nuda propiedad|parte indivisa/.test(t);
}

/** Lots laid out as a table: LOTE | MUNICIPIO | FINCA | LOCALIZACIÓN | Nº SUBASTA | PRECIO. */
function tableLots(t) {
  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
  const h = lines.findIndex((l, i) => /^LOTE$/i.test(l) && /^MUNICIPIO$/i.test(lines[i + 1] || ''));
  if (h < 0) return null;
  let i = h;
  while (i < lines.length && !/^PRECIO/i.test(lines[i])) i++;
  const rows = [];
  for (i++; i < lines.length; i++) {
    const l = lines[i];
    if (/^\d{1,3}$/.test(l)) { rows.push([l]); continue; }
    if (!rows.length) continue;
    if (rows[rows.length - 1].length > 14 || /^(El |La |Las |Los |Madrid|Teruel|En )/.test(l) && /[a-z]{4,}.*[a-z]{4,}/.test(l) && l.length > 40) break;
    rows[rows.length - 1].push(l);
  }
  const out = rows.map((r) => {
    const prices = r.filter((x) => new RegExp(`^${MONEY}$`, 'i').test(x)).map((x) => euro(x.match(new RegExp(MONEY, 'i'))[1]));
    const words = r.slice(1).filter((x) => !new RegExp(`^${MONEY}$`, 'i').test(x) && !/^(primera|segunda|tercera|cuarta)$/i.test(x));
    const [town, finca, loc] = words;
    const desc = [finca, loc && `— ${loc}`, town && `(${town})`].filter(Boolean).join(' ');
    return { n: +r[0], desc, val: prices[0] || null, rounds: prices, dep: null, rc: null, m2: null, town: town || null, sub: kind(`${finca || ''} ${loc || ''}`) };
  }).filter((x) => x.val);
  return out.length ? out : null;
}

/** Split a notice's text into lots and read each one. */
export function lots(text) {
  const t = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ');
  const table = tableLots(t);
  if (table) return table;
  const marks = [...t.matchAll(/(?:^|\n|\.\s)\s*-?\s*(?:LOTE|Lote)\s*(?:n\.?\s?º|nº|n°|núm\.?|número|n\.)?\s*(\d{1,3})\b/g)];
  const parts = [];
  if (marks.length) {
    for (let i = 0; i < marks.length; i++) {
      const s = marks[i].index, e = i + 1 < marks.length ? marks[i + 1].index : t.length;
      parts.push({ n: +marks[i][1], text: t.slice(s, e) });
    }
  } else {
    // Numbered list "1. Antigua casa cuartel… 2. …" (INVIED / GIESE style), else the whole notice.
    const nums = [...t.matchAll(/(?:^|\n)\s*(\d{1,2})\s*[.\-]\s+(?=["“A-ZÁÉÍÓÚ])/g)];
    if (nums.length >= 2 && nums[0][1] === '1') {
      for (let i = 0; i < nums.length; i++) parts.push({ n: +nums[i][1], text: t.slice(nums[i].index, i + 1 < nums.length ? nums[i + 1].index : t.length) });
    } else parts.push({ n: 1, text: t });
  }
  return parts.map(({ n, text: x }) => {
    const flat = x.replace(/\s+/g, ' ').trim();
    const rounds = [...flat.matchAll(new RegExp(`(?:tipo (?:de )?licitaci[óo]n|importe|precio(?: de licitaci[óo]n)?)(?: en)? (\\d)[ªº]? subasta[^€\\d]{0,12}${MONEY}`, 'gi'))]
      .map((m) => [+m[1], euro(m[2])]).sort((a, b) => a[0] - b[0]).map((r) => r[1]);
    let val = rounds[0] || null;
    if (!val) {
      // "Tipo de licitación: trescientos noventa mil… euros (390.376 €)" — the figure can come after the amount in words.
      for (const m of flat.matchAll(new RegExp(`(?:tipo (?:m[íi]nimo )?(?:de )?licitaci[óo]n|precio (?:de )?(?:salida|licitaci[óo]n|venta)|valor de tasaci[óo]n|tasaci[óo]n(?:,? fijada)?|precio m[íi]nimo)([^€]{0,260}?)${MONEY}`, 'gi'))) {
        const before = flat.slice(Math.max(0, m.index - 70), m.index);
        if (/garant|fianza|del cinco por ciento|del 5 ?%|por ciento del/i.test(before) || /tipo\s*$/i.test(m[1]) && /garant/i.test(m[1])) continue;
        val = euro(m[2]); break;
      }
    }
    let dep = null;
    for (const m of flat.matchAll(new RegExp(`(?:garant[íi]a|fianza)([^€]{0,260}?)${MONEY}`, 'gi'))) {
      if (/tipo\s*$/i.test(m[1])) continue;   // "Tipo de licitación y garantía: tipo 4.577 €" is the price, not the deposit
      dep = m[2]; break;
    }
    const rc = (flat.match(/\b\d{7}[A-Z]{2}\d{4}[A-Z]\d{4}[A-Z]{2}\b/) || flat.match(/\b\d{5}[A-Z]\d{12}[A-Z]{2}\b/) || [])[0] || null;
    const m2 = (flat.match(/(?:superficie[^.\d]{0,40})?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?)\s*(?:m2|m²|metros cuadrados)/i) || [])[1];
    const START = /\b(?:finca urbana|finca r[úu]stica|urbana:|r[úu]stica:|finca clasificada|siguiente finca|vivienda|local (?:comercial|en|situado|sito)|locales|edificio|inmueble sito|casa sita|una casa|solar|parcela|porci[óo]n de terreno|antigu[ao])\b/i;
    const lead = flat.replace(/^[.\s]*-?\s*(?:LOTE|Lote)\s*(?:n\.?\s?º|nº|n°|núm\.?|número|n\.)?\s*\d+\s*[.:\-–]?\s*/, '').replace(/^\d{1,2}\s*[.\-]\s+/, '');
    const at = lead.search(START);
    const body = at >= 0 && at < 600 ? lead.slice(at) : lead;
    const desc = body.replace(/^siguiente finca[^:]*:\s*/i, '').replace(/^\w/, (c) => c.toUpperCase()).slice(0, 260);
    const town = (flat.match(/(?:municipio|t[ée]rmino municipal|localidad) de ([A-ZÁÉÍÓÚÑ][\wÁÉÍÓÚÑáéíóúñü' \-]{2,40}?)(?=[,.;:(]| con | que | y )/) ||
      flat.match(/\b(?:en|de) ([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ'\- ]{2,30}|[A-ZÁÉÍÓÚÑ][a-záéíóúñü]+(?: (?:de |del |la |el )?[A-ZÁÉÍÓÚÑ][a-záéíóúñü]+)*) \((?:[A-ZÁÉÍÓÚ][\wáéíóúñ ]+)\)/) || [])[1] || null;
    return { n, desc, val, rounds: rounds.length ? rounds : (val ? [val] : []), dep: dep ? euro(dep) : null, rc, m2: m2 ? euro(m2) : null, town: town ? town.trim() : null, sub: kind(desc), part: partShare(flat) };
  }).filter((l) => l.val || l.rc || /finca|inmueble|vivienda|local|solar|parcela|casa|edificio/i.test(l.desc));
}

const decode = (s) => String(s).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)); return m ? decode(m[1].replace(/<!\[CDATA\[|\]\]>/g, '')).trim() : null; };

/** Section V-B items of one day's summary XML: [{id, title, dept, pdf, html, xml}]. */
export function summaryItems(xml) {
  const out = [];
  for (const sec of xml.matchAll(/<seccion\b([^>]*)>([\s\S]*?)<\/seccion>/g)) {
    if (!/codigo="5B"/i.test(sec[1]) && !/otros anuncios oficiales/i.test(sec[1])) continue;
    for (const dep of sec[2].matchAll(/<departamento\b([^>]*)>([\s\S]*?)<\/departamento>/g)) {
      const dept = decode((dep[1].match(/nombre="([^"]*)"/) || [])[1] || '');
      for (const it of dep[2].matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)) {
        out.push({ id: tag(it[1], 'identificador'), title: tag(it[1], 'titulo'), dept, pdf: tag(it[1], 'url_pdf'), html: tag(it[1], 'url_html'), xml: tag(it[1], 'url_xml') });
      }
    }
  }
  return out;
}

/** Plain text of a notice from its XML (paragraphs kept on separate lines). */
export function noticeText(xml) {
  const body = (xml.match(/<texto[^>]*>([\s\S]*?)<\/texto>/) || [, xml])[1];
  return decode(body.replace(/<\/(p|tr|li|h\d)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\n\s+/g, '\n').trim();
}

async function get(url, accept = 'application/xml') {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept } });
      if (r.status === 404) return null;
      if (r.ok) return r.text();
    } catch (e) { /* retry */ }
    await sleep(2000 * (i + 1));
  }
  throw new Error(`fetch failed: ${url}`);
}

const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');

async function main() {
  const now = new Date();
  let cache = { days: {}, notices: {} };
  try { cache = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch (e) { /* first run */ }
  cache.days ||= {}; cache.notices ||= {};

  // Days to read: every day in the window we haven't read yet, plus the last 2 days again.
  const want = [];
  for (let i = 0; i <= BACK_DAYS; i++) {
    const d = ymd(new Date(now.getTime() - i * 86400000));
    if (i <= 1 || !(d in cache.days)) want.push(d);
  }
  let read = 0, fresh = 0;
  for (const d of want) {
    const xml = await get(`https://www.boe.es/datosabiertos/api/boe/sumario/${d}`);
    read++;
    if (!xml) { cache.days[d] = []; continue; }
    const hits = summaryItems(xml).filter((it) => it.id && bodyOf(it.dept, it.title));
    cache.days[d] = hits.map((h) => h.id);
    for (const h of hits) {
      if (cache.notices[h.id]) continue;
      const nx = await get(h.xml || `https://www.boe.es/diario_boe/xml.php?id=${h.id}`);
      await sleep(400);
      if (!nx) continue;
      const text = noticeText(nx);
      cache.notices[h.id] = { id: h.id, pub: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, body: bodyOf(h.dept, h.title), title: h.title,
        prov: province(h.title) || province(text.slice(0, 600)), end: closing(text), mode: /adjudicaci[óo]n directa|venta directa/i.test(text) ? 'direct' : 'auction', html: h.html || `https://www.boe.es/diario_boe/txt.php?id=${h.id}`, pdf: h.pdf, lots: lots(text) };
      fresh++;
    }
    await sleep(300);
  }
  // Forget old days and notices.
  const cut = ymd(new Date(now.getTime() - KEEP_DAYS * 86400000));
  for (const d of Object.keys(cache.days)) if (d < cut) delete cache.days[d];
  for (const [id, n] of Object.entries(cache.notices)) if (n.pub.replace(/-/g, '') < cut) delete cache.notices[id];

  const items = [];
  const recent = new Date(now.getTime() - 45 * 86400000).toISOString().slice(0, 10);
  for (const n of Object.values(cache.notices)) {
    const open = n.end ? new Date(n.end) >= now : n.pub >= recent;
    if (!open) continue;
    if (n.mode === 'direct') continue;   // direct sales started by one buyer (usually the neighbour): not for our users
    for (const l of n.lots) {
      if ((l.part ?? partShare(l.desc)) || (n.lots.length === 1 && partShare(n.title))) continue;   // part shares and bare ownership: never shown
      items.push({ id: `${n.id}-${l.n}`, boe: n.id, src: 'state', body: n.body, bodyName: BODY_NAMES[n.body], st: 'live', mode: n.mode || 'auction', pub: n.pub, end: n.end, lot: l.n, lots: n.lots.length,
        sub: l.sub, desc: l.desc, val: l.val, min: l.rounds[l.rounds.length - 1] || l.val, rounds: l.rounds, dep: l.dep, rc: l.rc, m2: l.m2, town: l.town, prov: n.prov,
        title: n.title, url: n.html, pdf: n.pdf });
    }
  }
  // The same property re-announced (next round, new dates): keep the latest notice only.
  const latest = new Map();
  for (const it of items.sort((a, b) => (a.pub < b.pub ? 1 : -1))) {
    const k = it.rc || `${it.body}|${it.prov}|${fold(it.desc).replace(/[^a-z0-9]/g, '').slice(0, 90)}`;
    if (!latest.has(k)) latest.set(k, it);
  }
  items.length = 0; items.push(...latest.values());
  items.sort((a, b) => (a.end || '9') < (b.end || '9') ? -1 : 1);
  const by = {}; for (const i of items) by[i.body] = (by[i.body] || 0) + 1;
  fs.mkdirSync(CACHE.replace(/\/[^/]+$/, ''), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(cache));
  fs.writeFileSync(OUT, JSON.stringify({ meta: { updatedAt: now.toISOString(), source: 'BOE, sección V-B (Otros anuncios oficiales) — datos abiertos', bodies: BODY_NAMES, count: items.length, byBody: by, notices: Object.keys(cache.notices).length }, items }));
  console.log(`State auctions: read ${read} BOE summaries, ${fresh} new notices, ${Object.keys(cache.notices).length} kept · ${items.length} open lots ${JSON.stringify(by)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
