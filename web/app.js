// Substrate's desktop: an MCP Apps host with windows (D3). Ported in spirit from the Knowledge Kernel's desktop shell
// (repos/kernel modules/ui/web, Apache-2.0): a launcher on the left, windows over the rest, Alpine's CSP build and no
// inline script or style. The Kernel's sign-in, review queue, change sets and kk_* calls are not here.
//
// Each server in servers.json is an MCP server on this origin (Streamable HTTP). The launcher lists its ui:// views;
// opening one makes a Dockview panel holding a sandboxed iframe (bridge.js). The layout is Dockview's JSON, kept in
// localStorage and readable/settable as window.desktop.layout (an agent may propose one later).
import Alpine from './vendor/alpine-csp-3.17.5.esm.min.js';
import { createDockview, themeDark, themeLight } from './vendor/dockview-core-8.6.2.esm.min.js';
import { McpClient, APP_MIME } from './js/mcp-client.js';
import { ViewHost } from './js/bridge.js';
import { viewUri, uiMeta, cleanOrigin, isObj } from './js/bridge-core.js';

const LAYOUT_KEY = 'substrate.desktop.layout.v1';
const servers = new Map();   // name -> {name, title, client, ready: Promise, views: Map(uri -> view), error}
let dock = null;
let sandboxOrigin = null;
let restoring = false;
const audit = [];

const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } };
const stored = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const dark = () => window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;

function onAudit(entry) {
  audit.push(entry);
  if (audit.length > 500) audit.shift();
  console.debug('[view]', entry);
}

const requiredArgs = tool => (isObj(tool.inputSchema) && Array.isArray(tool.inputSchema.required)) ? tool.inputSchema.required : [];

