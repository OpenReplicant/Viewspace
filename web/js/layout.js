// The workspace layout, pure part (node-tested in test/bridge.test.mjs): what a saved or proposed
// layout must satisfy before the desktop applies it, and where a new view goes. app.js does the Dockview calls.
// A layout is Dockview's toJSON(): {grid: {root, width, height, orientation}, panels: {id: {...}}, activeGroup?,
// floatingGroups?: [{data, position: {width, height, ...}}], popoutGroups?}.
import { isObj } from './bridge-core.js';

// v2: v1 layouts were all floating windows (the old default); they are dropped rather than restored.
export const LAYOUT_KEY = 'viewspace.layout.v2';
// Smallest sizes a restored group may have, in CSS pixels: below these a view is unreadable.
export const MIN_SIZE = { width: 320, height: 200 };

// Problems with a layout as JSON (empty when it may be applied). Checks the shape, that every group's views are
// panels of the layout, that no grid group or floating window is smaller than MIN_SIZE, and that nothing pops out
// into another browser window.
export function layoutProblems(json) {
  const out = [];
  if (!isObj(json) || !isObj(json.grid) || !isObj(json.panels)) return ['not a Dockview layout (grid and panels are required)'];
  const { grid, panels } = json;
  if (!isObj(grid.root)) out.push('grid.root is missing');
  const width = Number(grid.width), height = Number(grid.height);
  // A leaf's size runs along its parent's orientation; the other side is the parent's. Walk with both.
  function walk(node, w, h, horizontal, path) {
    if (!isObj(node)) { out.push(`${path}: not a node`); return; }
    if (node.type === 'leaf') {
      const views = isObj(node.data) && Array.isArray(node.data.views) ? node.data.views : null;
      if (!views || !views.length) out.push(`${path}: a group with no views`);
      else for (const v of views) if (!isObj(panels[v])) out.push(`${path}: view ${v} is not in panels`);
      if (node.visible !== false && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 &&
          (w < MIN_SIZE.width || h < MIN_SIZE.height)) out.push(`${path}: ${Math.round(w)}x${Math.round(h)} is too small`);
      return;
    }
    if (node.type !== 'branch' || !Array.isArray(node.data)) { out.push(`${path}: not a leaf or a branch`); return; }
    node.data.forEach((child, i) => {
      const size = Number(child && child.size);
      const cw = horizontal ? size : w, ch = horizontal ? h : size;
      walk(child, cw, ch, !horizontal, `${path}.${i}`);
    });
  }
  // The root branch lays out its children along grid.orientation (HORIZONTAL: side by side).
  if (isObj(grid.root)) walk(grid.root, width, height, grid.orientation === 'HORIZONTAL', 'grid');
  for (const [i, f] of (Array.isArray(json.floatingGroups) ? json.floatingGroups : []).entries()) {
    const p = isObj(f) && isObj(f.position) ? f.position : {};
    const fw = Number(p.width), fh = Number(p.height);
    if (!(fw >= MIN_SIZE.width && fh >= MIN_SIZE.height)) out.push(`floating window ${i}: ${p.width}x${p.height} is too small`);
  }
  if (Array.isArray(json.popoutGroups) && json.popoutGroups.length) out.push('popout windows are not restored');
  return out;
}

// Where a floating window goes: the nth (0 first) a step below and right of the one before, cascading as on a desktop,
// at 60% of the work area's width and 70% of its height (no smaller than FLOAT_SIZE when the area allows), kept
// inside the area; every eighth starts again at the top left. area: {width, height} of the work area, in CSS pixels.
// area.top (0 when not given): where the area starts, below the bar. Returns Dockview's floating options ({position: {left, top}, width, height}).
export const FLOAT_SIZE = { width: 640, height: 420 };
export const CASCADE = { step: 32, every: 8, left: 24, top: 16 };
export function floatBounds(n, area) {
  const aw = Math.max(Number(area && area.width) || 0, MIN_SIZE.width), ah = Math.max(Number(area && area.height) || 0, MIN_SIZE.height);
  const width = Math.min(aw, Math.max(MIN_SIZE.width, Math.round(aw * 0.6), Math.min(FLOAT_SIZE.width, aw - 2 * CASCADE.left)));
  const height = Math.min(ah, Math.max(MIN_SIZE.height, Math.round(ah * 0.7), Math.min(FLOAT_SIZE.height, ah - 2 * CASCADE.top)));
  const k = ((n % CASCADE.every) + CASCADE.every) % CASCADE.every;
  const left = Math.max(0, Math.min(CASCADE.left + k * CASCADE.step, aw - width));
  const top = Math.max(0, Math.min(CASCADE.top + k * CASCADE.step, ah - height));
  return { position: { left, top: top + (Number(area && area.top) || 0) }, width, height };
}

