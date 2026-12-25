// Viewspace: a desktop that opens two kinds of window. An MCP server's view: a ui:// resource of the server, shown as an
// MCP Apps host shows one. A web UI: an existing program's own page on its own origin (apps.json), shown in a frame as
// it is. Home is the desktop under the windows: one card per part with its windows. A window opens floating over it
// (Dockview's floating groups, cascading; Settings may dock new ones instead, and the rest of settings.js), with a
// title bar to move it and buttons to minimise, dock, maximise and close it; a docked window has a button to
// float it again. The bar on top shares its row with the docked windows' tabs (fitBar): Start (every window, the desktop),
// a button for each window that has no tab there (floating, minimised), what the composition put there, Settings.
// The layout is Dockview's JSON, kept in localStorage and
// readable/settable as window.desktop.layout (an agent may propose one); the Developer drawer shows it, the servers
// and the bridge's log. Alpine's CSP build, no inline script or style.
// Ported in spirit from the Knowledge Kernel's desktop shell (Apache-2.0).
//
// Each server in servers.json is an MCP server on this origin (Streamable HTTP). A view is one of its ui:// resources;
// opening one makes a Dockview panel holding a sandboxed iframe (bridge.js).
import Alpine from './vendor/alpine-csp-3.17.5.esm.min.js';
import { createDockview, themeDark, themeLight } from './vendor/dockview-core-8.6.2.esm.min.js';
import { McpClient, APP_MIME } from './js/mcp-client.js';
import { ViewHost } from './js/bridge.js';
import { connectServer } from './js/server.js';
import { viewUri, uiMeta, cleanOrigin, isObj, styleVariables } from './js/bridge-core.js';
import { LAYOUT_KEY, MIN_SIZE, layoutProblems, placeNewView, floatBounds, firstWindows, barItems, edgeSpot, edgeShare } from './js/layout.js';
import { SETTINGS_KEY, SETTINGS, cleanSettings, resolveTheme, dockOptions } from './js/settings.js';

// The words come from the composition, not from here: servers.json gives each server's title, about and viewTitles,
// apps.json each web UI's title, window and about, config.json the desktop's title, lede, startHint (what to do when a
// server is down), order (the cards' order on Home; parts not named follow) and open (the windows of a first visit).
let ORDER = [];
let OPEN = [];
let START_HINT = '';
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

// The part's name beside a window's, unless they are the same word.
const badgeOf = (title, product) => (product && product !== title ? product : '');

const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } };
const storedBefore = k => { try { return localStorage.getItem(k) !== null; } catch (e) { return false; } };
const stored = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
// The settings in force (Settings), and what the server offers (/_session: the sign-in mode, the user, files on or off).
let settings = cleanSettings(stored(SETTINGS_KEY));
let session = { signin: '', user: '', files: 'off' };
const theme = () => resolveTheme(settings, !!(darkQuery && darkQuery.matches));
// Dockview's own light or dark theme (style.css gives it the desktop's colours), with the gap between windows.
const dockTheme = () => ({ ...(theme() === 'dark' ? themeDark : themeLight), gap: settings.gap });
// The settings, put to work: the page's theme (style.css, :root[data-theme]), Dockview's, the open views'.
function applySettings() {
  document.documentElement.dataset.theme = theme();
  if (!dock) return;
  dock.updateOptions({ theme: dockTheme(), ...dockOptions(settings) });
  for (const h of hosts) h.themeChanged(theme());
}
// The settings file, when the server keeps files: each signed-in user's own (password, portal, sso), one for all with sign-in off.
const SETTINGS_FILE = '_files/settings.json';
async function loadSettings() {
  try { const r = await fetch('_session', { cache: 'no-store' }); if (r.ok) session = { ...session, ...(await r.json()) }; } catch (e) { /* an older server */ }
  if (session.files !== 'on') return;
  try {
    const r = await fetch(SETTINGS_FILE, { cache: 'no-store' });
    if (r.ok) { settings = cleanSettings(await r.json()); store(SETTINGS_KEY, settings); }
  } catch (e) { console.warn('settings not read:', e.message); }
}
// Saved in this browser always; in the settings file too when the server keeps files (its folder made on first save).
async function saveSettings() {
  store(SETTINGS_KEY, settings);
  if (session.files !== 'on') return 'Saved in this browser.';
  const put = () => fetch(SETTINGS_FILE, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings, null, 2) });
  let r = await put();
  if (r.status === 409 || r.status === 404) { await fetch('_files/', { method: 'MKCOL' }); r = await put(); }
  if (!r.ok) throw new Error(`the server answered ${r.status}`);
  return 'Saved on the server.';
}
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

