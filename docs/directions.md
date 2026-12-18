# Directions

Where Viewspace could go, from a planning talk with the owner on 2026-12-15. None of it is built. Each waits for the
present need named under it; until then the smallest thing that works wins.

What Viewspace already is: a desktop where people and agents share windows (MCP servers' views and web UIs), behind one
sign-in that also hands each web UI its credential for the signed-in user.

## 1. Agents and people on the same desktop (first)

- **Viewspace's own MCP endpoint** (README, "Next"): an agent opens, arranges and closes windows as a person does, shows
  what it is working on, and puts two things side by side for you to compare.
- **The page as a tool surface**: the page offers tools to an LLM's context: its windows and their state, and for
  debugging, running code in the page. WebMCP (`navigator.modelContext`, a W3C Web Machine Learning community-group
  draft) is a standard for a page offering tools; Chrome's DevTools protocol, which has an MCP server
  (`chrome-devtools-mcp`), covers debugging. Running arbitrary code is gated: behind the desktop's sign-in, with the
  approval shown in a window.
- **A browser extension, one level up**: the same tools over any page the person has open, not only the desktop's.
- **An agent's task as a window**: its progress, the tools it calls, and the decisions waiting on a person, who approves
  there.
- **The agent sees what you see**: the open windows are part of its context, so "this chart" means the one on screen.

Signal: wiring the composition's manager agent to the desktop.

## 2. Live shared state

The owner designed a library on NATS and JetStream that keeps live, stateful variables in step. Viewspace's state (the
layout, windows, settings, later cursors) could sync through it. If the library is defined as a schema of messages on
a stream, the backend can be swapped: JetStream (key-value buckets with watches) for many machines, in-page messaging
(`BroadcastChannel`) for one person on one machine. NATS accepts WebSocket connections, so the page can reach it
directly; its auth callout could take the desktop's sign-in.

Signal: a second browser or a second person on the same desktop. Read the library before designing this.

Plan (2026-12-18): `docs/live-state.md`, a framework-agnostic package with offline catch-up, kept apart from the
desktop in `live/`.

## 3. The composition's own views

A composition's views open as windows: its map, the options for each part, the feed of changes. A click on a part
opens that part's own UI; a change in the feed shows in the taskbar and opens the right window. The owner started here;
it is to be polished.

## 4. Voice

The voice agent lives in the taskbar: you speak, windows open or move. Builds on 1. In the works.

## 5. A small networked OS

One file space for apps and agents, with "open with" choosing a window; several people on one desktop, with presence;
a catalog that installs a web UI or MCP server onto the desktop and into the credential store in one step.

Files: the Files view already speaks WebDAV. JuiceFS (a POSIX file system on object storage) has a WebDAV gateway
(`juicefs webdav`), so it can sit behind the same view; rsync moves files between machines. JuiceFS keeps its metadata
in a database: SQLite for one machine, a shared one only when several machines mount the same volume.

Signal: files shared between two machines, or between a person and an agent's workspace.

## Already decided

- Web UIs that sign in with OpenID Connect get their login from the desktop's sign-in through Dex's authproxy connector
  when the first such web UI is added (README, "Where a web UI's credential comes from").
- A phone layout waits until someone uses the desktop from a phone.
