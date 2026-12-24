/**
 * 確定申告ナビ (6-Step Guided Blue/White Return Filing Navigator — V3)
 * Steps:
 *  1. Settings & 優良な電子帳簿保存 (FY2026 vs FY2027 ¥750k readiness)
 *  2. Sync & Journal Review (idempotent buildSyncedJournalEntries)
 *  3. Year-End Adjustments (家事按分, 期末棚卸, 固定資産 + ¥3M cap & 償却資産税)
 *  4. Deductions & Return Summary (IT+Surtax, RT, Business Tax, CT, B/S Equilibrium)
 *  5. AI Pre-Filing Audit (0–100 score, sorted findings, optional Gemini summary)
 *  6. Export & Lock Fiscal Year (25-col Yayoi CSV, 4-page PDF, lock_year audit)
 */

import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { getLocale, getIntlLocale, renderLangSwitcher } from '../i18n.js';
import { lt } from '../locales/ledger-i18n.js';
import { ot } from '../locales/ops-i18n.js';
import { SYSTEM_ACCOUNTS, mergeWithCustomAccounts } from '../ledger/chart-of-accounts.js';
import { buildBalanceSheet, buildTrialBalance } from '../ledger/ledger-reports.js';
import { buildSyncedJournalEntries } from '../ledger/ledger-sync.js';
import { exportYayoiJournalCsv, buildDownloadableCsvBlob } from '../ledger/yayoi-export.js';
import { runPreFilingAudit, summarizeAuditWithAI } from '../ledger/ai-auditor.js';
import { computeTaxReturn } from '../tax/income-tax-engine.js';
import { computeConsumptionTax } from '../tax/consumption-tax-engine.js';
import { summarizeFixedAssets } from '../tax/depreciation.js';
import { exportTaxReturnPDF } from '../tax/pdf-return.js';
import { toFiniteNumber } from '../tax/rules-jp.js';

const MIXED_ACCOUNTS = [
  { code: '603', nta: '03', jp: '水道光熱費' },
  { code: '605', nta: '05', jp: '通信費' },
  { code: '608', nta: '08', jp: '損害保険料' },
  { code: '614', nta: '14', jp: '地代家賃' },
  { code: '615', nta: '15', jp: '利子割引料' },
];

const TAX_PROFILE_STORAGE_PREFIX = 'keiro_tax_profile_';

function loc(pt, jp, en, es, locale = getLocale()) {
  if (locale === 'jp') return jp;
  if (locale === 'en') return en;
  if (locale === 'es') return es;
  return pt;
}

function isMissingV3Error(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || '');
  return (
    code === '42P01' ||
    code === '42703' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    /does not exist|schema cache|not found|column/i.test(msg)
  );
}

function readJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function showToast(msg, isError = false) {
  const toast = document.createElement('div');
  toast.className = `toast ${isError ? 'toast-error' : 'toast-success'}`;
  toast.textContent = msg;
  document.body.appendChild(toast);
  setTimeout(() => toast.classList.add('toast-show'), 10);
  setTimeout(() => {
    toast.classList.remove('toast-show');
    setTimeout(() => toast.remove(), 300);
  }, 3400);
}

function formatYen(amount, intlLocale) {
  const n = Math.round(toFiniteNumber(amount, 0));
  const abs = Math.abs(n).toLocaleString(intlLocale);
  return n < 0 ? `−¥${abs}` : `¥${abs}`;
}

function safeTitleFromFinding(finding, locale) {
  if (finding?.titleKey) {
    const translated = lt(finding.titleKey, {}, locale);
    if (translated && translated !== finding.titleKey) return translated;
  }
  return finding?.detail || finding?.id || '—';
}

function injectStyles() {
  if (document.getElementById('v3-navi-styles')) return;
  const style = document.createElement('style');
  style.id = 'v3-navi-styles';
  style.textContent = `
    .navi-progress-wrap {
      margin-bottom: 1rem;
    }
    .navi-progress-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.82rem;
      font-weight: 600;
      color: var(--color-text-secondary);
      margin-bottom: 0.4rem;
    }
    .navi-progress-track {
      width: 100%;
      height: 8px;
      border-radius: 999px;
      background: var(--color-surface-subtle);
      overflow: hidden;
      border: 1px solid var(--color-border-subtle);
    }
    .navi-progress-fill {
      height: 100%;
      border-radius: 999px;
      background: var(--color-primary);
      transition: width 0.25s ease;
    }
    .navi-stepper {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr));
      gap: 0.55rem;
      margin-bottom: 1.25rem;
    }
    .navi-step-btn {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.6rem 0.72rem;
      border-radius: 11px;
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface);
      color: var(--color-text-secondary);
      cursor: pointer;
      text-align: left;
      font-size: 0.79rem;
      font-weight: 600;
      transition: all 0.16s ease;
    }
    .navi-step-btn:hover {
      border-color: var(--color-primary);
    }
    .navi-step-btn.is-active {
      background: var(--color-primary);
      border-color: var(--color-primary);
      color: #ffffff;
    }
    .navi-step-btn.is-visited:not(.is-active) {
      background: var(--color-success-bg);
      border-color: var(--color-success-border);
      color: var(--color-success);
    }
    .navi-step-num {
      flex-shrink: 0;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 0.74rem;
      font-weight: 700;
      background: rgba(15, 23, 42, 0.08);
    }
    .navi-step-btn.is-active .navi-step-num {
      background: rgba(255, 255, 255, 0.25);
      color: #ffffff;
    }
    .navi-grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
      gap: 1rem;
    }
    .navi-grid-3 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
      gap: 1rem;
    }
    .navi-kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
      gap: 0.85rem;
      margin-bottom: 1rem;
    }
    .navi-kpi {
      background: var(--color-surface);
      border: 1px solid var(--color-border-subtle);
      border-radius: 13px;
      padding: 0.9rem 1rem;
    }
    .navi-kpi-label {
      font-size: 0.76rem;
      font-weight: 600;
      color: var(--color-text-muted);
    }
    .navi-kpi-val {
      font-size: 1.35rem;
      font-weight: 800;
      color: var(--color-text);
      margin-top: 0.2rem;
      font-variant-numeric: tabular-nums;
    }
    .navi-kpi-sub {
      font-size: 0.74rem;
      color: var(--color-text-muted);
      margin-top: 0.2rem;
    }
    .navi-kpi.is-ok .navi-kpi-val { color: var(--color-success); }
    .navi-kpi.is-warn .navi-kpi-val { color: var(--color-warning); }
    .navi-kpi.is-info .navi-kpi-val { color: var(--color-info); }
    .navi-check-row {
      display: flex;
      align-items: flex-start;
      gap: 0.65rem;
      padding: 0.68rem 0.8rem;
      border-radius: 10px;
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface-subtle);
      margin-bottom: 0.55rem;
      cursor: pointer;
    }
    .navi-check-row input[type="checkbox"] {
      margin-top: 0.18rem;
      width: 17px;
      height: 17px;
      flex-shrink: 0;
    }
    .navi-checklist-item {
      display: flex;
      align-items: center;
      gap: 0.55rem;
      padding: 0.48rem 0.2rem;
      border-bottom: 1px solid var(--color-border-subtle);
      font-size: 0.84rem;
    }
    .navi-checklist-item:last-child { border-bottom: none; }
    .navi-status-dot {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      font-size: 0.72rem;
      font-weight: 800;
      flex-shrink: 0;
    }
    .navi-dot-ok { background: var(--color-success-bg); color: var(--color-success); border: 1px solid var(--color-success-border); }
    .navi-dot-warn { background: var(--color-warning-bg); color: var(--color-warning); border: 1px solid var(--color-warning-border); }
    .navi-dot-err { background: rgba(220, 38, 38, 0.12); color: #b91c1c; border: 1px solid rgba(220, 38, 38, 0.35); }
    [data-theme="dark"] .navi-dot-err { color: #fca5a5; }
    .navi-banner {
      display: flex;
      align-items: flex-start;
      gap: 0.65rem;
      padding: 0.8rem 1rem;
      border-radius: 11px;
      font-size: 0.84rem;
      margin-bottom: 1rem;
      border: 1px solid var(--color-warning-border);
      background: var(--color-warning-bg);
      color: var(--color-warning);
    }
    .navi-banner-locked {
      border-color: var(--color-info-border);
      background: var(--color-info-bg);
      color: var(--color-info);
    }
    .navi-audit-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      flex-wrap: wrap;
      margin-bottom: 1rem;
    }
    .navi-score-wrap {
      display: flex;
      align-items: center;
      gap: 0.9rem;
    }
    .navi-score-circle {
      width: 72px;
      height: 72px;
      border-radius: 50%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 1.4rem;
      border: 4px solid var(--color-primary);
      background: var(--color-surface-solid);
      color: var(--color-text);
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }
    .navi-score-circle.score-good { border-color: var(--color-success); color: var(--color-success); }
    .navi-score-circle.score-warn { border-color: #d97706; color: var(--color-warning); }
    .navi-score-circle.score-err { border-color: #dc2626; color: #b91c1c; }
    [data-theme="dark"] .navi-score-circle.score-err { color: #fca5a5; }
    .navi-finding-card {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.85rem;
      flex-wrap: wrap;
      padding: 0.78rem 0.95rem;
      border-radius: 11px;
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface);
      margin-bottom: 0.55rem;
    }
    .navi-finding-card.sev-error {
      border-color: rgba(220, 38, 38, 0.35);
      background: rgba(220, 38, 38, 0.05);
    }
    .navi-finding-card.sev-warn {
      border-color: var(--color-warning-border);
      background: var(--color-warning-bg);
    }
    .navi-finding-card.sev-ok {
      border-color: var(--color-success-border);
      background: var(--color-success-bg);
    }
    .navi-sev-badge {
      display: inline-block;
      padding: 0.14rem 0.5rem;
      border-radius: 999px;
      font-size: 0.71rem;
      font-weight: 700;
      text-transform: uppercase;
      margin-bottom: 0.25rem;
    }
    .sev-error .navi-sev-badge { background: #dc2626; color: #ffffff; }
    .sev-warn .navi-sev-badge { background: #d97706; color: #ffffff; }
    .sev-ok .navi-sev-badge { background: #15803d; color: #ffffff; }
    .navi-ai-box {
      margin-top: 0.85rem;
      padding: 0.9rem 1rem;
      border-radius: 11px;
      border: 1px solid var(--color-info-border);
      background: var(--color-info-bg);
      color: var(--color-text);
      font-size: 0.85rem;
      white-space: pre-wrap;
      line-height: 1.55;
    }
    .navi-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.83rem;
    }
    .navi-table th, .navi-table td {
      padding: 0.48rem 0.6rem;
      border-bottom: 1px solid var(--color-border-subtle);
      text-align: left;
    }
    .navi-table th {
      color: var(--color-text-muted);
      font-size: 0.75rem;
      font-weight: 700;
    }
    .navi-num {
      text-align: right !important;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .navi-export-card {
      padding: 1.2rem;
      border-radius: 14px;
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface);
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
    }
    .navi-export-card h3 {
      margin: 0;
      font-size: 0.98rem;
      color: var(--color-text);
    }
    .navi-export-card p {
      margin: 0;
      font-size: 0.82rem;
      color: var(--color-text-muted);
      flex: 1;
    }
    .navi-nav-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
      flex-wrap: wrap;
      margin-top: 1.25rem;
      padding-top: 1rem;
      border-top: 1px solid var(--color-border-subtle);
    }
    .navi-disclaimer {
      margin-top: 1.5rem;
      padding: 0.85rem 1.05rem;
      border-radius: 11px;
      border: 1px solid var(--color-warning-border);
      background: var(--color-warning-bg);
      color: var(--color-warning);
      font-size: 0.82rem;
      line-height: 1.5;
    }
    .navi-cap-bar {
      width: 100%;
      height: 8px;
      border-radius: 999px;
      background: var(--color-surface-subtle);
      overflow: hidden;
      margin: 0.45rem 0;
    }
    .navi-cap-fill {
      height: 100%;
      background: var(--color-primary);
      border-radius: 999px;
    }
    .navi-cap-fill.is-over { background: #dc2626; }
  `;
  document.head.appendChild(style);
}

