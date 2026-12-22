/*
 * Structured Content app: a thin native-style shell over one site's Structured Content.
 *
 * - Tabs are SC documents of schema `screen` (/en/data/app/<tab>). Each section names a
 *   component this app knows and points at an entry or a collection.
 * - Detail views render entries (offer, event, story, house) from the same JSON the
 *   website renders through JSON2HTML, at the same path: /en/offers/x is the page and
 *   /en/offers/x.json the entry.
 * - A location's events come from the events collection, its offers from a GraphQL query on the
 *   Structured Content query index.
 */

/*
 * Which site: ?site=<org>/<site> (and ?locale=<xx>), so one hosted app can show any clone of the
 * Structured Content base. Everything brand-specific comes from that site's profile document,
 * /<locale>/data/site: name, colours, font, tabs, labels, currency and features.
 */
const params = new URLSearchParams(window.location.search);
const DEFAULT_SITE = 'scdemos/demo-sc';
// only demo orgs: a ?site link can't point the app at someone else's content and styles
const ORGS = ['scdemos'];
// a bare ?site=sc-clone-test means scdemos/sc-clone-test, as in frescopa-app; a leading slash is fine
const siteParam = (params.get('site') || '').replace(/^\//, '');
const requested = /^([a-z0-9-]+)\/([a-z0-9-]+)$/.exec(/^[a-z0-9-]+$/.test(siteParam) ? `${ORGS[0]}/${siteParam}` : siteParam);
const [ORG, SITE] = (requested && ORGS.includes(requested[1]) ? requested[0] : DEFAULT_SITE).split('/');
const LANG = /^[a-z]{2}$/.test(params.get('locale') || '') ? params.get('locale') : 'en';
const PROFILE_PATH = `/${LANG}/data/site`;
const ICONS = {
  home: '⌂', star: '✦', clock: '◷', pin: '⌖', circle: '◎', bed: '▭', plate: '◍', spa: '❋', bag: '◰', book: '❑',
};
// used when a site has no profile yet
let TABS = [
  { id: 'home', icon: 'home', screen: `/${LANG}/data/app/home` },
];
let PROFILE = {};
let builds = 0; // buildTabs runs: a newer one wins
const DEFAULT_LABELS = {
  edit: 'Edit in Experience Workspace',
  poweredBy: 'This view is the document',
  loading: 'Loading…',
  error: 'This content could not be loaded.',
  back: 'Back',
  whatsOn: 'What’s on here',
  offersHere: 'Offers here',
  offersNote: 'Offers for this city, found with GraphQL in the Structured Content query index',
  nothingOn: 'Nothing scheduled here yet.',
  where: 'Where',
  when: 'When',
  agenda: 'Agenda',
  hosts: 'Your hosts',
  goodToKnow: 'Good to know',
  directions: 'Get directions',
  perMonth: '/mo',
  free: 'Free',
  queryNote: 'Events that point at this location, from the events collection',
  online: 'Online',
  minRead: 'min',
  network: 'Network requests',
  openPage: 'Open on the website',
  pagesNote: 'This site has no app profile, so this view is built from its page index',
  latest: 'Latest',
};
let LABELS = { ...DEFAULT_LABELS };

let tier = params.get('tier') === 'live' ? 'live' : 'preview';
const origin = () => `https://main--${SITE}--${ORG}.aem.${tier === 'live' ? 'live' : 'page'}`;
const queryUrl = () => `https://sc-api.aem.services/${tier}/${ORG}/${SITE}/query.json`;
const editUrl = (path) => `https://da.live/form#/${ORG}/${SITE}${path}`;

/* ---------- network panel ---------- */

const requestList = document.getElementById('requests');
const requestCount = document.getElementById('request-count');
let requestTotal = 0;

/** Add one finished request to the side panel: what was asked, what came back. */
function logRequest({
  kind, label, url, status, ms, bytes, schema, json,
}) {
  if (!requestList) return;
  requestTotal += 1;
  if (requestCount) requestCount.textContent = String(requestTotal);
  const pretty = json ? JSON.stringify(json, null, 2) : '';
  const item = h(
    'li',
    { class: status >= 400 || !status ? 'failed' : '' },
    h(
      'details',
      {},
      h(
        'summary',
        {},
        h('span', { class: 'req-status' }, status || 'ERR'),
        h('span', { class: `req-kind ${kind.toLowerCase()}` }, kind),
        h('code', { class: 'req-path' }, label),
        schema ? h('span', { class: 'req-schema' }, schema) : null,
        h('span', { class: 'req-time' }, `${ms} ms · ${(bytes / 1024).toFixed(1)} kB`),
      ),
      h('a', { href: url, target: '_blank', rel: 'noopener' }, url),
      pretty ? h('pre', {}, pretty.length > 6000 ? `${pretty.slice(0, 6000)}\n…` : pretty) : null,
    ),
  );
  requestList.prepend(item);
  while (requestList.children.length > 60) requestList.lastElementChild.remove();
}

/** fetch + JSON, timed and logged to the panel. Returns parsed JSON or null. */
async function tracked(url, kind, label, timeout) {
  const t0 = performance.now();
  let status = 0;
  let text = '';
  try {
    const resp = await fetch(url, { cache: 'no-store', signal: timeout ? AbortSignal.timeout(timeout) : undefined });
    status = resp.status;
    text = await resp.text();
  } catch {
    /* network error or timeout: logged with status 0 */
  }
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  logRequest({
    kind, label, url, status, ms: Math.round(performance.now() - t0), bytes: text.length, schema: json?.metadata?.schemaName, json,
  });
  return status >= 200 && status < 300 ? json : null;
}

/* ---------- data ---------- */

let cache = new Map();

// entries live at their page path (/en/offers/x); collections, screens and the profile under /en/data/
const getEntryPathOk = (path) => /^\/[a-z]{2}\/[a-z0-9][a-z0-9-]*\/[a-z0-9/-]+$/.test(path || '');

/** Fetch one SC document: `{ path, schema, title, data }` or null. */
function getEntry(path) {
  if (cache.has(path)) return cache.get(path); // also the page-mode entries, vetted when cached
  if (!getEntryPathOk(path)) return Promise.resolve(null);
  if (!cache.has(path)) {
    cache.set(path, tracked(`${origin()}${path}.json`, 'SC', path)
      .then((json) => (json?.data ? {
        path, schema: json.metadata?.schemaName, title: json.metadata?.title, data: json.data,
      } : null))
      .catch(() => null));
  }
  return cache.get(path);
}

/** An entry, or the entries of a collection, as a list. */
async function resolveSource(path) {
  if (String(path).startsWith('pages:')) return (await cache.get(path))?.list || [];
  const entry = await getEntry(path);
  if (!entry) return [];
  if (entry.schema !== 'collection') return [entry];
  const items = await Promise.all((entry.data.items || []).map(getEntry));
  return items.filter(Boolean);
}

/**
 * The entries that match a query, found with GraphQL in one request. The index also holds rendered
 * pages, which have no `data`: they're left out, as are other languages' entries. Returns [] when the
 * query fails or takes over 5 seconds, so a page never waits long for it.
 * See https://www.aem.live/docs/ew/developing/structured-content-api
 */
async function query(q) {
  const graphql = `{ results(q: ${JSON.stringify(q)}) { data { path metadata data } } }`;
  const json = await tracked(`${queryUrl()}?q=${encodeURIComponent(graphql)}`, 'GraphQL', q, 5000);
  const rows = json?.data?.results?.data ?? json?.data;
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row.data && getEntryPathOk(row.path) && row.path.startsWith(`/${LANG}/`))
    .map((row) => ({
      path: row.path, schema: row.metadata?.schemaName, title: row.metadata?.title, data: row.data,
    }));
}

