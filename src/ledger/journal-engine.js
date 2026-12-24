/**
 * Double-Entry Journal Engine (複式簿記・仕訳エンジン・優良な電子帳簿保存)
 * Pure ESM module — zero DOM or network dependencies. Works in Node & Browser.
 *
 * Implements:
 *  - Strict integer-yen balancing validation (Σ借方 === Σ貸方 > 0)
 *  - Deterministic integrity hashing (sync FNV-1a 64-bit + async WebCrypto SHA-256)
 *  - かんたん取引入力 (income / expense / owner_draw / owner_deposit / transfer)
 *    with mixed 家事按分 splitting and non-deductible → 105 事業主貸 protection
 *  - 赤黒訂正仕訳 (immutable reversal + correction pair) when excellentMode || locked
 *  - Append-only journal_audit_log snapshots + silent delete blocking
 */

import {
  DEFAULT_ACCOUNT_CODES,
  SYSTEM_ACCOUNTS,
  getAccountByCode,
  ntaCodeToAccountCode,
} from './chart-of-accounts.js';
import {
  getTransitionalCreditRate,
  isValidInvoiceNumber,
  normalizeDateStr,
  toFiniteNumber,
} from '../tax/rules-jp.js';

export const SIMPLE_TX_KINDS = Object.freeze([
  'income',
  'expense',
  'owner_draw',
  'owner_deposit',
  'transfer',
]);

