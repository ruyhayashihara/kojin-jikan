import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { getNtaCategories } from '../ai-receipt.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { getLocale, getIntlLocale, renderLangSwitcher, t } from '../i18n.js';
import { ot } from '../locales/ops-i18n.js';
import { tt } from '../locales/tax-i18n.js';
import { computeTaxReturn, resolveExpenseDeductible } from '../tax/income-tax-engine.js';
import { computeConsumptionTax } from '../tax/consumption-tax-engine.js';
import { classifyAsset } from '../tax/depreciation.js';
import { exportTaxReturnPDF } from '../tax/pdf-return.js';
import { toFiniteNumber } from '../tax/rules-jp.js';

const CHECKLIST_KEYS = [
  'recibos',
  'kokumin_hoken',
  'kokumin_nenkin',
  'rousai',
  'extrato',
  'gensen',
  'aoiro',
  'invoice',
  'deprec',
  'insurance_certs',
  'medical_receipts',
  'furusato_certs',
  'dencho_log',
];

const TAX_PROFILE_STORAGE_PREFIX = 'keiro_tax_profile_';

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
];

function loc(pt, jp, en, es, locale = getLocale()) {
  if (locale === 'jp') return jp;
  if (locale === 'en') return en;
  if (locale === 'es') return es;
  return pt;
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

function writeJsonStorage(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // Ignore storage quota issues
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

function isMissingTableOrColError(err) {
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

/**
 * Escapes a CSV cell and neutralizes spreadsheet formula injection (=, +, -, @, \t, \r).
 */
function csvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

function formatYen(amount, intlLocale) {
  const n = Math.round(toFiniteNumber(amount, 0));
  const abs = Math.abs(n).toLocaleString(intlLocale);
  return n < 0 ? `−¥${abs}` : `¥${abs}`;
}

function defaultDeductionsRecord() {
  return {
    social_insurance: 0,
    small_enterprise_mutual_aid: 0,
    life_insurance_new_general: 0,
    life_insurance_new_medical: 0,
    life_insurance_new_pension: 0,
    life_insurance_old_general: 0,
    life_insurance_old_pension: 0,
    has_child_under_23: false,
    earthquake_insurance: 0,
    old_long_term_casualty: 0,
    medical_expenses: 0,
    medical_reimbursed: 0,
    use_self_medication: false,
    self_medication_expenses: 0,
    furusato_nozei: 0,
    donations_other: 0,
    casualty_net_loss: 0,
    disaster_related_expenses: 0,
    has_spouse: false,
    spouse_income: 0,
    spouse_elderly: false,
    spouse_is_family_employee: false,
    dependents_general: 0,
    dependents_specific: 0,
    dependents_elderly: 0,
    dependents_elderly_coresident: 0,
    specific_relatives: [],
    disability_general: 0,
    disability_special: 0,
    disability_special_coresident: 0,
    is_single_parent: false,
    single_parent_is_father: false,
    is_widow: false,
    is_working_student: false,
    withholding_paid: 0,
    tax_credits: 0,
    carryforward_loss: 0,
    bad_debt_reserve: 0,
    cogs_opening: 0,
    cogs_purchases: 0,
    cogs_closing: 0,
    misc_income: 0,
    household_consumption: 0,
  };
}

function getRegimeForYear(perfil, year) {
  const porAno = perfil.regime_por_ano || {};
  return porAno[String(year)] || perfil.regime_declaracao || '';
}

function getAssetMethodBadge(method, locale) {
  switch (method) {
    case 'immediate_100k':
    case 'immediate':
      return { text: tt('assets.badgeUnder100k', {}, locale), cls: 'fiscal-badge-success' };
    case 'lump_sum_3yr':
    case 'lump_sum':
      return { text: tt('assets.badgeLumpSum3yr', {}, locale), cls: 'fiscal-badge-info' };
    case 'sme_instant':
    case 'small_asset':
      return { text: tt('assets.badgeSmallSpecial', {}, locale), cls: 'fiscal-badge-warning' };
    default:
      return { text: tt('assets.badgeStraightLine', {}, locale), cls: 'fiscal-badge-neutral' };
  }
}

function getCtRegimeBadge(regime, locale) {
  switch (regime) {
    case '2wari':
      return { text: tt('consumption.badge2wari', {}, locale), cls: 'fiscal-badge-info' };
    case '3wari':
      return { text: tt('consumption.badge3wari', {}, locale), cls: 'fiscal-badge-info' };
    case 'simplified':
      return { text: tt('consumption.badgeSimplified', {}, locale), cls: 'fiscal-badge-warning' };
    case 'standard':
      return { text: tt('consumption.badgeStandard', {}, locale), cls: 'fiscal-badge-neutral' };
    default:
      return { text: tt('consumption.badgeExempt', {}, locale), cls: 'fiscal-badge-success' };
  }
}

function generateLocalId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `local-${crypto.randomUUID()}`;
  }
  return `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function renderDeclaracao(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    navigate('/login');
    return;
  }

  const currentYear = new Date().getFullYear();
  let selectedYear = currentYear;
  let activeTab = 'pl';
  let initialLoadDone = false;

  let perfil = {};
  let resumos = [];
  let registros = [];
  let descontos = [];
  let despesas = [];
  let categoryOverrides = {};
  let deductionsState = defaultDeductionsRecord();
  let extras = {
    family_employees: [],
    months_operated: 12,
    taxable_sales_8: 0,
    taxable_sales_10: 0,
    sales_customized: false,
    sales_tax_exclusive: false,
  };
  let ctPreviewRegime = null;
  let ctPreviewClass = null;
  let fixedAssets = [];
  let editingAssetId = null;
  let checklist = {};
  let dataSourceFlags = {
    deductionsDb: true,
    assetsDb: true,
    checklistDb: true,
  };

  const deductionsKey = () => `keiro_tax_deductions_${user.id}_${selectedYear}`;
  const extrasKey = () => `keiro_tax_extras_${user.id}_${selectedYear}`;
  const assetsKey = () => `keiro_fixed_assets_${user.id}`;
  const checklistKey = () => `keiro_checklist_${user.id}_${selectedYear}`;

  function showToast(msg, isError = false) {
    const toast = document.createElement('div');
    toast.className = `toast ${isError ? 'toast-error' : 'toast-success'}`;
    toast.textContent = msg;
    document.body.appendChild(toast);
    setTimeout(() => toast.classList.add('toast-show'), 10);
    setTimeout(() => {
      toast.classList.remove('toast-show');
      setTimeout(() => toast.remove(), 300);
    }, 3200);
  }

  // --- Data loading ---
  async function loadAll() {
    let dbPerfil = null;
    try {
      const { data } = await supabase.from('perfil_usuario').select('*').eq('id', user.id).single();
      dbPerfil = data;
    } catch { }

    const localTax = readJsonStorage(`${TAX_PROFILE_STORAGE_PREFIX}${user.id}`, {});
    perfil = mergeTaxProfile(dbPerfil, localTax);

    if (!initialLoadDone && perfil.ano_fiscal_atual) {
      selectedYear = Number(perfil.ano_fiscal_atual) || currentYear;
      initialLoadDone = true;
    } else if (!initialLoadDone) {
      initialLoadDone = true;
    }

    // Parallel fetches for fiscal year data
    const [resumosRes, registrosRes, descontosRes, despesasRes, deductionsRes, assetsRes, checklistRes] = await Promise.allSettled([
      supabase.from('resumo_mensal').select('*').eq('usuario_id', user.id).eq('ano', selectedYear),
      supabase.from('registro_diario').select('*').eq('usuario_id', user.id).eq('ano', selectedYear),
      supabase.from('desconto_mensal').select('*').eq('usuario_id', user.id).eq('ano', selectedYear),
      supabase.from('despesa').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
      supabase.from('tax_deductions').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear).maybeSingle(),
      supabase.from('fixed_assets').select('*').eq('usuario_id', user.id).order('acquisition_date', { ascending: false }),
      supabase.from('tax_checklist').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear).maybeSingle(),
    ]);

    resumos = (resumosRes.status === 'fulfilled' && !resumosRes.value.error ? resumosRes.value.data : []) || [];
    registros = (registrosRes.status === 'fulfilled' && !registrosRes.value.error ? registrosRes.value.data : []) || [];
    descontos = (descontosRes.status === 'fulfilled' && !descontosRes.value.error ? descontosRes.value.data : []) || [];
    despesas = (despesasRes.status === 'fulfilled' && !despesasRes.value.error ? despesasRes.value.data : []) || [];

    // Deductions (DB preferred, localStorage fallback scoped by user.id + year)
    const localDed = readJsonStorage(deductionsKey(), null);
    if (deductionsRes.status === 'fulfilled' && !deductionsRes.value.error) {
      dataSourceFlags.deductionsDb = true;
      deductionsState = {
        ...defaultDeductionsRecord(),
        ...(deductionsRes.value.data || localDed || {}),
      };
    } else {
      dataSourceFlags.deductionsDb = false;
      deductionsState = { ...defaultDeductionsRecord(), ...(localDed || {}) };
    }
    if (!Array.isArray(deductionsState.specific_relatives)) {
      deductionsState.specific_relatives = [];
    }

    // Year-scoped extras (family employees, taxable sales, preview overrides)
    const savedExtras = readJsonStorage(extrasKey(), null);
    const defaultFamily = Array.isArray(perfil.family_employees) ? perfil.family_employees : [];
    extras = {
      family_employees: Array.isArray(savedExtras?.family_employees) ? savedExtras.family_employees : defaultFamily,
      months_operated: Math.min(12, Math.max(1, Math.round(toFiniteNumber(savedExtras?.months_operated, 12)))),
      taxable_sales_8: toFiniteNumber(savedExtras?.taxable_sales_8, 0),
      taxable_sales_10: toFiniteNumber(savedExtras?.taxable_sales_10, 0),
      sales_customized: Boolean(savedExtras?.sales_customized),
      sales_tax_exclusive: Boolean(savedExtras?.sales_tax_exclusive),
    };

    // Consumption tax preview resets to profile defaults on load
    if (ctPreviewRegime === null) {
      ctPreviewRegime = String(perfil.consumption_tax_method || 'exempt');
    }
    if (ctPreviewClass === null) {
      ctPreviewClass = Number(perfil.simplified_business_class) || 5;
    }

    // Fixed assets (DB preferred, localStorage fallback scoped by user.id)
    if (assetsRes.status === 'fulfilled' && !assetsRes.value.error) {
      dataSourceFlags.assetsDb = true;
      fixedAssets = Array.isArray(assetsRes.value.data) ? assetsRes.value.data : [];
    } else {
      dataSourceFlags.assetsDb = false;
      fixedAssets = readJsonStorage(assetsKey(), []);
    }

    // Checklist (DB preferred, localStorage fallback scoped by user.id + year)
    const localCheck = readJsonStorage(checklistKey(), {});
    if (checklistRes.status === 'fulfilled' && !checklistRes.value.error) {
      dataSourceFlags.checklistDb = true;
      checklist = checklistRes.value.data?.items && typeof checklistRes.value.data.items === 'object'
        ? checklistRes.value.data.items
        : localCheck;
    } else {
      dataSourceFlags.checklistDb = false;
      checklist = localCheck && typeof localCheck === 'object' ? localCheck : {};
    }
  }

  // --- Persistence helpers (graceful Supabase -> localStorage fallback) ---
  async function saveDeductionsAndAdjustments(locale) {
    const payload = {
      usuario_id: user.id,
      ano_fiscal: selectedYear,
      social_insurance: toFiniteNumber(deductionsState.social_insurance, 0),
      small_enterprise_mutual_aid: toFiniteNumber(deductionsState.small_enterprise_mutual_aid, 0),
      life_insurance_new_general: toFiniteNumber(deductionsState.life_insurance_new_general, 0),
      life_insurance_new_medical: toFiniteNumber(deductionsState.life_insurance_new_medical, 0),
      life_insurance_new_pension: toFiniteNumber(deductionsState.life_insurance_new_pension, 0),
      life_insurance_old_general: toFiniteNumber(deductionsState.life_insurance_old_general, 0),
      life_insurance_old_pension: toFiniteNumber(deductionsState.life_insurance_old_pension, 0),
      has_child_under_23: Boolean(deductionsState.has_child_under_23),
      earthquake_insurance: toFiniteNumber(deductionsState.earthquake_insurance, 0),
      old_long_term_casualty: toFiniteNumber(deductionsState.old_long_term_casualty, 0),
      medical_expenses: toFiniteNumber(deductionsState.medical_expenses, 0),
      medical_reimbursed: toFiniteNumber(deductionsState.medical_reimbursed, 0),
      use_self_medication: Boolean(deductionsState.use_self_medication),
      self_medication_expenses: toFiniteNumber(deductionsState.self_medication_expenses, 0),
      furusato_nozei: toFiniteNumber(deductionsState.furusato_nozei, 0),
      donations_other: toFiniteNumber(deductionsState.donations_other, 0),
      casualty_net_loss: toFiniteNumber(deductionsState.casualty_net_loss, 0),
      disaster_related_expenses: toFiniteNumber(deductionsState.disaster_related_expenses, 0),
      has_spouse: Boolean(deductionsState.has_spouse),
      spouse_income: toFiniteNumber(deductionsState.spouse_income, 0),
      spouse_elderly: Boolean(deductionsState.spouse_elderly),
      spouse_is_family_employee: Boolean(deductionsState.spouse_is_family_employee),
      dependents_general: Math.max(0, Math.floor(toFiniteNumber(deductionsState.dependents_general, 0))),
      dependents_specific: Math.max(0, Math.floor(toFiniteNumber(deductionsState.dependents_specific, 0))),
      dependents_elderly: Math.max(0, Math.floor(toFiniteNumber(deductionsState.dependents_elderly, 0))),
      dependents_elderly_coresident: Math.max(0, Math.floor(toFiniteNumber(deductionsState.dependents_elderly_coresident, 0))),
      specific_relatives: Array.isArray(deductionsState.specific_relatives) ? deductionsState.specific_relatives : [],
      disability_general: Math.max(0, Math.floor(toFiniteNumber(deductionsState.disability_general, 0))),
      disability_special: Math.max(0, Math.floor(toFiniteNumber(deductionsState.disability_special, 0))),
      disability_special_coresident: Math.max(0, Math.floor(toFiniteNumber(deductionsState.disability_special_coresident, 0))),
      is_single_parent: Boolean(deductionsState.is_single_parent),
      single_parent_is_father: Boolean(deductionsState.single_parent_is_father),
      is_widow: Boolean(deductionsState.is_widow),
      is_working_student: Boolean(deductionsState.is_working_student),
      withholding_paid: toFiniteNumber(deductionsState.withholding_paid, 0),
      tax_credits: toFiniteNumber(deductionsState.tax_credits, 0),
      carryforward_loss: toFiniteNumber(deductionsState.carryforward_loss, 0),
      bad_debt_reserve: toFiniteNumber(deductionsState.bad_debt_reserve, 0),
      cogs_opening: toFiniteNumber(deductionsState.cogs_opening, 0),
      cogs_purchases: toFiniteNumber(deductionsState.cogs_purchases, 0),
      cogs_closing: toFiniteNumber(deductionsState.cogs_closing, 0),
      misc_income: toFiniteNumber(deductionsState.misc_income, 0),
      household_consumption: toFiniteNumber(deductionsState.household_consumption, 0),
    };

    writeJsonStorage(deductionsKey(), payload);
    writeJsonStorage(extrasKey(), extras);

    // Persist family_employees to perfil_usuario.family_employees (fallback to localStorage if column missing)
    let familyDbFallback = false;
    try {
      const { error: famErr } = await supabase
        .from('perfil_usuario')
        .update({ family_employees: Array.isArray(extras.family_employees) ? extras.family_employees : [] })
        .eq('id', user.id);
      if (famErr) {
        if (isMissingTableOrColError(famErr)) {
          familyDbFallback = true;
        } else {
          console.warn('[declaracao] Could not update perfil_usuario.family_employees:', famErr.message);
        }
      } else {
        perfil.family_employees = Array.isArray(extras.family_employees) ? extras.family_employees : [];
      }
    } catch {
      familyDbFallback = true;
    }

    try {
      const { error } = await supabase
        .from('tax_deductions')
        .upsert(payload, { onConflict: 'usuario_id,ano_fiscal' });
      if (error) {
        if (isMissingTableOrColError(error)) {
          dataSourceFlags.deductionsDb = false;
          showToast(loc(
            'Salvo localmente (tabela tax_deductions ainda não migrada).',
            'ローカルに保存しました（tax_deductions未移行）。',
            'Saved locally (tax_deductions table not yet migrated).',
            'Guardado localmente (tabla tax_deductions sin migrar).',
            locale
          ));
          return;
        }
        throw error;
      }
      dataSourceFlags.deductionsDb = true;
      showToast(familyDbFallback
        ? `${tt('checklist.savedToast', {}, locale)} (${loc('専従者 salvo localmente', '専従者はローカル保存', 'family employees saved locally', 'familiares guardados local', locale)})`
        : tt('checklist.savedToast', {}, locale));
    } catch (err) {
      showToast(tt('checklist.saveErrorToast', { msg: err.message || err }, locale), true);
    }
  }

  async function saveChecklist(locale) {
    writeJsonStorage(checklistKey(), checklist);
    try {
      const { error } = await supabase
        .from('tax_checklist')
        .upsert({
          usuario_id: user.id,
          ano_fiscal: selectedYear,
          items: checklist,
        }, { onConflict: 'usuario_id,ano_fiscal' });
      if (error) {
        if (isMissingTableOrColError(error)) {
          dataSourceFlags.checklistDb = false;
          return;
        }
        throw error;
      }
      dataSourceFlags.checklistDb = true;
    } catch (err) {
      showToast(tt('checklist.saveErrorToast', { msg: err.message || err }, locale), true);
    }
  }

  async function saveAsset(assetPayload, locale) {
    const isEditing = Boolean(editingAssetId);
    if (isEditing && !String(editingAssetId).startsWith('local-')) {
      try {
        const { data, error } = await supabase
          .from('fixed_assets')
          .update(assetPayload)
          .eq('id', editingAssetId)
          .eq('usuario_id', user.id)
          .select()
          .single();
        if (error) throw error;
        fixedAssets = fixedAssets.map(a => (a.id === editingAssetId ? data : a));
        dataSourceFlags.assetsDb = true;
        showToast(tt('checklist.savedToast', {}, locale));
        return true;
      } catch (err) {
        if (!isMissingTableOrColError(err)) {
          showToast(tt('checklist.saveErrorToast', { msg: err.message || err }, locale), true);
          return false;
        }
      }
    }

    if (isEditing) {
      fixedAssets = fixedAssets.map(a => (a.id === editingAssetId ? { ...a, ...assetPayload, id: editingAssetId } : a));
      writeJsonStorage(assetsKey(), fixedAssets);
      showToast(tt('checklist.savedToast', {}, locale));
      return true;
    }

    try {
      const { data, error } = await supabase
        .from('fixed_assets')
        .insert({ ...assetPayload, usuario_id: user.id })
        .select()
        .single();
      if (error) throw error;
      fixedAssets = [data, ...fixedAssets];
      dataSourceFlags.assetsDb = true;
      showToast(tt('checklist.savedToast', {}, locale));
      return true;
    } catch (err) {
      if (isMissingTableOrColError(err)) {
        dataSourceFlags.assetsDb = false;
        const localAsset = { ...assetPayload, id: generateLocalId(), usuario_id: user.id };
        fixedAssets = [localAsset, ...fixedAssets];
        writeJsonStorage(assetsKey(), fixedAssets);
        showToast(loc(
          'Ativo salvo localmente (tabela fixed_assets ainda não migrada).',
          '資産をローカルに保存しました（fixed_assets未移行）。',
          'Asset saved locally (fixed_assets table not yet migrated).',
          'Activo guardado localmente (tabla fixed_assets sin migrar).',
          locale
        ));
        return true;
      }
      showToast(tt('checklist.saveErrorToast', { msg: err.message || err }, locale), true);
      return false;
    }
  }

  async function deleteAsset(assetId, locale) {
    if (!String(assetId).startsWith('local-')) {
      try {
        const { error } = await supabase
          .from('fixed_assets')
          .delete()
          .eq('id', assetId)
          .eq('usuario_id', user.id);
        if (error && !isMissingTableOrColError(error)) {
          showToast(tt('checklist.saveErrorToast', { msg: error.message || error }, locale), true);
          return false;
        }
      } catch (err) {
        if (!isMissingTableOrColError(err)) {
          showToast(tt('checklist.saveErrorToast', { msg: err.message || err }, locale), true);
          return false;
        }
      }
    }
    fixedAssets = fixedAssets.filter(a => a.id !== assetId);
    writeJsonStorage(assetsKey(), fixedAssets);
    return true;
  }

  // --- Core computation ---
  function runCalculations() {
    const result = computeTaxReturn({
      year: selectedYear,
      profile: perfil,
      resumos,
      registros,
      descontos,
      despesas,
      categoryOverrides,
      cogs: {
        opening: deductionsState.cogs_opening,
        purchases: deductionsState.cogs_purchases,
        closing: deductionsState.cogs_closing,
      },
      miscIncome: deductionsState.misc_income,
      householdConsumption: deductionsState.household_consumption,
      badDebtReserve: deductionsState.bad_debt_reserve,
      familyEmployees: extras.family_employees,
      carryforwardLoss: deductionsState.carryforward_loss,
      deductions: deductionsState,
      withholdingPaid: deductionsState.withholding_paid,
      taxCredits: deductionsState.tax_credits,
      fixedAssets,
      includeAssetsDepreciation: true,
      monthsOperated: Math.min(12, Math.max(1, Math.round(toFiniteNumber(extras.months_operated, 12)))),
      businessTaxType: perfil.business_tax_type || 'type1',
    });

    const activeCtRegime = ctPreviewRegime ?? String(perfil.consumption_tax_method || 'exempt');
    const activeCtClass = ctPreviewClass ?? (Number(perfil.simplified_business_class) || 5);
    const sales8 = extras.sales_customized ? toFiniteNumber(extras.taxable_sales_8, 0) : 0;
    const sales10 = extras.sales_customized
      ? toFiniteNumber(extras.taxable_sales_10, 0)
      : result.revenue.totalRevenue;

    const consumptionTax = computeConsumptionTax({
      year: selectedYear,
      regime: activeCtRegime,
      simplifiedClass: activeCtClass,
      taxableSales8: sales8,
      taxableSales10: sales10,
      salesTaxExclusive: Boolean(extras.sales_tax_exclusive),
      despesas,
      smallAmountExceptionEligible: Boolean(perfil.invoice_small_amount_exception_eligible),
    });

    return {
      result,
      consumptionTax,
      assetsSummary: result.assetsSummary,
      sales8,
      sales10,
      activeCtRegime,
      activeCtClass,
    };
  }

  // --- Exports ---
  function exportCSV() {
    const locale = getLocale();
    const categories = getNtaCategories(locale);
    const { result, consumptionTax, assetsSummary } = runCalculations();
    const lines = [];

    lines.push([csvCell(`Tax Return Summary (${selectedYear})`), csvCell(result.regime === 'blue' ? 'Blue' : 'White')].join(','));
    lines.push([csvCell('Gross Revenue'), csvCell(result.revenue.totalRevenue)].join(','));
    lines.push([csvCell('COGS'), csvCell(result.cogs.total)].join(','));
    lines.push([csvCell('Gross Profit'), csvCell(result.grossProfit)].join(','));
    lines.push([csvCell('Total Deductible Expenses'), csvCell(result.expenses.totalExpenses)].join(','));
    lines.push([csvCell('Bad Debt Reserve'), csvCell(result.adjustments.badDebtReserve)].join(','));
    lines.push([csvCell('Family Employee Deduction'), csvCell(result.adjustments.familyEmployeeDeduction)].join(','));
    lines.push([csvCell('Blue Special Deduction'), csvCell(result.adjustments.blueDeductionApplied)].join(','));
    lines.push([csvCell('Carryforward Loss Applied'), csvCell(result.adjustments.carryforwardApplied)].join(','));
    lines.push([csvCell('Business Income'), csvCell(result.businessIncome)].join(','));
    lines.push([csvCell('Total Deductions (IT)'), csvCell(result.deductions.totalIT)].join(','));
    lines.push([csvCell('Total Deductions (RT)'), csvCell(result.deductions.totalRT)].join(','));
    lines.push([csvCell('Taxable Income (IT)'), csvCell(result.incomeTax.taxableIncome)].join(','));
    lines.push([csvCell('Income Tax + Surtaxes'), csvCell(result.incomeTax.totalTax)].join(','));
    lines.push([csvCell('Withholding Tax Paid'), csvCell(result.incomeTax.withholdingPaid)].join(','));
    lines.push([csvCell('Declared Tax Payable / Refund'), csvCell(result.incomeTax.declaredTaxPayable)].join(','));
    lines.push([csvCell('Resident Tax Estimate'), csvCell(result.residentTax.totalTax)].join(','));
    lines.push([csvCell('Business Tax Estimate'), csvCell(result.businessTax.totalTax)].join(','));
    lines.push([csvCell('Consumption Tax Estimate'), csvCell(consumptionTax.payable.totalPayable)].join(','));
    lines.push([csvCell('Depreciable Asset Tax Estimate'), csvCell(assetsSummary.depreciableAssetTax.estimatedTax)].join(','));

    lines.push('');
    lines.push([csvCell('Code'), csvCell('NTA Category'), csvCell('Count'), csvCell('Gross JPY'), csvCell('Excluded JPY'), csvCell('Deductible JPY')].join(','));
    for (const c of result.expenses.categories) {
      const catLabel = categories.find(x => x.code === c.code)?.label || c.jp;
      lines.push([
        csvCell(c.code),
        csvCell(catLabel),
        csvCell(c.count),
        csvCell(c.grossTotal),
        csvCell(c.nonDeductibleTotal),
        csvCell(c.deductibleTotal),
      ].join(','));
    }

    lines.push('');
    lines.push([csvCell('Date'), csvCell('Vendor'), csvCell('Description'), csvCell('Category'), csvCell('Invoice No'), csvCell('Gross JPY'), csvCell('Deductible JPY'), csvCell('Status')].join(','));
    for (const d of despesas) {
      const catLabel = categories.find(x => x.code === d.categoria_code)?.label || d.categoria_nome || '';
      const dedVal = resolveExpenseDeductible(d);
      const statusTxt = d.revisado_usuario ? ot('declaracao.csvReviewed', {}, locale) : ot('declaracao.csvPending', {}, locale);
      lines.push([
        csvCell(d.data_recibo || ''),
        csvCell(d.estabelecimento || ''),
        csvCell(d.descricao || ''),
        csvCell(`${d.categoria_code || ''} ${catLabel}`.trim()),
        csvCell(d.numero_invoice || ''),
        csvCell(toFiniteNumber(d.valor, 0)),
        csvCell(dedVal),
        csvCell(statusTxt),
      ].join(','));
    }

    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `keiro_kakutei_${selectedYear}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(ot('declaracao.toastCsv', {}, locale));
  }

  function exportPDF() {
    const locale = getLocale();
    const { result, consumptionTax, assetsSummary } = runCalculations();
    exportTaxReturnPDF({
      result,
      consumptionTax,
      assetsSummary,
      profile: perfil,
      locale,
      year: selectedYear,
    });
    showToast(ot('declaracao.toastPdf', {}, locale));
  }

  function copySummary() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const { result, consumptionTax, assetsSummary } = runCalculations();
    const brand = t('brand', {}, locale);
    const regimeText = result.regime === 'blue'
      ? `${ot('declaracao.regimeBlue', {}, locale)} (${result.blueTier})`
      : ot('declaracao.regimeWhite', {}, locale);

    const text = [
      ot('declaracao.copyTitle', { year: selectedYear, brand }, locale),
      ot('declaracao.copyRegime', { regime: regimeText }, locale),
      '',
      `${tt('pl.grossRevenue', {}, locale)}: ${formatYen(result.revenue.totalRevenue, intlLocale)}`,
      `${tt('pl.expensesSubtotal', {}, locale)}: ${formatYen(result.expenses.totalExpenses, intlLocale)}`,
      `${tt('pl.blueSpecialDeduction', {}, locale)}: ${formatYen(result.adjustments.blueDeductionApplied, intlLocale)}`,
      `${tt('pl.businessIncome', {}, locale)}: ${formatYen(result.businessIncome, intlLocale)}`,
      '',
      `${tt('taxes.taxableIncomeIT', {}, locale)}: ${formatYen(result.incomeTax.taxableIncome, intlLocale)}`,
      `${tt('taxes.totalIncomeTax', {}, locale)}: ${formatYen(result.incomeTax.totalTax, intlLocale)}`,
      `${tt('taxes.withholdingPaid', {}, locale)}: ${formatYen(result.incomeTax.withholdingPaid, intlLocale)}`,
      `${tt('taxes.taxDueOrRefund', {}, locale)}: ${formatYen(result.incomeTax.declaredTaxPayable, intlLocale)} (${result.incomeTax.isRefund ? tt('taxes.refundBadge', {}, locale) : tt('taxes.payableBadge', {}, locale)})`,
      `${tt('taxes.residentTaxTotal', {}, locale)}: ${formatYen(result.residentTax.totalTax, intlLocale)}`,
      `${tt('taxes.businessTaxTotal', {}, locale)}: ${formatYen(result.businessTax.totalTax, intlLocale)}`,
      `${tt('consumption.estimatedPayable', {}, locale)}: ${formatYen(consumptionTax.payable.totalPayable, intlLocale)}`,
      `${tt('assets.assetTaxDue', {}, locale)}: ${formatYen(assetsSummary.depreciableAssetTax.estimatedTax, intlLocale)}`,
      '',
      tt('disclaimer.estimateOnly', {}, locale),
    ].join('\n');

    navigator.clipboard.writeText(text)
      .then(() => showToast(ot('declaracao.toastCopied', {}, locale)))
      .catch(() => showToast(loc('Não foi possível copiar.', 'コピーできませんでした。', 'Could not copy.', 'No se pudo copiar.', locale), true));
  }

  // --- Tab Renderers ---
  function renderTabPL({ result }, locale, intlLocale) {
    const isBlue = result.regime === 'blue';
    const categories = getNtaCategories(locale);
    const totalGrossExp = result.expenses.categories.reduce((s, c) => s + c.grossTotal, 0);
    const totalExcludedExp = result.expenses.categories.reduce((s, c) => s + c.nonDeductibleTotal, 0);

    const recon = result.reconciliation;
    const reconciliationBanner = (recon.syncedDespesaCount > 0 || recon.unmatchedDescontosCount > 0) ? `
      <div class="fiscal-panel" style="margin-bottom: var(--space-4); border-left: 4px solid var(--color-info, #0284c7);">
        <div class="fiscal-panel-row" style="align-items:flex-start; gap:0.75rem;">
          <span style="font-size:1.25rem; line-height:1;">🔄</span>
          <div>
            <strong>${escapeHtml(tt('pl.reconciliationTitle', {}, locale))}</strong>
            ${recon.syncedDespesaCount > 0 ? `<p style="margin:0.25rem 0 0; font-size:0.85rem; color:var(--color-text-secondary);">${escapeHtml(tt('pl.reconciliationDesc', { count: recon.syncedDespesaCount, amount: recon.syncedDespesaDeductible.toLocaleString(intlLocale) }, locale))}</p>` : ''}
            ${recon.unmatchedDescontosCount > 0 ? `<p style="margin:0.25rem 0 0; font-size:0.82rem; color:var(--color-warning, #b45309);">⚠️ ${escapeHtml(loc(
              `${recon.unmatchedDescontosCount} desconto(s) mensal(is) (${formatYen(recon.unmatchedDescontosTotal, intlLocale)}) ainda não sincronizados em Despesas (não abatidos da Receita Bruta).`,
              `経費未連携の月次控除が${recon.unmatchedDescontosCount}件（${formatYen(recon.unmatchedDescontosTotal, intlLocale)}）あります（総収入からは差し引いていません）。`,
              `${recon.unmatchedDescontosCount} monthly deduction(s) (${formatYen(recon.unmatchedDescontosTotal, intlLocale)}) not yet synced to Expenses (not deducted from Gross Revenue).`,
              `${recon.unmatchedDescontosCount} descuento(s) mensual(es) (${formatYen(recon.unmatchedDescontosTotal, intlLocale)}) sin sincronizar en Gastos (no restados de Ingresos Brutos).`,
              locale
            ))}</p>` : ''}
          </div>
        </div>
      </div>
    ` : '';

    const famRows = extras.family_employees.map((fe, idx) => `
      <div class="form-grid" style="grid-template-columns: 2fr 1fr 1.2fr auto; gap: 0.5rem; align-items: end; margin-bottom: 0.5rem;" data-fam-idx="${idx}">
        <div class="form-group" style="margin:0;">
          <label>${escapeHtml(loc('Nome', '氏名', 'Name', 'Nombre', locale))}</label>
          <input type="text" class="fam-name" data-idx="${idx}" value="${escapeHtml(fe.name || '')}" placeholder="${escapeHtml(loc('Ex: Cônjuge', '例：配偶者', 'e.g. Spouse', 'Ej: Cónyuge', locale))}" />
        </div>
        <div class="form-group" style="margin:0;">
          <label>${escapeHtml(tt('pl.familyEmployeeSpouse', {}, locale))}</label>
          <select class="fam-relation" data-idx="${idx}">
            <option value="spouse" ${fe.isSpouse || fe.relation === 'spouse' ? 'selected' : ''}>${escapeHtml(loc('Cônjuge', '配偶者', 'Spouse', 'Cónyuge', locale))}</option>
            <option value="other" ${!(fe.isSpouse || fe.relation === 'spouse') ? 'selected' : ''}>${escapeHtml(loc('Outro familiar', 'その他親族', 'Other relative', 'Otro familiar', locale))}</option>
          </select>
        </div>
        <div class="form-group" style="margin:0;">
          <label>${escapeHtml(isBlue ? tt('pl.familyEmployeeSalary', {}, locale) : loc('Limite automático', '自動上限', 'Auto cap', 'Límite auto', locale))}</label>
          <input type="number" class="fam-salary" data-idx="${idx}" min="0" step="1" value="${toFiniteNumber(fe.salary, 0)}" ${isBlue ? '' : 'disabled'} />
        </div>
        <button type="button" class="btn btn-outline btn-sm btn-remove-fam" data-idx="${idx}" aria-label="Remove">✕</button>
      </div>
    `).join('');

    return `
      <div class="tax-summary-grid">
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('pl.grossRevenue', {}, locale))}</span>
          <span class="tax-kpi-value" id="kpi-pl-revenue">${formatYen(result.revenue.totalRevenue, intlLocale)}</span>
          <span class="tax-kpi-sub">${escapeHtml(tt('pl.timesheetGross', {}, locale))}: ${formatYen(result.revenue.grossSales, intlLocale)}</span>
        </div>
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('pl.expensesSubtotal', {}, locale))}</span>
          <span class="tax-kpi-value" id="kpi-pl-expenses">${formatYen(result.expenses.totalExpenses, intlLocale)}</span>
          <span class="tax-kpi-sub">${escapeHtml(tt('pl.apportionmentExcluded', {}, locale))}: ${formatYen(totalExcludedExp, intlLocale)}</span>
        </div>
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('pl.blueSpecialDeduction', {}, locale))}</span>
          <span class="tax-kpi-value" id="kpi-pl-blue">${formatYen(result.adjustments.blueDeductionApplied, intlLocale)}</span>
          <span class="tax-kpi-sub">${isBlue ? `${escapeHtml(ot('declaracao.regimeBlue', {}, locale))} (${escapeHtml(result.blueTier)}万)` : escapeHtml(ot('declaracao.regimeWhite', {}, locale))}</span>
        </div>
        <div class="tax-kpi-card tax-kpi-highlight">
          <span class="tax-kpi-label">${escapeHtml(tt('pl.businessIncome', {}, locale))}</span>
          <span class="tax-kpi-value" id="kpi-pl-income">${formatYen(result.businessIncome, intlLocale)}</span>
          <span class="tax-kpi-sub">${escapeHtml(tt('pl.incomeBeforeBlue', {}, locale))}: <span id="kpi-pl-before-blue">${formatYen(result.adjustments.incomeBeforeBlueDeduction, intlLocale)}</span></span>
        </div>
      </div>

      ${reconciliationBanner}

      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>${escapeHtml(isBlue ? tt('pl.titleBlue', {}, locale) : tt('pl.titleWhite', {}, locale))} — ${selectedYear}</h3>
            <p class="tax-form-section-desc">${escapeHtml(tt('pl.revenueSection', {}, locale))} & ${escapeHtml(tt('pl.cogsSection', {}, locale))}</p>
          </div>
          ${!dataSourceFlags.deductionsDb ? `<span class="fiscal-badge fiscal-badge-info">${escapeHtml(loc('Armazenamento local', 'ローカル保存', 'Local storage', 'Almacenamiento local', locale))}</span>` : ''}
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label for="pl-misc-income">${escapeHtml(tt('pl.miscRevenue', {}, locale))}</label>
            <input type="number" id="pl-misc-income" min="0" step="1" value="${toFiniteNumber(deductionsState.misc_income, 0)}" />
          </div>
          <div class="form-group">
            <label for="pl-household-cons">${escapeHtml(tt('pl.householdConsumption', {}, locale))}</label>
            <input type="number" id="pl-household-cons" min="0" step="1" value="${toFiniteNumber(deductionsState.household_consumption, 0)}" />
          </div>
          <div class="form-group">
            <label for="pl-cogs-opening">${escapeHtml(tt('pl.openingInventory', {}, locale))}</label>
            <input type="number" id="pl-cogs-opening" min="0" step="1" value="${toFiniteNumber(deductionsState.cogs_opening, 0)}" />
          </div>
          <div class="form-group">
            <label for="pl-cogs-purchases">${escapeHtml(tt('pl.purchases', {}, locale))}</label>
            <input type="number" id="pl-cogs-purchases" min="0" step="1" value="${toFiniteNumber(deductionsState.cogs_purchases, 0)}" />
          </div>
          <div class="form-group">
            <label for="pl-cogs-closing">${escapeHtml(tt('pl.closingInventory', {}, locale))}</label>
            <input type="number" id="pl-cogs-closing" min="0" step="1" value="${toFiniteNumber(deductionsState.cogs_closing, 0)}" />
          </div>
          <div class="form-group" style="justify-content:center;">
            <span class="tax-kpi-label">${escapeHtml(tt('pl.cogsTotal', {}, locale))} / ${escapeHtml(tt('pl.grossProfit', {}, locale))}</span>
            <strong id="pl-cogs-summary">${formatYen(result.cogs.total, intlLocale)} / ${formatYen(result.grossProfit, intlLocale)}</strong>
          </div>
        </div>
      </div>

      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>${escapeHtml(tt('pl.expensesSection', {}, locale))}</h3>
            <p class="tax-form-section-desc">${escapeHtml(tt('pl.apportionmentBreakdown', {}, locale))}: ${escapeHtml(tt('pl.apportionmentGross', {}, locale))} ${formatYen(totalGrossExp, intlLocale)} − ${formatYen(totalExcludedExp, intlLocale)} = ${formatYen(result.expenses.totalExpenses, intlLocale)}</p>
          </div>
        </div>
        <div class="tax-table-scroll">
          <table class="tax-statement-table">
            <thead>
              <tr>
                <th>${escapeHtml(ot('declaracao.colCode', {}, locale))}</th>
                <th>${escapeHtml(ot('declaracao.colCategory', {}, locale))}</th>
                <th class="is-num">${escapeHtml(tt('pl.colCount', {}, locale))}</th>
                <th class="is-num">${escapeHtml(tt('pl.colGrossAmount', {}, locale))}</th>
                <th class="is-num">${escapeHtml(tt('pl.colNonDeductible', {}, locale))}</th>
                <th class="is-num">${escapeHtml(tt('pl.colDeductibleAmount', {}, locale))}</th>
                <th class="is-num">${escapeHtml(ot('declaracao.colAdjTotal', {}, locale))}</th>
              </tr>
            </thead>
            <tbody>
              ${result.expenses.categories.map(c => {
                const catLabel = categories.find(x => x.code === c.code)?.label || c.jp;
                const hasOverride = categoryOverrides[c.code] !== undefined && categoryOverrides[c.code] !== '';
                const inputVal = hasOverride ? categoryOverrides[c.code] : c.deductibleTotal;
                const lineTag = isBlue ? c.blueLine : '';
                return `
                  <tr>
                    <td><span class="cat-badge">${escapeHtml(c.code)}</span></td>
                    <td>
                      <strong>${escapeHtml(lineTag)} ${escapeHtml(catLabel)}</strong>
                      ${c.fromAssetsTracker > 0 ? ` <span class="fiscal-badge fiscal-badge-info" title="${escapeHtml(tt('assets.title', {}, locale))}">+${formatYen(c.fromAssetsTracker, intlLocale)}</span>` : ''}
                    </td>
                    <td class="is-num">${c.count > 0 ? c.count : '—'}</td>
                    <td class="is-num">${formatYen(c.grossTotal, intlLocale)}</td>
                    <td class="is-num" style="color:var(--color-text-secondary);">${c.nonDeductibleTotal > 0 ? `−${formatYen(c.nonDeductibleTotal, intlLocale)}` : '¥0'}</td>
                    <td class="is-num"><strong>${formatYen(c.deductibleTotal, intlLocale)}</strong></td>
                    <td class="is-num">
                      <input type="number" class="decl-cat-input" data-code="${escapeHtml(c.code)}" value="${Math.round(toFiniteNumber(inputVal, 0))}" min="0" step="1" style="width:120px; text-align:right;" />
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
            <tfoot>
              <tr class="tax-row-total">
                <td colspan="3">${escapeHtml(tt('pl.expensesSubtotal', {}, locale))}</td>
                <td class="is-num">${formatYen(totalGrossExp, intlLocale)}</td>
                <td class="is-num">−${formatYen(totalExcludedExp, intlLocale)}</td>
                <td class="is-num" colspan="2" id="pl-total-dedutivel">${formatYen(result.expenses.totalExpenses, intlLocale)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>${escapeHtml(tt('pl.adjustmentsSection', {}, locale))}</h3>
            <p class="tax-form-section-desc">${escapeHtml(isBlue ? tt('pl.familyEmployeeHintBlue', {}, locale) : tt('pl.familyEmployeeHintWhite', {}, locale))}</p>
          </div>
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label for="pl-bad-debt">${escapeHtml(tt('pl.badDebtReserve', {}, locale))}</label>
            <input type="number" id="pl-bad-debt" min="0" step="1" value="${toFiniteNumber(deductionsState.bad_debt_reserve, 0)}" ${isBlue ? '' : 'disabled'} />
            <small style="color:var(--color-text-secondary); font-size:0.78rem;">${escapeHtml(tt('pl.badDebtHint', {}, locale))}</small>
          </div>
          <div class="form-group">
            <label for="pl-carryforward">${escapeHtml(tt('pl.carryforwardLoss', {}, locale))}</label>
            <input type="number" id="pl-carryforward" min="0" step="1" value="${toFiniteNumber(deductionsState.carryforward_loss, 0)}" />
            <small style="color:var(--color-text-secondary); font-size:0.78rem;">${escapeHtml(tt('pl.carryforwardHint', {}, locale))}</small>
          </div>
          <div class="form-group">
            <label for="pl-months-operated">${escapeHtml(loc('Meses em atividade no ano (事業月数)', '事業運営月数（1〜12ヶ月）', 'Months operated in year (事業月数)', 'Meses en actividad (事業月数)', locale))}</label>
            <input type="number" id="pl-months-operated" min="1" max="12" step="1" value="${Math.min(12, Math.max(1, Math.round(toFiniteNumber(extras.months_operated, 12))))}" />
            <small style="color:var(--color-text-secondary); font-size:0.78rem;">${escapeHtml(loc('Proporcionaliza a dedução de ¥2.900.000 do 個人事業税.', '個人事業税の事業主控除（290万円）を月割計算します。', 'Prorates the ¥2.9M Local Business Tax proprietor deduction.', 'Prorratea la deducción de ¥2.9M del 個人事業税.', locale))}</small>
          </div>
        </div>

        <div style="margin-top: 1rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
            <strong>${escapeHtml(isBlue ? tt('pl.familyEmployeeSalary', {}, locale) : tt('pl.familyEmployeeDeduction', {}, locale))} (${extras.family_employees.length})</strong>
            <button type="button" class="btn btn-outline btn-sm" id="btn-add-fam">+ ${escapeHtml(loc('Adicionar familiar', '専従者を追加', 'Add family employee', 'Agregar familiar', locale))}</button>
          </div>
          <div id="fam-list-wrap">${famRows || `<p style="font-size:0.85rem; color:var(--color-text-secondary); margin:0;">${escapeHtml(loc('Nenhum familiar exclusivo registrado.', '登録された専従者はありません。', 'No family employees added.', 'No hay familiares registrados.', locale))}</p>`}</div>
          <div style="margin-top:0.5rem; font-size:0.85rem; color:var(--color-text-secondary);">
            ${escapeHtml(loc('Dedução aplicada', '適用控除額', 'Applied deduction', 'Deducción aplicada', locale))}: <strong id="pl-family-applied">${formatYen(result.adjustments.familyEmployeeDeduction, intlLocale)}</strong>
          </div>
        </div>

        <div class="form-actions" style="margin-top: 1.25rem; display:flex; gap:0.75rem; flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="btn-save-pl">${escapeHtml(tt('pl.saveAdjustments', {}, locale))}</button>
          <button type="button" class="btn btn-outline" id="btn-reset-pl">${escapeHtml(tt('pl.resetAdjustments', {}, locale))}</button>
        </div>
      </div>
    `;
  }

  function renderTabReturn({ result }, locale, intlLocale) {
    const it = result.incomeTax;
    const rt = result.residentTax;
    const bt = result.businessTax;
    const is2027Plus = selectedYear >= 2027;
    const specRelStr = (deductionsState.specific_relatives || []).map(v => (typeof v === 'object' && v ? v.income : v)).join(', ');

    const dedLabelMap = {
      basic: tt('deductions.basic', {}, locale),
      social_insurance: tt('deductions.socialInsurance', {}, locale),
      mutual_aid: tt('deductions.smallEnterpriseMutualAid', {}, locale),
      life_insurance: tt('deductions.lifeInsurance', {}, locale),
      earthquake_insurance: tt('deductions.earthquakeInsurance', {}, locale),
      medical: deductionsState.use_self_medication ? tt('deductions.selfMedication', {}, locale) : tt('deductions.medical', {}, locale),
      donation: tt('deductions.donation', {}, locale),
      casualty: tt('deductions.casualtyLoss', {}, locale),
      spouse: tt('deductions.spouse', {}, locale),
      dependents: tt('deductions.dependent', {}, locale),
      specific_relative: tt('deductions.specificRelative', {}, locale),
      disability: tt('deductions.disability', {}, locale),
      single_parent: tt('deductions.singleParent', {}, locale),
      widow: tt('deductions.widow', {}, locale),
      working_student: tt('deductions.workingStudent', {}, locale),
    };

    return `
      <div class="tax-summary-grid">
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('taxes.taxableIncomeIT', {}, locale))}</span>
          <span class="tax-kpi-value" id="kpi-ret-taxable-it">${formatYen(it.taxableIncome, intlLocale)}</span>
          <span class="tax-kpi-sub">${escapeHtml(tt('taxes.bracketRate', {}, locale))}: ${Math.round(it.marginalRate * 100)}%</span>
        </div>
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('taxes.totalIncomeTax', {}, locale))}</span>
          <span class="tax-kpi-value" id="kpi-ret-total-it">${formatYen(it.totalTax, intlLocale)}</span>
          <span class="tax-kpi-sub">${is2027Plus ? `復興 1.1% + 防衛 1.0%` : `復興 2.1%`}</span>
        </div>
        <div class="tax-kpi-card ${it.isRefund ? 'is-success' : 'tax-kpi-highlight'}">
          <span class="tax-kpi-label">${escapeHtml(tt('taxes.taxDueOrRefund', {}, locale))}</span>
          <span class="tax-kpi-value" id="kpi-ret-payable">${formatYen(it.declaredTaxPayable, intlLocale)}</span>
          <span class="tax-kpi-sub"><span class="fiscal-badge ${it.isRefund ? 'fiscal-badge-success' : 'fiscal-badge-warning'}" id="kpi-ret-payable-badge">${escapeHtml(it.isRefund ? tt('taxes.refundBadge', {}, locale) : tt('taxes.payableBadge', {}, locale))}</span></span>
        </div>
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('taxes.residentTaxTitle', {}, locale))}</span>
          <span class="tax-kpi-value" id="kpi-ret-rt">${formatYen(rt.totalTax, intlLocale)}</span>
          <span class="tax-kpi-sub">${rt.isExemptAll ? escapeHtml(tt('taxes.residentExempt', {}, locale)) : `${escapeHtml(tt('taxes.taxableIncomeRT', {}, locale))}: ${formatYen(rt.taxableIncome, intlLocale)}`}</span>
        </div>
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('taxes.businessTaxTitle', {}, locale))}</span>
          <span class="tax-kpi-value" id="kpi-ret-bt">${formatYen(bt.totalTax, intlLocale)}</span>
          <span class="tax-kpi-sub">${bt.totalTax === 0 ? escapeHtml(tt('taxes.businessTaxExempt', {}, locale)) : `${Math.round(bt.rate * 100)}%`}</span>
        </div>
      </div>

      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>${escapeHtml(tt('deductions.title', {}, locale))}</h3>
            <p class="tax-form-section-desc">${escapeHtml(tt('deductions.subtitle', {}, locale))}</p>
          </div>
          <div style="display:flex; gap:0.5rem;">
            <button type="button" class="btn btn-primary btn-sm" id="btn-save-deductions-top">${escapeHtml(tt('deductions.saveDeductions', {}, locale))}</button>
          </div>
        </div>

        <div class="form-grid">
          <div class="form-group">
            <label for="ded-social">${escapeHtml(tt('deductions.socialInsurance', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="social_insurance" id="ded-social" min="0" value="${toFiniteNumber(deductionsState.social_insurance, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-mutual-aid">${escapeHtml(tt('deductions.smallEnterpriseMutualAid', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="small_enterprise_mutual_aid" id="ded-mutual-aid" min="0" value="${toFiniteNumber(deductionsState.small_enterprise_mutual_aid, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-withholding">${escapeHtml(tt('deductions.withholdingTax', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="withholding_paid" id="ded-withholding" min="0" value="${toFiniteNumber(deductionsState.withholding_paid, 0)}" />
            <small style="color:var(--color-text-secondary); font-size:0.78rem;">${escapeHtml(tt('deductions.withholdingHint', {}, locale))}</small>
          </div>
          <div class="form-group">
            <label for="ded-tax-credits">${escapeHtml(loc('Créditos tributários diretos (税額控除)', '税額控除（住宅ローン等）', 'Direct tax credits (税額控除)', 'Créditos fiscales directos (税額控除)', locale))}</label>
            <input type="number" class="ded-field" data-key="tax_credits" id="ded-tax-credits" min="0" value="${toFiniteNumber(deductionsState.tax_credits, 0)}" />
          </div>
        </div>

        <h4 style="margin: 1.25rem 0 0.5rem;">${escapeHtml(tt('deductions.lifeInsurance', {}, locale))}</h4>
        <div class="form-grid">
          <div class="form-group">
            <label for="ded-life-new-gen">${escapeHtml(tt('deductions.lifeNewGeneral', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="life_insurance_new_general" id="ded-life-new-gen" min="0" value="${toFiniteNumber(deductionsState.life_insurance_new_general, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-life-new-med">${escapeHtml(tt('deductions.lifeNewMedical', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="life_insurance_new_medical" id="ded-life-new-med" min="0" value="${toFiniteNumber(deductionsState.life_insurance_new_medical, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-life-new-pen">${escapeHtml(tt('deductions.lifeNewPension', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="life_insurance_new_pension" id="ded-life-new-pen" min="0" value="${toFiniteNumber(deductionsState.life_insurance_new_pension, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-life-old-gen">${escapeHtml(tt('deductions.lifeOldGeneral', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="life_insurance_old_general" id="ded-life-old-gen" min="0" value="${toFiniteNumber(deductionsState.life_insurance_old_general, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-life-old-pen">${escapeHtml(tt('deductions.lifeOldPension', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="life_insurance_old_pension" id="ded-life-old-pen" min="0" value="${toFiniteNumber(deductionsState.life_insurance_old_pension, 0)}" />
          </div>
          <div class="form-group" style="justify-content:center;">
            <label class="checkbox-label">
              <input type="checkbox" class="ded-check" data-key="has_child_under_23" id="ded-child-23" ${deductionsState.has_child_under_23 ? 'checked' : ''} />
              <span>${escapeHtml(tt('deductions.lifeChildRearing', {}, locale))}</span>
            </label>
          </div>
        </div>

        <h4 style="margin: 1.25rem 0 0.5rem;">${escapeHtml(tt('deductions.earthquakeInsurance', {}, locale))} · ${escapeHtml(tt('deductions.medical', {}, locale))} · ${escapeHtml(tt('deductions.donation', {}, locale))}</h4>
        <div class="form-grid">
          <div class="form-group">
            <label for="ded-eq">${escapeHtml(tt('deductions.earthquakePremium', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="earthquake_insurance" id="ded-eq" min="0" value="${toFiniteNumber(deductionsState.earthquake_insurance, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-eq-old">${escapeHtml(tt('deductions.earthquakeOldLong', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="old_long_term_casualty" id="ded-eq-old" min="0" value="${toFiniteNumber(deductionsState.old_long_term_casualty, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-furusato">${escapeHtml(tt('deductions.donation', {}, locale))} (Furusato)</label>
            <input type="number" class="ded-field" data-key="furusato_nozei" id="ded-furusato" min="0" value="${toFiniteNumber(deductionsState.furusato_nozei, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-don-other">${escapeHtml(loc('Outras doações', 'その他寄附金', 'Other donations', 'Otras donaciones', locale))}</label>
            <input type="number" class="ded-field" data-key="donations_other" id="ded-don-other" min="0" value="${toFiniteNumber(deductionsState.donations_other, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-med-paid">${escapeHtml(tt('deductions.medicalPaid', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="medical_expenses" id="ded-med-paid" min="0" value="${toFiniteNumber(deductionsState.medical_expenses, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-med-reimb">${escapeHtml(tt('deductions.medicalReimbursed', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="medical_reimbursed" id="ded-med-reimb" min="0" value="${toFiniteNumber(deductionsState.medical_reimbursed, 0)}" />
          </div>
          <div class="form-group" style="justify-content:center;">
            <label class="checkbox-label">
              <input type="checkbox" class="ded-check" data-key="use_self_medication" id="ded-use-self-med" ${deductionsState.use_self_medication ? 'checked' : ''} />
              <span>${escapeHtml(tt('deductions.useSelfMedication', {}, locale))}</span>
            </label>
          </div>
          <div class="form-group">
            <label for="ded-self-med">${escapeHtml(tt('deductions.selfMedicationPaid', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="self_medication_expenses" id="ded-self-med" min="0" value="${toFiniteNumber(deductionsState.self_medication_expenses, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-casualty">${escapeHtml(tt('deductions.casualtyLoss', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="casualty_net_loss" id="ded-casualty" min="0" value="${toFiniteNumber(deductionsState.casualty_net_loss, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-disaster-exp">${escapeHtml(loc('Despesas relacionadas a desastre (災害関連支出)', '災害関連支出（雑損控除）', 'Disaster-related expenses (災害関連支出)', 'Gastos por desastre (災害関連支出)', locale))}</label>
            <input type="number" class="ded-field" data-key="disaster_related_expenses" id="ded-disaster-exp" min="0" value="${toFiniteNumber(deductionsState.disaster_related_expenses, 0)}" />
            <small style="color:var(--color-text-secondary); font-size:0.78rem;">${escapeHtml(loc('Dedutível o valor acima de ¥50.000 (se maior que a perda líquida −10%).', '5万円を超える部分（差引損失額−所得10%と比較し多い方）。', 'Amount exceeding ¥50,000 (higher of net loss −10% or disaster exp −¥50k).', 'Monto sobre ¥50.000 (mayor entre pérdida −10% o gasto −¥50k).', locale))}</small>
          </div>
        </div>

        <h4 style="margin: 1.25rem 0 0.5rem;">${escapeHtml(tt('deductions.spouse', {}, locale))} · ${escapeHtml(tt('deductions.dependent', {}, locale))} · ${escapeHtml(tt('deductions.specificRelative', {}, locale))}</h4>
        <div class="form-grid">
          <div class="form-group" style="justify-content:center;">
            <label class="checkbox-label">
              <input type="checkbox" class="ded-check" data-key="has_spouse" id="ded-has-spouse" ${deductionsState.has_spouse ? 'checked' : ''} />
              <span>${escapeHtml(tt('deductions.spouse', {}, locale))}</span>
            </label>
            <label class="checkbox-label" style="margin-top:0.35rem;">
              <input type="checkbox" class="ded-check" data-key="spouse_elderly" id="ded-spouse-elderly" ${deductionsState.spouse_elderly ? 'checked' : ''} />
              <span>${escapeHtml(tt('deductions.spouseElderly', {}, locale))}</span>
            </label>
            <label class="checkbox-label" style="margin-top:0.35rem;">
              <input type="checkbox" class="ded-check" data-key="spouse_is_family_employee" id="ded-spouse-family-emp" ${deductionsState.spouse_is_family_employee ? 'checked' : ''} />
              <span>${escapeHtml(loc('Cônjuge é 専従者 (sem 配偶者控除)', '配偶者は専従者（配偶者控除対象外）', 'Spouse is a family employee (excludes spouse deduction)', 'Cónyuge es 専従者 (sin deducción)', locale))}</span>
            </label>
            <div id="warn-spouse-family-mutex" class="fiscal-warning" style="margin-top:0.4rem; display:${deductionsState.has_spouse && deductionsState.spouse_is_family_employee ? 'flex' : 'none'};">
              <span>⚠️</span>
              <span>${escapeHtml(loc('Incompatível: 専従者 não pode acumular com 配偶者控除 (excluído automaticamente).', '併用不可：専従者は配偶者控除・特別控除の対象外です（自動除外されます）。', 'Mutually exclusive: a 専従者 cannot also claim spouse deduction (auto-excluded).', 'Incompatible: 専従者 no puede acumular con deducción por cónyuge (excluido automáticamente).', locale))}</span>
            </div>
          </div>
          <div class="form-group">
            <label for="ded-spouse-income">${escapeHtml(tt('deductions.spouseIncome', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="spouse_income" id="ded-spouse-income" min="0" value="${toFiniteNumber(deductionsState.spouse_income, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-dep-gen">${escapeHtml(tt('deductions.dependentGeneral', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="dependents_general" id="ded-dep-gen" min="0" step="1" value="${toFiniteNumber(deductionsState.dependents_general, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-dep-spec">${escapeHtml(tt('deductions.dependentSpecific', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="dependents_specific" id="ded-dep-spec" min="0" step="1" value="${toFiniteNumber(deductionsState.dependents_specific, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-dep-eld">${escapeHtml(tt('deductions.dependentElderly', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="dependents_elderly" id="ded-dep-eld" min="0" step="1" value="${toFiniteNumber(deductionsState.dependents_elderly, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-dep-eld-co">${escapeHtml(tt('deductions.dependentElderlyLiving', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="dependents_elderly_coresident" id="ded-dep-eld-co" min="0" step="1" value="${toFiniteNumber(deductionsState.dependents_elderly_coresident, 0)}" />
          </div>
          <div class="form-group" style="grid-column: 1 / -1;">
            <label for="ded-spec-rel">${escapeHtml(tt('deductions.specificRelative', {}, locale))} — ${escapeHtml(tt('deductions.specificRelativeIncome', {}, locale))} (${escapeHtml(loc('separar por vírgula se >1', '複数人はカンマ区切り', 'comma-separated if >1', 'separar por coma si >1', locale))})</label>
            <input type="text" id="ded-spec-rel" value="${escapeHtml(specRelStr)}" placeholder="800000" />
            <small style="color:var(--color-text-secondary); font-size:0.78rem;">${escapeHtml(tt('deductions.specificRelativeHint', {}, locale))}</small>
          </div>
          <div class="form-group">
            <label for="ded-dis-gen">${escapeHtml(tt('deductions.disabilityRegular', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="disability_general" id="ded-dis-gen" min="0" step="1" value="${toFiniteNumber(deductionsState.disability_general, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-dis-spec">${escapeHtml(tt('deductions.disabilitySpecial', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="disability_special" id="ded-dis-spec" min="0" step="1" value="${toFiniteNumber(deductionsState.disability_special, 0)}" />
          </div>
          <div class="form-group">
            <label for="ded-dis-co">${escapeHtml(tt('deductions.disabilityCohabSpecial', {}, locale))}</label>
            <input type="number" class="ded-field" data-key="disability_special_coresident" id="ded-dis-co" min="0" step="1" value="${toFiniteNumber(deductionsState.disability_special_coresident, 0)}" />
          </div>
          <div class="form-group" style="justify-content:center; gap:0.35rem; display:flex; flex-direction:column;">
            <label class="checkbox-label">
              <input type="checkbox" class="ded-check" data-key="is_single_parent" id="ded-single-parent" ${deductionsState.is_single_parent ? 'checked' : ''} />
              <span>${escapeHtml(tt('deductions.singleParent', {}, locale))}</span>
            </label>
            <label class="checkbox-label" id="wrap-single-parent-father" style="padding-left:1.35rem; opacity:${deductionsState.is_single_parent ? '1' : '0.55'};">
              <input type="checkbox" class="ded-check" data-key="single_parent_is_father" id="ded-single-parent-father" ${deductionsState.single_parent_is_father ? 'checked' : ''} ${deductionsState.is_single_parent ? '' : 'disabled'} />
              <span>${escapeHtml(loc('Pai solo (父子家庭 — 調整控除 ¥10k)', '父（ひとり親・住民税調整控除差1万円）', 'Single father (調整控除 diff ¥10k)', 'Padre solo (ajuste RT ¥10k)', locale))}</span>
            </label>
            <label class="checkbox-label">
              <input type="checkbox" class="ded-check" data-key="is_widow" id="ded-widow" ${deductionsState.is_widow ? 'checked' : ''} />
              <span>${escapeHtml(tt('deductions.widow', {}, locale))}</span>
            </label>
            <label class="checkbox-label">
              <input type="checkbox" class="ded-check" data-key="is_working_student" id="ded-student" ${deductionsState.is_working_student ? 'checked' : ''} />
              <span>${escapeHtml(tt('deductions.workingStudent', {}, locale))}</span>
            </label>
          </div>
        </div>

        <div class="form-actions" style="margin-top: 1.25rem; display:flex; gap:0.75rem; flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="btn-save-deductions">${escapeHtml(tt('deductions.saveDeductions', {}, locale))}</button>
          <button type="button" class="btn btn-outline" id="btn-reset-deductions">${escapeHtml(tt('deductions.resetDeductions', {}, locale))}</button>
        </div>
      </div>

      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>${escapeHtml(tt('taxes.summaryTitle', {}, locale))}</h3>
            <p class="tax-form-section-desc">${escapeHtml(tt('deductions.personalDiffNote', {}, locale))}</p>
          </div>
        </div>
        <div class="tax-table-scroll">
          <table class="tax-statement-table">
            <thead>
              <tr>
                <th>${escapeHtml(tt('deductions.colDeduction', {}, locale))}</th>
                <th class="is-num">${escapeHtml(tt('deductions.colIT', {}, locale))}</th>
                <th class="is-num">${escapeHtml(tt('deductions.colRT', {}, locale))}</th>
              </tr>
            </thead>
            <tbody id="ret-ded-table-body">
              ${result.deductions.items.map(row => `
                <tr>
                  <td>${escapeHtml(dedLabelMap[row.key] || row.jp)}</td>
                  <td class="is-num">${formatYen(row.it, intlLocale)}</td>
                  <td class="is-num">${formatYen(row.rt, intlLocale)}</td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="tax-row-total">
                <td>${escapeHtml(tt('deductions.totalIncomeDeductions', {}, locale))}</td>
                <td class="is-num" id="ret-total-ded-it">${formatYen(result.deductions.totalIT, intlLocale)}</td>
                <td class="is-num" id="ret-total-ded-rt">${formatYen(result.deductions.totalRT, intlLocale)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        <div class="tax-table-scroll" style="margin-top: 1.25rem;">
          <table class="tax-statement-table">
            <tbody>
              <tr class="tax-row-subtotal"><td colspan="2"><strong>確定申告書 第一表 — ${escapeHtml(tt('taxes.incomeTax', {}, locale))}</strong></td></tr>
              <tr><td>${escapeHtml(tt('taxes.taxableIncomeIT', {}, locale))}</td><td class="is-num" id="br-it-taxable">${formatYen(it.taxableIncome, intlLocale)}</td></tr>
              <tr><td>${escapeHtml(tt('taxes.incomeTax', {}, locale))} (${Math.round(it.marginalRate * 100)}%)</td><td class="is-num" id="br-it-base">${formatYen(it.baseTaxAfterCredits, intlLocale)}</td></tr>
              <tr><td>${escapeHtml(tt('taxes.reconstructionSurtax', {}, locale))} (${Math.round(it.surtaxRates.reconstruction * 1000) / 10}%)</td><td class="is-num" id="br-it-recon">${formatYen(it.reconstructionSurtax, intlLocale)}</td></tr>
              ${is2027Plus || it.defenseSurtax > 0 ? `<tr><td>${escapeHtml(tt('taxes.defenseSurtax', {}, locale))} (${Math.round(it.surtaxRates.defense * 1000) / 10}%)</td><td class="is-num" id="br-it-defense">${formatYen(it.defenseSurtax, intlLocale)}</td></tr>` : ''}
              <tr><td>${escapeHtml(tt('taxes.withholdingPaid', {}, locale))}</td><td class="is-num" id="br-it-withheld">−${formatYen(it.withholdingPaid, intlLocale)}</td></tr>
              <tr class="tax-row-total"><td>${escapeHtml(tt('taxes.taxDueOrRefund', {}, locale))}</td><td class="is-num" id="br-it-payable">${formatYen(it.declaredTaxPayable, intlLocale)}</td></tr>

              <tr class="tax-row-subtotal"><td colspan="2"><strong>${escapeHtml(tt('taxes.residentTaxTitle', {}, locale))}</strong></td></tr>
              <tr><td>${escapeHtml(tt('taxes.residentIncomeLevy', {}, locale))} (都道府県4% / 市区町村6%)</td><td class="is-num" id="br-rt-levy">${formatYen(rt.incomeLevy, intlLocale)} (${formatYen(rt.prefecturalLevy, intlLocale)} / ${formatYen(rt.municipalLevy, intlLocale)})</td></tr>
              <tr><td>${escapeHtml(tt('taxes.adjustmentCredit', {}, locale))}</td><td class="is-num" id="br-rt-adj">−${formatYen(rt.adjustmentCredit, intlLocale)}</td></tr>
              <tr><td>${escapeHtml(tt('taxes.residentPerCapita', {}, locale))} + ${escapeHtml(tt('taxes.forestEnvTax', {}, locale))}</td><td class="is-num" id="br-rt-flat">${formatYen(rt.perCapitaLevy, intlLocale)} + ${formatYen(rt.forestEnvTax, intlLocale)}</td></tr>
              <tr class="tax-row-total"><td>${escapeHtml(tt('taxes.residentTaxTotal', {}, locale))} ${rt.isExemptAll ? `<span class="fiscal-badge fiscal-badge-success">${escapeHtml(tt('taxes.residentExempt', {}, locale))}</span>` : ''}</td><td class="is-num" id="br-rt-total">${formatYen(rt.totalTax, intlLocale)}</td></tr>

              <tr class="tax-row-subtotal"><td colspan="2"><strong>${escapeHtml(tt('taxes.businessTaxTitle', {}, locale))}</strong></td></tr>
              <tr><td>${escapeHtml(tt('taxes.businessTaxAddBack', {}, locale))}</td><td class="is-num" id="br-bt-base">${formatYen(bt.baseBeforeDeduction, intlLocale)}</td></tr>
              <tr><td>${escapeHtml(tt('taxes.businessOwnerDeduction', {}, locale))}</td><td class="is-num" id="br-bt-ded">−${formatYen(bt.proprietorDeduction, intlLocale)}</td></tr>
              <tr class="tax-row-total"><td>${escapeHtml(tt('taxes.businessTaxTotal', {}, locale))} (${Math.round(bt.rate * 100)}%)</td><td class="is-num" id="br-bt-total">${formatYen(bt.totalTax, intlLocale)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderTabConsumption({ consumptionTax, sales8, sales10, activeCtRegime, activeCtClass }, locale, intlLocale) {
    const ct = consumptionTax;
    const badge = getCtRegimeBadge(activeCtRegime, locale);
    const warningsHtml = (ct.warnings || []).map(w => `
      <div class="fiscal-warning" style="margin-top:0.5rem;">
        <span>⚠️</span>
        <span>${escapeHtml(w)}</span>
      </div>
    `).join('');

    return `
      <div class="tax-summary-grid">
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('consumption.outputTax', {}, locale))}</span>
          <span class="tax-kpi-value">${formatYen(ct.sales.totalOutputTax, intlLocale)}</span>
          <span class="tax-kpi-sub">8%: ${formatYen(ct.sales.outputTax8, intlLocale)} · 10%: ${formatYen(ct.sales.outputTax10, intlLocale)}</span>
        </div>
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('consumption.inputTaxCredit', {}, locale))}</span>
          <span class="tax-kpi-value">${formatYen(ct.inputTax.appliedInputTaxCredit, intlLocale)}</span>
          <span class="tax-kpi-sub">${ct.inputTax.deemedPurchaseRate !== null ? `${escapeHtml(tt('consumption.deemedPurchaseRate', {}, locale))}: ${Math.round(ct.inputTax.deemedPurchaseRate * 100)}%` : escapeHtml(tt('consumption.badgeStandard', {}, locale))}</span>
        </div>
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('consumption.invoiceCompliance', {}, locale))}</span>
          <span class="tax-kpi-value">${ct.compliance.invoiceCompliancePct}%</span>
          <span class="tax-kpi-sub">${ct.compliance.invoiceCompliantCount + ct.compliance.bookOnlyExceptionCount} / ${ct.compliance.eligibleTaxableExpensesCount}</span>
        </div>
        <div class="tax-kpi-card ${ct.payable.isRefund ? 'is-success' : 'tax-kpi-highlight'}">
          <span class="tax-kpi-label">${escapeHtml(tt('consumption.estimatedPayable', {}, locale))}</span>
          <span class="tax-kpi-value">${formatYen(ct.payable.totalPayable, intlLocale)}</span>
          <span class="tax-kpi-sub">${escapeHtml(tt('consumption.nationalPortion', {}, locale))}: ${formatYen(ct.payable.nationalTax, intlLocale)} · ${escapeHtml(tt('consumption.localPortion', {}, locale))}: ${formatYen(ct.payable.localTax, intlLocale)}</span>
        </div>
      </div>

      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>${escapeHtml(tt('consumption.title', {}, locale))}</h3>
            <p class="tax-form-section-desc">${escapeHtml(tt('consumption.subtitle', {}, locale))}</p>
          </div>
          <span class="fiscal-badge ${badge.cls}">${escapeHtml(badge.text)}</span>
        </div>

        ${activeCtRegime === 'exempt' ? `<div class="fiscal-panel" style="margin-bottom:1rem;"><span>✅ ${escapeHtml(tt('consumption.exemptNotice', {}, locale))}</span></div>` : ''}

        <div class="form-grid">
          <div class="form-group">
            <label for="ct-preview-regime">${escapeHtml(tt('consumption.regimeLabel', {}, locale))} (${escapeHtml(loc('simulação', '比較プレビュー', 'preview', 'simulación', locale))})</label>
            <select id="ct-preview-regime">
              <option value="exempt" ${activeCtRegime === 'exempt' ? 'selected' : ''}>${escapeHtml(tt('profile.consumptionExempt', {}, locale))}</option>
              <option value="2wari" ${activeCtRegime === '2wari' ? 'selected' : ''}>${escapeHtml(tt('profile.consumption2wari', {}, locale))}</option>
              <option value="3wari" ${activeCtRegime === '3wari' ? 'selected' : ''}>${escapeHtml(tt('profile.consumption3wari', {}, locale))}</option>
              <option value="simplified" ${activeCtRegime === 'simplified' ? 'selected' : ''}>${escapeHtml(tt('profile.consumptionSimplified', {}, locale))}</option>
              <option value="standard" ${activeCtRegime === 'standard' ? 'selected' : ''}>${escapeHtml(tt('profile.consumptionStandard', {}, locale))}</option>
            </select>
          </div>
          <div class="form-group" style="${activeCtRegime === 'simplified' ? '' : 'opacity:0.55;'}">
            <label for="ct-preview-class">${escapeHtml(tt('profile.simplifiedClassLabel', {}, locale))}</label>
            <select id="ct-preview-class" ${activeCtRegime === 'simplified' ? '' : 'disabled'}>
              <option value="1" ${activeCtClass === 1 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass1', {}, locale))}</option>
              <option value="2" ${activeCtClass === 2 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass2', {}, locale))}</option>
              <option value="3" ${activeCtClass === 3 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass3', {}, locale))}</option>
              <option value="4" ${activeCtClass === 4 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass4', {}, locale))}</option>
              <option value="5" ${activeCtClass === 5 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass5', {}, locale))}</option>
              <option value="6" ${activeCtClass === 6 ? 'selected' : ''}>${escapeHtml(tt('profile.simplifiedClass6', {}, locale))}</option>
            </select>
          </div>
          <div class="form-group">
            <label for="ct-sales-8">${escapeHtml(tt('consumption.taxableSales8', {}, locale))}</label>
            <input type="number" id="ct-sales-8" min="0" step="1" value="${Math.round(sales8)}" />
          </div>
          <div class="form-group">
            <label for="ct-sales-10">${escapeHtml(tt('consumption.taxableSales10', {}, locale))}</label>
            <input type="number" id="ct-sales-10" min="0" step="1" value="${Math.round(sales10)}" />
          </div>
          <div class="form-group" style="justify-content:center;">
            <label class="checkbox-label">
              <input type="checkbox" id="ct-sales-exclusive" ${extras.sales_tax_exclusive ? 'checked' : ''} />
              <span>${escapeHtml(tt('profile.accountingExclusive', {}, locale))}</span>
            </label>
          </div>
          <div class="form-group" style="justify-content:center;">
            <button type="button" class="btn btn-primary btn-sm" id="btn-save-ct-sales">${escapeHtml(tt('consumption.saveSales', {}, locale))}</button>
          </div>
        </div>
        ${warningsHtml}
      </div>

      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>Invoice (T+13) & ${escapeHtml(tt('consumption.transitionalCreditRate', {}, locale))}</h3>
            <p class="tax-form-section-desc">${escapeHtml(tt('consumption.transitionalBreakdown', {}, locale))}</p>
          </div>
        </div>
        <div class="tax-table-scroll">
          <table class="tax-statement-table">
            <tbody>
              <tr><td>${escapeHtml(tt('consumption.qualifiedPurchases', {}, locale))}</td><td class="is-num"><strong>${ct.compliance.invoiceCompliantCount}</strong></td></tr>
              <tr><td>${escapeHtml(tt('consumption.smallAmountExceptionLabel', {}, locale))} / 帳簿のみ保存特例</td><td class="is-num"><strong>${ct.compliance.bookOnlyExceptionCount}</strong></td></tr>
              <tr><td>${escapeHtml(tt('consumption.nonQualifiedPurchases', {}, locale))}</td><td class="is-num"><strong>${ct.compliance.transitionalCount}</strong> (${formatYen(ct.inputTax.totalTransitionalCreditTax, intlLocale)})</td></tr>
              <tr><td>${escapeHtml(loc('Itens não tributáveis / fora de escopo', '不課税・対象外', 'Non-taxable / out of scope', 'No gravables / fuera de alcance', locale))}</td><td class="is-num">${ct.compliance.nonTaxableCount}</td></tr>
              <tr><td>${escapeHtml(loc('Limite anual por fornecedor não registrado', '免税事業者等からの仕入上限（1事業者）', 'Annual cap per non-registered vendor', 'Tope anual por proveedor no registrado', locale))}</td><td class="is-num">${formatYen(ct.compliance.perVendorCapJpy, intlLocale)}</td></tr>
              <tr class="tax-row-total"><td>${escapeHtml(loc('Imposto não creditável', '控除対象外消費税額', 'Non-creditable input tax', 'Impuesto no acreditable', locale))}</td><td class="is-num">${formatYen(ct.inputTax.totalNonCreditableTax, intlLocale)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderTabAssets({ assetsSummary, result }, locale, intlLocale) {
    const cap = assetsSummary.smallAssetCap;
    const tax = assetsSummary.depreciableAssetTax;
    const capCls = cap.exceeded ? 'is-exceeded' : cap.usagePct >= 80 ? 'is-warning' : '';
    const editingAsset = editingAssetId ? fixedAssets.find(a => a.id === editingAssetId) : null;
    const formDefaults = {
      name: editingAsset?.name || '',
      acquisition_date: editingAsset?.acquisition_date || `${selectedYear}-04-01`,
      cost: editingAsset?.cost ?? '',
      useful_life_years: editingAsset?.useful_life_years ?? 4,
      business_ratio_pct: editingAsset?.business_ratio !== undefined ? Math.round(toFiniteNumber(editingAsset.business_ratio, 1) * 100) : 100,
    };

    const previewClass = classifyAsset(
      toFiniteNumber(formDefaults.cost, 0),
      formDefaults.acquisition_date,
      {
        isBlueReturn: result.regime === 'blue',
        employeeCount: toFiniteNumber(perfil.employee_count, 0),
        annualSmallAssetUsedJpy: cap.usedJpy,
        usefulLifeYears: toFiniteNumber(formDefaults.useful_life_years, 4),
      }
    );
    const previewBadge = getAssetMethodBadge(previewClass.method, locale);

    return `
      <div class="tax-summary-grid">
        <div class="tax-kpi-card">
          <span class="tax-kpi-label">${escapeHtml(tt('assets.totalYearDepreciation', {}, locale))}</span>
          <span class="tax-kpi-value">${formatYen(assetsSummary.totalDeductibleDepreciation, intlLocale)}</span>
          <span class="tax-kpi-sub">${escapeHtml(loc('Total bruto', '償却費総額', 'Gross total', 'Total bruto', locale))}: ${formatYen(assetsSummary.totalDepreciation, intlLocale)}</span>
        </div>
        <div class="tax-kpi-card ${cap.exceeded ? 'is-error' : ''}">
          <span class="tax-kpi-label">${escapeHtml(tt('assets.capMeterTitle', {}, locale))}</span>
          <span class="tax-kpi-value">${cap.usagePct}%</span>
          <span class="tax-kpi-sub">${escapeHtml(tt('assets.capMeterUsage', { used: cap.usedJpy.toLocaleString(intlLocale), pct: cap.usagePct }, locale))}</span>
        </div>
        <div class="tax-kpi-card ${tax.isExempt ? 'is-success' : 'is-warning'}">
          <span class="tax-kpi-label">${escapeHtml(tt('assets.assetTaxTitle', {}, locale))}</span>
          <span class="tax-kpi-value">${tax.isExempt ? '¥0' : formatYen(tax.estimatedTax, intlLocale)}</span>
          <span class="tax-kpi-sub">${escapeHtml(tt('assets.assetTaxTotalBase', {}, locale))}: ${formatYen(tax.taxableAssessedValue, intlLocale)}</span>
        </div>
      </div>

      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>${escapeHtml(tt('assets.capMeterTitle', {}, locale))}</h3>
            <p class="tax-form-section-desc">${escapeHtml(tt('assets.assetTaxThreshold', { threshold: tax.exemptThresholdJpy.toLocaleString(intlLocale) }, locale))}</p>
          </div>
          <span class="fiscal-badge ${tax.isExempt ? 'fiscal-badge-success' : 'fiscal-badge-warning'}">${escapeHtml(tax.isExempt ? tt('assets.exemptBadge', {}, locale) : tt('assets.taxableBadge', {}, locale))}</span>
        </div>
        <div class="tax-cap-meter">
          <div class="tax-cap-meter-fill ${capCls}" style="width:${cap.usagePct}%"></div>
        </div>
        ${cap.exceeded ? `<div class="fiscal-warning" style="margin-top:0.75rem;"><span>⚠️</span><span>${escapeHtml(tt('assets.capMeterExceeded', {}, locale))}</span></div>` : ''}
        <p style="margin:0.75rem 0 0; font-size:0.85rem; color:${tax.isExempt ? 'var(--color-text-secondary)' : 'var(--color-warning, #b45309)'};">
          ${escapeHtml(tax.isExempt ? tt('assets.assetTaxExemptNote', {}, locale) : tt('assets.assetTaxAlert', {}, locale))}
        </p>
      </div>

      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>${escapeHtml(editingAsset ? tt('assets.editAsset', {}, locale) : tt('assets.addAsset', {}, locale))}</h3>
          </div>
          <span class="fiscal-badge ${previewBadge.cls}" id="asset-preview-badge">${escapeHtml(previewBadge.text)}</span>
        </div>
        <form id="asset-form">
          <div class="form-grid">
            <div class="form-group">
              <label for="asset-name">${escapeHtml(tt('assets.nameLabel', {}, locale))}</label>
              <input type="text" id="asset-name" required value="${escapeHtml(formDefaults.name)}" placeholder="${escapeHtml(tt('assets.namePlaceholder', {}, locale))}" />
            </div>
            <div class="form-group">
              <label for="asset-date">${escapeHtml(tt('assets.acquisitionDateLabel', {}, locale))}</label>
              <input type="date" id="asset-date" required value="${escapeHtml(formDefaults.acquisition_date)}" />
            </div>
            <div class="form-group">
              <label for="asset-cost">${escapeHtml(tt('assets.costLabel', {}, locale))}</label>
              <input type="number" id="asset-cost" required min="1" step="1" value="${formDefaults.cost}" />
            </div>
            <div class="form-group">
              <label for="asset-life">${escapeHtml(tt('assets.usefulLifeLabel', {}, locale))}</label>
              <input type="number" id="asset-life" required min="1" max="50" step="1" value="${formDefaults.useful_life_years}" />
            </div>
            <div class="form-group">
              <label for="asset-ratio">${escapeHtml(tt('assets.businessRatioLabel', {}, locale))}</label>
              <input type="number" id="asset-ratio" required min="0" max="100" step="1" value="${formDefaults.business_ratio_pct}" />
            </div>
          </div>
          <div class="form-actions" style="margin-top:1rem; display:flex; gap:0.5rem;">
            <button type="submit" class="btn btn-primary">${escapeHtml(tt('assets.saveAsset', {}, locale))}</button>
            ${editingAsset ? `<button type="button" class="btn btn-outline" id="btn-cancel-asset">${escapeHtml(tt('assets.cancelEdit', {}, locale))}</button>` : ''}
          </div>
        </form>
      </div>

      <div class="tax-form-section">
        <h3>${escapeHtml(tt('assets.title', {}, locale))} (${fixedAssets.length})</h3>
        ${fixedAssets.length === 0 ? `<p style="color:var(--color-text-secondary);">${escapeHtml(tt('assets.emptyState', {}, locale))}</p>` : `
          <div class="tax-table-scroll">
            <table class="tax-statement-table">
              <thead>
                <tr>
                  <th>${escapeHtml(tt('assets.nameLabel', {}, locale))}</th>
                  <th>${escapeHtml(tt('assets.acquisitionDateLabel', {}, locale))}</th>
                  <th>${escapeHtml(tt('assets.classificationLabel', {}, locale))}</th>
                  <th class="is-num">${escapeHtml(tt('assets.costLabel', {}, locale))}</th>
                  <th class="is-num">${escapeHtml(tt('assets.annualDepreciation', {}, locale))}</th>
                  <th class="is-num">${escapeHtml(tt('assets.remainingValue', {}, locale))}</th>
                  <th>${escapeHtml(tt('assets.propertyTaxStatus', {}, locale))}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${fixedAssets.map((asset, i) => {
                  const row = assetsSummary.items[i] || {};
                  const badge = getAssetMethodBadge(asset.method || row.method, locale);
                  return `
                    <tr>
                      <td><strong>${escapeHtml(asset.name || '')}</strong></td>
                      <td>${escapeHtml(asset.acquisition_date || '')}</td>
                      <td><span class="fiscal-badge ${badge.cls}">${escapeHtml(badge.text)}</span></td>
                      <td class="is-num">${formatYen(asset.cost, intlLocale)}</td>
                      <td class="is-num"><strong>${formatYen(row.deductibleAmount, intlLocale)}</strong></td>
                      <td class="is-num">${formatYen(row.bookValueEnd, intlLocale)}</td>
                      <td><span class="fiscal-badge ${row.depreciableAssetTaxable ? 'fiscal-badge-warning' : 'fiscal-badge-success'}">${escapeHtml(row.depreciableAssetTaxable ? tt('assets.taxableBadge', {}, locale) : tt('assets.exemptBadge', {}, locale))}</span></td>
                      <td style="white-space:nowrap;">
                        <button type="button" class="btn btn-outline btn-sm btn-edit-asset" data-id="${escapeHtml(asset.id)}">✏️</button>
                        <button type="button" class="btn btn-outline btn-sm btn-del-asset" data-id="${escapeHtml(asset.id)}">🗑️</button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;
  }

  function renderTabChecklist(locale) {
    const checkedCount = CHECKLIST_KEYS.filter(k => checklist[k]).length;
    const pct = Math.round((checkedCount / CHECKLIST_KEYS.length) * 100);

    return `
      <div class="tax-form-section">
        <div class="tax-form-section-header">
          <div>
            <h3>${escapeHtml(tt('checklist.title', {}, locale))} (${selectedYear})</h3>
            <p class="tax-form-section-desc" id="chk-progress-text">${escapeHtml(tt('checklist.progress', { checked: checkedCount, total: CHECKLIST_KEYS.length, pct }, locale))}</p>
          </div>
          ${!dataSourceFlags.checklistDb ? `<span class="fiscal-badge fiscal-badge-info">${escapeHtml(loc('Armazenamento local', 'ローカル保存', 'Local storage', 'Almacenamiento local', locale))}</span>` : ''}
        </div>
        <div class="tax-cap-meter" style="margin-bottom: 1rem;">
          <div class="tax-cap-meter-fill" id="chk-progress-fill" style="width:${pct}%"></div>
        </div>
        <div class="fiscal-checklist">
          ${CHECKLIST_KEYS.map(key => `
            <label class="fiscal-checklist-item ${checklist[key] ? 'is-checked' : ''}">
              <input type="checkbox" class="checklist-check" data-key="${escapeHtml(key)}" ${checklist[key] ? 'checked' : ''} />
              <span>${escapeHtml(tt(`checklist.items.${key}`, {}, locale))}</span>
            </label>
          `).join('')}
        </div>
      </div>

      <div class="export-bar" style="margin-top: 1.25rem;">
        <button class="btn btn-primary btn-lg" id="btn-export-pdf">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></svg>
          ${escapeHtml(tt('checklist.exportPdf', {}, locale))}
        </button>
        <button class="btn btn-outline btn-lg" id="btn-export-csv">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><line x1="3" y1="9" x2="21" y2="9" /><line x1="3" y1="15" x2="21" y2="15" /><line x1="9" y1="3" x2="9" y2="21" /><line x1="15" y1="3" x2="15" y2="21" /></svg>
          ${escapeHtml(tt('checklist.exportCsv', {}, locale))}
        </button>
        <button class="btn btn-outline btn-lg" id="btn-copy-summary">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
          ${escapeHtml(tt('checklist.copySummary', {}, locale))}
        </button>
      </div>

      <div class="tax-disclaimer-banner" style="margin-top: 1.5rem;">
        <strong>⚠️ ${escapeHtml(tt('disclaimer.title', {}, locale))}</strong>
        <p style="margin:0.35rem 0 0;">${escapeHtml(tt('disclaimer.text', {}, locale))}</p>
      </div>
    `;
  }

  // --- Live DOM updates without losing input focus ---
  function updateLivePL() {
    const intlLocale = getIntlLocale(getLocale());
    const { result } = runCalculations();
    const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    set('kpi-pl-revenue', formatYen(result.revenue.totalRevenue, intlLocale));
    set('kpi-pl-expenses', formatYen(result.expenses.totalExpenses, intlLocale));
    set('kpi-pl-blue', formatYen(result.adjustments.blueDeductionApplied, intlLocale));
    set('kpi-pl-income', formatYen(result.businessIncome, intlLocale));
    set('kpi-pl-before-blue', formatYen(result.adjustments.incomeBeforeBlueDeduction, intlLocale));
    set('pl-cogs-summary', `${formatYen(result.cogs.total, intlLocale)} / ${formatYen(result.grossProfit, intlLocale)}`);
    set('pl-total-dedutivel', formatYen(result.expenses.totalExpenses, intlLocale));
    set('pl-family-applied', formatYen(result.adjustments.familyEmployeeDeduction, intlLocale));
  }

  function updateLiveReturn() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const { result } = runCalculations();
    const it = result.incomeTax;
    const rt = result.residentTax;
    const bt = result.businessTax;
    const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    set('kpi-ret-taxable-it', formatYen(it.taxableIncome, intlLocale));
    set('kpi-ret-total-it', formatYen(it.totalTax, intlLocale));
    set('kpi-ret-payable', formatYen(it.declaredTaxPayable, intlLocale));
    set('kpi-ret-rt', formatYen(rt.totalTax, intlLocale));
    set('kpi-ret-bt', formatYen(bt.totalTax, intlLocale));
    const badge = document.getElementById('kpi-ret-payable-badge');
    if (badge) {
      badge.textContent = it.isRefund ? tt('taxes.refundBadge', {}, locale) : tt('taxes.payableBadge', {}, locale);
      badge.className = `fiscal-badge ${it.isRefund ? 'fiscal-badge-success' : 'fiscal-badge-warning'}`;
      badge.closest('.tax-kpi-card')?.classList.toggle('is-success', it.isRefund);
    }
    set('ret-total-ded-it', formatYen(result.deductions.totalIT, intlLocale));
    set('ret-total-ded-rt', formatYen(result.deductions.totalRT, intlLocale));
    set('br-it-taxable', formatYen(it.taxableIncome, intlLocale));
    set('br-it-base', formatYen(it.baseTaxAfterCredits, intlLocale));
    set('br-it-recon', formatYen(it.reconstructionSurtax, intlLocale));
    set('br-it-defense', formatYen(it.defenseSurtax, intlLocale));
    set('br-it-withheld', `−${formatYen(it.withholdingPaid, intlLocale)}`);
    set('br-it-payable', formatYen(it.declaredTaxPayable, intlLocale));
    set('br-rt-levy', `${formatYen(rt.incomeLevy, intlLocale)} (${formatYen(rt.prefecturalLevy, intlLocale)} / ${formatYen(rt.municipalLevy, intlLocale)})`);
    set('br-rt-adj', `−${formatYen(rt.adjustmentCredit, intlLocale)}`);
    set('br-rt-flat', `${formatYen(rt.perCapitaLevy, intlLocale)} + ${formatYen(rt.forestEnvTax, intlLocale)}`);
    set('br-rt-total', formatYen(rt.totalTax, intlLocale));
    set('br-bt-base', formatYen(bt.baseBeforeDeduction, intlLocale));
    set('br-bt-ded', `−${formatYen(bt.proprietorDeduction, intlLocale)}`);
    set('br-bt-total', formatYen(bt.totalTax, intlLocale));

    const dedLabelMap = {
      basic: tt('deductions.basic', {}, locale),
      social_insurance: tt('deductions.socialInsurance', {}, locale),
      mutual_aid: tt('deductions.smallEnterpriseMutualAid', {}, locale),
      life_insurance: tt('deductions.lifeInsurance', {}, locale),
      earthquake_insurance: tt('deductions.earthquakeInsurance', {}, locale),
      medical: deductionsState.use_self_medication ? tt('deductions.selfMedication', {}, locale) : tt('deductions.medical', {}, locale),
      donation: tt('deductions.donation', {}, locale),
      casualty: tt('deductions.casualtyLoss', {}, locale),
      spouse: tt('deductions.spouse', {}, locale),
      dependents: tt('deductions.dependent', {}, locale),
      specific_relative: tt('deductions.specificRelative', {}, locale),
      disability: tt('deductions.disability', {}, locale),
      single_parent: tt('deductions.singleParent', {}, locale),
      widow: tt('deductions.widow', {}, locale),
      working_student: tt('deductions.workingStudent', {}, locale),
    };
    const tbody = document.getElementById('ret-ded-table-body');
    if (tbody) {
      tbody.innerHTML = result.deductions.items.map(row => `
        <tr>
          <td>${escapeHtml(dedLabelMap[row.key] || row.jp)}</td>
          <td class="is-num">${formatYen(row.it, intlLocale)}</td>
          <td class="is-num">${formatYen(row.rt, intlLocale)}</td>
        </tr>
      `).join('');
    }
  }

  // --- Main Render ---
  async function renderViewOnly() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const calc = runCalculations();
    const { result } = calc;
    const regimeVal = getRegimeForYear(perfil, selectedYear);
    const regimeLabel = result.regime === 'blue'
      ? `${ot('declaracao.regimeBlue', {}, locale)} (${result.blueTier})`
      : ot('declaracao.regimeWhite', {}, locale);
    const regimeClass = result.regime === 'blue' ? 'regime-blue' : 'regime-white';

    const yearOpts = [];
    for (let y = currentYear - 3; y <= currentYear + 2; y++) {
      yearOpts.push(`<option value="${y}" ${y === selectedYear ? 'selected' : ''}>${y}</option>`);
    }

    let tabHtml = '';
    if (activeTab === 'pl') tabHtml = renderTabPL(calc, locale, intlLocale);
    else if (activeTab === 'return') tabHtml = renderTabReturn(calc, locale, intlLocale);
    else if (activeTab === 'consumption') tabHtml = renderTabConsumption(calc, locale, intlLocale);
    else if (activeTab === 'assets') tabHtml = renderTabAssets(calc, locale, intlLocale);
    else tabHtml = renderTabChecklist(locale);

    const tabs = ['pl', 'return', 'consumption', 'assets', 'checklist'];

    app.innerHTML = `
      ${renderSidebar('declaracao')}
      <div class="app-content-wrapper">
        <main class="main-content">
          <div class="page-container page-wide">
            <div class="page-header-row">
              <div class="page-header">
                <h1>${ot('declaracao.title', {}, locale)}</h1>
                <p>${escapeHtml(loc('税理士事務所スタイル 確定申告 — FY2025/2026/2027', '税理士事務所スタイル 確定申告 — 令和7・8・9年分', 'Accounting Office Tax Return Hub — FY2025/2026/2027', 'Centro Fiscal Estilo Despacho Contable — FY2025/2026/2027', locale))}</p>
              </div>
              <div class="page-header-actions">
                ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
                <div class="selector-group">
                  <label for="sel-year-decl">${escapeHtml(tt('checklist.yearSwitchLabel', {}, locale))}</label>
                  <select id="sel-year-decl">${yearOpts.join('')}</select>
                </div>
                <span class="regime-badge ${regimeClass}">${escapeHtml(regimeLabel)}</span>
              </div>
            </div>

            <div class="tax-tabs" role="tablist">
              ${tabs.map(tk => `
                <button type="button" role="tab" aria-selected="${activeTab === tk}" class="tax-tab ${activeTab === tk ? 'tax-tab-active' : ''}" data-tab="${tk}">
                  ${escapeHtml(tt(`tabs.${tk}`, {}, locale))}
                </button>
              `).join('')}
            </div>

            <div class="tax-tab-panel">${tabHtml}</div>

            ${activeTab !== 'checklist' ? `
              <div class="tax-disclaimer-banner" style="margin-top: 1.5rem;">
                <strong>⚠️ ${escapeHtml(tt('disclaimer.title', {}, locale))}</strong> — ${escapeHtml(tt('disclaimer.estimateOnly', {}, locale))}
              </div>
            ` : ''}
          </div>
        </main>
      </div>
    `;

    void regimeVal;
    bindEvents(locale);
  }

  function bindEvents(locale) {
    bindSidebarEvents(() => renderPage());

    // Year switcher: STRICTLY clears categoryOverrides!
    document.getElementById('sel-year-decl')?.addEventListener('change', async (e) => {
      selectedYear = parseInt(e.target.value, 10) || currentYear;
      categoryOverrides = {};
      editingAssetId = null;
      ctPreviewRegime = null;
      ctPreviewClass = null;
      await renderPage();
    });

    // Tab switching
    document.querySelectorAll('.tax-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab || 'pl';
        renderViewOnly();
      });
    });

    // --- Tab 1: P&L events ---
    if (activeTab === 'pl') {
      const bindNum = (id, key) => {
        document.getElementById(id)?.addEventListener('input', (e) => {
          deductionsState[key] = Math.max(0, toFiniteNumber(e.target.value, 0));
          updateLivePL();
        });
      };
      bindNum('pl-misc-income', 'misc_income');
      bindNum('pl-household-cons', 'household_consumption');
      bindNum('pl-cogs-opening', 'cogs_opening');
      bindNum('pl-cogs-purchases', 'cogs_purchases');
      bindNum('pl-cogs-closing', 'cogs_closing');
      bindNum('pl-bad-debt', 'bad_debt_reserve');
      bindNum('pl-carryforward', 'carryforward_loss');
      document.getElementById('pl-months-operated')?.addEventListener('input', (e) => {
        const v = Math.round(toFiniteNumber(e.target.value, 12));
        extras.months_operated = Math.min(12, Math.max(1, v));
        updateLivePL();
      });

      document.querySelectorAll('.decl-cat-input').forEach(input => {
        input.addEventListener('input', () => {
          const code = input.dataset.code;
          if (input.value === '') {
            delete categoryOverrides[code];
          } else {
            categoryOverrides[code] = Math.max(0, toFiniteNumber(input.value, 0));
          }
          updateLivePL();
        });
      });

      document.getElementById('btn-add-fam')?.addEventListener('click', () => {
        extras.family_employees = [...extras.family_employees, { name: '', isSpouse: true, relation: 'spouse', salary: 0 }];
        renderViewOnly();
      });
      document.querySelectorAll('.btn-remove-fam').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.dataset.idx, 10);
          extras.family_employees = extras.family_employees.filter((_, i) => i !== idx);
          renderViewOnly();
        });
      });
      document.querySelectorAll('.fam-name').forEach(el => {
        el.addEventListener('input', () => {
          const idx = parseInt(el.dataset.idx, 10);
          if (extras.family_employees[idx]) extras.family_employees[idx].name = el.value;
        });
      });
      document.querySelectorAll('.fam-relation').forEach(el => {
        el.addEventListener('change', () => {
          const idx = parseInt(el.dataset.idx, 10);
          if (extras.family_employees[idx]) {
            extras.family_employees[idx].relation = el.value;
            extras.family_employees[idx].isSpouse = el.value === 'spouse';
            updateLivePL();
          }
        });
      });
      document.querySelectorAll('.fam-salary').forEach(el => {
        el.addEventListener('input', () => {
          const idx = parseInt(el.dataset.idx, 10);
          if (extras.family_employees[idx]) {
            extras.family_employees[idx].salary = Math.max(0, toFiniteNumber(el.value, 0));
            updateLivePL();
          }
        });
      });

      document.getElementById('btn-save-pl')?.addEventListener('click', async () => {
        await saveDeductionsAndAdjustments(locale);
      });
      document.getElementById('btn-reset-pl')?.addEventListener('click', () => {
        categoryOverrides = {};
        deductionsState.misc_income = 0;
        deductionsState.household_consumption = 0;
        deductionsState.cogs_opening = 0;
        deductionsState.cogs_purchases = 0;
        deductionsState.cogs_closing = 0;
        deductionsState.bad_debt_reserve = 0;
        deductionsState.carryforward_loss = 0;
        extras.family_employees = [];
        renderViewOnly();
      });
    }

    // --- Tab 2: Return & Deductions events ---
    if (activeTab === 'return') {
      document.querySelectorAll('.ded-field').forEach(el => {
        el.addEventListener('input', () => {
          deductionsState[el.dataset.key] = Math.max(0, toFiniteNumber(el.value, 0));
          updateLiveReturn();
        });
      });
      document.querySelectorAll('.ded-check').forEach(el => {
        el.addEventListener('change', () => {
          deductionsState[el.dataset.key] = el.checked;
          const warnEl = document.getElementById('warn-spouse-family-mutex');
          if (warnEl) {
            warnEl.style.display = deductionsState.has_spouse && deductionsState.spouse_is_family_employee ? 'flex' : 'none';
          }
          const fatherEl = document.getElementById('ded-single-parent-father');
          const fatherWrap = document.getElementById('wrap-single-parent-father');
          if (fatherEl && fatherWrap) {
            fatherEl.disabled = !deductionsState.is_single_parent;
            fatherWrap.style.opacity = deductionsState.is_single_parent ? '1' : '0.55';
            if (!deductionsState.is_single_parent) {
              fatherEl.checked = false;
              deductionsState.single_parent_is_father = false;
            }
          }
          updateLiveReturn();
        });
      });
      document.getElementById('ded-spec-rel')?.addEventListener('input', (e) => {
        const vals = String(e.target.value || '')
          .split(',')
          .map(s => Number(s.trim()))
          .filter(n => Number.isFinite(n) && n > 0);
        deductionsState.specific_relatives = vals;
        updateLiveReturn();
      });
      const doSave = () => saveDeductionsAndAdjustments(locale);
      document.getElementById('btn-save-deductions')?.addEventListener('click', doSave);
      document.getElementById('btn-save-deductions-top')?.addEventListener('click', doSave);
      document.getElementById('btn-reset-deductions')?.addEventListener('click', () => {
        const keepCogs = {
          cogs_opening: deductionsState.cogs_opening,
          cogs_purchases: deductionsState.cogs_purchases,
          cogs_closing: deductionsState.cogs_closing,
          misc_income: deductionsState.misc_income,
          household_consumption: deductionsState.household_consumption,
          bad_debt_reserve: deductionsState.bad_debt_reserve,
          carryforward_loss: deductionsState.carryforward_loss,
        };
        deductionsState = { ...defaultDeductionsRecord(), ...keepCogs };
        renderViewOnly();
      });
    }

    // --- Tab 3: Consumption Tax events ---
    if (activeTab === 'consumption') {
      document.getElementById('ct-preview-regime')?.addEventListener('change', (e) => {
        ctPreviewRegime = e.target.value;
        renderViewOnly();
      });
      document.getElementById('ct-preview-class')?.addEventListener('change', (e) => {
        ctPreviewClass = parseInt(e.target.value, 10) || 5;
        renderViewOnly();
      });
      document.getElementById('btn-save-ct-sales')?.addEventListener('click', () => {
        extras.taxable_sales_8 = Math.max(0, toFiniteNumber(document.getElementById('ct-sales-8')?.value, 0));
        extras.taxable_sales_10 = Math.max(0, toFiniteNumber(document.getElementById('ct-sales-10')?.value, 0));
        extras.sales_tax_exclusive = Boolean(document.getElementById('ct-sales-exclusive')?.checked);
        extras.sales_customized = true;
        writeJsonStorage(extrasKey(), extras);
        showToast(tt('checklist.savedToast', {}, locale));
        renderViewOnly();
      });
    }

    // --- Tab 4: Fixed Assets events ---
    if (activeTab === 'assets') {
      const updateAssetPreview = () => {
        const cost = toFiniteNumber(document.getElementById('asset-cost')?.value, 0);
        const date = document.getElementById('asset-date')?.value || `${selectedYear}-04-01`;
        const life = toFiniteNumber(document.getElementById('asset-life')?.value, 4);
        const calc = runCalculations();
        const cls = classifyAsset(cost, date, {
          isBlueReturn: calc.result.regime === 'blue',
          employeeCount: toFiniteNumber(perfil.employee_count, 0),
          annualSmallAssetUsedJpy: calc.assetsSummary.smallAssetCap.usedJpy,
          usefulLifeYears: life,
        });
        const badge = getAssetMethodBadge(cls.method, locale);
        const el = document.getElementById('asset-preview-badge');
        if (el) {
          el.textContent = badge.text;
          el.className = `fiscal-badge ${badge.cls}`;
        }
      };
      ['asset-cost', 'asset-date', 'asset-life'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', updateAssetPreview);
      });

      document.getElementById('btn-cancel-asset')?.addEventListener('click', () => {
        editingAssetId = null;
        renderViewOnly();
      });

      document.getElementById('asset-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('asset-name')?.value.trim();
        const acqDate = document.getElementById('asset-date')?.value || `${selectedYear}-04-01`;
        const cost = Math.max(0, toFiniteNumber(document.getElementById('asset-cost')?.value, 0));
        const life = Math.max(1, Math.floor(toFiniteNumber(document.getElementById('asset-life')?.value, 4)));
        const ratioPct = Math.max(0, Math.min(100, toFiniteNumber(document.getElementById('asset-ratio')?.value, 100)));
        if (!name || cost <= 0) return;

        const calc = runCalculations();
        const prevAsset = editingAssetId ? fixedAssets.find(a => a.id === editingAssetId) : null;
        const prevIsSmallThisYear = prevAsset &&
          (prevAsset.method === 'sme_instant' || prevAsset.method === 'small_asset') &&
          String(prevAsset.acquisition_date || '').slice(0, 4) === String(selectedYear);
        const usedExcludingSelf = prevIsSmallThisYear
          ? calc.assetsSummary.smallAssetCap.usedJpy - toFiniteNumber(prevAsset.cost, 0)
          : calc.assetsSummary.smallAssetCap.usedJpy;
        const cls = classifyAsset(cost, acqDate, {
          isBlueReturn: calc.result.regime === 'blue',
          employeeCount: toFiniteNumber(perfil.employee_count, 0),
          annualSmallAssetUsedJpy: Math.max(0, usedExcludingSelf),
          usefulLifeYears: life,
        });

        const payload = {
          name,
          category_code: '11',
          acquisition_date: acqDate,
          cost,
          useful_life_years: life,
          method: cls.method,
          business_ratio: Math.round((ratioPct / 100) * 10000) / 10000,
          depreciable_asset_taxable: Boolean(cls.depreciableAssetTaxable),
        };
        const ok = await saveAsset(payload, locale);
        if (ok) {
          editingAssetId = null;
          renderViewOnly();
        }
      });

      document.querySelectorAll('.btn-edit-asset').forEach(btn => {
        btn.addEventListener('click', () => {
          editingAssetId = btn.dataset.id;
          renderViewOnly();
        });
      });
      document.querySelectorAll('.btn-del-asset').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!confirm(tt('assets.confirmDelete', {}, locale))) return;
          const ok = await deleteAsset(btn.dataset.id, locale);
          if (ok) {
            if (editingAssetId === btn.dataset.id) editingAssetId = null;
            renderViewOnly();
          }
        });
      });
    }

    // --- Tab 5: Checklist & Export events ---
    if (activeTab === 'checklist') {
      document.querySelectorAll('.checklist-check').forEach(cb => {
        cb.addEventListener('change', async () => {
          checklist[cb.dataset.key] = cb.checked;
          cb.closest('.fiscal-checklist-item')?.classList.toggle('is-checked', cb.checked);
          const count = CHECKLIST_KEYS.filter(k => checklist[k]).length;
          const pct = Math.round((count / CHECKLIST_KEYS.length) * 100);
          const fill = document.getElementById('chk-progress-fill');
          const label = document.getElementById('chk-progress-text');
          if (fill) fill.style.width = `${pct}%`;
          if (label) label.textContent = tt('checklist.progress', { checked: count, total: CHECKLIST_KEYS.length, pct }, locale);
          await saveChecklist(locale);
        });
      });

      document.getElementById('btn-export-pdf')?.addEventListener('click', exportPDF);
      document.getElementById('btn-export-csv')?.addEventListener('click', exportCSV);
      document.getElementById('btn-copy-summary')?.addEventListener('click', copySummary);
    }
  }

  async function renderPage() {
    await loadAll();
    await renderViewOnly();
  }

  await renderPage();
}