/** `./media_x.jpg#width=..` relative to the entry → optimized absolute URL. */
function img(entry, image, width = 750) {
  if (!image?.src) return '';
  let url;
  try {
    url = new URL(image.src, `${origin()}${entry.path}`);
  } catch {
    return '';
  }
  if (!['https:', 'http:'].includes(url.protocol)) return '';
  url.hash = '';
  if (url.origin === origin()) url.search = `?width=${width}&format=webply&optimize=medium`;
  return url.href;
}

/* ---------- tiny DOM helpers ---------- */

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => {
    if (v === undefined || v === null || v === false) return;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  });
  children.flat(Infinity).forEach((c) => {
    if (c === null || c === undefined || c === false || c === '') return;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  });
  return el;
}

const SAFE_TAGS = new Set(['P', 'H2', 'H3', 'H4', 'UL', 'OL', 'LI', 'STRONG', 'EM', 'A', 'BLOCKQUOTE', 'BR']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'TEMPLATE', 'SVG', 'MATH']);

/** Absolute http(s), tel: or mailto: URL for a CMS link, or '' when the scheme is anything else. */
function safeHref(value) {
  try {
    const url = new URL(value, origin());
    return ['https:', 'http:', 'tel:', 'mailto:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

/**
 * Rich text from the CMS. The input is parsed in an inert template and rebuilt from
 * scratch: only allowlisted tags are created, with no attributes except a checked
 * href on links. Anything else is either dropped (with its subtree) or unwrapped, and
 * its children go through the same rules.
 */
function richText(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html || '';
  const rebuild = (source, target) => {
    source.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        target.append(node.textContent);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || DROP_TAGS.has(node.tagName.toUpperCase())) return;
      if (!SAFE_TAGS.has(node.tagName)) {
        rebuild(node, target);
        return;
      }
      const el = document.createElement(node.tagName.toLowerCase());
      if (node.tagName === 'A') {
        const href = safeHref(node.getAttribute('href') || '');
        if (href) el.setAttribute('href', href);
      }
      rebuild(node, el);
      target.append(el);
    });
  };
  const out = h('div', { class: 'rich' });
  rebuild(tpl.content, out);
  return out;
}

