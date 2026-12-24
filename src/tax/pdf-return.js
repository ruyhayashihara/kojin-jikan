/**
 * Print-Ready 4-Page Tax Return PDF Exporter
 * (令和X年分 青色申告決算書 第1〜4面 / 収支内訳書 第1〜3面)
 *
 * Pure ESM module — zero external deps, opens a print-ready A4 HTML window
 * (and returns the HTML string when window.open is unavailable or in Node).
 *
 * Backwards-compatible: optional V3 parameters (balanceSheet, apportionmentRules,
 * trialBalance, monthlySales, monthlyPurchases, journalEntries, familyEmployees)
 * may be omitted without breaking V2 callers.
 *
 * Visual policy:
 *  - Neutral slate/blue palette (ZERO purple/violet hexes)
 *  - table-layout: fixed + white-space: nowrap on numeric/date columns (PT/JP/EN/ES safe)
 *  - page-break-before: always between A4 pages (@media print)
 *  - Mandatory 税理士 disclaimer on Page 1 footer
 *  - ALL interpolated strings escaped via escapeHtml() from ../security.js
 */

import { escapeHtml } from '../security.js';
import { NTA_EXPENSE_ACCOUNTS } from './rules-jp.js';

const LEDGER_CODE_TO_NTA = Object.freeze({
  '601': '01', '602': '02', '603': '03', '604': '04', '605': '05', '606': '06',
  '607': '07', '608': '08', '609': '09', '610': '10', '611': '11', '612': '12',
  '613': '13', '614': '14', '615': '15', '616': '16', '617': '17', '618': '18',
});

const NTA_ACCOUNT_BY_CODE = Object.fromEntries(
  NTA_EXPENSE_ACCOUNTS.map(a => [a.code, a])
);

const DEPR_METHOD_LABELS = {
  immediate_100k: '少額 (<10万円)',
  immediate: '少額 (<10万円)',
  sme_instant: '少額特例 (即時)',
  small_asset: '少額特例 (即時)',
  lump_sum_3yr: '一括償却 (3年)',
  lump_sum: '一括償却 (3年)',
  straight_line: '定額法',
  declining_balance: '定率法',
};

function normLocale(locale) {
  const s = String(locale || 'ja').toLowerCase().trim();
  if (s === 'jp' || s === 'ja') return 'ja';
  if (s === 'pt') return 'pt';
  if (s === 'es') return 'es';
  if (s === 'en') return 'en';
  return 'ja';
}

function l(loc, jp, pt, en, es) {
  if (loc === 'pt') return pt;
  if (loc === 'en') return en;
  if (loc === 'es') return es;
  return jp;
}

function yen(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '¥0';
  const sign = num < 0 ? '-' : '';
  return `${sign}¥${Math.abs(Math.round(num)).toLocaleString('ja-JP')}`;
}

function pct(rate) {
  const num = Number(rate);
  if (!Number.isFinite(num)) return '0%';
  return `${Math.round(num * 1000) / 10}%`;
}

function resolveAccountLabel(code) {
  const raw = String(code || '').trim();
  const ntaCode = LEDGER_CODE_TO_NTA[raw] || raw;
  const found = NTA_ACCOUNT_BY_CODE[ntaCode];
  if (found) {
    return `${raw} ${found.jp}`;
  }
  return raw || '—';
}

function resolveBasisLabel(basisType, loc) {
  const key = String(basisType || 'other').toLowerCase().trim();
  if (key === 'area_sqm') return l(loc, '面積比 (m²)', 'Área (m²)', 'Area (m²)', 'Área (m²)');
  if (key === 'hours') return l(loc, '使用時間比', 'Horas de uso', 'Hours used', 'Horas de uso');
  if (key === 'distance_km') return l(loc, '走行距離比 (km)', 'Distância (km)', 'Distance (km)', 'Distancia (km)');
  return l(loc, 'その他合理的基準', 'Outro critério', 'Other basis', 'Otro criterio');
}

function buildExpenseRows(result) {
  const byCode = new Map();
  const categories = Array.isArray(result?.expenses?.categories) ? result.expenses.categories : [];
  for (const c of categories) {
    if (c && c.code !== undefined) {
      byCode.set(String(c.code).padStart(2, '0'), c);
    }
  }
  const byCodeAmounts = result?.expenses?.byCode && typeof result.expenses.byCode === 'object'
    ? result.expenses.byCode
    : {};

  // Always emit all 18 official NTA expense lines (01–18 incl. ⑲ 福利厚生費 & ㉔ 貸倒金)
  return NTA_EXPENSE_ACCOUNTS.map((acct) => {
    const existing = byCode.get(acct.code);
    const fallbackAmt = Number(byCodeAmounts[acct.code] ?? 0);
    const deductibleTotal = existing
      ? Number(existing.deductibleTotal ?? 0)
      : (Number.isFinite(fallbackAmt) ? fallbackAmt : 0);
    const grossTotal = existing
      ? Number(existing.grossTotal ?? deductibleTotal)
      : deductibleTotal;
    const nonDeductibleTotal = existing
      ? Number(existing.nonDeductibleTotal ?? Math.max(0, grossTotal - deductibleTotal))
      : Math.max(0, grossTotal - deductibleTotal);

    return {
      code: acct.code,
      blueLine: existing?.blueLine || acct.blueLine,
      jp: existing?.jp || acct.jp,
      grossTotal: Number.isFinite(grossTotal) ? grossTotal : 0,
      nonDeductibleTotal: Number.isFinite(nonDeductibleTotal) ? nonDeductibleTotal : 0,
      deductibleTotal: Number.isFinite(deductibleTotal) ? deductibleTotal : 0,
    };
  });
}

function extractMonthlySeries({ monthlySales, monthlyPurchases, journalEntries, result, year }) {
  const sales = Array(12).fill(0);
  const purchases = Array(12).fill(0);
  let hasMonthlyData = false;

  const applyMapOrArray = (input, target) => {
    if (!input) return false;
    let applied = false;
    if (Array.isArray(input)) {
      if (input.length === 12 && input.every(v => v === null || v === undefined || typeof v === 'number' || typeof v === 'string')) {
        input.forEach((v, i) => {
          const n = Number(v);
          if (Number.isFinite(n)) {
            target[i] += Math.round(n);
            if (n !== 0) applied = true;
          }
        });
      } else {
        input.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const m = Number(item.mes ?? item.month ?? item.m);
          const amt = Number(item.amount ?? item.valor ?? item.total ?? item.sales ?? item.purchases ?? 0);
          if (m >= 1 && m <= 12 && Number.isFinite(amt)) {
            target[m - 1] += Math.round(amt);
            if (amt !== 0) applied = true;
          }
        });
      }
    } else if (typeof input === 'object') {
      for (const [k, v] of Object.entries(input)) {
        const m = Number(k);
        const amt = Number(v);
        if (m >= 1 && m <= 12 && Number.isFinite(amt)) {
          target[m - 1] += Math.round(amt);
          if (amt !== 0) applied = true;
        }
      }
    }
    return applied;
  };

  if (applyMapOrArray(monthlySales || result?.revenue?.monthly || result?.monthly?.sales, sales)) {
    hasMonthlyData = true;
  }
  if (applyMapOrArray(monthlyPurchases || result?.cogs?.monthly || result?.monthly?.purchases, purchases)) {
    hasMonthlyData = true;
  }

  // Fallback derivation from posted/reversed journalEntries if explicit monthly arrays were not supplied
  if (!hasMonthlyData && Array.isArray(journalEntries) && journalEntries.length > 0) {
    for (const e of journalEntries) {
      const st = String(e?.status || 'posted').toLowerCase();
      if (st !== 'posted' && st !== 'reversed') continue;
      const dateStr = String(e?.tx_date || e?.txDate || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
      if (year && Number(dateStr.slice(0, 4)) !== Number(year)) continue;
      const mIdx = Number(dateStr.slice(5, 7)) - 1;
      if (mIdx < 0 || mIdx > 11) continue;
      const lines = Array.isArray(e?.lines) ? e.lines : [];
      for (const ln of lines) {
        const code = String(ln?.account_code ?? ln?.accountCode ?? '').trim();
        const side = String(ln?.side || '').toLowerCase();
        const amt = Math.round(Number(ln?.amount ?? 0));
        if (!Number.isFinite(amt)) continue;
        if (code === '401') {
          sales[mIdx] += side === 'credit' ? amt : -amt;
          if (amt !== 0) hasMonthlyData = true;
        } else if (code === '501') {
          purchases[mIdx] += side === 'debit' ? amt : -amt;
          if (amt !== 0) hasMonthlyData = true;
        }
      }
    }
  }

  return {
    sales,
    purchases,
    salesSum: sales.reduce((s, v) => s + v, 0),
    purchasesSum: purchases.reduce((s, v) => s + v, 0),
    hasMonthlyData,
  };
}

