# MCP Apps: what a host must do

Spec used: SEP-1865, `specification/2026-01-26/apps.mdx` (stable). The repo's `specification/` folder holds only `2026-01-26` and `draft`; no newer stable version.
Section names below are from that spec. Wire details were checked against the .mdx text itself on 2026-12-10; the corrections are marked **[checked]** below.
Python SDK: mcp 2.3.0, `mcp/server/apps.py`.

## 1. Capability negotiation
- Extension id: `io.modelcontextprotocol/ui` (via the SEP-1724 extensions mechanism).
- Host (MCP client) declares in `initialize`: `capabilities.extensions["io.modelcontextprotocol/ui"] = {"mimeTypes": ["text/html;profile=mcp-app"]}`. `features` and `sandboxPolicies` are planned, undefined.
- Server checks `mimeTypes` before registering UI tools and must give a text-only fallback (Python: `client_supports_apps(ctx)`, true only if the id is present and the mime type is listed).
- View declares `appCapabilities` in `ui/initialize` (`experimental`, `tools.listChanged`, `availableDisplayModes`).
- Host answers with `hostCapabilities`: `experimental`, `openLinks`, `serverTools.listChanged`, `serverResources.listChanged`, `logging`, `sandbox` (granted `permissions`, approved `csp`).

## 2. How a server declares a view (Resource declaration, Tool linkage)
- Resource: URI `ui://...`, `mimeType: "text/html;profile=mcp-app"`, content from `resources/read` as `text` or base64 `blob`, a valid HTML5 document. UI-only resources may be left out of `resources/list`.
- Tool: `_meta.ui.resourceUri = "ui://..."`, `_meta.ui.visibility` = list of `"model"` and/or `"app"` (default both). Flat `_meta["ui/resourceUri"]` is deprecated.
- Resource `_meta.ui`:
  - `csp`: `connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`.
  - `permissions`: `camera`, `microphone`, `geolocation`, `clipboardWrite` (each `{}`); map to the iframe `allow` attribute.
  - `domain`: dedicated sandbox origin (host-defined; for OAuth/CORS allowlists).
  - `prefersBorder`: bool.
- Default CSP with no `csp`: `default-src 'none'; script-src/style-src 'self' 'unsafe-inline'; img-src/media-src 'self' data:; connect-src 'none'`.
- Host: if it supports Apps and `resourceUri` exists, render the result with that view; else treat as a plain text tool. It may prefetch and cache the resource.

## 3. Host responsibilities
Transport: JSON-RPC 2.0 over `window.postMessage`. The view is an MCP client; the host is an MCP server that proxies to the real server.

### Rendering
- Web host: a sandbox proxy iframe on a DIFFERENT origin from the host, with `sandbox="allow-scripts allow-same-origin"`.
  1. Proxy sends `ui/notifications/sandbox-proxy-ready`.
  2. Host replies `ui/notifications/sandbox-resource-ready` `{html, sandbox?, csp?, permissions?}`.
  3. Proxy builds the CSP from the declared metadata (`frame-src 'none'` unless `frameDomains`; `base-uri 'self'` unless `baseUriDomains`; `object-src 'none'` always) and renders the inner iframe.
  4. Proxy forwards all messages both ways except those prefixed `ui/notifications/sandbox-`; it originates no requests.
- Desktop/native host: render the iframe directly from the `ui://` HTML, no proxy. (Electron: use a separate partition/origin or a `webview`.)
- **[checked]** A web page is a "web host": the spec says it MUST use the proxy on a different origin ("If the Host is a web page, it MUST wrap the View ... Sandbox proxy"; the Host and the Sandbox MUST have different origins; the Sandbox MUST have `allow-scripts` and `allow-same-origin`). A `srcdoc` iframe straight in the page is not allowed for Viewspace. It would also fail in practice: a `srcdoc` document inherits the host page's CSP, so a strict `script-src 'self'` blocks every inline script a view has. The desktop therefore needs a second origin (`config.json` `sandboxOrigin`; two ports in dev, a second port or hostname behind Caddy), and the proxy page must not send a CSP header that restricts scripts (the inner `srcdoc` inherits it too); the per-view CSP is a `<meta>` placed as the first thing in the view's document. Do not search the HTML for a `<head>` to inject into: a view can hide a fake `<head>` in a script. Prepend `<!doctype html><meta http-equiv="Content-Security-Policy" ...>` instead.
- Host MUST build CSP only from declared domains, MAY restrict more, SHOULD log the CSP used. Spec inconsistency: example generator uses `connect-src 'self'`, resource defaults say `'none'`; use `'none'`.
- Host MUST NOT send anything to the view before it receives `ui/notifications/initialized`.

