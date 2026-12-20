#!/usr/bin/env node
/**
 * Points for invlist.com/map.html and the homepage map.
 *   Exact location:
 *     - auctions: parcel centre from the land registry (Catastro), checked against the province
 *     - bank homes: the seller's own coordinates (Altamira)
 *   Street only (last field = 1): listings that publish only a street (Solvia/Haya, some auctions),
 *     placed on that street by CartoCiudad (see geo-streets.mjs). The map shows them in a lighter
 *     colour and says the exact building is not known.
 *
 *   node scripts/build-map.mjs data raw/geo-street.json
 *
 * Rows:  a: [lat, lng, id, lot, type, value, discount, town, ends, street?]
 *        b: [lat, lng, id, type, price, cut, discount, town, photo, street?]
 * Photos starting with "~<n>" begin with meta.px[n] (keeps the file small).
 * Sellers: Altamira and Aliseda give exact points; Solvia/Haya and Servihabitat give streets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { streetKey, inSpain, townCheck } from './street-lib.mjs';

const dataDir = process.argv[2] || 'data';
const streetCache = process.argv[3] || 'raw/geo-street.json';
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const streets = fs.existsSync(streetCache) ? read(streetCache) : {};
const now = Date.now();
const r5 = (n) => Math.round(n * 1e5) / 1e5;
const PX = ['https://cdnsolvproep.solvia.es/uploaded/', 'https://www.altamirainmuebles.com/estaticos/activos/inmuebles/fotos/grandes/', 'https://imagenes.servihabitat.com/sdi/slir/', 'https://alisedaassets.com/cdn-cgi/image/width=480,quality=70,fit=crop,format=auto/https://storage.googleapis.com/aliseda/ImagenesActivos/'];
const photo = (u) => { if (!u) return null; const i = PX.findIndex((p) => u.startsWith(p)); return i < 0 ? u : '~' + i + u.slice(PX[i].length); };
// exact point, else street point (if it sits with the town's other properties), else none → [lat, lng, street?]
let keep = () => true;
function where(x) {
  if (x.lat != null && inSpain(x.lat, x.lng)) return [r5(x.lat), r5(x.lng), 0];
  const c = x.addr ? streets[streetKey(x)] : null;
  if (Array.isArray(c) && inSpain(c[0], c[1]) && keep(x, c)) return [c[0], c[1], 1];
  if (Array.isArray(c)) dropped++;
  return null;
}
let dropped = 0;

let ex = { a: 0, b: 0 }, st = { a: 0, b: 0 };
const a = read(path.join(dataDir, 'auctions.json'));
const bankItems = fs.existsSync(path.join(dataDir, 'bank.json')) ? read(path.join(dataDir, 'bank.json')).items : [];
keep = townCheck([...a.items, ...bankItems].filter((x) => x.lat != null && inSpain(x.lat, x.lng)));
const auctions = [];
for (const x of a.items) {
  if (x.end && new Date(x.end).getTime() < now) continue;
  const w = where(x); if (!w) continue;
  const row = [w[0], w[1], x.id, x.lot || 1, x.sub || 'otros', Math.round(x.val || 0), x.disc != null ? x.disc : null, x.town || '', x.end || null];
  if (w[2]) { row.push(1); st.a++; } else ex.a++;
  auctions.push(row);
}
const bank = [];
{
  for (const x of bankItems) {
    const w = where(x); if (!w) continue;
    const row = [w[0], w[1], x.id, x.kind || 'otros', x.price || 0, x.cut || null, x.disc != null ? x.disc : null, x.town || '', photo(x.photo)];
    if (w[2]) { row.push(1); st.b++; } else ex.b++;
    bank.push(row);
  }
}
const out = { meta: { updatedAt: new Date().toISOString(), auctions: auctions.length, bank: bank.length, exact: ex, street: st, px: PX }, a: auctions, b: bank };
fs.writeFileSync(path.join(dataDir, 'map.json'), JSON.stringify(out));
console.log(`map: auctions ${ex.a} exact + ${st.a} street, bank homes ${ex.b} exact + ${st.b} street; ${dropped} street points dropped (far from the town's other properties)`);