// Where a floating window dragged to (x, y) would be tiled: 'bar' (a tab there), 'left', 'right' or 'bottom' within EDGE
// of that edge, or null (it stays where it is dropped). x and y are in CSS pixels from the dock's top left, which is the
// bar's too; area: the work area (its `top` is the bar's height).
export const EDGE = 16;
export function edgeSpot(x, y, area) {
  if (y < area.top) return 'bar';
  if (x < EDGE) return 'left';
  if (x >= area.width - EDGE) return 'right';
  return y >= area.top + area.height - EDGE ? 'bottom' : null;
}

// A new tile's size at an edge where `n` tiles share `total` already: an equal part (Dockview then shares the row out
// equally); 0 when that is smaller than `min`.
export const edgeShare = (n, total, min) => (total / (n + 1) >= min ? Math.round(total / (n + 1)) : 0);

// Where a newly opened view goes, by the newWindows setting (settings.js; 'tabs' unless a person chose otherwise). 'floating': a window of its
// own over the others (floatBounds; floatingCount: how many float now, area: the work area), or split-then-tabs where
// floating is off; 'split-then-tabs': the first view fills the workspace, the second splits beside it, later ones open
// as tabs in the active group; 'tabs': always a tab; 'split': always beside. gridGroups: the ids of the groups docked
// in the grid (not floating), activeGroup: the active one's id or null. Returns Dockview addPanel options ({position}
// or {floating}); {} lets it fill the workspace.
export function placeNewView(gridGroups, activeGroup, mode = 'tabs', floatingAllowed = true, floatingCount = 0, area = null) {
  if (mode === 'floating' && floatingAllowed) return { floating: floatBounds(floatingCount, area) };
  if (!gridGroups.length) return {};
  const ref = gridGroups.includes(activeGroup) ? activeGroup : gridGroups[gridGroups.length - 1];
  const direction = mode === 'tabs' ? 'within' : mode === 'split' ? 'right' : gridGroups.length === 1 ? 'right' : 'within';
  return { position: { referenceGroup: ref, direction } };
}

// What a browser that has no layout yet opens with (config.json's `open`): `[{app, width}]`, web UIs side by side from
// the left, each `width` a share of the whole (1 when not given). names: the web UIs there are; others are left out, and
// so are the last ones when not all would be MIN_SIZE wide. Returns [{app, width}], width in CSS pixels.
export function firstWindows(open, names, areaWidth) {
  const wanted = [];
  for (const o of Array.isArray(open) ? open : []) {
    if (!isObj(o) || !names.includes(o.app) || wanted.some(w => w.app === o.app)) continue;
    wanted.push({ app: o.app, share: Number(o.width) > 0 && Number.isFinite(Number(o.width)) ? Number(o.width) : 1 });
  }
  for (let n = wanted.length; n > 0; n--) {
    const some = wanted.slice(0, n), all = some.reduce((sum, w) => sum + w.share, 0);
    const sized = some.map(w => ({ app: w.app, width: Math.round(areaWidth * w.share / all) }));
    if (n === 1 || sized.every(w => w.width >= MIN_SIZE.width)) return sized;
  }
  return [];
}

// What a composition puts in the bar (config.json's `bar`): `[{name, url, title?, width?}]`, small pages in frames.
// Entries without a name or an absolute http(s) url are left out, and so is a name's second; `width` in CSS pixels,
// 24 to 480 (120 when not given).
export function barItems(list) {
  const out = [];
  for (const b of Array.isArray(list) ? list : []) {
    if (!isObj(b) || typeof b.name !== 'string' || !b.name || out.some(x => x.name === b.name)) continue;
    let url;
    try { url = new URL(b.url); } catch (e) { continue; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    const width = Number(b.width) > 0 ? Math.min(480, Math.max(24, Math.round(Number(b.width)))) : 120;
    out.push({ name: b.name, title: typeof b.title === 'string' && b.title ? b.title : b.name, url: url.href, width });
  }
  return out;
}
