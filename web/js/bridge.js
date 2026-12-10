// ViewHost: one MCP Apps view in a sandbox-proxy iframe, and the JSON-RPC bridge between it and its own MCP server.
// The decisions are bridge-core.js's (pure, tested in node); this file does the DOM and the calls.
//
// Left out on purpose: tool-input-partial, host-context-changed beyond size and theme, fullscreen and pip, ui/message and
// ui/update-model-context (the desktop has no conversation yet), resource list/subscribe relays, a view's own
// resources/read of anything but its server, prompts. A view never reaches another server.
import { classify, judgeViewMessage, fromView, buildCsp, cleanCsp, hostContext, hostCapabilities,
         uiMeta, UI_PROTOCOL_VERSION } from './bridge-core.js';

const TEARDOWN_WAIT_MS = 1500;

export class ViewHost {
  // opts: {container, sandboxOrigin, client (McpClient of the view's server), serverName, resource:{uri, html, meta},
  //        tools: () => Tool[] (the server's tools), tool? (the linked Tool), toolArgs? , toolResult? (a promise or value),
  //        theme, styles: () => {variables} (the desktop's theme, as MCP Apps style variables), onOpenLink(url),
  //        onAudit(entry), grantedPermissions? []}
  constructor(opts) {
    Object.assign(this, { grantedPermissions: [], theme: 'light', styles: () => ({}), onAudit: () => {}, onOpenLink: url => window.open(url, '_blank', 'noopener,noreferrer') }, opts);
    this.initialized = false;
    this.proxyReady = false;
    this.disposed = false;
    this.nextId = 1;
    this.pending = new Map();   // host-sent request id -> resolve
    this.iframe = null;
    this.listener = e => this.onMessage(e);
  }

  toolMap() { return new Map(this.tools().map(t => [t.name, t])); }

  audit(dir, what, extra = {}) {
    try { this.onAudit({ at: new Date().toISOString(), server: this.serverName, view: this.resource.uri, dir, what, ...extra }); }
    catch (e) { /* the log must never break the bridge */ }
  }

  start() {
    const f = document.createElement('iframe');
    f.className = 'view-frame';
    // The spec's proxy needs allow-scripts and allow-same-origin on ITS frame; the origin is the sandbox origin, never the desktop's.
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.setAttribute('title', this.resource.title || this.resource.uri);
    f.src = `${this.sandboxOrigin}/sandbox.html?host=${encodeURIComponent(location.origin)}`;
    window.addEventListener('message', this.listener);
    this.container.append(f);
    this.iframe = f;
    this.audit('host', 'csp', { csp: this.csp() });
    return this;
  }

  csp() { return buildCsp(uiMeta(this.resource.meta ? { _meta: this.resource.meta } : {}).csp); }

  postToProxy(msg) {
    if (this.disposed || !this.iframe || !this.iframe.contentWindow) return;
    this.iframe.contentWindow.postMessage(msg, this.sandboxOrigin);
  }

  // The host must send nothing to the view before it has the initialized notification; answers to its requests are fine.
  send(msg) {
    if (!this.initialized && !('result' in msg) && !('error' in msg)) return;
    this.audit('host->view', msg.method || 'response');
    this.postToProxy(msg);
  }
  respond(id, result) { this.send({ jsonrpc: '2.0', id, result }); }
  fail(id, code, message) { this.send({ jsonrpc: '2.0', id, error: { code, message } }); }
  notify(method, params) { this.send({ jsonrpc: '2.0', method, params }); }

  onMessage(e) {
    if (this.disposed || !this.iframe || !fromView(e, this.iframe.contentWindow, this.sandboxOrigin)) return;
    const m = e.data;
    if (classify(m) === 'notification' && m.method === 'ui/notifications/sandbox-proxy-ready') { this.sendResource(); return; }
    this.handle(m);
  }

  sendResource() {
    if (this.proxyReady) return;
    this.proxyReady = true;
    const ui = uiMeta({ _meta: this.resource.meta });
    const permissions = {};
    for (const k of Object.keys(ui.permissions || {})) if (this.grantedPermissions.includes(k)) permissions[k] = {};
    this.postToProxy({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-resource-ready',
                       params: { html: this.resource.html, csp: cleanCsp(ui.csp), permissions } });
  }

