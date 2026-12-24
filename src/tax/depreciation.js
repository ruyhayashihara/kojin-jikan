/**
 * Fixed Assets & Depreciation Calculator (減価償却・少額特例・償却資産税)
 * Pure ESM module using FY2026 rules from rules-jp.js.
 */

import {
  LOCAL_TAX_RULES,
  getSmallAssetRule,
  normalizeDateStr,
  toFiniteNumber,
} from './rules-jp.js';

/**
 * Classifies an asset by acquisition cost and date (NOT order date).
 * @param {number} cost - Acquisition cost in JPY (effective unit cost)
 * @param {string} acquisitionDate - YYYY-MM-DD
 * @param {object} opts - { isBlueReturn, employeeCount, annualSmallAssetUsedJpy, usefulLifeYears }
 */
export function classifyAsset(cost, acquisitionDate, opts = {}) {
  const c = Math.max(0, toFiniteNumber(cost, 0));
  const date = normalizeDateStr(acquisitionDate) || '2026-12-23';
  const year = Number(date.slice(0, 4));
  const isBlueReturn = opts.isBlueReturn !== false;
  const employeeCount = toFiniteNumber(opts.employeeCount, 0);
  const annualUsed = Math.max(0, toFiniteNumber(opts.annualSmallAssetUsedJpy, 0));
  const usefulLifeYears = Math.max(1, toFiniteNumber(opts.usefulLifeYears, 4));
  const smallRule = getSmallAssetRule(date, year);

  // < ¥100,000 (or useful life < 1 yr): Immediate expense for all taxpayers
  if (c < 100_000 || usefulLifeYears < 1) {
    return {
      cost: c,
      acquisitionDate: date,
      method: 'immediate_100k',
      labelJp: '消耗品費（10万円未満）',
      eligibleMethods: ['immediate_100k'],
      depreciableAssetTaxable: false,
      annualCapApplied: false,
      smallAssetRule: smallRule,
      note: '100% deductible in acquisition year; exempt from 償却資産税.',
    };
  }

  // ¥100,000 – < ¥200,000: 一括償却資産 (3-yr equal, exempt from 償却資産税) OR 少額特例 OR normal
  if (c < 200_000) {
    const canSmall =
      smallRule.active &&
      isBlueReturn &&
      employeeCount <= smallRule.employeeLimit &&
      annualUsed + c <= smallRule.annualCapJpy;

    const eligibleMethods = ['lump_sum_3yr', 'straight_line'];
    if (canSmall) eligibleMethods.unshift('sme_instant');

    return {
      cost: c,
      acquisitionDate: date,
      method: 'lump_sum_3yr', // Recommended default: avoids 償却資産税
      labelJp: '一括償却資産（3年均等）',
      eligibleMethods,
      depreciableAssetTaxable: false,
      annualCapApplied: canSmall,
      smallAssetRule: smallRule,
      note: '3-year equal write-off recommended (exempt from 償却資産税). Blue Return SMEs may alternatively choose 少額特例 (taxable for 償却資産税).',
    };
  }

  // ¥200,000 – < threshold (¥300k pre-2026-04-01 / ¥400k 2026-04-01..2029-03-31)
  if (smallRule.active && c < smallRule.thresholdJpy) {
    const withinEmployeeLimit = employeeCount <= smallRule.employeeLimit;
    const withinAnnualCap = annualUsed + c <= smallRule.annualCapJpy;
    const canSmall = isBlueReturn && withinEmployeeLimit && withinAnnualCap;

    return {
      cost: c,
      acquisitionDate: date,
      method: canSmall ? 'sme_instant' : 'straight_line',
      labelJp: canSmall ? `少額減価償却資産（<¥${(smallRule.thresholdJpy / 10_000)}万）` : '通常減価償却（定額法）',
      eligibleMethods: canSmall ? ['sme_instant', 'straight_line'] : ['straight_line'],
      depreciableAssetTaxable: true, // Always taxable under 償却資産税!
      annualCapApplied: canSmall,
      smallAssetRule: smallRule,
      note: canSmall
        ? `${smallRule.note} (Remaining annual cap after this asset: ¥${(smallRule.annualCapJpy - annualUsed - c).toLocaleString('en-US')})`
        : !isBlueReturn
          ? '少額特例 requires Blue Return (青色申告); depreciate with 定額法.'
          : !withinEmployeeLimit
            ? `Employee count (${employeeCount}) exceeds FY limit (${smallRule.employeeLimit}).`
            : 'Exceeds annual ¥3,000,000 少額特例 cap; depreciate with 定額法.',
    };
  }

  // >= threshold: Standard straight-line depreciation (定額法)
  return {
    cost: c,
    acquisitionDate: date,
    method: 'straight_line',
    labelJp: '通常減価償却（定額法）',
    eligibleMethods: ['straight_line'],
    depreciableAssetTaxable: true,
    annualCapApplied: false,
    smallAssetRule: smallRule,
    note: 'Standard straight-line depreciation (定額法) over statutory useful life. Subject to 償却資産税.',
  };
}

