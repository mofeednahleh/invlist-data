#!/usr/bin/env python3
"""Tell Bing, Yandex, Seznam and others (IndexNow) which invlist.com pages changed today, so they re-read them soon.

The key below is public by design: IndexNow checks that https://invlist.com/<key>.txt contains it,
which proves the pings come from the site's owner. Runs after build_pages.py in the daily refresh.
"""
import json, os, re, urllib.request

KEY = '35054fb1e90cddc69cefe12b2d95f88a'
HOST = 'invlist.com'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGES = os.path.join(ROOT, 'pages')
MARK = os.path.join(PAGES, 'indexnow-sent.json')
UA = 'InvListBot/1.0 (+https://invlist.com; admin@invlist.com)'


def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read().decode('utf-8', 'replace')


def main():
    try:
        live = get(f'https://{HOST}/{KEY}.txt').strip() == KEY
    except Exception:
        live = False
    if not live:
        print('IndexNow key file is not on invlist.com yet; nothing sent')
        return
    sent = os.path.exists(MARK)
    if sent:
        urls = json.load(open(os.path.join(PAGES, 'changed.json')))['urls']
    else:
        # first time: every page in both sitemaps
        urls = re.findall(r'<loc>([^<]+)</loc>', open(os.path.join(PAGES, 'sitemap-areas.xml')).read())
        try:
            urls += re.findall(r'<loc>([^<]+)</loc>', get(f'https://{HOST}/sitemap.xml'))
        except Exception:
            pass
    urls = [u for u in dict.fromkeys(urls) if u.startswith(f'https://{HOST}/')][:10000]
    if not urls:
        print('IndexNow: no changed pages today')
        return
    body = json.dumps({'host': HOST, 'key': KEY, 'keyLocation': f'https://{HOST}/{KEY}.txt', 'urlList': urls}).encode()
    req = urllib.request.Request('https://api.indexnow.org/indexnow', data=body, method='POST',
                                 headers={'Content-Type': 'application/json; charset=utf-8', 'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        print(f'IndexNow: sent {len(urls)} pages, answer {r.status}')
    with open(MARK, 'w') as f:
        json.dump({'first': True}, f)


if __name__ == '__main__':
    main()
