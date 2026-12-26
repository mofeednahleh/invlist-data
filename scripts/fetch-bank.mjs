#!/usr/bin/env node
/**
 * InvList — collect bank-owned properties for sale from the sellers' public websites.
 *
 *   node scripts/fetch-bank.mjs altamira.json solvia.json servihabitat.json aliseda.json
 *
 * Altamira:  the same JSON endpoint its own search page uses (/nodejs/getResultados), all property types.
 * Solvia/Haya: its public listing pages /es/comprar/{type}/{province}?numeroPagina=N (robots.txt only
 *             disallows /api/ and /ajax/, which are not used).
 * Servihabitat (CaixaBank): its public listing pages /es/venta/{type}/{province}?delta=20&start=N (robots.txt
 *             disallows /venta and some filter parameters, not /es/venta/... with delta/start). Provinces from its
 *             sitemap. Each card carries the site's own product data (price, m², rooms, price cut, occupied flag).
 * Aliseda (Santander): its public listing pages /comprar-{type}?page=N, which carry their listing data as JSON;
 *             garages and storage rooms are left out.
 * Polite: one request at a time per site, a pause between requests, an identifying User-Agent.
 * Output is the raw format read by scripts/process-bank.mjs. Dependency-free (Node 18+).
 */
import fs from 'node:fs';

