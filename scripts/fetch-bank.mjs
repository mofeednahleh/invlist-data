#!/usr/bin/env node
/**
 * InvList — collect bank-owned properties for sale from the sellers' public websites.
 *
 *   node scripts/fetch-bank.mjs altamira.json solvia.json
 *
 * Altamira:  the same JSON endpoint its own search page uses (/nodejs/getResultados), all property types.
 * Solvia/Haya: its public listing pages /es/comprar/{type}/{province}?numeroPagina=N (robots.txt only
 *             disallows /api/ and /ajax/, which are not used).
 * Polite: one request at a time per site, a pause between requests, an identifying User-Agent.
 * Output is the raw format read by scripts/process-bank.mjs. Dependency-free (Node 18+).
 */
import fs from 'node:fs';

const [, , ALT_OUT = 'bank-altamira.json', SOL_OUT = 'bank-solvia.json'] = process.argv;
const UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, opts = {}, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9', ...(opts.headers || {}) }, signal: AbortSignal.timeout(45000) });
      if (r.status === 404) return null;
      if (r.status === 401 || r.status === 403) { const e = new Error('HTTP ' + r.status + ' (access refused)'); e.final = true; throw e; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    } catch (e) {
      if (e.final || i === tries) throw e;
      await sleep(3000 * i);
    }
  }
}

/* ── Altamira ─────────────────────────────────────────── */
// Their own slug function (from the site's utils bundle)
function slug(n) {
  if (n == null || n === '') return '';
  return String(n).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ /g, '-').replace(/\(/g, '').replace(/\)/g, '')
    .replace(/\//g, '-').replace(/\[/g, '').replace(/\]/g, '').replace(/\./g, '').replace(/,/g, '').replace(/[ºªð]/g, '').replace(/_/g, '-').replace(/'/g, '-');
}
function altUrl(x) {
  const base = 'https://www.altamirainmuebles.com/';
  if (x.tipo === 2) return base + ['venta-de-' + slug(x.tipologia), slug(x.provinciaurl), slug(x.poblacionurl), 'segunda-mano', x.referencia, x.cinmueble, 1].join('/');
  if (x.tipo === 3) return base + [slug(x.tipologia), slug(x.usoprincipal), slug(x.provinciaurl), slug(x.poblacionurl), x.referencia, x.cinmueble, 1].join('/');
  return null; // new-build developments have their own pages; left out
}
async function altamira() {
  const TIPOS = [1, 2, 3, 4, 5, 6, 8, 9]; // homes, storage, parking, shops, industrial, offices, other, land
  const seen = new Map();
  for (const t of TIPOS) {
    for (let page = 1; page <= 60; page++) {
      const body = JSON.stringify({ buscador: { idGestion: 1, idTipologia: t, idProvincia: null, idPoblacion: null }, filtros: { pagina: page, limite: '200' }, totalPaginacion: 0, user: null });
      const r = await get('https://www.altamirainmuebles.com/nodejs/getResultados', { method: 'POST', body, headers: { 'Content-Type': 'text/plain;charset=UTF-8', Origin: 'https://www.altamirainmuebles.com', Referer: 'https://www.altamirainmuebles.com/' } });
      const j = r ? await r.json() : { minifichas: [] };
      const list = j.minifichas || [];
      for (const x of list) {
        if (!x.venta01 || !x.cinmueble || seen.has(x.cinmueble)) continue;
        const url = altUrl(x);
        if (!url) continue;
        const fotos = (x.fotos || []).slice().sort((a, b) => (a.orden || 0) - (b.orden || 0)).map((f) => f.urlfotogrande || f.urlfoto).filter(Boolean).slice(0, 8);
        seen.set(x.cinmueble, {
          id: 'alt-' + x.cinmueble, src: 'altamira', url, ref: x.referencia, venta: x.venta01,
          price: x.preciovisible === 0 ? null : x.precio, old: x.precioventaanterior > x.precio ? x.precioventaanterior : null, discPct: x.descuentoventa || null,
          lat: x.latitud, lng: x.longitud, prov: x.provinciaurl, town: x.poblacion || x.poblacionurl, cp: x.cp, addr: x.calle,
          hab: x.numhab, banos: x.numbanos, m2: x.superficie, tip: x.tipologia, tp: x.tipoprincipal, tipo: x.tipo, suelo: x.suelo01, promo: x.promo01,
          sub: x.subasta01, subfin: x.subastafin, ocup: x.riesgoocupacion,
          feats: { garaje: x.garaje01, piscina: x.piscina01, terraza: x.terraza01, ascensor: x.ascensor01, trastero: x.trastero01, jardin: x.jardin01 },
          photos: fotos,
        });
      }
      console.log(`altamira tipo ${t} page ${page}: ${list.length}`);
      if (list.length < 200) break;
      await sleep(1500);
    }
    await sleep(1500);
  }
  return [...seen.values()];
}

