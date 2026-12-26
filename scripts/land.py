#!/usr/bin/env python3
"""
Land gems: plots worth a look, from bank listings and auctions.

    python3 scripts/land.py            (after gems.py, which keeps the page-check helpers)

Three kinds, each judged on its own terms:
  urban        cheap for its town (price per m2 at most 60% of the town's plot median, 5+ plots)
               AND scarce: the land registry (Catastro) shows almost every urban parcel within
               150 m already built - at most 2 empty, or 10%. Counting registry parcels, not
               plots for sale, so a full villa estate with one or two plots left counts as scarce
               even when there is countryside beyond it (rural parcels are not counted).
  urbanizable  marked for future building by the plan; cheap for its province (60% of median).
  rustic       not buildable land, kept only when cheap for its province AND it either has a
               house or farm building already, or sits next to a town (15+ urban parcels within
               300 m). Views can't be judged from data.
Traps (occupied, part shares, ruins sold as land shares, no visits...) are dropped, reading the
bank's own page for Solvia, Servihabitat and Aliseda.

Catastro answers are cached in raw/land-catastro.json (90 days); page checks in raw/landcheck.json.
Time budget LAND_BUDGET_MIN (default 15 min); what is left continues next run.
Writes data/land-gems.json.
"""
import json, math, os, re, statistics, subprocess, sys, time, urllib.request
from collections import defaultdict
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gems  # noqa: E402  (shared helpers: load/save/coords/classify/fetch/parse_page)

DATA, ROOT, NOW = gems.DATA, gems.ROOT, gems.NOW
RAW = os.path.join(ROOT, 'raw')
BUDGET = float(os.environ.get('LAND_BUDGET_MIN', '15')) * 60
START = time.time()
CHEAP = 0.60
MIN_COMPS = 5
SCARCE_R, TOWN_R = 150, 300
# A bare "casa" is often a place name ("Paraje Casa Lázaro"), so it only counts in phrases.
HOUSE_RX = re.compile(r'con casa|casa de campo|casa de labor|casa rural|con vivienda|vivienda unifamiliar|mas[ií]a|cortijo|chalet|caser[ií]o|alquer[ií]a|con edificaci[oó]n|edificaci[oó]n existente|construcci[oó]n existente|nave agr[ií]cola|almac[eé]n agr[ií]cola', re.I)
URBAN_REF = re.compile(r'^\d{7}[A-Z]{2}\d{4}[A-Z]$')   # urban parcel; rural ones read 5 digits + letter + 8 digits
TOP = 60
ERRORS = []


def left():
    return BUDGET - (time.time() - START)


def land_class(kind, text):
    t = text.lower()
    if kind == 'rustica' or 'no urbanizable' in t or 'rústic' in t or 'rustic' in t:
        return 'rustic'
    if 'urbanizable' in t:
        return 'urbanizable'
    return 'urban'


def utm30(lat, lon):
    a, f, k0 = 6378137.0, 1 / 298.257222101, 0.9996
    e2 = f * (2 - f); ep2 = e2 / (1 - e2)
    phi, lam, lam0 = math.radians(lat), math.radians(lon), math.radians(-3)
    N = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
    T, C, A = math.tan(phi) ** 2, ep2 * math.cos(phi) ** 2, math.cos(phi) * (lam - lam0)
    M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
             - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * phi)
             + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * phi)
             - (35 * e2 ** 3 / 3072) * math.sin(6 * phi))
    x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000
    y = k0 * (M + N * math.tan(phi) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24
                                       + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720))
    return x, y


def wfs(kind, lat, lng, r):
    # Catastro INSPIRE WFS (open data). Always asked in zone 30 metres; Catastro reprojects.
    x, y = utm30(lat, lng)
    bb = ','.join(f'{v:.1f}' for v in (x - r, y - r, x + r, y + r))
    svc, typ = ('wfsCP', 'CP:CadastralParcel') if kind == 'cp' else ('wfsBU', 'BU:Building')
    url = (f'https://ovc.catastro.meh.es/INSPIRE/{svc}.aspx?service=wfs&version=2.0.0&request=GetFeature'
           f'&typeNames={typ}&srsName=EPSG::25830&bbox={bb}')
    try:
        req = urllib.request.Request(url, headers={'User-Agent': gems.UA})
        with urllib.request.urlopen(req, timeout=120) as res:
            txt = res.read().decode('iso-8859-1', 'replace')
    except Exception as e:
        # Python's certificate store may not hold Catastro's issuer; Node's does.
        ERRORS.append(f'python: {e}'[:200])
        js = ("const r=await fetch(process.argv[1],{headers:{'User-Agent':process.argv[2]},signal:AbortSignal.timeout(120000)});"
              "if(!r.ok)throw new Error('HTTP '+r.status);process.stdout.write(Buffer.from(await r.arrayBuffer()).toString('latin1'))")
        p = subprocess.run(['node', '--input-type=module', '-e', js, url, gems.UA], capture_output=True, timeout=150)
        if p.returncode:
            raise RuntimeError(p.stderr.decode()[-300:])
        txt = p.stdout.decode('latin-1')
    if kind == 'cp':
        return sorted(set(re.findall(r'<cp:nationalCadastralReference>([^<]+)<', txt)))
    return sorted(set(m[:14] for m in re.findall(r'<base:localId>([^<]+)<', txt)))