function buildBalanceSheetFallback(result, year) {
  const incomeBeforeBlue = Number(
    result?.adjustments?.incomeBeforeBlueDeduction ?? result?.businessIncome ?? 0
  );
  return {
    year,
    isPlaceholder: true,
    assets: {
      items: [
        { code: '101', nameJp: '現金', amount: null },
        { code: '102', nameJp: '普通預金', amount: null },
        { code: '103', nameJp: '売掛金', amount: null },
        { code: '104', nameJp: '棚卸資産', amount: null },
        { code: '111', nameJp: '工具器具備品', amount: null },
      ],
      businessAssetsTotal: null,
      ownerDrawings: null,
      total: null,
    },
    liabilities: {
      items: [
        { code: '201', nameJp: '買掛金', amount: null },
        { code: '202', nameJp: '未払金', amount: null },
        { code: '203', nameJp: '借入金', amount: null },
      ],
      total: null,
    },
    equity: {
      openingCapital: null,
      ownerBorrowings: null,
      ownerDrawings: null,
      incomeBeforeBlue: Math.round(incomeBeforeBlue),
      total: null,
    },
    totalAssets: null,
    totalLiabilitiesAndEquity: null,
    diff: null,
    isBalanced: false,
    nextYearOpeningCapital: null,
  };
}

/**
 * Generates and opens a printable 4-page A4 HTML report for a sole proprietor's tax return.
 *
 * @param {object} params
 * @param {object} params.result - Output of computeTaxReturn()
 * @param {object} [params.consumptionTax] - Output of computeConsumptionTax()
 * @param {object} [params.assetsSummary] - Output of summarizeFixedAssets()
 * @param {object} [params.profile]
 * @param {string} [params.locale='ja']
 * @param {number} [params.year]
 * @param {object} [params.balanceSheet] - Output of buildBalanceSheet() (optional V3)
 * @param {Array}  [params.apportionmentRules] - Rows from apportionment_rules (optional V3)
 * @param {object} [params.trialBalance] - Output of buildTrialBalance() (optional V3)
 * @param {Array|object} [params.monthlySales] - Optional 12-month sales breakdown (V3)
 * @param {Array|object} [params.monthlyPurchases] - Optional 12-month purchase breakdown (V3)
 * @param {Array}  [params.journalEntries] - Optional journal entries for monthly derivation (V3)
 * @param {Array}  [params.familyEmployees] - Optional family employee rows (V3)
 */
