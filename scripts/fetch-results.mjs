#!/usr/bin/env node
/**
 * Auction results for the archive: once a BOE portal auction leaves the live list (or its end date
 * has passed), read its public pages and keep how it ended and the highest bid of each lot.
 *
 *   node scripts/fetch-results.mjs archive/auctions.jsonl
 *
 * The portal publishes, for concluded auctions, "Puja máxima de la subasta" (or one per lot), whether
 * bids were public or secret; "no ha recibido pujas" when nobody bid. Results are written into each
 * lot's line as  result: { st, bid, bids, at, checks }  where st is
 *   closed      bidding period over (bid = highest bid, null with bids:0 when nobody bid)
 *   finished    finished by the managing authority
 *   suspended / cancelled
 *   running     still open (checked again later)
 * A closed, finished or cancelled lot is not asked again; others are rechecked every 3 days, up to 10 times.
 * Polite: one request at a time, a pause between them, time budget RESULTS_BUDGET_MIN (default 10).
 */
import fs from 'node:fs';

const [, , path = 'archive/auctions.jsonl'] = process.argv;
const BASE = 'https://subastas.boe.es';
const UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)';
const BUDGET = (+process.env.RESULTS_BUDGET_MIN || 10) * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (d) => (Date.now() - new Date(d + 'T00:00:00Z').getTime()) / 864e5;

const decode = (s) => String(s).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const text = (html) => decode(String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
const euro = (s) => { const v = parseFloat(String(s).replace(/\./g, '').replace(',', '.')); return Number.isFinite(v) ? v : null; };

let cookie = '';
async function get(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES', ...(cookie ? { Cookie: cookie } : {}) }, signal: AbortSignal.timeout(30000) });
      const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
      if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
      if (r.ok) return await r.text();
      if (r.status === 404) return '';
    } catch { /* retry */ }
    await sleep(2000 * (i + 1));
  }
  throw new Error('failed ' + url);
}

export function readResult(t1, t5, lots) {
  let st = 'unknown';
  if (/HA CONCLUIDO SU PERIODO DE PUJAS/i.test(t1)) st = 'closed';
  else if (/finalizada por (la )?autoridad gestora/i.test(t1)) st = 'finished';
  else if (/suspendida/i.test(t1.slice(0, 2500))) st = 'suspended';
  else if (/cancelada/i.test(t1.slice(0, 2500))) st = 'cancelled';
  else if (/La subasta se encuentra|Puja m[áa]xima actual|pr[óo]xima apertura/i.test(t1 + ' ' + t5)) st = 'running';
  const per = {};
  const tbl = t5.match(/Lote Importe de la puja ((?:\d+ [\d.]+,\d{2} € ?)+)/);
  if (tbl) for (const m of tbl[1].matchAll(/(\d+) ([\d.]+,\d{2}) €/g)) per[+m[1]] = euro(m[2]);
  const one = t5.match(/Puja m[áa]xima de la subasta ([\d.]+,\d{2}) €/);
  if (one && lots <= 1) per[1] = euro(one[1]);
  const none = /no ha recibido pujas/i.test(t5);
  return { st, per, none };
}

async function main() {
  const lines = fs.readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const byId = new Map();
  for (const r of lines) {
    if (!/^SUB-/.test(r.id)) continue;
    const res = r.result;
    if (res && ['closed', 'finished', 'cancelled'].includes(res.st)) continue;
    if (res && (res.checks || 0) >= 10) continue;
    if (res && daysAgo(res.at) < 3) continue;
    const ended = r.off || (r.end && new Date(r.end).getTime() < Date.now());
    if (!ended) continue;
    if (!byId.has(r.id)) byId.set(r.id, []);
    byId.get(r.id).push(r);
  }
  const todo = [...byId.entries()].sort((a, b) => ((a[1][0].off || '') < (b[1][0].off || '') ? -1 : 1));
  console.log(`results: ${todo.length} auctions to check`);
  const started = Date.now();
  let done = 0, bids = 0, fails = 0;
  await get(BASE + '/subastas_ava.php');
  for (const [id, lots] of todo) {
    if (Date.now() - started > BUDGET) { console.log('time budget reached, the rest next run'); break; }
    try {
      const q = encodeURIComponent(id);
      const t1 = text(await get(`${BASE}/detalleSubasta.php?idSub=${q}&ver=1`));
      await sleep(700);
      const t5 = text(await get(`${BASE}/detalleSubasta.php?idSub=${q}&ver=5`));
      const { st, per, none } = readResult(t1, t5, lots[0].lots || 1);
      for (const r of lots) {
        const bid = per[r.lot] ?? null;
        r.result = { st, bid, bids: bid != null ? 1 : none && ['closed', 'finished'].includes(st) ? 0 : null, at: today, checks: ((r.result && r.result.checks) || 0) + 1 };
        if (bid != null) bids++;
      }
      done++;
    } catch (e) {
      if (++fails > 15) { console.log('::warning::too many portal errors, stopping for this run'); break; }
    }
    await sleep(900);
  }
  const out = lines.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(path + '.tmp', out);
  fs.renameSync(path + '.tmp', path);
  console.log(`results: checked ${done} auctions, ${bids} lots with a winning bid, ${fails} errors`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
