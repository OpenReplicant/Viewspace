// An MCP server's connection as the desktop holds it, pure part (node-tested in test/bridge.test.mjs). server:
// {state: 'checking'|'up'|'down', error, failed, ready, waiting: Set of functions to run once it is up}.

// Connects, unless the server is up or being connected already: then it is the same promise. So a server that was down
// is tried again by whoever next needs it. connect(server) does the work; changed() after each change of state.
export function connectServer(server, connect, changed = () => {}) {
  if (server.ready && server.state !== 'down') return server.ready;
  server.state = 'checking';
  server.error = '';
  server.ready = connect(server).then(() => {
    server.state = 'up';
    server.failed = false;
    changed();
    const waiting = [...server.waiting];
    server.waiting.clear();
    for (const f of waiting) f();
  }, e => {
    server.state = 'down';
    server.failed = true;
    server.error = e.message;
    changed();
    throw e;
  });
  server.ready.catch(() => {});   // whoever asked handles it; one who only started it need not
  changed();
  return server.ready;
}
