export const THEME_STORAGE_KEY = 'keiro_theme';
const LEGACY_THEME_KEY = 'kojin_jikan_theme';
export const LOCALE_STORAGE_KEY = 'kojin_jikan_locale';

export const SKY_WALLPAPER = '/images/ios_liquid_glass_sky.webp';
export const SHADOW_WALLPAPER = '/images/ios_liquid_glass_shadow.webp';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getInitialTheme() {
  try {
    const current = localStorage.getItem(THEME_STORAGE_KEY);
    if (current === 'dark' || current === 'light') return current;
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    if (legacy === 'dark' || legacy === 'light') {
      localStorage.setItem(THEME_STORAGE_KEY, legacy);
      localStorage.removeItem(LEGACY_THEME_KEY);
      return legacy;
    }
  } catch (e) { }
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function applyTheme(theme) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.classList.toggle('dark', normalized === 'dark');
  document.documentElement.dataset.theme = normalized;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, normalized);
    localStorage.removeItem(LEGACY_THEME_KEY);
  } catch (e) { }
}

/**
 * Attaches throttled, mouse-only glass specular sheen to a card element.
 * Returns a cleanup function to detach listeners.
 */
export function attachGlassSheen(card) {
  if (!card) return () => {};
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return () => {};

  let rect = null;
  let rafId = null;
  let lastX = 0;
  let lastY = 0;

  const updateRect = () => {
    rect = card.getBoundingClientRect();
  };

  const applyPos = () => {
    rafId = null;
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const mx = Math.max(0, Math.min(100, ((lastX - rect.left) / rect.width) * 100));
    const my = Math.max(0, Math.min(100, ((lastY - rect.top) / rect.height) * 100));
    card.style.setProperty('--mx', `${mx.toFixed(1)}%`);
    card.style.setProperty('--my', `${my.toFixed(1)}%`);
    card.style.setProperty('--sheen-opacity', '0.82');
  };

  const onEnter = (e) => {
    if (e.pointerType !== 'mouse') return;
    updateRect();
  };

  const onMove = (e) => {
    if (e.pointerType !== 'mouse') return;
    if (!rect) updateRect();
    lastX = e.clientX;
    lastY = e.clientY;
    if (rafId === null) {
      rafId = window.requestAnimationFrame(applyPos);
    }
  };

  const onLeave = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    rect = null;
    card.style.setProperty('--sheen-opacity', '0.45');
  };

  card.addEventListener('pointerenter', onEnter);
  card.addEventListener('pointermove', onMove);
  card.addEventListener('pointerleave', onLeave);
  window.addEventListener('resize', updateRect, { passive: true });

  return () => {
    if (rafId !== null) window.cancelAnimationFrame(rafId);
    card.removeEventListener('pointerenter', onEnter);
    card.removeEventListener('pointermove', onMove);
    card.removeEventListener('pointerleave', onLeave);
    window.removeEventListener('resize', updateRect);
  };
}

/**
 * Loads the active role wallpaper lazily while avoiding eager dual downloads.
 */
export function syncWallpaper(backdropEl, role) {
  if (!backdropEl) return;
  const targetRole = role === 'gestor' ? 'gestor' : 'individual';
  const imgs = backdropEl.querySelectorAll('.lg-wallpaper[data-role-wp]');
  imgs.forEach((img) => {
    const isActive = img.getAttribute('data-role-wp') === targetRole;
    if (isActive && !img.getAttribute('src')) {
      const lazySrc = img.getAttribute('data-src');
      if (lazySrc) img.setAttribute('src', lazySrc);
    }
    img.classList.toggle('is-active', isActive);
  });
}

/**
 * Traps Tab focus inside a container and handles Escape close.
 * Returns a cleanup function.
 */
export function bindDialogAccessibility(container, onClose) {
  const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = Array.from(container.querySelectorAll(focusableSelector))
      .filter((el) => el.offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  document.addEventListener('keydown', onKeyDown);
  return () => document.removeEventListener('keydown', onKeyDown);
}