const entryLink = (entry) => `#/e${entry.path}`;
const locale = () => PROFILE.locale || LANG;
const fmtDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(locale(), { weekday: 'short', month: 'short', day: 'numeric' }) : '');
const fmtTime = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
  return m ? new Date(2000, 0, 1, +m[1], +m[2]).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }) : t || '';
};

/** A price in the site's currency, like $9 or 9 €. */
function money(amount, currency) {
  try {
    return new Intl.NumberFormat(locale(), { style: 'currency', currency: currency || PROFILE.currency || 'USD', maximumFractionDigits: 0 }).format(amount);
  } catch {
    return String(amount);
  }
}

/** The brand's name for a schema, like House for location. */
const typeLabel = (schema) => (PROFILE.types || []).find((t) => t.id === schema)?.label || '';
const place = (d) => [d.city, [d.state, d.postcode].filter(Boolean).join(' '), d.country].filter(Boolean).join(', ');

/** One line that sums up any entry, for cards and rows. */
function describe(entry) {
  const d = entry.data;
  switch (entry.schema) {
    case 'offer': return { kicker: d.badge?.label || d.audience?.[0], title: d.title, text: d.summary, meta: d.price?.label };
    case 'event': return { kicker: `${fmtDate(d.date)} · ${fmtTime(d.time)}`, title: d.title, text: d.summary, meta: d.online ? LABELS.online : d.price };
    case 'story': return { kicker: d.category, title: d.title, text: d.teaser, meta: d.readingTime ? `${d.readingTime} ${LABELS.minRead}` : '' };
    case 'location':
    case 'house': return { kicker: [d.neighbourhood, d.city].filter(Boolean).join(' · '), title: d.name, text: d.street, meta: d.hours };
    default: return {
      kicker: d.eyebrow || d.category || typeLabel(entry.schema),
      title: d.title || d.name || entry.title,
      text: d.summary || d.teaser || d.intro,
      meta: d.price?.label || '',
    };
  }
}

const sourceNote = (path, entry) => {
  if (entry?.synthetic) return h('p', { class: 'source' }, `${LABELS.pagesNote} `, h('code', {}, '/query-index.json'));
  // pages are edited in the document editor, SC documents in the form editor
  const href = entry?.schema === 'page' ? `https://da.live/edit#/${ORG}/${SITE}${path}` : editUrl(path);
  return h(
    'p',
    { class: 'source' },
    `${LABELS.poweredBy} `,
    h('code', {}, path),
    ' · ',
    h('a', { href, target: '_blank', rel: 'noopener' }, LABELS.edit),
  );
};

/** An authored call to action; site paths open on the website. */
function cta(link, primary = true) {
  const href = link?.url ? safeHref(link.url) : '';
  if (!href || !link.label) return null;
  return h('a', { class: primary ? 'cta' : 'cta secondary', href, target: '_blank', rel: 'noopener' }, link.label);
}

