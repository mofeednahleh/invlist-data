#!/usr/bin/env python3
"""Invest List — area pages and monthly report, as plain HTML that search engines and AI tools can read.

Built every day from the same data as the site and published on GitHub Pages under /pages/.
invlist.com shows them at its own addresses through Netlify proxy rules (netlify.toml in the site repo):
    /zonas/…      Spanish area pages        /en/areas/…   English area pages
    /informe/…    Spanish monthly report     /en/report/…  English monthly report
    /sitemap-areas.xml
So they stay fresh every day without a Netlify deploy.

Usage:  python3 scripts/build_pages.py
"""
import html, json, os, re, statistics, sys, unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gems import classify, coords, group_of  # same trap rules as the gem finder

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
OUT = os.path.join(ROOT, 'pages')
SITE = 'https://invlist.com'
try:
    from zoneinfo import ZoneInfo
    NOW = datetime.now(ZoneInfo('Europe/Madrid'))
except Exception:
    NOW = datetime.now(timezone.utc)
LABELS_OCC = {'aliseda', 'servihabitat'}   # sellers that mark occupied homes in their labels; Solvia and Altamira only say it in the text
CITY_MIN = 50          # a town gets its own page from this many listings (auctions + bank)

MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
SRC = {'altamira': 'Altamira', 'solvia': 'Solvia (Haya)', 'servihabitat': 'Servihabitat', 'aliseda': 'Aliseda'}
ASRC = {'es': {'aeat': 'Agencia Tributaria', 'jud': 'juzgados', 'not': 'notarías', 'adm': 'administraciones', 'ss': 'Seguridad Social'},
        'en': {'aeat': 'Tax Agency', 'jud': 'courts', 'not': 'notaries', 'adm': 'public bodies', 'ss': 'Social Security'}}
KIND = {'es': {'vivienda': 'Vivienda', 'garaje': 'Garaje', 'local': 'Local', 'solar': 'Solar', 'rustica': 'Finca rústica', 'nave': 'Nave', 'trastero': 'Trastero', 'otros': 'Otros', 'edificio': 'Edificio'},
        'en': {'vivienda': 'Home', 'garaje': 'Parking', 'local': 'Shop', 'solar': 'Plot', 'rustica': 'Rural land', 'nave': 'Warehouse', 'trastero': 'Storage', 'otros': 'Other', 'edificio': 'Building'}}


