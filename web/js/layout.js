// The workspace layout, pure part (node-tested in scripts/tests/desktop_bridge.test.mjs): what a saved or proposed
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

// Where a newly opened view goes, by the newWindows setting (settings.js). 'split-then-tabs': the first view fills the
// workspace, the second splits beside it, later ones open as tabs in the active group; 'tabs': always a tab; 'split':
// always beside; 'floating': over the others (FLOAT_SIZE), or split-then-tabs where floating is off. gridGroups: the
// ids of the groups docked in the grid (not floating), activeGroup: the active one's id or null. Returns Dockview
// addPanel options ({position} or {floating}); {} lets it fill the workspace.
export const FLOAT_SIZE = { width: 640, height: 420 };
export function placeNewView(gridGroups, activeGroup, mode = 'split-then-tabs', floatingAllowed = true) {
  if (mode === 'floating' && floatingAllowed) return { floating: { ...FLOAT_SIZE } };
  if (!gridGroups.length) return {};
  const ref = gridGroups.includes(activeGroup) ? activeGroup : gridGroups[gridGroups.length - 1];
  const direction = mode === 'tabs' ? 'within' : mode === 'split' ? 'right' : gridGroups.length === 1 ? 'right' : 'within';
  return { position: { referenceGroup: ref, direction } };
}
