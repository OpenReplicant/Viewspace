# Changelog

A release is a tag (`vX.Y.Z`). A composition pins the commit the tag names. Before 1.0, a new minor version may change
the composition's files or the `VIEWSPACE_*` variables; this file says which.

## Unreleased

- One bar on top in place of the taskbar at the bottom: Start, the docked windows' tabs and Settings share a row. A new
  window opens as a tab (it floated before; Settings has both), Developer and Sign out are in Start.
- A floating window dragged to an edge is tiled there, and on the bar becomes a tab, with a preview. Float takes the tab
  in front, not the whole group.
- A window from a saved layout takes the title that the composition gives it now.
- `config.json` may have `bar`: small pages of the composition's own in the bar. Optional, nothing to change.

## 0.1.0

The first release.

- A desktop of windows: MCP servers' `ui://` views (an MCP Apps host, specification 2026-01-26) and web UIs in frames;
  floating, docked and tabbed; light and dark; settings.
- Served by Caddy 2.11.9 from a composition's files; sign-in `password`, `portal`, `sso` or `off`; each web UI's
  credential from a list or a credential store (an OpenBao adapter is included); files over WebDAV.
- `try.sh` runs it with a test server.

For a composition that pinned an earlier commit:

- The desktop can be framed by no other site.
- A browser's requests to `/mcp/` and `/_files/` from another origin are refused.
- With sign-in `off`, only loopback Host names are answered; `VIEWSPACE_HOST` adds one.
- `portal` and `sso`: session cookies are `HttpOnly` and `SameSite=Lax`, and signing in returns to the page asked for.
