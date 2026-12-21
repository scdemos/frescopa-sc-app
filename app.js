/*
 * Structured Content app: a thin native-style shell over one site's Structured Content.
 *
 * - Tabs are SC documents of schema `screen` (/en/data/app/<tab>). Each section names a
 *   component this app knows and points at an entry or a collection.
 * - Detail views render entries (offer, event, story, house) from the same JSON the
 *   website renders through JSON2HTML, at the same path: /en/offers/x is the page and
 *   /en/offers/x.json the entry.
 * - Reverse lookups ("events at this house") use the Structured Content query index.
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
// a bare ?site=sc-clone-test means scdemos/sc-clone-test, as in frescopa-app
const siteParam = params.get('site') || '';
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
// Structured content opens in the live preview branch of the editor until it ships on da.live.
const editUrl = (path) => `https://sclive--da-live--adobe.aem.live/form?nx=sclive#/${ORG}/${SITE}${path}`;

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
// the unsaved document the structured content editor streams while the app is framed in it
let draft = null;

// entries live at their page path (/en/offers/x); collections, screens and the profile under /en/data/
const getEntryPathOk = (path) => /^\/[a-z]{2}\/[a-z0-9][a-z0-9-]*\/[a-z0-9/-]+$/.test(path || '');

/** Fetch one SC document: `{ path, schema, title, data }` or null. */
function getEntry(path) {
  // the draft wins everywhere it shows: its own screen, cards, lists and reverse lookups
  if (draft?.path === path) return Promise.resolve(draft);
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

/** Rich text showing the field at `pointer`. */
function rich(html, pointer) {
  const out = richText(html);
  out.dataset.scPointer = pointer;
  return out;
}

/*
 * Live preview tags: they tell the structured content editor which field an element shows, so an
 * author can click it to go to that field (Inspect) or type in place (Edit). A field outside any
 * data-sc-path element belongs to the document open in the editor.
 */
/** The element shows the field at `pointer`, a JSON pointer into the document's data. */
const field = (pointer) => ({ 'data-sc-pointer': pointer });
/** The element shows another document than the open one, like a card. */
const record = (entry) => (entry?.path ? { 'data-sc-path': entry.path } : {});
/** The field among `keys` that holds `value`, for values picked from one of several fields. */
const fieldOf = (data, value, keys) => {
  const key = value ? keys.find((k) => data[k] === value) : null;
  return key ? field(`/${key}`) : {};
};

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
function cta(link, primary = true, pointer = '') {
  const href = link?.url ? safeHref(link.url) : '';
  if (!href || !link.label) return null;
  return h('a', {
    class: primary ? 'cta' : 'cta secondary', href, target: '_blank', rel: 'noopener', ...(pointer ? field(`${pointer}/label`) : {}),
  }, link.label);
}

/** Detail header: same look as the hero card, but not a link to itself. */
function header(e) {
  const d = describe(e);
  const title = e.data.headline || d.title;
  const text = e.data.intro || d.text;
  const el = h(
    'div',
    { class: 'hero' },
    h('span', { class: 'kicker' }, d.kicker || ''),
    h('strong', fieldOf(e.data, title, ['headline', 'title', 'name']), title),
    h('span', fieldOf(e.data, text, ['intro', 'summary', 'teaser', 'street']), text),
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
      { class: 'hero', href: entryLink(e), ...record(e) },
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
        { class: 'card', href: entryLink(e), ...record(e) },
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
        record(e),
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
    return h('div', { class: 'tiers', ...record(membership) }, (membership.data.tiers || []).map((t, i) => h(
      'article',
      { class: `tier-card${t.badge ? ' featured' : ''}` },
      t.badge ? h('span', { class: 'badge', ...field(`/tiers/${i}/badge`) }, t.badge) : null,
      h('h3', field(`/tiers/${i}/name`), t.name),
      h('p', { class: 'price', ...field(`/tiers/${i}/price`) }, t.price?.monthly ? `${money(t.price.monthly, t.price.currency)}${LABELS.perMonth}` : LABELS.free),
      h('p', field(`/tiers/${i}/summary`), t.summary),
      h('ul', {}, (t.perks || []).map((p, j) => h('li', field(`/tiers/${i}/perks/${j}`), p))),
    )));
  },
  faq([set]) {
    if (!set) return null;
    return h('div', { class: 'faq', ...record(set) }, (set.data.topics || []).map((topic, i) => h(
      'section',
      {},
      h('h3', field(`/topics/${i}/title`), topic.title),
      (topic.questions || []).map((q, j) => h(
        'details',
        {},
        h('summary', field(`/topics/${i}/questions/${j}/question`), q.question),
        rich(q.answer, `/topics/${i}/questions/${j}/answer`),
      )),
    )));
  },
  updates([feed], limit) {
    if (!feed) return null;
    return h('ol', { class: 'updates', ...record(feed) }, (feed.data.updates || []).slice(0, limit || 99).map((u, i) => h(
      'li',
      {},
      h('span', { class: 'kicker' }, `${u.category} · ${fmtDate(u.date)}`),
      h('strong', field(`/updates/${i}/title`), u.title),
      h('p', field(`/updates/${i}/text`), u.text),
      cta(u.link, false, `/updates/${i}/link`),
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
      h('p', { class: 'actions' }, cta(d.cta, true, '/cta') || cta(d.destination ? { label: d.price?.label || d.title, url: d.destination } : null), cta(d.secondaryCta, false, '/secondaryCta')),
      d.glance ? h(
        'section',
        {},
        h('h2', field('/glance/title'), d.glance.title),
        h('dl', { class: 'glance' }, d.glance.rows.map((r, i) => [h('dt', field(`/glance/rows/${i}/label`), r.label), h('dd', field(`/glance/rows/${i}/value`), r.value)])),
      ) : null,
      d.highlights ? h(
        'section',
        {},
        h('h2', field('/highlights/title'), d.highlights.title),
        h('div', { class: 'features' }, d.highlights.items.map((item, i) => h(
          'article',
          {},
          h('strong', field(`/highlights/items/${i}/title`), item.title),
          h('p', field(`/highlights/items/${i}/text`), item.text),
          cta(item.link, false, `/highlights/items/${i}/link`),
        ))),
      ) : null,
      d.comparison ? h('section', field('/comparison'), h('h2', field('/comparison/title'), d.comparison.title), table(d.comparison.columns, d.comparison.rows, d.comparison.caption)) : null,
      d.faqs?.length ? h('section', { class: 'faq' }, d.faqs.map((q, i) => h('details', {}, h('summary', field(`/faqs/${i}/question`), q.question), rich(q.answer, `/faqs/${i}/answer`)))) : null,
      d.terms ? h('p', { class: 'terms', ...field('/terms') }, d.terms) : null,
    ];
  },
  async event(e) {
    const d = e.data;
    const ref = d.location || d.house;
    const venue = ref ? await getEntry(ref) : null;
    return [
      header(e),
      h('p', { class: 'actions' }, cta(d.cta, true, '/cta')),
      h(
        'dl',
        { class: 'glance' },
        h('dt', {}, LABELS.when),
        h('dd', field('/date'), `${fmtDate(d.date)} · ${fmtTime(d.time)}${d.endTime ? `–${fmtTime(d.endTime)}` : ''}`),
        h('dt', {}, LABELS.where),
        h('dd', field(d.house && !d.location ? '/house' : '/location'), venue ? h('a', { href: entryLink(venue), ...record(venue) }, `${venue.data.name}, ${venue.data.city}`) : LABELS.online),
      ),
      d.details ? rich(d.details, '/details') : null,
      d.agenda?.length ? h('section', {}, h('h2', {}, LABELS.agenda), h('ol', { class: 'updates' }, d.agenda.map((a, i) => h(
        'li',
        {},
        h('span', { class: 'kicker', ...field(`/agenda/${i}/time`) }, fmtTime(a.time)),
        h('strong', field(`/agenda/${i}/title`), a.title),
        h('p', field(`/agenda/${i}/text`), a.text),
      )))) : null,
      d.hosts?.length ? h('section', {}, h('h2', {}, LABELS.hosts), h('ul', { class: 'hosts' }, d.hosts.map((p, i) => h(
        'li',
        {},
        h('strong', field(`/hosts/${i}/name`), p.name),
        h('span', { class: 'role', ...field(`/hosts/${i}/role`) }, p.role),
      )))) : null,
      d.goodToKnow?.length ? h('section', {}, h('h2', {}, LABELS.goodToKnow), h('ul', {}, d.goodToKnow.map((g, i) => h('li', field(`/goodToKnow/${i}`), g)))) : null,
    ];
  },
  async story(e) {
    const d = e.data;
    return [
      img(e, d.image) ? h('img', { class: 'cover', src: img(e, d.image, 1200), alt: d.image.alt || '', ...field('/image') }) : null,
      h('p', { class: 'kicker', ...field('/category') }, [d.category, d.readingTime ? `${d.readingTime} ${LABELS.minRead}` : ''].filter(Boolean).join(' · ')),
      h('h1', field('/title'), d.title),
      h('p', { class: 'byline', ...field('/author') }, [d.author?.name, fmtDate(d.date)].filter(Boolean).join(' · ')),
      rich(d.body, '/body'),
      h('p', { class: 'actions' }, cta(d.cta, true, '/cta')),
    ];
  },
  async location(e) {
    const d = e.data;
    // reverse lookup: the events in the events collection that point at this location
    const events = PROFILE.features?.events === false ? []
      : (await resolveSource(`/${LANG}/data/collections/events`))
        .filter((ev) => ev.schema === 'event' && ev.data.location === e.path);
    const src = img(e, d.image, 1200);
    return [
      src ? h('img', { class: 'cover', src, alt: d.image.alt || '', ...field('/image') }) : null,
      h('p', { class: 'kicker', ...field(d.neighbourhood ? '/neighbourhood' : '/city') }, [d.neighbourhood, d.city].filter(Boolean).join(' · ')),
      h('h1', field('/name'), d.name),
      h('p', field('/street'), [d.street, place(d)].filter(Boolean).join(', ')),
      d.hours ? h('p', field('/hours'), d.hours) : null,
      d.summary ? h('p', field('/summary'), d.summary) : null,
      h('p', { class: 'actions' }, cta(d.booking, true, '/booking'), d.phone ? h('a', {
        class: 'cta secondary', href: `tel:${d.phone.replace(/[^+\d]/g, '')}`, target: '_blank', rel: 'noopener', ...field('/phone'),
      }, d.phone) : null),
      h('ul', { class: 'chips' }, (d.services || []).map((s, i) => h('li', field(`/services/${i}`), s))),
      d.geo ? h('p', {}, h('a', { href: `https://www.google.com/maps/search/?api=1&query=${d.geo.latitude},${d.geo.longitude}`, target: '_blank', rel: 'noopener' }, LABELS.directions)) : null,
      ...(PROFILE.features?.events === false ? [] : [
        h('h2', {}, LABELS.whatsOn),
        events.length ? COMPONENTS.list(events.sort((a, b) => String(a.data.date).localeCompare(String(b.data.date)))) : h('p', {}, LABELS.nothingOn),
        h('p', { class: 'source' }, LABELS.queryNote),
      ]),
    ];
  },
  /** Any other type: header, its long text and call to action, so new types work without code. */
  async generic(e) {
    const d = e.data;
    const key = ['body', 'details', 'description', 'text'].find((k) => typeof d[k] === 'string');
    return [
      header(e),
      h('p', { class: 'actions' }, cta(d.cta, true, '/cta') || cta(d.booking, true, '/booking'), cta(d.secondaryCta, false, '/secondaryCta')),
      key ? rich(d[key], `/${key}`) : null,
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
  const sections = await Promise.all((screen.data.sections || []).map(async (s, i) => {
    const component = COMPONENTS[s.component];
    if (!component || (s.component === 'tiers' && PROFILE.features?.loyalty === false)) return null;
    const entries = await resolveSource(s.source);
    const list = s.limit && !['updates'].includes(s.component) ? entries.slice(0, s.limit) : entries;
    const body = component(list, s.limit);
    return body ? h(
      'section',
      { class: `section ${s.component}-section`, ...(screen.synthetic ? {} : field(`/sections/${i}`)) },
      s.title ? h('h2', field(`/sections/${i}/title`), s.title) : null,
      body,
    ) : null;
  }));
  return [
    screen.data.greeting ? h('p', { class: 'greeting', ...field('/greeting') }, screen.data.greeting) : null,
    h('h1', { class: 'screen-title', ...field('/title') }, screen.data.title),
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

/**
 * Render the screen or entry the hash names. A live render (a new draft from the editor) keeps
 * the scroll position and focus, and shows no loading state in between.
 */
async function route({ live = false } = {}) {
  generation += 1;
  const mine = generation;
  const hash = window.location.hash.slice(1);
  // an entry link to a tab's screen document (the editor links by document path) shows that tab
  const screenTab = hash.startsWith('/e/') ? TABS.find((t) => `/e${t.screen}` === hash) : null;
  const isEntry = hash.startsWith('/e/') && !screenTab;
  // the tab in the hash, or the first tab when the hash names none this site has
  const tab = isEntry ? null : (screenTab || TABS.find((t) => `/${t.id}` === hash) || TABS[0]);
  document.querySelectorAll('.tabs a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.tab === tab?.id));
  if (!live) view.replaceChildren(h('p', { class: 'loading' }, LABELS.loading));
  const nodes = isEntry ? await renderEntry(hash.slice(2)) : await renderScreen(tab);
  if (mine !== generation) return; // a newer navigation, refresh or tier switch won
  // the fields belong to the document this view shows, which may not be the one open in the editor
  const path = isEntry ? hash.slice(2) : tab.screen;
  const shown = nodes.filter(Boolean);
  shown.forEach((n) => (n.hasAttribute('data-sc-path') ? null : n.setAttribute('data-sc-path', path)));
  const { scrollTop } = view;
  view.replaceChildren(...shown);
  if (live) {
    view.scrollTop = scrollTop;
    return;
  }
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
window.addEventListener('hashchange', () => route());

/*
 * Live preview: framed in the structured content editor, the app shows the document being
 * edited, unsaved changes included, wherever that document appears. Outside a frame, or when no
 * trusted editor answers, nothing loads and the app reads published content only.
 */
const PREVIEW_SDK = 'https://sclive--da-nx--adobe.aem.live/nx/public/sc-preview/v1/index.js';
const PREVIEW_HOSTS = [
  'https://da.live',
  /^https:\/\/[a-z0-9-]+--da-live--adobe\.aem\.(page|live)$/, // editor branch previews
  /^https:\/\/[a-z0-9-]+--aem-apps--adobe-rnd\.aem\.(page|live)$/, // the live preview extension
];

async function connectPreview() {
  const { connect } = await import(PREVIEW_SDK);
  const preview = await connect({ hosts: PREVIEW_HOSTS });
  if (!preview) return;
  preview.onRecord(async (data, { path, schema }) => {
    if (!data) throw new Error('No data to show');
    draft = {
      path, schema, title: data.title || data.name || '', data,
    };
    // the profile and the tab screens also name the tabs, colours and labels
    if (path === PROFILE_PATH || TABS.some((t) => t.screen === path)) await buildTabs();
    await route({ live: true });
  });
  preview.enableSelection({ root: view });
}

if (window.parent !== window) connectPreview().catch(() => { /* the app works without the editor */ });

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
