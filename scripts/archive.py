#!/usr/bin/env python3
"""
Long-term archive: every bank property and every auction lot we have ever seen, never deleted.

    python3 scripts/archive.py          (daily, after the lists and gems are built)

archive/bank.jsonl      one line per bank listing (all kinds: homes, land, shops...):
    details (kind, town, province, address, postcode, m2, rooms, location, seller's link),
    first/last day seen, every price it has had [[day, price], ...] (no cap), occupied/special flags,
    and "gone": the first day it was no longer listed (taken off: sold or withdrawn). The last price
    before "gone" is the best public trace of what it sold for - bank prices barely move in a deal.
archive/auctions.jsonl  one line per auction lot (BOE portal, state auctions, Defence):
    details (type, town, province, address, cadastral ref, m2, value, appraisal, minimum bid, deposit,
    charges, occupancy, share), every status it went through with the day, and "result" once the
    auction ends (filled in by fetch-results.mjs: highest bid per lot, or no bids / suspended / cancelled).

One JSON object per line, sorted by id, so the daily git change is only the lines that changed.
"""
import json, os, re, sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA, ARCH = os.path.join(ROOT, 'data'), os.path.join(ROOT, 'archive')
TODAY = datetime.now(timezone.utc).strftime('%Y-%m-%d')


