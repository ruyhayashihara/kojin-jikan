import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { bindDialogAccessibility } from '../auth-utils.js';
import { getLocale, getIntlLocale, renderLangSwitcher } from '../i18n.js';
import { ot } from '../locales/ops-i18n.js';
import { lt } from '../locales/ledger-i18n.js';
import {
  DEFAULT_ACCOUNT_CODES,
  SYSTEM_ACCOUNTS,
  getAccountByCode,
  getAccountsByGroup,
  mergeWithCustomAccounts,
} from '../ledger/chart-of-accounts.js';
import {
  SIMPLE_TX_KINDS,
  attemptDeleteEntry,
  createJournalEntry,
  createSimpleTransaction,
  reverseAndCorrectEntry,
  validateBalancedLines,
} from '../ledger/journal-engine.js';
import {
  buildGeneralLedger,
  buildTrialBalance,
  filterJournalEntries,
} from '../ledger/ledger-reports.js';
import { buildSyncedJournalEntries } from '../ledger/ledger-sync.js';
import { buildDownloadableCsvBlob, exportYayoiJournalCsv } from '../ledger/yayoi-export.js';
import { toFiniteNumber } from '../tax/rules-jp.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeUuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function isMissingLedgerSchemaError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || '');
  return (
    code === '42P01' ||
    code === '42703' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    /does not exist|schema cache|could not find the table|relation/i.test(msg)
  );
}

function showToast(message, type = 'success', durationMs = 3800) {
  const toast = document.createElement('div');
  const cls = type === 'error' ? 'toast-error' : (type === 'warning' ? 'toast-warning' : 'toast-success');
  toast.className = `toast ${cls}`;
  if (type === 'error') {
    toast.style.cssText = 'background:var(--color-error-bg, #fee2e2);color:var(--color-error, #b91c1c);border:1px solid var(--color-error-border, #fecaca);';
  } else if (type === 'warning') {
    toast.style.cssText = 'background:var(--color-warning-bg, #fef3c7);color:var(--color-warning, #92400e);border:1px solid var(--color-warning-border, #fde68a);';
  }
  toast.textContent = String(message || '');
  document.body.appendChild(toast);
  setTimeout(() => toast.classList.add('toast-show'), 10);
  setTimeout(() => {
    toast.classList.remove('toast-show');
    setTimeout(() => toast.remove(), 300);
  }, durationMs);
}

function formatYen(amount, intlLocale) {
  const n = Math.round(toFiniteNumber(amount, 0));
  const abs = Math.abs(n).toLocaleString(intlLocale);
  return n < 0 ? `−¥${abs}` : `¥${abs}`;
}

