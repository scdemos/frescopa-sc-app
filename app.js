/*
 * Frescopa app: a thin native-style shell over Structured Content.
 *
 * - Tabs are SC documents of schema `screen` (/en/data/app/<tab>). Each section names a
 *   component this app knows and points at an entry or a collection.
 * - Detail views render entries (offer, event, story, house) from the same JSON the
 *   website renders through JSON2HTML, at the same path: /en/offers/x is the page and
 *   /en/offers/x.json the entry.
 * - Reverse lookups ("events at this house") use the Structured Content query index.
 */

const ORG = 'scdemos';
const SITE = 'demo-sc';
const LANG = 'en';
const TABS = [
  { id: 'home', icon: '⌂' },
  { id: 'offers', icon: '✦' },
  { id: 'events', icon: '◷' },
  { id: 'houses', icon: '⌖' },
  { id: 'circle', icon: '◎' },
];
const LABELS = {
  edit: 'Edit in Experience Workspace',
  poweredBy: 'This view is the document',
  loading: 'Loading…',
  error: 'This content could not be loaded.',
  back: 'Back',
  whatsOn: 'What’s on here',
  nothingOn: 'Nothing scheduled here yet.',
  where: 'Where',
  when: 'When',
  agenda: 'Agenda',
  hosts: 'Your hosts',
  goodToKnow: 'Good to know',
  directions: 'Get directions',
  perMonth: '/mo',
  free: 'Free',
  queryNote: 'Found with the Structured Content query index',
};

