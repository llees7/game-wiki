'use strict';
// Game Wiki: search and read many game wikis (MediaWiki sites) in one place.

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').toLowerCase().normalize('NFD')
  .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

// Well-known game wikis, so common games are found even when the address isn't guessable.
// Every entry is still checked live before it is offered.
const DIRECTORY = [
  { keys: ['terraria'], api: 'https://terraria.wiki.gg/api.php' },
  { keys: ['minecraft'], api: 'https://minecraft.wiki/api.php' },
  { keys: ['stardewvalley', 'stardew'], api: 'https://stardewvalleywiki.com/mediawiki/api.php' },
  { keys: ['pokemon', 'pokopia', 'bulbapedia'], api: 'https://bulbapedia.bulbagarden.net/w/api.php' },
  { keys: ['pokopia', 'pokemonpokopia'], api: 'https://pokemon-pokopia.fandom.com/api.php' },
  { keys: ['factorio'], api: 'https://wiki.factorio.com/api.php' },
  { keys: ['runescape', 'rs3'], api: 'https://runescape.wiki/api.php' },
  { keys: ['oldschoolrunescape', 'osrs', 'runescape'], api: 'https://oldschool.runescape.wiki/api.php' },
  { keys: ['melvoridle', 'melvor'], api: 'https://wiki.melvoridle.com/api.php' },
  { keys: ['satisfactory'], api: 'https://satisfactory.wiki.gg/api.php' },
  { keys: ['palworld'], api: 'https://palworld.wiki.gg/api.php' },
  { keys: ['dontstarve', 'dontstarvetogether'], api: 'https://dontstarve.wiki.gg/api.php' },
  { keys: ['valheim'], api: 'https://valheim.fandom.com/api.php' },
  { keys: ['nomanssky'], api: 'https://nomanssky.fandom.com/api.php' },
  { keys: ['subnautica'], api: 'https://subnautica.fandom.com/api.php' },
];

// ---------- saved data ----------
let wikis = loadWikis();
function loadWikis() {
  try { return JSON.parse(localStorage.getItem('gw.wikis')) || []; } catch { return []; }
}
function saveWikis() { localStorage.setItem('gw.wikis', JSON.stringify(wikis)); }
const wikiById = id => wikis.find(w => w.id === id);