/** Detail header: same look as the hero card, but not a link to itself. */
function header(e) {
  const d = describe(e);
  const el = h(
    'div',
    { class: 'hero' },
    h('span', { class: 'kicker' }, d.kicker || ''),
    h('strong', {}, e.data.headline || d.title),
    h('span', {}, e.data.intro || d.text),
  );
  const src = img(e, e.data.image, 1200);
  if (src) el.style.setProperty('--hero-img', `url("${src.replace(/["\\\n]/g, encodeURIComponent)}")`);
  return el;
}

/* ---------- screen components (match the `screen` schema enum) ---------- */

const COMPONENTS = {
  hero(entries) {
    const [e] = entries;
    if (!e) return null;
    const d = describe(e);
    const hero = h(
      'a',
      { class: 'hero', href: entryLink(e) },
      h('span', { class: 'kicker' }, d.kicker || ''),
      h('strong', {}, e.data.headline || d.title),
      h('span', {}, e.data.intro || d.text),
    );
    const src = img(e, e.data.image, 1200);
    // http(s) only, and quotes/backslashes escaped, so the value can't leave url("…")
    if (src) hero.style.setProperty('--hero-img', `url("${src.replace(/["\\\n]/g, encodeURIComponent)}")`);
    return hero;
  },
  carousel(entries) {
    return h('div', { class: 'carousel' }, entries.map((e) => {
      const d = describe(e);
      const src = img(e, e.data.image, 500);
      return h(
        'a',
        { class: 'card', href: entryLink(e) },
        src ? h('img', { src, alt: '', loading: 'lazy' }) : h('div', { class: 'card-art' }),
        h('span', { class: 'kicker' }, d.kicker || ''),
        h('strong', {}, d.title),
        d.meta ? h('span', { class: 'meta' }, d.meta) : null,
      );
    }));
  },
  list(entries) {
    return h('ul', { class: 'list' }, entries.map((e) => {
      const d = describe(e);
      const src = img(e, e.data.image, 200);
      return h(
        'li',
        {},
        h(
          'a',
          { href: entryLink(e) },
          src ? h('img', { src, alt: '', loading: 'lazy' }) : h('span', { class: 'thumb' }, (d.title || '?').slice(0, 1)),
          h('span', { class: 'row' }, h('span', { class: 'kicker' }, d.kicker || ''), h('strong', {}, d.title), h('span', { class: 'meta' }, d.meta || '')),
        ),
      );
    }));
  },
  tiers([membership]) {
    if (!membership) return null;
    return h('div', { class: 'tiers' }, (membership.data.tiers || []).map((t) => h(
      'article',
      { class: `tier-card${t.badge ? ' featured' : ''}` },
      t.badge ? h('span', { class: 'badge' }, t.badge) : null,
      h('h3', {}, t.name),
      h('p', { class: 'price' }, t.price?.monthly ? `${money(t.price.monthly, t.price.currency)}${LABELS.perMonth}` : LABELS.free),
      h('p', {}, t.summary),
      h('ul', {}, (t.perks || []).map((p) => h('li', {}, p))),
    )));
  },
  faq([set]) {
    if (!set) return null;
    return h('div', { class: 'faq' }, (set.data.topics || []).map((topic) => h(
      'section',
      {},
      h('h3', {}, topic.title),
      (topic.questions || []).map((q) => h('details', {}, h('summary', {}, q.question), richText(q.answer))),
    )));
  },
  updates([feed], limit) {
    if (!feed) return null;
    return h('ol', { class: 'updates' }, (feed.data.updates || []).slice(0, limit || 99).map((u) => h(
      'li',
      {},
      h('span', { class: 'kicker' }, `${u.category} · ${fmtDate(u.date)}`),
      h('strong', {}, u.title),
      h('p', {}, u.text),
      cta(u.link, false),
    )));
  },
};

/* ---------- entry detail views ---------- */

function table(columns, rows, caption) {
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      {},
      caption ? h('caption', {}, caption) : null,
      h('thead', {}, h('tr', {}, h('th', {}, ''), columns.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, r.label), (r.values || []).map((v) => h('td', {}, v))))),
    ),
  );
}

