/**
 * Street-level locations from CartoCiudad (Spain's official address service, IGN/CNIG, free to use
 * with attribution, CC BY 4.0). Pure helpers, shared by geo-streets.mjs.
 *
 * A listing only gets a street point when the answer is clearly the same street, in the same town
 * and province. Anything doubtful is left off the map rather than placed in the wrong spot.
 */

const STOP = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'l', 'd', 'i', 'y', 'e', 'en', 'a', 'al', 'dels', 'les', 'lo', 'o', 'as', 'os', 'da', 'das', 'do', 'dos', 'des', 'du', 'sa', 'ses', 'es', 'na', 'en']);
// street-type words: removed before comparing names, on both sides
const TYPES = new Set(['c', 'cl', 'cll', 'calle', 'ccalle', 'carrer', 'cr', 'carrero', 'av', 'avd', 'avda', 'avenida', 'avinguda', 'avgda', 'pl', 'pz', 'pza', 'plaza', 'placa', 'pça', 'plza',
  'pj', 'pje', 'pasaje', 'passatge', 'ps', 'po', 'pso', 'paseo', 'passeig', 'pg', 'ctra', 'crta', 'carretera', 'cm', 'cno', 'camino', 'cami', 'ronda', 'rda', 'travesia', 'trv', 'tr', 'trva', 'travessera',
  'urb', 'urbanizacion', 'urbanitzacio', 'ptda', 'pda', 'pt', 'partida', 'lugar', 'lg', 'lugar', 'barrio', 'bo', 'bº', 'barri', 'gta', 'glorieta', 'rambla', 'rbla', 'via', 'callejon', 'cjon', 'cuesta', 'cta',
  'r', 'rua', 'ru', 'diseminado', 'ds', 'paraje', 'pol', 'poligono', 'poligon', 'sector', 'residencial', 'conjunto', 'subida', 'bajada', 'senda', 'sda', 'vereda', 'calleja', 'carrera', 'cra',
  'muelle', 'puerto', 'grupo', 'gr', 'colonia', 'col', 'alameda', 'bulevar', 'blvr', 'costanilla', 'escalinata', 'plazuela', 'plazoleta', 'transversal', 'callizo', 'carreró', 'rotonda', 'parque', 'mas', 'masia', 'finca']);
const SOFT = new Set(['san', 'sant', 'santa', 'santo', 'sta', 'sto', 'nuestra', 'senora', 'nostra', 'senyora', 'virgen', 'mare', 'deu', 'don', 'dona', 'doña', 'nº', 'num', 'numero', 'sn']);

