# Substrate's desktop

A static web app (no build step) that opens **windows** (S-271): existing web UIs listed in `apps.json` (`[{name, url,
title?, about?}]`; the agent's terminal, its sessions in CloudCLI and Cognee's UI), each its own page in a frame on its own origin, and the
products' views, as an **MCP Apps host**. For those it connects to each product's MCP server
over Streamable HTTP (same origin), shows their `ui://` views on a home screen, and opens each view docked in a Dockview
panel as a sandboxed iframe. Plan: `docs/desktop-plan.md` (D3). What a host must do: `docs/mcp-apps-host-notes.md`.

Origins: the launcher shell, Alpine's CSP build and the window idea come from the Knowledge Kernel's desktop
(`modules/ui/web`, Apache-2.0, as is Substrate). Dockview 8.6.2 and Alpine 3.17.5 are vendored (MIT, `web/vendor/README.md`).

## Run it (development, no Caddy)

```sh
PY="/home/pete/Projects/Dual-Process Harness/.venv/bin/python"     # any Python with mcp 2.x
$PY desktop/dev/fixture_server.py --port 8101 &                    # one MCP server with one ui:// view
python3 desktop/dev/serve.py --server fixture=8101                 # the desktop on :8080, the sandbox origin on :8081
# open http://localhost:8080/ and click "Fixture echo"
```

`serve.py` serves `web/`, proxies `/mcp/<name>/` to `127.0.0.1:<port>/` (streaming SSE), and serves the sandbox proxy on
a second port, which is a second origin. Real servers: `--server cascode=8102 ...` once started with their `--http` flag
(endpoint `/mcp`). Without `--server`, `web/servers.json` is used as it is.

## Layout of `web/`

- `index.html`, `app.js`, `style.css`, `favicon.svg`: the page. No inline script or style; its CSP is `script-src 'self'; style-src 'self'`
  (`serve.py` sends it; so does Caddy), with `frame-src` naming the sandbox origin.
- `servers.json`: `[{name, title?, about?, viewTitles?, url}]` (title, one line and view names default to the ones in
  `app.js` for Cascode, graphboard and Morphogen), each `url` a Streamable HTTP MCP endpoint on this origin (`/mcp/<name>/mcp`).
- `config.json`: `sandboxOrigin` and `agentRoot` (the agent's folder, shown on the home screen). `sandboxOrigin` is an origin that is not the page's. **Required for views to show**: the spec says a web host
  must run views behind a sandbox proxy on another origin. `serve.py` fills it in when empty; Caddy must serve `sandbox.html`,
  `sandbox.js`, `sandbox.css` and `js/bridge-core.js` on that origin (and nothing the page's origin holds), with no
  restrictive script CSP on `sandbox.html` (the inner frame inherits it; the per-view CSP is a `<meta>`).
- `js/mcp-client.js`: the browser MCP client (initialize with the `io.modelcontextprotocol/ui` extension, session id,
  JSON or SSE replies, tools/list, resources/list, resources/read, tools/call, one re-initialise on a lost session).
- `js/bridge-core.js`: pure validation and decisions (node-tested). `js/bridge.js`: the iframe and the calls.
  `js/layout.js`: the layout checks and where a new view goes (node-tested).
- `sandbox.html`, `sandbox.js`: the proxy.

## The bridge

Implemented: `ui/initialize` (hostCapabilities, hostContext), nothing sent before `ui/notifications/initialized`, then
`tool-input` and `tool-result` (or `tool-cancelled`); `tools/call` relayed only to the view's own server and only for tools
whose `_meta.ui.visibility` includes `app` (default both); `resources/read`; `ping`; `ui/open-link` (http/https, new tab,
`noopener`); `size-changed` (logged; the frame always fills its panel, so `containerDimensions` is the fixed `{width,
height}` of the panel); `host-context-changed` when the panel is resized and when the system switches light and dark; `ui/resource-teardown` (a request, waited for up to 1.5 s); `ui/request-display-mode` (always `inline`). Every
message is checked: JSON-RPC shape, `event.source` is the view's own frame, `event.origin` is the sandbox origin. Every
view-initiated call is logged in `window.desktop.audit` (and the console) along with the CSP in force.
The CSP comes only from the resource's declared `_meta.ui.csp` (malformed domains are dropped; default `connect-src 'none'`);
permissions are not granted (`grantedPermissions` is empty).

Left out: `tool-input-partial`, fullscreen and pip, `ui/message` and `ui/update-model-context` (answered with an error:
the desktop has no conversation yet), logging UI, resource caching and hashing, prompts. The window is not told to wait for
teardown when a person closes its tab (Dockview removes the frame first), so teardown on close is best effort.

`hostContext` carries `theme` and `styles.variables`: the spec's standard CSS variable names (`--color-background-primary`,
`--font-sans`, ... 76 of them) with the desktop's values for the current theme, read from its stylesheet; a value with
`<>{};` or over 300 characters is not sent. Cascode's and graphboard's views apply them and keep their own fallbacks, so
they look the same in this desktop and readable in any other host.

When a view is opened, the desktop calls the view's linked tool only if the model may use it, it is
marked `readOnlyHint`, and it needs no arguments; otherwise the view gets an empty `tool-input` and no result.

## The page

A bar along the top (Home, the open-able views by what they show with the product as a badge, how many servers are running,
Developer). With nothing open, the home screen: one card per product with its status, a line on what it is for, its views as
buttons and, when it is not running, how to start it. A view opens docked and fills the work area; the second opens beside
the first, and further ones as tabs in the active group. Nothing opens floating (a person can still drag a tab out).

## The layout

Dockview's `toJSON()`, kept in `localStorage` (`substrate.desktop.layout.v2`; v1 layouts, which opened views floating, are
not read). In the page: `window.desktop.layout` (read) and `window.desktop.setLayout(json)` (apply); the Developer drawer's
Layout box does the same by hand, beside the servers and the bridge's log. A layout is applied only if no window in it is
smaller than 320x200 (checked in the JSON and again once laid out), it has no popout windows and its views are all in panels;
otherwise the saved one is dropped and the page starts at home. An agent may later propose a layout as that JSON.

