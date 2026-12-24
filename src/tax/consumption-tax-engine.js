/**
 * Japanese Consumption Tax Engine (消費税計算エンジン)
 * Pure ESM module covering FY2025–FY2028+:
 *  - 免税事業者 (exempt)
 *  - 2割特例 (2wari, through 2026)
 *  - 3割特例 (3wari, sole proprietors only, 2027–2028)
 *  - 簡易課税 (simplified, classes 1–6 deemed purchase rates 90/80/70/60/50/40%)
 *  - 本則課税 (standard, T+13 qualified invoices, book-only exceptions, <¥10k small amount,
 *             80/70/50/30/0% transitional credits, ¥1B→¥100M per-vendor cap)
 */

import {
  CONSUMPTION_TAX_REGIMES,
  INVOICE_SMALL_AMOUNT_EXCEPTION,
  NTA_EXPENSE_ACCOUNT_MAP,
  getFoodReducedTaxRate,
  getNonRegisteredVendorCap,
  getTransitionalCreditRate,
  isValidInvoiceNumber,
  normalizeDateStr,
  toFiniteNumber,
} from './rules-jp.js';

const NON_TAXABLE_ACCOUNT_CODES = new Set(['01', '08', '11', '12', '15', '18']); // 租税公課, 損害保険料, 減価償却費, 給料賃金, 利子割引料, 貸倒金
const INVALID_INVOICE_DOC_TYPES = new Set(['card_monthly_statement', 'internal_cash_slip']);

function resolveApportionmentRatio(d = {}) {
  const raw = d.apportionment_ratio;
  if (raw === null || raw === undefined || raw === '') return 1;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 1;
  const ratio = n > 1 && n <= 100 ? n / 100 : n;
  return Math.min(Math.max(ratio, 0), 1);
}

function getExpenseGross(d) {
  return Math.max(0, toFiniteNumber(d.valor, 0));
}

/**
 * Estimates consumption tax contained in a tax-inclusive expense row if explicit fields are absent.
 */
function resolveExpenseTax(d) {
  const tax8 = Math.max(0, toFiniteNumber(d.valor_consumo_tax_8, 0));
  const tax10 = Math.max(0, toFiniteNumber(d.valor_consumo_tax_10, 0));
  if (tax8 > 0 || tax10 > 0) {
    return { tax8, tax10, total: tax8 + tax10, estimated: false };
  }
  const explicitTotal = Math.max(0, toFiniteNumber(d.valor_consumo_tax, 0));
  if (explicitTotal > 0) {
    return { tax8: 0, tax10: explicitTotal, total: explicitTotal, estimated: false };
  }
  // Estimate assuming 10% tax-inclusive when taxable account
  const gross = getExpenseGross(d);
  const est = Math.floor((gross * 10) / 110);
  return { tax8: 0, tax10: est, total: est, estimated: true };
}

/**
 * Computes Consumption Tax return summary.
 * @param {object} params
 * @param {number} params.year
 * @param {string} params.regime - 'exempt' | '2wari' | '3wari' | 'simplified' | 'standard'
 * @param {number} [params.simplifiedClass=5] - 1..6 (default 5: service industry 50%)
 * @param {number} [params.taxableSales8=0] - Reduced-rate taxable sales (8%, or 1% during 2027-04-01..2029-03-31)
 * @param {number} [params.taxableSales10=0] - Standard-rate taxable sales (10%)
 * @param {string|null} [params.salesDate=null] - Optional representative date for reduced food rate lookup
 * @param {boolean} [params.salesTaxExclusive=false] - Set true if sales inputs are tax-exclusive
 * @param {Array} [params.despesas=[]]
 * @param {boolean} [params.smallAmountExceptionEligible=false]
 */
