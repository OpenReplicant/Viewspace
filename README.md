# Viewspace

A desktop for agent-first work, in one web page with no build step. It opens **windows** of two kinds:

- **views**: the `ui://` views of MCP servers, shown as an **MCP Apps host** shows them (each a sandboxed iframe on a
  second origin, speaking the MCP Apps bridge);
- **web UIs**: existing programs' own pages (a terminal, a sessions browser, a database's console), each in a frame on
  its own origin.

Home, the desktop, lists the parts with their windows; a window opens over it (Dockview), and a taskbar lists the open ones. Viewspace knows no product:
the composition that runs it says what its servers and web UIs are, in words, through four files (below).

Origins: the launcher shell, Alpine's CSP build and the window idea come from the Knowledge Kernel's desktop
(Apache-2.0). Dockview 8.6.2 and Alpine 3.17.5 are vendored (MIT, `web/vendor/README.md`). Moved out of
[Substrate](https://github.com/OpenReplicant/Substrate) (its `desktop/`, history kept), which runs it with Cascode's,
graphboard's and Morphogen's views. What a host must do: `docs/mcp-apps-host-notes.md`. MIT licensed.

## Run it

Behind Caddy (`Caddyfile`; the variables it reads are at its top):

```sh
go run ./cmd/viewspace-fixture -listen 127.0.0.1:8102 &         # a test MCP server with one ui:// view
mkdir -p gen && cp web/config.json web/servers.json gen/ && echo '[]' > gen/apps.json
echo 'import mcp fixture 127.0.0.1:8102' > gen/servers.caddy     # one line per MCP server
: > gen/apps.caddy                                            # one line per web UI it serves (may be empty)
VIEWSPACE_SIGNIN=off VIEWSPACE_WEB=$PWD/web VIEWSPACE_GEN=$PWD/gen VIEWSPACE_CADDY=$PWD/caddy \
  caddy run --config Caddyfile                                # :8100, the sandbox origin :8101
# open http://127.0.0.1:8100/ and click "Fixture echo"
```

Or Caddy's image instead of a `caddy` binary (`--network host`, so it reaches the fixture on loopback):

```sh
podman run --rm --network host -e VIEWSPACE_SIGNIN=off -v $PWD/Caddyfile:/etc/caddy/Caddyfile:ro \
  -v $PWD/web:/srv/web:ro -v $PWD/gen:/srv/gen:ro -v $PWD/caddy:/srv/caddy:ro docker.io/library/caddy:2.11.7-alpine
```

## What a composition gives it

Caddy serves these four from `VIEWSPACE_GEN` (the committed `web/` copies are for development, above):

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

`VIEWSPACE_SIGNIN` chooses how a person signs in to the desktop; the web UIs it serves (`import app`) get one sign-in
with it, whichever is chosen:

| `VIEWSPACE_SIGNIN` | How | Caddy |
|---|---|---|
| `password` (default) | the browser's own prompt before any of the desktop, against `VIEWSPACE_ACCOUNTS` | stock |
| `portal` | a sign-in page at `/auth/` (caddy-security) with one local user, `VIEWSPACE_USER` (default `owner`) and `VIEWSPACE_PASSWORD`; a session every request needs; sign out at `/auth/logout` | `caddy/` |
| `sso` | the same page, also offering an OpenID Connect provider (`VIEWSPACE_OIDC_URL`, `_CLIENT_ID`, `_CLIENT_SECRET`): Keycloak, Authentik, Dex, Google... | `caddy/` |
| `off` | no sign-in; the web UIs show their own | stock |

The global options of each are `caddy/options-MODE.caddy` (mounted at `VIEWSPACE_CADDY`, default `/srv/caddy`); the
part in the desktop's site is the snippet `signin_MODE` in the `Caddyfile`. Another provider, or another way (a
`forward_auth` to an identity-aware proxy), is another pair of the two. `portal` and `sso` need `VIEWSPACE_TOKEN_SECRET`
(32 characters or more; it signs the sessions) and a writable `VIEWSPACE_STATE` (default `/data/viewspace`); in `sso`,
who may sign in is the provider's to decide, and the redirect URI to register with it is
`http://127.0.0.1:VIEWSPACE_PORT/auth/oauth2/sso/authorization-code-callback`.

