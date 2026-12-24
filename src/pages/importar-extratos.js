/**
 * AIスマート取引取込 (Smart Bank & Card CSV Import Wizard — V3)
 * 3-step wizard: Upload & Map (UTF-8 / Shift-JIS) -> AI Review & Dedup -> Confirm & Learn
 */

import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { getLocale, getIntlLocale, renderLangSwitcher } from '../i18n.js';
import { lt } from '../locales/ledger-i18n.js';
import { ot } from '../locales/ops-i18n.js';
import {
  CSV_PRESETS,
  decodeCsvBuffer,
  parseCsvRows,
  detectCsvPreset,
  normalizeTransactions,
} from '../ledger/csv-importer.js';
import {
  normalizeMerchantPattern,
  buildOrUpdateMerchantRule,
  suggestAccountsForBatch,
} from '../ledger/merchant-learning.js';
import {
  DEFAULT_ACCOUNT_CODES,
  SYSTEM_ACCOUNTS,
  getAccountByCode,
  getAccountsByGroup,
  mergeWithCustomAccounts,
  accountCodeToNtaCode,
} from '../ledger/chart-of-accounts.js';
import { createJournalEntry } from '../ledger/journal-engine.js';
import { toFiniteNumber } from '../tax/rules-jp.js';

const MIXED_APPORTIONMENT_CODES = new Set(['603', '605', '608', '614', '615']);
const PAYMENT_ACCOUNT_CODES = ['102', '202', '101', '205', '201'];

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

function getAccountLabel(acct, locale) {
  if (!acct) return '';
  const code = String(acct.code || '');
  const nta = acct.ntaLine || accountCodeToNtaCode(code);
  if (nta) {
    const jp = ot(`ntaCategories.${nta}.nome`, {}, locale);
    const desc = ot(`ntaCategories.${nta}.descricao`, {}, locale);
    if (locale === 'jp') return `${code} ${jp}`;
    return `${code} ${desc !== `ntaCategories.${nta}.descricao` ? `${desc} (${jp})` : acct.nameJp}`;
  }
  const translated = lt(`accounts.${code}`, {}, locale);
  if (translated && translated !== `accounts.${code}`) {
    return `${code} ${translated}`;
  }
  return `${code} ${acct.nameJp || ''}`.trim();
}

function renderAccountOptions(accounts, selectedCode, locale) {
  const grouped = getAccountsByGroup(accounts);
  const groups = ['expense', 'revenue', 'asset', 'liability', 'equity'];
  return groups
    .map((g) => {
      const list = grouped[g] || [];
      if (list.length === 0) return '';
      const groupLabel = lt(`accounts.groups.${g}`, {}, locale);
      const opts = list
        .map((acct) => {
          const sel = String(acct.code) === String(selectedCode) ? ' selected' : '';
          return `<option value="${escapeHtml(acct.code)}"${sel}>${escapeHtml(getAccountLabel(acct, locale))}</option>`;
        })
        .join('');
      return `<optgroup label="${escapeHtml(groupLabel)}">${opts}</optgroup>`;
    })
    .join('');
}

function renderPaymentOptions(accounts, selectedCode, locale) {
  return PAYMENT_ACCOUNT_CODES.map((code) => {
    const acct = getAccountByCode(code, accounts) || { code, nameJp: code };
    const sel = String(code) === String(selectedCode) ? ' selected' : '';
    return `<option value="${escapeHtml(code)}"${sel}>${escapeHtml(getAccountLabel(acct, locale))}</option>`;
  }).join('');
}

function injectStyles() {
  if (document.getElementById('v3-importar-styles')) return;
  const style = document.createElement('style');
  style.id = 'v3-importar-styles';
  style.textContent = `
    .imp-wizard-bar {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      margin-bottom: 1.25rem;
      flex-wrap: wrap;
    }
    .imp-step-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.48rem 0.9rem;
      border-radius: 999px;
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface);
      color: var(--color-text-muted);
      font-size: 0.85rem;
      font-weight: 600;
      transition: all 0.16s ease;
    }
    .imp-step-pill.is-active {
      background: var(--color-primary);
      border-color: var(--color-primary);
      color: #ffffff;
    }
    .imp-step-pill.is-done {
      background: var(--color-success-bg);
      border-color: var(--color-success-border);
      color: var(--color-success);
    }
    .imp-step-num {
      width: 22px;
      height: 22px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 0.76rem;
      font-weight: 700;
      background: rgba(15, 23, 42, 0.08);
    }
    .imp-step-pill.is-active .imp-step-num {
      background: rgba(255, 255, 255, 0.25);
      color: #ffffff;
    }
    .imp-step-pill.is-done .imp-step-num {
      background: var(--color-success);
      color: #ffffff;
    }
    .imp-dropzone {
      border: 2px dashed var(--color-border-subtle);
      border-radius: 14px;
      padding: 2rem 1.25rem;
      text-align: center;
      background: var(--color-surface-subtle);
      cursor: pointer;
      transition: border-color 0.18s ease, background 0.18s ease;
    }
    .imp-dropzone:hover, .imp-dropzone.is-dragover {
      border-color: var(--color-primary);
      background: var(--color-primary-50);
    }
    .imp-dropzone h3 {
      margin: 0.5rem 0 0.25rem;
      font-size: 1.05rem;
      color: var(--color-text);
    }
    .imp-dropzone p {
      margin: 0 0 1rem;
      font-size: 0.87rem;
      color: var(--color-text-muted);
    }
    .imp-controls-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
      gap: 0.9rem;
      margin-top: 1.15rem;
    }
    .imp-field label {
      display: block;
      font-size: 0.78rem;
      font-weight: 600;
      color: var(--color-text-secondary);
      margin-bottom: 0.32rem;
    }
    .imp-field select, .imp-field input[type="text"], .imp-field input[type="number"] {
      width: 100%;
      min-width: 0;
      padding: 0.5rem 0.65rem;
      border-radius: 9px;
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface-solid);
      color: var(--color-text);
      font-size: 0.86rem;
    }
    .imp-kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr));
      gap: 0.75rem;
      margin-bottom: 1rem;
    }
    .imp-kpi {
      background: var(--color-surface);
      border: 1px solid var(--color-border-subtle);
      border-radius: 12px;
      padding: 0.75rem 0.9rem;
    }
    .imp-kpi-label {
      font-size: 0.74rem;
      color: var(--color-text-muted);
      font-weight: 600;
    }
    .imp-kpi-val {
      font-size: 1.3rem;
      font-weight: 700;
      color: var(--color-text);
      margin-top: 0.15rem;
      font-variant-numeric: tabular-nums;
    }
    .imp-kpi.kpi-rule .imp-kpi-val { color: var(--color-success); }
    .imp-kpi.kpi-ai .imp-kpi-val { color: var(--color-info); }
    .imp-kpi.kpi-manual .imp-kpi-val { color: var(--color-warning); }
    .imp-badge {
      display: inline-flex;
      align-items: center;
      gap: 0.28rem;
      padding: 0.18rem 0.52rem;
      border-radius: 999px;
      font-size: 0.72rem;
      font-weight: 700;
      white-space: nowrap;
      border: 1px solid transparent;
    }
    .imp-badge-rule {
      background: var(--color-success-bg);
      color: var(--color-success);
      border-color: var(--color-success-border);
    }
    .imp-badge-ai {
      background: var(--color-info-bg);
      color: var(--color-info);
      border-color: var(--color-info-border);
    }
    .imp-badge-manual {
      background: var(--color-warning-bg);
      color: var(--color-warning);
      border-color: var(--color-warning-border);
    }
    .imp-badge-duplicate {
      background: var(--color-surface-subtle);
      color: var(--color-text-muted);
      border-color: var(--color-border-subtle);
    }
    .imp-badge-ignored {
      background: rgba(100, 116, 139, 0.12);
      color: var(--color-text-muted);
      border-color: var(--color-border-subtle);
    }
    .imp-dir-in {
      color: var(--color-success);
      font-weight: 700;
      font-size: 0.74rem;
    }
    .imp-dir-out {
      color: var(--color-text-secondary);
      font-weight: 700;
      font-size: 0.74rem;
    }
    .imp-banner {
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
    .imp-banner-info {
      border-color: var(--color-info-border);
      background: var(--color-info-bg);
      color: var(--color-info);
    }
    .imp-review-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.83rem;
      min-width: 820px;
    }
    .imp-review-table th, .imp-review-table td {
      padding: 0.58rem 0.55rem;
      border-bottom: 1px solid var(--color-border-subtle);
      vertical-align: middle;
      text-align: left;
    }
    .imp-review-table th {
      font-size: 0.74rem;
      font-weight: 700;
      color: var(--color-text-muted);
      background: var(--color-surface-subtle);
      white-space: nowrap;
    }
    .imp-review-table tr.is-dup {
      opacity: 0.58;
    }
    .imp-review-table tr.is-ignored {
      opacity: 0.52;
      text-decoration: line-through;
    }
    .imp-review-table select {
      min-width: 155px;
      max-width: 215px;
      padding: 0.34rem 0.45rem;
      border-radius: 7px;
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface-solid);
      color: var(--color-text);
      font-size: 0.79rem;
    }
    .imp-ratio-input {
      width: 64px;
      padding: 0.32rem 0.4rem;
      border-radius: 7px;
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface-solid);
      color: var(--color-text);
      font-size: 0.79rem;
      text-align: right;
    }
    .imp-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      flex-wrap: wrap;
      margin-bottom: 0.85rem;
    }
    .imp-filter-pills {
      display: flex;
      gap: 0.35rem;
      flex-wrap: wrap;
    }
    .imp-filter-pill {
      padding: 0.3rem 0.65rem;
      border-radius: 999px;
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface);
      color: var(--color-text-secondary);
      font-size: 0.76rem;
      font-weight: 600;
      cursor: pointer;
    }
    .imp-filter-pill.is-active {
      background: var(--color-primary);
      border-color: var(--color-primary);
      color: #ffffff;
    }
    .imp-preview-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.8rem;
      min-width: 520px;
    }
    .imp-preview-table th, .imp-preview-table td {
      padding: 0.45rem 0.55rem;
      border: 1px solid var(--color-border-subtle);
      text-align: left;
      max-width: 240px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .imp-preview-table th {
      background: var(--color-surface-subtle);
      color: var(--color-text-secondary);
      font-weight: 700;
    }
    .imp-summary-box {
      max-width: 620px;
      margin: 0.5rem auto;
      padding: 1.75rem;
      border-radius: 16px;
      border: 1px solid var(--color-success-border);
      background: var(--color-surface);
      text-align: center;
    }
    .imp-summary-stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 0.75rem;
      margin: 1.25rem 0;
    }
    .imp-action-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      flex-wrap: wrap;
      margin-top: 1.1rem;
      padding-top: 0.9rem;
      border-top: 1px solid var(--color-border-subtle);
    }
    .imp-subtext {
      font-size: 0.73rem;
      color: var(--color-text-muted);
      margin-top: 0.15rem;
    }
    .imp-num {
      text-align: right !important;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .imp-warn-text {
      color: var(--color-warning);
      font-size: 0.78rem;
      font-weight: 600;
      margin-top: 0.45rem;
    }
  `;
  document.head.appendChild(style);
}

