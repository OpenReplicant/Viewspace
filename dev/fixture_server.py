"""A tiny MCP server with one ui:// view, for developing and testing the desktop (D3).

    "/home/pete/Projects/Dual-Process Harness/.venv/bin/python" desktop/dev/fixture_server.py --port 8101

It serves Streamable HTTP at /mcp. The view (ui://fixture/echo.html) is an HTML page that asks its host to call the
`shout` tool and shows the result. `shout` is visible to the app only; `hello` links the view and is read-only,
so the desktop can run it when the view opens. Needs the `mcp` package (2.x, `mcp.server.apps`).
"""
from __future__ import annotations

import argparse

from mcp.server.apps import Apps, ResourceCsp
from mcp.server.mcpserver import MCPServer

VIEW_URI = "ui://fixture/echo.html"

VIEW_HTML = """<!doctype html>
<html><head><meta charset="utf-8"><title>Fixture</title></head>
<body style="font:14px system-ui;margin:12px">
<h3>Fixture view</h3>
<p>Greeting from the tool that opened me: <b id="greeting">(waiting)</b></p>
<input id="word" value="hello"> <button id="go">Shout through the host</button>
<p>Result: <b id="out">(none yet)</b></p>
<script>
// A minimal MCP Apps view, no SDK: JSON-RPC over postMessage to the host (the parent window).
let next = 1;
const pending = new Map();
const post = (m) => parent.postMessage(Object.assign({jsonrpc: '2.0'}, m), '*');
const request = (method, params) => new Promise((resolve, reject) => {
  const id = next++;
  pending.set(id, {resolve, reject});
  post({id, method, params});
});
window.addEventListener('message', (e) => {
  if (e.source !== parent) return;
  const m = e.data || {};
  if (m.id !== undefined && !m.method && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
  } else if (m.method === 'ui/notifications/tool-result') {
    const c = (m.params.content || [])[0];
    document.getElementById('greeting').textContent = c ? c.text : '(empty)';
  } else if (m.method === 'ui/resource-teardown') {
    post({id: m.id, result: {}});
  }
});
document.getElementById('go').addEventListener('click', async () => {
  const out = document.getElementById('out');
  try {
    const r = await request('tools/call', {name: 'shout', arguments: {text: document.getElementById('word').value}});
    out.textContent = r.content[0].text;
  } catch (err) { out.textContent = 'error: ' + err.message; }
});
(async () => {
  await request('ui/initialize', {protocolVersion: '2026-01-26', appCapabilities: {},
                                  clientInfo: {name: 'fixture-view', version: '0.1.0'}});
  post({method: 'ui/notifications/initialized', params: {}});
  new ResizeObserver(() => post({method: 'ui/notifications/size-changed',
    params: {width: document.body.scrollWidth, height: document.body.scrollHeight}})).observe(document.body);
})();
</script>
</body></html>
"""


def build() -> MCPServer:
    apps = Apps()

    @apps.tool(resource_uri=VIEW_URI, description="Greet; the fixture view shows the result.",
               annotations={"readOnlyHint": True})
    def hello() -> str:
        return "hello from the fixture"

    @apps.tool(resource_uri=VIEW_URI, visibility=["app"], description="Upper-case a word (the view calls this).")
    def shout(text: str) -> str:
        return text.upper() + "!"

    @apps.tool(resource_uri=VIEW_URI, visibility=["model"], description="Model-only: a view must not call this.")
    def model_only() -> str:
        return "model only"

    apps.add_html_resource(VIEW_URI, VIEW_HTML, name="fixture-echo", title="Fixture echo",
                           description="Shows the greeting and calls shout through the host.",
                           csp=ResourceCsp(connect_domains=[]))
    mcp = MCPServer("fixture", extensions=[apps])

    @mcp.tool(description="A tool with no view (visibility defaults to model and app, so a view may call it).")
    def plain() -> str:
        return "plain"

    return mcp


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=8101)
    ap.add_argument("--host", default="127.0.0.1")
    a = ap.parse_args()
    build().run("streamable-http", host=a.host, port=a.port)


if __name__ == "__main__":
    main()
