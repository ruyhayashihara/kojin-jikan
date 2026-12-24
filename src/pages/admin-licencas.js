/**
 * Painel Administrativo de Gestão de Chaves e Licenças Anti-Fraude
 * Permite ao administrador gerar novas chaves únicas, auditar ativações e revogar acessos.
 */

import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { getLocale, getIntlLocale, renderLangSwitcher } from '../i18n.js';
import { gt, formatAdminPlanName } from '../locales/gestor-i18n.js';
import {
  listarTodasChaves,
  criarNovaChave,
  revogarChave,
  reativarChave,
  excluirChave,
  isUsuarioAdmin,
  EMAILS_ADMINISTRADORES,
  SQL_SCHEMA_SUPABASE
} from '../licencas-service.js';

export async function renderAdminLicencas(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    navigate('/login');
    return;
  }

  const locale = getLocale();
  const intlLocale = getIntlLocale(locale);

  // TRAVA DE SEGURANÇA: Apenas administradores autorizados podem acessar este painel
  if (!isUsuarioAdmin(user)) {
    const isGestor = sessionStorage.getItem('keiro_active_role') === 'gestor';
    app.innerHTML = `
      ${renderSidebar(isGestor ? 'gestor-dashboard' : 'dashboard')}
      <div class="app-content-wrapper">
        <main class="main-content">
          <div class="page-container">
            <div class="card" style="text-align: center; padding: 3rem 1.5rem; max-width: 520px; margin: 3rem auto; border: 1px solid var(--color-error-border, var(--color-error)); background: var(--color-error-bg); box-shadow: var(--shadow-md); border-radius: var(--radius-xl, 22px); backdrop-filter: blur(22px) saturate(180%); -webkit-backdrop-filter: blur(22px) saturate(180%);">
              <div style="font-size: 3.5rem; margin-bottom: 1rem;">⛔</div>
              <h2 style="color: var(--color-error); font-size: 1.4rem; font-weight: 700; margin-bottom: 0.5rem;">${escapeHtml(gt('adminLicencas.unauthTitle', {}, locale))}</h2>
              <p style="color: var(--color-text-secondary); font-size: 0.9rem; line-height: 1.5; margin-bottom: 1.5rem;">
                ${gt('adminLicencas.unauthBody', { email: escapeHtml(user.email || gt('adminLicencas.defaultUser', {}, locale)) }, locale)}
              </p>
              <a href="${isGestor ? '#/gestor-dashboard' : '#/dashboard'}" class="btn btn-primary" style="padding: 0.6rem 1.5rem;">
                ${escapeHtml(gt('adminLicencas.backToDashboard', {}, locale))}
              </a>
            </div>
          </div>
        </main>
      </div>
    `;
    bindSidebarEvents(() => renderAdminLicencas(app));
    return;
  }

  // Carrega todas as chaves
  let todasChaves = await listarTodasChaves();

  // Função para renderizar estatísticas
  function calcularMetricas(chaves) {
    const total = chaves.length;
    const disponiveis = chaves.filter(c => c.status === 'disponivel').length;
    const utilizadas = chaves.filter(c => c.status === 'utilizada').length;
    const revogadas = chaves.filter(c => c.status === 'revogada').length;
    return { total, disponiveis, utilizadas, revogadas };
  }

  app.innerHTML = `
    ${renderSidebar('admin-licencas')}
    <div class="app-content-wrapper">
      <main class="main-content">
        <div class="page-container page-wide">

          <!-- Header da Página -->
          <div class="page-header" style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 1rem; margin-bottom: 1.5rem;">
            <div>
              <div style="display: flex; align-items: center; gap: 0.6rem; margin-bottom: 0.35rem; flex-wrap: wrap;">
                <h1 style="margin: 0; font-size: 1.6rem; display: flex; align-items: center; gap: 0.5rem; color: var(--color-text);">
                  <span>🔑</span>
                  <span>${escapeHtml(gt('adminLicencas.pageTitle', {}, locale))}</span>
                </h1>
                <span style="background: var(--color-primary); color: #ffffff; border: none; font-size: 0.72rem; padding: 3px 10px; border-radius: 999px; font-weight: 700; letter-spacing: 0.05em; box-shadow: 0 2px 8px -2px rgba(0, 113, 227, 0.35);">
                  ${escapeHtml(gt('adminLicencas.adminBadge', {}, locale))}
                </span>
              </div>
              <p style="margin: 0; color: var(--color-text-secondary); font-size: 0.9rem;">
                ${escapeHtml(gt('adminLicencas.pageSubtitle', {}, locale))}
              </p>
              <div style="margin-top: 0.4rem; font-size: 0.78rem; color: var(--color-text-secondary); display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
                <span>👤 ${escapeHtml(gt('adminLicencas.activeAdminLabel', {}, locale))}</span>
                <strong style="color: var(--color-primary); font-weight: 700;">${escapeHtml(user.email || 'Admin Master')}</strong>
                <span style="color: var(--color-border);">•</span>
                <span style="color: var(--color-success); font-weight: 600;">${escapeHtml(gt('adminLicencas.authorizedStatus', {}, locale))}</span>
              </div>
            </div>
            <div class="dashboard-header-actions" style="display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap;">
              ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
              <a href="#/gestor-dashboard" class="btn btn-outline" style="font-size: 0.85rem; display: inline-flex; align-items: center; gap: 0.4rem;">
                <span>🏢 ${escapeHtml(gt('adminLicencas.backToGestorBtn', {}, locale))}</span>
              </a>
            </div>
          </div>

          <!-- Cards de Métricas Rápidas -->
          <div id="admin-kpi-cards" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 1rem; margin-bottom: 1.75rem;">
            <!-- Renderizado dinamicamente -->
          </div>

          <!-- Grid: Formulário Gerador + Última Chave Gerada -->
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 1.25rem; margin-bottom: 2rem;">

            <!-- Card Gerador de Chaves -->
            <div class="card">
              <div class="admin-card-header">
                <span style="font-size: 1.25rem;">✨</span>
                <div>
                  <h2 class="admin-card-title">${escapeHtml(gt('adminLicencas.genCardTitle', {}, locale))}</h2>
                  <span class="admin-card-subtitle">${escapeHtml(gt('adminLicencas.genCardSubtitle', {}, locale))}</span>
                </div>
              </div>

              <form id="form-gerar-chave">
                <div class="form-group" style="margin-bottom: 1rem;">
                  <label for="admin-tipo-plano" class="admin-field-label">
                    ${escapeHtml(gt('adminLicencas.fieldPlanType', {}, locale))}
                  </label>
                  <select id="admin-tipo-plano" class="admin-field-select">
                    <option value="gestor_ilimitado">👑 ${escapeHtml(gt('adminLicencas.planGestorUnlimited', {}, locale))}</option>
                    <option value="individual_pro">👤 ${escapeHtml(gt('adminLicencas.planIndividualPro', {}, locale))}</option>
                    <option value="gestor_cota">💼 ${escapeHtml(gt('adminLicencas.planGestorQuota', {}, locale))}</option>
                  </select>
                </div>

                <div class="form-group" id="group-cota-custom" style="display: none; margin-bottom: 1rem;">
                  <label for="admin-limite-custom" class="admin-field-label">
                    ${escapeHtml(gt('adminLicencas.fieldMaxQuota', {}, locale))}
                  </label>
                  <input type="number" id="admin-limite-custom" min="1" max="5000" placeholder="${escapeHtml(gt('adminLicencas.fieldMaxQuotaPh', {}, locale))}" class="admin-field-input" />
                </div>

                <div class="form-group" style="margin-bottom: 1.25rem;">
                  <label for="admin-cliente-nota" class="admin-field-label">
                    ${escapeHtml(gt('adminLicencas.fieldClientNote', {}, locale))}
                  </label>
                  <input type="text" id="admin-cliente-nota" placeholder="${escapeHtml(gt('adminLicencas.fieldClientNotePh', {}, locale))}" class="admin-field-input" />
                  <span class="admin-field-help">
                    ${escapeHtml(gt('adminLicencas.fieldClientNoteHelp', {}, locale))}
                  </span>
                </div>

                <button type="submit" class="btn btn-primary" id="btn-submit-gerar" style="width: 100%; display: flex; align-items: center; justify-content: center; gap: 0.5rem; padding: 0.75rem; font-weight: 700; font-size: 0.92rem;">
                  <span>${escapeHtml(gt('adminLicencas.submitGenBtn', {}, locale))}</span>
                </button>
              </form>
            </div>

            <!-- Card: Visualizador da Chave Recém Gerada -->
            <div class="card admin-result-box" id="card-resultado-chave">
              <div>
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 1rem; border-bottom: 1px solid var(--color-border); padding-bottom: 0.75rem;">
                  <span class="admin-result-title">
                    ${escapeHtml(gt('adminLicencas.resultTitle', {}, locale))}
                  </span>
                  <span class="badge" id="res-badge-status" style="background: var(--color-success-bg); color: var(--color-success); border: 1px solid var(--color-success-border, rgba(21, 128, 61, 0.3)); font-size: 0.72rem; font-weight: 600; padding: 3px 10px; border-radius: 999px;">
                    ${escapeHtml(gt('adminLicencas.statusReady', {}, locale))}
                  </span>
                </div>

                <div class="admin-code-token-box">
                  <div class="admin-code-token-label">${escapeHtml(gt('adminLicencas.activationCodeLabel', {}, locale))}</div>
                  <div id="res-codigo-chave" class="admin-code-token-value">
                    —
                  </div>
                </div>

                <div style="font-size: 0.85rem; color: var(--color-text); display: flex; flex-direction: column; gap: 0.4rem; margin-bottom: 1.25rem;">
                  <div class="admin-detail-row"><strong>${escapeHtml(gt('adminLicencas.planLabel', {}, locale))}</strong> <span id="res-tipo-plano" style="font-weight: 600;">${escapeHtml(gt('adminLicencas.selectAndGenerate', {}, locale))}</span></div>
                  <div class="admin-detail-row"><strong>${escapeHtml(gt('adminLicencas.recipientLabel', {}, locale))}</strong> <span id="res-cliente-nota" style="font-weight: 600;">—</span></div>
                  <div style="font-size: 0.75rem; color: var(--color-text-muted); line-height: 1.4; margin-top: 0.25rem;">
                    🛡️ <em>${escapeHtml(gt('adminLicencas.singleUseNotice', {}, locale))}</em>
                  </div>
                </div>
              </div>

              <div style="display: flex; flex-direction: column; gap: 0.6rem;">
                <button type="button" class="btn btn-outline" id="btn-copiar-chave-gerada" style="width: 100%; display: flex; align-items: center; justify-content: center; gap: 0.4rem; font-size: 0.85rem; border-color: var(--color-primary); color: var(--color-primary); font-weight: 600;" disabled>
                  <span>${escapeHtml(gt('adminLicencas.copyCodeBtn', {}, locale))}</span>
                </button>
                <button type="button" class="btn btn-primary" id="btn-copiar-msg-whatsapp" style="width: 100%; display: flex; align-items: center; justify-content: center; gap: 0.4rem; font-size: 0.85rem; background: #047857; border-color: #065f46; color: #ffffff; font-weight: 600; box-shadow: 0 6px 16px -6px rgba(4, 120, 87, 0.45);" disabled>
                  <span>${escapeHtml(gt('adminLicencas.copyWhatsappBtn', {}, locale))}</span>
                </button>
              </div>
            </div>

          </div>

          <!-- Auditoria e Tabela de Chaves Cadastradas -->
          <div class="card" style="margin-bottom: 2rem;">
            <div class="admin-card-header" style="justify-content: space-between; flex-wrap: wrap;">
              <div>
                <h2 class="admin-card-title" style="display: flex; align-items: center; gap: 0.5rem;">
                  <span>📋</span>
                  <span>${escapeHtml(gt('adminLicencas.auditTitle', {}, locale))}</span>
                </h2>
                <p class="admin-card-subtitle" style="margin: 3px 0 0 0;">
                  ${escapeHtml(gt('adminLicencas.auditSubtitle', {}, locale))}
                </p>
              </div>

              <!-- Filtros de Status -->
              <div style="display: flex; gap: 0.4rem; flex-wrap: wrap;" id="filter-status-buttons">
                <button type="button" class="btn btn-filter-status active-filter" data-status="todos">
                  ${escapeHtml(gt('adminLicencas.filterAll', {}, locale))} (<span id="count-todos">0</span>)
                </button>
                <button type="button" class="btn btn-filter-status" data-status="disponivel">
                  🟢 ${escapeHtml(gt('adminLicencas.filterAvailable', {}, locale))} (<span id="count-disponiveis">0</span>)
                </button>
                <button type="button" class="btn btn-filter-status" data-status="utilizada">
                  🔵 ${escapeHtml(gt('adminLicencas.filterUsed', {}, locale))} (<span id="count-utilizadas">0</span>)
                </button>
                <button type="button" class="btn btn-filter-status" data-status="revogada">
                  🔴 ${escapeHtml(gt('adminLicencas.filterRevoked', {}, locale))} (<span id="count-revogadas">0</span>)
                </button>
              </div>
            </div>

            <!-- Barra de Busca -->
            <div style="margin-bottom: 1rem;">
              <input type="text" id="input-busca-chave" placeholder="🔍 ${escapeHtml(gt('adminLicencas.searchPlaceholder', {}, locale))}" class="admin-field-input" />
            </div>

            <!-- Tabela de Chaves -->
            <div style="overflow-x: auto;">
              <table class="admin-table">
                <thead>
                  <tr>
                    <th>${escapeHtml(gt('adminLicencas.colKeyCode', {}, locale))}</th>
                    <th>${escapeHtml(gt('adminLicencas.colPlanQuota', {}, locale))}</th>
                    <th>${escapeHtml(gt('adminLicencas.colClientNote', {}, locale))}</th>
                    <th>${escapeHtml(gt('adminLicencas.colCreatedAt', {}, locale))}</th>
                    <th>${escapeHtml(gt('adminLicencas.colStatusUser', {}, locale))}</th>
                    <th style="text-align: right;">${escapeHtml(gt('adminLicencas.colActions', {}, locale))}</th>
                  </tr>
                </thead>
                <tbody id="tbody-chaves">
                  <!-- Linhas renderizadas dinamicamente -->
                </tbody>
              </table>
            </div>

          </div>

          <!-- Seção de Script SQL para Supabase -->
          <details class="card" style="margin-bottom: 2rem;">
            <summary style="cursor: pointer; font-size: 0.88rem; font-weight: 600; color: var(--color-text); display: flex; align-items: center; justify-content: space-between; list-style: none;">
              <span style="display: flex; align-items: center; gap: 0.5rem;">
                <span>🗄️</span>
                <span>${escapeHtml(gt('adminLicencas.sqlTitle', {}, locale))}</span>
              </span>
              <span style="font-size: 0.78rem; color: var(--color-primary); font-weight: 600;">${escapeHtml(gt('adminLicencas.sqlToggle', {}, locale))}</span>
            </summary>
            <div style="margin-top: 1rem; border-top: 1px solid var(--color-border); padding-top: 1rem;">
              <p style="font-size: 0.82rem; color: var(--color-text-secondary); margin-bottom: 0.75rem;">
                ${gt('adminLicencas.sqlDesc', {}, locale)}
              </p>
              <div style="position: relative;">
                <pre style="background: rgba(15, 23, 42, 0.92); border: 1px solid rgba(255, 255, 255, 0.14); border-radius: var(--radius-lg, 14px); padding: 1rem; color: #7dd3fc; font-size: 0.78rem; overflow-x: auto; max-height: 250px; font-family: var(--font-mono, monospace);"><code>${escapeHtml(SQL_SCHEMA_SUPABASE)}</code></pre>
                <button type="button" class="btn btn-outline" id="btn-copiar-sql-schema" style="position: absolute; top: 10px; right: 10px; font-size: 0.75rem; padding: 4px 12px; background: rgba(30, 41, 59, 0.85); color: #f8fafc; border-color: rgba(255, 255, 255, 0.2); border-radius: 999px; backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);">
                  ${escapeHtml(gt('adminLicencas.copySqlBtn', {}, locale))}
                </button>
              </div>
            </div>
          </details>

        </div>
      </main>
    </div>
  `;

  bindSidebarEvents(() => renderAdminLicencas(app));

  // Estados locais
  let filtroStatusAtivo = 'todos';
  let termoBusca = '';
  let ultimaChaveCriada = todasChaves[0] || null;

  // Renderiza métricas dos KPI cards
  function renderMetricas() {
    const { total, disponiveis, utilizadas, revogadas } = calcularMetricas(todasChaves);

    document.getElementById('count-todos').textContent = total;
    document.getElementById('count-disponiveis').textContent = disponiveis;
    document.getElementById('count-utilizadas').textContent = utilizadas;
    document.getElementById('count-revogadas').textContent = revogadas;

    const kpiContainer = document.getElementById('admin-kpi-cards');
    if (!kpiContainer) return;

    kpiContainer.innerHTML = `
      <div class="admin-kpi-card" style="border-left: 4px solid var(--color-primary);">
        <div class="admin-kpi-label">${escapeHtml(gt('adminLicencas.kpiTotal', {}, locale))}</div>
        <div class="admin-kpi-value" style="color: var(--color-text);">${total}</div>
        <div class="admin-kpi-sub">${escapeHtml(gt('adminLicencas.kpiTotalSub', {}, locale))}</div>
      </div>

      <div class="admin-kpi-card" style="border-left: 4px solid var(--color-success);">
        <div class="admin-kpi-label">${escapeHtml(gt('adminLicencas.kpiAvailable', {}, locale))}</div>
        <div class="admin-kpi-value" style="color: var(--color-success);">${disponiveis}</div>
        <div class="admin-kpi-sub">${escapeHtml(gt('adminLicencas.kpiAvailableSub', {}, locale))}</div>
      </div>

      <div class="admin-kpi-card" style="border-left: 4px solid var(--color-primary);">
        <div class="admin-kpi-label">${escapeHtml(gt('adminLicencas.kpiUsed', {}, locale))}</div>
        <div class="admin-kpi-value" style="color: var(--color-primary);">${utilizadas}</div>
        <div class="admin-kpi-sub">${escapeHtml(gt('adminLicencas.kpiUsedSub', {}, locale))}</div>
      </div>

      <div class="admin-kpi-card" style="border-left: 4px solid var(--color-error);">
        <div class="admin-kpi-label">${escapeHtml(gt('adminLicencas.kpiRevoked', {}, locale))}</div>
        <div class="admin-kpi-value" style="color: var(--color-error);">${revogadas}</div>
        <div class="admin-kpi-sub">${escapeHtml(gt('adminLicencas.kpiRevokedSub', {}, locale))}</div>
      </div>
    `;
  }

  // Atualiza painel da chave recém gerada
  function atualizarPainelChaveGerada(chave) {
    if (!chave) return;
    ultimaChaveCriada = chave;

    const elCodigo = document.getElementById('res-codigo-chave');
    const elPlano = document.getElementById('res-tipo-plano');
    const elCliente = document.getElementById('res-cliente-nota');
    const elBadge = document.getElementById('res-badge-status');
    const btnCopiar = document.getElementById('btn-copiar-chave-gerada');
    const btnWhats = document.getElementById('btn-copiar-msg-whatsapp');

    if (elCodigo) elCodigo.textContent = chave.codigo;
    if (elPlano) elPlano.textContent = formatAdminPlanName(chave, locale);
    if (elCliente) elCliente.textContent = chave.nota_cliente || gt('adminLicencas.noNotes', {}, locale);

    if (elBadge) {
      if (chave.status === 'disponivel') {
        elBadge.style.background = 'var(--color-success-bg)';
        elBadge.style.color = 'var(--color-success)';
        elBadge.style.borderColor = 'var(--color-success-border, rgba(21, 128, 61, 0.3))';
        elBadge.textContent = gt('adminLicencas.statusReady', {}, locale);
      } else if (chave.status === 'utilizada') {
        elBadge.style.background = 'var(--color-primary-light)';
        elBadge.style.color = 'var(--color-primary)';
        elBadge.style.borderColor = 'var(--color-primary-light)';
        elBadge.textContent = gt('adminLicencas.statusUsed', {}, locale);
      } else {
        elBadge.style.background = 'var(--color-error-bg)';
        elBadge.style.color = 'var(--color-error)';
        elBadge.style.borderColor = 'var(--color-error-border, rgba(220, 38, 38, 0.3))';
        elBadge.textContent = gt('adminLicencas.statusRevoked', {}, locale);
      }
    }

    if (btnCopiar) btnCopiar.disabled = false;
    if (btnWhats) btnWhats.disabled = false;
  }

  // Renderiza tabela de chaves
  function renderTabela() {
    const tbody = document.getElementById('tbody-chaves');
    if (!tbody) return;

    let lista = [...todasChaves];

    // Aplica filtro de status
    if (filtroStatusAtivo !== 'todos') {
      lista = lista.filter(c => c.status === filtroStatusAtivo);
    }

    // Aplica termo de busca
    if (termoBusca) {
      const q = termoBusca.toLowerCase();
      lista = lista.filter(c =>
        (c.codigo && c.codigo.toLowerCase().includes(q)) ||
        (c.nota_cliente && c.nota_cliente.toLowerCase().includes(q)) ||
        (c.nome_plano && c.nome_plano.toLowerCase().includes(q)) ||
        (formatAdminPlanName(c, locale).toLowerCase().includes(q)) ||
        (c.utilizada_por_email && c.utilizada_por_email.toLowerCase().includes(q))
      );
    }

    if (lista.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="padding: 2.5rem; text-align: center; color: var(--color-text-muted);">
            ${escapeHtml(gt('adminLicencas.emptyTable', {}, locale))}
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = lista.map(c => {
      let badgeStatusHtml = '';
      if (c.status === 'disponivel') {
        badgeStatusHtml = `<span class="admin-badge-status-disponivel">${escapeHtml(gt('adminLicencas.badgeAvailable', {}, locale))}</span>`;
      } else if (c.status === 'utilizada') {
        const email = c.utilizada_por_email || gt('adminLicencas.activeUserFallback', {}, locale);
        const dataAtiv = c.utilizada_em ? new Date(c.utilizada_em).toLocaleDateString(intlLocale) : gt('adminLicencas.noDateRecorded', {}, locale);
        badgeStatusHtml = `
          <div style="display: flex; flex-direction: column; gap: 3px;">
            <span class="admin-badge-status-utilizada">${escapeHtml(gt('adminLicencas.badgeUsed', {}, locale))}</span>
            <span style="font-size: 0.75rem; color: var(--color-text); font-weight: 600;">👤 ${escapeHtml(email)}</span>
            <span style="font-size: 0.72rem; color: var(--color-text-muted);">📅 ${escapeHtml(dataAtiv)}</span>
          </div>
        `;
      } else {
        badgeStatusHtml = `<span class="admin-badge-status-revogada">${escapeHtml(gt('adminLicencas.badgeRevoked', {}, locale))}</span>`;
      }

      const dataCriacao = c.criado_em ? new Date(c.criado_em).toLocaleDateString(intlLocale) : '—';
      const planLabel = formatAdminPlanName(c, locale);

      return `
        <tr data-chave-id="${c.id || c.codigo}">
          <td>
            <div style="display: flex; align-items: center; gap: 0.4rem;">
              <code class="admin-code-cell">
                ${escapeHtml(c.codigo)}
              </code>
              <button type="button" class="btn-copiar-linha" data-codigo="${escapeHtml(c.codigo)}" title="${escapeHtml(gt('adminLicencas.copyKeyTitle', {}, locale))}" style="background: none; border: none; cursor: pointer; color: var(--color-text-muted); font-size: 0.95rem; padding: 2px;">
                📋
              </button>
            </div>
          </td>
          <td>
            <strong style="color: var(--color-text); font-weight: 700; display: block;">${escapeHtml(planLabel)}</strong>
            <span style="font-size: 0.75rem; color: var(--color-text-muted); font-weight: 500;">
              ${c.limite_trabalhadores ? escapeHtml(gt('adminLicencas.workerLimitText', { limit: c.limite_trabalhadores }, locale)) : escapeHtml(gt('adminLicencas.unlimitedText', {}, locale))}
            </span>
          </td>
          <td>
            <span style="color: var(--color-text); font-weight: 500;">
              ${escapeHtml(c.nota_cliente || '—')}
            </span>
          </td>
          <td>
            <span style="color: var(--color-text-secondary); font-size: 0.78rem;">
              ${escapeHtml(dataCriacao)}
            </span>
          </td>
          <td>
            ${badgeStatusHtml}
          </td>
          <td style="text-align: right;">
            <div style="display: inline-flex; gap: 0.35rem;">
              ${c.status === 'disponivel' ? `
                <button type="button" class="btn-action-revogar btn-revogar" data-id="${c.id || c.codigo}" title="${escapeHtml(gt('adminLicencas.actionRevokeTitle', {}, locale))}">
                  ${escapeHtml(gt('adminLicencas.actionRevoke', {}, locale))}
                </button>
              ` : c.status === 'revogada' ? `
                <button type="button" class="btn-action-reativar btn-reativar" data-id="${c.id || c.codigo}" title="${escapeHtml(gt('adminLicencas.actionReactivateTitle', {}, locale))}">
                  ${escapeHtml(gt('adminLicencas.actionReactivate', {}, locale))}
                </button>
              ` : `
                <button type="button" class="btn-action-revogar btn-revogar" data-id="${c.id || c.codigo}" title="${escapeHtml(gt('adminLicencas.actionRevokeAccessTitle', {}, locale))}">
                  ${escapeHtml(gt('adminLicencas.actionRevokeAccess', {}, locale))}
                </button>
              `}
              <button type="button" class="btn-action-excluir btn-excluir" data-id="${c.id || c.codigo}" title="${escapeHtml(gt('adminLicencas.actionDeleteTitle', {}, locale))}">
                🗑️
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  // Inicializa visualizações
  renderMetricas();
  renderTabela();
  if (ultimaChaveCriada) {
    atualizarPainelChaveGerada(ultimaChaveCriada);
  }

  // Alterna exibição do input de cota customizada
  const selTipoPlano = document.getElementById('admin-tipo-plano');
  const groupCota = document.getElementById('group-cota-custom');
  selTipoPlano?.addEventListener('change', (e) => {
    if (groupCota) {
      groupCota.style.display = e.target.value === 'gestor_cota' ? 'block' : 'none';
    }
  });

  // Formulário de geração de chave
  const formGerar = document.getElementById('form-gerar-chave');
  formGerar?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const tipo = selTipoPlano?.value || 'gestor_ilimitado';
    const nota = document.getElementById('admin-cliente-nota')?.value || '';
    const limiteCustom = tipo === 'gestor_cota' ? document.getElementById('admin-limite-custom')?.value : null;

    const btn = document.getElementById('btn-submit-gerar');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span>${escapeHtml(gt('adminLicencas.generatingBtn', {}, locale))}</span>`;
    }

    try {
      const nova = await criarNovaChave({
        tipoPlano: tipo === 'gestor_cota' ? 'gestor_ilimitado' : tipo,
        clienteNota: nota,
        limiteTrabalhadores: limiteCustom,
        criadoPor: user.email || 'admin'
      });

      todasChaves.unshift(nova);
      renderMetricas();
      renderTabela();
      atualizarPainelChaveGerada(nova);

      // Limpa formulário
      document.getElementById('admin-cliente-nota').value = '';
      if (document.getElementById('admin-limite-custom')) {
        document.getElementById('admin-limite-custom').value = '';
      }

      // Scroll suave para o card de resultado
      document.getElementById('card-resultado-chave')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    } catch (err) {
      alert(gt('adminLicencas.alertGenError', {}, locale) + err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `<span>${escapeHtml(gt('adminLicencas.submitGenBtn', {}, locale))}</span>`;
      }
    }
  });

  // Copiar código da chave
  document.getElementById('btn-copiar-chave-gerada')?.addEventListener('click', async () => {
    if (!ultimaChaveCriada) return;
    try {
      await navigator.clipboard.writeText(ultimaChaveCriada.codigo);
      const btn = document.getElementById('btn-copiar-chave-gerada');
      btn.innerHTML = `<span>${escapeHtml(gt('adminLicencas.codeCopiedBtn', {}, locale))}</span>`;
      setTimeout(() => {
        btn.innerHTML = `<span>${escapeHtml(gt('adminLicencas.copyCodeBtn', {}, locale))}</span>`;
      }, 2000);
    } catch (e) {
      alert(gt('adminLicencas.alertCodePrefix', {}, locale) + ultimaChaveCriada.codigo);
    }
  });

  // Copiar mensagem para WhatsApp
  document.getElementById('btn-copiar-msg-whatsapp')?.addEventListener('click', async () => {
    if (!ultimaChaveCriada) return;
    const msg = gt('adminLicencas.whatsappTemplate', {
      code: ultimaChaveCriada.codigo,
      plan: formatAdminPlanName(ultimaChaveCriada, locale),
      client: ultimaChaveCriada.nota_cliente || gt('adminLicencas.whatsappDefaultClient', {}, locale),
    }, locale);

    try {
      await navigator.clipboard.writeText(msg);
      const btn = document.getElementById('btn-copiar-msg-whatsapp');
      btn.innerHTML = `<span>${escapeHtml(gt('adminLicencas.whatsappCopiedBtn', {}, locale))}</span>`;
      setTimeout(() => {
        btn.innerHTML = `<span>${escapeHtml(gt('adminLicencas.copyWhatsappBtn', {}, locale))}</span>`;
      }, 2000);
    } catch (e) {
      alert(gt('adminLicencas.alertCopyFail', {}, locale));
    }
  });

  // Copiar chave diretamente da linha da tabela
  document.getElementById('tbody-chaves')?.addEventListener('click', async (e) => {
    const btnCopy = e.target.closest('.btn-copiar-linha');
    if (btnCopy) {
      const cod = btnCopy.dataset.codigo;
      if (cod) {
        try {
          await navigator.clipboard.writeText(cod);
          btnCopy.textContent = '✅';
          setTimeout(() => { btnCopy.textContent = '📋'; }, 1500);
        } catch (err) {
          alert(gt('adminLicencas.alertKeyPrefix', {}, locale) + cod);
        }
      }
      return;
    }

    // Ação: Revogar
    const btnRevogar = e.target.closest('.btn-revogar');
    if (btnRevogar) {
      const id = btnRevogar.dataset.id;
      if (confirm(gt('adminLicencas.confirmRevoke', {}, locale))) {
        await revogarChave(id);
        const item = todasChaves.find(c => c.id === id || c.codigo === id);
        if (item) item.status = 'revogada';
        renderMetricas();
        renderTabela();
        if (ultimaChaveCriada && (ultimaChaveCriada.id === id || ultimaChaveCriada.codigo === id)) {
          atualizarPainelChaveGerada(item);
        }
      }
      return;
    }

    // Ação: Reativar
    const btnReativar = e.target.closest('.btn-reativar');
    if (btnReativar) {
      const id = btnReativar.dataset.id;
      await reativarChave(id);
      const item = todasChaves.find(c => c.id === id || c.codigo === id);
      if (item) item.status = 'disponivel';
      renderMetricas();
      renderTabela();
      if (ultimaChaveCriada && (ultimaChaveCriada.id === id || ultimaChaveCriada.codigo === id)) {
        atualizarPainelChaveGerada(item);
      }
      return;
    }

    // Ação: Excluir
    const btnExcluir = e.target.closest('.btn-excluir');
    if (btnExcluir) {
      const id = btnExcluir.dataset.id;
      if (confirm(gt('adminLicencas.confirmDelete', {}, locale))) {
        await excluirChave(id);
        todasChaves = todasChaves.filter(c => c.id !== id && c.codigo !== id);
        renderMetricas();
        renderTabela();
      }
      return;
    }
  });

  // Filtros de status
  document.getElementById('filter-status-buttons')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-filter-status');
    if (!btn) return;
    document.querySelectorAll('.btn-filter-status').forEach(b => b.classList.remove('active-filter'));
    btn.classList.add('active-filter');
    filtroStatusAtivo = btn.dataset.status;
    renderTabela();
  });

  // Barra de busca
  document.getElementById('input-busca-chave')?.addEventListener('input', (e) => {
    termoBusca = e.target.value.trim();
    renderTabela();
  });

  // Copiar SQL Schema
  document.getElementById('btn-copiar-sql-schema')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(SQL_SCHEMA_SUPABASE);
      const btn = document.getElementById('btn-copiar-sql-schema');
      btn.textContent = gt('adminLicencas.sqlCopiedBtn', {}, locale);
      setTimeout(() => { btn.textContent = gt('adminLicencas.copySqlBtn', {}, locale); }, 2000);
    } catch (e) {
      alert(gt('adminLicencas.alertSqlCopyFail', {}, locale));
    }
  });
}