const [, , ALT_OUT = 'bank-altamira.json', SOL_OUT = 'bank-solvia.json', SVH_OUT = 'bank-servihabitat.json', ALI_OUT = 'bank-aliseda.json'] = process.argv;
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
    // Badges like "EN SITUACIÓN ESPECIAL" (Solvia's flag for occupied / no possession) live in a separate list.
    const etiq = [...card.matchAll(/<li\b[^>]*class="[^"]*\betiqueta\b[^"]*"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => text(m[1])).filter(Boolean);
    const m2t = tag('icon-medidas');
    const m2 = m2t ? parseFloat(m2t.replace(/m\s*2$/i, '').replace(/,/g, '').trim()) : null;
    out.push({
      id: href[3], url: href[1], ptype, kind: href[2], title, prov: am[1] || null, town: am[2] || null, street: am[3] || null,
      lis: lis.map((l) => l.t.replace(/\s+/g, ' ').replace(/m\s+2$/i, 'm2')), price: fin, old: prev, disc, m2: Number.isFinite(m2) ? m2 : null,
      hab: tag('icon-dormitorio') ? parseInt(tag('icon-dormitorio'), 10) || null : null, banos: tag('icon-bano') ? parseInt(tag('icon-bano'), 10) || null : null, imgs, etiq,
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

/* ── Servihabitat ─────────────────────────────────────── */
const SVH = 'https://www.servihabitat.com';
const SVH_TYPES = ['vivienda', 'terreno', 'local', 'oficina', 'nave', 'edificio'];
const decodeEnt = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/&euro;/g, '€').replace(/&([a-z])(acute|tilde|grave|uml|circ|cedil);/gi, (m, c, k) => (c + { acute: '\u0301', tilde: '\u0303', grave: '\u0300', uml: '\u0308', circ: '\u0302', cedil: '\u0327' }[k.toLowerCase()]).normalize('NFC')).replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n));
const plain = (s) => decodeEnt(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function parseServihabitat(html, type) {
  const h1 = plain((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1]);
  const total = parseInt((h1.match(/^([\d.]+)/) || [])[1]?.replace(/\./g, '') || '0', 10) || 0;
  // the site's own product data: <span gtm="product-..." gtm-value="...">, one block per property
  const starts = [...html.matchAll(/gtm="product-id" gtm-value="(\d+)"/g)];
  const items = [];
  const seen = new Set();
  starts.forEach((m, i) => {
    const id = m[1];
    if (seen.has(id)) return;
    const block = html.slice(m.index, i + 1 < starts.length ? starts[i + 1].index : m.index + 8000);
    const g = {};
    for (const a of block.matchAll(/gtm="product-([a-zA-Z0-9-]+)" gtm-value="([^"]*)"/g)) if (!(a[1] in g)) g[a[1]] = decodeEnt(a[2]);
    const href = (html.match(new RegExp('href="(/es/venta/[^"#?]+/' + id + ')"')) || [])[1];
    if (!href) return;
    // "promociones": several units of one building or estate sold separately, shown with their lowest price
    const ci = html.indexOf('id="detail-carousel' + id + '"');
    const car = ci > -1 ? html.slice(ci, html.indexOf('carousel-control-prev', ci) > -1 ? html.indexOf('carousel-control-prev', ci) : ci + 20000) : '';
    const imgs = [...car.matchAll(/(?:data-src|src)="(https:\/\/imagenes\.servihabitat\.com\/[^"]+)"/g)].map((x) => x[1]).filter((u, k, a) => a.indexOf(u) === k).slice(0, 8);
    const h2 = (html.match(new RegExp('data-features-address="' + id + '"[^>]*>([\\s\\S]*?)</h2>')) || [])[1] || '';
    const spans = [...h2.matchAll(/<span[^>]*>([\s\S]*?)<\/span>/g)].map((x) => plain(x[1]).replace(/,\s*$/, '')).filter(Boolean);
    const num = (k) => { const v = parseFloat(String(g[k] || '').replace(/,/g, '')); return Number.isFinite(v) ? v : null; };
    // groups of units ("promociones") carry no product price: their card shows "Desde 9.528 €"
    const shown = esNum((html.match(new RegExp('id="price-' + id + '"[^>]*>\\s*([\\d.]+)\\s*(?:€|&euro;)')) || [])[1]);
    const path = (g['category-path'] || '').split('/'); // sale/piso/barcelona/vallesoccidental/terrassa
    seen.add(id);
    items.push({
      id, url: SVH + href, type, sub: g.propertySubtype && g.propertySubtype !== 'sin filtros' ? g.propertySubtype : (path[1] || null),
      title: spans[0] || null, street: spans.length >= 4 ? spans[1] : null, town: spans.length >= 3 ? spans[spans.length - 2] : null, prov: spans.length >= 2 ? spans[spans.length - 1] : null,
      townSlug: path[4] || null, provSlug: path[2] || null,
      price: num('price') || shown || null, offerAmount: num('offer-amount'), offerPct: num('offer-percent'), m2: num('m2'), hab: num('room-num'), banos: num('bath-num'),
      occupied: /sinposesion/i.test(g['without-posession'] || ''), negotiable: g['is-negotiable-price'] === 'yes', noKeys: g['llaves-no-disponibles'] === 'yes',
      state: g.state || null, brand: g.brand || null, promo: /\/promociones\//.test(href) || g['is-comercial-promotion'] === 'yes', imgs,
    });
  });
  return { items, total };
}

async function svhGet(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9', Accept: 'text/html' }, signal: AbortSignal.timeout(60000) });
  if (r.status === 404) return null;
  const t = await r.text();
  if (r.status === 403 || r.status === 429 || r.status === 503 || /<title>\s*Just a moment/i.test(t) || r.headers.get('cf-mitigated')) {
    const e = new Error('HTTP ' + r.status + ' — the site\'s bot protection answered instead of the page'); e.final = true; throw e;
  }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return t;
}

async function servihabitat() {
  // provinces as the site names them, from its own sitemap (sitemap-es-<province>.xml)
  const sm = await svhGet(SVH + '/es/sitemap-es.xml');
  const provs = [...String(sm || '').matchAll(/sitemap-es-([a-z]+)\.xml/g)].map((m) => m[1]).filter((p) => !['general', 'categories', 'landings', 'blog'].includes(p));
  if (provs.length < 40) throw new Error('could not read the province list (' + provs.length + ')');
  const seen = new Map();
  let requests = 0, fails = 0;
  for (const prov of provs) {
    for (const type of SVH_TYPES) {
      let pages = 1;
      for (let page = 1; page <= Math.min(pages, 60); page++) {
        const url = SVH + '/es/venta/' + type + '/' + prov + (page > 1 ? '?delta=20&start=' + page : '');
        let res = { items: [], total: 0 };
        try {
          const html = await svhGet(url); requests++;
          if (html) res = parseServihabitat(html, type);
        } catch (e) {
          if (e.final) throw e;
          fails++; if (fails > 25) throw new Error('too many failed pages');
          console.log('servihabitat ' + type + '/' + prov + ' p' + page + ': ' + e.message);
        }
        if (page === 1) pages = Math.ceil(res.total / 20) || 1;
        let fresh = 0;
        for (const x of res.items) if (!seen.has(x.id)) { seen.set(x.id, x); fresh++; }
        if (res.total) console.log(`servihabitat ${type}/${prov} p${page}: ${res.items.length} (of ${res.total})`);
        await sleep(1500);
        if (page > 1 && !fresh) break;
      }
    }
  }
  console.log('servihabitat: ' + requests + ' pages');
  return [...seen.values()];
}

/* ── Aliseda ──────────────────────────────────────────── */
// Their public listing pages, /comprar-{type}?page=N (allowed by www.alisedainmobiliaria.com/robots.txt). Each page
// carries the listing data it shows in <script id="serverApp-state">, the same records its search feed returns
// (the feed's own host, laravel.alisedainmobiliaria.com, asks robots not to call it, so it is not used).
const ALI = 'https://www.alisedainmobiliaria.com';
// their property types (FkTipo) → listing path; garages and storage rooms are left out
const ALI_TYPES = { viviendas: 10, locales: 1, oficinas: 6, naves: 4, terrenos: 8, 'obras-paradas': 5, edificios: 3, negocios: 11, otros: 7 };
function aliState(html) {
  const m = html.match(/<script id="serverApp-state" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch (e) { return null; }
}
async function aliseda() {
  const robots = await get(ALI + '/robots.txt');
  if (robots && /User-agent:\s*\*[^]*?Disallow:\s*\/(comprar|\s*$)/im.test(await robots.text())) throw Object.assign(new Error('robots.txt disallows the listing pages'), { final: true });
  const subs = {};
  const seen = new Map();
  for (const [slug, tipo] of Object.entries(ALI_TYPES)) {
    let last = 1;
    for (let page = 1; page <= Math.min(last, 400); page++) {
      const r = await get(ALI + '/comprar-' + slug + (page > 1 ? '?page=' + page : ''), { headers: { Accept: 'text/html' } });
      if (!r) break;
      const st = aliState(await r.text());
      if (!st) { console.log('aliseda ' + slug + ' p' + page + ': no data on the page'); break; }
      // subtype names (Piso, Chalet adosado…) from the taxonomy the page itself carries
      if (!Object.keys(subs).length) for (const [k, v] of Object.entries(st)) if (k.includes('/taxonomy_term/tipology')) for (const d of (v && v.data) || []) { const at = d.attributes || {}; if (at.subtipology_code) subs[at.subtipology_code] = at.name_in_singular || at.name; }
      const key = Object.keys(st).find((k) => k.includes('/api/v2/new-search'));
      const res = key ? st[key] : null;
      if (!res) { console.log('aliseda ' + slug + ' p' + page + ': no listing data'); break; }
      last = res.last_page || 1;
      for (const x of res.data || []) {
        if (!x || !x.id || seen.has(x.id)) continue;
        const a = x.address || {}, o = x.operacion || {}, v = x.vivienda || {};
        const num = (n) => { const f = parseFloat(n); return Number.isFinite(f) && f > 0 ? f : null; };
        const street = [a.TipoVia, a.StreetName].filter(Boolean).join(' ').trim() + (a.StreetNumber && a.StreetNumber !== '0' ? ', ' + a.StreetNumber : '');
        const imgs = (x.imagenes || []).slice().sort((p, q) => String(p.Orden).localeCompare(String(q.Orden))).map((i) => i.Uri).filter(Boolean);
        if (!imgs.length && x.Imagen) imgs.push(x.Imagen);
        const lat = parseFloat(a.Latitude), lng = parseFloat(a.Longitude);
        seen.set(x.id, {
          id: String(x.id).toLowerCase(), url: ALI + '/inmueble/' + String(x.id).toLowerCase(), tipo, sub: subs[x.FkSubtipo] || null,
          price: num(o.Precio), old: num(o.PrecioAnterior), reduced: !!o.Rebajado,
          m2: num(x.ConstructedArea) || num(x.SuperficieTotal) || num(x.SupParcela), plot: num(x.SupParcela),
          hab: num(v.Bedrooms || x.Bedrooms), banos: num(v.Bathrooms || x.Bathrooms),
          lat: Number.isFinite(lat) && lat ? lat : null, lng: Number.isFinite(lng) && lng ? lng : null,
          street: street || null, town: a.Ciudad || null, prov: (a.provincia && a.provincia.Nombre) || null, cp: a.PostalCode || null,
          rc: x.RefCatastral || null, posesion: x.posesion || null, proindiviso: !!x.Proindiviso, special: x.situacionEspecial || null,
          new: !!x.Estrenar, works: x.EstadoObra || null, imgs: imgs.slice(0, 10), published: o.FechaPublicacion || null,
        });
      }
      if (page === 1 || page % 25 === 0 || page === last) console.log(`aliseda ${slug} p${page}/${last}: ${seen.size} so far`);
      await sleep(1500);
    }
  }
  return [...seen.values()];
}

// A run that comes back far smaller than the last one is a partial scrape, not a real change: keep the old file.
function notPartial(n, file) {
  let before = 0;
  try { before = JSON.parse(fs.readFileSync(file, 'utf8')).items.length; } catch (e) { return; }
  if (n < before * 0.7) throw new Error('only ' + n + ' properties, was ' + before + ' (partial result)');
}

async function main() {
  // Each seller is independent: if one site refuses or fails, its previous file is kept and the other still refreshes.
  const which = (process.env.BANK_SOURCES || 'altamira,solvia,servihabitat,aliseda').split(',').map((x) => x.trim()).filter(Boolean);
  let ok = 0;
  if (which.includes('altamira')) {
    try {
      const items = await altamira();
      console.log('altamira total', items.length);
      if (items.length < 200) throw new Error('too few properties (' + items.length + ')');
      notPartial(items.length, ALT_OUT);
      fs.writeFileSync(ALT_OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), source: 'https://www.altamirainmuebles.com', items }));
      ok++;
    } catch (e) { console.log('::warning::Altamira not refreshed (' + e.message + ') — keeping the previous data'); }
  }
  if (which.includes('solvia')) {
    try {
      const items = await solvia();
      console.log('solvia total', items.length);
      if (items.length < 300) throw new Error('too few properties (' + items.length + ')');
      notPartial(items.length, SOL_OUT);
      fs.writeFileSync(SOL_OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), source: 'https://www.solvia.es', fmt: 2, items }));
      ok++;
    } catch (e) { console.log('::warning::Solvia not refreshed (' + e.message + ') — keeping the previous data'); }
  }
  if (which.includes('servihabitat')) {
    try {
      const items = await servihabitat();
      console.log('servihabitat total', items.length);
      if (items.length < 150) throw new Error('too few properties (' + items.length + ')');
      notPartial(items.length, SVH_OUT);
      fs.writeFileSync(SVH_OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), source: SVH, items }));
      ok++;
    } catch (e) { console.log('::warning::Servihabitat not refreshed (' + e.message + ') — keeping the previous data'); }
  }
  if (which.includes('aliseda')) {
    try {
      const items = await aliseda();
      console.log('aliseda total', items.length);
      if (items.length < 300) throw new Error('too few properties (' + items.length + ')');
      notPartial(items.length, ALI_OUT);
      fs.writeFileSync(ALI_OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), source: ALI, items }));
      ok++;
    } catch (e) { console.log('::warning::Aliseda not refreshed (' + e.message + ') — keeping the previous data'); }
  }
  if (!ok) throw new Error('No seller could be refreshed');
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
export { parseSolvia, parseServihabitat, altUrl, slug, provSlug };
