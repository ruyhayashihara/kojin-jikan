/**
 * Componente Modal Reutilizável de Ativação de Chave de Liberação
 * Permite que o usuário insira e valide sua chave anti-fraude em qualquer tela.
 */

import { ativarChaveUsuario } from './licencas-service.js';
import { supabase } from './supabaseClient.js';
import { bindDialogAccessibility } from './auth-utils.js';
import { getLocale, t } from './i18n.js';

export function openModalAtivacao({ onSucesso, motivo = 'manual' } = {}) {
  const existing = document.getElementById('modal-ativacao-chave');
  if (existing) existing.remove();

  const locale = getLocale();
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const isLimiteAtingido = motivo === 'limite_atingido';

  const modalHtml = `
    <div class="modal-overlay" id="modal-ativacao-chave" role="dialog" aria-modal="true" aria-labelledby="modal-ativacao-title" style="z-index: 10000; animation: fadeIn 0.2s ease;">
      <div class="modal card" style="max-width: 520px; width: 92%; max-height: 90dvh; overflow-y: auto; border: 1px solid var(--color-border); box-shadow: var(--shadow-xl); background: var(--color-surface); backdrop-filter: blur(26px) saturate(200%); -webkit-backdrop-filter: blur(26px) saturate(200%); padding: 1.5rem 1.6rem; border-radius: 24px;">

        <div class="modal-header" style="border-bottom: 1px solid var(--color-border-subtle); padding-bottom: 1rem; margin-bottom: 1.25rem; display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem;">
          <div style="display: flex; align-items: center; gap: 0.7rem; min-width: 0;">
            <div aria-hidden="true" style="width: 42px; height: 42px; border-radius: 14px; background: var(--color-primary-light); border: 1px solid var(--color-border); display: flex; align-items: center; justify-content: center; font-size: 1.25rem; flex-shrink: 0;">
              🔑
            </div>
            <div style="min-width: 0;">
              <h2 id="modal-ativacao-title" style="font-family: var(--font-display, 'Plus Jakarta Sans', 'Noto Sans JP', system-ui, sans-serif); font-size: 1.15rem; font-weight: 600; letter-spacing: -0.02em; color: var(--color-text); margin: 0;">
                ${isLimiteAtingido ? t('modalAtivacao.titleLimit', {}, locale) : t('modalAtivacao.titleManual', {}, locale)}
              </h2>
              <p style="font-size: 0.8rem; color: var(--color-text-muted); margin: 3px 0 0 0;">
                ${isLimiteAtingido ? t('modalAtivacao.subtitleLimit', {}, locale) : t('modalAtivacao.subtitleManual', {}, locale)}
              </p>
            </div>
          </div>
          <button type="button" class="btn-close-modal" id="btn-close-modal-ativacao" aria-label="${t('modalAtivacao.close', {}, locale)}" style="width: 44px; height: 44px; border-radius: 999px; background: var(--color-primary-50); border: 1px solid var(--color-border-subtle); font-size: 1rem; color: var(--color-text-secondary); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;">
            <span aria-hidden="true">✕</span>
          </button>
        </div>

        <div class="modal-body" style="margin-bottom: 1.25rem;">
          ${isLimiteAtingido ? `
            <div style="background: var(--color-error-bg); border: 1px solid var(--color-error-border); border-radius: 16px; padding: 0.9rem 1rem; margin-bottom: 1.1rem; display: flex; gap: 0.65rem; align-items: flex-start;">
              <span aria-hidden="true" style="font-size: 1.15rem;">⚠️</span>
              <div style="font-size: 0.82rem; color: var(--color-error); line-height: 1.45;">
                <strong>${t('modalAtivacao.limitBannerPrefix', {}, locale)}</strong> ${t('modalAtivacao.limitBannerBody', {}, locale)}
              </div>
            </div>
          ` : `
            <div style="background: var(--color-primary-50); border: 1px solid var(--color-primary-light); border-radius: 16px; padding: 0.9rem 1rem; margin-bottom: 1.1rem; display: flex; gap: 0.65rem; align-items: flex-start;">
              <span aria-hidden="true" style="font-size: 1.15rem;">🛡️</span>
              <div style="font-size: 0.82rem; color: var(--color-primary-text, var(--color-primary)); line-height: 1.45;">
                ${t('modalAtivacao.securityBanner', {}, locale)}
              </div>
            </div>
          `}

          <div id="modal-ativacao-alert" role="alert" aria-live="polite" style="display: none; padding: 0.75rem 0.95rem; border-radius: 14px; font-size: 0.82rem; margin-bottom: 1rem;"></div>

          <div class="form-group" style="margin-bottom: 1rem;">
            <label for="input-codigo-chave" style="display: block; font-size: 0.82rem; font-weight: 600; color: var(--color-text); margin-bottom: 0.45rem;">
              ${t('modalAtivacao.inputLabel', {}, locale)}
            </label>
            <div style="position: relative;">
              <input
                type="text"
                id="input-codigo-chave"
                placeholder="${t('modalAtivacao.inputPlaceholder', {}, locale)}"
                maxlength="30"
                autocomplete="off"
                spellcheck="false"
                aria-describedby="modal-ativacao-hint modal-ativacao-alert"
                class="admin-field-input"
                style="width: 100%; height: 46px; box-sizing: border-box; padding: 0 0.95rem; border-radius: 16px; border: 1px solid var(--color-border-subtle); background: var(--color-surface-solid); color: var(--color-text); font-family: var(--font-mono, 'IBM Plex Mono', ui-monospace, monospace); font-size: 16px; letter-spacing: 0.03em; font-weight: 700; text-transform: uppercase;"
              />
            </div>
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-top: 0.45rem;">
              <span id="modal-ativacao-hint" style="font-size: 0.75rem; color: var(--color-text-muted);">${t('modalAtivacao.formatHint', {}, locale)}</span>
              <button type="button" id="btn-colar-chave" style="background: none; border: none; font-size: 0.78rem; color: var(--color-primary-text, var(--color-primary)); cursor: pointer; text-decoration: underline; padding: 0.45rem 0.25rem; min-height: 44px; display: inline-flex; align-items: center; gap: 0.25rem; font-weight: 600;">
                <span aria-hidden="true">📋</span> ${t('modalAtivacao.pasteBtn', {}, locale)}
              </button>
            </div>
          </div>

          <div style="background: var(--color-primary-50); border: 1px solid var(--color-border-subtle); border-radius: 16px; padding: 0.85rem 1rem; font-size: 0.78rem; color: var(--color-text-secondary); display: flex; flex-direction: column; gap: 0.35rem; line-height: 1.45;">
            <div style="display: flex; align-items: center; gap: 0.4rem; color: var(--color-text); font-weight: 600;">
              <span aria-hidden="true">💡</span>
              <span>${t('modalAtivacao.helpTitle', {}, locale)}</span>
            </div>
            <div>
              ${t('modalAtivacao.helpBody', {}, locale)}
            </div>
          </div>
        </div>

        <div class="modal-footer" style="display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 0.6rem; border-top: 1px solid var(--color-border-subtle); padding-top: 1rem;">
          <button type="button" class="btn btn-outline" id="btn-cancelar-modal-ativacao" style="font-size: 0.85rem; min-height: 44px; border-radius: 999px; padding: 0.55rem 1.15rem;">
            ${t('modalAtivacao.cancelBtn', {}, locale)}
          </button>
          <button type="button" class="btn btn-primary" id="btn-confirmar-ativacao" style="font-size: 0.85rem; min-height: 44px; border-radius: 999px; padding: 0.55rem 1.25rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; font-weight: 600;">
            <span aria-hidden="true">🔓</span>
            <span>${t('modalAtivacao.activateBtn', {}, locale)}</span>
          </button>
        </div>

      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', modalHtml);

  const modal = document.getElementById('modal-ativacao-chave');
  const input = document.getElementById('input-codigo-chave');
  const btnConfirmar = document.getElementById('btn-confirmar-ativacao');
  const btnColar = document.getElementById('btn-colar-chave');
  const btnClose = document.getElementById('btn-close-modal-ativacao');
  const btnCancel = document.getElementById('btn-cancelar-modal-ativacao');
  const alertBox = document.getElementById('modal-ativacao-alert');

  let successTimer = null;
  let detachDialog = () => {};

  function showAlert(msg, type = 'error') {
    if (!alertBox) return;
    alertBox.textContent = msg;
    alertBox.style.background = type === 'success' ? 'var(--color-success-bg)' : 'var(--color-error-bg)';
    alertBox.style.border = `1px solid ${type === 'success' ? 'var(--color-success-border)' : 'var(--color-error-border)'}`;
    alertBox.style.color = type === 'success' ? 'var(--color-success)' : 'var(--color-error)';
    alertBox.style.display = 'block';
  }

  function fecharModal() {
    if (successTimer !== null) {
      window.clearTimeout(successTimer);
      successTimer = null;
    }
    detachDialog();
    modal?.remove();
    previousFocus?.focus();
  }

  if (modal) {
    detachDialog = bindDialogAccessibility(modal, fecharModal);
  }
  input?.focus();

  btnClose?.addEventListener('click', fecharModal);
  btnCancel?.addEventListener('click', fecharModal);
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) fecharModal();
  });

  btnColar?.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && input) {
        input.value = text.trim().toUpperCase();
        input.focus();
      }
    } catch (e) {
      showAlert(t('modalAtivacao.clipboardError', {}, locale));
    }
  });

  input?.addEventListener('input', () => {
    input.value = input.value.toUpperCase();
    input.removeAttribute('aria-invalid');
    if (alertBox) alertBox.style.display = 'none';
  });

  btnConfirmar?.addEventListener('click', async () => {
    const activeLocale = getLocale();
    const codigo = input?.value?.trim();
    if (!codigo) {
      input?.setAttribute('aria-invalid', 'true');
      showAlert(t('modalAtivacao.emptyError', {}, activeLocale));
      input?.focus();
      return;
    }

    btnConfirmar.disabled = true;
    btnConfirmar.setAttribute('aria-busy', 'true');
    btnConfirmar.innerHTML = `<span aria-hidden="true">⏳</span><span>${t('modalAtivacao.validatingBtn', {}, activeLocale)}</span>`;

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        throw new Error(t('modalAtivacao.sessionExpired', {}, activeLocale));
      }

      const res = await ativarChaveUsuario({ codigo, user });

      showAlert(res.mensagem || t('modalAtivacao.activatedSuccess', {}, activeLocale), 'success');
      btnConfirmar.setAttribute('aria-busy', 'false');
      btnConfirmar.innerHTML = `<span aria-hidden="true">✅</span><span>${t('modalAtivacao.accessUnlockedBtn', {}, activeLocale)}</span>`;

      successTimer = window.setTimeout(() => {
        successTimer = null;
        fecharModal();
        if (typeof onSucesso === 'function') {
          onSucesso(res);
        } else {
          window.location.reload();
        }
      }, 1000);
    } catch (err) {
      input?.setAttribute('aria-invalid', 'true');
      showAlert(err.message || t('modalAtivacao.validationError', {}, activeLocale));
      btnConfirmar.disabled = false;
      btnConfirmar.setAttribute('aria-busy', 'false');
      btnConfirmar.innerHTML = `<span aria-hidden="true">🔓</span><span>${t('modalAtivacao.retryBtn', {}, activeLocale)}</span>`;
    }
  });

  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      btnConfirmar?.click();
    }
  });
}
