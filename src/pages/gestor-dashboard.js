import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { loadOrInitTrabalhadores, getAllRegistrosForMonthEquipe, resetAndRegenerateMockData } from '../mock-data.js';
import { prepararDadosRirekisho } from '../rirekisho-translator.js';
import { imprimirRirekisho } from '../rirekisho-pdf.js';
import { obterStatusPlano, isUsuarioAdmin } from '../licencas-service.js';
import { openModalAtivacao } from '../modal-ativacao.js';
import { getLocale, LOCALE_META, formatCurrency, MONTHS_FULL, renderLangSwitcher, t } from '../i18n.js';

const LEGACY_CONTRACT_KEYS = {
  '業務委託': 'mockData.contractContractor',
  '派遣社員': 'mockData.contractDispatch',
  '正社員': 'mockData.contractPermanent',
  '契約社員': 'mockData.contractFixedTerm',
};

const LEGACY_VISA_KEYS = {
  '永住者 (Permanente)': 'mockData.visaPermanent',
  '永住者': 'mockData.visaPermanent',
  '定住者 (Residente Longa Permanência)': 'mockData.visaLongTerm',
  '定住者': 'mockData.visaLongTerm',
  '日本人の配偶者等 (Cônjuge de Japonês)': 'mockData.visaSpouse',
  '日本人の配偶者等': 'mockData.visaSpouse',
  '特定技能 (Habilidades Específicas)': 'mockData.visaSpecifiedSkilled',
  '特定技能': 'mockData.visaSpecifiedSkilled',
  '技術・人文知識・国際業務': 'mockData.visaEngineer',
};

function localizeContract(val, locale) {
  if (!val) return t('gestorDashboard.defaultContract', {}, locale);
  const key = LEGACY_CONTRACT_KEYS[val];
  return key ? t(key, {}, locale) : val;
}

function localizeVisa(val, locale) {
  if (!val) return t('gestorDashboard.notInformed', {}, locale);
  const key = LEGACY_VISA_KEYS[val];
  return key ? t(key, {}, locale) : val;
}

function formatHours(dec, locale = getLocale()) {
  if (dec === null || dec === undefined || isNaN(dec) || dec <= 0) {
    return `<span class="month-full">${t('gestorDashboard.hoursUnitFull', { n: 0 }, locale)}</span><span class="month-short">${t('gestorDashboard.hoursUnitShort', { n: 0 }, locale)}</span>`;
  }
  const num = parseFloat(Number(dec).toFixed(2));
  return `<span class="month-full">${t('gestorDashboard.hoursUnitFull', { n: num }, locale)}</span><span class="month-short">${t('gestorDashboard.hoursUnitShort', { n: num }, locale)}</span>`;
}

