/**
 * Print-Ready Tax Return PDF Exporter (確定申告書・青色申告決算書/収支内訳書)
 * Opens a clean, print-ready window styled with slate/blue neutral palette (no purple).
 * ALL interpolated strings are escaped with escapeHtml() from ../security.js.
 */

import { escapeHtml } from '../security.js';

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

/**
 * Generates and opens a printable HTML report for a sole proprietor's tax return.
 * @param {object} params
 * @param {object} params.result - Output of computeTaxReturn()
 * @param {object} [params.consumptionTax] - Output of computeConsumptionTax()
 * @param {object} [params.assetsSummary] - Output of summarizeFixedAssets()
 * @param {object} [params.profile]
 * @param {string} [params.locale='ja']
 * @param {number} [params.year]
 */
export function exportTaxReturnPDF({
  result,
  consumptionTax = null,
  assetsSummary = null,
  profile = {},
  locale = 'ja',
  year = null,
} = {}) {
  if (!result) return null;

  const y = Number(year || result.year || 2026);
  const reiwa = y - 2018;
  const isBlue = result.regime === 'blue';
  const docTitle = isBlue
    ? `令和${reiwa}年分 青色申告決算書・確定申告書（試算）`
    : `令和${reiwa}年分 収支内訳書・確定申告書（試算）`;
  const taxpayerName = escapeHtml(profile.nome || profile.nome_empresa || '—');
  const invoiceNo = escapeHtml(profile.numero_invoice || '—');
  const generatedAt = escapeHtml(new Date().toISOString().slice(0, 10));
  const langAttr = escapeHtml(locale === 'jp' ? 'ja' : locale);
  const effectiveAssets = assetsSummary || result.assetsSummary || null;

  const expenseRowsHtml = (result.expenses?.categories || [])
    .map(c => `
      <tr>
        <td class="num">${escapeHtml(c.code)}</td>
        <td>${escapeHtml(isBlue ? c.blueLine : '')} ${escapeHtml(c.jp)}</td>
        <td class="num">${yen(c.grossTotal)}</td>
        <td class="num">${yen(c.nonDeductibleTotal)}</td>
        <td class="num strong">${yen(c.deductibleTotal)}</td>
      </tr>
    `)
    .join('');

  const deductionRowsHtml = (result.deductions?.items || [])
    .filter(item => item.it > 0 || item.rt > 0 || item.key === 'basic')
    .map(item => `
      <tr>
        <td>${escapeHtml(item.jp)}</td>
        <td class="num">${yen(item.it)}</td>
        <td class="num">${yen(item.rt)}</td>
      </tr>
    `)
    .join('');

  const warningsHtml = (result.warnings || []).length > 0
    ? `<div class="notice-box"><strong>注意事項 / Warnings</strong><ul>${result.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>`
    : '';

  const ctSectionHtml = consumptionTax
    ? `
    <section class="page-section">
      <h2>4. 消費税・地方消費税（試算）</h2>
      <table>
        <tbody>
          <tr><td>課税方式</td><td class="num">${escapeHtml(consumptionTax.regime)}${consumptionTax.simplifiedClass ? ` (第${escapeHtml(consumptionTax.simplifiedClass)}種)` : ''}</td></tr>
          <tr><td>売上税額（8% / 10%）</td><td class="num">${yen(consumptionTax.sales?.outputTax8)} / ${yen(consumptionTax.sales?.outputTax10)}</td></tr>
          <tr><td>売上消費税合計</td><td class="num strong">${yen(consumptionTax.sales?.totalOutputTax)}</td></tr>
          <tr><td>仕入税額控除額（適用）</td><td class="num">${yen(consumptionTax.inputTax?.appliedInputTaxCredit)}</td></tr>
          <tr><td>インボイス対応率（適格+特例）</td><td class="num">${escapeHtml(consumptionTax.compliance?.invoiceCompliancePct ?? 0)}%</td></tr>
          <tr class="total-row">
            <td>${consumptionTax.payable?.isRefund ? '還付見込額' : '納税見込額（国税+地方）'}</td>
            <td class="num">${yen(consumptionTax.payable?.totalPayable)}</td>
          </tr>
          <tr><td>内訳：国税（78%） / 地方（22%）</td><td class="num">${yen(consumptionTax.payable?.nationalTax)} / ${yen(consumptionTax.payable?.localTax)}</td></tr>
        </tbody>
      </table>
    </section>`
    : '';

  const assetsSectionHtml = effectiveAssets && (effectiveAssets.items?.length > 0 || effectiveAssets.depreciableAssetTax?.taxableAssessedValue > 0)
    ? `
    <section class="page-section">
      <h2>5. 減価償却資産・償却資産税（試算）</h2>
      <p class="meta-line">
        少額減価償却資産 年間枠: ${yen(effectiveAssets.smallAssetCap?.usedJpy)} / ${yen(effectiveAssets.smallAssetCap?.limitJpy)} (${escapeHtml(effectiveAssets.smallAssetCap?.usagePct ?? 0)}%) ｜
        償却資産税 免税点: ${yen(effectiveAssets.depreciableAssetTax?.exemptThresholdJpy)}
      </p>
      <table>
        <thead>
          <tr><th>資産名</th><th>方式</th><th class="num">取得価額</th><th class="num">本年償却額</th><th class="num">必要経費算入</th><th class="num">期末帳簿価額</th></tr>
        </thead>
        <tbody>
          ${(effectiveAssets.items || []).map(a => `
            <tr>
              <td>${escapeHtml(a.name || '—')}</td>
              <td>${escapeHtml(a.method)}</td>
              <td class="num">${yen(a.cost)}</td>
              <td class="num">${yen(a.annualAmount)}</td>
              <td class="num">${yen(a.deductibleAmount)}</td>
              <td class="num">${yen(a.bookValueEnd)}</td>
            </tr>
          `).join('')}
          <tr class="total-row">
            <td colspan="4">償却資産税 見積額（評価額 ${yen(effectiveAssets.depreciableAssetTax?.taxableAssessedValue)}）</td>
            <td class="num">${yen(effectiveAssets.totalDeductibleDepreciation)}</td>
            <td class="num">${effectiveAssets.depreciableAssetTax?.isExempt ? '免税 (¥0)' : yen(effectiveAssets.depreciableAssetTax?.estimatedTax)}</td>
          </tr>
        </tbody>
      </table>
    </section>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="${langAttr}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(docTitle)}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", -apple-system, BlinkMacSystemFont, sans-serif;
      color: #0f172a;
      background: #f8fafc;
      margin: 0;
      padding: 20px;
      font-size: 11px;
      line-height: 1.5;
    }
    .sheet {
      max-width: 820px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      padding: 24px 28px;
    }
    .print-bar {
      max-width: 820px;
      margin: 0 auto 12px;
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
    .print-btn {
      background: #0f172a;
      color: #ffffff;
      border: none;
      padding: 8px 16px;
      border-radius: 6px;
      font-size: 12px;
      cursor: pointer;
    }
    header {
      border-bottom: 2px solid #0f172a;
      padding-bottom: 10px;
      margin-bottom: 16px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
    }
    h1 { font-size: 17px; margin: 0 0 4px; color: #0f172a; }
    h2 {
      font-size: 13px;
      margin: 18px 0 8px;
      padding: 4px 8px;
      background: #f1f5f9;
      border-left: 4px solid #1d4ed8;
      color: #0f172a;
    }
    .meta-line { font-size: 10px; color: #475569; margin: 0 0 6px; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
      margin-bottom: 14px;
    }
    .kpi {
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 8px 10px;
      background: #f8fafc;
    }
    .kpi-label { font-size: 9px; color: #475569; display: block; }
    .kpi-val { font-size: 14px; font-weight: 700; color: #0f172a; margin-top: 2px; display: block; }
    .kpi-accent { border-color: #1d4ed8; background: #eff6ff; }
    .kpi-ok { border-color: #047857; background: #ecfdf5; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
    th, td { border: 1px solid #cbd5e1; padding: 5px 7px; text-align: left; }
    th { background: #f1f5f9; font-weight: 600; font-size: 10px; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .strong { font-weight: 700; }
    .total-row td { background: #f1f5f9; font-weight: 700; }
    .notice-box {
      border: 1px solid #d97706;
      background: #fffbeb;
      color: #78350f;
      padding: 8px 12px;
      border-radius: 4px;
      margin: 12px 0;
      font-size: 10px;
    }
    .notice-box ul { margin: 4px 0 0 16px; padding: 0; }
    .disclaimer {
      margin-top: 20px;
      padding-top: 10px;
      border-top: 1px solid #cbd5e1;
      font-size: 9px;
      color: #64748b;
    }
    .page-section { break-inside: avoid; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .sheet { border: none; padding: 0; max-width: none; }
      .print-bar { display: none; }
    }
  </style>
</head>
<body>
  <div class="print-bar">
    <button class="print-btn" onclick="window.print()">印刷 / PDF保存</button>
  </div>
  <main class="sheet">
    <header>
      <div>
        <h1>${escapeHtml(docTitle)}</h1>
        <p class="meta-line">納税者: ${taxpayerName} ｜ 申告区分: ${isBlue ? `青色申告 (${escapeHtml(result.blueTier)}万円区分)` : '白色申告'} ｜ 登録番号: ${invoiceNo}</p>
      </div>
      <div class="meta-line">作成日: ${generatedAt}<br/>対象年分: ${y}年 (令和${reiwa}年)</div>
    </header>

    <div class="kpi-grid">
      <div class="kpi">
        <span class="kpi-label">総収入金額（売上等）</span>
        <span class="kpi-val">${yen(result.revenue?.totalRevenue)}</span>
      </div>
      <div class="kpi">
        <span class="kpi-label">事業所得金額</span>
        <span class="kpi-val">${yen(result.businessIncome)}</span>
      </div>
      <div class="kpi ${result.incomeTax?.isRefund ? 'kpi-ok' : 'kpi-accent'}">
        <span class="kpi-label">${result.incomeTax?.isRefund ? '還付見込額（所得税）' : '申告納税額（所得税）'}</span>
        <span class="kpi-val">${yen(result.incomeTax?.declaredTaxPayable)}</span>
      </div>
      <div class="kpi">
        <span class="kpi-label">税負担合計見込（国+地方）</span>
        <span class="kpi-val">${yen(result.totalEstimatedTaxBurden)}</span>
      </div>
    </div>

    ${warningsHtml}

    <section class="page-section">
      <h2>1. 損益計算書（${isBlue ? '青色申告決算書' : '収支内訳書'}）</h2>
      <table>
        <thead>
          <tr><th style="width:42px;">Code</th><th>勘定科目</th><th class="num">支払総額</th><th class="num">按分・対象外</th><th class="num">必要経費算入</th></tr>
        </thead>
        <tbody>
          ${expenseRowsHtml}
          <tr class="total-row">
            <td colspan="4">必要経費合計</td>
            <td class="num">${yen(result.expenses?.totalExpenses)}</td>
          </tr>
        </tbody>
      </table>
      <table>
        <tbody>
          <tr><td>総収入金額（売上 ${yen(result.revenue?.grossSales)} + 雑収入・家事消費）</td><td class="num strong">${yen(result.revenue?.totalRevenue)}</td></tr>
          <tr><td>売上原価（期首 ${yen(result.cogs?.opening)} + 仕入 ${yen(result.cogs?.purchases)} − 期末 ${yen(result.cogs?.closing)}）</td><td class="num">${yen(result.cogs?.total)}</td></tr>
          <tr><td>差引金額（粗利益）</td><td class="num">${yen(result.grossProfit)}</td></tr>
          <tr><td>貸倒引当金繰入額 / 専従者${isBlue ? '給与' : '控除'}</td><td class="num">${yen(result.adjustments?.badDebtReserve)} / ${yen(result.adjustments?.familyEmployeeDeduction)}</td></tr>
          <tr><td>青色申告特別控除</td><td class="num">${yen(result.adjustments?.blueDeductionApplied)}</td></tr>
          <tr><td>純損失の繰越控除</td><td class="num">${yen(result.adjustments?.carryforwardApplied)}</td></tr>
          <tr class="total-row"><td>事業所得金額</td><td class="num">${yen(result.businessIncome)}</td></tr>
        </tbody>
      </table>
    </section>

    <section class="page-section">
      <h2>2. 確定申告書 第一表・第二表（所得控除・税額計算）</h2>
      <table>
        <thead>
          <tr><th>所得控除項目</th><th class="num">所得税</th><th class="num">住民税</th></tr>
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
      <table>
        <tbody>
          <tr><td>課税される所得金額（千円未満切捨）</td><td class="num strong">${yen(result.incomeTax?.taxableIncome)}</td></tr>
          <tr><td>適用税率 / 速算控除額</td><td class="num">${pct(result.incomeTax?.marginalRate)} / ${yen(result.incomeTax?.quickDeduction)}</td></tr>
          <tr><td>基準所得税額（税額控除後）</td><td class="num">${yen(result.incomeTax?.baseTaxAfterCredits)}</td></tr>
          <tr><td>復興特別所得税 (${pct(result.incomeTax?.surtaxRates?.reconstruction)}) / 防衛特別所得税 (${pct(result.incomeTax?.surtaxRates?.defense)})</td><td class="num">${yen(result.incomeTax?.reconstructionSurtax)} / ${yen(result.incomeTax?.defenseSurtax)}</td></tr>
          <tr><td>所得税及び復興・防衛特別所得税額</td><td class="num strong">${yen(result.incomeTax?.totalTax)}</td></tr>
          <tr><td>源泉徴収税額</td><td class="num">${yen(result.incomeTax?.withholdingPaid)}</td></tr>
          <tr class="total-row"><td>${result.incomeTax?.isRefund ? '還付される税金' : '納める税金（申告納税額）'}</td><td class="num">${yen(result.incomeTax?.declaredTaxPayable)}</td></tr>
        </tbody>
      </table>
    </section>

    <section class="page-section">
      <h2>3. 地方税見積（個人住民税・個人事業税）</h2>
      <table>
        <tbody>
          <tr><td>住民税 課税所得 / 調整控除</td><td class="num">${yen(result.residentTax?.taxableIncome)} / ${yen(result.residentTax?.adjustmentCredit)}</td></tr>
          <tr><td>住民税 所得割（都道府県4% ${yen(result.residentTax?.prefecturalLevy)} + 市区町村6% ${yen(result.residentTax?.municipalLevy)}）</td><td class="num">${yen(result.residentTax?.incomeLevy)}</td></tr>
          <tr><td>住民税 均等割 + 森林環境税</td><td class="num">${yen(result.residentTax?.perCapitaLevy)} + ${yen(result.residentTax?.forestEnvTax)}</td></tr>
          <tr class="total-row"><td>個人住民税 合計見積${result.residentTax?.isExemptAll ? '（非課税見込）' : ''}</td><td class="num">${yen(result.residentTax?.totalTax)}</td></tr>
          <tr><td>個人事業税 算定基礎（青色控除加算後） − 事業主控除</td><td class="num">${yen(result.businessTax?.baseBeforeDeduction)} − ${yen(result.businessTax?.proprietorDeduction)}</td></tr>
          <tr class="total-row"><td>個人事業税 見積（税率 ${pct(result.businessTax?.rate)}）</td><td class="num">${yen(result.businessTax?.totalTax)}</td></tr>
        </tbody>
      </table>
    </section>

    ${ctSectionHtml}
    ${assetsSectionHtml}

    <p class="disclaimer">
      ※ 本資料はアプリ内の登録データに基づく試算レポートであり、税務署への提出用公式帳票ではありません。
      実際の申告・税務判断（特に家事按分・特例適用・インボイス経過措置等）については、必ず管轄の税務署または税理士にご相談ください。
      （This document is a simulation report and does not replace official NTA forms or binding advice from a licensed 税理士.）
    </p>
  </main>
</body>
</html>`;

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    const win = window.open('', '_blank', 'width=960,height=900');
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
