#!/usr/bin/env python3
"""Invest List gem finder.

Finds bank homes priced well below similar homes nearby, in areas that are at
least as good as the rest of their town, and drops anything with a legal trap
(occupied, part share, no possession, bare ownership, ruin...).

Reads   data/bank.json, data/b/<id>.json, data/auctions.json
Keeps   data/history.json   first-seen date and price changes per listing
        data/gemcheck.json  what each shortlisted listing page says (7-day cache)
Writes  data/gems.json

Usage:  python3 scripts/gems.py [--no-check] [--seed-history]
"""
import json, math, os, re, statistics, subprocess, sys, time, urllib.request
from collections import defaultdict
from datetime import datetime, timezone, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)'
NOW = datetime.now(timezone.utc)
TODAY = NOW.date().isoformat()

# ── Tunable rules ──────────────────────────────────────────────────────────
RADIUS_KM, RADIUS_FALLBACK_KM = 1.5, 3.0
SIZE_BAND = (0.6, 1.6)          # comparable homes: 60%–160% of this home's size
MIN_COMPS = 6
GEM_RATIO = (0.35, 0.70)        # price per m² vs nearby median: 35–70% = gem
SOFT_RATIO = (0.50, 0.85)        # home page "soft gems": 15–50% below similar homes nearby
SOFT_RENO_MIN = 0.35            # …or up to 65% below when the listing says it needs works
SOFT_AREA_MIN = 0.85            # …in a part of town no more than 15% below the town's level
AREA_MIN = 0.95                 # nearby median ÷ town median (same group)
HOT_CONTACTS, HOT_SAVES = 100, 15
CHECK_LIMIT, CHECK_DELAY, CHECK_DAYS, MAX_BLOCKS = 220, 2.5, 7, 3
TOP_GEMS, TOP_RENO, TOP_AUCTIONS = 40, 20, 150

# ── Traps ──────────────────────────────────────────────────────────────────
TRAP = [
    ('occupied',      r'ocupad|okupa|sin justo t[ií]tulo|sin t[ií]tulo|usurpad|moratoria de desahucio|en proceso judicial|con impago|situaci[oó]n especial|situaci[oó]n ocupacional|estado de ocupaci[oó]n'),
    ('no-visit',      r'no se puede visitar|no visitable|sin visita|llaves no disponibles|no se permiten visitas|no admite visitas'),
    ('investors',     r's[oó]lo (para )?inversores|exclusivo (para )?inversores|perfil inversor'),
    ('no-possession', r'sin posesi[oó]n|posesi[oó]n pendiente|pendiente de (posesi[oó]n|testimonio|lanzamiento)|pendiente de saneamiento'),
    ('part-share',    r'proindiviso|pro indiviso|participaci[oó]n del \d|\d+([.,]\d+)?\s?% (del|de la) (pleno )?dominio|se vende (el|un) \d+\s?%|cuota indivisa|se vende una parte|coeficiente de participaci[oó]n del suelo'),
    ('several-units', r'varios inmuebles|se venden por separado|lote de \d+'),
    ('bare-ownership',r'nuda propiedad|usufructo'),
    ('social-rent',   r'alquiler social'),
    ('ruin',          r'\bruina|estructuralmente|derrib|inhabitable|apuntalad|sin cubierta|demoler'),
    ('auction',       r'cesi[oó]n de remate|subasta judicial|derecho de remate'),
]
TRAP_RX = [(k, re.compile(p, re.I)) for k, p in TRAP]
TENANT_RX = re.compile(r'alquilad|con inquilino|arrendad|contrato de alquiler|renta mensual', re.I)
RENO_RX = re.compile(r'(precisa|necesita|requiere) (alguna |una )?(reforma|rehabilitaci)|para reformar|a reformar|reforma integral', re.I)

FLAT = re.compile(r'piso|apartament|[aá]tico|d[uú]plex|estudio|loft|bajo|planta baja', re.I)
HOUSE = re.compile(r'casa|chalet|adosad|pareado|unifamiliar|independiente|masia|cortijo|villa', re.I)


def load(p, default=None):
    try:
        with open(p, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def save(p, obj, indent=None):
    tmp = p + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=indent, separators=None if indent else (',', ':'))
    os.replace(tmp, p)


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def norm_town(t):
    return re.sub(r'\s+', ' ', (t or '').strip().lower())


