// The host bridge's pure functions and the MCP client's SSE parsing, in node (no browser, no network). go test runs it.
import assert from 'node:assert/strict';
import { classify, viewUri, visibleToApp, cleanCsp, buildCsp, injectCsp, allowAttribute, safeLink, fromView,
         cleanOrigin, cleanSandbox, judgeViewMessage, hostContext, styleVariables, STYLE_VARIABLES } from '../web/js/bridge-core.js';
import { layoutProblems, placeNewView, floatBounds, firstWindows, barItems, edgeSpot, edgeShare, MIN_SIZE, FLOAT_SIZE, CASCADE } from '../web/js/layout.js';
import { cleanSettings, resolveTheme, dockOptions, DEFAULTS } from '../web/js/settings.js';
import { parseSse, McpClient } from '../web/js/mcp-client.js';
import { connectServer } from '../web/js/server.js';

// JSON-RPC shape
assert.equal(classify({ jsonrpc: '2.0', id: 1, method: 'ping' }), 'request');
assert.equal(classify({ jsonrpc: '2.0', method: 'x' }), 'notification');
assert.equal(classify({ jsonrpc: '2.0', id: 1, result: {} }), 'response');
for (const bad of [null, 'x', [], {}, { jsonrpc: '1.0', id: 1, method: 'a' }, { jsonrpc: '2.0', id: {}, method: 'a' },
                   { jsonrpc: '2.0', id: 1, result: {}, error: {} }, { jsonrpc: '2.0', id: 1 }]) assert.equal(classify(bad), 'invalid', JSON.stringify(bad));

// tool linkage and visibility
assert.equal(viewUri({ _meta: { ui: { resourceUri: 'ui://a/b.html' } } }), 'ui://a/b.html');
assert.equal(viewUri({ _meta: { 'ui/resourceUri': 'ui://a/old.html' } }), 'ui://a/old.html');
assert.equal(viewUri({ _meta: { ui: { resourceUri: 'https://evil/' } } }), null);
assert.equal(visibleToApp({}), true);
assert.equal(visibleToApp({ _meta: { ui: { visibility: ['model'] } } }), false);
assert.equal(visibleToApp({ _meta: { ui: { visibility: ['app'] } } }), true);
assert.equal(visibleToApp({ _meta: { ui: { visibility: 'app' } } }), false);

// CSP: default, declared domains, and injection attempts
assert.equal(buildCsp(undefined), "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'self'");
const c = buildCsp({ connectDomains: ['https://api.example.com', "https://x.com; script-src *", "'self'", 'https://a b'], resourceDomains: ['https://cdn.example.com'], frameDomains: ['https://f.example.com:8443'] });
assert.match(c, /connect-src https:\/\/api\.example\.com;/);
assert.match(c, /script-src 'self' 'unsafe-inline' https:\/\/cdn\.example\.com;/);
assert.match(c, /frame-src https:\/\/f\.example\.com:8443;/);
assert.ok(!c.includes('script-src *') && !c.includes("'self'; script"));
assert.equal(cleanCsp({ connectDomains: ['javascript:alert(1)', 'https://ok.dev'] }).dropped.length, 1);
// the CSP meta comes first, whatever the document holds
const doc = '<!doctype html><script>var s="<head>"</script><html><head></head></html>';
assert.ok(injectCsp(doc, "default-src 'none'").startsWith('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">'));
assert.ok(injectCsp('x', 'a"b').includes('a&quot;b'));

// permissions, links, origins, sandbox
assert.equal(allowAttribute({ camera: {}, clipboardWrite: {} }, []), '');
assert.equal(allowAttribute({ camera: {}, clipboardWrite: {}, microphone: {} }, ['clipboardWrite', 'camera']), 'camera; clipboard-write');
assert.equal(safeLink('https://example.com/a?b=1'), 'https://example.com/a?b=1');
for (const u of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '/relative', '', 5, null]) assert.equal(safeLink(u), null, String(u));
assert.equal(cleanOrigin('http://localhost:8081', 'http://localhost:8080'), 'http://localhost:8081');
assert.equal(cleanOrigin('http://localhost:8080', 'http://localhost:8080'), null);   // not the host's own
assert.equal(cleanOrigin('http://localhost:8081/x', 'http://localhost:8080'), null);
assert.equal(cleanOrigin('', 'http://h'), null);
assert.equal(cleanSandbox('allow-same-origin allow-scripts allow-top-navigation'), 'allow-scripts');
assert.equal(cleanSandbox(undefined), 'allow-scripts allow-forms');