// Connect, or try again when it was down (js/server.js); `changed` redraws the cards once the page is up.
let changed = () => {};
const join = server => connectServer(server, connect, changed);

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

// A program's own page in a frame, on its own origin. Sandboxed so it cannot navigate the desktop away; it keeps
// its own origin (allow-same-origin: its own cookies and storage, which its login needs), and may open tabs.
function webFrame(title, url) {
  const frame = document.createElement('iframe');
  frame.title = title;
  frame.src = url;
  frame.referrerPolicy = 'no-referrer';
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals');
  frame.setAttribute('allow', 'clipboard-read; clipboard-write');
  return frame;
}

// A web UI's window.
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
    const frame = webFrame(app.title, app.url);
    frame.className = 'web-frame';
    element.replaceChildren(frame);
  }
  return { element, init(p) { load(p.params || {}); }, dispose() { gone = true; } };
}

// One Dockview panel's content. params: {server, uri, product}.
function viewPanel() {
  const element = document.createElement('div');
  element.className = 'view-panel';
  let host = null, observer = null, gone = false, waitingFor = null;
  const reload = () => load(waitingFor.params);
  async function load(params) {
    message(element, 'Opening…');
    await serversListed;
    if (gone) return;
    const server = servers.get(params.server);
    if (!server) return message(element, `This view belongs to "${params.server}", which this desktop does not connect to (servers.json).`, true);
    if (!sandboxOrigin) return message(element, 'Views cannot be shown: config.json has no sandbox origin. See docs/composition.md.', true);
    try { await join(server); } catch (e) {
      if (gone) return;
      // loads by itself once the server answers (Try again on its card, or opening it again from Start)
      waitingFor = { server, params };
      server.waiting.add(reload);
      return message(element, `${server.title} is not running, so this view cannot load.${START_HINT ? ' ' + START_HINT : ''}`, true);
    }
    if (gone) return;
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
    dispose() { gone = true; if (waitingFor) waitingFor.server.waiting.delete(reload); if (observer) observer.disconnect(); if (host) { hosts.delete(host); host.dispose('panel closed'); } },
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
      let product = p.params && p.params.product;
      const badged = title => { render(title); badge.textContent = badgeOf(title, product); };
      badged(p.title);
      subs.push(p.api.onDidTitleChange(e => badged(e.title)));
      subs.push(p.api.onDidParametersChange(e => { product = e.product; badged(p.api.title); }));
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
        // 0 means not laid out yet (the page is still hidden), and a floating group is not laid out until later
        // (Dockview gives it 100x0 here): the JSON check above covers both
        else if (g.location === 'grid' && ((g.width > 0 && g.width < MIN_SIZE.width) || (g.height > 0 && g.height < MIN_SIZE.height))) problems.push(`a ${g.location} group of ${g.width}x${g.height} is too small`);
      }
    } catch (e) { problems.push(e.message); }
    if (problems.length) dock.clear();
    restoring = false;
  }
  return problems;
}

