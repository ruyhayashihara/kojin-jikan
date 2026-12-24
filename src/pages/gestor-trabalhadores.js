import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import {
  loadOrInitTrabalhadores,
  resetAndRegenerateMockData,
  getStoredTrabalhadores,
  setStoredTrabalhadores,
  excluirTrabalhador,
  limparTodosTrabalhadores,
  gerarProximoIdTrabalhador
} from '../mock-data.js';
import { prepararDadosRirekisho, traduzirCargo, gerarMotivacaoPolida, traduzirComGemini, romanToKatakanaApprox } from '../rirekisho-translator.js';
import { imprimirRirekisho } from '../rirekisho-pdf.js';
import { obterStatusPlano, isUsuarioAdmin } from '../licencas-service.js';
import { openModalAtivacao } from '../modal-ativacao.js';
import { getLocale, getIntlLocale, renderLangSwitcher } from '../i18n.js';
import {
  gt,
  PROVINCIAS_JAPAO_DATA,
  CATEGORIAS_LICENCAS_DATA,
  getLocalizedProvinces,
  getLocalizedVisas,
  resolveVisaOptionValue,
  formatVisaLabel,
  getLocalizedContracts,
  formatContractLabel,
  getLocalizedGenders,
  getLocalizedBankAccountTypes,
  getLocalizedLicenseCategories,
  formatLicenseLabel,
  formatLicenseCategoryName
} from '../locales/gestor-i18n.js';

export const CATEGORIAS_LICENCAS = CATEGORIAS_LICENCAS_DATA.map((cat) => ({
  id: cat.id,
  nome: cat.nome.pt,
  icon: cat.icon,
  licencas: cat.licencas.map((lic) => ({
    id: lic.id,
    nome_ja: lic.nome_ja,
    nome_pt: lic.label.pt
  }))
}));

function getPlanTitle(statusPlano, locale) {
  if (statusPlano.isAdmin) return gt('gestorTrabalhadores.planAdminTitle', {}, locale);
  if (statusPlano.isPro) return gt('gestorTrabalhadores.planProTitle', {}, locale);
  return gt('gestorTrabalhadores.planFreeTitle', {}, locale);
}

