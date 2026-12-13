# InvList data

Public listing data used by [invlist.com](https://invlist.com), published with GitHub Pages at
`https://mofeednahleh.github.io/invlist-data/`.

- `data/auctions.json`, `data/a/*.json` — property auctions from the official BOE auction portal (Agencia Estatal BOE)
- `data/bank.json`, `data/bank-home.json`, `data/b/*.json` — bank-owned properties offered on the sellers' public websites (Altamira, Solvia/Haya), each linking to the original listing
- `scripts/` — the collectors and processors; `.github/workflows/refresh.yml` runs them (auctions daily, bank properties Mondays and Thursdays)

All information is public and shown for reference; the official portals and the sellers' websites always prevail.