const params = new URLSearchParams(window.location.search);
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
async function tracked(url, kind, label) {
  const t0 = performance.now();
  let status = 0;
  let text = '';
  try {
    const resp = await fetch(url, { cache: 'no-store' });
    status = resp.status;
    text = await resp.text();
  } catch {
    /* network error: logged with status 0 */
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

/** Fetch one SC document: `{ path, schema, title, data }` or null. */
function getEntry(path) {
  // entries live at their page path (/en/offers/x); collections and screens under /en/data/
  if (!/^\/[a-z]{2}\/(data|houses|events|offers|stories)\/[a-z0-9/-]+$/.test(path || '')) return Promise.resolve(null);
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
  const entry = await getEntry(path);
  if (!entry) return [];
  if (entry.schema !== 'collection') return [entry];
  const items = await Promise.all((entry.data.items || []).map(getEntry));
  return items.filter(Boolean);
}

/** Query the SC index with GraphQL; returns `[{ path, metadata, data }]`. */
async function query(q, limit = 20) {
  const gql = `{ results(q: ${JSON.stringify(q)}, limit: ${limit}) { data { path metadata data } } }`;
  try {
    const json = await tracked(`${queryUrl()}?q=${encodeURIComponent(gql)}`, 'GraphQL', `query.json · ${q}`);
    if (!json) return [];
    const rows = json.data?.results?.data || json.results?.data || json.data || [];
    return rows.map((r) => ({
      path: r.path.startsWith('/') ? r.path : `/${r.path}`,
      schema: r.metadata?.schemaName,
      title: r.metadata?.title,
      data: r.data,
    }));
  } catch {
    return [];
  }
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

/** Absolute http(s) URL for a CMS link, or '' when the scheme is anything else. */
function safeHref(value) {
  try {
    const url = new URL(value, origin());
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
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
const fmtDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(LANG, { weekday: 'short', month: 'short', day: 'numeric' }) : '');
const fmtTime = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
  return m ? new Date(2000, 0, 1, +m[1], +m[2]).toLocaleTimeString(LANG, { hour: 'numeric', minute: '2-digit' }) : t || '';
};

/** One line that sums up any entry, for cards and rows. */
function describe(entry) {
  const d = entry.data;
  switch (entry.schema) {
    case 'offer': return { kicker: d.badge?.label || d.audience?.[0], title: d.title, text: d.summary, meta: d.price?.label };
    case 'event': return { kicker: `${fmtDate(d.date)} · ${fmtTime(d.time)}`, title: d.title, text: d.summary, meta: d.online ? 'Online' : d.price };
    case 'story': return { kicker: d.category, title: d.title, text: d.teaser, meta: d.readingTime ? `${d.readingTime} min` : '' };
    case 'house': return { kicker: `${d.neighbourhood} · ${d.city}`, title: d.name, text: d.street, meta: d.hours };
    default: return { title: entry.title };
  }
}

const sourceNote = (path) => h(
  'p',
  { class: 'source' },
  `${LABELS.poweredBy} `,
  h('code', {}, path),
  ' · ',
  h('a', { href: editUrl(path), target: '_blank', rel: 'noopener' }, LABELS.edit),
);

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
      h('p', { class: 'price' }, t.price?.monthly ? `$${t.price.monthly}${LABELS.perMonth}` : LABELS.free),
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
    const house = d.house ? await getEntry(d.house) : null;
    return [
      header(e),
      h('p', { class: 'actions' }, cta(d.cta)),
      h(
        'dl',
        { class: 'glance' },
        h('dt', {}, LABELS.when),
        h('dd', {}, `${fmtDate(d.date)} · ${fmtTime(d.time)}${d.endTime ? `–${fmtTime(d.endTime)}` : ''}`),
        h('dt', {}, LABELS.where),
        h('dd', {}, house ? h('a', { href: entryLink(house) }, `${house.data.name}, ${house.data.city}`) : 'Online'),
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
      h('p', { class: 'kicker' }, `${d.category} · ${d.readingTime || ''} min`),
      h('h1', {}, d.title),
      h('p', { class: 'byline' }, [d.author?.name, fmtDate(d.date)].filter(Boolean).join(' · ')),
      richText(d.body),
      h('p', { class: 'actions' }, cta(d.cta)),
    ];
  },
  async house(e) {
    const d = e.data;
    // reverse lookup: which events point at this house?
    const events = await query(`schemaName:event house:"${e.path}"`);
    return [
      h('p', { class: 'kicker' }, `${d.neighbourhood} · ${d.city}`),
      h('h1', {}, d.name),
      h('p', {}, `${d.street}, ${d.city}, ${d.state} ${d.postcode}`),
      h('p', {}, d.hours),
      h('ul', { class: 'chips' }, (d.services || []).map((s) => h('li', {}, s))),
      d.geo ? h('p', {}, h('a', { href: `https://www.google.com/maps/search/?api=1&query=${d.geo.latitude},${d.geo.longitude}`, target: '_blank', rel: 'noopener' }, LABELS.directions)) : null,
      h('h2', {}, LABELS.whatsOn),
      events.length ? COMPONENTS.list(events.sort((a, b) => a.data.date.localeCompare(b.data.date))) : h('p', {}, LABELS.nothingOn),
      h('p', { class: 'source' }, LABELS.queryNote),
    ];
  },
};

/* ---------- router ---------- */

const view = document.getElementById('view');

async function renderScreen(id) {
  const path = `/${LANG}/data/app/${id}`;
  const screen = await getEntry(path);
  if (!screen) return [h('p', {}, LABELS.error)];
  const sections = await Promise.all((screen.data.sections || []).map(async (s) => {
    const component = COMPONENTS[s.component];
    if (!component) return null;
    const entries = await resolveSource(s.source);
    const list = s.limit && !['updates'].includes(s.component) ? entries.slice(0, s.limit) : entries;
    const body = component(list, s.limit);
    return body ? h('section', { class: `section ${s.component}-section` }, s.title ? h('h2', {}, s.title) : null, body) : null;
  }));
  return [
    screen.data.greeting ? h('p', { class: 'greeting' }, screen.data.greeting) : null,
    h('h1', { class: 'screen-title' }, screen.data.title),
    ...sections,
    sourceNote(path),
  ];
}

async function renderEntry(path) {
  const entry = await getEntry(path);
  if (!entry || !DETAILS[entry.schema]) return [h('p', {}, LABELS.error)];
  return [
    h('button', { type: 'button', class: 'back', onclick: () => window.history.back() }, `‹ ${LABELS.back}`),
    ...(await DETAILS[entry.schema](entry)),
    sourceNote(path),
  ];
}

let generation = 0;

async function route() {
  generation += 1;
  const mine = generation;
  const hash = window.location.hash.slice(1) || '/home';
  const isEntry = hash.startsWith('/e/');
  const tab = isEntry ? null : hash.slice(1);
  document.querySelectorAll('.tabs a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.tab === tab));
  view.replaceChildren(h('p', { class: 'loading' }, LABELS.loading));
  const nodes = isEntry ? await renderEntry(hash.slice(2)) : await renderScreen(TABS.some((t) => t.id === tab) ? tab : 'home');
  if (mine !== generation) return; // a newer navigation, refresh or tier switch won
  view.replaceChildren(...nodes.filter(Boolean));
  view.scrollTop = 0;
  view.focus({ preventScroll: true });
}

async function buildTabs() {
  const nav = document.querySelector('.tabs');
  const screens = await Promise.all(TABS.map((t) => getEntry(`/${LANG}/data/app/${t.id}`)));
  nav.replaceChildren(...TABS.map((t, i) => h(
    'a',
    { href: `#/${t.id}`, 'data-tab': t.id },
    h('span', { 'aria-hidden': 'true' }, t.icon),
    screens[i]?.data.title || t.id,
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

setTierButton();
buildTabs().then(route);