/**
 * Calculates single-year depreciation for an asset (定額法, 一括償却資産, 少額特例, immediate).
 * Memo value of ¥1 is retained when fully depreciated under straight-line or SME rules.
 */
export function calcAnnualDepreciation(asset = {}, year = 2026) {
  const y = toFiniteNumber(year, 2026);
  const cost = Math.max(0, toFiniteNumber(asset.cost ?? asset.valor_aquisicao, 0));
  const acqDate = normalizeDateStr(asset.acquisitionDate ?? asset.acquisition_date ?? asset.data_aquisicao);
  const acqYear = acqDate ? Number(acqDate.slice(0, 4)) : y;
  const acqMonth = acqDate ? Number(acqDate.slice(5, 7)) : 1;
  const method = String(asset.method ?? asset.metodo_depreciacao ?? 'straight_line').toLowerCase();
  const usefulLife = Math.max(1, toFiniteNumber(asset.usefulLifeYears ?? asset.useful_life_years ?? asset.vida_util_anos, 4));
  const businessRatioRaw = asset.businessRatio ?? asset.business_ratio ?? asset.apportionment_ratio;
  const businessRatio = businessRatioRaw === null || businessRatioRaw === undefined || businessRatioRaw === ''
    ? 1
    : Math.min(Math.max(toFiniteNumber(businessRatioRaw, 1), 0), 1);

  if (cost <= 0 || y < acqYear) {
    return {
      assetId: asset.id || null,
      name: asset.name || asset.nome || '',
      year: y,
      method,
      cost,
      monthsUsed: 0,
      annualAmount: 0,
      deductibleAmount: 0,
      accumulatedAfter: 0,
      bookValueEnd: y < acqYear ? 0 : cost,
      depreciableAssetTaxable: false,
      assessedValueForLocalTax: 0,
    };
  }

  const yearsElapsed = y - acqYear; // 0 in acquisition year
  let annualAmount = 0;
  let monthsUsed = 12;
  let accumulatedAfter = 0;
  let bookValueEnd = cost;
  let depreciableAssetTaxable = false;

  if (method === 'immediate_100k' || method === 'immediate') {
    annualAmount = yearsElapsed === 0 ? cost : 0;
    accumulatedAfter = cost;
    bookValueEnd = 0;
    depreciableAssetTaxable = false;
  } else if (method === 'sme_instant' || method === 'small_asset') {
    annualAmount = yearsElapsed === 0 ? cost : 0;
    accumulatedAfter = cost;
    bookValueEnd = 0;
    depreciableAssetTaxable = true; // 少額減価償却資産 IS taxable for 償却資産税!
  } else if (method === 'lump_sum_3yr' || method === 'lump_sum') {
    // 3 equal annual installments regardless of acquisition month
    const yearly = Math.floor(cost / 3);
    if (yearsElapsed === 0) {
      annualAmount = yearly;
      accumulatedAfter = annualAmount;
    } else if (yearsElapsed === 1) {
      annualAmount = yearly;
      accumulatedAfter = yearly * 2;
    } else if (yearsElapsed === 2) {
      annualAmount = cost - yearly * 2; // Clear remaining yen in year 3
      accumulatedAfter = cost;
    } else {
      annualAmount = 0;
      accumulatedAfter = cost;
    }
    bookValueEnd = Math.max(0, cost - accumulatedAfter);
    depreciableAssetTaxable = false; // 一括償却資産 is EXEMPT from 償却資産税
  } else {
    // Standard straight-line (定額法) with ¥1 memorandum value
    const rate = toFiniteNumber(asset.depreciationRate ?? asset.depreciation_rate, 0) || (1 / usefulLife);
    const fullYearAmount = Math.round(cost * rate);

    // Compute prior accumulated depreciation accurately across prior years
    let priorAccum = 0;
    const firstYearMonths = 12 - acqMonth + 1;
    for (let yr = 0; yr < yearsElapsed; yr++) {
      const m = yr === 0 ? firstYearMonths : 12;
      const amt = Math.min(Math.round(fullYearAmount * (m / 12)), Math.max(0, cost - 1 - priorAccum));
      priorAccum += amt;
    }

    monthsUsed = yearsElapsed === 0 ? firstYearMonths : 12;
    const remainingDepreciable = Math.max(0, cost - 1 - priorAccum);
    annualAmount = remainingDepreciable > 0
      ? Math.min(Math.round(fullYearAmount * (monthsUsed / 12)), remainingDepreciable)
      : 0;

    accumulatedAfter = priorAccum + annualAmount;
    bookValueEnd = Math.max(1, cost - accumulatedAfter);
    depreciableAssetTaxable = true;
  }

  // Rough assessed value estimate for 償却資産税 (declining-balance approximation: 1 - r/2 first yr, then *(1-r), floor 5%)
  // NOTE: Under the Jan 1 assessment rule, assets acquired in year `y` are NOT on year `y`'s Jan 1 roll;
  //       they are first assessed on Jan 1 of `y + 1`!
  let assessedValueForLocalTax = 0;
  let nextYearAssessedValueForLocalTax = 0;
  if (depreciableAssetTaxable && cost > 0) {
    const r = 1 - Math.pow(0.1, 1 / usefulLife);
    // Upcoming Jan 1 (y + 1) roll: always includes assets acquired in <= y
    let vNext = cost * (1 - r / 2);
    for (let i = 0; i < yearsElapsed; i++) vNext *= (1 - r);
    nextYearAssessedValueForLocalTax = Math.round(Math.max(cost * 0.05, vNext));

    // Current year `y` Jan 1 roll: ONLY assets acquired prior to Jan 1 of `y` (yearsElapsed >= 1)
    if (yearsElapsed >= 1) {
      let vCurr = cost * (1 - r / 2);
      for (let i = 0; i < yearsElapsed - 1; i++) vCurr *= (1 - r);
      assessedValueForLocalTax = Math.round(Math.max(cost * 0.05, vCurr));
    }
  }

  const deductibleAmount = Math.round(annualAmount * businessRatio);

  return {
    assetId: asset.id || null,
    name: asset.name || asset.nome || '',
    year: y,
    acquisitionDate: acqDate,
    method,
    cost,
    monthsUsed,
    businessRatio,
    annualAmount,
    deductibleAmount,
    accumulatedAfter,
    bookValueEnd,
    depreciableAssetTaxable,
    assessedValueForLocalTax,
    nextYearAssessedValueForLocalTax,
  };
}