let idCounter = 0;
function makeId(prefix = 'je') {
  idCounter += 1;
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function stableStringify(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/**
 * Synchronous deterministic 64-bit FNV-1a hash (pure JS, Node & Browser safe).
 * Returns hex string prefixed with `fnv64:`.
 */
export function computeEntryHash(payload) {
  const str = typeof payload === 'string' ? payload : stableStringify(payload);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c + (i & 0xff));
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `fnv64:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Async SHA-256 hash using WebCrypto when available; falls back to computeEntryHash.
 */
export async function computeEntryHashAsync(payload) {
  const str = typeof payload === 'string' ? payload : stableStringify(payload);
  if (typeof globalThis.crypto?.subtle?.digest === 'function' && typeof TextEncoder !== 'undefined') {
    try {
      const bytes = new TextEncoder().encode(str);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      const hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      return `sha256:${hex}`;
    } catch {
      // Fallback below if subtle digest fails in restricted context
    }
  }
  return computeEntryHash(str);
}

function getLineAccountCode(line = {}) {
  return String(line.account_code ?? line.accountCode ?? '').trim();
}

function getLineSide(line = {}) {
  return String(line.side || '').toLowerCase().trim();
}

function normalizeTaxClass(value, fallback = 'out_of_scope') {
  const s = String(value || '').trim().toLowerCase();
  return s || fallback;
}

function resolveDefaultCreditRate(txDate, taxClass, invoiceNumber) {
  if (taxClass !== 'taxable') return null;
  if (isValidInvoiceNumber(invoiceNumber)) return 1.0;
  return getTransitionalCreditRate(txDate);
}

function normalizeLine(raw = {}, lineNo = 1, entryCtx = {}) {
  const accountCode = getLineAccountCode(raw);
  const side = getLineSide(raw);
  const amount = Number(raw.amount);
  const taxClass = normalizeTaxClass(
    raw.tax_class ?? raw.taxClass,
    getAccountByCode(accountCode, entryCtx.knownAccounts || SYSTEM_ACCOUNTS)?.defaultTaxClass || 'out_of_scope'
  );
  const hasExplicitRate = raw.tax_rate !== null && raw.tax_rate !== undefined && raw.tax_rate !== '';
  const taxRate = hasExplicitRate
    ? toFiniteNumber(raw.tax_rate, 0)
    : (raw.taxRate !== null && raw.taxRate !== undefined && raw.taxRate !== ''
        ? toFiniteNumber(raw.taxRate, 0)
        : (taxClass === 'taxable' ? 0.10 : 0));
  const hasExplicitTaxAmt = raw.tax_amount !== null && raw.tax_amount !== undefined && raw.tax_amount !== '';
  const taxAmount = hasExplicitTaxAmt
    ? Math.max(0, Math.round(toFiniteNumber(raw.tax_amount, 0)))
    : (raw.taxAmount !== null && raw.taxAmount !== undefined && raw.taxAmount !== ''
        ? Math.max(0, Math.round(toFiniteNumber(raw.taxAmount, 0)))
        : (taxClass === 'taxable' && taxRate > 0 && Number.isFinite(amount)
            ? Math.floor((amount * taxRate) / (1 + taxRate))
            : 0));
  const hasExplicitCreditRate = raw.credit_rate !== null && raw.credit_rate !== undefined && raw.credit_rate !== '';
  const creditRate = hasExplicitCreditRate
    ? toFiniteNumber(raw.credit_rate, 0)
    : (raw.creditRate !== null && raw.creditRate !== undefined && raw.creditRate !== ''
        ? toFiniteNumber(raw.creditRate, 0)
        : resolveDefaultCreditRate(entryCtx.txDate, taxClass, entryCtx.invoiceNumber));
  const rawRatio = raw.apportionment_ratio ?? raw.apportionmentRatio;
  const apportionmentRatio =
    rawRatio === null || rawRatio === undefined || rawRatio === ''
      ? null
      : Math.min(Math.max(toFiniteNumber(rawRatio, 1), 0), 1);

  return {
    id: raw.id || makeId('jl'),
    entry_id: entryCtx.entryId || raw.entry_id || null,
    line_no: lineNo,
    account_code: accountCode,
    side,
    amount,
    tax_class: taxClass,
    tax_rate: taxRate,
    tax_amount: taxAmount,
    credit_rate: creditRate,
    apportionment_ratio: apportionmentRatio,
    memo: raw.memo ? String(raw.memo) : '',
  };
}

/**
 * Validates double-entry lines:
 *  - At least 2 lines (at least 1 debit and 1 credit)
 *  - Valid side ('debit' | 'credit')
 *  - Valid non-empty account_code (and known account if knownAccounts provided)
 *  - Strict integer yen amount >= 0
 *  - Σdebit === Σcredit && Σdebit > 0
 */
export function validateBalancedLines(lines = [], opts = {}) {
  const errors = [];
  if (!Array.isArray(lines) || lines.length < 2) {
    return {
      ok: false,
      errors: ['Journal entry must have at least 2 lines (1 debit and 1 credit).'],
      debitTotal: 0,
      creditTotal: 0,
      diff: 0,
      normalizedLines: [],
    };
  }

  const knownCodes = Array.isArray(opts.knownAccounts) && opts.knownAccounts.length > 0
    ? new Set(opts.knownAccounts.map((a) => String(a.code)))
    : null;

  let debitTotal = 0;
  let creditTotal = 0;
  let debitCount = 0;
  let creditCount = 0;
  const normalizedLines = [];

  lines.forEach((raw, idx) => {
    const accountCode = getLineAccountCode(raw);
    const side = getLineSide(raw);
    const amount = Number(raw?.amount);

    if (!accountCode) {
      errors.push(`Line ${idx + 1}: account_code is required.`);
    } else if (knownCodes && !knownCodes.has(accountCode)) {
      errors.push(`Line ${idx + 1}: unknown account_code "${accountCode}".`);
    }

    if (side !== 'debit' && side !== 'credit') {
      errors.push(`Line ${idx + 1}: side must be "debit" or "credit".`);
    }

    if (raw?.amount === null || raw?.amount === undefined || raw?.amount === '' || !Number.isFinite(amount)) {
      errors.push(`Line ${idx + 1}: amount must be a finite integer yen value.`);
    } else if (!Number.isInteger(amount)) {
      errors.push(`Line ${idx + 1}: amount (${amount}) must be an integer yen amount.`);
    } else if (amount < 0) {
      errors.push(`Line ${idx + 1}: amount (${amount}) cannot be negative.`);
    } else {
      if (side === 'debit') {
        debitTotal += amount;
        debitCount += 1;
      } else if (side === 'credit') {
        creditTotal += amount;
        creditCount += 1;
      }
    }

    normalizedLines.push(
      normalizeLine(raw, idx + 1, {
        txDate: opts.txDate || null,
        invoiceNumber: opts.invoiceNumber || null,
        entryId: opts.entryId || null,
        knownAccounts: opts.knownAccounts || SYSTEM_ACCOUNTS,
      })
    );
  });

  if (debitCount === 0 || creditCount === 0) {
    errors.push('Journal entry must include at least one debit line and one credit line.');
  }

  const diff = debitTotal - creditTotal;
  if (diff !== 0) {
    errors.push(`Unbalanced entry: Σdebit (${debitTotal}) !== Σcredit (${creditTotal}), diff=${diff}.`);
  }
  if (debitTotal <= 0 && creditTotal <= 0) {
    errors.push('Journal entry total must be greater than 0 JPY.');
  }

  return {
    ok: errors.length === 0,
    errors,
    debitTotal,
    creditTotal,
    diff,
    normalizedLines,
  };
}

/**
 * Produces an immutable plain-object snapshot suitable for journal_audit_log JSONB.
 */
export function buildAuditSnapshot(entry, lines = []) {
  if (!entry) return null;
  const normalizedLines = Array.isArray(lines)
    ? [...lines]
        .map((l) => ({
          line_no: l.line_no,
          account_code: l.account_code ?? l.accountCode,
          side: l.side,
          amount: Number(l.amount),
          tax_class: l.tax_class ?? l.taxClass ?? 'out_of_scope',
          tax_rate: toFiniteNumber(l.tax_rate ?? l.taxRate, 0),
          tax_amount: Math.round(toFiniteNumber(l.tax_amount ?? l.taxAmount, 0)),
          credit_rate: l.credit_rate ?? l.creditRate ?? null,
          apportionment_ratio: l.apportionment_ratio ?? l.apportionmentRatio ?? null,
          memo: l.memo || '',
        }))
        .sort((a, b) => a.line_no - b.line_no)
    : [];

  return {
    id: entry.id,
    usuario_id: entry.usuario_id ?? null,
    ano_fiscal: entry.ano_fiscal,
    entry_no: entry.entry_no,
    tx_date: entry.tx_date,
    description: entry.description || '',
    vendor_name: entry.vendor_name || '',
    invoice_number: entry.invoice_number || '',
    doc_type: entry.doc_type || 'manual',
    source_table: entry.source_table ?? null,
    source_id: entry.source_id ?? null,
    status: entry.status,
    reverses_entry_id: entry.reverses_entry_id ?? null,
    version: entry.version,
    integrity_hash: entry.integrity_hash,
    lines: normalizedLines,
  };
}

function getNextEntryNo(existingEntries = [], anoFiscal) {
  let maxNo = 0;
  for (const e of existingEntries) {
    if (Number(e.ano_fiscal) === Number(anoFiscal)) {
      const n = Number(e.entry_no);
      if (Number.isFinite(n) && n > maxNo) maxNo = n;
    }
  }
  return maxNo + 1;
}

function computeHashPayload(entry, lines) {
  return {
    ano_fiscal: entry.ano_fiscal,
    entry_no: entry.entry_no,
    tx_date: entry.tx_date,
    description: entry.description,
    vendor_name: entry.vendor_name,
    invoice_number: entry.invoice_number,
    source_table: entry.source_table,
    source_id: entry.source_id,
    status: entry.status,
    reverses_entry_id: entry.reverses_entry_id,
    version: entry.version,
    lines: lines.map((l) => ({
      line_no: l.line_no,
      account_code: l.account_code,
      side: l.side,
      amount: l.amount,
      tax_class: l.tax_class,
      tax_rate: l.tax_rate,
      tax_amount: l.tax_amount,
    })),
  };
}

function createAuditRecord({
  usuarioId = null,
  entryId,
  action,
  reason = '',
  beforeSnapshot = null,
  afterSnapshot = null,
  actorId = null,
  now = new Date().toISOString(),
}) {
  return {
    id: makeId('jal'),
    usuario_id: usuarioId,
    entry_id: entryId,
    action,
    reason: String(reason || ''),
    before_snapshot: beforeSnapshot,
    after_snapshot: afterSnapshot,
    actor_id: actorId ?? usuarioId ?? null,
    created_at: now,
  };
}

/**
 * Creates a balanced posted journal entry (version 1) + immutable create audit log row.
 */
export function createJournalEntry({
  entry = {},
  lines = [],
  fiscalSettings = null,
  actorId = null,
  existingAuditLog = [],
  existingEntries = [],
  knownAccounts = SYSTEM_ACCOUNTS,
  now = new Date().toISOString(),
  allowLocked = false,
} = {}) {
  const txDate = normalizeDateStr(entry.tx_date ?? entry.txDate ?? entry.date);
  if (!txDate) {
    return {
      ok: false,
      errors: ['Valid tx_date (YYYY-MM-DD) is required.'],
      entry: null,
      lines: [],
      auditRecord: null,
      auditLog: Array.isArray(existingAuditLog) ? [...existingAuditLog] : [],
    };
  }

  const anoFiscal = Number(entry.ano_fiscal ?? entry.anoFiscal ?? txDate.slice(0, 4));
  const isLocked = Boolean(fiscalSettings?.locked_at);
  if (isLocked && !allowLocked) {
    return {
      ok: false,
      errors: [`Fiscal year ${anoFiscal} is locked; posting new entries is blocked.`],
      entry: null,
      lines: [],
      auditRecord: null,
      auditLog: Array.isArray(existingAuditLog) ? [...existingAuditLog] : [],
    };
  }

  const entryId = entry.id || makeId('je');
  const invoiceNumber = String(entry.invoice_number ?? entry.invoiceNumber ?? '').trim();

  const validation = validateBalancedLines(lines, {
    knownAccounts,
    txDate,
    invoiceNumber,
    entryId,
  });

  if (!validation.ok) {
    return {
      ok: false,
      errors: validation.errors,
      entry: null,
      lines: [],
      auditRecord: null,
      auditLog: Array.isArray(existingAuditLog) ? [...existingAuditLog] : [],
    };
  }

  const entryNo = Number.isInteger(Number(entry.entry_no ?? entry.entryNo)) && Number(entry.entry_no ?? entry.entryNo) > 0
    ? Number(entry.entry_no ?? entry.entryNo)
    : getNextEntryNo(existingEntries, anoFiscal);

  const usuarioId = entry.usuario_id ?? entry.usuarioId ?? null;
  const createdEntry = {
    id: entryId,
    usuario_id: usuarioId,
    ano_fiscal: anoFiscal,
    entry_no: entryNo,
    tx_date: txDate,
    description: String(entry.description || '').trim(),
    vendor_name: String(entry.vendor_name ?? entry.vendorName ?? '').trim(),
    invoice_number: invoiceNumber,
    doc_type: String(entry.doc_type ?? entry.docType ?? 'manual').trim(),
    source_table: entry.source_table ?? entry.sourceTable ?? null,
    source_id: entry.source_id ?? entry.sourceId ?? null,
    status: entry.status === 'draft' ? 'draft' : 'posted',
    reverses_entry_id: entry.reverses_entry_id ?? entry.reversesEntryId ?? null,
    version: 1,
    integrity_hash: '',
    created_at: entry.created_at || now,
    updated_at: now,
  };

  const finalLines = validation.normalizedLines.map((l) => ({
    ...l,
    entry_id: entryId,
  }));

  createdEntry.integrity_hash = computeEntryHash(computeHashPayload(createdEntry, finalLines));

  const auditRecord = createAuditRecord({
    usuarioId,
    entryId,
    action: 'create',
    reason: entry.audit_reason || 'Initial journal entry creation',
    beforeSnapshot: null,
    afterSnapshot: buildAuditSnapshot(createdEntry, finalLines),
    actorId,
    now,
  });

  const auditLog = [...(Array.isArray(existingAuditLog) ? existingAuditLog : []), auditRecord];

  return {
    ok: true,
    errors: [],
    entry: createdEntry,
    lines: finalLines,
    debitTotal: validation.debitTotal,
    creditTotal: validation.creditTotal,
    auditRecord,
    auditLog,
  };
}

function resolveAccountInput(code, fallback) {
  if (!code) return fallback;
  const raw = String(code).trim();
  const mappedNta = ntaCodeToAccountCode(raw);
  if (mappedNta) return mappedNta;
  return raw;
}

/**
 * かんたん取引入力 helper — builds balanced double-entry entries without requiring
 * the user to understand 借方/貸方.
 *
 * Supported kinds:
 *  - 'income'        : 借方 paymentAccountCode / 貸方 categoryCode (default 401 売上高)
 *  - 'expense'       : Supports non_deductible → 105 事業主貸 & mixed 家事按分 split
 *  - 'owner_draw'    : 借方 105 事業主貸 / 貸方 paymentAccountCode
 *  - 'owner_deposit' : 借方 paymentAccountCode / 貸方 205 事業主借
 *  - 'transfer'      : 借方 categoryCode (destination) / 貸方 paymentAccountCode (source)
 */
export function createSimpleTransaction({
  kind,
  date,
  amount,
  categoryCode,
  paymentAccountCode,
  description = '',
  vendorName = '',
  invoiceNumber = '',
  taxClass = null,
  taxRate = null,
  apportionmentRatio = null,
  deductibleStatus = 'deductible',
  docType = 'simple_input',
  sourceTable = null,
  sourceId = null,
  usuarioId = null,
  actorId = null,
  fiscalSettings = null,
  existingEntries = [],
  existingAuditLog = [],
  knownAccounts = SYSTEM_ACCOUNTS,
  now = new Date().toISOString(),
  allowLocked = false,
} = {}) {
  const txKind = String(kind || '').toLowerCase().trim();
  if (!SIMPLE_TX_KINDS.includes(txKind)) {
    return {
      ok: false,
      errors: [`Unsupported simple transaction kind "${kind}". Expected one of: ${SIMPLE_TX_KINDS.join(', ')}.`],
      entry: null,
      lines: [],
      auditRecord: null,
    };
  }

  const gross = Number(amount);
  if (!Number.isFinite(gross) || !Number.isInteger(gross) || gross <= 0) {
    return {
      ok: false,
      errors: [`Amount (${amount}) must be a positive integer yen value.`],
      entry: null,
      lines: [],
      auditRecord: null,
    };
  }

  const paymentAcct = resolveAccountInput(paymentAccountCode, DEFAULT_ACCOUNT_CODES.BANK);
  const lines = [];

  if (txKind === 'income') {
    const revAcct = resolveAccountInput(categoryCode, DEFAULT_ACCOUNT_CODES.SALES);
    const resolvedTax = taxClass || getAccountByCode(revAcct, knownAccounts)?.defaultTaxClass || 'taxable';
    lines.push({ account_code: paymentAcct, side: 'debit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0 });
    lines.push({ account_code: revAcct, side: 'credit', amount: gross, tax_class: resolvedTax, tax_rate: taxRate });
  } else if (txKind === 'expense') {
    const expAcct = resolveAccountInput(categoryCode, DEFAULT_ACCOUNT_CODES.MISC_EXPENSE);
    const status = String(deductibleStatus || 'deductible').toLowerCase().trim();
    const resolvedTax = taxClass || getAccountByCode(expAcct, knownAccounts)?.defaultTaxClass || 'taxable';

    if (status === 'non_deductible') {
      // Strictly redirect non-deductible personal items (taxes/fines/国保/年金) to 105 事業主貸
      lines.push({
        account_code: DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS,
        side: 'debit',
        amount: gross,
        tax_class: 'out_of_scope',
        tax_rate: 0,
        apportionment_ratio: 0,
        memo: '非課税/必要経費不算入 (事業主貸)',
      });
    } else {
      const hasRatio = apportionmentRatio !== null && apportionmentRatio !== undefined && apportionmentRatio !== '';
      let ratio = 1;
      if (hasRatio) {
        const raw = Number(apportionmentRatio);
        if (Number.isFinite(raw)) {
          ratio = raw > 1 && raw <= 100 ? raw / 100 : raw;
          ratio = Math.min(Math.max(ratio, 0), 1);
        }
      } else if (status === 'partial_apportionment_required') {
        ratio = 0.5;
      }

      const businessShare = Math.round(gross * ratio);
      const personalShare = gross - businessShare;

      if (businessShare > 0) {
        lines.push({
          account_code: expAcct,
          side: 'debit',
          amount: businessShare,
          tax_class: resolvedTax,
          tax_rate: taxRate,
          apportionment_ratio: ratio,
          memo: personalShare > 0 ? `家事按分 ${Math.round(ratio * 100)}%` : '',
        });
      }
      if (personalShare > 0) {
        lines.push({
          account_code: DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS,
          side: 'debit',
          amount: personalShare,
          tax_class: 'out_of_scope',
          tax_rate: 0,
          apportionment_ratio: 1 - ratio,
          memo: `家事分 ${Math.round((1 - ratio) * 100)}% (事業主貸)`,
        });
      }
    }

    lines.push({
      account_code: paymentAcct,
      side: 'credit',
      amount: gross,
      tax_class: 'out_of_scope',
      tax_rate: 0,
    });
  } else if (txKind === 'owner_draw') {
    lines.push({ account_code: DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS, side: 'debit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0 });
    lines.push({ account_code: paymentAcct, side: 'credit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0 });
  } else if (txKind === 'owner_deposit') {
    lines.push({ account_code: paymentAcct, side: 'debit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0 });
    lines.push({ account_code: DEFAULT_ACCOUNT_CODES.OWNER_BORROWINGS, side: 'credit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0 });
  } else if (txKind === 'transfer') {
    const destAcct = resolveAccountInput(categoryCode, DEFAULT_ACCOUNT_CODES.CASH);
    if (destAcct === paymentAcct) {
      return {
        ok: false,
        errors: ['Transfer source and destination accounts must be different.'],
        entry: null,
        lines: [],
        auditRecord: null,
      };
    }
    lines.push({ account_code: destAcct, side: 'debit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0 });
    lines.push({ account_code: paymentAcct, side: 'credit', amount: gross, tax_class: 'out_of_scope', tax_rate: 0 });
  }

  return createJournalEntry({
    entry: {
      usuario_id: usuarioId,
      tx_date: date,
      description,
      vendor_name: vendorName,
      invoice_number: invoiceNumber,
      doc_type: docType,
      source_table: sourceTable,
      source_id: sourceId,
    },
    lines,
    fiscalSettings,
    actorId,
    existingEntries,
    existingAuditLog,
    knownAccounts,
    now,
    allowLocked,
  });
}

/**
 * Corrects an existing posted journal entry.
 * When `excellentMode || locked` is true (優良な電子帳簿保存 / locked year),
 * NEVER mutates lines in place: instead marks the original as `status: 'reversed'`,
 * emits a reversing entry (赤黒取消: debit <-> credit flipped), and emits a new
 * corrected entry linked via `reverses_entry_id`, with append-only audit records.
 */
export function reverseAndCorrectEntry({
  originalEntry,
  originalLines = [],
  correctedInput = null,
  reason = '',
  excellentMode = false,
  locked = false,
  actorId = null,
  fiscalSettings = null,
  existingEntries = [],
  knownAccounts = SYSTEM_ACCOUNTS,
  now = new Date().toISOString(),
} = {}) {
  if (!originalEntry || !originalEntry.id) {
    return { ok: false, errors: ['originalEntry with id is required.'] };
  }
  if (!Array.isArray(originalLines) || originalLines.length < 2) {
    return { ok: false, errors: ['originalLines must contain the balanced lines of the original entry.'] };
  }

  const requireRedBlack = Boolean(
    excellentMode ||
    locked ||
    fiscalSettings?.excellent_electronic_books_enabled ||
    fiscalSettings?.locked_at
  );

  const beforeSnapshot = buildAuditSnapshot(originalEntry, originalLines);
  const effectiveReason = String(reason || '').trim() || 'Entry correction';
  const usuarioId = originalEntry.usuario_id ?? null;

  if (requireRedBlack) {
    if (originalEntry.status === 'reversed') {
      return {
        ok: false,
        errors: [`Entry ${originalEntry.id} has already been reversed.`],
      };
    }

    const workingEntries = [...(Array.isArray(existingEntries) ? existingEntries : []), originalEntry];

    // 1. Mark original as reversed (lines untouched for immutable audit trail)
    const updatedOriginal = {
      ...originalEntry,
      status: 'reversed',
      version: (Number(originalEntry.version) || 1) + 1,
      updated_at: now,
    };

    // 2. Reversing entry flipping debit <-> credit exactly
    const flippedLines = originalLines.map((l) => ({
      account_code: getLineAccountCode(l),
      side: getLineSide(l) === 'debit' ? 'credit' : 'debit',
      amount: Number(l.amount),
      tax_class: l.tax_class ?? l.taxClass ?? 'out_of_scope',
      tax_rate: l.tax_rate ?? l.taxRate ?? 0,
      tax_amount: l.tax_amount ?? l.taxAmount ?? 0,
      credit_rate: l.credit_rate ?? l.creditRate ?? null,
      apportionment_ratio: l.apportionment_ratio ?? l.apportionmentRatio ?? null,
      memo: `赤黒取消: ${l.memo || originalEntry.description || ''}`.trim(),
    }));

    const reverseResult = createJournalEntry({
      entry: {
        usuario_id: usuarioId,
        ano_fiscal: originalEntry.ano_fiscal,
        tx_date: originalEntry.tx_date,
        description: `[赤黒取消] ${originalEntry.description || ''}`.trim(),
        vendor_name: originalEntry.vendor_name || '',
        invoice_number: originalEntry.invoice_number || '',
        doc_type: 'red_black_reversal',
        source_table: null,
        source_id: null,
        reverses_entry_id: originalEntry.id,
        audit_reason: effectiveReason,
      },
      lines: flippedLines,
      fiscalSettings,
      actorId,
      existingEntries: workingEntries,
      knownAccounts,
      now,
      allowLocked: true,
    });

    if (!reverseResult.ok) {
      return { ok: false, errors: reverseResult.errors };
    }

    const auditRecords = [
      createAuditRecord({
        usuarioId,
        entryId: originalEntry.id,
        action: 'reverse',
        reason: effectiveReason,
        beforeSnapshot,
        afterSnapshot: buildAuditSnapshot(reverseResult.entry, reverseResult.lines),
        actorId,
        now,
      }),
    ];

    workingEntries.push(reverseResult.entry);

    // 3. Optional new corrected entry (linked via reverses_entry_id)
    let correctEntry = null;
    let correctLines = [];
    if (correctedInput) {
      let corrResult;
      if (Array.isArray(correctedInput.lines) && correctedInput.lines.length >= 2) {
        corrResult = createJournalEntry({
          entry: {
            usuario_id: usuarioId,
            ano_fiscal: correctedInput.ano_fiscal ?? originalEntry.ano_fiscal,
            tx_date: correctedInput.tx_date ?? correctedInput.date ?? originalEntry.tx_date,
            description: correctedInput.description ?? originalEntry.description,
            vendor_name: correctedInput.vendor_name ?? correctedInput.vendorName ?? originalEntry.vendor_name,
            invoice_number: correctedInput.invoice_number ?? correctedInput.invoiceNumber ?? originalEntry.invoice_number,
            doc_type: correctedInput.doc_type ?? 'red_black_correction',
            source_table: null,
            source_id: null,
            reverses_entry_id: originalEntry.id,
            audit_reason: effectiveReason,
          },
          lines: correctedInput.lines,
          fiscalSettings,
          actorId,
          existingEntries: workingEntries,
          knownAccounts,
          now,
          allowLocked: true,
        });
      } else if (correctedInput.kind) {
        corrResult = createSimpleTransaction({
          ...correctedInput,
          date: correctedInput.date ?? originalEntry.tx_date,
          usuarioId,
          actorId,
          fiscalSettings,
          existingEntries: workingEntries,
          knownAccounts,
          now,
          allowLocked: true,
        });
        if (corrResult.ok) {
          corrResult.entry.reverses_entry_id = originalEntry.id;
          corrResult.entry.doc_type = 'red_black_correction';
          corrResult.entry.source_table = null;
          corrResult.entry.source_id = null;
          corrResult.entry.integrity_hash = computeEntryHash(computeHashPayload(corrResult.entry, corrResult.lines));
        }
      } else {
        return {
          ok: false,
          errors: ['correctedInput must provide either balanced `lines` or a simple transaction `kind`.'],
        };
      }

      if (!corrResult.ok) {
        return { ok: false, errors: corrResult.errors };
      }

      correctEntry = corrResult.entry;
      correctLines = corrResult.lines;
      auditRecords.push(
        createAuditRecord({
          usuarioId,
          entryId: correctEntry.id,
          action: 'correct',
          reason: effectiveReason,
          beforeSnapshot,
          afterSnapshot: buildAuditSnapshot(correctEntry, correctLines),
          actorId,
          now,
        })
      );
    }

    return {
      ok: true,
      mode: 'red_black',
      updatedOriginal,
      reverseEntry: reverseResult.entry,
      reverseLines: reverseResult.lines,
      correctEntry,
      correctLines,
      auditRecords,
    };
  }

  // Standard unlocked / non-excellent mode: audited versioned update
  if (!correctedInput) {
    return { ok: false, errors: ['correctedInput is required to update an entry.'] };
  }

  const nextTxDate = normalizeDateStr(correctedInput.tx_date ?? correctedInput.date ?? originalEntry.tx_date);
  if (!nextTxDate) {
    return { ok: false, errors: ['Valid tx_date (YYYY-MM-DD) is required.'] };
  }

  const nextLinesInput = Array.isArray(correctedInput.lines) ? correctedInput.lines : originalLines;
  const validation = validateBalancedLines(nextLinesInput, {
    knownAccounts,
    txDate: nextTxDate,
    invoiceNumber: correctedInput.invoice_number ?? originalEntry.invoice_number,
    entryId: originalEntry.id,
  });

  if (!validation.ok) {
    return { ok: false, errors: validation.errors };
  }

  const updatedEntry = {
    ...originalEntry,
    tx_date: nextTxDate,
    ano_fiscal: Number(nextTxDate.slice(0, 4)),
    description: correctedInput.description ?? originalEntry.description,
    vendor_name: correctedInput.vendor_name ?? correctedInput.vendorName ?? originalEntry.vendor_name,
    invoice_number: correctedInput.invoice_number ?? correctedInput.invoiceNumber ?? originalEntry.invoice_number,
    version: (Number(originalEntry.version) || 1) + 1,
    updated_at: now,
  };
  const updatedLines = validation.normalizedLines.map((l) => ({ ...l, entry_id: originalEntry.id }));
  updatedEntry.integrity_hash = computeEntryHash(computeHashPayload(updatedEntry, updatedLines));

  const auditRecord = createAuditRecord({
    usuarioId,
    entryId: updatedEntry.id,
    action: 'correct',
    reason: effectiveReason,
    beforeSnapshot,
    afterSnapshot: buildAuditSnapshot(updatedEntry, updatedLines),
    actorId,
    now,
  });

  return {
    ok: true,
    mode: 'in_place_audited',
    updatedOriginal: updatedEntry,
    updatedLines,
    reverseEntry: null,
    reverseLines: [],
    correctEntry: updatedEntry,
    correctLines: updatedLines,
    auditRecords: [auditRecord],
  };
}

/**
 * Enforces silent delete blocking when `excellentMode` (優良な電子帳簿保存) or
 * fiscal year lock is active. Always emits a `delete_attempt_blocked` audit row
 * when blocked so the trail remains tamper-evident.
 */
export function attemptDeleteEntry({
  entry,
  lines = [],
  excellentMode = false,
  locked = false,
  fiscalSettings = null,
  reason = 'Delete requested',
  actorId = null,
  now = new Date().toISOString(),
} = {}) {
  const isProtected = Boolean(
    excellentMode ||
    locked ||
    fiscalSettings?.excellent_electronic_books_enabled ||
    fiscalSettings?.locked_at
  );

  if (isProtected) {
    const auditRecord = createAuditRecord({
      usuarioId: entry?.usuario_id ?? null,
      entryId: entry?.id ?? null,
      action: 'delete_attempt_blocked',
      reason: String(reason || 'Silent delete blocked under 優良な電子帳簿保存 / locked fiscal year'),
      beforeSnapshot: buildAuditSnapshot(entry, lines),
      afterSnapshot: null,
      actorId,
      now,
    });
    return {
      ok: false,
      blocked: true,
      error: 'DELETE_BLOCKED_ELECTRONIC_BOOKS',
      message: 'Silent deletion is prohibited when 優良な電子帳簿保存 or year lock is enabled. Use reverseAndCorrectEntry (赤黒訂正仕訳) instead.',
      auditRecord,
    };
  }

  return {
    ok: true,
    blocked: false,
    error: null,
    message: 'Delete allowed (fiscal year unlocked and excellent electronic books mode disabled).',
    auditRecord: null,
  };
}
