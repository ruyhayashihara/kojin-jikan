import '../login-liquid-glass.css';
import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { clearAllLocalUserData } from '../mock-data.js';
import {
  SKY_WALLPAPER,
  SHADOW_WALLPAPER,
  escapeHtml,
  getInitialTheme,
  applyTheme,
  attachGlassSheen,
  syncWallpaper,
} from '../auth-utils.js';
import {
  getAuthLocale,
  setAuthLocale,
  getAuthStrings,
  getBrandLang,
  mapAuthErrorKey,
  renderAuthLangSwitcher,
} from '../locales/auth-i18n.js';

const ICON_USER = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
const ICON_BUILDING = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2M10 6h4M10 10h4M10 14h4M10 18h4"/></svg>`;
const ICON_SUN = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
const ICON_MOON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;

export async function renderCadastro(app) {
  const hash = window.location.hash;
  const initialRole = (hash.includes('role=gestor') || hash.includes('role=empresa')) ? 'gestor' : 'individual';

  let state = {
    role: initialRole,
    theme: getInitialTheme(),
    locale: getAuthLocale(),
    empresa: '',
    nome: '',
    email: '',
    password: '',
    confirm: '',
    invalidField: '',
    errorInfo: null,
    successKey: '',
    submitting: false,
  };

  let redirectTimer = null;
  let detachSheen = () => {};

  applyTheme(state.theme);
  setAuthLocale(state.locale, 'cadastro');

  function resolveErrorMessage(t) {
    if (!state.errorInfo) return '';
    if (state.errorInfo.source === 'validation') {
      return t.validation[state.errorInfo.key] || '';
    }
    if (state.errorInfo.source === 'auth') {
      if (state.errorInfo.key === 'generic') {
        return t.cadastro.genericError;
      }
      return t.authErrors[state.errorInfo.key] || t.cadastro.genericError;
    }
    return '';
  }

  function render() {
    detachSheen();
    detachSheen = () => {};

    const t = getAuthStrings(state.locale);
    const brandLang = getBrandLang(state.locale);
    const isGestor = state.role === 'gestor';
    const errorMsg = resolveErrorMessage(t);
    const successMsg = state.successKey ? (t.cadastro[state.successKey] || '') : '';

    app.innerHTML = `
      <div class="lg-root" id="lg-cadastro-root" data-role="${state.role}">
        <div class="lg-backdrop" id="lg-cadastro-backdrop" aria-hidden="true">
          <img ${!isGestor ? `src="${SKY_WALLPAPER}"` : ''} data-src="${SKY_WALLPAPER}" data-role-wp="individual" alt="" class="lg-wallpaper ${!isGestor ? 'is-active' : ''}" decoding="async" />
          <img ${isGestor ? `src="${SHADOW_WALLPAPER}"` : ''} data-src="${SHADOW_WALLPAPER}" data-role-wp="gestor" alt="" class="lg-wallpaper ${isGestor ? 'is-active' : ''}" decoding="async" />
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
          <section class="liquid-glass-card" id="lg-glass-card" aria-label="${escapeHtml(t.cadastro.cardAriaLabel)}">
            <div class="lg-card-inner lg-animate">
              <div class="lg-logo-center">
                <div class="lg-logo-frame">
                  <img src="/logo.png" alt="" class="lg-logo-lg" width="48" height="48" />
                </div>
                <p class="lg-kanji-line" lang="${brandLang}">${t.brand}</p>
                <p class="lg-subtitle" style="text-align: center;">${escapeHtml(t.cadastro.subtitle)}</p>
              </div>

              <form id="cadastro-form" class="lg-form" novalidate>
                <div class="liquid-track lg-role-track" role="group" aria-label="${escapeHtml(t.roleAriaLabel)}">
                  <button type="button" aria-pressed="${!isGestor}" class="lg-role-tab ${!isGestor ? 'liquid-thumb is-active' : ''}" data-role="individual" id="tab-cad-individual">
                    ${ICON_USER}
                    <span>${escapeHtml(t.cadastro.roleIndividual)}</span>
                  </button>
                  <button type="button" aria-pressed="${isGestor}" class="lg-role-tab ${isGestor ? 'liquid-thumb is-active' : ''}" data-role="gestor" id="tab-cad-gestor">
                    ${ICON_BUILDING}
                    <span>${escapeHtml(t.cadastro.roleGestor)}</span>
                  </button>
                </div>

                <div class="lg-head-center">
                  <h1 id="cadastro-heading" class="lg-title" style="font-size: 23px;">${escapeHtml(isGestor ? t.cadastro.headingGestor : t.cadastro.headingIndividual)}</h1>
                </div>

                <div id="cadastro-error" class="lg-alert lg-alert-error" role="alert" style="display:${errorMsg ? 'flex' : 'none'};">${escapeHtml(errorMsg)}</div>
                <div id="cadastro-success" class="lg-alert lg-alert-success" role="status" style="display:${successMsg ? 'flex' : 'none'};">${escapeHtml(successMsg)}</div>

                <div id="group-empresa" style="display: ${isGestor ? 'block' : 'none'};">
                  <div class="lg-field">
                    <label for="cadastro-empresa" class="lg-label">${escapeHtml(t.cadastro.companyLabel)}</label>
                    <input type="text" id="cadastro-empresa" class="liquid-input" placeholder="${escapeHtml(t.cadastro.companyPlaceholder)}" value="${escapeHtml(state.empresa)}" ${isGestor ? 'required' : ''} ${state.invalidField === 'empresa' ? 'aria-invalid="true"' : ''} autocomplete="organization" />
                  </div>
                </div>

                <div class="lg-field">
                  <label for="cadastro-nome" id="label-nome" class="lg-label">${escapeHtml(isGestor ? t.cadastro.nameLabelGestor : t.cadastro.nameLabelIndividual)}</label>
                  <input type="text" id="cadastro-nome" class="liquid-input" placeholder="${escapeHtml(t.cadastro.namePlaceholder)}" value="${escapeHtml(state.nome)}" required ${state.invalidField === 'nome' ? 'aria-invalid="true"' : ''} autocomplete="name" />
                </div>

                <div class="lg-field">
                  <label for="cadastro-email" class="lg-label">${escapeHtml(t.cadastro.emailLabel)}</label>
                  <input type="email" id="cadastro-email" class="liquid-input" placeholder="${escapeHtml(t.cadastro.emailPlaceholder)}" value="${escapeHtml(state.email)}" required ${state.invalidField === 'email' ? 'aria-invalid="true"' : ''} autocomplete="email" />
                </div>

                <div class="lg-field">
                  <label for="cadastro-password" class="lg-label">${escapeHtml(t.cadastro.pwdLabel)}</label>
                  <input type="password" id="cadastro-password" class="liquid-input" placeholder="${escapeHtml(t.cadastro.pwdPlaceholder)}" value="${escapeHtml(state.password)}" required minlength="6" ${state.invalidField === 'password' ? 'aria-invalid="true"' : ''} autocomplete="new-password" aria-describedby="cadastro-error" />
                </div>

                <div class="lg-field">
                  <label for="cadastro-confirm" class="lg-label">${escapeHtml(t.cadastro.confirmLabel)}</label>
                  <input type="password" id="cadastro-confirm" class="liquid-input" placeholder="${escapeHtml(t.cadastro.confirmPlaceholder)}" value="${escapeHtml(state.confirm)}" required minlength="6" ${state.invalidField === 'confirm' ? 'aria-invalid="true"' : ''} autocomplete="new-password" aria-describedby="cadastro-error" />
                </div>

                <button type="submit" class="lg-cta ${isGestor ? 'liquid-cta-shadow' : 'liquid-cta-sky'}" id="cadastro-btn" ${state.submitting ? 'disabled aria-busy="true"' : 'aria-busy="false"'}>
                  ${escapeHtml(state.submitting ? t.cadastro.btnCreating : (isGestor ? t.cadastro.btnGestor : t.cadastro.btnIndividual))}
                </button>

                <p class="lg-switch-text">
                  ${escapeHtml(t.cadastro.hasAccount)} <a href="#/login?role=${state.role}" id="link-login" class="lg-switch-link" style="text-decoration: none;">${escapeHtml(t.cadastro.loginAction)}</a>
                </p>
              </form>
            </div>
          </section>
        </main>

        <footer class="lg-footer">
          <span>${t.footer.copyright}</span>
          <span>${escapeHtml(t.cadastro.footerHint)}</span>
        </footer>
      </div>
    `;

    bindEvents();
  }

  function updateRoleHash(role) {
    try {
      window.history.replaceState(null, '', `#/cadastro?role=${role}`);
    } catch (e) { }
  }

  function bindEvents() {
    detachSheen = attachGlassSheen(document.getElementById('lg-glass-card'));

    app.querySelectorAll('button[data-locale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextLocale = btn.getAttribute('data-locale');
        if (!nextLocale || nextLocale === state.locale) return;
        state.locale = setAuthLocale(nextLocale, 'cadastro');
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

    app.querySelectorAll('button[data-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextRole = btn.getAttribute('data-role');
        if (!nextRole || nextRole === state.role) return;
        state.role = nextRole;
        state.invalidField = '';
        state.errorInfo = null;
        state.successKey = '';
        updateRoleHash(nextRole);
        render();
        syncWallpaper(document.getElementById('lg-cadastro-backdrop'), nextRole);
        app.querySelector(`button[data-role="${nextRole}"]`)?.focus();
      });
    });

    document.getElementById('cadastro-empresa')?.addEventListener('input', (e) => { state.empresa = e.target.value; });
    document.getElementById('cadastro-nome')?.addEventListener('input', (e) => { state.nome = e.target.value; });
    document.getElementById('cadastro-email')?.addEventListener('input', (e) => { state.email = e.target.value; });
    document.getElementById('cadastro-password')?.addEventListener('input', (e) => { state.password = e.target.value; });
    document.getElementById('cadastro-confirm')?.addEventListener('input', (e) => { state.confirm = e.target.value; });

    document.getElementById('cadastro-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nome = state.nome.trim();
      const empresa = state.empresa.trim();
      const email = state.email.trim();
      const password = state.password;
      const confirm = state.confirm;

      state.invalidField = '';
      state.errorInfo = null;
      state.successKey = '';

      if (state.role === 'gestor' && empresa.length < 2) {
        state.invalidField = 'empresa';
        state.errorInfo = { source: 'validation', key: 'companyReq' };
        render();
        document.getElementById('cadastro-empresa')?.focus();
        return;
      }

      if (nome.length < 2) {
        state.invalidField = 'nome';
        state.errorInfo = { source: 'validation', key: 'nameReq' };
        render();
        document.getElementById('cadastro-nome')?.focus();
        return;
      }

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        state.invalidField = 'email';
        state.errorInfo = { source: 'validation', key: 'emailInv' };
        render();
        document.getElementById('cadastro-email')?.focus();
        return;
      }

      if (password.length < 6) {
        state.invalidField = 'password';
        state.errorInfo = { source: 'validation', key: 'pwdMin' };
        render();
        document.getElementById('cadastro-password')?.focus();
        return;
      }

      if (password !== confirm) {
        state.invalidField = 'confirm';
        state.errorInfo = { source: 'validation', key: 'pwdMismatch' };
        render();
        document.getElementById('cadastro-confirm')?.focus();
        return;
      }

      state.submitting = true;
      render();

      // Desconecta qualquer sessão anterior existente para não misturar credenciais
      try {
        await supabase.auth.signOut();
      } catch (err) { }
      clearAllLocalUserData();

      try {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: window.location.origin,
            data: {
              nome,
              tipo_perfil: state.role,
              nome_empresa: state.role === 'gestor' ? empresa : null,
            },
          },
        });
        if (error) throw error;

        if (data?.user && data.user.identities && data.user.identities.length === 0) {
          throw { authErrorKey: 'alreadyRegistered' };
        }

        if (data?.user) {
          try {
            await supabase.from('perfil_usuario').upsert({
              id: data.user.id,
              nome,
              tipo_perfil: state.role,
              nome_empresa: state.role === 'gestor' ? empresa : null,
            });
          } catch (err) {
            console.warn('Aviso ao registrar perfil inicial:', err);
          }
        }

        clearAllLocalUserData();
        sessionStorage.setItem('keiro_is_admin', 'false');
        sessionStorage.setItem('keiro_active_role', state.role);
        state.submitting = false;

        if (data?.session) {
          state.successKey = state.role === 'gestor' ? 'successSessionGestor' : 'successSessionIndividual';
          render();
          redirectTimer = window.setTimeout(() => {
            redirectTimer = null;
            navigate(state.role === 'gestor' ? '/gestor-dashboard' : '/dashboard');
          }, 1200);
        } else {
          state.successKey = state.role === 'gestor' ? 'successConfirmGestor' : 'successConfirmIndividual';
          state.empresa = '';
          state.nome = '';
          state.email = '';
          state.password = '';
          state.confirm = '';
          render();
          redirectTimer = window.setTimeout(() => {
            redirectTimer = null;
            navigate(state.role === 'gestor' ? '/login?role=gestor' : '/login?role=individual');
          }, 1500);
        }
      } catch (err) {
        state.submitting = false;
        state.errorInfo = { source: 'auth', key: mapAuthErrorKey(err) };
        render();
      }
    });
  }

  updateRoleHash(initialRole);
  render();

  return () => {
    detachSheen();
    if (redirectTimer !== null) {
      window.clearTimeout(redirectTimer);
      redirectTimer = null;
    }
  };
}