def group_of(d):
    text = ' '.join(str(x) for x in (d.get('sub'), d.get('title')) if x)
    if HOUSE.search(text):
        return 'house'
    return 'flat'          # pisos and unlabelled homes (mostly flats)


def coords(d):
    if d.get('lat') and d.get('lng'):
        return (d['lat'], d['lng']), 'exact'
    sl = d.get('sl')
    if sl and len(sl) >= 2 and sl[0]:
        return (sl[0], sl[1]), 'street'
    return None, None


# ── History (first seen, price changes) ────────────────────────────────────
def snapshot_prices(items):
    return {i['id']: i.get('price') for i in items if i.get('price')}


def seed_history():
    """Build history.json from every past version of data/bank.json in git."""
    out = subprocess.run(['git', '-C', ROOT, 'log', '--reverse', '--format=%H %ad', '--date=short', '--', 'data/bank.json'],
                         capture_output=True, text=True).stdout.split('\n')
    hist, src_first = {}, {}
    for line in filter(None, out):
        sha, day = line.split()
        raw = subprocess.run(['git', '-C', ROOT, 'show', f'{sha}:data/bank.json'], capture_output=True).stdout
        try:
            items = json.loads(raw)['items']
        except Exception:
            continue
        apply_snapshot(hist, src_first, items, day)
    return {'srcFirst': src_first, 'items': hist}


def apply_snapshot(hist, src_first, items, day):
    for i in items:
        if not i.get('price'):
            continue
        src_first.setdefault(i['src'], day)
        h = hist.get(i['id'])
        if h is None:
            hist[i['id']] = {'first': day, 'last': day, 'price': i['price'], 'changes': []}
            continue
        h['last'] = day
        if i['price'] != h['price']:
            h['changes'].append([day, h['price'], i['price']])
            h['changes'] = h['changes'][-6:]
            h['price'] = i['price']


def update_history(items):
    path = os.path.join(DATA, 'history.json')
    h = load(path)
    if not h or '--seed-history' in sys.argv:
        print('Seeding history from git…')
        h = seed_history()
    apply_snapshot(h['items'], h['srcFirst'], items, TODAY)
    save(path, h)
    stamp_history(items, h)
    return h


def stamp_history(items, h):
    """Copy each listing's first-seen date and price changes into its own data/b file,
    so the property page can show them without loading the whole history."""
    n = 0
    for it in items:
        hh = h['items'].get(it['id'])
        if not hh:
            continue
        p = os.path.join(DATA, 'b', f"{it['id']}.json")
        d = load(p)
        if not d:
            continue
        chg = [c for c in hh['changes'] if c[1] != c[2]]
        if d.get('seen') == hh['first'] and (d.get('chg') or []) == chg:
            continue
        d['seen'] = hh['first']
        if chg:
            d['chg'] = chg
        else:
            d.pop('chg', None)
        save(p, d)
        n += 1
    print(f'  history stamped on {n} listings')