### Messages, view to host (requests)
| Method | Params | Result |
|---|---|---|
| `ui/initialize` | `appCapabilities`, `protocolVersion`, `clientInfo` | `{protocolVersion, hostCapabilities, hostInfo, hostContext}` |
| `tools/call` | standard | standard `CallToolResult` (host relays to the server) |
| `resources/read` | standard | standard |
| `ui/open-link` | `{url}` | `{}`; error `-32000` if denied/invalid; host opens in the system browser |
| `ui/message` | `{role:"user", content:{type:"text", text}}` | `{}`; host adds to the conversation; may ask consent |
| `ui/request-display-mode` | `{mode: inline\|fullscreen\|pip}` | `{mode}` (actual mode) |
| `ui/update-model-context` | `{content?, structuredContent?}` | `{}`; overwrites the prior one; only the last before the next user message reaches the model |
| `ping` | | `{}` |

### Messages, view to host (notifications)
- `ui/notifications/initialized` (ends the handshake).
- `ui/notifications/size-changed` `{width, height}` (host MUST resize the iframe when `containerDimensions` is flexible).
- `notifications/message` (MCP logging; record it).

### Messages, host to view
- `ui/notifications/tool-input-partial` `{arguments}` (optional, repeatable, best effort).
- `ui/notifications/tool-input` `{arguments}` (once, after `ui/initialize`, before the result).
- `ui/notifications/tool-result` (a `CallToolResult`: `content` goes to the model, `structuredContent`/`_meta` are for the view only).
- `ui/notifications/tool-cancelled` `{reason?}`.
- `ui/notifications/host-context-changed` (partial `HostContext`; the view merges).
- `ui/resource-teardown` `{reason}`: sent as a REQUEST with an id; wait for the reply, then remove the iframe and listeners.
- `HostContext`: `toolInfo{id,tool}`, `theme`, `styles{variables,css.fonts}`, `displayMode`, `availableDisplayModes`, `containerDimensions` (fixed / flexible `maxHeight`,`maxWidth` / unbounded), `locale`, `timeZone`, `userAgent`, `platform`, `deviceCapabilities`, `safeAreaInsets`.

### Lifecycle
1. `tools/list` shows `_meta.ui`; host calls the tool and, in parallel, `resources/read`s the view and renders it.
2. View `ui/initialize` -> host result -> view `ui/notifications/initialized`.
3. Host `tool-input(-partial)`, then `tool-result` (or `tool-cancelled`).
4. Interactive phase: view `tools/call` etc.; host may push `host-context-changed`.
5. Host `ui/resource-teardown`, await reply, dispose.

### Checks before relaying
- Validate every incoming message as JSON-RPC; drop malformed; log view-initiated calls.
- Check `event.source` is the view's own iframe `contentWindow`, and `event.origin` is the expected sandbox origin (post to the sandbox origin, not `"*"`; only the proxy posts to its inner frame with `"*"`, because that frame's origin is opaque). **[checked]** The spec says nothing about origin or source checks (its own sample view code posts to `'*'` and does not check `event.source`); they are Viewspace's addition.
- `tools/call` from a view: allow only tools whose `_meta.ui.visibility` includes `"app"`; reject others. Restrict to the view's OWN server (app-only tools can never be called cross-server).
- Never forward `ui/`-prefixed methods to the MCP server. Forward other methods only if spec-compliant; may block or require user approval.
- Never list app-only tools (no `"model"`) to the agent.
- Apply `permissions` only to the `allow` attribute; cap CPU/memory; consider hashing/allowlisting resource HTML; make sandbox boundaries visible.
- Spec quirks: the prose sometimes says `initialize` where the method is `ui/initialize`; protocolVersion samples mix `2024-11-05` and `2026-01-26`. **[checked]** `ui/resource-teardown` is called a "notification" in the prose but is specified with an `id` and a response (a request); the host should wait for the reply. `ui/message` and `ui/open-link` denial use error `-32000`; `ui/request-display-mode` must return the mode actually in force. The sample view code in the spec rejects any message with another id: do not rely on it.
- **[checked]** `tools/call` visibility: "Host MUST reject `tools/call` requests from apps for tools that don't include `app` in visibility"; `"app"` is per server connection, so a view reaches only its own server.
- **[checked]** Host-to-view `ui/notifications/tool-input` and `tool-result` come only after `initialized`; `host-context-changed` is a partial `HostContext`; `containerDimensions` is fixed (`width`/`height`) or flexible (`maxWidth`/`maxHeight`), and the host MUST resize the iframe on `size-changed` only when it is flexible.

## 4. Minimum viable host (view that calls its own server's tools)
1. Advertise the extension with `mimeTypes` when connecting to the server (Streamable HTTP client).
2. On a tool result for a tool with `_meta.ui.resourceUri`: `resources/read` it, render in a sandboxed iframe (`srcdoc` or a separate-origin page) with a CSP from `_meta.ui.csp` (default restrictive).
3. Answer `ui/initialize` (return `protocolVersion`, `hostCapabilities: {}` , `hostInfo`, `hostContext` with `theme`, `displayMode:"inline"`, `containerDimensions`); wait for `ui/notifications/initialized`.
4. Send `tool-input` then `tool-result`.
5. Relay `tools/call` (visibility `"app"` check, same server only) and `ping`; answer `resources/read` if cheap.
6. Handle `size-changed` (resize iframe); reply to or reject `ui/open-link`, `ui/message`, `ui/request-display-mode`, `ui/update-model-context` (an error is acceptable if unsupported; the spec requires no particular code, Viewspace uses `-32601`).
7. Send `ui/resource-teardown` on close.
Skip: partial input, host-context-changed, fullscreen/pip, logging, sandbox proxy (desktop).