export const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ç/g, 'c');
const words = (s) => fold(s).replace(/['’`´]/g, ' ').replace(/[^a-z0-9ñ]+/g, ' ').trim().split(' ').filter(Boolean);

/** "Av Sinforiano Madroñero 15 -2 1" → { street: "Av Sinforiano Madroñero", num: 15 } */
export function cleanAddr(addr) {
  let s = String(addr || '').replace(/\([^)]*\)/g, ' ').replace(/["“”]/g, ' ');
  s = s.replace(/\bC\s*\/\s*/gi, 'Calle ').replace(/\bAvda?\s*\.\s*/gi, 'Avenida ').replace(/\bPza\s*\.\s*/gi, 'Plaza ');
  s = s.replace(/\bs\s*\/\s*n\b/gi, ' ');
  const parts = s.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  let street = parts[0];
  let num = null;
  // a long description that names the street inside it: "Vivienda ... con frente a la Calle Andalusia"
  const inner = street.match(/^.{6,}?\b((?:calle|avenida|plaza|camino|carretera|paseo|carrer|avinguda|ronda|travesia)\b.*)$/i);
  if (inner) street = inner[1];
  // cut at the first number, and at building details
  const mNum = street.match(/^(.*?[a-zñáéíóúü].*?)\s*(?:\bn[ºo°.]\s*)?(\d{1,4})\b/i);
  if (mNum && mNum[1].trim().length > 2) { street = mNum[1]; num = +mNum[2]; }
  // number written as its own part: "Reboredo, 120" / "Calle Blanco Porto, Nº 5"
  if (num == null && parts[1]) { const m = parts[1].match(/^(?:n[ºo°.]?\s*|num(?:ero)?\.?\s*)?(\d{1,4})\b/i); if (m) num = +m[1]; }
  street = street.replace(/\s+(?:n[ºo°]|ed\.?|edif\.?|edificio|bl\.?|blq\.?|bloque|portal|esc\.?|escalera|planta|piso|puerta|pta\.?|bajo|local|km|kilometro|parcela|manzana|solar)\b.*$/i, '');
  street = street.replace(/[.\-–]+\s*$/, '').replace(/\s+/g, ' ').trim();
  const toks = nameTokens(street);
  if (!toks.length) return null;
  return { street, num: num && num > 0 && num < 2000 ? num : null, toks };
}

/** distinctive words of a street name: no street-type words, articles or saints' prefixes */
export function nameTokens(s) {
  const w = words(s);
  // drop leading street-type words ("Calle", "Av", "C") but keep type words inside the name
  let i = 0;
  while (i < w.length - 1 && (TYPES.has(w[i]) || STOP.has(w[i]))) i++;
  const out = [];
  for (const t of w.slice(i)) {
    if (STOP.has(t) || SOFT.has(t) || /^\d+$/.test(t)) continue;
    if (t.length < 3 && !/^[ivxlc]+$/.test(t)) continue; // keep roman numerals (Juan XXIII), drop stray letters
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
// same word allowing Spanish/Catalan/Galician spellings: mayor/major, castellon/castello, roco/roc
export function sameWord(a, b) {
  if (a === b) return true;
  const short = Math.min(a.length, b.length), long = Math.max(a.length, b.length);
  if (short < 3) return false;
  let p = 0; while (p < short && a[p] === b[p]) p++;
  if (p >= 5 && p >= short - 1) return true;
  if (long >= 4 && lev(a, b) <= 1) return true;
  if (short >= 8 && lev(a, b) <= 2) return true;
  return false;
}
const covered = (from, to) => from.filter((t) => to.some((u) => sameWord(t, u))).length;

/** is CartoCiudad's street name the street the listing gives? */
export function nameMatches(qToks, resultName) {
  const r = nameTokens(resultName);
  if (!qToks.length || !r.length) return false;
  const q = covered(qToks, r), back = covered(r, qToks);
  const need = qToks.length <= 2 ? qToks.length : Math.ceil(qToks.length * 0.6);
  return q >= need && back >= Math.ceil(r.length * 0.5);
}

const placeVariants = (s) => fold(s).replace(/\([^)]*\)/g, ' ').split(/\s*[\/]\s*|\s+-\s+/).map((v) => nameTokens('x ' + v)).filter((v) => v.length);
/** same town (municipality or locality), same words — "Castellón de la Plana" = "Castelló de la Plana", "Oyón-Oion" = "Oyón" */
export function placeMatches(ours, ...theirs) {
  const A = placeVariants(String(ours || '').replace(/-/g, ' / '));
  for (const t of theirs) {
    if (!t) continue;
    for (const b of placeVariants(String(t).replace(/-/g, ' / ').replace(/,\s*(la|el|les|els|los|las|l'|o|a|as|os)\s*$/i, ''))) {
      // every word on both sides: "Sevilla" is not "El Cuervo de Sevilla", "Madrid" is not "Humanes de Madrid"
      for (const a of A) { if (covered(a, b) === a.length && covered(b, a) === b.length) return true; }
    }
  }
  return false;
}

/** one point on the street: the vertex nearest the middle of the street's geometry; null if the street is too long to be useful */
export function streetPoint(res) {
  if (res.type === 'portal' && res.lat && res.lng) return [res.lat, res.lng, 0];
  const pts = [];
  String(res.geom || '').replace(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g, (_, x, y) => { pts.push([+y, +x]); return ''; });
  if (!pts.length) return res.lat && res.lng ? [res.lat, res.lng, null] : null;
  let a = 90, b = -90, c = 180, d = -180, sy = 0, sx = 0;
  for (const [y, x] of pts) { a = Math.min(a, y); b = Math.max(b, y); c = Math.min(c, x); d = Math.max(d, x); sy += y; sx += x; }
  const kmY = (b - a) * 111, kmX = (d - c) * 111 * Math.cos((a + b) / 2 * Math.PI / 180);
  const span = Math.hypot(kmY, kmX);
  const cy = sy / pts.length, cx = sx / pts.length;
  let best = pts[0], bd = 1e9;
  for (const p of pts) { const dd = (p[0] - cy) ** 2 + (p[1] - cx) ** 2; if (dd < bd) { bd = dd; best = p; } }
  return [best[0], best[1], Math.round(span * 1000)];
}

/** cache key for a listing's address */
export const streetKey = (x) => [x.addr, x.town, x.prov].map(fold).join('|');

export const inSpain = (lat, lng) => lat > 27 && lat < 44.5 && lng > -18.5 && lng < 4.6;
export const MAX_SPAN_M = 2500; // a street longer than this tells a visitor too little; leave it off

const API = 'https://www.cartociudad.es/geocoder/api/geocoder/';
const KINDS = new Set(['callejero', 'portal']);

/**
 * Street point for one address, or null. `get(url)` returns parsed JSON, or null for "no result".
 * Tries the best match first, then up to 5 candidates, and keeps the first one that passes every check.
 */
export async function lookupStreet(addr, town, prov, get) {
  const c = cleanAddr(addr);
  if (!c || !town || c.toks.every((t) => TYPES.has(t))) return null;
  if (placeMatches(c.street, town)) return null; // the "address" is just the town's name: no street to show
  const r = await tryStreet(c, town, prov, get);
  if (r || !c.num) return r;
  return tryStreet({ ...c, num: null }, town, prov, get); // the house number may be unknown to the address service
}

async function tryStreet(c, town, prov, get) {
  const q = c.street + (c.num ? ' ' + c.num : '') + ', ' + town;
  const check = (r) => {
    if (!r || !KINDS.has(r.type)) return null;
    const name = String(r.address || '').replace(/,\s*[^,]*$/, (m) => (r.type === 'portal' ? '' : m)).replace(/\s+\d+\s*$/, '');
    if (!nameMatches(c.toks, name)) return null;
    if (!placeMatches(town, r.muni, r.poblacion)) return null;
    if (prov && !placeMatches(prov, r.province)) return null;
    const p = streetPoint(r);
    if (!p || !inSpain(p[0], p[1]) || (p[2] != null && p[2] > MAX_SPAN_M)) return null;
    return { lat: +p[0].toFixed(5), lng: +p[1].toFixed(5), kind: r.type, span: p[2], name: (r.tip_via ? r.tip_via + ' ' : '') + name, muni: r.muni || '' };
  };
  const first = await get(API + 'find?q=' + encodeURIComponent(q));
  const ok = check(first);
  if (ok) return ok;
  const cands = (await get(API + 'candidates?limit=5&q=' + encodeURIComponent(q))) || [];
  for (const cd of Array.isArray(cands) ? cands : []) {
    if (!KINDS.has(cd.type) || (first && cd.id === first.id)) continue;
    const nm = String(cd.address || '').replace(/,[^,]*$/, '');
    if (!nameMatches(c.toks, nm) || !placeMatches(town, cd.muni, cd.poblacion)) continue;
    const full = cd.lat && cd.lng ? cd : await get(API + 'find?q=' + encodeURIComponent(q) + '&id=' + encodeURIComponent(cd.id) + '&type=' + encodeURIComponent(cd.type) + (cd.portalNumber ? '&portal=' + cd.portalNumber : ''));
    const r = check(full && full.type ? full : null);
    if (r) return r;
  }
  return null;
}

/**
 * Second safety net, using our own exact points: when a town (same name and province) has at least 3
 * exact locations, a street point more than 30 km from their middle is dropped — the street was found
 * in another place with a similar name. Returns keep(listing, [lat, lng]) → boolean.
 */
export function townCheck(exactItems) {
  const groups = {};
  for (const x of exactItems) { const k = fold(x.town) + '|' + fold(x.prov); (groups[k] = groups[k] || []).push([x.lat, x.lng]); }
  const mid = (v) => { v = [...v].sort((a, b) => a - b); return v[v.length >> 1]; };
  const centre = {};
  for (const k in groups) if (groups[k].length >= 3) centre[k] = [mid(groups[k].map((p) => p[0])), mid(groups[k].map((p) => p[1]))];
  return (x, p) => {
    const c = centre[fold(x.town) + '|' + fold(x.prov)];
    if (!c) return true;
    const km = Math.hypot((p[0] - c[0]) * 111, (p[1] - c[1]) * 111 * Math.cos(c[0] * Math.PI / 180));
    return km <= 30;
  };
}
