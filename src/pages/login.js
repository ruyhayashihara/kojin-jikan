import '../login-liquid-glass.css';
import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { isUsuarioAdmin } from '../licencas-service.js';
import { clearAllLocalUserData } from '../mock-data.js';
import {
  SKY_WALLPAPER,
  SHADOW_WALLPAPER,
  escapeHtml,
  getInitialTheme,
  applyTheme,
  attachGlassSheen,
  syncWallpaper,
  bindDialogAccessibility,
} from '../auth-utils.js';
import {
  AUTH_LOCALE_META,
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
const ICON_EYE = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const ICON_EYE_OFF = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.7 5.1A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a18.2 18.2 0 0 1-3.2 4.1M6.6 6.6C4 8.3 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6M2 2l20 20"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>`;
const ICON_BACK = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7M19 12H5"/></svg>`;
const ICON_ALERT = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>`;
const ICON_CHECK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>`;

function isValidEmail(val) {
  return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(val.trim());
}

function evalStrength(pwd) {
  if (!pwd) return { score: 0, level: 'empty' };
  let pts = 0;
  if (pwd.length >= 8) pts += 1;
  if (pwd.length >= 12) pts += 1;
  if (/[a-z]/.test(pwd) && /[A-Z]/.test(pwd)) pts += 1;
  if (/\d/.test(pwd)) pts += 1;
  if (/[^A-Za-z0-9]/.test(pwd)) pts += 1;
  if (pwd.length < 6 || pts <= 1) return { score: 1, level: 'weak' };
  if (pts === 2) return { score: 2, level: 'fair' };
  if (pts === 3 || pts === 4) return { score: 3, level: 'good' };
  return { score: 4, level: 'strong' };
}

const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  timeZone: 'Asia/Tokyo',
});

const dayFormatters = Object.fromEntries(
  Object.entries(AUTH_LOCALE_META).map(([loc, meta]) => [
    loc,
    new Intl.DateTimeFormat(meta.intl, {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      timeZone: 'Asia/Tokyo',
    }),
  ])
);

function formatJst(date, locale) {
  return {
    time: timeFormatter.format(date),
    day: (dayFormatters[locale] || dayFormatters.pt).format(date),
  };
}

