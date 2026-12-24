import '../login-liquid-glass.css';
import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import {
  SKY_WALLPAPER,
  escapeHtml,
  getInitialTheme,
  applyTheme,
  attachGlassSheen,
} from '../auth-utils.js';
import {
  getAuthLocale,
  setAuthLocale,
  getAuthStrings,
  getBrandLang,
  mapAuthErrorKey,
  renderAuthLangSwitcher,
} from '../locales/auth-i18n.js';

const ICON_SUN = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
const ICON_MOON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;
const ICON_ALERT = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/></svg>`;
const ICON_KEY = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/></svg>`;

export async function renderRedefinirSenha(app) {
  let state = {
    view: 'form', // 'error' | 'noSession' | 'form'
    urlErrorKey: 'generic',
    theme: getInitialTheme(),
    locale: getAuthLocale(),
    novaSenha: '',
    confirmarSenha: '',
    invalidField: '',
    errorInfo: null,
    success: false,
    submitting: false,
  };

  let redirectTimer = null;
  let detachSheen = () => {};

  applyTheme(state.theme);
  setAuthLocale(state.locale, 'reset');

  // 1. Verifica se há parâmetros de erro na URL retornados pelo Supabase (ex: link expirado)
  const hashPart = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
  const urlParams = new URLSearchParams(hashPart || window.location.search);
  const errorDescription = urlParams.get('error_description') || '';

  if (errorDescription) {
    state.view = 'error';
    state.urlErrorKey = mapAuthErrorKey({ message: errorDescription });
  } else {
    // 2. Verifica se o usuário possui sessão ativa ou token autenticado
    let { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        session = { user };
      }
    }
    state.view = session ? 'form' : 'noSession';
  }

  function resolveFormError(t) {
    if (!state.errorInfo) return '';
    if (state.errorInfo.source === 'validation') {
      return t.validation[state.errorInfo.key] || '';
    }
    if (state.errorInfo.source === 'auth') {
      if (state.errorInfo.key === 'generic') {
        return t.reset.updateErrorFallback;
      }
      return t.authErrors[state.errorInfo.key] || t.reset.updateErrorFallback;
    }
    return '';
  }

  function buildInnerHtml(t) {
    if (state.view === 'error') {
      const urlErrMsg = state.urlErrorKey !== 'generic'
        ? (t.authErrors[state.urlErrorKey] || t.reset.expiredFallbackDesc)
        : t.reset.expiredFallbackDesc;
      return `
        <div class="lg-head-center" style="gap: 12px;">
          <div class="lg-logo-frame" style="margin: 0 auto; padding: 14px; color: var(--color-warning, #92400E);">
            ${ICON_ALERT}
          </div>
          <h1 class="lg-title" style="font-size: 22px;">${escapeHtml(t.reset.expiredTitle)}</h1>
          <p class="lg-subtitle" id="redefinir-error-desc">${escapeHtml(urlErrMsg)}</p>
          <a href="#/login" class="lg-cta liquid-cta-sky" style="text-decoration: none; margin-top: 8px;">
            ${escapeHtml(t.reset.backToLoginRequest)}
          </a>
        </div>
      `;
    }

    if (state.view === 'noSession') {
      return `
        <div class="lg-head-center" style="gap: 12px;">
          <div class="lg-logo-frame" style="margin: 0 auto; padding: 14px; color: var(--color-primary-text, #005BB5);">
            ${ICON_KEY}
          </div>
          <h1 class="lg-title" style="font-size: 22px;">${escapeHtml(t.reset.noSessionTitle)}</h1>
          <p class="lg-subtitle">${escapeHtml(t.reset.noSessionDesc)}</p>
          <a href="#/login" class="lg-cta liquid-cta-sky" style="text-decoration: none; margin-top: 8px;">
            ${escapeHtml(t.reset.backToLoginLink)}
          </a>
        </div>
      `;
    }

    const formErrMsg = resolveFormError(t);
    const successMsg = state.success ? t.reset.success : '';

    return `
      <form id="redefinir-form" class="lg-form" novalidate>
        <div class="lg-head-center">
          <h1 class="lg-title" style="font-size: 22px;">${escapeHtml(t.reset.formTitle)}</h1>
          <p class="lg-subtitle">${escapeHtml(t.reset.formSubtitle)}</p>
        </div>

        <div id="redefinir-error" class="lg-alert lg-alert-error" role="alert" style="display: ${formErrMsg ? 'flex' : 'none'};">${escapeHtml(formErrMsg)}</div>
        <div id="redefinir-success" class="lg-alert lg-alert-success" role="status" style="display: ${successMsg ? 'flex' : 'none'};">${escapeHtml(successMsg)}</div>

        <div class="lg-field">
          <label for="nova-senha" class="lg-label">${escapeHtml(t.reset.newPasswordLabel)}</label>
          <input type="password" id="nova-senha" class="liquid-input" placeholder="${escapeHtml(t.reset.newPasswordPlaceholder)}" value="${escapeHtml(state.novaSenha)}" required minlength="6" ${state.invalidField === 'nova' ? 'aria-invalid="true"' : ''} autocomplete="new-password" aria-describedby="redefinir-error" />
        </div>

        <div class="lg-field">
          <label for="confirmar-nova-senha" class="lg-label">${escapeHtml(t.reset.confirmPasswordLabel)}</label>
          <input type="password" id="confirmar-nova-senha" class="liquid-input" placeholder="${escapeHtml(t.reset.confirmPasswordPlaceholder)}" value="${escapeHtml(state.confirmarSenha)}" required minlength="6" ${state.invalidField === 'confirm' ? 'aria-invalid="true"' : ''} autocomplete="new-password" aria-describedby="redefinir-error" />
        </div>

        <button type="submit" class="lg-cta liquid-cta-sky" id="btn-salvar-nova-senha" ${state.submitting ? 'disabled aria-busy="true"' : 'aria-busy="false"'}>
          ${escapeHtml(state.submitting ? t.reset.savingBtn : t.reset.saveBtn)}
        </button>

        <p class="lg-switch-text">
          <a href="#/login" class="lg-switch-link" style="text-decoration: none;">${escapeHtml(t.reset.cancelLink)}</a>
        </p>
      </form>
    `;
  }

  function render() {
    detachSheen();
    detachSheen = () => {};

    const t = getAuthStrings(state.locale);
    const brandLang = getBrandLang(state.locale);
    const subtitle = state.view === 'form' ? t.reset.createSubtitle : t.reset.recoverySubtitle;

    app.innerHTML = `
      <div class="lg-root" data-role="individual">
        <div class="lg-backdrop" aria-hidden="true">
          <img src="${SKY_WALLPAPER}" alt="" class="lg-wallpaper is-active" decoding="async" />
          <div class="lg-veil"></div>
        </div>

        <header class="lg-header">
          <div class="liquid-glass-bar">
            <span class="lg-brand-inline">
              <img src="/logo.png" alt="" class="lg-brand-img-sm" width="26" height="26" />
              <span class="lg-brand-wordmark" lang="${brandLang}">${t.brand}</span>
            </span>
            <div class="lg-header-controls">
              ${renderAuthLangSwitcher(state.locale)}
              <button
                type="button"
                id="lg-theme-toggle"
                class="liquid-pill lg-theme-btn"
                aria-label="${state.theme === 'dark' ? t.switchToLight : t.switchToDark}"
                title="${state.theme === 'dark' ? t.switchToLight : t.switchToDark}"
              >
                ${state.theme === 'dark' ? ICON_SUN : ICON_MOON}
              </button>
            </div>
          </div>
        </header>

        <main class="lg-main">
          <section class="liquid-glass-card" id="lg-glass-card" aria-label="${escapeHtml(t.reset.cardAriaLabel)}">
            <div class="lg-card-inner lg-animate">
              <div class="lg-logo-center">
                <div class="lg-logo-frame">
                  <img src="/logo.png" alt="" class="lg-logo-lg" width="48" height="48" />
                </div>
                <p class="lg-kanji-line" lang="${brandLang}">${t.brand}</p>
                <p class="lg-subtitle" style="text-align: center;">${escapeHtml(subtitle)}</p>
              </div>
              ${buildInnerHtml(t)}
            </div>
          </section>
        </main>

        <footer class="lg-footer">
          <span>${t.footer.copyright}</span>
          <span>${escapeHtml(t.reset.footerHint)}</span>
        </footer>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    detachSheen = attachGlassSheen(document.getElementById('lg-glass-card'));

    app.querySelectorAll('button[data-locale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextLocale = btn.getAttribute('data-locale');
        if (!nextLocale || nextLocale === state.locale) return;
        state.locale = setAuthLocale(nextLocale, 'reset');
        render();
        app.querySelector(`button[data-locale="${state.locale}"]`)?.focus();
      });
    });

    document.getElementById('lg-theme-toggle')?.addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      applyTheme(state.theme);
      render();
      document.getElementById('lg-theme-toggle')?.focus();
    });

    document.getElementById('nova-senha')?.addEventListener('input', (e) => { state.novaSenha = e.target.value; });
    document.getElementById('confirmar-nova-senha')?.addEventListener('input', (e) => { state.confirmarSenha = e.target.value; });

    document.getElementById('redefinir-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      state.invalidField = '';
      state.errorInfo = null;
      state.success = false;

      if (state.novaSenha.length < 6) {
        state.invalidField = 'nova';
        state.errorInfo = { source: 'validation', key: 'pwdMin' };
        render();
        document.getElementById('nova-senha')?.focus();
        return;
      }

      if (state.novaSenha !== state.confirmarSenha) {
        state.invalidField = 'confirm';
        state.errorInfo = { source: 'validation', key: 'pwdMismatch' };
        render();
        document.getElementById('confirmar-nova-senha')?.focus();
        return;
      }

      state.submitting = true;
      render();

      try {
        const { error } = await supabase.auth.updateUser({
          password: state.novaSenha,
        });
        if (error) throw error;

        state.submitting = false;
        state.success = true;
        render();

        // Desconecta a sessão de recuperação para exigir login limpo com a nova senha
        redirectTimer = window.setTimeout(async () => {
          redirectTimer = null;
          await supabase.auth.signOut();
          navigate('/login');
        }, 1800);
      } catch (err) {
        state.submitting = false;
        state.errorInfo = { source: 'auth', key: mapAuthErrorKey(err) };
        render();
      }
    });
  }

  render();

  return () => {
    detachSheen();
    if (redirectTimer !== null) {
      window.clearTimeout(redirectTimer);
      redirectTimer = null;
    }
  };
}