  async handle(m) {
    const d = judgeViewMessage(m, { initialized: this.initialized, tools: this.toolMap() });
    const id = m && m.id;
    switch (d.kind) {
      case 'drop': this.audit('view->host', 'dropped', { reason: d.reason }); return;
      case 'response': {
        const r = this.pending.get(id);
        if (r) { this.pending.delete(id); r(m); }
        return;
      }
      case 'error': this.audit('view->host', m.method, { error: d.message }); this.fail(id, d.code, d.message); return;
      case 'respond': this.respond(id, d.result); return;
      case 'initialize':
        this.initialized = false;   // a reload of the view starts the handshake again
        this.audit('view->host', 'ui/initialize');
        this.postToProxy({ jsonrpc: '2.0', id, result: {
          protocolVersion: UI_PROTOCOL_VERSION,
          hostCapabilities: hostCapabilities(),
          hostInfo: { name: 'substrate-desktop', version: '0.2.0' },
          hostContext: this.context() } });
        return;
      case 'initialized':
        if (this.initialized) return;
        this.initialized = true;
        this.audit('view->host', 'ui/notifications/initialized');
        this.pushToolState();
        return;
      case 'size': this.resize(d.height); return;
      case 'log': this.audit('view->host', 'notifications/message', { level: d.params.level }); return;
      case 'open-link':
        this.audit('view->host', 'ui/open-link', { url: d.url });
        this.onOpenLink(d.url);
        this.respond(id, {});
        return;
      case 'tools-call':
        this.audit('view->host', 'tools/call', { tool: d.name });
        try { this.respond(id, await this.client.callTool(d.name, d.args)); }
        catch (err) { this.fail(id, typeof err.code === 'number' ? err.code : -32603, String(err.message || err)); }
        return;
      case 'resources-read':
        this.audit('view->host', 'resources/read', { uri: d.uri });
        try { this.respond(id, await this.client.readResource(d.uri)); }
        catch (err) { this.fail(id, typeof err.code === 'number' ? err.code : -32603, String(err.message || err)); }
        return;
    }
  }

  // A docked panel has a fixed size: the view fills it (containerDimensions {width, height}).
  dims() {
    const r = this.container.getBoundingClientRect();
    return { width: Math.max(60, Math.floor(r.width)), height: Math.max(60, Math.floor(r.height)) };
  }

  context() {
    return hostContext({ theme: this.theme, dims: this.dims(), styles: this.styles(),
                         toolInfo: this.tool ? { tool: this.tool } : undefined,
                         locale: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  }

  // tool-input once, then the tool-result (or tool-cancelled), after initialized.
  async pushToolState() {
    this.notify('ui/notifications/tool-input', { arguments: this.toolArgs || {} });
    if (this.toolResult === undefined) return;
    try { this.notify('ui/notifications/tool-result', await this.toolResult); }
    catch (err) { this.notify('ui/notifications/tool-cancelled', { reason: String(err.message || err) }); }
  }

  // The panel's size is fixed (containerDimensions {width, height}): the frame always fills it, so size-changed only
  // tells the host what the view would like; nothing is resized (the spec resizes only flexible containers).
  resize(height) {
    this.audit('view->host', 'ui/notifications/size-changed', { height });
  }

  // Tell the view its room changed (the panel was resized).
  contextChanged() {
    if (!this.initialized) return;
    this.notify('ui/notifications/host-context-changed', { containerDimensions: this.dims() });
  }

  // Tell the view the desktop's theme changed (light or dark), with the new style variables.
  themeChanged(theme) {
    this.theme = theme;
    if (!this.initialized) return;
    const ctx = this.context();
    this.notify('ui/notifications/host-context-changed', ctx.styles ? { theme, styles: ctx.styles } : { theme });
  }

  request(method, params) {
    return new Promise(resolve => {
      const id = `h${this.nextId++}`;
      this.pending.set(id, resolve);
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  // ui/resource-teardown is a request: wait for the answer (up to a moment), then remove the frame.
  async dispose(reason = 'closed') {
    if (this.disposed) return;
    if (this.initialized) {
      await Promise.race([this.request('ui/resource-teardown', { reason }), new Promise(r => setTimeout(r, TEARDOWN_WAIT_MS))]);
    }
    this.disposed = true;
    window.removeEventListener('message', this.listener);
    if (this.iframe) this.iframe.remove();
    this.pending.clear();
  }
}