def load(p, default=None):
    try:
        with open(p, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def read_jsonl(p):
    out = {}
    if os.path.exists(p):
        with open(p, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if line:
                    r = json.loads(line)
                    out[r['key']] = r
    return out


def write_jsonl(p, recs):
    tmp = p + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        for k in sorted(recs):
            f.write(json.dumps(recs[k], ensure_ascii=False, separators=(',', ':')) + '\n')
    os.replace(tmp, p)


def pick(d, keys):
    return {k: d[k] for k in keys if d.get(k) not in (None, '', [], {})}


BANK_KEYS = ('src', 'kind', 'sub', 'title', 'town', 'prov', 'addr', 'cp', 'm2', 'hab', 'banos', 'ref', 'url', 'rc')


def bank(arch):
    idx = load(os.path.join(DATA, 'bank.json'), {'items': []})
    hist = (load(os.path.join(DATA, 'history.json'), {}) or {}).get('items', {})
    # Bank lists are fetched twice a week. Each seller's own fetch day is the day we saw it;
    # a seller whose fetch failed (no listings) never makes its properties look "gone".
    srcs = (idx.get('meta') or {}).get('sources') or {}
    day_of = {src: (m.get('fetchedAt') or TODAY)[:10] for src, m in srcs.items()}
    live_src = {src for src, m in srcs.items() if (m.get('count') or 0) > 0}
    seen = set()
    for it in idx['items']:
        key = it['id']
        seen.add(key)
        day = day_of.get(it['src'], TODAY)
        d = load(os.path.join(DATA, 'b', f'{key}.json'), {}) or {}
        d = {**it, **d}
        r = arch.get(key)
        if r is None:
            h = hist.get(key) or {}
            first = h.get('first') or day
            prices = []
            if h.get('changes'):
                prices.append([first, h['changes'][0][1]])
                prices += [[c[0], c[2]] for c in h['changes']]
            r = {'key': key, 'first': first, 'prices': prices}
        r.update(pick(d, BANK_KEYS))
        if d.get('lat') and d.get('lng'):
            r['loc'] = [d['lat'], d['lng'], 'exact']
        elif d.get('sl'):
            r['loc'] = [d['sl'][0], d['sl'][1], 'street']
        if d.get('occ') or d.get('special'):
            r['occ'] = True
        if it.get('price') and (not r['prices'] or r['prices'][-1][1] != it['price']):
            r['prices'].append([day, it['price']])
        if r.get('gone'):                       # listed again
            r.setdefault('relisted', []).append([r.pop('gone'), day])
        r['last'] = max(r.get('last', ''), day)
        arch[key] = r
    gone = 0
    for key, r in arch.items():
        src = r.get('src')
        if key not in seen and not r.get('gone') and src in live_src and r.get('last', '') < day_of.get(src, TODAY):
            r['gone'] = day_of[src]             # first fetch it was missing from
            gone += 1
    return len(seen), gone


AUC_KEYS = ('src', 'tipo', 'auth', 'sub', 'town', 'prov', 'addr', 'cp', 'rc', 'm2', 'm2c', 'val', 'tas', 'min', 'dep',
            'step', 'claim', 'cargas', 'pos', 'share', 'rights', 'visit', 'hab', 'start', 'end', 'lots', 'boe', 'title')


def auctions(arch):
    lst = load(os.path.join(DATA, 'auctions.json'), {'items': []})
    seen = set()
    for it in lst['items']:
        key = f"{it['id']}-{it.get('lot') or 1}"
        seen.add(key)
        d = load(os.path.join(DATA, 'a', f'{key}.json'), {}) or {}
        d = {**d, **{k: v for k, v in it.items() if v is not None}}
        r = arch.get(key) or {'key': key, 'id': it['id'], 'lot': it.get('lot') or 1, 'first': TODAY, 'states': []}
        r.update(pick(d, AUC_KEYS))
        if d.get('desc'):
            r['desc'] = d['desc'][:700]
        if d.get('lat') and d.get('lng'):
            r['loc'] = [d['lat'], d['lng'], 'exact']
        elif d.get('sl'):
            r['loc'] = [d['sl'][0], d['sl'][1], 'street']
        if not r['states'] or r['states'][-1][1] != it.get('st'):
            r['states'].append([TODAY, it.get('st')])
        r['last'] = TODAY
        r.pop('off', None)
        arch[key] = r
    # State auctions (BOE V-B notices: Hacienda, Seguridad Social, Defensa...) and INVIED
    for name, src in (('state-auctions.json', None), ('invied.json', 'invied')):
        s = load(os.path.join(DATA, name), {'items': []}) or {'items': []}
        for it in s.get('items', []):
            key = f"{it['id']}" if re.search(r'-\d+$', str(it['id'])) else f"{it['id']}-{it.get('lot') or 1}"
            seen.add(key)
            r = arch.get(key) or {'key': key, 'id': it['id'], 'lot': it.get('lot') or 1, 'first': TODAY, 'states': []}
            r.update(pick(it, AUC_KEYS + ('body', 'bodyName', 'mode', 'rounds', 'url', 'html', 'pdf')))
            r['src'] = src or it.get('src') or 'state'
            if it.get('desc'):
                r['desc'] = it['desc'][:700]
            if not r['states'] or r['states'][-1][1] != it.get('st'):
                r['states'].append([TODAY, it.get('st')])
            r['last'] = TODAY
            arch[key] = r
    off = 0
    for key, r in arch.items():
        if key not in seen and not r.get('off') and not r.get('bf') and r.get('last', '') < TODAY:
            r['off'] = TODAY          # no longer on the live lists: ended, suspended or cancelled
            off += 1
    return len(seen), off


def seed(b, a):
    """One-off: rebuild the archive from the daily snapshots already in git, oldest first,
    so listings and auctions that disappeared before the archive existed are kept too."""
    import subprocess
    def snaps(path):
        out = subprocess.run(['git', 'log', '--reverse', '--format=%H %cs', '--', path], cwd=ROOT,
                             capture_output=True, text=True).stdout.split('\n')
        last = {}
        for line in out:
            if line.strip():
                h, day = line.split()
                last[day] = h                    # keep the last commit of each day
        return sorted(last.items())
    for day, h in snaps('data/bank.json'):
        try:
            idx = json.loads(subprocess.run(['git', 'show', f'{h}:data/bank.json'], cwd=ROOT, capture_output=True, text=True).stdout)
        except Exception:
            continue
        srcs = (idx.get('meta') or {}).get('sources') or {}
        day_of = {src: (m.get('fetchedAt') or day)[:10] for src, m in srcs.items()}
        live_src = {src for src, m in srcs.items() if (m.get('count') or 0) > 0}
        seen = set()
        for it in idx.get('items', []):
            key = it['id']; seen.add(key); dd = day_of.get(it['src'], day)
            r = b.get(key) or {'key': key, 'first': dd, 'prices': []}
            r.update(pick(it, BANK_KEYS))
            if it.get('lat') and it.get('lng'):
                r['loc'] = [it['lat'], it['lng'], 'exact']
            if it.get('occ'):
                r['occ'] = True
            if it.get('price') and (not r['prices'] or r['prices'][-1][1] != it['price']):
                r['prices'].append([dd, it['price']])
            if r.get('gone'):
                r.setdefault('relisted', []).append([r.pop('gone'), dd])
            r['last'] = max(r.get('last', ''), dd)
            b[key] = r
        for key, r in b.items():
            src = r.get('src')
            if key not in seen and not r.get('gone') and src in live_src and r.get('last', '') < day_of.get(src, day):
                r['gone'] = day_of[src]
    for day, h in snaps('data/auctions.json'):
        try:
            lst = json.loads(subprocess.run(['git', 'show', f'{h}:data/auctions.json'], cwd=ROOT, capture_output=True, text=True).stdout)
        except Exception:
            continue
        seen = set()
        for it in lst.get('items', []):
            key = f"{it['id']}-{it.get('lot') or 1}"; seen.add(key)
            r = a.get(key) or {'key': key, 'id': it['id'], 'lot': it.get('lot') or 1, 'first': day, 'states': []}
            r.update(pick(it, AUC_KEYS))
            if it.get('lat') and it.get('lng'):
                r['loc'] = [it['lat'], it['lng'], 'exact']
            if not r['states'] or r['states'][-1][1] != it.get('st'):
                r['states'].append([day, it.get('st')])
            r['last'] = day
            r.pop('off', None)
            a[key] = r
        for key, r in a.items():
            if key not in seen and not r.get('off') and r.get('last', '') < day and not key.startswith(('BOE-', 'INVIED')):
                r['off'] = day


def main():
    os.makedirs(ARCH, exist_ok=True)
    pb, pa = os.path.join(ARCH, 'bank.jsonl'), os.path.join(ARCH, 'auctions.jsonl')
    b, a = read_jsonl(pb), read_jsonl(pa)
    if '--seed' in sys.argv:
        seed(b, a)
        print(f'seeded from git: bank {len(b)} · auctions {len(a)}')
    nb, gone = bank(b)
    na, off = auctions(a)
    write_jsonl(pb, b)
    write_jsonl(pa, a)
    print(f'archive: bank {len(b)} listings ({nb} live, {gone} gone today) · auctions {len(a)} lots ({na} live, {off} ended today)')


if __name__ == '__main__':
    main()
