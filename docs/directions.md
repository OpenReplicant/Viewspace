# Directions

Where Viewspace could go. None of it is built. Each waits for the present need named under it; until then the
smallest thing that works wins.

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

The layout, windows and settings in step across browsers, and later people's cursors.

Signal: a second browser or a second person on the same desktop.

## 3. The composition's own views

A composition's views open as windows: its map, the options for each part, the feed of changes. A click on a part
opens that part's own UI; a change in the feed shows in the bar and opens the right window.

## 4. Voice

The voice agent lives in the bar: you speak, windows open or move. Builds on 1.

## 5. A small networked OS

One file space for apps and agents, with "open with" choosing a window; several people on one desktop, with presence;
a catalog that installs a web UI or MCP server onto the desktop and into the credential store in one step.

Files: there is no Files window yet; Caddy already serves WebDAV at `/_files/` ([sign-in.md](sign-in.md), "Files and settings"). JuiceFS (a POSIX file system on object storage) has a WebDAV gateway
(`juicefs webdav`), so it can sit behind the same path; rsync moves files between machines. JuiceFS keeps its metadata
in a database: SQLite for one machine, a shared one only when several machines mount the same volume.

Signal: files shared between two machines, or between a person and an agent's workspace.

## 6. Web apps in the computer's own launcher

For one person's own machine: the app list, the credentials and the proxy are the core, and a native launcher entry, a
launcher page and this desktop are three ways to open an app.

- A small settings app keeps each web app's name, address and login; the login goes into the OS keyring (Secret Service:
  KWallet, GNOME Keyring), read by a program that answers the credential endpoint, as `cmd/viewspace-openbao` does.
- It writes a `.desktop` entry for each, which opens the app in a window or a tab of the person's own browser.
- The person is known by their OS user. A loopback address does not say who connects, so the entry's command gets a
  one-time link over a socket that only that user may open, and swaps it for a cookie; each app has a host name of its
  own (`NAME.localhost`), as cookies are not kept apart by port.
- It covers apps that take a credential in a header. One with only a login form, or a public service, is a plain link.

Signal: someone wants these apps outside the desktop, on their own machine.

## Already decided

- Web UIs that sign in with OpenID Connect get their login from the desktop's sign-in through Dex's authproxy connector
  when the first such web UI is added ([sign-in.md](sign-in.md), "Where a web UI's credential comes from").
- A phone layout waits until someone uses the desktop from a phone.
