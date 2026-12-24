/**
 * Idempotent Bridge: V2 Operational Tables → V3 Double-Entry Journal Entries
 * Pure ESM module — zero DOM or network dependencies.
 *
 * Maps:
 *  - resumo_mensal  → 借方 103 売掛金 / 貸方 401 売上高 (gross revenue; NEVER subtracts desconto_mensal)
 *  - despesa        → Strict valor_dedutivel = 0 handling (non-deductible → 105 事業主貸),
 *                     mixed 家事按分 split (business → 601..618, private → 105 事業主貸),
 *                     credit side: 103 売掛金 if synced from desconto_mensal, else payment account (202/205/101/102)
 *  - fixed_assets   → Annual depreciation (借方 611 減価償却費 + optional 105 事業主貸 / 貸方 111..113)
 *
 * Idempotency key: (source_table, source_id). Existing posted/reversed entries are skipped cleanly.
 */

import {
  DEFAULT_ACCOUNT_CODES,
  SYSTEM_ACCOUNTS,
  ntaCodeToAccountCode,
} from './chart-of-accounts.js';
import { createJournalEntry } from './journal-engine.js';
import { resolveExpenseDeductible } from '../tax/income-tax-engine.js';
import { calcAnnualDepreciation } from '../tax/depreciation.js';
import { normalizeDateStr, toFiniteNumber } from '../tax/rules-jp.js';

function isDespesaSyncedFromDesconto(d = {}) {
  if (d.desconto_mensal_id !== null && d.desconto_mensal_id !== undefined && String(d.desconto_mensal_id).trim() !== '') {
    return true;
  }
  const src = String(d.source || d.origem || '').toLowerCase().trim();
  return src === 'desconto_mensal' || src === 'salary_deduction';
}

function makeSourceKey(sourceTable, sourceId) {
  return `${String(sourceTable || '').trim()}::${String(sourceId || '').trim()}`;
}

