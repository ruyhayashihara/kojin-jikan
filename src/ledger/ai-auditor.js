/**
 * Pre-Filing AI Auditor (V3 — 確定申告ナビ)
 * Pure, zero-DOM ESM module performing deterministic Japanese sole-proprietor
 * pre-filing checks plus optional Gemini Flash narrative summary.
 */

import {
  LOCAL_TAX_RULES,
  getSmallAssetRule,
  isValidInvoiceNumber,
  toFiniteNumber,
} from '../tax/rules-jp.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const FALLBACK_GEMINI_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-flash-latest',
];
const EXCLUDED_MODEL_TOKENS = ['tts', 'image', 'audio', 'live', 'embedding', 'robotics', 'computer-use', 'native-audio', 'veo', 'imagen', 'omni'];
const MODEL_CACHE_TTL_MS = 30 * 60 * 1000;
const MODEL_DISCOVERY_TIMEOUT_MS = 4000;
const REQUEST_TIMEOUT_MS = 14000;
const FALLBACK_STATUS = new Set([404, 429, 500, 503, 504]);
const MAX_CANDIDATE_MODELS = 5;

let cachedModels = { keyHash: '', expiresAt: 0, models: null };

function quickKeyTag(key) {
  const s = String(key || '');
  return `${s.length}:${s.slice(-6)}`;
}

function parseGeminiVersion(name) {
  const m = name.match(/^gemini-(\d+)(?:\.(\d+))?-flash/);
  if (!m) return 0;
  return Number(m[1]) * 100 + Number(m[2] || 0);
}

function isEligibleFlashModel(name, methods) {
  if (!Array.isArray(methods) || !methods.includes('generateContent')) return false;
  if (!name.startsWith('gemini-') || !name.includes('flash')) return false;
  if (name === 'gemini-2.5-flash-lite') return false;
  if (EXCLUDED_MODEL_TOKENS.some(tok => name.includes(tok))) return false;
  return true;
}

async function discoverLatestGeminiModels(apiKey, fetchImpl = fetch) {
  const tag = quickKeyTag(apiKey);
  const now = Date.now();
  if (cachedModels.models && cachedModels.keyHash === tag && now < cachedModels.expiresAt) {
    return cachedModels.models;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MODEL_DISCOVERY_TIMEOUT_MS);

  try {
    const res = await fetchImpl(`${GEMINI_API_BASE}?pageSize=100`, {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!res.ok) return FALLBACK_GEMINI_MODELS;

    const data = await res.json();
    const rawList = Array.isArray(data?.models) ? data.models : [];
    const available = [...new Set(
      rawList
        .map(item => ({
          name: String(item?.name || '').replace(/^models\//, '').trim(),
          methods: item?.supportedGenerationMethods || [],
        }))
        .filter(item => isEligibleFlashModel(item.name, item.methods))
        .map(item => item.name)
    )];

    if (available.length === 0) return FALLBACK_GEMINI_MODELS;

    const isStableLite = (n) => n.includes('flash-lite') && !n.includes('preview') && !n.includes('-exp') && n !== 'gemini-flash-lite-latest';
    const isStableFlash = (n) => n.includes('flash') && !n.includes('flash-lite') && !n.includes('preview') && !n.includes('-exp') && n !== 'gemini-flash-latest';

    const liteStable = available.filter(isStableLite).sort((a, b) => parseGeminiVersion(b) - parseGeminiVersion(a));
    const flashStable = available.filter(isStableFlash).sort((a, b) => parseGeminiVersion(b) - parseGeminiVersion(a));

    const selected = [];
    const addIfPresent = (name) => {
      if (name && available.includes(name) && !selected.includes(name) && selected.length < MAX_CANDIDATE_MODELS) {
        selected.push(name);
      }
    };

    addIfPresent('gemini-flash-lite-latest');
    if (liteStable[0]) addIfPresent(liteStable[0]);
    addIfPresent('gemini-2.5-flash');
    if (flashStable[0]) addIfPresent(flashStable[0]);
    addIfPresent('gemini-flash-latest');

    for (const extra of [...liteStable, ...flashStable, ...FALLBACK_GEMINI_MODELS]) {
      if (selected.length >= MAX_CANDIDATE_MODELS) break;
      if (!selected.includes(extra)) selected.push(extra);
    }

    cachedModels = { keyHash: tag, expiresAt: now + MODEL_CACHE_TTL_MS, models: selected };
    return selected;
  } catch {
    clearTimeout(timeoutId);
    return FALLBACK_GEMINI_MODELS;
  }
}

function extractTextFromGemini(result) {
  const parts = result?.candidates?.[0]?.content?.parts || [];
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i].text && !parts[i].thought) return parts[i].text;
  }
  for (const part of parts) {
    if (part.text) return part.text;
  }
  return '';
}

