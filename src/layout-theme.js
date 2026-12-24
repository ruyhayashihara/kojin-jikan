// Layout version switcher: selectable icon styles applied via
// document.documentElement.dataset.layout (html[data-layout="v1|v2|v3|v4|v5"]).
// Visual treatment for each version lives in style.css under the
// "Layout Version Switcher (v1..v5)" block. Default is v2 (gradient tiles),
// which keeps the current look when the attribute is absent or invalid.

export const LAYOUT_VERSIONS = ['v1', 'v2', 'v3', 'v4', 'v5'];

const STORAGE_KEY = 'kojin_jikan_layout';
const DEFAULT_VERSION = 'v2';

export function getLayoutVersion() {
  const saved = localStorage.getItem(STORAGE_KEY);
  return LAYOUT_VERSIONS.includes(saved) ? saved : DEFAULT_VERSION;
}

function apply(version) {
  document.documentElement.dataset.layout = version;
}

export function setLayoutVersion(v) {
  if (!LAYOUT_VERSIONS.includes(v)) return getLayoutVersion();
  localStorage.setItem(STORAGE_KEY, v);
  apply(v);
  window.dispatchEvent(new CustomEvent('kojin:layoutchange', { detail: { version: v } }));
  return v;
}

// Ensure the attribute exists as soon as this module is imported
apply(getLayoutVersion());