const DETAILS = {
  async offer(e) {
    const d = e.data;
    return [
      header(e),
      h('p', { class: 'actions' }, cta(d.cta) || cta(d.destination ? { label: d.price?.label || d.title, url: d.destination } : null), cta(d.secondaryCta, false)),
      d.glance ? h('section', {}, h('h2', {}, d.glance.title), h('dl', { class: 'glance' }, d.glance.rows.map((r) => [h('dt', {}, r.label), h('dd', {}, r.value)]))) : null,
      d.highlights ? h(
        'section',
        {},
        h('h2', {}, d.highlights.title),
        h('div', { class: 'features' }, d.highlights.items.map((i) => h('article', {}, h('strong', {}, i.title), h('p', {}, i.text), cta(i.link, false)))),
      ) : null,
      d.comparison ? h('section', {}, h('h2', {}, d.comparison.title), table(d.comparison.columns, d.comparison.rows, d.comparison.caption)) : null,
      d.faqs?.length ? h('section', { class: 'faq' }, d.faqs.map((q) => h('details', {}, h('summary', {}, q.question), richText(q.answer)))) : null,
      d.terms ? h('p', { class: 'terms' }, d.terms) : null,
    ];
  },
  async event(e) {
    const d = e.data;
    const ref = d.location || d.house;
    const venue = ref ? await getEntry(ref) : null;
    return [
      header(e),
      h('p', { class: 'actions' }, cta(d.cta)),
      h(
        'dl',
        { class: 'glance' },
        h('dt', {}, LABELS.when),
        h('dd', {}, `${fmtDate(d.date)} · ${fmtTime(d.time)}${d.endTime ? `–${fmtTime(d.endTime)}` : ''}`),
        h('dt', {}, LABELS.where),
        h('dd', {}, venue ? h('a', { href: entryLink(venue) }, `${venue.data.name}, ${venue.data.city}`) : LABELS.online),
      ),
      d.details ? richText(d.details) : null,
      d.agenda?.length ? h('section', {}, h('h2', {}, LABELS.agenda), h('ol', { class: 'updates' }, d.agenda.map((a) => h('li', {}, h('span', { class: 'kicker' }, fmtTime(a.time)), h('strong', {}, a.title), h('p', {}, a.text))))) : null,
      d.hosts?.length ? h('section', {}, h('h2', {}, LABELS.hosts), h('ul', { class: 'hosts' }, d.hosts.map((p) => h('li', {}, h('strong', {}, p.name), h('span', { class: 'role' }, p.role))))) : null,
      d.goodToKnow?.length ? h('section', {}, h('h2', {}, LABELS.goodToKnow), h('ul', {}, d.goodToKnow.map((g) => h('li', {}, g)))) : null,
    ];
  },
  async story(e) {
    const d = e.data;
    return [
      img(e, d.image) ? h('img', { class: 'cover', src: img(e, d.image, 1200), alt: d.image.alt || '' }) : null,
      h('p', { class: 'kicker' }, [d.category, d.readingTime ? `${d.readingTime} ${LABELS.minRead}` : ''].filter(Boolean).join(' · ')),
      h('h1', {}, d.title),
      h('p', { class: 'byline' }, [d.author?.name, fmtDate(d.date)].filter(Boolean).join(' · ')),
      richText(d.body),
      h('p', { class: 'actions' }, cta(d.cta)),
    ];
  },
  async location(e) {
    const d = e.data;
    // reverse lookup: the events in the events collection that point at this location
    // and the offers that name this city and haven't ended; no section when there are none
    const [eventEntries, cityOffers] = await Promise.all([
      PROFILE.features?.events === false ? [] : resolveSource(`/${LANG}/data/collections/events`),
      d.city ? query(`schemaName:offer eyebrow:${JSON.stringify(d.city)}`) : [],
    ]);
    const events = eventEntries.filter((ev) => ev.schema === 'event' && ev.data.location === e.path);
    const offers = cityOffers.filter((o) => !(new Date(o.data.end).getTime() < Date.now()));
    const src = img(e, d.image, 1200);
    return [
      src ? h('img', { class: 'cover', src, alt: d.image.alt || '' }) : null,
      h('p', { class: 'kicker' }, [d.neighbourhood, d.city].filter(Boolean).join(' · ')),
      h('h1', {}, d.name),
      h('p', {}, [d.street, place(d)].filter(Boolean).join(', ')),
      d.hours ? h('p', {}, d.hours) : null,
      d.summary ? h('p', {}, d.summary) : null,
      h('p', { class: 'actions' }, cta(d.booking), d.phone ? cta({ label: d.phone, url: `tel:${d.phone.replace(/[^+\d]/g, '')}` }, false) : null),
      h('ul', { class: 'chips' }, (d.services || []).map((s) => h('li', {}, s))),
      d.geo ? h('p', {}, h('a', { href: `https://www.google.com/maps/search/?api=1&query=${d.geo.latitude},${d.geo.longitude}`, target: '_blank', rel: 'noopener' }, LABELS.directions)) : null,
      ...(PROFILE.features?.events === false ? [] : [
        h('h2', {}, LABELS.whatsOn),
        events.length ? COMPONENTS.list(events.sort((a, b) => String(a.data.date).localeCompare(String(b.data.date)))) : h('p', {}, LABELS.nothingOn),
        h('p', { class: 'source' }, LABELS.queryNote),
      ]),
      ...(offers.length ? [
        h('h2', {}, LABELS.offersHere),
        COMPONENTS.list(offers),
        h('p', { class: 'source' }, LABELS.offersNote),
      ] : []),
    ];
  },
  /** Any other type: header, its long text and call to action, so new types work without code. */
  async generic(e) {
    const d = e.data;
    const long = ['body', 'details', 'description', 'text'].map((k) => d[k]).find((v) => typeof v === 'string');
    return [
      header(e),
      h('p', { class: 'actions' }, cta(d.cta) || cta(d.booking), cta(d.secondaryCta, false)),
      long ? richText(long) : null,
    ];
  },
};
DETAILS.house = DETAILS.location;