// event.source / origin check
const win = {}, other = {};
assert.equal(fromView({ source: win, origin: 'http://s:1' }, win, 'http://s:1'), true);
assert.equal(fromView({ source: other, origin: 'http://s:1' }, win, 'http://s:1'), false);
assert.equal(fromView({ source: win, origin: 'http://evil' }, win, 'http://s:1'), false);
assert.equal(fromView({ source: win, origin: 'null' }, win, undefined), false);
assert.equal(fromView({ source: win, origin: 'http://s:1' }, null, 'http://s:1'), false);

// what a view may ask
const tools = new Map([['shout', { name: 'shout', _meta: { ui: { visibility: ['app'] } } }], ['plain', { name: 'plain' }],
                       ['modelonly', { name: 'modelonly', _meta: { ui: { visibility: ['model'] } } }]]);
const st = (initialized = true) => ({ initialized, tools });
const req = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });
assert.equal(judgeViewMessage(req('ui/initialize', { protocolVersion: '2026-01-26' }), st(false)).kind, 'initialize');
assert.equal(judgeViewMessage(req('ui/initialize', {}), st(false)).code, -32602);
assert.equal(judgeViewMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, st(false)).kind, 'initialized');
assert.equal(judgeViewMessage(req('tools/call', { name: 'shout' }), st(false)).code, -32002);   // before initialized
assert.equal(judgeViewMessage(req('ping'), st(false)).kind, 'respond');
assert.deepEqual(judgeViewMessage(req('tools/call', { name: 'shout', arguments: { text: 'a' } }), st()), { kind: 'tools-call', name: 'shout', args: { text: 'a' } });
assert.equal(judgeViewMessage(req('tools/call', { name: 'plain' }), st()).kind, 'tools-call');
assert.match(judgeViewMessage(req('tools/call', { name: 'modelonly' }), st()).message, /not available to views/);
assert.match(judgeViewMessage(req('tools/call', { name: 'nope' }), st()).message, /unknown tool/);
assert.equal(judgeViewMessage(req('tools/call', { name: 'shout', arguments: [] }), st()).code, -32602);
assert.equal(judgeViewMessage(req('tools/call', {}), st()).code, -32602);
assert.equal(judgeViewMessage(req('ui/open-link', { url: 'javascript:1' }), st()).code, -32000);
assert.deepEqual(judgeViewMessage(req('ui/open-link', { url: 'https://a.dev/' }), st()), { kind: 'open-link', url: 'https://a.dev/' });
assert.equal(judgeViewMessage(req('ui/message', {}), st()).code, -32601);
assert.equal(judgeViewMessage(req('ui/something-new', {}), st()).code, -32601);           // ui/ methods are never relayed
assert.equal(judgeViewMessage(req('prompts/get', { name: 'x' }), st()).code, -32601);     // nor anything else unlisted
assert.equal(judgeViewMessage(req('ui/request-display-mode', { mode: 'fullscreen' }), st()).result.mode, 'inline');
assert.deepEqual(judgeViewMessage({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: 10, height: 20 } }, st()), { kind: 'size', width: 10, height: 20 });
assert.equal(judgeViewMessage({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: 'x', height: 20 } }, st()).kind, 'drop');
assert.equal(judgeViewMessage({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: 1, height: 2 } }, st(false)).kind, 'drop');
assert.equal(judgeViewMessage('hi', st()).kind, 'drop');
assert.equal(judgeViewMessage({ jsonrpc: '2.0', id: 'h1', result: {} }, st()).kind, 'response');

// SSE parsing
assert.deepEqual(parseSse('event: message\r\ndata: {"a":1}\r\n\r\n: comment\ndata: x\ndata: y\n\n'), [{ event: 'message', data: '{"a":1}' }, { event: 'message', data: 'x\ny' }]);
assert.deepEqual(parseSse('data: last'), [{ event: 'message', data: 'last' }]);

