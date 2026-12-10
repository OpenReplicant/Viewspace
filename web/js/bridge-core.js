// The MCP Apps host bridge, pure part: validation and decisions, no DOM and no network, so node can test it
// (desktop/web/tests via scripts/tests/desktop_bridge.test.mjs). bridge.js does the iframe and the I/O.
// Spec: modelcontextprotocol/ext-apps, specification/2026-01-26/apps.mdx (SEP-1865). Notes: docs/mcp-apps-host-notes.md.

export const APP_MIME = 'text/html;profile=mcp-app';
export const UI_PROTOCOL_VERSION = '2026-01-26';

export const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const validId = id => (typeof id === 'string' && id !== '') || (typeof id === 'number' && Number.isFinite(id));

// 'request' | 'notification' | 'response' | 'invalid'
export function classify(msg) {
  if (!isObj(msg) || msg.jsonrpc !== '2.0') return 'invalid';
  const hasMethod = typeof msg.method === 'string' && msg.method !== '';
  if (hasMethod) {
    if ('id' in msg) return validId(msg.id) ? 'request' : 'invalid';
    return 'notification';
  }
  if (validId(msg.id) && ('result' in msg) !== ('error' in msg)) return 'response';
  return 'invalid';
}

// ---- what a server declares
export const uiMeta = o => (isObj(o) && isObj(o._meta) && isObj(o._meta.ui)) ? o._meta.ui : {};

// A tool's view: _meta.ui.resourceUri (the deprecated flat key _meta["ui/resourceUri"] is read too). Only ui:// counts.
export function viewUri(tool) {
  const u = uiMeta(tool).resourceUri ?? (isObj(tool && tool._meta) ? tool._meta['ui/resourceUri'] : undefined);
  return typeof u === 'string' && u.startsWith('ui://') ? u : null;
}

// _meta.ui.visibility defaults to ["model","app"]; a view may call a tool only when "app" is in it.
export function visibleToApp(tool) {
  const v = uiMeta(tool).visibility;
  if (v === undefined) return true;
  return Array.isArray(v) && v.includes('app');
}

// ---- CSP (spec: "CSP Enforcement"; the default is restrictive, and the host builds it only from declared domains)
const DOMAIN = /^(https?|wss?):\/\/[A-Za-z0-9.*-]+(:[0-9]{1,5})?$|^(https?|wss?):\/\/\[[0-9a-fA-F:]+\](:[0-9]{1,5})?$/;
const KEYS = ['connectDomains', 'resourceDomains', 'frameDomains', 'baseUriDomains'];

// Keep only well-formed origins (no spaces, semicolons, quotes, paths): a declared domain can never add a directive.
export function cleanCsp(csp) {
  const out = { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [], dropped: [] };
  if (!isObj(csp)) return out;
  for (const k of KEYS) {
    for (const d of Array.isArray(csp[k]) ? csp[k] : []) {
      if (typeof d === 'string' && DOMAIN.test(d)) out[k].push(d); else out.dropped.push(String(d));
    }
  }
  return out;
}

export function buildCsp(csp) {
  const c = cleanCsp(csp);
  const j = a => a.join(' ');
  const res = c.resourceDomains.length ? ' ' + j(c.resourceDomains) : '';
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline'${res}`,
    `style-src 'self' 'unsafe-inline'${res}`,
    `img-src 'self' data:${res}`,
    `font-src 'self'${res}`,
    `media-src 'self' data:${res}`,
    c.connectDomains.length ? `connect-src ${j(c.connectDomains)}` : "connect-src 'none'",   // the spec's default; its example says 'self'
    c.frameDomains.length ? `frame-src ${j(c.frameDomains)}` : "frame-src 'none'",
    "object-src 'none'",
    c.baseUriDomains.length ? `base-uri ${j(c.baseUriDomains)}` : "base-uri 'self'",
  ].join('; ');
}