/* ---------- router ---------- */

const view = document.getElementById('view');

async function renderScreen(tab) {
  const path = tab.screen;
  const screen = await getEntry(path);
  if (!screen) return [h('p', {}, LABELS.error)];
  const sections = await Promise.all((screen.data.sections || []).map(async (s) => {
    const component = COMPONENTS[s.component];
    if (!component || (s.component === 'tiers' && PROFILE.features?.loyalty === false)) return null;
    const entries = await resolveSource(s.source);
    const list = s.limit && !['updates'].includes(s.component) ? entries.slice(0, s.limit) : entries;
    const body = component(list, s.limit);
    return body ? h('section', { class: `section ${s.component}-section` }, s.title ? h('h2', {}, s.title) : null, body) : null;
  }));
  return [
    screen.data.greeting ? h('p', { class: 'greeting' }, screen.data.greeting) : null,
    h('h1', { class: 'screen-title' }, screen.data.title),
    ...sections,
    sourceNote(path, screen),
  ];
}

async function renderEntry(path) {
  const entry = await getEntry(path);
  if (!entry) return [h('p', {}, LABELS.error)];
  const detail = DETAILS[entry.schema] || DETAILS.generic;
  return [
    h('button', { type: 'button', class: 'back', onclick: () => window.history.back() }, `‹ ${LABELS.back}`),
    ...(await detail(entry)),
    sourceNote(path, entry),
  ];
}

let generation = 0;

