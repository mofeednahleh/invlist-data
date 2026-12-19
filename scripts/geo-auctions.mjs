#!/usr/bin/env node
/**
 * Exact locations for auctions, from the official land registry (Catastro).
 *
 *   node scripts/geo-auctions.mjs data raw/geo-rc.json
 *
 * For every lot with a cadastral reference, asks Catastro for the parcel's centre (Consulta_CPMRC).
 * The answer also carries Catastro's own address; the point is kept only if that address is in the
 * same province as the auction, so a mistyped reference never puts a property in the wrong place.
 * Results are cached in raw/geo-rc.json, so each reference is asked only once.
 * Writes lat/lng into data/auctions.json and data/a/<id>-<lot>.json. Dependency-free (Node 18+).
 */
import fs from 'node:fs';
import path from 'node:path';

const [, , dataDir = 'data', cachePath = 'raw/geo-rc.json'] = process.argv;
const UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();

// province names as the BOE/InvList write them → names Catastro may print
const ALIASES = {
  'ALICANTE': ['ALICANTE', 'ALACANT'], 'CASTELLON': ['CASTELLON', 'CASTELLO'], 'VALENCIA': ['VALENCIA'],
  'ILLES BALEARS': ['BALEARS', 'BALEARES', 'ILLES BALEARS'], 'GIPUZKOA': ['GIPUZKOA', 'GUIPUZCOA'], 'BIZKAIA': ['BIZKAIA', 'VIZCAYA'],
  'ALAVA': ['ALAVA', 'ARABA'], 'GIRONA': ['GIRONA', 'GERONA'], 'LLEIDA': ['LLEIDA', 'LERIDA'], 'OURENSE': ['OURENSE', 'ORENSE'],
  'A CORUNA': ['CORUNA'], 'LAS PALMAS': ['PALMAS'], 'SANTA CRUZ DE TENERIFE': ['TENERIFE'], 'LA RIOJA': ['RIOJA'],
};
function provinceMatches(prov, ldt) {
  const p = norm(prov), l = norm(ldt);
  const tail = (l.match(/\(([^)]*)\)\s*$/) || [])[1] || l; // Catastro ends the address with "(PROVINCE)"
  const names = ALIASES[p] || [p];
  return names.some((n) => tail.includes(n) || l.endsWith(n));
}
const inSpain = (lat, lng) => lat > 27 && lat < 44.5 && lng > -18.5 && lng < 4.6;

async function lookup(rc14) {
  const url = 'https://ovc.catastro.meh.es/OVCServWeb/OVCWcfCallejero/COVCCoordenadas.svc/json/Consulta_CPMRC?SRS=EPSG:4326&RefCat=' + encodeURIComponent(rc14);
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
      if (r.status === 403 || r.status === 401) throw Object.assign(new Error('HTTP ' + r.status + ' (access refused)'), { final: true });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      const c = j && j.Consulta_CPMRCResult && j.Consulta_CPMRCResult.coordenadas && j.Consulta_CPMRCResult.coordenadas.coord;
      const first = c && (Array.isArray(c) ? c[0] : c);
      if (!first || !first.geo) return { none: true };
      return { lat: +(+first.geo.ycen).toFixed(6), lng: +(+first.geo.xcen).toFixed(6), ldt: first.ldt || '' };
    } catch (e) {
      if (e.final || i === 3) throw e;
      await sleep(2000 * i);
    }
  }
}

async function main() {
  const listPath = path.join(dataDir, 'auctions.json');
  const list = JSON.parse(fs.readFileSync(listPath, 'utf8'));
  const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : {};
  const todo = [...new Set(list.items.filter((x) => x.rc && x.rc.length >= 14).map((x) => x.rc.slice(0, 14)))].filter((rc) => !(rc in cache));
  console.log(`catastro: ${todo.length} new references to look up, ${Object.keys(cache).length} cached`);
  const started = Date.now();
  let asked = 0, failed = 0;
  for (const rc of todo) {
    if (Date.now() - started > 12 * 60 * 1000) { console.log('time budget reached, the rest next run'); break; }
    try {
      const g = await lookup(rc);
      cache[rc] = g.none ? 0 : [g.lat, g.lng, g.ldt];
      asked++;
    } catch (e) {
      failed++;
      if (e.final) { console.log('::warning::Catastro refused the request (' + e.message + ') — locations not updated this run'); break; }
      if (failed > 20) { console.log('::warning::Too many Catastro errors — stopping for this run'); break; }
    }
    await sleep(250);
  }
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(cache));

  let placed = 0, rejected = 0;
  for (const it of list.items) {
    delete it.lat; delete it.lng;
    const hit = it.rc && cache[it.rc.slice(0, 14)];
    if (!hit) continue;
    const [lat, lng, ldt] = hit;
    if (!inSpain(lat, lng) || !provinceMatches(it.prov, ldt)) { rejected++; continue; }
    it.lat = lat; it.lng = lng; placed++;
    const detailPath = path.join(dataDir, 'a', `${it.id}-${it.lot || 1}.json`);
    if (fs.existsSync(detailPath)) {
      const d = JSON.parse(fs.readFileSync(detailPath, 'utf8'));
      d.lat = lat; d.lng = lng; d.geoSource = 'catastro';
      fs.writeFileSync(detailPath, JSON.stringify(d));
    }
  }
  fs.writeFileSync(listPath, JSON.stringify(list));
  console.log(`catastro: asked ${asked}, errors ${failed}; ${placed} lots placed exactly, ${rejected} rejected (address in another province)`);
}
main().catch((e) => { console.error(e); process.exit(1); });
