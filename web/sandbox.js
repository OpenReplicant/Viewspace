// The sandbox proxy. Its page URL is /sandbox.html?host=<the desktop's origin>; it talks only to that origin.
//   proxy -> host   ui/notifications/sandbox-proxy-ready
//   host -> proxy   ui/notifications/sandbox-resource-ready {html, csp?, permissions?, sandbox?}
// Everything else is relayed unchanged, both ways, except methods that start with ui/notifications/sandbox-.
// The proxy never makes up a request or a notification of its own (spec: SHOULD NOT).
import { buildCsp, injectCsp, allowAttribute, cleanSandbox, isObj } from './js/bridge-core.js';

const host = (() => {
  try { const u = new URL(new URLSearchParams(location.search).get('host') || ''); return /^https?:$/.test(u.protocol) ? u.origin : null; }
  catch (e) { return null; }
})();
const ALL = ['camera', 'microphone', 'geolocation', 'clipboardWrite'];   // the host has already chosen which to grant
let inner = null;

function mount(params) {
  if (inner || !isObj(params) || typeof params.html !== 'string') return;   // one view per proxy
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', cleanSandbox(params.sandbox));
  const allow = allowAttribute(params.permissions, ALL);
  if (allow) f.setAttribute('allow', allow);
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.srcdoc = injectCsp(params.html, buildCsp(params.csp));
  f.className = 'view';
  document.body.append(f);
  inner = f;
}

if (host) {
  window.addEventListener('message', e => {
    const m = e.data;
    if (e.source === parent) {
      if (e.origin !== host || !isObj(m)) return;
      if (m.method === 'ui/notifications/sandbox-resource-ready') { mount(m.params); return; }
      if (typeof m.method === 'string' && m.method.startsWith('ui/notifications/sandbox-')) return;
      if (inner) inner.contentWindow.postMessage(m, '*');   // the inner frame's origin is opaque: "*" is the only target
    } else if (inner && e.source === inner.contentWindow && isObj(m)) {
      if (typeof m.method === 'string' && m.method.startsWith('ui/notifications/sandbox-')) return;
      parent.postMessage(m, host);
    }
  });
  parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-proxy-ready', params: {} }, host);
}
