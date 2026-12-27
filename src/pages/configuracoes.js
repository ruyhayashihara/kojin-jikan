import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { verifyInvoiceNumber, renderInvoiceVerifyResult } from '../invoice-api.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { getLocale, getIntlLocale, MONTHS_SHORT, MONTHS_FULL, renderLangSwitcher } from '../i18n.js';
import { ot } from '../locales/ops-i18n.js';
import { tt } from '../locales/tax-i18n.js';
import { LAYOUT_VERSIONS, getLayoutVersion, setLayoutVersion } from '../layout-theme.js';
import {
  TAX_PROFILE_STORAGE_PREFIX,
  normalizeCicloDiaInicio,
  getLocalTodayDateStr,
  getCycleForDate,
  formatCycleRange,
  getDerivedEndDayHint,
  readCicloDiaInicio,
} from '../cycle-utils.js';

const EXTENDED_TAX_PROFILE_KEYS = [
  'blue_return_tier',
  'consumption_tax_method',
  'simplified_business_class',
  'accounting_method',
  'invoice_small_amount_exception_eligible',
  'employee_count',
  'business_tax_type',
  'business_apportionment_ratio',
  'prior_prior_year_revenue',
  'has_carryforward_loss',
  'ciclo_dia_inicio',
];

// Localized helper for concise labels not present in tax-i18n.js
function loc(pt, jp, en, es, locale = getLocale()) {
  if (locale === 'jp') return jp;
  if (locale === 'en') return en;
  if (locale === 'es') return es;
  return pt;
}

