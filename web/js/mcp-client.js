// A small MCP client for the browser: Streamable HTTP, same origin. It initialises with the MCP Apps extension
// advertised, keeps the Mcp-Session-Id, and reads a reply as JSON or as a Server-Sent-Events stream.
// No dependencies; `fetch` can be injected for tests. Written for Viewspace.

export const EXT_ID = 'io.modelcontextprotocol/ui';
export const APP_MIME = 'text/html;profile=mcp-app';
export const PROTOCOL_VERSION = '2025-06-18';   // the MCP version the desktop speaks; the server may answer with another

// Parse an SSE body into events: [{event, data}]. Handles CRLF, multi-line data and a trailing event with no blank line.
export function parseSse(text) {
  const events = [];
  let event = 'message', data = [];
  const flush = () => { if (data.length) events.push({ event, data: data.join('\n') }); event = 'message'; data = []; };
  for (const raw of text.split(/\r\n|\n|\r/)) {
    if (raw === '') { flush(); continue; }
    if (raw.startsWith(':')) continue;
    const i = raw.indexOf(':');
    const field = i < 0 ? raw : raw.slice(0, i);
    let value = i < 0 ? '' : raw.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  flush();
  return events;
}

export class McpError extends Error {
  constructor(message, code = -32603, data) { super(message); this.code = code; this.data = data; }
}

export class McpClient {
  constructor(url, { fetch: f, clientInfo = { name: 'viewspace', version: '0.1.0' }, mimeTypes = [APP_MIME] } = {}) {
    this.url = url;
    this.fetch = f || ((...a) => globalThis.fetch(...a));
    this.clientInfo = clientInfo;
    this.mimeTypes = mimeTypes;
    this.sessionId = null;
    this.protocolVersion = null;
    this.serverInfo = null;
    this.serverCapabilities = null;
    this.nextId = 1;
    this.ready = null;
  }

  headers() {
    const h = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (this.sessionId) h['Mcp-Session-Id'] = this.sessionId;
    if (this.protocolVersion) h['MCP-Protocol-Version'] = this.protocolVersion;
    return h;
  }

  // One POST. Resolves with the JSON-RPC response whose id matches (from a JSON body or an SSE stream), or null for a
  // notification (202).
  async post(message) {
    const r = await this.fetch(this.url, { method: 'POST', headers: this.headers(), body: JSON.stringify(message),
                                           credentials: 'same-origin', cache: 'no-store' });
    const sid = r.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    if (r.status === 202) return null;
    if (!r.ok) {
      const body = await r.text().catch(() => '');
      const err = new McpError(`${this.url}: HTTP ${r.status} ${body.slice(0, 200)}`.trim(), -32000);
      err.status = r.status;
      throw err;
    }
    const type = (r.headers.get('content-type') || '').toLowerCase();
    let msgs;
    if (type.includes('text/event-stream')) msgs = parseSse(await r.text()).map(e => JSON.parse(e.data));
    else msgs = [await r.json()];
    const mine = msgs.find(m => m && m.id === message.id && ('result' in m || 'error' in m));
    if (!mine) throw new McpError(`${this.url}: no response to ${message.method}`, -32000);
    return mine;
  }

  async initialize() {
    this.sessionId = null; this.protocolVersion = null;
    const res = await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'initialize', params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { extensions: { [EXT_ID]: { mimeTypes: this.mimeTypes } } },
      clientInfo: this.clientInfo } });
    if (res.error) throw new McpError(res.error.message, res.error.code, res.error.data);
    this.protocolVersion = res.result.protocolVersion;
    this.serverInfo = res.result.serverInfo;
    this.serverCapabilities = res.result.capabilities;
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return res.result;
  }

  // Initialises once; a failure is not kept, so the next request tries again.
  connect() {
    return (this.ready = this.ready || this.initialize().catch(e => { this.ready = null; throw e; }));
  }

  // A request; initialises on first use and once more if the server forgot the session (404).
  async request(method, params) {
    await this.connect();
    const send = () => this.post({ jsonrpc: '2.0', id: this.nextId++, method, ...(params === undefined ? {} : { params }) });
    let res;
    const session = this.sessionId;
    try { res = await send(); }
    catch (e) {
      if (e.status !== 404 || !session) throw e;
      // requests in flight together all get the 404: the first starts a new session, the others wait for it
      if (this.sessionId === session) this.ready = null;
      await this.connect(); res = await send();
    }
    if (res.error) throw new McpError(res.error.message, res.error.code, res.error.data);
    return res.result;
  }

  async notify(method, params) {
    await this.connect();
    await this.post({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  // A list call that follows nextCursor.
  async list(method, key) {
    const out = [];
    let cursor;
    do {
      const r = await this.request(method, cursor ? { cursor } : {});
      out.push(...(r[key] || []));
      cursor = r.nextCursor;
    } while (cursor);
    return out;
  }

  listTools() { return this.list('tools/list', 'tools'); }
  listResources() { return this.list('resources/list', 'resources'); }
  readResource(uri) { return this.request('resources/read', { uri }); }
  callTool(name, args = {}) { return this.request('tools/call', { name, arguments: args }); }

  async close() {
    if (!this.sessionId) return;
    try { await this.fetch(this.url, { method: 'DELETE', headers: this.headers() }); } catch (e) { /* best effort */ }
    this.sessionId = null; this.ready = null;
  }
}
