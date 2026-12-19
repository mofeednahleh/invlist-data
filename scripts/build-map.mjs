#!/usr/bin/env node
/**
 * Points for invlist.com/map.html: only properties whose exact location is known.
 *   - auctions: parcel centre from the land registry (Catastro), checked against the province
 *   - bank homes: the seller's own coordinates (Altamira)
 * Solvia/Haya publishes no coordinates (street name only), so its listings are not on the map.
 *
 *   node scripts/build-map.mjs data
 */
import fs from 'node:fs';
import path from 'node:path';

const dataDir = process.argv[2] || 'data';
const read = (f) => JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));
const inSpain = (lat, lng) => lat > 27 && lat < 44.5 && lng > -18.5 && lng < 4.6;
const now = Date.now();

const a = read('auctions.json');
const auctions = a.items
  .filter((x) => x.lat != null && inSpain(x.lat, x.lng) && !(x.end && new Date(x.end).getTime() < now))
  .map((x) => [x.lat, x.lng, x.id, x.lot || 1, x.sub || 'otros', Math.round(x.val || 0), x.disc != null ? x.disc : null, x.town || '', x.end || null]);

let bank = [];
if (fs.existsSync(path.join(dataDir, 'bank.json'))) {
  const b = read('bank.json');
  bank = b.items
    .filter((x) => x.lat != null && inSpain(x.lat, x.lng))
    .map((x) => [x.lat, x.lng, x.id, x.kind || 'otros', x.price || 0, x.cut || null, x.disc != null ? x.disc : null, x.town || '', x.photo || null]);
}

const out = { meta: { updatedAt: new Date().toISOString(), auctions: auctions.length, bank: bank.length }, a: auctions, b: bank };
fs.writeFileSync(path.join(dataDir, 'map.json'), JSON.stringify(out));
console.log(`map: ${auctions.length} auctions and ${bank.length} bank homes with exact locations`);
