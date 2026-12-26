#!/usr/bin/env node
/**
 * InvList — bank-owned properties (Altamira, Solvia/Haya, Servihabitat) → site data.
 *
 *   node scripts/process-bank.mjs altamira.json solvia.json servihabitat.json aliseda.json [outDir]
 *   (older forms with fewer seller files still work: the last argument is the output folder when it is not a .json file)
 *
 * Output: <outDir>/bank.json   compact list (cards, filters)
 *         <outDir>/b/<id>.json  full record (all photos, link to the original listing)
 * Photos are shown from the bank's own servers, with the source named and a link back.
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const files = args.filter((a) => /\.json$/i.test(a));
const [altPath, solPath, svhPath, aliPath] = files;
const outArg = args.find((a) => !/\.json$/i.test(a));
const outDir = outArg || 'data';
const read = (p) => (p && fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : { items: [] });
const alt = read(altPath), sol = read(solPath), svh = read(svhPath), ali = read(aliPath);

const strip = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
// Province reference €/m² (MIVAU 2T 2026) — same table the auctions use
const PROV_REF = JSON.parse(fs.readFileSync(path.join(outDir, 'auctions.json'), 'utf8')).meta.provRef;
const ALIAS = {};
for (const k of Object.keys(PROV_REF)) ALIAS[strip(k)] = k;
Object.assign(ALIAS, {
  'alicante/alacant': 'Alicante', 'alacant': 'Alicante', 'valencia/valencia': 'Valencia', 'castellon/castello': 'Castellón', 'castello': 'Castellón',
  'balears (illes)': 'Illes Balears', 'baleares': 'Illes Balears', 'illes balears': 'Illes Balears', 'balears': 'Illes Balears',
  'palmas (las)': 'Las Palmas', 'las palmas': 'Las Palmas', 'rioja (la)': 'La Rioja', 'coruna (a)': 'A Coruña', 'a coruna': 'A Coruña', 'la coruna': 'A Coruña',
  'araba/alava': 'Álava', 'alava': 'Álava', 'vizcaya': 'Bizkaia', 'bizkaia': 'Bizkaia', 'guipuzcoa': 'Gipuzkoa', 'gipuzkoa': 'Gipuzkoa',
  'lerida': 'Lleida', 'gerona': 'Girona', 'orense': 'Ourense', 'araba': 'Álava', 'gipuzcoa': 'Gipuzkoa', 'sta. cruz tenerife': 'Santa Cruz de Tenerife', 'sta cruz tenerife': 'Santa Cruz de Tenerife', 'sta. cruz de tenerife': 'Santa Cruz de Tenerife', 'santa cruz de tenerife': 'Santa Cruz de Tenerife', 'tenerife': 'Santa Cruz de Tenerife', 's/c tenerife': 'Santa Cruz de Tenerife',
});
function normProv(p) {
  const s = strip(p);
  if (ALIAS[s]) return ALIAS[s];
  const first = s.split('/')[0].trim();
  if (ALIAS[first]) return ALIAS[first];
  return String(p || '').split('/')[0].trim() || null;
}
const SMALL = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'i', 'o', 'e', 'en', 'dels', 'les']);
function titleCase(s, isTown = true) {
  let t = String(s || '').trim().replace(/\s+/g, ' ').replace(/\s+,/g, ',');
  if (isTown) t = t.split('/')[0].trim();
  const art = t.match(/^(.*?)\s*\((LA|EL|LOS|LAS|L'|ELS|LES|A|O|OS|AS)\)$/i);
  if (art) t = art[2] + ' ' + art[1];
  if (t === t.toUpperCase() || t === t.toLowerCase()) {
    t = t.toLowerCase().split(' ').map((w, i) => (i > 0 && SMALL.has(w) ? w : w.replace(/(^|[-'’(/])(\p{L})/gu, (a, p, c) => p + c.toUpperCase()))).join(' ');
  }
  return t;
}
const SOL_SUB = ['chalet-independiente', 'chalet-adosado', 'chalet-pareado', 'casa-rustica', 'casa', 'chalet', 'piso', 'duplex', 'bajo', 'atico', 'apartamento', 'estudio', 'loft',
  'local', 'oficina', 'nave', 'solar', 'suelo', 'parcela', 'terreno', 'finca', 'edificio', 'garaje', 'trastero', 'hotel'];
const SOL_SUB_LABEL = { 'chalet-independiente': 'Chalet independiente', 'chalet-adosado': 'Chalet adosado', 'chalet-pareado': 'Chalet pareado', 'casa-rustica': 'Casa rústica',
  duplex: 'Dúplex', atico: 'Ático', apartamento: 'Apartamento', estudio: 'Estudio', bajo: 'Bajo', piso: 'Piso', casa: 'Casa', chalet: 'Chalet', loft: 'Loft',
  local: 'Local', oficina: 'Oficina', nave: 'Nave', solar: 'Solar', suelo: 'Suelo', parcela: 'Parcela', terreno: 'Terreno', finca: 'Finca', edificio: 'Edificio', garaje: 'Garaje', trastero: 'Trastero', hotel: 'Hotel' };
const solSub = (k) => { const m = SOL_SUB.find((x) => String(k || '').startsWith(x + '-')); return m ? SOL_SUB_LABEL[m] : null; };

function kindAlt(tip, tp) {
  const t = strip(tip);
  if (/piso|casa|chalet|duplex|apartamento|estudio|atico|vivienda|bungalow|adosad/.test(t)) return 'vivienda';
  if (/local|oficina/.test(t)) return 'local';
  if (/nave/.test(t)) return 'nave';
  if (/garaje|parking/.test(t)) return 'garaje';
  if (/trastero/.test(t)) return 'trastero';
  if (/rustic/.test(t)) return 'rustica';
  if (/suelo|parcela|solar|terreno/.test(t)) return 'solar';
  if (/edificio|hotel/.test(t)) return 'edificio';
  return tp === 'R' ? 'vivienda' : 'otros';
}
function kindSol(ptype, kind) {
  const k = strip(kind);
  if (ptype === 'viviendas') return 'vivienda';
  if (ptype === 'locales') return /oficina/.test(k) ? 'local' : 'local';
  if (ptype === 'naves') return 'nave';
  if (ptype === 'edificios') return 'edificio';
  if (ptype === 'suelos') return /rustic|finca|agricol|olivar/.test(k) ? 'rustica' : 'solar';
  return 'otros';
}

const out = [];
const now = new Date().toISOString();

for (const x of alt.items || []) {
  if (!x.venta || !x.price || x.price <= 0) continue;
  const kind = kindAlt(x.tip, x.tp);
  out.push({
    id: x.id, src: 'altamira', kind, sub: x.tip || null,
    town: titleCase(x.town), prov: normProv(x.prov), addr: x.addr ? titleCase(x.addr, false) : null, cp: x.cp || null,
    price: Math.round(x.price), old: x.old && x.old > x.price ? Math.round(x.old) : null,
    m2: x.m2 && x.m2 > 5 && x.m2 < 1e6 ? Math.round(x.m2 * 100) / 100 : null, hab: x.hab || null, banos: x.banos || null,
    lat: x.lat ? +(+x.lat).toFixed(6) : null, lng: x.lng ? +(+x.lng).toFixed(6) : null,
    photos: (x.photos || []).filter(Boolean), url: x.url, ref: x.ref || null,
    feats: Object.keys(x.feats || {}).filter((k) => x.feats[k] === 1), promo: !!x.promo,
  });
}
for (const x of sol.items || []) {
  if (!x.url || !x.id) continue;
  // Solvia shows its own discount next to the prices; use it to catch prices whose cents were glued on (×100)
  let price = x.price || null, old = x.old || null;
  const d = x.disc ? Math.abs(parseFloat(String(x.disc).replace(',', '.'))) / 100 : null;
  if (sol.fmt !== 2 && d && price && old) {
    const ok = (pp, oo) => Math.abs(1 - pp / oo - d) <= 0.02;
    if (!ok(price, old)) {
      if (ok(price / 100, old)) price = Math.round(price / 100);
      else if (ok(price, old / 100)) old = Math.round(old / 100);
      else old = null;
    }
  }
  if (!price || price < 1000) continue;
  // big non-home prices with cents glued on (e.g. 6.036.085 for 60.360,85 €) can't be told apart from real ones: leave them out
  if (sol.fmt !== 2 && x.ptype !== 'viviendas' && price >= 500000 && price % 100 !== 0) continue;
  x.price = Math.round(price); x.old = old ? Math.round(old) : null;
  // surface: Solvia writes 1,324.25 m2 (comma = thousands, dot = decimals)
  const m2s = (x.lis || []).find((t) => /m2\s*$/i.test(t));
  const m2v = m2s ? parseFloat(m2s.replace(/m2/i, '').replace(/,/g, '').trim()) : null;
  x.m2 = m2v > 0 && m2v < 9999999 ? m2v : null;
  const kind = kindSol(x.ptype, x.kind);
  const state = (x.lis || []).filter((s) => /[a-z]/i.test(s) && !/m2$/i.test(s)).concat(x.etiq || []);
  const special = state.some((s) => /situaci[oó]n especial/i.test(s));
  out.push({
    id: 'sol-' + x.id, src: 'solvia', kind, sub: solSub(x.kind), title: x.title || null,
    town: titleCase(x.town), prov: normProv(x.prov), addr: x.street ? titleCase(x.street, false) : null, cp: null,
    price: x.price || null, old: x.old && x.price && x.old > x.price ? x.old : null,
    m2: x.m2 && x.m2 > 5 && x.m2 < 1e7 ? x.m2 : null, hab: x.hab || null, banos: x.banos || null,
    lat: null, lng: null, photos: (x.imgs || []).filter(Boolean), url: x.url, ref: x.id, state,
    special, occ: special, promo: /^promoci/i.test(x.title || ''),
  });
}

// Servihabitat (CaixaBank)
const cap = (s) => { s = String(s || '').replace(/-/g, ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : null; };
const smallWords = (s) => String(s || '').replace(/(?!^)\b(Del|De|La|Las|Los|El|Y|I|Dels|Les|D'|L')\b/g, (w) => w.toLowerCase());
function kindSvh(type, sub) {
  const k = strip(sub);
  if (type === 'vivienda') return 'vivienda';
  if (type === 'local' || type === 'oficina') return 'local';
  if (type === 'nave') return 'nave';
  if (type === 'edificio') return 'edificio';
  if (type === 'terreno') return /rustic/.test(k) ? 'rustica' : 'solar';
  return 'otros';
}
for (const x of svh.items || []) {
  if (!x.url || !x.id || !x.price || x.price < 1000) continue;
  // the site's own reduction, if any: kept only when its amount and percentage agree
  let old = null;
  if (x.offerAmount > 0) { const o = x.price + x.offerAmount; if (!x.offerPct || Math.abs(x.offerAmount / o * 100 - x.offerPct) <= 2) old = Math.round(o); }
  const state = [x.occupied ? 'Sin posesión (ocupado)' : null, x.noKeys ? 'Llaves no disponibles' : null, x.negotiable ? 'Precio negociable' : null,
    x.promo ? 'Varios inmuebles, se venden por separado' : null, x.state || null].filter(Boolean);
  const big = (u) => String(u).replace('/slir/w450-h/', '/slir/w1024-h/');
  out.push({
    id: 'svh-' + x.id, src: 'servihabitat', kind: kindSvh(x.type, x.sub || x.url), sub: x.sub && x.sub !== 'sin-filtros' ? cap(x.sub) : null, title: null,
    town: smallWords(titleCase(x.town)), prov: normProv(x.prov), addr: x.street ? titleCase(x.street, false) : null, cp: null,
    price: Math.round(x.price), old, m2: x.m2 && x.m2 > 5 && x.m2 < 1e7 ? x.m2 : null, hab: x.hab || null, banos: x.banos || null,
    lat: null, lng: null, photos: (x.imgs || []).map(big), thumb: (x.imgs || [])[0] || null, url: x.url, ref: x.id, state,
    occ: !!x.occupied, multi: !!x.promo,
  });
}

// Aliseda (Santander): exact coordinates and cadastral reference from the seller
function kindAli(tipo, sub) {
  const k = strip(sub);
  if (tipo === 10) return 'vivienda';
  if (tipo === 1 || tipo === 6 || tipo === 11) return 'local';
  if (tipo === 4) return /nave|almacen|industrial/.test(k) || !k ? 'nave' : 'nave';
  if (tipo === 8) return /rustic|finca|agricol/.test(k) ? 'rustica' : 'solar';
  if (tipo === 3 || tipo === 5) return 'edificio';
  return 'otros';
}
const ALI_IMG = 'https://alisedaassets.com/cdn-cgi/image/';
const inES = (la, ln) => la > 27 && la < 44.5 && ln > -18.5 && ln < 4.6;
// one point shared by listings on 3+ different streets is a town or sector centre, not their location
const aliGroups = {};
for (const x of ali.items || []) if (x.lat && x.lng) { const k = (+x.lat).toFixed(4) + ',' + (+x.lng).toFixed(4); (aliGroups[k] = aliGroups[k] || []).push(x); }
const aliApprox = new Set();
for (const g of Object.values(aliGroups)) {
  if (g.length < 4) continue;
  const streets = new Set(g.map((x) => strip(x.street).replace(/,.*$/, '').replace(/\s+/g, ' ').trim()));
  if (streets.size >= 3) g.forEach((x) => aliApprox.add(x.id));
}
// their possession field: LIBRE / CON POSESION = the bank has it; the rest = someone is in it
const POS = { 'OKUPADO': ['occ', 'Ocupado sin título (okupado)'], 'SIN POSESION': ['occ', 'Sin posesión (ocupado)'], 'SIN POSESION CV': ['occ', 'Sin posesión (ocupado)'],
  'POSESION PENDIENTE': ['occ', 'Posesión pendiente'], 'TESTIMONIO': ['occ', 'Pendiente de testimonio judicial (sin posesión)'],
  'ALQUILADO': ['rent', 'Alquilado (con inquilino)'], 'ALQUILADO JUDICIALIZADO': ['rent', 'Alquilado, en proceso judicial'],
  'DA FIN CONTRATO': ['rent', 'Alquilado (contrato terminando)'], 'DA IMPAGO': ['rent', 'Alquilado con impago'] };
for (const x of ali.items || []) {
  if (!x.url || !x.id || !x.price || x.price < 1000) continue;
  const pos = String(x.posesion || '').trim().toUpperCase();
  const pk = /^(LIBRE|CON POSESION)?$/.test(pos) ? null : POS[pos] || ['occ', 'Posesión: ' + pos.toLowerCase()];
  const occ = !!pk && pk[0] === 'occ', rent = !!pk && pk[0] === 'rent';
  if (aliApprox.has(x.id)) { x.lat = null; x.lng = null; }
  const SPECIAL = { 'alquiler-social-obligatorio': 'Alquiler social obligatorio (hay que mantener al inquilino)', 'alquilado-con-renta': 'Alquilado con renta',
    'alquilado-contrato-finalizado': 'Alquilado, contrato finalizado', 'sin-posesion': 'Sin posesión', 'ocupado': 'Ocupado', 'pendiente-saneamiento': 'Pendiente de saneamiento',
    'moratoria': 'Con moratoria de desahucio', 'nuda-propiedad': 'Nuda propiedad (sin derecho de uso)', 'terciarios-en-explotacion': 'En explotación' };
  const sp = x.special ? SPECIAL[x.special] || x.special.replace(/-/g, ' ') : null;
  const state = [pk ? pk[1] : null, x.proindiviso ? 'Proindiviso (se vende una parte)' : null,
    sp && !(pk && strip(pk[1]).includes(strip(sp))) ? sp : null, x.works && x.tipo === 5 ? 'Obra ' + String(x.works).toLowerCase() : null].filter(Boolean);
  const lat = +x.lat, lng = +x.lng;
  const addr = x.street ? titleCase(x.street, false).replace(/\b(\p{Lu})(\p{Lu}{2,})\b/gu, (m, f, r) => (/^[IVXLC]+$/.test(m) ? m : f + r.toLowerCase())).replace(/(?!^)\b(DE|DEL|LA|LAS|LOS|EL|Y|EN|D|L)\b/g, (w) => w.toLowerCase()).replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : null;
  out.push({
    id: 'ali-' + x.id, src: 'aliseda', kind: kindAli(x.tipo, x.sub), sub: x.sub || null, title: null,
    town: titleCase(x.town), prov: normProv(x.prov), addr, cp: x.cp || null,
    price: Math.round(x.price), old: x.old && x.old > x.price ? Math.round(x.old) : null,
    m2: x.m2 && x.m2 > 5 && x.m2 < 1e7 ? x.m2 : null, hab: x.hab || null, banos: x.banos || null,
    lat: inES(lat, lng) ? +lat.toFixed(6) : null, lng: inES(lat, lng) ? +lng.toFixed(6) : null,
    // their originals are camera-size (up to 6000 px): use the resized copies their own site shows
    photos: (x.imgs || []).filter(Boolean).map((u) => ALI_IMG + 'width=1280,quality=75,format=auto/' + u),
    thumb: (x.imgs || [])[0] ? ALI_IMG + 'width=480,quality=70,fit=crop,format=auto/' + x.imgs[0] : null,
    url: x.url, ref: x.rc || x.id, rc: x.rc || null, state,
    occ, rent, social: x.special === 'alquiler-social-obligatorio', promo: !!x.new && x.tipo === 10,
  });
}

// "cesión de remate": the buyer takes over the winning bid of a court auction (no visits, no possession at purchase).
// Flagged wherever a seller says so in the listing's text; the words are taken out of the address.
const REMATE = /cesi[oó]n\s+de(l)?\s+remate/i;
for (const r of out) {
  const txt = [r.title, r.addr, r.sub, ...(r.state || [])].filter(Boolean).join(' | ');
  if (!REMATE.test(txt)) continue;
  r.remate = true;
  if (r.addr) r.addr = r.addr.replace(/[,\s-]*cesi[oó]n\s+de(l)?\s+remate\s*/i, '').trim() || null;
  r.state = ['Cesión de remate: se compra la puja ganadora de una subasta judicial; no se puede visitar ni se recibe la posesión al comprar'].concat((r.state || []).filter((x) => !REMATE.test(x)));
}