/**
 * Summarizes all fixed assets for a tax year, including:
 *  - total depreciation deductible (青色申告決算書 ⑱)
 *  - 少額減価償却資産 ¥3,000,000 annual cap meter
 *  - 償却資産税 taxable assessment & exemption check (¥1.5M FY2026 / ¥1.8M FY2027+)
 */
export function summarizeFixedAssets(assets = [], year = 2026, profile = {}) {
  const y = toFiniteNumber(year, 2026);
  const list = Array.isArray(assets) ? assets : [];
  const rows = list.map(a => calcAnnualDepreciation(a, y));

  const totalDepreciation = rows.reduce((s, r) => s + r.annualAmount, 0);
  const totalDeductibleDepreciation = rows.reduce((s, r) => s + r.deductibleAmount, 0);

  // Track SME instant write-off usage acquired in `year`
  const smallAssetCapJpy = 3_000_000;
  const smallAssetsThisYear = list
    .filter(a => {
      const m = String(a.method ?? a.metodo_depreciacao ?? '').toLowerCase();
      const d = normalizeDateStr(a.acquisitionDate ?? a.acquisition_date ?? a.data_aquisicao);
      return (m === 'sme_instant' || m === 'small_asset') && d && Number(d.slice(0, 4)) === y;
    });
  const smallAssetUsedJpy = smallAssetsThisYear.reduce(
    (s, a) => s + Math.max(0, toFiniteNumber(a.cost ?? a.valor_aquisicao, 0)),
    0
  );

  // 償却資産税 (municipal fixed asset tax on depreciable assets — Jan 1 assessment rule)
  // Year `y` roll includes only assets acquired BEFORE Jan 1 of `y`.
  // Assets acquired in year `y` enter the Jan 1, `y + 1` assessment roll (filing due Jan 31, `y + 1`).
  const exemptThresholdJpy = LOCAL_TAX_RULES.depreciableAssetTax.getExemptThreshold(y);
  const taxableAssessedValue = rows
    .filter(r => r.depreciableAssetTaxable)
    .reduce((s, r) => s + r.assessedValueForLocalTax, 0);
  const isDepreciableTaxExempt = taxableAssessedValue < exemptThresholdJpy;
  const estimatedDepreciableAssetTax = isDepreciableTaxExempt
    ? 0
    : Math.floor((Math.floor(taxableAssessedValue / 1000) * 1000) * LOCAL_TAX_RULES.depreciableAssetTax.rate);

  const nextAssessmentYear = y + 1;
  const nextYearExemptThresholdJpy = LOCAL_TAX_RULES.depreciableAssetTax.getExemptThreshold(nextAssessmentYear);
  const nextYearAssessedValue = rows
    .filter(r => r.depreciableAssetTaxable)
    .reduce((s, r) => s + r.nextYearAssessedValueForLocalTax, 0);
  const nextYearIsExempt = nextYearAssessedValue < nextYearExemptThresholdJpy;
  const nextYearEstimatedTax = nextYearIsExempt
    ? 0
    : Math.floor((Math.floor(nextYearAssessedValue / 1000) * 1000) * LOCAL_TAX_RULES.depreciableAssetTax.rate);

  const warnings = [];
  if (smallAssetUsedJpy > smallAssetCapJpy) {
    warnings.push(`少額減価償却資産の年間上限（¥3,000,000）を超過しています（使用額: ¥${smallAssetUsedJpy.toLocaleString('en-US')}）。`);
  }
  if (!isDepreciableTaxExempt && taxableAssessedValue > 0) {
    warnings.push(`償却資産税の課税対象見込み（${y}年1月1日現在 評価額 ¥${taxableAssessedValue.toLocaleString('en-US')} ≥ 免税点 ¥${exemptThresholdJpy.toLocaleString('en-US')}）。`);
  }
  if (!nextYearIsExempt && nextYearAssessedValue > 0) {
    warnings.push(`翌年度（${nextAssessmentYear}年1月1日現在）の償却資産税 課税対象見込み（評価額 ¥${nextYearAssessedValue.toLocaleString('en-US')} ≥ 免税点 ¥${nextYearExemptThresholdJpy.toLocaleString('en-US')}）。${nextAssessmentYear}年1月31日までに申告が必要です。`);
  }
  const hasSmallAssetTaxable = rows.some(r => r.method === 'sme_instant' || r.method === 'small_asset');
  if (hasSmallAssetTaxable) {
    warnings.push('少額減価償却資産（措法28条の2）は所得税で即時償却しても翌年1月1日以降の償却資産税の対象です。');
  }

  // Flag employee count mismatch per asset's own acquisition date rule (NOT hardcoded mid-year!)
  const empCount = toFiniteNumber(profile.employee_count, 0);
  for (const a of smallAssetsThisYear) {
    const acqDate = normalizeDateStr(a.acquisitionDate ?? a.acquisition_date ?? a.data_aquisicao) || `${y}-06-01`;
    const assetRule = getSmallAssetRule(acqDate, Number(acqDate.slice(0, 4)));
    if (empCount > assetRule.employeeLimit) {
      warnings.push(`「${a.name || a.nome || acqDate}」取得日（${acqDate}）時点の少額特例従業員上限（${assetRule.employeeLimit}名）を現在の従業員数（${empCount}名）が超過しています。`);
    }
  }

  return {
    year: y,
    items: rows,
    totalDepreciation,
    totalDeductibleDepreciation,
    smallAssetCap: {
      usedJpy: smallAssetUsedJpy,
      limitJpy: smallAssetCapJpy,
      remainingJpy: Math.max(0, smallAssetCapJpy - smallAssetUsedJpy),
      exceeded: smallAssetUsedJpy > smallAssetCapJpy,
      usagePct: Math.min(100, Math.round((smallAssetUsedJpy / smallAssetCapJpy) * 100)),
    },
    depreciableAssetTax: {
      assessmentYear: y,
      taxableAssessedValue,
      exemptThresholdJpy,
      rate: LOCAL_TAX_RULES.depreciableAssetTax.rate,
      isExempt: isDepreciableTaxExempt,
      estimatedTax: estimatedDepreciableAssetTax,
      nextAssessmentYear,
      nextYearAssessedValue,
      nextYearExemptThresholdJpy,
      nextYearIsExempt,
      nextYearEstimatedTax,
    },
    warnings,
  };
}