## 5. Python server side (mcp 2.3.0)
`mcp.server.apps`: `EXTENSION_ID`, `APP_MIME_TYPE`, `Apps`, `ResourceCsp(connect_domains, resource_domains, frame_domains, base_uri_domains)`, `ResourcePermissions(camera, microphone, geolocation, clipboard_write)`, `client_supports_apps(ctx)`.
- `Apps.tool(*, resource_uri, visibility=None, meta=None, **tool_kwargs)`: decorator; stamps `_meta.ui.resourceUri` (+ `visibility`). Other kwargs go to `add_tool`. `ui://` required.
- `Apps.add_html_resource(uri, html, *, name, title, description, csp, permissions, domain, prefers_border)`: serves as `text/html;profile=mcp-app`.
- `Apps.add_resource(resource)`: pre-built resource (e.g. `FileResource`); mismatched mime type raises.
- A tool whose `resource_uri` has no registered resource raises `ValueError` when the server consumes the extension.

```python
from datetime import datetime, timezone
from mcp.server.mcpserver import MCPServer, Context
from mcp.server.apps import Apps, ResourceCsp

apps = Apps()

@apps.tool(resource_uri="ui://clock/app.html", description="Current time")
def get_time(ctx: Context) -> str:
    return datetime.now(timezone.utc).isoformat()

@apps.tool(resource_uri="ui://clock/app.html", visibility=["app"])  # view-only
def refresh() -> str:
    return datetime.now(timezone.utc).isoformat()

apps.add_html_resource("ui://clock/app.html", "<!doctype html><html>...</html>",
                       csp=ResourceCsp(connect_domains=[]))
mcp = MCPServer("clock", extensions=[apps])
mcp.run("streamable-http", host="127.0.0.1", port=8000)   # endpoint http://127.0.0.1:8000/mcp
```
(Import path `mcp.server.mcpserver` verified with a Python fixture server, since replaced by Go's `cmd/viewspace-fixture`. **[checked]** `Apps.tool` requires `resource_uri`: a tool with no view is registered on the `MCPServer` (`@mcp.tool`) after construction, not on `apps`. `annotations={"readOnlyHint": True}` passes through to `tools/list`. `tools/list` and `resources/read` carry `_meta.ui` as documented; `resources/list` entries carry `_meta.ui` too.)

Streamable HTTP in `mcp/server/mcpserver/server.py`:
- `MCPServer.run(transport="streamable-http", *, host="127.0.0.1", port=8000, streamable_http_path="/mcp", json_response=False, stateless_http=False, event_store, retry_interval, max_request_body_size, session_idle_timeout, max_sessions, transport_security)`.
- `await run_streamable_http_async(...)` same args; `streamable_http_app(streamable_http_path="/mcp", ..., host="127.0.0.1")` returns an ASGI app to mount/serve with uvicorn. Default path `/mcp`.
- SSE exists too (`sse_app`), not needed. Loopback hosts get DNS-rebinding protection by default for SSE (seen at `sse_app`); check `transport_security` if binding other hosts [U]. **[checked]** On Streamable HTTP, mcp 2.3.0 answers even a plain `initialize` as `text/event-stream` and returns `Mcp-Session-Id`; a client must send `Accept: application/json, text/event-stream`, echo the session id and `MCP-Protocol-Version` on later requests, and send `notifications/initialized` (answered `202`). A reverse proxy must stream the body unbuffered (`x-accel-buffering: no` is set). A proxy rewriting `Host` to the upstream's loopback address is accepted.

## 6. JS helper
- Yes: `@modelcontextprotocol/ext-apps` (npm 2.0.4; repo modelcontextprotocol/ext-apps). Exports `./app-bridge` (host side, `AppBridge`), `.` (view `App`), `./react`, `./server`, `./schema.json`. The repo also has an example sandbox-proxy/host in `examples/` [U].
- Licence: npm metadata says MIT; the repo LICENSE says the project is moving MIT to Apache-2.0, mixed by contribution. Both permissive.
- Dependencies: peer deps `zod ^4`, `@modelcontextprotocol/core|client|server ^2.0.0`, `react`/`react-dom` (react optional [U]); dependency `@standard-schema/spec`. Adding it means several new packages; needs the user's approval.
- Writing the bridge by hand is reasonable: the protocol is ~8 methods of JSON-RPC over postMessage (section 4). Cost is conformance drift; the helper's `app-bridge.test.ts` and `schema.json` can serve as references without adding a dependency. Recommendation: hand-write the minimum, and validate against the published `schema.json` in a test.
