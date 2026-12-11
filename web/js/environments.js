// Environments, pure part (node-tested in scripts/tests/desktop_bridge.test.mjs). An MCP server that has a read-only
// tool named `environments` offers environments (docs/environment-views.md): its result is JSON text
// {environments: [{id, title, kind, parent?, status?, about?, view, can: {observe, message, stop}, why_not?, stub?}]}.
// Every other server is one product environment, opened through its views. app.js does the calls and the page.
import { isObj } from './bridge-core.js';

export const ENV_TOOL = 'environments';
const KINDS = new Set(['agent', 'subagent', 'product']);
const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : '');

// Does this server offer environments? Only through a read-only `environments` tool.
export const offersEnvironments = tools => Array.isArray(tools) &&
  tools.some(t => t && t.name === ENV_TOOL && isObj(t.annotations) && t.annotations.readOnlyHint === true);

// The environments in a tools/call result, checked: a server's text cannot add fields the page acts on, and an
// environment opens only a ui:// view of that same server. Bad entries are dropped. Children follow their parent.
export function environmentsFrom(result) {
  let data;
  try {
    const text = (isObj(result) && Array.isArray(result.content) ? result.content : []).map(c => (isObj(c) && typeof c.text === 'string' ? c.text : '')).join('');
    data = JSON.parse(text);
  } catch (e) { return []; }
  const list = isObj(data) && Array.isArray(data.environments) ? data.environments : [];
  const envs = [];
  for (const e of list) {
    if (!isObj(e) || !str(e.id) || !KINDS.has(e.kind) || typeof e.view !== 'string' || !e.view.startsWith('ui://')) continue;
    const can = isObj(e.can) ? e.can : {};
    envs.push({ id: str(e.id), title: str(e.title, 120) || str(e.id), kind: e.kind, parent: str(e.parent) || null,
                status: str(e.status, 40), about: str(e.about, 600), view: e.view, stub: e.stub === true,
                can: { observe: can.observe !== false, message: can.message === true, stop: can.stop === true } });
  }
  return ordered(envs);
}

// Parents first, each followed by its children (depth-first); depth says how far to indent.
export function ordered(envs) {
  const ids = new Set(envs.map(e => e.id));
  const kids = new Map();
  for (const e of envs) {
    const p = e.parent && ids.has(e.parent) && e.parent !== e.id ? e.parent : null;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(e);
  }
  const out = [], seen = new Set();
  const walk = (p, depth) => { for (const e of kids.get(p) || []) { if (seen.has(e.id)) continue; seen.add(e.id); out.push({ ...e, depth }); walk(e.id, depth + 1); } };
  walk(null, 0);
  return out;
}

// What a person sees for an environment's state.
export function statusText(env) {
  return { idle: 'Ready', working: 'Working', done: 'Finished', stopped: 'Stopped' }[env.status] || env.status || '';
}