// the client: session id, JSON and SSE replies, a 404 re-initialises once (a fake fetch)
const calls = [];
const reply = (body, { type = 'application/json', status = 200, sid } = {}) => ({ status, ok: status < 400,
  headers: { get: k => ({ 'content-type': type, 'mcp-session-id': sid }[k.toLowerCase()] ?? null) },
  text: async () => body, json: async () => JSON.parse(body) });
let sessions = 0;
const fake = async (url, init) => {
  const m = init.method === 'POST' ? JSON.parse(init.body) : { method: 'DELETE' };
  calls.push({ method: m.method, sid: init.headers['Mcp-Session-Id'], accept: init.headers.Accept, ver: init.headers['MCP-Protocol-Version'], ext: m.params?.capabilities?.extensions });
  if (m.method === 'initialize') return reply(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 's' } } })}\n\n`, { type: 'text/event-stream', sid: 'S' + ++sessions });
  if (m.method === 'notifications/initialized') return reply('', { status: 202 });
  if (m.method === 'tools/list' && calls.filter(c => c.method === 'tools/list').length === 1 && sessions === 1) return reply('gone', { status: 404 });
  if (m.method === 'tools/list') return reply(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 't' }] } }));
  return reply('', { status: 202 });
};
const cl = new McpClient('/mcp/x/mcp', { fetch: fake });
assert.deepEqual(await cl.listTools(), [{ name: 't' }]);
assert.deepEqual(calls[0].ext, { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } });
assert.ok(calls[0].accept.includes('text/event-stream') && calls[0].sid === undefined);
assert.equal(calls.filter(c => c.method === 'initialize').length, 2);          // re-initialised after the 404
assert.equal(calls.at(-1).sid, 'S2'); assert.equal(calls.at(-1).ver, '2025-06-18');
// a failed initialize is not kept: the next request tries again
let down = true;
const flaky = new McpClient('/mcp/x/mcp', { fetch: (u, i) => down ? Promise.resolve(reply('no', { status: 502 })) : fake(u, i) });
await assert.rejects(flaky.listTools(), /HTTP 502/);
down = false;
assert.deepEqual(await flaky.listTools(), [{ name: 't' }]);
// a restarted server: requests in flight together share one new session
let live = 'A', inits = 0;
const restarting = new McpClient('/mcp/x/mcp', { fetch: async (u, i) => {
  const m = JSON.parse(i.body);
  if (m.method === 'initialize') { inits++; return reply(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18' } }), { sid: live }); }
  if (m.method === 'notifications/initialized') return reply('', { status: 202 });
  if (i.headers['Mcp-Session-Id'] !== live) return reply('gone', { status: 404 });
  return reply(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }));
} });
await restarting.connect();
live = 'B';
await Promise.all([restarting.request('a'), restarting.request('b'), restarting.request('c')]);
assert.equal(inits, 2);
// the desktop's connection to a server: one that was down is tried again, one up or being tried is not
let answers = false, tries = 0, changes = [], reloaded = 0;
const srv = { waiting: new Set() };
const attempt = () => connectServer(srv, async () => { tries++; if (!answers) throw new Error('no'); }, () => changes.push(srv.state));
await assert.rejects(attempt(), /no/);
assert.deepEqual([srv.state, srv.error, srv.failed], ['down', 'no', true]);
srv.waiting.add(() => reloaded++);
await assert.rejects(attempt(), /no/);
assert.equal(reloaded, 0);
answers = true;
await Promise.all([attempt(), attempt()]);
await attempt();
assert.deepEqual([tries, reloaded, srv.waiting.size, srv.state, srv.error, srv.failed], [3, 1, 0, 'up', '', false]);
assert.deepEqual(changes, ['checking', 'down', 'checking', 'down', 'checking', 'up']);
// the theme: the spec's 76 standard variables; only those, with plain values, reach a view in hostContext.styles
assert.equal(STYLE_VARIABLES.length, 76);
assert.equal(new Set(STYLE_VARIABLES).size, 76);
const sv = styleVariables(k => ({ '--color-text-primary': ' #1f2328 ', '--font-sans': 'system-ui, sans-serif', '--color-background-primary': 'red;} body{x:y',
                                 '--shadow-sm': '<b>', '--not-standard': '#000' }[k] || ''));
assert.deepEqual(sv, { '--color-text-primary': '#1f2328', '--font-sans': 'system-ui, sans-serif' });
const hc = hostContext({ theme: 'dark', dims: { width: 800, height: 600 }, styles: { variables: sv } });
assert.equal(hc.theme, 'dark');
assert.deepEqual(hc.containerDimensions, { width: 800, height: 600 });
assert.deepEqual(hc.styles, { variables: sv });
assert.equal(hostContext({ styles: { variables: {} } }).styles, undefined);

// the layout: sound JSON is applied; tiny groups, floating windows and popouts are not
const leaf = (views, size) => ({ type: 'leaf', data: { views, activeView: views[0], id: views[0] }, size });
const panels = { a: { id: 'a' }, b: { id: 'b' } };
const two = { grid: { root: { type: 'branch', data: [leaf(['a'], 700), leaf(['b'], 600)], size: 800 }, width: 1300, height: 800, orientation: 'HORIZONTAL' }, panels };
assert.deepEqual(layoutProblems(two), []);
const narrow = structuredClone(two); narrow.grid.root.data[1].size = MIN_SIZE.width - 1;
assert.match(layoutProblems(narrow).join(), /too small/);
const short = { grid: { root: { type: 'branch', data: [leaf(['a'], 700), leaf(['b'], 100)], size: 1300 }, width: 1300, height: 800, orientation: 'VERTICAL' }, panels };
assert.match(layoutProblems(short).join(), /1300x100 is too small/);
assert.match(layoutProblems({ ...two, floatingGroups: [{ data: { views: ['a'] }, position: { left: 0, top: 0, width: 300, height: 250 } }] }).join(), /floating window 0/);
assert.deepEqual(layoutProblems({ ...two, floatingGroups: [{ data: { views: ['a'] }, position: { left: 0, top: 0, width: 640, height: 420 } }] }), []);
assert.match(layoutProblems({ ...two, popoutGroups: [{}] }).join(), /popout/);
assert.match(layoutProblems({ grid: { root: { type: 'branch', data: [leaf(['zz'], 700)] }, width: 700, height: 500, orientation: 'HORIZONTAL' }, panels }).join(), /not in panels/);
for (const bad of [null, [], {}, { grid: {} }]) assert.ok(layoutProblems(bad).length, JSON.stringify(bad));
// a new view fills the workspace, the second splits beside it, later ones are tabs in the active group
assert.deepEqual(placeNewView([], null, 'split-then-tabs'), {});
assert.deepEqual(placeNewView(['1'], '1', 'split-then-tabs'), { position: { referenceGroup: '1', direction: 'right' } });
assert.deepEqual(placeNewView(['1', '2'], '1', 'split-then-tabs'), { position: { referenceGroup: '1', direction: 'within' } });
assert.deepEqual(placeNewView(['1', '2'], null, 'split-then-tabs'), { position: { referenceGroup: '2', direction: 'within' } });
assert.deepEqual(placeNewView(['1'], '1', 'tabs'), { position: { referenceGroup: '1', direction: 'within' } });
assert.deepEqual(placeNewView(['1', '2'], '1', 'split'), { position: { referenceGroup: '1', direction: 'right' } });
// floating: cascading windows, kept inside the work area
const area = { width: 1500, height: 800 };
assert.deepEqual(placeNewView([], null, 'floating', true, 0, area), { floating: { position: { left: 24, top: 16 }, width: 900, height: 560 } });
assert.deepEqual(placeNewView(['1'], '1', 'floating', true, 2, area).floating.position, { left: 24 + 2 * CASCADE.step, top: 16 + 2 * CASCADE.step });
assert.deepEqual(floatBounds(CASCADE.every, area).position, floatBounds(0, area).position);   // starts again at the top left
const small = floatBounds(7, { width: 700, height: 450 });   // a small area: no smaller than FLOAT_SIZE allows, inside the area
assert.ok(small.width >= Math.min(FLOAT_SIZE.width, 700 - 48) && small.position.left + small.width <= 700 && small.position.top + small.height <= 450);
assert.ok(floatBounds(0, null).width >= MIN_SIZE.width);
assert.deepEqual(placeNewView(['1'], '1', 'floating', false), { position: { referenceGroup: '1', direction: 'right' } });

assert.equal(floatBounds(0, { ...area, top: 40 }).position.top, floatBounds(0, area).position.top + 40);   // below the bar
assert.equal(DEFAULTS.newWindows, 'tabs');   // a new window is a tab in the bar

// a floating window dragged to an edge: a tile there, a tab on the bar, and nothing elsewhere
const work = { width: 1400, height: 760, top: 40 };
for (const [x, y, spot] of [[700, 10, 'bar'], [2, 10, 'bar'], [-5, 300, 'left'], [1399, 300, 'right'], [700, 799, 'bottom'], [700, 300, null], [30, 60, null]]) assert.equal(edgeSpot(x, y, work), spot);
assert.equal(edgeShare(1, 1400, 320), 700);
assert.equal(edgeShare(2, 1500, 320), 500);
assert.equal(edgeShare(2, 900, 320), 0);   // no room for one more

// what a composition puts in the bar: named http(s) pages, each name once, their width within bounds
assert.deepEqual(barItems([{ name: 'clock', url: 'http://127.0.0.1:1/', width: 9999 }, { name: 'clock', url: 'http://127.0.0.1:2/' }, { name: 'x', url: 'javascript:1' },
                           { name: 'y', url: '/here' }, { url: 'http://127.0.0.1/' }, null, { name: 'mic', title: 'Microphone', url: 'https://a.test/m' }]),
                 [{ name: 'clock', title: 'clock', url: 'http://127.0.0.1:1/', width: 480 }, { name: 'mic', title: 'Microphone', url: 'https://a.test/m', width: 120 }]);
for (const none of [undefined, null, {}, 'x']) assert.deepEqual(barItems(none), []);

// a first visit's windows: side by side by their shares, those there are, and as many as have room
const open = [{ app: 'a', width: 1 }, { app: 'gone' }, { app: 'b', width: 2 }, { app: 'a' }, null, 'b'];
assert.deepEqual(firstWindows(open, ['a', 'b', 'c'], 1500), [{ app: 'a', width: 500 }, { app: 'b', width: 1000 }]);
assert.deepEqual(firstWindows([{ app: 'a' }, { app: 'b', width: -1 }], ['a', 'b'], 1000), [{ app: 'a', width: 500 }, { app: 'b', width: 500 }]);
assert.deepEqual(firstWindows(open, ['a', 'b'], 390), [{ app: 'a', width: 390 }]);
for (const none of [undefined, null, {}, [], [{ app: 'zz' }]]) assert.deepEqual(firstWindows(none, ['a'], 1500), []);

// settings: defaults, choices, ranges; what they mean for Dockview
assert.deepEqual(cleanSettings(null), DEFAULTS);
assert.deepEqual(cleanSettings({ appearance: 'neon', gap: 'x', floating: 'no', extra: 1 }), DEFAULTS);
assert.deepEqual(cleanSettings({ appearance: 'dark', gap: 99, newWindows: 'tabs', dragging: false }),
                 { ...DEFAULTS, appearance: 'dark', gap: 24, newWindows: 'tabs', dragging: false });
assert.equal(cleanSettings({ gap: -3 }).gap, 0);
assert.equal(cleanSettings({ gap: '' }).gap, DEFAULTS.gap);
assert.equal(resolveTheme({ appearance: 'system' }, true), 'dark');
assert.equal(resolveTheme({ appearance: 'light' }, true), 'light');
assert.deepEqual(dockOptions(DEFAULTS), { disableFloatingGroups: false, disableDnd: false, singleTabMode: 'default' });
assert.deepEqual(dockOptions({ ...DEFAULTS, floating: false, dragging: false, singleTab: true }),
                 { disableFloatingGroups: true, disableDnd: true, singleTabMode: 'fullwidth' });
console.log('bridge.test: ok');
