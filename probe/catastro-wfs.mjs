// Probe: what Catastro's INSPIRE WFS returns for parcels and buildings around a point.
import fs from 'node:fs';
const UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)';
function utm30(lat, lon) { // WGS84/ETRS89 -> UTM zone 30N
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const lon0 = -3 * Math.PI / 180, phi = lat * Math.PI / 180, lam = lon * Math.PI / 180;
  const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2), T = Math.tan(phi) ** 2, C = ep2 * Math.cos(phi) ** 2, A = Math.cos(phi) * (lam - lon0);
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * phi) + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * phi) - (35 * e2 ** 3 / 3072) * Math.sin(6 * phi));
  const x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
  const y = k0 * (M + N * Math.tan(phi) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
  return [x, y];
}
const pts = [['aljucer', 37.96209, -1.13563], ['alicante-centre', 38.3452, -0.4810], ['altea-hills', 38.6205, -0.0185]];
const out = {};
for (const [name, lat, lng] of pts) {
  const [x, y] = utm30(lat, lng), r = 250;
  const bb = [x - r, y - r, x + r, y + r].map((v) => v.toFixed(1)).join(',');
  const urls = {
    cp: `https://ovc.catastro.meh.es/INSPIRE/wfsCP.aspx?service=wfs&version=2.0.0&request=GetFeature&typeNames=CP:CadastralParcel&srsName=EPSG::25830&bbox=${bb}`,
    bu: `https://ovc.catastro.meh.es/INSPIRE/wfsBU.aspx?service=wfs&version=2.0.0&request=GetFeature&typeNames=BU:Building&srsName=EPSG::25830&bbox=${bb}`,
  };
  out[name] = {};
  for (const [k, u] of Object.entries(urls)) {
    try {
      const t0 = Date.now();
      const res = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
      const txt = await res.text();
      const refs = [...txt.matchAll(/<(?:cp:nationalCadastralReference|base:localId)>([^<]+)</g)].map((m) => m[1]);
      out[name][k] = { status: res.status, ms: Date.now() - t0, bytes: txt.length, nrefs: refs.length, refs: refs.slice(0, 40), head: txt.slice(0, 1500),
        areas: [...txt.matchAll(/<cp:areaValue[^>]*>([^<]+)</g)].slice(0, 40).map((m) => m[1]),
        uses: [...txt.matchAll(/<bu-ext2d:currentUse>([^<]+)</g)].slice(0, 20).map((m) => m[1]) };
    } catch (e) { out[name][k] = { error: String(e) }; }
  }
}
fs.mkdirSync('probe', { recursive: true });
fs.writeFileSync('probe/out.json', JSON.stringify(out, null, 1));
console.log(JSON.stringify(out).slice(0, 3000));