# ── helpers ────────────────────────────────────────────────────────────────
def load(p, d=None):
    try:
        with open(p, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return d


def norm(s):
    return unicodedata.normalize('NFD', (s or '').lower()).encode('ascii', 'ignore').decode().strip()


def slug(s):
    return re.sub(r'[^a-z0-9]+', '-', norm(s)).strip('-')


def e(s):
    return html.escape(str(s if s is not None else ''), quote=True)


def num(n, lang):
    s = f'{round(n):,}'
    return s.replace(',', '.') if lang == 'es' else s


def eur(n, lang):
    if n is None:
        return '—'
    return f'{num(n, lang)} €' if lang == 'es' else f'€{num(n, lang)}'


def pct(x, lang):
    return f'{round(x * 100)} %' if lang == 'es' else f'{round(x * 100)}%'


def day(d, lang):
    return f'{d.day} de {MES[d.month - 1]} de {d.year}' if lang == 'es' else f'{d.day} {MON[d.month - 1]} {d.year}'


def iso_day(s):
    try:
        return datetime.fromisoformat(s.replace('Z', '+00:00'))
    except Exception:
        return None


def med(v):
    v = [x for x in v if x]
    return statistics.median(v) if v else None


def town_name(names):
    """Most common spelling, tidy capitals for ALL-CAPS or all-lower sources."""
    n = Counter(names).most_common(1)[0][0]
    if n.isupper() or n.islower():
        n = ' '.join(w.capitalize() if len(w) > 2 else w.lower() for w in n.split())
        n = n[0].upper() + n[1:]
    return n


# ── data ───────────────────────────────────────────────────────────────────
def load_all():
    auctions = [a for a in load(os.path.join(DATA, 'auctions.json'), {'items': []})['items'] if a.get('prov')]
    now = NOW.timestamp()
    auctions = [a for a in auctions if not (a.get('end') and iso_day(a['end']) and iso_day(a['end']).timestamp() < now)]
    checks = load(os.path.join(DATA, 'gemcheck.json'), {}) or {}
    bank = []
    for it in load(os.path.join(DATA, 'bank.json'), {'items': []})['items']:
        d = load(os.path.join(DATA, 'b', f"{it['id']}.json"), it)
        if not d.get('prov'):
            continue
        traps, tenant, _ = classify(list(d.get('state') or []) + [d.get('title') or ''])
        if d.get('occ'): traps.append('occupied')
        if d.get('multi'): traps.append('several-units')
        if d.get('social'): traps.append('social-rent')
        if d.get('remate'): traps.append('auction')
        c = checks.get(d['id']) or {}
        traps += c.get('traps') or []
        d['_traps'] = sorted(set(traps))
        d['_occ'] = bool(set(d['_traps']) & {'occupied', 'no-possession', 'social-rent'})
        d['_ppm2'] = d['price'] / d['m2'] if d.get('kind') == 'vivienda' and d.get('price') and d.get('m2') and 25 <= d['m2'] <= 600 else None
        d['_group'] = group_of(d)
        bank.append(d)
    gems = load(os.path.join(DATA, 'gems.json'), {'gems': [], 'reno': [], 'auctions': []}) or {'gems': []}
    meta = load(os.path.join(DATA, 'bank.json'), {}).get('meta', {})
    return auctions, bank, gems, meta


def stats(auctions, bank, gems_list):
    homes = [b for b in bank if b.get('kind') == 'vivienda']
    flats = [b['_ppm2'] for b in homes if b['_ppm2'] and b['_group'] == 'flat']
    houses = [b['_ppm2'] for b in homes if b['_ppm2'] and b['_group'] == 'house']
    cuts = [b['cut'] for b in homes if b.get('cut') and b['cut'] > 0.005]
    a_homes = [a for a in auctions if a.get('sub') == 'vivienda']
    return {
        'n_auct': len(auctions), 'n_auct_homes': len(a_homes),
        'n_bank': len(bank), 'n_bank_homes': len(homes),
        'flat_m2': med(flats), 'house_m2': med(houses), 'n_flat': len(flats),
        'home_price': med([b['price'] for b in homes]),
        'cut_share': len(cuts) / len(homes) if homes else 0, 'cut_med': med(cuts),
        'occ_share': occ_share(homes), 'n_lab': sum(1 for b in homes if b['src'] in LABELS_OCC),
        'auct_val': med([a.get('val') for a in a_homes]),
        'n_gems': len(gems_list),
        'closing7': sum(1 for a in auctions if a.get('end') and 0 <= (iso_day(a['end']) - NOW).days <= 7),
    }


def occ_share(homes):
    lab = [b for b in homes if b['src'] in LABELS_OCC]
    return sum(1 for b in lab if b['_occ']) / len(lab) if lab else 0


def clean_cheap(bank, n=10):
    homes = [b for b in bank if b.get('kind') == 'vivienda' and not b['_traps'] and b.get('price') and b.get('m2') and b['m2'] >= 30 and b['price'] >= 8000]
    homes.sort(key=lambda b: b['price'])
    return homes[:n]


def closing(auctions, n=10):
    a = [x for x in auctions if x.get('end')]
    a.sort(key=lambda x: x['end'])
    return a[:n]


# ── page frame ─────────────────────────────────────────────────────────────
HEAD_CSS = '''
.z-head { padding: 34px 0 24px; border-bottom: 1px solid var(--rule); }
.z-head h1 { font-family: var(--serif); font-weight: 500; font-size: clamp(32px, 4.4vw, 54px); letter-spacing: -0.025em; line-height: 1.04; margin: 8px 0 0; max-width: 900px; }
.z-crumbs { font-size: 13px; color: var(--ink-3); display: flex; gap: 6px; flex-wrap: wrap; }
.z-crumbs a { color: var(--ink-2); text-decoration: underline; text-underline-offset: 3px; }
.z-lead { font-size: 17px; line-height: 1.6; color: var(--ink-2); max-width: 760px; margin: 16px 0 0; }
.z-main { padding-top: 28px; padding-bottom: 60px; display: grid; gap: 40px; }
.z-figs { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 0; border: 1px solid var(--rule); border-radius: var(--radius-lg); background: var(--paper); margin: 0; overflow: hidden; }
.z-figs > div { padding: 16px 18px; border-right: 1px solid var(--rule); border-bottom: 1px solid var(--rule); margin-right: -1px; margin-bottom: -1px; }
.z-figs dt { font-size: 13px; color: var(--ink-3); margin: 0 0 6px; }
.z-figs dd { margin: 0; font-family: var(--serif); font-size: 26px; font-weight: 500; letter-spacing: -0.01em; }
.z-sec h2 { font-family: var(--serif); font-weight: 500; font-size: 28px; letter-spacing: -0.015em; margin: 0 0 6px; }
.z-sec > p { color: var(--ink-2); max-width: 760px; margin: 0 0 14px; line-height: 1.6; }
.z-tbl { width: 100%; border-collapse: collapse; font-size: 14px; background: var(--paper); border: 1px solid var(--rule); border-radius: var(--radius-lg); overflow: hidden; }
.z-tbl th { text-align: left; font-weight: 500; color: var(--ink-3); font-size: 12.5px; padding: 10px 12px; border-bottom: 1px solid var(--rule); background: var(--bg-2); }
.z-tbl td { padding: 10px 12px; border-bottom: 1px solid var(--rule); vertical-align: top; }
.z-tbl tr:last-child td { border-bottom: none; }
.z-tbl td.n, .z-tbl th.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.z-tbl a { color: var(--primary); text-decoration: underline; text-underline-offset: 3px; }
.z-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
.z-links { display: flex; gap: 10px; flex-wrap: wrap; }
.z-links a { display: inline-flex; padding: 10px 16px; border-radius: 8px; border: 1.5px solid var(--ink); font-weight: 600; font-size: 14px; color: var(--ink); }
.z-links a.p { background: var(--primary); border-color: var(--primary); color: #fff; }
.z-faq dt { font-weight: 600; margin: 18px 0 6px; font-size: 16px; }
.z-faq dd { margin: 0; color: var(--ink-2); line-height: 1.6; max-width: 760px; }
.z-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.z-chips a { padding: 7px 12px; border: 1px solid var(--rule-2); border-radius: 999px; font-size: 14px; background: var(--paper); }
.z-chips a:hover { border-color: var(--primary); color: var(--primary); }
.z-note { font-size: 12.5px; color: var(--ink-3); line-height: 1.6; max-width: 900px; }
@media (max-width: 640px) { .z-tbl .hide-s { display: none; } .z-figs dd { font-size: 22px; } }
'''

NAV = {
    'es': [('results.html', 'Subastas'), ('bank.html', 'Inmuebles de bancos'), ('gems.html', 'Chollos'), ('opportunities.html', 'Oportunidades'), ('map.html', 'Mapa'), ('index.html#how', 'Cómo funciona')],
    'en': [('results.html', 'Auctions'), ('bank.html', 'Bank properties'), ('gems.html', 'Gems'), ('opportunities.html', 'Opportunities'), ('map.html', 'Map'), ('index.html#how', 'How it works')],
}
NAVKEY = ['nav.auctions', 'nav.bank', 'nav.gems', 'nav.opps', 'nav.map', 'nav.how']


def page(lang, path, alt_path, title, desc, body, jsonld):
    other = 'en' if lang == 'es' else 'es'
    nav = ''.join(f'<a href="/{h}" data-t="{k}">{e(t)}</a>' for (h, t), k in zip(NAV[lang], NAVKEY))
    areas = '/zonas/' if lang == 'es' else '/en/areas/'
    report = '/informe/' if lang == 'es' else '/en/report/'
    foot_t = ('Zonas', 'Informes mensuales', 'Datos: Portal de Subastas del BOE y webs públicas de Altamira, Solvia/Haya, Servihabitat y Aliseda. Invest List no es una inmobiliaria ni gestiona pujas.') if lang == 'es' else \
             ('Areas', 'Monthly reports', "Data: the BOE auction portal and the public websites of Altamira, Solvia/Haya, Servihabitat and Aliseda. Invest List is not an estate agent and does not handle bids.")
    return f'''<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(title)}</title>
<meta name="description" content="{e(desc)}">
<link rel="canonical" href="{SITE}{path}">
<link rel="alternate" hreflang="{lang}" href="{SITE}{path}">
<link rel="alternate" hreflang="{other}" href="{SITE}{alt_path}">
<link rel="alternate" hreflang="x-default" href="{SITE}{path if lang == 'es' else alt_path}">
<meta property="og:type" content="article"><meta property="og:site_name" content="Invest List">
<meta property="og:title" content="{e(title)}"><meta property="og:description" content="{e(desc)}"><meta property="og:url" content="{SITE}{path}">
<link rel="icon" href="/favicon.ico" sizes="48x48"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<script>try{{localStorage.setItem('invlist.lang','{lang}')}}catch(e){{}}</script>
<script src="/i18n.js"></script>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@100..125,400..800&family=Geist:wght@300;400;500;600;700&family=Geist+Mono:wght@400;500&display=swap">
<link rel="stylesheet" href="https://unpkg.com/@phosphor-icons/web@2.1.1/src/regular/style.css">
<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/auctions.css">
<style>{HEAD_CSS}</style>
<script type="application/ld+json">{json.dumps(jsonld, ensure_ascii=False)}</script>
</head>
<body>
<header class="nav">
  <div class="container nav-inner">
    <a href="/index.html" class="logo"><span class="dot"></span><span class="word"><strong>invest</strong><em>list</em></span></a>
    <nav class="nav-links">{nav}</nav>
    <div class="nav-spacer"></div>
    <a href="/signin.html" class="text-sm text-mut" data-i18n="nav.signin">{'Iniciar sesión' if lang == 'es' else 'Sign in'}</a>
    <a href="/post.html" class="btn primary sm"><i class="ph ph-plus"></i> <span data-t="nav.post">{'Publicar oportunidad' if lang == 'es' else 'Post an opportunity'}</span></a>
    <button class="nav-toggle" id="nav-toggle" aria-label="Menu"><i class="ph ph-list"></i></button>
  </div>
</header>
{body}
<footer class="ac-foot">
  <div class="container">
    <div class="ac-disclaimer" style="margin-top:0;border-top:none;padding-top:0"><p>{e(foot_t[2])}</p>
      <span class="mono"><a href="{areas}">{foot_t[0]}</a> · <a href="{report}">{foot_t[1]}</a> · <a href="/terms.html">{'Términos' if lang == 'es' else 'Terms'}</a> · <a href="/privacy.html">{'Privacidad' if lang == 'es' else 'Privacy'}</a> · <a href="mailto:admin@invlist.com">admin@invlist.com</a></span></div>
  </div>
</footer>
<script src="/config.js"></script>
<script src="/auth.js"></script>
<script src="/auctions.js"></script>
<script>
// The language switch on these pages opens the same page in the other language.
window.addEventListener('i18n:changed', function (ev) {{ if (ev.detail && ev.detail.lang && ev.detail.lang !== '{lang}') location.href = '{alt_path}'; }});
</script>
</body>
</html>
'''


def figs(items):
    return '<dl class="z-figs">' + ''.join(f'<div><dt>{e(k)}</dt><dd>{e(v)}</dd></div>' for k, v in items if v not in (None, '', '—')) + '</dl>'


def table(head, rows, num_cols=(), hide=()):
    th = ''.join(f'<th class="{"n " if i in num_cols else ""}{"hide-s" if i in hide else ""}">{e(h)}</th>' for i, h in enumerate(head))
    tr = ''.join('<tr>' + ''.join(f'<td class="{"n " if i in num_cols else ""}{"hide-s" if i in hide else ""}">{c}</td>' for i, c in enumerate(r)) + '</tr>' for r in rows)
    return f'<div class="z-wrap"><table class="z-tbl"><thead><tr>{th}</tr></thead><tbody>{tr}</tbody></table></div>'


# ── area pages ─────────────────────────────────────────────────────────────
class Area:
    def __init__(self, kind, prov, town=None):
        self.kind, self.prov, self.town = kind, prov, town
        self.auctions, self.bank, self.gems = [], [], []

    def name(self, lang):
        if self.kind == 'prov':
            return f'la provincia de {self.prov}' if lang == 'es' else f'{self.prov} province'
        return self.town

    def label(self, lang):
        return self.prov if self.kind == 'prov' else self.town

    def path(self, lang):
        if self.kind == 'prov':
            return f'/zonas/provincia-{slug(self.prov)}.html' if lang == 'es' else f'/en/areas/{slug(self.prov)}-province.html'
        s = slug(self.town)
        return f'/zonas/{s}.html' if lang == 'es' else f'/en/areas/{s}.html'


def build_areas(auctions, bank, gems):
    provs, towns = {}, {}
    tnames = defaultdict(list)
    for a in auctions:
        provs.setdefault(a['prov'], Area('prov', a['prov'])).auctions.append(a)
        k = (a['prov'], norm(a.get('town')))
        tnames[k].append(a.get('town') or '')
    for b in bank:
        provs.setdefault(b['prov'], Area('prov', b['prov'])).bank.append(b)
        tnames[(b['prov'], norm(b.get('town')))].append(b.get('town') or '')
    for a in auctions:
        towns.setdefault((a['prov'], norm(a.get('town'))), []).append(('a', a))
    for b in bank:
        towns.setdefault((b['prov'], norm(b.get('town'))), []).append(('b', b))
    cities = {}
    used = set()
    for k, items in sorted(towns.items(), key=lambda kv: -len(kv[1])):
        if len(items) < CITY_MIN or not k[1]:
            continue
        name = town_name([n for n in tnames[k] if n])
        s = slug(name)
        if s in used:
            continue
        used.add(s)
        ar = Area('city', k[0], name)
        for t, x in items:
            (ar.auctions if t == 'a' else ar.bank).append(x)
        cities[k] = ar
    for g in gems.get('gems', []):
        if g.get('prov') in provs:
            provs[g['prov']].gems.append(g)
        k = (g.get('prov'), norm(g.get('town')))
        if k in cities:
            cities[k].gems.append(g)
    return provs, cities


T = {
    'es': {
        'title': 'Subastas y pisos de bancos en {n} ({m})', 'h1': 'Subastas y pisos de bancos en {n}',
        'desc': '{a} subastas activas y {b} inmuebles de bancos en {n}. Precio por m², viviendas más baratas sin ocupas ni proindivisos y subastas que cierran pronto. Actualizado el {d}.',
        'lead': 'A {d}, en {n} hay {a} subastas de inmuebles en curso en el Portal de Subastas del BOE ({ah} de ellas viviendas) y {b} inmuebles a la venta por los servicers de los bancos ({bh} viviendas).',
        'lead2': ' La mitad de los pisos de bancos piden menos de {f} por m².',
        'f_auct': 'Subastas en curso', 'f_auct_h': 'Viviendas en subasta', 'f_bank': 'Inmuebles de bancos', 'f_bank_h': 'Viviendas de bancos',
        'f_flat': 'Mediana €/m² pisos de bancos', 'f_house': 'Mediana €/m² casas de bancos', 'f_price': 'Precio mediano vivienda de banco',
        'f_cut': 'Viviendas rebajadas', 'f_occ': 'Ocupadas o sin posesión (Aliseda y Servihabitat)', 'f_gems': 'Chollos hoy', 'f_close': 'Subastas que cierran en 7 días',
        'cheap_h': 'Las viviendas de bancos más baratas, sin trampas', 'cheap_p': 'Ordenadas por precio. Hemos quitado las que el vendedor marca como ocupadas, sin posesión, proindiviso, nuda propiedad o alquiler social. Comprueba siempre la nota simple.',
        'close_h': 'Subastas que cierran pronto', 'close_p': 'Se puja en el Portal de Subastas del BOE con certificado digital o Cl@ve. El depósito suele ser el 5 % del valor de subasta.',
        'gems_h': 'Chollos de hoy en {n}', 'gems_p': 'Viviendas de bancos muy por debajo del precio por m² de las viviendas parecidas en 1,5 km, en zonas al menos tan buenas como el resto del municipio.',
        'towns_h': 'Municipios de {n}', 'towns_p': 'Número de inmuebles y precio mediano por m² de los pisos de bancos en cada municipio.',
        'col_town': 'Municipio', 'col_type': 'Tipo', 'col_m2': 'm²', 'col_price': 'Precio', 'col_ppm2': '€/m²', 'col_val': 'Valor subasta', 'col_end': 'Cierra', 'col_seller': 'Vendedor',
        'col_auct': 'Subastas', 'col_bank': 'Bancos', 'col_med': 'Mediana €/m²', 'col_below': 'Bajo la zona',
        'see_auct': 'Ver todas las subastas', 'see_bank': 'Ver todos los inmuebles de bancos', 'see_map': 'Ver en el mapa', 'see_gems': 'Ver todos los chollos',
        'faq_h': 'Preguntas frecuentes',
        'q1': '¿Cuántas subastas de inmuebles hay en {n}?', 'a1': 'A {d} hay {a} subastas de inmuebles en curso en {n} en el Portal de Subastas del BOE, de las cuales {ah} son viviendas. {c} cierran en los próximos 7 días.',
        'q2': '¿Cuánto cuesta el m² de un piso de banco en {n}?', 'a2': 'La mediana del precio pedido por los bancos para pisos en {n} es de {f} por m², calculada sobre {k} pisos a la venta en Altamira, Solvia, Servihabitat y Aliseda.',
        'q3': '¿Cuántos pisos de bancos están ocupados en {n}?', 'a3': 'Aliseda y Servihabitat marcan en sus fichas las viviendas ocupadas: en {n}, el {o} de las suyas tiene ocupantes, alquiler social o no tiene la posesión. Solvia y Altamira solo lo dicen en la descripción, por eso hay que leerla y pedir la nota simple.',
        'q4': '¿Cómo se compra en una subasta del BOE?', 'a4': 'Necesitas certificado digital o Cl@ve, consignar un depósito (normalmente el 5 % del valor de subasta) y pujar en subastas.boe.es antes de la fecha de cierre. Lee el edicto: indica las cargas, si está ocupada y qué parte del inmueble se subasta.',
        'up': 'Provincia de {p}', 'home': 'Inicio', 'areas': 'Zonas',
        'note': 'Datos del {d}. Subastas: Portal de Subastas de la Agencia Estatal BOE. Inmuebles de bancos: webs públicas de Altamira, Solvia (Haya), Servihabitat y Aliseda; cada ficha enlaza con el anuncio original. Las medianas son orientativas, no una tasación.',
        'idx_title': 'Subastas y pisos de bancos por provincia y municipio', 'idx_h1': 'Subastas y pisos de bancos por zona',
        'idx_p': 'Una página por provincia y por los municipios con más inmuebles, con datos actualizados cada día.', 'idx_prov': 'Provincias', 'idx_city': 'Municipios',
    },
    'en': {
        'title': 'Property auctions and bank-owned homes in {n} ({m})', 'h1': 'Property auctions and bank-owned homes in {n}',
        'desc': '{a} live property auctions and {b} bank-owned properties in {n}. Price per m², the cheapest homes with no occupants or part shares, and auctions closing soon. Updated {d}.',
        'lead': 'As of {d}, {n} has {a} live property auctions on the official BOE auction portal ({ah} of them homes) and {b} properties for sale by the banks\' servicers ({bh} homes).',
        'lead2': ' Half of the bank-owned flats ask less than {f} per m².',
        'f_auct': 'Live auctions', 'f_auct_h': 'Homes at auction', 'f_bank': 'Bank-owned properties', 'f_bank_h': 'Bank-owned homes',
        'f_flat': 'Median €/m², bank flats', 'f_house': 'Median €/m², bank houses', 'f_price': 'Median bank home price',
        'f_cut': 'Homes with a price cut', 'f_occ': 'Occupied or no possession (Aliseda and Servihabitat)', 'f_gems': 'Gems today', 'f_close': 'Auctions closing in 7 days',
        'cheap_h': 'Cheapest bank-owned homes, without traps', 'cheap_p': 'Sorted by price. We removed homes the seller marks as occupied, without possession, part share, bare ownership or social rent. Always check the land registry (nota simple).',
        'close_h': 'Auctions closing soon', 'close_p': 'Bids are placed on the BOE auction portal with a Spanish digital certificate or Cl@ve. The deposit is usually 5% of the auction value.',
        'gems_h': 'Gems today in {n}', 'gems_p': 'Bank-owned homes far below the price per m² of similar homes within 1.5 km, in areas at least as good as the rest of their town.',
        'towns_h': 'Towns in {n}', 'towns_p': 'Number of properties and median asking price per m² of bank-owned flats in each town.',
        'col_town': 'Town', 'col_type': 'Type', 'col_m2': 'm²', 'col_price': 'Price', 'col_ppm2': '€/m²', 'col_val': 'Auction value', 'col_end': 'Closes', 'col_seller': 'Seller',
        'col_auct': 'Auctions', 'col_bank': 'Bank', 'col_med': 'Median €/m²', 'col_below': 'Below area',
        'see_auct': 'See all auctions', 'see_bank': 'See all bank properties', 'see_map': 'See them on the map', 'see_gems': 'See all gems',
        'faq_h': 'Frequently asked questions',
        'q1': 'How many property auctions are there in {n}?', 'a1': 'As of {d} there are {a} live property auctions in {n} on the BOE auction portal, {ah} of them homes. {c} close in the next 7 days.',
        'q2': 'How much does a bank-owned flat cost per m² in {n}?', 'a2': 'The median asking price of bank-owned flats in {n} is {f} per m², across {k} flats for sale from Altamira, Solvia, Servihabitat and Aliseda.',
        'q3': 'How many bank-owned homes are occupied in {n}?', 'a3': "Aliseda and Servihabitat label occupied homes on their listings: in {n}, {o} of theirs have occupants, a social-rent tenant or no possession. Solvia and Altamira only say so in the description, so read it and get the land registry extract.",
        'q4': 'How do you buy at a BOE auction in Spain?', 'a4': 'You need a Spanish digital certificate or Cl@ve, a deposit (usually 5% of the auction value), and you bid on subastas.boe.es before the closing date. Read the edict: it states the charges, whether the home is occupied and what share is being sold.',
        'up': '{p} province', 'home': 'Home', 'areas': 'Areas',
        'note': 'Data as of {d}. Auctions: the BOE (Agencia Estatal Boletín Oficial del Estado) auction portal. Bank properties: the public websites of Altamira, Solvia (Haya), Servihabitat and Aliseda; each listing links to the original. Medians are a guide, not a valuation.',
        'idx_title': 'Property auctions and bank-owned homes in Spain by province and town', 'idx_h1': 'Property auctions and bank homes by area',
        'idx_p': 'One page per province and for the towns with the most properties, updated every day.', 'idx_prov': 'Provinces', 'idx_city': 'Towns',
    },
}


def area_page(ar, lang, cities_in_prov, today):
    t = T[lang]
    S = stats(ar.auctions, ar.bank, ar.gems)
    n = ar.name(lang)
    d = day(today, lang)
    m = f'{MES[today.month - 1]} {today.year}' if lang == 'es' else f'{MON[today.month - 1]} {today.year}'
    path, alt = ar.path(lang), ar.path('en' if lang == 'es' else 'es')
    fm = lambda v: eur(v, lang) if v else None
    title = t['title'].format(n=ar.label(lang) if ar.kind == 'city' else n, m=m)
    if lang == 'es' and ar.kind == 'prov':
        title = t['title'].format(n=f'la provincia de {ar.prov}', m=m)
    desc = t['desc'].format(a=num(S['n_auct'], lang), b=num(S['n_bank'], lang), n=n, d=d)
    lead = t['lead'].format(d=d, n=n, a=num(S['n_auct'], lang), ah=num(S['n_auct_homes'], lang), b=num(S['n_bank'], lang), bh=num(S['n_bank_homes'], lang))
    if S['flat_m2'] and S['n_flat'] >= 5:
        lead += t['lead2'].format(f=fm(S['flat_m2']))
    lead = lead[0].upper() + lead[1:]

    q_prov = f'prov={ar.prov}'
    q_town = f'&q={ar.town}' if ar.kind == 'city' else ''
    from urllib.parse import quote
    links = (f'<div class="z-links"><a class="p" href="/results.html?prov={quote(ar.prov)}{("&q=" + quote(ar.town)) if ar.kind == "city" else ""}">{e(t["see_auct"])}</a>'
             f'<a href="/bank.html?prov={quote(ar.prov)}{("&q=" + quote(ar.town)) if ar.kind == "city" else ""}">{e(t["see_bank"])}</a>'
             f'<a href="/map.html">{e(t["see_map"])}</a></div>')

    figures = figs([
        (t['f_auct'], num(S['n_auct'], lang)), (t['f_auct_h'], num(S['n_auct_homes'], lang)),
        (t['f_bank'], num(S['n_bank'], lang)), (t['f_bank_h'], num(S['n_bank_homes'], lang)),
        (t['f_flat'], fm(S['flat_m2']) if S['n_flat'] >= 5 else None), (t['f_house'], fm(S['house_m2'])),
        (t['f_price'], fm(S['home_price'])), (t['f_cut'], pct(S['cut_share'], lang) if S['n_bank_homes'] else None),
        (t['f_occ'], pct(S['occ_share'], lang) if S['n_lab'] >= 10 else None),
        (t['f_close'], num(S['closing7'], lang)), (t['f_gems'], num(S['n_gems'], lang) if S['n_gems'] else None),
    ])

    secs = []
    if ar.gems:
        rows = [[f'<a href="/property.html?id={quote(g["id"])}">{e(g.get("town"))}</a>', e(g.get('type')), num(g['m2'], lang), eur(g['price'], lang),
                 pct(1 - g['ratio'], lang)] for g in sorted(ar.gems, key=lambda g: -g['score'])[:8]]
        secs.append(f'<section class="z-sec"><h2>{e(t["gems_h"].format(n=ar.label(lang)))}</h2><p>{e(t["gems_p"])}</p>' +
                    table([t['col_town'], t['col_type'], t['col_m2'], t['col_price'], t['col_below']], rows, (2, 3, 4), (1,)) +
                    f'<p style="margin-top:12px"><a class="ac-more" href="/gems.html">{e(t["see_gems"])} →</a></p></section>')
    cheap = clean_cheap(ar.bank)
    if cheap:
        rows = [[f'<a href="/property.html?id={quote(b["id"])}">{e(b.get("town"))}</a>', e(b.get('sub') or KIND[lang]['vivienda']), num(b['m2'], lang), eur(b['price'], lang),
                 num(b['price'] / b['m2'], lang), e(SRC.get(b['src'], b['src']))] for b in cheap]
        secs.append(f'<section class="z-sec"><h2>{e(t["cheap_h"])}</h2><p>{e(t["cheap_p"])}</p>' +
                    table([t['col_town'], t['col_type'], t['col_m2'], t['col_price'], t['col_ppm2'], t['col_seller']], rows, (2, 3, 4), (1, 5)) + '</section>')
    cl = closing(ar.auctions)
    if cl:
        rows = []
        for a in cl:
            href = f'/listing.html?id={quote(a["id"])}' + (f'&lot={a["lot"]}' if (a.get('lots') or 1) > 1 else '')
            rows.append([f'<a href="{href}">{e(a.get("town") or a.get("prov"))}</a>', e(KIND[lang].get(a.get('sub'), a.get('sub'))),
                         num(a['m2'], lang) if a.get('m2') else '—', eur(a.get('val'), lang), e(day(iso_day(a['end']), lang))])
        secs.append(f'<section class="z-sec"><h2>{e(t["close_h"])}</h2><p>{e(t["close_p"])}</p>' +
                    table([t['col_town'], t['col_type'], t['col_m2'], t['col_val'], t['col_end']], rows, (2, 3), (2,)) + '</section>')
    if ar.kind == 'prov':
        by = defaultdict(lambda: {'a': 0, 'b': 0, 'm2': [], 'names': []})
        for a in ar.auctions:
            k = norm(a.get('town')); by[k]['a'] += 1; by[k]['names'].append(a.get('town') or '')
        for b in ar.bank:
            k = norm(b.get('town')); by[k]['b'] += 1; by[k]['names'].append(b.get('town') or '')
            if b['_ppm2'] and b['_group'] == 'flat': by[k]['m2'].append(b['_ppm2'])
        top = sorted(((k, v) for k, v in by.items() if k), key=lambda kv: -(kv[1]['a'] + kv[1]['b']))[:25]
        rows = []
        for k, v in top:
            name = town_name([x for x in v['names'] if x])
            c = cities_in_prov.get(k)
            cell = f'<a href="{c.path(lang)}">{e(name)}</a>' if c else e(name)
            mm = med(v['m2']) if len(v['m2']) >= 3 else None
            rows.append([cell, num(v['a'], lang), num(v['b'], lang), num(mm, lang) if mm else '—'])
        if rows:
            secs.append(f'<section class="z-sec"><h2>{e(t["towns_h"].format(n=ar.label(lang)))}</h2><p>{e(t["towns_p"])}</p>' +
                        table([t['col_town'], t['col_auct'], t['col_bank'], t['col_med']], rows, (1, 2, 3)) + '</section>')

    faq = [(t['q1'].format(n=n), t['a1'].format(d=d, a=num(S['n_auct'], lang), n=n, ah=num(S['n_auct_homes'], lang), c=num(S['closing7'], lang)))]
    if S['flat_m2'] and S['n_flat'] >= 5:
        faq.append((t['q2'].format(n=n), t['a2'].format(n=n, f=fm(S['flat_m2']), k=num(S['n_flat'], lang))))
    if S['n_lab'] >= 10:
        faq.append((t['q3'].format(n=n), t['a3'].format(n=n, o=pct(S['occ_share'], lang))))
    faq.append((t['q4'], t['a4']))
    faq_html = '<section class="z-sec"><h2>' + e(t['faq_h']) + '</h2><dl class="z-faq">' + ''.join(f'<dt>{e(q[0].upper() + q[1:])}</dt><dd>{e(a)}</dd>' for q, a in faq) + '</dl></section>'

    areas_idx = '/zonas/' if lang == 'es' else '/en/areas/'
    crumbs = [f'<a href="/index.html">{e(t["home"])}</a>', f'<a href="{areas_idx}">{e(t["areas"])}</a>']
    if ar.kind == 'city':
        crumbs.append(f'<a href="{Area("prov", ar.prov).path(lang)}">{e(t["up"].format(p=ar.prov))}</a>')
    h1 = t['h1'].format(n=n)
    body = (f'<section class="z-head"><div class="container"><nav class="z-crumbs" aria-label="breadcrumb">{" / ".join(crumbs)}</nav>'
            f'<h1>{e(h1)}</h1><p class="z-lead">{e(lead)}</p></div></section>'
            f'<main class="container z-main">{figures}{links}{"".join(secs)}{faq_html}'
            f'<p class="z-note">{e(t["note"].format(d=d))}</p></main>')
    jsonld = {'@context': 'https://schema.org', '@graph': [
        {'@type': 'WebPage', 'name': title, 'description': desc, 'url': SITE + path, 'inLanguage': lang, 'dateModified': today.date().isoformat(),
         'isPartOf': {'@type': 'WebSite', 'name': 'Invest List', 'url': SITE + '/'}},
        {'@type': 'BreadcrumbList', 'itemListElement': [
            {'@type': 'ListItem', 'position': i + 1, 'name': nm, 'item': SITE + u} for i, (nm, u) in enumerate(
                [(t['home'], '/'), (t['areas'], areas_idx)] + ([(t['up'].format(p=ar.prov), Area('prov', ar.prov).path(lang))] if ar.kind == 'city' else []) + [(h1, path)])]},
        {'@type': 'FAQPage', 'mainEntity': [{'@type': 'Question', 'name': q[0].upper() + q[1:], 'acceptedAnswer': {'@type': 'Answer', 'text': a}} for q, a in faq]},
    ]}
    return path, alt, page(lang, path, alt, title, desc, body, jsonld)


def index_page(lang, provs, cities, today):
    t = T[lang]
    path = '/zonas/' if lang == 'es' else '/en/areas/'
    alt = '/en/areas/' if lang == 'es' else '/zonas/'
    pv = sorted(provs.values(), key=lambda a: norm(a.prov))
    ct = sorted(cities.values(), key=lambda a: norm(a.town))
    chip = lambda a: f'<a href="{a.path(lang)}">{e(a.label(lang))} <span class="text-mut">({num(len(a.auctions) + len(a.bank), lang)})</span></a>'
    body = (f'<section class="z-head"><div class="container"><h1>{e(t["idx_h1"])}</h1><p class="z-lead">{e(t["idx_p"])}</p></div></section>'
            f'<main class="container z-main"><section class="z-sec"><h2>{e(t["idx_prov"])}</h2><div class="z-chips">{"".join(chip(a) for a in pv)}</div></section>'
            f'<section class="z-sec"><h2>{e(t["idx_city"])}</h2><div class="z-chips">{"".join(chip(a) for a in ct)}</div></section>'
            f'<p class="z-note">{e(t["note"].format(d=day(today, lang)))}</p></main>')
    jsonld = {'@context': 'https://schema.org', '@type': 'CollectionPage', 'name': t['idx_title'], 'url': SITE + path, 'inLanguage': lang}
    return path, alt, page(lang, path, alt, t['idx_title'], t['idx_p'], body, jsonld)


# ── monthly report ─────────────────────────────────────────────────────────
R = {
    'es': {'title': 'Informe: subastas y pisos de bancos en España, {m}', 'desc': 'Datos propios de Invest List de {m}: {b} inmuebles de bancos, {a} subastas, precio por m² por provincia, rebajas y cuántas viviendas están ocupadas.',
           'h1': 'Subastas y pisos de bancos en España: {m}', 'lead': 'Datos de Invest List a {d}, a partir de {a} subastas de inmuebles en curso en el Portal de Subastas del BOE y {b} inmuebles a la venta por los servicers de los bancos. Puedes citar estas cifras enlazando a esta página.',
           'k1': 'En las webs de los cuatro grandes servicers (Altamira, Solvia, Servihabitat y Aliseda) hay {b} inmuebles a la venta; {bh} son viviendas.',
           'k2': 'Aliseda y Servihabitat, que lo indican en sus fichas, marcan el {o} de sus viviendas como ocupadas, sin posesión o con alquiler social; entre su 25 % más barato por m², la cifra {dir} al {oq}.',
           'up': 'sube', 'down': 'baja',
           'k2b': 'Solvia solo lo dice en la descripción: de {n} descripciones de sus viviendas más baratas que hemos leído, el {t} esconde una trampa (ocupada, solo para inversores, proindiviso o ruina).',
           'k3': 'El {c} de las viviendas de bancos tiene una rebaja sobre su primer precio; la rebaja mediana es del {cm}.',
           'k4': 'La mediana del precio pedido por los pisos de bancos es de {f} por m².',
           'k5': 'En el Portal de Subastas del BOE hay {a} subastas de inmuebles en curso; {ah} son viviendas y {c7} cierran en los próximos 7 días.',
           'k6': 'Nuestro buscador de chollos encuentra hoy {g} viviendas de bancos entre un 30 % y un 65 % por debajo del precio por m² de las viviendas parecidas en 1,5 km, sin señales de ocupación ni proindiviso.',
           'sel_h': 'Viviendas de bancos por vendedor', 'prov_h': 'Precio por m² de los pisos de bancos, por provincia', 'auc_h': 'Subastas de inmuebles por tipo', 'aucp_h': 'Provincias con más subastas',
           'col_seller': 'Vendedor', 'col_all': 'Inmuebles', 'col_homes': 'Viviendas', 'col_occ': 'Ocupadas o sin posesión', 'col_cut': 'Con rebaja',
           'col_prov': 'Provincia', 'col_med': 'Mediana €/m²', 'col_n': 'Pisos', 'col_type': 'Tipo', 'col_auct': 'Subastas',
           'method_h': 'Cómo se calcula', 'method': 'Contamos los anuncios publicados en las webs públicas de Altamira, Solvia (Haya), Servihabitat y Aliseda, y las subastas en curso del Portal de Subastas del BOE, el día indicado. «Ocupada o sin posesión» sale de las etiquetas que ponen Aliseda y Servihabitat; Solvia y Altamira no usan esas etiquetas (por eso aparecen con «—») y muchas viviendas lo indican solo en la descripción, así que la cifra real es mayor. Las medianas de €/m² usan solo pisos de entre 25 y 600 m² y provincias con al menos 15 pisos.',
           'idx_title': 'Informes mensuales de subastas y pisos de bancos en España', 'idx_h1': 'Informes mensuales', 'idx_p': 'Cada mes publicamos nuestras cifras de subastas e inmuebles de bancos en España.', 'home': 'Inicio', 'reports': 'Informes'},
    'en': {'title': 'Report: property auctions and bank-owned homes in Spain, {m}', 'desc': "Invest List's own figures for {m}: {b} bank-owned properties, {a} auctions, price per m² by province, price cuts and how many homes are occupied.",
           'h1': 'Property auctions and bank-owned homes in Spain: {m}', 'lead': 'Invest List figures as of {d}, from {a} live property auctions on the BOE auction portal and {b} properties for sale by the banks\' servicers. You may quote these figures with a link to this page.',
           'k1': 'The websites of the four big servicers (Altamira, Solvia, Servihabitat and Aliseda) list {b} properties for sale; {bh} are homes.',
           'k2': 'Aliseda and Servihabitat, which show it on their listings, label {o} of their homes as occupied, without possession or with a social-rent tenant; among their cheapest 25% per m², that {dir} to {oq}.',
           'up': 'rises', 'down': 'falls',
           'k2b': 'Solvia only says so in the description: of {n} descriptions of its cheapest homes that we read, {t} hide a trap (occupied, investors only, part share or ruin).',
           'k3': '{c} of bank-owned homes have been cut from their first price; the median cut is {cm}.',
           'k4': 'The median asking price of bank-owned flats is {f} per m².',
           'k5': 'The BOE auction portal has {a} live property auctions; {ah} are homes and {c7} close in the next 7 days.',
           'k6': 'Our gem finder currently finds {g} bank-owned homes priced 30–65% below similar homes within 1.5 km, with no sign of occupants or part shares.',
           'sel_h': 'Bank-owned homes by seller', 'prov_h': 'Price per m² of bank-owned flats by province', 'auc_h': 'Property auctions by type', 'aucp_h': 'Provinces with the most auctions',
           'col_seller': 'Seller', 'col_all': 'Properties', 'col_homes': 'Homes', 'col_occ': 'Occupied or no possession', 'col_cut': 'Price cut',
           'col_prov': 'Province', 'col_med': 'Median €/m²', 'col_n': 'Flats', 'col_type': 'Type', 'col_auct': 'Auctions',
           'method_h': 'Method', 'method': 'We count the listings published on the public websites of Altamira, Solvia (Haya), Servihabitat and Aliseda, and the live auctions on the BOE auction portal, on the date shown. "Occupied or no possession" comes from the labels Aliseda and Servihabitat add; Solvia and Altamira do not use those labels (hence "—"), and many homes only mention it in the description, so the real figure is higher. €/m² medians use flats of 25–600 m² only, in provinces with at least 15 flats.',
           'idx_title': 'Monthly reports on property auctions and bank-owned homes in Spain', 'idx_h1': 'Monthly reports', 'idx_p': 'Every month we publish our figures on property auctions and bank-owned homes in Spain.', 'home': 'Home', 'reports': 'Reports'},
}


def report(lang, auctions, bank, gems, today):
    r = R[lang]
    ym = f'{today.year}-{today.month:02d}'
    m = f'{MES[today.month - 1]} de {today.year}' if lang == 'es' else f'{MON[today.month - 1]} {today.year}'
    path = f'/informe/{ym}.html' if lang == 'es' else f'/en/report/{ym}.html'
    alt = f'/en/report/{ym}.html' if lang == 'es' else f'/informe/{ym}.html'
    S = stats(auctions, bank, gems.get('gems', []))
    homes = [b for b in bank if b.get('kind') == 'vivienda']
    priced = sorted([b for b in homes if b['_ppm2'] and b['src'] in LABELS_OCC], key=lambda b: b['_ppm2'])
    q = priced[:max(1, len(priced) // 4)]
    oq = sum(1 for b in q if b['_occ']) / len(q) if q else 0
    checks = load(os.path.join(DATA, 'gemcheck.json'), {}) or {}
    sol = [c for k, c in checks.items() if k.startswith('sol-') and c.get('ok')]
    P = lambda x: pct(x, lang)
    keys = [r['k1'].format(b=num(S['n_bank'], lang), bh=num(S['n_bank_homes'], lang)),
            r['k2'].format(o=P(S['occ_share']), oq=P(oq), dir=r['up'] if oq >= S['occ_share'] else r['down']),
            r['k3'].format(c=P(S['cut_share']), cm=P(S['cut_med'] or 0)),
            r['k4'].format(f=eur(S['flat_m2'], lang)),
            r['k5'].format(a=num(S['n_auct'], lang), ah=num(S['n_auct_homes'], lang), c7=num(S['closing7'], lang)),
            r['k6'].format(g=num(len(gems.get('gems', [])), lang))]
    if len(sol) >= 30:
        keys.insert(2, r['k2b'].format(n=num(len(sol), lang), t=P(sum(1 for c in sol if c.get('traps')) / len(sol))))
    keys = [k[0].upper() + k[1:] for k in keys]
    sel = []
    for s in ['solvia', 'aliseda', 'servihabitat', 'altamira']:
        b = [x for x in bank if x['src'] == s]
        h = [x for x in b if x.get('kind') == 'vivienda']
        if not b:
            continue
        sel.append([e(SRC[s]), num(len(b), lang), num(len(h), lang), P(sum(1 for x in h if x['_occ']) / len(h)) if h and s in LABELS_OCC else '—',
                    P(sum(1 for x in h if (x.get('cut') or 0) > 0.005) / len(h)) if h else '—'])
    byp = defaultdict(list)
    for b in homes:
        if b['_ppm2'] and b['_group'] == 'flat':
            byp[b['prov']].append(b['_ppm2'])
    prov_rows = sorted(((p, statistics.median(v), len(v)) for p, v in byp.items() if len(v) >= 15), key=lambda x: -x[1])
    prow = [[f'<a href="{Area("prov", p).path(lang)}">{e(p)}</a>', num(v, lang), num(n_, lang)] for p, v, n_ in prov_rows]
    kinds = Counter(a.get('sub') for a in auctions)
    krows = [[e(KIND[lang].get(k, k)), num(v, lang)] for k, v in kinds.most_common()]
    aprov = Counter(a['prov'] for a in auctions).most_common(12)
    arows = [[f'<a href="{Area("prov", p).path(lang)}">{e(p)}</a>', num(v, lang)] for p, v in aprov]
    idx = '/informe/' if lang == 'es' else '/en/report/'
    title = r['title'].format(m=m)
    desc = r['desc'].format(m=m, b=num(S['n_bank'], lang), a=num(S['n_auct'], lang))
    body = (f'<section class="z-head"><div class="container"><nav class="z-crumbs"><a href="/index.html">{e(r["home"])}</a> / <a href="{idx}">{e(r["reports"])}</a></nav>'
            f'<h1>{e(r["h1"].format(m=m))}</h1><p class="z-lead">{e(r["lead"].format(d=day(today, lang), a=num(S["n_auct"], lang), b=num(S["n_bank"], lang)))}</p></div></section>'
            f'<main class="container z-main"><section class="z-sec"><ul style="display:grid;gap:10px;padding-left:20px;margin:0;font-size:16px;line-height:1.55;max-width:820px">{"".join(f"<li>{e(k)}</li>" for k in keys)}</ul></section>'
            f'<section class="z-sec"><h2>{e(r["sel_h"])}</h2>' + table([r['col_seller'], r['col_all'], r['col_homes'], r['col_occ'], r['col_cut']], sel, (1, 2, 3, 4), (4,)) + '</section>'
            f'<section class="z-sec"><h2>{e(r["prov_h"])}</h2>' + table([r['col_prov'], r['col_med'], r['col_n']], prow, (1, 2)) + '</section>'
            f'<section class="z-sec"><h2>{e(r["auc_h"])}</h2>' + table([r['col_type'], r['col_auct']], krows, (1,)) + '</section>'
            f'<section class="z-sec"><h2>{e(r["aucp_h"])}</h2>' + table([r['col_prov'], r['col_auct']], arows, (1,)) + '</section>'
            f'<section class="z-sec"><h2>{e(r["method_h"])}</h2><p>{e(r["method"])}</p></section></main>')
    jsonld = {'@context': 'https://schema.org', '@graph': [
        {'@type': 'Article', 'headline': title, 'description': desc, 'url': SITE + path, 'inLanguage': lang, 'dateModified': today.date().isoformat(),
         'author': {'@type': 'Organization', 'name': 'Invest List', 'url': SITE + '/'}, 'publisher': {'@type': 'Organization', 'name': 'Invest List', 'url': SITE + '/'}},
        {'@type': 'Dataset', 'name': title, 'description': desc, 'url': SITE + path, 'creator': {'@type': 'Organization', 'name': 'Invest List'},
         'temporalCoverage': ym, 'spatialCoverage': 'Spain', 'isAccessibleForFree': True}]}
    return path, alt, page(lang, path, alt, title, desc, body, jsonld)


def report_index(lang, months):
    r = R[lang]
    path = '/informe/' if lang == 'es' else '/en/report/'
    alt = '/en/report/' if lang == 'es' else '/informe/'
    items = ''.join(f'<a href="{path}{ym}.html">{e((MES if lang == "es" else MON)[int(ym[5:]) - 1].capitalize() + " " + ym[:4])}</a>' for ym in sorted(months, reverse=True))
    body = (f'<section class="z-head"><div class="container"><h1>{e(r["idx_h1"])}</h1><p class="z-lead">{e(r["idx_p"])}</p></div></section>'
            f'<main class="container z-main"><div class="z-chips">{items}</div></main>')
    return path, alt, page(lang, path, alt, r['idx_title'], r['idx_p'], body, {'@context': 'https://schema.org', '@type': 'CollectionPage', 'name': r['idx_title'], 'url': SITE + path})


# ── write ──────────────────────────────────────────────────────────────────
def write(path, content, written):
    fs = os.path.join(OUT, path.lstrip('/'))
    if fs.endswith('/'):
        fs += 'index.html'
    os.makedirs(os.path.dirname(fs), exist_ok=True)
    old = None
    if os.path.exists(fs):
        with open(fs, encoding='utf-8') as f:
            old = f.read()
    # the date line changes daily; only count a page as changed when its numbers changed
    strip = lambda s: re.sub(r'\d{1,2} (de )?[A-Za-záéíóú]+ (de )?\d{4}|"dateModified": "[^"]+"|\d{4}-\d{2}-\d{2}', '', s or '')
    changed = strip(old) != strip(content)
    if changed or old is None:
        with open(fs, 'w', encoding='utf-8') as f:
            f.write(content)
    written.append((path, changed))


def main():
    auctions, bank, gems, meta = load_all()
    today = NOW
    provs, cities = build_areas(auctions, bank, gems)
    written = []
    for lang in ('es', 'en'):
        for ar in provs.values():
            in_prov = {norm(c.town): c for k, c in cities.items() if k[0] == ar.prov}
            p, _, html_ = area_page(ar, lang, in_prov, today)
            write(p, html_, written)
        for ar in cities.values():
            p, _, html_ = area_page(ar, lang, {}, today)
            write(p, html_, written)
        p, _, html_ = index_page(lang, provs, cities, today)
        write(p, html_, written)
        p, _, html_ = report(lang, auctions, bank, gems, today)
        write(p, html_, written)
    months = sorted({f[:7] for f in os.listdir(os.path.join(OUT, 'informe')) if re.match(r'\d{4}-\d{2}\.html$', f)})
    for lang in ('es', 'en'):
        p, _, html_ = report_index(lang, months)
        write(p, html_, written)

    urls = ''.join(f'  <url><loc>{SITE}{p}</loc><lastmod>{today.date().isoformat()}</lastmod></url>\n' for p, _ in written)
    with open(os.path.join(OUT, 'sitemap-areas.xml'), 'w', encoding='utf-8') as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls + '</urlset>\n')
    changed = [SITE + p for p, c in written if c]
    with open(os.path.join(OUT, 'changed.json'), 'w', encoding='utf-8') as f:
        json.dump({'at': today.isoformat(timespec='seconds'), 'urls': changed}, f)
    print(f'{len(provs)} provinces · {len(cities)} towns · {len(written)} pages · {len(changed)} changed')


if __name__ == '__main__':
    main()