function readLocalTaxProfile(userId) {
  if (!userId) return {};
  try {
    const raw = localStorage.getItem(`${TAX_PROFILE_STORAGE_PREFIX}${userId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalTaxProfile(userId, data) {
  if (!userId) return;
  try {
    localStorage.setItem(`${TAX_PROFILE_STORAGE_PREFIX}${userId}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

function removeLocalTaxProfile(userId) {
  if (!userId) return;
  try {
    localStorage.removeItem(`${TAX_PROFILE_STORAGE_PREFIX}${userId}`);
  } catch {
    // Ignore
  }
}

function mergeTaxProfile(dbPerfil, localTax) {
  const merged = { ...(localTax || {}), ...(dbPerfil || {}) };
  for (const key of EXTENDED_TAX_PROFILE_KEYS) {
    const dbVal = dbPerfil?.[key];
    if (dbVal !== undefined && dbVal !== null) {
      merged[key] = dbVal;
    } else if (localTax?.[key] !== undefined && localTax?.[key] !== null) {
      merged[key] = localTax[key];
    }
  }
  return merged;
}

function ratioToPercentDisplay(raw) {
  if (raw === undefined || raw === null || raw === '') return 100;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 100;
  const pct = n > 1 && n <= 100 ? n : n * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function isMissingColumnError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || '');
  return code === '42703' || code === 'PGRST204' || /column|schema cache/i.test(msg);
}

// Mini sidebar preview glyphs for each layout-version card (styled by .lp-ico rules)
const LP_GLYPHS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 10.5 12 3.5l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.2 1.9"/></svg>',
  receipt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h10c.83 0 1.5.67 1.5 1.5v15.3l-3.25-1.95-3.25 1.95-3.25-1.95L5.5 20.3V5c0-.83.67-1.5 1.5-1.5z"/></svg>',
  doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.9 3.5H7.2c-.94 0-1.7.76-1.7 1.7v13.6c0 .94.76 1.7 1.7 1.7h9.6c.94 0 1.7-.76 1.7-1.7V8.1z"/><path d="M13.9 3.5v4.6h4.6"/></svg>',
};

function renderLayoutPicker(locale) {
  const current = getLayoutVersion();
  const options = LAYOUT_VERSIONS.map((v) => {
    const ativo = v === current;
    const filled = v === 'v4';
    const glyphs = [LP_GLYPHS.home, LP_GLYPHS.clock, LP_GLYPHS.receipt, LP_GLYPHS.doc];
    const slots = glyphs.map((glyph, i) => {
      const g = filled && i === 0 ? glyph.replace('fill="none"', 'fill="currentColor"') : glyph;
      return `<i class="lp-ico lp-c${i + 1}${filled && i === 0 ? ' lp-on' : ''}" aria-hidden="true">${g}</i>`;
    }).join('');
    return `
      <button type="button" class="layout-option${ativo ? ' is-active' : ''}" role="radio" aria-checked="${ativo}" data-version="${v}">
        <span class="layout-option-preview" aria-hidden="true">${slots}</span>
        <span class="layout-option-name">${ot(`configuracoes.layout.${v}.name`, {}, locale)}</span>
        <span class="layout-option-desc">${ot(`configuracoes.layout.${v}.desc`, {}, locale)}</span>
      </button>
    `;
  }).join('');
  return `
    <div class="layout-picker" role="radiogroup" aria-label="${ot('configuracoes.layoutTitle', {}, locale)}">
      ${options}
    </div>
  `;
}

export async function renderConfiguracoes(app) {
  const { data: { user } } = await supabase.auth.getUser();
  const userId = user?.id;
  const locale = getLocale();
  const _intl = getIntlLocale(locale);
  const _mShort = MONTHS_SHORT[locale];
  const _mFull = MONTHS_FULL[locale];
  void _intl;
  void _mShort;
  void _mFull;

  // Tenta buscar perfil existente e mescla com fallback local do Perfil Fiscal
  let dbPerfil = null;
  try {
    const { data } = await supabase
      .from('perfil_usuario')
      .select('*')
      .eq('id', userId)
      .single();
    dbPerfil = data;
  } catch (e) {
    // Perfil ainda não existe
  }

  const localTax = readLocalTaxProfile(userId);
  let perfil = mergeTaxProfile(dbPerfil, localTax);
  const hasLocalOnlyTax = Object.keys(localTax).length > 0 && dbPerfil && dbPerfil.blue_return_tier === undefined;
  const hasLocalOnlyCycle = localTax?.ciclo_dia_inicio !== undefined && dbPerfil && dbPerfil.ciclo_dia_inicio === undefined;

  let initialCicloDiaInicio = readCicloDiaInicio(dbPerfil, userId);
  const buildCyclePreviewText = (dayVal) => {
    const hint = getDerivedEndDayHint(dayVal);
    if (hint.isCalendarMonth) {
      return ot('configuracoes.cyclePreviewCalendar', {}, locale);
    }
    const active = getCycleForDate(getLocalTodayDateStr(), hint.startDay);
    const range = formatCycleRange(active.inicio, active.fim, locale);
    const refMonth = locale === 'jp'
      ? `${active.ano}年${active.mes}月`
      : locale === 'en'
        ? `${active.ano}-${String(active.mes).padStart(2, '0')}`
        : `${String(active.mes).padStart(2, '0')}/${active.ano}`;
    return ot('configuracoes.cyclePreviewRange', {
      start: hint.startDay,
      end: hint.endDay,
      range,
      refMonth,
    }, locale);
  };
  const cicloDayOptionsHtml = Array.from({ length: 31 }, (_, idx) => {
    const d = idx + 1;
    const label = d === 1 ? ot('configuracoes.cycleStartDayDefault', {}, locale) : String(d);
    return `<option value="${d}" ${initialCicloDiaInicio === d ? 'selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');

  const currentYear = new Date().getFullYear();
  const anoFiscalAtual = perfil?.ano_fiscal_atual || currentYear;
  const regimePorAno = perfil?.regime_por_ano || {};
  const regimeDoAno = regimePorAno[String(anoFiscalAtual)] || perfil?.regime_declaracao || '';

  const isWhiteDefault = /白色|branco|white/i.test(regimeDoAno);
  const blueTier = String(perfil?.blue_return_tier ?? (isWhiteDefault ? '0' : '65'));
  const consumptionMethod = String(perfil?.consumption_tax_method || 'exempt');
  const simplifiedClass = Number(perfil?.simplified_business_class) || 5;
  const accountingMethod = String(perfil?.accounting_method || 'tax_inclusive');
  const smallAmountEligible = Boolean(perfil?.invoice_small_amount_exception_eligible);
  const employeeCount = Number.isFinite(Number(perfil?.employee_count)) ? Number(perfil.employee_count) : 0;
  const businessTaxType = String(perfil?.business_tax_type || 'type1');
  const apportionmentPct = ratioToPercentDisplay(perfil?.business_apportionment_ratio);
  const priorPriorRevenue = Number.isFinite(Number(perfil?.prior_prior_year_revenue)) ? Number(perfil.prior_prior_year_revenue) : 0;
  const hasCarryforwardLoss = Boolean(perfil?.has_carryforward_loss);

  app.innerHTML = `
    ${renderSidebar('configuracoes')}
    <div class="app-content-wrapper">
      <main class="main-content">
        <div class="page-container">
          <div class="page-header dashboard-page-header">
            <div>
              <h1>${ot('configuracoes.title', {}, locale)}</h1>
              <p>${ot('configuracoes.subtitle', {}, locale)}</p>
            </div>
            <div class="dashboard-header-actions">
              ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
            </div>
          </div>

          <form id="config-form" class="config-form card">
            <div id="config-error" class="alert alert-error" style="display:none;"></div>
            <div id="config-success" class="alert alert-success" style="display:none;"></div>

            <div class="form-grid">
              <div class="form-group">
                <label for="cfg-nome">${ot('configuracoes.nameLabel', {}, locale)}</label>
                <input type="text" id="cfg-nome" placeholder="${ot('configuracoes.namePlaceholder', {}, locale)}" value="${escapeHtml(perfil?.nome)}" />
              </div>

              <div class="form-group">
                <label for="cfg-moeda">${ot('configuracoes.currencyLabel', {}, locale)}</label>
                <input type="text" id="cfg-moeda" placeholder="¥" value="${escapeHtml(perfil?.moeda) || '¥'}" />
              </div>

              <div class="form-group">
                <label for="cfg-valor-hora">${ot('configuracoes.defaultHourlyLabel', {}, locale)}</label>
                <input type="number" id="cfg-valor-hora" placeholder="0" step="0.01" value="${perfil?.valor_hora_padrao ?? ''}" />
              </div>

              <div class="form-group">
                <label for="cfg-regime">${ot('configuracoes.regimeLabel', {}, locale)}</label>
                <select id="cfg-regime">
                  <option value="">${ot('common.selectPlaceholder', {}, locale)}</option>
                  <option value="青色 Azul" ${regimeDoAno === '青色 Azul' ? 'selected' : ''}>${ot('declaracao.regimeBlue', {}, locale)}</option>
                  <option value="白色 Branco" ${regimeDoAno === '白色 Branco' ? 'selected' : ''}>${ot('declaracao.regimeWhite', {}, locale)}</option>
                </select>
              </div>

              <div class="form-group">
                <label class="checkbox-label">
                  <input type="checkbox" id="cfg-invoice" ${perfil?.registrado_invoice ? 'checked' : ''} />
                  <span>${ot('configuracoes.invoiceRegisteredLabel', {}, locale)}</span>
                </label>
              </div>

              <div class="form-group">
                <label for="cfg-numero-invoice">${ot('configuracoes.invoiceNumberLabel', {}, locale)}</label>
                <div class="invoice-field-row">
                  <input type="text" id="cfg-numero-invoice" placeholder="T0000000000000" value="${escapeHtml(perfil?.numero_invoice)}" />
                  <button type="button" class="btn btn-outline btn-sm" id="btn-verify-invoice-cfg">🔍 ${ot('common.verify', {}, locale)}</button>
                </div>
                <div id="invoice-verify-result-cfg"></div>
              </div>

              <div class="form-group">
                <label for="cfg-my-number">
                  ${ot('configuracoes.myNumberLabel', {}, locale)}
                  <span class="warning-badge">${ot('configuracoes.myNumberWarning', {}, locale)}</span>
                </label>
                <input type="text" id="cfg-my-number" placeholder="${ot('configuracoes.myNumberPlaceholder', {}, locale)}" value="${escapeHtml(perfil?.my_number)}" />
              </div>

              <div class="form-group">
                <label for="cfg-ano-fiscal">${ot('configuracoes.fiscalYearLabel', {}, locale)}</label>
                <input type="number" id="cfg-ano-fiscal" placeholder="${currentYear}" value="${perfil?.ano_fiscal_atual || currentYear}" />
              </div>
            </div>

            <!-- CICLO DA FOLHA / PONTO (締め日) -->
            <div class="tax-form-section" style="margin-top: var(--space-6);">
              <div class="tax-form-section-header">
                <div>
                  <h3>${escapeHtml(ot('configuracoes.cycleSectionTitle', {}, locale))}</h3>
                  <p class="tax-form-section-desc">${escapeHtml(ot('configuracoes.cycleSectionSubtitle', {}, locale))}</p>
                </div>
                <span id="cfg-ciclo-local-badge" class="fiscal-badge fiscal-badge-info" style="display:${hasLocalOnlyCycle ? 'inline-flex' : 'none'};">${escapeHtml(loc('Salvo localmente', 'ローカル保存中', 'Saved locally', 'Guardado local', locale))}</span>
              </div>

              <div class="form-grid">
                <div class="form-group" style="grid-column: 1 / -1;">
                  <label for="cfg-ciclo-dia-inicio">${escapeHtml(ot('configuracoes.cycleStartDayLabel', {}, locale))}</label>
                  <select id="cfg-ciclo-dia-inicio" style="font-variant-numeric: tabular-nums;">
                    ${cicloDayOptionsHtml}
                  </select>
                  <small id="cfg-ciclo-preview" style="color: var(--color-text-secondary); font-size: 0.82rem; margin-top: 0.35rem; display: block; font-variant-numeric: tabular-nums;">
                    ${escapeHtml(buildCyclePreviewText(initialCicloDiaInicio))}
                  </small>
                  <small id="cfg-ciclo-clamp-note" style="color: var(--color-text-secondary); font-size: 0.78rem; margin-top: 0.25rem; display: ${initialCicloDiaInicio >= 29 ? 'block' : 'none'};">
                    ${escapeHtml(ot('configuracoes.cycleClampNote', {}, locale))}
                  </small>
                  <div id="cfg-ciclo-transition-warning" class="fiscal-warning" style="margin-top: 0.65rem; display: none;">
                    <span>⚠️</span>
                    <span>${escapeHtml(ot('configuracoes.cycleTransitionWarning', {}, locale))}</span>
                  </div>
                </div>
              </div>
            </div>

            <!-- NOVA SEÇÃO: PERFIL FISCAL (個人事業主 — FY2026/2027) -->
            <div class="tax-form-section" style="margin-top: var(--space-6);">
              <div class="tax-form-section-header">
                <div>
                  <h3>${escapeHtml(tt('profile.sectionTitle', {}, locale))} — FY2026 / FY2027</h3>
                  <p class="tax-form-section-desc">${escapeHtml(tt('profile.sectionDesc', {}, locale))}</p>
                </div>
                ${hasLocalOnlyTax ? `<span class="fiscal-badge fiscal-badge-info">${escapeHtml(loc('Salvo localmente', 'ローカル保存中', 'Saved locally', 'Guardado local', locale))}</span>` : ''}
              </div>

              <div class="form-grid">
                <div class="form-group" style="grid-column: 1 / -1;">
                  <label for="cfg-blue-tier">${escapeHtml(tt('profile.blueReturnTierLabel', {}, locale))}</label>
                  <select id="cfg-blue-tier">
                    <option value="75" ${blueTier === '75' ? 'selected' : ''}>${escapeHtml(tt('profile.blueTier75', {}, locale))}</option>
                    <option value="65" ${blueTier === '65' ? 'selected' : ''}>${escapeHtml(tt('profile.blueTier65', {}, locale))}</option>
                    <option value="55" ${blueTier === '55' ? 'selected' : ''}>${escapeHtml(tt('profile.blueTier55', {}, locale))}</option>
                    <option value="10" ${blueTier === '10' ? 'selected' : ''}>${escapeHtml(tt('profile.blueTier10', {}, locale))}</option>
                    <option value="0" ${blueTier === '0' ? 'selected' : ''}>${escapeHtml(tt('profile.blueTier0', {}, locale))}</option>
                  </select>
                  <small style="color: var(--color-text-secondary); font-size: 0.78rem; margin-top: 0.25rem; display: block;">
                    ${escapeHtml(loc(
                      '¥750.000 aplica-se a partir de FY2027 com e-Tax + livros eletrônicos qualificados (優良な電子帳簿保存 / 特定電子計算機処理システム).',
                      '75万円控除は2027年分（令和9年分）以降、e-Tax＋優良な電子帳簿保存または特定電子計算機処理システムの利用で適用されます。',
                      '¥750,000 applies from FY2027 with e-Tax + qualified electronic books (優良な電子帳簿保存 / 特定電子計算機処理システム).',
                      '¥750.000 aplica desde FY2027 con e-Tax + libros electrónicos calificados (優良な電子帳簿保存 / 特定電子計算機処理システム).',
                      locale
                    ))}
                  </small>
                </div>

                <div class="form-group">
                  <label for="cfg-consumption-method">${escapeHtml(tt('profile.consumptionMethodLabel', {}, locale))}</label>
                  <select id="cfg-consumption-method">
                    <option value="exempt" ${consumptionMethod === 'exempt' ? 'selected' : ''}>${escapeHtml(tt('profile.consumptionExempt', {}, locale))}</option>
                    <option value="2wari" ${consumptionMethod === '2wari' ? 'selected' : ''}>${escapeHtml(tt('profile.consumption2wari', {}, locale))}</option>
                    <option value="3wari" ${consumptionMethod === '3wari' ? 'selected' : ''}>${escapeHtml(tt('profile.consumption3wari', {}, locale))}</option>
                    <option value="simplified" ${consumptionMethod === 'simplified' ? 'selected' : ''}>${escapeHtml(tt('profile.consumptionSimplified', {}, locale))}</option>
                    <option value="standard" ${consumptionMethod === 'standard' ? 'selected' : ''}>${escapeHtml(tt('profile.consumptionStandard', {}, locale))}</option>
                  </select>
                </div>

                <div class="form-group" id="cfg-simplified-class-group" style="${consumptionMethod === 'simplified' ? '' : 'opacity:0.55;'}">
                  <label for="cfg-simplified-class">${escapeHtml(tt('profile.simplifiedClassLabel', {}, locale))}</label>
                  <select id="cfg-simplified-class" ${consumptionMethod === 'simplified' ? '' : 'disabled'}>
                    <option value="1" ${simplifiedClass === 1 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass1', {}, locale))}</option>
                    <option value="2" ${simplifiedClass === 2 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass2', {}, locale))}</option>
                    <option value="3" ${simplifiedClass === 3 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass3', {}, locale))}</option>
                    <option value="4" ${simplifiedClass === 4 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass4', {}, locale))}</option>
                    <option value="5" ${simplifiedClass === 5 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass5', {}, locale))}</option>
                    <option value="6" ${simplifiedClass === 6 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass6', {}, locale))}</option>
                  </select>
                </div>

                <div class="form-group">
                  <label for="cfg-accounting-method">${escapeHtml(tt('profile.accountingMethodLabel', {}, locale))}</label>
                  <select id="cfg-accounting-method">
                    <option value="tax_inclusive" ${accountingMethod === 'tax_inclusive' ? 'selected' : ''}>${escapeHtml(tt('profile.accountingInclusive', {}, locale))}</option>
                    <option value="tax_exclusive" ${accountingMethod === 'tax_exclusive' ? 'selected' : ''}>${escapeHtml(tt('profile.accountingExclusive', {}, locale))}</option>
                  </select>
                </div>

                <div class="form-group">
                  <label for="cfg-business-tax-type">${escapeHtml(tt('profile.localBusinessTaxTypeLabel', {}, locale))}</label>
                  <select id="cfg-business-tax-type">
                    <option value="type1" ${businessTaxType === 'type1' ? 'selected' : ''}>${escapeHtml(tt('profile.businessTaxType1', {}, locale))}</option>
                    <option value="type2" ${businessTaxType === 'type2' ? 'selected' : ''}>${escapeHtml(tt('profile.businessTaxType2', {}, locale))}</option>
                    <option value="type3_standard" ${businessTaxType === 'type3_standard' ? 'selected' : ''}>${escapeHtml(tt('profile.businessTaxType3', {}, locale))}</option>
                    <option value="type3_reduced" ${businessTaxType === 'type3_reduced' ? 'selected' : ''}>${escapeHtml(tt('profile.businessTaxType3_3pct', {}, locale))}</option>
                    <option value="exempt" ${businessTaxType === 'exempt' ? 'selected' : ''}>${escapeHtml(loc('Isento (0% — atividade não tributada)', '非課税業種（0%）', 'Exempt (0% — non-taxable business)', 'Exento (0% — actividad no gravada)', locale))}</option>
                  </select>
                </div>

                <div class="form-group">
                  <label for="cfg-employee-count">${escapeHtml(tt('profile.employeeCountLabel', {}, locale))}</label>
                  <input type="number" id="cfg-employee-count" min="0" step="1" value="${employeeCount}" />
                  <small style="color: var(--color-text-secondary); font-size: 0.78rem; margin-top: 0.25rem; display: block;">
                    ${escapeHtml(loc(
                      'Regra 少額減価償却資産 FY2026: até 400 funcionários (<¥400.000).',
                      '少額減価償却資産の特例（2026年4月〜）は従業員400人以下が対象です。',
                      'FY2026 small-asset rule (<¥400k) applies to businesses with ≤400 employees.',
                      'Regla FY2026 (<¥400k) aplica a negocios con ≤400 empleados.',
                      locale
                    ))}
                  </small>
                </div>

                <div class="form-group">
                  <label for="cfg-apportionment-ratio">${escapeHtml(tt('profile.defaultApportionmentLabel', {}, locale))}</label>
                  <input type="number" id="cfg-apportionment-ratio" min="0" max="100" step="1" value="${apportionmentPct}" />
                  <small style="color: var(--color-text-secondary); font-size: 0.78rem; margin-top: 0.25rem; display: block;">
                    ${escapeHtml(tt('profile.defaultApportionmentHint', {}, locale))}
                  </small>
                </div>

                <div class="form-group">
                  <label for="cfg-prior-prior-rev">${escapeHtml(tt('profile.priorPriorYearRevenueLabel', {}, locale))}</label>
                  <input type="number" id="cfg-prior-prior-rev" min="0" step="1" placeholder="0" value="${priorPriorRevenue}" />
                  <small style="color: var(--color-text-secondary); font-size: 0.78rem; margin-top: 0.25rem; display: block;">
                    ${escapeHtml(tt('profile.priorPriorYearRevenueHint', {}, locale))}
                  </small>
                  <div id="cfg-prior-rev-warning" class="fiscal-warning" style="margin-top:0.5rem; display:${priorPriorRevenue > 10_000_000 ? 'flex' : 'none'};">
                    <span>⚠️</span>
                    <span>${escapeHtml(tt('profile.priorPriorOver10mWarning', {}, locale))}</span>
                  </div>
                </div>

                <div class="form-group" style="display:flex; flex-direction:column; gap:0.65rem; justify-content:center;">
                  <label class="checkbox-label">
                    <input type="checkbox" id="cfg-small-amount-exc" ${smallAmountEligible ? 'checked' : ''} />
                    <span>${escapeHtml(tt('profile.smallAmountExceptionLabel', {}, locale))} <small style="color:var(--color-text-secondary);">(${escapeHtml(loc('até 2029-09-30', '2029年9月30日まで', 'until 2029-09-30', 'hasta 2029-09-30', locale))})</small></span>
                  </label>
                  <label class="checkbox-label">
                    <input type="checkbox" id="cfg-carryforward-loss" ${hasCarryforwardLoss ? 'checked' : ''} />
                    <span>${escapeHtml(loc(
                      'Possui prejuízo a compensar (guarda de documentos 10 anos / compensação Azul 3 anos)',
                      '繰越損失あり（帳簿書類10年保存／青色3年繰越控除フラグ）',
                      'Has carryforward loss (10-year retention / 3-year Blue loss carryforward flag)',
                      'Tiene pérdida arrastrable (retención 10 años / arrastre Azul 3 años)',
                      locale
                    ))}</span>
                  </label>
                </div>
              </div>
            </div>

            <!-- NOVA SEÇÃO: INTELIGÊNCIA ARTIFICIAL -->
            <div class="form-section-divider" style="margin: var(--space-6) 0 var(--space-4); border-top: 1px solid var(--color-border); padding-top: var(--space-4);">
              <h2>${ot('configuracoes.aiSectionTitle', {}, locale)}</h2>
              <p style="font-size: var(--font-size-sm); color: var(--color-text-secondary); margin-bottom: var(--space-4);">
                ${ot('configuracoes.aiSectionDesc', {}, locale)}
              </p>
              <div class="form-group">
                <label for="cfg-gemini-key">${ot('configuracoes.geminiKeyLabel', {}, locale)}</label>
                <input type="password" id="cfg-gemini-key" placeholder="AIzaSy..." value="${escapeHtml(perfil?.gemini_api_key || '')}" />
              </div>
            </div>

            <div class="form-actions">
              <button type="submit" class="btn btn-primary" id="config-save-btn">
                ${ot('configuracoes.saveBtn', {}, locale)}
              </button>
            </div>
          </form>

          <!-- NOVA SEÇÃO: ESTILO DOS ÍCONES -->
          <div class="card" style="margin-top: 1.5rem;">
            <div style="margin-bottom: 1.25rem;">
              <h3 style="margin: 0 0 0.25rem 0; font-size: 1.1rem; color: var(--color-text); display: flex; align-items: center; gap: 0.5rem;">
                <span>🎨</span> ${ot('configuracoes.layoutTitle', {}, locale)}
              </h3>
              <p style="margin: 0; font-size: 0.85rem; color: var(--color-text-secondary);">
                ${ot('configuracoes.layoutDesc', {}, locale)}
              </p>
            </div>
            ${renderLayoutPicker(locale)}
          </div>

          <!-- Seção de Segurança & Alteração de Senha -->
          <div class="card" style="margin-top: 1.5rem;">
            <div style="margin-bottom: 1.25rem;">
              <h3 style="margin: 0 0 0.25rem 0; font-size: 1.1rem; color: var(--color-text); display: flex; align-items: center; gap: 0.5rem;">
                <span>🔒</span> ${ot('configuracoes.securityTitle', {}, locale)}
              </h3>
              <p style="margin: 0; font-size: 0.85rem; color: var(--color-text-secondary);">
                ${ot('configuracoes.securitySubtitle', {}, locale)}
              </p>
            </div>

            <form id="form-alterar-senha">
              <div id="pwd-change-error" class="alert alert-error" style="display:none; margin-bottom: 1rem; font-size: 0.85rem;"></div>
              <div id="pwd-change-success" class="alert alert-success" style="display:none; margin-bottom: 1rem; font-size: 0.85rem;"></div>

              <div class="form-grid">
                <div class="form-group">
                  <label for="cfg-nova-senha">${ot('configuracoes.newPasswordLabel', {}, locale)}</label>
                  <input type="password" id="cfg-nova-senha" placeholder="${ot('configuracoes.newPasswordPlaceholder', {}, locale)}" minlength="6" autocomplete="new-password" required />
                </div>

                <div class="form-group">
                  <label for="cfg-confirmar-senha">${ot('configuracoes.confirmPasswordLabel', {}, locale)}</label>
                  <input type="password" id="cfg-confirmar-senha" placeholder="${ot('configuracoes.confirmPasswordPlaceholder', {}, locale)}" minlength="6" autocomplete="new-password" required />
                </div>
              </div>

              <div class="form-actions" style="margin-top: 1rem;">
                <button type="submit" class="btn btn-primary" id="btn-alterar-senha">
                  ${ot('configuracoes.updatePasswordBtn', {}, locale)}
                </button>
              </div>
            </form>
          </div>

          <!-- Zona de Perigo / Excluir Cadastro -->
          <div class="card" style="margin-top: 2rem; border-color: var(--color-error-border); background: var(--color-error-bg);">
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem;">
              <div>
                <h3 style="margin: 0 0 0.25rem 0; font-size: 1rem; color: var(--color-error); display: flex; align-items: center; gap: 0.5rem;">
                  <span>⚠️</span> ${ot('configuracoes.dangerTitle', {}, locale)}
                </h3>
                <p style="margin: 0; font-size: 0.85rem; color: var(--color-text-secondary);">
                  ${ot('configuracoes.dangerDesc', {}, locale)}
                </p>
              </div>
              <button type="button" class="btn btn-outline" id="btn-excluir-conta-perfil" style="border-color: var(--color-error-border); color: var(--color-error);" title="${ot('configuracoes.deleteAccountTitle', {}, locale)}">
                ${ot('configuracoes.deleteAccountBtn', {}, locale)}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  `;

  bindSidebarEvents(() => renderConfiguracoes(app));

  // Seletor de estilo dos ícones (layout)
  document.querySelectorAll('.layout-picker .layout-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      const version = btn.dataset.version;
      setLayoutVersion(version);
      document.querySelectorAll('.layout-picker .layout-option').forEach((b) => {
        const ativo = b.dataset.version === version;
        b.classList.toggle('is-active', ativo);
        b.setAttribute('aria-checked', String(ativo));
      });
    });
  });

  // Dynamic regime update when year changes
  document.getElementById('cfg-ano-fiscal')?.addEventListener('change', () => {
    const ano = document.getElementById('cfg-ano-fiscal').value;
    const regimeSelect = document.getElementById('cfg-regime');
    const porAno = perfil?.regime_por_ano || {};
    const regimeParaAno = porAno[String(ano)] || '';
    regimeSelect.value = regimeParaAno;
  });

  // Toggle simplified_business_class when consumption_tax_method changes
  const ctMethodEl = document.getElementById('cfg-consumption-method');
  const ctClassEl = document.getElementById('cfg-simplified-class');
  const ctClassGroup = document.getElementById('cfg-simplified-class-group');
  ctMethodEl?.addEventListener('change', () => {
    const isSimplified = ctMethodEl.value === 'simplified';
    if (ctClassEl) ctClassEl.disabled = !isSimplified;
    if (ctClassGroup) ctClassGroup.style.opacity = isSimplified ? '1' : '0.55';
  });

  // Live payroll cycle preview, clamp note, and informative transition warning
  const cicloEl = document.getElementById('cfg-ciclo-dia-inicio');
  const cicloPreviewEl = document.getElementById('cfg-ciclo-preview');
  const cicloClampNoteEl = document.getElementById('cfg-ciclo-clamp-note');
  const cicloTransitionWarnEl = document.getElementById('cfg-ciclo-transition-warning');
  const cicloLocalBadgeEl = document.getElementById('cfg-ciclo-local-badge');
  cicloEl?.addEventListener('change', () => {
    const val = normalizeCicloDiaInicio(cicloEl.value);
    if (cicloPreviewEl) cicloPreviewEl.textContent = buildCyclePreviewText(val);
    if (cicloClampNoteEl) cicloClampNoteEl.style.display = val >= 29 ? 'block' : 'none';
    if (cicloTransitionWarnEl) cicloTransitionWarnEl.style.display = val !== initialCicloDiaInicio ? 'flex' : 'none';
  });

  // Live >¥10M prior-prior-year revenue warning
  const priorRevEl = document.getElementById('cfg-prior-prior-rev');
  const priorRevWarn = document.getElementById('cfg-prior-rev-warning');
  priorRevEl?.addEventListener('input', () => {
    const val = Number(priorRevEl.value) || 0;
    if (priorRevWarn) priorRevWarn.style.display = val > 10_000_000 ? 'flex' : 'none';
  });

  // Invoice verification
  document.getElementById('btn-verify-invoice-cfg')?.addEventListener('click', async () => {
    const num = document.getElementById('cfg-numero-invoice')?.value;
    const container = document.getElementById('invoice-verify-result-cfg');
    if (!container) return;
    container.innerHTML = renderInvoiceVerifyResult({ loading: true });
    const result = await verifyInvoiceNumber(num);
    container.innerHTML = renderInvoiceVerifyResult(result);
  });

  const form = document.getElementById('config-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorDiv = document.getElementById('config-error');
    const successDiv = document.getElementById('config-success');
    const btn = document.getElementById('config-save-btn');

    errorDiv.style.display = 'none';
    successDiv.style.display = 'none';
    btn.disabled = true;
    btn.textContent = ot('common.saving', {}, locale);

    const anoSelecionado = parseInt(document.getElementById('cfg-ano-fiscal').value, 10) || currentYear;
    const regimeSelecionado = document.getElementById('cfg-regime').value || null;
    const regimeAtualizado = regimeSelecionado
      ? { ...(perfil?.regime_por_ano || {}), [String(anoSelecionado)]: regimeSelecionado }
      : { ...(perfil?.regime_por_ano || {}) };

    const rawRatioPct = Number(document.getElementById('cfg-apportionment-ratio').value);
    const clampedPct = Number.isFinite(rawRatioPct) ? Math.max(0, Math.min(100, rawRatioPct)) : 100;
    const ratioDecimal = Math.round((clampedPct / 100) * 10000) / 10000;

    const rawEmp = parseInt(document.getElementById('cfg-employee-count').value, 10);
    const rawPriorRev = Number(document.getElementById('cfg-prior-prior-rev').value);
    const rawClass = parseInt(document.getElementById('cfg-simplified-class').value, 10);
    const rawCicloVal = document.getElementById('cfg-ciclo-dia-inicio')?.value;
    const parsedCiclo = rawCicloVal === undefined || rawCicloVal === '' ? NaN : Number(rawCicloVal);
    if (!Number.isInteger(parsedCiclo) || parsedCiclo < 1 || parsedCiclo > 31) {
      errorDiv.textContent = ot('configuracoes.cycleStartDayError', {}, locale);
      errorDiv.style.display = 'block';
      btn.disabled = false;
      btn.textContent = ot('configuracoes.saveBtn', {}, locale);
      return;
    }
    const cicloDiaInicioSelecionado = normalizeCicloDiaInicio(parsedCiclo);

    const basePayload = {
      id: userId,
      nome: document.getElementById('cfg-nome').value.trim(),
      moeda: document.getElementById('cfg-moeda').value.trim() || '¥',
      valor_hora_padrao: parseFloat(document.getElementById('cfg-valor-hora').value) || 0,
      regime_declaracao: regimeSelecionado,
      regime_por_ano: regimeAtualizado,
      registrado_invoice: document.getElementById('cfg-invoice').checked,
      numero_invoice: document.getElementById('cfg-numero-invoice').value.trim(),
      my_number: document.getElementById('cfg-my-number').value.trim(),
      ano_fiscal_atual: anoSelecionado,
      gemini_api_key: document.getElementById('cfg-gemini-key').value.trim(),
    };

    const extendedFields = {
      blue_return_tier: document.getElementById('cfg-blue-tier').value || '65',
      consumption_tax_method: document.getElementById('cfg-consumption-method').value || 'exempt',
      simplified_business_class: Number.isFinite(rawClass) ? Math.min(Math.max(rawClass, 1), 6) : 5,
      accounting_method: document.getElementById('cfg-accounting-method').value || 'tax_inclusive',
      invoice_small_amount_exception_eligible: Boolean(document.getElementById('cfg-small-amount-exc').checked),
      employee_count: Number.isFinite(rawEmp) && rawEmp >= 0 ? rawEmp : 0,
      business_tax_type: document.getElementById('cfg-business-tax-type').value || 'type1',
      business_apportionment_ratio: ratioDecimal,
      prior_prior_year_revenue: Number.isFinite(rawPriorRev) && rawPriorRev >= 0 ? rawPriorRev : 0,
      has_carryforward_loss: Boolean(document.getElementById('cfg-carryforward-loss').checked),
      ciclo_dia_inicio: cicloDiaInicioSelecionado,
    };

    try {
      const fullPayload = { ...basePayload, ...extendedFields };
      const { error } = await supabase
        .from('perfil_usuario')
        .upsert(fullPayload, { onConflict: 'id' });

      if (error && isMissingColumnError(error)) {
        // Fallback: save base columns to Supabase + extended tax profile to localStorage
        const { error: baseErr } = await supabase
          .from('perfil_usuario')
          .upsert(basePayload, { onConflict: 'id' });
        if (baseErr) throw baseErr;

        writeLocalTaxProfile(userId, extendedFields);
        perfil = { ...fullPayload };
        initialCicloDiaInicio = cicloDiaInicioSelecionado;
        if (cicloTransitionWarnEl) cicloTransitionWarnEl.style.display = 'none';
        if (cicloLocalBadgeEl) cicloLocalBadgeEl.style.display = 'inline-flex';

        successDiv.textContent = loc(
          `${ot('configuracoes.saveSuccess', {}, locale)} (Perfil Fiscal estendido salvo localmente até a migração do banco ser aplicada.)`,
          `${ot('configuracoes.saveSuccess', {}, locale)}（拡張税務プロフィールはDBマイグレーション適用までローカルに保存されました。）`,
          `${ot('configuracoes.saveSuccess', {}, locale)} (Extended tax profile saved locally until the database migration is applied.)`,
          `${ot('configuracoes.saveSuccess', {}, locale)} (Perfil fiscal extendido guardado localmente hasta aplicar la migración de base de datos.)`,
          locale
        );
        successDiv.style.display = 'block';
      } else if (error) {
        throw error;
      } else {
        // Full DB save succeeded; keep local cache clear so DB stays authoritative
        removeLocalTaxProfile(userId);
        perfil = { ...fullPayload };
        initialCicloDiaInicio = cicloDiaInicioSelecionado;
        if (cicloTransitionWarnEl) cicloTransitionWarnEl.style.display = 'none';
        if (cicloLocalBadgeEl) cicloLocalBadgeEl.style.display = 'none';
        successDiv.textContent = ot('configuracoes.saveSuccess', {}, locale);
        successDiv.style.display = 'block';
      }
    } catch (err) {
      // Preserve extended fields locally even on unexpected errors
      writeLocalTaxProfile(userId, extendedFields);
      errorDiv.textContent = err.message || ot('configuracoes.saveError', {}, locale);
      errorDiv.style.display = 'block';
    } finally {
      btn.disabled = false;
      btn.textContent = ot('configuracoes.saveBtn', {}, locale);
    }
  });

  // Ação de Alteração de Senha
  const formAlterarSenha = document.getElementById('form-alterar-senha');
  const pwdError = document.getElementById('pwd-change-error');
  const pwdSuccess = document.getElementById('pwd-change-success');
  const btnAlterarSenha = document.getElementById('btn-alterar-senha');

  formAlterarSenha?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const novaSenha = document.getElementById('cfg-nova-senha')?.value || '';
    const confirmarSenha = document.getElementById('cfg-confirmar-senha')?.value || '';

    pwdError.style.display = 'none';
    pwdSuccess.style.display = 'none';

    if (novaSenha.length < 6) {
      pwdError.textContent = ot('configuracoes.errPasswordMin', {}, locale);
      pwdError.style.display = 'block';
      return;
    }

    if (novaSenha !== confirmarSenha) {
      pwdError.textContent = ot('configuracoes.errPasswordMismatch', {}, locale);
      pwdError.style.display = 'block';
      return;
    }

    btnAlterarSenha.disabled = true;
    btnAlterarSenha.textContent = ot('configuracoes.updatingPasswordBtn', {}, locale);

    try {
      const { error } = await supabase.auth.updateUser({
        password: novaSenha
      });

      if (error) throw error;

      pwdSuccess.textContent = ot('configuracoes.passwordSuccess', {}, locale);
      pwdSuccess.style.display = 'block';
      formAlterarSenha.reset();
    } catch (err) {
      pwdError.textContent = err.message || ot('configuracoes.passwordError', {}, locale);
      pwdError.style.display = 'block';
    } finally {
      btnAlterarSenha.disabled = false;
      btnAlterarSenha.textContent = ot('configuracoes.updatePasswordBtn', {}, locale);
    }
  });

  // Ação de exclusão de cadastro / perfil do usuário
  document.getElementById('btn-excluir-conta-perfil')?.addEventListener('click', async () => {
    if (!confirm(ot('configuracoes.confirmDelete1', {}, locale))) {
      return;
    }
    if (!confirm(ot('configuracoes.confirmDelete2', {}, locale))) {
      return;
    }

    try {
      if (userId) {
        await supabase.from('perfil_usuario').delete().eq('id', userId);
        await supabase.from('registro_diario').delete().eq('usuario_id', userId);
        await supabase.from('despesa').delete().eq('usuario_id', userId);
        await supabase.from('recibo').delete().eq('usuario_id', userId);
      }
      sessionStorage.clear();
      try {
        if (userId) {
          localStorage.removeItem(`keiro_trabalhadores_${userId}`);
          localStorage.removeItem(`keiro_registros_${userId}`);
          localStorage.removeItem(`${TAX_PROFILE_STORAGE_PREFIX}${userId}`);
          localStorage.removeItem(`keiro_fixed_assets_${userId}`);
        }
        localStorage.removeItem('keiro_mock_trabalhadores');
        localStorage.removeItem('keiro_mock_registros');
        localStorage.removeItem('keiro_gestor_selected_worker');
      } catch (e) { }

      alert(ot('configuracoes.deleteSuccess', {}, locale));
      await supabase.auth.signOut();
      navigate('/login');
    } catch (err) {
      alert(ot('configuracoes.deleteError', { msg: err.message || err }, locale));
    }
  });
}