// What a server offers: its listed ui:// resources, plus any ui:// a tool links to (UI-only resources may go unlisted).
function collectViews(server, resources, tools) {
  const views = new Map();
  for (const r of resources) {
    if (typeof r.uri === 'string' && r.uri.startsWith('ui://') && r.mimeType === APP_MIME) {
      views.set(r.uri, { key: `${server.name}|${r.uri}`, server: server.name, uri: r.uri, title: r.title || r.name || r.uri, meta: r._meta, tools: [] });
    }
  }
  for (const t of tools) {
    const uri = viewUri(t);
    if (!uri) continue;
    if (!views.has(uri)) views.set(uri, { key: `${server.name}|${uri}`, server: server.name, uri, title: t.title || t.name, tools: [] });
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

// The tool whose result the view is shown with when it is opened from the launcher: one the model may use, read-only,
// with no required input. Anything else is not called on open (a launcher click must not have side effects).
function openingTool(view) {
  return view.tools.find(t => {
    const vis = uiMeta(t).visibility;
    const model = vis === undefined || (Array.isArray(vis) && vis.includes('model'));
    return model && !!t.annotations && t.annotations.readOnlyHint === true && requiredArgs(t).length === 0;
  }) || null;
}

const decode = c => c.text !== undefined ? c.text : new TextDecoder().decode(Uint8Array.from(atob(c.blob || ''), ch => ch.charCodeAt(0)));

function message(el, text) {
  el.replaceChildren(Object.assign(document.createElement('p'), { className: 'msg', textContent: text }));
}

// One Dockview panel's content. params: {server, uri}.
function viewPanel() {
  const element = document.createElement('div');
  element.className = 'view-panel';
  let host = null, observer = null, gone = false;
  async function load(params) {
    message(element, 'Opening…');
    const server = servers.get(params.server);
    if (!server) return message(element, `No server "${params.server}" in servers.json.`);
    if (!sandboxOrigin) return message(element, 'No sandbox origin (config.json "sandboxOrigin"): views cannot be shown. See desktop/README.md.');
    try { await server.ready; } catch (e) { return message(element, `${server.title} is not reachable: ${e.message}`); }
    const view = server.views.get(params.uri);
    if (!view) return message(element, `${server.title} no longer offers ${params.uri}.`);
    let res;
    try { res = (await server.client.readResource(view.uri)).contents[0]; }
    catch (e) { return message(element, `Could not read ${view.uri}: ${e.message}`); }
    if (gone) return;
    if (!res || res.mimeType !== APP_MIME) return message(element, `${view.uri} is not an MCP App resource (${res && res.mimeType}).`);
    const tool = openingTool(view);
    element.replaceChildren();
    host = new ViewHost({
      container: element, sandboxOrigin, client: server.client, serverName: server.name,
      resource: { uri: view.uri, html: decode(res), meta: res._meta || view.meta, title: view.title },
      tools: () => server.tools, tool: tool || undefined, toolArgs: {},
      toolResult: tool ? server.client.callTool(tool.name, {}) : undefined,
      theme: dark() ? 'dark' : 'light', onAudit,
    }).start();
    observer = new ResizeObserver(debounce(() => host && host.contextChanged(), 150));
    observer.observe(element);
  }
  return {
    element,
    init(p) { load(p.params || {}); },
    dispose() { gone = true; if (observer) observer.disconnect(); if (host) host.dispose('panel closed'); },
  };
}

function mountDock() {
  const el = document.getElementById('dock');
  dock = createDockview(el, {
    theme: dark() ? themeDark : themeLight,
    defaultRenderer: 'always',   // keep each panel's iframe in place when panels are moved (re-parenting reloads a frame)
    createComponent: () => viewPanel(),
  });
  const save = debounce(() => { if (!restoring) store(LAYOUT_KEY, dock.toJSON()); }, 300);
  dock.onDidLayoutChange(save);
  const saved = stored(LAYOUT_KEY);
  if (saved) {
    restoring = true;
    try { dock.fromJSON(saved); } catch (e) { console.warn('layout not restored', e); dock.clear(); }
    restoring = false;
  }
}

Alpine.data('desk', () => ({
  status: 'Connecting…', error: '', layoutText: '', states: [],

  get hasError() { return this.error !== ''; },
  get groups() { return this.states; },

  async init() {
    mountDock();
    window.desktop = {
      get layout() { return dock.toJSON(); },
      setLayout(json) { restoring = true; try { dock.fromJSON(json); } finally { restoring = false; } store(LAYOUT_KEY, dock.toJSON()); },
      audit, servers,
    };
    let list = [], config = {};
    try { list = await (await fetch('servers.json', { cache: 'no-store' })).json(); } catch (e) { this.error = 'servers.json could not be read: ' + e.message; }
    try { config = await (await fetch('config.json', { cache: 'no-store' })).json(); } catch (e) { config = {}; }
    sandboxOrigin = cleanOrigin(config.sandboxOrigin, location.origin);
    if (!sandboxOrigin) this.error = this.error || 'No valid sandboxOrigin in config.json (an origin other than this page\'s): views cannot be shown.';
    for (const s of Array.isArray(list) ? list : []) {
      if (!isObj(s) || typeof s.name !== 'string' || typeof s.url !== 'string') continue;
      const server = { name: s.name, title: s.title || s.name, client: new McpClient(s.url), views: new Map(), tools: [] };
      server.ready = connect(server);
      server.ready.catch(() => {});
      servers.set(s.name, server);
    }
    this.states = [...servers.values()].map(s => ({ name: s.name, title: s.title, note: 'connecting…', views: [] }));
    await Promise.allSettled([...servers.values()].map(s => s.ready));
    await this.refresh();
  },

  async refresh() {
    const out = [];
    for (const s of servers.values()) {
      let note = '';
      try { await s.ready; if (!s.views.size) note = 'no views'; }
      catch (e) { note = `not reachable: ${e.message}`; }
      out.push({ name: s.name, title: s.title, note, views: [...s.views.values()].map(v => ({ key: v.key, server: v.server, uri: v.uri, title: v.title })) });
    }
    this.states = out;
    this.status = `${out.length} server${out.length === 1 ? '' : 's'}, ${out.reduce((n, g) => n + g.views.length, 0)} views`;
  },

  openView(v) {
    const existing = dock.getPanel(v.key);
    if (existing) { existing.api.setActive(); return; }
    const n = dock.panels.length;
    dock.addPanel({ id: v.key, component: 'view', title: v.title, params: { server: v.server, uri: v.uri }, renderer: 'always',
                    floating: { x: 40 + 30 * (n % 8), y: 30 + 30 * (n % 8), width: 560, height: 420 } });
  },

  resetLayout() { dock.clear(); store(LAYOUT_KEY, null); this.layoutText = ''; },
  showLayout() { this.layoutText = JSON.stringify(dock.toJSON(), null, 2); },
  applyLayout() {
    try { window.desktop.setLayout(JSON.parse(this.layoutText)); this.error = ''; }
    catch (e) { this.error = 'Layout not applied: ' + e.message; }
  },
}));

window.Alpine = Alpine;
Alpine.start();
