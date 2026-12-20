# Viewspace

A desktop of windows: MCP servers' `ui://` views (an MCP Apps host) and web UIs in frames. Read `README.md` first.

## Scope

In: the window manager (Dockview: tiling, floating and phone layouts, a person's choice), the launcher (Home), the MCP
Apps host, framed web UIs, the Caddyfile that serves them, and
Viewspace's own MCP endpoint (README, "Next").
Out: anything one composition needs (its compose files, its products' words, how it starts its servers). A composition
such as Substrate pins a commit of this repository and gives it its four files (README, "What a composition gives it").

Direction from the owner (2026-12-15): MCP both ways: Viewspace hosts MCP servers' views, and serves its own MCP
endpoint so agents can work with its sessions, its server and settings. Each app's settings belong to that app and show
in its own view; the desktop may answer some of their events with its own UI. A Go project; a standalone MCP server
binary behind the stock Caddy is the simple way. Later, maybe: an AI-first net-OS (a unified file system, rsync plus an
agent-first store of blobs). Leave most of this open until a present need shapes it.

2026-12-19: Viewspace progresses as a BEAM/OTP app, and Caddy stays: "Caddy seems to work for now and we can still leave it
at in its place and build an Elixir app behind it, porting features as we have free time". So new work of the desktop's own
that needs a running program is an Elixir app (Phoenix LiveView) behind Caddy; what Caddy does is moved only for a reason.
There is none now: the first one, `app/` (a chat window, until 2026-12-20), became Cascode's own pages, which a composition
frames like any other web UI.

## Rules

1. No build step for the page; no inline script or style (its CSP is `script-src 'self'; style-src 'self'`); vendored
   files pinned by hash in `web/vendor/README.md`.
2. No product names in `web/`: words come from the composition's JSON.
3. `go test ./...` passes before a pull request. Changes go by pull request; Claude may merge its own once they pass.
