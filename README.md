# Viewspace

A desktop in one web page, for working with programs and AI agents side by side. It opens **windows** of two kinds:

- **views**: the `ui://` views of [MCP](https://modelcontextprotocol.io) servers, shown as an **MCP Apps host** shows them
  (each in a sandboxed frame on a second origin, speaking the MCP Apps bridge);
- **web UIs**: a program's own pages (a terminal, a database's console, a chat), each in a frame on its own origin.

It is for anybody who runs several such programs on a machine of their own and wants them in one place, behind one
sign-in that can also hand each web UI its credential. Viewspace names no product: the project that runs it says what
its servers and web UIs are.

![A web UI and an MCP server's view, side by side, their tabs in the bar on top](docs/desktop.png)

[Substrate](https://github.com/OpenReplicant/Substrate) runs it as the desktop of a whole system; it also works alone.

## Run it

```sh
git clone https://github.com/OpenReplicant/Viewspace && cd Viewspace
./try.sh        # then open http://127.0.0.1:8100/
```

It needs [Go](https://go.dev/dl/) (1.21 or later fetches the version `go.mod` names), and either `caddy` on PATH or
Podman or Docker (it then runs `docker.io/library/caddy:2.11.9-alpine`). It starts a test MCP server and Caddy, and
opens the desktop with that server's web page in a window; its view is **Fixture echo** in Start, at the top left.
Sign-in is off. Ctrl-C stops it. Tried on Linux with Podman and with a `caddy` binary; not with Docker, macOS or Windows.

[`try.sh`](try.sh) is also the shortest example of running the desktop.

## What a composition gives it

Caddy (the [`Caddyfile`](Caddyfile); its variables are listed at the top) serves the page, and reads from
`VIEWSPACE_GEN` what this desktop has:

| File | Says |
|---|---|
| `config.json` | the sandbox origin (required), the title, the windows a first visit opens with, small pages of yours in the bar |
| `servers.json`, `servers.caddy` | the MCP servers, and where Caddy reaches them |
| `apps.json`, `apps.caddy` | the web UIs, and those this Caddy serves and signs in |

The fields: [docs/composition.md](docs/composition.md).

## Signing in

`VIEWSPACE_SIGNIN` is `password` (the default: the browser's own prompt), `portal` (a sign-in page), `sso` (that page
with an OpenID Connect provider) or `off`. `portal`, `sso` and saving files on the server need a Caddy with two plugins
(`podman build -t viewspace-caddy caddy/`). Everything listens on `127.0.0.1` only, over plain HTTP. Read
[docs/sign-in.md](docs/sign-in.md) before you use it for more than a try; it also says what is not protected.

## What is young

This is the first release, 0.1.0. The file formats and variables may change between releases
([CHANGELOG.md](CHANGELOG.md) says how).

- The MCP Apps host leaves out fullscreen and picture-in-picture, messages from a view into a conversation, and more
  ([docs/page.md](docs/page.md), "The bridge").
- No phone layout. The page is not tested in a browser by CI: the bridge's decisions are tested in node.
- One person per desktop is what it is used for; `password` and `sso` know several users, and they share the servers.

## Next

Viewspace's own MCP endpoint, so agents work with the desktop as people do: its windows and layout, its server, the
parts' settings. Further directions, none built, each with the need that would start it:
[docs/directions.md](docs/directions.md).

## Develop

```sh
go test ./...   # and VIEWSPACE_TEST_CADDY=/path/to/caddy to test the Caddyfile with a real Caddy
```

There is no build step for the page. More: [docs/page.md](docs/page.md).

## Licence and origins

MIT ([LICENSE](LICENSE)). The launcher shell, the use of Alpine's CSP build and the window idea come from the Knowledge
Kernel's desktop (Apache-2.0). Dockview 8.6.2 and Alpine 3.17.5 are vendored (MIT, [web/vendor/README.md](web/vendor/README.md)).