// The view's document, with a <meta> CSP as the first thing the parser sees. Always prepended (never searched for
// a <head>: a view could hide a fake "<head>" inside a script to dodge the policy). Our doctype comes first, so
// the view's own doctype and <html>/<head> tags are harmless repeats.
export function injectCsp(html, csp) {
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, '&quot;')}">` + html;
}

// Iframe `allow` attribute: only what the resource asks for AND the host grants.
const ALLOW_NAMES = { camera: 'camera', microphone: 'microphone', geolocation: 'geolocation', clipboardWrite: 'clipboard-write' };
export function allowAttribute(requested, granted = []) {
  if (!isObj(requested)) return '';
  return Object.keys(ALLOW_NAMES).filter(k => k in requested && granted.includes(k)).map(k => ALLOW_NAMES[k]).join('; ');
}

// ui/open-link: http(s) only, and a plain absolute URL.
export function safeLink(url) {
  if (typeof url !== 'string' || url.length > 4096) return null;
  try { const u = new URL(url); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; }
  catch (e) { return null; }
}

// Is this message from the view's own frame (the sandbox proxy's window, on the sandbox origin)? Both must match.
export function fromView(event, frameWindow, sandboxOrigin) {
  return !!frameWindow && !!sandboxOrigin && event.source === frameWindow && event.origin === sandboxOrigin;
}

// The sandbox origin from config: an http(s) origin with nothing else, and not the host's own.
export function cleanOrigin(value, hostOrigin) {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value);
    if (!/^https?:$/.test(u.protocol) || u.origin !== value.replace(/\/$/, '') || u.origin === hostOrigin) return null;
    return u.origin;
  } catch (e) { return null; }
}

// Inner-iframe sandbox tokens a host may ask for; allow-same-origin is never among them.
const SANDBOX_OK = ['allow-scripts', 'allow-forms', 'allow-popups', 'allow-modals', 'allow-downloads'];
export function cleanSandbox(value) {
  const want = typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : [];
  const keep = want.filter(t => SANDBOX_OK.includes(t));
  return (keep.length ? keep : ['allow-scripts', 'allow-forms']).join(' ');
}

// The MCP Apps standard style variables (spec, "Theming"): a host may send any subset in hostContext.styles.variables.
export const STYLE_VARIABLES = [
  ...['primary', 'secondary', 'tertiary', 'inverse', 'ghost', 'info', 'danger', 'success', 'warning', 'disabled'].map(k => `--color-background-${k}`),
  ...['primary', 'secondary', 'tertiary', 'inverse', 'info', 'danger', 'success', 'warning', 'disabled', 'ghost'].map(k => `--color-text-${k}`),
  ...['primary', 'secondary', 'tertiary', 'inverse', 'ghost', 'info', 'danger', 'success', 'warning', 'disabled'].map(k => `--color-border-${k}`),
  ...['primary', 'secondary', 'inverse', 'info', 'danger', 'success', 'warning'].map(k => `--color-ring-${k}`),
  '--font-sans', '--font-mono',
  ...['normal', 'medium', 'semibold', 'bold'].map(k => `--font-weight-${k}`),
  ...['xs', 'sm', 'md', 'lg'].map(k => `--font-text-${k}-size`),
  ...['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'].map(k => `--font-heading-${k}-size`),
  ...['xs', 'sm', 'md', 'lg'].map(k => `--font-text-${k}-line-height`),
  ...['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'].map(k => `--font-heading-${k}-line-height`),
  ...['xs', 'sm', 'md', 'lg', 'xl', 'full'].map(k => `--border-radius-${k}`),
  '--border-width-regular',
  ...['hairline', 'sm', 'md', 'lg'].map(k => `--shadow-${k}`),
];

// Keep only standard names with plain values (no markup, no rule breaks), as read from the desktop's own stylesheet.
export function styleVariables(read) {
  const out = {};
  for (const k of STYLE_VARIABLES) {
    const v = String(read(k) || '').trim();
    if (v && v.length <= 300 && !/[<>{};]/.test(v)) out[k] = v;
  }
  return out;
}