// Window chrome. Dockview gives a floating group a title bar to drag it by (.dv-floating-titlebar) and nothing in it;
// the desktop puts the window's title and three buttons there. Minimised windows are hidden here, not in Dockview
// (it does not hide a floating group), so a restored layout shows them all.
const minimised = new Set();   // group ids
let dockedHidden = false;       // the docked windows minimised, all together (they tile one area)
const isGrid = g => g.api.location.type === 'grid';
const isMinimised = g => (isGrid(g) ? dockedHidden : minimised.has(g.id));
const NS = 'http://www.w3.org/2000/svg';
const ICONS = { minimise: 'M2 8.5h7', maximise: 'M2 2h7v7H2z', restore: 'M2 4h5v5H2zM4 4V2h5v5H7', dock: 'M1.5 2h8v7h-8zM5.5 2v7', float: 'M2 4h5v5H2zM4 4V2h5v5H7', close: 'M2 2l7 7M9 2l-7 7' };
function icon(name) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', '11'); svg.setAttribute('height', '11'); svg.setAttribute('viewBox', '0 0 11 11'); svg.setAttribute('aria-hidden', 'true');
  const d = document.createElementNS(NS, 'path');
  d.setAttribute('d', ICONS[name]); d.setAttribute('stroke', 'currentColor'); d.setAttribute('stroke-width', '1.3'); d.setAttribute('fill', 'none');
  svg.append(d); return svg;
}
function winButton(name, label, onClick) {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: `win-btn win-${name}`, title: label });
  b.setAttribute('aria-label', label); b.append(icon(name));
  b.addEventListener('pointerdown', e => e.stopPropagation());   // a press on a button does not start a drag
  b.addEventListener('click', e => { e.stopPropagation(); onClick(); });
  return b;
}
// Where a floating window may be: the dock without the bar's row.
const workArea = () => {
  const el = document.getElementById('dock'), top = document.getElementById('bar').offsetHeight;
  return { width: el.clientWidth, height: el.clientHeight - top, top };
};
const floatingGroups = () => dock.groups.filter(g => g.api.location.type === 'floating');
const frameOf = g => g.element.closest('.dv-resize-container');
function minimise(g) { if (isGrid(g)) dockedHidden = true; else minimised.add(g.id); decorate(); }
function restore(g) { if (isGrid(g)) dockedHidden = false; else minimised.delete(g.id); decorate(); }
// Maximise a floating window to fill the work area, on top of the others (a docked window stays under the floating
// ones, so docking is not maximising); again, to put it back where it was.
const beforeMax = new Map();   // group id -> bounds before it was maximised
let saveLayout = () => {};
function isMaximised(frame) {
  const a = workArea();
  return !!frame && frame.offsetLeft <= 0 && frame.offsetTop <= a.top && frame.offsetWidth >= a.width && frame.offsetHeight >= a.height;
}
function toggleMaximise(g) {
  // Dockview's API moves a floating group only by dragging; its component's floating groups (8.6.2) can be placed
  const fg = (dock.component?.floatingGroups || []).find(x => x.group === g), frame = frameOf(g);
  if (!fg || !frame) return;
  if (isMaximised(frame)) {
    const b = beforeMax.get(g.id) || floatBounds(floatingGroups().length, workArea());
    fg.overlay.setBounds({ left: b.position.left, top: b.position.top, width: b.width, height: b.height });
    beforeMax.delete(g.id);
  } else {
    beforeMax.set(g.id, { position: { left: frame.offsetLeft, top: frame.offsetTop }, width: frame.offsetWidth, height: frame.offsetHeight });
    const a = workArea();
    fg.overlay.setBounds({ left: 0, top: a.top, width: a.width, height: a.height });
  }
  g.api.setActive();
  decorate(); saveLayout();
}
// Dock a floating window among the docked ones, under the floating windows (a window of several views can also be
// dragged by its tab strip to an edge; a window of one has no tab strip, so its title bar has this button).
function dockGroup(g) {
  minimised.delete(g.id); beforeMax.delete(g.id); dockedHidden = false;
  const grid = dock.groups.find(x => x !== g && x.api.location.type === 'grid');
  g.api.moveTo(grid ? { group: grid, position: 'center' } : {});
}
// Float the window whose tab is in front; the group's other tabs stay.
function floatFront(g) { dock.addFloatingGroup(g.panels.length > 1 && g.activePanel ? g.activePanel : g, floatBounds(floatingGroups().length, workArea())); }
// A floating window dragged by its title bar to an edge is tiled there, and on the bar becomes a tab, as desktops do.
// Where it would go: {spot, group?, size?, box}, box being what the preview shows, or null. An edge with no room for one
// more tile takes it as a tab of the window there.
function tileAt(x, y) {
  const a = workArea(), spot = edgeSpot(x, y, a);
  if (!spot) return null;
  const el = document.getElementById('dock').getBoundingClientRect(), all = { left: 0, top: a.top, width: a.width, height: a.height };
  const tiles = dock.groups.filter(isGrid).map(group => { const r = group.element.getBoundingClientRect(); return { group, left: r.left - el.left, top: r.top - el.top, width: r.width, height: r.height }; });
  if (!tiles.length) return { spot, box: all };
  const across = spot !== 'bottom', { grid } = dock.toJSON();
  if (spot !== 'bar') {
    const along = (grid.orientation === 'HORIZONTAL') === across;   // the tiles are in a row on that side already
    const total = across ? el.width : el.height;
    const size = edgeShare(along ? grid.root.data.length : 1, total, across ? MIN_SIZE.width : MIN_SIZE.height);
    if (size) return { spot, size, box: spot === 'bottom' ? { ...all, top: el.height - size, height: size } : { ...all, left: spot === 'left' ? 0 : a.width - size, width: size } };
  }
  const px = Math.min(Math.max(x, 1), a.width - 1), py = Math.min(Math.max(y, 1), el.height - 1);
  const t = tiles.find(t => px >= t.left && px < t.left + t.width && py >= t.top && py < t.top + t.height) || tiles[0];
  const top = Math.max(t.top, a.top);
  return { spot, group: t.group, box: { left: t.left, top, width: t.width, height: t.top + t.height - top } };
}
function tile(g, to) {
  minimised.delete(g.id); beforeMax.delete(g.id); dockedHidden = false;
  if (to.group) { g.api.moveTo({ group: to.group, position: 'center' }); return; }
  const panel = g.activePanel;
  g.api.moveTo(to.size ? { position: to.spot } : {});
  if (to.size && panel) panel.group.api.setSize(to.spot === 'bottom' ? { height: to.size } : { width: to.size });
}
// While a floating window is dragged: the preview of its tile, and on the drop the tile.
function watchDrags(el) {
  const preview = Object.assign(document.createElement('div'), { className: 'tile-preview', hidden: true });
  el.append(preview);
  let to = null;
  const show = next => {
    to = next; preview.hidden = !to;
    if (to) for (const [k, v] of Object.entries(to.box)) preview.style[k] = `${v}px`;
  };
  const move = e => { const r = el.getBoundingClientRect(); show(tileAt(e.clientX - r.left, e.clientY - r.top)); };
  const cancel = () => show(null);
  const watch = on => {
    const f = on ? 'addEventListener' : 'removeEventListener';
    window[f]('pointermove', move); window[f]('pointercancel', cancel, true);
  };
  // events of Dockview's component (8.6.2), which its API does not pass on
  dock.component.onDidStartFloatingGroupDrag(() => { if (settings.dragging) watch(true); });
  dock.component.onDidEndFloatingGroupDrag(g => {
    watch(false);
    const at = to;
    show(null);
    if (at) tile(g, at);
  });
  dock.onWillDragGroup(() => { watch(false); cancel(); });   // shift-drag: Dockview's own drop targets take over
}
function closeGroup(g) { minimised.delete(g.id); for (const p of [...g.panels]) p.api.close(); }
// The bar and the docked windows' tabs are one row: the tab strips along the top make room at their ends for what the bar
// has there (Start on the left; on the right the buttons of windows without a tab, the composition's items, Settings).
let barWatch = null;
function fitBar() {
  if (!dock) return;
  const top = document.getElementById('dock').getBoundingClientRect().top;
  const left = document.getElementById('bar-left').getBoundingClientRect().right;
  const right = Math.min(...['tasks', 'bar-right'].map(id => document.getElementById(id).getBoundingClientRect()).filter(r => r.width).map(r => r.left));
  for (const g of dock.groups) {
    const strip = g.element.querySelector('.dv-tabs-and-actions-container');
    if (!strip) continue;
    if (barWatch) barWatch.observe(g.element);   // a split being dragged moves the strips' ends (observing twice is once)
    const r = strip.getBoundingClientRect(), inBar = isGrid(g) && !dockedHidden && Math.abs(r.top - top) < 2;
    strip.style.paddingLeft = inBar ? `${Math.max(0, Math.round(left - r.left))}px` : '';
    strip.style.paddingRight = inBar ? `${Math.max(0, Math.round(r.right - right))}px` : '';
  }
}
// Put the title and buttons in each floating window's title bar, mark windows of one view (their tab strip is
// hidden: the title bar says it) and hide the minimised ones. Runs after every layout change.
function decorate() {
  if (!dock) return;
  // Dockview stops a resize at 20x20 and, held larger by CSS, would slide the window instead: give it our minimum.
  // Statics of its overlay class (8.6.2), which it does not export, so reached through a floating group.
  for (const fg of dock.component?.floatingGroups || []) Object.assign(fg.overlay.constructor, { MINIMUM_WIDTH: MIN_SIZE.width, MINIMUM_HEIGHT: MIN_SIZE.height });
  const ids = new Set(dock.groups.map(g => g.id));
  for (const id of minimised) if (!ids.has(id)) minimised.delete(id);
  if (!dock.groups.some(isGrid)) dockedHidden = false;
  document.getElementById('dock').classList.toggle('docked-hidden', dockedHidden);
  // a floating window dropped on the bar goes below it: its title bar would be under Start or Settings
  const area = workArea();
  for (const fg of dock.component?.floatingGroups || []) {
    const f = frameOf(fg.group);
    if (f && f.offsetHeight && f.offsetTop < area.top) fg.overlay.setBounds({ left: f.offsetLeft, top: area.top, width: f.offsetWidth, height: Math.min(f.offsetHeight, area.height) });
  }
  for (const g of dock.groups) {
    const frame = frameOf(g);
    if (!frame) continue;
    const bar = frame.querySelector(':scope > .dv-floating-titlebar');
    if (!bar) continue;
    let t = bar.querySelector('.win-title');
    if (!t) {
      t = Object.assign(document.createElement('span'), { className: 'win-title' });
      const buttons = Object.assign(document.createElement('span'), { className: 'win-buttons' });
      // the group a title bar belongs to may change (Dockview moves groups between frames): look it up on click
      const group = () => dock.groups.find(x => frameOf(x) === frame);
      buttons.append(winButton('minimise', 'Minimise', () => { const x = group(); if (x) minimise(x); }),
                     winButton('dock', 'Dock', () => { const x = group(); if (x) dockGroup(x); }),
                     winButton('maximise', 'Maximise', () => { const x = group(); if (x) toggleMaximise(x); }),
                     winButton('close', 'Close', () => { const x = group(); if (x) closeGroup(x); }));
      bar.append(t, buttons);
      bar.addEventListener('dblclick', () => { const x = group(); if (x) toggleMaximise(x); });
    }
    const p = g.activePanel;
    t.textContent = p ? p.title : '';
    // a screen reader hears which window a button belongs to
    frame.setAttribute('role', 'group');
    frame.setAttribute('aria-label', t.textContent);
    for (const [name, label] of [['minimise', 'Minimise'], ['dock', 'Dock'], ['close', 'Close']]) {
      bar.querySelector(`.win-${name}`).setAttribute('aria-label', `${label} ${t.textContent}`);
    }
    frame.classList.toggle('win-one', g.panels.length === 1);
    frame.classList.toggle('win-active', dock.activeGroup === g);
    frame.classList.toggle('win-minimised', minimised.has(g.id));
    const max = isMaximised(frame), mb = bar.querySelector('.win-maximise');
    frame.classList.toggle('win-max', max);
    if (mb) {
      const label = max ? 'Restore' : 'Maximise';
      if (mb.dataset.max !== String(max)) { mb.dataset.max = String(max); mb.title = label; mb.replaceChildren(icon(max ? 'restore' : 'maximise')); }
      mb.setAttribute('aria-label', `${label} ${t.textContent}`);
    }
  }
}
// A docked window's header: a button to float it again (floating windows have the title bar's buttons instead).
function dockedActions() {
  const element = Object.assign(document.createElement('div'), { className: 'win-docked-actions' });
  return {
    element,
    init(params) {
      element.append(winButton('float', 'Float', () => { if (params.group.api.location.type === 'grid') floatFront(params.group); }));
    },
    dispose() {},
  };
}

