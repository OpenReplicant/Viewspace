// Substrate's desktop: an integration point (S-271) that opens two kinds of window. A product's view: a ui:// resource of
// its MCP server, shown as an MCP Apps host shows one (D3). A web UI: an existing program's own page on its own loopback
// origin (apps.json: the agent's terminal, Cognee's UI), shown in a frame as it is. Home shows one card per part with its
// windows; a window opens docked in the workspace (Dockview), the first filling it, the second split beside it,
// later ones as tabs. Floating stays available through Dockview's own controls but is never the default. The layout is
// Dockview's JSON, kept in localStorage and readable/settable as window.desktop.layout (an agent may propose one);
// the Developer drawer shows it, the servers and the bridge's log. Alpine's CSP build, no inline script or style.
// Ported in spirit from the Knowledge Kernel's desktop shell (repos/kernel modules/ui/web, Apache-2.0).
//
// Each server in servers.json is an MCP server on this origin (Streamable HTTP). A view is one of its ui:// resources;
// opening one makes a Dockview panel holding a sandboxed iframe (bridge.js).
import Alpine from './vendor/alpine-csp-3.17.5.esm.min.js';
import { createDockview, themeDark, themeLight } from './vendor/dockview-core-8.6.2.esm.min.js';
import { McpClient, APP_MIME } from './js/mcp-client.js';
import { ViewHost } from './js/bridge.js';
import { viewUri, uiMeta, cleanOrigin, isObj, styleVariables } from './js/bridge-core.js';
import { LAYOUT_KEY, MIN_SIZE, layoutProblems, placeNewView } from './js/layout.js';

// What each product is, in a line, and what its views show. servers.json may override any of it per server
// (`title`, `about`, `viewTitles`), so another composition can describe its own servers.
const PRODUCTS = {
  cascode: { title: 'Cascode', about: 'Fast decisions that learn: System 1 skills, and when they escalate to System 2 or to you.',
             viewTitles: { 'ui://cascode/skills': 'Skills' } },
  graphboard: { title: 'graphboard', about: 'Memory and knowledge as a graph: what the agent remembers, with its sources.',
                viewTitles: { 'ui://graphboard/board': 'Memory graph' } },
  morphogen: { title: 'Morphogen', about: 'Measures and judges changes, so the agent never grades its own work.' },
  fixture: { title: 'Fixture', about: 'A test server with one view (desktop/dev/fixture_server.py).' },
};
const START_HINT = 'Start it with scripts/desktop.sh, which starts all three products and this page.';
// The web UIs it opens as windows (apps.json: [{name, url, title?, about?}]), in words.
const APPS = {
  agent: { title: 'Agent', window: 'Terminal',
           about: 'The agent you talk to, in its terminal: the same session as the terminal scripts/start.sh opened, so both are one conversation. Shown once start.sh has started it.' },
  cloudcli: { title: 'CloudCLI', window: 'Sessions',
              about: 'The agent\'s sessions to read: each conversation with its tool calls, model and tokens, and its folder. Read only: talk to the agent in its Terminal. Create its one account the first time.' },
  cognee: { title: 'Cognee', window: 'Cognee',
            about: 'The memory engine\'s own UI: its datasets, graph and search. Sign in as default_user@example.com with COGNEE_PASSWORD.' },
};
// The cards' order on Home; parts not named here follow.
const ORDER = ['agent', 'cloudcli', 'cascode', 'graphboard', 'cognee', 'morphogen'];
const rank = n => { const i = ORDER.indexOf(n); return i < 0 ? ORDER.length : i; };

const servers = new Map();   // name -> {name, title, about, viewTitles, client, ready, views, tools, state, error}
const apps = new Map();      // name -> {name, title, about, window, url}
const hosts = new Set();     // the open views' ViewHosts (for theme changes)
let dock = null;
let sandboxOrigin = null;
let restoring = false;
// Resolved once servers.json has been read: a view restored from the saved layout waits for it, so it finds its server.
let listed;
const serversListed = new Promise(r => { listed = r; });
const audit = [];
let auditCount = 0;