export async function renderLogin(app) {
  const hash = window.location.hash;
  let state = {
    role: (hash.includes('role=gestor') || hash.includes('role=empresa')) ? 'gestor' : 'individual',
    mode: hash.includes('mode=register') ? 'register' : hash.includes('mode=forgot') ? 'forgot' : 'login',
    theme: getInitialTheme(),
    locale: getAuthLocale(),
    email: '',
    password: '',
    confirmPassword: '',
    fullName: '',
    companyName: '',
    acceptTerms: false,
    showPwd: false,
    showConfirm: false,
    errors: {},
    globalErrorKey: '',
    globalSuccess: null,
    recoverySentEmail: '',
    resending: false,
    submitting: false,
    legalKind: null,
  };

  let redirectTimer = null;
  let detachSheen = () => {};
  let detachLegalDialog = () => {};
  let lastLegalTrigger = null;

  applyTheme(state.theme);
  setAuthLocale(state.locale, 'login');

  function buildErrorHtml(id, msg) {
    return msg ? `<p id="${id}" class="lg-error-text" role="alert">${ICON_ALERT}<span>${escapeHtml(msg)}</span></p>` : '';
  }

  function resolveSuccessMessage(t) {
    if (!state.globalSuccess) return '';
    const { section, key } = state.globalSuccess;
    return t?.[section]?.[key] || '';
  }

  function render() {
    detachSheen();
    detachLegalDialog();
    detachSheen = () => {};
    detachLegalDialog = () => {};

    const t = getAuthStrings(state.locale);
    const brandLang = getBrandLang(state.locale);
    const roleCopy = t.roles[state.role];
    const isGestor = state.role === 'gestor';
    const ctaClass = isGestor ? 'liquid-cta-shadow' : 'liquid-cta-sky';
    const now = formatJst(new Date(), state.locale);
    const hasFieldErrors = Object.keys(state.errors).length > 0;
    const strength = state.mode === 'register' ? evalStrength(state.password) : null;
    const globalErrorMsg = state.globalErrorKey ? (t.authErrors[state.globalErrorKey] || t.authErrors.generic) : '';
    const globalSuccessMsg = resolveSuccessMessage(t);

    const errCompany = state.errors.companyName ? t.validation[state.errors.companyName] : '';
    const errName = state.errors.fullName ? t.validation[state.errors.fullName] : '';
    const errEmail = state.errors.email ? t.validation[state.errors.email] : '';
    const errPwd = state.errors.password ? t.validation[state.errors.password] : '';
    const errConfirm = state.errors.confirmPassword ? t.validation[state.errors.confirmPassword] : '';
    const errTerms = state.errors.terms ? t.validation[state.errors.terms] : '';

    app.innerHTML = `
      <div class="lg-root" data-role="${state.role}">
        <!-- Atmospheric Wallpapers (lazy-load inactive role) -->
        <div class="lg-backdrop" id="lg-backdrop" aria-hidden="true">
          <img ${!isGestor ? `src="${SKY_WALLPAPER}"` : ''} data-src="${SKY_WALLPAPER}" data-role-wp="individual" alt="" class="lg-wallpaper ${!isGestor ? 'is-active' : ''}" decoding="async" />
          <img ${isGestor ? `src="${SHADOW_WALLPAPER}"` : ''} data-src="${SHADOW_WALLPAPER}" data-role-wp="gestor" alt="" class="lg-wallpaper ${isGestor ? 'is-active' : ''}" decoding="async" />
          <div class="lg-veil"></div>
        </div>

        <!-- Floating Top Bar -->
        <header class="lg-header">
          <div class="liquid-glass-bar">
            <span class="lg-brand-inline">
              <img src="/logo.png" alt="" class="lg-brand-img-sm" width="26" height="26" />
              <span class="lg-brand-wordmark" lang="${brandLang}">${t.brand}</span>
            </span>

            <div class="lg-clock">
              <span id="lg-clock-day">${now.day}</span>
              <span aria-hidden="true" style="opacity:0.45;">·</span>
              <span id="lg-clock-time" class="lg-clock-time">${now.time} ${t.jstLabel}</span>
            </div>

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

        <!-- Center Liquid Glass Card -->
        <main class="lg-main">
          <section class="liquid-glass-card" id="lg-glass-card" aria-label="${t.brand}">
            <div class="lg-card-inner">
              ${state.mode !== 'forgot' ? `
                <div class="lg-logo-center">
                  <div class="lg-logo-frame">
                    <img src="/logo.png" alt="" class="lg-logo-lg" width="48" height="48" />
                  </div>
                  <p class="lg-kanji-line">
                    <span lang="${brandLang}">${t.brand}</span><span class="lg-kanji-dot" aria-hidden="true">·</span>${roleCopy.label}
                  </p>
                </div>

                <div role="group" aria-label="${t.roleAriaLabel}" class="liquid-track lg-role-track">
                  <button type="button" id="tab-login-individual" data-role="individual" aria-pressed="${!isGestor}" class="lg-role-tab ${!isGestor ? 'liquid-thumb is-active' : ''}">
                    ${ICON_USER}<span>${t.roles.individual.label}</span>
                  </button>
                  <button type="button" id="tab-login-gestor" data-role="gestor" aria-pressed="${isGestor}" class="lg-role-tab ${isGestor ? 'liquid-thumb is-active' : ''}">
                    ${ICON_BUILDING}<span>${t.roles.gestor.label}</span>
                  </button>
                </div>
              ` : ''}

              <div class="lg-animate" style="display:grid;gap:20px;">
                ${state.mode === 'forgot' ? `
                  <div class="lg-head-left">
                    <button type="button" id="lg-back-login" class="lg-back-btn">
                      ${ICON_BACK}<span>${t.actions.backLogin}</span>
                    </button>
                    <h1 class="lg-title">${state.recoverySentEmail ? t.forgot.sentTitle : t.forgot.title}</h1>
                    <p class="lg-subtitle">${state.recoverySentEmail ? t.forgot.sentDesc(state.recoverySentEmail) : t.forgot.subtitle}</p>
                  </div>
                ` : `
                  <div style="display:grid;gap:16px;">
                    <div class="lg-head-center">
                      <h1 class="lg-title" id="login-heading">${state.mode === 'login' ? roleCopy.loginTitle : roleCopy.registerTitle}</h1>
                      <p class="lg-subtitle">${state.mode === 'login' ? roleCopy.loginSubtitle : roleCopy.registerSubtitle}</p>
                    </div>
                    <div role="group" aria-label="${t.modeAriaLabel}" class="lg-mode-tabs">
                      <button type="button" data-mode="login" aria-pressed="${state.mode === 'login'}" class="lg-mode-tab ${state.mode === 'login' ? 'is-active' : ''}">${t.modeLogin}</button>
                      <button type="button" data-mode="register" aria-pressed="${state.mode === 'register'}" class="lg-mode-tab ${state.mode === 'register' ? 'is-active' : ''}">${t.modeRegister}</button>
                    </div>
                  </div>
                `}

                ${state.mode === 'forgot' && state.recoverySentEmail ? `
                  <div style="display:grid;gap:16px;">
                    ${globalErrorMsg ? `<div id="login-error" class="lg-alert lg-alert-error" role="alert">${ICON_ALERT}<span>${escapeHtml(globalErrorMsg)}</span></div>` : ''}
                    ${globalSuccessMsg ? `<div id="login-success" class="lg-alert lg-alert-success" role="status">${ICON_CHECK}<span>${escapeHtml(globalSuccessMsg)}</span></div>` : ''}
                    <div class="lg-alert lg-alert-success" role="status">
                      ${ICON_CHECK}<span>${t.forgot.sentHint}</span>
                    </div>
                    <div style="display:flex;gap:10px;flex-wrap:wrap;">
                      <button type="button" id="lg-back-login-2" class="lg-cta ${ctaClass}" style="flex:1;margin:0;min-width:140px;">${t.actions.backLogin}</button>
                      <button type="button" id="lg-resend" class="liquid-pill" ${state.resending ? 'disabled aria-busy="true"' : ''} style="min-height:44px;padding:0 18px;font-size:14px;font-weight:500;">${state.resending ? t.actions.resending : t.actions.resendRecovery}</button>
                    </div>
                  </div>
                ` : `
                  <form id="login-form" class="lg-form" novalidate>
                    ${hasFieldErrors ? `<div class="lg-alert lg-alert-error" role="alert">${ICON_ALERT}<span>${t.validation.banner}</span></div>` : ''}
                    ${globalErrorMsg ? `<div id="login-error" class="lg-alert lg-alert-error" role="alert">${ICON_ALERT}<span>${escapeHtml(globalErrorMsg)}</span></div>` : `<div id="login-error" style="display:none;"></div>`}
                    ${globalSuccessMsg ? `<div id="login-success" class="lg-alert lg-alert-success" role="status">${ICON_CHECK}<span>${escapeHtml(globalSuccessMsg)}</span></div>` : `<div id="login-success" style="display:none;"></div>`}

                    ${state.mode === 'register' && isGestor ? `
                      <div class="lg-field">
                        <label for="lg-company" class="lg-label">${t.fields.companyName}</label>
                        <input id="lg-company" type="text" class="liquid-input" placeholder="${t.fields.companyPlaceholder}" value="${escapeHtml(state.companyName)}" autocomplete="organization" aria-invalid="${Boolean(errCompany)}" ${errCompany ? 'aria-describedby="err-company"' : ''} />
                        ${buildErrorHtml('err-company', errCompany)}
                      </div>
                    ` : ''}

                    ${state.mode === 'register' ? `
                      <div class="lg-field">
                        <label for="lg-name" class="lg-label">${isGestor ? t.fields.fullNameComp : t.fields.fullNameInd}</label>
                        <input id="lg-name" type="text" class="liquid-input" placeholder="${t.fields.fullNamePlaceholder}" value="${escapeHtml(state.fullName)}" autocomplete="name" aria-invalid="${Boolean(errName)}" ${errName ? 'aria-describedby="err-name"' : ''} />
                        ${buildErrorHtml('err-name', errName)}
                      </div>
                    ` : ''}

                    <div class="lg-field">
                      <label for="login-email" class="lg-label">${t.fields.email}</label>
                      <input id="login-email" type="email" inputmode="email" class="liquid-input" placeholder="${isGestor ? t.fields.emailCompPlaceholder : t.fields.emailIndPlaceholder}" value="${escapeHtml(state.email)}" autocomplete="email" aria-invalid="${Boolean(errEmail)}" ${errEmail ? 'aria-describedby="err-email"' : ''} />
                      ${buildErrorHtml('err-email', errEmail)}
                    </div>

                    ${state.mode !== 'forgot' ? `
                      <div class="lg-field">
                        <div class="lg-label-row">
                          <label for="login-password" class="lg-label">${t.fields.password}</label>
                          ${state.mode === 'login' ? `<button type="button" id="btn-abrir-recuperar" class="lg-link">${t.fields.forgotPwd}</button>` : ''}
                        </div>
                        <div class="lg-input-wrap">
                          <input id="login-password" type="${state.showPwd ? 'text' : 'password'}" class="liquid-input is-pwd" placeholder="${t.fields.passwordPlaceholder}" value="${escapeHtml(state.password)}" autocomplete="${state.mode === 'login' ? 'current-password' : 'new-password'}" aria-invalid="${Boolean(errPwd)}" ${errPwd ? 'aria-describedby="err-password"' : ''} />
                          <button type="button" id="lg-toggle-pwd" class="lg-eye-btn" aria-label="${state.showPwd ? t.fields.hidePwd : t.fields.showPwd}" aria-pressed="${state.showPwd}">
                            ${state.showPwd ? ICON_EYE_OFF : ICON_EYE}
                          </button>
                        </div>
                        ${strength && state.password.length > 0 ? `
                          <div class="lg-strength" aria-live="polite" aria-atomic="true">
                            <div class="lg-strength-bars" aria-hidden="true">
                              ${[1, 2, 3, 4].map((n) => `<div class="lg-strength-bar ${strength.score >= n ? `s${strength.score}` : ''}"></div>`).join('')}
                            </div>
                            <div class="lg-strength-meta">
                              <span>${t.strength.title}</span>
                              <strong>${t.strength.levels[strength.level]}</strong>
                            </div>
                          </div>
                        ` : ''}
                        ${buildErrorHtml('err-password', errPwd)}
                      </div>
                    ` : ''}

                    ${state.mode === 'register' ? `
                      <div class="lg-field">
                        <label for="lg-confirm" class="lg-label">${t.fields.confirmPassword}</label>
                        <div class="lg-input-wrap">
                          <input id="lg-confirm" type="${state.showConfirm ? 'text' : 'password'}" class="liquid-input is-pwd" placeholder="${t.fields.confirmPlaceholder}" value="${escapeHtml(state.confirmPassword)}" autocomplete="new-password" aria-invalid="${Boolean(errConfirm)}" ${errConfirm ? 'aria-describedby="err-confirm"' : ''} />
                          <button type="button" id="lg-toggle-confirm" class="lg-eye-btn" aria-label="${state.showConfirm ? t.fields.hidePwd : t.fields.showPwd}" aria-pressed="${state.showConfirm}">
                            ${state.showConfirm ? ICON_EYE_OFF : ICON_EYE}
                          </button>
                        </div>
                        ${buildErrorHtml('err-confirm', errConfirm)}
                      </div>
                    ` : ''}

                    ${state.mode === 'register' ? `
                      <div class="lg-field">
                        <div class="lg-check-row">
                          <input type="checkbox" id="lg-terms" ${state.acceptTerms ? 'checked' : ''} aria-invalid="${Boolean(errTerms)}" ${errTerms ? 'aria-describedby="err-terms"' : ''} />
                          <span class="lg-check-text">
                            <label for="lg-terms">${t.fields.acceptPrefix}</label>
                            <button type="button" class="lg-inline-legal" data-legal="terms">${t.fields.termsLink}</button>
                            <label for="lg-terms">${t.fields.and}</label>
                            <button type="button" class="lg-inline-legal" data-legal="privacy">${t.fields.privacyLink}</button>
                          </span>
                        </div>
                        ${buildErrorHtml('err-terms', errTerms)}
                      </div>
                    ` : ''}

                    <button type="submit" id="login-btn" class="lg-cta ${ctaClass}" ${state.submitting ? 'disabled aria-busy="true"' : 'aria-busy="false"'}>
                      ${state.submitting ? `<span class="lg-spinner" aria-hidden="true"></span>` : ''}
                      <span>${state.submitting ? t.actions.submitting : state.mode === 'forgot' ? t.actions.sendRecovery : state.mode === 'login' ? roleCopy.loginCta : roleCopy.registerCta}</span>
                    </button>
                  </form>
                `}

                ${state.mode !== 'forgot' ? `
                  <p class="lg-switch-text">
                    ${state.mode === 'login' ? t.actions.noAccount : t.actions.hasAccount}
                    <button type="button" class="lg-switch-link" data-mode="${state.mode === 'login' ? 'register' : 'login'}">
                      ${state.mode === 'login' ? t.actions.goRegister : t.actions.goLogin}
                    </button>
                  </p>
                ` : ''}
              </div>
            </div>
          </section>

          <p class="lg-benefits">
            ${roleCopy.benefits.map((b, i) => `${i > 0 ? '<span aria-hidden="true" style="opacity:0.45;">·</span>' : ''}<span>${b}</span>`).join('')}
          </p>
        </main>

        <footer class="lg-footer">
          <span>${t.footer.copyright}</span>
          <span>${t.footer.routeHint}</span>
        </footer>

        ${state.legalKind ? `
          <div class="lg-modal-backdrop" id="lg-legal-modal" role="dialog" aria-modal="true" aria-labelledby="lg-legal-title">
            <div class="liquid-glass-card lg-modal-card">
              <div class="lg-modal-head">
                <h2 id="lg-legal-title" class="lg-modal-title">${state.legalKind === 'terms' ? t.legal.termsTitle : t.legal.privacyTitle}</h2>
              </div>
              <p class="lg-modal-body">${state.legalKind === 'terms' ? t.legal.termsBody : t.legal.privacyBody}</p>
              <div class="lg-modal-actions">
                <button type="button" id="lg-legal-close" class="lg-cta ${ctaClass}" style="width:auto;padding:0 22px;margin:0;">${t.legal.close}</button>
              </div>
            </div>
          </div>
        ` : ''}
      </div>
    `;

    bindEvents();
  }

  function updateHash() {
    try {
      const m = state.mode === 'login' ? '' : `&mode=${state.mode}`;
      window.history.replaceState(null, '', `#/login?role=${state.role}${m}`);
    } catch (e) { }
  }

  function closeLegalModal() {
    state.legalKind = null;
    render();
    lastLegalTrigger?.focus();
    lastLegalTrigger = null;
  }

  function bindPwdToggle(btnId, inputId, stateKey) {
    document.getElementById(btnId)?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const input = document.getElementById(inputId);
      if (!input) return;
      state[stateKey] = !state[stateKey];
      const showing = state[stateKey];
      const t = getAuthStrings(state.locale);
      input.type = showing ? 'text' : 'password';
      btn.innerHTML = showing ? ICON_EYE_OFF : ICON_EYE;
      btn.setAttribute('aria-pressed', String(showing));
      btn.setAttribute('aria-label', showing ? t.fields.hidePwd : t.fields.showPwd);
    });
  }

  function bindEvents() {
    detachSheen = attachGlassSheen(document.getElementById('lg-glass-card'));

    app.querySelectorAll('button[data-locale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextLocale = btn.getAttribute('data-locale');
        if (!nextLocale || nextLocale === state.locale) return;
        state.locale = setAuthLocale(nextLocale, 'login');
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
        state.errors = {};
        state.globalErrorKey = '';
        state.globalSuccess = null;
        updateHash();
        render();
        syncWallpaper(document.getElementById('lg-backdrop'), nextRole);
        app.querySelector(`button[data-role="${nextRole}"]`)?.focus();
      });
    });

    app.querySelectorAll('button[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mode = btn.getAttribute('data-mode');
        state.errors = {};
        state.globalErrorKey = '';
        state.globalSuccess = null;
        state.recoverySentEmail = '';
        updateHash();
        render();
      });
    });

    document.getElementById('btn-abrir-recuperar')?.addEventListener('click', () => {
      state.mode = 'forgot';
      state.errors = {};
      state.globalErrorKey = '';
      state.globalSuccess = null;
      state.recoverySentEmail = '';
      updateHash();
      render();
      document.getElementById('login-email')?.focus();
    });

    const goBack = () => {
      state.mode = 'login';
      state.errors = {};
      state.globalErrorKey = '';
      state.globalSuccess = null;
      state.recoverySentEmail = '';
      updateHash();
      render();
    };
    document.getElementById('lg-back-login')?.addEventListener('click', goBack);
    document.getElementById('lg-back-login-2')?.addEventListener('click', goBack);

    document.getElementById('lg-resend')?.addEventListener('click', async () => {
      if (!state.recoverySentEmail || state.resending) return;
      state.resending = true;
      state.globalErrorKey = '';
      state.globalSuccess = null;
      render();
      try {
        const redirectUrl = window.location.origin + window.location.pathname;
        const { error } = await supabase.auth.resetPasswordForEmail(state.recoverySentEmail, { redirectTo: redirectUrl });
        if (error) throw error;
        state.globalSuccess = { section: 'actions', key: 'resentSuccess' };
      } catch (err) {
        state.globalErrorKey = mapAuthErrorKey(err);
      } finally {
        state.resending = false;
        render();
      }
    });

    document.getElementById('lg-company')?.addEventListener('input', (e) => { state.companyName = e.target.value; });
    document.getElementById('lg-name')?.addEventListener('input', (e) => { state.fullName = e.target.value; });
    document.getElementById('login-email')?.addEventListener('input', (e) => { state.email = e.target.value; });
    document.getElementById('login-password')?.addEventListener('input', (e) => {
      state.password = e.target.value;
      if (state.mode === 'register') {
        const s = evalStrength(state.password);
        const t = getAuthStrings(state.locale);
        let box = app.querySelector('.lg-strength');
        if (state.password.length > 0) {
          const html = `
            <div class="lg-strength-bars" aria-hidden="true">
              ${[1, 2, 3, 4].map((n) => `<div class="lg-strength-bar ${s.score >= n ? `s${s.score}` : ''}"></div>`).join('')}
            </div>
            <div class="lg-strength-meta">
              <span>${t.strength.title}</span>
              <strong>${t.strength.levels[s.level]}</strong>
            </div>`;
          if (!box) {
            box = document.createElement('div');
            box.className = 'lg-strength';
            box.setAttribute('aria-live', 'polite');
            box.setAttribute('aria-atomic', 'true');
            e.target.closest('.lg-field')?.appendChild(box);
          }
          box.innerHTML = html;
        } else if (box) {
          box.remove();
        }
      }
    });
    document.getElementById('lg-confirm')?.addEventListener('input', (e) => { state.confirmPassword = e.target.value; });
    document.getElementById('lg-terms')?.addEventListener('change', (e) => { state.acceptTerms = e.target.checked; });

    bindPwdToggle('lg-toggle-pwd', 'login-password', 'showPwd');
    bindPwdToggle('lg-toggle-confirm', 'lg-confirm', 'showConfirm');

    app.querySelectorAll('[data-legal]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        lastLegalTrigger = btn;
        state.legalKind = btn.getAttribute('data-legal');
        render();
        document.getElementById('lg-legal-close')?.focus();
      });
    });

    const legalModal = document.getElementById('lg-legal-modal');
    if (legalModal) {
      detachLegalDialog = bindDialogAccessibility(legalModal, closeLegalModal);
      document.getElementById('lg-legal-close')?.addEventListener('click', closeLegalModal);
      legalModal.addEventListener('click', (e) => {
        if (e.target.id === 'lg-legal-modal') closeLegalModal();
      });
    }

    document.getElementById('login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nextErr = {};
      state.globalErrorKey = '';
      state.globalSuccess = null;

      if (state.mode === 'register') {
        if (state.role === 'gestor' && state.companyName.trim().length < 2) nextErr.companyName = 'companyReq';
        if (state.fullName.trim().length < 2) nextErr.fullName = 'nameReq';
      }
      if (!state.email.trim()) nextErr.email = 'emailReq';
      else if (!isValidEmail(state.email)) nextErr.email = 'emailInv';

      if (state.mode !== 'forgot') {
        if (!state.password) nextErr.password = 'pwdReq';
        else if (state.mode === 'register' && state.password.length < 6) nextErr.password = 'pwdMin';
      }
      if (state.mode === 'register') {
        if (!state.confirmPassword) nextErr.confirmPassword = 'confirmReq';
        else if (state.confirmPassword !== state.password) nextErr.confirmPassword = 'pwdMismatch';
        if (!state.acceptTerms) nextErr.terms = 'termsReq';
      }

      if (Object.keys(nextErr).length > 0) {
        state.errors = nextErr;
        render();
        const firstId = nextErr.companyName ? 'lg-company'
          : nextErr.fullName ? 'lg-name'
            : nextErr.email ? 'login-email'
              : nextErr.password ? 'login-password'
                : nextErr.confirmPassword ? 'lg-confirm'
                  : 'lg-terms';
        document.getElementById(firstId)?.focus();
        return;
      }

      state.errors = {};
      state.submitting = true;
      render();

      const email = state.email.trim();

      try {
        if (state.mode === 'forgot') {
          const redirectUrl = window.location.origin + window.location.pathname;
          const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: redirectUrl });
          if (error) throw error;
          state.recoverySentEmail = email;
          state.submitting = false;
          render();
          return;
        }

        if (state.mode === 'register') {
          try { await supabase.auth.signOut(); } catch (err) { }
          clearAllLocalUserData();

          const { data, error } = await supabase.auth.signUp({
            email,
            password: state.password,
            options: {
              emailRedirectTo: window.location.origin,
              data: {
                nome: state.fullName.trim(),
                tipo_perfil: state.role,
                nome_empresa: state.role === 'gestor' ? state.companyName.trim() : null,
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
                nome: state.fullName.trim(),
                tipo_perfil: state.role,
                nome_empresa: state.role === 'gestor' ? state.companyName.trim() : null,
              });
            } catch (err) {
              console.warn('Aviso ao registrar perfil inicial:', err);
            }
          }
          clearAllLocalUserData();
          sessionStorage.setItem('keiro_is_admin', data?.user ? (isUsuarioAdmin(data.user) ? 'true' : 'false') : 'false');
          sessionStorage.setItem('keiro_active_role', state.role);
          state.submitting = false;

          if (data?.session) {
            state.globalSuccess = { section: 'authErrors', key: 'signupRedirect' };
            render();
            redirectTimer = window.setTimeout(() => {
              redirectTimer = null;
              navigate(state.role === 'gestor' ? '/gestor-dashboard' : '/dashboard');
            }, 900);
          } else {
            state.globalSuccess = { section: 'authErrors', key: 'signupConfirm' };
            state.mode = 'login';
            updateHash();
            render();
          }
          return;
        }

        // Login real via Supabase (respeita tipo_perfil salvo sem sobrescrever silenciosamente)
        const { data, error } = await supabase.auth.signInWithPassword({ email, password: state.password });
        if (error) throw error;
        const user = data.user;
        if (!user) throw { authErrorKey: 'userFetchFailed' };

        let effectiveRole = state.role;
        try {
          const { data: perfil } = await supabase
            .from('perfil_usuario')
            .select('tipo_perfil')
            .eq('id', user.id)
            .maybeSingle();
          if (perfil?.tipo_perfil === 'gestor' || perfil?.tipo_perfil === 'individual') {
            effectiveRole = perfil.tipo_perfil;
          } else if (!perfil) {
            await supabase.from('perfil_usuario').upsert({
              id: user.id,
              tipo_perfil: effectiveRole,
              nome: user.user_metadata?.nome || '',
            });
          }
        } catch (err) {
          console.warn('Erro ao verificar tipo_perfil:', err);
        }

        clearAllLocalUserData();
        sessionStorage.setItem('keiro_is_admin', isUsuarioAdmin(user) ? 'true' : 'false');
        sessionStorage.setItem('keiro_active_role', effectiveRole);
        state.submitting = false;
        state.globalSuccess = { section: 'authErrors', key: 'loginRedirect' };
        render();

        redirectTimer = window.setTimeout(() => {
          redirectTimer = null;
          navigate(effectiveRole === 'gestor' ? '/gestor-dashboard' : '/dashboard');
        }, 400);
      } catch (err) {
        state.globalErrorKey = mapAuthErrorKey(err);
        state.submitting = false;
        render();
      }
    });
  }

  render();

  const clockMq = window.matchMedia?.('(min-width: 768px)');
  const clockTimer = window.setInterval(() => {
    const timeEl = document.getElementById('lg-clock-time');
    if (!timeEl) {
      window.clearInterval(clockTimer);
      return;
    }
    if (clockMq && !clockMq.matches) return;
    const dayEl = document.getElementById('lg-clock-day');
    const now = formatJst(new Date(), state.locale);
    timeEl.textContent = `${now.time} ${getAuthStrings(state.locale).jstLabel}`;
    if (dayEl) dayEl.textContent = now.day;
  }, 1000);

  return () => {
    window.clearInterval(clockTimer);
    if (redirectTimer !== null) {
      window.clearTimeout(redirectTimer);
      redirectTimer = null;
    }
    detachSheen();
    detachLegalDialog();
  };
}