export async function renderImportarExtratos(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    navigate('/login');
    return;
  }

  injectStyles();

  // State
  let step = 1; // 1 = upload, 2 = review, 3 = done
  let migrationMissing = false;
  let perfil = {};
  let accounts = [...SYSTEM_ACCOUNTS];
  let merchantRules = [];
  let existingFingerprints = new Set();
  let fiscalSettingsByYear = new Map();

  // Upload state
  let fileName = '';
  let rawBuffer = null;
  let encodingHint = 'auto';
  let detectedEncoding = '';
  let bomStripped = false;
  let parsedRows = [];
  let hasHeader = true;
  let selectedPreset = 'auto';
  let detectedPresetInfo = null;
  let mapping = {
    dateIndex: 0,
    descriptionIndex: 1,
    amountIndex: -1,
    outAmountIndex: -1,
    inAmountIndex: -1,
    sourceType: 'bank',
    defaultDirection: null,
  };
  let paymentAccountCode = DEFAULT_ACCOUNT_CODES.BANK;
  let isAnalyzing = false;
  let isImporting = false;

  // Review state
  let reviewRows = [];
  let reviewFilter = 'all';
  let reviewSearch = '';
  let learnRules = true;

  // Summary state
  let importSummary = {
    importedCount: 0,
    duplicatesSkipped: 0,
    ignoredCount: 0,
    rulesLearned: 0,
    errors: [],
  };

  const rulesStorageKey = () => `keiro_v3_merchant_rules_${user.id}`;
  const importedTxStorageKey = () => `keiro_v3_imported_txs_${user.id}`;
  const entriesStorageKey = (year) => `keiro_v3_journal_entries_${user.id}_${year}`;
  const auditStorageKey = () => `keiro_v3_journal_audit_${user.id}`;

  async function loadInitialData() {
    const [perfilRes, acctRes, rulesRes, importedRes] = await Promise.allSettled([
      supabase.from('perfil_usuario').select('gemini_api_key, ano_fiscal_atual, consumption_tax_method, regime_declaracao').eq('id', user.id).maybeSingle(),
      supabase.from('chart_of_accounts').select('*').or(`is_system.eq.true,usuario_id.eq.${user.id}`),
      supabase.from('merchant_rules').select('*').eq('usuario_id', user.id),
      supabase.from('imported_transactions').select('fingerprint_sha256').eq('usuario_id', user.id),
    ]);

    if (perfilRes.status === 'fulfilled' && !perfilRes.value.error && perfilRes.value.data) {
      perfil = perfilRes.value.data;
    }

    if (acctRes.status === 'fulfilled' && !acctRes.value.error && Array.isArray(acctRes.value.data)) {
      accounts = mergeWithCustomAccounts(acctRes.value.data.filter((a) => !a.is_system));
    } else if (acctRes.status === 'fulfilled' && isMissingV3Error(acctRes.value.error)) {
      migrationMissing = true;
    }

    const localRules = readJsonStorage(rulesStorageKey(), []);
    if (rulesRes.status === 'fulfilled' && !rulesRes.value.error) {
      merchantRules = Array.isArray(rulesRes.value.data) ? rulesRes.value.data : [];
    } else {
      if (rulesRes.status === 'fulfilled' && isMissingV3Error(rulesRes.value.error)) {
        migrationMissing = true;
      }
      merchantRules = Array.isArray(localRules) ? localRules : [];
    }

    const localImported = readJsonStorage(importedTxStorageKey(), []);
    existingFingerprints = new Set();
    if (importedRes.status === 'fulfilled' && !importedRes.value.error) {
      for (const row of importedRes.value.data || []) {
        if (row.fingerprint_sha256) existingFingerprints.add(row.fingerprint_sha256);
      }
    } else {
      if (importedRes.status === 'fulfilled' && isMissingV3Error(importedRes.value.error)) {
        migrationMissing = true;
      }
      for (const row of Array.isArray(localImported) ? localImported : []) {
        if (row?.fingerprint_sha256) existingFingerprints.add(row.fingerprint_sha256);
      }
    }
  }

  function decodeAndParseCurrentBuffer(resetPreset = false) {
    if (!rawBuffer) {
      parsedRows = [];
      detectedEncoding = '';
      bomStripped = false;
      return;
    }
    const decoded = decodeCsvBuffer(rawBuffer, encodingHint);
    detectedEncoding = decoded.encoding;
    bomStripped = decoded.bomStripped;
    parsedRows = parseCsvRows(decoded.text);

    if (parsedRows.length === 0) return;

    const headers = hasHeader ? parsedRows[0] : parsedRows[0].map((_, idx) => `Col ${idx + 1}`);
    if (resetPreset || selectedPreset === 'auto') {
      detectedPresetInfo = detectCsvPreset(headers);
      mapping = { ...detectedPresetInfo.mapping };
      if (detectedPresetInfo.preset?.sourceType === 'card') {
        paymentAccountCode = DEFAULT_ACCOUNT_CODES.UNPAID;
      } else {
        paymentAccountCode = DEFAULT_ACCOUNT_CODES.BANK;
      }
    } else {
      applyPresetMapping(selectedPreset, headers);
    }
  }

  function applyPresetMapping(presetId, headers) {
    const preset = CSV_PRESETS[presetId] || CSV_PRESETS.generic;
    detectedPresetInfo = detectCsvPreset(headers);
    if (presetId === 'generic') {
      mapping = {
        ...detectedPresetInfo.mapping,
        sourceType: 'bank',
        defaultDirection: null,
      };
      return;
    }
    // Re-score headers specifically for chosen preset
    const norm = (v) => String(v ?? '').normalize('NFKC').replace(/\s+/g, '').trim().toLowerCase();
    const hNorm = headers.map(norm);
    const findIdx = (cands = []) => {
      for (const c of cands) {
        const idx = hNorm.findIndex((h) => h === norm(c));
        if (idx !== -1) return idx;
      }
      for (const c of cands) {
        const nc = norm(c);
        if (!nc) continue;
        const idx = hNorm.findIndex((h) => h.includes(nc));
        if (idx !== -1) return idx;
      }
      return -1;
    };
    mapping = {
      dateIndex: findIdx(preset.columns.date),
      descriptionIndex: findIdx(preset.columns.description),
      descriptionExtraIndexes: [],
      outAmountIndex: findIdx(preset.columns.outAmount),
      inAmountIndex: findIdx(preset.columns.inAmount),
      amountIndex: findIdx(preset.columns.amount),
      sourceType: preset.sourceType,
      defaultDirection: preset.defaultDirection,
    };
    if (preset.sourceType === 'card') {
      paymentAccountCode = DEFAULT_ACCOUNT_CODES.UNPAID;
    } else {
      paymentAccountCode = DEFAULT_ACCOUNT_CODES.BANK;
    }
  }

  function getHeaderLabels() {
    if (parsedRows.length === 0) return [];
    const maxCols = Math.max(...parsedRows.slice(0, 6).map((r) => r.length));
    const labels = [];
    for (let i = 0; i < maxCols; i++) {
      const h = hasHeader ? String(parsedRows[0]?.[i] ?? '').trim() : '';
      labels.push(h || `Col ${i + 1}`);
    }
    return labels;
  }

  function renderColSelect(id, currentVal, headers, allowNone = false) {
    const noneOpt = allowNone
      ? `<option value="-1"${currentVal < 0 ? ' selected' : ''}>—</option>`
      : '';
    const opts = headers
      .map((h, i) => `<option value="${i}"${currentVal === i ? ' selected' : ''}>#${i + 1}: ${escapeHtml(h)}</option>`)
      .join('');
    return `<select id="${escapeHtml(id)}">${noneOpt}${opts}</select>`;
  }

  function hasMojibakeWarning() {
    return parsedRows.slice(0, 6).some((row) => row.some((cell) => /\uFFFD/.test(String(cell || ''))));
  }

  async function runAnalysis() {
    if (parsedRows.length === 0) {
      showToast(loc('Selecione um arquivo CSV válido primeiro.', '有効なCSVファイルを選択してください。', 'Please select a valid CSV file first.', 'Selecciona un archivo CSV válido primero.'), true);
      return;
    }

    const locale = getLocale();
    isAnalyzing = true;
    renderView();

    try {
      const normalized = normalizeTransactions(parsedRows, mapping, {
        hasHeader,
        headerRowIndex: 0,
        sourceType: mapping.sourceType,
        defaultDirection: mapping.defaultDirection,
        skipZero: true,
      });

      if (normalized.length === 0) {
        showToast(
          loc(
            'Nenhuma transação válida encontrada com o mapeamento atual. Ajuste as colunas ou codificação.',
            '現在の列設定で有効な取引が見つかりませんでした。文字コードまたは列マッピングを確認してください。',
            'No valid transactions found with the current mapping. Adjust columns or encoding.',
            'No se encontraron transacciones válidas con el mapeo actual. Ajusta columnas o codificación.'
          ),
          true
        );
        isAnalyzing = false;
        renderView();
        return;
      }

      const fresh = [];
      const duplicates = [];
      const seenBatch = new Set();

      for (const tx of normalized) {
        if (existingFingerprints.has(tx.fingerprint) || seenBatch.has(tx.fingerprint)) {
          duplicates.push(tx);
        } else {
          seenBatch.add(tx.fingerprint);
          fresh.push(tx);
        }
      }

      const apiKey = String(perfil?.gemini_api_key || '').trim() || null;
      const aiResult = fresh.length > 0
        ? await suggestAccountsForBatch(fresh, merchantRules, {
            apiKey,
            locale,
            defaultPaymentAccount: paymentAccountCode,
          })
        : { suggestions: [], stats: { ruleHits: 0, aiHits: 0, manualFallbacks: 0, aiCalled: false } };

      const builtRows = aiResult.suggestions.map((s, idx) => ({
        rowId: `r_${idx}_${s.fingerprint.slice(0, 8)}`,
        ...s,
        accountCode: s.accountCode || (s.direction === 'in' ? '401' : '616'),
        counterAccountCode: s.counterAccountCode || paymentAccountCode,
        apportionmentPct: Math.round(
          Math.min(1, Math.max(0, toFiniteNumber(s.apportionmentRatio, 1))) * 100
        ),
        originalMatchSource: s.matchSource || 'manual',
        displaySource: s.matchSource || 'manual',
        isDuplicate: false,
        ignored: false,
        selected: true,
        userEdited: false,
      }));

      const dupRows = duplicates.map((tx, idx) => ({
        rowId: `d_${idx}_${tx.fingerprint.slice(0, 8)}`,
        ...tx,
        accountCode: tx.direction === 'in' ? '401' : '616',
        counterAccountCode: paymentAccountCode,
        apportionmentPct: 100,
        originalMatchSource: 'duplicate',
        displaySource: 'duplicate',
        matchSource: 'rule',
        reason: loc('Já importada anteriormente (SHA-256).', '取込済み（SHA-256重複）。', 'Already imported previously (SHA-256).', 'Ya importada previamente (SHA-256).'),
        isDuplicate: true,
        ignored: false,
        selected: false,
        userEdited: false,
      }));

      reviewRows = [...builtRows, ...dupRows];
      reviewFilter = 'all';
      reviewSearch = '';

      if (duplicates.length > 0) {
        showToast(lt('importar.toasts.duplicatesNotice', { count: duplicates.length }, locale));
      }

      step = 2;
    } catch (err) {
      showToast(lt('importar.toasts.parseError', { msg: err?.message || String(err) }, locale), true);
    } finally {
      isAnalyzing = false;
      renderView();
    }
  }

  async function ensureFiscalSettingsForYear(year) {
    if (fiscalSettingsByYear.has(year)) return fiscalSettingsByYear.get(year);
    try {
      const { data, error } = await supabase
        .from('fiscal_year_settings')
        .select('*')
        .eq('usuario_id', user.id)
        .eq('ano_fiscal', year)
        .maybeSingle();
      if (!error && data) {
        fiscalSettingsByYear.set(year, data);
        return data;
      }
      if (error && isMissingV3Error(error)) {
        migrationMissing = true;
      }
    } catch {
      // Fallback below
    }
    const local = readJsonStorage(`keiro_v3_fiscal_settings_${user.id}_${year}`, null);
    fiscalSettingsByYear.set(year, local || { ano_fiscal: year, excellent_electronic_books_enabled: false, locked_at: null });
    return fiscalSettingsByYear.get(year);
  }

  function buildJournalLinesForRow(row) {
    const gross = Math.abs(Math.round(toFiniteNumber(row.amount, 0)));
    const isIncoming = row.direction === 'in';
    const isCtExempt = String(perfil?.consumption_tax_method || 'exempt').toLowerCase() === 'exempt';
    const acctCode = String(row.accountCode || (isIncoming ? '401' : '616'));
    const counterCode = String(row.counterAccountCode || paymentAccountCode);
    const pct = Math.min(100, Math.max(0, Math.round(toFiniteNumber(row.apportionmentPct, 100))));
    const ratio = pct / 100;

    if (isIncoming) {
      const revTaxClass = isCtExempt || ['205', '103', '101', '102'].includes(acctCode) ? 'out_of_scope' : 'taxable';
      return [
        { account_code: counterCode, side: 'debit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0 },
        { account_code: acctCode, side: 'credit', amount: gross, tax_class: revTaxClass, tax_rate: revTaxClass === 'taxable' ? 0.10 : 0 },
      ];
    }

    // Outgoing expense or owner draw
    if (acctCode === DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS || pct === 0) {
      return [
        { account_code: DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS, side: 'debit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0, apportionment_ratio: 0 },
        { account_code: counterCode, side: 'credit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0 },
      ];
    }

    const lines = [];
    const businessShare = Math.round(gross * ratio);
    const personalShare = gross - businessShare;
    const acctObj = getAccountByCode(acctCode, accounts);
    const expTaxClass = isCtExempt ? 'out_of_scope' : (row.taxClass || acctObj?.defaultTaxClass || 'taxable');
    const normalizedTaxClass = ['taxable_10', 'taxable_purchase_10', 'taxable'].includes(expTaxClass)
      ? 'taxable'
      : (['taxable_8', 'taxable_purchase_8'].includes(expTaxClass) ? 'taxable' : expTaxClass);
    const expTaxRate = normalizedTaxClass === 'taxable'
      ? (String(expTaxClass).includes('8') ? 0.08 : 0.10)
      : 0;

    if (businessShare > 0) {
      lines.push({
        account_code: acctCode,
        side: 'debit',
        amount: businessShare,
        tax_class: normalizedTaxClass,
        tax_rate: expTaxRate,
        apportionment_ratio: ratio,
        memo: personalShare > 0 ? `家事按分 ${pct}%` : '',
      });
    }
    if (personalShare > 0) {
      lines.push({
        account_code: DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS,
        side: 'debit',
        amount: personalShare,
        tax_class: 'out_of_scope',
        tax_rate: 0,
        apportionment_ratio: Math.round((1 - ratio) * 10000) / 10000,
        memo: `家事分 ${100 - pct}% (事業主貸)`,
      });
    }
    lines.push({
      account_code: counterCode,
      side: 'credit',
      amount: gross,
      tax_class: 'out_of_scope',
      tax_rate: 0,
    });
    return lines;
  }

  async function confirmAndImport() {
    const locale = getLocale();
    const toApprove = reviewRows.filter((r) => !r.isDuplicate && !r.ignored && r.selected);
    const toIgnore = reviewRows.filter((r) => !r.isDuplicate && r.ignored);

    if (toApprove.length === 0) {
      showToast(lt('importar.toasts.noSelection', {}, locale), true);
      return;
    }

    isImporting = true;
    renderView();

    let importedCount = 0;
    let rulesLearned = 0;
    let lastLearnedVendor = '';
    const errors = [];
    const duplicatesSkipped = reviewRows.filter((r) => r.isDuplicate).length;
    let dbUnavailable = migrationMissing;

    // 1. Create import_batch
    let batchId = null;
    if (!dbUnavailable) {
      try {
        const { data: batchRow, error: batchErr } = await supabase
          .from('import_batches')
          .insert({
            usuario_id: user.id,
            filename: fileName || 'import.csv',
            source_type: ['bank', 'card', 'emoney', 'paypay'].includes(mapping.sourceType) ? mapping.sourceType : 'bank',
            encoding: detectedEncoding || encodingHint,
            row_count: reviewRows.length,
            imported_count: toApprove.length,
          })
          .select('id')
          .single();
        if (batchErr) {
          if (isMissingV3Error(batchErr)) {
            migrationMissing = true;
            dbUnavailable = true;
          } else {
            errors.push(batchErr.message);
          }
        } else {
          batchId = batchRow?.id || null;
        }
      } catch (err) {
        errors.push(err?.message || String(err));
      }
    }

    // Track max entry_no per fiscal year
    const maxEntryNoByYear = new Map();
    const getNextNo = async (year) => {
      if (maxEntryNoByYear.has(year)) {
        const n = maxEntryNoByYear.get(year) + 1;
        maxEntryNoByYear.set(year, n);
        return n;
      }
      let maxNo = 0;
      if (!dbUnavailable) {
        try {
          const { data, error } = await supabase
            .from('journal_entries')
            .select('entry_no')
            .eq('usuario_id', user.id)
            .eq('ano_fiscal', year)
            .order('entry_no', { ascending: false })
            .limit(1);
          if (!error && data?.length > 0) {
            maxNo = Number(data[0].entry_no) || 0;
          }
        } catch {
          // Ignore
        }
      }
      const localEntries = readJsonStorage(entriesStorageKey(year), []);
      for (const e of Array.isArray(localEntries) ? localEntries : []) {
        const n = Number(e?.entry_no) || 0;
        if (n > maxNo) maxNo = n;
      }
      maxEntryNoByYear.set(year, maxNo + 1);
      return maxNo + 1;
    };

    const localImportedAll = readJsonStorage(importedTxStorageKey(), []);
    const localAuditAll = readJsonStorage(auditStorageKey(), []);
    const createdLocalEntriesByYear = new Map();

    // 2. Process approved rows -> journal_entries + journal_lines + journal_audit_log + imported_transactions
    for (const row of toApprove) {
      const year = Number(String(row.txDate || '').slice(0, 4)) || new Date().getFullYear();
      const fiscalSettings = await ensureFiscalSettingsForYear(year);
      const nextNo = await getNextNo(year);
      const lines = buildJournalLinesForRow(row);
      const vendorDisplay = normalizeMerchantPattern(row.rawDescription) || row.rawDescription;

      const built = createJournalEntry({
        entry: {
          usuario_id: user.id,
          ano_fiscal: year,
          entry_no: nextNo,
          tx_date: row.txDate,
          description: row.rawDescription,
          vendor_name: vendorDisplay,
          doc_type: 'csv_import',
          source_table: 'imported_transactions',
          source_id: row.fingerprint,
          audit_reason: `AIスマート取引取込 (${fileName || 'CSV'})`,
        },
        lines,
        fiscalSettings,
        actorId: user.id,
        knownAccounts: accounts,
      });

      if (!built.ok) {
        errors.push(`${row.txDate} ${row.rawDescription}: ${built.errors.join(' ')}`);
        continue;
      }

      let linkedEntryId = null;
      if (!dbUnavailable) {
        try {
          const { data: jeData, error: jeErr } = await supabase
            .from('journal_entries')
            .insert({
              usuario_id: user.id,
              ano_fiscal: built.entry.ano_fiscal,
              entry_no: built.entry.entry_no,
              tx_date: built.entry.tx_date,
              description: built.entry.description,
              vendor_name: built.entry.vendor_name,
              invoice_number: built.entry.invoice_number || null,
              doc_type: built.entry.doc_type,
              source_table: built.entry.source_table,
              source_id: built.entry.source_id,
              status: 'posted',
              version: 1,
              integrity_hash: built.entry.integrity_hash,
            })
            .select('id')
            .single();

          if (jeErr) {
            if (isMissingV3Error(jeErr)) {
              migrationMissing = true;
              dbUnavailable = true;
            } else {
              errors.push(`${row.txDate}: ${jeErr.message}`);
              continue;
            }
          } else {
            linkedEntryId = jeData.id;
            const dbLines = built.lines.map((l) => ({
              entry_id: linkedEntryId,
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
            const { error: lineErr } = await supabase.from('journal_lines').insert(dbLines);
            if (lineErr) errors.push(`${row.txDate} lines: ${lineErr.message}`);

            await supabase.from('journal_audit_log').insert({
              usuario_id: user.id,
              entry_id: linkedEntryId,
              action: 'create',
              reason: built.auditRecord.reason,
              before_snapshot: null,
              after_snapshot: { ...built.auditRecord.after_snapshot, id: linkedEntryId },
              actor_id: user.id,
            });
          }
        } catch (err) {
          errors.push(`${row.txDate}: ${err?.message || String(err)}`);
        }
      }

      if (dbUnavailable) {
        linkedEntryId = built.entry.id;
        if (!createdLocalEntriesByYear.has(year)) {
          createdLocalEntriesByYear.set(year, readJsonStorage(entriesStorageKey(year), []));
        }
        createdLocalEntriesByYear.get(year).push({ ...built.entry, lines: built.lines });
        localAuditAll.push(built.auditRecord);
      }

      // Persist imported_transactions row
      const txPayload = {
        usuario_id: user.id,
        batch_id: batchId,
        fingerprint_sha256: row.fingerprint,
        tx_date: row.txDate,
        raw_description: row.rawDescription,
        amount: Math.abs(Math.round(toFiniteNumber(row.amount, 0))),
        direction: row.direction === 'in' ? 'in' : 'out',
        suggested_account_code: row.accountCode,
        match_source: ['rule', 'ai', 'manual'].includes(row.displaySource) ? row.displaySource : 'manual',
        status: 'approved',
        linked_entry_id: linkedEntryId,
      };

      if (!dbUnavailable) {
        const { error: itxErr } = await supabase
          .from('imported_transactions')
          .upsert(txPayload, { onConflict: 'usuario_id,fingerprint_sha256' });
        if (itxErr && isMissingV3Error(itxErr)) {
          migrationMissing = true;
          dbUnavailable = true;
        }
      }
      if (dbUnavailable) {
        localImportedAll.push({ ...txPayload, id: `local_tx_${Date.now()}_${importedCount}` });
      }
      existingFingerprints.add(row.fingerprint);
      importedCount++;

      // 3. Learn rule when checkbox enabled
      if (learnRules && row.rawDescription) {
        try {
          const isMixed = MIXED_APPORTIONMENT_CODES.has(row.accountCode);
          const ratio = Math.min(1, Math.max(0, toFiniteNumber(row.apportionmentPct, 100) / 100));
          const updated = buildOrUpdateMerchantRule(merchantRules, {
            rawDescription: row.rawDescription,
            vendorDisplay: row.rawDescription,
            accountCode: row.accountCode,
            counterAccountCode: row.counterAccountCode,
            taxClass: row.taxClass || 'taxable_10',
            apportionmentRatio: ratio,
            deductibleStatus: row.accountCode === '105'
              ? 'non_deductible'
              : (isMixed && ratio < 1 ? 'partial_apportionment_required' : 'deductible'),
          });
          merchantRules = updated.rules;
          const savedRule = updated.rule;
          if (row.userEdited || updated.isNew) {
            rulesLearned++;
            lastLearnedVendor = savedRule.vendor_display || savedRule.pattern_normalized;
          }

          if (!dbUnavailable) {
            await supabase.from('merchant_rules').upsert({
              usuario_id: user.id,
              pattern_normalized: savedRule.pattern_normalized,
              vendor_display: savedRule.vendor_display,
              account_code: savedRule.account_code,
              counter_account_code: savedRule.counter_account_code,
              tax_class: savedRule.tax_class,
              apportionment_ratio: savedRule.apportionment_ratio,
              deductible_status: savedRule.deductible_status,
              hit_count: savedRule.hit_count,
              confidence: savedRule.confidence,
              last_used_at: savedRule.last_used_at,
            }, { onConflict: 'usuario_id,pattern_normalized' });
          }
        } catch {
          // Non-fatal learning failure
        }
      }
    }

    // Persist ignored rows so they aren't suggested again
    for (const row of toIgnore) {
      const ignoredPayload = {
        usuario_id: user.id,
        batch_id: batchId,
        fingerprint_sha256: row.fingerprint,
        tx_date: row.txDate,
        raw_description: row.rawDescription,
        amount: Math.abs(Math.round(toFiniteNumber(row.amount, 0))),
        direction: row.direction === 'in' ? 'in' : 'out',
        suggested_account_code: row.accountCode,
        match_source: ['rule', 'ai', 'manual'].includes(row.displaySource) ? row.displaySource : 'manual',
        status: 'ignored',
        linked_entry_id: null,
      };
      if (!dbUnavailable) {
        await supabase
          .from('imported_transactions')
          .upsert(ignoredPayload, { onConflict: 'usuario_id,fingerprint_sha256' });
      } else {
        localImportedAll.push(ignoredPayload);
      }
      existingFingerprints.add(row.fingerprint);
    }

    // Always keep local caches in sync when DB fallback active
    if (dbUnavailable) {
      writeJsonStorage(rulesStorageKey(), merchantRules);
      writeJsonStorage(importedTxStorageKey(), localImportedAll);
      writeJsonStorage(auditStorageKey(), localAuditAll);
      for (const [yr, list] of createdLocalEntriesByYear.entries()) {
        writeJsonStorage(entriesStorageKey(yr), list);
      }
    }

    importSummary = {
      importedCount,
      duplicatesSkipped,
      ignoredCount: toIgnore.length,
      rulesLearned,
      errors,
    };

    if (importedCount > 0) {
      showToast(lt('importar.toasts.imported', { count: importedCount }, locale));
      if (rulesLearned > 0 && lastLearnedVendor) {
        showToast(lt('importar.toasts.ruleSaved', { vendor: lastLearnedVendor }, locale));
      }
    } else if (errors.length > 0) {
      showToast(errors[0], true);
    }

    isImporting = false;
    step = 3;
    renderView();
  }

  function renderStep1(locale) {
    const headers = getHeaderLabels();
    const previewDataRows = parsedRows.slice(hasHeader ? 1 : 0, (hasHeader ? 1 : 0) + 5);
    const hasFile = parsedRows.length > 0;
    const dataRowCount = hasHeader ? Math.max(0, parsedRows.length - 1) : parsedRows.length;
    const mojibake = hasMojibakeWarning();

    const presetOptionsHtml = [
      `<option value="auto"${selectedPreset === 'auto' ? ' selected' : ''}>${escapeHtml(loc('Detectar automaticamente', '自動判定', 'Auto-detect', 'Detectar automáticamente', locale))}</option>`,
      ...Object.keys(CSV_PRESETS).map((id) => {
        const label = lt(`importar.presets.${id}`, {}, locale);
        return `<option value="${escapeHtml(id)}"${selectedPreset === id ? ' selected' : ''}>${escapeHtml(label)}</option>`;
      }),
    ].join('');

    return `
      <div class="card" style="padding:1.25rem;">
        <div id="imp-dropzone" class="imp-dropzone" tabindex="0" role="button">
          <div style="font-size:1.8rem;">📄</div>
          <h3>${escapeHtml(lt('importar.dropzone.heading', {}, locale))}</h3>
          <p>${escapeHtml(lt('importar.dropzone.desc', {}, locale))}</p>
          <input type="file" id="imp-file-input" accept=".csv,.txt" style="display:none;" />
          <button type="button" class="btn btn-primary btn-sm" id="imp-select-btn">
            ${escapeHtml(hasFile ? lt('importar.dropzone.changeFile', {}, locale) : lt('importar.dropzone.selectFile', {}, locale))}
          </button>
          ${fileName ? `
            <div class="imp-subtext" style="margin-top:0.65rem;font-weight:600;color:var(--color-primary-text);">
              ${escapeHtml(lt('importar.dropzone.fileLoaded', { name: fileName, count: dataRowCount }, locale))}
              ${detectedEncoding ? ` · ${escapeHtml(detectedEncoding.toUpperCase())}${bomStripped ? ' (BOM)' : ''}` : ''}
            </div>
          ` : ''}
        </div>

        <div class="imp-controls-grid">
          <div class="imp-field">
            <label for="imp-encoding">${escapeHtml(lt('importar.encoding.label', {}, locale))}</label>
            <select id="imp-encoding">
              <option value="auto"${encodingHint === 'auto' ? ' selected' : ''}>${escapeHtml(lt('importar.encoding.auto', {}, locale))}</option>
              <option value="utf-8"${encodingHint === 'utf-8' ? ' selected' : ''}>${escapeHtml(lt('importar.encoding.utf8', {}, locale))}</option>
              <option value="shift-jis"${encodingHint === 'shift-jis' ? ' selected' : ''}>${escapeHtml(lt('importar.encoding.shiftjis', {}, locale))}</option>
            </select>
          </div>
          <div class="imp-field">
            <label for="imp-preset">${escapeHtml(lt('importar.presets.label', {}, locale))}</label>
            <select id="imp-preset">${presetOptionsHtml}</select>
            ${detectedPresetInfo && selectedPreset === 'auto' && hasFile ? `
              <div class="imp-subtext">
                ${escapeHtml(lt(`importar.presets.${detectedPresetInfo.presetId}`, {}, locale))} (${Math.round((detectedPresetInfo.confidence || 0) * 100)}%)
              </div>
            ` : ''}
          </div>
          <div class="imp-field">
            <label for="imp-payment-acct">${escapeHtml(lt('importar.mapping.paymentAccount', {}, locale))}</label>
            <select id="imp-payment-acct">${renderPaymentOptions(accounts, paymentAccountCode, locale)}</select>
          </div>
        </div>

        ${hasFile ? `
          <div style="margin-top:1.25rem;padding-top:1rem;border-top:1px solid var(--color-border-subtle);">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;margin-bottom:0.65rem;">
              <strong style="font-size:0.9rem;">${escapeHtml(loc('Mapeamento de Colunas e Pré-visualização (primeiras 5 linhas)', '列マッピング・プレビュー（先頭5行）', 'Column Mapping & Preview (first 5 rows)', 'Mapeo de Columnas y Vista Previa (primeras 5 filas)', locale))}</strong>
              <label style="display:inline-flex;align-items:center;gap:0.35rem;font-size:0.8rem;color:var(--color-text-secondary);cursor:pointer;">
                <input type="checkbox" id="imp-has-header"${hasHeader ? ' checked' : ''} />
                ${escapeHtml(loc('Primeira linha é cabeçalho', '1行目はヘッダー', 'First row is header', 'Primera fila es encabezado', locale))}
              </label>
            </div>

            <div class="imp-controls-grid" style="margin-top:0.5rem;">
              <div class="imp-field">
                <label for="imp-col-date">${escapeHtml(lt('importar.mapping.dateCol', {}, locale))}</label>
                ${renderColSelect('imp-col-date', mapping.dateIndex, headers, false)}
              </div>
              <div class="imp-field">
                <label for="imp-col-desc">${escapeHtml(lt('importar.mapping.descCol', {}, locale))}</label>
                ${renderColSelect('imp-col-desc', mapping.descriptionIndex, headers, false)}
              </div>
              <div class="imp-field">
                <label for="imp-col-amount">${escapeHtml(lt('importar.mapping.amountCol', {}, locale))}</label>
                ${renderColSelect('imp-col-amount', mapping.amountIndex, headers, true)}
              </div>
              <div class="imp-field">
                <label for="imp-col-out">${escapeHtml(loc('Saída / 出金', '出金列', 'Outgoing / Debit', 'Salida / Cargo', locale))}</label>
                ${renderColSelect('imp-col-out', mapping.outAmountIndex, headers, true)}
              </div>
              <div class="imp-field">
                <label for="imp-col-in">${escapeHtml(loc('Entrada / 入金', '入金列', 'Incoming / Credit', 'Entrada / Abono', locale))}</label>
                ${renderColSelect('imp-col-in', mapping.inAmountIndex, headers, true)}
              </div>
            </div>

            ${mojibake ? `
              <div class="imp-warn-text">
                ⚠️ ${escapeHtml(loc('Possível erro de codificação (文字化け) detectado. Tente alternar entre UTF-8 e Shift-JIS acima.', '文字化けの可能性があります。上の文字コードを UTF-8 / Shift-JIS に切り替えて確認してください。', 'Possible mojibake detected. Try switching encoding between UTF-8 and Shift-JIS above.', 'Posible problema de codificación (文字化け). Cambia entre UTF-8 y Shift-JIS arriba.', locale))}
              </div>
            ` : ''}

            <div class="despesas-table-wrap" style="margin-top:0.85rem;">
              <table class="imp-preview-table">
                <thead>
                  <tr>
                    ${headers.map((h, i) => `<th>${escapeHtml(h)}${i === mapping.dateIndex ? ' 📅' : ''}${i === mapping.descriptionIndex ? ' 📝' : ''}${i === mapping.amountIndex || i === mapping.outAmountIndex || i === mapping.inAmountIndex ? ' ¥' : ''}</th>`).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${previewDataRows.map((row) => `
                    <tr>${headers.map((_, i) => `<td title="${escapeHtml(row[i] ?? '')}">${escapeHtml(row[i] ?? '')}</td>`).join('')}</tr>
                  `).join('')}
                </tbody>
              </table>
            </div>

            <div class="imp-action-bar">
              <div class="imp-subtext">
                ${perfil.gemini_api_key
                  ? escapeHtml(loc('Regras locais (0ms) + fallback automático Gemini Flash ativo.', '学習ルール（0ms）＋未一致のみGemini Flash補完が有効。', 'Local rules (0ms) + Gemini Flash fallback enabled.', 'Reglas locales (0ms) + respaldo Gemini Flash activo.', locale))
                  : escapeHtml(loc('Regras locais (0ms) ativas. Configure Gemini API Key em Configurações para classificação IA.', '学習ルール（0ms）が有効。AI分類を使うには設定画面でGemini APIキーを登録してください。', 'Local rules (0ms) active. Add a Gemini API Key in Settings for AI fallback.', 'Reglas locales (0ms) activas. Agrega Gemini API Key en Ajustes para IA.', locale))}
              </div>
              <button type="button" class="btn btn-primary" id="imp-analyze-btn"${isAnalyzing ? ' disabled' : ''}>
                ${escapeHtml(isAnalyzing ? lt('importar.mapping.analyzing', {}, locale) : lt('importar.mapping.analyzeBtn', {}, locale))}
              </button>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  function getFilteredReviewRows() {
    const q = reviewSearch.trim().toLowerCase();
    return reviewRows.filter((r) => {
      if (reviewFilter === 'pending' && (r.isDuplicate || r.ignored)) return false;
      if (reviewFilter === 'rule' && r.displaySource !== 'rule') return false;
      if (reviewFilter === 'ai' && r.displaySource !== 'ai') return false;
      if (reviewFilter === 'manual' && r.displaySource !== 'manual') return false;
      if (reviewFilter === 'duplicate' && !r.isDuplicate) return false;
      if (reviewFilter === 'ignored' && !r.ignored) return false;
      if (q && !String(r.rawDescription || '').toLowerCase().includes(q) && !String(r.txDate || '').includes(q)) {
        return false;
      }
      return true;
    });
  }

  function renderBadge(row, locale) {
    if (row.isDuplicate) {
      return `<span class="imp-badge imp-badge-duplicate">${escapeHtml(lt('importar.review.badgeDuplicate', {}, locale))}</span>`;
    }
    if (row.ignored) {
      return `<span class="imp-badge imp-badge-ignored">${escapeHtml(lt('importar.review.badgeIgnored', {}, locale))}</span>`;
    }
    if (row.displaySource === 'rule') {
      return `<span class="imp-badge imp-badge-rule">✓ ${escapeHtml(lt('importar.review.badgeRule', {}, locale))}</span>`;
    }
    if (row.displaySource === 'ai') {
      return `<span class="imp-badge imp-badge-ai">✦ ${escapeHtml(lt('importar.review.badgeAi', {}, locale))}</span>`;
    }
    return `<span class="imp-badge imp-badge-manual">✎ ${escapeHtml(lt('importar.review.badgeManual', {}, locale))}</span>`;
  }

  function renderStep2(locale, intlLocale) {
    const filtered = getFilteredReviewRows();
    const pendingRows = reviewRows.filter((r) => !r.isDuplicate && !r.ignored);
    const selectedRows = pendingRows.filter((r) => r.selected);
    const dupCount = reviewRows.filter((r) => r.isDuplicate).length;
    const ruleCount = reviewRows.filter((r) => !r.isDuplicate && r.displaySource === 'rule').length;
    const aiCount = reviewRows.filter((r) => !r.isDuplicate && r.displaySource === 'ai').length;
    const manualCount = reviewRows.filter((r) => !r.isDuplicate && r.displaySource === 'manual').length;
    const allPendingSelected = pendingRows.length > 0 && selectedRows.length === pendingRows.length;

    const filterBtns = [
      { id: 'all', label: `${loc('Todas', 'すべて', 'All', 'Todas', locale)} (${reviewRows.length})` },
      { id: 'pending', label: `${loc('Pendentes', '対象', 'Active', 'Pendientes', locale)} (${pendingRows.length})` },
      { id: 'rule', label: `${lt('importar.review.badgeRule', {}, locale)} (${ruleCount})` },
      { id: 'ai', label: `${lt('importar.review.badgeAi', {}, locale)} (${aiCount})` },
      { id: 'manual', label: `${lt('importar.review.badgeManual', {}, locale)} (${manualCount})` },
      { id: 'duplicate', label: `${lt('importar.review.badgeDuplicate', {}, locale)} (${dupCount})` },
    ];

    return `
      <div class="imp-kpi-grid">
        <div class="imp-kpi">
          <div class="imp-kpi-label">${escapeHtml(loc('Total de linhas', '総件数', 'Total rows', 'Total filas', locale))}</div>
          <div class="imp-kpi-val">${reviewRows.length}</div>
        </div>
        <div class="imp-kpi kpi-rule">
          <div class="imp-kpi-label">${escapeHtml(lt('importar.review.badgeRule', {}, locale))}</div>
          <div class="imp-kpi-val">${ruleCount}</div>
        </div>
        <div class="imp-kpi kpi-ai">
          <div class="imp-kpi-label">${escapeHtml(lt('importar.review.badgeAi', {}, locale))}</div>
          <div class="imp-kpi-val">${aiCount}</div>
        </div>
        <div class="imp-kpi kpi-manual">
          <div class="imp-kpi-label">${escapeHtml(lt('importar.review.badgeManual', {}, locale))}</div>
          <div class="imp-kpi-val">${manualCount}</div>
        </div>
        <div class="imp-kpi">
          <div class="imp-kpi-label">${escapeHtml(lt('importar.review.badgeDuplicate', {}, locale))}</div>
          <div class="imp-kpi-val">${dupCount}</div>
        </div>
      </div>

      ${dupCount > 0 ? `
        <div class="imp-banner imp-banner-info">
          <span>ℹ️</span>
          <div>${escapeHtml(lt('importar.toasts.duplicatesNotice', { count: dupCount }, locale))}</div>
        </div>
      ` : ''}

      <div class="card" style="padding:1.15rem;">
        <div class="imp-toolbar">
          <div class="imp-filter-pills">
            ${filterBtns.map((b) => `
              <button type="button" class="imp-filter-pill${reviewFilter === b.id ? ' is-active' : ''}" data-filter="${escapeHtml(b.id)}">
                ${escapeHtml(b.label)}
              </button>
            `).join('')}
          </div>
          <div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
            <input type="text" id="imp-search" placeholder="${escapeHtml(loc('Buscar descrição...', '摘要で検索...', 'Search description...', 'Buscar descripción...', locale))}" value="${escapeHtml(reviewSearch)}" style="padding:0.38rem 0.65rem;border-radius:8px;border:1px solid var(--color-border-subtle);background:var(--color-surface-solid);color:var(--color-text);font-size:0.82rem;min-width:170px;" />
          </div>
        </div>

        <div class="imp-subtext" style="margin-bottom:0.65rem;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;">
          <label style="display:inline-flex;align-items:center;gap:0.4rem;cursor:pointer;font-weight:600;color:var(--color-text-secondary);">
            <input type="checkbox" id="imp-select-all"${allPendingSelected ? ' checked' : ''} />
            ${escapeHtml(lt('importar.review.selectAll', {}, locale))} (${escapeHtml(lt('importar.review.selectedCount', { selected: selectedRows.length, total: pendingRows.length }, locale))})
          </label>
          <label style="display:inline-flex;align-items:center;gap:0.4rem;cursor:pointer;color:var(--color-text-secondary);">
            <input type="checkbox" id="imp-learn-rules"${learnRules ? ' checked' : ''} />
            ${escapeHtml(lt('importar.review.learnCheckbox', {}, locale))}
          </label>
        </div>

        <div class="despesas-table-wrap">
          <table class="imp-review-table">
            <thead>
              <tr>
                <th style="width:34px;"></th>
                <th>${escapeHtml(lt('importar.review.colDate', {}, locale))}</th>
                <th>${escapeHtml(lt('importar.review.colDescription', {}, locale))}</th>
                <th class="imp-num">${escapeHtml(lt('importar.review.colAmount', {}, locale))}</th>
                <th>${escapeHtml(lt('importar.review.colSuggested', {}, locale))}</th>
                <th>${escapeHtml(loc('Contrapartida', '相手科目', 'Counter', 'Contrapartida', locale))}</th>
                <th class="imp-num">${escapeHtml(loc('按分%', '按分%', 'Biz%', 'Uso%', locale))}</th>
                <th>${escapeHtml(lt('importar.review.colSource', {}, locale))}</th>
                <th>${escapeHtml(lt('importar.review.colAction', {}, locale))}</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0 ? `
                <tr><td colspan="9" style="text-align:center;padding:1.5rem;color:var(--color-text-muted);">${escapeHtml(loc('Nenhuma transação neste filtro.', 'この条件に一致する取引はありません。', 'No transactions match this filter.', 'No hay transacciones para este filtro.', locale))}</td></tr>
              ` : filtered.map((row) => {
                const disabled = row.isDuplicate || row.ignored;
                const trCls = row.isDuplicate ? 'is-dup' : (row.ignored ? 'is-ignored' : '');
                const isMixed = MIXED_APPORTIONMENT_CODES.has(row.accountCode);
                return `
                  <tr class="${trCls}" data-row-id="${escapeHtml(row.rowId)}">
                    <td>
                      <input type="checkbox" class="imp-row-check" data-row-id="${escapeHtml(row.rowId)}"${row.selected && !disabled ? ' checked' : ''}${disabled ? ' disabled' : ''} />
                    </td>
                    <td style="white-space:nowrap;">
                      <div>${escapeHtml(row.txDate)}</div>
                      <span class="${row.direction === 'in' ? 'imp-dir-in' : 'imp-dir-out'}">
                        ${escapeHtml(row.direction === 'in' ? lt('importar.review.directionIn', {}, locale) : lt('importar.review.directionOut', {}, locale))}
                      </span>
                    </td>
                    <td style="max-width:250px;">
                      <div style="font-weight:600;word-break:break-word;">${escapeHtml(row.rawDescription)}</div>
                      ${row.reason ? `<div class="imp-subtext">${escapeHtml(row.reason)}</div>` : ''}
                    </td>
                    <td class="imp-num" style="font-weight:700;">${escapeHtml(formatYen(row.amount, intlLocale))}</td>
                    <td>
                      <select class="imp-acct-select" data-row-id="${escapeHtml(row.rowId)}"${disabled ? ' disabled' : ''}>
                        ${renderAccountOptions(accounts, row.accountCode, locale)}
                      </select>
                    </td>
                    <td>
                      <select class="imp-counter-select" data-row-id="${escapeHtml(row.rowId)}"${disabled ? ' disabled' : ''}>
                        ${renderPaymentOptions(accounts, row.counterAccountCode, locale)}
                      </select>
                    </td>
                    <td class="imp-num">
                      <input type="number" min="0" max="100" step="5" class="imp-ratio-input" data-row-id="${escapeHtml(row.rowId)}" value="${escapeHtml(row.apportionmentPct)}"${disabled || row.direction === 'in' ? ' disabled' : ''} style="${isMixed && !disabled ? 'border-color:var(--color-warning);' : ''}" />
                    </td>
                    <td>${renderBadge(row, locale)}</td>
                    <td style="white-space:nowrap;">
                      ${row.isDuplicate ? '—' : `
                        <button type="button" class="btn btn-outline btn-sm imp-toggle-ignore" data-row-id="${escapeHtml(row.rowId)}">
                          ${escapeHtml(row.ignored ? lt('importar.review.restoreBtn', {}, locale) : lt('importar.review.ignoreBtn', {}, locale))}
                        </button>
                      `}
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>

        <div class="imp-action-bar">
          <button type="button" class="btn btn-outline" id="imp-back-step1">
            ← ${escapeHtml(loc('Voltar ao Upload', 'CSV設定に戻る', 'Back to Upload', 'Volver a Subir', locale))}
          </button>
          <button type="button" class="btn btn-primary" id="imp-approve-btn"${isImporting || selectedRows.length === 0 ? ' disabled' : ''}>
            ${escapeHtml(isImporting ? lt('importar.review.approving', {}, locale) : `${lt('importar.review.approveSelected', {}, locale)} (${selectedRows.length})`)}
          </button>
        </div>
      </div>
    `;
  }

  function renderStep3(locale) {
    return `
      <div class="imp-summary-box">
        <div style="font-size:2.2rem;margin-bottom:0.35rem;">✅</div>
        <h2 style="margin:0 0 0.4rem;color:var(--color-text);">${escapeHtml(lt('importar.summary.title', {}, locale))}</h2>
        <div class="imp-summary-stats">
          <div class="imp-kpi kpi-rule">
            <div class="imp-kpi-label">${escapeHtml(loc('Lançamentos criados', '登録仕訳数', 'Entries created', 'Asientos creados', locale))}</div>
            <div class="imp-kpi-val">${importSummary.importedCount}</div>
          </div>
          <div class="imp-kpi">
            <div class="imp-kpi-label">${escapeHtml(lt('importar.review.badgeDuplicate', {}, locale))}</div>
            <div class="imp-kpi-val">${importSummary.duplicatesSkipped}</div>
          </div>
          <div class="imp-kpi kpi-ai">
            <div class="imp-kpi-label">${escapeHtml(loc('Regras aprendidas', '学習ルール更新', 'Rules learned', 'Reglas aprendidas', locale))}</div>
            <div class="imp-kpi-val">${importSummary.rulesLearned}</div>
          </div>
        </div>
        <p style="font-size:0.88rem;color:var(--color-text-secondary);margin:0.35rem 0;">
          ${escapeHtml(lt('importar.summary.importedCount', { count: importSummary.importedCount }, locale))}
        </p>
        ${importSummary.duplicatesSkipped > 0 ? `
          <p style="font-size:0.84rem;color:var(--color-text-muted);margin:0.25rem 0;">
            ${escapeHtml(lt('importar.summary.duplicatesSkipped', { count: importSummary.duplicatesSkipped }, locale))}
          </p>
        ` : ''}
        <p style="font-size:0.84rem;color:var(--color-info);margin:0.25rem 0 1.25rem;">
          ${escapeHtml(lt('importar.summary.rulesLearned', { count: importSummary.rulesLearned }, locale))}
        </p>

        ${importSummary.errors.length > 0 ? `
          <div class="imp-banner" style="text-align:left;">
            <span>⚠️</span>
            <div>
              <strong>${importSummary.errors.length} aviso(s):</strong>
              <ul style="margin:0.35rem 0 0;padding-left:1.1rem;">
                ${importSummary.errors.slice(0, 5).map((e) => `<li>${escapeHtml(e)}</li>`).join('')}
              </ul>
            </div>
          </div>
        ` : ''}

        <div style="display:flex;justify-content:center;gap:0.75rem;flex-wrap:wrap;margin-top:0.5rem;">
          <button type="button" class="btn btn-primary" id="imp-go-ledger">
            ${escapeHtml(lt('importar.summary.goToLedger', {}, locale))} →
          </button>
          <button type="button" class="btn btn-outline" id="imp-restart">
            ${escapeHtml(lt('importar.summary.importAnother', {}, locale))}
          </button>
        </div>
      </div>
    `;
  }

  function renderView() {
    const locale = getLocale();
    const intlLocale = getIntlLocale();

    const stepItems = [
      { n: 1, label: lt('importar.steps.upload', {}, locale) },
      { n: 2, label: lt('importar.steps.review', {}, locale) },
      { n: 3, label: lt('importar.steps.done', {}, locale) },
    ];

    let bodyHtml = '';
    if (step === 1) bodyHtml = renderStep1(locale);
    else if (step === 2) bodyHtml = renderStep2(locale, intlLocale);
    else bodyHtml = renderStep3(locale);

    app.innerHTML = `
      ${renderSidebar('importar-extratos')}
      <div class="app-content-wrapper">
        <main class="main-content">
          <div class="page-container page-wide">
            <div class="page-header-row">
              <div class="page-header">
                <h1>${escapeHtml(lt('importar.title', {}, locale))}</h1>
                <p>${escapeHtml(lt('importar.subtitle', {}, locale))}</p>
              </div>
              <div class="page-header-actions">
                ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
              </div>
            </div>

            ${migrationMissing ? `
              <div class="imp-banner">
                <span>⚠️</span>
                <div>${escapeHtml(lt('livroDiario.warnings.migrationPending', {}, locale))} ${escapeHtml(loc('(Modo fallback localStorage ativo.)', '（ローカル保存フォールバック動作中）', '(Running in localStorage fallback mode.)', '(Modo respaldo localStorage activo.)', locale))}</div>
              </div>
            ` : ''}

            <div class="imp-wizard-bar" role="list">
              ${stepItems.map((s) => `
                <div class="imp-step-pill${step === s.n ? ' is-active' : ''}${step > s.n ? ' is-done' : ''}" role="listitem">
                  <span class="imp-step-num">${step > s.n ? '✓' : s.n}</span>
                  <span>${escapeHtml(s.label)}</span>
                </div>
              `).join('')}
            </div>

            ${bodyHtml}
          </div>
        </main>
      </div>
    `;

    bindEvents();
  }

  function handleSelectedFile(file) {
    if (!file) return;
    fileName = file.name || 'statement.csv';
    file.arrayBuffer()
      .then((buf) => {
        rawBuffer = buf;
        selectedPreset = 'auto';
        decodeAndParseCurrentBuffer(true);
        renderView();
      })
      .catch((err) => {
        showToast(lt('importar.toasts.parseError', { msg: err?.message || String(err) }), true);
      });
  }

  function bindEvents() {
    bindSidebarEvents(() => renderView());

    // Step 1 events
    if (step === 1) {
      const fileInput = document.getElementById('imp-file-input');
      const dropzone = document.getElementById('imp-dropzone');
      const selectBtn = document.getElementById('imp-select-btn');

      selectBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput?.click();
      });
      dropzone?.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        fileInput?.click();
      });
      fileInput?.addEventListener('change', (e) => {
        const f = e.target.files?.[0];
        if (f) handleSelectedFile(f);
      });
      dropzone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone?.addEventListener('dragleave', () => {
        dropzone.classList.remove('is-dragover');
      });
      dropzone?.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        const f = e.dataTransfer?.files?.[0];
        if (f) handleSelectedFile(f);
      });

      document.getElementById('imp-encoding')?.addEventListener('change', (e) => {
        encodingHint = e.target.value;
        if (rawBuffer) {
          decodeAndParseCurrentBuffer(selectedPreset === 'auto');
          renderView();
        }
      });

      document.getElementById('imp-preset')?.addEventListener('change', (e) => {
        selectedPreset = e.target.value;
        if (rawBuffer) {
          decodeAndParseCurrentBuffer(selectedPreset === 'auto');
          renderView();
        }
      });

      document.getElementById('imp-payment-acct')?.addEventListener('change', (e) => {
        paymentAccountCode = e.target.value;
      });

      document.getElementById('imp-has-header')?.addEventListener('change', (e) => {
        hasHeader = e.target.checked;
        renderView();
      });

      const bindMapSelect = (id, key) => {
        document.getElementById(id)?.addEventListener('change', (e) => {
          mapping[key] = parseInt(e.target.value, 10);
          renderView();
        });
      };
      bindMapSelect('imp-col-date', 'dateIndex');
      bindMapSelect('imp-col-desc', 'descriptionIndex');
      bindMapSelect('imp-col-amount', 'amountIndex');
      bindMapSelect('imp-col-out', 'outAmountIndex');
      bindMapSelect('imp-col-in', 'inAmountIndex');

      document.getElementById('imp-analyze-btn')?.addEventListener('click', () => runAnalysis());
    }

    // Step 2 events
    if (step === 2) {
      document.querySelectorAll('.imp-filter-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          reviewFilter = btn.dataset.filter || 'all';
          renderView();
        });
      });

      document.getElementById('imp-search')?.addEventListener('input', (e) => {
        reviewSearch = e.target.value;
        const caret = e.target.selectionStart;
        renderView();
        const nextInput = document.getElementById('imp-search');
        if (nextInput) {
          nextInput.focus();
          try { nextInput.setSelectionRange(caret, caret); } catch {}
        }
      });

      document.getElementById('imp-select-all')?.addEventListener('change', (e) => {
        const checked = e.target.checked;
        for (const r of reviewRows) {
          if (!r.isDuplicate && !r.ignored) r.selected = checked;
        }
        renderView();
      });

      document.getElementById('imp-learn-rules')?.addEventListener('change', (e) => {
        learnRules = e.target.checked;
      });

      document.querySelectorAll('.imp-row-check').forEach((chk) => {
        chk.addEventListener('change', () => {
          const row = reviewRows.find((r) => r.rowId === chk.dataset.rowId);
          if (row) {
            row.selected = chk.checked;
            renderView();
          }
        });
      });

      document.querySelectorAll('.imp-acct-select').forEach((sel) => {
        sel.addEventListener('change', () => {
          const row = reviewRows.find((r) => r.rowId === sel.dataset.rowId);
          if (row) {
            row.accountCode = sel.value;
            row.userEdited = true;
            row.displaySource = 'manual';
            if (row.accountCode === '105') {
              row.apportionmentPct = 0;
            } else if (MIXED_APPORTIONMENT_CODES.has(row.accountCode) && row.apportionmentPct === 100) {
              row.apportionmentPct = 50;
            }
            renderView();
          }
        });
      });

      document.querySelectorAll('.imp-counter-select').forEach((sel) => {
        sel.addEventListener('change', () => {
          const row = reviewRows.find((r) => r.rowId === sel.dataset.rowId);
          if (row) {
            row.counterAccountCode = sel.value;
            row.userEdited = true;
          }
        });
      });

      document.querySelectorAll('.imp-ratio-input').forEach((inp) => {
        inp.addEventListener('change', () => {
          const row = reviewRows.find((r) => r.rowId === inp.dataset.rowId);
          if (row) {
            row.apportionmentPct = Math.min(100, Math.max(0, Math.round(toFiniteNumber(inp.value, 100))));
            row.userEdited = true;
            row.displaySource = 'manual';
          }
        });
      });

      document.querySelectorAll('.imp-toggle-ignore').forEach((btn) => {
        btn.addEventListener('click', () => {
          const row = reviewRows.find((r) => r.rowId === btn.dataset.rowId);
          if (row && !row.isDuplicate) {
            row.ignored = !row.ignored;
            row.selected = !row.ignored;
            renderView();
          }
        });
      });

      document.getElementById('imp-back-step1')?.addEventListener('click', () => {
        step = 1;
        renderView();
      });

      document.getElementById('imp-approve-btn')?.addEventListener('click', () => confirmAndImport());
    }

    // Step 3 events
    if (step === 3) {
      document.getElementById('imp-go-ledger')?.addEventListener('click', () => navigate('/livro-diario'));
      document.getElementById('imp-restart')?.addEventListener('click', () => {
        step = 1;
        fileName = '';
        rawBuffer = null;
        parsedRows = [];
        reviewRows = [];
        selectedPreset = 'auto';
        detectedPresetInfo = null;
        renderView();
      });
    }
  }

  await loadInitialData();
  renderView();
}
