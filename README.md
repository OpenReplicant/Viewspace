# Substrate's desktop

A static web app (no build step) that is an **MCP Apps host with windows**. It connects to each product's MCP server
over Streamable HTTP (same origin), lists their `ui://` views in a launcher, and opens each view in a Dockview window
(floating or tabbed) as a sandboxed iframe. Plan: `docs/desktop-plan.md` (D3). What a host must do: `docs/mcp-apps-host-notes.md`.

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

- `index.html`, `app.js`, `style.css`: the page. No inline script or style; its CSP is `script-src 'self'; style-src 'self'`
  (`serve.py` sends it; so does Caddy), with `frame-src` naming the sandbox origin.
- `servers.json`: `[{name, title?, url}]`, each `url` a Streamable HTTP MCP endpoint on this origin (`/mcp/<name>/mcp`).
- `config.json`: `sandboxOrigin`, an origin that is not the page's. **Required for views to show**: the spec says a web host
  must run views behind a sandbox proxy on another origin. `serve.py` fills it in when empty; Caddy must serve `sandbox.html`,
  `sandbox.js`, `sandbox.css` and `js/bridge-core.js` on that origin (and nothing the page's origin holds), with no
  restrictive script CSP on `sandbox.html` (the inner frame inherits it; the per-view CSP is a `<meta>`).
- `js/mcp-client.js`: the browser MCP client (initialize with the `io.modelcontextprotocol/ui` extension, session id,
  JSON or SSE replies, tools/list, resources/list, resources/read, tools/call, one re-initialise on a lost session).
- `js/bridge-core.js`: pure validation and decisions (node-tested). `js/bridge.js`: the iframe and the calls.
- `sandbox.html`, `sandbox.js`: the proxy.

## The bridge

Implemented: `ui/initialize` (hostCapabilities, hostContext), nothing sent before `ui/notifications/initialized`, then
`tool-input` and `tool-result` (or `tool-cancelled`); `tools/call` relayed only to the view's own server and only for tools
whose `_meta.ui.visibility` includes `app` (default both); `resources/read`; `ping`; `ui/open-link` (http/https, new tab,
`noopener`); `size-changed` (the frame follows the view's height up to its window); `host-context-changed` when the window
is resized; `ui/resource-teardown` (a request, waited for up to 1.5 s); `ui/request-display-mode` (always `inline`). Every
message is checked: JSON-RPC shape, `event.source` is the view's own frame, `event.origin` is the sandbox origin. Every
view-initiated call is logged in `window.desktop.audit` (and the console) along with the CSP in force.
The CSP comes only from the resource's declared `_meta.ui.csp` (malformed domains are dropped; default `connect-src 'none'`);
permissions are not granted (`grantedPermissions` is empty).

Left out: `tool-input-partial`, fullscreen and pip, `ui/message` and `ui/update-model-context` (answered with an error:
the desktop has no conversation yet), logging UI, resource caching and hashing, prompts. The window is not told to wait for
teardown when a person closes its tab (Dockview removes the frame first), so teardown on close is best effort.

When a view is opened from the launcher, the desktop calls the view's linked tool only if the model may use it, it is
marked `readOnlyHint`, and it needs no arguments; otherwise the view gets an empty `tool-input` and no result.

## The layout

Dockview's `toJSON()`, kept in `localStorage` (`substrate.desktop.layout.v1`). In the page: `window.desktop.layout`
(read) and `window.desktop.setLayout(json)` (apply); the launcher's "Layout (JSON)" box does the same by hand. An agent
may later propose a layout as that JSON.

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

`scripts/desktop.sh [ROOT]` starts the products' MCP servers (`--http` on 127.0.0.1:8801-8803) the way `start.sh` configures them
for the agent, then Caddy (`deploy/caddy/Caddyfile`, compose profile `desktop`, on the host network), and prints the URL;
Ctrl-C stops all of it. `DESKTOP_DEV=1` runs the products from the sibling folders (needed while the pins in `repos.yaml` predate
their `--http` commits); `DESKTOP_FIXTURE=1` adds the fixture server. Generated `config.json` and `servers.json` come from
`.state/desktop/`, so the committed ones only serve `serve.py`.

`scripts/tests/desktop_e2e.sh` (not in `test.sh`: it needs containers) starts `desktop.sh` over a scratch root, runs
`desktop_e2e.py` in a Playwright image on the host network (`E2E_IMAGE`, default `localhost/substrate-trial-browser:1.64.1`;
nothing is pulled), and prints a line per check: the CSPs, the launcher's views, each view's `ui/initialize`, and a tool call
from the fixture view through the bridge. Exit 0 when all pass.