/* ── Solvia (Haya) ────────────────────────────────────── */
const PROVS = ['Álava', 'Albacete', 'Alicante/Alacant', 'Almería', 'Asturias', 'Avila', 'Badajoz', 'Balears (Illes)', 'Barcelona', 'Burgos', 'Cáceres', 'Cádiz', 'Cantabria',
  'Castellón/Castelló', 'Ceuta', 'Ciudad Real', 'Córdoba', 'Coruña (A)', 'Cuenca', 'Girona', 'Granada', 'Guadalajara', 'Guipúzcoa', 'Huelva', 'Huesca', 'Jaén', 'León', 'Lleida',
  'Lugo', 'Madrid', 'Málaga', 'Melilla', 'Murcia', 'Navarra', 'Ourense', 'Palencia', 'Palmas (Las)', 'Pontevedra', 'Rioja (La)', 'Salamanca', 'Santa Cruz de Tenerife', 'Segovia',
  'Sevilla', 'Soria', 'Tarragona', 'Teruel', 'Toledo', 'Valencia', 'Valladolid', 'Vizcaya', 'Zamora', 'Zaragoza'];
const provSlug = (p) => p.split('/')[0].toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[()]/g, '').trim().replace(/\s+/g, '-');
const TYPES = ['viviendas', 'suelos', 'locales', 'naves', 'edificios'];
const decode = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const text = (s) => decode(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const esNum = (s) => { const v = parseFloat(String(s || '').replace(/\./g, '').replace(',', '.')); return Number.isFinite(v) ? v : null; };

function parseSolvia(html, ptype) {
  const out = [];
  const parts = html.split(/<figure\b[^>]*class="house-card"/).slice(1);
  for (const p of parts) {
    const card = p.split(/<\/figure>/)[0];
    const href = (card.match(/href="(https:\/\/www\.solvia\.es\/es\/propiedades\/comprar\/([a-z0-9-]+?)-(\d+-\d+))"/) || []);
    if (!href[1]) continue;
    const imgs = [...card.matchAll(/class="[^"]*az-element-mosaic__image[^"]*"[^>]*?(?:data-src|src)="([^"]+)"/g)].map((m) => m[1].replace(/\\/g, '/'))
      .filter((u) => /^https:\/\/cdnsolvproep\.solvia\.es\//.test(u)).filter((u, i, a) => a.indexOf(u) === i).slice(0, 4);
    const title = text((card.match(/class="build-name"[^>]*>([\s\S]*?)<\/h3>/) || [])[1]);
    const addr = text((card.match(/class="build-address"[^>]*>([\s\S]*?)<\/div>/) || [])[1]);
    const am = addr.match(/^(.*?)\s*,\s*(.*?)(?:\s+-\s+(.*))?$/) || [];
    const prev = esNum((card.match(/class="previous-price"[^>]*>\s*([\d.,]+)/) || [])[1]);
    const fin = esNum((card.match(/class="final-price[^"]*"[^>]*>\s*([\d.,]+)/) || [])[1]);
    const disc = (card.match(/class="[^"]*\bdiscount\b[^"]*"[^>]*>\s*(-?\d+\s*%)/) || [])[1] || null;
    const tagsHtml = (card.match(/class="build-tags[^"]*"[^>]*>([\s\S]*?)<\/ul>/) || [])[1] || '';
    const lis = [...tagsHtml.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/g)].map((m) => ({ cls: m[1] + ' ' + m[2], t: text(m[2]) })).filter((x) => x.t);
    const tag = (k) => { const x = lis.find((l) => l.cls.includes(k)); return x ? x.t : null; };
    const m2t = tag('icon-medidas');
    const m2 = m2t ? parseFloat(m2t.replace(/m\s*2$/i, '').replace(/,/g, '').trim()) : null;
    out.push({
      id: href[3], url: href[1], ptype, kind: href[2], title, prov: am[1] || null, town: am[2] || null, street: am[3] || null,
      lis: lis.map((l) => l.t.replace(/\s+/g, ' ').replace(/m\s+2$/i, 'm2')), price: fin, old: prev, disc, m2: Number.isFinite(m2) ? m2 : null,
      hab: tag('icon-dormitorio') ? parseInt(tag('icon-dormitorio'), 10) || null : null, banos: tag('icon-bano') ? parseInt(tag('icon-bano'), 10) || null : null, imgs,
    });
  }
  const total = parseInt(((html.match(/([\d.]+)\s*(?:Viviendas|Suelos|Locales|Naves|Edificios)\b/) || [])[1] || '0').replace(/\./g, ''), 10) || 0;
  return { items: out, total };
}
async function solvia() {
  const seen = new Map();
  const MAX_PAGES = 40; // 800 per type and province
  for (const prov of PROVS) {
    for (const type of TYPES) {
      let pages = 1;
      for (let page = 0; page < Math.min(pages, MAX_PAGES); page++) {
        const url = 'https://www.solvia.es/es/comprar/' + type + '/' + provSlug(prov) + (page ? '?numeroPagina=' + page : '');
        let res = { items: [], total: 0 };
        for (let attempt = 1; attempt <= 3; attempt++) {
          const r = await get(url);
          if (!r) break; // province has no page for this type
          res = parseSolvia(await r.text(), type);
          if (res.items.length || (page === 0 && res.total === 0)) break;
          await sleep(4000 * attempt); // an empty page in the middle of a list is usually a hiccup: try again
        }
        if (page === 0) pages = Math.ceil(res.total / 20) || 1;
        for (const x of res.items) if (!seen.has(x.id)) seen.set(x.id, x);
        console.log(`solvia ${type}/${provSlug(prov)} p${page}: ${res.items.length} (of ${res.total})`);
        await sleep(1200);
      }
    }
  }
  return [...seen.values()];
}

async function main() {
  // Each seller is independent: if one site refuses or fails, its previous file is kept and the other still refreshes.
  const which = (process.env.BANK_SOURCES || 'altamira,solvia').split(',').map((x) => x.trim()).filter(Boolean);
  let ok = 0;
  if (which.includes('altamira')) {
    try {
      const items = await altamira();
      console.log('altamira total', items.length);
      if (items.length < 200) throw new Error('too few properties (' + items.length + ')');
      fs.writeFileSync(ALT_OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), source: 'https://www.altamirainmuebles.com', items }));
      ok++;
    } catch (e) { console.log('::warning::Altamira not refreshed (' + e.message + ') — keeping the previous data'); }
  }
  if (which.includes('solvia')) {
    try {
      const items = await solvia();
      console.log('solvia total', items.length);
      if (items.length < 300) throw new Error('too few properties (' + items.length + ')');
      fs.writeFileSync(SOL_OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), source: 'https://www.solvia.es', fmt: 2, items }));
      ok++;
    } catch (e) { console.log('::warning::Solvia not refreshed (' + e.message + ') — keeping the previous data'); }
  }
  if (!ok) throw new Error('No seller could be refreshed');
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
export { parseSolvia, altUrl, slug, provSlug };