function todayIso(selectedYear) {
  const now = new Date();
  const y = now.getFullYear();
  if (y === Number(selectedYear)) {
    return `${y}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  return `${selectedYear}-01-01`;
}

function getAccountLabel(acctOrCode, accounts, locale) {
  const acct = typeof acctOrCode === 'object' && acctOrCode
    ? acctOrCode
    : getAccountByCode(acctOrCode, accounts);
  const code = acct?.code || String(acctOrCode || '');
  if (!code) return '—';
  if (acct?.ntaLine) {
    const desc = ot(`ntaCategories.${acct.ntaLine}.descricao`, {}, locale);
    const nome = ot(`ntaCategories.${acct.ntaLine}.nome`, {}, locale);
    if (locale === 'jp') return `${code} ${nome || acct.nameJp}`;
    return `${code} ${desc || acct.nameJp} (${nome || acct.nameJp})`;
  }
  const translated = lt(`accounts.${code}`, {}, locale);
  if (translated && translated !== `accounts.${code}`) {
    return `${code} ${translated}`;
  }
  return `${code} ${acct?.nameJp || code}`;
}

function getAccountShortName(code, accounts, locale) {
  const acct = getAccountByCode(code, accounts);
  if (!acct) return String(code || '—');
  if (acct.ntaLine) {
    const nome = ot(`ntaCategories.${acct.ntaLine}.nome`, {}, locale);
    if (locale === 'jp') return nome || acct.nameJp;
    const desc = ot(`ntaCategories.${acct.ntaLine}.descricao`, {}, locale);
    return desc || nome || acct.nameJp;
  }
  const translated = lt(`accounts.${code}`, {}, locale);
  return translated && translated !== `accounts.${code}` ? translated : acct.nameJp;
}

function buildGroupedAccountOptions(accounts, selectedCode, locale, filterFn = null) {
  const grouped = getAccountsByGroup(accounts.filter((a) => !a.isSystem));
  const order = ['asset', 'liability', 'equity', 'revenue', 'expense'];
  return order.map((group) => {
    const items = (grouped[group] || []).filter((a) => (filterFn ? filterFn(a) : true));
    if (items.length === 0) return '';
    const opts = items.map((a) => {
      const sel = String(a.code) === String(selectedCode) ? 'selected' : '';
      return `<option value="${escapeHtml(a.code)}" ${sel}>${escapeHtml(getAccountLabel(a, accounts, locale))}</option>`;
    }).join('');
    return `<optgroup label="${escapeHtml(lt(`accounts.groups.${group}`, {}, locale))}">${opts}</optgroup>`;
  }).join('');
}

function loc(pt, jp, en, es, locale = getLocale()) {
  if (locale === 'jp') return jp;
  if (locale === 'en') return en;
  if (locale === 'es') return es;
  return pt;
}

/**
 * Normalizes engine-generated IDs (e.g., `je_...`, `jl_...`, `jal_...`)
 * to valid PostgreSQL UUIDs while keeping FK references consistent.
 */
function createUuidRemapper() {
  const map = new Map();
  return (id) => {
    if (!id) return null;
    const key = String(id);
    if (UUID_RE.test(key)) return key;
    if (!map.has(key)) map.set(key, makeUuid());
    return map.get(key);
  };
}

function toDbEntryRow(entry, remapId, userId) {
  return {
    id: remapId(entry.id),
    usuario_id: userId,
    ano_fiscal: Number(entry.ano_fiscal),
    entry_no: Number(entry.entry_no),
    tx_date: entry.tx_date,
    description: entry.description || '',
    vendor_name: entry.vendor_name || null,
    invoice_number: entry.invoice_number || null,
    doc_type: entry.doc_type || 'manual',
    source_table: entry.source_table || null,
    source_id: entry.source_id || null,
    status: entry.status || 'posted',
    reverses_entry_id: entry.reverses_entry_id ? remapId(entry.reverses_entry_id) : null,
    version: Number(entry.version) || 1,
    integrity_hash: entry.integrity_hash || null,
  };
}

function toDbLineRow(line, remapId) {
  return {
    id: remapId(line.id),
    entry_id: remapId(line.entry_id),
    line_no: Number(line.line_no),
    account_code: String(line.account_code),
    side: line.side,
    amount: Math.round(toFiniteNumber(line.amount, 0)),
    tax_class: line.tax_class || 'out_of_scope',
    tax_rate: toFiniteNumber(line.tax_rate, 0),
    tax_amount: Math.round(toFiniteNumber(line.tax_amount, 0)),
    credit_rate: line.credit_rate !== null && line.credit_rate !== undefined ? toFiniteNumber(line.credit_rate, 0) : null,
    apportionment_ratio: line.apportionment_ratio !== null && line.apportionment_ratio !== undefined ? toFiniteNumber(line.apportionment_ratio, 1) : null,
    memo: line.memo || null,
  };
}

function toDbAuditRow(rec, remapId, userId) {
  const before = rec.before_snapshot
    ? { ...rec.before_snapshot, id: rec.before_snapshot.id ? remapId(rec.before_snapshot.id) : null }
    : null;
  const after = rec.after_snapshot
    ? { ...rec.after_snapshot, id: rec.after_snapshot.id ? remapId(rec.after_snapshot.id) : null }
    : null;
  return {
    id: remapId(rec.id),
    usuario_id: userId,
    entry_id: rec.entry_id ? remapId(rec.entry_id) : null,
    action: rec.action,
    reason: rec.reason || '',
    before_snapshot: before,
    after_snapshot: after,
    actor_id: userId,
  };
}

function normalizeResumoForSync(r) {
  const hours = Math.max(0, toFiniteNumber(r.total_horas, 0));
  const rate = Math.max(0, toFiniteNumber(r.valor_hora, 0));
  const basePay = Math.round(hours * rate);
  const explicitExtra = toFiniteNumber(r.total_adicional_extra, 0);
  const explicitNight = toFiniteNumber(r.total_adicional_noturno, 0);
  const subtotalBruto = Math.round(toFiniteNumber(r.subtotal_bruto, 0));

  if (subtotalBruto > 0 && explicitExtra === 0 && explicitNight === 0 && basePay < subtotalBruto) {
    return {
      ...r,
      total_adicional_extra: subtotalBruto - basePay,
      total_adicional_noturno: 0,
    };
  }
  return r;
}

function normalizeDespesaForSync(d) {
  return {
    ...d,
    data_despesa: d.data_despesa || d.data_recibo || d.data || d.tx_date || null,
    vendor_name: d.vendor_name || d.estabelecimento || '',
    invoice_number: d.invoice_number || d.numero_invoice || '',
  };
}

function ensureScopedStyles() {
  if (document.getElementById('v3-ledger-styles')) return;
  const style = document.createElement('style');
  style.id = 'v3-ledger-styles';
  style.textContent = `
    .ledger-status-banner {
      display: flex;
      align-items: flex-start;
      gap: 0.65rem;
      padding: 0.85rem 1rem;
      border-radius: var(--radius-md);
      margin-bottom: var(--space-4);
      font-size: var(--font-size-sm);
      line-height: 1.5;
      border: 1px solid var(--color-border);
      background: var(--color-surface);
    }
    .ledger-status-banner.is-warn {
      background: var(--color-warning-bg, #fef3c7);
      border-color: var(--color-warning-border, #fcd34d);
      color: var(--color-warning, #92400e);
    }
    .ledger-status-banner.is-danger {
      background: var(--color-error-bg, #fee2e2);
      border-color: var(--color-error-border, #fca5a5);
      color: var(--color-error, #991b1b);
    }
    .ledger-status-banner.is-info {
      background: var(--color-primary-50, #eff6ff);
      border-color: var(--color-border-subtle);
      color: var(--color-primary-text, var(--color-text));
    }
    :is([data-theme='dark'], .dark) .ledger-status-banner.is-warn {
      background: rgba(245, 158, 11, 0.14);
      border-color: rgba(245, 158, 11, 0.35);
      color: #fde68a;
    }
    :is([data-theme='dark'], .dark) .ledger-status-banner.is-danger {
      background: rgba(239, 68, 68, 0.14);
      border-color: rgba(239, 68, 68, 0.35);
      color: #fca5a5;
    }
    .ledger-kind-pills {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 0.5rem;
      margin-bottom: var(--space-4);
    }
    .ledger-kind-pill {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 0.15rem;
      padding: 0.7rem 0.9rem;
      border-radius: var(--radius-md);
      border: 1px solid var(--color-border);
      background: var(--color-surface);
      color: var(--color-text-secondary);
      cursor: pointer;
      font-family: var(--font-family);
      font-size: var(--font-size-sm);
      font-weight: 500;
      text-align: left;
      transition: all var(--transition-fast);
    }
    .ledger-kind-pill:hover {
      border-color: var(--color-primary);
      color: var(--color-text);
    }
    .ledger-kind-pill.is-active {
      background: var(--color-primary-50, #eff6ff);
      border-color: var(--color-primary);
      color: var(--color-primary-text, var(--color-primary));
      font-weight: 600;
      box-shadow: var(--shadow-sm);
    }
    .ledger-preview-strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
      padding: 0.65rem 0.9rem;
      border-radius: var(--radius-md);
      background: var(--color-surface-subtle, rgba(148, 163, 184, 0.08));
      border: 1px dashed var(--color-border);
      font-size: 0.82rem;
      color: var(--color-text-secondary);
      margin-top: var(--space-3);
    }
    .ledger-lines-table {
      width: 100%;
      border-collapse: collapse;
      font-size: var(--font-size-sm);
    }
    .ledger-lines-table th,
    .ledger-lines-table td {
      padding: 0.5rem;
      border-bottom: 1px solid var(--color-border-subtle);
      vertical-align: middle;
    }
    .ledger-lines-table th {
      text-align: left;
      font-size: 0.78rem;
      color: var(--color-text-secondary);
      font-weight: 600;
      white-space: nowrap;
    }
    .ledger-lines-table input,
    .ledger-lines-table select {
      width: 100%;
      min-width: 110px;
      padding: 0.45rem 0.55rem;
      border-radius: var(--radius-sm, 8px);
      border: 1px solid var(--color-border);
      background: var(--color-surface-solid);
      color: var(--color-text);
      font-family: var(--font-family);
      font-size: 0.85rem;
    }
    .ledger-balance-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.85rem 1rem;
      margin-top: var(--space-3);
      border-radius: var(--radius-md);
      background: var(--color-surface-subtle, rgba(148, 163, 184, 0.08));
      border: 1px solid var(--color-border-subtle);
    }
    .ledger-balance-nums {
      display: flex;
      flex-wrap: wrap;
      gap: 1.25rem;
      font-size: var(--font-size-sm);
      font-variant-numeric: tabular-nums;
    }
    .ledger-summary-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 0.75rem;
      margin-bottom: var(--space-4);
    }
    .ledger-kpi-box {
      padding: 0.85rem 1rem;
      border-radius: var(--radius-md);
      background: var(--color-surface);
      border: 1px solid var(--color-border-subtle);
    }
    .ledger-kpi-label {
      font-size: 0.75rem;
      color: var(--color-text-secondary);
      margin-bottom: 0.25rem;
    }
    .ledger-kpi-val {
      font-size: 1.15rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      color: var(--color-text);
    }
    .ledger-entry-lines {
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 0.8rem;
    }
    .ledger-line-chip {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      flex-wrap: wrap;
    }
    .ledger-side-tag {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 0.68rem;
      font-weight: 600;
      white-space: nowrap;
    }
    .ledger-side-tag.is-debit {
      background: rgba(14, 165, 233, 0.14);
      color: #0369a1;
    }
    .ledger-side-tag.is-credit {
      background: rgba(16, 185, 129, 0.14);
      color: #047857;
    }
    :is([data-theme='dark'], .dark) .ledger-side-tag.is-debit {
      color: #7dd3fc;
    }
    :is([data-theme='dark'], .dark) .ledger-side-tag.is-credit {
      color: #6ee7b7;
    }
    .ledger-row-reversed {
      opacity: 0.62;
    }
    .ledger-row-reversed td:first-child,
    .ledger-row-reversed .ledger-desc-text {
      text-decoration: line-through;
    }
    .ledger-audit-item {
      padding: 0.75rem 0.9rem;
      border-radius: var(--radius-md);
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface-subtle, rgba(148, 163, 184, 0.06));
      margin-bottom: 0.65rem;
    }
    .ledger-audit-meta {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 0.4rem;
      font-size: 0.78rem;
      color: var(--color-text-secondary);
      margin-bottom: 0.35rem;
    }
    .ledger-audit-pre {
      margin: 0.35rem 0 0;
      padding: 0.5rem 0.65rem;
      border-radius: 6px;
      background: var(--color-surface-solid);
      border: 1px solid var(--color-border-subtle);
      font-size: 0.73rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 180px;
      overflow-y: auto;
    }
    .ledger-num {
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .ledger-actions-cell {
      white-space: nowrap;
    }
    .ledger-form-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 0.5rem;
      margin-top: var(--space-4);
    }
  `;
  document.head.appendChild(style);
}

export async function renderLivroDiario(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    navigate('/login');
    return;
  }

  ensureScopedStyles();

  const currentYear = new Date().getFullYear();
  let selectedYear = currentYear;
  let activeTab = 'simple'; // simple | compound | journal | generalLedger | trialBalance
  let migrationMissing = false;
  let loadErrorMsg = '';
  let isSyncing = false;
  let isSubmitting = false;

  // Loaded data
  let perfil = {};
  let fiscalSettings = null;
  let customAccounts = [];
  let allAccounts = [...SYSTEM_ACCOUNTS];
  let apportionmentRules = [];
  let openingBalances = [];
  let entries = []; // each entry has `.lines = [...]`
  let auditLog = [];

  // Simple entry state
  let simpleState = {
    kind: 'expense',
    date: todayIso(selectedYear),
    amount: '',
    categoryCode: '610',
    paymentAccountCode: '102',
    apportionmentPct: '100',
    description: '',
    vendorName: '',
    invoiceNumber: '',
    taxClass: 'taxable',
    taxRate: '0.10',
  };

  // Compound entry state
  let compoundMeta = {
    date: todayIso(selectedYear),
    description: '',
    vendorName: '',
    invoiceNumber: '',
  };
  let compoundLines = [
    { side: 'debit', account_code: '610', amount: '', tax_class: 'taxable', memo: '' },
    { side: 'credit', account_code: '102', amount: '', tax_class: 'out_of_scope', memo: '' },
  ];

  // Journal filter state (電帳法 検索要件)
  let filters = {
    from: '',
    to: '',
    min: '',
    max: '',
    query: '',
    accountCode: '',
    status: 'all',
    includeReversed: true,
  };

  // General ledger state
  let glAccountCode = '102';

  // Modals
  let reversalModalEntry = null;
  let auditModalEntry = null;
  let detachModalDialog = () => {};

  function isProtectedMode() {
    return Boolean(fiscalSettings?.excellent_electronic_books_enabled || fiscalSettings?.locked_at);
  }

  function defaultCategoryForKind(kind) {
    if (kind === 'income') return DEFAULT_ACCOUNT_CODES.SALES;
    if (kind === 'expense') return '610';
    if (kind === 'transfer') return DEFAULT_ACCOUNT_CODES.CASH;
    return DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS;
  }

  function getApportionmentForAccount(code) {
    const rule = apportionmentRules.find((r) => String(r.account_code) === String(code));
    if (!rule) return null;
    const ratio = toFiniteNumber(rule.ratio, 1);
    return Math.round(Math.min(Math.max(ratio, 0), 1) * 100);
  }

  async function loadAllData() {
    migrationMissing = false;
    loadErrorMsg = '';

    // Profile (optional fiscal defaults)
    try {
      const { data } = await supabase.from('perfil_usuario').select('*').eq('id', user.id).maybeSingle();
      if (data) perfil = data;
    } catch { /* ignore */ }

    const [
      accountsRes,
      fiscalRes,
      openingRes,
      entriesRes,
      auditRes,
      apportRes,
    ] = await Promise.allSettled([
      supabase.from('chart_of_accounts').select('*').or(`usuario_id.is.null,usuario_id.eq.${user.id}`).order('code', { ascending: true }),
      supabase.from('fiscal_year_settings').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear).maybeSingle(),
      supabase.from('opening_balances').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
      supabase.from('journal_entries').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear).order('tx_date', { ascending: true }).order('entry_no', { ascending: true }),
      supabase.from('journal_audit_log').select('*').eq('usuario_id', user.id).order('created_at', { ascending: false }).limit(250),
      supabase.from('apportionment_rules').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
    ]);

    const errors = [];
    for (const r of [accountsRes, fiscalRes, openingRes, entriesRes, auditRes, apportRes]) {
      if (r.status === 'fulfilled' && r.value?.error) {
        errors.push(r.value.error);
      } else if (r.status === 'rejected') {
        errors.push(r.reason);
      }
    }

    if (errors.some(isMissingLedgerSchemaError)) {
      migrationMissing = true;
      customAccounts = [];
      allAccounts = [...SYSTEM_ACCOUNTS];
      fiscalSettings = null;
      openingBalances = [];
      entries = [];
      auditLog = [];
      apportionmentRules = [];
      return;
    }

    if (entriesRes.status === 'fulfilled' && entriesRes.value?.error) {
      loadErrorMsg = entriesRes.value.error.message || ot('common.unknownError', {}, getLocale());
    }

    const dbAccounts = (accountsRes.status === 'fulfilled' && !accountsRes.value.error ? accountsRes.value.data : []) || [];
    customAccounts = dbAccounts.filter((a) => !a.is_system);
    allAccounts = mergeWithCustomAccounts(customAccounts);

    fiscalSettings = (fiscalRes.status === 'fulfilled' && !fiscalRes.value.error ? fiscalRes.value.data : null) || null;
    openingBalances = (openingRes.status === 'fulfilled' && !openingRes.value.error ? openingRes.value.data : []) || [];
    auditLog = (auditRes.status === 'fulfilled' && !auditRes.value.error ? auditRes.value.data : []) || [];
    apportionmentRules = (apportRes.status === 'fulfilled' && !apportRes.value.error ? apportRes.value.data : []) || [];

    const rawEntries = (entriesRes.status === 'fulfilled' && !entriesRes.value.error ? entriesRes.value.data : []) || [];
    const entryIds = rawEntries.map((e) => e.id).filter(Boolean);
    const linesByEntry = new Map();

    if (entryIds.length > 0) {
      // Chunk IN queries for safety if year has many entries
      const chunkSize = 200;
      for (let i = 0; i < entryIds.length; i += chunkSize) {
        const chunk = entryIds.slice(i, i + chunkSize);
        const { data: linesData, error: linesErr } = await supabase
          .from('journal_lines')
          .select('*')
          .in('entry_id', chunk)
          .order('line_no', { ascending: true });
        if (linesErr) {
          if (isMissingLedgerSchemaError(linesErr)) {
            migrationMissing = true;
            entries = [];
            return;
          }
          loadErrorMsg = linesErr.message || ot('common.unknownError', {}, getLocale());
          break;
        }
        for (const l of linesData || []) {
          if (!linesByEntry.has(l.entry_id)) linesByEntry.set(l.entry_id, []);
          linesByEntry.get(l.entry_id).push({
            ...l,
            amount: Math.round(toFiniteNumber(l.amount, 0)),
          });
        }
      }
    }

    entries = rawEntries.map((e) => ({
      ...e,
      lines: linesByEntry.get(e.id) || [],
    }));
  }

  async function persistNewEntry(entry, lines, auditRecord) {
    const remap = createUuidRemapper();
    const dbEntry = toDbEntryRow(entry, remap, user.id);
    const dbLines = lines.map((l) => toDbLineRow(l, remap));

    const { error: entryErr } = await supabase.from('journal_entries').insert(dbEntry);
    if (entryErr) throw entryErr;

    const { error: linesErr } = await supabase.from('journal_lines').insert(dbLines);
    if (linesErr) {
      // Roll back orphaned header best-effort if unlocked
      if (!isProtectedMode()) {
        await supabase.from('journal_entries').delete().eq('id', dbEntry.id);
      }
      throw linesErr;
    }

    if (auditRecord) {
      const dbAudit = toDbAuditRow(auditRecord, remap, user.id);
      const { error: auditErr } = await supabase.from('journal_audit_log').insert(dbAudit);
      if (auditErr) console.warn('[livro-diario] Audit log insert warning:', auditErr);
    }

    return {
      entry: { ...dbEntry, lines: dbLines },
      auditRecord: auditRecord ? toDbAuditRow(auditRecord, remap, user.id) : null,
    };
  }

  async function handleSyncFromV2() {
    const locale = getLocale();
    if (migrationMissing) {
      showToast(lt('livroDiario.warnings.migrationPending', {}, locale), 'warning');
      return;
    }
    if (isSyncing) return;
    isSyncing = true;
    renderHeaderActionsState();

    try {
      const [resumosRes, descontosRes, despesasRes, assetsRes] = await Promise.allSettled([
        supabase.from('resumo_mensal').select('*').eq('usuario_id', user.id).eq('ano', selectedYear),
        supabase.from('desconto_mensal').select('*').eq('usuario_id', user.id).eq('ano', selectedYear),
        supabase.from('despesa').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
        supabase.from('fixed_assets').select('*').eq('usuario_id', user.id),
      ]);

      const resumos = (resumosRes.status === 'fulfilled' && !resumosRes.value.error ? resumosRes.value.data : []) || [];
      const descontos = (descontosRes.status === 'fulfilled' && !descontosRes.value.error ? descontosRes.value.data : []) || [];
      const despesas = (despesasRes.status === 'fulfilled' && !despesasRes.value.error ? despesasRes.value.data : []) || [];
      const fixedAssets = (assetsRes.status === 'fulfilled' && !assetsRes.value.error ? assetsRes.value.data : []) || [];

      const syncResult = buildSyncedJournalEntries({
        year: selectedYear,
        resumos: resumos.map(normalizeResumoForSync),
        descontos,
        despesas: despesas.map(normalizeDespesaForSync),
        fixedAssets,
        existingEntries: entries,
        profile: perfil,
        fiscalSettings,
        usuarioId: user.id,
        actorId: user.id,
      });

      if (syncResult.errors.length > 0) {
        console.warn('[livro-diario] Sync warnings:', syncResult.errors);
      }

      if (syncResult.entries.length === 0) {
        const msg = syncResult.summary.skippedCount > 0
          ? `${lt('livroDiario.toasts.syncNoChanges', {}, locale)} (${syncResult.summary.skippedCount} skipped)`
          : lt('livroDiario.toasts.syncNoChanges', {}, locale);
        showToast(msg, 'success');
        return;
      }

      const remap = createUuidRemapper();
      const dbEntries = syncResult.entries.map((e) => toDbEntryRow(e, remap, user.id));
      const dbLines = syncResult.lines.map((l) => toDbLineRow(l, remap));
      const dbAudit = syncResult.auditLog.map((a) => toDbAuditRow(a, remap, user.id));

      // Persist in batches so partial failures stay clean
      const { error: eErr } = await supabase.from('journal_entries').insert(dbEntries);
      if (eErr) throw eErr;

      if (dbLines.length > 0) {
        const { error: lErr } = await supabase.from('journal_lines').insert(dbLines);
        if (lErr) throw lErr;
      }
      if (dbAudit.length > 0) {
        const { error: aErr } = await supabase.from('journal_audit_log').insert(dbAudit);
        if (aErr) console.warn('[livro-diario] Sync audit insert warning:', aErr);
      }

      await loadAllData();
      const skipNote = syncResult.summary.skippedCount > 0
        ? ` · ${loc('Ignorados', 'スキップ', 'Skipped', 'Omitidos', locale)}: ${syncResult.summary.skippedCount}`
        : '';
      showToast(`${lt('livroDiario.toasts.synced', { count: syncResult.summary.createdCount }, locale)}${skipNote}`, 'success', 4500);
      renderTabContent();
    } catch (err) {
      console.error('[livro-diario] Sync error:', err);
      if (isMissingLedgerSchemaError(err)) {
        migrationMissing = true;
        renderPage();
      } else {
        showToast(lt('livroDiario.toasts.error', { msg: err?.message || ot('common.unknownError', {}, locale) }, locale), 'error', 5000);
      }
    } finally {
      isSyncing = false;
      renderHeaderActionsState();
    }
  }

  function handleExportYayoiCsv() {
    const locale = getLocale();
    if (entries.length === 0) {
      showToast(lt('livroDiario.warnings.emptyJournal', {}, locale), 'warning');
      return;
    }
    try {
      const csv = exportYayoiJournalCsv(entries, allAccounts, { includeBom: true, includeReversed: false });
      const blob = buildDownloadableCsvBlob(csv);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `yayoi_journal_${selectedYear}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      showToast(lt('livroDiario.toasts.error', { msg: err?.message || ot('common.unknownError', {}, locale) }, locale), 'error');
    }
  }

  function renderHeaderActionsState() {
    const locale = getLocale();
    const btn = document.getElementById('btn-ledger-sync');
    if (!btn) return;
    btn.disabled = isSyncing || migrationMissing;
    btn.textContent = isSyncing
      ? lt('livroDiario.actions.syncing', {}, locale)
      : lt('livroDiario.actions.syncFromV2', {}, locale);
  }

  function computeSimplePreviewText(locale, intlLocale) {
    const amt = Math.round(toFiniteNumber(simpleState.amount, 0));
    if (amt <= 0) return '';
    const ratioRaw = Math.min(Math.max(toFiniteNumber(simpleState.apportionmentPct, 100), 0), 100);
    const payLabel = getAccountShortName(simpleState.paymentAccountCode, allAccounts, locale);
    const catLabel = getAccountShortName(simpleState.categoryCode, allAccounts, locale);

    if (simpleState.kind === 'income') {
      return `${lt('accounts.sides.debit', {}, locale)}: ${payLabel} ${formatYen(amt, intlLocale)}  ⇄  ${lt('accounts.sides.credit', {}, locale)}: ${catLabel} ${formatYen(amt, intlLocale)}`;
    }
    if (simpleState.kind === 'owner_draw') {
      return `${lt('accounts.sides.debit', {}, locale)}: ${getAccountShortName('105', allAccounts, locale)} ${formatYen(amt, intlLocale)}  ⇄  ${lt('accounts.sides.credit', {}, locale)}: ${payLabel} ${formatYen(amt, intlLocale)}`;
    }
    if (simpleState.kind === 'owner_deposit') {
      return `${lt('accounts.sides.debit', {}, locale)}: ${payLabel} ${formatYen(amt, intlLocale)}  ⇄  ${lt('accounts.sides.credit', {}, locale)}: ${getAccountShortName('205', allAccounts, locale)} ${formatYen(amt, intlLocale)}`;
    }
    if (simpleState.kind === 'transfer') {
      return `${lt('accounts.sides.debit', {}, locale)}: ${catLabel} ${formatYen(amt, intlLocale)}  ⇄  ${lt('accounts.sides.credit', {}, locale)}: ${payLabel} ${formatYen(amt, intlLocale)}`;
    }
    // expense
    const biz = Math.round(amt * (ratioRaw / 100));
    const priv = amt - biz;
    const debParts = [];
    if (biz > 0) debParts.push(`${catLabel} ${formatYen(biz, intlLocale)}`);
    if (priv > 0) debParts.push(`${getAccountShortName('105', allAccounts, locale)} ${formatYen(priv, intlLocale)}`);
    return `${lt('accounts.sides.debit', {}, locale)}: ${debParts.join(' + ')}  ⇄  ${lt('accounts.sides.credit', {}, locale)}: ${payLabel} ${formatYen(amt, intlLocale)}`;
  }

  function renderSimpleTab(locale, intlLocale) {
    const kind = simpleState.kind;
    const showCategory = kind === 'income' || kind === 'expense' || kind === 'transfer';
    const showApportionment = kind === 'expense';
    const showTax = kind === 'income' || kind === 'expense';
    const categoryLabel = kind === 'transfer'
      ? lt('livroDiario.fields.destinationAccount', {}, locale)
      : lt('livroDiario.fields.category', {}, locale);

    const catFilter = (acct) => {
      if (kind === 'income') return acct.accountGroup === 'revenue';
      if (kind === 'expense') return acct.accountGroup === 'expense';
      if (kind === 'transfer') return acct.accountGroup === 'asset' || acct.accountGroup === 'liability';
      return true;
    };

    const paymentOptionsCodes = kind === 'income'
      ? ['102', '101', '103', '205']
      : (kind === 'expense'
        ? ['102', '101', '202', '205']
        : ['102', '101', '202']);

    const paymentOptsHtml = paymentOptionsCodes.map((code) => {
      const sel = String(simpleState.paymentAccountCode) === code ? 'selected' : '';
      return `<option value="${code}" ${sel}>${escapeHtml(getAccountLabel(code, allAccounts, locale))}</option>`;
    }).join('');

    const previewText = computeSimplePreviewText(locale, intlLocale);

    return `
      <div class="card">
        <div class="ledger-kind-pills" role="radiogroup" aria-label="${escapeHtml(lt('livroDiario.fields.kind', {}, locale))}">
          ${SIMPLE_TX_KINDS.map((k) => `
            <button type="button" class="ledger-kind-pill ${kind === k ? 'is-active' : ''}" data-simple-kind="${k}" aria-pressed="${kind === k}">
              <span>${escapeHtml(lt(`livroDiario.kinds.${k}`, {}, locale))}</span>
            </button>
          `).join('')}
        </div>

        <p style="font-size:var(--font-size-sm);color:var(--color-text-secondary);margin:0 0 var(--space-4);">
          ${escapeHtml(lt(`livroDiario.kindHints.${kind}`, {}, locale))}
        </p>

        <form id="form-simple-entry" novalidate>
          <div class="form-grid">
            <div class="form-group">
              <label for="simple-date">${escapeHtml(lt('livroDiario.fields.date', {}, locale))}</label>
              <input type="date" id="simple-date" value="${escapeHtml(simpleState.date)}" required />
            </div>
            <div class="form-group">
              <label for="simple-amount">${escapeHtml(lt('livroDiario.fields.amount', {}, locale))}</label>
              <input type="number" id="simple-amount" min="1" step="1" inputmode="numeric" placeholder="0" value="${escapeHtml(simpleState.amount)}" required />
            </div>

            ${showCategory ? `
              <div class="form-group">
                <label for="simple-category">${escapeHtml(categoryLabel)}</label>
                <select id="simple-category">
                  ${buildGroupedAccountOptions(allAccounts, simpleState.categoryCode, locale, catFilter)}
                </select>
              </div>
            ` : ''}

            <div class="form-group">
              <label for="simple-payment">${escapeHtml(lt('livroDiario.fields.paymentAccount', {}, locale))}</label>
              <select id="simple-payment">${paymentOptsHtml}</select>
            </div>

            ${showApportionment ? `
              <div class="form-group">
                <label for="simple-apportionment">${escapeHtml(lt('livroDiario.fields.apportionmentRatio', {}, locale))}</label>
                <input type="number" id="simple-apportionment" min="0" max="100" step="1" value="${escapeHtml(simpleState.apportionmentPct)}" />
              </div>
            ` : ''}

            ${showTax ? `
              <div class="form-group">
                <label for="simple-tax-class">${escapeHtml(lt('livroDiario.fields.taxClass', {}, locale))}</label>
                <select id="simple-tax-class">
                  <option value="taxable" ${simpleState.taxClass === 'taxable' ? 'selected' : ''}>${escapeHtml(loc('Tributável (課税)', '課税', 'Taxable (課税)', 'Gravado (課税)', locale))}</option>
                  <option value="exempt" ${simpleState.taxClass === 'exempt' ? 'selected' : ''}>${escapeHtml(loc('Isento (非課税)', '非課税', 'Exempt (非課税)', 'Exento (非課税)', locale))}</option>
                  <option value="out_of_scope" ${simpleState.taxClass === 'out_of_scope' ? 'selected' : ''}>${escapeHtml(loc('Fora de escopo (対象外)', '対象外', 'Out of scope (対象外)', 'Fuera de alcance (対象外)', locale))}</option>
                </select>
              </div>
              <div class="form-group">
                <label for="simple-tax-rate">${escapeHtml(lt('livroDiario.fields.taxRate', {}, locale))}</label>
                <select id="simple-tax-rate">
                  <option value="0.10" ${String(simpleState.taxRate) === '0.10' ? 'selected' : ''}>10%</option>
                  <option value="0.08" ${String(simpleState.taxRate) === '0.08' ? 'selected' : ''}>8% (${escapeHtml(loc('Reduzida', '軽減', 'Reduced', 'Reducida', locale))})</option>
                  <option value="0" ${String(simpleState.taxRate) === '0' ? 'selected' : ''}>0%</option>
                </select>
              </div>
            ` : ''}

            <div class="form-group">
              <label for="simple-vendor">${escapeHtml(lt('livroDiario.fields.vendor', {}, locale))}</label>
              <input type="text" id="simple-vendor" value="${escapeHtml(simpleState.vendorName)}" placeholder="${escapeHtml(loc('Ex: Amazon Japan', '例：Amazon / 取引先名', 'e.g. Amazon Japan', 'Ej: Amazon Japan', locale))}" />
            </div>

            <div class="form-group form-group-full">
              <label for="simple-description">${escapeHtml(lt('livroDiario.fields.description', {}, locale))}</label>
              <input type="text" id="simple-description" value="${escapeHtml(simpleState.description)}" placeholder="${escapeHtml(loc('Descrição breve da operação', '取引の内容を入力', 'Brief description', 'Descripción breve', locale))}" />
            </div>

            ${showTax ? `
              <div class="form-group form-group-full">
                <label for="simple-invoice">${escapeHtml(lt('livroDiario.fields.invoiceNumber', {}, locale))}</label>
                <input type="text" id="simple-invoice" value="${escapeHtml(simpleState.invoiceNumber)}" placeholder="T1234567890123" maxlength="14" />
              </div>
            ` : ''}
          </div>

          <div class="ledger-preview-strip" id="simple-preview-strip" style="${previewText ? '' : 'display:none;'}">
            <span class="fiscal-badge fiscal-badge-info">複式簿記</span>
            <span id="simple-preview-text">${escapeHtml(previewText)}</span>
          </div>

          <div class="ledger-form-actions">
            <button type="submit" class="btn btn-primary" id="btn-submit-simple" ${isSubmitting || migrationMissing || Boolean(fiscalSettings?.locked_at) ? 'disabled' : ''}>
              ${escapeHtml(lt('livroDiario.actions.saveEntry', {}, locale))}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  function calcCompoundTotals() {
    let debit = 0;
    let credit = 0;
    for (const l of compoundLines) {
      const amt = Math.round(toFiniteNumber(l.amount, 0));
      if (amt > 0) {
        if (l.side === 'debit') debit += amt;
        else if (l.side === 'credit') credit += amt;
      }
    }
    return { debit, credit, diff: debit - credit, isBalanced: debit > 0 && debit === credit };
  }

  function renderCompoundTab(locale, intlLocale) {
    const totals = calcCompoundTotals();
    const diffBadge = totals.isBalanced
      ? `<span class="fiscal-badge fiscal-badge-success">${escapeHtml(lt('livroDiario.status.balanced', {}, locale))}</span>`
      : `<span class="fiscal-badge fiscal-badge-error">${escapeHtml(lt('livroDiario.status.unbalanced', { diff: Math.abs(totals.diff).toLocaleString(intlLocale) }, locale))}</span>`;

    return `
      <div class="card">
        <form id="form-compound-entry" novalidate>
          <div class="form-grid" style="margin-bottom:var(--space-4);">
            <div class="form-group">
              <label for="cmp-date">${escapeHtml(lt('livroDiario.fields.date', {}, locale))}</label>
              <input type="date" id="cmp-date" value="${escapeHtml(compoundMeta.date)}" required />
            </div>
            <div class="form-group">
              <label for="cmp-vendor">${escapeHtml(lt('livroDiario.fields.vendor', {}, locale))}</label>
              <input type="text" id="cmp-vendor" value="${escapeHtml(compoundMeta.vendorName)}" />
            </div>
            <div class="form-group">
              <label for="cmp-invoice">${escapeHtml(lt('livroDiario.fields.invoiceNumber', {}, locale))}</label>
              <input type="text" id="cmp-invoice" value="${escapeHtml(compoundMeta.invoiceNumber)}" placeholder="T1234567890123" maxlength="14" />
            </div>
            <div class="form-group form-group-full">
              <label for="cmp-desc">${escapeHtml(lt('livroDiario.fields.description', {}, locale))}</label>
              <input type="text" id="cmp-desc" value="${escapeHtml(compoundMeta.description)}" />
            </div>
          </div>

          <div class="despesas-table-wrap">
            <table class="ledger-lines-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>${escapeHtml(lt('accounts.sides.debit', {}, locale))} / ${escapeHtml(lt('accounts.sides.credit', {}, locale))}</th>
                  <th>${escapeHtml(lt('livroDiario.fields.category', {}, locale))}</th>
                  <th>${escapeHtml(lt('livroDiario.fields.amount', {}, locale))}</th>
                  <th>${escapeHtml(lt('livroDiario.fields.taxClass', {}, locale))}</th>
                  <th>${escapeHtml(lt('livroDiario.fields.memo', {}, locale))}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${compoundLines.map((line, idx) => `
                  <tr data-cmp-row="${idx}">
                    <td style="color:var(--color-text-secondary);font-size:0.8rem;">${idx + 1}</td>
                    <td>
                      <select class="cmp-side" data-idx="${idx}">
                        <option value="debit" ${line.side === 'debit' ? 'selected' : ''}>${escapeHtml(lt('accounts.sides.debit', {}, locale))}</option>
                        <option value="credit" ${line.side === 'credit' ? 'selected' : ''}>${escapeHtml(lt('accounts.sides.credit', {}, locale))}</option>
                      </select>
                    </td>
                    <td>
                      <select class="cmp-account" data-idx="${idx}">
                        ${buildGroupedAccountOptions(allAccounts, line.account_code, locale)}
                      </select>
                    </td>
                    <td>
                      <input type="number" class="cmp-amount" data-idx="${idx}" min="0" step="1" inputmode="numeric" value="${escapeHtml(line.amount)}" placeholder="0" />
                    </td>
                    <td>
                      <select class="cmp-tax" data-idx="${idx}">
                        <option value="out_of_scope" ${line.tax_class === 'out_of_scope' ? 'selected' : ''}>対象外</option>
                        <option value="taxable" ${line.tax_class === 'taxable' ? 'selected' : ''}>課税</option>
                        <option value="exempt" ${line.tax_class === 'exempt' ? 'selected' : ''}>非課税</option>
                      </select>
                    </td>
                    <td>
                      <input type="text" class="cmp-memo" data-idx="${idx}" value="${escapeHtml(line.memo)}" placeholder="${escapeHtml(lt('livroDiario.fields.memo', {}, locale))}" />
                    </td>
                    <td>
                      ${compoundLines.length > 2 ? `
                        <button type="button" class="btn-icon cmp-remove-line" data-idx="${idx}" title="${escapeHtml(lt('livroDiario.actions.removeLine', {}, locale))}">
                          &times;
                        </button>
                      ` : ''}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>

          <div style="margin-top:var(--space-3);">
            <button type="button" class="btn btn-outline btn-sm" id="btn-cmp-add-line">
              ${escapeHtml(lt('livroDiario.actions.addLine', {}, locale))}
            </button>
          </div>

          <div class="ledger-balance-bar">
            <div class="ledger-balance-nums">
              <span>${escapeHtml(lt('livroDiario.balanceSummary.totalDebit', {}, locale))}: <strong id="cmp-total-debit">${formatYen(totals.debit, intlLocale)}</strong></span>
              <span>${escapeHtml(lt('livroDiario.balanceSummary.totalCredit', {}, locale))}: <strong id="cmp-total-credit">${formatYen(totals.credit, intlLocale)}</strong></span>
              <span>${escapeHtml(lt('livroDiario.balanceSummary.difference', {}, locale))}: <strong id="cmp-total-diff">${formatYen(Math.abs(totals.diff), intlLocale)}</strong></span>
            </div>
            <div id="cmp-balance-badge">${diffBadge}</div>
          </div>

          <div class="ledger-form-actions">
            <button type="submit" class="btn btn-primary" id="btn-submit-compound" ${!totals.isBalanced || isSubmitting || migrationMissing || Boolean(fiscalSettings?.locked_at) ? 'disabled' : ''}>
              ${escapeHtml(lt('livroDiario.actions.saveEntry', {}, locale))}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  function renderJournalTableHtml(locale, intlLocale) {
    const filtered = filterJournalEntries(entries, {
      from: filters.from,
      to: filters.to,
      min: filters.min,
      max: filters.max,
      query: filters.query,
      accountCode: filters.accountCode,
      status: filters.status,
      includeReversed: filters.includeReversed,
    });

    const filteredDebitTotal = filtered.reduce((sum, e) => {
      const eDeb = (e.lines || [])
        .filter((l) => l.side === 'debit')
        .reduce((s, l) => s + Math.round(toFiniteNumber(l.amount, 0)), 0);
      return sum + eDeb;
    }, 0);

    return `
      <div class="despesas-table-wrap">
        <table class="despesas-table">
          <thead>
            <tr>
              <th>${escapeHtml(lt('livroDiario.fields.entryNo', {}, locale))}</th>
              <th>${escapeHtml(lt('livroDiario.fields.date', {}, locale))}</th>
              <th>${escapeHtml(lt('livroDiario.fields.description', {}, locale))}</th>
              <th>${escapeHtml(lt('accounts.sides.debit', {}, locale))} / ${escapeHtml(lt('accounts.sides.credit', {}, locale))}</th>
              <th class="col-num">${escapeHtml(lt('livroDiario.fields.amount', {}, locale))}</th>
              <th>${escapeHtml(lt('livroDiario.filters.status', {}, locale))}</th>
              <th>${escapeHtml(ot('despesas.colActions', {}, locale))}</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.length === 0 ? `
              <tr><td colspan="7" class="empty-state">${escapeHtml(lt('livroDiario.warnings.emptyJournal', {}, locale))}</td></tr>
            ` : filtered.map((e) => {
              const debitLines = (e.lines || []).filter((l) => l.side === 'debit');
              const creditLines = (e.lines || []).filter((l) => l.side === 'credit');
              const total = debitLines.reduce((s, l) => s + Math.round(toFiniteNumber(l.amount, 0)), 0);
              const statusCls = e.status === 'reversed' ? 'fiscal-badge-warning' : (e.status === 'draft' ? 'fiscal-badge-neutral' : 'fiscal-badge-success');
              const isRedBlackRev = e.doc_type === 'red_black_reversal';
              const rowCls = e.status === 'reversed' ? 'ledger-row-reversed' : '';
              return `
                <tr class="${rowCls}">
                  <td>#${escapeHtml(e.entry_no)}</td>
                  <td class="col-date-sm">${escapeHtml(e.tx_date)}</td>
                  <td>
                    <div class="ledger-desc-text" style="font-weight:500;">${escapeHtml(e.description || '—')}</div>
                    <div style="font-size:0.76rem;color:var(--color-text-secondary);display:flex;flex-wrap:wrap;gap:6px;margin-top:2px;">
                      ${e.vendor_name ? `<span>${escapeHtml(e.vendor_name)}</span>` : ''}
                      ${e.invoice_number ? `<span class="fiscal-badge fiscal-badge-info">${escapeHtml(e.invoice_number)}</span>` : ''}
                      ${e.source_table ? `<span class="fiscal-badge fiscal-badge-neutral">${escapeHtml(e.source_table)}</span>` : ''}
                      ${isRedBlackRev ? `<span class="fiscal-badge fiscal-badge-error">赤黒取消</span>` : ''}
                    </div>
                  </td>
                  <td>
                    <div class="ledger-entry-lines">
                      ${debitLines.map((l) => `<span class="ledger-line-chip"><span class="ledger-side-tag is-debit">借</span>${escapeHtml(getAccountShortName(l.account_code, allAccounts, locale))} ${formatYen(l.amount, intlLocale)}</span>`).join('')}
                      ${creditLines.map((l) => `<span class="ledger-line-chip"><span class="ledger-side-tag is-credit">貸</span>${escapeHtml(getAccountShortName(l.account_code, allAccounts, locale))} ${formatYen(l.amount, intlLocale)}</span>`).join('')}
                    </div>
                  </td>
                  <td class="ledger-num" style="font-weight:600;">${formatYen(total, intlLocale)}</td>
                  <td><span class="fiscal-badge ${statusCls}">${escapeHtml(lt(`livroDiario.status.${e.status || 'posted'}`, {}, locale))}</span></td>
                  <td class="ledger-actions-cell">
                    ${e.status !== 'reversed' ? `
                      <button type="button" class="btn-icon btn-open-reverse" data-id="${escapeHtml(e.id)}" title="${escapeHtml(lt('livroDiario.actions.reverseCorrect', {}, locale))}">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
                      </button>
                    ` : ''}
                    <button type="button" class="btn-icon btn-open-audit" data-id="${escapeHtml(e.id)}" title="${escapeHtml(lt('livroDiario.actions.viewAudit', {}, locale))}">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 8v4l3 3"/><circle cx="12" cy="12" r="9"/></svg>
                    </button>
                    <button type="button" class="btn-icon btn-delete-entry" data-id="${escapeHtml(e.id)}" title="${escapeHtml(ot('common.delete', {}, locale))}">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                    </button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
          ${filtered.length > 0 ? `
            <tfoot>
              <tr>
                <td colspan="4" style="font-weight:600;color:var(--color-text-secondary);">${escapeHtml(loc('Total exibido', '表示合計', 'Filtered total', 'Total mostrado', locale))} (${filtered.length})</td>
                <td class="ledger-num" style="font-weight:700;">${formatYen(filteredDebitTotal, intlLocale)}</td>
                <td colspan="2"></td>
              </tr>
            </tfoot>
          ` : ''}
        </table>
      </div>
    `;
  }

  function renderJournalTab(locale, intlLocale) {
    return `
      <div class="filter-panel card" style="margin-bottom:var(--space-4);">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;margin-bottom:0.75rem;">
          <strong style="font-size:var(--font-size-sm);color:var(--color-text);">${escapeHtml(lt('livroDiario.filters.title', {}, locale))}</strong>
          <button type="button" class="btn btn-outline btn-sm" id="btn-clear-jfilters">
            ${escapeHtml(lt('livroDiario.actions.clearFilters', {}, locale))}
          </button>
        </div>
        <div class="filter-grid">
          <div class="filter-item">
            <label>${escapeHtml(lt('livroDiario.filters.dateFrom', {}, locale))} — ${escapeHtml(lt('livroDiario.filters.dateTo', {}, locale))}</label>
            <div class="filter-range">
              <input type="date" id="jf-from" value="${escapeHtml(filters.from)}" aria-label="${escapeHtml(lt('livroDiario.filters.dateFrom', {}, locale))}" />
              <span class="filter-range-sep">—</span>
              <input type="date" id="jf-to" value="${escapeHtml(filters.to)}" aria-label="${escapeHtml(lt('livroDiario.filters.dateTo', {}, locale))}" />
            </div>
          </div>
          <div class="filter-item">
            <label>${escapeHtml(lt('livroDiario.filters.amountMin', {}, locale))} — ${escapeHtml(lt('livroDiario.filters.amountMax', {}, locale))}</label>
            <div class="filter-range">
              <input type="number" id="jf-min" value="${escapeHtml(filters.min)}" placeholder="¥0" />
              <span class="filter-range-sep">—</span>
              <input type="number" id="jf-max" value="${escapeHtml(filters.max)}" placeholder="¥" />
            </div>
          </div>
          <div class="filter-item">
            <label for="jf-query">${escapeHtml(lt('livroDiario.filters.vendorSearch', {}, locale))}</label>
            <input type="text" id="jf-query" value="${escapeHtml(filters.query)}" placeholder="${escapeHtml(lt('livroDiario.filters.vendorSearch', {}, locale))}" />
          </div>
          <div class="filter-item">
            <label for="jf-account">${escapeHtml(lt('livroDiario.filters.account', {}, locale))}</label>
            <select id="jf-account">
              <option value="">${escapeHtml(lt('livroDiario.filters.allAccounts', {}, locale))}</option>
              ${buildGroupedAccountOptions(allAccounts, filters.accountCode, locale)}
            </select>
          </div>
          <div class="filter-item">
            <label for="jf-status">${escapeHtml(lt('livroDiario.filters.status', {}, locale))}</label>
            <select id="jf-status">
              <option value="all" ${filters.status === 'all' ? 'selected' : ''}>${escapeHtml(lt('livroDiario.filters.allStatuses', {}, locale))}</option>
              <option value="posted" ${filters.status === 'posted' ? 'selected' : ''}>${escapeHtml(lt('livroDiario.status.posted', {}, locale))}</option>
              <option value="reversed" ${filters.status === 'reversed' ? 'selected' : ''}>${escapeHtml(lt('livroDiario.status.reversed', {}, locale))}</option>
              <option value="draft" ${filters.status === 'draft' ? 'selected' : ''}>${escapeHtml(lt('livroDiario.status.draft', {}, locale))}</option>
            </select>
          </div>
          <div class="filter-item" style="justify-content:flex-end;">
            <label class="checkbox-label" style="min-height:40px;">
              <input type="checkbox" id="jf-include-rev" ${filters.includeReversed ? 'checked' : ''} />
              <span>${escapeHtml(lt('livroDiario.filters.includeReversed', {}, locale))}</span>
            </label>
          </div>
        </div>
      </div>

      <div class="card despesas-table-card" id="journal-table-card">
        ${renderJournalTableHtml(locale, intlLocale)}
      </div>
    `;
  }

  function renderGeneralLedgerTab(locale, intlLocale) {
    const gl = buildGeneralLedger(entries, openingBalances, glAccountCode, allAccounts);
    return `
      <div class="card" style="margin-bottom:var(--space-4);">
        <div class="filter-grid" style="grid-template-columns:minmax(220px, 360px) 1fr;">
          <div class="filter-item">
            <label for="gl-account-select">${escapeHtml(lt('livroDiario.filters.account', {}, locale))}</label>
            <select id="gl-account-select">
              ${buildGroupedAccountOptions(allAccounts, glAccountCode, locale)}
            </select>
          </div>
          <div style="display:flex;align-items:flex-end;font-size:var(--font-size-sm);color:var(--color-text-secondary);">
            ${escapeHtml(getAccountLabel(gl.account, allAccounts, locale))} · ${escapeHtml(lt(`accounts.sides.${gl.account.normalSide}`, {}, locale))}
          </div>
        </div>
      </div>

      <div class="ledger-summary-kpis">
        <div class="ledger-kpi-box">
          <div class="ledger-kpi-label">${escapeHtml(lt('livroDiario.balanceSummary.opening', {}, locale))}</div>
          <div class="ledger-kpi-val">${formatYen(gl.openingBalance, intlLocale)}</div>
        </div>
        <div class="ledger-kpi-box">
          <div class="ledger-kpi-label">${escapeHtml(lt('livroDiario.balanceSummary.periodDebit', {}, locale))}</div>
          <div class="ledger-kpi-val">${formatYen(gl.totalDebit, intlLocale)}</div>
        </div>
        <div class="ledger-kpi-box">
          <div class="ledger-kpi-label">${escapeHtml(lt('livroDiario.balanceSummary.periodCredit', {}, locale))}</div>
          <div class="ledger-kpi-val">${formatYen(gl.totalCredit, intlLocale)}</div>
        </div>
        <div class="ledger-kpi-box">
          <div class="ledger-kpi-label">${escapeHtml(lt('livroDiario.balanceSummary.closingBalance', {}, locale))}</div>
          <div class="ledger-kpi-val">${formatYen(gl.closingBalance, intlLocale)}</div>
        </div>
      </div>

      <div class="card despesas-table-card">
        <div class="despesas-table-wrap">
          <table class="despesas-table">
            <thead>
              <tr>
                <th>${escapeHtml(lt('livroDiario.fields.date', {}, locale))}</th>
                <th>${escapeHtml(lt('livroDiario.fields.entryNo', {}, locale))}</th>
                <th>${escapeHtml(loc('Contrapartida', '相手科目', 'Offset Account', 'Contrapartida', locale))}</th>
                <th>${escapeHtml(lt('livroDiario.fields.description', {}, locale))}</th>
                <th class="col-num">${escapeHtml(lt('accounts.sides.debit', {}, locale))}</th>
                <th class="col-num">${escapeHtml(lt('accounts.sides.credit', {}, locale))}</th>
                <th class="col-num">${escapeHtml(lt('livroDiario.balanceSummary.runningBalance', {}, locale))}</th>
              </tr>
            </thead>
            <tbody>
              <tr style="background:var(--color-surface-subtle, rgba(148,163,184,0.06));">
                <td>${selectedYear}-01-01</td>
                <td>—</td>
                <td>—</td>
                <td style="font-weight:600;">${escapeHtml(lt('livroDiario.balanceSummary.opening', {}, locale))}</td>
                <td class="ledger-num">—</td>
                <td class="ledger-num">—</td>
                <td class="ledger-num" style="font-weight:600;">${formatYen(gl.openingBalance, intlLocale)}</td>
              </tr>
              ${gl.rows.length === 0 ? `
                <tr><td colspan="7" class="empty-state">${escapeHtml(lt('livroDiario.warnings.emptyLedger', {}, locale))}</td></tr>
              ` : gl.rows.map((r) => `
                <tr class="${r.status === 'reversed' ? 'ledger-row-reversed' : ''}">
                  <td class="col-date-sm">${escapeHtml(r.txDate)}</td>
                  <td>#${escapeHtml(r.entryNo)}</td>
                  <td>${escapeHtml(r.counterAccounts.map((c) => getAccountShortName(c, allAccounts, locale)).join(', ') || '—')}</td>
                  <td>${escapeHtml(r.description || r.entryDescription || '—')}</td>
                  <td class="ledger-num">${r.debit ? formatYen(r.debit, intlLocale) : '—'}</td>
                  <td class="ledger-num">${r.credit ? formatYen(r.credit, intlLocale) : '—'}</td>
                  <td class="ledger-num" style="font-weight:600;">${formatYen(r.balance, intlLocale)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderTrialBalanceTab(locale, intlLocale) {
    const tb = buildTrialBalance(entries, openingBalances, allAccounts);
    const badge = tb.isBalanced
      ? `<span class="fiscal-badge fiscal-badge-success">${escapeHtml(lt('livroDiario.status.balanced', {}, locale))}</span>`
      : `<span class="fiscal-badge fiscal-badge-error">${escapeHtml(lt('livroDiario.status.unbalanced', { diff: Math.abs(tb.totals.closingDiff).toLocaleString(intlLocale) }, locale))}</span>`;

    return `
      <div class="card despesas-table-card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;margin-bottom:var(--space-3);">
          <h2 style="font-size:1.05rem;font-weight:600;margin:0;">${escapeHtml(lt('livroDiario.tabs.trialBalance', {}, locale))} (${selectedYear})</h2>
          ${badge}
        </div>
        <div class="despesas-table-wrap">
          <table class="despesas-table">
            <thead>
              <tr>
                <th>${escapeHtml(lt('livroDiario.fields.category', {}, locale))}</th>
                <th class="col-num">${escapeHtml(lt('livroDiario.balanceSummary.opening', {}, locale))} (借)</th>
                <th class="col-num">${escapeHtml(lt('livroDiario.balanceSummary.opening', {}, locale))} (貸)</th>
                <th class="col-num">${escapeHtml(lt('livroDiario.balanceSummary.periodDebit', {}, locale))}</th>
                <th class="col-num">${escapeHtml(lt('livroDiario.balanceSummary.periodCredit', {}, locale))}</th>
                <th class="col-num">${escapeHtml(lt('livroDiario.balanceSummary.closingBalance', {}, locale))} (借)</th>
                <th class="col-num">${escapeHtml(lt('livroDiario.balanceSummary.closingBalance', {}, locale))} (貸)</th>
              </tr>
            </thead>
            <tbody>
              ${tb.rows.length === 0 ? `
                <tr><td colspan="7" class="empty-state">${escapeHtml(lt('livroDiario.warnings.emptyTrialBalance', {}, locale))}</td></tr>
              ` : tb.rows.map((r) => `
                <tr>
                  <td>
                    <span class="cat-badge">${escapeHtml(r.code)}</span>
                    <span>${escapeHtml(getAccountShortName(r.code, allAccounts, locale))}</span>
                  </td>
                  <td class="ledger-num">${r.openingDebit ? formatYen(r.openingDebit, intlLocale) : '—'}</td>
                  <td class="ledger-num">${r.openingCredit ? formatYen(r.openingCredit, intlLocale) : '—'}</td>
                  <td class="ledger-num">${r.periodDebit ? formatYen(r.periodDebit, intlLocale) : '—'}</td>
                  <td class="ledger-num">${r.periodCredit ? formatYen(r.periodCredit, intlLocale) : '—'}</td>
                  <td class="ledger-num" style="font-weight:600;">${r.closingDebit ? formatYen(r.closingDebit, intlLocale) : '—'}</td>
                  <td class="ledger-num" style="font-weight:600;">${r.closingCredit ? formatYen(r.closingCredit, intlLocale) : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
            ${tb.rows.length > 0 ? `
              <tfoot>
                <tr style="font-weight:700;background:var(--color-surface-subtle, rgba(148,163,184,0.08));">
                  <td>${escapeHtml(loc('Total', '合計', 'Total', 'Total', locale))}</td>
                  <td class="ledger-num">${formatYen(tb.totals.openingDebit, intlLocale)}</td>
                  <td class="ledger-num">${formatYen(tb.totals.openingCredit, intlLocale)}</td>
                  <td class="ledger-num">${formatYen(tb.totals.periodDebit, intlLocale)}</td>
                  <td class="ledger-num">${formatYen(tb.totals.periodCredit, intlLocale)}</td>
                  <td class="ledger-num">${formatYen(tb.totals.closingDebit, intlLocale)}</td>
                  <td class="ledger-num">${formatYen(tb.totals.closingCredit, intlLocale)}</td>
                </tr>
              </tfoot>
            ` : ''}
          </table>
        </div>
      </div>
    `;
  }

  function renderModals(locale, intlLocale) {
    let html = '';

    if (reversalModalEntry) {
      const e = reversalModalEntry;
      const origDebit = (e.lines || [])
        .filter((l) => l.side === 'debit')
        .reduce((s, l) => s + Math.round(toFiniteNumber(l.amount, 0)), 0);
      html += `
        <div class="modal-overlay" id="modal-reverse-overlay" role="dialog" aria-modal="true" aria-labelledby="modal-reverse-title">
          <div class="modal card" style="max-width:520px;width:94%;max-height:90dvh;overflow-y:auto;">
            <div class="modal-header">
              <h2 id="modal-reverse-title" style="margin:0;font-size:1.1rem;">${escapeHtml(lt('livroDiario.reversalModal.title', {}, locale))}</h2>
              <button type="button" class="btn-icon" id="btn-close-reverse-modal" aria-label="${escapeHtml(ot('common.close', {}, locale))}">&times;</button>
            </div>
            <div class="modal-body">
              <p style="font-size:var(--font-size-sm);color:var(--color-text-secondary);margin-top:0;">
                ${escapeHtml(lt('livroDiario.reversalModal.subtitle', {}, locale))}
              </p>
              <div class="ledger-audit-item">
                <div style="font-size:0.78rem;color:var(--color-text-secondary);">${escapeHtml(lt('livroDiario.reversalModal.originalEntry', {}, locale))} #${escapeHtml(e.entry_no)} · ${escapeHtml(e.tx_date)}</div>
                <div style="font-weight:600;margin-top:2px;">${escapeHtml(e.description || '—')} — ${formatYen(origDebit, intlLocale)}</div>
              </div>
              <form id="form-reverse-entry" novalidate>
                <div class="form-group" style="margin-bottom:var(--space-3);">
                  <label for="rev-reason">${escapeHtml(lt('livroDiario.reversalModal.reasonLabel', {}, locale))} *</label>
                  <input type="text" id="rev-reason" placeholder="${escapeHtml(lt('livroDiario.reversalModal.reasonPlaceholder', {}, locale))}" required />
                </div>
                <div class="form-grid">
                  <div class="form-group">
                    <label for="rev-date">${escapeHtml(lt('livroDiario.reversalModal.correctedDate', {}, locale))}</label>
                    <input type="date" id="rev-date" value="${escapeHtml(e.tx_date)}" />
                  </div>
                  <div class="form-group">
                    <label for="rev-amount">${escapeHtml(lt('livroDiario.reversalModal.correctedAmount', {}, locale))}</label>
                    <input type="number" id="rev-amount" min="1" step="1" value="${origDebit}" />
                  </div>
                  <div class="form-group form-group-full">
                    <label for="rev-desc">${escapeHtml(lt('livroDiario.reversalModal.correctedDescription', {}, locale))}</label>
                    <input type="text" id="rev-desc" value="${escapeHtml(e.description || '')}" />
                  </div>
                </div>
                <div id="rev-error-msg" style="color:var(--color-error, #b91c1c);font-size:0.82rem;margin-top:0.5rem;display:none;"></div>
                <div class="ledger-form-actions">
                  <button type="button" class="btn btn-outline" id="btn-cancel-reverse-modal">${escapeHtml(lt('livroDiario.reversalModal.cancelBtn', {}, locale))}</button>
                  <button type="submit" class="btn btn-primary" id="btn-confirm-reverse-modal">${escapeHtml(lt('livroDiario.reversalModal.confirmBtn', {}, locale))}</button>
                </div>
              </form>
            </div>
          </div>
        </div>
      `;
    }

    if (auditModalEntry) {
      const e = auditModalEntry;
      const related = auditLog.filter((a) => String(a.entry_id) === String(e.id)
        || (a.after_snapshot?.reverses_entry_id && String(a.after_snapshot.reverses_entry_id) === String(e.id)));

      html += `
        <div class="modal-overlay" id="modal-audit-overlay" role="dialog" aria-modal="true" aria-labelledby="modal-audit-title">
          <div class="modal card" style="max-width:620px;width:94%;max-height:90dvh;overflow-y:auto;">
            <div class="modal-header">
              <h2 id="modal-audit-title" style="margin:0;font-size:1.1rem;">${escapeHtml(lt('livroDiario.audit.title', {}, locale))} — #${escapeHtml(e.entry_no)}</h2>
              <button type="button" class="btn-icon" id="btn-close-audit-modal" aria-label="${escapeHtml(ot('common.close', {}, locale))}">&times;</button>
            </div>
            <div class="modal-body">
              ${related.length === 0 ? `
                <p style="color:var(--color-text-secondary);font-size:var(--font-size-sm);">${escapeHtml(lt('livroDiario.audit.empty', {}, locale))}</p>
              ` : related.map((rec) => {
                const actionLabel = lt(`livroDiario.audit.${rec.action}`, {}, locale);
                const badgeCls = rec.action === 'delete_attempt_blocked'
                  ? 'fiscal-badge-error'
                  : (rec.action === 'reverse' || rec.action === 'correct' ? 'fiscal-badge-warning' : 'fiscal-badge-info');
                const ts = rec.created_at ? new Date(rec.created_at).toLocaleString(intlLocale) : '—';
                return `
                  <div class="ledger-audit-item">
                    <div class="ledger-audit-meta">
                      <span class="fiscal-badge ${badgeCls}">${escapeHtml(actionLabel)}</span>
                      <span>${escapeHtml(ts)}</span>
                    </div>
                    ${rec.reason ? `<div style="font-size:0.84rem;font-weight:500;">${escapeHtml(rec.reason)}</div>` : ''}
                    ${rec.before_snapshot ? `<pre class="ledger-audit-pre">BEFORE: ${escapeHtml(JSON.stringify(rec.before_snapshot, null, 2))}</pre>` : ''}
                    ${rec.after_snapshot ? `<pre class="ledger-audit-pre">AFTER: ${escapeHtml(JSON.stringify(rec.after_snapshot, null, 2))}</pre>` : ''}
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        </div>
      `;
    }

    return html;
  }

  function closeModals() {
    detachModalDialog();
    detachModalDialog = () => {};
    reversalModalEntry = null;
    auditModalEntry = null;
    const host = document.getElementById('ledger-modal-host');
    if (host) host.innerHTML = '';
  }

  function bindModalEvents() {
    const revOverlay = document.getElementById('modal-reverse-overlay');
    if (revOverlay && reversalModalEntry) {
      detachModalDialog = bindDialogAccessibility(revOverlay, closeModals);
      document.getElementById('btn-close-reverse-modal')?.addEventListener('click', closeModals);
      document.getElementById('btn-cancel-reverse-modal')?.addEventListener('click', closeModals);
      revOverlay.addEventListener('click', (ev) => {
        if (ev.target === revOverlay) closeModals();
      });

      document.getElementById('form-reverse-entry')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const locale = getLocale();
        const reason = document.getElementById('rev-reason')?.value.trim() || '';
        const errEl = document.getElementById('rev-error-msg');
        if (!reason) {
          if (errEl) {
            errEl.textContent = lt('livroDiario.reversalModal.reasonRequired', {}, locale);
            errEl.style.display = 'block';
          }
          return;
        }

        const newDate = document.getElementById('rev-date')?.value || reversalModalEntry.tx_date;
        const newAmount = Math.round(toFiniteNumber(document.getElementById('rev-amount')?.value, 0));
        const newDesc = document.getElementById('rev-desc')?.value.trim() || reversalModalEntry.description;
        if (newAmount <= 0) {
          if (errEl) {
            errEl.textContent = lt('livroDiario.warnings.unbalancedError', {}, locale);
            errEl.style.display = 'block';
          }
          return;
        }

        // Scale original debit/credit lines proportionally to preserve exact double-entry structure
        const origDebitSum = (reversalModalEntry.lines || [])
          .filter((l) => l.side === 'debit')
          .reduce((s, l) => s + Math.round(toFiniteNumber(l.amount, 0)), 0);

        const scaleSide = (sideLines) => {
          if (sideLines.length === 0) return [];
          if (sideLines.length === 1 || origDebitSum <= 0) {
            return sideLines.map((l, i) => ({
              ...l,
              amount: i === 0 ? newAmount : 0,
            })).filter((l) => l.amount > 0);
          }
          let remaining = newAmount;
          return sideLines.map((l, i) => {
            if (i === sideLines.length - 1) return { ...l, amount: remaining };
            const scaled = Math.round((Math.round(toFiniteNumber(l.amount, 0)) / origDebitSum) * newAmount);
            remaining -= scaled;
            return { ...l, amount: Math.max(0, scaled) };
          });
        };

        const correctedLines = [
          ...scaleSide((reversalModalEntry.lines || []).filter((l) => l.side === 'debit')),
          ...scaleSide((reversalModalEntry.lines || []).filter((l) => l.side === 'credit')),
        ];

        const btn = document.getElementById('btn-confirm-reverse-modal');
        if (btn) btn.disabled = true;

        try {
          const result = reverseAndCorrectEntry({
            originalEntry: reversalModalEntry,
            originalLines: reversalModalEntry.lines || [],
            correctedInput: {
              tx_date: newDate,
              description: newDesc,
              vendor_name: reversalModalEntry.vendor_name,
              invoice_number: reversalModalEntry.invoice_number,
              lines: correctedLines,
            },
            reason,
            excellentMode: true, // Always preserve immutable trail on 赤黒訂正 modal
            locked: Boolean(fiscalSettings?.locked_at),
            actorId: user.id,
            fiscalSettings,
            existingEntries: entries,
            knownAccounts: allAccounts,
          });

          if (!result.ok) {
            throw new Error((result.errors || []).join('; '));
          }

          const remap = createUuidRemapper();

          // 1. Mark original reversed (only status/version fields touched, honoring immutability trigger!)
          const { error: updErr } = await supabase
            .from('journal_entries')
            .update({
              status: 'reversed',
              version: result.updatedOriginal.version,
            })
            .eq('id', reversalModalEntry.id);
          if (updErr) throw updErr;

          // 2. Insert reversal + replacement corrected entry
          const newEntries = [result.reverseEntry, ...(result.correctEntry ? [result.correctEntry] : [])]
            .map((ne) => toDbEntryRow(ne, remap, user.id));
          const newLines = [
            ...(result.reverseLines || []),
            ...(result.correctLines || []),
          ].map((nl) => toDbLineRow(nl, remap));
          const newAudits = (result.auditRecords || []).map((a) => toDbAuditRow(a, remap, user.id));

          const { error: insErr } = await supabase.from('journal_entries').insert(newEntries);
          if (insErr) throw insErr;
          const { error: lErr } = await supabase.from('journal_lines').insert(newLines);
          if (lErr) throw lErr;
          if (newAudits.length > 0) {
            const { error: aErr } = await supabase.from('journal_audit_log').insert(newAudits);
            if (aErr) console.warn('[livro-diario] Reversal audit insert warning:', aErr);
          }

          closeModals();
          await loadAllData();
          showToast(lt('livroDiario.toasts.reversed', {}, locale), 'success');
          renderTabContent();
        } catch (err) {
          console.error('[livro-diario] Reversal error:', err);
          if (errEl) {
            errEl.textContent = err?.message || ot('common.unknownError', {}, locale);
            errEl.style.display = 'block';
          }
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    const audOverlay = document.getElementById('modal-audit-overlay');
    if (audOverlay && auditModalEntry) {
      detachModalDialog = bindDialogAccessibility(audOverlay, closeModals);
      document.getElementById('btn-close-audit-modal')?.addEventListener('click', closeModals);
      audOverlay.addEventListener('click', (ev) => {
        if (ev.target === audOverlay) closeModals();
      });
    }
  }

  function renderModalsHost() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const host = document.getElementById('ledger-modal-host');
    if (!host) return;
    host.innerHTML = renderModals(locale, intlLocale);
    bindModalEvents();
  }

  function bindSimpleEvents() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);

    const updatePreview = () => {
      const strip = document.getElementById('simple-preview-strip');
      const txt = document.getElementById('simple-preview-text');
      const p = computeSimplePreviewText(locale, intlLocale);
      if (strip && txt) {
        txt.textContent = p;
        strip.style.display = p ? '' : 'none';
      }
    };

    document.querySelectorAll('[data-simple-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextKind = btn.dataset.simpleKind;
        if (!nextKind || nextKind === simpleState.kind) return;
        simpleState.kind = nextKind;
        simpleState.categoryCode = defaultCategoryForKind(nextKind);
        if (nextKind === 'expense') {
          const rulePct = getApportionmentForAccount(simpleState.categoryCode);
          simpleState.apportionmentPct = rulePct !== null ? String(rulePct) : '100';
          simpleState.taxClass = 'taxable';
        } else if (nextKind === 'income') {
          simpleState.taxClass = String(perfil?.consumption_tax_method || 'exempt') === 'exempt' ? 'out_of_scope' : 'taxable';
        }
        renderTabContent();
      });
    });

    document.getElementById('simple-date')?.addEventListener('change', (e) => {
      simpleState.date = e.target.value;
    });
    document.getElementById('simple-amount')?.addEventListener('input', (e) => {
      simpleState.amount = e.target.value;
      updatePreview();
    });
    document.getElementById('simple-category')?.addEventListener('change', (e) => {
      simpleState.categoryCode = e.target.value;
      if (simpleState.kind === 'expense') {
        const rulePct = getApportionmentForAccount(simpleState.categoryCode);
        if (rulePct !== null) {
          simpleState.apportionmentPct = String(rulePct);
          const apInput = document.getElementById('simple-apportionment');
          if (apInput) apInput.value = simpleState.apportionmentPct;
        }
      }
      updatePreview();
    });
    document.getElementById('simple-payment')?.addEventListener('change', (e) => {
      simpleState.paymentAccountCode = e.target.value;
      updatePreview();
    });
    document.getElementById('simple-apportionment')?.addEventListener('input', (e) => {
      simpleState.apportionmentPct = e.target.value;
      updatePreview();
    });
    document.getElementById('simple-tax-class')?.addEventListener('change', (e) => {
      simpleState.taxClass = e.target.value;
    });
    document.getElementById('simple-tax-rate')?.addEventListener('change', (e) => {
      simpleState.taxRate = e.target.value;
    });
    document.getElementById('simple-vendor')?.addEventListener('input', (e) => {
      simpleState.vendorName = e.target.value;
    });
    document.getElementById('simple-description')?.addEventListener('input', (e) => {
      simpleState.description = e.target.value;
    });
    document.getElementById('simple-invoice')?.addEventListener('input', (e) => {
      simpleState.invoiceNumber = e.target.value;
    });

    document.getElementById('form-simple-entry')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (isSubmitting || migrationMissing) return;
      const amt = Math.round(toFiniteNumber(simpleState.amount, 0));
      if (amt <= 0) {
        showToast(lt('livroDiario.warnings.unbalancedError', {}, locale), 'error');
        return;
      }

      isSubmitting = true;
      const btn = document.getElementById('btn-submit-simple');
      if (btn) btn.disabled = true;

      try {
        const res = createSimpleTransaction({
          kind: simpleState.kind,
          date: simpleState.date,
          amount: amt,
          categoryCode: simpleState.categoryCode,
          paymentAccountCode: simpleState.paymentAccountCode,
          apportionmentRatio: simpleState.kind === 'expense' ? toFiniteNumber(simpleState.apportionmentPct, 100) : null,
          description: simpleState.description || lt(`livroDiario.kinds.${simpleState.kind}`, {}, locale),
          vendorName: simpleState.vendorName,
          invoiceNumber: simpleState.invoiceNumber,
          taxClass: simpleState.kind === 'income' || simpleState.kind === 'expense' ? simpleState.taxClass : 'out_of_scope',
          taxRate: simpleState.taxClass === 'taxable' ? toFiniteNumber(simpleState.taxRate, 0.10) : 0,
          usuarioId: user.id,
          actorId: user.id,
          fiscalSettings,
          existingEntries: entries,
          knownAccounts: allAccounts,
        });

        if (!res.ok) {
          throw new Error((res.errors || []).join('; '));
        }

        const saved = await persistNewEntry(res.entry, res.lines, res.auditRecord);
        entries.push(saved.entry);
        if (saved.auditRecord) auditLog.unshift(saved.auditRecord);

        simpleState.amount = '';
        simpleState.description = '';
        simpleState.vendorName = '';
        simpleState.invoiceNumber = '';
        showToast(lt('livroDiario.toasts.saved', {}, locale), 'success');
        renderTabContent();
      } catch (err) {
        console.error('[livro-diario] Simple entry error:', err);
        showToast(lt('livroDiario.toasts.error', { msg: err?.message || ot('common.unknownError', {}, locale) }, locale), 'error', 5000);
      } finally {
        isSubmitting = false;
        if (btn) btn.disabled = false;
      }
    });
  }

  function bindCompoundEvents() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);

    const refreshBalanceUi = () => {
      const totals = calcCompoundTotals();
      const dEl = document.getElementById('cmp-total-debit');
      const cEl = document.getElementById('cmp-total-credit');
      const dfEl = document.getElementById('cmp-total-diff');
      const bEl = document.getElementById('cmp-balance-badge');
      const sBtn = document.getElementById('btn-submit-compound');
      if (dEl) dEl.textContent = formatYen(totals.debit, intlLocale);
      if (cEl) cEl.textContent = formatYen(totals.credit, intlLocale);
      if (dfEl) dfEl.textContent = formatYen(Math.abs(totals.diff), intlLocale);
      if (bEl) {
        bEl.innerHTML = totals.isBalanced
          ? `<span class="fiscal-badge fiscal-badge-success">${escapeHtml(lt('livroDiario.status.balanced', {}, locale))}</span>`
          : `<span class="fiscal-badge fiscal-badge-error">${escapeHtml(lt('livroDiario.status.unbalanced', { diff: Math.abs(totals.diff).toLocaleString(intlLocale) }, locale))}</span>`;
      }
      if (sBtn) sBtn.disabled = !totals.isBalanced || isSubmitting || migrationMissing || Boolean(fiscalSettings?.locked_at);
    };

    document.getElementById('cmp-date')?.addEventListener('change', (e) => { compoundMeta.date = e.target.value; });
    document.getElementById('cmp-vendor')?.addEventListener('input', (e) => { compoundMeta.vendorName = e.target.value; });
    document.getElementById('cmp-invoice')?.addEventListener('input', (e) => { compoundMeta.invoiceNumber = e.target.value; });
    document.getElementById('cmp-desc')?.addEventListener('input', (e) => { compoundMeta.description = e.target.value; });

    document.querySelectorAll('.cmp-side').forEach((el) => {
      el.addEventListener('change', (e) => {
        compoundLines[Number(e.target.dataset.idx)].side = e.target.value;
        refreshBalanceUi();
      });
    });
    document.querySelectorAll('.cmp-account').forEach((el) => {
      el.addEventListener('change', (e) => {
        compoundLines[Number(e.target.dataset.idx)].account_code = e.target.value;
      });
    });
    document.querySelectorAll('.cmp-amount').forEach((el) => {
      el.addEventListener('input', (e) => {
        compoundLines[Number(e.target.dataset.idx)].amount = e.target.value;
        refreshBalanceUi();
      });
    });
    document.querySelectorAll('.cmp-tax').forEach((el) => {
      el.addEventListener('change', (e) => {
        compoundLines[Number(e.target.dataset.idx)].tax_class = e.target.value;
      });
    });
    document.querySelectorAll('.cmp-memo').forEach((el) => {
      el.addEventListener('input', (e) => {
        compoundLines[Number(e.target.dataset.idx)].memo = e.target.value;
      });
    });
    document.querySelectorAll('.cmp-remove-line').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        if (compoundLines.length > 2) {
          compoundLines.splice(idx, 1);
          renderTabContent();
        }
      });
    });
    document.getElementById('btn-cmp-add-line')?.addEventListener('click', () => {
      compoundLines.push({ side: 'debit', account_code: '610', amount: '', tax_class: 'taxable', memo: '' });
      renderTabContent();
    });

    document.getElementById('form-compound-entry')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (isSubmitting || migrationMissing) return;

      const parsedLines = compoundLines.map((l) => ({
        side: l.side,
        account_code: l.account_code,
        amount: Math.round(toFiniteNumber(l.amount, 0)),
        tax_class: l.tax_class,
        memo: l.memo,
      }));
      const check = validateBalancedLines(parsedLines, { knownAccounts: allAccounts });
      if (!check.ok) {
        showToast(lt('livroDiario.warnings.unbalancedError', {}, locale), 'error');
        return;
      }

      isSubmitting = true;
      refreshBalanceUi();

      try {
        const res = createJournalEntry({
          entry: {
            usuario_id: user.id,
            tx_date: compoundMeta.date,
            description: compoundMeta.description || lt('livroDiario.tabs.compound', {}, locale),
            vendor_name: compoundMeta.vendorName,
            invoice_number: compoundMeta.invoiceNumber,
            doc_type: 'compound_entry',
          },
          lines: parsedLines,
          fiscalSettings,
          actorId: user.id,
          existingEntries: entries,
          knownAccounts: allAccounts,
        });
        if (!res.ok) throw new Error((res.errors || []).join('; '));

        const saved = await persistNewEntry(res.entry, res.lines, res.auditRecord);
        entries.push(saved.entry);
        if (saved.auditRecord) auditLog.unshift(saved.auditRecord);

        compoundMeta.description = '';
        compoundMeta.vendorName = '';
        compoundMeta.invoiceNumber = '';
        compoundLines = [
          { side: 'debit', account_code: '610', amount: '', tax_class: 'taxable', memo: '' },
          { side: 'credit', account_code: '102', amount: '', tax_class: 'out_of_scope', memo: '' },
        ];
        showToast(lt('livroDiario.toasts.saved', {}, locale), 'success');
        renderTabContent();
      } catch (err) {
        console.error('[livro-diario] Compound entry error:', err);
        showToast(lt('livroDiario.toasts.error', { msg: err?.message || ot('common.unknownError', {}, locale) }, locale), 'error', 5000);
      } finally {
        isSubmitting = false;
        refreshBalanceUi();
      }
    });
  }

  function bindJournalRowEvents() {
    document.querySelectorAll('.btn-open-reverse').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        reversalModalEntry = entries.find((e) => String(e.id) === String(id)) || null;
        auditModalEntry = null;
        renderModalsHost();
      });
    });

    document.querySelectorAll('.btn-open-audit').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        auditModalEntry = entries.find((e) => String(e.id) === String(id)) || null;
        reversalModalEntry = null;
        renderModalsHost();
      });
    });

    document.querySelectorAll('.btn-delete-entry').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const locale = getLocale();
        const id = btn.dataset.id;
        const target = entries.find((e) => String(e.id) === String(id));
        if (!target) return;

        const attempt = attemptDeleteEntry({
          entry: target,
          lines: target.lines || [],
          excellentMode: Boolean(fiscalSettings?.excellent_electronic_books_enabled),
          locked: Boolean(fiscalSettings?.locked_at),
          fiscalSettings,
          reason: 'User attempted delete from 仕訳帳',
          actorId: user.id,
        });

        if (attempt.blocked) {
          if (attempt.auditRecord) {
            const remap = createUuidRemapper();
            const dbAudit = toDbAuditRow(attempt.auditRecord, remap, user.id);
            const { error: aErr } = await supabase.from('journal_audit_log').insert(dbAudit);
            if (!aErr) auditLog.unshift(dbAudit);
          }
          showToast(lt('livroDiario.toasts.deleteBlocked', {}, locale), 'warning', 4500);
          return;
        }

        const ok = window.confirm(loc(
          `Excluir definitivamente o lançamento #${target.entry_no}?`,
          `仕訳 #${target.entry_no} を削除しますか？`,
          `Permanently delete entry #${target.entry_no}?`,
          `¿Eliminar definitivamente el asiento #${target.entry_no}?`,
          locale
        ));
        if (!ok) return;

        const { error } = await supabase.from('journal_entries').delete().eq('id', target.id);
        if (error) {
          showToast(lt('livroDiario.toasts.error', { msg: error.message }, locale), 'error');
          return;
        }
        entries = entries.filter((e) => String(e.id) !== String(target.id));
        renderTabContent();
      });
    });
  }

  function refreshJournalTableOnly() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const card = document.getElementById('journal-table-card');
    if (!card) return;
    card.innerHTML = renderJournalTableHtml(locale, intlLocale);
    bindJournalRowEvents();
  }

  function bindJournalEvents() {
    document.getElementById('jf-from')?.addEventListener('change', (e) => { filters.from = e.target.value; refreshJournalTableOnly(); });
    document.getElementById('jf-to')?.addEventListener('change', (e) => { filters.to = e.target.value; refreshJournalTableOnly(); });
    document.getElementById('jf-min')?.addEventListener('input', (e) => { filters.min = e.target.value; refreshJournalTableOnly(); });
    document.getElementById('jf-max')?.addEventListener('input', (e) => { filters.max = e.target.value; refreshJournalTableOnly(); });
    document.getElementById('jf-query')?.addEventListener('input', (e) => { filters.query = e.target.value; refreshJournalTableOnly(); });
    document.getElementById('jf-account')?.addEventListener('change', (e) => { filters.accountCode = e.target.value; refreshJournalTableOnly(); });
    document.getElementById('jf-status')?.addEventListener('change', (e) => { filters.status = e.target.value; refreshJournalTableOnly(); });
    document.getElementById('jf-include-rev')?.addEventListener('change', (e) => { filters.includeReversed = e.target.checked; refreshJournalTableOnly(); });

    document.getElementById('btn-clear-jfilters')?.addEventListener('click', () => {
      filters = { from: '', to: '', min: '', max: '', query: '', accountCode: '', status: 'all', includeReversed: true };
      renderTabContent();
    });

    bindJournalRowEvents();
  }

  function bindGeneralLedgerEvents() {
    document.getElementById('gl-account-select')?.addEventListener('change', (e) => {
      glAccountCode = e.target.value;
      renderTabContent();
    });
  }

  function renderTabContent() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const el = document.getElementById('ledger-tab-content');
    if (!el) return;

    if (activeTab === 'simple') {
      el.innerHTML = renderSimpleTab(locale, intlLocale);
      bindSimpleEvents();
    } else if (activeTab === 'compound') {
      el.innerHTML = renderCompoundTab(locale, intlLocale);
      bindCompoundEvents();
    } else if (activeTab === 'journal') {
      el.innerHTML = renderJournalTab(locale, intlLocale);
      bindJournalEvents();
    } else if (activeTab === 'generalLedger') {
      el.innerHTML = renderGeneralLedgerTab(locale, intlLocale);
      bindGeneralLedgerEvents();
    } else {
      el.innerHTML = renderTrialBalanceTab(locale, intlLocale);
    }

    renderModalsHost();
  }

  async function renderPage() {
    const locale = getLocale();
    await loadAllData();
    simpleState.date = todayIso(selectedYear);
    compoundMeta.date = todayIso(selectedYear);

    const years = [];
    for (let y = currentYear + 1; y >= currentYear - 4; y--) {
      years.push(`<option value="${y}" ${y === selectedYear ? 'selected' : ''}>${locale === 'jp' ? `${y}年` : y}</option>`);
    }

    const tabs = [
      { id: 'simple', label: lt('livroDiario.tabs.simple', {}, locale) },
      { id: 'compound', label: lt('livroDiario.tabs.compound', {}, locale) },
      { id: 'journal', label: lt('livroDiario.tabs.journal', {}, locale) },
      { id: 'generalLedger', label: lt('livroDiario.tabs.generalLedger', {}, locale) },
      { id: 'trialBalance', label: lt('livroDiario.tabs.trialBalance', {}, locale) },
    ];

    app.innerHTML = `
      <div class="dashboard-layout">
        ${renderSidebar('livro-diario')}
        <main class="main-content">
          <div class="page-container">
            <div class="page-header">
              <div>
                <h1>${escapeHtml(lt('livroDiario.title', {}, locale))}</h1>
                <p>${escapeHtml(lt('livroDiario.subtitle', {}, locale))}</p>
              </div>
              <div class="page-header-actions" style="flex-wrap:wrap;">
                ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
                <div class="selector-group">
                  <label for="sel-year-ledger">${escapeHtml(ot('common.fiscalYear', {}, locale))}</label>
                  <select id="sel-year-ledger">${years.join('')}</select>
                </div>
                <button type="button" class="btn btn-outline btn-sm" id="btn-export-yayoi" ${migrationMissing ? 'disabled' : ''}>
                  ${escapeHtml(lt('livroDiario.actions.exportYayoiCsv', {}, locale))}
                </button>
                <button type="button" class="btn btn-primary" id="btn-ledger-sync" ${isSyncing || migrationMissing ? 'disabled' : ''}>
                  ${escapeHtml(isSyncing ? lt('livroDiario.actions.syncing', {}, locale) : lt('livroDiario.actions.syncFromV2', {}, locale))}
                </button>
              </div>
            </div>

            ${migrationMissing ? `
              <div class="ledger-status-banner is-warn" role="alert">
                <span>⚠️</span>
                <div>${escapeHtml(lt('livroDiario.warnings.migrationPending', {}, locale))}</div>
              </div>
            ` : ''}

            ${loadErrorMsg ? `
              <div class="ledger-status-banner is-danger" role="alert">
                <span>⚠️</span>
                <div>${escapeHtml(loadErrorMsg)}</div>
              </div>
            ` : ''}

            ${fiscalSettings?.locked_at ? `
              <div class="ledger-status-banner is-danger">
                <span>🔒</span>
                <div>${escapeHtml(lt('livroDiario.warnings.yearLocked', {}, locale))}</div>
              </div>
            ` : (fiscalSettings?.excellent_electronic_books_enabled ? `
              <div class="ledger-status-banner is-info">
                <span>🛡️</span>
                <div>${escapeHtml(lt('livroDiario.warnings.excellentModeActive', {}, locale))}</div>
              </div>
            ` : '')}

            <div class="tax-tabs" role="tablist">
              ${tabs.map((tab) => `
                <button type="button" role="tab" class="tax-tab ${activeTab === tab.id ? 'tax-tab-active' : ''}" data-ledger-tab="${tab.id}" aria-selected="${activeTab === tab.id}">
                  ${escapeHtml(tab.label)}
                </button>
              `).join('')}
            </div>

            <div id="ledger-tab-content"></div>
            <div id="ledger-modal-host"></div>
          </div>
        </main>
      </div>
    `;

    bindSidebarEvents(() => renderPage());

    document.getElementById('sel-year-ledger')?.addEventListener('change', (e) => {
      selectedYear = Number(e.target.value) || currentYear;
      renderPage();
    });
    document.getElementById('btn-ledger-sync')?.addEventListener('click', handleSyncFromV2);
    document.getElementById('btn-export-yayoi')?.addEventListener('click', handleExportYayoiCsv);

    document.querySelectorAll('[data-ledger-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.ledgerTab;
        document.querySelectorAll('[data-ledger-tab]').forEach((b) => {
          const active = b.dataset.ledgerTab === activeTab;
          b.classList.toggle('tax-tab-active', active);
          b.setAttribute('aria-selected', String(active));
        });
        renderTabContent();
      });
    });

    renderTabContent();
  }

  await renderPage();
}
