# Structured Content app

One app for every demo site built on the Structured Content base
([scdemos/demo-sc](https://github.com/scdemos/demo-sc)) and its clones. It reads the same
documents the website renders. No build step, no dependencies.

Hosted: https://scdemos.github.io/frescopa-sc-app/

```sh
npm start            # serves this folder on http://localhost:4400/
```

## Choosing the site

| Parameter | Default | |
|---|---|---|
| `site` | `scdemos/demo-sc` | `<org>/<site>` of any site cloned from the base. Only the `scdemos` org is accepted. `<site>` alone and `/<org>/<site>` work too. |
| `tier` | `preview` | `live` reads published content. The Preview/Live button switches too. |
| `locale` | `en` | The language folder to read from. |
| `network` | `on` | `off` hides the network panel on wide screens. The *Network requests* checkbox top right does the same, and the browser remembers the choice. |

Example: `https://scdemos.github.io/frescopa-sc-app/?site=scdemos/my-customer&tier=live`

A clone works as soon as its content is published. After a rebrand the app follows the new
content: nothing in the app names a brand.

## What drives it

| In the app | Structured Content document |
|---|---|
| Name, colours, font, tabs, labels, currency, features | the site profile `/<locale>/data/site` (schema `site`) |
| What each tab shows | the `screen` document the tab names, like `/en/data/app/home` |
| Hero, carousel and list cards | entries (`/en/offers/…`, `/en/events/…`) and collections under `/en/data/collections/` |
| Offer, event, story and location screens | the entry itself, like `/en/offers/member-week` (the website renders the same entry at that path). Other types get a generic screen. |
| "What's on here" on a location | the events collection, filtered by the event's `location`. Hidden when the profile's `features.events` is false |
| "Offers here" on a location | the SC query index, with GraphQL: `schemaName:offer eyebrow:"<city>"`. Offers that have ended are left out. Hidden when nothing matches |
| Tiers, FAQ, What's new | `/en/data/membership`, `/en/data/support-faq`, `/en/data/whats-new`. Tiers are hidden when the profile's `features.loyalty` is false. |

Each `screen` section has a `component` (`hero`, `carousel`, `list`, `tiers`, `faq`, `updates`),
a `source` (an entry or a collection) and an optional `limit`. Reorder or change them in the
Experience Workspace SC editor and reload the app. Every view links to the document behind it,
and the request panel (screens 900px and wider) shows every call and the JSON that came back.

Data comes from `https://main--<site>--<org>.aem.{page|live}/<path>.json`, which allows
cross-origin reads. A location's "What's on" list is the events collection filtered by the
event's `location` reference, the same way the website does it.

A location's offers come from the
[Structured Content API](https://www.aem.live/docs/ew/developing/structured-content-api) at
`https://sc-api.aem.services/{preview|live}/<org>/<site>/query.json`, so an offer shows up without
anyone editing a list. The index doesn't follow edits: reindex an entry after you change it, and
if "Offers here" is missing, put the entries back in the index with
`node tools/sc-setup/sc-setup.mjs --org scdemos --site <site> --steps index,verify` from the site repo.

Rich text goes through an allowlist sanitizer; profile colours must be hex values and
font stylesheets come from the site itself or Google Fonts, Typekit or Bunny Fonts.
