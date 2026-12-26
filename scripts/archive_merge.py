#!/usr/bin/env python3
"""Merge archive lines left in the public repository (before the move to the private one) into the
private archive, so nothing collected in between is lost.

    python3 scripts/archive_merge.py <from_dir> <into_dir>

For each file (bank.jsonl, auctions.jsonl): a key missing from the private copy is added; when both have it,
the line seen most recently wins, and a result or price history is never dropped."""
import json, os, sys

src, dst = sys.argv[1], sys.argv[2]


def read(p):
    out = {}
    if os.path.exists(p):
        for line in open(p, encoding='utf-8'):
            if line.strip():
                r = json.loads(line); out[r['key']] = r
    return out


for name in ('bank.jsonl', 'auctions.jsonl'):
    a, b = read(os.path.join(src, name)), read(os.path.join(dst, name))
    added = 0
    for k, r in a.items():
        o = b.get(k)
        if o is None:
            b[k] = r; added += 1; continue
        new = r if r.get('last', '') > o.get('last', '') else o
        old = o if new is r else r
        if not new.get('result') and old.get('result'):
            new['result'] = old['result']
        if len(old.get('prices') or []) > len(new.get('prices') or []):
            new['prices'] = old['prices']
        b[k] = new
    with open(os.path.join(dst, name), 'w', encoding='utf-8') as f:
        for k in sorted(b):
            f.write(json.dumps(b[k], ensure_ascii=False, separators=(',', ':')) + '\n')
    print(f'{name}: {added} lines added from the public copy, {len(b)} in total')

# Runs inside the refresh and backfill workflows when ARCHIVE_TOKEN is set.