async function route() {
  generation += 1;
  const mine = generation;
  const hash = window.location.hash.slice(1);
  const isEntry = hash.startsWith('/e/');
  // the tab in the hash, or the first tab when the hash names none this site has
  const tab = isEntry ? null : (TABS.find((t) => `/${t.id}` === hash) || TABS[0]);
  document.querySelectorAll('.tabs a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.tab === tab?.id));
  view.replaceChildren(h('p', { class: 'loading' }, LABELS.loading));
  const nodes = isEntry ? await renderEntry(hash.slice(2)) : await renderScreen(tab);
  if (mine !== generation) return; // a newer navigation, refresh or tier switch won
  view.replaceChildren(...nodes.filter(Boolean));
  view.scrollTop = 0;
  view.focus({ preventScroll: true });
}

const HEX = /^#[0-9a-f]{6}$/i;
const FONT = /^[a-z0-9 '-]{1,60}$/i;

// font stylesheets the app will load: the site's own fonts.css or these providers
const FONT_HOSTS = ['fonts.googleapis.com', 'use.typekit.net', 'fonts.bunny.net'];

/* ---------- page mode: sites without Structured Content ---------- */

// folders that hold site plumbing, not content worth a tab
const SKIP_FOLDERS = new Set(['data', 'fragments', 'nav', 'footer', 'drafts', 'search', 'library', 'docs', 'tools', 'archive']);
const PAGE_TABS = 4;
const MORE = 'more';
const titleCase = (s) => s.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/**
 * A site with no profile (no SC) still works: tabs and cards come from its page index,
 * and each page opens in the app with a link to the website. The screens and entries
 * are put in the cache, so the rest of the app reads them like SC documents.
 */
async function pageMode(build) {
  // the index answers 1000 rows at most per request
  const rows = [];
  for (let offset = 0; offset < 10000; offset += 1000) {
    // eslint-disable-next-line no-await-in-loop
    const index = await tracked(`${origin()}/query-index.json?offset=${offset}&limit=1000`, 'index', '/query-index.json');
    if (build !== builds) return [];
    // a failed read shows the shell's error rather than tabs missing some of the pages
    if (!Array.isArray(index?.data)) return [];
    rows.push(...index.data);
    if (!index.data.length || rows.length >= (index.total || 0)) break;
  }
  const prefix = `/${LANG}/`;
  const folders = new Map();
  rows.forEach((row) => {
    const path = String(row.path || '').replace(/\/$/, '');
    const parts = path.startsWith(prefix) ? path.slice(prefix.length).split('/') : [];
    // pages right under the locale (/en/about) go in a group of their own
    const [folder, slug] = parts.length === 1 ? [MORE, parts[0]] : parts;
    if (!slug || SKIP_FOLDERS.has(folder) || !/^[a-z0-9-]+$/.test(folder)) return;
    if (/noindex/i.test(String(row.robots || ''))) return;
    if (!/^\/[a-z]{2}(\/[a-z0-9-]+)+$/.test(path)) return;
    const image = row.image && !/default-meta-image/.test(row.image) ? { src: row.image, alt: '' } : null;
    const entry = {
      path,
      schema: 'page',
      title: row.title,
      data: {
        title: row.title || titleCase(slug),
        summary: row.description,
        eyebrow: folder === MORE ? '' : titleCase(folder),
        image,
        cta: { label: LABELS.openPage, url: path },
      },
    };
    cache.set(path, Promise.resolve(entry));
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder).push(entry);
  });
  // folders with a few pages make tabs; a small site gets its folders whatever their size
  const sorted = [...folders.entries()].sort((a, b) => b[1].length - a[1].length);
  const big = sorted.filter(([, list]) => list.length >= 3);
  const top = (big.length ? big : sorted).slice(0, PAGE_TABS);
  // synthetic screen paths: home, and one per folder under a separate prefix
  const screen = (id, title, sections) => {
    const path = `/${LANG}/data/app/${id}`;
    cache.set(path, Promise.resolve({
      path, schema: 'screen', synthetic: true, title, data: { title, sections },
    }));
    return path;
  };
  top.forEach(([folder, list]) => cache.set(`pages:${folder}`, Promise.resolve({ schema: 'collection', list })));
  const icons = ['star', 'book', 'pin', 'bag'];
  return [
    {
      id: 'home',
      icon: 'home',
      screen: screen('home', LABELS.latest, top.map(([folder]) => ({ component: 'carousel', title: titleCase(folder), source: `pages:${folder}`, limit: 6 }))),
    },
    ...top.map(([folder], i) => ({
      id: `pages-${folder}`,
      icon: icons[i % icons.length],
      screen: screen(`pages-${folder}`, titleCase(folder), [{ component: 'list', source: `pages:${folder}` }]),
    })),
  ];
}

/** Brand the shell from the site profile: name, colours, font, labels and tabs. */
async function applyProfile(build) {
  const profile = await getEntry(PROFILE_PATH);
  if (build !== builds) return false; // a newer tier switch or refresh is loading its own profile
  PROFILE = profile?.data || {};
  const app = PROFILE.app || {};
  const name = app.name || PROFILE.brand?.name || SITE;
  document.title = name;
  document.querySelector('.brand').textContent = name;
  const root = document.documentElement.style;
  const theme = app.theme || {};
  [['accent', '--accent'], ['highlight', '--highlight'], ['background', '--bg'], ['surface', '--surface'], ['text', '--text'], ['muted', '--muted']]
    .forEach(([key, prop]) => (HEX.test(theme[key] || '') ? root.setProperty(prop, theme[key]) : root.removeProperty(prop)));
  if (HEX.test(theme.background || '')) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.background);
  const family = FONT.test(app.font?.family || '') ? app.font.family : '';
  if (family) root.setProperty('--font', `'${family}', 'Helvetica Neue', arial, sans-serif`);
  else root.removeProperty('--font');
  // the site's own fonts.css unless the profile names another https stylesheet
  let fontUrl = `${origin()}/styles/fonts.css`;
  try {
    const url = new URL(app.font?.url || '');
    if (url.protocol === 'https:' && FONT_HOSTS.includes(url.hostname)) fontUrl = url.href;
  } catch { /* keep the site's own fonts */ }
  let link = document.getElementById('brand-font');
  if (!link) {
    link = h('link', { id: 'brand-font', rel: 'stylesheet' });
    document.head.append(link);
  }
  if (link.getAttribute('href') !== fontUrl) link.setAttribute('href', fontUrl);
  LABELS = { ...DEFAULT_LABELS };
  (app.labels || []).forEach(({ key, text }) => {
    if (Object.hasOwn(DEFAULT_LABELS, key) && typeof text === 'string' && text) LABELS[key] = text;
  });
  const tabs = (app.tabs || []).filter((t) => /^[a-z][a-z0-9-]*$/.test(t.id || '') && /^\/[a-z]{2}\/data\/app\/[a-z0-9-]+$/.test(t.screen || ''));
  TABS = tabs.length ? tabs : [{ id: 'home', icon: 'home', screen: `/${LANG}/data/app/home` }];
  const networkLabel = document.getElementById('network-label');
  if (networkLabel) networkLabel.textContent = LABELS.network;
  if (!profile) {
    const pageTabs = await pageMode(build);
    if (build !== builds) return false;
    if (pageTabs.length) TABS = pageTabs;
  }
  return true;
}