export async function renderGestorTrabalhadores(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { navigate('/login?role=gestor'); return; }

  const locale = getLocale();
  const intlLocale = getIntlLocale(locale);
  const PROVINCES = getLocalizedProvinces(locale);
  const VISAS = getLocalizedVisas(locale);
  const CONTRACTS = getLocalizedContracts(locale);
  const GENDERS = getLocalizedGenders(locale);
  const BANK_TYPES = getLocalizedBankAccountTypes(locale);
  const LICENSE_CATS = getLocalizedLicenseCategories(locale);

  sessionStorage.setItem('keiro_active_role', 'gestor');

  // Carrega trabalhadores deste gestor (ou inicializa os 10 fictícios)
  let { trabalhadores } = await loadOrInitTrabalhadores(user.id, supabase);

  // Obtém status da licença e cotas anti-fraude
  const statusPlano = await obterStatusPlano(user, 'gestor', trabalhadores.length);

  // Parâmetros de rota (ex: #/gestor-trabalhadores?editar=UUID ou #/gestor-trabalhadores?novo=1)
  const hashParts = window.location.hash.split('?');
  const urlParams = new URLSearchParams(hashParts[1] || '');
  const editId = urlParams.get('editar') || urlParams.get('id');
  const isNovoDirect = urlParams.get('novo') === '1' || window.location.hash.includes('/gestor-trabalhador-form');

  app.innerHTML = `
    ${renderSidebar('gestor-trabalhadores')}
    <div class="app-content-wrapper">
      <main class="main-content">
        <div class="page-container page-wide">

          <!-- ========================================== -->
          <!-- VISÃO 1: LISTAGEM DE TRABALHADORES         -->
          <!-- ========================================== -->
          <div id="view-lista-trabalhadores" style="${(editId || isNovoDirect) ? 'display: none;' : 'display: block;'}">
            <div class="page-header" style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 1rem; margin-bottom: 1rem;">
              <div>
                <div style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.25rem; flex-wrap: wrap;">
                  <h1>${escapeHtml(gt('gestorTrabalhadores.pageTitle', {}, locale))}</h1>
                  <span class="badge-role-gestor">${escapeHtml(gt('gestorTrabalhadores.rosterBadge', {}, locale))}</span>
                </div>
                <p>${escapeHtml(gt('gestorTrabalhadores.pageSubtitle', {}, locale))}</p>
              </div>
              <div class="dashboard-header-actions" style="display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: center;">
                ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
                ${trabalhadores.length > 0 ? `
                  <button type="button" class="btn btn-outline" id="btn-limpar-todos-trabalhadores" style="display: inline-flex; align-items: center; gap: 0.4rem; color: var(--color-error); border-color: var(--color-error);" title="${escapeHtml(gt('gestorTrabalhadores.deleteAllTitle', {}, locale))}">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
                    <span>${escapeHtml(gt('gestorTrabalhadores.deleteAllBtn', { count: trabalhadores.length }, locale))}</span>
                  </button>
                ` : ''}
                <button type="button" class="btn btn-primary" id="btn-novo-trabalhador" style="display: inline-flex; align-items: center; gap: 0.4rem; ${statusPlano.atingiuLimite && !statusPlano.isPro ? 'border-color: var(--color-error); background: var(--color-error); color: #ffffff;' : ''}">
                  ${statusPlano.atingiuLimite && !statusPlano.isPro ? '🔒' : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'}
                  <span>${escapeHtml(gt('gestorTrabalhadores.newWorkerBtn', {}, locale))}</span>
                </button>
              </div>
            </div>

            <!-- Banner de Controle de Cotas e Licença (Padronizado Claro/Escuro) -->
            <div id="quota-banner-gestor" class="plan-status-card ${statusPlano.isAdmin ? 'plan-admin' : (statusPlano.isPro ? 'plan-pro' : (statusPlano.atingiuLimite ? 'plan-limit' : 'plan-free'))}">
              <div style="display: flex; align-items: center; gap: 0.75rem;">
                <span style="font-size: 1.5rem;">${statusPlano.isPro ? '👑' : (statusPlano.atingiuLimite ? '🔒' : '📊')}</span>
                <div>
                  <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                    <span class="plan-card-title">${escapeHtml(getPlanTitle(statusPlano, locale))}</span>
                    <span class="${statusPlano.isPro ? 'badge-plan-pro' : (statusPlano.atingiuLimite ? 'badge-plan-limit' : 'badge-plan-free')}">
                      ${statusPlano.isAdmin ? `👑 ${escapeHtml(gt('gestorTrabalhadores.planAdminBadge', {}, locale))}` : (statusPlano.isPro ? escapeHtml(gt('gestorTrabalhadores.planProBadge', {}, locale)) : escapeHtml(gt('gestorTrabalhadores.planFreeBadge', { used: statusPlano.totalCadastrados, limit: statusPlano.limite }, locale)))}
                    </span>
                  </div>
                  <div class="plan-card-desc">
                    ${statusPlano.isAdmin
                      ? gt('gestorTrabalhadores.planAdminDesc', {}, locale)
                      : (statusPlano.isPro
                        ? gt('gestorTrabalhadores.planProDesc', { code: escapeHtml(statusPlano.chaveCodigo || 'PRO-ILIMITADO') }, locale)
                        : (statusPlano.atingiuLimite
                          ? gt('gestorTrabalhadores.planLimitDesc', { limit: statusPlano.limite }, locale)
                          : gt('gestorTrabalhadores.planFreeDesc', { remaining: statusPlano.restantes }, locale)))}
                  </div>
                </div>
              </div>

              <div>
                ${statusPlano.isPro ? `
                  ${isUsuarioAdmin(user) ? `
                    <a href="#/admin-licencas" class="btn btn-outline" style="font-size: 0.78rem; display: inline-flex; align-items: center; gap: 0.3rem;">
                      <span>⚙️ ${escapeHtml(gt('gestorTrabalhadores.manageLicensesBtn', {}, locale))}</span>
                    </a>
                  ` : `
                    <span class="badge-plan-pro" style="font-size: 0.78rem; padding: 0.35rem 0.75rem;">
                      <span>${escapeHtml(gt('gestorTrabalhadores.proUnlimitedBadge', {}, locale))}</span>
                    </span>
                  `}
                ` : `
                  <button type="button" class="btn ${statusPlano.atingiuLimite ? 'btn-danger' : 'btn-primary'}" id="btn-ativar-chave-banner" style="font-size: 0.82rem; display: inline-flex; align-items: center; gap: 0.4rem;">
                    <span>🔑 ${escapeHtml(gt('gestorTrabalhadores.enterKeyBtn', {}, locale))}</span>
                  </button>
                `}
              </div>
            </div>

            <!-- Filtros de Busca -->
            <div class="card" style="margin-bottom: 1.5rem; padding: 1rem 1.25rem;">
              <div style="display: flex; gap: 1rem; flex-wrap: wrap; align-items: center;">
                <div style="flex: 1; min-width: 240px;" class="form-group">
                  <input type="text" id="filtro-busca" placeholder="🔍 ${escapeHtml(gt('gestorTrabalhadores.searchPlaceholder', {}, locale))}" style="margin: 0;" />
                </div>
                <div style="width: 200px;" class="form-group">
                  <select id="filtro-status" style="margin: 0;">
                    <option value="todos">${escapeHtml(gt('gestorTrabalhadores.filterAll', {}, locale))}</option>
                    <option value="ativos">${escapeHtml(gt('gestorTrabalhadores.filterActive', {}, locale))}</option>
                    <option value="inativos">${escapeHtml(gt('gestorTrabalhadores.filterInactive', {}, locale))}</option>
                  </select>
                </div>
              </div>
            </div>

            <!-- Tabela de Trabalhadores -->
            <div class="card">
              <div style="overflow-x: auto;">
                <table class="summary-table" style="width: 100%;">
                  <thead>
                    <tr>
                      <th style="width: 90px;">${escapeHtml(gt('gestorTrabalhadores.colId', {}, locale))}</th>
                      <th>${escapeHtml(gt('gestorTrabalhadores.colFullName', {}, locale))}</th>
                      <th>${escapeHtml(gt('gestorTrabalhadores.colVisaExpiry', {}, locale))}</th>
                      <th>${escapeHtml(gt('gestorTrabalhadores.colContractRole', {}, locale))}</th>
                      <th class="col-num">${escapeHtml(gt('gestorTrabalhadores.colBaseRate', {}, locale))}</th>
                      <th>${escapeHtml(gt('gestorTrabalhadores.colContact', {}, locale))}</th>
                      <th style="text-align: center; width: 160px;">${escapeHtml(gt('gestorTrabalhadores.colActions', {}, locale))}</th>
                    </tr>
                  </thead>
                  <tbody id="lista-trabalhadores-body">
                    ${renderWorkerRows(trabalhadores)}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <!-- ========================================== -->
          <!-- VISÃO 2: FORMULÁRIO DEDICADO EM PÁGINA     -->
          <!-- Cadastrar Novo / Editar Trabalhador        -->
          <!-- ========================================== -->
          <div id="view-form-trabalhador" style="${(editId || isNovoDirect) ? 'display: block;' : 'display: none;'}">

            <!-- Cabeçalho da Ficha -->
            <div class="page-header" style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 1rem; margin-bottom: 1.5rem;">
              <div>
                <button type="button" id="btn-voltar-lista" class="btn btn-outline" style="margin-bottom: 0.85rem; display: inline-flex; align-items: center; gap: 0.5rem; padding: 0.4rem 0.85rem; font-size: 0.85rem;">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
                  <span>${escapeHtml(gt('gestorTrabalhadores.backToList', {}, locale))}</span>
                </button>
                <div style="display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap;">
                  <h1 id="form-page-title" style="margin: 0; font-size: 1.5rem;">${escapeHtml(gt('gestorTrabalhadores.formCreateTitle', {}, locale))}</h1>
                  <span class="badge-role-gestor" id="form-page-badge">${escapeHtml(gt('gestorTrabalhadores.formCreateBadge', {}, locale))}</span>
                </div>
                <p id="form-page-subtitle" style="margin-top: 0.25rem; color: var(--color-text-secondary); font-size: 0.88rem;">
                  ${escapeHtml(gt('gestorTrabalhadores.formCreateSubtitle', {}, locale))}
                </p>
              </div>
              <div class="dashboard-header-actions" style="display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: center;">
                ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
                <button type="button" class="btn btn-outline btn-cancel-action">${escapeHtml(gt('gestorTrabalhadores.cancel', {}, locale))}</button>
                <button type="button" class="btn btn-outline" id="btn-export-rirekisho-form" style="display: inline-flex; align-items: center; gap: 0.4rem; border-color: var(--color-primary); color: var(--color-primary);" title="${escapeHtml(gt('gestorTrabalhadores.exportRirekishoTitle', {}, locale))}">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>
                  <span>${escapeHtml(gt('gestorTrabalhadores.exportRirekishoBtn', {}, locale))}</span>
                </button>
                <button type="button" class="btn btn-outline" id="btn-excluir-trabalhador-form-topo" style="display: none; align-items: center; gap: 0.4rem; border-color: var(--color-error); color: var(--color-error);" title="${escapeHtml(gt('gestorTrabalhadores.deleteWorkerTitle', {}, locale))}">
                  <span>🗑️ ${escapeHtml(gt('gestorTrabalhadores.deleteShortBtn', {}, locale))}</span>
                </button>
                <button type="button" class="btn btn-primary" id="btn-salvar-topo" style="display: inline-flex; align-items: center; gap: 0.4rem;">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                  <span>${escapeHtml(gt('gestorTrabalhadores.saveRecordBtn', {}, locale))}</span>
                </button>
              </div>
            </div>

            <!-- Avisos e Feedback -->
            <div id="form-error" class="alert alert-error" style="display: none; margin-bottom: 1.25rem;"></div>
            <div id="form-success" class="alert alert-success" style="display: none; margin-bottom: 1.25rem;"></div>

            <!-- Formulário da Ficha -->
            <form id="form-trabalhador" autocomplete="off">
              <input type="hidden" id="trab-id" value="" />

              <!-- SEÇÃO 1: Identificação Pessoal -->
              <div class="rirekisho-card">
                <div class="rirekisho-card-header">
                  <h2 class="rirekisho-card-title">
                    <span>👤</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.sec1Title', {}, locale))}</span>
                    <span class="rirekisho-card-subtitle">${escapeHtml(gt('gestorTrabalhadores.sec1Sub', {}, locale))}</span>
                  </h2>
                  <span class="rirekisho-pill">${escapeHtml(gt('gestorTrabalhadores.sec1Pill', {}, locale))}</span>
                </div>

                <div class="form-grid-3" style="margin-bottom: 1rem;">
                  <div class="form-group">
                    <label for="trab-codigo">${escapeHtml(gt('gestorTrabalhadores.fieldWorkerId', {}, locale))}</label>
                    <input type="text" id="trab-codigo" placeholder="0001" readonly style="font-family: monospace; font-weight: 700; color: var(--color-primary); background: var(--color-bg); cursor: not-allowed;" title="${escapeHtml(gt('gestorTrabalhadores.fieldWorkerIdTitle', {}, locale))}" />
                  </div>
                  <div class="form-group">
                    <label for="trab-nome-alfabeto">${escapeHtml(gt('gestorTrabalhadores.fieldFullNameRomaji', {}, locale))}</label>
                    <input type="text" id="trab-nome-alfabeto" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldFullNameRomajiPh', {}, locale))}" required />
                  </div>
                  <div class="form-group">
                    <label for="trab-nome-kanji">${escapeHtml(gt('gestorTrabalhadores.fieldNameKanji', {}, locale))}</label>
                    <input type="text" id="trab-nome-kanji" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldNameKanjiPh', {}, locale))}" />
                  </div>
                </div>

                <div class="form-grid-4">
                  <div class="form-group">
                    <label for="trab-nome-kana">${escapeHtml(gt('gestorTrabalhadores.fieldNameKana', {}, locale))}</label>
                    <input type="text" id="trab-nome-kana" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldNameKanaPh', {}, locale))}" />
                  </div>
                  <div class="form-group">
                    <label for="trab-nascimento">${escapeHtml(gt('gestorTrabalhadores.fieldBirthDate', {}, locale))}</label>
                    <input type="date" id="trab-nascimento" />
                  </div>
                  <div class="form-group">
                    <label for="trab-genero">${escapeHtml(gt('gestorTrabalhadores.fieldGender', {}, locale))}</label>
                    <select id="trab-genero">
                      ${GENDERS.map(g => `<option value="${escapeHtml(g.value)}">${escapeHtml(g.label)}</option>`).join('')}
                    </select>
                  </div>
                  <div class="form-group">
                    <label for="trab-nacionalidade">${escapeHtml(gt('gestorTrabalhadores.fieldNationality', {}, locale))}</label>
                    <input type="text" id="trab-nacionalidade" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldNationalityPh', {}, locale))}" />
                  </div>
                </div>
              </div>

              <!-- SEÇÃO 2: Endereço no Japão -->
              <div class="rirekisho-card">
                <div class="rirekisho-card-header">
                  <h2 class="rirekisho-card-title">
                    <span>🏡</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.sec2Title', {}, locale))}</span>
                    <span class="rirekisho-card-subtitle">${escapeHtml(gt('gestorTrabalhadores.sec2Sub', {}, locale))}</span>
                  </h2>
                  <span class="rirekisho-pill">${escapeHtml(gt('gestorTrabalhadores.sec2Pill', {}, locale))}</span>
                </div>

                <div class="form-grid-3" style="margin-bottom: 1rem;">
                  <div class="form-group">
                    <label for="trab-cep">${escapeHtml(gt('gestorTrabalhadores.fieldPostalCode', {}, locale))}</label>
                    <input type="text" id="trab-cep" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldPostalCodePh', {}, locale))}" maxlength="9" />
                  </div>
                  <div class="form-group">
                    <label for="trab-provincia">${escapeHtml(gt('gestorTrabalhadores.fieldPrefecture', {}, locale))}</label>
                    <select id="trab-provincia">
                      <option value="">${escapeHtml(gt('gestorTrabalhadores.selectPrefecture', {}, locale))}</option>
                      ${PROVINCES.map(p => `<option value="${escapeHtml(p.value)}">${escapeHtml(p.label)}</option>`).join('')}
                    </select>
                  </div>
                  <div class="form-group">
                    <label for="trab-cidade">${escapeHtml(gt('gestorTrabalhadores.fieldCity', {}, locale))}</label>
                    <input type="text" id="trab-cidade" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldCityPh', {}, locale))}" />
                  </div>
                </div>

                <div class="form-grid-3">
                  <div class="form-group">
                    <label for="trab-endereco">${escapeHtml(gt('gestorTrabalhadores.fieldAddressComp', {}, locale))}</label>
                    <input type="text" id="trab-endereco" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldAddressCompPh', {}, locale))}" />
                  </div>
                  <div class="form-group">
                    <label for="trab-telefone">${escapeHtml(gt('gestorTrabalhadores.fieldPhone', {}, locale))}</label>
                    <input type="tel" id="trab-telefone" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldPhonePh', {}, locale))}" />
                  </div>
                  <div class="form-group">
                    <label for="trab-email">${escapeHtml(gt('gestorTrabalhadores.fieldEmail', {}, locale))}</label>
                    <input type="email" id="trab-email" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldEmailPh', {}, locale))}" />
                  </div>
                </div>
              </div>

              <!-- SEÇÃO 3: Status de Residência & Documentação Fiscal -->
              <div class="rirekisho-card">
                <div class="rirekisho-card-header">
                  <h2 class="rirekisho-card-title">
                    <span>🪪</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.sec3Title', {}, locale))}</span>
                    <span class="rirekisho-card-subtitle">${escapeHtml(gt('gestorTrabalhadores.sec3Sub', {}, locale))}</span>
                  </h2>
                  <span class="rirekisho-pill">${escapeHtml(gt('gestorTrabalhadores.sec3Pill', {}, locale))}</span>
                </div>

                <div class="form-grid-3" style="margin-bottom: 1rem;">
                  <div class="form-group">
                    <label for="trab-visto">${escapeHtml(gt('gestorTrabalhadores.fieldVisaStatus', {}, locale))}</label>
                    <select id="trab-visto">
                      <option value="">${escapeHtml(gt('gestorTrabalhadores.selectVisa', {}, locale))}</option>
                      ${VISAS.map(v => `<option value="${escapeHtml(v.value)}">${escapeHtml(v.label)}</option>`).join('')}
                    </select>
                  </div>
                  <div class="form-group">
                    <label for="trab-zairyu">${escapeHtml(gt('gestorTrabalhadores.fieldZairyuNo', {}, locale))}</label>
                    <input type="text" id="trab-zairyu" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldZairyuNoPh', {}, locale))}" maxlength="12" style="text-transform: uppercase; font-family: monospace;" />
                  </div>
                  <div class="form-group">
                    <label for="trab-validade-zairyu">${escapeHtml(gt('gestorTrabalhadores.fieldZairyuExpiry', {}, locale))}</label>
                    <input type="date" id="trab-validade-zairyu" />
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="form-group">
                    <label for="trab-mynumber">${escapeHtml(gt('gestorTrabalhadores.fieldMyNumber', {}, locale))}</label>
                    <input type="text" id="trab-mynumber" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldMyNumberPh', {}, locale))}" maxlength="16" style="font-family: monospace;" />
                  </div>
                  <div class="form-group">
                    <label for="trab-invoice">${escapeHtml(gt('gestorTrabalhadores.fieldInvoiceNo', {}, locale))}</label>
                    <input type="text" id="trab-invoice" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldInvoiceNoPh', {}, locale))}" maxlength="14" style="font-family: monospace;" />
                  </div>
                </div>
              </div>

              <!-- SEÇÃO 4: Licenças, Habilitações & Qualificações no Japão -->
              <div class="rirekisho-card">
                <div class="rirekisho-card-header">
                  <h2 class="rirekisho-card-title">
                    <span>📜</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.sec4Title', {}, locale))}</span>
                    <span class="rirekisho-card-subtitle">${escapeHtml(gt('gestorTrabalhadores.sec4Sub', {}, locale))}</span>
                  </h2>
                  <span class="rirekisho-pill" id="badge-contador-licencas">${escapeHtml(gt('gestorTrabalhadores.licCountMany', { count: 0 }, locale))}</span>
                </div>

                <p style="font-size: 0.85rem; color: var(--color-text-secondary); margin-top: -0.25rem; margin-bottom: 1rem;">
                  ${escapeHtml(gt('gestorTrabalhadores.sec4Desc', {}, locale))}
                </p>

                <!-- Box seletor de licenças -->
                <div class="card" style="background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius-lg); padding: 1rem; margin-bottom: 1.25rem;">
                  <div style="font-size: 0.82rem; font-weight: 700; color: var(--color-text); margin-bottom: 0.75rem; display: flex; align-items: center; gap: 0.5rem;">
                    <span>➕</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.addLicBoxTitle', {}, locale))}</span>
                  </div>

                  <div class="form-grid-3" style="align-items: flex-end; gap: 0.75rem;">
                    <div class="form-group" style="margin: 0;">
                      <label for="select-categoria-licenca" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.step1Category', {}, locale))}</label>
                      <select id="select-categoria-licenca">
                        <option value="">${escapeHtml(gt('gestorTrabalhadores.selectCategory', {}, locale))}</option>
                        ${LICENSE_CATS.map(c => `<option value="${escapeHtml(c.id)}">${c.icon} ${escapeHtml(c.nome)}</option>`).join('')}
                        <option value="personalizado">✏️ ${escapeHtml(gt('gestorTrabalhadores.customLicOption', {}, locale))}</option>
                      </select>
                    </div>

                    <div class="form-group" style="margin: 0;" id="wrap-select-licenca">
                      <label for="select-licenca-predefinida" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.step2Preset', {}, locale))}</label>
                      <select id="select-licenca-predefinida" disabled>
                        <option value="">${escapeHtml(gt('gestorTrabalhadores.selectCategoryFirst', {}, locale))}</option>
                      </select>
                    </div>

                    <div>
                      <button type="button" class="btn btn-primary" id="btn-adicionar-licenca" style="width: 100%; display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; cursor: pointer;">
                        <span>${escapeHtml(gt('gestorTrabalhadores.addToProfileBtn', {}, locale))}</span>
                      </button>
                    </div>
                  </div>

                  <!-- Painel de Licença Personalizada -->
                  <div id="wrap-licenca-customizada" style="display: none; margin-top: 1rem; padding-top: 1rem; border-top: 1px dashed var(--color-border);">
                    <div style="font-size: 0.8rem; font-weight: 600; color: var(--color-primary); margin-bottom: 0.5rem;">
                      ${escapeHtml(gt('gestorTrabalhadores.customLicTitle', {}, locale))}
                    </div>
                    <div class="form-grid-3" style="align-items: flex-end; gap: 0.75rem;">
                      <div class="form-group" style="margin: 0;">
                        <label for="custom-licenca-nome-ja" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.customLicNameJa', {}, locale))}</label>
                        <input type="text" id="custom-licenca-nome-ja" placeholder="${escapeHtml(gt('gestorTrabalhadores.customLicNameJaPh', {}, locale))}" />
                      </div>
                      <div class="form-group" style="margin: 0;">
                        <label for="custom-licenca-nome-pt" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.customLicNameLocal', {}, locale))}</label>
                        <input type="text" id="custom-licenca-nome-pt" placeholder="${escapeHtml(gt('gestorTrabalhadores.customLicNameLocalPh', {}, locale))}" />
                      </div>
                      <div>
                        <button type="button" class="btn btn-primary" id="btn-confirmar-custom-licenca" style="width: 100%;">
                          ${escapeHtml(gt('gestorTrabalhadores.insertLicBtn', {}, locale))}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <!-- Container com as licenças do trabalhador -->
                <div id="container-licencas-adicionadas"></div>
              </div>

              <!-- SEÇÃO 5: Histórico Escolar (Opcional) -->
              <div class="rirekisho-card">
                <div class="rirekisho-card-header">
                  <h2 class="rirekisho-card-title">
                    <span>🎓</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.sec5Title', {}, locale))}</span>
                    <span class="rirekisho-card-subtitle">${escapeHtml(gt('gestorTrabalhadores.sec5Sub', {}, locale))}</span>
                  </h2>
                  <span class="rirekisho-pill" style="background: var(--color-primary-50); color: var(--color-primary); border: 1px solid var(--color-primary-light);">${escapeHtml(gt('gestorTrabalhadores.sec5Pill', {}, locale))}</span>
                </div>

                <p style="font-size: 0.82rem; color: var(--color-text-secondary); margin-bottom: 0.85rem;">
                  ${escapeHtml(gt('gestorTrabalhadores.sec5Desc', {}, locale))}
                </p>

                <div style="background: var(--color-primary-50); border: 1px dashed var(--color-border); border-radius: var(--radius-lg); padding: 0.85rem; margin-bottom: 1rem;">
                  <div class="form-grid-3" style="align-items: flex-end; gap: 0.75rem;">
                    <div class="form-group" style="margin: 0;">
                      <label for="input-escolar-ano" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.eduYearLabel', {}, locale))}</label>
                      <input type="number" id="input-escolar-ano" placeholder="2018" min="1950" max="2100" />
                    </div>
                    <div class="form-group" style="margin: 0;">
                      <label for="input-escolar-mes" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.eduMonthLabel', {}, locale))}</label>
                      <input type="number" id="input-escolar-mes" placeholder="3" min="1" max="12" />
                    </div>
                    <div class="form-group" style="margin: 0;">
                      <label for="input-escolar-texto" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.eduTextLabel', {}, locale))}</label>
                      <input type="text" id="input-escolar-texto" placeholder="${escapeHtml(gt('gestorTrabalhadores.eduTextPh', {}, locale))}" />
                    </div>
                  </div>
                  <div style="margin-top: 0.65rem; text-align: right;">
                    <button type="button" class="btn btn-outline btn-sm" id="btn-adicionar-escolar" style="display: inline-flex; align-items: center; gap: 0.35rem; color: var(--color-primary); border-color: var(--color-primary);">
                      <span>${escapeHtml(gt('gestorTrabalhadores.eduAddBtn', {}, locale))}</span>
                    </button>
                  </div>
                </div>

                <div id="container-historico-escolar"></div>
              </div>

              <!-- SEÇÃO 6: Histórico Profissional Anterior (Opcional) -->
              <div class="rirekisho-card">
                <div class="rirekisho-card-header">
                  <h2 class="rirekisho-card-title">
                    <span>🏢</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.sec6Title', {}, locale))}</span>
                    <span class="rirekisho-card-subtitle">${escapeHtml(gt('gestorTrabalhadores.sec6Sub', {}, locale))}</span>
                  </h2>
                  <span class="rirekisho-pill" style="background: var(--color-primary-50); color: var(--color-primary); border: 1px solid var(--color-primary-light);">${escapeHtml(gt('gestorTrabalhadores.sec6Pill', {}, locale))}</span>
                </div>

                <p style="font-size: 0.82rem; color: var(--color-text-secondary); margin-bottom: 0.85rem;">
                  ${escapeHtml(gt('gestorTrabalhadores.sec6Desc', {}, locale))}
                </p>

                <div style="background: var(--color-primary-50); border: 1px dashed var(--color-border); border-radius: var(--radius-lg); padding: 0.85rem; margin-bottom: 1rem;">
                  <div class="form-grid-3" style="align-items: flex-end; gap: 0.75rem;">
                    <div class="form-group" style="margin: 0;">
                      <label for="input-profissional-ano" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.workYearLabel', {}, locale))}</label>
                      <input type="number" id="input-profissional-ano" placeholder="2020" min="1950" max="2100" />
                    </div>
                    <div class="form-group" style="margin: 0;">
                      <label for="input-profissional-mes" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.workMonthLabel', {}, locale))}</label>
                      <input type="number" id="input-profissional-mes" placeholder="4" min="1" max="12" />
                    </div>
                    <div class="form-group" style="margin: 0;">
                      <label for="input-profissional-texto" style="font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.workTextLabel', {}, locale))}</label>
                      <input type="text" id="input-profissional-texto" placeholder="${escapeHtml(gt('gestorTrabalhadores.workTextPh', {}, locale))}" />
                    </div>
                  </div>
                  <div style="margin-top: 0.65rem; text-align: right;">
                    <button type="button" class="btn btn-outline btn-sm" id="btn-adicionar-profissional" style="display: inline-flex; align-items: center; gap: 0.35rem; color: var(--color-primary); border-color: var(--color-primary);">
                      <span>${escapeHtml(gt('gestorTrabalhadores.workAddBtn', {}, locale))}</span>
                    </button>
                  </div>
                </div>

                <div id="container-historico-profissional"></div>
              </div>

              <!-- SEÇÃO 7: Contrato & Remuneração -->
              <div class="rirekisho-card">
                <div class="rirekisho-card-header">
                  <h2 class="rirekisho-card-title">
                    <span>💼</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.sec7Title', {}, locale))}</span>
                    <span class="rirekisho-card-subtitle">${escapeHtml(gt('gestorTrabalhadores.sec7Sub', {}, locale))}</span>
                  </h2>
                  <span class="rirekisho-pill">${escapeHtml(gt('gestorTrabalhadores.sec7Pill', {}, locale))}</span>
                </div>

                <div class="form-grid-3" style="margin-bottom: 1rem;">
                  <div class="form-group">
                    <label for="trab-contrato">${escapeHtml(gt('gestorTrabalhadores.fieldContractType', {}, locale))}</label>
                    <select id="trab-contrato">
                      ${CONTRACTS.map(c => `<option value="${escapeHtml(c.value)}">${escapeHtml(c.label)}</option>`).join('')}
                    </select>
                  </div>
                  <div class="form-group">
                    <label for="trab-cargo">${escapeHtml(gt('gestorTrabalhadores.fieldRole', {}, locale))}</label>
                    <input type="text" id="trab-cargo" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldRolePh', {}, locale))}" />
                  </div>
                  <div class="form-group">
                    <label for="trab-admissao">${escapeHtml(gt('gestorTrabalhadores.fieldHireDate', {}, locale))}</label>
                    <input type="date" id="trab-admissao" />
                  </div>
                </div>

                <div class="form-grid-3" style="align-items: flex-end;">
                  <div class="form-group">
                    <label for="trab-tipo-calculo">${escapeHtml(gt('gestorTrabalhadores.fieldPayModel', {}, locale))}</label>
                    <select id="trab-tipo-calculo">
                      <option value="por_hora">${escapeHtml(gt('gestorTrabalhadores.payHourly', {}, locale))}</option>
                      <option value="fixo">${escapeHtml(gt('gestorTrabalhadores.payDaily', {}, locale))}</option>
                    </select>
                  </div>
                  <div class="form-group">
                    <label for="trab-valor-base">${escapeHtml(gt('gestorTrabalhadores.fieldBaseValue', {}, locale))}</label>
                    <div class="input-addon-wrapper">
                      <span class="input-addon-prefix">¥</span>
                      <input type="number" id="trab-valor-base" step="1" min="0" placeholder="0" style="font-weight: 700; color: var(--color-success);" />
                      <span class="input-addon-suffix" id="label-tipo-taxa">${escapeHtml(gt('gestorTrabalhadores.rateHourFormSuffix', {}, locale))}</span>
                    </div>
                  </div>
                  <div class="form-group" style="padding-bottom: 0.5rem;">
                    <label class="checkbox-label">
                      <input type="checkbox" id="trab-ativo" checked />
                      <span style="font-weight: 600; color: var(--color-text);">${escapeHtml(gt('gestorTrabalhadores.fieldActiveWorker', {}, locale))}</span>
                    </label>
                  </div>
                </div>
              </div>

              <!-- SEÇÃO 8: Conta Bancária no Japão -->
              <div class="rirekisho-card">
                <div class="rirekisho-card-header">
                  <h2 class="rirekisho-card-title">
                    <span>🏦</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.sec8Title', {}, locale))}</span>
                    <span class="rirekisho-card-subtitle">${escapeHtml(gt('gestorTrabalhadores.sec8Sub', {}, locale))}</span>
                  </h2>
                  <span class="rirekisho-pill">${escapeHtml(gt('gestorTrabalhadores.sec8Pill', {}, locale))}</span>
                </div>

                <div class="form-grid-3" style="margin-bottom: 1rem;">
                  <div class="form-group">
                    <label for="trab-banco-nome">${escapeHtml(gt('gestorTrabalhadores.fieldBankName', {}, locale))}</label>
                    <input type="text" id="trab-banco-nome" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldBankNamePh', {}, locale))}" />
                  </div>
                  <div class="form-group">
                    <label for="trab-banco-agencia">${escapeHtml(gt('gestorTrabalhadores.fieldBankBranch', {}, locale))}</label>
                    <input type="text" id="trab-banco-agencia" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldBankBranchPh', {}, locale))}" />
                  </div>
                  <div class="form-group">
                    <label for="trab-banco-tipo">${escapeHtml(gt('gestorTrabalhadores.fieldBankAccountType', {}, locale))}</label>
                    <select id="trab-banco-tipo">
                      ${BANK_TYPES.map(b => `<option value="${escapeHtml(b.value)}">${escapeHtml(b.label)}</option>`).join('')}
                    </select>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="form-group">
                    <label for="trab-banco-conta">${escapeHtml(gt('gestorTrabalhadores.fieldBankAccountNo', {}, locale))}</label>
                    <input type="text" id="trab-banco-conta" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldBankAccountNoPh', {}, locale))}" maxlength="8" style="font-family: monospace;" />
                  </div>
                  <div class="form-group">
                    <label for="trab-banco-titular">${escapeHtml(gt('gestorTrabalhadores.fieldBankHolder', {}, locale))}</label>
                    <input type="text" id="trab-banco-titular" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldBankHolderPh', {}, locale))}" />
                  </div>
                </div>
              </div>

              <!-- SEÇÃO 9: Contato de Emergência -->
              <div class="rirekisho-card">
                <div class="rirekisho-card-header">
                  <h2 class="rirekisho-card-title">
                    <span>🚨</span>
                    <span>${escapeHtml(gt('gestorTrabalhadores.sec9Title', {}, locale))}</span>
                    <span class="rirekisho-card-subtitle">${escapeHtml(gt('gestorTrabalhadores.sec9Sub', {}, locale))}</span>
                  </h2>
                  <span class="rirekisho-pill">${escapeHtml(gt('gestorTrabalhadores.sec9Pill', {}, locale))}</span>
                </div>

                <div class="form-grid-3" style="margin-bottom: 1rem;">
                  <div class="form-group">
                    <label for="trab-emergencia-nome">${escapeHtml(gt('gestorTrabalhadores.fieldEmergencyName', {}, locale))}</label>
                    <input type="text" id="trab-emergencia-nome" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldEmergencyNamePh', {}, locale))}" />
                  </div>
                  <div class="form-group">
                    <label for="trab-emergencia-parentesco">${escapeHtml(gt('gestorTrabalhadores.fieldEmergencyRelation', {}, locale))}</label>
                    <input type="text" id="trab-emergencia-parentesco" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldEmergencyRelationPh', {}, locale))}" />
                  </div>
                  <div class="form-group">
                    <label for="trab-emergencia-telefone">${escapeHtml(gt('gestorTrabalhadores.fieldEmergencyPhone', {}, locale))}</label>
                    <input type="tel" id="trab-emergencia-telefone" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldEmergencyPhonePh', {}, locale))}" />
                  </div>
                </div>

                <div class="form-group">
                  <label for="trab-observacoes">${escapeHtml(gt('gestorTrabalhadores.fieldNotes', {}, locale))}</label>
                  <textarea id="trab-observacoes" rows="3" placeholder="${escapeHtml(gt('gestorTrabalhadores.fieldNotesPh', {}, locale))}"></textarea>
                </div>
              </div>

              <!-- Botões de Ação Inferiores -->
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.85rem; padding-top: 1rem; border-top: 1px solid var(--color-border); margin-bottom: 2rem; flex-wrap: wrap;">
                <div>
                  <button type="button" class="btn btn-outline" id="btn-excluir-trabalhador-form-bottom" style="display: none; align-items: center; gap: 0.45rem; border-color: var(--color-error); color: var(--color-error);" title="${escapeHtml(gt('gestorTrabalhadores.deleteWorkerTitle', {}, locale))}">
                    <span>🗑️ ${escapeHtml(gt('gestorTrabalhadores.deleteWorkerBtn', {}, locale))}</span>
                  </button>
                </div>
                <div style="display: flex; gap: 0.85rem; flex-wrap: wrap;">
                  <button type="button" class="btn btn-outline btn-cancel-action" style="min-width: 120px;">${escapeHtml(gt('gestorTrabalhadores.cancel', {}, locale))}</button>
                  <button type="button" class="btn btn-outline" id="btn-export-rirekisho-bottom" style="display: inline-flex; align-items: center; gap: 0.45rem; border-color: var(--color-primary); color: var(--color-primary);" title="${escapeHtml(gt('gestorTrabalhadores.exportRirekishoTitle', {}, locale))}">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>
                    <span>${escapeHtml(gt('gestorTrabalhadores.exportRirekishoBtn', {}, locale))}</span>
                  </button>
                  <button type="submit" class="btn btn-primary" id="btn-salvar-form" style="min-width: 180px; display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem;">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                    <span>${escapeHtml(gt('gestorTrabalhadores.saveRecordBtn', {}, locale))}</span>
                  </button>
                </div>
              </div>
            </form>

          </div>

          <!-- ======================================================== -->
          <!-- MODAL DE EXPORTAÇÃO DE CURRÍCULO JAPONÊS (JIS A4)        -->
          <!-- ======================================================== -->
          <div id="modal-exportar-rirekisho" class="modal-overlay" style="display: none; position: fixed; inset: 0; background: rgba(15, 23, 42, 0.45); z-index: 10000; align-items: center; justify-content: center; backdrop-filter: blur(12px) saturate(160%); -webkit-backdrop-filter: blur(12px) saturate(160%); padding: 1rem;">
            <div class="modal-content" style="width: 100%; max-width: 680px; max-height: 90vh; overflow-y: auto; padding: 1.5rem; background: var(--color-surface); backdrop-filter: blur(24px) saturate(190%); -webkit-backdrop-filter: blur(24px) saturate(190%); border: 1px solid var(--color-border); border-radius: var(--radius-xl); color: var(--color-text); box-shadow: var(--shadow-xl);">

              <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 1rem; border-bottom: 1px solid var(--color-border); padding-bottom: 0.75rem;">
                <div>
                  <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                    <h2 style="font-size: 1.25rem; font-weight: 700; margin: 0; color: var(--color-text);">
                      📄 ${escapeHtml(gt('gestorTrabalhadores.modalRirTitle', {}, locale))}
                    </h2>
                    <span style="background: var(--color-primary); color: #ffffff; font-size: 0.72rem; padding: 2px 10px; border-radius: 999px; font-weight: 700; letter-spacing: 0.05em;">${escapeHtml(gt('gestorTrabalhadores.modalRirPagesBadge', {}, locale))}</span>
                  </div>
                  <p style="font-size: 0.82rem; color: var(--color-text-muted); margin-top: 0.25rem;">
                    ${escapeHtml(gt('gestorTrabalhadores.modalRirSubtitle', {}, locale))}
                  </p>
                </div>
                <button type="button" id="btn-fechar-modal-rirekisho" style="background: none; border: none; color: var(--color-text-muted); font-size: 1.25rem; cursor: pointer; padding: 0.25rem;">✕</button>
              </div>

              <!-- Opção de Tradução para Japonês Polido -->
              <div style="background: var(--color-primary-50); border: 1.5px solid var(--color-primary-light); border-radius: var(--radius-lg); padding: 1rem; margin-bottom: 1.25rem;">
                <label style="display: flex; align-items: flex-start; gap: 0.75rem; cursor: pointer;">
                  <input type="checkbox" id="chk-traduzir-japones" checked style="width: 1.15rem; height: 1.15rem; margin-top: 2px; accent-color: var(--color-primary);" />
                  <div>
                    <div style="font-weight: 700; color: var(--color-primary); font-size: 0.95rem;">
                      ${escapeHtml(gt('gestorTrabalhadores.modalRirTranslateTitle', {}, locale))}
                    </div>
                    <div style="font-size: 0.8rem; color: var(--color-text-secondary); margin-top: 0.25rem; line-height: 1.45;">
                      ${escapeHtml(gt('gestorTrabalhadores.modalRirTranslateDesc', {}, locale))}
                    </div>
                  </div>
                </label>
              </div>

              <!-- Formulário de Revisão e Ajuste Fino -->
              <div style="display: flex; flex-direction: column; gap: 0.85rem;">
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem;">
                  <div>
                    <label style="font-size: 0.78rem; color: var(--color-text); font-weight: 600; display: block; margin-bottom: 0.3rem;">${escapeHtml(gt('gestorTrabalhadores.modalRirName', {}, locale))}</label>
                    <input type="text" id="modal-rir-nome" class="admin-field-input" style="width: 100%; font-size: 0.88rem;" />
                  </div>
                  <div>
                    <label style="font-size: 0.78rem; color: var(--color-text); font-weight: 600; display: block; margin-bottom: 0.3rem;">${escapeHtml(gt('gestorTrabalhadores.modalRirFurigana', {}, locale))}</label>
                    <input type="text" id="modal-rir-furigana" class="admin-field-input" style="width: 100%; font-size: 0.88rem;" />
                  </div>
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem;">
                  <div>
                    <label style="font-size: 0.78rem; color: var(--color-text); font-weight: 600; display: block; margin-bottom: 0.3rem;">${escapeHtml(gt('gestorTrabalhadores.modalRirCargo', {}, locale))}</label>
                    <input type="text" id="modal-rir-cargo" class="admin-field-input" style="width: 100%; font-size: 0.88rem;" />
                  </div>
                  <div>
                    <label style="font-size: 0.78rem; color: var(--color-text); font-weight: 600; display: block; margin-bottom: 0.3rem;">${escapeHtml(gt('gestorTrabalhadores.modalRirCommute', {}, locale))}</label>
                    <div style="display: flex; align-items: center; gap: 0.45rem;">
                      <input type="number" id="modal-rir-comutacao-horas" value="0" min="0" max="12" class="admin-field-input" style="width: 65px; padding: 0.45rem; text-align: center; font-weight: 600;" />
                      <span style="font-size: 0.82rem; color: var(--color-text-secondary); font-weight: 600;">${escapeHtml(gt('gestorTrabalhadores.modalRirHourUnit', {}, locale))}</span>
                      <input type="number" id="modal-rir-comutacao-min" value="45" min="0" max="59" class="admin-field-input" style="width: 65px; padding: 0.45rem; text-align: center; font-weight: 600;" />
                      <span style="font-size: 0.82rem; color: var(--color-text-secondary); font-weight: 600;">${escapeHtml(gt('gestorTrabalhadores.modalRirMinUnit', {}, locale))}</span>
                    </div>
                  </div>
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 0.75rem;">
                  <div>
                    <label style="font-size: 0.78rem; color: var(--color-text); font-weight: 600; display: block; margin-bottom: 0.3rem;">${escapeHtml(gt('gestorTrabalhadores.modalRirDependents', {}, locale))}</label>
                    <input type="number" id="modal-rir-dependentes" value="0" min="0" class="admin-field-input" style="width: 100%; font-size: 0.88rem;" />
                  </div>
                  <div>
                    <label style="font-size: 0.78rem; color: var(--color-text); font-weight: 600; display: block; margin-bottom: 0.3rem;">${escapeHtml(gt('gestorTrabalhadores.modalRirSpouse', {}, locale))}</label>
                    <select id="modal-rir-conjuge" class="admin-field-select" style="width: 100%; font-size: 0.88rem;">
                      <option value="nao">${escapeHtml(gt('gestorTrabalhadores.optNo', {}, locale))}</option>
                      <option value="sim">${escapeHtml(gt('gestorTrabalhadores.optYes', {}, locale))}</option>
                    </select>
                  </div>
                  <div>
                    <label style="font-size: 0.78rem; color: var(--color-text); font-weight: 600; display: block; margin-bottom: 0.3rem;">${escapeHtml(gt('gestorTrabalhadores.modalRirSpouseSupport', {}, locale))}</label>
                    <select id="modal-rir-obrigacao" class="admin-field-select" style="width: 100%; font-size: 0.88rem;">
                      <option value="nao">${escapeHtml(gt('gestorTrabalhadores.optNo', {}, locale))}</option>
                      <option value="sim">${escapeHtml(gt('gestorTrabalhadores.optYes', {}, locale))}</option>
                    </select>
                  </div>
                </div>

                <!-- Painel Informativo de Dados Reais de Histórico Escolar & Profissional -->
                <div style="background: var(--color-primary-50); border: 1px solid var(--color-border); border-radius: var(--radius-lg); padding: 0.75rem;">
                  <div style="font-size: 0.78rem; font-weight: 600; color: var(--color-text); margin-bottom: 0.35rem; display: flex; align-items: center; justify-content: space-between;">
                    <span>${escapeHtml(gt('gestorTrabalhadores.modalRirHistoryTitle', {}, locale))}</span>
                    <span style="font-size: 0.72rem; color: var(--color-primary); font-weight: normal;">${escapeHtml(gt('gestorTrabalhadores.modalRirHistoryBadge', {}, locale))}</span>
                  </div>
                  <div id="modal-rir-historico-preview" style="font-size: 0.82rem; color: var(--color-text-secondary); line-height: 1.45;">
                    <!-- Preenchido dinamicamente via JS com base nos dados individuais reais -->
                  </div>
                </div>

                <div>
                  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.3rem; gap: 0.5rem; flex-wrap: wrap;">
                    <label style="font-size: 0.78rem; color: var(--color-text); font-weight: 600;">
                      ${escapeHtml(gt('gestorTrabalhadores.modalRirMotivation', {}, locale))}
                    </label>
                    <div style="display: flex; gap: 0.75rem;">
                      <button type="button" id="btn-modal-gemini-ai" style="background: none; border: none; color: var(--color-primary); font-size: 0.78rem; font-weight: 600; cursor: pointer; text-decoration: underline;">
                        ${escapeHtml(gt('gestorTrabalhadores.modalRirAiBtn', {}, locale))}
                      </button>
                      <button type="button" id="btn-modal-regenerar-motivacao" style="background: none; border: none; color: var(--color-text-muted); font-size: 0.78rem; cursor: pointer; text-decoration: underline;">
                        ${escapeHtml(gt('gestorTrabalhadores.modalRirResetBtn', {}, locale))}
                      </button>
                    </div>
                  </div>
                  <textarea id="modal-rir-motivacao" rows="4" class="admin-field-input" style="width: 100%; padding: 0.65rem; font-size: 0.85rem; line-height: 1.45; resize: vertical;"></textarea>
                  <div id="modal-gemini-status" style="display: none; font-size: 0.75rem; color: var(--color-primary); margin-top: 0.25rem; font-weight: 500;"></div>
                </div>

                <div>
                  <label style="font-size: 0.78rem; color: var(--color-text); font-weight: 600; display: block; margin-bottom: 0.3rem;">
                    ${escapeHtml(gt('gestorTrabalhadores.modalRirWishes', {}, locale))}
                  </label>
                  <input type="text" id="modal-rir-desejos" value="貴社の規定に従います。" class="admin-field-input" style="width: 100%; font-size: 0.88rem;" />
                </div>
              </div>

              <!-- Botões de Ação do Modal -->
              <div style="display: flex; justify-content: flex-end; gap: 0.75rem; margin-top: 1.5rem; padding-top: 1rem; border-top: 1px solid var(--color-border);">
                <button type="button" class="btn btn-outline" id="btn-cancelar-modal-rirekisho">${escapeHtml(gt('gestorTrabalhadores.cancel', {}, locale))}</button>
                <button type="button" class="btn btn-primary" id="btn-gerar-pdf-rirekisho" style="display: inline-flex; align-items: center; gap: 0.5rem; background: var(--color-primary); border-color: var(--color-primary); color: #ffffff; font-weight: 600;">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>
                  <span>${escapeHtml(gt('gestorTrabalhadores.modalRirGenerateBtn', {}, locale))}</span>
                </button>
              </div>

            </div>
          </div>

        </div>
      </main>
    </div>
  `;

  bindSidebarEvents(() => renderGestorTrabalhadores(app));

  // Helper de renderização das linhas da tabela
  function renderWorkerRows(lista) {
    if (!lista || lista.length === 0) {
      return `
        <tr>
          <td colspan="7" style="text-align: center; padding: 3rem 1.5rem; color: var(--color-text-secondary);">
            <div style="font-size: 2.2rem; margin-bottom: 0.5rem; opacity: 0.85;">📋</div>
            <div style="font-size: 1.05rem; font-weight: 600; color: var(--color-text); margin-bottom: 0.25rem;">${escapeHtml(gt('gestorTrabalhadores.emptyTitle', {}, locale))}</div>
            <div style="font-size: 0.85rem; color: var(--color-text-secondary); max-width: 480px; margin: 0 auto 1.25rem;">
              ${escapeHtml(gt('gestorTrabalhadores.emptyDesc', {}, locale))}
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="btn-empty-novo-trabalhador" style="display: inline-flex; align-items: center; gap: 0.4rem;">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              <span>${escapeHtml(gt('gestorTrabalhadores.emptyCta', {}, locale))}</span>
            </button>
          </td>
        </tr>
      `;
    }

    return lista.map(t => {
      let visaStatus = '';
      if (t.validade_zairyu) {
        const expDate = new Date(t.validade_zairyu);
        const diffDays = Math.ceil((expDate - new Date()) / (1000 * 60 * 60 * 24));
        const formattedExpiry = !isNaN(expDate.getTime()) ? expDate.toLocaleDateString(intlLocale) : t.validade_zairyu;
        if (diffDays < 0) {
          visaStatus = `<span style="color: var(--color-error); font-weight: 700; font-size: 0.75rem;">⚠️ ${escapeHtml(gt('gestorTrabalhadores.visaExpired', { date: formattedExpiry }, locale))}</span>`;
        } else if (diffDays <= 60) {
          visaStatus = `<span style="color: var(--color-warning); font-weight: 700; font-size: 0.75rem;">⚠️ ${escapeHtml(gt('gestorTrabalhadores.visaExpiresIn', { days: diffDays }, locale))}</span>`;
        } else {
          visaStatus = `<span style="color: var(--color-success); font-size: 0.75rem;">${escapeHtml(gt('gestorTrabalhadores.visaUntil', { date: formattedExpiry }, locale))}</span>`;
        }
      }

      return `
        <tr class="worker-row-clickable" data-worker-id="${t.id}" title="${escapeHtml(gt('gestorTrabalhadores.rowClickTitle', { name: t.nome_alfabeto }, locale))}">
          <td><span class="badge-worker-id">${escapeHtml(t.codigo_trabalhador)}</span></td>
          <td>
            <div style="font-weight: 600; color: var(--color-text);">${escapeHtml(t.nome_alfabeto)}</div>
            ${t.nome_kanji ? `<div style="font-size: 0.75rem; color: var(--color-text-secondary);">${escapeHtml(t.nome_kanji)} ${t.nome_kana ? `(${escapeHtml(t.nome_kana)})` : ''}</div>` : ''}
            ${Array.isArray(t.qualificacoes_licencas) && t.qualificacoes_licencas.length > 0 ? `
              <div style="display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px;">
                ${t.qualificacoes_licencas.slice(0, 3).map(l => {
                  const licLabel = formatLicenseLabel(l, locale);
                  return `<span class="badge-mini-licenca" title="${escapeHtml(licLabel)}"><span class="lic-nome-full">${escapeHtml(licLabel)}</span><span class="lic-nome-short">${escapeHtml(licLabel.split(' ')[0])}</span></span>`;
                }).join('')}
                ${t.qualificacoes_licencas.length > 3 ? `<span class="badge-mini-licenca" style="background: var(--color-primary-50); color: var(--color-text-secondary); border: 1px solid var(--color-border);">+${t.qualificacoes_licencas.length - 3}</span>` : ''}
              </div>
            ` : ''}
          </td>
          <td>
            <div style="font-size: 0.8rem; color: var(--color-text-secondary);">${escapeHtml(formatVisaLabel(t.tipo_visto, locale))}</div>
            ${visaStatus}
          </td>
          <td>
            <div style="font-size: 0.8rem; font-weight: 500;">${escapeHtml(formatContractLabel(t.tipo_contrato, locale))}</div>
            <div style="font-size: 0.75rem; color: var(--color-text-secondary);">${escapeHtml(t.cargo_funcao || '—')}</div>
          </td>
          <td class="col-num">
            ${t.tipo_calculo === 'fixo' ? `¥${(t.valor_diario || 0).toLocaleString('ja-JP')}${escapeHtml(gt('gestorTrabalhadores.rateDaySuffix', {}, locale))}` : `¥${(t.valor_hora || 0).toLocaleString('ja-JP')}${escapeHtml(gt('gestorTrabalhadores.rateHourSuffix', {}, locale))}`}
          </td>
          <td style="font-size: 0.8rem; color: var(--color-text-secondary);">
            <div>${escapeHtml(t.telefone || '—')}</div>
            <div style="font-size: 0.72rem; color: var(--color-text-muted);">${escapeHtml(t.email || '')}</div>
          </td>
          <td style="text-align: center;">
            <div style="display: flex; gap: 0.35rem; justify-content: center; align-items: center;">
              <button type="button" class="btn btn-outline btn-rirekisho-worker" data-id="${t.id}" style="font-size: 0.75rem; padding: 3px 6px; border-color: var(--color-primary); color: var(--color-primary);" title="${escapeHtml(gt('gestorTrabalhadores.btnRirekishoTitle', {}, locale))}">
                ${escapeHtml(gt('gestorTrabalhadores.btnRirekisho', {}, locale))}
              </button>
              <button type="button" class="btn btn-outline btn-edit-worker" data-id="${t.id}" style="font-size: 0.75rem; padding: 3px 6px;" title="${escapeHtml(gt('gestorTrabalhadores.btnEditTitle', {}, locale))}">
                ${escapeHtml(gt('gestorTrabalhadores.btnEdit', {}, locale))}
              </button>
              <button type="button" class="btn btn-outline btn-timesheet-worker" data-id="${t.id}" style="font-size: 0.75rem; padding: 3px 6px; border-color: var(--color-primary); color: var(--color-primary);" title="${escapeHtml(gt('gestorTrabalhadores.btnHoursTitle', {}, locale))}">
                ${escapeHtml(gt('gestorTrabalhadores.btnHours', {}, locale))}
              </button>
              <button type="button" class="btn btn-outline btn-delete-worker" data-id="${t.id}" data-name="${escapeHtml(t.nome_alfabeto)}" style="font-size: 0.75rem; padding: 3px 6px; border-color: var(--color-error); color: var(--color-error);" title="${escapeHtml(gt('gestorTrabalhadores.btnDeleteTitle', {}, locale))}">
                🗑️
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  // Elementos das duas visões
  const viewLista = document.getElementById('view-lista-trabalhadores');
  const viewForm = document.getElementById('view-form-trabalhador');
  const form = document.getElementById('form-trabalhador');
  const formError = document.getElementById('form-error');
  const formSuccess = document.getElementById('form-success');
  const formTitle = document.getElementById('form-page-title');
  const formBadge = document.getElementById('form-page-badge');
  const formSubtitle = document.getElementById('form-page-subtitle');

  // --- GERENCIADOR DE LICENÇAS E QUALIFICAÇÕES NO JAPÃO ---
  let trabalhadorLicencas = [];

  const containerLicencas = document.getElementById('container-licencas-adicionadas');
  const badgeContadorLic = document.getElementById('badge-contador-licencas');
  const selCategoriaLic = document.getElementById('select-categoria-licenca');
  const selPresetLic = document.getElementById('select-licenca-predefinida');
  const btnAddLic = document.getElementById('btn-adicionar-licenca');
  const wrapSelectLic = document.getElementById('wrap-select-licenca');
  const wrapCustomLic = document.getElementById('wrap-licenca-customizada');
  const btnConfirmCustomLic = document.getElementById('btn-confirmar-custom-licenca');

  function renderLicencasAdicionadas() {
    if (badgeContadorLic) {
      badgeContadorLic.textContent = trabalhadorLicencas.length === 1
        ? gt('gestorTrabalhadores.licCountOne', {}, locale)
        : gt('gestorTrabalhadores.licCountMany', { count: trabalhadorLicencas.length }, locale);
    }

    if (!containerLicencas) return;

    if (trabalhadorLicencas.length === 0) {
      containerLicencas.innerHTML = `
        <div style="text-align: center; padding: 1.5rem; background: var(--color-bg); border: 1px dashed var(--color-border); border-radius: 8px; color: var(--color-text-secondary); font-size: 0.85rem;">
          <span style="font-size: 1.3rem; display: block; margin-bottom: 0.25rem;">📋</span>
          ${gt('gestorTrabalhadores.licEmptyText', {}, locale)}
        </div>
      `;
      return;
    }

    containerLicencas.innerHTML = trabalhadorLicencas.map((lic) => {
      const catLabel = formatLicenseCategoryName(lic, locale);
      const licTitle = formatLicenseLabel(lic, locale);
      return `
      <div class="licenca-item-card" data-lic-id="${lic.id}">
        <div class="licenca-item-header">
          <div style="display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap;">
            <span class="${lic.personalizado ? 'badge-licenca-custom' : 'badge-licenca-cat'}">
              ${escapeHtml(lic.categoria_icon || '📜')} ${escapeHtml(catLabel)}
            </span>
            <strong style="color: var(--color-text); font-size: 0.92rem;">${escapeHtml(licTitle)}</strong>
          </div>
          <button type="button" class="btn-remove-licenca" data-lic-id="${lic.id}" title="${escapeHtml(gt('gestorTrabalhadores.licRemoveTitle', {}, locale))}">
            ${escapeHtml(gt('gestorTrabalhadores.licRemoveBtn', {}, locale))}
          </button>
        </div>

        <div class="form-grid-5" style="margin-top: 0.5rem; gap: 0.65rem;">
          <div class="form-group" style="margin: 0;">
            <label style="color: var(--color-text-secondary); font-weight: 500;">${escapeHtml(gt('gestorTrabalhadores.licObtainedDate', {}, locale))}</label>
            <input type="date" class="lic-input-data" data-lic-id="${lic.id}" value="${escapeHtml(lic.data_obtencao || '')}" />
          </div>
          <div class="form-group" style="margin: 0;">
            <label style="color: var(--color-text-secondary); font-weight: 500;">${escapeHtml(gt('gestorTrabalhadores.licRegNumber', {}, locale))}</label>
            <input type="text" class="lic-input-registro" data-lic-id="${lic.id}" placeholder="${escapeHtml(gt('gestorTrabalhadores.licRegNumberPh', {}, locale))}" value="${escapeHtml(lic.numero_registro || '')}" style="font-family: monospace;" />
          </div>
          <div class="form-group" style="margin: 0;">
            <label style="color: var(--color-primary); font-weight: 600;">${escapeHtml(gt('gestorTrabalhadores.licComplement', {}, locale))}</label>
            <input type="text" class="lic-input-complemento" data-lic-id="${lic.id}" placeholder="${escapeHtml(gt('gestorTrabalhadores.licComplementPh', {}, locale))}" value="${escapeHtml(lic.complemento || '')}" style="border-color: var(--color-primary);" />
          </div>
          <div class="form-group" style="margin: 0;">
            <label style="color: var(--color-text-secondary); font-weight: 500;">${escapeHtml(gt('gestorTrabalhadores.licIssuer', {}, locale))}</label>
            <input type="text" class="lic-input-orgao" data-lic-id="${lic.id}" placeholder="${escapeHtml(gt('gestorTrabalhadores.licIssuerPh', {}, locale))}" value="${escapeHtml(lic.orgao_emissor || '')}" />
          </div>
          <div class="form-group" style="margin: 0;">
            <label style="color: var(--color-text-secondary); font-weight: 500;">${escapeHtml(gt('gestorTrabalhadores.licExpiry', {}, locale))}</label>
            <input type="date" class="lic-input-validade" data-lic-id="${lic.id}" value="${escapeHtml(lic.validade || '')}" />
          </div>
        </div>
      </div>
    `;
    }).join('');
  }

  // --- GERENCIADOR DE HISTÓRICO ESCOLAR E PROFISSIONAL ---
  let trabalhadorHistoricoEscolar = [];
  let trabalhadorHistoricoProfissional = [];

  const containerEscolar = document.getElementById('container-historico-escolar');
  const containerProfissional = document.getElementById('container-historico-profissional');
  const btnAddEscolar = document.getElementById('btn-adicionar-escolar');
  const btnAddProfissional = document.getElementById('btn-adicionar-profissional');

  function formatHistoryDate(item) {
    if (locale === 'jp') {
      return `${item.ano ? escapeHtml(String(item.ano)) + '年' : ''} ${item.mes ? escapeHtml(String(item.mes)) + '月' : ''}`.trim();
    }
    if (item.ano && item.mes) {
      return `${escapeHtml(String(item.ano))}/${escapeHtml(String(item.mes).padStart(2, '0'))}`;
    }
    return item.ano ? escapeHtml(String(item.ano)) : (item.mes ? escapeHtml(String(item.mes)) : '');
  }

  function renderHistoricoEscolar() {
    if (!containerEscolar) return;
    if (trabalhadorHistoricoEscolar.length === 0) {
      containerEscolar.innerHTML = `
        <div style="text-align: center; padding: 0.85rem; background: var(--color-bg); border: 1px dashed var(--color-border); border-radius: 8px; color: var(--color-text-secondary); font-size: 0.82rem;">
          ${gt('gestorTrabalhadores.eduEmpty', {}, locale)}
        </div>
      `;
      return;
    }

    containerEscolar.innerHTML = trabalhadorHistoricoEscolar.map((item, idx) => `
      <div class="historico-item-card" data-idx="${idx}" style="display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.6rem 0.85rem; background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius-md); margin-bottom: 0.5rem;">
        <div style="display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; flex: 1;">
          <span style="font-family: monospace; font-weight: 700; color: var(--color-primary); font-size: 0.85rem;">
            ${formatHistoryDate(item)}
          </span>
          <span style="color: var(--color-text); font-weight: 500; font-size: 0.85rem;">${escapeHtml(item.texto || '')}</span>
        </div>
        <button type="button" class="btn-remove-escolar" data-idx="${idx}" style="background: none; border: none; color: var(--color-error); font-size: 0.8rem; cursor: pointer; padding: 2px 6px;">
          ${escapeHtml(gt('gestorTrabalhadores.licRemoveBtn', {}, locale))}
        </button>
      </div>
    `).join('');
  }

  function renderHistoricoProfissional() {
    if (!containerProfissional) return;
    if (trabalhadorHistoricoProfissional.length === 0) {
      containerProfissional.innerHTML = `
        <div style="text-align: center; padding: 0.85rem; background: var(--color-bg); border: 1px dashed var(--color-border); border-radius: 8px; color: var(--color-text-secondary); font-size: 0.82rem;">
          ${gt('gestorTrabalhadores.workEmpty', {}, locale)}
        </div>
      `;
      return;
    }

    containerProfissional.innerHTML = trabalhadorHistoricoProfissional.map((item, idx) => `
      <div class="historico-item-card" data-idx="${idx}" style="display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.6rem 0.85rem; background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius-md); margin-bottom: 0.5rem;">
        <div style="display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; flex: 1;">
          <span style="font-family: monospace; font-weight: 700; color: var(--color-primary); font-size: 0.85rem;">
            ${formatHistoryDate(item)}
          </span>
          <span style="color: var(--color-text); font-weight: 500; font-size: 0.85rem;">${escapeHtml(item.texto || '')}</span>
        </div>
        <button type="button" class="btn-remove-profissional" data-idx="${idx}" style="background: none; border: none; color: var(--color-error); font-size: 0.8rem; cursor: pointer; padding: 2px 6px;">
          ${escapeHtml(gt('gestorTrabalhadores.licRemoveBtn', {}, locale))}
        </button>
      </div>
    `).join('');
  }

  // Eventos de adição e remoção de histórico escolar
  btnAddEscolar?.addEventListener('click', () => {
    const ano = document.getElementById('input-escolar-ano')?.value?.trim();
    const mes = document.getElementById('input-escolar-mes')?.value?.trim();
    const texto = document.getElementById('input-escolar-texto')?.value?.trim();

    if (!texto && !ano) {
      alert(gt('gestorTrabalhadores.alertEduRequired', {}, locale));
      return;
    }

    trabalhadorHistoricoEscolar.push({ ano, mes, texto });
    renderHistoricoEscolar();

    const inAno = document.getElementById('input-escolar-ano');
    const inMes = document.getElementById('input-escolar-mes');
    const inTxt = document.getElementById('input-escolar-texto');
    if (inAno) inAno.value = '';
    if (inMes) inMes.value = '';
    if (inTxt) inTxt.value = '';
  });

  containerEscolar?.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-remove-escolar');
    if (btn) {
      const idx = parseInt(btn.dataset.idx, 10);
      if (!isNaN(idx)) {
        trabalhadorHistoricoEscolar.splice(idx, 1);
        renderHistoricoEscolar();
      }
    }
  });

  // Eventos de adição e remoção de histórico profissional
  btnAddProfissional?.addEventListener('click', () => {
    const ano = document.getElementById('input-profissional-ano')?.value?.trim();
    const mes = document.getElementById('input-profissional-mes')?.value?.trim();
    const texto = document.getElementById('input-profissional-texto')?.value?.trim();

    if (!texto && !ano) {
      alert(gt('gestorTrabalhadores.alertWorkRequired', {}, locale));
      return;
    }

    trabalhadorHistoricoProfissional.push({ ano, mes, texto });
    renderHistoricoProfissional();

    const inAno = document.getElementById('input-profissional-ano');
    const inMes = document.getElementById('input-profissional-mes');
    const inTxt = document.getElementById('input-profissional-texto');
    if (inAno) inAno.value = '';
    if (inMes) inMes.value = '';
    if (inTxt) inTxt.value = '';
  });

  containerProfissional?.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-remove-profissional');
    if (btn) {
      const idx = parseInt(btn.dataset.idx, 10);
      if (!isNaN(idx)) {
        trabalhadorHistoricoProfissional.splice(idx, 1);
        renderHistoricoProfissional();
      }
    }
  });

  // Limpa rigorosamente todos os campos do formulário para um novo cadastro
  function limparFormularioTrabalhador() {
    if (form) form.reset();

    const idsParaLimpar = [
      'trab-id',
      'trab-nome-alfabeto',
      'trab-nome-kanji',
      'trab-nome-kana',
      'trab-nascimento',
      'trab-cep',
      'trab-provincia',
      'trab-cidade',
      'trab-endereco',
      'trab-telefone',
      'trab-email',
      'trab-visto',
      'trab-zairyu',
      'trab-validade-zairyu',
      'trab-mynumber',
      'trab-invoice',
      'trab-cargo',
      'trab-admissao',
      'trab-valor-base',
      'trab-banco-nome',
      'trab-banco-agencia',
      'trab-banco-conta',
      'trab-banco-titular',
      'trab-emergencia-nome',
      'trab-emergencia-parentesco',
      'trab-emergencia-telefone',
      'trab-observacoes'
    ];

    idsParaLimpar.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });

    // Código do próximo trabalhador gerado automaticamente (0001, 0002, 0003...)
    const trabCodigo = document.getElementById('trab-codigo');
    if (trabCodigo) {
      trabCodigo.value = gerarProximoIdTrabalhador(trabalhadores);
      trabCodigo.readOnly = true;
    }

    // Valores padrão mínimos e limpos
    const trabGenero = document.getElementById('trab-genero');
    if (trabGenero) trabGenero.value = 'Masculino';

    const trabNacionalidade = document.getElementById('trab-nacionalidade');
    if (trabNacionalidade) trabNacionalidade.value = gt('gestorTrabalhadores.fieldNationalityDefault', {}, locale);

    const trabContrato = document.getElementById('trab-contrato');
    if (trabContrato) trabContrato.value = '業務委託';

    const trabTipoCalculo = document.getElementById('trab-tipo-calculo');
    if (trabTipoCalculo) trabTipoCalculo.value = 'por_hora';

    const trabBancoTipo = document.getElementById('trab-banco-tipo');
    if (trabBancoTipo) trabBancoTipo.value = '普通';

    const trabAtivo = document.getElementById('trab-ativo');
    if (trabAtivo) trabAtivo.checked = true;

    const lbl = document.getElementById('label-tipo-taxa');
    if (lbl) lbl.textContent = gt('gestorTrabalhadores.rateHourFormSuffix', {}, locale);

    trabalhadorLicencas = [];
    renderLicencasAdicionadas();

    trabalhadorHistoricoEscolar = [];
    renderHistoricoEscolar();

    trabalhadorHistoricoProfissional = [];
    renderHistoricoProfissional();
  }

  // Alterna para visualização do formulário
  function openFormView(worker = null) {
    formError.style.display = 'none';
    formSuccess.style.display = 'none';
    limparFormularioTrabalhador();

    const btnDelTopo = document.getElementById('btn-excluir-trabalhador-form-topo');
    const btnDelBottom = document.getElementById('btn-excluir-trabalhador-form-bottom');

    if (worker) {
      if (btnDelTopo) btnDelTopo.style.display = 'inline-flex';
      if (btnDelBottom) btnDelBottom.style.display = 'inline-flex';

      formTitle.textContent = gt('gestorTrabalhadores.formEditTitle', { code: worker.codigo_trabalhador, name: worker.nome_alfabeto || '' }, locale);
      formBadge.textContent = gt('gestorTrabalhadores.formEditBadge', {}, locale);
      formBadge.className = 'badge-role-gestor';
      formSubtitle.textContent = gt('gestorTrabalhadores.formEditSubtitle', { code: worker.codigo_trabalhador }, locale);

      document.getElementById('trab-id').value = worker.id || '';
      const trabCod = document.getElementById('trab-codigo');
      if (trabCod) {
        trabCod.value = worker.codigo_trabalhador || '';
        trabCod.readOnly = true;
      }
      document.getElementById('trab-nome-alfabeto').value = worker.nome_alfabeto || '';
      document.getElementById('trab-nome-kanji').value = worker.nome_kanji || '';
      document.getElementById('trab-nome-kana').value = worker.nome_kana || '';
      document.getElementById('trab-nascimento').value = worker.data_nascimento || '';
      document.getElementById('trab-genero').value = worker.genero || 'Masculino';
      document.getElementById('trab-nacionalidade').value = worker.nacionalidade || gt('gestorTrabalhadores.fieldNationalityDefault', {}, locale);

      document.getElementById('trab-cep').value = worker.cep || '';
      const matchedProv = PROVINCIAS_JAPAO_DATA.find(p =>
        p.value === worker.provincia ||
        (worker.provincia && (p.jp === worker.provincia || p.pt === worker.provincia || worker.provincia.startsWith(p.jp)))
      );
      document.getElementById('trab-provincia').value = matchedProv ? matchedProv.value : (worker.provincia || '');
      document.getElementById('trab-cidade').value = worker.cidade_bairro || '';
      document.getElementById('trab-endereco').value = worker.endereco_numero || '';
      document.getElementById('trab-telefone').value = worker.telefone || '';
      document.getElementById('trab-email').value = worker.email || '';

      document.getElementById('trab-visto').value = resolveVisaOptionValue(worker.tipo_visto) || '';
      document.getElementById('trab-zairyu').value = worker.numero_zairyu || '';
      document.getElementById('trab-validade-zairyu').value = worker.validade_zairyu || '';
      document.getElementById('trab-mynumber').value = worker.my_number || '';
      document.getElementById('trab-invoice').value = worker.numero_invoice || '';

      document.getElementById('trab-contrato').value = worker.tipo_contrato || '業務委託';
      document.getElementById('trab-cargo').value = worker.cargo_funcao || '';
      document.getElementById('trab-admissao').value = worker.data_admissao || '';
      document.getElementById('trab-tipo-calculo').value = worker.tipo_calculo || 'por_hora';
      document.getElementById('trab-valor-base').value = worker.tipo_calculo === 'fixo' ? (worker.valor_diario ?? '') : (worker.valor_hora ?? '');
      document.getElementById('trab-ativo').checked = worker.ativo !== false;

      document.getElementById('trab-banco-nome').value = worker.banco_nome || '';
      document.getElementById('trab-banco-agencia').value = worker.banco_agencia || '';
      document.getElementById('trab-banco-tipo').value = worker.banco_tipo_conta || '普通';
      document.getElementById('trab-banco-conta').value = worker.banco_conta || '';
      document.getElementById('trab-banco-titular').value = worker.banco_titular || '';

      document.getElementById('trab-emergencia-nome').value = worker.contato_emergencia_nome || '';
      document.getElementById('trab-emergencia-parentesco').value = worker.contato_emergencia_parentesco || '';
      document.getElementById('trab-emergencia-telefone').value = worker.contato_emergencia_telefone || '';
      document.getElementById('trab-observacoes').value = worker.observacoes || '';

      const lbl = document.getElementById('label-tipo-taxa');
      if (lbl) lbl.textContent = worker.tipo_calculo === 'fixo' ? gt('gestorTrabalhadores.rateDayFormSuffix', {}, locale) : gt('gestorTrabalhadores.rateHourFormSuffix', {}, locale);

      trabalhadorLicencas = Array.isArray(worker.qualificacoes_licencas)
        ? JSON.parse(JSON.stringify(worker.qualificacoes_licencas))
        : [];
      renderLicencasAdicionadas();

      trabalhadorHistoricoEscolar = Array.isArray(worker.historico_escolar)
        ? JSON.parse(JSON.stringify(worker.historico_escolar))
        : [];
      renderHistoricoEscolar();

      trabalhadorHistoricoProfissional = Array.isArray(worker.historico_profissional)
        ? JSON.parse(JSON.stringify(worker.historico_profissional))
        : [];
      renderHistoricoProfissional();

      if (worker.id) {
        window.history.replaceState(null, '', `#/gestor-trabalhadores?editar=${encodeURIComponent(worker.id)}`);
      }

    } else {
      formTitle.textContent = gt('gestorTrabalhadores.formCreateTitle', {}, locale);
      formBadge.textContent = gt('gestorTrabalhadores.formCreateBadge', {}, locale);
      formBadge.className = 'badge-role-gestor';
      formSubtitle.textContent = gt('gestorTrabalhadores.formCreateSubtitle', {}, locale);

      if (btnDelTopo) btnDelTopo.style.display = 'none';
      if (btnDelBottom) btnDelBottom.style.display = 'none';

      trabalhadorHistoricoEscolar = [];
      renderHistoricoEscolar();
      trabalhadorHistoricoProfissional = [];
      renderHistoricoProfissional();

      window.history.replaceState(null, '', '#/gestor-trabalhadores?novo=1');
    }

    // Reset dos seletores de licenças
    if (selCategoriaLic) selCategoriaLic.value = '';
    if (selPresetLic) {
      selPresetLic.disabled = true;
      selPresetLic.innerHTML = `<option value="">${escapeHtml(gt('gestorTrabalhadores.selectCategoryFirst', {}, locale))}</option>`;
    }
    if (wrapCustomLic) wrapCustomLic.style.display = 'none';
    if (wrapSelectLic) wrapSelectLic.style.display = 'block';
    if (btnAddLic) btnAddLic.style.display = 'inline-block';

    viewLista.style.display = 'none';
    viewForm.style.display = 'block';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Retorna para a visualização da listagem
  function closeFormView() {
    limparFormularioTrabalhador();
    viewForm.style.display = 'none';
    viewLista.style.display = 'block';
    window.history.replaceState(null, '', '#/gestor-trabalhadores');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Eventos de abertura/fechamento
  document.getElementById('btn-novo-trabalhador')?.addEventListener('click', () => {
    // TRAVA ANTI-FRAUDE: Se atingiu a cota do plano gratuito, bloqueia abertura e exige chave
    if (!statusPlano.isPro && statusPlano.totalCadastrados >= statusPlano.limite) {
      openModalAtivacao({
        motivo: 'limite_atingido',
        onSucesso: () => renderGestorTrabalhadores(app)
      });
      return;
    }
    window.history.replaceState(null, '', '#/gestor-trabalhadores');
    openFormView(null);
  });

  document.getElementById('btn-empty-novo-trabalhador')?.addEventListener('click', () => {
    document.getElementById('btn-novo-trabalhador')?.click();
  });

  document.getElementById('btn-limpar-todos-trabalhadores')?.addEventListener('click', async () => {
    if (confirm(gt('gestorTrabalhadores.confirmDeleteAll', { count: trabalhadores.length }, locale))) {
      const btnLimpar = document.getElementById('btn-limpar-todos-trabalhadores');
      if (btnLimpar) {
        btnLimpar.disabled = true;
        btnLimpar.textContent = gt('gestorTrabalhadores.deletingAll', {}, locale);
      }
      await limparTodosTrabalhadores(user.id, supabase);
      renderGestorTrabalhadores(app);
    }
  });

  // Botão de ativar chave no banner
  document.getElementById('btn-ativar-chave-banner')?.addEventListener('click', () => {
    openModalAtivacao({
      motivo: statusPlano.atingiuLimite ? 'limite_atingido' : 'manual',
      onSucesso: () => renderGestorTrabalhadores(app)
    });
  });

  document.getElementById('btn-voltar-lista')?.addEventListener('click', closeFormView);
  document.querySelectorAll('.btn-cancel-action').forEach(btn => {
    btn.addEventListener('click', closeFormView);
  });

  // Salvar no botão de topo dispara o submit do formulário
  document.getElementById('btn-salvar-topo')?.addEventListener('click', () => {
    form.requestSubmit();
  });

  // Alterna label do valor base (por hora ou por dia)
  document.getElementById('trab-tipo-calculo')?.addEventListener('change', (e) => {
    const lbl = document.getElementById('label-tipo-taxa');
    if (lbl) lbl.textContent = e.target.value === 'fixo' ? gt('gestorTrabalhadores.rateDayFormSuffix', {}, locale) : gt('gestorTrabalhadores.rateHourFormSuffix', {}, locale);
  });

  // Mudança de categoria no seletor de licenças
  selCategoriaLic?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (val === 'personalizado') {
      if (wrapSelectLic) wrapSelectLic.style.display = 'none';
      if (btnAddLic) btnAddLic.style.display = 'none';
      if (wrapCustomLic) wrapCustomLic.style.display = 'block';
    } else if (val) {
      if (wrapCustomLic) wrapCustomLic.style.display = 'none';
      if (wrapSelectLic) wrapSelectLic.style.display = 'block';
      if (btnAddLic) btnAddLic.style.display = 'inline-block';
      const catObj = LICENSE_CATS.find(c => c.id === val);
      if (catObj && catObj.licencas && catObj.licencas.length > 0) {
        selPresetLic.disabled = false;
        selPresetLic.innerHTML = `<option value="">${escapeHtml(gt('gestorTrabalhadores.selectLicenseCount', { count: catObj.licencas.length }, locale))}</option>` +
          catObj.licencas.map((l, idx) => `<option value="${idx}">${escapeHtml(l.label)}</option>`).join('');
      } else {
        selPresetLic.disabled = true;
        selPresetLic.innerHTML = `<option value="">${escapeHtml(gt('gestorTrabalhadores.noLicensesInCat', {}, locale))}</option>`;
      }
    } else {
      if (wrapCustomLic) wrapCustomLic.style.display = 'none';
      if (wrapSelectLic) wrapSelectLic.style.display = 'block';
      if (btnAddLic) btnAddLic.style.display = 'inline-block';
      selPresetLic.disabled = true;
      selPresetLic.innerHTML = `<option value="">${escapeHtml(gt('gestorTrabalhadores.selectCategoryFirst', {}, locale))}</option>`;
    }
  });

  // Botão Adicionar Licença Pré-definida
  btnAddLic?.addEventListener('click', () => {
    const catVal = selCategoriaLic?.value;
    const licIdx = selPresetLic?.value;

    if (!catVal) {
      alert(gt('gestorTrabalhadores.alertSelectCategory', {}, locale));
      selCategoriaLic?.focus();
      return;
    }

    if (licIdx === '' || licIdx === undefined || isNaN(parseInt(licIdx))) {
      alert(gt('gestorTrabalhadores.alertSelectLicense', {}, locale));
      selPresetLic?.focus();
      return;
    }

    const catObj = LICENSE_CATS.find(c => c.id === catVal);
    if (!catObj) return;
    const item = catObj.licencas[parseInt(licIdx)];
    if (!item) return;

    // Evita duplicatas da mesma licença
    if (trabalhadorLicencas.some(l => l.nome_ja === item.nome_ja)) {
      alert(gt('gestorTrabalhadores.alertDuplicateLicense', { name: item.label }, locale));
      return;
    }

    const newLicId = 'lic_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);

    trabalhadorLicencas.push({
      id: newLicId,
      lic_id: item.id,
      categoria_id: catObj.id,
      categoria_nome: catObj.nome,
      categoria_icon: catObj.icon,
      nome_ja: item.nome_ja,
      nome_pt: item.nome_pt,
      complemento: '',
      data_obtencao: '',
      numero_registro: '',
      orgao_emissor: '',
      validade: '',
      personalizado: false
    });

    renderLicencasAdicionadas();

    // Limpa a seleção para facilitar próxima escolha
    selPresetLic.value = '';

    // Efeito suave de destaque na licença recém adicionada
    const newCard = containerLicencas?.querySelector(`[data-lic-id="${newLicId}"]`);
    if (newCard) {
      newCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      newCard.style.boxShadow = '0 0 0 2px var(--color-primary)';
      setTimeout(() => { newCard.style.boxShadow = ''; }, 1500);
    }
  });

  // Botão Adicionar Licença Personalizada
  btnConfirmCustomLic?.addEventListener('click', () => {
    const nomeJa = document.getElementById('custom-licenca-nome-ja')?.value.trim();
    const nomePt = document.getElementById('custom-licenca-nome-pt')?.value.trim();

    if (!nomeJa && !nomePt) {
      alert(gt('gestorTrabalhadores.alertCustomLicenseRequired', {}, locale));
      return;
    }

    const newLicId = 'lic_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);

    trabalhadorLicencas.push({
      id: newLicId,
      categoria_id: 'personalizado',
      categoria_nome: gt('gestorTrabalhadores.customCategoryName', {}, locale),
      categoria_icon: '✏️',
      nome_ja: nomeJa || nomePt,
      nome_pt: nomePt || nomeJa,
      complemento: '',
      data_obtencao: '',
      numero_registro: '',
      orgao_emissor: '',
      validade: '',
      personalizado: true
    });

    document.getElementById('custom-licenca-nome-ja').value = '';
    document.getElementById('custom-licenca-nome-pt').value = '';
    selCategoriaLic.value = '';
    wrapCustomLic.style.display = 'none';
    wrapSelectLic.style.display = 'block';
    if (btnAddLic) btnAddLic.style.display = 'inline-flex';
    selPresetLic.disabled = true;
    selPresetLic.innerHTML = `<option value="">${escapeHtml(gt('gestorTrabalhadores.selectCategoryFirst', {}, locale))}</option>`;

    renderLicencasAdicionadas();

    const newCard = containerLicencas?.querySelector(`[data-lic-id="${newLicId}"]`);
    if (newCard) {
      newCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      newCard.style.boxShadow = '0 0 0 2px var(--color-warning)';
      setTimeout(() => { newCard.style.boxShadow = ''; }, 1500);
    }
  });

  // Exclusão de licença da lista
  containerLicencas?.addEventListener('click', (e) => {
    const btnRemove = e.target.closest('.btn-remove-licenca');
    if (btnRemove) {
      const licId = btnRemove.dataset.licId;
      trabalhadorLicencas = trabalhadorLicencas.filter(l => l.id !== licId);
      renderLicencasAdicionadas();
    }
  });

  // Edição de campos de cada licença em tempo real
  containerLicencas?.addEventListener('input', (e) => {
    const target = e.target;
    const licId = target.dataset.licId;
    if (!licId) return;
    const lic = trabalhadorLicencas.find(l => l.id === licId);
    if (!lic) return;

    if (target.classList.contains('lic-input-data')) {
      lic.data_obtencao = target.value;
    } else if (target.classList.contains('lic-input-registro')) {
      lic.numero_registro = target.value.trim();
    } else if (target.classList.contains('lic-input-complemento')) {
      lic.complemento = target.value.trim();
    } else if (target.classList.contains('lic-input-orgao')) {
      lic.orgao_emissor = target.value.trim();
    } else if (target.classList.contains('lic-input-validade')) {
      lic.validade = target.value;
    }
  });

  // Função centralizada para exclusão de trabalhador
  async function executarExclusaoTrabalhador(workerId) {
    try {
      await excluirTrabalhador(workerId, user.id, supabase);
      trabalhadores = trabalhadores.filter(t => t.id !== workerId);
      closeFormView();
      renderGestorTrabalhadores(app);
    } catch (err) {
      alert(gt('gestorTrabalhadores.alertDeleteError', {}, locale) + (err.message || err));
    }
  }

  // Eventos de clique na tabela (delegation - toda a linha é clicável)
  document.getElementById('lista-trabalhadores-body')?.addEventListener('click', async (e) => {
    // Se clicou no botão de Excluir Trabalhador
    const btnDelete = e.target.closest('.btn-delete-worker');
    if (btnDelete) {
      e.stopPropagation();
      const id = btnDelete.dataset.id;
      const worker = trabalhadores.find(t => t.id === id);
      const nome = worker ? worker.nome_alfabeto : (btnDelete.dataset.name || '');
      if (confirm(gt('gestorTrabalhadores.confirmDeleteOne', { name: nome }, locale))) {
        await executarExclusaoTrabalhador(id);
      }
      return;
    }

    // Se clicou no botão de Exportar Rirekisho
    const btnRirekisho = e.target.closest('.btn-rirekisho-worker');
    if (btnRirekisho) {
      e.stopPropagation();
      const id = btnRirekisho.dataset.id;
      const worker = trabalhadores.find(t => t.id === id);
      if (worker) abrirModalRirekisho(worker);
      return;
    }

    // Se clicou especificamente no botão de Horas, vai para apontamento de horas
    const btnTimesheet = e.target.closest('.btn-timesheet-worker');
    if (btnTimesheet) {
      e.stopPropagation();
      const id = btnTimesheet.dataset.id;
      sessionStorage.setItem('keiro_gestor_selected_worker', id);
      navigate('/registro-horas');
      return;
    }

    // Clique em qualquer outro lugar da linha (ou no botão Editar) abre a Ficha Cadastral
    const row = e.target.closest('tr[data-worker-id]');
    if (row) {
      const id = row.dataset.workerId;
      const worker = trabalhadores.find(t => t.id === id);
      if (worker) openFormView(worker);
    }
  });

  // Objeto do trabalhador atualmente selecionado para a 履歴書
  let activeRirekishoWorker = null;

  function getWorkerFromForm() {
    const id = document.getElementById('trab-id')?.value || '';
    const existing = id ? trabalhadores.find(t => t.id === id) : null;

    return {
      id: id,
      foto_url: existing?.foto_url || '',
      codigo_trabalhador: document.getElementById('trab-codigo')?.value?.trim() || gerarProximoIdTrabalhador(trabalhadores),
      nome_alfabeto: document.getElementById('trab-nome-alfabeto')?.value?.trim() || '',
      nome_kanji: document.getElementById('trab-nome-kanji')?.value?.trim() || '',
      nome_kana: document.getElementById('trab-nome-kana')?.value?.trim() || '',
      data_nascimento: document.getElementById('trab-nascimento')?.value || '',
      genero: document.getElementById('trab-genero')?.value || 'Masculino',
      nacionalidade: document.getElementById('trab-nacionalidade')?.value || gt('gestorTrabalhadores.fieldNationalityDefault', {}, locale),
      cep: document.getElementById('trab-cep')?.value?.trim() || '',
      provincia: document.getElementById('trab-provincia')?.value || '',
      cidade_bairro: document.getElementById('trab-cidade')?.value?.trim() || '',
      endereco_numero: document.getElementById('trab-endereco')?.value?.trim() || '',
      telefone: document.getElementById('trab-telefone')?.value?.trim() || '',
      email: document.getElementById('trab-email')?.value?.trim() || '',
      tipo_visto: document.getElementById('trab-visto')?.value || '',
      tipo_contrato: document.getElementById('trab-contrato')?.value || '業務委託',
      cargo_funcao: document.getElementById('trab-cargo')?.value?.trim() || '',
      data_admissao: document.getElementById('trab-admissao')?.value || '',
      contato_emergencia_nome: document.getElementById('trab-emergencia-nome')?.value?.trim() || '',
      contato_emergencia_parentesco: document.getElementById('trab-emergencia-parentesco')?.value?.trim() || '',
      contato_emergencia_telefone: document.getElementById('trab-emergencia-telefone')?.value?.trim() || '',
      observacoes: document.getElementById('trab-observacoes')?.value?.trim() || '',
      qualificacoes_licencas: Array.isArray(trabalhadorLicencas) ? [...trabalhadorLicencas] : [],
      historico_escolar: Array.isArray(trabalhadorHistoricoEscolar) ? [...trabalhadorHistoricoEscolar] : [],
      historico_profissional: Array.isArray(trabalhadorHistoricoProfissional) ? [...trabalhadorHistoricoProfissional] : []
    };
  }

  const modalRirekisho = document.getElementById('modal-exportar-rirekisho');
  const chkTraduzirJapones = document.getElementById('chk-traduzir-japones');
  const modalRirNome = document.getElementById('modal-rir-nome');
  const modalRirFurigana = document.getElementById('modal-rir-furigana');
  const modalRirCargo = document.getElementById('modal-rir-cargo');
  const modalRirMotivacao = document.getElementById('modal-rir-motivacao');
  const modalRirDesejos = document.getElementById('modal-rir-desejos');
  const modalRirComutacaoH = document.getElementById('modal-rir-comutacao-horas');
  const modalRirComutacaoM = document.getElementById('modal-rir-comutacao-min');
  const modalRirDependentes = document.getElementById('modal-rir-dependentes');
  const modalRirConjuge = document.getElementById('modal-rir-conjuge');
  const modalRirObrigacao = document.getElementById('modal-rir-obrigacao');
  const modalGeminiStatus = document.getElementById('modal-gemini-status');

  function preencherCamposModal(worker) {
    if (!worker) return;
    const traduzir = chkTraduzirJapones?.checked ?? true;

    modalRirNome.value = worker.nome_kanji || worker.nome_alfabeto || '';
    modalRirFurigana.value = worker.nome_kana || romanToKatakanaApprox(worker.nome_alfabeto);
    modalRirCargo.value = traduzir ? traduzirCargo(worker.cargo_funcao) : (worker.cargo_funcao || '');
    modalRirMotivacao.value = traduzir ? gerarMotivacaoPolida(worker) : (worker.observacoes || '');
    modalRirDesejos.value = '貴社の規定に従います。';
    modalRirComutacaoH.value = '0';
    modalRirComutacaoM.value = '45';

    const parentesco = (worker.contato_emergencia_parentesco || '').toLowerCase();
    const temConj = parentesco.includes('esposa') || parentesco.includes('esposo') || parentesco.includes('marido') || parentesco.includes('cônjuge') || parentesco.includes('cónyuge') || parentesco.includes('conyuge') || parentesco.includes('wife') || parentesco.includes('husband') || parentesco.includes('spouse') || parentesco.includes('pareja') || parentesco.includes('配偶者') || parentesco.includes('妻') || parentesco.includes('夫');
    modalRirDependentes.value = temConj ? '1' : '0';
    modalRirConjuge.value = temConj ? 'sim' : 'nao';
    if (modalRirObrigacao) modalRirObrigacao.value = temConj ? 'sim' : 'nao';

    const previewHistorico = document.getElementById('modal-rir-historico-preview');
    if (previewHistorico) {
      const escolares = Array.isArray(worker.historico_escolar) ? worker.historico_escolar : [];
      const profissionais = Array.isArray(worker.historico_profissional) ? worker.historico_profissional : [];

      if (escolares.length === 0 && profissionais.length === 0) {
        previewHistorico.innerHTML = `
          <div style="color: var(--color-text-secondary); display: flex; align-items: center; gap: 0.4rem;">
            <span>ℹ️</span>
            <span>${gt('gestorTrabalhadores.modalRirHistoryEmpty', {}, locale)}</span>
          </div>
        `;
      } else {
        const partes = [];
        if (escolares.length > 0) partes.push(gt('gestorTrabalhadores.modalRirHistoryEduCount', { count: escolares.length }, locale));
        if (profissionais.length > 0) partes.push(gt('gestorTrabalhadores.modalRirHistoryWorkCount', { count: profissionais.length }, locale));
        previewHistorico.innerHTML = `
          <div style="color: var(--color-primary);">
            ${gt('gestorTrabalhadores.modalRirHistoryFilled', { parts: partes.join(gt('gestorTrabalhadores.modalRirHistoryAnd', {}, locale)) }, locale)}
          </div>
        `;
      }
    }
  }

  function abrirModalRirekisho(worker) {
    activeRirekishoWorker = worker;
    if (modalGeminiStatus) modalGeminiStatus.style.display = 'none';
    preencherCamposModal(worker);
    if (modalRirekisho) {
      modalRirekisho.style.display = 'flex';
      document.body.style.overflow = 'hidden';
    }
  }

  function fecharModalRirekisho() {
    if (modalRirekisho) {
      modalRirekisho.style.display = 'none';
      document.body.style.overflow = '';
    }
  }

  document.getElementById('btn-fechar-modal-rirekisho')?.addEventListener('click', fecharModalRirekisho);
  document.getElementById('btn-cancelar-modal-rirekisho')?.addEventListener('click', fecharModalRirekisho);
  modalRirekisho?.addEventListener('click', (e) => {
    if (e.target === modalRirekisho) fecharModalRirekisho();
  });

  document.getElementById('btn-export-rirekisho-form')?.addEventListener('click', () => {
    const worker = getWorkerFromForm();
    abrirModalRirekisho(worker);
  });

  document.getElementById('btn-export-rirekisho-bottom')?.addEventListener('click', () => {
    const worker = getWorkerFromForm();
    abrirModalRirekisho(worker);
  });

  chkTraduzirJapones?.addEventListener('change', () => {
    if (activeRirekishoWorker) {
      preencherCamposModal(activeRirekishoWorker);
    }
  });

  document.getElementById('btn-modal-regenerar-motivacao')?.addEventListener('click', () => {
    if (activeRirekishoWorker) {
      modalRirMotivacao.value = gerarMotivacaoPolida(activeRirekishoWorker);
    }
  });

  document.getElementById('btn-modal-gemini-ai')?.addEventListener('click', async () => {
    if (!activeRirekishoWorker) return;
    if (modalGeminiStatus) {
      modalGeminiStatus.style.display = 'block';
      modalGeminiStatus.textContent = gt('gestorTrabalhadores.geminiLoading', {}, locale);
    }
    const res = await traduzirComGemini(activeRirekishoWorker);
    if (res) {
      if (res.cargoJapones) modalRirCargo.value = res.cargoJapones;
      if (res.motivacaoPolida) modalRirMotivacao.value = res.motivacaoPolida;
      if (res.desejosPessoais) modalRirDesejos.value = res.desejosPessoais;
      if (modalGeminiStatus) {
        modalGeminiStatus.textContent = gt('gestorTrabalhadores.geminiSuccess', {}, locale);
        setTimeout(() => { modalGeminiStatus.style.display = 'none'; }, 3000);
      }
    } else {
      if (modalGeminiStatus) {
        modalGeminiStatus.textContent = gt('gestorTrabalhadores.geminiFallback', {}, locale);
        setTimeout(() => { modalGeminiStatus.style.display = 'none'; }, 3500);
      }
    }
  });

  modalRirConjuge?.addEventListener('change', () => {
    const isSim = modalRirConjuge.value === 'sim';
    if (modalRirObrigacao) {
      modalRirObrigacao.value = isSim ? 'sim' : 'nao';
    }
  });

  document.getElementById('btn-gerar-pdf-rirekisho')?.addEventListener('click', () => {
    if (!activeRirekishoWorker) return;

    // Abre janela imediatamente no evento de clique para prevenir bloqueador de popups do navegador
    let printWin = null;
    try {
      printWin = window.open('about:blank', '_blank');
      if (printWin) {
        printWin.document.write(`<!DOCTYPE html><html><head><title>${escapeHtml(gt('gestorTrabalhadores.popupLoadingTitle', {}, locale))}</title></head><body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0f172a;color:#f8fafc;"><div style="text-align:center;"><div style="font-size:24px;margin-bottom:12px;">⏳</div><div style="font-size:16px;font-weight:600;">${escapeHtml(gt('gestorTrabalhadores.popupLoadingMsg', {}, locale))}</div></div></body></html>`);
        printWin.document.close();
      }
    } catch (e) { }

    const isTemConjuge = modalRirConjuge?.value === 'sim';
    const isObrigacao = modalRirObrigacao ? (modalRirObrigacao.value === 'sim') : isTemConjuge;

    const options = {
      customMotivacao: modalRirMotivacao?.value?.trim() || '',
      customDesejos: modalRirDesejos?.value?.trim() || '',
      tempoComutacaoHoras: modalRirComutacaoH?.value || '0',
      tempoComutacaoMin: modalRirComutacaoM?.value || '45',
      dependentes: modalRirDependentes?.value || '0',
      temConjuge: isTemConjuge,
      obrigacaoConjuge: isObrigacao,
      historicoEscolar: Array.isArray(activeRirekishoWorker.historico_escolar) ? [...activeRirekishoWorker.historico_escolar] : [],
      historicoProfissional: Array.isArray(activeRirekishoWorker.historico_profissional) ? [...activeRirekishoWorker.historico_profissional] : []
    };

    const workerParaExportar = {
      ...activeRirekishoWorker,
      nome_kanji: modalRirNome?.value?.trim() || activeRirekishoWorker.nome_kanji,
      nome_kana: modalRirFurigana?.value?.trim() || activeRirekishoWorker.nome_kana,
      cargo_funcao: modalRirCargo?.value?.trim() || activeRirekishoWorker.cargo_funcao
    };

    const dadosFinal = prepararDadosRirekisho(workerParaExportar, options);
    imprimirRirekisho(dadosFinal, printWin);
    fecharModalRirekisho();
  });

  // Salvar Ficha Cadastral
  function setSaveButtonLabel(btn, text) {
    if (!btn) return;
    const span = btn.querySelector('span');
    if (span) span.textContent = text;
    else btn.textContent = text;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById('btn-salvar-form');
    const saveBtnTop = document.getElementById('btn-salvar-topo');
    if (saveBtn) { saveBtn.disabled = true; setSaveButtonLabel(saveBtn, gt('gestorTrabalhadores.savingBtn', {}, locale)); }
    if (saveBtnTop) { saveBtnTop.disabled = true; setSaveButtonLabel(saveBtnTop, gt('gestorTrabalhadores.savingBtn', {}, locale)); }
    formError.style.display = 'none';
    formSuccess.style.display = 'none';

    const id = document.getElementById('trab-id').value;

    // TRAVA ANTI-FRAUDE: Bloqueia novo cadastro no plano gratuito se atingiu a cota de 5 trabalhadores
    if (!id && !statusPlano.isPro && trabalhadores.length >= statusPlano.limite) {
      if (saveBtn) { saveBtn.disabled = false; setSaveButtonLabel(saveBtn, gt('gestorTrabalhadores.saveRecordBtn', {}, locale)); }
      if (saveBtnTop) { saveBtnTop.disabled = false; setSaveButtonLabel(saveBtnTop, gt('gestorTrabalhadores.saveRecordBtn', {}, locale)); }
      openModalAtivacao({
        motivo: 'limite_atingido',
        onSucesso: () => renderGestorTrabalhadores(app)
      });
      return;
    }

    const tipoCalculo = document.getElementById('trab-tipo-calculo').value;
    const valorBase = parseFloat(document.getElementById('trab-valor-base').value) || 0;

    const codigoInput = document.getElementById('trab-codigo')?.value?.trim() || '';
    const codigoFinal = codigoInput || (id ? (trabalhadores.find(t => t.id === id)?.codigo_trabalhador || '0001') : gerarProximoIdTrabalhador(trabalhadores));

    const payload = {
      gestor_id: user.id,
      codigo_trabalhador: codigoFinal,
      nome_alfabeto: document.getElementById('trab-nome-alfabeto').value.trim(),
      nome_kanji: document.getElementById('trab-nome-kanji').value.trim() || null,
      nome_kana: document.getElementById('trab-nome-kana').value.trim() || null,
      data_nascimento: document.getElementById('trab-nascimento').value || null,
      genero: document.getElementById('trab-genero').value,
      nacionalidade: document.getElementById('trab-nacionalidade').value.trim() || gt('gestorTrabalhadores.fieldNationalityDefault', {}, locale),

      cep: document.getElementById('trab-cep').value.trim() || null,
      provincia: document.getElementById('trab-provincia').value || null,
      cidade_bairro: document.getElementById('trab-cidade').value.trim() || null,
      endereco_numero: document.getElementById('trab-endereco').value.trim() || null,
      telefone: document.getElementById('trab-telefone').value.trim() || null,
      email: document.getElementById('trab-email').value.trim() || null,

      tipo_visto: document.getElementById('trab-visto').value || null,
      numero_zairyu: document.getElementById('trab-zairyu').value.trim().toUpperCase() || null,
      validade_zairyu: document.getElementById('trab-validade-zairyu').value || null,
      my_number: document.getElementById('trab-mynumber').value.trim() || null,
      numero_invoice: document.getElementById('trab-invoice').value.trim().toUpperCase() || null,

      tipo_contrato: document.getElementById('trab-contrato').value || '業務委託',
      cargo_funcao: document.getElementById('trab-cargo').value.trim() || null,
      data_admissao: document.getElementById('trab-admissao').value || null,
      tipo_calculo: tipoCalculo,
      valor_hora: tipoCalculo === 'por_hora' ? valorBase : null,
      valor_diario: tipoCalculo === 'fixo' ? valorBase : null,
      ativo: document.getElementById('trab-ativo').checked,

      banco_nome: document.getElementById('trab-banco-nome').value.trim() || null,
      banco_agencia: document.getElementById('trab-banco-agencia').value.trim() || null,
      banco_tipo_conta: document.getElementById('trab-banco-tipo').value || '普通',
      banco_conta: document.getElementById('trab-banco-conta').value.trim() || null,
      banco_titular: document.getElementById('trab-banco-titular').value.trim() || null,

      contato_emergencia_nome: document.getElementById('trab-emergencia-nome').value.trim() || null,
      contato_emergencia_parentesco: document.getElementById('trab-emergencia-parentesco').value.trim() || null,
      contato_emergencia_telefone: document.getElementById('trab-emergencia-telefone').value.trim() || null,
      observacoes: document.getElementById('trab-observacoes').value.trim() || null,
      qualificacoes_licencas: Array.isArray(trabalhadorLicencas) ? [...trabalhadorLicencas] : [],
      historico_escolar: Array.isArray(trabalhadorHistoricoEscolar) ? [...trabalhadorHistoricoEscolar] : [],
      historico_profissional: Array.isArray(trabalhadorHistoricoProfissional) ? [...trabalhadorHistoricoProfissional] : []
    };

    try {
      let savedWorker = null;
      let remotePayload = { ...payload };

      if (id) {
        // Atualização no Supabase
        let { data, error } = await supabase
          .from('trabalhador')
          .update(remotePayload)
          .eq('id', id)
          .select()
          .maybeSingle();

        if (error && (error.code === 'PGRST204' || (error.message && error.message.includes('historico_')))) {
          delete remotePayload.historico_escolar;
          delete remotePayload.historico_profissional;
          const retry = await supabase.from('trabalhador').update(remotePayload).eq('id', id).select().maybeSingle();
          data = retry.data;
          error = retry.error;
        }

        if (error) throw error;
        savedWorker = { ...payload, id };
      } else {
        // Criação no Supabase
        let { data, error } = await supabase
          .from('trabalhador')
          .insert(remotePayload)
          .select()
          .maybeSingle();

        if (error && (error.code === 'PGRST204' || (error.message && error.message.includes('historico_')))) {
          delete remotePayload.historico_escolar;
          delete remotePayload.historico_profissional;
          const retry = await supabase.from('trabalhador').insert(remotePayload).select().maybeSingle();
          data = retry.data;
          error = retry.error;
        }

        if (error) throw error;
        savedWorker = data ? { ...payload, id: data.id } : { ...payload, id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `worker_${Date.now()}` };
      }

      // Sincroniza SEMPRE no cache local para resposta e renderização instantânea
      let list = getStoredTrabalhadores(user.id) || trabalhadores || [];
      if (id) {
        const idx = list.findIndex(t => t.id === id);
        if (idx !== -1) list[idx] = { ...list[idx], ...savedWorker };
        else list.push(savedWorker);
      } else {
        list.push(savedWorker);
      }
      setStoredTrabalhadores(list, user.id);

      formSuccess.textContent = gt('gestorTrabalhadores.saveSuccess', {}, locale);
      formSuccess.style.display = 'block';

      setTimeout(() => {
        closeFormView();
        renderGestorTrabalhadores(app);
      }, 500);

    } catch (err) {
      console.warn('Erro ao salvar trabalhador no Supabase, salvando em cache local:', err);
      // Fallback resiliente para cache local exclusivo deste gestor
      let list = getStoredTrabalhadores(user.id) || trabalhadores || [];
      const workerId = id || ((typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `worker_${Date.now()}`);
      const localWorker = { ...payload, id: workerId };

      if (id) {
        const idx = list.findIndex(t => t.id === id);
        if (idx !== -1) list[idx] = { ...list[idx], ...localWorker };
        else list.push(localWorker);
      } else {
        list.push(localWorker);
      }
      setStoredTrabalhadores(list, user.id);

      formSuccess.textContent = gt('gestorTrabalhadores.saveSuccess', {}, locale);
      formSuccess.style.display = 'block';

      setTimeout(() => {
        closeFormView();
        renderGestorTrabalhadores(app);
      }, 500);
    } finally {
      if (saveBtn) { saveBtn.disabled = false; setSaveButtonLabel(saveBtn, gt('gestorTrabalhadores.saveRecordBtn', {}, locale)); }
      if (saveBtnTop) { saveBtnTop.disabled = false; setSaveButtonLabel(saveBtnTop, gt('gestorTrabalhadores.saveRecordBtn', {}, locale)); }
    }
  });

  // Ações de exclusão de cadastro a partir do formulário de edição
  const handleExcluirForm = async () => {
    const id = document.getElementById('trab-id')?.value;
    if (!id) return;
    const worker = trabalhadores.find(t => t.id === id);
    const nome = worker ? worker.nome_alfabeto : '';
    if (confirm(gt('gestorTrabalhadores.confirmDeleteOne', { name: nome }, locale))) {
      await executarExclusaoTrabalhador(id);
    }
  };
  document.getElementById('btn-excluir-trabalhador-form-topo')?.addEventListener('click', handleExcluirForm);
  document.getElementById('btn-excluir-trabalhador-form-bottom')?.addEventListener('click', handleExcluirForm);

  // Filtro de busca em tempo real
  const inputBusca = document.getElementById('filtro-busca');
  const selStatus = document.getElementById('filtro-status');

  function applyFilters() {
    const q = inputBusca?.value.toLowerCase().trim() || '';
    const st = selStatus?.value || 'todos';

    const filtrados = trabalhadores.filter(t => {
      const matchLic = Array.isArray(t.qualificacoes_licencas) && t.qualificacoes_licencas.some(l =>
        (l.nome_ja || '').toLowerCase().includes(q) ||
        (l.nome_pt || '').toLowerCase().includes(q) ||
        (l.categoria_nome || '').toLowerCase().includes(q) ||
        formatLicenseLabel(l, locale).toLowerCase().includes(q) ||
        formatLicenseCategoryName(l, locale).toLowerCase().includes(q)
      );

      const matchText = (t.codigo_trabalhador || '').toLowerCase().includes(q) ||
        (t.nome_alfabeto || '').toLowerCase().includes(q) ||
        (t.nome_kanji || '').toLowerCase().includes(q) ||
        (t.numero_zairyu || '').toLowerCase().includes(q) ||
        (t.tipo_visto || '').toLowerCase().includes(q) ||
        formatVisaLabel(t.tipo_visto, locale).toLowerCase().includes(q) ||
        matchLic;

      const matchStatus = st === 'todos' ||
        (st === 'ativos' && t.ativo !== false) ||
        (st === 'inativos' && t.ativo === false);

      return matchText && matchStatus;
    });

    const tbody = document.getElementById('lista-trabalhadores-body');
    if (tbody) tbody.innerHTML = renderWorkerRows(filtrados);
  }

  inputBusca?.addEventListener('input', applyFilters);
  selStatus?.addEventListener('change', applyFilters);

  // Se veio para editar ou criar direto via URL
  if (editId) {
    const worker = trabalhadores.find(t => t.id === editId || t.codigo_trabalhador === editId);
    if (worker) {
      openFormView(worker);
    }
  } else if (isNovoDirect) {
    if (!statusPlano.isPro && statusPlano.totalCadastrados >= statusPlano.limite) {
      openModalAtivacao({
        motivo: 'limite_atingido',
        onSucesso: () => renderGestorTrabalhadores(app)
      });
    } else {
      openFormView(null);
    }
  }
}
