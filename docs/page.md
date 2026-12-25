# The page and the bridge

How the desktop works inside, for who changes it. What a host of MCP Apps must do: [mcp-apps-host-notes.md](mcp-apps-host-notes.md).

## Layout of `web/`

- `index.html`, `app.js`, `style.css`, `favicon.svg`: the page. No inline script or style; its CSP is `script-src 'self'; style-src 'self'`
  (Caddy sends it), with `frame-src` naming the sandbox origin.
- `servers.json`, `config.json`: the development copies (above; `sandboxOrigin` is the Caddyfile's default sandbox port). Caddy serves `sandbox.html`,
  `sandbox.js`, `sandbox.css` and `js/bridge-core.js` on that origin (and nothing the page's origin holds), with no
  restrictive script CSP on `sandbox.html` (the inner frame inherits it; the per-view CSP is a `<meta>`).
- `js/mcp-client.js`: the browser MCP client (initialize with the `io.modelcontextprotocol/ui` extension, session id,
  JSON or SSE replies, tools/list, resources/list, resources/read, tools/call, one re-initialise on a lost session).
- `js/server.js`: connecting to a server, again when it was down (node-tested).
- `js/bridge-core.js`: pure validation and decisions (node-tested). `js/bridge.js`: the iframe and the calls.
  `js/layout.js`: the layout checks and where a new view goes; `js/settings.js`: the settings (both node-tested).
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

A desktop with one bar on top. The docked windows' tabs are in it, so the windows have the whole height below: Start at
its left (the views to open, Show the desktop, Default layout, Developer), then the tabs, then a button for each window
that has no tab there (a floating one: a click brings it to the front, or minimises it when it is in front; a minimised
one), the composition's own items (`config.json`'s `bar`), how many servers are running, and Settings. The bar is not a
second row: Dockview draws a tab strip on each group, and `fitBar` (`app.js`) leaves room at the ends of those along the
top for what the bar has there. A group below another has its own strip, as before.

The desktop is Home: one card per part (server or web UI) with its status, a line on what it is for, its views as
buttons and, when it is not running, how to start it. A view opens as a tab in the active group; docked windows tile the
work area as tabs and splits that a person drags about, and minimise together (Show the desktop). A tab strip's Float
button makes a floating window of the tab in front, over the docked ones and below the bar; its title bar has the title and Minimise, Dock,
Maximise (fills the work area; again to restore) and Close, it moves by its title bar and is resized by its edges and
corners, to no less than 320x200. Dropped at the left, right or bottom edge it is tiled there, an equal part of the row
(all of it when nothing is docked; a tab when there is no room), and dropped on the bar it becomes a tab; a preview
shows which (`tileAt`, `edgeSpot`). Settings can open new windows floating, or beside the others. Maximise places a
floating group through Dockview's component (`dock.component.floatingGroups`, 8.6.2), as Dockview's API moves one only
by dragging.

## The layout

Dockview's `toJSON()`, kept in `localStorage` (`viewspace.layout.v2`). In the page: `window.desktop.layout` (read) and `window.desktop.setLayout(json)` (apply); the Developer drawer's
Layout box does the same by hand, beside the servers and the bridge's log. A layout is applied only if no window in it is
smaller than 320x200 (checked in the JSON, and a docked one again once laid out), it has no popout windows and its views are all in panels;
otherwise the saved one is dropped and the page starts with no windows. An agent may later propose a layout as that JSON.

## How an MCP server exposes a view

A tool names its view in `_meta.ui.resourceUri` (`"ui://<server>/<view>.html"`) and who may call it in
`_meta.ui.visibility` (`["app"]` for tools only the view may call); the view is a resource of MIME type
`text/html;profile=mcp-app` (`_meta.ui.csp` for the origins it may reach); the server lists `io.modelcontextprotocol/ui`
under its capabilities' `extensions`. See `cmd/viewspace-fixture` (Go, the official MCP SDK); in Python, `mcp.server.apps`
does the same (`Apps().tool(resource_uri=...)`, `apps.add_html_resource(...)`).
The view is an HTML page speaking JSON-RPC to `window.parent` (`ui/initialize`, then `ui/notifications/initialized`).

## Tests

`go test ./...`: the palette's contrast; with a `caddy` at hand (`VIEWSPACE_TEST_CADDY`, or on PATH), every sign-in kind
adapted and validated and what requests get (`caddy_test.go`; `portal` and `sso` need the Caddy of `caddy/Containerfile`);
the vendored files' hashes and licences, the committed JSON, no inline script or style in the pages,
only local modules, the Caddyfile's page policy and sandbox files, each sign-in and
files mode having its parts, and `web/` embedded
(`viewspace.go`); then `test/bridge.test.mjs` in node (the bridge's decisions, CSP building, the MCP client; skipped
without node); the fixture server over Streamable HTTP (`cmd/viewspace-fixture`); the OpenBao adapter
(`cmd/viewspace-openbao`).
