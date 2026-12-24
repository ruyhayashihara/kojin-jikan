/**
 * Single Source of Truth — Japanese Sole Proprietor Tax Rules (FY2025 / FY2026 / FY2027+)
 * Pure ESM module with zero DOM/network dependencies.
 *
 * Statutory sources verified via law-income (#29), law-reform (#30), and kakutei_2026.md:
 *  - 所得税法 (Act No. 33 of 1965) Arts. 27, 37, 45, 49, 50-52, 57, 70, 143-148
 *  - 租税特別措置法 Arts. 25-2, 28-2 (少額減価償却資産の特例)
 *  - 令和8年度税制改正の大綱 (FY2026 Tax Reform, Cabinet Decision 2025-12-26)
 *  - 総務省 地方税法 (住民税, 個人事業税, 償却資産税)
 */

// ─── Helper: Safe numeric coercion (NEVER treats 0 as falsy) ───

export function toFiniteNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeDateStr(value) {
  const s = String(value || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

// ─── 1. Official 16 NTA Expense Account Codes (青色申告決算書 / 収支内訳書) ───

export const NTA_EXPENSE_ACCOUNTS = [
  { code: '01', jp: '租税公課', blueLine: '⑧', whiteLine: '租税公課', defaultDeductible: 'needs_review', apportionmentCommon: false, taxClass: 'non_taxable', note: 'Only business taxes (個人事業税/印紙税/自動車税等); excludes 所得税/住民税/罰金/反則金' },
  { code: '02', jp: '荷造運賃', blueLine: '⑨', whiteLine: '荷造運賃', defaultDeductible: 'deductible', apportionmentCommon: false, taxClass: 'taxable', note: 'Shipping, courier, packing supplies' },
  { code: '03', jp: '水道光熱費', blueLine: '⑩', whiteLine: '水道光熱費', defaultDeductible: 'partial_apportionment_required', apportionmentCommon: true, taxClass: 'taxable', note: 'Electricity, water, gas (家事按分 common for home office)' },
  { code: '04', jp: '旅費交通費', blueLine: '⑪', whiteLine: '旅費交通費', defaultDeductible: 'deductible', apportionmentCommon: false, taxClass: 'taxable', note: 'Transit, taxi, lodging, highway tolls (IC charge excluded until used)' },
  { code: '05', jp: '通信費', blueLine: '⑫', whiteLine: '通信費', defaultDeductible: 'partial_apportionment_required', apportionmentCommon: true, taxClass: 'taxable', note: 'Phone, internet, cloud, postage (家事按分 common)' },
  { code: '06', jp: '広告宣伝費', blueLine: '⑬', whiteLine: '広告宣伝費', defaultDeductible: 'deductible', apportionmentCommon: false, taxClass: 'taxable', note: 'Ads, flyers, website promo, PR' },
  { code: '07', jp: '接待交際費', blueLine: '⑭', whiteLine: '接待交際費', defaultDeductible: 'needs_review', apportionmentCommon: false, taxClass: 'taxable', note: 'Client entertainment/gifts; sole proprietors must record purpose & participants' },
  { code: '08', jp: '損害保険料', blueLine: '⑮', whiteLine: '損害保険料', defaultDeductible: 'partial_apportionment_required', apportionmentCommon: true, taxClass: 'exempt', note: 'Business fire/auto insurance (consumption tax exempt / 非課税)' },
  { code: '09', jp: '修繕費', blueLine: '⑯', whiteLine: '修繕費', defaultDeductible: 'deductible', apportionmentCommon: false, taxClass: 'taxable', note: 'Repairs & maintenance (<200k or <=3yr cycle; watch 資本的支出)' },
  { code: '10', jp: '消耗品費', blueLine: '⑰', whiteLine: '消耗品費', defaultDeductible: 'deductible', apportionmentCommon: false, taxClass: 'taxable', note: 'Supplies & equipment <100k JPY' },
  { code: '11', jp: '減価償却費', blueLine: '⑱', whiteLine: '減価償却費', defaultDeductible: 'deductible', apportionmentCommon: false, taxClass: 'non_taxable', note: 'Annual depreciation of fixed assets (定額法 / 一括3年 / 少額特例)' },
  { code: '12', jp: '給料賃金', blueLine: '⑳', whiteLine: '給料賃金', defaultDeductible: 'deductible', apportionmentCommon: false, taxClass: 'non_taxable', note: 'Non-family employee wages (family goes to 専従者給与/控除)' },
  { code: '13', jp: '外注工賃', blueLine: '㉑', whiteLine: '外注工賃', defaultDeductible: 'deductible', apportionmentCommon: false, taxClass: 'taxable', note: 'Subcontractor & freelance fees' },
  { code: '14', jp: '地代家賃', blueLine: '㉓', whiteLine: '地代家賃', defaultDeductible: 'partial_apportionment_required', apportionmentCommon: true, taxClass: 'taxable', note: 'Office/parking rent (家事按分 common; residential rent non-taxable for CT)' },
  { code: '15', jp: '利子割引料', blueLine: '㉒', whiteLine: '利子割引料', defaultDeductible: 'partial_apportionment_required', apportionmentCommon: true, taxClass: 'exempt', note: 'Business loan interest (家事按分 if mixed mortgage; CT exempt)' },
  { code: '16', jp: '雑費', blueLine: '㉛', whiteLine: '雑費', defaultDeductible: 'needs_review', apportionmentCommon: false, taxClass: 'taxable', note: 'Minor miscellaneous expenses (avoid overuse)' },
  { code: '17', jp: '福利厚生費', blueLine: '⑲', whiteLine: '福利厚生費', defaultDeductible: 'needs_review', apportionmentCommon: false, taxClass: 'taxable', note: 'Employee welfare benefits only (sole proprietor self excluded)' },
  { code: '18', jp: '貸倒金', blueLine: '㉔', whiteLine: '貸倒金', defaultDeductible: 'needs_review', apportionmentCommon: false, taxClass: 'non_taxable', note: 'Actual uncollectible bad-debt write-offs (Art. 51)' },
];

export const NTA_EXPENSE_ACCOUNT_MAP = Object.fromEntries(
  NTA_EXPENSE_ACCOUNTS.map(a => [a.code, a])
);

// ─── 2. Deterministic Non-Deductible Keyword Guardrails ───

export const DEDUCTIBLE_TAX_WHITELIST = [
  '印紙税', '収入印紙', '個人事業税', '事業税', '固定資産税',
  '自動車税', '軽自動車税', '商工会議所', '組合会費',
  '不動産取得税', '登録免許税',
];

export const NON_DEDUCTIBLE_TAX_KEYWORDS = [
  // Non-deductible national & local taxes
  '所得税', '復興特別所得税', '防衛特別所得税', '源泉徴収',
  '住民税', '市町村民税', '市民税', '県民税', '都民税', '道府県民税', '府民税', '道民税',
  '法人税', '地方法人税', '相続税', '贈与税',
  // Penalties, surcharges & traffic fines (even during work)
  '延滞税', '延滞金', '加算税', '加算金', '過怠税', '過少申告加算税', '無申告加算税', '重加算税',
  '罰金', '科料', '過料', '交通反則金', '反則金', '駐車違反', 'スピード違反',
  'income tax', 'resident tax', 'traffic fine', 'penalty tax',
  'imposto de renda', 'multa de transito', 'multa de trânsito',
];

export const SOCIAL_INSURANCE_KEYWORDS = [
  '国民健康保険', '国保', '国民年金', '厚生年金', '介護保険料', '介護保険',
  '社会保険料', '小規模企業共済', 'ideco', 'イデコ',
  'kokumin kenko hoken', 'kokumin nenkin', 'shakai hoken',
];

export const NON_DEDUCTIBLE_PRIVATE_KEYWORDS = [
  // Clearly personal attire, grooming, cosmetics, watches, healthcare
  // (IC card charges are checked exclusively via isIcCharge top-up logic, never bare card names!)
  'スーツ', 'ネクタイ', '美容院', '美容室', 'ヘアサロン', '理容', '理髪', '散髪',
  '化粧品', 'コスメ', 'スキンケア', 'エステ', '腕時計', '高級時計', '宝飾', 'ジュエリー',
  '医療費', '病院', 'クリニック', '歯科', '調剤', '薬局', '処方箋',
];

/**
 * Deterministic rule-based pre-check / guardrail for receipt items.
 * Never overrides user review blindly — returns structured flags so OCR & UI stay accurate.
 *
 * @param {object} item - { descricao, description, estabelecimento, vendor_name, texto_ocr, documentType, categoryCode, categoria_code }
 * @returns {{ matched: boolean, deductibleStatus: string|null, rule: string|null, personalDeductionHint: string|null, riskFlag: string|null, reason: string|null }}
 */
export function classifyReceiptRuleBased(item = {}) {
  const haystack = [
    item.descricao,
    item.description,
    item.estabelecimento,
    item.vendor_name,
    item.texto_ocr,
    Array.isArray(item.line_items_summary) ? item.line_items_summary.join(' ') : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const docType = String(item.documentType || item.document_type || '').toLowerCase();

  // IC card charge document type or explicit top-up/charge keyword (never bare rides/commutes or "service charge")
  const hasTopUpWord = haystack.includes('チャージ') || haystack.includes('top-up') || haystack.includes('topup') || haystack.includes('入金');
  const hasIcBrand = ['suica', 'pasmo', 'icoca', 'toica', 'manaca', 'kitaca', 'sugoca', 'nimoca', 'はやかけん'].some(k => haystack.includes(k));
  const hasIcWord = /\bic\b/i.test(haystack) || haystack.includes('icカード') || haystack.includes('icチャージ');
  const isIcCharge =
    docType === 'ic_charge_receipt' ||
    haystack.includes('icチャージ') ||
    haystack.includes('icカードチャージ') ||
    /\bic\s*charge\b/i.test(haystack) ||
    (hasTopUpWord && (hasIcBrand || hasIcWord)) ||
    (/\bcharge\b/i.test(haystack) && (hasIcBrand || /\bic\b/i.test(haystack)));

  if (isIcCharge) {
    return {
      matched: true,
      deductibleStatus: 'non_deductible',
      rule: 'ic_card_charge',
      personalDeductionHint: null,
      riskFlag: 'IC_CHARGE_NOT_EXPENSE',
      reason: 'IC card top-up (チャージ) is not deductible at charge time; expense only actual rides used.',
    };
  }

  // Personal social insurance / pension -> redirect to 社会保険料控除
  for (const kw of SOCIAL_INSURANCE_KEYWORDS) {
    if (haystack.includes(kw.toLowerCase())) {
      const isIdecoOrKyosai = kw.includes('小規模') || kw.toLowerCase().includes('ideco') || kw.includes('イデコ');
      return {
        matched: true,
        deductibleStatus: 'non_deductible',
        rule: isIdecoOrKyosai ? 'small_enterprise_mutual_aid' : 'social_insurance_personal',
        personalDeductionHint: isIdecoOrKyosai ? '小規模企業共済等掛金控除' : '社会保険料控除',
        riskFlag: 'PERSONAL_DEDUCTION_NOT_EXPENSE',
        reason: `Not a business expense (租税公課 NG). Claim under ${isIdecoOrKyosai ? '小規模企業共済等掛金控除' : '社会保険料控除'}.`,
      };
    }
  }

  // Non-deductible taxes & fines (check penalties even if doc contains a whitelisted word)
  const penaltyKeywords = [
    '延滞税', '延滞金', '加算税', '加算金', '過怠税', '過少申告加算税', '無申告加算税', '重加算税',
    '罰金', '科料', '過料', '交通反則金', '反則金', '駐車違反', 'スピード違反',
    'traffic fine', 'penalty tax', 'multa de transito', 'multa de trânsito',
  ];
  for (const kw of penaltyKeywords) {
    if (haystack.includes(kw.toLowerCase())) {
      return {
        matched: true,
        deductibleStatus: 'non_deductible',
        rule: 'penalty_or_fine',
        personalDeductionHint: null,
        riskFlag: 'NON_DEDUCTIBLE_PENALTY',
        reason: `Penalties, surcharges, and traffic fines (${kw}) are strictly non-deductible under 所得税法 Art. 45.`,
      };
    }
  }

  for (const kw of NON_DEDUCTIBLE_TAX_KEYWORDS) {
    if (haystack.includes(kw.toLowerCase())) {
      return {
        matched: true,
        deductibleStatus: 'non_deductible',
        rule: 'non_deductible_tax',
        personalDeductionHint: null,
        riskFlag: 'NON_DEDUCTIBLE_TAX',
        reason: `Tax (${kw}) is non-deductible under 所得税法 Art. 45 (租税公課 NG).`,
      };
    }
  }

  // Whitelisted deductible business taxes
  for (const kw of DEDUCTIBLE_TAX_WHITELIST) {
    if (haystack.includes(kw.toLowerCase())) {
      return {
        matched: true,
        deductibleStatus: kw === '固定資産税' || kw === '自動車税' || kw === '軽自動車税' ? 'partial_apportionment_required' : 'deductible',
        rule: 'deductible_business_tax',
        personalDeductionHint: null,
        riskFlag: null,
        reason: `Deductible business tax/dues (${kw}); apply 家事按分 if shared with personal use.`,
      };
    }
  }

  // Clearly private items (medical hints 医療費控除)
  const medicalKeywords = ['医療費', '病院', 'クリニック', '歯科', '調剤', '薬局', '処方箋'];
  for (const kw of medicalKeywords) {
    if (haystack.includes(kw)) {
      return {
        matched: true,
        deductibleStatus: 'non_deductible',
        rule: 'personal_medical',
        personalDeductionHint: '医療費控除',
        riskFlag: 'PERSONAL_DEDUCTION_NOT_EXPENSE',
        reason: `Personal medical expense (${kw}) is not a business expense; claim under 医療費控除 if eligible.`,
      };
    }
  }

  const haystackNoSuitcase = haystack.replace(/スーツケース/g, '');
  for (const kw of NON_DEDUCTIBLE_PRIVATE_KEYWORDS) {
    if (kw === 'チャージ' || kw === 'ic charge') continue;
    const target = kw === 'スーツ' ? haystackNoSuitcase : haystack;
    if (target.includes(kw.toLowerCase())) {
      return {
        matched: true,
        deductibleStatus: 'non_deductible',
        rule: 'personal_expense',
        personalDeductionHint: null,
        riskFlag: 'PRIVATE_EXPENSE_WARNING',
        reason: `Item (${kw}) is generally treated as a personal expense (家事費) unless strictly required for business.`,
      };
    }
  }

  // Fallback category hint (apportionment common accounts)
  const code = String(item.categoria_code || item.categoryCode || '').padStart(2, '0');
  const acct = NTA_EXPENSE_ACCOUNT_MAP[code];
  if (acct && acct.apportionmentCommon) {
    return {
      matched: false,
      deductibleStatus: 'partial_apportionment_required',
      rule: 'apportionment_common_account',
      personalDeductionHint: null,
      riskFlag: null,
      reason: `${acct.jp} commonly mixes business and household use (家事按分).`,
    };
  }

  return {
    matched: false,
    deductibleStatus: null,
    rule: null,
    personalDeductionHint: null,
    riskFlag: null,
    reason: null,
  };
}

// ─── 3. Invoice System & Transitional Credit Rules (FY2026 Reform) ───

export const TRANSITIONAL_CREDIT_STEPS = [
  { from: '2023-10-01', until: '2026-09-30', rate: 0.80, label: '80%' },
  { from: '2026-10-01', until: '2028-09-30', rate: 0.70, label: '70%' },
  { from: '2028-10-01', until: '2030-09-30', rate: 0.50, label: '50%' },
  { from: '2030-10-01', until: '2031-09-30', rate: 0.30, label: '30%' },
  { from: '2031-10-01', until: null, rate: 0.00, label: '0%' },
];

/**
 * Transitional input tax credit rate for non-registered vendor purchases by transaction date.
 * Returns 1.0 for dates before the Invoice System took effect (2023-10-01).
 */
export function getTransitionalCreditRate(transactionDate) {
  const date = normalizeDateStr(transactionDate);
  if (!date) return 0.70; // Current FY2026 post-Oct rate as conservative default
  if (date < '2023-10-01') return 1.0; // Pre-Invoice System
  for (const step of TRANSITIONAL_CREDIT_STEPS) {
    if (step.until === null || date <= step.until) return step.rate;
  }
  return 0.0;
}

/**
 * Reduced consumption tax rate for eligible food items by transaction date.
 * Temporary cut enacted for 2027-04-01..2029-03-31: 8% -> 1% (0.78% national + 0.22% local).
 */
export function getFoodReducedTaxRate(transactionDate) {
  const date = normalizeDateStr(transactionDate);
  if (date && date >= '2027-04-01' && date <= '2029-03-31') {
    return {
      total: 0.01,
      national: 0.0078,
      local: 0.0022,
      isTemporaryCut: true,
      label: '1%',
    };
  }
  return {
    total: 0.08,
    national: 0.0624,
    local: 0.0176,
    isTemporaryCut: false,
    label: '8%',
  };
}

export const INVOICE_NON_REGISTERED_VENDOR_CAP_JPY = {
  pre_2026_10: 1_000_000_000, // 10億円 before 2026-10-01
  from_2026_10: 100_000_000,  // 1億円 on/after 2026-10-01
};

export function getNonRegisteredVendorCap(periodStartDate) {
  const d = normalizeDateStr(periodStartDate);
  if (!d) return INVOICE_NON_REGISTERED_VENDOR_CAP_JPY.from_2026_10;
  return d >= '2026-10-01'
    ? INVOICE_NON_REGISTERED_VENDOR_CAP_JPY.from_2026_10
    : INVOICE_NON_REGISTERED_VENDOR_CAP_JPY.pre_2026_10;
}

export const INVOICE_SMALL_AMOUNT_EXCEPTION = {
  maxTaxInclusiveJpy: 10_000,
  validUntil: '2029-09-30',
  basePeriodSalesCapJpy: 100_000_000,
  specifiedPeriodSalesCapJpy: 50_000_000,
};

export const BOOK_ONLY_EXCEPTION_THRESHOLDS = {
  public_transit_under_30k: 30_000,
  vending_under_30k: 30_000,
  metal_scrap_effective_from: '2026-09-01',
};

export const CONSUMPTION_TAX_REGIMES = {
  exempt: { id: 'exempt', labelJp: '免税事業者', taxRateFactor: 0, requiresPurchaseInvoices: false },
  '2wari': { id: '2wari', labelJp: '2割特例', taxRateFactor: 0.20, requiresPurchaseInvoices: false, validUntilYear: 2026 },
  '3wari': { id: '3wari', labelJp: '3割特例', taxRateFactor: 0.30, requiresPurchaseInvoices: false, validFromYear: 2027, validUntilYear: 2028, soleProprietorOnly: true },
  simplified: {
    id: 'simplified',
    labelJp: '簡易課税',
    requiresPurchaseInvoices: false,
    deemedPurchaseRates: {
      1: 0.90, // 第1種: 卸売業
      2: 0.80, // 第2種: 小売業
      3: 0.70, // 第3種: 製造業・建設業等
      4: 0.60, // 第4種: 飲食店業・その他
      5: 0.50, // 第5種: サービス業・運輸通信等
      6: 0.40, // 第6種: 不動産業
    },
  },
  standard: { id: 'standard', labelJp: '本則課税（一般課税）', requiresPurchaseInvoices: true },
};

export function isValidInvoiceNumber(value) {
  return /^T\d{13}$/.test(String(value || '').trim());
}

// ─── 4. Depreciation & Small Asset Rules (措法28条の2 / FY2026 Reform) ───

export function getSmallAssetRule(acquisitionDate, year = null) {
  const date = normalizeDateStr(acquisitionDate) || (year ? `${year}-06-01` : '2026-12-23');
  if (date < '2026-04-01') {
    return {
      active: true,
      thresholdJpy: 300_000,
      employeeLimit: 500,
      annualCapJpy: 3_000_000,
      regimeKey: 'sme_instant_under_300k_pre_apr2026',
      municipalTaxable: true,
      note: '少額減価償却資産の特例 (<¥300,000, ≤500 employees, annual cap ¥3,000,000). Subject to 償却資産税.',
    };
  }
  if (date <= '2029-03-31') {
    return {
      active: true,
      thresholdJpy: 400_000,
      employeeLimit: 400,
      annualCapJpy: 3_000_000,
      regimeKey: 'sme_instant_under_400k',
      municipalTaxable: true,
      note: '少額減価償却資産の特例 FY2026 (<¥400,000, ≤400 employees, annual cap ¥3,000,000, valid until 2029-03-31). Subject to 償却資産税.',
    };
  }
  return {
    active: false,
    thresholdJpy: 100_000,
    employeeLimit: 0,
    annualCapJpy: 0,
    regimeKey: 'expired',
    municipalTaxable: true,
    note: 'Special small-asset rule expired on 2029-03-31; apply <¥100k or 3-yr lump sum (<¥200k) rules.',
  };
}

// ─── 5. Blue Return Special Deduction (青色申告特別控除) ───

/**
 * Returns applicable 青色申告特別控除 amount.
 * - R8 (<=2026): 650k (e-Tax/electronic books), 550k (paper double-entry), 100k (simple)
 * - R9+ (>=2027): 750k (優良電子帳簿/特定電磁的記録 + e-Tax), 650k (e-Tax double-entry),
 *                 100k (simple/paper) OR 0 if priorPriorYearRevenue > 10,000,000
 */
export function getBlueReturnDeduction(year, tier = '65', priorPriorYearRevenue = 0) {
  const y = toFiniteNumber(year, 2026);
  const t = String(tier || '65').toLowerCase().trim();
  const prevRev = toFiniteNumber(priorPriorYearRevenue, 0);

  if (t === '0' || t === 'none' || t === 'white') return 0;

  if (y <= 2026) {
    if (['75', '750000', 'electronic_books', 'excellent_electronic_books', '65', '650000', 'e_tax'].includes(t)) {
      return 650_000;
    }
    if (['55', '550000', 'paper', 'paper_double'].includes(t)) {
      return 550_000;
    }
    return 100_000;
  }

  // FY2027 (令和9年分) onwards
  if (['75', '750000', 'electronic_books', 'excellent_electronic_books'].includes(t)) {
    return 750_000;
  }
  if (['65', '650000', 'e_tax'].includes(t)) {
    return 650_000;
  }
  // Paper double-entry no longer qualifies for 55万/65万; falls back to 10万 tier (excl. if >10M prior-prior revenue)
  return prevRev > 10_000_000 ? 0 : 100_000;
}

// ─── 6. Basic Deduction (基礎控除) — Income Tax & Resident Tax ───

export function getBasicDeductionIT(totalIncome, year = 2026) {
  const inc = Math.max(0, toFiniteNumber(totalIncome, 0));
  const y = toFiniteNumber(year, 2026);

  if (y <= 2025) {
    if (inc <= 1_320_000) return 950_000;
    if (inc <= 3_360_000) return 880_000;
    if (inc <= 4_890_000) return 680_000;
    if (inc <= 6_550_000) return 630_000;
    if (inc <= 23_500_000) return 580_000;
    if (inc <= 24_000_000) return 480_000;
    if (inc <= 24_500_000) return 320_000;
    if (inc <= 25_000_000) return 160_000;
    return 0;
  }

  if (y === 2026 || y === 2027) {
    // 令和8年度税制改正: R8 (2026) & R9 (2027)
    if (inc <= 4_890_000) return 1_040_000; // 本則 620k + 加算 420k
    if (inc <= 6_550_000) return 670_000;   // 本則 620k + 加算 50k
    if (inc <= 23_500_000) return 620_000;  // 本則 620k
    if (inc <= 24_000_000) return 480_000;
    if (inc <= 24_500_000) return 320_000;
    if (inc <= 25_000_000) return 160_000;
    return 0;
  }

  // R10+ (2028+)
  if (inc <= 1_320_000) return 990_000; // 本則 620k + 加算 370k
  if (inc <= 23_500_000) return 620_000;
  if (inc <= 24_000_000) return 480_000;
  if (inc <= 24_500_000) return 320_000;
  if (inc <= 25_000_000) return 160_000;
  return 0;
}

export function getBasicDeductionRT(totalIncome) {
  const inc = Math.max(0, toFiniteNumber(totalIncome, 0));
  if (inc <= 24_000_000) return 430_000;
  if (inc <= 24_500_000) return 290_000;
  if (inc <= 25_000_000) return 150_000;
  return 0;
}

// ─── 7. Income Tax Brackets, Surtax & Withholding ───

export const INCOME_TAX_BRACKETS = [
  { max: 1_949_000, rate: 0.05, deduction: 0 },
  { max: 3_299_000, rate: 0.10, deduction: 97_500 },
  { max: 6_949_000, rate: 0.20, deduction: 427_500 },
  { max: 8_999_000, rate: 0.23, deduction: 636_000 },
  { max: 17_999_000, rate: 0.33, deduction: 1_536_000 },
  { max: 39_999_000, rate: 0.40, deduction: 2_796_000 },
  { max: Infinity, rate: 0.45, deduction: 4_796_000 },
];

export function calcBaseIncomeTax(taxableIncomeRaw) {
  const taxableIncome = Math.floor(Math.max(0, toFiniteNumber(taxableIncomeRaw, 0)) / 1000) * 1000;
  if (taxableIncome <= 0) {
    return { taxableIncome: 0, rate: 0, quickDeduction: 0, baseTax: 0 };
  }
  const bracket = INCOME_TAX_BRACKETS.find(b => taxableIncome <= b.max) || INCOME_TAX_BRACKETS[INCOME_TAX_BRACKETS.length - 1];
  const baseTax = Math.max(0, Math.floor(taxableIncome * bracket.rate - bracket.deduction));
  return {
    taxableIncome,
    rate: bracket.rate,
    quickDeduction: bracket.deduction,
    baseTax,
  };
}

export function getSurtaxRates(year = 2026) {
  const y = toFiniteNumber(year, 2026);
  if (y <= 2026) {
    return { reconstruction: 0.021, defense: 0, total: 0.021 };
  }
  // FY2027 (令和9年分)+: 復興特別所得税 2.1%→1.1% + 防衛特別所得税 1.0% = net 2.1%
  return { reconstruction: 0.011, defense: 0.010, total: 0.021 };
}

/**
 * Withholding tax on professional fees (報酬・料金等, incl. 2.1% surtax).
 * <= 1,000,000: 10.21%; excess over 1,000,000: 20.42%.
 */
export function calcWithholdingTaxFee(amount) {
  const a = Math.max(0, toFiniteNumber(amount, 0));
  if (a <= 1_000_000) {
    return Math.floor(a * 0.1021);
  }
  return Math.floor((a - 1_000_000) * 0.2042 + 102_100);
}

// ─── 8. Local Tax Rules (住民税 / 個人事業税 / 償却資産税) ───

export const LOCAL_TAX_RULES = {
  residentTax: {
    incomeRate: 0.10,
    prefecturalRate: 0.04,
    municipalRate: 0.06,
    perCapitaPrefectural: 1_000,
    perCapitaMunicipal: 3_000,
    perCapitaTotal: 4_000,
    forestEnvTax: 1_000, // 森林環境税
    totalFlatFee: 5_000, // 均等割 4,000 + 森林環境税 1,000
    // Typical 1st-grade municipal baseline (級地により変動)
    exemptBaselineSingle: 450_000,
    exemptFormulaPerPerson: 350_000,
    exemptFormulaBaseAdd: 100_000,
    exemptRegionalAddWithDependents: 210_000,
    incomeLevyExemptAddWithDependents: 320_000,
    adjustmentDiffs: {
      basic: 50_000,
      spouseGeneral: 50_000,
      spouseElderly: 100_000,
      dependentGeneral: 50_000,
      dependentSpecific: 180_000,
      dependentElderly: 100_000,
      dependentElderlyCoresident: 130_000,
      disabilityGeneral: 10_000,
      disabilitySpecial: 100_000,
      disabilitySpecialCoresident: 220_000,
      singleParentMother: 50_000,
      singleParentFather: 10_000,
      widow: 10_000,
      workingStudent: 10_000,
    },
  },
  businessTax: {
    proprietorDeduction: 2_900_000, // Applied BEFORE 青色申告特別控除!
    rates: {
      type1: 0.05,         // 第1種 (37業種: 小売, 飲食, 請負, 不動産貸付等)
      type2: 0.04,         // 第2種 (3業種: 畜産, 水産, 薪炭)
      type3_standard: 0.05,// 第3種 (医師, 税理士, デザイン, コンサル等)
      type3_reduced: 0.03, // 第3種軽減 (あんま・はり・きゅう・柔道整復等)
      exempt: 0,           // 非課税業種
    },
  },
  depreciableAssetTax: {
    rate: 0.014,
    getExemptThreshold(year = 2026) {
      return toFiniteNumber(year, 2026) >= 2027 ? 1_800_000 : 1_500_000;
    },
  },
};

// ─── 9. Deduction Caps & Helper Formulas (所得控除) ───

export const DEDUCTION_CAPS = {
  lifeInsurance: {
    itNewPerCategory: 40_000,
    itNewGeneralChildUnder23: 60_000, // FY2026 & FY2027 special rule (子育て世帯)
    itNewCombinedMax: 120_000,
    itOldPerCategory: 50_000,
    itOldCombinedMax: 100_000,
    itTotalCombinedMax: 120_000,
    rtNewPerCategory: 28_000,
    rtOldPerCategory: 35_000,
    rtTotalCombinedMax: 70_000,
  },
  earthquakeInsurance: {
    itEarthquakeMax: 50_000,
    itOldLongTermMax: 15_000,
    itCombinedMax: 50_000,
    rtEarthquakeMax: 25_000,
    rtOldLongTermMax: 10_000,
    rtCombinedMax: 25_000,
  },
  medical: {
    thresholdCap: 100_000,
    thresholdIncomeRate: 0.05,
    maxDeduction: 2_000_000,
  },
  selfMedication: {
    threshold: 12_000,
    maxDeduction: 88_000,
  },
  donation: {
    incomeCapRate: 0.40,
    selfBurden: 2_000,
  },
  dependentIncomeLimit(year = 2026) {
    return toFiniteNumber(year, 2026) >= 2026 ? 620_000 : 580_000;
  },
  spouse: {
    taxpayerMaxIncome: 10_000_000,
    generalByTier: [380_000, 260_000, 130_000], // <=9M, <=9.5M, <=10M
    elderlyByTier: [480_000, 320_000, 160_000],
    rtGeneralByTier: [330_000, 220_000, 110_000],
    rtElderlyByTier: [380_000, 260_000, 130_000],
    specialMaxIncome: 1_330_000,
  },
  dependent: {
    itGeneral: 380_000,
    itSpecific: 630_000, // ages 19-22
    itElderly: 480_000,
    itElderlyCoresident: 580_000,
    rtGeneral: 330_000,
    rtSpecific: 450_000,
    rtElderly: 380_000,
    rtElderlyCoresident: 450_000,
  },
  specificRelativeSpecial: {
    // 特定親族特別控除 (ages 19-22)
    maxIncome: 1_230_000,
    itMax: 630_000,
    rtMax: 450_000,
    itBrackets: [
      { max: 850_000, amount: 630_000 },
      { max: 900_000, amount: 610_000 },
      { max: 950_000, amount: 510_000 },
      { max: 1_000_000, amount: 410_000 },
      { max: 1_050_000, amount: 310_000 },
      { max: 1_100_000, amount: 210_000 },
      { max: 1_150_000, amount: 110_000 },
      { max: 1_200_000, amount: 60_000 },
      { max: 1_230_000, amount: 30_000 },
    ],
    rtBrackets: [
      { max: 850_000, amount: 450_000 },
      { max: 900_000, amount: 450_000 },
      { max: 950_000, amount: 450_000 },
      { max: 1_000_000, amount: 410_000 },
      { max: 1_050_000, amount: 310_000 },
      { max: 1_100_000, amount: 210_000 },
      { max: 1_150_000, amount: 110_000 },
      { max: 1_200_000, amount: 60_000 },
      { max: 1_230_000, amount: 30_000 },
    ],
  },
  singleParent: {
    getIT(year = 2026) {
      return toFiniteNumber(year, 2026) >= 2027 ? 380_000 : 350_000;
    },
    getRT(year = 2026) {
      // FY2027 (令和9年分) income is assessed in FY2028 (令和10年度) Resident Tax
      return toFiniteNumber(year, 2026) >= 2027 ? 330_000 : 300_000;
    },
  },
  widow: { it: 270_000, rt: 260_000 },
  disability: {
    itGeneral: 270_000,
    itSpecial: 400_000,
    itSpecialCoresident: 750_000,
    rtGeneral: 260_000,
    rtSpecial: 300_000,
    rtSpecialCoresident: 530_000,
  },
  workingStudent: {
    it: 270_000,
    rt: 260_000,
    incomeLimit(year = 2026) {
      return toFiniteNumber(year, 2026) >= 2026 ? 890_000 : 850_000;
    },
  },
  whiteReturnFamilyEmployee: {
    spouseMax: 860_000,
    otherMax: 500_000,
  },
  badDebtReserveRate: {
    general: 0.055,
    finance: 0.033,
  },
  lossCarryforwardYears: 3,
};

// ─── 10. Specific Deduction Calculators ───

export function calcLifeInsuranceDeductionIT(paid, isNew = true, childUnder23General = false) {
  const p = Math.max(0, toFiniteNumber(paid, 0));
  if (p <= 0) return 0;
  if (isNew) {
    if (childUnder23General) {
      if (p <= 30_000) return p;
      if (p <= 60_000) return Math.floor(p / 2) + 15_000;
      if (p <= 120_000) return Math.floor(p / 4) + 30_000;
      return 60_000;
    }
    if (p <= 20_000) return p;
    if (p <= 40_000) return Math.floor(p / 2) + 10_000;
    if (p <= 80_000) return Math.floor(p / 4) + 20_000;
    return 40_000;
  }
  // Old contract (<=2011-12-31)
  if (p <= 25_000) return p;
  if (p <= 50_000) return Math.floor(p / 2) + 12_500;
  if (p <= 100_000) return Math.floor(p / 4) + 25_000;
  return 50_000;
}

export function calcLifeInsuranceDeductionRT(paid, isNew = true) {
  const p = Math.max(0, toFiniteNumber(paid, 0));
  if (p <= 0) return 0;
  if (isNew) {
    if (p <= 12_000) return p;
    if (p <= 32_000) return Math.floor(p / 2) + 6_000;
    if (p <= 56_000) return Math.floor(p / 4) + 14_000;
    return 28_000;
  }
  if (p <= 15_000) return p;
  if (p <= 40_000) return Math.floor(p / 2) + 7_500;
  if (p <= 70_000) return Math.floor(p / 4) + 17_500;
  return 35_000;
}

export function calcSpecificRelativeSpecialDeduction(relativeIncome, year = 2026) {
  const inc = toFiniteNumber(relativeIncome, 0);
  const minBound = DEDUCTION_CAPS.dependentIncomeLimit(year);
  if (inc <= minBound || inc > DEDUCTION_CAPS.specificRelativeSpecial.maxIncome) {
    return { it: 0, rt: 0 };
  }
  const itRow = DEDUCTION_CAPS.specificRelativeSpecial.itBrackets.find(b => inc <= b.max);
  const rtRow = DEDUCTION_CAPS.specificRelativeSpecial.rtBrackets.find(b => inc <= b.max);
  return {
    it: itRow ? itRow.amount : 0,
    rt: rtRow ? rtRow.amount : 0,
  };
}

// ─── 11. Document Retention Years (電子帳簿保存法) ───

export function getRetentionYears(profile = {}) {
  const entityType = String(profile.entity_type || 'sole_proprietor').toLowerCase();
  const hasCarryforwardLoss = Boolean(profile.has_carryforward_loss || toFiniteNumber(profile.carryforward_loss, 0) > 0);
  const regime = String(profile.regime_declaracao || profile.tax_filing_type || '');
  const isBlue = /青色|azul|blue/i.test(regime);
  const ctMethod = String(profile.consumption_tax_method || 'exempt').toLowerCase();
  const isStandardCT = ctMethod === 'standard';
  const baseIncome = toFiniteNumber(profile.prior_prior_year_income ?? profile.base_income, Infinity);

  if (entityType === 'corporation') {
    return hasCarryforwardLoss ? 10 : 7;
  }
  if (isStandardCT) {
    return 7; // Any standard consumption tax filer must retain qualified invoices for 7 years
  }
  if (isBlue) {
    return baseIncome <= 3_000_000 ? 5 : 7;
  }
  return 5; // White return receipts (note: statutory books = 7 yrs)
}

// ─── 12. Strict Effective Deduction Amount Helper ───

/**
 * Computes deductible amount without ever treating `0` as falsy.
 * @param {number|string} amount - Gross expense amount (JPY)
 * @param {string} deductibleStatus - 'deductible' | 'partial_apportionment_required' | 'non_deductible' | 'needs_review'
 * @param {number|string|null} apportionmentRatio - Business use ratio 0..1 (or 0..100? strictly 0..1; values >1 clamped or divided if explicitly percentage)
 */
export function calcEffectiveDeductionAmount(amount, deductibleStatus = 'deductible', apportionmentRatio = 1) {
  const gross = Math.max(0, toFiniteNumber(amount, 0));
  if (gross === 0) return 0;

  const status = String(deductibleStatus || 'deductible').toLowerCase().trim();
  if (status === 'non_deductible') return 0;

  if (status === 'partial_apportionment_required') {
    if (apportionmentRatio === null || apportionmentRatio === undefined || apportionmentRatio === '') {
      return Math.round(gross * 0.5); // Conservative default if unconfigured; UI must prompt user
    }
    const raw = Number(apportionmentRatio);
    if (!Number.isFinite(raw)) return Math.round(gross * 0.5);
    const ratio = raw > 1 && raw <= 100 ? raw / 100 : raw;
    const clamped = Math.min(Math.max(ratio, 0), 1);
    return Math.round(gross * clamped);
  }

  // 'deductible' or 'needs_review'
  if (apportionmentRatio !== null && apportionmentRatio !== undefined && apportionmentRatio !== '') {
    const raw = Number(apportionmentRatio);
    if (Number.isFinite(raw)) {
      const ratio = raw > 1 && raw <= 100 ? raw / 100 : raw;
      const clamped = Math.min(Math.max(ratio, 0), 1);
      return Math.round(gross * clamped);
    }
  }
  return Math.round(gross);
}