const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } };
const stored = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const theme = () => (darkQuery && darkQuery.matches ? 'dark' : 'light');
// The desktop's own palette, as the MCP Apps standard variables (style.css defines them for both themes).
const hostStyles = () => {
  const cs = getComputedStyle(document.documentElement);
  return { variables: styleVariables(k => cs.getPropertyValue(k)) };
};

function onAudit(entry) {
  entry.n = ++auditCount;
  audit.push(entry);
  if (audit.length > 500) audit.shift();
  console.debug('[view]', entry);
}

const requiredArgs = tool => (isObj(tool.inputSchema) && Array.isArray(tool.inputSchema.required)) ? tool.inputSchema.required : [];

// What a server offers: its listed ui:// resources, plus any ui:// a tool links to (UI-only resources may go unlisted).
function collectViews(server, resources, tools) {
  const views = new Map();
  const titled = (uri, fallback) => server.viewTitles[uri] || fallback || uri;
  for (const r of resources) {
    if (typeof r.uri === 'string' && r.uri.startsWith('ui://') && r.mimeType === APP_MIME) {
      views.set(r.uri, { key: `${server.name}|${r.uri}`, server: server.name, uri: r.uri, title: titled(r.uri, r.title || r.name),
                         description: r.description || '', meta: r._meta, tools: [] });
    }
  }
  for (const t of tools) {
    const uri = viewUri(t);
    if (!uri) continue;
    if (!views.has(uri)) views.set(uri, { key: `${server.name}|${uri}`, server: server.name, uri, title: titled(uri, t.title || t.name), description: '', tools: [] });
    views.get(uri).tools.push(t);
  }
  return views;
}

async function connect(server) {
  const [tools, resources] = await Promise.all([
    server.client.listTools(),
    server.client.listResources().catch(() => []),   // resources/list is optional for a server that has only tool-linked views
  ]);
  server.tools = tools;
  server.views = collectViews(server, resources, tools);
}

// An app's URL, when it is an absolute http(s) URL; the page's CSP frame-src (Caddy) still decides what may load.
function appUrl(u) {
  try { const url = new URL(u); return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : null; } catch (e) { return null; }
}

// The tool whose result the view is shown with when it is opened: one the model may use, read-only, with no required
// input. Anything else is not called on open (opening a view must not have side effects).
function openingTool(view) {
  return view.tools.find(t => {
    const vis = uiMeta(t).visibility;
    const model = vis === undefined || (Array.isArray(vis) && vis.includes('model'));
    return model && !!t.annotations && t.annotations.readOnlyHint === true && requiredArgs(t).length === 0;
  }) || null;
}

const decode = c => c.text !== undefined ? c.text : new TextDecoder().decode(Uint8Array.from(atob(c.blob || ''), ch => ch.charCodeAt(0)));

function message(el, text, bad = false) {
  el.replaceChildren(Object.assign(document.createElement('p'), { className: bad ? 'msg bad' : 'msg', textContent: text }));
}

// A web UI's window: its own page in a frame, on its own origin. Sandboxed so it cannot navigate the desktop away; it keeps
// its own origin (allow-same-origin: its own cookies and storage, which its login needs), and may open tabs.
function webPanel() {
  const element = document.createElement('div');
  element.className = 'view-panel';
  let gone = false;
  async function load(params) {
    message(element, 'Opening…');
    await serversListed;
    if (gone) return;
    const app = apps.get(params.app);
    if (!app) return message(element, `This window is "${params.app}", which this desktop does not offer (apps.json).`, true);
    const frame = document.createElement('iframe');
    frame.className = 'web-frame';
    frame.title = app.title;
    frame.src = app.url;
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals');
    frame.setAttribute('allow', 'clipboard-read; clipboard-write');
    element.replaceChildren(frame);
  }
  return { element, init(p) { load(p.params || {}); }, dispose() { gone = true; } };
}