// dims: {width, height} (fixed: a docked panel's size; the view fills it) or {maxWidth, maxHeight} (flexible).
export function hostContext({ theme = 'light', dims, styles, toolInfo, locale, timeZone } = {}) {
  const ctx = { theme, displayMode: 'inline', availableDisplayModes: ['inline'],
                containerDimensions: dims || { maxHeight: 800, maxWidth: 1200 },
                platform: 'web', userAgent: 'substrate-desktop/0.2.0' };
  if (styles && isObj(styles.variables) && Object.keys(styles.variables).length) ctx.styles = { variables: { ...styles.variables } };
  if (toolInfo) ctx.toolInfo = toolInfo;
  if (locale) ctx.locale = locale;
  if (timeZone) ctx.timeZone = timeZone;
  return ctx;
}




export const hostCapabilities = () => ({ openLinks: {}, serverTools: {}, serverResources: {}, logging: {}, sandbox: {} });

// ---- what a view may ask of the host. Decide, never act: bridge.js carries the decision out.
// state: {initialized: bool, tools: Map(name -> Tool) of the view's OWN server}.
// Returns {kind, ...}: initialize | initialized | size | log | respond{result} | error{code,message} | tools-call{name,args}
// | resources-read{uri} | open-link{url} | drop{reason}.
const ERR = (code, message) => ({ kind: 'error', code, message });
export function judgeViewMessage(msg, state) {
  const c = classify(msg);
  if (c === 'invalid') return { kind: 'drop', reason: 'not JSON-RPC 2.0' };
  if (c === 'response') return { kind: 'response' };   // an answer to a request the host sent (teardown)
  const { method } = msg;
  const params = isObj(msg.params) ? msg.params : {};
  if (c === 'notification') {
    if (method === 'ui/notifications/initialized') return { kind: 'initialized' };
    if (!state.initialized) return { kind: 'drop', reason: `${method} before initialized` };
    if (method === 'ui/notifications/size-changed') {
      const { width, height } = params;
      if (![width, height].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)) return { kind: 'drop', reason: 'bad size' };
      return { kind: 'size', width, height };
    }
    if (method === 'notifications/message') return { kind: 'log', params };
    return { kind: 'drop', reason: `unsupported notification ${method}` };
  }
  // a request
  if (method === 'ui/initialize') {
    if (typeof params.protocolVersion !== 'string') return ERR(-32602, 'protocolVersion is required');
    return { kind: 'initialize', appCapabilities: isObj(params.appCapabilities) ? params.appCapabilities : {} };
  }
  if (method === 'ping') return { kind: 'respond', result: {} };
  if (!state.initialized) return ERR(-32002, 'ui/initialize and ui/notifications/initialized come first');
  switch (method) {
    case 'tools/call': {
      const { name, arguments: args } = params;
      if (typeof name !== 'string' || name === '') return ERR(-32602, 'tools/call needs a tool name');
      if (args !== undefined && !isObj(args)) return ERR(-32602, 'arguments must be an object');
      const tool = state.tools.get(name);
      if (!tool) return ERR(-32602, `unknown tool: ${name}`);
      if (!visibleToApp(tool)) return ERR(-32602, `tool ${name} is not available to views`);
      return { kind: 'tools-call', name, args: args || {} };
    }
    case 'resources/read':
      if (typeof params.uri !== 'string' || params.uri === '') return ERR(-32602, 'resources/read needs a uri');
      return { kind: 'resources-read', uri: params.uri };
    case 'ui/open-link': {
      const url = safeLink(params.url);
      return url ? { kind: 'open-link', url } : ERR(-32000, 'Invalid URL');
    }
    case 'ui/request-display-mode':
      return { kind: 'respond', result: { mode: 'inline' } };   // the only mode this host has
    case 'ui/message':
    case 'ui/update-model-context':
      return ERR(-32601, `${method} is not supported by this host (no conversation)`);
    default:
      // Never forward ui/ methods; anything else a server could take is not relayed either (spec: the host MAY block).
      return ERR(-32601, `method not supported: ${method}`);
  }
}