export async function renderDeclaracaoNavi(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    navigate('/login');
    return;
  }

  injectStyles();

  const currentYear = new Date().getFullYear();
  let selectedYear = currentYear;
  let initialYearLoaded = false;
  let activeStep = 1;
  let visitedSteps = new Set([1]);
  let migrationMissing = false;

  // Loaded data
  let perfil = {};
  let fiscalSettings = {
    ano_fiscal: selectedYear,
    excellent_electronic_books_enabled: false,
    eb_notice_filed: false,
    etax_enabled: false,
    opening_balance_confirmed: false,
    locked_at: null,
  };
  let accounts = [...SYSTEM_ACCOUNTS];
  let openingBalances = [];
  let journalEntries = [];
  let apportionmentRules = [];
  let resumos = [];
  let registros = [];
  let descontos = [];
  let despesas = [];
  let deductionsState = {};
  let extras = { family_employees: [], months_operated: 12, taxable_sales_8: 0, taxable_sales_10: 0, sales_customized: false, sales_tax_exclusive: false };
  let fixedAssets = [];

  // UI flags
  let isSavingSettings = false;
  let isSyncing = false;
  let isLocking = false;
  let isGeneratingAiSummary = false;
  let lastSyncMsg = '';
  let auditResult = null;
  let aiSummaryText = '';

  const settingsKey = () => `keiro_v3_fiscal_settings_${user.id}_${selectedYear}`;
  const openingKey = () => `keiro_v3_opening_balances_${user.id}_${selectedYear}`;
  const entriesKey = () => `keiro_v3_journal_entries_${user.id}_${selectedYear}`;
  const auditLogKey = () => `keiro_v3_journal_audit_${user.id}`;
  const apportKey = () => `keiro_v3_apportionment_rules_${user.id}_${selectedYear}`;
  const deductionsKey = () => `keiro_tax_deductions_${user.id}_${selectedYear}`;
  const extrasKey = () => `keiro_tax_extras_${user.id}_${selectedYear}`;
  const assetsKey = () => `keiro_fixed_assets_${user.id}`;

  async function loadAllData() {
    migrationMissing = false;
    aiSummaryText = '';
    lastSyncMsg = '';

    let dbPerfil = null;
    try {
      const { data } = await supabase.from('perfil_usuario').select('*').eq('id', user.id).maybeSingle();
      dbPerfil = data;
    } catch {
      // Ignore
    }
    const localTax = readJsonStorage(`${TAX_PROFILE_STORAGE_PREFIX}${user.id}`, {});
    perfil = { ...(localTax || {}), ...(dbPerfil || {}) };

    if (!initialYearLoaded) {
      initialYearLoaded = true;
      if (perfil.ano_fiscal_atual) {
        selectedYear = Number(perfil.ano_fiscal_atual) || currentYear;
      }
    }

    const [
      settingsRes,
      openingRes,
      entriesRes,
      apportRes,
      acctRes,
      resumosRes,
      registrosRes,
      descontosRes,
      despesasRes,
      dedRes,
      assetsRes,
    ] = await Promise.allSettled([
      supabase.from('fiscal_year_settings').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear).maybeSingle(),
      supabase.from('opening_balances').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
      supabase.from('journal_entries').select('*, journal_lines(*)').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear).order('tx_date', { ascending: true }).order('entry_no', { ascending: true }),
      supabase.from('apportionment_rules').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
      supabase.from('chart_of_accounts').select('*').or(`is_system.eq.true,usuario_id.eq.${user.id}`),
      supabase.from('resumo_mensal').select('*').eq('usuario_id', user.id).eq('ano', selectedYear),
      supabase.from('registro_diario').select('*').eq('usuario_id', user.id).eq('ano', selectedYear),
      supabase.from('desconto_mensal').select('*').eq('usuario_id', user.id).eq('ano', selectedYear),
      supabase.from('despesa').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
      supabase.from('tax_deductions').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear).maybeSingle(),
      supabase.from('fixed_assets').select('*').eq('usuario_id', user.id).order('acquisition_date', { ascending: false }),
    ]);

    // fiscal_year_settings
    const localSettings = readJsonStorage(settingsKey(), null);
    if (settingsRes.status === 'fulfilled' && !settingsRes.value.error) {
      fiscalSettings = {
        ano_fiscal: selectedYear,
        excellent_electronic_books_enabled: false,
        eb_notice_filed: false,
        etax_enabled: false,
        opening_balance_confirmed: false,
        locked_at: null,
        ...(settingsRes.value.data || localSettings || {}),
      };
    } else {
      if (settingsRes.status === 'fulfilled' && isMissingV3Error(settingsRes.value.error)) migrationMissing = true;
      fiscalSettings = {
        ano_fiscal: selectedYear,
        excellent_electronic_books_enabled: false,
        eb_notice_filed: false,
        etax_enabled: false,
        opening_balance_confirmed: false,
        locked_at: null,
        ...(localSettings || {}),
      };
    }

    // opening_balances
    if (openingRes.status === 'fulfilled' && !openingRes.value.error) {
      openingBalances = Array.isArray(openingRes.value.data) ? openingRes.value.data : [];
    } else {
      if (openingRes.status === 'fulfilled' && isMissingV3Error(openingRes.value.error)) migrationMissing = true;
      openingBalances = readJsonStorage(openingKey(), []);
    }

    // journal_entries + lines
    if (entriesRes.status === 'fulfilled' && !entriesRes.value.error) {
      journalEntries = (entriesRes.value.data || []).map((e) => ({
        ...e,
        lines: Array.isArray(e.journal_lines) ? e.journal_lines : (Array.isArray(e.lines) ? e.lines : []),
      }));
    } else {
      if (entriesRes.status === 'fulfilled' && isMissingV3Error(entriesRes.value.error)) migrationMissing = true;
      journalEntries = readJsonStorage(entriesKey(), []);
    }

    // apportionment_rules
    if (apportRes.status === 'fulfilled' && !apportRes.value.error) {
      apportionmentRules = Array.isArray(apportRes.value.data) ? apportRes.value.data : [];
    } else {
      if (apportRes.status === 'fulfilled' && isMissingV3Error(apportRes.value.error)) migrationMissing = true;
      apportionmentRules = readJsonStorage(apportKey(), []);
    }

    // custom accounts
    if (acctRes.status === 'fulfilled' && !acctRes.value.error && Array.isArray(acctRes.value.data)) {
      accounts = mergeWithCustomAccounts(acctRes.value.data.filter((a) => !a.is_system));
    }

    // Operational V2 tables
    resumos = (resumosRes.status === 'fulfilled' && !resumosRes.value.error ? resumosRes.value.data : []) || [];
    registros = (registrosRes.status === 'fulfilled' && !registrosRes.value.error ? registrosRes.value.data : []) || [];
    descontos = (descontosRes.status === 'fulfilled' && !descontosRes.value.error ? descontosRes.value.data : []) || [];
    despesas = (despesasRes.status === 'fulfilled' && !despesasRes.value.error ? despesasRes.value.data : []) || [];

    const localDed = readJsonStorage(deductionsKey(), {});
    deductionsState = dedRes.status === 'fulfilled' && !dedRes.value.error && dedRes.value.data
      ? { ...dedRes.value.data }
      : { ...(localDed || {}) };

    const savedExtras = readJsonStorage(extrasKey(), null);
    extras = {
      family_employees: Array.isArray(savedExtras?.family_employees)
        ? savedExtras.family_employees
        : (Array.isArray(perfil.family_employees) ? perfil.family_employees : []),
      months_operated: Math.min(12, Math.max(1, Math.round(toFiniteNumber(savedExtras?.months_operated, 12)))),
      taxable_sales_8: toFiniteNumber(savedExtras?.taxable_sales_8, 0),
      taxable_sales_10: toFiniteNumber(savedExtras?.taxable_sales_10, 0),
      sales_customized: Boolean(savedExtras?.sales_customized),
      sales_tax_exclusive: Boolean(savedExtras?.sales_tax_exclusive),
    };

    fixedAssets = assetsRes.status === 'fulfilled' && !assetsRes.value.error
      ? (assetsRes.value.data || [])
      : readJsonStorage(assetsKey(), []);

    auditResult = null;
  }

  function computeAllReports() {
    const trialBalance = buildTrialBalance(journalEntries, openingBalances, accounts);
    const balanceSheet = buildBalanceSheet(journalEntries, openingBalances, accounts, { year: selectedYear });
    const assetsSummary = summarizeFixedAssets(fixedAssets, selectedYear, perfil);

    const taxResult = computeTaxReturn({
      year: selectedYear,
      profile: perfil,
      resumos,
      registros,
      descontos,
      despesas,
      cogs: {
        opening: toFiniteNumber(deductionsState.cogs_opening, 0),
        purchases: toFiniteNumber(deductionsState.cogs_purchases, 0),
        closing: toFiniteNumber(deductionsState.cogs_closing, 0),
      },
      miscIncome: toFiniteNumber(deductionsState.misc_income, 0),
      householdConsumption: toFiniteNumber(deductionsState.household_consumption, 0),
      badDebtReserve: toFiniteNumber(deductionsState.bad_debt_reserve, 0),
      familyEmployees: extras.family_employees,
      carryforwardLoss: toFiniteNumber(deductionsState.carryforward_loss, 0),
      deductions: deductionsState,
      withholdingPaid: toFiniteNumber(deductionsState.withholding_paid, 0),
      taxCredits: toFiniteNumber(deductionsState.tax_credits, 0),
      fixedAssets,
      includeAssetsDepreciation: true,
      monthsOperated: extras.months_operated,
      businessTaxType: perfil.business_tax_type || 'type1',
    });

    const ctRegime = String(perfil.consumption_tax_method || 'exempt');
    const ctClass = Number(perfil.simplified_business_class) || 5;
    const sales8 = extras.sales_customized ? toFiniteNumber(extras.taxable_sales_8, 0) : 0;
    const sales10 = extras.sales_customized ? toFiniteNumber(extras.taxable_sales_10, 0) : taxResult.revenue.totalRevenue;

    const consumptionTax = computeConsumptionTax({
      year: selectedYear,
      regime: ctRegime,
      simplifiedClass: ctClass,
      taxableSales8: sales8,
      taxableSales10: sales10,
      salesTaxExclusive: Boolean(extras.sales_tax_exclusive),
      despesas,
      smallAmountExceptionEligible: Boolean(perfil.invoice_small_amount_exception_eligible),
    });

    const syncPreview = buildSyncedJournalEntries({
      year: selectedYear,
      resumos,
      descontos,
      despesas,
      fixedAssets,
      existingEntries: journalEntries,
      profile: perfil,
      fiscalSettings,
      usuarioId: user.id,
      actorId: user.id,
    });

    return {
      trialBalance,
      balanceSheet,
      assetsSummary,
      taxResult,
      consumptionTax,
      syncPreview,
    };
  }

  function runAuditNow(reports = null) {
    const r = reports || computeAllReports();
    auditResult = runPreFilingAudit({
      year: selectedYear,
      profile: perfil,
      fiscalSettings,
      trialBalance: r.trialBalance,
      balanceSheet: r.balanceSheet,
      entries: journalEntries,
      despesas,
      descontos,
      fixedAssets,
      apportionmentRules,
      deductions: deductionsState,
    });
    return auditResult;
  }

  async function saveFiscalSettings(locale) {
    isSavingSettings = true;
    renderView();
    const payload = {
      usuario_id: user.id,
      ano_fiscal: selectedYear,
      excellent_electronic_books_enabled: Boolean(fiscalSettings.excellent_electronic_books_enabled),
      eb_notice_filed: Boolean(fiscalSettings.eb_notice_filed),
      etax_enabled: Boolean(fiscalSettings.etax_enabled),
      opening_balance_confirmed: Boolean(fiscalSettings.opening_balance_confirmed),
      locked_at: fiscalSettings.locked_at || null,
    };
    writeJsonStorage(settingsKey(), payload);
    try {
      const { data, error } = await supabase
        .from('fiscal_year_settings')
        .upsert(payload, { onConflict: 'usuario_id,ano_fiscal' })
        .select()
        .single();
      if (error) {
        if (isMissingV3Error(error)) {
          migrationMissing = true;
          showToast(loc('Configurações salvas localmente (execute a migration V3).', 'ローカルに保存しました（V3マイグレーション未実行）。', 'Settings saved locally (run V3 migration).', 'Configuración guardada localmente (ejecuta migración V3).', locale));
        } else {
          throw error;
        }
      } else if (data) {
        fiscalSettings = data;
        showToast(loc('Configurações fiscais salvas!', '年度設定を保存しました！', 'Fiscal year settings saved!', '¡Configuración fiscal guardada!', locale));
      }
    } catch (err) {
      showToast(err?.message || String(err), true);
    } finally {
      isSavingSettings = false;
      auditResult = null;
      renderView();
    }
  }

  async function runOneClickSync(locale) {
    isSyncing = true;
    renderView();
    try {
      const syncOut = buildSyncedJournalEntries({
        year: selectedYear,
        resumos,
        descontos,
        despesas,
        fixedAssets,
        existingEntries: journalEntries,
        profile: perfil,
        fiscalSettings,
        usuarioId: user.id,
        actorId: user.id,
      });

      if (syncOut.entries.length === 0) {
        lastSyncMsg = lt('livroDiario.toasts.syncNoChanges', {}, locale);
        showToast(lastSyncMsg);
        isSyncing = false;
        renderView();
        return;
      }

      let dbUnavailable = migrationMissing;
      const inserted = [];
      const localAudit = readJsonStorage(auditLogKey(), []);

      for (const entry of syncOut.entries) {
        const entryLines = Array.isArray(entry.lines) ? entry.lines : [];
        if (!dbUnavailable) {
          const { data: jeData, error: jeErr } = await supabase
            .from('journal_entries')
            .insert({
              usuario_id: user.id,
              ano_fiscal: entry.ano_fiscal,
              entry_no: entry.entry_no,
              tx_date: entry.tx_date,
              description: entry.description,
              vendor_name: entry.vendor_name || null,
              invoice_number: entry.invoice_number || null,
              doc_type: entry.doc_type,
              source_table: entry.source_table,
              source_id: entry.source_id,
              status: 'posted',
              version: 1,
              integrity_hash: entry.integrity_hash,
            })
            .select()
            .single();

          if (jeErr) {
            if (isMissingV3Error(jeErr)) {
              migrationMissing = true;
              dbUnavailable = true;
            } else if (jeErr.code === '23505') {
              // Already synced — idempotent skip
              continue;
            } else {
              throw jeErr;
            }
          } else {
            const dbLines = entryLines.map((l) => ({
              entry_id: jeData.id,
              line_no: l.line_no,
              account_code: l.account_code,
              side: l.side,
              amount: l.amount,
              tax_class: l.tax_class,
              tax_rate: l.tax_rate,
              tax_amount: l.tax_amount,
              credit_rate: l.credit_rate,
              apportionment_ratio: l.apportionment_ratio,
              memo: l.memo || null,
            }));
            await supabase.from('journal_lines').insert(dbLines);
            await supabase.from('journal_audit_log').insert({
              usuario_id: user.id,
              entry_id: jeData.id,
              action: 'create',
              reason: `V2 Sync (${entry.source_table})`,
              before_snapshot: null,
              after_snapshot: { ...jeData, lines: dbLines },
              actor_id: user.id,
            });
            inserted.push({ ...jeData, lines: dbLines });
          }
        }

        if (dbUnavailable) {
          inserted.push(entry);
          localAudit.push({
            id: `jal_${Date.now()}_${inserted.length}`,
            usuario_id: user.id,
            entry_id: entry.id,
            action: 'create',
            reason: `V2 Sync (${entry.source_table})`,
            created_at: new Date().toISOString(),
          });
        }
      }

      journalEntries = [...journalEntries, ...inserted];
      if (dbUnavailable) {
        writeJsonStorage(entriesKey(), journalEntries);
        writeJsonStorage(auditLogKey(), localAudit);
      }
      lastSyncMsg = lt('livroDiario.toasts.synced', { count: inserted.length }, locale);
      showToast(lastSyncMsg);
      auditResult = null;
    } catch (err) {
      showToast(lt('livroDiario.toasts.error', { msg: err?.message || String(err) }, locale), true);
    } finally {
      isSyncing = false;
      renderView();
    }
  }

  async function lockFiscalYear(locale) {
    if (fiscalSettings.locked_at) return;
    const confirmed = window.confirm(
      loc(
        `Confirmar bloqueio definitivo do ano fiscal ${selectedYear}? Após bloquear, alterações exigirão estorno (赤黒訂正).`,
        `${selectedYear}年度をロックしますか？ロック後の修正は赤黒訂正仕訳のみ許可されます。`,
        `Lock fiscal year ${selectedYear}? After locking, edits require red-black reversal entries (赤黒訂正).`,
        `¿Bloquear definitivamente el año fiscal ${selectedYear}? Después solo se permitirán reversiones (赤黒訂正).`,
        locale
      )
    );
    if (!confirmed) return;

    isLocking = true;
    renderView();
    const lockedAt = new Date().toISOString();
    const nextSettings = { ...fiscalSettings, locked_at: lockedAt };
    writeJsonStorage(settingsKey(), nextSettings);

    try {
      const { error } = await supabase
        .from('fiscal_year_settings')
        .upsert({
          usuario_id: user.id,
          ano_fiscal: selectedYear,
          excellent_electronic_books_enabled: Boolean(fiscalSettings.excellent_electronic_books_enabled),
          eb_notice_filed: Boolean(fiscalSettings.eb_notice_filed),
          etax_enabled: Boolean(fiscalSettings.etax_enabled),
          opening_balance_confirmed: Boolean(fiscalSettings.opening_balance_confirmed),
          locked_at: lockedAt,
        }, { onConflict: 'usuario_id,ano_fiscal' });

      if (error) {
        if (isMissingV3Error(error)) {
          migrationMissing = true;
          const localAudit = readJsonStorage(auditLogKey(), []);
          localAudit.push({
            id: `jal_lock_${Date.now()}`,
            usuario_id: user.id,
            entry_id: null,
            action: 'lock_year',
            reason: `Locked fiscal year ${selectedYear}`,
            after_snapshot: { ano_fiscal: selectedYear, locked_at: lockedAt },
            actor_id: user.id,
            created_at: lockedAt,
          });
          writeJsonStorage(auditLogKey(), localAudit);
        } else {
          throw error;
        }
      } else {
        await supabase.from('journal_audit_log').insert({
          usuario_id: user.id,
          entry_id: null,
          action: 'lock_year',
          reason: `Locked fiscal year ${selectedYear}`,
          before_snapshot: { locked_at: null },
          after_snapshot: { ano_fiscal: selectedYear, locked_at: lockedAt },
          actor_id: user.id,
        });
      }

      fiscalSettings = nextSettings;
      showToast(loc(`Ano fiscal ${selectedYear} bloqueado com sucesso!`, `${selectedYear}年度をロックしました！`, `Fiscal year ${selectedYear} locked!`, `¡Año fiscal ${selectedYear} bloqueado!`, locale));
    } catch (err) {
      showToast(err?.message || String(err), true);
    } finally {
      isLocking = false;
      renderView();
    }
  }

  function renderStep1(locale, reports) {
    const eb = Boolean(fiscalSettings.excellent_electronic_books_enabled);
    const notice = Boolean(fiscalSettings.eb_notice_filed);
    const etax = Boolean(fiscalSettings.etax_enabled);
    const openingConfirmed = Boolean(fiscalSettings.opening_balance_confirmed);
    const balanced = Boolean(reports.trialBalance?.isBalanced);
    const all750kReady = eb && notice && etax && balanced;

    const checks = [
      { ok: balanced, label: lt('navi.excellentBooks.reqDoubleEntry', {}, locale) },
      { ok: eb, label: lt('navi.excellentBooks.reqImmutableLog', {}, locale) },
      { ok: true, label: lt('navi.excellentBooks.reqSearchable', {}, locale) },
      { ok: etax, label: lt('navi.excellentBooks.reqEtax', {}, locale) },
      { ok: notice, label: lt('navi.excellentBooks.reqNotice', {}, locale) },
    ];

    return `
      <div class="navi-grid-2">
        <div class="card" style="padding:1.25rem;">
          <h2 style="margin:0 0 0.35rem;font-size:1.04rem;">${escapeHtml(lt('navi.excellentBooks.title', {}, locale))}</h2>
          <p style="margin:0 0 1rem;font-size:0.84rem;color:var(--color-text-muted);">
            ${escapeHtml(lt('navi.excellentBooks.desc', {}, locale))}
          </p>

          <label class="navi-check-row">
            <input type="checkbox" id="navi-eb-enabled"${eb ? ' checked' : ''} />
            <span>
              <strong style="font-size:0.87rem;display:block;">${escapeHtml(lt('navi.excellentBooks.toggleLabel', { year: selectedYear }, locale))}</strong>
              <span style="font-size:0.76rem;color:var(--color-text-muted);">${escapeHtml(loc('Bloqueia exclusão direta e exige 赤黒訂正仕訳.', '直接削除を禁止し赤黒訂正仕訳を強制します。', 'Blocks hard deletes and enforces red-black reversal.', 'Bloquea borrado directo y exige reversión 赤黒訂正.', locale))}</span>
            </span>
          </label>

          <label class="navi-check-row">
            <input type="checkbox" id="navi-eb-notice"${notice ? ' checked' : ''} />
            <span style="font-size:0.87rem;font-weight:600;">${escapeHtml(lt('navi.excellentBooks.noticeLabel', {}, locale))}</span>
          </label>

          <label class="navi-check-row">
            <input type="checkbox" id="navi-etax-enabled"${etax ? ' checked' : ''} />
            <span style="font-size:0.87rem;font-weight:600;">${escapeHtml(lt('navi.excellentBooks.etaxLabel', {}, locale))}</span>
          </label>

          <label class="navi-check-row">
            <input type="checkbox" id="navi-opening-confirmed"${openingConfirmed ? ' checked' : ''} />
            <span style="font-size:0.87rem;font-weight:600;">${escapeHtml(lt('balanco.badges.confirmed', {}, locale))}</span>
          </label>

          <button type="button" class="btn btn-primary" id="navi-save-settings" style="margin-top:0.5rem;"${isSavingSettings ? ' disabled' : ''}>
            ${escapeHtml(isSavingSettings ? loc('Salvando...', '保存中...', 'Saving...', 'Guardando...', locale) : loc('Salvar configurações', '設定を保存', 'Save settings', 'Guardar configuración', locale))}
          </button>
        </div>

        <div class="card" style="padding:1.25rem;">
          <h2 style="margin:0 0 0.5rem;font-size:1.04rem;">${escapeHtml(lt('navi.excellentBooks.checklistTitle', {}, locale))}</h2>
          <div style="display:flex;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.85rem;">
            <span class="fiscal-badge fiscal-badge-info">FY2026: 65万 / 55万 / 10万</span>
            <span class="fiscal-badge ${all750kReady ? 'fiscal-badge-success' : 'fiscal-badge-warning'}">
              FY2027: ¥750,000 ${all750kReady ? '✓' : '…'}
            </span>
          </div>
          <div>
            ${checks.map((c) => `
              <div class="navi-checklist-item">
                <span class="navi-status-dot ${c.ok ? 'navi-dot-ok' : 'navi-dot-warn'}">${c.ok ? '✓' : '!'}</span>
                <span>${escapeHtml(c.label)}</span>
              </div>
            `).join('')}
          </div>
          <p style="margin:0.9rem 0 0;font-size:0.78rem;color:var(--color-text-muted);line-height:1.45;">
            ${escapeHtml(loc(
              'A partir de FY2027, a dedução especial Blue Return poderá atingir ¥750.000 para quem cumprir 優良な電子帳簿保存 + 届出 prévia + e-Tax tempestivo.',
              '令和9年分（2027年分）以降は、優良な電子帳簿保存＋事前届出＋期限内e-Tax申告により青色申告特別控除75万円の要件を満たします。',
              'Starting FY2027, the Blue Return deduction expands to ¥750,000 when meeting 優良な電子帳簿保存 + prior notice + timely e-Tax.',
              'Desde FY2027, la deducción Azul alcanza ¥750.000 cumpliendo 優良な電子帳簿保存 + notificación previa + e-Tax.',
              locale
            ))}
          </p>
        </div>
      </div>
    `;
  }

  function renderStep2(locale, reports) {
    const postedCount = journalEntries.filter((e) => e.status === 'posted').length;
    const reversedCount = journalEntries.filter((e) => e.status === 'reversed').length;
    const pendingSyncCount = reports.syncPreview.entries.length;
    const unmatchedCount = reports.syncPreview.unmatchedDescontos.length;

    return `
      <div class="navi-kpi-grid">
        <div class="navi-kpi is-info">
          <div class="navi-kpi-label">${escapeHtml(loc('Lançamentos ativos (posted)', '有効仕訳数', 'Posted entries', 'Asientos activos', locale))}</div>
          <div class="navi-kpi-val">${postedCount}</div>
          <div class="navi-kpi-sub">${escapeHtml(loc('Estornados (赤黒)', '取消済', 'Reversed', 'Revertidos', locale))}: ${reversedCount}</div>
        </div>
        <div class="navi-kpi ${pendingSyncCount > 0 ? 'is-warn' : 'is-ok'}">
          <div class="navi-kpi-label">${escapeHtml(loc('Pendentes de sincronizar', '未同期のV2データ', 'Pending V2 sync', 'Pendientes de sincronizar', locale))}</div>
          <div class="navi-kpi-val">${pendingSyncCount}</div>
          <div class="navi-kpi-sub">${escapeHtml(loc('Idempotente (sem duplicar)', '重複ゼロ同期', 'Idempotent (no duplicates)', 'Idempotente (sin duplicar)', locale))}</div>
        </div>
        <div class="navi-kpi ${unmatchedCount > 0 ? 'is-warn' : 'is-ok'}">
          <div class="navi-kpi-label">${escapeHtml(loc('Descontos não reconciliados', '未照合控除 (desconto)', 'Unmatched deductions', 'Descuentos sin conciliar', locale))}</div>
          <div class="navi-kpi-val">${unmatchedCount}</div>
          <div class="navi-kpi-sub">desconto_mensal</div>
        </div>
        <div class="navi-kpi ${reports.trialBalance.isBalanced ? 'is-ok' : 'is-warn'}">
          <div class="navi-kpi-label">${escapeHtml(loc('Equilíbrio do Diário', '試算表チェック', 'Journal balance', 'Equilibrio del Diario', locale))}</div>
          <div class="navi-kpi-val">${reports.trialBalance.isBalanced ? '¥0' : 'ERR'}</div>
          <div class="navi-kpi-sub">${escapeHtml(reports.trialBalance.isBalanced ? lt('livroDiario.status.balanced', {}, locale) : lt('livroDiario.status.unbalanced', { diff: reports.trialBalance.totals.periodDiff }, locale))}</div>
        </div>
      </div>

      <div class="card" style="padding:1.25rem;">
        <h2 style="margin:0 0 0.4rem;font-size:1.02rem;">${escapeHtml(lt('navi.steps.s2.title', {}, locale))}</h2>
        <p style="margin:0 0 1rem;font-size:0.85rem;color:var(--color-text-muted);">
          ${escapeHtml(loc(
            'Converta automaticamente seus registros de horas (resumo_mensal), despesas e depreciação de ativos em lançamentos equilibrados de partidas dobradas (複式簿記).',
            '月次売上（resumo_mensal）・経費（despesa）・固定資産減価償却を重複なしで複式簿記仕訳へ同期します。',
            'Convert your monthly sales (resumo_mensal), expenses, and depreciation into balanced double-entry journal entries.',
            'Convierte tus ventas mensuales (resumo_mensal), gastos y depreciación en asientos equilibrados de partida doble.',
            locale
          ))}
        </p>

        ${lastSyncMsg ? `
          <div class="navi-banner navi-banner-locked">
            <span>✓</span>
            <div>${escapeHtml(lastSyncMsg)}</div>
          </div>
        ` : ''}

        <div style="display:flex;gap:0.75rem;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="navi-sync-btn"${isSyncing || fiscalSettings.locked_at ? ' disabled' : ''}>
            ${escapeHtml(isSyncing ? lt('livroDiario.actions.syncing', {}, locale) : lt('livroDiario.actions.syncFromV2', {}, locale))}
            ${pendingSyncCount > 0 ? ` (${pendingSyncCount})` : ''}
          </button>
          <button type="button" class="btn btn-outline" id="navi-go-ledger">
            ${escapeHtml(lt('importar.summary.goToLedger', {}, locale))} →
          </button>
          <button type="button" class="btn btn-outline" id="navi-go-import">
            ${escapeHtml(lt('nav.smartImport', {}, locale))} →
          </button>
        </div>
      </div>
    `;
  }

  function renderStep3(locale, intlLocale, reports) {
    const as = reports.assetsSummary;
    const cogsOpen = toFiniteNumber(deductionsState.cogs_opening, 0);
    const cogsPurch = toFiniteNumber(deductionsState.cogs_purchases, 0);
    const cogsClose = toFiniteNumber(deductionsState.cogs_closing, 0);
    const cogsTotal = Math.max(0, cogsOpen + cogsPurch - cogsClose);
    const ruleByCode = new Map(apportionmentRules.map((r) => [String(r.account_code), r]));

    return `
      <div class="navi-grid-3">
        <div class="card" style="padding:1.15rem;display:flex;flex-direction:column;">
          <h3 style="margin:0 0 0.5rem;font-size:0.98rem;">${escapeHtml(loc('家事按分 (Rateio)', '家事按分ルール', 'Apportionment (家事按分)', 'Prorrateo (家事按分)', locale))}</h3>
          <div style="flex:1;">
            <table class="navi-table">
              <tbody>
                ${MIXED_ACCOUNTS.map((m) => {
                  const r = ruleByCode.get(m.code);
                  const pct = r ? `${Math.round(toFiniteNumber(r.ratio, 0) * 100)}%` : '—';
                  const hasProof = r && String(r.proof_summary || r.basis_note || '').trim().length > 0;
                  return `
                    <tr>
                      <td>${escapeHtml(m.jp)}</td>
                      <td class="navi-num"><strong>${escapeHtml(pct)}</strong></td>
                      <td class="navi-num">${hasProof ? '<span style="color:var(--color-success);font-weight:700;">✓</span>' : '<span style="color:var(--color-warning);">!</span>'}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          <button type="button" class="btn btn-outline btn-sm" data-goto="/balanco" style="margin-top:0.85rem;">
            ${escapeHtml(loc('Editar no Balanço', 'B/S画面で編集', 'Edit in Balance Sheet', 'Editar en Balance', locale))} →
          </button>
        </div>

        <div class="card" style="padding:1.15rem;display:flex;flex-direction:column;">
          <h3 style="margin:0 0 0.5rem;font-size:0.98rem;">${escapeHtml(loc('期末棚卸 (Estoque / COGS)', '期末棚卸・売上原価', 'Inventory & COGS (期末棚卸)', 'Inventario y CMV (期末棚卸)', locale))}</h3>
          <div style="flex:1;">
            <table class="navi-table">
              <tbody>
                <tr><td>${escapeHtml(loc('Estoque inicial', '期首商品棚卸高', 'Opening inventory', 'Inventario inicial', locale))}</td><td class="navi-num">${escapeHtml(formatYen(cogsOpen, intlLocale))}</td></tr>
                <tr><td>${escapeHtml(loc('Compras no ano', '仕入金額', 'Purchases', 'Compras', locale))}</td><td class="navi-num">${escapeHtml(formatYen(cogsPurch, intlLocale))}</td></tr>
                <tr><td>${escapeHtml(loc('Estoque final (−)', '期末商品棚卸高 (−)', 'Closing inventory (−)', 'Inventario final (−)', locale))}</td><td class="navi-num">${escapeHtml(formatYen(cogsClose, intlLocale))}</td></tr>
                <tr style="font-weight:800;"><td>${escapeHtml(loc('CMV Total', '売上原価合計', 'Total COGS', 'CMV Total', locale))}</td><td class="navi-num">${escapeHtml(formatYen(cogsTotal, intlLocale))}</td></tr>
              </tbody>
            </table>
          </div>
          <button type="button" class="btn btn-outline btn-sm" data-goto="/declaracao" style="margin-top:0.85rem;">
            ${escapeHtml(loc('Ajustar na Declaração', '申告画面で編集', 'Adjust in Tax Return', 'Ajustar en Declaración', locale))} →
          </button>
        </div>

        <div class="card" style="padding:1.15rem;display:flex;flex-direction:column;">
          <h3 style="margin:0 0 0.5rem;font-size:0.98rem;">${escapeHtml(loc('固定資産 (Ativos Fixos)', '固定資産・減価償却', 'Fixed Assets (固定資産)', 'Activos Fijos (固定資産)', locale))}</h3>
          <div style="flex:1;font-size:0.83rem;">
            <table class="navi-table">
              <tbody>
                <tr><td>${escapeHtml(loc('Ativos cadastrados', '登録資産数', 'Registered assets', 'Activos registrados', locale))}</td><td class="navi-num"><strong>${as.items.length}</strong></td></tr>
                <tr><td>${escapeHtml(loc('Depreciação dedutível', '本年償却費（経費）', 'Deductible depreciation', 'Depreciación deducible', locale))}</td><td class="navi-num"><strong>${escapeHtml(formatYen(as.totalDeductibleDepreciation, intlLocale))}</strong></td></tr>
              </tbody>
            </table>
            <div style="margin-top:0.65rem;">
              <div style="display:flex;justify-content:space-between;font-size:0.75rem;color:var(--color-text-muted);">
                <span>${escapeHtml(loc('Limite anual 少額特例 (¥3M)', '少額特例 年間上限 (300万円)', 'Small-asset annual cap (¥3M)', 'Límite anual 少額特例 (¥3M)', locale))}</span>
                <span><strong>${escapeHtml(as.smallAssetCap.usagePct)}%</strong></span>
              </div>
              <div class="navi-cap-bar">
                <div class="navi-cap-fill${as.smallAssetCap.exceeded ? ' is-over' : ''}" style="width:${as.smallAssetCap.usagePct}%;"></div>
              </div>
              <div style="font-size:0.74rem;color:${as.depreciableAssetTax.nextYearIsExempt ? 'var(--color-success)' : 'var(--color-warning)'};margin-top:0.4rem;">
                ${escapeHtml(loc(
                  `償却資産税 ${selectedYear + 1}/1/1: ${formatYen(as.depreciableAssetTax.nextYearAssessedValue, intlLocale)} (${as.depreciableAssetTax.nextYearIsExempt ? 'Isento' : `Est. ${formatYen(as.depreciableAssetTax.nextYearEstimatedTax, intlLocale)}`})`,
                  `翌年${selectedYear + 1}年1月1日 償却資産税見込: ${formatYen(as.depreciableAssetTax.nextYearAssessedValue, intlLocale)}（${as.depreciableAssetTax.nextYearIsExempt ? '免税点未満' : `見積 ${formatYen(as.depreciableAssetTax.nextYearEstimatedTax, intlLocale)}`}）`,
                  `Next-yr Jan 1, ${selectedYear + 1} 償却資産税: ${formatYen(as.depreciableAssetTax.nextYearAssessedValue, intlLocale)} (${as.depreciableAssetTax.nextYearIsExempt ? 'Exempt' : `Est. ${formatYen(as.depreciableAssetTax.nextYearEstimatedTax, intlLocale)}`})`,
                  `償却資産税 ${selectedYear + 1}/1/1: ${formatYen(as.depreciableAssetTax.nextYearAssessedValue, intlLocale)} (${as.depreciableAssetTax.nextYearIsExempt ? 'Exento' : `Est. ${formatYen(as.depreciableAssetTax.nextYearEstimatedTax, intlLocale)}`})`,
                  locale
                ))}
              </div>
            </div>
          </div>
          <button type="button" class="btn btn-outline btn-sm" data-goto="/declaracao" style="margin-top:0.85rem;">
            ${escapeHtml(loc('Gerenciar ativos', '固定資産を管理', 'Manage assets', 'Gestionar activos', locale))} →
          </button>
        </div>
      </div>
    `;
  }

  function renderStep4(locale, intlLocale, reports) {
    const r = reports.taxResult;
    const ct = reports.consumptionTax;
    const bs = reports.balanceSheet;

    return `
      <div class="navi-kpi-grid">
        <div class="navi-kpi is-info">
          <div class="navi-kpi-label">${escapeHtml(loc('Renda Empresarial (事業所得)', '事業所得金額', 'Business Income', 'Ingreso Empresarial', locale))}</div>
          <div class="navi-kpi-val">${escapeHtml(formatYen(r.businessIncome, intlLocale))}</div>
          <div class="navi-kpi-sub">${escapeHtml(r.regime === 'blue' ? `青色申告 −${formatYen(r.adjustments.blueDeductionApplied, intlLocale)}` : '白色申告')}</div>
        </div>
        <div class="navi-kpi">
          <div class="navi-kpi-label">${escapeHtml(loc('Imposto de Renda + Sobretaxa', '所得税＋復興/防衛特別税', 'Income Tax + Surtax', 'Impuesto Renta + Recargo', locale))}</div>
          <div class="navi-kpi-val">${escapeHtml(formatYen(r.incomeTax.totalTax, intlLocale))}</div>
          <div class="navi-kpi-sub">${escapeHtml(r.incomeTax.isRefund ? loc(`Restituição: ${formatYen(Math.abs(r.incomeTax.declaredTaxPayable), intlLocale)}`, `還付見込: ${formatYen(Math.abs(r.incomeTax.declaredTaxPayable), intlLocale)}`, `Refund: ${formatYen(Math.abs(r.incomeTax.declaredTaxPayable), intlLocale)}`, `Reembolso: ${formatYen(Math.abs(r.incomeTax.declaredTaxPayable), intlLocale)}`, locale) : loc(`A pagar: ${formatYen(r.incomeTax.declaredTaxPayable, intlLocale)}`, `申告納税額: ${formatYen(r.incomeTax.declaredTaxPayable, intlLocale)}`, `Payable: ${formatYen(r.incomeTax.declaredTaxPayable, intlLocale)}`, `A pagar: ${formatYen(r.incomeTax.declaredTaxPayable, intlLocale)}`, locale))}</div>
        </div>
        <div class="navi-kpi">
          <div class="navi-kpi-label">${escapeHtml(loc('Imposto Residencial (住民税)', '個人住民税（見積）', 'Resident Tax (est.)', 'Impuesto Residencial', locale))}</div>
          <div class="navi-kpi-val">${escapeHtml(formatYen(r.residentTax.totalTax, intlLocale))}</div>
          <div class="navi-kpi-sub">${r.residentTax.isExemptAll ? escapeHtml(loc('Isento (非課税)', '非課税見込', 'Exempt', 'Exento', locale)) : '所得割 + 均等割 + 森林環境税'}</div>
        </div>
        <div class="navi-kpi">
          <div class="navi-kpi-label">${escapeHtml(loc('Imposto Empresarial (事業税)', '個人事業税（見積）', 'Business Tax (est.)', 'Impuesto de Negocios', locale))}</div>
          <div class="navi-kpi-val">${escapeHtml(formatYen(r.businessTax.totalTax, intlLocale))}</div>
          <div class="navi-kpi-sub">${escapeHtml(loc('Após adição 青色控除 − ¥2.9M', '青色控除加算後 − 290万円', 'Blue added back − ¥2.9M', 'Tras sumar 青色控除 − ¥2.9M', locale))}</div>
        </div>
        <div class="navi-kpi">
          <div class="navi-kpi-label">${escapeHtml(loc('Imposto Consumo (消費税)', '消費税（見積）', 'Consumption Tax', 'Impuesto al Consumo', locale))}</div>
          <div class="navi-kpi-val">${escapeHtml(formatYen(ct.payable?.totalPayable || 0, intlLocale))}</div>
          <div class="navi-kpi-sub">${escapeHtml(ct.regime)}</div>
        </div>
        <div class="navi-kpi ${bs.isBalanced ? 'is-ok' : 'is-warn'}">
          <div class="navi-kpi-label">${escapeHtml(loc('Equilíbrio B/S', '貸借対照表 (B/S)', 'B/S Equilibrium', 'Equilibrio B/S', locale))}</div>
          <div class="navi-kpi-val">${escapeHtml(bs.isBalanced ? '差額 ¥0' : formatYen(bs.diff, intlLocale))}</div>
          <div class="navi-kpi-sub">${escapeHtml(formatYen(bs.totalAssets, intlLocale))} = ${escapeHtml(formatYen(bs.totalLiabilitiesAndEquity, intlLocale))}</div>
        </div>
      </div>

      <div class="card" style="padding:1.15rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;margin-bottom:0.75rem;">
          <h3 style="margin:0;font-size:0.98rem;">${escapeHtml(loc('Resumo das Deduções Pessoais (所得控除)', '所得控除サマリー', 'Personal Deductions Summary', 'Resumen de Deducciones Personales', locale))}</h3>
          <button type="button" class="btn btn-outline btn-sm" data-goto="/declaracao">
            ${escapeHtml(loc('Editar deduções completas', '控除を詳細入力', 'Edit full deductions', 'Editar deducciones completas', locale))} →
          </button>
        </div>
        <div class="despesas-table-wrap">
          <table class="navi-table">
            <thead>
              <tr>
                <th>${escapeHtml(loc('Dedução', '控除項目', 'Deduction', 'Deducción', locale))}</th>
                <th class="navi-num">${escapeHtml(loc('Imposto de Renda', '所得税', 'Income Tax', 'Renta', locale))}</th>
                <th class="navi-num">${escapeHtml(loc('Imposto Residencial', '住民税', 'Resident Tax', 'Residencial', locale))}</th>
              </tr>
            </thead>
            <tbody>
              ${(r.deductions.items || []).filter((it) => it.it > 0 || it.rt > 0 || it.key === 'basic').map((it) => `
                <tr>
                  <td>${escapeHtml(it.jp)}</td>
                  <td class="navi-num">${escapeHtml(formatYen(it.it, intlLocale))}</td>
                  <td class="navi-num">${escapeHtml(formatYen(it.rt, intlLocale))}</td>
                </tr>
              `).join('')}
              <tr style="font-weight:800;">
                <td>${escapeHtml(loc('Total de Deduções', '所得控除合計', 'Total Deductions', 'Total Deducciones', locale))}</td>
                <td class="navi-num">${escapeHtml(formatYen(r.deductions.totalIT, intlLocale))}</td>
                <td class="navi-num">${escapeHtml(formatYen(r.deductions.totalRT, intlLocale))}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderStep5(locale, reports) {
    if (!auditResult) {
      runAuditNow(reports);
    }
    const audit = auditResult;
    const scoreCls = audit.score >= 85 ? 'score-good' : (audit.score >= 60 ? 'score-warn' : 'score-err');
    const sevOrder = { error: 0, warn: 1, ok: 2 };
    const sortedFindings = [...(audit.findings || [])].sort(
      (a, b) => (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9)
    );

    const levelLabel = audit.readinessLevel === 'ready'
      ? loc('Pronto para exportação', '提出準備完了', 'Ready to export', 'Listo para exportar', locale)
      : (audit.readinessLevel === 'review'
        ? loc('Revisar alertas', '注意項目の確認推奨', 'Review recommended', 'Revisión recomendada', locale)
        : loc('Ação necessária', '要修正項目あり', 'Action required', 'Acción requerida', locale));

    return `
      <div class="card" style="padding:1.25rem;">
        <div class="navi-audit-header">
          <div class="navi-score-wrap">
            <div class="navi-score-circle ${scoreCls}">
              <span>${audit.score}</span>
            </div>
            <div>
              <div style="font-size:0.78rem;color:var(--color-text-muted);font-weight:600;">${escapeHtml(lt('navi.audit.scoreLabel', {}, locale))}</div>
              <div style="font-size:1.15rem;font-weight:800;color:var(--color-text);">${escapeHtml(levelLabel)}</div>
              <div style="font-size:0.78rem;color:var(--color-text-muted);margin-top:0.15rem;">
                ${escapeHtml(lt('navi.audit.severity.error', {}, locale))}: <strong>${audit.summary.errors}</strong> ·
                ${escapeHtml(lt('navi.audit.severity.warn', {}, locale))}: <strong>${audit.summary.warns}</strong> ·
                ${escapeHtml(lt('navi.audit.severity.ok', {}, locale))}: <strong>${audit.summary.oks}</strong>
              </div>
            </div>
          </div>

          <div style="display:flex;gap:0.6rem;flex-wrap:wrap;">
            <button type="button" class="btn btn-outline" id="navi-rerun-audit">
              ↻ ${escapeHtml(lt('navi.audit.runBtn', {}, locale))}
            </button>
            <button type="button" class="btn btn-primary" id="navi-ai-summary-btn"${isGeneratingAiSummary ? ' disabled' : ''}>
              ✦ ${escapeHtml(isGeneratingAiSummary ? loc('Gerando...', '生成中...', 'Generating...', 'Generando...', locale) : lt('navi.audit.aiSummaryBtn', {}, locale))}
            </button>
          </div>
        </div>

        ${aiSummaryText ? `
          <div class="navi-ai-box">
            <strong style="display:block;margin-bottom:0.35rem;color:var(--color-info);">✦ ${escapeHtml(lt('navi.audit.aiSummaryTitle', {}, locale))}</strong>
            <div>${escapeHtml(aiSummaryText)}</div>
          </div>
        ` : ''}

        <div style="margin-top:1rem;">
          ${sortedFindings.length === 0 ? `
            <p style="color:var(--color-success);font-weight:600;">${escapeHtml(lt('navi.audit.noFindings', {}, locale))}</p>
          ` : sortedFindings.map((f) => {
            const title = safeTitleFromFinding(f, locale);
            const showDetailSeparately = f.detail && title !== f.detail;
            const targetRoute = f.route ? f.route.replace(/^#/, '') : '';
            return `
              <div class="navi-finding-card sev-${escapeHtml(f.severity)}">
                <div style="flex:1;min-width:220px;">
                  <span class="navi-sev-badge">${escapeHtml(lt(`navi.audit.severity.${f.severity}`, {}, locale))}</span>
                  <div style="font-weight:700;font-size:0.88rem;color:var(--color-text);">${escapeHtml(title)}</div>
                  ${showDetailSeparately ? `<div style="font-size:0.81rem;color:var(--color-text-secondary);margin-top:0.2rem;">${escapeHtml(f.detail)}</div>` : ''}
                </div>
                ${targetRoute && f.severity !== 'ok' ? `
                  <button type="button" class="btn btn-outline btn-sm" data-goto="${escapeHtml(targetRoute)}">
                    ${escapeHtml(lt('navi.audit.openFix', {}, locale))} →
                  </button>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  function renderStep6(locale) {
    const isLocked = Boolean(fiscalSettings.locked_at);
    return `
      <div class="navi-grid-3">
        <div class="navi-export-card">
          <div style="font-size:1.5rem;">📊</div>
          <h3>${escapeHtml(lt('navi.export.yayoiCsvBtn', {}, locale))}</h3>
          <p>${escapeHtml(lt('navi.export.yayoiDesc', {}, locale))}</p>
          <button type="button" class="btn btn-primary" id="navi-export-yayoi">
            ${escapeHtml(lt('navi.export.yayoiCsvBtn', {}, locale))}
          </button>
        </div>

        <div class="navi-export-card">
          <div style="font-size:1.5rem;">🖨️</div>
          <h3>${escapeHtml(lt('navi.export.pdf4PageBtn', {}, locale))}</h3>
          <p>${escapeHtml(lt('navi.export.pdfDesc', {}, locale))}</p>
          <button type="button" class="btn btn-primary" id="navi-export-pdf">
            ${escapeHtml(lt('navi.export.pdf4PageBtn', {}, locale))}
          </button>
        </div>

        <div class="navi-export-card">
          <div style="font-size:1.5rem;">${isLocked ? '🔒' : '🔓'}</div>
          <h3>${escapeHtml(loc(`Fechar e Bloquear ${selectedYear}`, `${selectedYear}年度ロック`, `Lock Fiscal Year ${selectedYear}`, `Bloquear Año ${selectedYear}`, locale))}</h3>
          <p>${escapeHtml(isLocked
            ? loc(`Ano fiscal bloqueado em ${String(fiscalSettings.locked_at).slice(0, 10)}. Edições exigem 赤黒訂正.`, `ロック日時: ${String(fiscalSettings.locked_at).slice(0, 10)}。修正は赤黒訂正のみ可能です。`, `Locked on ${String(fiscalSettings.locked_at).slice(0, 10)}. Corrections require red-black reversal.`, `Bloqueado el ${String(fiscalSettings.locked_at).slice(0, 10)}. Solo se permiten reversiones.`, locale)
            : loc('Impede exclusões e alterações silenciosas, registrando evento lock_year no histórico de auditoria.', '無断変更・削除を防止し、監査ログに年度ロック（lock_year）を記録します。', 'Prevents silent edits/deletes and logs lock_year in journal_audit_log.', 'Impide ediciones o borrados silenciosos y registra lock_year en auditoría.', locale)
          )}</p>
          <button type="button" class="btn ${isLocked ? 'btn-outline' : 'btn-primary'}" id="navi-lock-year"${isLocked || isLocking ? ' disabled' : ''}>
            ${escapeHtml(isLocked ? loc('Ano bloqueado ✓', 'ロック済 ✓', 'Year locked ✓', 'Año bloqueado ✓', locale) : (isLocking ? loc('Bloqueando...', 'ロック中...', 'Locking...', 'Bloqueando...', locale) : loc(`Bloquear ${selectedYear}`, `${selectedYear}年度をロック`, `Lock ${selectedYear}`, `Bloquear ${selectedYear}`, locale)))}
          </button>
        </div>
      </div>

      <div style="margin-top:1rem;text-align:center;">
        <button type="button" class="btn btn-outline" data-goto="/declaracao">
          ${escapeHtml(lt('navi.export.goToReturn', {}, locale))} →
        </button>
      </div>
    `;
  }

  function renderView() {
    const locale = getLocale();
    const intlLocale = getIntlLocale();
    const reports = computeAllReports();

    const yearList = [];
    for (let y = currentYear + 1; y >= 2025; y--) {
      yearList.push(`<option value="${y}"${y === selectedYear ? ' selected' : ''}>${y} (令和${y - 2018}年分)</option>`);
    }

    const steps = [1, 2, 3, 4, 5, 6].map((n) => ({
      n,
      title: lt(`navi.steps.s${n}.title`, {}, locale),
      desc: lt(`navi.steps.s${n}.desc`, {}, locale),
    }));
    const currentStepInfo = steps[activeStep - 1];
    const progressPct = Math.round((activeStep / 6) * 100);

    let stepContent = '';
    if (activeStep === 1) stepContent = renderStep1(locale, reports);
    else if (activeStep === 2) stepContent = renderStep2(locale, reports);
    else if (activeStep === 3) stepContent = renderStep3(locale, intlLocale, reports);
    else if (activeStep === 4) stepContent = renderStep4(locale, intlLocale, reports);
    else if (activeStep === 5) stepContent = renderStep5(locale, reports);
    else stepContent = renderStep6(locale);

    app.innerHTML = `
      ${renderSidebar('declaracao-navi')}
      <div class="app-content-wrapper">
        <main class="main-content">
          <div class="page-container page-wide">
            <div class="page-header-row">
              <div class="page-header">
                <h1>${escapeHtml(lt('navi.title', {}, locale))}</h1>
                <p>${escapeHtml(lt('navi.subtitle', {}, locale))}</p>
              </div>
              <div class="page-header-actions">
                ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
                <div class="selector-group">
                  <label for="navi-year-sel">${escapeHtml(ot('common.fiscalYear', {}, locale))}</label>
                  <select id="navi-year-sel">${yearList.join('')}</select>
                </div>
              </div>
            </div>

            ${migrationMissing ? `
              <div class="navi-banner">
                <span>⚠️</span>
                <div>${escapeHtml(lt('livroDiario.warnings.migrationPending', {}, locale))} ${escapeHtml(loc('(Fallback local ativo.)', '（ローカル保存フォールバック動作中）', '(Local fallback active.)', '(Respaldo local activo.)', locale))}</div>
              </div>
            ` : ''}

            ${fiscalSettings.locked_at ? `
              <div class="navi-banner navi-banner-locked">
                <span>🔒</span>
                <div>${escapeHtml(lt('livroDiario.warnings.yearLocked', {}, locale))}</div>
              </div>
            ` : ''}

            <div class="navi-progress-wrap">
              <div class="navi-progress-meta">
                <span>${escapeHtml(lt('navi.stepProgress', { current: activeStep, total: 6 }, locale))} — ${escapeHtml(currentStepInfo.title)}</span>
                <span>${progressPct}%</span>
              </div>
              <div class="navi-progress-track">
                <div class="navi-progress-fill" style="width:${progressPct}%;"></div>
              </div>
            </div>

            <div class="navi-stepper" role="tablist">
              ${steps.map((s) => `
                <button type="button" role="tab" aria-selected="${activeStep === s.n}" class="navi-step-btn${activeStep === s.n ? ' is-active' : ''}${visitedSteps.has(s.n) ? ' is-visited' : ''}" data-step="${s.n}">
                  <span class="navi-step-num">${s.n}</span>
                  <span>${escapeHtml(s.title)}</span>
                </button>
              `).join('')}
            </div>

            <p style="margin:0 0 1rem;font-size:0.86rem;color:var(--color-text-muted);">
              ${escapeHtml(currentStepInfo.desc)}
            </p>

            ${stepContent}

            <div class="navi-nav-footer">
              <button type="button" class="btn btn-outline" id="navi-prev"${activeStep <= 1 ? ' disabled' : ''}>
                ← ${escapeHtml(lt('navi.actions.prevStep', {}, locale))}
              </button>
              ${activeStep < 6 ? `
                <button type="button" class="btn btn-primary" id="navi-next">
                  ${escapeHtml(activeStep === 5 ? lt('navi.actions.finish', {}, locale) : lt('navi.actions.nextStep', {}, locale))} →
                </button>
              ` : '<div></div>'}
            </div>

            <div class="navi-disclaimer">
              <strong>⚠️ ${escapeHtml(lt('navi.disclaimer.title', {}, locale))}</strong> — ${escapeHtml(lt('navi.disclaimer.text', {}, locale))}
            </div>
          </div>
        </main>
      </div>
    `;

    bindEvents(reports);
  }

  function bindEvents(reports) {
    const locale = getLocale();
    bindSidebarEvents(() => renderView());

    document.getElementById('navi-year-sel')?.addEventListener('change', async (e) => {
      selectedYear = parseInt(e.target.value, 10) || currentYear;
      await loadAllData();
      renderView();
    });

    document.querySelectorAll('.navi-step-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = parseInt(btn.dataset.step, 10);
        if (s >= 1 && s <= 6) {
          activeStep = s;
          visitedSteps.add(s);
          renderView();
        }
      });
    });

    document.getElementById('navi-prev')?.addEventListener('click', () => {
      if (activeStep > 1) {
        activeStep -= 1;
        renderView();
      }
    });
    document.getElementById('navi-next')?.addEventListener('click', () => {
      if (activeStep < 6) {
        activeStep += 1;
        visitedSteps.add(activeStep);
        renderView();
      }
    });

    document.querySelectorAll('[data-goto]').forEach((el) => {
      el.addEventListener('click', () => {
        const route = el.dataset.goto;
        if (route) navigate(route);
      });
    });

    // Step 1
    if (activeStep === 1) {
      document.getElementById('navi-eb-enabled')?.addEventListener('change', (e) => {
        fiscalSettings.excellent_electronic_books_enabled = e.target.checked;
      });
      document.getElementById('navi-eb-notice')?.addEventListener('change', (e) => {
        fiscalSettings.eb_notice_filed = e.target.checked;
      });
      document.getElementById('navi-etax-enabled')?.addEventListener('change', (e) => {
        fiscalSettings.etax_enabled = e.target.checked;
      });
      document.getElementById('navi-opening-confirmed')?.addEventListener('change', (e) => {
        fiscalSettings.opening_balance_confirmed = e.target.checked;
      });
      document.getElementById('navi-save-settings')?.addEventListener('click', () => saveFiscalSettings(locale));
    }

    // Step 2
    if (activeStep === 2) {
      document.getElementById('navi-sync-btn')?.addEventListener('click', () => runOneClickSync(locale));
      document.getElementById('navi-go-ledger')?.addEventListener('click', () => navigate('/livro-diario'));
      document.getElementById('navi-go-import')?.addEventListener('click', () => navigate('/importar-extratos'));
    }

    // Step 5
    if (activeStep === 5) {
      document.getElementById('navi-rerun-audit')?.addEventListener('click', () => {
        runAuditNow(reports);
        renderView();
      });
      document.getElementById('navi-ai-summary-btn')?.addEventListener('click', async () => {
        const apiKey = String(perfil?.gemini_api_key || '').trim();
        if (!apiKey) {
          showToast(loc('Configure sua Gemini API Key em Configurações para gerar o resumo IA.', 'AI要約を使うには設定画面でGemini APIキーを登録してください。', 'Add your Gemini API Key in Settings to generate an AI summary.', 'Agrega tu Gemini API Key en Ajustes para generar el resumen IA.', locale), true);
          return;
        }
        isGeneratingAiSummary = true;
        renderView();
        try {
          const audit = auditResult || runAuditNow(reports);
          const text = await summarizeAuditWithAI(audit, apiKey, locale);
          if (text) {
            aiSummaryText = text;
          } else {
            showToast(loc('Não foi possível obter resposta da IA agora.', 'AI要約の生成に失敗しました。', 'Could not generate AI summary right now.', 'No se pudo generar el resumen IA ahora.', locale), true);
          }
        } catch (err) {
          showToast(err?.message || String(err), true);
        } finally {
          isGeneratingAiSummary = false;
          renderView();
        }
      });
    }

    // Step 6
    if (activeStep === 6) {
      document.getElementById('navi-export-yayoi')?.addEventListener('click', () => {
        const csv = exportYayoiJournalCsv(journalEntries, accounts, {
          includeBom: true,
          includeHeader: false,
          filterReversed: true,
          generator: 'マイ個人',
        });
        const blob = buildDownloadableCsvBlob(csv);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `yayoi_journal_${selectedYear}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(loc('CSV 弥生会計 (25 colunas) exportado!', '弥生会計CSV（25列）を出力しました！', '25-column Yayoi CSV exported!', '¡CSV Yayoi (25 columnas) exportado!', locale));
      });

      document.getElementById('navi-export-pdf')?.addEventListener('click', () => {
        exportTaxReturnPDF({
          result: reports.taxResult,
          consumptionTax: reports.consumptionTax,
          assetsSummary: reports.assetsSummary,
          balanceSheet: reports.balanceSheet,
          apportionmentRules,
          trialBalance: reports.trialBalance,
          profile: perfil,
          locale,
          year: selectedYear,
        });
      });

      document.getElementById('navi-lock-year')?.addEventListener('click', () => lockFiscalYear(locale));
    }
  }

  await loadAllData();
  renderView();
}