// One Dockview panel's content. params: {server, uri, product}.
function viewPanel() {
  const element = document.createElement('div');
  element.className = 'view-panel';
  let host = null, observer = null, gone = false;
  async function load(params) {
    message(element, 'Opening…');
    await serversListed;
    if (gone) return;
    const server = servers.get(params.server);
    if (!server) return message(element, `This view belongs to "${params.server}", which this desktop does not connect to (servers.json).`, true);
    if (!sandboxOrigin) return message(element, 'Views cannot be shown: config.json has no sandbox origin. See desktop/README.md.', true);
    try { await server.ready; } catch (e) { return message(element, `${server.title} is not running, so this view cannot load. ${START_HINT}`, true); }
    const view = server.views.get(params.uri);
    if (!view) return message(element, `${server.title} no longer offers this view (${params.uri}).`, true);
    let res;
    try { res = (await server.client.readResource(view.uri)).contents[0]; }
    catch (e) { return message(element, `${server.title} could not send this view: ${e.message}`, true); }
    if (gone) return;
    if (!res || res.mimeType !== APP_MIME) return message(element, `${view.uri} is not an MCP App view (${res && res.mimeType}).`, true);
    const tool = openingTool(view);
    element.replaceChildren();
    host = new ViewHost({
      container: element, sandboxOrigin, client: server.client, serverName: server.name,
      resource: { uri: view.uri, html: decode(res), meta: res._meta || view.meta, title: view.title },
      tools: () => server.tools, tool: tool || undefined, toolArgs: {},
      toolResult: tool ? server.client.callTool(tool.name, {}) : undefined,
      theme: theme(), styles: hostStyles, onAudit,
    }).start();
    hosts.add(host);
    observer = new ResizeObserver(debounce(() => host && host.contextChanged(), 150));
    observer.observe(element);
  }
  return {
    element,
    init(p) { load(p.params || {}); },
    dispose() { gone = true; if (observer) observer.disconnect(); if (host) { hosts.delete(host); host.dispose('panel closed'); } },
  };
}

// A tab that says what the view shows, with its product as a small badge. Dockview's default tab classes are kept,
// so dragging, the active state and the close button behave as Dockview's own.
function viewTab() {
  const element = document.createElement('div');
  element.className = 'dv-default-tab';
  const content = document.createElement('div');
  content.className = 'dv-default-tab-content vtab-content';
  const title = Object.assign(document.createElement('span'), { className: 'vtab-title' });
  const badge = Object.assign(document.createElement('span'), { className: 'vtab-badge' });
  content.append(title, badge);
  const action = document.createElement('div');
  action.className = 'dv-default-tab-action';
  action.setAttribute('role', 'button');
  action.setAttribute('tabindex', '0');   // reachable from the keyboard: Tab from the view's tab, then Enter or Space
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', '11'); svg.setAttribute('height', '11'); svg.setAttribute('viewBox', '0 0 11 11'); svg.setAttribute('aria-hidden', 'true');
  const x = document.createElementNS(NS, 'path');
  x.setAttribute('d', 'M1.5 1.5l8 8M9.5 1.5l-8 8'); x.setAttribute('stroke', 'currentColor'); x.setAttribute('stroke-width', '1.4'); x.setAttribute('fill', 'none');
  svg.append(x); action.append(svg);
  element.append(content, action);
  const subs = [];
  const render = t => { title.textContent = t || ''; action.setAttribute('aria-label', `Close ${t || 'view'}`); };
  return {
    element,
    init(p) {
      render(p.title);
      badge.textContent = (p.params && p.params.product) || '';
      subs.push(p.api.onDidTitleChange(e => render(e.title)));
      action.addEventListener('pointerdown', e => e.preventDefault());
      action.addEventListener('click', e => { e.preventDefault(); p.api.close(); });
      action.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); p.api.close(); } });
    },
    dispose() { subs.forEach(s => s.dispose()); },
  };
}

