# Signing in, credentials and files

`VIEWSPACE_SIGNIN` chooses how a person signs in to the desktop; the web UIs it serves (`import app`) get one sign-in
with it, whichever is chosen:

| `VIEWSPACE_SIGNIN` | How | Caddy |
|---|---|---|
| `password` (default) | the browser's own prompt before any of the desktop, against `VIEWSPACE_ACCOUNTS` | stock |
| `portal` | a sign-in page at `/auth/` (caddy-security) with one local user, `VIEWSPACE_USER` (default `owner`) and `VIEWSPACE_PASSWORD`; a session every request needs; sign out at `/auth/logout` | `caddy/` |
| `sso` | the same page, also offering an OpenID Connect provider (`VIEWSPACE_OIDC_URL`, `_CLIENT_ID`, `_CLIENT_SECRET`): Keycloak, Authentik, Dex, Google... | `caddy/` |
| `off` | no sign-in; the web UIs show their own | stock |

`password` is the default, and without accounts it lets nobody in. To try it with stock Caddy, add to the environment
of the `Caddyfile` (keep the key: it is what the browser's cookie holds):

```sh
export VIEWSPACE_ACCOUNTS="owner $(caddy hash-password)"     # asks for the password
export VIEWSPACE_KEYS="owner $(openssl rand -hex 32)"
```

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

## Files and settings

With `VIEWSPACE_FILES=on`, `/_files/` is a WebDAV folder (RFC 4918, caddy-webdav) in `VIEWSPACE_STATE/files`, which
must exist: under `password`, `portal` and `sso` each user's own (`files/NAME/`, made on first save); with sign-in `off`, one for all. The page
keeps its settings there, in `settings.json`; with files off, in the browser (`localStorage`). `/_session` says which
sign-in, who, and whether files are on.

Settings (at the right of the bar; `web/js/settings.js`): appearance (as the system, light, dark), the space between
windows, where a new window opens (floating, each a step below the last; or docked: beside the first then as tabs, as a
tab, beside), and whether windows may
float, be dragged, and fill the tab bar when alone. The drawer also shows what the server's environment set.

## What is protected, and what is not

Both origins listen on `127.0.0.1` only, over plain HTTP. To reach the desktop from another machine, forward the ports
over SSH; do not expose them.

- The desktop may be framed by no other site. A web UI behind this Caddy may be framed by the desktop only.
- A browser's request to an MCP server or to `/_files/` from any other origin is refused (`Sec-Fetch-Site`), a web UI's
  page on another port included. A program that is not a browser sends no such header and needs the sign-in as before.
- With sign-in `off`, any program on the host may use everything, and only the Host names `127.0.0.1`, `localhost`,
  `[::1]` and `VIEWSPACE_HOST` (one more, a regular expression) are answered.
- The session cookies of `portal` and `sso` are `HttpOnly` and `SameSite=Lax`, and last a day. After signing in, the
  browser is sent back only to an address on `127.0.0.1` or `localhost`.
- `VIEWSPACE_TOKEN_SECRET` must be 32 characters or more; nothing checks its length.
- Cookies are per host, not per port: under `password`, every web page served from `127.0.0.1` is sent the key's cookie.
- The sandbox origin's pages may be framed by any site. A frame there runs only what its framer sends it, in an opaque
  origin.
