# What a composition gives the desktop

Viewspace knows no product. A composition (the project that runs it) says what there is, in the files below, and sets
the `VIEWSPACE_*` variables listed at the top of the [`Caddyfile`](../Caddyfile). [`try.sh`](../try.sh) writes the smallest set.

Caddy serves these from `VIEWSPACE_GEN` (the committed `web/config.json` and `web/servers.json` are development copies):

- `config.json`: `sandboxOrigin` (**required for views to show**: an origin other than the page's; the spec says a web
  host must run views behind a sandbox proxy on another origin), and optionally `title` (the desktop's name, default
  Viewspace), `lede` (a line under it on Home), `agentRoot` (a folder shown on Home), `startHint` (what to do when a
  server does not answer) `order` (the cards' order on Home by name;
  others follow) and `open`, the windows that a first visit opens with, side by side from the left:
  `[{"app": "chat", "width": 1}, {"app": "notes", "width": 2}]`, web UIs by name with their shares of the width. A
  browser that has a layout keeps it; Start's "Default layout" goes back to these. And `bar`, what this desktop has in
  its bar besides its own: `[{"name": "clock", "title": "Clock", "url": "http://127.0.0.1:8300/", "width": 90}]`, small
  pages of any program, each in a frame 34 px high between the tabs and Settings, sandboxed as a web UI's window is
  (`width` 24 to 480, default 120; their origins go in `VIEWSPACE_FRAME_SRC` too). A frame cannot draw outside itself,
  so a menu does not fit; a page that sets `color-scheme: light dark` keeps the bar's background where both are dark.
- `servers.json`: `[{name, url, title?, about?, viewTitles?}]`, each `url` a Streamable HTTP MCP endpoint on this
  origin (`/mcp/<name>/mcp`); `about` is a line on what it is for, `viewTitles` names its views by `ui://` URI.
- `apps.json`: `[{name, url, title?, window?, about?}]`: the web UIs, each `url` on its own origin; `window` is the
  window's name (default the title). Their origins go in `VIEWSPACE_FRAME_SRC` for the page's `frame-src`.
- `servers.caddy`: one `import mcp NAME HOST:PORT` per server in `servers.json`. A server gets neither the browser's
  `Authorization` nor its cookies: the desktop's password, key and session stay at Caddy.
- `apps.caddy`: one `import app NAME PORT HOST:PORT` per web UI this Caddy serves on `127.0.0.1:PORT` (its `url` in
  `apps.json`), so that it may be framed and signed in (below); may be empty. A web UI that allows the desktop's frame
  and needs no sign-in may be listed in `apps.json` alone.

A composition takes a release by pinning the commit that its tag names (`v0.1.0`), and reads
[`CHANGELOG.md`](../CHANGELOG.md) before moving to another.
