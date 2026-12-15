# Viewspace

A desktop for agent-first work, in one web page with no build step. It opens **windows** of two kinds:

- **views**: the `ui://` views of MCP servers, shown as an **MCP Apps host** shows them (each a sandboxed iframe on a
  second origin, speaking the MCP Apps bridge);
- **web UIs**: existing programs' own pages (a terminal, a sessions browser, a database's console), each in a frame on
  its own origin.

Home lists the parts with their windows; a window opens docked in the workspace (Dockview). Viewspace knows no product:
the composition that runs it says what its servers and web UIs are, in words, through four files (below).

Origins: the launcher shell, Alpine's CSP build and the window idea come from the Knowledge Kernel's desktop
(Apache-2.0). Dockview 8.6.2 and Alpine 3.17.5 are vendored (MIT, `web/vendor/README.md`). Moved out of
[Substrate](https://github.com/OpenReplicant/Substrate) (its `desktop/`, history kept), which runs it with Cascode's,
graphboard's and Morphogen's views. What a host must do: `docs/mcp-apps-host-notes.md`. MIT licensed.

## Run it

Behind Caddy (`Caddyfile`; the variables it reads are at its top):

```sh
mkdir -p gen && cp web/config.json web/servers.json gen/ && echo '[]' > gen/apps.json
echo 'import mcp fixture 127.0.0.1:8102' > gen/servers.caddy     # one line per MCP server
: > gen/apps.caddy                                            # one line per web UI it serves (may be empty)
VIEWSPACE_WEB=$PWD/web VIEWSPACE_GEN=$PWD/gen caddy run --config Caddyfile   # :8100, the sandbox origin :8101
```

For development, without Caddy (standard-library Python):

```sh
$PY dev/fixture_server.py --port 8102 &          # PY: any Python with mcp 2.x; one MCP server with one ui:// view
python3 dev/serve.py --server fixture=8102       # the desktop on :8080, the sandbox origin on :8081
# open http://localhost:8080/ and click "Fixture echo"
```

`serve.py` serves `web/`, proxies `/mcp/<name>/` to `127.0.0.1:<port>/` (streaming SSE), and serves the sandbox proxy on
a second port, which is a second origin. `--app NAME=URL` adds a web UI; `--root DIR` sets `agentRoot`. Without
`--server`, `web/servers.json` is used as it is.

## What a composition gives it

Caddy serves these four from `VIEWSPACE_GEN` (the committed `web/` copies only serve `dev/serve.py`):

- `config.json`: `sandboxOrigin` (**required for views to show**: an origin other than the page's; the spec says a web
  host must run views behind a sandbox proxy on another origin), and optionally `title` (the desktop's name, default
  Viewspace), `lede` (a line under it on Home), `agentRoot` (a folder shown on Home), `startHint` (what to do when a
  server does not answer) and `order` (the cards' order on Home by name; others follow).
- `servers.json`: `[{name, url, title?, about?, viewTitles?}]`, each `url` a Streamable HTTP MCP endpoint on this
  origin (`/mcp/<name>/mcp`); `about` is a line on what it is for, `viewTitles` names its views by `ui://` URI.
- `apps.json`: `[{name, url, title?, window?, about?}]`: the web UIs, each `url` on its own origin; `window` is the
  window's name (default the title). Their origins go in `VIEWSPACE_FRAME_SRC` for the page's `frame-src`.
- `servers.caddy`: one `import mcp NAME HOST:PORT` per server in `servers.json`.
- `apps.caddy`: one `import app NAME PORT HOST:PORT` per web UI this Caddy serves on `127.0.0.1:PORT` (its `url` in
  `apps.json`), so that it may be framed and signed in (below); may be empty. A web UI that allows the desktop's frame
  and needs no sign-in may be listed in `apps.json` alone.

## Signing in

One sign-in for the desktop and every web UI it serves, with stock Caddy only (no single sign-on needed from the web UIs):

1. A user opens `/_signin` on the desktop's origin and gives a name and password (the browser's own prompt, checked
   against the bcrypt hashes in `VIEWSPACE_ACCOUNTS`).
2. The browser is given that user's key (`VIEWSPACE_KEYS`): random, made by whoever runs Caddy (best, at each start),
   known only to this server, in the cookie `viewspace_key` (HttpOnly: no page script reads it; SameSite=Strict: no
   other site's request carries it). Cookies are per host, not per port, so the web UIs' origins get it too; a program
   on the host never has it.
3. A request to a web UI (`import app`) carrying a key gets that user's credential for it (`VIEWSPACE_LOGINS`,
   `KEY/APP "CREDENTIAL"`, the whole `Authorization` value: `Basic ...`, `Bearer ...`) and loses the cookie; one
   without gets the web UI's own sign-in.

Give the three by environment, never in a file: they are secrets. What one browser on a host may still do: every web
page served from `127.0.0.1` sees the cookie, whatever its port; a web UI of its own host name (`NAME.localhost`)
would not. A more mature way, later: an identity-aware proxy (Keycloak; a Caddy auth module) signs users in, and
credentials come from a secret store when needed; the web UIs' side stays as it is. `dev/serve.py` has no sign-in.

## Layout of `web/`

- `index.html`, `app.js`, `style.css`, `favicon.svg`: the page. No inline script or style; its CSP is `script-src 'self'; style-src 'self'`
  (`serve.py` sends it; so does Caddy), with `frame-src` naming the sandbox origin.
- `servers.json`, `config.json`: the development copies (above). `serve.py` fills in `sandboxOrigin` when empty; Caddy serves `sandbox.html`,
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
`<>{};` or over 300 characters is not sent. A view that applies them and keeps its own fallbacks
looks the same here and readable in any other host.

When a view is opened, the desktop calls the view's linked tool only if the model may use it, it is
marked `readOnlyHint`, and it needs no arguments; otherwise the view gets an empty `tool-input` and no result.

## The page

A bar along the top (Home, the windows by what they show with their part as a badge, how many servers are running,
Developer). With nothing open, the home screen: one card per part (server or web UI) with its status, a line on what it is for, its views as
buttons and, when it is not running, how to start it. A view opens docked and fills the work area; the second opens beside
the first, and further ones as tabs in the active group. Nothing opens floating (a person can still drag a tab out).

## The layout

Dockview's `toJSON()`, kept in `localStorage` (`viewspace.layout.v2`). In the page: `window.desktop.layout` (read) and `window.desktop.setLayout(json)` (apply); the Developer drawer's
Layout box does the same by hand, beside the servers and the bridge's log. A layout is applied only if no window in it is
smaller than 320x200 (checked in the JSON and again once laid out), it has no popout windows and its views are all in panels;
otherwise the saved one is dropped and the page starts at home. An agent may later propose a layout as that JSON.

## How an MCP server exposes a view

In the server (Python, `mcp.server.apps`): `Apps().tool(resource_uri="ui://<server>/<view>.html", ...)`
for tools the view belongs to (`visibility=["app"]` for tools only the view may call), `apps.add_html_resource(uri, html,
name=..., title=..., csp=ResourceCsp(...))`, and `MCPServer(..., extensions=[apps])`. See `dev/fixture_server.py`.
The view is an HTML page speaking JSON-RPC to `window.parent` (`ui/initialize`, then `ui/notifications/initialized`).

## Tests

`go test ./...`: the vendored files' hashes and licences, the committed JSON, no inline script or style in the pages,
only local modules, the Caddyfile and `dev/serve.py` sending the same policy and sandbox files, and `web/` embedded
(`viewspace.go`); then `test/bridge.test.mjs` in node (the bridge's decisions, CSP building, the MCP client; skipped
without node) and, with `VIEWSPACE_MCP_PYTHON` set to a Python with `mcp` 2.x, the fixture server in process
(`dev/check_fixture.py`).

## Next

Viewspace's own MCP endpoint, so agents work with the desktop as people do: its windows and layout, its server, the
parts' settings (each part's settings stay in its own view; the desktop may answer some of their events with its own UI).
Likely a small Go program (`cmd/`) that serves MCP over Streamable HTTP, proxied by Caddy like any other server
(`import mcp viewspace ...`), so Caddy stays its stock image; a Caddy module is the other way. Layouts (tiling, floating,
phone) as a person's choice: Dockview has all three.