export function computeConsumptionTax({
  year = 2026,
  regime = 'exempt',
  simplifiedClass = 5,
  taxableSales8 = 0,
  taxableSales10 = 0,
  salesDate = null,
  salesTaxExclusive = false,
  despesas = [],
  smallAmountExceptionEligible = false,
} = {}) {
  const y = toFiniteNumber(year, 2026);
  const normalizedRegime = String(regime || 'exempt').toLowerCase().trim();
  const s8 = Math.max(0, toFiniteNumber(taxableSales8, 0));
  const s10 = Math.max(0, toFiniteNumber(taxableSales10, 0));

  // Reduced rate helper: 8% before 2027-04-01, 1% (0.78% national + 0.22% local) for 2027-04-01..2029-03-31
  const reducedRateInfo = getFoodReducedTaxRate(salesDate || null);
  const r8 = reducedRateInfo.total;
  const outputTax8 = salesTaxExclusive
    ? Math.floor(s8 * r8)
    : Math.floor((s8 * r8) / (1 + r8));
  const outputTax10 = salesTaxExclusive
    ? Math.floor(s10 * 0.10)
    : Math.floor((s10 * 10) / 110);
  const totalOutputTax = outputTax8 + outputTax10;

  const warnings = [];
  if (y >= 2027 && !salesDate) {
    warnings.push('令和9年度以降（2027-04-01〜2029-03-31）の食料品軽減税率引下げ（8%→1%）が適用される場合は salesDate または税率区分を確認してください。');
  }

  // Always compute invoice compliance stats across expenses for visibility.
  // Sort stably by transaction date ascending before per-vendor annual cap accumulation.
  const rawList = Array.isArray(despesas) ? despesas : [];
  const list = rawList
    .map((d, idx) => ({
      d,
      idx,
      sortDate: normalizeDateStr(d?.data_recibo || d?.data_despesa || d?.transaction_date) || `${y}-06-01`,
    }))
    .sort((a, b) => (a.sortDate < b.sortDate ? -1 : a.sortDate > b.sortDate ? 1 : a.idx - b.idx))
    .map(item => item.d);

  let invoiceCompliantCount = 0;
  let bookOnlyExceptionCount = 0;
  let transitionalCount = 0;
  let invalidDocCount = 0;
  let nonTaxableCount = 0;
  let totalRawInputTax = 0;
  let totalCreditableInputTax = 0;
  let totalNonCreditableTax = 0;
  let totalTransitionalCreditTax = 0;
  const vendorNonRegTotals = new Map();
  const perExpenseBreakdown = [];

  // Calendar-year sole proprietors start a tax period on YYYY-01-01.
  // The reduced ¥100M per-vendor cap applies ONLY to tax periods starting >= 2026-10-01 (i.e. FY2027+); FY2026 uses ¥1B.
  const periodStartForCap = `${y}-01-01`;
  const vendorCap = getNonRegisteredVendorCap(periodStartForCap);

  for (const d of list) {
    if (String(d.deductible_status || '').toLowerCase() === 'non_deductible') {
      nonTaxableCount++;
      continue;
    }
    const acctCode = String(d.categoria_code || '').padStart(2, '0');
    const acctMeta = NTA_EXPENSE_ACCOUNT_MAP[acctCode];
    const isNonTaxableAccount = NON_TAXABLE_ACCOUNT_CODES.has(acctCode) || (acctMeta && acctMeta.taxClass !== 'taxable');
    const fiscal = d.fiscal_data && typeof d.fiscal_data === 'object' ? d.fiscal_data : {};
    const bookException = String(
      fiscal.bookOnlyException ||
      fiscal.book_only_exception_applied ||
      fiscal.book_only_exception ||
      'none'
    );

    if (isNonTaxableAccount && bookException === 'none') {
      nonTaxableCount++;
      continue;
    }

    const gross = getExpenseGross(d);
    const txDate = normalizeDateStr(d.data_recibo || d.data_despesa || d.transaction_date) || `${y}-06-01`;
    const taxObj = resolveExpenseTax(d);
    const businessRatio = resolveApportionmentRatio(d);
    // 消費税法 Art. 30: only the business-use portion (家事按分) is eligible for input tax credit
    const rawTax = Math.floor(taxObj.total * businessRatio);
    totalRawInputTax += rawTax;

    const docType = String(d.document_type || fiscal.document_type || fiscal.documentType || '').toLowerCase().trim();
    const isInvalidDocType = INVALID_INVOICE_DOC_TYPES.has(docType);
    const complianceStatus = String(fiscal.invoice_compliance_status || fiscal.invoiceComplianceStatus || '').toLowerCase().trim();
    const isExplicitlyNonCompliant = complianceStatus === 'non_compliant';

    const invNum = String(d.numero_invoice || '').trim();
    const hasValidRegex = isValidInvoiceNumber(invNum);
    // Do NOT grant 100% credit to regex-only T+13 when fiscal compliance status explicitly says 'non_compliant'
    const validInvoice = !isInvalidDocType && (
      d.invoice_verificado === true ||
      (hasValidRegex && !isExplicitlyNonCompliant)
    );

    let appliedRate = 0;
    let creditSource = 'transitional';
    let capped = false;

    if (isInvalidDocType) {
      appliedRate = 0;
      creditSource = `invalid_document:${docType}`;
      invalidDocCount++;
    } else if (validInvoice) {
      appliedRate = 1.0;
      creditSource = 'qualified_invoice';
      invoiceCompliantCount++;
    } else if (bookException !== 'none') {
      appliedRate = 1.0;
      creditSource = `book_only:${bookException}`;
      bookOnlyExceptionCount++;
    } else if (
      smallAmountExceptionEligible &&
      txDate <= INVOICE_SMALL_AMOUNT_EXCEPTION.validUntil &&
      gross > 0 &&
      gross < INVOICE_SMALL_AMOUNT_EXCEPTION.maxTaxInclusiveJpy
    ) {
      appliedRate = 1.0;
      creditSource = 'small_amount_under_10k';
      bookOnlyExceptionCount++;
    } else {
      // Transitional credit (100% pre-2023-10 -> 80% -> 70% -> 50% -> 30% -> 0%)
      appliedRate = getTransitionalCreditRate(txDate);
      creditSource = 'transitional';
      transitionalCount++;

      // Check per-vendor annual cap (¥1B for period starting <2026-10-01, ¥100M for >=2026-10-01).
      // Do NOT merge blank/missing vendor names under a shared 'unknown' bucket.
      const vendorName = String(d.estabelecimento || '').trim();
      if (vendorName !== '') {
        const vendorKey = vendorName.toLowerCase();
        const prev = vendorNonRegTotals.get(vendorKey) || { name: vendorName, gross: 0 };
        if (prev.gross >= vendorCap) {
          appliedRate = 0;
          capped = true;
        } else if (prev.gross + gross > vendorCap) {
          const eligibleShare = (vendorCap - prev.gross) / gross;
          appliedRate = Math.round(appliedRate * eligibleShare * 10000) / 10000;
          capped = true;
        }
        prev.gross += gross;
        vendorNonRegTotals.set(vendorKey, prev);
      }
    }

    const creditableTax = Math.floor(rawTax * appliedRate);
    const nonCreditableTax = Math.max(0, rawTax - creditableTax);
    totalCreditableInputTax += creditableTax;
    totalNonCreditableTax += nonCreditableTax;
    if (creditSource === 'transitional') {
      totalTransitionalCreditTax += creditableTax;
    }

    perExpenseBreakdown.push({
      id: d.id || null,
      date: txDate,
      vendor: d.estabelecimento || '',
      documentType: docType || null,
      gross,
      businessRatio,
      rawTax,
      taxEstimated: taxObj.estimated,
      appliedRate,
      creditableTax,
      nonCreditableTax,
      creditSource,
      capped,
    });
  }

  for (const [, v] of vendorNonRegTotals.entries()) {
    if (v.gross > vendorCap) {
      warnings.push(
        `非適格事業者「${v.name}」への年間支払額（¥${v.gross.toLocaleString('en-US')}）が上限（¥${vendorCap.toLocaleString('en-US')}）を超過しています。超過分は経過措置控除0%です。`
      );
    }
  }

  if (invalidDocCount > 0) {
    warnings.push(`カード利用明細または出金伝票が ${invalidDocCount} 件あり、仕入税額控除の対象外（0%）として計算しました。`);
  }

  const eligibleTaxableExpensesCount = invoiceCompliantCount + bookOnlyExceptionCount + transitionalCount + invalidDocCount;
  const invoiceCompliancePct = eligibleTaxableExpensesCount > 0
    ? Math.round(((invoiceCompliantCount + bookOnlyExceptionCount) / eligibleTaxableExpensesCount) * 100)
    : 0;

  let inputTaxCredit = 0;
  let deemedPurchaseRate = null;
  let regimeBlocked = false;

  if (normalizedRegime === 'exempt') {
    inputTaxCredit = 0;
  } else if (normalizedRegime === '2wari') {
    if (y >= 2027) {
      regimeBlocked = true;
      inputTaxCredit = 0;
      warnings.push('【適用不可】2割特例は2026年（令和8年分）で終了します。2027年以降は適用できません。個人事業主は2027〜2028年分に3割特例（3wari）、簡易課税、または本則課税を選択してください。');
    } else {
      deemedPurchaseRate = 0.80;
      inputTaxCredit = Math.floor(totalOutputTax * 0.80);
    }
  } else if (normalizedRegime === '3wari') {
    if (y < 2027 || y > 2028) {
      regimeBlocked = true;
      inputTaxCredit = 0;
      warnings.push('【適用不可】3割特例は個人事業主の2027年・2028年分（令和9・10年分）のみ対象です。');
    } else {
      deemedPurchaseRate = 0.70;
      inputTaxCredit = Math.floor(totalOutputTax * 0.70);
    }
  } else if (normalizedRegime === 'simplified') {
    const cls = Math.min(Math.max(Number(simplifiedClass) || 5, 1), 6);
    deemedPurchaseRate = CONSUMPTION_TAX_REGIMES.simplified.deemedPurchaseRates[cls] || 0.50;
    inputTaxCredit = Math.floor(totalOutputTax * deemedPurchaseRate);
  } else {
    // standard (本則課税)
    inputTaxCredit = totalCreditableInputTax;
  }

  const rawPayable = (normalizedRegime === 'exempt' || regimeBlocked) ? 0 : totalOutputTax - inputTaxCredit;
  const isRefund = rawPayable < 0;
  const roundedNet = isRefund
    ? rawPayable
    : Math.floor(rawPayable / 100) * 100;

  // Split national vs local consumption tax (standard 78:22; temporary 1% food cut is also 0.78:0.22 = 78:22!)
  const nationalTax = Math.round(roundedNet * (78 / 100));
  const localTax = roundedNet - nationalTax;

  return {
    year: y,
    regime: normalizedRegime,
    regimeBlocked,
    simplifiedClass: normalizedRegime === 'simplified' ? Math.min(Math.max(Number(simplifiedClass) || 5, 1), 6) : null,
    sales: {
      taxableSales8: s8,
      taxableSales10: s10,
      salesTaxExclusive,
      reducedRateInfo,
      outputTax8,
      outputTax10,
      totalOutputTax,
    },
    inputTax: {
      totalRawInputTax,
      totalCreditableInputTax,
      totalTransitionalCreditTax,
      totalNonCreditableTax,
      deemedPurchaseRate,
      appliedInputTaxCredit: inputTaxCredit,
    },
    payable: {
      rawPayable,
      totalPayable: roundedNet, // Negative => refund (還付)
      nationalTax,
      localTax,
      isRefund,
    },
    compliance: {
      totalExpensesChecked: list.length,
      eligibleTaxableExpensesCount,
      invoiceCompliantCount,
      bookOnlyExceptionCount,
      transitionalCount,
      invalidDocCount,
      nonTaxableCount,
      invoiceCompliancePct,
      perVendorCapJpy: vendorCap,
    },
    warnings,
    breakdown: perExpenseBreakdown,
  };
}