def home_cuts(idx, h, rows):
    """Home page "price cuts". Newest price drops first (from our own daily price history),
    then "soft gems": homes clearly below the local price in a good area (looser than the gem rules).
    Drops on homes with a known problem (occupied, part share, social rent...) or in a part of
    town that sells below the town's level are left out, and so are sellers whose list hasn't
    refreshed for 10 days, as their homes may already be sold."""
    path = os.path.join(DATA, 'bank-home.json')
    home = load(path)
    if not home:
        return
    stale = set()
    for src, m in (idx.get('meta', {}).get('sources') or {}).items():
        at = m.get('fetchedAt')
        if at and (NOW - datetime.fromisoformat(at.replace('Z', '+00:00'))).days > 10:
            stale.add(src)
    row = {r['id']: r for r in rows}
    item = {i['id']: i for i in idx['items']}
    since = (NOW - timedelta(days=14)).date().isoformat()
    recent = []
    for i in idx['items']:
        if i.get('kind') != 'vivienda' or not i.get('photo') or (i.get('price') or 0) < 25000 or i['src'] in stale:
            continue
        r = row.get(i['id'])
        if r and (r['trap'] or (r.get('area') is not None and r['area'] < AREA_MIN)):
            continue
        ch = (h['items'].get(i['id']) or {}).get('changes') or []
        if not ch:
            continue
        day, before, after = ch[-1]
        drop = 1 - after / before if before else 0
        if day >= since and 0.03 <= drop <= 0.6 and after == i['price']:
            c = dict(i, drop=round(drop, 3), dropOn=day)
            if not c.get('old') or c['old'] <= before:
                c['old'], c['cut'] = before, round(drop, 3)
            recent.append(c)
    recent.sort(key=lambda c: (c['dropOn'], c['drop']), reverse=True)
    # "Soft gems": clearly cheaper than similar homes nearby (15–50% below), in a part of town
    # that's fine even if a bit below the town's level, with no known problem. Homes that need
    # works are welcome (buyers look for them) and may be up to 65% below. Looser than gems on purpose.
    picks = []
    for r in rows:
        i = item.get(r['id'])
        ratio, area = r.get('ratio'), r.get('area')
        reno = bool(r.get('reno'))
        if not i or not i.get('photo') or (i.get('price') or 0) < (15000 if reno else 25000) or r['src'] in stale or r['trap'] or r.get('stale'):
            continue
        lo = SOFT_RENO_MIN if reno else SOFT_RATIO[0]
        if ratio is None or area is None or area < SOFT_AREA_MIN or not (lo <= ratio <= SOFT_RATIO[1]):
            continue
        c = dict(i, soft=True, below=round(1 - ratio, 3), nearm2=round(r['med']))
        if reno:
            c['works'] = True
        picks.append(c)
    picks.sort(key=lambda c: -c['below'])
    # Home page shows 6: the 4 newest drops, then 2 of the best deals; the rest are spares.
    order = recent[:4] + picks[:2] + recent[4:] + picks[2:]
    per, seen, cuts = defaultdict(int), set(), []
    for c in order:
        if c['id'] in seen or per[c['src']] >= 6:
            continue
        seen.add(c['id']); per[c['src']] += 1; cuts.append(c)
        if len(cuts) >= 12:
            break
    home['cuts'] = cuts
    home['cutsAt'] = NOW.isoformat(timespec='seconds')
    save(path, home)
    print(f'  home price cuts: {sum(1 for c in cuts if c.get("dropOn"))} recent drops + {sum(1 for c in cuts if c.get("soft"))} soft gems')

def momentum(hid, h, src_first, d):
    """Recent price cut (+8) and genuinely new listing (+7)."""
    pts, why = 0, []
    cut = d.get('cut') or 0
    recent_cut = None
    if h:
        for day, old, new in reversed(h['changes']):
            if new < old and (NOW.date() - datetime.fromisoformat(day).date()).days <= 30:
                recent_cut = 1 - new / old
                break
    if recent_cut and recent_cut >= 0.03:
        pts += 8; why.append(f'price cut {round(recent_cut*100)}% recently')
    elif cut >= 0.10:
        pts += 5; why.append(f'{round(cut*100)}% below its first price')
    if h:
        first = datetime.fromisoformat(h['first']).date()
        bank_first = datetime.fromisoformat(src_first.get(d['src'], h['first'])).date()
        if first > bank_first and (NOW.date() - first).days <= 7:
            pts += 7; why.append('new this week')
    return pts, why