## How a product exposes a view

In the product's MCP server (Python, `mcp.server.apps`): `Apps().tool(resource_uri="ui://<product>/<view>.html", ...)`
for tools the view belongs to (`visibility=["app"]` for tools only the view may call), `apps.add_html_resource(uri, html,
name=..., title=..., csp=ResourceCsp(...))`, and `MCPServer(..., extensions=[apps])`. See `desktop/dev/fixture_server.py`.
The view is an HTML page speaking JSON-RPC to `window.parent` (`ui/initialize`, then `ui/notifications/initialized`).

## Tests

`scripts/test.sh` runs `scripts/tests/test_desktop.py` (vendored hashes and licences, config files, no inline script or
style, the fixture server in process via Starlette's test client, needing a Python with `mcp`; skipped with a message
otherwise) and `scripts/tests/desktop_bridge.test.mjs` (node: the bridge's decisions, CSP building, the MCP client).

## With Caddy, and the browser check

`scripts/start.sh [ROOT]` (and `scripts/desktop.sh [ROOT]`, the same without the agent in the terminal) brings up compose's
desktop services for ROOT (S-269): Cascode's and graphboard's MCP servers (`--http` on 127.0.0.1:8801-8802), Cognee's UI
(8807; the agent's terminal, 8806, comes with the agent: S-271), Caddy (`deploy/caddy/Caddyfile`, on the host network); the Morphogen view is ROOT's judge (8095).
It prints the URL; `scripts/down.sh` stops it. `DESKTOP_FIXTURE=1` adds the fixture server. A product is tried before
its pin moves by moving the pin on a branch. Generated `config.json`, `servers.json` and `apps.json` come from
`.state/desktop/`, so the committed ones only serve `serve.py`.

`scripts/tests/desktop_e2e.sh` (not in `test.sh`: it needs containers) starts `desktop.sh` over a scratch root, runs
`desktop_e2e.py` in a Playwright image on the host network (`E2E_IMAGE`, default `localhost/substrate-trial-browser:1.64.1`;
nothing is pulled), and prints a line per check: the CSPs, the home screen's cards and views, each view's `ui/initialize`, the
first view docked and the second beside it, no floating window, a saved layout with a tiny window refused, and a tool call
from the fixture view through the bridge. Exit 0 when all pass. `E2E_SHOTS=DIR` also saves `home.png`, `one-view.png`,
`two-views.png` and `width-1000.png` there.