// ─── Mixed-Expense Accounts Requiring 家事按分 Proof (Art. 45) ───

const MIXED_ACCOUNT_MAP = {
  '603': { ntaCode: '03', jp: '水道光熱費' },
  '605': { ntaCode: '05', jp: '通信費' },
  '608': { ntaCode: '08', jp: '損害保険料' },
  '614': { ntaCode: '14', jp: '地代家賃' },
  '615': { ntaCode: '15', jp: '利子割引料' },
};

function toLedgerExpenseCode(rawCode) {
  const s = String(rawCode ?? '').trim();
  if (MIXED_ACCOUNT_MAP[s]) return s;
  const padded = s.padStart(2, '0');
  for (const [ledgerCode, info] of Object.entries(MIXED_ACCOUNT_MAP)) {
    if (info.ntaCode === padded) return ledgerCode;
  }
  return null;
}

function getEntryLines(entry) {
  if (Array.isArray(entry?.lines)) return entry.lines;
  if (Array.isArray(entry?.journal_lines)) return entry.journal_lines;
  return [];
}

function normalizeVendorKey(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function isDuplicateCandidate(item) {
  const status = String(item?.status || 'posted').toLowerCase();
  return status !== 'reversed';
}

function isTaxableNonExemptExpense(despesa) {
  const dedStatus = String(despesa?.deductible_status ?? despesa?.deductibleStatus ?? 'deductible').toLowerCase();
  if (dedStatus === 'non_deductible') return false;
  const cat = String(despesa?.categoria_code ?? despesa?.categoryCode ?? despesa?.categoria ?? '').replace(/^expenses_/, '').padStart(2, '0');
  // Non-taxable / exempt categories (taxes, insurance, depreciation, wages, interest, bad debt)
  if (['01', '08', '11', '12', '15', '18'].includes(cat)) return false;
  const fiscal = despesa?.fiscal_data && typeof despesa.fiscal_data === 'object' ? despesa.fiscal_data : {};
  const bookEx = String(fiscal.book_only_exception_applied ?? fiscal.book_only_exception ?? 'none');
  if (bookEx && bookEx !== 'none') return false;
  return true;
}

/**
 * Runs deterministic pre-filing checks (確定申告ナビ AI Auditor).
 *
 * @param {object} ctx
 * @returns {{ year: number, score: number, readinessLevel: 'ready'|'review'|'action_required', summary: { errors: number, warns: number, oks: number, totalChecks: number }, findings: Array<{ id: string, severity: 'error'|'warn'|'ok', category: string, titleKey: string, detail: string, route: string, count?: number }> }}
 */
export function runPreFilingAudit(ctx = {}) {
  const {
    year = 2026,
    profile = {},
    fiscalSettings = {},
    trialBalance = null,
    balanceSheet = null,
    entries = [],
    despesas = [],
    descontos = [],
    fixedAssets = [],
    apportionmentRules = [],
    deductions = null,
  } = ctx || {};

  const fy = toFiniteNumber(year, 2026);
  const findings = [];
  const activeEntries = (Array.isArray(entries) ? entries : []).filter(isDuplicateCandidate);
  const safeDespesas = Array.isArray(despesas) ? despesas : [];
  const safeDescontos = Array.isArray(descontos) ? descontos : [];
  const safeAssets = Array.isArray(fixedAssets) ? fixedAssets : [];
  const safeRules = Array.isArray(apportionmentRules) ? apportionmentRules : [];

  // 1. Balance Sheet Equilibrium Check (貸借対照表 差額 === 0)
  if (balanceSheet && typeof balanceSheet === 'object') {
    const diff = Math.round(toFiniteNumber(
      balanceSheet.diff ?? balanceSheet.balanceDiff ?? (toFiniteNumber(balanceSheet.totalAssets, 0) - toFiniteNumber(balanceSheet.totalLiabilitiesAndEquity, 0)),
      0
    ));
    if (diff === 0 && balanceSheet.isBalanced !== false) {
      findings.push({
        id: 'bs_balanced',
        severity: 'ok',
        category: 'ledger',
        titleKey: 'navi.audit.bsBalanced',
        detail: '貸借対照表 (B/S) is balanced (差額 ¥0).',
        route: '#/balanco',
      });
    } else {
      findings.push({
        id: 'bs_imbalanced',
        severity: 'error',
        category: 'ledger',
        titleKey: 'navi.audit.bsImbalanced',
        detail: `貸借対照表 (B/S) has an imbalance of ¥${Math.abs(diff).toLocaleString('en-US')}.`,
        route: '#/balanco',
        count: Math.abs(diff),
      });
    }
  } else if (trialBalance && trialBalance.isBalanced === false) {
    findings.push({
      id: 'tb_imbalanced',
      severity: 'error',
      category: 'ledger',
      titleKey: 'navi.audit.bsImbalanced',
      detail: 'Trial balance (試算表) debit and credit totals do not match.',
      route: '#/livro-diario',
    });
  } else {
    findings.push({
      id: 'bs_not_computed',
      severity: 'warn',
      category: 'ledger',
      titleKey: 'navi.audit.bsMissing',
      detail: 'Opening balances or Balance Sheet (B/S) have not been verified yet.',
      route: '#/balanco',
    });
  }

  // 2. Unreconciled desconto_mensal count
  if (safeDescontos.length > 0) {
    const syncedDescontoIds = new Set(
      safeDespesas
        .filter(d => String(d?.source || '').toLowerCase() === 'desconto_mensal' && d?.source_id !== undefined && d?.source_id !== null)
        .map(d => String(d.source_id))
    );
    const syncedEntryIds = new Set(
      activeEntries
        .filter(e => String(e?.source_table || '').toLowerCase() === 'desconto_mensal' && e?.source_id !== undefined && e?.source_id !== null)
        .map(e => String(e.source_id))
    );

    const unreconciled = safeDescontos.filter(disc => {
      const id = String(disc?.id ?? '');
      if (!id) return false;
      return !syncedDescontoIds.has(id) && !syncedEntryIds.has(id);
    });

    if (unreconciled.length > 0) {
      findings.push({
        id: 'unreconciled_descontos',
        severity: 'warn',
        category: 'reconciliation',
        titleKey: 'navi.audit.unreconciledDescontos',
        detail: `${unreconciled.length} payroll deduction(s) (desconto_mensal) are not yet reconciled into expenses/journal entries.`,
        route: '#/registro-horas',
        count: unreconciled.length,
      });
    } else {
      findings.push({
        id: 'descontos_reconciled',
        severity: 'ok',
        category: 'reconciliation',
        titleKey: 'navi.audit.descontosOk',
        detail: `All ${safeDescontos.length} payroll deduction(s) (desconto_mensal) are reconciled.`,
        route: '#/registro-horas',
      });
    }
  }

  // 3. Missing T+13 qualified invoices (for standard CT regime)
  const ctMethod = String(profile?.consumption_tax_method || 'exempt').toLowerCase();
  if (ctMethod === 'standard') {
    const missingInvoices = safeDespesas.filter(d => {
      if (!isTaxableNonExemptExpense(d)) return false;
      const inv = String(d?.numero_invoice ?? d?.invoice_number ?? d?.fiscal_data?.invoice_registration_number ?? '').trim();
      return !inv || !isValidInvoiceNumber(inv);
    });

    if (missingInvoices.length > 0) {
      findings.push({
        id: 'missing_t13_invoices',
        severity: 'warn',
        category: 'invoice',
        titleKey: 'navi.audit.missingInvoices',
        detail: `${missingInvoices.length} taxable expense(s) are missing a valid T+13 qualified invoice number under 本則課税.`,
        route: '#/recibos',
        count: missingInvoices.length,
      });
    } else {
      findings.push({
        id: 't13_invoices_ok',
        severity: 'ok',
        category: 'invoice',
        titleKey: 'navi.audit.invoicesOk',
        detail: 'All taxable expenses carry valid T+13 invoice numbers or book-only exceptions.',
        route: '#/recibos',
      });
    }
  }

  // 4. Late uploads (> 7 business days) & < 200dpi receipts (電子帳簿保存法 スキャナ保存)
  let lateUploads = 0;
  let lowDpiCount = 0;
  for (const d of safeDespesas) {
    const pres = d?.preservation_data && typeof d.preservation_data === 'object' ? d.preservation_data : {};
    const deadlineStatus = String(pres.upload_deadline_status ?? d?.upload_deadline_status ?? '');
    const dpiStatus = String(pres.meets_200dpi_and_color_24bit ?? d?.meets_200dpi_and_color_24bit ?? '');
    if (deadlineStatus === 'late_warning') lateUploads++;
    if (dpiStatus === 'fail') lowDpiCount++;
  }

  if (lateUploads > 0) {
    findings.push({
      id: 'late_receipt_uploads',
      severity: 'warn',
      category: 'electronic_preservation',
      titleKey: 'navi.audit.lateUploads',
      detail: `${lateUploads} receipt(s) were uploaded more than 7 business days after the transaction date.`,
      route: '#/recibos',
      count: lateUploads,
    });
  }
  if (lowDpiCount > 0) {
    findings.push({
      id: 'low_dpi_receipts',
      severity: 'warn',
      category: 'electronic_preservation',
      titleKey: 'navi.audit.lowDpi',
      detail: `${lowDpiCount} scanned receipt(s) fall below the 200 dpi A4 requirement (2338×1654 px).`,
      route: '#/recibos',
      count: lowDpiCount,
    });
  }
  if (lateUploads === 0 && lowDpiCount === 0 && safeDespesas.length > 0) {
    findings.push({
      id: 'scanner_compliance_ok',
      severity: 'ok',
      category: 'electronic_preservation',
      titleKey: 'navi.audit.scannerOk',
      detail: 'No late uploads (>7 business days) or sub-200dpi scans detected.',
      route: '#/recibos',
    });
  }

  // 5. Mixed-expense accounts missing apportionment_rules proof (家事按分 Art. 45)
  const usedMixedAccounts = new Set();
  for (const d of safeDespesas) {
    const dedStatus = String(d?.deductible_status ?? d?.deductibleStatus ?? '').toLowerCase();
    if (dedStatus === 'non_deductible') continue;
    const code = toLedgerExpenseCode(d?.categoria_code ?? d?.categoryCode ?? String(d?.categoria || '').replace(/^expenses_/, ''));
    if (code) usedMixedAccounts.add(code);
  }
  for (const e of activeEntries) {
    for (const l of getEntryLines(e)) {
      const code = toLedgerExpenseCode(l?.account_code ?? l?.accountCode);
      if (code) usedMixedAccounts.add(code);
    }
  }

  const provenMixedAccounts = new Set();
  for (const r of safeRules) {
    const code = toLedgerExpenseCode(r?.account_code ?? r?.accountCode);
    const hasBasis = Boolean(String(r?.basis_type ?? r?.basisType ?? '').trim());
    const hasProof = Boolean(String(r?.proof_summary ?? r?.proofSummary ?? r?.basis_note ?? r?.basisNote ?? '').trim());
    if (code && hasBasis && hasProof) provenMixedAccounts.add(code);
  }

  const unprovenMixed = [...usedMixedAccounts].filter(code => !provenMixedAccounts.has(code));
  if (unprovenMixed.length > 0) {
    const names = unprovenMixed.map(c => MIXED_ACCOUNT_MAP[c].jp).join('・');
    findings.push({
      id: 'missing_apportionment_proof',
      severity: 'warn',
      category: 'apportionment',
      titleKey: 'navi.audit.missingApportionmentProof',
      detail: `Mixed-use account(s) (${names}) are missing documented 家事按分 proof (basis_type & note).`,
      route: '#/balanco',
      count: unprovenMixed.length,
    });
  } else if (usedMixedAccounts.size > 0) {
    findings.push({
      id: 'apportionment_proof_ok',
      severity: 'ok',
      category: 'apportionment',
      titleKey: 'navi.audit.apportionmentOk',
      detail: 'All used mixed-expense accounts have documented 家事按分 rules.',
      route: '#/balanco',
    });
  }

  // 6. FY2027 ¥750k Readiness (優良な電子帳簿保存 + 届出 + e-Tax)
  const ebEnabled = Boolean(fiscalSettings?.excellent_electronic_books_enabled);
  const ebNoticeFiled = Boolean(fiscalSettings?.eb_notice_filed);
  const etaxEnabled = Boolean(fiscalSettings?.etax_enabled);

  if (ebEnabled && ebNoticeFiled && etaxEnabled) {
    findings.push({
      id: 'fy2027_750k_ready',
      severity: 'ok',
      category: 'electronic_books',
      titleKey: 'navi.audit.eb750kReady',
      detail: fy >= 2027
        ? 'FY2027 ¥750,000 Blue Return deduction requirements are met.'
        : 'Ready for FY2027 ¥750,000 deduction (優良電子帳簿 + 届出 + e-Tax).',
      route: '#/declaracao-navi',
    });
  } else {
    const missing = [];
    if (!ebEnabled) missing.push('優良な電子帳簿保存 (opt-in)');
    if (!ebNoticeFiled) missing.push('税務署への届出書提出');
    if (!etaxEnabled) missing.push('e-Tax申告');
    findings.push({
      id: 'fy2027_750k_incomplete',
      severity: fy >= 2027 ? 'warn' : 'ok',
      category: 'electronic_books',
      titleKey: 'navi.audit.eb750kIncomplete',
      detail: `For FY2027 ¥750,000 Blue Return deduction, complete: ${missing.join(', ')}.`,
      route: '#/declaracao-navi',
      count: missing.length,
    });
  }

  // 7. Duplicate transactions (same date + amount + vendor)
  const dupKeys = new Map();
  let duplicateCount = 0;

  if (activeEntries.length > 0) {
    for (const e of activeEntries) {
      const date = String(e?.tx_date ?? e?.txDate ?? '').slice(0, 10);
      const vendor = normalizeVendorKey(e?.vendor_name ?? e?.vendorName ?? e?.description ?? '');
      const debitTotal = getEntryLines(e)
        .filter(l => String(l?.side || '').toLowerCase() === 'debit')
        .reduce((sum, l) => sum + Math.round(toFiniteNumber(l?.amount, 0)), 0);
      if (!date || debitTotal <= 0 || !vendor) continue;
      const key = `${date}|${debitTotal}|${vendor}`;
      const seen = dupKeys.get(key) || 0;
      if (seen > 0) duplicateCount++;
      dupKeys.set(key, seen + 1);
    }
  } else {
    for (const d of safeDespesas) {
      const date = String(d?.data ?? d?.data_despesa ?? d?.tx_date ?? '').slice(0, 10);
      const vendor = normalizeVendorKey(d?.estabelecimento ?? d?.vendor_name ?? d?.descricao ?? '');
      const amt = Math.round(toFiniteNumber(d?.valor ?? d?.valor_total ?? d?.amount, 0));
      if (!date || amt <= 0 || !vendor) continue;
      const key = `${date}|${amt}|${vendor}`;
      const seen = dupKeys.get(key) || 0;
      if (seen > 0) duplicateCount++;
      dupKeys.set(key, seen + 1);
    }
  }

  if (duplicateCount > 0) {
    findings.push({
      id: 'duplicate_transactions',
      severity: 'warn',
      category: 'duplicates',
      titleKey: 'navi.audit.duplicatesFound',
      detail: `${duplicateCount} possible duplicate transaction(s) detected (same date, amount, and vendor).`,
      route: '#/livro-diario',
      count: duplicateCount,
    });
  } else {
    findings.push({
      id: 'no_duplicates',
      severity: 'ok',
      category: 'duplicates',
      titleKey: 'navi.audit.noDuplicates',
      detail: 'No duplicate transactions detected (date + amount + vendor).',
      route: '#/livro-diario',
    });
  }

  // 8. Small-asset ¥3M annual cap & next-year Jan 1 償却資産税 threshold alert
  let smallAssetTotal = 0;
  let municipalTaxableTotal = 0;
  for (const asset of safeAssets) {
    const cost = Math.max(0, toFiniteNumber(asset?.acquisition_cost ?? asset?.cost ?? asset?.valor, 0));
    const acqDate = String(asset?.acquisition_date ?? asset?.data_aquisicao ?? `${fy}-06-01`).slice(0, 10);
    const acqYear = Number(acqDate.slice(0, 4));
    const method = String(asset?.depreciation_method ?? asset?.method ?? '').toLowerCase();
    const smallRule = getSmallAssetRule(acqDate, fy);

    const isSmallInstant = method.includes('sme_instant') || method.includes('small') ||
      (acqYear === fy && smallRule.active && cost >= 200_000 && cost < smallRule.thresholdJpy);
    if (acqYear === fy && isSmallInstant) {
      smallAssetTotal += cost;
    }

    // Assets acquired on or before Dec 31 of `fy` enter the Jan 1 (fy+1) 償却資産税 roll
    const isLumpSum3Yr = method.includes('lump_sum') || (cost >= 100_000 && cost < 200_000);
    if (!isLumpSum3Yr && acqYear <= fy && cost >= 100_000) {
      const ratio = toFiniteNumber(asset?.business_ratio ?? asset?.apportionment_ratio ?? 1, 1);
      municipalTaxableTotal += Math.round(cost * Math.min(1, Math.max(0, ratio)));
    }
  }

  if (smallAssetTotal > 3_000_000) {
    findings.push({
      id: 'small_asset_cap_exceeded',
      severity: 'error',
      category: 'fixed_assets',
      titleKey: 'navi.audit.smallAssetCapExceeded',
      detail: `Small depreciable assets total ¥${smallAssetTotal.toLocaleString('en-US')}, exceeding the ¥3,000,000 annual cap.`,
      route: '#/declaracao',
      count: smallAssetTotal,
    });
  }

  const nextYearThreshold = LOCAL_TAX_RULES.depreciableAssetTax.getExemptThreshold(fy + 1);
  if (municipalTaxableTotal >= nextYearThreshold) {
    findings.push({
      id: 'municipal_asset_tax_alert',
      severity: 'warn',
      category: 'fixed_assets',
      titleKey: 'navi.audit.municipalAssetTaxAlert',
      detail: `Estimated Jan 1, ${fy + 1} 償却資産税 taxable assets (¥${municipalTaxableTotal.toLocaleString('en-US')}) reach the ¥${nextYearThreshold.toLocaleString('en-US')} filing threshold.`,
      route: '#/declaracao',
      count: municipalTaxableTotal,
    });
  } else if (safeAssets.length > 0 && smallAssetTotal <= 3_000_000) {
    findings.push({
      id: 'fixed_assets_ok',
      severity: 'ok',
      category: 'fixed_assets',
      titleKey: 'navi.audit.fixedAssetsOk',
      detail: 'Fixed assets are within the ¥3M small-asset cap and next-year 償却資産税 estimate is below threshold.',
      route: '#/declaracao',
    });
  }

  // Optional sanity check on deductions completeness
  if (deductions && typeof deductions === 'object' && Object.keys(deductions).length === 0) {
    findings.push({
      id: 'deductions_empty',
      severity: 'warn',
      category: 'deductions',
      titleKey: 'navi.audit.deductionsUnfilled',
      detail: 'Personal deductions (社会保険料控除 / 生命保険料控除 / 医療費控除) have not been entered yet.',
      route: '#/declaracao-navi',
    });
  }

  // Scoring
  let errors = 0;
  let warns = 0;
  let oks = 0;
  for (const f of findings) {
    if (f.severity === 'error') errors++;
    else if (f.severity === 'warn') warns++;
    else oks++;
  }

  const rawScore = 100 - errors * 25 - warns * 8;
  const score = Math.max(0, Math.min(100, rawScore));
  const readinessLevel = errors > 0
    ? 'action_required'
    : (warns <= 1 && score >= 85 ? 'ready' : 'review');

  return {
    year: fy,
    score,
    readinessLevel,
    summary: {
      errors,
      warns,
      oks,
      totalChecks: findings.length,
    },
    findings,
  };
}

// ─── Optional Gemini Flash Summary Helper (14s timeout) ───

const LOCALE_NAMES = {
  pt: 'Portuguese',
  jp: 'Japanese',
  en: 'English',
  es: 'Spanish',
};

/**
 * Generates a concise narrative summary of `runPreFilingAudit()` results via Gemini Flash.
 * Uses diverse fast-first model discovery and a 14s per-model timeout.
 *
 * @param {object} auditResult
 * @param {string} apiKey
 * @param {'pt'|'jp'|'en'|'es'} [locale='pt']
 * @param {object} [options] - `{ fetchImpl }`
 * @returns {Promise<string|null>}
 */
export async function summarizeAuditWithAI(auditResult, apiKey, locale = 'pt', options = {}) {
  if (!auditResult || !apiKey) return null;
  const fetchImpl = options?.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) return null;

  const langName = LOCALE_NAMES[locale] || 'Portuguese';
  const compactFindings = (auditResult.findings || []).map(f => ({
    severity: f.severity,
    category: f.category,
    detail: f.detail,
  }));

  const prompt = `You are a Japanese sole proprietor tax preparation assistant (青色申告 / 確定申告ナビ).
Summarize the pre-filing audit below in ${langName} in 3 to 5 concise bullet points prioritized by urgency (errors first, then warnings).
End with one short sentence reminding the user that this tool does not replace a licensed 税理士 (tax accountant) or official e-Tax submission.

Audit result (year=${auditResult.year}, score=${auditResult.score}, level=${auditResult.readinessLevel}):
${JSON.stringify(compactFindings)}`;

  const modelList = await discoverLatestGeminiModels(apiKey, fetchImpl);
  for (const model of modelList) {
    const generationConfig = {
      temperature: 0.2,
      maxOutputTokens: 512,
    };
    if (model.startsWith('gemini-2.5-')) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const res = await fetchImpl(`${GEMINI_API_BASE}/${model}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        const text = extractTextFromGemini(data).trim();
        return text || null;
      }

      if (!FALLBACK_STATUS.has(res.status)) return null;
    } catch {
      clearTimeout(timeoutId);
      continue;
    }
  }

  return null;
}