How the web UIs get the user's sign-in:

1. `password`: every request to the desktop's origin needs a name and password (the browser's own prompt, once, then
   sent by the browser with each request; checked against the bcrypt hashes in `VIEWSPACE_ACCOUNTS`, each hash once,
   as Caddy caches them); `/_signin` returns to the desktop. The browser is given that user's key
   (`VIEWSPACE_KEYS`, lines `NAME KEY`): random, made by whoever runs Caddy (best, at each start), known only to this
   server, in the cookie `viewspace_key` (HttpOnly: no page script reads it; SameSite=Strict: no other site's request
   carries it). Cookies are per host, not per port, so the web UIs' origins get it too; a program on the host never
   has it.
2. `portal` and `sso`: the session is the sign-in, and a user is known by name (their email, `owner@localhost` for the
   local user), so there are no keys and no `viewspace_key` cookie. A web UI needs the session, as the desktop does:
   without one it sends the browser to the desktop's sign-in page.
3. A request to a web UI (`import app`) from a known user gets that user's credential for it (`VIEWSPACE_LOGINS`, the
   whole `Authorization` value: `Basic ...`, `Bearer ...`), and loses the desktop's cookies; one from no one known, or
   for whom there is none, gets the web UI's own sign-in. A `VIEWSPACE_LOGINS` line is `KEY/APP "CREDENTIAL"` under
   `password` and `USER/APP "CREDENTIAL"` under `portal` and `sso` (`owner@localhost/grafana "Basic ..."`).

Give the secrets by environment, never in a file. What one browser on a host may still do: every web page served from
`127.0.0.1` sees the cookie, whatever its port; a web UI of its own host name (`NAME.localhost`) would not.

### Where a web UI's credential comes from

`VIEWSPACE_CREDENTIALS` chooses what answers one question: user U opens web UI A, what goes in its `Authorization`?

| `VIEWSPACE_CREDENTIALS` | What answers | Another service |
|---|---|---|
| `map` (default) | this Caddy, from `VIEWSPACE_LOGINS` (above), by the user's key (`password`) or name (`portal`, `sso`) | none |
| `endpoint` | a credential store at `VIEWSPACE_CREDENTIALS_URL` (`HOST:PORT`), asked at each request; `portal` and `sso` only | the store |

The endpoint's contract: Caddy sends `GET /credential` with `X-Viewspace-User` (the signed-in user's name) and
`X-Viewspace-App` (A), and none of the request's cookies or `Authorization`; the store answers 2xx, with the whole
`Authorization` value in `X-Viewspace-Login`, or without it for the web UI's own sign-in. Any other status is the
browser's answer (Caddy's `forward_auth`). Caddy drops an `X-Viewspace-Login` the browser sends, and the store should
answer only Caddy (on the host, or a network only Caddy reaches). Each is the snippet `credentials_NAME` in the
`Caddyfile`; another store (a secrets manager, a vault) is a program answering the contract, or another snippet.

#### A credential store: OpenBao