// price cut (bank's own discount) and comparison with the provincial average for homes
for (const r of out) {
  r.cut = r.old && r.price ? Math.round((1 - r.price / r.old) * 1000) / 1000 : null;
  if (r.cut != null && (r.cut <= 0 || r.cut > 0.75)) { r.cut = null; r.old = null; }
  r.disc = null;
  if (r.kind === 'vivienda' && r.price && r.m2 && r.m2 >= 25 && r.m2 <= 1500 && PROV_REF[r.prov]) {
    const mkt = r.m2 * PROV_REF[r.prov];
    const d = 1 - r.price / mkt;
    if (d > -1.5 && d < 0.9) { r.disc = Math.round(d * 1000) / 1000; r.ref = r.ref || null; r.mkt = Math.round(mkt); r.prefm2 = PROV_REF[r.prov]; }
  }
}

fs.mkdirSync(path.join(outDir, 'b'), { recursive: true });
for (const f of fs.readdirSync(path.join(outDir, 'b'))) fs.unlinkSync(path.join(outDir, 'b', f));
const LIST = ['id', 'src', 'kind', 'town', 'prov', 'addr', 'lat', 'lng', 'price', 'old', 'cut', 'disc', 'm2', 'hab', 'banos', 'special', 'promo', 'occ', 'rent', 'social', 'multi', 'remate'];
const list = out.map((r) => { const o = {}; for (const k of LIST) if (r[k] != null && r[k] !== false) o[k] = r[k]; if (r.photos[0]) o.photo = r.thumb || r.photos[0]; return o; });
for (const r of out) fs.writeFileSync(path.join(outDir, 'b', r.id + '.json'), JSON.stringify({ ...r, updatedAt: now }));
const meta = { updatedAt: now, sources: { altamira: { fetchedAt: alt.fetchedAt || null, count: out.filter((r) => r.src === 'altamira').length }, solvia: { fetchedAt: sol.fetchedAt || null, count: out.filter((r) => r.src === 'solvia').length },
  servihabitat: { fetchedAt: svh.fetchedAt || null, count: out.filter((r) => r.src === 'servihabitat').length },
  aliseda: { fetchedAt: ali.fetchedAt || null, count: out.filter((r) => r.src === 'aliseda').length } } };
fs.writeFileSync(path.join(outDir, 'bank.json'), JSON.stringify({ meta, items: list }));
// small file for the homepage: totals + homes with the biggest price cuts (a few per seller)
const per = {};
const cuts = list.filter((r) => r.kind === 'vivienda' && r.cut >= 0.08 && r.cut < 0.7 && r.photo && r.price >= 25000)
  .sort((a, b) => b.cut - a.cut).filter((r) => (per[r.src] = (per[r.src] || 0) + 1) <= 6).slice(0, 12);
fs.writeFileSync(path.join(outDir, 'bank-home.json'), JSON.stringify({ meta, total: list.length, cuts }));

const by = {}; out.forEach((r) => { by[r.kind] = (by[r.kind] || 0) + 1; });
console.log(JSON.stringify({ total: out.length, ...meta.sources, by, noProvRef: out.filter((r) => !PROV_REF[r.prov]).map((r) => r.prov).filter((v, i, a) => a.indexOf(v) === i),
  withCut: out.filter((r) => r.cut).length, withDisc: out.filter((r) => r.disc != null).length, listBytes: fs.statSync(path.join(outDir, 'bank.json')).size }, null, 1));