# ── Comparables ────────────────────────────────────────────────────────────
class Grid:
    def __init__(self, homes, cell=0.03):
        self.cell, self.g = cell, defaultdict(list)
        for h in homes:
            self.g[self.key(h['pt'])].append(h)

    def key(self, p):
        return (int(p[0] // self.cell), int(p[1] // self.cell))

    def near(self, p, radius_km):
        r = int(radius_km / 111 / self.cell) + 1
        k0, k1 = self.key(p)
        for i in range(k0 - r, k0 + r + 1):
            for j in range(k1 - r, k1 + r + 1):
                for h in self.g.get((i, j), ()):
                    if km(p, h['pt']) <= radius_km:
                        yield h


def street_key(c):
    """Same street and number: a new-build development or a block sold unit by unit."""
    return re.sub(r'\W+', ' ', (c['d'].get('addr') or '').lower()).strip() or f"{c['pt'][0]:.4f},{c['pt'][1]:.4f}"


def comps_for(home, grid):
    """Median €/m² of similar homes nearby. Identical units of one development (same street, same
    price, same size) count once, and no building adds more than 2 comparables, so a single
    promotion can't set the price of a whole area."""
    lo, hi = home['m2'] * SIZE_BAND[0], home['m2'] * SIZE_BAND[1]
    for radius in (RADIUS_KM, RADIUS_FALLBACK_KM):
        seen, per_street, vals = set(), defaultdict(int), []
        for c in grid.near(home['pt'], radius):
            if c['id'] == home['id'] or c['group'] != home['group'] or not (lo <= c['m2'] <= hi) or c['trap']:
                continue
            sk = street_key(c)
            dup = (sk, round(c['price'], -2), round(c['m2']))
            if dup in seen or per_street[sk] >= 2:
                continue
            seen.add(dup); per_street[sk] += 1
            vals.append(c['ppm2'])
        if len(vals) >= MIN_COMPS and len(per_street) >= 4:
            return statistics.median(vals), len(vals), radius
    return None, len(vals), None


def classify(texts):
    blob = ' | '.join(t for t in texts if t)
    traps = [k for k, rx in TRAP_RX if rx.search(blob)]
    # A plain "alquilado" (legal tenant) is fine; tenant in judicial process is caught above.
    tenant = bool(TENANT_RX.search(blob)) and 'occupied' not in traps
    reno = bool(RENO_RX.search(blob))
    return traps, tenant, reno


def bank_rows():
    idx = load(os.path.join(DATA, 'bank.json'))
    # A bank whose list hasn't refreshed for 10 days may be showing sold homes: use it
    # for price comparisons, but don't put its homes forward as gems.
    stale = set()
    for src, m in (idx.get('meta', {}).get('sources') or {}).items():
        at = m.get('fetchedAt')
        if at and (NOW - datetime.fromisoformat(at.replace('Z', '+00:00'))).days > 10:
            stale.add(src)
    rows = []
    for it in idx['items']:
        if it.get('kind') != 'vivienda':
            continue
        d = load(os.path.join(DATA, 'b', f"{it['id']}.json"), it)
        pt, prec = coords(d)
        price, m2 = d.get('price'), d.get('m2')
        if not pt or not price or not m2 or m2 < 25 or m2 > 600 or price < 5000:
            continue
        texts = list(d.get('state') or []) + [d.get('title') or '', d.get('sub') or '']
        traps, tenant, reno = classify(texts)
        if d.get('occ'):
            traps.append('occupied')
        if d.get('multi'):
            traps.append('several-units')
        if d.get('social'):
            traps.append('social-rent')
        if d.get('rent'):
            tenant = True
        rows.append({
            'id': d['id'], 'src': d['src'], 'd': d, 'pt': pt, 'prec': prec,
            'town': d.get('town'), 'tkey': (norm_town(d.get('town')), norm_town(d.get('prov'))),
            'group': group_of(d), 'price': price, 'm2': m2, 'ppm2': price / m2,
            'trap': sorted(set(traps)), 'tenant': tenant, 'reno': reno, 'stale': it['src'] in stale,
        })
    return idx, rows


def town_medians(rows):
    by, seen = defaultdict(list), set()
    for r in rows:
        k = (street_key(r), round(r['price'], -2), round(r['m2']))
        if not r['trap'] and k not in seen:
            seen.add(k)
            by[(r['tkey'], r['group'])].append(r['ppm2'])
    return {k: (statistics.median(v), len(v)) for k, v in by.items() if len(v) >= 8}


def score_bank(r, hist, src_first):
    ratio = r['ratio']
    price_pts = max(0, min(40, (GEM_RATIO[1] - ratio) / (GEM_RATIO[1] - GEM_RATIO[0]) * 40))
    area = r['area']
    area_pts = 12 if area is None else max(0, min(25, (area - AREA_MIN) / (1.35 - AREA_MIN) * 25))
    conf = min(10, 3 + (r['ncomps'] - MIN_COMPS) * 0.5) - (2 if r['prec'] == 'street' else 0) - (2 if r['radius'] == RADIUS_FALLBACK_KM else 0)
    mom, why = momentum(r['id'], hist['items'].get(r['id']), src_first, r['d'])
    m2 = r['m2']
    size_pts = 10 if 50 <= m2 <= 130 else 6 if 35 <= m2 <= 180 else 2
    s = price_pts + area_pts + max(0, conf) + min(15, mom) + size_pts - (5 if r['tenant'] else 0)
    reasons = [f'{round((1-ratio)*100)}% below {r["ncomps"]} similar homes nearby']
    if area is not None and area >= 1.1:
        reasons.append('better-priced area than the rest of town')
    reasons += why
    if r['tenant']:
        reasons.append('rented (legal tenant)')
    return s, reasons


# ── Reading listing pages (descriptions and demand) ────────────────────────
def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9'})
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.status, r.read().decode('utf-8', 'replace')


def strip_html(s):
    s = re.sub(r'<script[\s\S]*?</script>|<style[\s\S]*?</style>', ' ', s, flags=re.I)
    s = re.sub(r'<[^>]+>', ' ', s)
    s = re.sub(r'&nbsp;|&#160;', ' ', s)
    s = re.sub(r'&[a-z]+;', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def num(s):
    return int(re.sub(r'\D', '', s)) if s and re.sub(r'\D', '', s) else None


def parse_page(src, html):
    out = {'desc': '', 'views': None, 'contacts': None, 'saves': None, 'special': False}
    if src == 'solvia':
        # Solvia marks occupied / no-possession homes as "En situación especial" (enSituacionEspecial = 1/S).
        sp = re.search(r'enSituacionEspecial(?:&q;|")\s*:\s*(?:&q;|")(\w)', html)
        out['special'] = bool(sp and sp.group(1) in ('1', 'S'))
        m = re.search(r'"?textoDescripcion"?\s*[:=]\s*"((?:[^"\\]|\\.)*)"', html)
        if m:
            try:
                out['desc'] = json.loads('"' + m.group(1) + '"')
            except Exception:
                out['desc'] = m.group(1)
        else:
            m = re.search(r'class="[^"]*descripcion[^"]*"[^>]*>([\s\S]{0,6000}?)</(div|section|p)>', html, re.I)
            out['desc'] = strip_html(m.group(1)) if m else ''
    elif src == 'aliseda':
        # Aliseda's description is server-rendered; ruins, land shares and "no visits" are only written there.
        m = re.search(r'class="description__description[^"]*"[^>]*>([\s\S]{0,6000}?)</div>', html)
        out['desc'] = strip_html(m.group(1)) if m else ''
    else:
        text = strip_html(html)
        m = re.search(r'Descripci[oó]n(.{20,6000}?)Descargas', text)
        out['desc'] = m.group(1).strip() if m else ''
        m = re.search(r'Visto por ([\d.]+) personas', text); out['views'] = num(m.group(1)) if m else None
        m = re.search(r'([\d.]+) personas han contactado', text); out['contacts'] = num(m.group(1)) if m else None
        m = re.search(r'favorito (?:de|por) ([\d.]+)', text); out['saves'] = num(m.group(1)) if m else None
    out['desc'] = strip_html(out['desc'])[:4000]
    return out


def check_listings(cands):
    path = os.path.join(DATA, 'gemcheck.json')
    cache = load(path, {}) or {}
    fresh = (NOW - timedelta(days=CHECK_DAYS)).isoformat()
    # v2: Solvia's "situación especial" flag and Aliseda descriptions are read; older entries are read again.
    todo = [r for r in cands if r['src'] in ('solvia', 'servihabitat', 'aliseda')
            and (cache.get(r['id'], {}).get('at', '') < fresh or cache.get(r['id'], {}).get('v', 1) < 2) and r['d'].get('url')]
    blocks, done, tried = defaultdict(int), 0, 0
    for r in todo:
        if tried >= CHECK_LIMIT:
            break
        if blocks[r['src']] >= MAX_BLOCKS:
            continue        # this seller refuses our reader today: leave its pages alone, carry on with the others
        tried += 1
        try:
            status, html = fetch(r['d']['url'])
            p = parse_page(r['src'], html)
            traps, tenant, reno = classify([p['desc']])
            if p.get('special'):
                traps = sorted(set(traps) | {'occupied'})
                tenant = False
            cache[r['id']] = {'v': 2, 'at': NOW.isoformat(), 'ok': bool(p['desc']), 'traps': traps, 'tenant': tenant,
                              'reno': reno, 'views': p['views'], 'contacts': p['contacts'], 'saves': p['saves'],
                              'desc': p['desc'][:600]}
            done += 1
        except Exception as e:
            code = getattr(e, 'code', None)
            if code in (403, 429, 503):
                blocks[r['src']] += 1
                print(f'  blocked ({code}) on {r["src"]}')
                if blocks[r['src']] == MAX_BLOCKS:
                    print(f'  {r["src"]} keeps refusing: no more of its pages this run')
            elif code == 404 or code == 410:
                cache[r['id']] = {'at': NOW.isoformat(), 'ok': False, 'gone': True}
        time.sleep(CHECK_DELAY)
    # drop cache entries older than 60 days
    old = (NOW - timedelta(days=60)).isoformat()
    cache = {k: v for k, v in cache.items() if v.get('at', '') >= old}
    save(path, cache)
    print(f'  read {done} listing pages ({len(todo)} needed)')
    return cache


def apply_checks(r, cache):
    c = cache.get(r['id'])
    if not c:
        return 'unread'
    if c.get('gone'):
        return 'gone'
    r['trap'] = sorted(set(r['trap']) | set(c.get('traps') or []))
    r['tenant'] = r['tenant'] or bool(c.get('tenant'))
    r['reno'] = r['reno'] or bool(c.get('reno'))
    r['demand'] = {k: c.get(k) for k in ('views', 'contacts', 'saves') if c.get(k) is not None}
    return 'read' if c.get('ok') else 'unread'


# ── Auctions: a bid ceiling from nearby bank homes ─────────────────────────
def score_auctions(grid, tmed):
    a = load(os.path.join(DATA, 'auctions.json'), {'items': []})
    out = []
    for x in a['items']:
        if x.get('sub') != 'vivienda' or x.get('st') not in ('live', 'soon', None):
            continue
        if (x.get('share') or 100) < 100:
            continue
        # Location: exact (Catastro) or street-level (CartoCiudad) from the detail file.
        # Size: the auction's own figure, else Catastro's built area for the reference.
        d = load(os.path.join(DATA, 'a', f"{x['id']}-{x.get('lot') or 1}.json"), {}) or {}
        pt, prec = coords({**d, **{k: x[k] for k in ('lat', 'lng') if x.get(k)}})
        m2 = x.get('m2') or d.get('m2') or x.get('m2c') or d.get('m2c')
        if not pt or not m2 or m2 < 25 or m2 > 600:
            continue
        # Gems are clean deals only: an occupied home, or one where someone else holds rights
        # (usufruct, lease with rights), stays in the auction list but is never a gem.
        if x.get('pos') in ('occupied', 'rights'):
            continue
        home = {'id': x['id'], 'pt': pt, 'm2': m2, 'group': 'flat'}
        med, n, radius = comps_for(home, grid)
        if not med:
            home['group'] = 'house'
            med, n, radius = comps_for(home, grid)
        if not med:
            continue
        tm = tmed.get(((norm_town(x.get('town')), norm_town(x.get('prov'))), home['group']))
        area = med / tm[0] if tm else None
        if area is not None and area < AREA_MIN:
            continue
        market = med * m2
        ceiling = 0.70 * market - (x.get('cargas') or 0)
        if ceiling <= (x.get('min') or 0):
            continue
        out.append({'id': x['id'], 'lot': x.get('lot'), 'lots': x.get('lots'), 'town': x.get('town'), 'prov': x.get('prov'),
                    'addr': x.get('addr'), 'm2': m2, 'm2src': None if x.get('m2') or d.get('m2') else 'catastro',
                    'loc': prec, 'val': x.get('val'), 'min': x.get('min'),
                    'cargas': x.get('cargas') or 0, 'end': x.get('end'), 'pos': x.get('pos'),
                    'market': round(market, -3), 'ceiling': round(ceiling, -3), 'ncomps': n,
                    'area': round(area, 2) if area else None,
                    'room': round(ceiling / market, 3)})
    out.sort(key=lambda r: -r['ceiling'] / max(r['val'] or r['ceiling'], 1))
    return out[:TOP_AUCTIONS], len(out)


# ── Main ───────────────────────────────────────────────────────────────────
def card(r, score, reasons):
    d = r['d']
    photo = d.get('thumb') or (d.get('photos') or [None])[0]
    return {'id': r['id'], 'src': r['src'], 'town': d.get('town'), 'prov': d.get('prov'), 'addr': d.get('addr'),
            'type': d.get('sub') or ('Casa' if r['group'] == 'house' else 'Piso'), 'price': r['price'],
            'm2': round(r['m2']), 'hab': d.get('hab'), 'ppm2': round(r['ppm2']), 'nearm2': round(r['med']),
            'ratio': round(r['ratio'], 3), 'area': round(r['area'], 2) if r['area'] else None,
            'ncomps': r['ncomps'], 'score': round(score), 'why': reasons, 'tenant': r['tenant'],
            'demand': r.get('demand') or None, 'checked': r.get('check') == 'read',
            'lat': round(r['pt'][0], 5), 'lng': round(r['pt'][1], 5), 'exact': r['prec'] == 'exact',
            'photo': photo, 'url': d.get('url')}


def main():
    idx, rows = bank_rows()
    hist = update_history(idx['items'])
    tmed = town_medians(rows)
    grid = Grid([r for r in rows if not r['trap']])

    cands = []
    for r in rows:
        med, n, radius = comps_for(r, grid)
        if not med:
            continue
        r['med'], r['ncomps'], r['radius'] = med, n, radius
        r['ratio'] = r['ppm2'] / med
        seen, near = set(), []
        for c in grid.near(r['pt'], radius):
            k = (street_key(c), round(c['price'], -2), round(c['m2']))
            if c['group'] == r['group'] and k not in seen:
                seen.add(k); near.append(c['ppm2'])
        local = statistics.median(near or [med])
        tm = tmed.get((r['tkey'], r['group']))
        r['area'] = local / tm[0] if tm else None
        if r['ratio'] > GEM_RATIO[1]:
            continue
        if r['area'] is not None and r['area'] < AREA_MIN:
            continue
        cands.append(r)
    pre_trap = [r for r in cands if r['trap']]
    cands = [r for r in cands if not r['trap']]
    print(f'{len(rows)} bank homes · {len(cands)+len(pre_trap)} cheap in good areas · {len(pre_trap)} dropped by status label')

    if '--no-check' not in sys.argv:
        order = sorted(cands, key=lambda r: r['ratio'])
        cache = check_listings(order)
    else:
        cache = load(os.path.join(DATA, 'gemcheck.json'), {}) or {}

    gems, reno, trapped = [], [], 0
    for r in cands:
        r['check'] = apply_checks(r, cache)
        if r['check'] == 'gone' or r['stale']:
            continue
        # Solvia hides most of its traps (occupied, part shares) in the description only,
        # so a Solvia home is never shown until its page has been read.
        if r['src'] == 'solvia' and r['check'] != 'read':
            continue
        if r['trap']:
            trapped += 1
            continue
        score, reasons = score_bank(r, hist, hist['srcFirst'])
        dm = r.get('demand') or {}
        if (dm.get('contacts') or 0) >= HOT_CONTACTS or (dm.get('saves') or 0) >= HOT_SAVES:
            score += 10; reasons.append('lots of buyers interested')
        if r['check'] == 'unread' and r['src'] in ('solvia', 'servihabitat'):
            score -= 10
        c = card(r, score, reasons)
        if r['ratio'] < GEM_RATIO[0] or r['reno']:
            reno.append(c)
        else:
            gems.append(c)
    gems.sort(key=lambda c: -c['score'])
    reno.sort(key=lambda c: -c['score'])
    auctions, n_auctions = score_auctions(grid, tmed)

    out = {'meta': {'updatedAt': NOW.isoformat(timespec='seconds'), 'bankHomes': len(rows),
                    'gems': len(gems), 'reno': len(reno), 'auctions': n_auctions,
                    'droppedTraps': len(pre_trap) + trapped,
                    'rules': {'radiusKm': RADIUS_KM, 'gemRatio': GEM_RATIO, 'areaMin': AREA_MIN, 'minComps': MIN_COMPS}},
           'gems': gems[:TOP_GEMS], 'reno': reno[:TOP_RENO], 'auctions': auctions}
    save(os.path.join(DATA, 'gems.json'), out)
    home_cuts(idx, hist, rows)
    print(f'gems {len(gems)} · reno {len(reno)} · auctions {n_auctions} · traps dropped {len(pre_trap)+trapped}')


if __name__ == '__main__':
    main()