def surroundings(pt, cache, r):
    key = f'{pt[0]:.5f},{pt[1]:.5f},{r}'
    c = cache.get(key)
    if c and c.get('at', '') >= (NOW - timedelta(days=90)).isoformat():
        return c
    if left() < 90:
        return None
    try:
        parcels = wfs('cp', pt[0], pt[1], r)
        built = set(wfs('bu', pt[0], pt[1], r))
    except Exception as e:
        print('  catastro error', e)
        ERRORS.append(f'catastro: {e}'[:300])
        return None
    urban = [p for p in parcels if URBAN_REF.match(p)]
    c = {'at': NOW.isoformat(), 'urban': len(urban), 'built': sum(1 for p in urban if p in built),
         'rural': len(parcels) - len(urban)}
    cache[key] = c
    time.sleep(1)
    return c


def page_traps(r, cache):
    if r['src'] not in ('solvia', 'servihabitat', 'aliseda') or not r.get('url'):
        return []
    c = cache.get(r['id'])
    if c and c.get('v') == 2 and c.get('at', '') >= (NOW - timedelta(days=14)).isoformat():
        r['house'] = r['house'] or bool(c.get('house'))
        return c['traps']
    if left() < 30:
        return None
    try:
        _, html = gems.fetch(r['url'])
        p = gems.parse_page(r['src'], html)
        traps, _, _ = gems.classify([p['desc']])
        if p.get('special'):
            traps = sorted(set(traps) | {'occupied'})
        if HOUSE_RX.search(p['desc'] or ''):
            r['house'] = True
        cache[r['id']] = {'v': 2, 'at': NOW.isoformat(), 'traps': traps, 'house': bool(HOUSE_RX.search(p['desc'] or ''))}
    except Exception as e:
        print('  page error', r['id'], getattr(e, 'code', e))
        return None
    time.sleep(gems.CHECK_DELAY)
    return traps


def rows():
    idx = gems.load(os.path.join(DATA, 'bank.json'), {'items': []})
    out = []
    for x in idx['items']:
        if x.get('kind') not in ('solar', 'rustica') or not x.get('price') or not x.get('m2') or x['m2'] < 50:
            continue
        d = gems.load(os.path.join(DATA, 'b', f"{x['id']}.json"), {}) or {}
        text = ' '.join(str(d.get(k) or '') for k in ('sub', 'title')) + ' ' + ' '.join(d.get('state') or [])
        pt, prec = gems.coords(d)
        traps, _, _ = gems.classify([text])
        if d.get('occ'):
            traps.append('occupied')
        out.append({'id': x['id'], 'src': x['src'], 'kind': x['kind'], 'cls': land_class(x['kind'], text),
                    'town': d.get('town') or x.get('town'), 'prov': d.get('prov') or x.get('prov'), 'addr': d.get('addr'),
                    'title': d.get('title'), 'price': x['price'], 'm2': x['m2'], 'eur': x['price'] / x['m2'],
                    'pt': pt, 'prec': prec, 'traps': traps, 'house': bool(HOUSE_RX.search(text)),
                    'url': d.get('url'), 'photo': (d.get('photos') or [None])[0], 'auction': False})
    a = gems.load(os.path.join(DATA, 'auctions.json'), {'items': []})
    for x in a['items']:
        if x.get('sub') not in ('solar', 'rustica') or x.get('st') not in ('live', 'soon', None):
            continue
        if (x.get('share') or 100) < 100 or x.get('pos') in ('occupied', 'rights'):
            continue
        d = gems.load(os.path.join(DATA, 'a', f"{x['id']}-{x.get('lot') or 1}.json"), {}) or {}
        m2 = x.get('m2') or d.get('m2')
        if not m2 or m2 < 50 or not x.get('val'):
            continue
        pt, prec = gems.coords({**d, **{k: x[k] for k in ('lat', 'lng') if x.get(k)}})
        text = ' '.join(str(d.get(k) or '') for k in ('desc', 'title'))
        traps, _, _ = gems.classify([text])
        out.append({'id': x['id'], 'lot': x.get('lot'), 'src': 'auction', 'kind': x['sub'],
                    'cls': land_class(x['sub'], text), 'town': x.get('town'), 'prov': x.get('prov'), 'addr': x.get('addr'),
                    'title': None, 'price': x.get('min') or 0, 'val': x['val'], 'cargas': x.get('cargas') or 0,
                    'end': x.get('end'), 'm2': m2, 'eur': None, 'pt': pt, 'prec': prec, 'traps': traps,
                    'house': bool(HOUSE_RX.search(text)), 'url': None, 'photo': None, 'auction': True})
    return out