// The groups now in the workspace, with their size and where they sit.
const groups = () => dock.groups.map(g => ({ id: g.id, location: g.api.location.type, width: Math.round(g.api.width),
                                              height: Math.round(g.api.height), panels: g.panels.map(p => p.id) }));

// Apply a layout only when its JSON is sound and, once applied, every group is big enough to read; otherwise go back
// to the empty workspace (Home). Returns the problems found (empty when applied).
function applyLayout(json) {
  const problems = layoutProblems(json);
  if (!problems.length) {
    restoring = true;
    try {
      dock.fromJSON(json);
      for (const g of groups()) {
        if (g.location === 'popout') problems.push('popout windows are not restored');
        // 0 means not laid out yet (the page is still hidden): the JSON check above covers that case
        else if ((g.width > 0 && g.width < MIN_SIZE.width) || (g.height > 0 && g.height < MIN_SIZE.height)) problems.push(`a ${g.location} group of ${g.width}x${g.height} is too small`);
      }
    } catch (e) { problems.push(e.message); }
    if (problems.length) dock.clear();
    restoring = false;
  }
  return problems;
}

// onRestored: called once the saved layout (if any) has been put back, so the page can show the views it holds.
function mountDock(onRestored) {
  const el = document.getElementById('dock');
  dock = createDockview(el, {
    theme: theme() === 'dark' ? themeDark : themeLight,
    defaultRenderer: 'always',   // keep each panel's iframe in place when panels are moved (re-parenting reloads a frame)
    createComponent: o => (o.name === 'web' ? webPanel() : viewPanel()),
    defaultTabComponent: 'viewTab',
    createTabComponent: o => (o.name === 'viewTab' ? viewTab() : undefined),
  });
  const save = debounce(() => { if (!restoring) store(LAYOUT_KEY, dock.panels.length ? dock.toJSON() : null); }, 300);
  dock.onDidLayoutChange(save);
  const saved = stored(LAYOUT_KEY);
  if (!saved) return;
  // Restore only once the workspace has its size: before that (the page is still x-cloak'ed) Dockview lays every group
  // out at its 100x100 default, and the size check would refuse every saved layout.
  const restore = () => {
    dock.layout(el.clientWidth, el.clientHeight, true);
    const problems = applyLayout(saved);
    if (problems.length) { console.warn('saved layout not restored:', problems); store(LAYOUT_KEY, null); }
    onRestored();
  };
  if (el.clientWidth && el.clientHeight) { restore(); return; }
  const ro = new ResizeObserver(() => { if (el.clientWidth && el.clientHeight) { ro.disconnect(); restore(); } });
  ro.observe(el);
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

Alpine.data('desk', () => ({
  error: '', layoutText: '', states: [], cards: [], showHome: true, openCount: 0, activeKey: '', devOpen: false,
  agentRoot: '', logRows: [], serverRows: [],

  get hasError() { return this.error !== ''; },
  get hasRoot() { return this.agentRoot !== ''; },
  get hasOpen() { return this.openCount > 0; },
  get openText() { return `${plural(this.openCount, 'view is', 'views are')} open.`; },
  get homeCurrent() { return this.showHome ? 'page' : 'false'; },
  get homeLinkClass() { return this.showHome ? 'current' : ''; },
  get devExpanded() { return this.devOpen ? 'true' : 'false'; },
  // every part's card, the web UIs' and the products', in ORDER
  get products() { return this.cards; },
  // the launcher: every window, in the cards' order
  get views() {
    return this.cards.flatMap(p => p.views).map(v => ({ ...v, navClass: !this.showHome && v.key === this.activeKey ? 'current' : '' }));
  },
  get healthClass() {
    const s = this.states.filter(p => p.state !== 'checking');
    if (!s.length) return '';
    const up = s.filter(p => p.state === 'up').length;
    return up === this.states.length ? 'ok' : up === 0 ? 'down' : 'partial';
  },
  get healthText() {
    if (!this.states.length) return 'No servers';
    if (this.states.some(p => p.state === 'checking')) return 'Connecting…';
    const up = this.states.filter(p => p.state === 'up').length;
    return up === this.states.length ? `All ${this.states.length} running` : `${up} of ${this.states.length} running`;
  },
  get healthTip() { return this.states.map(p => `${p.title}: ${p.statusText}`).join('\n'); },

  async init() {
    mountDock(() => { this.syncOpen(); this.showHome = this.openCount === 0; });
    window.desktop = {
      get layout() { return dock.toJSON(); },
      setLayout: json => { const p = applyLayout(json); if (p.length) throw new Error(p.join('; ')); store(LAYOUT_KEY, dock.toJSON()); this.syncOpen(); },
      groups, audit, servers,
    };
    const sync = () => this.syncOpen();
    dock.onDidAddPanel(sync); dock.onDidRemovePanel(sync); dock.onDidActivePanelChange(sync);
    this.syncOpen();
    this.showHome = this.openCount === 0;
    if (darkQuery && darkQuery.addEventListener) {
      darkQuery.addEventListener('change', () => {
        dock.updateOptions({ theme: theme() === 'dark' ? themeDark : themeLight });
        for (const h of hosts) h.themeChanged(theme());
      });
    }

    let list = [], config = {}, appList = [];
    try { list = await (await fetch('servers.json', { cache: 'no-store' })).json(); } catch (e) { this.error = 'servers.json could not be read: ' + e.message; }
    try { appList = await (await fetch('apps.json', { cache: 'no-store' })).json(); } catch (e) { appList = []; }   // no web UIs
    for (const a of Array.isArray(appList) ? appList : []) {
      const url = isObj(a) && typeof a.name === 'string' ? appUrl(a.url) : null;
      if (!url) continue;
      const known = APPS[a.name] || {};
      const title = a.title || known.title || a.name;
      apps.set(a.name, { name: a.name, title, about: a.about || known.about || '', window: known.window || title, url });
    }
    try { config = await (await fetch('config.json', { cache: 'no-store' })).json(); } catch (e) { config = {}; }
    sandboxOrigin = cleanOrigin(config.sandboxOrigin, location.origin);
    if (!sandboxOrigin) this.error = this.error || 'Views cannot be shown: config.json has no valid sandbox origin (an origin other than this page\'s).';
    if (typeof config.agentRoot === 'string') this.agentRoot = config.agentRoot;
    for (const s of Array.isArray(list) ? list : []) {
      if (!isObj(s) || typeof s.name !== 'string' || typeof s.url !== 'string') continue;
      const known = PRODUCTS[s.name] || {};
      const server = { name: s.name, title: s.title || known.title || s.name, about: s.about || known.about || '',
                       viewTitles: { ...(known.viewTitles || {}), ...(isObj(s.viewTitles) ? s.viewTitles : {}) },
                       url: s.url, client: new McpClient(s.url), views: new Map(), tools: [], state: 'checking', error: '' };
      server.ready = connect(server).then(() => { server.state = 'up'; }, e => { server.state = 'down'; server.error = e.message; throw e; });
      server.ready.catch(() => {});
      servers.set(s.name, server);
      server.ready.then(() => this.refresh(), () => this.refresh());
    }
    listed();
    this.refresh();
  },

  refresh() {
    this.states = [...servers.values()].map(s => {
      const info = s.client.serverInfo;
      const statusText = s.state === 'checking' ? 'Checking…' : s.state === 'up' ? 'Running' : 'Not running';
      const views = [...s.views.values()].map(v => ({ key: v.key, component: 'view', params: { server: v.server, uri: v.uri, product: s.title },
                                                       title: v.title, product: s.title,
                                                       openLabel: `Open ${v.title} (${s.title})`, tip: v.description ? `${v.title} (${s.title}): ${v.description}` : `${v.title} (${s.title})` }));
      return { name: s.name, title: s.title, about: s.about, state: s.state, statusText, hasStatus: true,
               statusClass: s.state, dotClass: s.state === 'up' ? 'ok' : s.state === 'down' ? 'down' : '',
               hasProblem: s.state === 'down', problem: `It does not answer at ${s.url}. ${START_HINT}`,
               views, cardClass: 'card', hasLink: false, link: '',
               noViews: s.state === 'up' && !views.length,
               noViewsText: 'No views: it works through the agent\'s tools.',
               detail: `${s.url} · ${s.state}${info ? ` · ${info.name} ${info.version || ''}` : ''}${s.error ? ` · ${s.error}` : ''}` };
    });
    // a web UI's card: its window, and the same page in a tab of its own (some UIs are better full size)
    const appCards = [...apps.values()].map(a => ({
      name: a.name, title: a.title, about: a.about, hasStatus: false, statusText: '', statusClass: '', dotClass: '',
      hasProblem: false, problem: '', cardClass: 'card', hasLink: true, link: a.url, linkLabel: `Open ${a.title} in a new tab`,
      noViews: false, noViewsText: '',
      views: [{ key: `app|${a.name}`, component: 'web', params: { app: a.name, product: a.title }, title: a.window, product: a.title,
                openLabel: `Open ${a.window} (${a.title})`, tip: `${a.window} (${a.title}): ${a.url}` }] }));
    this.cards = [...appCards, ...this.states].sort((x, y) => rank(x.name) - rank(y.name));
    this.serverRows = [...this.states.map(p => ({ name: p.name, detail: p.detail })),
                       ...[...apps.values()].map(a => ({ name: a.name, detail: `${a.url} · web UI` }))];
  },

  syncOpen() {
    this.openCount = dock.panels.length;
    this.activeKey = dock.activePanel ? dock.activePanel.id : '';
    if (this.openCount === 0) this.showHome = true;
  },

  openView(v) {
    this.showHome = false;
    const existing = dock.getPanel(v.key);
    if (existing) { existing.api.setActive(); this.syncOpen(); return; }
    const grid = dock.groups.filter(g => g.api.location.type === 'grid').map(g => g.id);
    const active = dock.activeGroup && dock.activeGroup.api.location.type === 'grid' ? dock.activeGroup.id : null;
    const position = placeNewView(grid, active);
    dock.addPanel({ id: v.key, component: v.component, tabComponent: 'viewTab', title: v.title, renderer: 'always',
                    // params copied out of Alpine's reactive proxy: a proxy cannot be cloned into the saved layout
                    params: { ...v.params }, ...(position ? { position } : {}) });
    this.syncOpen();
  },

  goHome() { this.showHome = true; },
  backToViews() { if (this.openCount) this.showHome = false; },
  toggleDev() { this.devOpen = !this.devOpen; if (this.devOpen) { this.refreshLog(); this.showLayout(); } },

  refreshLog() {
    this.logRows = audit.slice(-200).reverse().map(a => {
      const extra = ['tool', 'uri', 'url', 'reason', 'error', 'level', 'height', 'csp'].filter(k => a[k] !== undefined).map(k => `${k}=${a[k]}`).join(' ');
      return { n: a.n, when: (a.at || '').slice(11, 19), text: `${a.server} ${a.dir} ${a.what}${extra ? ' ' + extra : ''}` };
    });
  },
  resetLayout() { dock.clear(); store(LAYOUT_KEY, null); this.layoutText = ''; this.syncOpen(); },
  showLayout() { this.layoutText = dock.panels.length ? JSON.stringify(dock.toJSON(), null, 2) : ''; },
  applyLayout() {
    try { window.desktop.setLayout(JSON.parse(this.layoutText)); this.error = ''; this.showHome = this.openCount === 0; }
    catch (e) { this.error = 'Layout not applied: ' + e.message; }
  },
}));

window.Alpine = Alpine;
Alpine.start();