function lastDayOfMonth(year, month) {
  const y = Number(year);
  const m = Math.min(Math.max(Number(month) || 1, 1), 12);
  const d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function resolveResumoDate(r = {}, fallbackYear = 2026) {
  const explicit = normalizeDateStr(r.data_referencia ?? r.data_pagamento ?? r.tx_date ?? r.data);
  if (explicit) return explicit;
  const y = toFiniteNumber(r.ano, fallbackYear);
  const m = toFiniteNumber(r.mes, 12);
  return lastDayOfMonth(y, m);
}

function resolvePaymentCreditAccount(d = {}) {
  if (isDespesaSyncedFromDesconto(d)) {
    // Payroll/invoice deductions offset gross AR (103 売掛金) created by resumo_mensal
    return DEFAULT_ACCOUNT_CODES.AR;
  }
  const explicit = String(d.payment_account_code ?? d.paymentAccountCode ?? '').trim();
  if (explicit) return explicit;

  const method = String(d.metodo_pagamento ?? d.payment_method ?? d.forma_pagamento ?? '').toLowerCase().trim();
  if (['cash', 'dinheiro', 'efectivo', '現金'].some((k) => method.includes(k))) {
    return DEFAULT_ACCOUNT_CODES.CASH;
  }
  if (['bank', 'transfer', '振込', '普通預金', 'pix', 'debito', 'débito', 'banco'].some((k) => method.includes(k))) {
    return DEFAULT_ACCOUNT_CODES.BANK;
  }
  if (['card', 'credit', 'credito', 'crédito', 'カード', '未払', 'payable', 'unpaid', 'tarjeta'].some((k) => method.includes(k))) {
    return DEFAULT_ACCOUNT_CODES.UNPAID;
  }
  // Default sole-proprietor out-of-pocket / personal account payment
  return DEFAULT_ACCOUNT_CODES.OWNER_BORROWINGS;
}

/**
 * Pure idempotent synchronization builder.
 * Never mutates input arrays or calls network/DOM.
 */
export function buildSyncedJournalEntries({
  year = 2026,
  resumos = [],
  descontos = [],
  despesas = [],
  fixedAssets = [],
  existingEntries = [],
  profile = {},
  fiscalSettings = null,
  usuarioId = null,
  actorId = null,
  now = new Date().toISOString(),
} = {}) {
  const y = toFiniteNumber(year, 2026);
  const existingKeys = new Set();
  const workingEntries = Array.isArray(existingEntries) ? [...existingEntries] : [];

  for (const e of workingEntries) {
    const st = String(e?.status || 'posted').toLowerCase();
    if (st === 'posted' || st === 'reversed') {
      if (e.source_table && e.source_id !== null && e.source_id !== undefined && String(e.source_id) !== '') {
        existingKeys.add(makeSourceKey(e.source_table, e.source_id));
      }
    }
  }

  const createdEntries = [];
  const createdLines = [];
  const auditLog = [];
  const skipped = [];
  const errors = [];
  const bySource = {
    resumo_mensal: 0,
    despesa: 0,
    fixed_assets: 0,
  };
  let nonDeductibleAsOwnerDrawCount = 0;
  let nonDeductibleAsOwnerDrawTotal = 0;

  const isCtExempt = String(profile?.consumption_tax_method || 'exempt').toLowerCase() === 'exempt';

  function pushCreated(result, sourceTable, sourceId) {
    if (!result.ok) {
      errors.push({ sourceTable, sourceId, errors: result.errors });
      return false;
    }
    const entryWithLines = { ...result.entry, lines: result.lines };
    createdEntries.push(entryWithLines);
    createdLines.push(...result.lines);
    if (result.auditRecord) auditLog.push(result.auditRecord);
    workingEntries.push(entryWithLines);
    existingKeys.add(makeSourceKey(sourceTable, sourceId));
    bySource[sourceTable] = (bySource[sourceTable] || 0) + 1;
    return true;
  }

  // ── 1. resumo_mensal → 借方 103 売掛金 / 貸方 401 売上高 (GROSS revenue!) ──
  for (const r of Array.isArray(resumos) ? resumos : []) {
    const rYear = toFiniteNumber(r.ano, y);
    if (rYear !== y) continue;

    const hours = Math.max(0, toFiniteNumber(r.total_horas, 0));
    const rate = Math.max(0, toFiniteNumber(r.valor_hora, 0));
    const extraPay = Math.max(0, toFiniteNumber(r.total_adicional_extra, 0));
    const nightPay = Math.max(0, toFiniteNumber(r.total_adicional_noturno, 0));
    const grossSales = Math.round(hours * rate + extraPay + nightPay);

    const sourceId = r.id !== undefined && r.id !== null && String(r.id).trim() !== ''
      ? String(r.id)
      : `${rYear}-${String(r.mes || 1).padStart(2, '0')}`;
    const key = makeSourceKey('resumo_mensal', sourceId);

    if (existingKeys.has(key)) {
      skipped.push({ sourceTable: 'resumo_mensal', sourceId, reason: 'already_synced' });
      continue;
    }
    if (grossSales <= 0) {
      skipped.push({ sourceTable: 'resumo_mensal', sourceId, reason: 'zero_amount' });
      continue;
    }

    const txDate = resolveResumoDate(r, y);
    const revTaxClass = isCtExempt ? 'out_of_scope' : 'taxable';
    const result = createJournalEntry({
      entry: {
        usuario_id: usuarioId ?? r.usuario_id ?? null,
        ano_fiscal: y,
        tx_date: txDate,
        description: `月次売上 (${rYear}/${String(r.mes || '').padStart(2, '0')})`,
        vendor_name: r.cliente || r.contratante || profile?.cliente_padrao || '',
        doc_type: 'resumo_mensal',
        source_table: 'resumo_mensal',
        source_id: sourceId,
        audit_reason: 'Synced from resumo_mensal (gross revenue)',
      },
      lines: [
        {
          account_code: DEFAULT_ACCOUNT_CODES.AR,
          side: 'debit',
          amount: grossSales,
          tax_class: 'out_of_scope',
          tax_rate: 0,
        },
        {
          account_code: DEFAULT_ACCOUNT_CODES.SALES,
          side: 'credit',
          amount: grossSales,
          tax_class: revTaxClass,
          tax_rate: revTaxClass === 'taxable' ? 0.10 : 0,
        },
      ],
      fiscalSettings,
      actorId,
      existingEntries: workingEntries,
      knownAccounts: SYSTEM_ACCOUNTS,
      now,
      allowLocked: false,
    });

    pushCreated(result, 'resumo_mensal', sourceId);
  }

  // Track synced desconto_mensal IDs so unmatched ones are flagged without double-counting
  const syncedDescontoIds = new Set();

  // ── 2. despesa (incl. synced desconto_mensal) ──
  for (const d of Array.isArray(despesas) ? despesas : []) {
    const txDate = normalizeDateStr(d.data_despesa ?? d.data ?? d.tx_date) || `${y}-12-31`;
    const dYear = Number(txDate.slice(0, 4));
    if (dYear !== y) continue;

    if (d.desconto_mensal_id !== null && d.desconto_mensal_id !== undefined && String(d.desconto_mensal_id).trim() !== '') {
      syncedDescontoIds.add(String(d.desconto_mensal_id));
    }

    const sourceId = d.id !== undefined && d.id !== null && String(d.id).trim() !== ''
      ? String(d.id)
      : `${txDate}:${d.valor}:${d.descricao || ''}`;
    const key = makeSourceKey('despesa', sourceId);

    if (existingKeys.has(key)) {
      skipped.push({ sourceTable: 'despesa', sourceId, reason: 'already_synced' });
      continue;
    }

    const gross = Math.round(Math.max(0, toFiniteNumber(d.valor, 0)));
    if (gross <= 0) {
      skipped.push({ sourceTable: 'despesa', sourceId, reason: 'zero_amount' });
      continue;
    }

    // STRICT: resolveExpenseDeductible NEVER treats valor_dedutivel = 0 as falsy!
    const deductible = resolveExpenseDeductible(d);
    const clampedDed = Math.min(gross, Math.max(0, deductible));
    const personalShare = gross - clampedDed;
    const creditAccount = resolvePaymentCreditAccount(d);
    const expenseAccount = ntaCodeToAccountCode(d.categoria_code || '16') || DEFAULT_ACCOUNT_CODES.MISC_EXPENSE;
    const statusLower = String(d.deductible_status || '').toLowerCase().trim();
    const isNonDeductible = statusLower === 'non_deductible' || clampedDed === 0;

    const lines = [];
    if (isNonDeductible) {
      // STRICT: non-deductible items (住民税 / 所得税 / 国保 / 国民年金 / 私費) → 105 事業主貸, NEVER expense!
      nonDeductibleAsOwnerDrawCount += 1;
      nonDeductibleAsOwnerDrawTotal += gross;
      lines.push({
        account_code: DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS,
        side: 'debit',
        amount: gross,
        tax_class: 'out_of_scope',
        tax_rate: 0,
        apportionment_ratio: 0,
        memo: '非必要経費 (事業主貸)',
      });
    } else {
      const ratio = Math.round((clampedDed / gross) * 10000) / 10000;
      const lineTaxClass = isCtExempt
        ? 'out_of_scope'
        : String(d.tax_class || d.taxClass || 'taxable').toLowerCase();
      lines.push({
        account_code: expenseAccount,
        side: 'debit',
        amount: clampedDed,
        tax_class: lineTaxClass,
        tax_rate: lineTaxClass === 'taxable' ? toFiniteNumber(d.tax_rate, 0.10) : 0,
        apportionment_ratio: ratio,
        memo: personalShare > 0 ? `家事按分 ${Math.round(ratio * 100)}%` : '',
      });
      if (personalShare > 0) {
        lines.push({
          account_code: DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS,
          side: 'debit',
          amount: personalShare,
          tax_class: 'out_of_scope',
          tax_rate: 0,
          apportionment_ratio: Math.round((1 - ratio) * 10000) / 10000,
          memo: `家事分 ${Math.round((1 - ratio) * 100)}% (事業主貸)`,
        });
      }
    }

    lines.push({
      account_code: creditAccount,
      side: 'credit',
      amount: gross,
      tax_class: 'out_of_scope',
      tax_rate: 0,
      memo: isDespesaSyncedFromDesconto(d) ? '給与控除相殺 (売掛金)' : '',
    });

    const result = createJournalEntry({
      entry: {
        usuario_id: usuarioId ?? d.usuario_id ?? null,
        ano_fiscal: y,
        tx_date: txDate,
        description: String(d.descricao || d.estabelecimento || '経費').trim(),
        vendor_name: String(d.estabelecimento || d.vendor_name || '').trim(),
        invoice_number: String(d.invoice_number || d.numero_invoice || '').trim(),
        doc_type: isDespesaSyncedFromDesconto(d) ? 'desconto_mensal_synced' : 'despesa',
        source_table: 'despesa',
        source_id: sourceId,
        audit_reason: isNonDeductible
          ? 'Synced from despesa (non-deductible routed to 105 事業主貸)'
          : 'Synced from despesa',
      },
      lines,
      fiscalSettings,
      actorId,
      existingEntries: workingEntries,
      knownAccounts: SYSTEM_ACCOUNTS,
      now,
      allowLocked: false,
    });

    pushCreated(result, 'despesa', sourceId);
  }

  // Flag any desconto_mensal records not yet synced as despesa (never double-count!)
  const unmatchedDescontos = (Array.isArray(descontos) ? descontos : []).filter((dc) => {
    const id = dc?.id !== undefined && dc?.id !== null ? String(dc.id) : '';
    return id && !syncedDescontoIds.has(id);
  });

  // ── 3. fixed_assets annual depreciation → 借方 611 減価償却費 / 貸方 111 工具器具備品 ──
  for (const asset of Array.isArray(fixedAssets) ? fixedAssets : []) {
    const calc = calcAnnualDepreciation(asset, y);
    const annualAmt = Math.round(Math.max(0, toFiniteNumber(calc.annualAmount, 0)));
    const assetKey = asset.id !== undefined && asset.id !== null && String(asset.id).trim() !== ''
      ? String(asset.id)
      : String(asset.name || asset.nome || 'asset').trim();
    const sourceId = `${assetKey}:${y}`;
    const key = makeSourceKey('fixed_assets', sourceId);

    if (existingKeys.has(key)) {
      skipped.push({ sourceTable: 'fixed_assets', sourceId, reason: 'already_synced' });
      continue;
    }
    if (annualAmt <= 0) {
      skipped.push({ sourceTable: 'fixed_assets', sourceId, reason: 'zero_depreciation' });
      continue;
    }

    const dedAmt = Math.min(annualAmt, Math.max(0, Math.round(toFiniteNumber(calc.deductibleAmount, annualAmt))));
    const personalAmt = annualAmt - dedAmt;
    const creditAssetAccount = String(asset.asset_account_code ?? asset.account_code ?? DEFAULT_ACCOUNT_CODES.EQUIPMENT).trim() || DEFAULT_ACCOUNT_CODES.EQUIPMENT;

    const lines = [];
    if (dedAmt > 0) {
      lines.push({
        account_code: DEFAULT_ACCOUNT_CODES.DEPRECIATION,
        side: 'debit',
        amount: dedAmt,
        tax_class: 'non_taxable',
        tax_rate: 0,
        apportionment_ratio: calc.businessRatio,
        memo: `${y}年分 減価償却費 (${calc.method})`,
      });
    }
    if (personalAmt > 0) {
      lines.push({
        account_code: DEFAULT_ACCOUNT_CODES.OWNER_DRAWINGS,
        side: 'debit',
        amount: personalAmt,
        tax_class: 'out_of_scope',
        tax_rate: 0,
        apportionment_ratio: Math.round((1 - calc.businessRatio) * 10000) / 10000,
        memo: '減価償却費 家事分 (事業主貸)',
      });
    }
    lines.push({
      account_code: creditAssetAccount,
      side: 'credit',
      amount: annualAmt,
      tax_class: 'out_of_scope',
      tax_rate: 0,
    });

    const result = createJournalEntry({
      entry: {
        usuario_id: usuarioId ?? asset.usuario_id ?? null,
        ano_fiscal: y,
        tx_date: `${y}-12-31`,
        description: `減価償却費: ${asset.name || asset.nome || assetKey} (${y}年分)`,
        vendor_name: '',
        doc_type: 'depreciation',
        source_table: 'fixed_assets',
        source_id: sourceId,
        audit_reason: `Synced annual depreciation for ${sourceId}`,
      },
      lines,
      fiscalSettings,
      actorId,
      existingEntries: workingEntries,
      knownAccounts: SYSTEM_ACCOUNTS,
      now,
      allowLocked: false,
    });

    pushCreated(result, 'fixed_assets', sourceId);
  }

  return {
    entries: createdEntries,
    lines: createdLines,
    auditLog,
    skipped,
    errors,
    unmatchedDescontos,
    summary: {
      year: y,
      createdCount: createdEntries.length,
      skippedCount: skipped.length,
      errorCount: errors.length,
      unmatchedDescontosCount: unmatchedDescontos.length,
      bySource,
      nonDeductibleAsOwnerDrawCount,
      nonDeductibleAsOwnerDrawTotal,
    },
  };
}