export async function renderGestorDashboard(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { navigate('/login?role=gestor'); return; }

  const locale = getLocale();
  const MESES_NOME = MONTHS_FULL[locale] || MONTHS_FULL.pt;

  // Garante role ativa de gestor
  sessionStorage.setItem('keiro_active_role', 'gestor');

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;

  // Carrega trabalhadores deste gestor (inicia 100% limpo para nova conta)
  const { trabalhadores } = await loadOrInitTrabalhadores(user.id, supabase);

  // Lista de IDs dos trabalhadores deste gestor para busca estrita e isolada
  const workerIds = (trabalhadores || []).map(t => t.id).filter(Boolean);

  // Carrega registros de horas do mês atual APENAS para os trabalhadores deste gestor
  const registrosMes = await getAllRegistrosForMonthEquipe(user.id, currentYear, currentMonth, supabase, workerIds);

  // Consolida métricas
  const totalTrabalhadores = trabalhadores.length;
  const trabalhadoresAtivos = trabalhadores.filter(t => t.ativo !== false).length;

  // Consulta status do plano e cotas do gestor
  const statusPlano = await obterStatusPlano(user, 'gestor', totalTrabalhadores);

  // Mapeia horas por trabalhador
  const horasPorTrabalhador = {};
  trabalhadores.forEach(t => {
    horasPorTrabalhador[t.id] = 0;
  });

  let totalHorasEquipe = 0;
  let totalFolhaEstimada = 0;

  registrosMes.forEach(r => {
    if (r.trabalhador_id && horasPorTrabalhador[r.trabalhador_id] !== undefined) {
      horasPorTrabalhador[r.trabalhador_id] += (r.total_horas || 0);
      totalHorasEquipe += (r.total_horas || 0);
    }
  });

  // Calcula estimativa da folha bruta
  trabalhadores.forEach(t => {
    const h = horasPorTrabalhador[t.id] || 0;
    const taxa = t.valor_hora || 0;
    totalFolhaEstimada += (h * taxa);
  });

  // Identifica vistos (Zairyu Card) que vencem nos próximos 60 dias
  const alertasVisto = trabalhadores.filter(t => {
    if (!t.validade_zairyu) return false;
    const expDate = new Date(t.validade_zairyu);
    const diffTime = expDate - now;
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    return diffDays <= 60; // Menos de 60 dias para vencer ou vencido
  }).map(t => {
    const expDate = new Date(t.validade_zairyu);
    const diffDays = Math.ceil((expDate - now) / (1000 * 60 * 60 * 24));
    return {
      id: t.id,
      codigo: t.codigo_trabalhador,
      nome: t.nome_alfabeto || t.nome_kanji,
      validade: t.validade_zairyu,
      diasRestantes: diffDays,
      vencido: diffDays < 0
    };
  });

  app.innerHTML = `
    ${renderSidebar('gestor-dashboard')}
    <div class="app-content-wrapper">
      <main class="main-content">
        <div class="page-container page-wide">

          <div class="page-header" style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 1rem;">
            <div>
              <div style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.25rem;">
                <h1>${t('gestorDashboard.title', {}, locale)}</h1>
                <span class="badge-role-gestor">${t('roleBadgeGestor', {}, locale)}</span>
              </div>
              <p>${locale === 'jp' ? `${currentYear}年 ${MESES_NOME[currentMonth - 1]}` : `${MESES_NOME[currentMonth - 1]} ${currentYear}`} — ${t('gestorDashboard.subtitle', {}, locale)}</p>
            </div>
            <div class="dashboard-header-actions">
              ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
              <button type="button" class="btn btn-primary" id="btn-dash-novo-trabalhador" style="display: inline-flex; align-items: center; gap: 0.4rem; ${statusPlano.atingiuLimite && !statusPlano.isPro ? 'background: var(--color-error); border-color: var(--color-error); color: #ffffff;' : ''}">
                ${statusPlano.atingiuLimite && !statusPlano.isPro ? '🔒' : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'}
                <span>${t('sidebar.nav.gestorTrabalhadores', {}, locale)}</span>
              </button>
              <a href="#/registro-horas" class="btn btn-outline" style="display: inline-flex; align-items: center; gap: 0.4rem;">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                <span>${t('sidebar.nav.apontamentoHoras', {}, locale)}</span>
              </a>
            </div>
          </div>

          <!-- Card de Status do Plano e Chave de Liberação (Padronizado Claro/Escuro) -->
          <div class="plan-status-card ${statusPlano.isAdmin ? 'plan-admin' : (statusPlano.isPro ? 'plan-pro' : (statusPlano.atingiuLimite ? 'plan-limit' : 'plan-free'))}">
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; width: 100%;">
              <div style="display: flex; align-items: center; gap: 0.85rem;">
                <div style="font-size: 1.6rem; line-height: 1;">
                  ${statusPlano.isPro ? '👑' : (statusPlano.atingiuLimite ? '🔒' : '💼')}
                </div>
                <div>
                  <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                    <span class="plan-card-title">${escapeHtml(statusPlano.nomePlano)}</span>
                    <span class="${statusPlano.isPro ? 'badge-plan-pro' : (statusPlano.atingiuLimite ? 'badge-plan-limit' : 'badge-plan-free')}">
                      ${statusPlano.isAdmin ? t('gestorDashboard.planAdminBadge', {}, locale) : (statusPlano.isPro ? t('gestorDashboard.planProActiveBadge', {}, locale) : t('gestorDashboard.planUsedQuota', { used: statusPlano.totalCadastrados, limit: statusPlano.limite }, locale))}
                    </span>
                  </div>
                  <div class="plan-card-desc">
                    ${statusPlano.isAdmin
                      ? `<strong style="color: var(--color-primary);">${t('gestorDashboard.planAdminRole', {}, locale)}</strong> — ${t('gestorDashboard.planAdminDesc', {}, locale)}`
                      : (statusPlano.isPro
                        ? `${t('gestorDashboard.planProKeyDesc', {}, locale)} <code class="plan-code-badge">${escapeHtml(statusPlano.chaveCodigo || 'PRO')}</code>`
                        : (statusPlano.atingiuLimite
                          ? `<strong style="color: var(--color-error);">${t('gestorDashboard.planLimitReachedTitle', { limit: statusPlano.limite }, locale)}</strong> ${t('gestorDashboard.planLimitReachedDesc', {}, locale)}`
                          : (statusPlano.restantes === 1
                            ? t('gestorDashboard.planFreeQuotaDescOne', { limit: statusPlano.limite, remaining: statusPlano.restantes }, locale)
                            : t('gestorDashboard.planFreeQuotaDesc', { limit: statusPlano.limite, remaining: statusPlano.restantes }, locale))))}
                  </div>
                </div>
              </div>

              <div style="display: flex; gap: 0.5rem; align-items: center;">
                ${statusPlano.isPro ? `
                  ${isUsuarioAdmin(user) ? `
                    <a href="#/admin-licencas" class="btn btn-outline" style="font-size: 0.82rem; display: inline-flex; align-items: center; gap: 0.35rem;">
                      <span>⚙️ ${t('sidebar.nav.adminLicencas', {}, locale)}</span>
                    </a>
                  ` : `
                    <span class="badge-plan-pro" style="font-size: 0.82rem; padding: 0.35rem 0.75rem;">
                      <span>${t('gestorDashboard.planProActiveBtn', {}, locale)}</span>
                    </span>
                  `}
                ` : `
                  <button type="button" class="btn ${statusPlano.atingiuLimite ? 'btn-danger' : 'btn-primary'}" id="btn-ativar-plano-dash" style="font-size: 0.85rem; display: inline-flex; align-items: center; gap: 0.4rem;">
                    <span>${t('gestorDashboard.activateKeyBtn', {}, locale)}</span>
                  </button>
                `}
              </div>
            </div>

            ${!statusPlano.isPro ? `
              <div class="plan-progress-track" style="width: 100%; border-radius: 999px; overflow: hidden;">
                <div style="width: ${statusPlano.percentualUso}%; height: 100%; border-radius: 999px; background: ${statusPlano.atingiuLimite ? 'var(--color-error)' : (statusPlano.percentualUso > 60 ? 'var(--color-warning)' : 'var(--color-primary)')}; transition: width 0.3s ease;"></div>
              </div>
            ` : ''}
          </div>

          ${alertasVisto.length > 0 ? `
          <div class="card" style="background: var(--color-error-bg); border: 1px solid var(--color-error-border); border-radius: var(--radius-xl); backdrop-filter: blur(18px) saturate(160%); -webkit-backdrop-filter: blur(18px) saturate(160%); margin-bottom: 1.5rem; padding: 1rem 1.25rem;">
            <div style="display: flex; align-items: center; gap: 0.5rem; font-weight: 700; color: var(--color-error); margin-bottom: 0.5rem; font-size: 0.95rem;">
              <span>⚠️</span>
              <span>${t('gestorDashboard.visaAlertTitle', {}, locale)}</span>
            </div>
            <div style="font-size: 0.85rem; color: var(--color-text-secondary); margin-bottom: 0.75rem;">
              ${t('gestorDashboard.visaAlertDesc', {}, locale)}
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 0.6rem;">
              ${alertasVisto.map(a => `
                <div style="background: var(--color-surface); border: 1px solid ${a.vencido ? 'var(--color-error-border)' : 'var(--color-warning-border)'}; padding: 0.4rem 0.75rem; border-radius: var(--radius-md); font-size: 0.82rem; display: flex; align-items: center; gap: 0.5rem;">
                  <span class="badge-worker-id">${escapeHtml(a.codigo)}</span>
                  <strong>${escapeHtml(a.nome)}</strong>
                  <span style="color: ${a.vencido ? 'var(--color-error)' : 'var(--color-warning)'}; font-weight: 600;">
                    ${a.vencido ? t('gestorDashboard.visaExpiredShort', { days: Math.abs(a.diasRestantes) }, locale) : t('gestorDashboard.visaExpiresDetail', { days: a.diasRestantes, date: a.validade }, locale)}
                  </span>
                </div>
              `).join('')}
            </div>
          </div>
          ` : ''}

          <!-- Bento Grid de KPIs da Equipe -->
          <div class="bento-grid">
            <div class="bento-card">
              <div class="bento-icon bento-icon-blue">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
              </div>
              <div class="bento-label">${t('gestorDashboard.activeWorkers', {}, locale)}</div>
              <div class="bento-value">${totalTrabalhadores}</div>
              <div class="bento-sub">${t('gestorDashboard.activeWorkersSub', { n: trabalhadoresAtivos }, locale)}</div>
            </div>

            <div class="bento-card">
              <div class="bento-icon bento-icon-indigo">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              </div>
              <div class="bento-label">${t('gestorDashboard.totalHoursMonth', {}, locale)}</div>
              <div class="bento-value">${formatHours(totalHorasEquipe, locale)}</div>
              <div class="bento-sub">${locale === 'jp' ? `${currentYear}年 ${MESES_NOME[currentMonth - 1]}` : `${MESES_NOME[currentMonth - 1]} ${currentYear}`}</div>
            </div>

            <div class="bento-card">
              <div class="bento-icon bento-icon-green">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
              </div>
              <div class="bento-label">${t('gestorDashboard.grossPayrollForecast', {}, locale)}</div>
              <div class="bento-value">${formatCurrency(Math.round(totalFolhaEstimada), locale)}</div>
              <div class="bento-sub">${t('gestorDashboard.grossPayrollSub', {}, locale)}</div>
            </div>

            <div class="bento-card ${alertasVisto.length > 0 ? 'bento-card-red' : ''}">
              <div class="bento-icon ${alertasVisto.length > 0 ? 'bento-icon-red' : 'bento-icon-emerald'}">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="7" y1="8" x2="17" y2="8"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="7" y1="16" x2="12" y2="16"/></svg>
              </div>
              <div class="bento-label">${t('gestorDashboard.pendingAlerts', {}, locale)}</div>
              <div class="bento-value" style="${alertasVisto.length > 0 ? 'color: var(--color-error);' : ''}">${alertasVisto.length}</div>
              <div class="bento-sub">${alertasVisto.length > 0 ? t('gestorDashboard.attentionNeeded', {}, locale) : t('gestorDashboard.docsRegular', {}, locale)}</div>
            </div>
          </div>

          <!-- Tabela de Visão Rápida dos Trabalhadores -->
          <div class="card" style="margin-top: 1.5rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem; flex-wrap: wrap; gap: 0.5rem;">
              <h2 class="section-title" style="margin: 0;">${t('gestorDashboard.teamOverview', {}, locale)}</h2>
              <a href="#/gestor-trabalhadores" style="font-size: 0.85rem; color: var(--color-primary); text-decoration: none; font-weight: 600;">
                ${t('gestorDashboard.manageAll', {}, locale)} →
              </a>
            </div>

            ${trabalhadores.length === 0 ? `
              <div style="text-align: center; padding: 2.5rem 1rem; color: var(--color-text-secondary);">
                <div style="font-size: 2.5rem; margin-bottom: 0.75rem;">👥</div>
                <div style="font-size: 1.1rem; font-weight: 600; color: var(--color-text); margin-bottom: 0.5rem;">${t('gestorDashboard.noWorkers', {}, locale)}</div>
                <p style="font-size: 0.85rem; max-width: 480px; margin: 0 auto 1.5rem auto;">
                  ${t('gestorDashboard.noWorkersDesc', {}, locale)}
                </p>
                <a href="#/gestor-trabalhadores" class="btn btn-primary">
                  ${t('gestorDashboard.registerFirstWorker', {}, locale)}
                </a>
              </div>
            ` : `
              <div style="overflow-x: auto;">
                <table class="summary-table" style="width: 100%;">
                  <thead>
                    <tr>
                      <th style="width: 100px;">${t('gestorDashboard.colId', {}, locale)}</th>
                      <th>${t('gestorDashboard.colName', {}, locale)}</th>
                      <th>${t('gestorDashboard.colRole', {}, locale)}</th>
                      <th class="col-num">${t('gestorDashboard.colRate', {}, locale)}</th>
                      <th class="col-num">${t('gestorDashboard.colHours', { month: MESES_NOME[currentMonth - 1] }, locale)}</th>
                      <th>${t('gestorDashboard.colVisa', {}, locale)}</th>
                      <th style="text-align: center; width: 140px;">${t('gestorDashboard.colActions', {}, locale)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${trabalhadores.slice(0, 10).map(w => {
                      const h = horasPorTrabalhador[w.id] || 0;
                      return `
                        <tr class="worker-row-clickable" data-worker-id="${w.id}" title="${t('gestorDashboard.openProfileTitle', { name: escapeHtml(w.nome_alfabeto) }, locale)}">
                          <td><span class="badge-worker-id">${escapeHtml(w.codigo_trabalhador)}</span></td>
                          <td>
                            <strong>${escapeHtml(w.nome_alfabeto)}</strong>
                            ${w.nome_kanji ? `<div style="font-size: 0.75rem; color: var(--color-text-secondary);">${escapeHtml(w.nome_kanji)} ${w.nome_kana ? `(${escapeHtml(w.nome_kana)})` : ''}</div>` : ''}
                          </td>
                          <td>
                            <div style="font-size: 0.82rem; font-weight: 500;">${escapeHtml(localizeContract(w.tipo_contrato, locale))}</div>
                            <div style="font-size: 0.75rem; color: var(--color-text-secondary);">${escapeHtml(w.cargo_funcao || t('gestorDashboard.defaultRole', {}, locale))}</div>
                          </td>
                          <td class="col-num">${t('gestorDashboard.ratePerHour', { rate: formatCurrency(w.valor_hora || 0, locale) }, locale)}</td>
                          <td class="col-num" style="font-weight: 600;">${formatHours(h, locale)}</td>
                          <td>
                            <span style="font-size: 0.8rem; background: var(--color-surface); border: 1px solid var(--color-border); padding: 2px 8px; border-radius: 999px; color: var(--color-text-secondary);">
                              ${escapeHtml(localizeVisa(w.tipo_visto, locale))}
                            </span>
                          </td>
                          <td style="text-align: center;">
                            <div style="display: flex; gap: 0.35rem; justify-content: center;">
                              <button type="button" class="btn btn-outline btn-quick-rirekisho" data-id="${w.id}" style="font-size: 0.75rem; padding: 3px 6px; border-color: var(--color-primary); color: var(--color-primary);" title="${t('gestorDashboard.rirekishoTitle', {}, locale)}">
                                ${t('gestorDashboard.rirekishoBtn', {}, locale)}
                              </button>
                              <a href="#/gestor-trabalhadores?editar=${w.id}" class="btn btn-outline" style="font-size: 0.75rem; padding: 3px 8px;" title="${t('gestorDashboard.viewProfile', {}, locale)}">
                                ${t('gestorDashboard.viewProfile', {}, locale)}
                              </a>
                            </div>
                          </td>
                        </tr>
                      `;
                    }).join('')}
                  </tbody>
                </table>
              </div>
            `}
          </div>

        </div>
      </main>
    </div>
  `;

  bindSidebarEvents(() => renderGestorDashboard(app));

  // Exportação rápida de 履歴書 na tabela do dashboard
  document.querySelectorAll('.btn-quick-rirekisho').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      let printWin = null;
      try {
        printWin = window.open('about:blank', '_blank');
        if (printWin) {
          const htmlLang = LOCALE_META[locale]?.htmlLang || 'pt-BR';
          printWin.document.write(`<!DOCTYPE html><html lang="${htmlLang}"><head><title>${t('gestorDashboard.rirekishoLoadingTitle', {}, locale)}</title></head><body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0f172a;color:#f8fafc;"><div style="text-align:center;"><div style="font-size:24px;margin-bottom:12px;">⏳</div><div style="font-size:16px;font-weight:600;">${t('gestorDashboard.rirekishoGeneratingMsg', {}, locale)}</div></div></body></html>`);
          printWin.document.close();
        }
      } catch (err) { }

      const id = btn.dataset.id;
      const worker = trabalhadores.find(t => t.id === id);
      if (worker) {
        const dados = prepararDadosRirekisho(worker);
        imprimirRirekisho(dados, printWin);
      } else if (printWin) {
        printWin.close();
      }
    });
  });

  // Clique em qualquer lugar da linha abre a ficha cadastral do trabalhador
  document.querySelectorAll('.worker-row-clickable').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const workerId = row.dataset.workerId;
      if (workerId) {
        navigate(`/gestor-trabalhadores?editar=${workerId}`);
      }
    });
  });

  // Botão Cadastrar Trabalhador no Header do Dashboard
  document.getElementById('btn-dash-novo-trabalhador')?.addEventListener('click', () => {
    if (!statusPlano.isPro && statusPlano.totalCadastrados >= statusPlano.limite) {
      openModalAtivacao({
        motivo: 'limite_atingido',
        onSucesso: () => renderGestorDashboard(app)
      });
      return;
    }
    navigate('/gestor-trabalhadores?novo=1');
  });

  // Botão Ativar Chave no Card de Status do Plano
  document.getElementById('btn-ativar-plano-dash')?.addEventListener('click', () => {
    openModalAtivacao({
      motivo: statusPlano.atingiuLimite ? 'limite_atingido' : 'manual',
      onSucesso: () => renderGestorDashboard(app)
    });
  });
}
