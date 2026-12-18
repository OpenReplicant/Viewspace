# Live state: a plan

A plan, from a talk with the owner on 2026-12-18; nothing here is built. It fills in `docs/directions.md` section 2
(live shared state) and keeps that section's signal: build it when a second browser or a second person uses the same
desktop. Working name of the package: **live**.

## What it is

A small browser library that binds **live variables** to NATS: each variable is a key in a JetStream key-value bucket
(state that survives) or a subject (messages that do not, like cursors and presence). A page reads and writes the
variable; every other page bound to the same key sees the change. It works offline: the last known values load from the
browser, writes made offline wait in an outbox, and on reconnect the page catches up from the revision it last saw.

It knows no front-end library. Its one contract is a store any of them can bind to: `get()`, `set(value)` and
`subscribe(fn)`, which calls `fn` with the current value at once and returns a function that unsubscribes (the shape of
a Svelte store, and what React's `useSyncExternalStore` takes). An adapter for Alpine, signals, Vue or Zustand is a few
lines, kept beside the core and imported by no one but the page that wants it.

It is not a database, a CRDT or a sync engine for documents. A variable is a whole value (JSON, a few kilobytes); two
writers to one key are resolved per variable by a policy the page chooses (below), not merged character by character.

## Prior art (checked 2026-12-18)

- [react-nats](https://www.pkgstats.com/pkg:react-nats) (0.1.2, MIT): React hooks over a NATS WebSocket connection,
  `useNatsKvTable` (a bucket as reactive rows) and `useNatsStream` (JetStream replay from a start time). React only; no
  offline story.
- [beyond-slipstream](https://docs.rs/crate/beyond-slipstream/0.7.1/source/ARCHITECTURE.md) (Rust): watchable config
  over JetStream KV, server side. Its resume design is the one used here: a cursor that is the stream sequence; when
  the server no longer holds that position, list everything again and emit deletes for keys gone in the gap.
- `@nats-io/kv` 3.5.0 gives the pieces: `watch({ key, include, resumeFromRevision })`, `update(key, value, revision)`
  (write only if the key is still at that revision), `create`, `delete`, `purge`.
- The owner's actor kernel (`OpenReplicant/actor-model`, `53b74e5`) already puts the browser on NATS over WebSocket
  (`wsconnect` from `@nats-io/nats-core`, its dashboard and `webclient` actor) and has a KV store and NATS auth on the
  Go side. It has no live-variable layer: the library in directions.md is a design, not code, as far as these
  repositories show.

Nothing found binds NATS to any store framework-agnostically or works offline. Building it is small.

## What nats.js does offline (read in its source, `nats-io/nats.js` main `343dfe5`, packages 3.5.0)

- A core `publish()` while disconnected goes into the connection's outbound buffer, but every dial starts with
  `prepare()`, which calls `resetOutbound()` (`core/src/protocol.ts`): **what was published while offline is dropped
  when the client reconnects.** There is no persistence across a page reload either.
- KV `put` and `update` are JetStream requests: while disconnected they fail (no reply), so the caller must keep them.
- By default the client tries to reconnect 10 times, 2 seconds apart (`DEFAULT_MAX_RECONNECT_ATTEMPTS`,
  `DEFAULT_RECONNECT_TIME_WAIT` in `core/src/options.ts`), then closes for good. A page that may sleep or go offline for
  hours sets `maxReconnectAttempts: -1` and opens a new connection when the browser says it is `online` again.

So the library keeps its own outbox. That is the main thing it adds over nats.js.

## The API (a sketch)

```js
import { openLive } from '/live/live.js';
import { natsBackend } from '/live/nats.js';
import { idbCache } from '/live/idb.js';

const live = await openLive({
  backend: natsBackend({ url: '/_nats', bucket: 'viewspace' }),   // or broadcastBackend(), memoryBackend()
  cache: idbCache('viewspace'),                                   // optional: offline start and outbox
});

const layout = live.var('layout', { initial: null, conflict: 'last-write' });
layout.get();                     // the value now
layout.set(json);                 // local at once, sent now or queued
const off = layout.subscribe((value, meta) => {});   // meta: { revision, from, pending, conflict }

const windows = live.keys('windows.*');   // a watched prefix: get() is a Map of key to value
const cursors = live.topic('cursors.>');  // messages only: no cache, no outbox, dropped while offline
live.status.subscribe(s => {});           // 'connecting' | 'live' | 'offline' | 'catching-up'
```

Keys follow NATS subject rules (dot-separated tokens, `*` and `>` in a watch). Each stored value is an envelope:
`{ v: 1, data, from: clientId, op: opId }`; `from` lets a page ignore its own echo, `op` makes a replayed write
recognisable. The revision is the KV entry's, never written by the page.

## Store adapters

The core exports the store contract above and nothing framework-shaped. Adapters, each one small file:

| Library | Adapter |
|---|---|
| Alpine (the desktop) | `Alpine.reactive` object whose fields follow `subscribe`; writes call `set` |
| React | `useSyncExternalStore(v.subscribe, v.get)`, no adapter needed |
| Svelte | the store contract as it is |
| Vue | `customRef` |
| Signals (Preact, Solid, the TC39 proposal) | a signal set from `subscribe`, an effect that calls `set` |
| Zustand, Redux | a slice updated from `subscribe`; an action that calls `set` |

## Backends

One small interface between the core and where the values live, so the core can be tested without a server and the
transport can be swapped:

```
watch(prefix, fromRevision) -> async iterator of { key, value, revision, op: 'put' | 'delete' }
write(key, value, expectedRevision?) -> revision      (throws Conflict with the current entry)
remove(key, expectedRevision?)
publish(subject, value) / subscribe(subject) -> async iterator   (topics)
```

- `memory`: in the page; for tests.
- `broadcast`: `BroadcastChannel` plus the IndexedDB cache; one person, one machine, several tabs (directions.md).
  Revisions are a counter in IndexedDB.
- `nats`: `@nats-io/kv` over `wsconnect`.
- Later, if the owner moves the live layer to Elixir: a `phoenix` backend over Phoenix Channels implementing the same
  interface (below).

## Offline and catch-up

1. **Start**: values load from the IndexedDB cache (`key -> { value, revision }`) and render at once, connected or not.
2. **Catch up**: the cache keeps the highest revision seen for each watch. On connect, the watch starts at that revision
   plus one (`resumeFromRevision`). A KV bucket keeps the last entries of each key (its history setting, default 1),
   so this delivers the newest value of every key that changed while away, and its delete markers; values overwritten
   in between are not replayed, which is what state wants.
3. **Gap**: if the stream no longer holds that revision (its first sequence is past it: the bucket was purged,
   compacted or recreated), list every key again (`include: LastValue`) and drop from the cache the keys that are not
   there, as beyond-slipstream does.
4. **Outbox**: a write while offline (or one that failed) is stored in IndexedDB with the revision it was based on and
   an op id, folded per key (a later write to the same key replaces the earlier one and keeps its base revision). After
   catch-up the outbox is sent in order with `update(key, value, baseRevision)`.
5. **Conflict** (the key moved on since the base revision), by the variable's policy:
   - `last-write` (default; the layout and settings of one person): write again over the newer value;
   - `keep-theirs`: drop the local write and tell the page;
   - `ask`: keep both, `meta.conflict` holds the server's value, and the page resolves it with `set`;
   - a function `(mine, theirs) => value` for a merge the page knows how to make.
   A replayed write that already landed is recognised by its op id in the newer entry and counted as done.
6. **Tabs**: tabs of one browser share the cache. One tab at a time sends the outbox, under a Web Lock
   (`navigator.locks`), so a write is not sent twice; each tab keeps its own connection and watch.
7. **Topics** are not cached or queued: a cursor from five minutes ago is noise.

## Auth

The page reaches NATS through Caddy on its own origin (`/_nats`, a `reverse_proxy` to NATS's WebSocket port on
loopback), so the desktop's sign-in covers it and the page CSP's `connect-src 'self'` may be enough (to check in each
browser: CSP Level 3 lets `'self'` match `ws:` and `wss:` of the same host).

NATS learns who it is through its **auth callout**: NATS hands each connection's credentials to a small service, which
answers with a user JWT naming its account and its permissions. The page never holds a secret:

- NATS 2.11's WebSocket `token_cookie` reads the token from a cookie when the client sends none. The cookie is the
  desktop's own, HttpOnly: `viewspace_key` under `password`, the caddy-security session under `portal` and `sso` (a JWT
  signed with `VIEWSPACE_TOKEN_SECRET`). The callout checks it as Caddy does and maps it to the user.
- The callout is a program in `cmd/` (Go, standard library plus `nats.go` and `nats-io/jwt`), as `viewspace-openbao`
  is. It puts each user in an account of their own, which isolates their JetStream (buckets, streams) without spelling
  out the KV API subjects in permissions; a shared desktop later gets a shared account with per-key rights.
- `allowed_origins` on the WebSocket listener names the desktop's origin.

To check before building: that a cookie read by `token_cookie` reaches the auth callout as the token (nats-server
discussion #5143 is about exactly this), and the caddy-security cookie's name and claims.

## Where it lives

In this repository, in `live/`, with a hard boundary so it can leave:

- `live/` imports nothing from `web/`, `cmd/` or the Caddyfile, and names no product. A test checks both.
- Plain ES modules with JSDoc types, no build, so the desktop serves it as written (`/live/` in Caddy) and the page's
  CSP and no-build rule hold. Tests in `node --test` against the memory and broadcast backends; the NATS backend
  against a real `nats-server` when one is on the path (skipped otherwise, as the node tests are now).
- nats.js (`@nats-io/nats-core`, `jetstream`, `kv` 3.5.0, Apache-2.0) is vendored once as one ESM file in
  `web/vendor/`, pinned by hash like Dockview. Its npm build is many files with bare imports, which would need an
  import map, and an import map is an inline script the CSP forbids; one bundled file avoids both.
- Its own `README.md` (the API and the backend interface) and `CHANGELOG.md`. When a second project uses it, it moves
  to its own repository with its history (`git subtree split`), and Viewspace vendors a release like any other file.

## Toward a NATS + Caddy framework (not to build now)

The owner's earlier idea: NATS and Caddy as a whole web framework, since both can route a request to a function, a
program or a service. `live` is its client half. How it would grow, each step only when wanted:

1. **Writers anywhere**: any process with a NATS client (Go, Elixir through Gnat, Python) writes the same keys, and the
   page shows them; an agent's progress or the keeper's state becomes a variable, with no API in between.
2. **Actions**: `live.request(subject, body)` to NATS services (`@nats-io/services`, the micro protocol), so a page's
   button calls a function by subject; the actor kernel's actors already answer this way.
3. **HTTP to NATS**: a Caddy route that turns a request into a NATS request (a small Go handler or Caddy module), for
   clients without JavaScript and for webhooks.
4. **Pages from the bus**: what a route serves comes from a KV bucket or object store, so a deploy is a write.

## If the live layer moves to Elixir

The page's API does not change; the backend does. Phoenix PubSub carries messages but keeps no revisions, so a
`phoenix` backend needs a store behind it (Postgres with a revision column per key) to offer catch-up and the
conditional write. Before that, Elixir can join as it is: the keeper writes and watches the same KV buckets with Gnat,
and the browser keeps NATS. Leaving `live` behind costs one backend file.

## First demo: the desktop's layout on two browsers

Today the layout is in `localStorage` (`viewspace.layout.v2`) and the settings in `/_files/settings.json` (or
`localStorage`). The demo makes the layout one live variable per user:

1. Compose (the composition's) adds `nats-server` (pinned; 2.11 or later for `token_cookie`) with JetStream and a
   WebSocket listener on loopback; the Caddyfile gets `/_nats` and a `live` snippet; `config.json` gets
   `live: { url, bucket }`. Without it the page behaves as now.
2. `web/app.js` binds the layout to `live.var('layout')` when `config.live` is set: a change in one browser moves the
   windows in the other; a browser that was offline shows its own last layout, then catches up.
3. With no NATS but several tabs, the `broadcast` backend does the same within one browser.

Accepted when: two browsers signed in as one user stay in step; one taken offline, changed, and brought back sends its
change, or shows the conflict under `ask`; the node tests pass with no server; nothing in `live/` names Viewspace.

Steps, each its own pull request: (1) `live/` core with the memory backend and tests; (2) IndexedDB cache, outbox and the
broadcast backend; (3) the vendored nats.js bundle and the NATS backend; (4) the auth callout program and the Caddy
snippet; (5) the desktop's layout on it; (6) settings, then presence on a topic.

## Open questions

1. Is the owner's live-variable library somewhere outside these repositories (directions.md says to read it first)?
   If so it replaces this sketch's API.
2. The name: `live` is a placeholder.
3. Values per variable: whole JSON, or JSON Patch deltas for large values (the layout is a few kilobytes, so whole
   values first)?
4. The default conflict policy for a shared desktop (two people): `ask`, or last write?
5. One account per user (simplest isolation), or one shared account with per-key permissions from the start?
6. Who bundles nats.js into one file, and with what (esbuild once, or a CDN's bundled output), so its hash can be
   checked by anyone?
7. Does the desktop's layout belong to the user or to the desktop when two people share one?