export function exportTaxReturnPDF({
  result,
  consumptionTax = null,
  assetsSummary = null,
  profile = {},
  locale = 'ja',
  year = null,
  balanceSheet = null,
  apportionmentRules = null,
  trialBalance = null,
  monthlySales = null,
  monthlyPurchases = null,
  journalEntries = null,
  familyEmployees = null,
} = {}) {
  if (!result) return null;

  const loc = normLocale(locale);
  const y = Number(year || result.year || 2026);
  const reiwa = y - 2018;
  const isBlue = result.regime === 'blue';
  const showPage4 = isBlue || Boolean(balanceSheet);
  const totalPages = showPage4 ? 4 : 3;

  const docTitle = isBlue
    ? `令和${reiwa}年分 青色申告決算書（試算）`
    : `令和${reiwa}年分 収支内訳書（試算）`;
  const taxpayerName = escapeHtml(profile.nome || profile.nome_empresa || '—');
  const invoiceNo = escapeHtml(profile.numero_invoice || '—');
  const generatedAt = escapeHtml(new Date().toISOString().slice(0, 10));
  const langAttr = escapeHtml(loc);
  const effectiveAssets = assetsSummary || result.assetsSummary || null;
  const dat = effectiveAssets?.depreciableAssetTax || {};
  const assessmentYear = Number(dat.nextAssessmentYear || (y + 1));
  const nextRollAssessed = Number(dat.nextYearAssessedValue ?? dat.taxableAssessedValue ?? 0);
  const nextRollThreshold = Number(dat.nextYearExemptThresholdJpy ?? dat.exemptThresholdJpy ?? 1_500_000);
  const nextRollExempt = dat.nextYearIsExempt !== undefined ? Boolean(dat.nextYearIsExempt) : (dat.isExempt !== false);
  const nextRollTax = Number(dat.nextYearEstimatedTax ?? dat.estimatedTax ?? 0);

  // Shared top header helper
  const renderPageHeader = (pageNo, badgeText) => `
    <header class="doc-header">
      <div class="doc-header-main">
        <h1>${escapeHtml(docTitle)}</h1>
        <p class="meta-line">
          ${escapeHtml(l(loc, '納税者', 'Contribuinte', 'Taxpayer', 'Contribuyente'))}: <strong>${taxpayerName}</strong> ｜
          ${isBlue ? `青色申告 (${escapeHtml(result.blueTier)}万円区分)` : '白色申告'} ｜
          ${escapeHtml(l(loc, '登録番号', 'Nº Invoice', 'Invoice Reg.', 'Nº Factura'))}: <span class="nowrap">${invoiceNo}</span>
        </p>
      </div>
      <div class="doc-header-meta">
        <span class="page-badge">${escapeHtml(badgeText)}</span>
        <div class="meta-line nowrap">${escapeHtml(l(loc, '対象年分', 'Ano fiscal', 'Fiscal Year', 'Año fiscal'))}: ${y}年 (R${reiwa})</div>
        <div class="meta-line nowrap">${escapeHtml(l(loc, '作成日', 'Gerado em', 'Generated', 'Generado'))}: ${generatedAt} · ${pageNo}/${totalPages}</div>
      </div>
    </header>`;

  // ════════════════════════════════════════════════════════════
  // PAGE 1: 損益計算書 (P&L) + 18 NTA Expenses + Taxes + Disclaimer
  // ════════════════════════════════════════════════════════════
  const expenseRows = buildExpenseRows(result);
  const expenseRowsHtml = expenseRows.map(c => `
    <tr>
      <td class="date">${escapeHtml(c.code)}</td>
      <td class="acct-cell">${escapeHtml(isBlue ? `${c.blueLine} ` : '')}${escapeHtml(c.jp)}</td>
      <td class="num">${yen(c.grossTotal)}</td>
      <td class="num muted">${yen(c.nonDeductibleTotal)}</td>
      <td class="num strong">${yen(c.deductibleTotal)}</td>
    </tr>`).join('');

  const deductionItems = (result.deductions?.items || [])
    .filter(item => item.it > 0 || item.rt > 0 || item.key === 'basic');
  const deductionRowsHtml = deductionItems.map(item => `
    <tr>
      <td>${escapeHtml(item.jp)}</td>
      <td class="num">${yen(item.it)}</td>
      <td class="num">${yen(item.rt)}</td>
    </tr>`).join('');

  const warningsHtml = (result.warnings || []).length > 0
    ? `<div class="notice-box compact"><strong>${escapeHtml(l(loc, '注意事項', 'Avisos', 'Warnings', 'Avisos'))}:</strong> ${escapeHtml((result.warnings || []).slice(0, 4).join(' ／ '))}${result.warnings.length > 4 ? ` (+${result.warnings.length - 4})` : ''}</div>`
    : '';

  const page1Html = `
  <section class="pdf-page" id="page-1">
    ${renderPageHeader(1, l(loc, '第1面：損益計算書', 'Pág. 1: P&L (損益)', 'Page 1: P&L (損益)', 'Pág. 1: P&L (損益)'))}

    <div class="kpi-grid">
      <div class="kpi">
        <span class="kpi-label">${escapeHtml(l(loc, '総収入金額（売上等）', 'Receita Bruta', 'Gross Revenue', 'Ingresos Brutos'))}</span>
        <span class="kpi-val nowrap">${yen(result.revenue?.totalRevenue)}</span>
      </div>
      <div class="kpi">
        <span class="kpi-label">${escapeHtml(l(loc, '事業所得金額', 'Renda Comercial', 'Business Income', 'Ingreso Comercial'))}</span>
        <span class="kpi-val nowrap">${yen(result.businessIncome)}</span>
      </div>
      <div class="kpi ${result.incomeTax?.isRefund ? 'kpi-ok' : 'kpi-accent'}">
        <span class="kpi-label">${escapeHtml(result.incomeTax?.isRefund
          ? l(loc, '還付見込額（所得税）', 'Restituição Est. (IR)', 'Est. Refund (IT)', 'Devolución Est. (IR)')
          : l(loc, '申告納税額（所得税）', 'IR a Pagar', 'Income Tax Due', 'Imp. Renta a Pagar'))}</span>
        <span class="kpi-val nowrap">${yen(result.incomeTax?.declaredTaxPayable)}</span>
      </div>
      <div class="kpi">
        <span class="kpi-label">${escapeHtml(l(loc, '税負担合計（国+地方）', 'Carga Fiscal Total', 'Total Tax Burden', 'Carga Fiscal Total'))}</span>
        <span class="kpi-val nowrap">${yen(result.totalEstimatedTaxBurden)}</span>
      </div>
    </div>

    ${warningsHtml}

    <div class="two-col-tight">
      <div>
        <h2>${escapeHtml(l(loc, `1. 経費明細（NTA 01〜18・${isBlue ? '青色' : '白色'}）`, '1. Despesas NTA (01–18)', '1. NTA Expenses (01–18)', '1. Gastos NTA (01–18)'))}</h2>
        <table class="compact-table">
          <colgroup>
            <col style="width: 10%;" />
            <col style="width: 34%;" />
            <col style="width: 19%;" />
            <col style="width: 18%;" />
            <col style="width: 19%;" />
          </colgroup>
          <thead>
            <tr>
              <th class="date">Code</th>
              <th>${escapeHtml(l(loc, '勘定科目', 'Conta', 'Account', 'Cuenta'))}</th>
              <th class="num">${escapeHtml(l(loc, '支払総額', 'Bruto', 'Gross', 'Bruto'))}</th>
              <th class="num">${escapeHtml(l(loc, '按分・対象外', 'Não Ded.', 'Non-Ded.', 'No Ded.'))}</th>
              <th class="num">${escapeHtml(l(loc, '必要経費', 'Dedutível', 'Deductible', 'Deducible'))}</th>
            </tr>
          </thead>
          <tbody>
            ${expenseRowsHtml}
            <tr class="total-row">
              <td colspan="4">${escapeHtml(l(loc, '必要経費合計', 'Total de Despesas Dedutíveis', 'Total Deductible Expenses', 'Total Gastos Deducibles'))}</td>
              <td class="num">${yen(result.expenses?.totalExpenses)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div>
        <h2>${escapeHtml(l(loc, '2. 損益・所得金額の計算', '2. Cálculo do Lucro Líquido', '2. Income Calculation', '2. Cálculo de Ingreso'))}</h2>
        <table class="compact-table">
          <colgroup>
            <col style="width: 64%;" />
            <col style="width: 36%;" />
          </colgroup>
          <tbody>
            <tr><td>総収入金額（売上・雑収入・家事消費）</td><td class="num strong">${yen(result.revenue?.totalRevenue)}</td></tr>
            <tr><td>売上原価（期首+仕入−期末）</td><td class="num">${yen(result.cogs?.total)}</td></tr>
            <tr><td>差引金額（粗利益）</td><td class="num">${yen(result.grossProfit)}</td></tr>
            <tr><td>必要経費合計（01〜18）</td><td class="num">${yen(result.expenses?.totalExpenses)}</td></tr>
            <tr><td>貸倒引当金 / 専従者${isBlue ? '給与' : '控除'}</td><td class="num">${yen(result.adjustments?.badDebtReserve)} / ${yen(result.adjustments?.familyEmployeeDeduction)}</td></tr>
            <tr><td>青色申告特別控除前 所得金額</td><td class="num strong">${yen(result.adjustments?.incomeBeforeBlueDeduction)}</td></tr>
            <tr><td>青色申告特別控除</td><td class="num">${yen(result.adjustments?.blueDeductionApplied)}</td></tr>
            <tr><td>純損失の繰越控除</td><td class="num">${yen(result.adjustments?.carryforwardApplied)}</td></tr>
            <tr class="total-row"><td>事業所得金額</td><td class="num">${yen(result.businessIncome)}</td></tr>
          </tbody>
        </table>

        <h2>${escapeHtml(l(loc, '3. 所得控除サマリー', '3. Deduções Pessoais', '3. Personal Deductions', '3. Deducciones Personales'))}</h2>
        <table class="compact-table">
          <colgroup>
            <col style="width: 52%;" />
            <col style="width: 24%;" />
            <col style="width: 24%;" />
          </colgroup>
          <thead>
            <tr>
              <th>${escapeHtml(l(loc, '所得控除', 'Dedução', 'Deduction', 'Deducción'))}</th>
              <th class="num">${escapeHtml(l(loc, '所得税', 'IR', 'IT', 'IR'))}</th>
              <th class="num">${escapeHtml(l(loc, '住民税', 'Res.', 'RT', 'Res.'))}</th>
            </tr>
          </thead>
          <tbody>
            ${deductionRowsHtml}
            <tr class="total-row">
              <td>所得控除合計</td>
              <td class="num">${yen(result.deductions?.totalIT)}</td>
              <td class="num">${yen(result.deductions?.totalRT)}</td>
            </tr>
          </tbody>
        </table>

        <h2>${escapeHtml(l(loc, '4. 国税・付加税・地方税サマリー', '4. Resumo IR / Sobretaxas / Locais', '4. IT / Surtax / Local Taxes', '4. IR / Recargos / Locales'))}</h2>
        <table class="compact-table">
          <colgroup>
            <col style="width: 64%;" />
            <col style="width: 36%;" />
          </colgroup>
          <tbody>
            <tr><td>課税所得 / 税率 (${pct(result.incomeTax?.marginalRate)})</td><td class="num">${yen(result.incomeTax?.taxableIncome)}</td></tr>
            <tr><td>基準所得税額（税額控除後）</td><td class="num">${yen(result.incomeTax?.baseTaxAfterCredits)}</td></tr>
            <tr><td>復興特別 (${pct(result.incomeTax?.surtaxRates?.reconstruction)}) / 防衛特別 (${pct(result.incomeTax?.surtaxRates?.defense)})</td><td class="num">${yen(result.incomeTax?.reconstructionSurtax)} / ${yen(result.incomeTax?.defenseSurtax)}</td></tr>
            <tr><td>所得税計 − 源泉徴収 (${yen(result.incomeTax?.withholdingPaid)})</td><td class="num strong">${yen(result.incomeTax?.declaredTaxPayable)}</td></tr>
            <tr><td>個人住民税${result.residentTax?.isExemptAll ? '（非課税）' : '（所得割+均等割+森林）'}</td><td class="num">${yen(result.residentTax?.totalTax)}</td></tr>
            <tr><td>個人事業税（${pct(result.businessTax?.rate)}・青色控除加算後）</td><td class="num">${yen(result.businessTax?.totalTax)}</td></tr>
            ${consumptionTax ? `<tr><td>消費税（国78%+地方22%）</td><td class="num">${yen(consumptionTax.payable?.totalPayable)}</td></tr>` : ''}
            <tr class="total-row"><td>税負担合計見込（国+地方）</td><td class="num">${yen(result.totalEstimatedTaxBurden)}</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <footer class="disclaimer page-footer">
      <strong>※ 重要なお知らせ：</strong>本資料はアプリ内の登録データに基づく試算レポートであり、<strong>税務署への提出用公式帳票ではありません</strong>。
      実際の申告・税務判断（家事按分・特例適用・インボイス経過措置等）については、必ず管轄の税務署または税理士にご相談ください。
      （${escapeHtml(l(
        loc,
        'This document is a simulation report and does not replace official NTA forms or binding advice from a licensed 税理士.',
        'Este documento é apenas uma simulação e não substitui formulários oficiais da NTA nem orientação vinculante de um 税理士.',
        'This simulation report does not replace official NTA forms or binding advice from a licensed 税理士.',
        'Este informe es una simulación y no reemplaza los formularios oficiales de la NTA ni el asesoramiento de un 税理士.'
      ))}）
    </footer>
  </section>`;

  // ════════════════════════════════════════════════════════════
  // PAGE 2: 月別売上・仕入 & 家事按分明細 & 専従者給与/控除
  // ════════════════════════════════════════════════════════════
  const monthly = extractMonthlySeries({ monthlySales, monthlyPurchases, journalEntries, result, year: y });
  const monthlyRowsHtml = Array.from({ length: 12 }, (_, idx) => {
    const m = idx + 1;
    const sVal = monthly.hasMonthlyData ? yen(monthly.sales[idx]) : '—';
    const pVal = monthly.hasMonthlyData ? yen(monthly.purchases[idx]) : '—';
    const gVal = monthly.hasMonthlyData ? yen(monthly.sales[idx] - monthly.purchases[idx]) : '—';
    return `
      <tr>
        <td class="date">${m}月</td>
        <td class="num">${sVal}</td>
        <td class="num">${pVal}</td>
        <td class="num muted">${gVal}</td>
      </tr>`;
  }).join('');

  const rulesList = Array.isArray(apportionmentRules) ? apportionmentRules : [];
  const apportionmentRowsHtml = rulesList.length > 0
    ? rulesList.map((r) => {
        const rawRatio = Number(r.ratio ?? r.apportionment_ratio ?? 0);
        const pctVal = Number.isFinite(rawRatio)
          ? (rawRatio <= 1 ? Math.round(rawRatio * 1000) / 10 : Math.round(rawRatio * 10) / 10)
          : 0;
        const noteText = [r.proof_summary, r.basis_note].filter(Boolean).join(' — ') || '—';
        return `
          <tr>
            <td>${escapeHtml(resolveAccountLabel(r.account_code ?? r.accountCode))}</td>
            <td class="num strong">${pctVal}%</td>
            <td class="date">${escapeHtml(resolveBasisLabel(r.basis_type ?? r.basisType, loc))}</td>
            <td>${escapeHtml(noteText)}</td>
          </tr>`;
      }).join('')
    : `<tr><td colspan="4" class="empty-cell">${escapeHtml(l(
        loc,
        '登録済みの家事按分ルールはありません（必要に応じて #/balanco から登録してください）。',
        'Nenhuma regra de rateio (家事按分) registrada.',
        'No business/personal apportionment rules recorded.',
        'No hay reglas de prorrateo (家事按分) registradas.'
      ))}</td></tr>`;

  const familyList = Array.isArray(familyEmployees)
    ? familyEmployees
    : (Array.isArray(profile.family_employees) ? profile.family_employees : []);
  const familyDeductionTotal = Number(result.adjustments?.familyEmployeeDeduction ?? 0);
  const familyRowsHtml = familyList.length > 0
    ? familyList.map((fe) => `
        <tr>
          <td>${escapeHtml(fe.name || fe.nome || '—')}</td>
          <td class="date">${escapeHtml(fe.relationship || fe.relation || '—')}</td>
          <td class="num">${escapeHtml(String(fe.months ?? fe.months_worked ?? 12))}ヶ月</td>
          <td class="num strong">${yen(fe.salary ?? fe.annual_salary ?? fe.amount ?? 0)}</td>
        </tr>`).join('')
    : `<tr><td colspan="4" class="empty-cell">${escapeHtml(l(
        loc,
        `個別明細なし（本年${isBlue ? '専従者給与' : '専従者控除'}合計: ${yen(familyDeductionTotal)}）`,
        `Sem detalhamento individual (Total ${isBlue ? '専従者給与' : '専従者控除'}: ${yen(familyDeductionTotal)})`,
        `No individual rows (Total ${isBlue ? 'Family Salary' : 'Family Deduction'}: ${yen(familyDeductionTotal)})`,
        `Sin detalle individual (Total: ${yen(familyDeductionTotal)})`
      ))}</td></tr>`;

  const page2Html = `
  <section class="pdf-page" id="page-2">
    ${renderPageHeader(2, l(loc, '第2面：月別・按分・専従者', 'Pág. 2: Mensal / Rateio', 'Page 2: Monthly & Apport.', 'Pág. 2: Mensual / Prorrateo'))}

    <h2>${escapeHtml(l(loc, '1. 月別売上（収入）金額及び仕入金額', '1. Vendas e Compras Mensais', '1. Monthly Sales & Purchases', '1. Ventas y Compras Mensuales'))}</h2>
    ${!monthly.hasMonthlyData ? `<p class="meta-line">${escapeHtml(l(
      loc,
      '※ 月別データの指定がないため、各月は「—」を表示し、年間合計のみ集計しています。',
      '※ Sem detalhamento mensal informado — apenas os totais anuais são exibidos.',
      '※ Monthly breakdown not provided — showing annual totals only.',
      '※ Sin desglose mensual — se muestran solo los totales anuales.'
    ))}</p>` : ''}
    <table>
      <colgroup>
        <col style="width: 16%;" />
        <col style="width: 28%;" />
        <col style="width: 28%;" />
        <col style="width: 28%;" />
      </colgroup>
      <thead>
        <tr>
          <th class="date">${escapeHtml(l(loc, '月', 'Mês', 'Month', 'Mes'))}</th>
          <th class="num">${escapeHtml(l(loc, '売上（収入）金額', 'Vendas (売上)', 'Sales (売上)', 'Ventas (売上)'))}</th>
          <th class="num">${escapeHtml(l(loc, '仕入金額', 'Compras (仕入)', 'Purchases (仕入)', 'Compras (仕入)'))}</th>
          <th class="num">${escapeHtml(l(loc, '差引（粗利参考）', 'Diferença', 'Difference', 'Diferencia'))}</th>
        </tr>
      </thead>
      <tbody>
        ${monthlyRowsHtml}
        <tr>
          <td class="date">${escapeHtml(l(loc, '雑収入等', 'Outras Rec.', 'Misc. Income', 'Otros Ingr.'))}</td>
          <td class="num">${yen((result.revenue?.miscIncome ?? 0) + (result.revenue?.householdConsumption ?? 0))}</td>
          <td class="num">—</td>
          <td class="num">—</td>
        </tr>
        <tr class="total-row">
          <td class="date">${escapeHtml(l(loc, '年間計', 'Total Ano', 'Annual Total', 'Total Año'))}</td>
          <td class="num">${yen(monthly.hasMonthlyData ? monthly.salesSum + (result.revenue?.miscIncome ?? 0) + (result.revenue?.householdConsumption ?? 0) : result.revenue?.totalRevenue)}</td>
          <td class="num">${yen(monthly.hasMonthlyData ? monthly.purchasesSum : result.cogs?.purchases)}</td>
          <td class="num">${yen(result.grossProfit)}</td>
        </tr>
      </tbody>
    </table>

    <h2>${escapeHtml(l(loc, '2. 家事按分明細（所得税法 第45条 根拠記録）', '2. Detalhe de Rateio (家事按分)', '2. Business/Personal Apportionment (家事按分)', '2. Prorrateo Negocio/Personal (家事按分)'))}</h2>
    <table>
      <colgroup>
        <col style="width: 24%;" />
        <col style="width: 12%;" />
        <col style="width: 19%;" />
        <col style="width: 45%;" />
      </colgroup>
      <thead>
        <tr>
          <th>${escapeHtml(l(loc, '勘定科目', 'Conta', 'Account', 'Cuenta'))}</th>
          <th class="num">${escapeHtml(l(loc, '事業割合', 'Ratio %', 'Ratio %', 'Ratio %'))}</th>
          <th class="date">${escapeHtml(l(loc, '按分基準', 'Base', 'Basis Type', 'Base'))}</th>
          <th>${escapeHtml(l(loc, '根拠・証憑サマリー', 'Resumo da Prova', 'Proof Summary', 'Resumen de Prueba'))}</th>
        </tr>
      </thead>
      <tbody>
        ${apportionmentRowsHtml}
      </tbody>
    </table>
    <p class="meta-line">
      ${escapeHtml(l(
        loc,
        '※ 税務調査時に按分比率の合理性を説明できるよう、間取り図・契約書・通話/通信明細・走行記録等の客観的資料を保存してください。',
        '※ Conserve plantas, contratos, faturas e registros de quilometragem para comprovar os percentuais de rateio (家事按分).',
        '※ Retain floor plans, utility bills, telecom statements, and mileage logs to substantiate apportionment ratios.',
        '※ Conserve planos, facturas y registros para respaldar los porcentajes de prorrateo.'
      ))}
    </p>

    <h2>${escapeHtml(l(loc, `3. ${isBlue ? '青色事業専従者給与' : '事業専従者控除'}の内訳`, `3. ${isBlue ? 'Salário Familiar (青色)' : 'Dedução Familiar (白色)'}`, `3. ${isBlue ? 'Blue Family Employee Salary' : 'White Family Employee Deduction'}`, `3. ${isBlue ? 'Salario Familiar (Azul)' : 'Deducción Familiar (Blanca)'}`))}</h2>
    <table>
      <colgroup>
        <col style="width: 34%;" />
        <col style="width: 20%;" />
        <col style="width: 18%;" />
        <col style="width: 28%;" />
      </colgroup>
      <thead>
        <tr>
          <th>${escapeHtml(l(loc, '氏名', 'Nome', 'Name', 'Nombre'))}</th>
          <th class="date">${escapeHtml(l(loc, '続柄', 'Parentesco', 'Relationship', 'Parentesco'))}</th>
          <th class="num">${escapeHtml(l(loc, '従事月数', 'Meses', 'Months', 'Meses'))}</th>
          <th class="num">${escapeHtml(l(loc, isBlue ? '年間給与額' : '控除額', 'Valor Anual', 'Annual Amount', 'Monto Anual'))}</th>
        </tr>
      </thead>
      <tbody>
        ${familyRowsHtml}
        <tr class="total-row">
          <td colspan="3">${escapeHtml(l(loc, `${isBlue ? '専従者給与' : '専従者控除'} 合計`, 'Total Aplicado', 'Total Applied', 'Total Aplicado'))}</td>
          <td class="num">${yen(familyDeductionTotal)}</td>
        </tr>
      </tbody>
    </table>

    <footer class="disclaimer page-footer">
      ${escapeHtml(docTitle)} — ${escapeHtml(l(loc, '第2面（月別売上・仕入／家事按分明細／専従者）', 'Página 2 — Vendas Mensais, Rateio e Familiares', 'Page 2 — Monthly Breakdown, Apportionment & Family Employees', 'Página 2 — Mensual, Prorrateo y Familiares'))}
    </footer>
  </section>`;

  // ════════════════════════════════════════════════════════════
  // PAGE 3: 減価償却費の計算 & ¥3M Cap & 翌年1月1日 償却資産税
  // ════════════════════════════════════════════════════════════
  const assetItems = Array.isArray(effectiveAssets?.items) ? effectiveAssets.items : [];
  const capUsed = Number(effectiveAssets?.smallAssetCap?.usedJpy ?? 0);
  const capLimit = Number(effectiveAssets?.smallAssetCap?.limitJpy ?? 3_000_000);
  const capPct = capLimit > 0 ? Math.min(100, Math.round((capUsed / capLimit) * 1000) / 10) : 0;

  const assetRowsHtml = assetItems.length > 0
    ? assetItems.map((a) => {
        const methodLabel = DEPR_METHOD_LABELS[a.method] || a.method || '—';
        const acqDate = escapeHtml(String(a.acquisition_date || a.acquisitionDate || '—').slice(0, 10));
        const useful = a.usefulLife ?? a.useful_life ?? '—';
        const ratioVal = Number(a.businessRatio ?? a.business_ratio ?? 1);
        const taxableTag = a.depreciableAssetTaxable ? '対象' : '対象外';
        return `
          <tr>
            <td>${escapeHtml(a.name || a.nome || '—')}</td>
            <td class="date">${acqDate}</td>
            <td class="date">${escapeHtml(methodLabel)}</td>
            <td class="num">${yen(a.cost)}</td>
            <td class="num">${escapeHtml(String(useful))}年</td>
            <td class="num">${yen(a.annualAmount)}</td>
            <td class="num">${pct(ratioVal)}</td>
            <td class="num strong">${yen(a.deductibleAmount)}</td>
            <td class="num">${yen(a.bookValueEnd)}</td>
            <td class="date">${taxableTag}</td>
          </tr>`;
      }).join('')
    : `<tr><td colspan="10" class="empty-cell">${escapeHtml(l(
        loc,
        '登録されている減価償却資産はありません。',
        'Nenhum ativo fixo depreciável registrado.',
        'No depreciable fixed assets registered.',
        'No hay activos fijos depreciables registrados.'
      ))}</td></tr>`;

  const ctBoxHtml = consumptionTax ? `
    <h2>${escapeHtml(l(loc, '2. 消費税・地方消費税（参考試算）', '2. Imposto sobre Consumo (Referência)', '2. Consumption Tax Summary (Ref.)', '2. Impuesto al Consumo (Ref.)'))}</h2>
    <table>
      <colgroup>
        <col style="width: 34%;" />
        <col style="width: 16%;" />
        <col style="width: 34%;" />
        <col style="width: 16%;" />
      </colgroup>
      <tbody>
        <tr>
          <td>課税方式</td>
          <td class="num">${escapeHtml(consumptionTax.regime)}${consumptionTax.simplifiedClass ? ` (第${escapeHtml(consumptionTax.simplifiedClass)}種)` : ''}</td>
          <td>売上消費税合計</td>
          <td class="num strong">${yen(consumptionTax.sales?.totalOutputTax)}</td>
        </tr>
        <tr>
          <td>仕入税額控除額（適用）</td>
          <td class="num">${yen(consumptionTax.inputTax?.appliedInputTaxCredit)}</td>
          <td>インボイス対応率</td>
          <td class="num">${escapeHtml(String(consumptionTax.compliance?.invoiceCompliancePct ?? 0))}%</td>
        </tr>
        <tr class="total-row">
          <td>${consumptionTax.payable?.isRefund ? '還付見込額' : '納税見込額（国78%+地方22%）'}</td>
          <td class="num">${yen(consumptionTax.payable?.totalPayable)}</td>
          <td>国税 / 地方税</td>
          <td class="num">${yen(consumptionTax.payable?.nationalTax)} / ${yen(consumptionTax.payable?.localTax)}</td>
        </tr>
      </tbody>
    </table>` : '';

  const page3Html = `
  <section class="pdf-page" id="page-3">
    ${renderPageHeader(3, l(loc, '第3面：減価償却費の計算', 'Pág. 3: Depreciação', 'Page 3: Depreciation', 'Pág. 3: Depreciación'))}

    <div class="kpi-grid kpi-grid-3">
      <div class="kpi">
        <span class="kpi-label">${escapeHtml(l(loc, '本年 必要経費算入額（減価償却費）', 'Depreciação Dedutível (Ano)', 'Deductible Depreciation', 'Depreciación Deducible'))}</span>
        <span class="kpi-val nowrap">${yen(effectiveAssets?.totalDeductibleDepreciation ?? 0)}</span>
      </div>
      <div class="kpi ${capUsed > capLimit ? 'kpi-warn' : 'kpi-accent'}">
        <span class="kpi-label">${escapeHtml(l(loc, '少額減価償却資産 年間上限（300万円）', 'Limite Ativos Pequenos (¥3M)', 'Small-Asset Cap (¥3M)', 'Tope Activos Peq. (¥3M)'))}</span>
        <span class="kpi-val nowrap">${yen(capUsed)} / ${yen(capLimit)}</span>
        <div class="bar-track"><div class="bar-fill ${capUsed > capLimit ? 'bar-warn' : ''}" style="width:${capPct}%"></div></div>
      </div>
      <div class="kpi ${nextRollExempt ? 'kpi-ok' : 'kpi-warn'}">
        <span class="kpi-label">${escapeHtml(l(loc, `償却資産税（${assessmentYear}年1月1日賦課）`, `Imp. Ativos (${assessmentYear}/01/01)`, `Asset Tax (${assessmentYear}-01-01)`, `Imp. Activos (${assessmentYear}/01/01)`))}</span>
        <span class="kpi-val nowrap">${nextRollExempt ? '免税 (¥0)' : yen(nextRollTax)}</span>
      </div>
    </div>

    <h2>${escapeHtml(l(loc, '1. 減価償却資産 明細表', '1. Tabela de Ativos Fixos', '1. Fixed Assets Depreciation Schedule', '1. Tabla de Activos Fijos'))}</h2>
    <table class="asset-table">
      <colgroup>
        <col style="width: 19%;" />
        <col style="width: 10%;" />
        <col style="width: 11%;" />
        <col style="width: 10%;" />
        <col style="width: 6%;" />
        <col style="width: 10%;" />
        <col style="width: 7%;" />
        <col style="width: 10%;" />
        <col style="width: 10%;" />
        <col style="width: 7%;" />
      </colgroup>
      <thead>
        <tr>
          <th>資産名</th>
          <th class="date">取得日</th>
          <th class="date">方式</th>
          <th class="num">取得価額</th>
          <th class="num">年数</th>
          <th class="num">本年償却</th>
          <th class="num">割合</th>
          <th class="num">経費算入</th>
          <th class="num">期末簿価</th>
          <th class="date">資産税</th>
        </tr>
      </thead>
      <tbody>
        ${assetRowsHtml}
        <tr class="total-row">
          <td colspan="3">${escapeHtml(l(loc, '合計', 'Total', 'Total', 'Total'))}</td>
          <td class="num">${yen(assetItems.reduce((s, a) => s + Number(a.cost || 0), 0))}</td>
          <td class="num">—</td>
          <td class="num">${yen(assetItems.reduce((s, a) => s + Number(a.annualAmount || 0), 0))}</td>
          <td class="num">—</td>
          <td class="num">${yen(effectiveAssets?.totalDeductibleDepreciation ?? 0)}</td>
          <td class="num">${yen(assetItems.reduce((s, a) => s + Number(a.bookValueEnd || 0), 0))}</td>
          <td class="date">${nextRollExempt ? '免税' : '課税'}</td>
        </tr>
      </tbody>
    </table>

    <div class="notice-box info">
      <strong>${escapeHtml(l(
        loc,
        `償却資産税 翌年1月1日ロール通知（賦課期日：${assessmentYear}年1月1日）`,
        `Aviso de Imposto Municipal sobre Ativos — Roll ${assessmentYear}/01/01 (償却資産税)`,
        `Municipal Depreciable Asset Tax Roll Notice — Jan 1, ${assessmentYear} (償却資産税)`,
        `Aviso Impuesto Municipal de Activos — Roll ${assessmentYear}/01/01 (償却資産税)`
      ))}</strong>
      <ul>
        <li>
          ${escapeHtml(l(
            loc,
            `${y}年中に取得した事業用資産（少額減価償却資産の即時償却特例を含む）は、翌年${assessmentYear}年1月1日時点の所有資産として償却資産申告（期限：${assessmentYear}年1月31日）の対象になります。`,
            `Ativos adquiridos em ${y} (incluindo 少額減価償却資産 de baixa imediata) entram na declaração municipal em ${assessmentYear}/01/01 (prazo: 31/01/${assessmentYear}).`,
            `Assets acquired in ${y} (including small-asset instant write-offs) roll onto the municipal tax assessment on Jan 1, ${assessmentYear} (filing due Jan 31, ${assessmentYear}).`,
            `Los activos adquiridos en ${y} (incluida la deducción inmediata) entran en el rol municipal del 01/01/${assessmentYear}.`
          ))}
        </li>
        <li>
          評価額見積（翌年1月1日時点）: <strong>${yen(nextRollAssessed)}</strong> ／
          免税点: <strong>${yen(nextRollThreshold)}</strong> ／
          税率: 1.4%（10万円未満の消耗品費・3年一括償却資産は償却資産税の対象外）
        </li>
        <li>
          ${escapeHtml(l(
            loc,
            `少額減価償却資産 年間利用状況: ${yen(capUsed)} / ${yen(capLimit)} (${capPct}%)`,
            `Utilização anual do limite 少額減価償却資産: ${yen(capUsed)} / ${yen(capLimit)} (${capPct}%)`,
            `Small-asset instant deduction usage: ${yen(capUsed)} / ${yen(capLimit)} (${capPct}%)`,
            `Uso anual del límite 少額減価償却資産: ${yen(capUsed)} / ${yen(capLimit)} (${capPct}%)`
          ))}
        </li>
      </ul>
    </div>

    ${ctBoxHtml}

    <footer class="disclaimer page-footer">
      ${escapeHtml(docTitle)} — ${escapeHtml(l(loc, '第3面（減価償却費の計算・償却資産税翌年ロール通知）', 'Página 3 — Depreciação e 償却資産税', 'Page 3 — Depreciation & Asset Tax Roll', 'Página 3 — Depreciación y 償却資産税'))}
    </footer>
  </section>`;

  // ════════════════════════════════════════════════════════════
  // PAGE 4: 貸借対照表 (B/S) — Blue Return or balanceSheet passed
  // ════════════════════════════════════════════════════════════
  const bs = balanceSheet || buildBalanceSheetFallback(result, y);
  const isPlaceholder = bs.isPlaceholder === true;
  const bsDiff = isPlaceholder ? null : Math.round(Number(bs.diff ?? ((bs.totalAssets ?? 0) - (bs.totalLiabilitiesAndEquity ?? 0))));
  const isBsBalanced = !isPlaceholder && bsDiff === 0;
  const fmtBsYen = (v) => (v === null || v === undefined ? '—' : yen(v));

  const assetBsRows = (bs.assets?.items || []).map(item => `
    <tr>
      <td class="date">${escapeHtml(item.code)}</td>
      <td>${escapeHtml(item.nameJp)}</td>
      <td class="num">${fmtBsYen(item.amount)}</td>
    </tr>`).join('');

  const liabilityBsRows = (bs.liabilities?.items || []).map(item => `
    <tr>
      <td class="date">${escapeHtml(item.code)}</td>
      <td>${escapeHtml(item.nameJp)}</td>
      <td class="num">${fmtBsYen(item.amount)}</td>
    </tr>`).join('');

  const eqBadgeHtml = isPlaceholder
    ? `<span class="eq-badge eq-pending">${escapeHtml(l(loc, 'B/S 未集計（仕訳帳 #/balanco から反映可能）', 'B/S não consolidado (ver #/balanco)', 'B/S Pending (populate via #/balanco)', 'B/S pendiente (ver #/balanco)'))}</span>`
    : (isBsBalanced
      ? `<span class="eq-badge eq-ok">✓ ${escapeHtml(l(loc, '貸借一致・差額 ¥0', 'Equilibrado · 差額 ¥0', 'Balanced · 差額 ¥0', 'Cuadrado · 差額 ¥0'))}</span>`
      : `<span class="eq-badge eq-err">⚠ ${escapeHtml(l(loc, `貸借不一致・差額 ${yen(bsDiff)}`, `Desequilíbrio · 差額 ${yen(bsDiff)}`, `Unbalanced · 差額 ${yen(bsDiff)}`, `Descuadre · 差額 ${yen(bsDiff)}`))}</span>`);

  const trialFooterHtml = trialBalance
    ? `<div class="meta-line" style="margin-top:8px;">
        <strong>試算表検証（合計残高試算表）:</strong>
        借方合計 <span class="nowrap">${yen(trialBalance.totals?.closingDebit)}</span> ／
        貸方合計 <span class="nowrap">${yen(trialBalance.totals?.closingCredit)}</span> ／
        差額 <span class="nowrap strong">${yen(trialBalance.totals?.closingDiff)}</span>
        ${trialBalance.isBalanced ? '（✓ 一致）' : '（⚠ 不一致）'}
      </div>`
    : '';

  const page4Html = showPage4 ? `
  <section class="pdf-page" id="page-4">
    ${renderPageHeader(4, l(loc, '第4面：貸借対照表 (B/S)', 'Pág. 4: Balanço (B/S)', 'Page 4: Balance Sheet', 'Pág. 4: Balance (B/S)'))}

    <div class="bs-status-bar">
      <div class="meta-line" style="margin:0;">
        <strong>${escapeHtml(l(loc, '貸借対照表（期末残高）', 'Balanço Patrimonial (Saldo Final)', 'Balance Sheet (Year-End)', 'Balance General (Cierre)'))}</strong> —
        ${escapeHtml(l(loc, `${y}年12月31日現在`, `Em 31/12/${y}`, `As of Dec 31, ${y}`, `Al 31/12/${y}`))}
      </div>
      ${eqBadgeHtml}
    </div>

    <div class="bs-grid">
      <!-- Assets Column (資産の部) -->
      <div class="bs-col">
        <h2>${escapeHtml(l(loc, '資産の部（借方）', 'Ativo (資産の部)', 'Assets (資産の部)', 'Activo (資産の部)'))}</h2>
        <table class="bs-table">
          <colgroup>
            <col style="width: 18%;" />
            <col style="width: 50%;" />
            <col style="width: 32%;" />
          </colgroup>
          <thead>
            <tr>
              <th class="date">Code</th>
              <th>${escapeHtml(l(loc, '勘定科目', 'Conta', 'Account', 'Cuenta'))}</th>
              <th class="num">${escapeHtml(l(loc, '期末金額', 'Valor', 'Amount', 'Monto'))}</th>
            </tr>
          </thead>
          <tbody>
            ${assetBsRows || `<tr><td colspan="3" class="empty-cell">資産科目なし</td></tr>`}
            <tr class="subtotal-row">
              <td colspan="2">事業資産 小計</td>
              <td class="num">${fmtBsYen(bs.assets?.businessAssetsTotal)}</td>
            </tr>
            <tr class="owner-row">
              <td class="date">105</td>
              <td><strong>事業主貸</strong></td>
              <td class="num strong">${fmtBsYen(bs.assets?.ownerDrawings ?? bs.equity?.ownerDrawings)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr class="total-row">
              <td colspan="2">資産の部 合計</td>
              <td class="num">${fmtBsYen(bs.totalAssets)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <!-- Liabilities + Equity Column (負債・資本の部) -->
      <div class="bs-col">
        <h2>${escapeHtml(l(loc, '負債・資本の部（貸方）', 'Passivo + PL (負債・資本の部)', 'Liabilities & Equity (負債・資本の部)', 'Pasivo + Capital (負債・資本の部)'))}</h2>
        <table class="bs-table">
          <colgroup>
            <col style="width: 18%;" />
            <col style="width: 50%;" />
            <col style="width: 32%;" />
          </colgroup>
          <thead>
            <tr>
              <th class="date">Code</th>
              <th>${escapeHtml(l(loc, '勘定科目', 'Conta', 'Account', 'Cuenta'))}</th>
              <th class="num">${escapeHtml(l(loc, '期末金額', 'Valor', 'Amount', 'Monto'))}</th>
            </tr>
          </thead>
          <tbody>
            <tr class="section-subhead"><td colspan="3">負債の部</td></tr>
            ${liabilityBsRows || `<tr><td colspan="3" class="empty-cell">負債科目なし</td></tr>`}
            <tr class="subtotal-row">
              <td colspan="2">負債の部 合計</td>
              <td class="num">${fmtBsYen(bs.liabilities?.total)}</td>
            </tr>
            <tr class="section-subhead"><td colspan="3">資本の部</td></tr>
            <tr class="owner-row">
              <td class="date">205</td>
              <td><strong>事業主借</strong></td>
              <td class="num strong">${fmtBsYen(bs.equity?.ownerBorrowings)}</td>
            </tr>
            <tr>
              <td class="date">301</td>
              <td><strong>元入金</strong>（期首）</td>
              <td class="num strong">${fmtBsYen(bs.equity?.openingCapital)}</td>
            </tr>
            <tr class="income-row">
              <td class="date">—</td>
              <td><strong>青色申告特別控除前の所得金額</strong></td>
              <td class="num strong">${fmtBsYen(bs.equity?.incomeBeforeBlue)}</td>
            </tr>
            <tr class="subtotal-row">
              <td colspan="2">資本の部 合計</td>
              <td class="num">${fmtBsYen(bs.equity?.total)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr class="total-row">
              <td colspan="2">負債・資本の部 合計</td>
              <td class="num">${fmtBsYen(bs.totalLiabilitiesAndEquity)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <div class="roll-box">
      <h3>${escapeHtml(l(loc, `翌年（${y + 1}年）期首元入金の繰越計算`, `Cálculo de 元入金 para ${y + 1}`, `${y + 1} Opening Capital (元入金) Roll-Forward`, `Arrastre de 元入金 para ${y + 1}`))}</h3>
      <p class="roll-formula">
        翌年期首元入金 ＝ 期首元入金（${fmtBsYen(bs.equity?.openingCapital)}）
        ＋ 青色申告特別控除前の所得金額（${fmtBsYen(bs.equity?.incomeBeforeBlue)}）
        ＋ 期末事業主借（${fmtBsYen(bs.equity?.ownerBorrowings)}）
        − 期末事業主貸（${fmtBsYen(bs.equity?.ownerDrawings ?? bs.assets?.ownerDrawings)}）
        ＝ <strong class="nowrap">${fmtBsYen(bs.nextYearOpeningCapital)}</strong>
      </p>
    </div>

    ${trialFooterHtml}

    <footer class="disclaimer page-footer">
      ${escapeHtml(docTitle)} — ${escapeHtml(l(loc, '第4面（貸借対照表・65万円/75万円控除要件）', 'Página 4 — Balanço Patrimonial (B/S)', 'Page 4 — Balance Sheet (B/S)', 'Página 4 — Balance General (B/S)'))}
    </footer>
  </section>` : '';

  const html = `<!DOCTYPE html>
<html lang="${langAttr}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(docTitle)}</title>
  <style>
    @page { size: A4; margin: 10mm 11mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", -apple-system, BlinkMacSystemFont, sans-serif;
      color: #0f172a;
      background: #e2e8f0;
      margin: 0;
      padding: 16px;
      font-size: 9.5px;
      line-height: 1.4;
    }
    .print-bar {
      max-width: 210mm;
      margin: 0 auto 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 8px 12px;
    }
    .print-bar-note { font-size: 11px; color: #334155; }
    .print-btn {
      background: #0f172a;
      color: #ffffff;
      border: none;
      padding: 7px 14px;
      border-radius: 5px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .print-btn:hover { background: #1e293b; }
    .pdf-page {
      width: 100%;
      max-width: 210mm;
      margin: 0 auto 16px;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      padding: 12mm 12mm 10mm;
      box-shadow: 0 2px 10px rgba(15, 23, 42, 0.08);
      display: flex;
      flex-direction: column;
      min-height: 274mm;
    }
    .doc-header {
      border-bottom: 2px solid #0f172a;
      padding-bottom: 6px;
      margin-bottom: 10px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 12px;
    }
    .doc-header-main { min-width: 0; }
    .doc-header-meta { text-align: right; flex-shrink: 0; }
    h1 { font-size: 15px; margin: 0 0 3px; color: #0f172a; letter-spacing: 0.02em; }
    h2 {
      font-size: 10.5px;
      margin: 8px 0 4px;
      padding: 3px 7px;
      background: #f1f5f9;
      border-left: 3.5px solid #1d4ed8;
      color: #0f172a;
    }
    h3 { font-size: 10px; margin: 0 0 4px; color: #0f172a; }
    .page-badge {
      display: inline-block;
      background: #1d4ed8;
      color: #ffffff;
      padding: 2px 8px;
      border-radius: 3px;
      font-size: 9px;
      font-weight: 700;
      margin-bottom: 3px;
    }
    .meta-line { font-size: 8.5px; color: #475569; margin: 1px 0 4px; }
    .nowrap { white-space: nowrap; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
      margin-bottom: 8px;
    }
    .kpi-grid-3 { grid-template-columns: repeat(3, 1fr); }
    .kpi {
      border: 1px solid #cbd5e1;
      border-radius: 3px;
      padding: 5px 8px;
      background: #f8fafc;
      min-width: 0;
    }
    .kpi-label { font-size: 8px; color: #475569; display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .kpi-val { font-size: 12.5px; font-weight: 700; color: #0f172a; margin-top: 2px; display: block; }
    .kpi-accent { border-color: #1d4ed8; background: #eff6ff; }
    .kpi-ok { border-color: #047857; background: #ecfdf5; }
    .kpi-warn { border-color: #d97706; background: #fffbeb; }
    .bar-track { height: 4px; background: #cbd5e1; border-radius: 2px; margin-top: 4px; overflow: hidden; }
    .bar-fill { height: 100%; background: #1d4ed8; }
    .bar-fill.bar-warn { background: #b45309; }
    .two-col-tight {
      display: grid;
      grid-template-columns: 1.06fr 0.94fr;
      gap: 10px;
      align-items: start;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      margin-bottom: 6px;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 3.5px 5px;
      text-align: left;
      vertical-align: middle;
      overflow-wrap: anywhere;
      word-break: break-word;
      font-size: 8.8px;
    }
    .compact-table th, .compact-table td {
      padding: 2.8px 4.5px;
      font-size: 8.4px;
    }
    .asset-table th, .asset-table td {
      padding: 3.5px 4px;
      font-size: 8.2px;
    }
    th { background: #f1f5f9; font-weight: 700; color: #1e293b; }
    .acct-cell { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .date { text-align: center; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .strong { font-weight: 700; }
    .muted { color: #475569; }
    .empty-cell { text-align: center; color: #64748b; padding: 10px 6px; }
    .total-row td { background: #e2e8f0; font-weight: 700; color: #0f172a; }
    .subtotal-row td { background: #f1f5f9; font-weight: 700; }
    .section-subhead td { background: #f8fafc; font-weight: 700; color: #1d4ed8; font-size: 8.5px; }
    .owner-row td { background: #eff6ff; }
    .income-row td { background: #ecfdf5; }
    .notice-box {
      border: 1px solid #d97706;
      background: #fffbeb;
      color: #78350f;
      padding: 6px 9px;
      border-radius: 3px;
      margin: 6px 0;
      font-size: 8.5px;
    }
    .notice-box.compact { padding: 4px 8px; font-size: 8px; }
    .notice-box.info {
      border-color: #1d4ed8;
      background: #eff6ff;
      color: #1e3a8a;
    }
    .notice-box ul { margin: 4px 0 0 15px; padding: 0; }
    .notice-box li { margin-bottom: 2px; }
    .bs-status-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 6px 10px;
      margin-bottom: 8px;
    }
    .eq-badge {
      display: inline-block;
      padding: 3px 9px;
      border-radius: 3px;
      font-size: 9px;
      font-weight: 700;
      white-space: nowrap;
    }
    .eq-ok { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; }
    .eq-err { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
    .eq-pending { background: #fffbeb; color: #b45309; border: 1px solid #fde68a; }
    .bs-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      align-items: start;
    }
    .roll-box {
      margin-top: 10px;
      border: 1px solid #bfdbfe;
      background: #eff6ff;
      border-radius: 4px;
      padding: 8px 10px;
    }
    .roll-formula { margin: 0; font-size: 9px; color: #1e293b; line-height: 1.55; }
    .disclaimer {
      margin-top: auto;
      padding-top: 6px;
      border-top: 1px solid #cbd5e1;
      font-size: 7.8px;
      color: #475569;
    }
    .page-footer { break-inside: avoid; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .print-bar { display: none; }
      .pdf-page {
        border: none;
        box-shadow: none;
        margin: 0;
        padding: 0;
        max-width: none;
        min-height: auto;
      }
      .pdf-page + .pdf-page {
        page-break-before: always;
        break-before: page;
      }
    }
  </style>
</head>
<body>
  <div class="print-bar">
    <span class="print-bar-note">${escapeHtml(docTitle)} — ${totalPages}${escapeHtml(l(loc, 'ページ構成 (A4縦)', ' páginas (A4)', ' pages (A4)', ' páginas (A4)'))}</span>
    <button class="print-btn" onclick="window.print()">${escapeHtml(l(loc, '印刷 / PDF保存', 'Imprimir / Salvar PDF', 'Print / Save PDF', 'Imprimir / Guardar PDF'))}</button>
  </div>
  <main>
    ${page1Html}
    ${page2Html}
    ${page3Html}
    ${page4Html}
  </main>
</body>
</html>`;

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    const win = window.open('', '_blank', 'width=1020,height=920');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
      win.focus();
      return win;
    }
  }
  return html;
}