`cmd/viewspace-openbao/` is a program (Go, standard library only) that answers the endpoint's contract from OpenBao
(written against v2.7.3). For user U and web UI A it reads the KV v2 secret `viewspace/U/A` in the mount `secret` and
returns its field `authorization`, the whole `Authorization` value, as `X-Viewspace-Login`: no such secret, or no field,
is 204 (the web UI's own sign-in); OpenBao not answering is 502; a user or app name with a character outside
`A-Za-z0-9@._+-` is 400, so no name reaches another path.

```sh
go run ./cmd/viewspace-openbao            # or go build, and run the binary
bao kv put -mount=secret viewspace/owner@localhost/grafana authorization="Basic ..."
```

Caddy is told with `VIEWSPACE_CREDENTIALS=endpoint VIEWSPACE_CREDENTIALS_URL=127.0.0.1:8290` (portal or sso).

| Variable (or flag) | Default | |
|---|---|---|
| `VIEWSPACE_OPENBAO_LISTEN` (`-listen`) | `127.0.0.1:8290` | where it serves; keep it on loopback, or a network only Caddy reaches |
| `VIEWSPACE_OPENBAO_ADDR` (`-addr`) | `http://127.0.0.1:8200` | OpenBao |
| `VIEWSPACE_OPENBAO_MOUNT` (`-mount`) | `secret` | the KV v2 mount |
| `VIEWSPACE_OPENBAO_ROLE_ID` | required | the AppRole's role id |
| `VIEWSPACE_OPENBAO_SECRET_ID` or `_SECRET_ID_FILE` | one required | the AppRole's secret id, or a file holding it (read at each login; a secret: environment or file only) |
| `VIEWSPACE_OPENBAO_CACHE` (`-cache`) | `30s` | how long an answer, a miss too, is kept; `0` for none |

It logs in with the AppRole (`POST /v1/auth/approle/login`) and again when two thirds of the token's lease have passed
(or OpenBao refuses the token), so the secret id must be usable more than once (`secret_id_num_uses=0`) or the file
replaced before then. Its policy needs only:

```hcl
path "secret/data/viewspace/*" { capabilities = ["read"] }
```

`VIEWSPACE_OPENBAO_ADDR` may be `https`; it serves plain HTTP itself.

A web UI that signs in with OpenID Connect itself (Grafana, Gitea, Forgejo, ...) needs no stored credential: the
desktop's sign-in can be its login provider through Dex's [authproxy connector](https://dexidp.io/docs/connectors/authproxy/),
which takes the user from a header set by the proxy in front of Dex. Caddy already does what that connector asks of the
proxy: it signs the user in, passes their name (an email, which the apps' accounts are made from, so it stays stable)
and strips the header a client sends. Dex would be one more route under `authorize`, on its callback path. Not built: it
waits for the first such web UI. Dex is then downstream of the portal, so the same Dex cannot also be the `sso` provider
(each would send the browser to the other); the connector is experimental in Dex and has no refresh tokens.

### Caddy with the plugins

`portal`, `sso` and files (below) need Caddy with caddy-security and caddy-webdav, built by `caddy/Containerfile`
(`podman build -t viewspace-caddy caddy/`, pinned versions inside); everything else runs on the stock image.

## The app: what needs a running program

`app/` is an Elixir program (Phoenix LiveView) behind Caddy, for windows that static files cannot do. Caddy keeps what it
does well: the page, the proxying, the sign-in. So far the app has one window, a **chat with an assistant**:

- what it does shows as it happens: what the message was sorted as, each tool with its arguments, each sub-agent;
- say something while it works and it cuts in: the assistant stops and takes the new message. Stop only stops it;
- a tool call that waits for a person is shown with Allow and Refuse;
- Good, Bad and "Sorted as" go back to the assistant, which learns from them.

There is one conversation, the same in every window and browser, kept in memory until New conversation or a restart.

The assistant is any program that speaks this over HTTP: JSON by POST, with a bearer token. Morphogen's
`Morphogen.Messages.Endpoint` is one.

| Path | Body | Answer |
|---|---|---|
| `/messages` | `{"text", "earlier": [{"text", "reply"}]}` | once it is done: `{"message", "triage", "class", "model", "ms", "reply" or "reason"}` |
| `/interrupt` | `{}` | stops the message being worked on |
| `/events` | `{"after": n}` (first without) | what happened since, as soon as something does: `{"events", "last", "asking", "classes"}` |
| `/answers` | `{"asked", "yes"}` | lets a waiting call go ahead, or not |
| `/results`, `/corrections` | `{"message", "good"}`; `{"triage", "class"}` | the person's word on an answer, and on its class |

```sh
cd app && mix deps.get && mix test        # offline after the first; Elixir 1.18.4 on OTP 27.3.4
VIEWSPACE_ASSISTANT_URL=http://127.0.0.1:8092 VIEWSPACE_ASSISTANT_TOKEN=... VIEWSPACE_APP_PASSWORD=... mix run --no-halt
# open http://127.0.0.1:8110/; or MIX_ENV=prod mix release, which needs no Elixir where it runs
```

`VIEWSPACE_APP_PORT` (8110) and `VIEWSPACE_APP_BIND` (127.0.0.1) say where it listens. It asks for the password itself
(12 characters or more, any name), by the browser's own prompt. As a window of the desktop it is a web UI like any other
(above): a line `import app chat 8111 127.0.0.1:8110` in `apps.caddy`, its entry in `apps.json`, and its credential in
`VIEWSPACE_LOGINS`, so that Caddy signs the person in. Its page has no build step and the desktop's strict policy: Phoenix's
scripts are the files its packages ship.

## Files and settings

With `VIEWSPACE_FILES=on`, `/_files/` is a WebDAV folder (RFC 4918, caddy-webdav) in `VIEWSPACE_STATE/files`, which
must exist: under `password`, `portal` and `sso` each user's own (`files/NAME/`, made on first save); with sign-in `off`, one for all. The page
keeps its settings there, in `settings.json`; with files off, in the browser (`localStorage`). `/_session` says which
sign-in, who, and whether files are on.

Settings (the taskbar's Settings; `web/js/settings.js`): appearance (as the system, light, dark), the space between
windows, where a new window opens (floating, each a step below the last; or docked: beside the first then as tabs, as a
tab, beside), and whether windows may
float, be dragged, and fill the tab bar when alone. The drawer also shows what the server's environment set.

## Layout of `web/`

- `index.html`, `app.js`, `style.css`, `favicon.svg`: the page. No inline script or style; its CSP is `script-src 'self'; style-src 'self'`
  (Caddy sends it), with `frame-src` naming the sandbox origin.
- `servers.json`, `config.json`: the development copies (above; `sandboxOrigin` is the Caddyfile's default sandbox port). Caddy serves `sandbox.html`,
  `sandbox.js`, `sandbox.css` and `js/bridge-core.js` on that origin (and nothing the page's origin holds), with no
  restrictive script CSP on `sandbox.html` (the inner frame inherits it; the per-view CSP is a `<meta>`).
- `js/mcp-client.js`: the browser MCP client (initialize with the `io.modelcontextprotocol/ui` extension, session id,
  JSON or SSE replies, tools/list, resources/list, resources/read, tools/call, one re-initialise on a lost session).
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

A desktop with a taskbar along the bottom: Start (the views to open, and Show the desktop), a button per open window
with its part as a badge (a click brings it to the front, or minimises it when it is in front), how many servers are
running, Settings and Developer. The desktop is Home: one card per part (server or web UI) with its status, a line on
what it is for, its views as buttons and, when it is not running, how to start it. A view opens as a floating window, each
a step below the last; its title bar has the title and Minimise, Dock, Maximise (fills the work area, over the other
windows; again to restore) and Close, and it moves by its title bar. Docked windows tile the work area under the floating
ones, as tabs and splits that a person drags about; their header's Float button floats one again, and they minimise
together. Settings can open new windows docked instead. Maximise places a floating group through Dockview's component
(`dock.component.floatingGroups`, 8.6.2), as Dockview's API moves one only by dragging.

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

`go test ./...`: the vendored files' hashes and licences, the committed JSON, no inline script or style in the pages,
only local modules, the Caddyfile's page policy and sandbox files, each sign-in and
files mode having its parts, and `web/` embedded
(`viewspace.go`); then `test/bridge.test.mjs` in node (the bridge's decisions, CSP building, the MCP client; skipped
without node); the fixture server over Streamable HTTP (`cmd/viewspace-fixture`); the OpenBao adapter
(`cmd/viewspace-openbao`). The app's own: `cd app && mix test`.

## Next

Viewspace's own MCP endpoint, so agents work with the desktop as people do: its windows and layout, its server, the
parts' settings (each part's settings stay in its own view; the desktop may answer some of their events with its own UI).
Likely a small Go program (`cmd/`) that serves MCP over Streamable HTTP, proxied by Caddy like any other server
(`import mcp viewspace ...`), so it needs no Caddy module. A phone layout, as a person's choice beside the desktop's
floating and docked windows.

Further directions, none built yet, each with the need that would start it: `docs/directions.md`.