def main():
    R = rows()
    # price medians from bank asking prices: urban by town, the others by province
    # Land price per m2 falls fast with size, so a plot is compared only with plots of a similar size
    # (a third to three times its area).
    med = defaultdict(list)
    for r in R:
        if r['auction'] or r['traps']:
            continue
        key = (r['cls'], gems.norm_town(r['town']) if r['cls'] == 'urban' else gems.norm_town(r['prov']))
        med[key].append((r['m2'], r['eur']))
    cands = []
    for r in R:
        if r['traps']:
            continue
        key = (r['cls'], gems.norm_town(r['town']) if r['cls'] == 'urban' else gems.norm_town(r['prov']))
        v = [e for m2, e in med.get(key) or [] if r['m2'] / 3 <= m2 <= r['m2'] * 3]
        if len(v) < MIN_COMPS:
            continue
        m = statistics.median(v)
        r['med'], r['ncomps'] = m, len(v)
        if r['auction']:
            market = m * r['m2']
            ceiling = 0.70 * market - r['cargas']
            if ceiling <= r['price'] or ceiling < 0.5 * r['val']:
                continue
            r['market'], r['ceiling'], r['ratio'] = round(market, -3), round(ceiling, -3), round((r['price'] or 0) / market, 3)
        else:
            if r['price'] < 10000 or r['eur'] > CHEAP * m:
                continue
            r['ratio'] = round(r['eur'] / m, 3)
        cands.append(r)
    print(f'land: {len(R)} plots · {len(cands)} cheap for their area')

    cat_path, chk_path = os.path.join(RAW, 'land-catastro.json'), os.path.join(RAW, 'landcheck.json')
    cat, chk = gems.load(cat_path, {}) or {}, gems.load(chk_path, {}) or {}
    out = {'urban': [], 'urbanizable': [], 'rustic': []}
    pending = 0
    for r in sorted(cands, key=lambda r: r['ratio']):
        why = []
        if r['cls'] == 'urban':
            if not r['pt']:
                continue
            s = surroundings(r['pt'], cat, SCARCE_R)
            if s is None:
                pending += 1; continue
            empty = s['urban'] - s['built']
            if s['urban'] < 8 or empty > max(2, 0.10 * s['urban']):
                continue
            r['scarce'] = {'parcels': s['urban'], 'empty': empty}
        elif r['cls'] == 'rustic':
            near = None
            if r['pt']:
                s = surroundings(r['pt'], cat, TOWN_R)
                near = s and s['urban'] >= 15
                if s is None and not r['house']:
                    pending += 1; continue
            if not (r['house'] or near):
                continue
            r['near_town'] = bool(near)
        t = page_traps(r, chk)
        if t is None:
            pending += 1; continue
        if t:
            continue
        if r['cls'] == 'rustic' and not (r['house'] or r.get('near_town')):
            continue
        out[r['cls']].append(r)
    gems.save(cat_path, cat)
    gems.save(chk_path, chk)

    def card(r):
        c = {k: r.get(k) for k in ('id', 'lot', 'src', 'kind', 'cls', 'town', 'prov', 'addr', 'title', 'price', 'val', 'end',
                                   'market', 'ceiling', 'ratio', 'ncomps', 'scarce', 'house', 'near_town', 'url', 'photo')
             if r.get(k) not in (None, False)}
        c['m2'] = round(r['m2'])
        c['medm2'] = round(r['med'], 1)
        if r.get('eur'):
            c['eurm2'] = round(r['eur'], 1)
        if r['pt']:
            c['lat'], c['lng'], c['exact'] = round(r['pt'][0], 5), round(r['pt'][1], 5), r['prec'] == 'exact'
        return c

    res = {k: [card(r) for r in v[:TOP]] for k, v in out.items()}
    res['meta'] = {'updatedAt': NOW.isoformat(), 'plots': len(R), 'cheap': len(cands), 'pending': pending,
                   'counts': {k: len(v) for k, v in out.items()}, 'errors': ERRORS[:5],
                   'rules': {'cheap': CHEAP, 'minComps': MIN_COMPS, 'scarceRadiusM': SCARCE_R, 'townRadiusM': TOWN_R}}
    gems.save(os.path.join(DATA, 'land-gems.json'), res)
    print(f"land gems: urban {len(out['urban'])} · urbanizable {len(out['urbanizable'])} · rustic {len(out['rustic'])}"
          f" · {pending} still to check next run")


if __name__ == '__main__':
    main()