// Favorites live in IndexedDB so whole pages can be kept for offline reading.
let dbP;
function db() {
  return dbP ||= new Promise((res, rej) => {
    const r = indexedDB.open('gamewiki', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('favs', { keyPath: 'key' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idb(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction('favs', mode);
    const req = fn(tx.objectStore('favs'));
    tx.oncomplete = () => res(req?.result);
    tx.onerror = () => rej(tx.error);
  });
}
const favs = {
  all: () => idb('readonly', s => s.getAll()),
  get: key => idb('readonly', s => s.get(key)),
  put: v => idb('readwrite', s => s.put(v)),
  del: key => idb('readwrite', s => s.delete(key)),
};
const favKey = (wikiId, title) => wikiId + '|' + title;
let favKeys = new Set();

// ---------- talking to wikis ----------
async function mw(api, params, { signal, timeout = 10000 } = {}) {
  const u = new URL(api);
  for (const [k, v] of Object.entries({ format: 'json', formatversion: '2', origin: '*', ...params })) {
    u.searchParams.set(k, v);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  if (signal) {
    if (signal.aborted) ctrl.abort();
    signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  }
  try {
    const r = await fetch(u, { signal: ctrl.signal });
    if (!r.ok) throw new Error('The wiki answered with error ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error.info || j.error.code);
    return j;
  } finally {
    clearTimeout(timer);
  }
}

function absUrl(u, base) {
  if (!u) return '';
  try { return new URL(u, base).href; } catch { return ''; }
}

function shortName(sitename) {
  const s = sitename.replace(/^(the\s+)?official\s+/i, '').replace(/\s+(official\s+)?wiki(\.gg)?$/i, '').trim();
  return s || sitename;
}

// Check that an address is a working wiki and read its details.
async function probe(api) {
  try {
    const j = await mw(api, { action: 'query', meta: 'siteinfo', siprop: 'general|statistics' }, { timeout: 8000 });
    const g = j.query.general;
    let server = g.server.startsWith('//') ? 'https:' + g.server : g.server.replace(/^http:/, 'https:');
    const scriptpath = g.scriptpath || '';
    return {
      id: new URL(server).host + scriptpath,
      api: server + scriptpath + '/api.php',
      server, scriptpath,
      articlepath: g.articlepath || '/wiki/$1',
      sitename: g.sitename,
      name: shortName(g.sitename),
      icon: absUrl(g.favicon || g.logo || '/favicon.ico', server + '/'),
      mainpage: g.mainpage || 'Main Page',
      lang: g.lang || 'en',
      articles: j.query.statistics?.articles || 0,
    };
  } catch {
    return null;
  }
}

function candidatesFor(text) {
  const t = text.trim();
  const out = [];
  const looksLikeUrl = /^https?:\/\//i.test(t) || (/\.[a-z]{2,}/i.test(t) && !/\s/.test(t));
  if (looksLikeUrl) {
    try {
      const u = new URL(/^https?:/i.test(t) ? t : 'https://' + t);
      const base = 'https://' + u.host;
      const seg = u.pathname.split('/')[1];
      if (seg && /^[a-z]{2,3}(-[a-z]+)?$/i.test(seg) && seg !== 'w') out.push(`${base}/${seg}/api.php`);
      out.push(base + '/api.php', base + '/w/api.php', base + '/mediawiki/api.php');
    } catch { /* not a usable link */ }
    return out;
  }
  const n = norm(t);
  if (n.length >= 3) {
    for (const d of DIRECTORY) {
      if (d.keys.some(k => k.startsWith(n) || n.startsWith(k))) out.push(d.api);
    }
  }
  const words = t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const slugs = [...new Set([words.join(''), words.join('-')])].filter(Boolean);
  for (const s of slugs) {
    out.push(`https://${s}.wiki.gg/api.php`, `https://${s}.fandom.com/api.php`,
      `https://${s}.wiki/api.php`, `https://wiki.${s}.com/api.php`, `https://${s}.miraheze.org/w/api.php`);
  }
  // Wikis often use a shorter name than the game: "Red Dead Redemption 2" lives at reddead.fandom.com.
  const noNums = words.filter(x => !/^\d+$/.test(x) && !/^(i|ii|iii|iv|v|vi)$/.test(x));
  const small = new Set(['the', 'of', 'a', 'and']);
  const short = [
    noNums.join(''),
    noNums.slice(0, 2).join(''),
    noNums.slice(0, 1).join(''),
    words.filter(x => !small.has(x)).map(x => (/^\d+$/.test(x) ? x : x[0])).join(''),
    noNums.filter(x => !small.has(x)).map(x => x[0]).join(''),
  ];
  // Each main word too: "Legend of Zelda: Tears of the Kingdom" finds zelda.fandom.com.
  if (words.length > 1) short.push(...noNums.filter(x => x.length >= 4));
  for (const s of new Set(short)) {
    if (s.length < 3 || slugs.includes(s)) continue;
    out.push(`https://${s}.fandom.com/api.php`, `https://${s}.wiki.gg/api.php`);
  }
  return [...new Set(out)];
}

// Wikidata (the database behind Wikipedia) often lists a game's wikis.
async function wikidataCandidates(text) {
  try {
    const q = text.trim();
    if (q.length < 3 || /\.[a-z]{2,}/i.test(q)) return [];
    const s = await mw('https://www.wikidata.org/w/api.php',
      { action: 'wbsearchentities', search: q, language: 'en', type: 'item', limit: 5 }, { timeout: 6000 });
    const ids = (s.search || []).filter(r => /game|franchise|series/i.test(r.description || '')).slice(0, 2).map(r => r.id);
    if (!ids.length) return [];
    const e = await mw('https://www.wikidata.org/w/api.php',
      { action: 'wbgetentities', ids: ids.join('|'), props: 'claims' }, { timeout: 6000 });
    const qn = norm(q);
    const out = [];
    for (const ent of Object.values(e.entities || {})) {
      const claims = ent.claims || {};
      for (const c of claims.P6262 || []) { // Fandom article ID, like "minecraft:Minecraft"
        const v = c.mainsnak?.datavalue?.value || '';
        const sub = v.split(':')[0];
        if (!sub || sub.includes('.')) continue; // other languages
        const sn = norm(sub);
        // Only wikis about this game, not general ones like "video-games".
        if (sn.length >= 3 && (qn.startsWith(sn) || sn.startsWith(qn.slice(0, 5)))) out.push(`https://${sub}.fandom.com/api.php`);
      }
      for (const c of claims.P973 || []) { // "described at URL"
        const v = c.mainsnak?.datavalue?.value || '';
        if (/wiki/i.test(v)) out.push(...candidatesFor(v).slice(0, 2));
      }
    }
    return out.slice(0, 12);
  } catch {
    return [];
  }
}

// ---------- search ----------
// "Terraria: hooks" searches only Terraria; anything else searches every wiki.
function parseQuery(q) {
  const m = q.match(/^\s*([^:]{1,40}):\s*(.*)$/s);
  if (m) {
    const p = norm(m[1]);
    if (p) {
      const exact = wikis.filter(w => norm(w.name) === p);
      const starts = wikis.filter(w => norm(w.name).startsWith(p) || norm(w.sitename).startsWith(p));
      const targets = exact.length ? exact : starts;
      if (targets.length) return { targets, term: m[2].trim(), scoped: true };
    }
  }
  return { targets: wikis, term: q.trim(), scoped: false };
}

// Two search boxes share this code: the main Search tab and the Guides tab.
const MODES = {
  search: { input: '#q', chips: '#chips', results: '#results', base: '#/' },
  guides: { input: '#gq', chips: '#gchips', results: '#gresults', base: '#/guides' },
};
const searchCtrl = {};
const searchTimer = {};
async function runSearch(mode = 'search') {
  if (mode === 'guides') return runGuides();
  const q = $('#q').value;
  history.replaceState(null, '', q ? '#/?q=' + encodeURIComponent(q) : '#/');
  renderChips(mode);
  searchCtrl[mode]?.abort();
  const res = $('#results');
  if (!wikis.length) {
    res.innerHTML = `<div class="empty"><b>Your library is empty</b>Add the wikis for the games you play, then search them all from here.<br><a class="pill" href="#/wikis">Add a wiki</a></div>`;
    return;
  }
  const { targets, term, scoped } = parseQuery(q);
  if (!term) {
    res.innerHTML = scoped
      ? `<div class="hint">Type what to look up in ${esc(targets[0].name)}.<br><br><a href="${pageHref(targets[0].id, targets[0].mainpage)}">Open the ${esc(targets[0].name)} main page</a></div>`
      : `<div class="hint">Search all your wikis at once, or tap a game above to search just that one.<br>Tip: type <code>${esc(wikis[0].name)}: something</code> to do the same thing from the keyboard.</div>`;
    return;
  }
  searchCtrl[mode] = new AbortController();
  const { signal } = searchCtrl[mode];
  const limit = targets.length === 1 ? 25 : 6;
  const sections = targets.map(w => ({ w, status: 'loading', items: [] }));
  renderResults(sections, targets.length > 1);
  await Promise.all(sections.map(async s => {
    try {
      const j = await mw(s.w.api, { action: 'query', list: 'search', srsearch: term, srlimit: limit, srprop: 'snippet' }, { signal });
      s.items = j.query?.search || [];
      s.status = 'ok';
    } catch (e) {
      if (signal.aborted) return;
      s.status = 'error';
      s.error = navigator.onLine ? 'Could not reach this wiki.' : 'You are offline.';
    }
    if (!signal.aborted) renderResults(sections, targets.length > 1);
  }));
}

function snippetHtml(s) {
  const d = new DOMParser().parseFromString(`<div>${s || ''}</div>`, 'text/html');
  let out = '';
  for (const n of d.body.firstChild.childNodes) {
    const text = esc(n.textContent);
    out += n.nodeType === 1 && n.classList.contains('searchmatch') ? `<mark>${text}</mark>` : text;
  }
  return out;
}

function renderResults(sections, many, mode = 'search') {
  // Wikis with results first, then ones still loading, then empty ones.
  const rank = s => (s.items.length ? 0 : s.status === 'loading' ? 1 : 2);
  const sorted = many ? [...sections].sort((a, b) => rank(a) - rank(b)) : sections;
  let first = true;
  $(MODES[mode].results).innerHTML = sorted.map(s => {
    let body;
    if (s.status === 'loading') body = `<div class="status">Searching…</div>`;
    else if (s.status === 'error') body = `<div class="status err">${esc(s.error)}</div>`;
    else if (!s.items.length) body = `<div class="status">No matches.</div>`;
    else body = s.items.map(it => {
      const cls = first ? 'item first' : 'item';
      first = false;
      return `<a class="${cls}" href="${pageHref(s.w.id, it.title)}"><div class="grow">
        <div class="title">${esc(it.title)}</div><div class="snip">${snippetHtml(it.snippet)}</div></div></a>`;
    }).join('');
    const more = many && s.items.length >= 6
      ? `<a class="more" href="#" data-scope="${esc(s.w.name)}" data-mode="${mode}">More from ${esc(s.w.name)}</a>` : '';
    return `<div class="group"><div class="group-head"><img class="wiki-icon" src="${esc(s.w.icon)}" alt="" onerror="this.style.visibility='hidden'">${esc(s.w.name)}${more}</div>
      <div class="list">${body}</div></div>`;
  }).join('');
}

function renderChips(mode = 'search') {
  const { targets, scoped } = parseQuery($(MODES[mode].input).value);
  const box = $(MODES[mode].chips);
  if (!wikis.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<button class="chip ${scoped ? '' : 'on'}" data-scope="" data-mode="${mode}">All wikis</button>` +
    wikis.map(w => `<button class="chip ${scoped && targets.includes(w) ? 'on' : ''}" data-scope="${esc(w.name)}" data-mode="${mode}">
      <img src="${esc(w.icon)}" alt="" onerror="this.remove()">${esc(w.name)}</button>`).join('');
}

function setScope(name, mode = 'search') {
  const input = $(MODES[mode].input);
  const { term } = parseQuery(input.value);
  input.value = name ? `${name}: ${term}` : term;
  input.focus();
  runSearch(mode);
}

// ---------- guides ----------
const GUIDE_WORDS = /guide|walkthrough|tutorial|strateg|mission|quest|how to|tips/i;

// Some wikis keep guides in their own section (Terraria has "Guide:", Minecraft has "Tutorial:").
async function guideNamespaces(w, signal) {
  if (w.guideNs) return w.guideNs;
  try {
    const j = await mw(w.api, { action: 'query', meta: 'siteinfo', siprop: 'namespaces' }, { signal });
    w.guideNs = Object.values(j.query.namespaces)
      .filter(n => n.id > 0 && n.id % 2 === 0 && /guide|walkthrough|tutorial|strateg/i.test(n.name)).map(n => n.id);
    if (wikiById(w.id)) saveWikis();
    return w.guideNs;
  } catch {
    return [];
  }
}

async function findGuides(w, term, limit, signal) {
  const ns = await guideNamespaces(w, signal);
  const search = (srsearch, extra = {}) => mw(w.api,
    { action: 'query', list: 'search', srsearch, srlimit: limit, srprop: 'snippet', ...extra }, { signal })
    .then(j => j.query?.search || []).catch(e => { if (signal.aborted) throw e; return []; });
  const jobs = [];
  if (ns.length) {
    jobs.push(term
      ? search(term, { srnamespace: ns.join('|') })
      : mw(w.api, { action: 'query', list: 'allpages', apnamespace: ns[0], aplimit: limit, apfilterredir: 'nonredirects' }, { signal })
        .then(j => (j.query?.allpages || []).map(p => ({ title: p.title, snippet: '' }))).catch(() => []));
  }
  jobs.push(search(`intitle:walkthrough ${term}`.trim()), search(`intitle:guide ${term}`.trim()));
  // Plain search too, keeping only results that read like guides (Fandom has mission walkthroughs this way).
  if (term) jobs.push(search(`${term} walkthrough`).then(r => r.filter(x => GUIDE_WORDS.test(x.title + ' ' + x.snippet))));
  const lists = await Promise.all(jobs);
  const seen = new Set();
  const out = [];
  for (const it of lists.flat()) {
    if (seen.has(it.title) || /\/[a-z]{2}(-[a-z]+)?$/.test(it.title)) continue; // skip duplicates and translations like "Guide/ja"
    seen.add(it.title);
    out.push(it);
  }
  return out.slice(0, limit);
}

async function runGuides() {
  const mode = 'guides';
  const q = $('#gq').value;
  history.replaceState(null, '', q ? '#/guides?q=' + encodeURIComponent(q) : '#/guides');
  renderChips(mode);
  searchCtrl[mode]?.abort();
  const res = $('#gresults');
  const { targets, term, scoped } = parseQuery(q);
  renderLinkOuts(scoped ? targets[0].name : '', term);
  if (!wikis.length) {
    res.innerHTML = `<div class="hint">Add a wiki to search its guides and walkthroughs here. The links above work without one.</div>`;
    return;
  }
  if (!term && !scoped) {
    res.innerHTML = `<div class="hint">Search for guides and walkthroughs on your wikis, like <code>${esc(wikis[0].name)}: bosses</code>. Tap a game to see its guides.</div>`;
    return;
  }
  searchCtrl[mode] = new AbortController();
  const { signal } = searchCtrl[mode];
  const limit = targets.length === 1 ? 25 : 6;
  const sections = targets.map(w => ({ w, status: 'loading', items: [] }));
  renderResults(sections, targets.length > 1, mode);
  await Promise.all(sections.map(async s => {
    try {
      s.items = await findGuides(s.w, term, limit, signal);
      s.status = 'ok';
    } catch {
      if (signal.aborted) return;
      s.status = 'error';
      s.error = navigator.onLine ? 'Could not reach this wiki.' : 'You are offline.';
    }
    if (!signal.aborted) renderResults(sections, targets.length > 1, mode);
  }));
}

// Big guide sites can't be shown inside the app, so these open a search there.
function renderLinkOuts(game, term) {
  const box = $('#glinks');
  const words = [game, term].filter(Boolean).join(' ');
  if (!words) { box.innerHTML = ''; return; }
  const enc = encodeURIComponent;
  const links = [
    ['GameFAQs', `https://gamefaqs.gamespot.com/search?game=${enc(game || term)}`],
    ['YouTube', `https://www.youtube.com/results?search_query=${enc(words + ' guide')}`],
    ['Reddit', `https://www.reddit.com/search/?q=${enc(words)}`],
    ['Steam guides', `https://www.google.com/search?q=${enc(words + ' guide site:steamcommunity.com/sharedfiles')}`],
  ];
  box.innerHTML = `<div class="group-head">Search “${esc(words)}” on</div><div class="chips">` +
    links.map(([n, u]) => `<a class="chip" href="${esc(u)}" target="_blank" rel="noopener">${n} ↗</a>`).join('') + '</div>';
}

// ---------- reading a page ----------
const pageHref = (wikiId, title) => `#/page/${encodeURIComponent(wikiId)}/${encodeURIComponent(title)}`;

function pageUrl(w, title) {
  const t = encodeURIComponent(title.replace(/ /g, '_')).replace(/%3A/g, ':').replace(/%2F/g, '/');
  return w.server + w.articlepath.replace('$1', t);
}

function siteCss(w) {
  return `${w.server}${w.scriptpath}/load.php?lang=${encodeURIComponent(w.lang || 'en')}&modules=site.styles&only=styles&skin=vector`;
}

// Clean up a wiki page so it is safe and works inside the app.
function processHtml(html, w) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const base = w.server + '/';
  const host = new URL(w.server).host;
  const prefix = w.articlepath.split('$1')[0];

  doc.querySelectorAll('script,iframe,object,embed,form,link,meta,base,noscript').forEach(e => e.remove());
  for (const el of doc.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name)) el.removeAttribute(a.name);
      else if (/^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    }
  }
  for (const img of doc.querySelectorAll('img')) {
    const real = img.getAttribute('data-src') || img.getAttribute('data-lazy-src');
    if (real) img.setAttribute('src', real);
    img.setAttribute('src', absUrl(img.getAttribute('src'), base));
    const ss = img.getAttribute('srcset');
    if (ss) {
      img.setAttribute('srcset', ss.split(',').map(p => {
        const [u, d] = p.trim().split(/\s+/);
        return absUrl(u, base) + (d ? ' ' + d : '');
      }).join(', '));
    }
    img.removeAttribute('data-src');
    img.classList.remove('lazyload');
    img.setAttribute('loading', 'lazy');
  }
  for (const a of doc.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (href.startsWith('#')) { a.dataset.anchor = decodeURIComponent(href.slice(1)); continue; }
    if (a.classList.contains('new')) { a.removeAttribute('href'); continue; } // page doesn't exist yet
    let url;
    try { url = new URL(href, base); } catch { a.removeAttribute('href'); continue; }
    if (url.host === host && url.pathname.startsWith(prefix) && !url.search) {
      const title = decodeURIComponent(url.pathname.slice(prefix.length)).replace(/_/g, ' ');
      a.setAttribute('href', pageHref(w.id, title + (url.hash ? decodeURIComponent(url.hash) : '')));
    } else {
      a.setAttribute('href', url.href);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener');
    }
  }
  for (const t of doc.querySelectorAll('table')) {
    if (t.parentElement.closest('table')) continue;
    const wrap = doc.createElement('div');
    wrap.className = 'gw-scroll';
    t.replaceWith(wrap);
    wrap.append(t);
  }
  return doc.body.innerHTML;
}

const PAGE_BASE_CSS = `
  :host { display: block; }
  .gw-page { padding: 14px 16px 30px; font: 15px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #202122; overflow-wrap: break-word; }
  .gw-page a { color: #0b63c7; text-decoration: none; }
  .gw-page a:not([href]) { color: inherit; }
  .gw-page h2, .gw-page h3 { margin: 1.2em 0 .4em; line-height: 1.25; }
  .gw-page h2 { border-bottom: 1px solid #ddd; padding-bottom: 4px; font-size: 1.35em; }
  .gw-page table { border-collapse: collapse; }
  .gw-page .wikitable { background: #f8f9fa; border: 1px solid #a2a9b1; }
  .gw-page .wikitable > * > tr > th, .gw-page .wikitable > * > tr > td { border: 1px solid #a2a9b1; padding: .25em .5em; }
  .gw-page .wikitable > * > tr > th { background: #eaecf0; }
  .gw-page .thumbinner { border: 1px solid #ddd; padding: 4px; background: #f8f9fa; font-size: 92%; }
  .gw-page .tright, .gw-page .floatright { float: right; clear: right; margin: 0 0 .6em 1em; }
  .gw-page .tleft, .gw-page .floatleft { float: left; clear: left; margin: 0 1em .6em 0; }
  .gw-page aside.portable-infobox { float: right; clear: right; width: 270px; margin: 0 0 1em 1em; background: #f4f5f7; border: 1px solid #ddd; border-radius: 8px; padding: 8px; font-size: 14px; }
  .gw-page .pi-title { font-size: 1.15em; font-weight: 700; text-align: center; margin: 4px 0 8px; }
  .gw-page .pi-data { display: flex; gap: 8px; padding: 4px 2px; border-top: 1px solid #e2e4e8; }
  .gw-page .pi-data-label { flex: 0 0 40%; font-weight: 600; margin: 0; }
  .gw-page .pi-data-value { flex: 1; }
  .gw-page .pi-image img { display: block; margin: 0 auto; }
  .gw-page .pi-header { font-weight: 700; background: #e6e8ec; text-align: center; padding: 3px; margin: 6px 0 0; }
  .gw-page .infobox { font-size: 14px; }
  .gw-page #toc, .gw-page .toc { display: inline-block; background: #f8f9fa; border: 1px solid #ddd; padding: 6px 14px; border-radius: 6px; font-size: 14px; }
  .gw-page .toc ul, .gw-page #toc ul { list-style: none; padding-left: 1em; margin: 0; }
  .gw-saved-note { background: #fff7d6; color: #6b5300; padding: 8px 12px; border-radius: 8px; margin-bottom: 12px; font-size: 14px; }
  .gw-status { padding: 30px 16px; color: #555; text-align: center; font: 15px system-ui, sans-serif; }
`;
// Applied after the wiki's own styles so the page always fits the screen.
const PAGE_FIX_CSS = `
  .gw-page img { max-width: 100%; height: auto; }
  .gw-scroll { overflow-x: auto; max-width: 100%; }
  .gw-page .mw-editsection, .gw-page .navbox, .gw-page .mw-empty-elt, .gw-page .catlinks { display: none !important; }
  @media (max-width: 600px) {
    .gw-page .infobox, .gw-page aside.portable-infobox, .gw-page .tright, .gw-page .floatright { float: none !important; margin: 0 auto 1em !important; width: auto !important; max-width: 100% !important; }
  }
`;

let pageToken = 0;
let current = null; // the page on screen

function pageRoot() {
  const host = $('#page-body');
  if (!host.shadowRoot) {
    const root = host.attachShadow({ mode: 'open' });
    root.addEventListener('click', e => {
      const a = e.target.closest('a');
      if (a?.dataset.anchor !== undefined) {
        e.preventDefault();
        scrollToAnchor(a.dataset.anchor);
      } else if (a?.getAttribute('href')?.startsWith('#/page/') && current?.offline && !navigator.onLine) {
        e.preventDefault();
        toast('You are offline. Only saved favorites can be opened.');
      }
    });
  }
  return host.shadowRoot;
}

function scrollToAnchor(id) {
  if (!id) return;
  const root = pageRoot();
  const el = root.getElementById(id) || root.getElementById(id.replace(/ /g, '_'));
  if (el) {
    const y = el.getBoundingClientRect().top + window.scrollY - 70;
    window.scrollTo({ top: y, behavior: 'smooth' });
  }
}

async function openPage(wikiId, fullTitle) {
  const token = ++pageToken;
  const [title, anchor] = splitAnchor(fullTitle);
  let w = wikiById(wikiId);
  let saved = await favs.get(favKey(wikiId, title)).catch(() => null);
  if (!w && saved) w = saved.wiki;
  const root = pageRoot();
  window.scrollTo(0, 0);
  $('#page-title').textContent = title;
  $('#page-note').textContent = '';
  $('#page-wiki').textContent = w ? w.name : '';
  updateStar(favKeys.has(favKey(wikiId, title)));
  if (!w) {
    $('#on-wiki').removeAttribute('href');
    root.innerHTML = `<div class="gw-status">This wiki isn't in your list anymore.</div>`;
    return;
  }
  $('#on-wiki').href = pageUrl(w, title);
  root.innerHTML = `<style>${PAGE_BASE_CSS}</style><div class="gw-status">Loading…</div>`;

  let html, realTitle = title, offline = false;
  try {
    if (!navigator.onLine && saved) throw new Error('offline');
    const j = await mw(w.api, {
      action: 'parse', page: title, prop: 'text|displaytitle', redirects: 1,
      disableeditsection: 1, disablelimitreport: 1,
    }, { timeout: 15000 });
    html = processHtml(j.parse.text, w);
    realTitle = j.parse.title;
    if (realTitle !== title) saved = await favs.get(favKey(wikiId, realTitle)).catch(() => null);
  } catch (e) {
    if (token !== pageToken) return;
    if (saved) {
      html = saved.html;
      offline = true;
    } else {
      const msg = /missingtitle|doesn't exist/i.test(e.message) ? 'This page does not exist on the wiki.'
        : navigator.onLine ? 'Could not load this page. ' + esc(e.message) : 'You are offline, and this page is not saved.';
      root.innerHTML = `<style>${PAGE_BASE_CSS}</style><div class="gw-status">${msg}</div>`;
      return;
    }
  }
  if (token !== pageToken) return;

  current = { wikiId, wiki: w, title: realTitle, html, offline };
  $('#page-title').textContent = realTitle;
  $('#on-wiki').href = pageUrl(w, realTitle);
  updateStar(favKeys.has(favKey(wikiId, realTitle)));
  if (offline) $('#page-note').textContent = `Saved copy from ${new Date(saved.savedAt).toLocaleDateString()}`;
  root.innerHTML = `<style>${PAGE_BASE_CSS}</style><link rel="stylesheet" href="${esc(siteCss(w))}"><style>${PAGE_FIX_CSS}</style>
    <article class="gw-page mw-body-content">${html}</article>`;
  if (anchor) setTimeout(() => scrollToAnchor(anchor), 50);
}

function splitAnchor(t) {
  const i = t.indexOf('#');
  return i < 0 ? [t, ''] : [t.slice(0, i), t.slice(i + 1)];
}

function updateStar(on) {
  const b = $('#star');
  b.textContent = on ? '★' : '☆';
  b.classList.toggle('on', on);
  b.setAttribute('aria-label', on ? 'Remove from favorites' : 'Save to favorites');
}

async function toggleFavorite() {
  if (!current) return;
  const { wikiId, wiki, title, html } = current;
  const key = favKey(wikiId, title);
  if (favKeys.has(key)) {
    await favs.del(key);
    favKeys.delete(key);
    updateStar(false);
    toast('Removed from favorites');
    return;
  }
  // Keep one image size per picture so the saved copy can show it offline.
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('img[srcset]').forEach(i => i.removeAttribute('srcset'));
  const images = [...new Set([...doc.querySelectorAll('img')].map(i => i.getAttribute('src')).filter(Boolean))];
  await favs.put({
    key, wikiId, title, html: doc.body.innerHTML, savedAt: Date.now(),
    wiki: { ...wiki },
  });
  favKeys.add(key);
  updateStar(true);
  toast('Saved. It will work offline too.');
  navigator.storage?.persist?.();
  saveForOffline([siteCss(wiki), ...images.slice(0, 80)]);
}

async function saveForOffline(urls) {
  if (!('caches' in window)) return;
  const c = await caches.open('gw-offline');
  for (const u of urls) {
    try {
      if (await c.match(u)) continue;
      const r = await fetch(u, { mode: 'no-cors' });
      await c.put(u, r);
    } catch { /* skip anything that fails */ }
  }
}

// ---------- favorites screen ----------
async function renderFavs() {
  const box = $('#favs');
  const all = await favs.all().catch(() => []);
  if (!all.length) {
    box.innerHTML = `<div class="empty"><b>No favorites yet</b>Open any page and tap the ☆ star to keep it here. Saved pages work offline.</div>`;
    return;
  }
  const groups = new Map();
  for (const f of all.sort((a, b) => a.title.localeCompare(b.title))) {
    if (!groups.has(f.wikiId)) groups.set(f.wikiId, []);
    groups.get(f.wikiId).push(f);
  }
  box.innerHTML = [...groups.values()].map(list => {
    const w = wikiById(list[0].wikiId) || list[0].wiki;
    return `<div class="group"><div class="group-head"><img class="wiki-icon" src="${esc(w.icon)}" alt="" onerror="this.style.visibility='hidden'">${esc(w.name)}</div>
      <div class="list">${list.map(f => `<div class="item"><a class="grow title" style="color:inherit;text-decoration:none" href="${pageHref(f.wikiId, f.title)}">${esc(f.title)}</a>
        <button class="x" data-unfav="${esc(f.key)}" aria-label="Remove">✕</button></div>`).join('')}</div></div>`;
  }).join('');
}

// ---------- my wikis screen ----------
function renderMyWikis() {
  const box = $('#my-wikis');
  if (!wikis.length) {
    box.innerHTML = `<div class="hint">No wikis yet. Type a game below, like <code>Terraria</code> or <code>Minecraft</code>, or paste a link to any wiki.</div>`;
    return;
  }
  box.innerHTML = `<div class="list">${wikis.map(w => `<div class="item">
      <img class="wiki-icon" src="${esc(w.icon)}" alt="" onerror="this.style.visibility='hidden'">
      <div class="grow"><div class="title">${esc(w.name)}</div><div class="snip">${esc(w.sitename)} · ${esc(new URL(w.server).host)}</div></div>
      <div class="actions"><button class="x" data-rename="${esc(w.id)}" aria-label="Rename">✎</button><button class="x" data-remove="${esc(w.id)}" aria-label="Remove">✕</button></div>
    </div>`).join('')}</div>
    <div class="hint">The name is what you type before the colon when searching, like <code>${esc(wikis[0].name)}: hooks</code>. Tap ✎ to shorten it.</div>`;
}

let found = [];
let findToken = 0;
async function findWikis(text) {
  const token = ++findToken;
  found = [];
  const box = $('#add-results');
  const cands = candidatesFor(text);
  const known = new Set(DIRECTORY.map(d => d.api));
  const isUrl = /\.[a-z]{2,}/i.test(text) && !/\s/.test(text.trim());
  const keyWords = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’]/g, '')
    .split(/[^a-z0-9]+/).filter(x => x.length >= 3 && !['the', 'and', 'wiki'].includes(x));
  if (!cands.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="status">Looking for wikis…</div>`;
  const seen = new Set();
  const tried = new Set();
  const check = async (c, trusted) => {
    if (tried.has(c)) return;
    tried.add(c);
    const w = await probe(c);
    // Skip nearly empty wikis (abandoned copies) so the real one stands out.
    if (token !== findToken || !w || seen.has(w.id) || w.articles < 20) return;
    // Guessed addresses can land on unrelated wikis, so the name must share a word with the search.
    const hay = norm(w.sitename + ' ' + new URL(w.server).host);
    w.score = keyWords.filter(k => hay.includes(k)).length;
    if (!trusted && !isUrl && !w.score) return;
    if (trusted) w.score += 2;
    seen.add(w.id);
    found.push(w);
    found.sort((a, b) => b.score - a.score || b.articles - a.articles);
    renderFound(true);
  };
  await Promise.all([
    ...cands.map(c => check(c, known.has(c))),
    wikidataCandidates(text).then(extra => Promise.all(extra.map(c => check(c, true)))),
  ]);
  if (token === findToken) renderFound(false);
}

function renderFound(stillLooking) {
  const box = $('#add-results');
  if (!found.length) {
    box.innerHTML = stillLooking ? `<div class="status">Looking for wikis…</div>`
      : `<div class="status">No wiki found with that name. Try a different spelling, or paste the wiki's web address (for example from your browser).</div>`;
    return;
  }
  box.innerHTML = `<div class="list">${found.map((w, i) => {
    const added = !!wikiById(w.id);
    return `<div class="item"><img class="wiki-icon" src="${esc(w.icon)}" alt="" onerror="this.style.visibility='hidden'">
      <div class="grow"><div class="title">${esc(w.sitename)}</div>
      <div class="snip">${esc(new URL(w.server).host)} · ${w.articles.toLocaleString()} pages</div></div>
      <button class="pill ${added ? 'ghost' : ''}" data-add="${i}" ${added ? 'disabled' : ''}>${added ? 'Added' : 'Add'}</button></div>`;
  }).join('')}</div>${stillLooking ? `<div class="status">Still looking…</div>` : ''}`;
}

// ---------- navigation ----------
let navCount = 0;
function route() {
  const h = location.hash || '#/';
  const views = { search: '#view-search', guides: '#view-guides', page: '#view-page', favs: '#view-favs', wikis: '#view-wikis' };
  let tab = 'search';
  if (h.startsWith('#/page/')) {
    const [, , id, title] = h.split('/');
    tab = 'page';
    openPage(decodeURIComponent(id), decodeURIComponent(title || ''));
  } else if (h.startsWith('#/guides')) {
    tab = 'guides';
    const q = new URLSearchParams(h.split('?')[1] || '').get('q');
    if (q !== null && q !== $('#gq').value) $('#gq').value = q;
    runGuides();
  } else if (h.startsWith('#/favs')) {
    tab = 'favs';
    renderFavs();
  } else if (h.startsWith('#/wikis')) {
    tab = 'wikis';
    renderMyWikis();
  } else {
    const q = new URLSearchParams(h.split('?')[1] || '').get('q');
    if (q !== null && q !== $('#q').value) $('#q').value = q;
    runSearch();
  }
  for (const [k, sel] of Object.entries(views)) $(sel).hidden = k !== tab;
  document.querySelectorAll('.tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
  if (tab !== 'page') window.scrollTo(0, 0);
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

// ---------- wiring ----------
for (const [mode, m] of Object.entries(MODES)) {
  $(m.input).addEventListener('input', () => {
    clearTimeout(searchTimer[mode]);
    searchTimer[mode] = setTimeout(() => runSearch(mode), mode === 'guides' ? 350 : 220);
  });
  $(m.input).addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = $(m.results + ' a.item');
      if (first) location.hash = first.getAttribute('href');
      else { clearTimeout(searchTimer[mode]); runSearch(mode); }
    }
  });
}
document.addEventListener('click', e => {
  const scope = e.target.closest('[data-scope]');
  if (scope) { e.preventDefault(); setScope(scope.dataset.scope, scope.dataset.mode || 'search'); return; }

  const add = e.target.closest('[data-add]');
  if (add) {
    const w = found[+add.dataset.add];
    if (w && !wikiById(w.id)) {
      // Keep shortcut names unique so "Name:" searches stay clear.
      let name = w.name, n = 2;
      while (wikis.some(x => norm(x.name) === norm(name))) name = `${w.name} ${n++}`;
      wikis.push({ ...w, name });
      saveWikis();
      renderMyWikis();
      renderFound(false);
      toast(`Added ${name}`);
    }
    return;
  }
  const rm = e.target.closest('[data-remove]');
  if (rm) {
    const w = wikiById(rm.dataset.remove);
    if (w && confirm(`Remove ${w.name} from your wikis? Your saved favorites from it stay.`)) {
      wikis = wikis.filter(x => x !== w);
      saveWikis();
      renderMyWikis();
    }
    return;
  }
  const rn = e.target.closest('[data-rename]');
  if (rn) {
    const w = wikiById(rn.dataset.rename);
    const name = w && prompt('Short name for searching (what you type before the colon):', w.name);
    if (name && name.trim() && !name.includes(':')) {
      w.name = name.trim();
      saveWikis();
      renderMyWikis();
    }
    return;
  }
  const un = e.target.closest('[data-unfav]');
  if (un) {
    favs.del(un.dataset.unfav).then(() => { favKeys.delete(un.dataset.unfav); renderFavs(); });
  }
});
$('#add-form').addEventListener('submit', e => {
  e.preventDefault();
  findWikis($('#add-q').value);
});
$('#star').addEventListener('click', toggleFavorite);
$('#back').addEventListener('click', () => {
  if (navCount > 1) history.back();
  else location.hash = '#/';
});
window.addEventListener('hashchange', () => { navCount++; route(); });

let installEvent;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installEvent = e;
  $('#install').hidden = false;
});
$('#install').addEventListener('click', async () => {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice;
  installEvent = null;
  $('#install').hidden = true;
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

favs.all().then(all => { favKeys = new Set(all.map(f => f.key)); }).catch(() => {}).finally(route);
