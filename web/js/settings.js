// The desktop's settings, pure part (node-tested in test/bridge.test.mjs): what each may be, and what it means for
// Dockview. app.js loads and saves them: in /_files/settings.json when the server keeps files (VIEWSPACE_FILES), in
// this browser's localStorage otherwise.

export const SETTINGS_KEY = 'viewspace.settings.v1';

// Each setting: its default and what it may be (a list of choices, or {min, max} for a number, or a boolean).
export const SETTINGS = {
  appearance: { default: 'system', choices: ['system', 'light', 'dark'] },
  // where a newly opened window goes (layout.js, placeNewView)
  newWindows: { default: 'split-then-tabs', choices: ['split-then-tabs', 'tabs', 'split', 'floating'] },
  gap: { default: 0, min: 0, max: 24 },   // pixels between docked windows (Dockview's theme gap)
  floating: { default: true },            // windows may float over the others (shift-drag a tab)
  dragging: { default: true },            // tabs and windows may be dragged to another place
  singleTab: { default: false },          // a window alone in its group: its tab fills the bar
};

export const DEFAULTS = Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.default]));

// Settings from anywhere (a file, storage, a form), as settings: anything unknown or out of range takes its default.
export function cleanSettings(x) {
  const out = { ...DEFAULTS };
  if (!x || typeof x !== 'object' || Array.isArray(x)) return out;
  for (const [k, s] of Object.entries(SETTINGS)) {
    const v = x[k];
    if (s.choices) { if (s.choices.includes(v)) out[k] = v; }
    else if (typeof s.default === 'number') { const n = Number(v); if (v !== '' && v !== null && Number.isFinite(n)) out[k] = Math.min(s.max, Math.max(s.min, Math.round(n))); }
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

// 'light' or 'dark': the appearance, with 'system' resolved by the browser's preference.
export const resolveTheme = (s, systemDark) => (s.appearance === 'system' ? (systemDark ? 'dark' : 'light') : s.appearance);

// The Dockview options the settings set (besides the theme, which app.js builds with the gap).
export const dockOptions = s => ({
  disableFloatingGroups: !s.floating,
  disableDnd: !s.dragging,
  singleTabMode: s.singleTab ? 'fullwidth' : 'default',
});