async function buildTabs() {
  builds += 1;
  const build = builds;
  if (!await applyProfile(build)) return;
  const nav = document.querySelector('.tabs');
  const screens = await Promise.all(TABS.map((t) => (t.label ? null : getEntry(t.screen))));
  if (build !== builds) return;
  nav.replaceChildren(...TABS.map((t, i) => h(
    'a',
    { href: `#/${t.id}`, 'data-tab': t.id },
    h('span', { 'aria-hidden': 'true' }, ICONS[t.icon] || ICONS.circle),
    t.label || screens[i]?.data.title || t.id,
  )));
}

function setTierButton() {
  document.querySelector('.tier').textContent = tier === 'live' ? 'Live' : 'Preview';
}

document.querySelector('.tier').addEventListener('click', () => {
  generation += 1; // drop any render still waiting on the old tier
  tier = tier === 'live' ? 'preview' : 'live';
  cache = new Map();
  setTierButton();
  buildTabs().then(route);
});
document.querySelector('.refresh').addEventListener('click', () => {
  generation += 1;
  cache = new Map();
  requestList?.replaceChildren();
  buildTabs().then(route);
});
window.addEventListener('hashchange', route);

/* the network panel: shown by default; ?network=off or the toggle hides it, and the choice is remembered */
const networkToggle = document.getElementById('network-toggle');
const NETWORK_KEY = 'sc-app-network';
function showNetwork(on) {
  document.body.classList.toggle('no-network', !on);
  if (networkToggle) networkToggle.checked = on;
}
let networkPref = null;
try { networkPref = window.localStorage.getItem(NETWORK_KEY); } catch { /* storage blocked */ }
showNetwork(params.get('network') ? params.get('network') !== 'off' : networkPref !== 'off');
networkToggle?.addEventListener('change', () => {
  showNetwork(networkToggle.checked);
  try { window.localStorage.setItem(NETWORK_KEY, networkToggle.checked ? 'on' : 'off'); } catch { /* storage blocked */ }
});

setTierButton();
buildTabs().then(route);