// What the composition put in the bar (config.json's `bar`): each its own small page, sandboxed as a web UI's window is.
function placeBarItems(items) {
  document.getElementById('bar-items').replaceChildren(...items.map(b => {
    const frame = webFrame(b.title, b.url);
    frame.className = 'bar-item'; frame.name = b.name; frame.style.width = `${b.width}px`;
    return frame;
  }));
}

// onRestored: called once the saved layout (if any) has been put back, so the page can show the views it holds.
function mountDock(onRestored) {
  const el = document.getElementById('dock');
  dock = createDockview(el, {
    theme: dockTheme(),
    ...dockOptions(settings),
    defaultRenderer: 'always',   // keep each panel's iframe in place when panels are moved (re-parenting reloads a frame)
    createComponent: o => (o.name === 'web' ? webPanel() : viewPanel()),
    defaultTabComponent: 'viewTab',
    createTabComponent: o => (o.name === 'viewTab' ? viewTab() : undefined),
    createRightHeaderActionComponent: () => dockedActions(),
  });
  // While a window or tab is dragged the dock takes every pointer (style.css), so its drop targets show over the desktop.
  const dragging = on => el.classList.toggle('dragging', on);
  dock.onWillDragPanel(() => dragging(true)); dock.onWillDragGroup(() => dragging(true));
  for (const ev of ['dragend', 'drop', 'pointerup']) document.addEventListener(ev, () => dragging(false), true);
  watchDrags(el);
  barWatch = new ResizeObserver(fitBar);
  for (const id of ['dock', 'bar-left', 'tasks', 'bar-right']) barWatch.observe(document.getElementById(id));
  const save = debounce(() => { if (!restoring) store(LAYOUT_KEY, dock.panels.length ? dock.toJSON() : null); }, 300);
  saveLayout = save;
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


Alpine.data('desk', () => ({
  error: '', layoutText: '', states: [], cards: [], openCount: 0, docked: false, activeKey: '', devOpen: false, startOpen: false, windows: [],
  agentRoot: '', logRows: [], serverRows: [], title: 'Viewspace', lede: '',
  setOpen: false, hasFirst: false, settingsNote: '', sessionRows: [], signedIn: false,
  // Settings' fields (settings.js)
  appearance: settings.appearance, newWindows: settings.newWindows, gap: settings.gap,
  floating: settings.floating, dragging: settings.dragging, singleTab: settings.singleTab,
  gapMax: SETTINGS.gap.max,

  get hasError() { return this.error !== ''; },
  get hasRoot() { return this.agentRoot !== ''; },
  get hasLede() { return this.lede !== ''; },
  get startExpanded() { return this.startOpen ? 'true' : 'false'; },
  get hasTasks() { return this.windows.length > 0; },
  get tasksClass() { return this.docked ? 'tasks beside' : 'tasks'; },
  get hasServers() { return this.states.length > 0; },
  get devExpanded() { return this.devOpen ? 'true' : 'false'; },
  get setExpanded() { return this.setOpen ? 'true' : 'false'; },
  get gapText() { return `${this.gap} px`; },
  // every part's card, the web UIs' and the products', in ORDER
  get products() { return this.cards; },
  // the Start menu: every window there is, in the cards' order
  get views() { return this.cards.flatMap(p => p.views); },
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
    changed = () => this.refresh();
    applySettings();
    const first = !storedBefore(LAYOUT_KEY);
    mountDock(() => this.syncOpen());
    window.desktop = {
      get layout() { return dock.toJSON(); },
      setLayout: json => { const p = applyLayout(json); if (p.length) throw new Error(p.join('; ')); store(LAYOUT_KEY, dock.toJSON()); this.syncOpen(); },
      groups, audit, servers,
    };
    const sync = () => this.syncOpen();
    dock.onDidAddPanel(sync); dock.onDidRemovePanel(sync); dock.onDidActivePanelChange(sync);
    dock.onDidLayoutChange(sync); dock.onDidActiveGroupChange(sync);
    window.addEventListener('keydown', e => { if (e.key === 'Escape' && this.startOpen) this.leaveStart(); });
    this.syncOpen();
    if (darkQuery && darkQuery.addEventListener) {
      darkQuery.addEventListener('change', () => { if (settings.appearance === 'system') applySettings(); });
    }
    await loadSettings();
    this.showSettings();
    applySettings();

    let list = [], config = {}, appList = [];
    try { list = await (await fetch('servers.json', { cache: 'no-store' })).json(); } catch (e) { this.error = 'servers.json could not be read: ' + e.message; }
    try { appList = await (await fetch('apps.json', { cache: 'no-store' })).json(); } catch (e) { appList = []; }   // no web UIs
    for (const a of Array.isArray(appList) ? appList : []) {
      const url = isObj(a) && typeof a.name === 'string' ? appUrl(a.url) : null;
      if (!url) continue;
      const title = typeof a.title === 'string' && a.title ? a.title : a.name;
      apps.set(a.name, { name: a.name, title, about: typeof a.about === 'string' ? a.about : '',
                         window: typeof a.window === 'string' && a.window ? a.window : title, url });
    }
    try { config = await (await fetch('config.json', { cache: 'no-store' })).json(); } catch (e) { config = {}; }
    sandboxOrigin = cleanOrigin(config.sandboxOrigin, location.origin);
    if (!sandboxOrigin) this.error = this.error || 'Views cannot be shown: config.json has no valid sandbox origin (an origin other than this page\'s).';
    if (typeof config.agentRoot === 'string') this.agentRoot = config.agentRoot;
    if (typeof config.title === 'string' && config.title) { this.title = config.title; document.title = config.title; }
    if (typeof config.lede === 'string') this.lede = config.lede;
    if (typeof config.startHint === 'string') START_HINT = config.startHint;
    if (Array.isArray(config.open)) OPEN = config.open;
    placeBarItems(barItems(config.bar));
    if (Array.isArray(config.order)) ORDER = config.order.filter(n => typeof n === 'string');
    for (const s of Array.isArray(list) ? list : []) {
      if (!isObj(s) || typeof s.name !== 'string' || typeof s.url !== 'string') continue;
      const server = { name: s.name, title: typeof s.title === 'string' && s.title ? s.title : s.name,
                       about: typeof s.about === 'string' ? s.about : '', viewTitles: isObj(s.viewTitles) ? { ...s.viewTitles } : {},
                       url: s.url, client: new McpClient(s.url), views: new Map(), tools: [], state: 'checking', error: '',
                       failed: false, ready: null, waiting: new Set() };
      servers.set(s.name, server);
      join(server);
    }
    listed();
    this.refresh();
    this.hasFirst = firstWindows(OPEN, [...apps.keys()], workArea().width).length > 0;
    // a layout that somebody emptied is a choice too, and stays empty
    if (first && !dock.panels.length) this.openFirst();
  },

  refresh() {
    this.states = [...servers.values()].map(s => {
      const info = s.client.serverInfo;
      const statusText = s.state === 'checking' ? 'Checking…' : s.state === 'up' ? 'Running' : 'Not running';
      const views = [...s.views.values()].map(v => ({ key: v.key, component: 'view', params: { server: v.server, uri: v.uri, product: s.title },
                                                       title: v.title, product: badgeOf(v.title, s.title),
                                                       openLabel: `Open ${v.title} (${s.title})`, tip: v.description ? `${v.title} (${s.title}): ${v.description}` : `${v.title} (${s.title})` }));
      return { name: s.name, title: s.title, about: s.about, state: s.state, statusText, hasStatus: true,
               statusClass: s.state, dotClass: s.state === 'up' ? 'ok' : s.state === 'down' ? 'down' : '',
               hasProblem: s.state === 'down' || (s.state === 'checking' && s.failed), problem: `It does not answer at ${s.url}.${START_HINT ? ' ' + START_HINT : ''}`,
               retryLabel: `Try ${s.title} again`, views, cardClass: 'card', hasLink: false, link: '',
               noViews: s.state === 'up' && !views.length,
               noViewsText: 'No views: it works through the agent\'s tools.',
               detail: `${s.url} · ${s.state}${info ? ` · ${info.name} ${info.version || ''}` : ''}${s.error ? ` · ${s.error}` : ''}` };
    });
    // a web UI's card: its window, and the same page in a tab of its own (some UIs are better full size)
    const appCards = [...apps.values()].map(a => ({
      name: a.name, title: a.title, about: a.about, hasStatus: false, statusText: '', statusClass: '', dotClass: '',
      hasProblem: false, problem: '', retryLabel: '', cardClass: 'card', hasLink: true, link: a.url, linkLabel: `Open ${a.title} in a new tab`,
      noViews: false, noViewsText: '',
      views: [{ key: `app|${a.name}`, component: 'web', params: { app: a.name, product: a.title }, title: a.window, product: badgeOf(a.window, a.title),
                openLabel: `Open ${a.window} (${a.title})`, tip: `${a.window} (${a.title}): ${a.url}` }] }));
    this.cards = [...appCards, ...this.states].sort((x, y) => rank(x.name) - rank(y.name));
    // a window put back from a saved layout has the names of then: give it today's
    for (const v of this.views) {
      const panel = dock && dock.getPanel(v.key);
      if (!panel) continue;
      if (panel.params?.product !== v.params.product) panel.api.updateParameters({ product: v.params.product });
      if (panel.title !== v.title) panel.api.setTitle(v.title);
    }
    this.serverRows = [...this.states.map(p => ({ name: p.name, detail: p.detail })),
                       ...[...apps.values()].map(a => ({ name: a.name, detail: `${a.url} · web UI` }))];
  },

  // The bar's buttons: one per open window that has no tab in sight (floating, or minimised), in the order opened; the
  // window in front is marked, a minimised one too.
  syncOpen() {
    decorate();
    this.openCount = dock.panels.length;
    const active = dock.activePanel;
    this.activeKey = active ? active.id : '';
    this.docked = !dockedHidden && dock.groups.some(isGrid);
    this.windows = dock.panels.filter(p => !isGrid(p.group) || dockedHidden).map(p => {
      const hidden = isMinimised(p.group);
      const front = !hidden && active === p;
      return { key: p.id, title: p.title, product: badgeOf(p.title, p.params && p.params.product),
               cls: `task${front ? ' current' : ''}${hidden ? ' minimised' : ''}`, pressed: front ? 'true' : 'false',
               tip: `${p.title}${hidden ? ' (minimised)' : ''}` };
    });
    this.$nextTick(fitBar);
  },

  openView(v) {
    if (this.startOpen) this.leaveStart();
    const existing = dock.getPanel(v.key);
    const s = existing && servers.get(v.params.server);
    if (s && s.state === 'down') join(s);
    if (existing) { restore(existing.group); existing.api.setActive(); this.syncOpen(); return; }
    const grid = dock.groups.filter(g => g.api.location.type === 'grid').map(g => g.id);
    const active = dock.activeGroup && dock.activeGroup.api.location.type === 'grid' ? dock.activeGroup.id : null;
    dock.addPanel({ id: v.key, component: v.component, tabComponent: 'viewTab', title: v.title, renderer: 'always',
                    // params copied out of Alpine's reactive proxy: a proxy cannot be cloned into the saved layout
                    params: { ...v.params },
                    ...placeNewView(grid, active, settings.newWindows, settings.floating, floatingGroups().length, workArea()) });
    this.syncOpen();
  },
  // The windows of a first visit, side by side, in place of those that are open.
  openFirst() {
    if (this.startOpen) this.leaveStart();
    dock.clear();
    const views = this.views, panels = [];
    for (const { app, width } of firstWindows(OPEN, [...apps.keys()], workArea().width)) {
      const v = views.find(x => x.key === `app|${app}`), last = panels[panels.length - 1];
      const panel = dock.addPanel({ id: v.key, component: v.component, tabComponent: 'viewTab', title: v.title, renderer: 'always', params: { ...v.params },
                                    ...(last ? { position: { referencePanel: last.panel.id, direction: 'right' } } : {}) });
      panels.push({ panel, width });
    }
    // on a first visit Dockview has not measured the workspace yet, and would share a width of its own guess
    const el = document.getElementById('dock');
    dock.layout(el.clientWidth, el.clientHeight, true);
    for (const { panel, width } of panels.slice(0, -1)) panel.api.setSize({ width });
    if (panels.length) panels[0].panel.api.setActive();
    this.syncOpen();
  },
  // A card's Try again: a server that was down is asked once more.
  retry(p) { const s = servers.get(p.name); if (s) join(s); },
  // A button in the bar: brings its window to the front, or minimises it when it is in front already (a floating one).
  taskClick(w) {
    const p = dock.getPanel(w.key);
    if (!p) return;
    const g = p.group;
    const s = p.params && servers.get(p.params.server);
    if (s && s.state === 'down') join(s);
    if (isMinimised(g)) restore(g);
    else if (dock.activePanel === p) { minimise(g); this.syncOpen(); return; }
    p.api.setActive();
    this.syncOpen();
  },
  toggleStart() { this.startOpen = !this.startOpen; },
  closeStart() { this.startOpen = false; },
  // Closed from inside (Escape, or one of its buttons): focus goes back to Start, not to the top of the page.
  leaveStart() { this.startOpen = false; document.getElementById('start').focus(); },
  // Show the desktop: every window minimised.
  showDesktop() { this.leaveStart(); for (const g of floatingGroups()) minimised.add(g.id); dockedHidden = dock.groups.some(isGrid); this.syncOpen(); },
  toggleDev() { if (this.startOpen) this.leaveStart(); this.devOpen = !this.devOpen; if (this.devOpen) { this.setOpen = false; this.refreshLog(); this.showLayout(); } },
  toggleSettings() { this.setOpen = !this.setOpen; if (this.setOpen) { this.devOpen = false; this.showSettings(); } },

  // Settings: the form shows the settings in force, and what the server says about signing in and files.
  showSettings() {
    for (const k of Object.keys(SETTINGS)) this[k] = settings[k];
    const signin = { off: 'off', password: 'a password (the browser\'s prompt)', portal: 'a sign-in page', sso: 'a sign-in page with single sign-on' }[session.signin] || 'not known (an older server)';
    this.signedIn = session.signin === 'portal' || session.signin === 'sso';
    this.sessionRows = [
      { name: 'Signing in', detail: `${signin} · VIEWSPACE_SIGNIN` },
      ...(session.user ? [{ name: 'Signed in as', detail: session.user }] : []),
      { name: 'Settings kept', detail: session.files === 'on' ? 'on the server (/_files/settings.json) · VIEWSPACE_FILES' : 'in this browser · VIEWSPACE_FILES is off' },
    ];
  },
  async changeSettings() {
    settings = cleanSettings({ appearance: this.appearance, newWindows: this.newWindows, gap: this.gap,
                               floating: this.floating, dragging: this.dragging, singleTab: this.singleTab });
    applySettings();
    try { this.settingsNote = await saveSettings(); } catch (e) { this.settingsNote = `Saved in this browser only: ${e.message}.`; }
  },
  async resetSettings() { settings = cleanSettings(null); this.showSettings(); await this.changeSettings(); },

  refreshLog() {
    this.logRows = audit.slice(-200).reverse().map(a => {
      const extra = ['tool', 'uri', 'url', 'reason', 'error', 'level', 'height', 'csp'].filter(k => a[k] !== undefined).map(k => `${k}=${a[k]}`).join(' ');
      return { n: a.n, when: (a.at || '').slice(11, 19), text: `${a.server} ${a.dir} ${a.what}${extra ? ' ' + extra : ''}` };
    });
  },
  resetLayout() { dock.clear(); store(LAYOUT_KEY, null); this.layoutText = ''; this.syncOpen(); },
  showLayout() { this.layoutText = dock.panels.length ? JSON.stringify(dock.toJSON(), null, 2) : ''; },
  applyLayout() {
    try { window.desktop.setLayout(JSON.parse(this.layoutText)); this.error = ''; }
    catch (e) { this.error = 'Layout not applied: ' + e.message; }
  },
}));

window.Alpine = Alpine;
Alpine.start();
