# Frescopa SC app

A small app that reads the same Structured Content as the Frescopa website
([scdemos/demo-sc](https://github.com/scdemos/demo-sc)). No build step, no dependencies.

```sh
npm start            # serves this folder on http://localhost:4400/
```

Open http://localhost:4400/ (or the GitHub Pages copy). Add `?tier=live` to read published
content instead of preview, or use the Preview/Live button.

## What drives it

| In the app | Structured Content document |
|---|---|
| Tabs and their sections | `screen` documents at `/en/data/app/{home,offers,events,houses,circle}` |
| Hero, carousel and list cards | entries (`/en/offers/…`, `/en/events/…`) and collections under `/en/data/collections/` |
| Offer, event, story and house screens | the entry itself, e.g. `/en/offers/member-week` (the website renders the same entry at that path) |
| "What's on here" on a house | the SC query index (GraphQL): `schemaName:event house:"<house path>"` |
| Circle tiers, FAQ, What's new | `/en/data/membership`, `/en/data/support-faq`, `/en/data/whats-new` |

Each `screen` section has a `component` (`hero`, `carousel`, `list`, `tiers`, `faq`, `updates`),
a `source` (an entry or a collection) and an optional `limit`. Reorder or change them in the
Experience Workspace SC editor and reload the app. Every view links to the document behind it.

Data comes from `https://main--demo-sc--scdemos.aem.{page|live}/<path>.json` and
`https://sc-api.aem.services/{preview|live}/scdemos/demo-sc/query.json`. Both allow
cross-origin reads. Rich text from the CMS goes through an allowlist sanitizer before it is
added to the page.
