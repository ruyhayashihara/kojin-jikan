/**
 * Japanese Income Tax, Resident Tax & Business Tax Engine
 * Pure ESM module — zero DOM or network dependencies.
 *
 * Covers:
 *  - 青色申告決算書 (Blue Return P&L) & 収支内訳書 (White Return P&L)
 *  - Full reconciliation of desconto_mensal vs synced despesa rows (ZERO double-counting)
 *  - Strict numeric handling of valor_dedutivel = 0 (never treats 0 as falsy)
 *  - All 所得控除 computed separately for Income Tax (所得税) & Resident Tax (住民税)
 *  - 所得税 + 復興特別所得税 / 防衛特別所得税 + 申告納税額 (payable or refund)
 *  - 個人住民税 (10% = 4%+6%, 調整控除, 均等割 ¥4,000 + 森林環境税 ¥1,000, 非課税 check)
 *  - 個人事業税 (adds back 青色申告特別控除 BEFORE ¥2,900,000 deduction!)
 */

import {
  DEDUCTION_CAPS,
  LOCAL_TAX_RULES,
  NTA_EXPENSE_ACCOUNTS,
  calcBaseIncomeTax,
  calcEffectiveDeductionAmount,
  calcLifeInsuranceDeductionIT,
  calcLifeInsuranceDeductionRT,
  calcSpecificRelativeSpecialDeduction,
  getBasicDeductionIT,
  getBasicDeductionRT,
  getBlueReturnDeduction,
  getSurtaxRates,
  toFiniteNumber,
} from './rules-jp.js';
import { summarizeFixedAssets } from './depreciation.js';

function isBlueReturnProfile(profile = {}, year = 2026) {
  const porAno = profile.regime_por_ano && typeof profile.regime_por_ano === 'object'
    ? profile.regime_por_ano
    : {};
  const regime = String(porAno[String(year)] || profile.regime_declaracao || '');
  return /青色|azul|blue/i.test(regime);
}

/**
 * Resolves deductible amount for a single despesa row.
 * STRICT: never uses `||`, so `valor_dedutivel = 0` always stays `0`.
 */
export function resolveExpenseDeductible(d = {}) {
  const status = String(d.deductible_status || '').toLowerCase().trim();
  const hasExplicitDeductible =
    d.valor_dedutivel !== null &&
    d.valor_dedutivel !== undefined &&
    d.valor_dedutivel !== '';

  if (status === 'non_deductible') {
    return 0;
  }

  if (hasExplicitDeductible) {
    const n = Number(d.valor_dedutivel);
    if (Number.isFinite(n)) return Math.max(0, Math.round(n));
  }

  return calcEffectiveDeductionAmount(
    d.valor,
    status || 'deductible',
    d.apportionment_ratio
  );
}

function isDespesaSyncedFromDesconto(d = {}) {
  if (d.desconto_mensal_id !== null && d.desconto_mensal_id !== undefined && String(d.desconto_mensal_id).trim() !== '') {
    return true;
  }
  const src = String(d.source || d.origem || '').toLowerCase().trim();
  return src === 'desconto_mensal' || src === 'salary_deduction';
}

function computeGrossRevenue({ resumos = [], registros = [], profile = {}, miscIncome = 0, householdConsumption = 0 }) {
  let baseRevenue = 0;
  let totalHours = 0;
  let totalDescontosResumo = 0;
  let source = 'none';

  if (Array.isArray(resumos) && resumos.length > 0) {
    source = 'resumo_mensal';
    for (const r of resumos) {
      const hours = Math.max(0, toFiniteNumber(r.total_horas, 0));
      const rate = Math.max(0, toFiniteNumber(r.valor_hora, 0));
      const extraPay = Math.max(0, toFiniteNumber(r.total_adicional_extra, 0));
      const nightPay = Math.max(0, toFiniteNumber(r.total_adicional_noturno, 0));
      baseRevenue += hours * rate + extraPay + nightPay;
      totalHours += hours;
      totalDescontosResumo += Math.max(0, toFiniteNumber(r.total_descontos, 0));
    }
  } else if (Array.isArray(registros) && registros.length > 0) {
    source = 'registro_diario';
    const defaultRate = Math.max(0, toFiniteNumber(profile.valor_hora_padrao, 0));
    for (const reg of registros) {
      const hours = Math.max(0, toFiniteNumber(reg.total_horas, 0));
      const dailyVal = toFiniteNumber(reg.valor_diario, 0);
      if (reg.tipo_calculo === 'fixo' && dailyVal > 0) {
        baseRevenue += dailyVal;
      } else {
        baseRevenue += hours * defaultRate;
      }
      totalHours += hours;
    }
  }

  const grossSales = Math.round(baseRevenue);
  const misc = Math.max(0, Math.round(toFiniteNumber(miscIncome, 0)));
  const selfConsumed = Math.max(0, Math.round(toFiniteNumber(householdConsumption, 0)));
  return {
    source,
    totalHours: Math.round(totalHours * 10) / 10,
    grossSales,
    miscIncome: misc,
    householdConsumption: selfConsumed,
    totalRevenue: grossSales + misc + selfConsumed,
    totalDescontosResumo: Math.round(totalDescontosResumo),
  };
}

/**
 * Computes Income Tax & Resident Tax deductions (所得控除).
 */
function computeDeductions({ deductions = {}, totalIncomeBeforeDeductions = 0, year = 2026 }) {
  const d = deductions && typeof deductions === 'object' ? deductions : {};
  const y = toFiniteNumber(year, 2026);
  const income = Math.max(0, toFiniteNumber(totalIncomeBeforeDeductions, 0));
  const depLimit = DEDUCTION_CAPS.dependentIncomeLimit(y);

  // 1. 基礎控除
  const basicIT = getBasicDeductionIT(income, y);
  const basicRT = getBasicDeductionRT(income);

  // 2. 社会保険料控除 (国保・国民年金・介護保険料等)
  const socialInsurance = Math.max(0, Math.round(toFiniteNumber(d.social_insurance ?? d.socialInsurance, 0)));

  // 3. 小規模企業共済等掛金控除 (小規模企業共済 / iDeCo)
  const smallEnterpriseMutualAid = Math.max(0, Math.round(toFiniteNumber(d.small_enterprise_mutual_aid ?? d.ideco ?? d.mutualAid, 0)));

  // 4. 生命保険料控除 (FY2026/2027 child-rearing <23 general cap 60k for IT)
  const hasChildUnder23 = Boolean(d.has_child_under_23 ?? d.hasChildUnder23 ?? (toFiniteNumber(d.dependents_under_23, 0) > 0));
  const applyChildCap = (y === 2026 || y === 2027) && hasChildUnder23;
  const lifeGenNew = toFiniteNumber(d.life_insurance_new_general ?? d.lifeInsuranceNewGeneral, 0);
  const lifeMedNew = toFiniteNumber(d.life_insurance_new_medical ?? d.lifeInsuranceNewMedical, 0);
  const lifePenNew = toFiniteNumber(d.life_insurance_new_pension ?? d.lifeInsuranceNewPension, 0);
  const lifeGenOld = toFiniteNumber(d.life_insurance_old_general ?? d.lifeInsuranceOldGeneral, 0);
  const lifePenOld = toFiniteNumber(d.life_insurance_old_pension ?? d.lifeInsuranceOldPension, 0);

  // Combined each category: max(old, new, min(cap, old+new))
  const lifeGenMax = applyChildCap ? DEDUCTION_CAPS.lifeInsurance.itNewGeneralChildUnder23 : DEDUCTION_CAPS.lifeInsurance.itNewPerCategory;
  const lifeGenIT = Math.max(
    calcLifeInsuranceDeductionIT(lifeGenOld, false),
    calcLifeInsuranceDeductionIT(lifeGenNew, true, applyChildCap),
    Math.min(lifeGenMax, calcLifeInsuranceDeductionIT(lifeGenOld, false) + calcLifeInsuranceDeductionIT(lifeGenNew, true, applyChildCap))
  );
  const lifeMedIT = calcLifeInsuranceDeductionIT(lifeMedNew, true, false);
  const lifePenIT = Math.max(
    calcLifeInsuranceDeductionIT(lifePenOld, false),
    calcLifeInsuranceDeductionIT(lifePenNew, true, false),
    Math.min(DEDUCTION_CAPS.lifeInsurance.itNewPerCategory, calcLifeInsuranceDeductionIT(lifePenOld, false) + calcLifeInsuranceDeductionIT(lifePenNew, true, false))
  );
  const lifeInsuranceIT = Math.min(DEDUCTION_CAPS.lifeInsurance.itTotalCombinedMax, lifeGenIT + lifeMedIT + lifePenIT);

  const lifeGenOldRT = calcLifeInsuranceDeductionRT(lifeGenOld, false);
  const lifeGenNewRT = calcLifeInsuranceDeductionRT(lifeGenNew, true);
  const lifeGenRT = Math.max(
    lifeGenOldRT,
    lifeGenNewRT,
    Math.min(DEDUCTION_CAPS.lifeInsurance.rtNewPerCategory, lifeGenOldRT + lifeGenNewRT)
  );
  const lifeMedRT = calcLifeInsuranceDeductionRT(lifeMedNew, true);
  const lifePenOldRT = calcLifeInsuranceDeductionRT(lifePenOld, false);
  const lifePenNewRT = calcLifeInsuranceDeductionRT(lifePenNew, true);
  const lifePenRT = Math.max(
    lifePenOldRT,
    lifePenNewRT,
    Math.min(DEDUCTION_CAPS.lifeInsurance.rtNewPerCategory, lifePenOldRT + lifePenNewRT)
  );
  const lifeInsuranceRT = Math.min(DEDUCTION_CAPS.lifeInsurance.rtTotalCombinedMax, lifeGenRT + lifeMedRT + lifePenRT);

  // 5. 地震保険料控除
  const eqPaid = Math.max(0, toFiniteNumber(d.earthquake_insurance ?? d.earthquakeInsurance, 0));
  const oldLtPaid = Math.max(0, toFiniteNumber(d.old_long_term_casualty ?? d.oldLongTermCasualty, 0));
  const oldLtIT = oldLtPaid <= 10_000 ? oldLtPaid : oldLtPaid <= 20_000 ? Math.floor(oldLtPaid / 2) + 5_000 : 15_000;
  const oldLtRT = oldLtPaid <= 5_000 ? oldLtPaid : oldLtPaid <= 15_000 ? Math.floor(oldLtPaid / 2) + 2_500 : 10_000;
  const earthquakeIT = Math.min(DEDUCTION_CAPS.earthquakeInsurance.itCombinedMax, Math.min(eqPaid, 50_000) + oldLtIT);
  const earthquakeRT = Math.min(DEDUCTION_CAPS.earthquakeInsurance.rtCombinedMax, Math.min(Math.floor(eqPaid / 2), 25_000) + oldLtRT);

  // 6. 医療費控除 OR セルフメディケーション税制 (mutually exclusive)
  const useSelfMed = Boolean(d.use_self_medication ?? d.useSelfMedication);
  let medicalIT = 0;
  let medicalMode = 'standard';
  if (useSelfMed) {
    medicalMode = 'self_medication';
    const otc = Math.max(0, toFiniteNumber(d.self_medication_expenses ?? d.selfMedicationExpenses, 0));
    medicalIT = Math.min(DEDUCTION_CAPS.selfMedication.maxDeduction, Math.max(0, otc - DEDUCTION_CAPS.selfMedication.threshold));
  } else {
    const medPaid = Math.max(0, toFiniteNumber(d.medical_expenses ?? d.medicalExpenses, 0));
    const medReimb = Math.max(0, toFiniteNumber(d.medical_reimbursed ?? d.medicalReimbursed, 0));
    const netMed = Math.max(0, medPaid - medReimb);
    const threshold = Math.min(DEDUCTION_CAPS.medical.thresholdCap, Math.floor(income * DEDUCTION_CAPS.medical.thresholdIncomeRate));
    medicalIT = Math.min(DEDUCTION_CAPS.medical.maxDeduction, Math.max(0, netMed - threshold));
  }

  // 7. 寄附金控除 (incl. ふるさと納税 — RT handles via 税額控除, not 所得控除)
  const furusatoPaid = Math.max(0, toFiniteNumber(d.furusato_nozei ?? d.furusatoNozei, 0));
  const otherDonations = Math.max(0, toFiniteNumber(d.donations_other ?? d.donationsOther, 0));
  const totalDonations = furusatoPaid + otherDonations;
  const donationEligible = Math.min(totalDonations, Math.floor(income * DEDUCTION_CAPS.donation.incomeCapRate));
  const donationIT = Math.max(0, donationEligible - DEDUCTION_CAPS.donation.selfBurden);

  // 8. 雑損控除
  const casualtyNetLoss = Math.max(0, toFiniteNumber(d.casualty_net_loss ?? d.casualtyNetLoss, 0));
  const disasterExp = Math.max(0, toFiniteNumber(d.disaster_related_expenses ?? d.disasterRelatedExpenses, 0));
  const casualtyIT = Math.max(
    0,
    casualtyNetLoss > 0 ? casualtyNetLoss - Math.floor(income * 0.10) : 0,
    disasterExp > 0 ? disasterExp - 50_000 : 0
  );

  // 9. 配偶者控除 / 配偶者特別控除 (taxpayer <= 10M; excluded if claimed as 専従者)
  let spouseIT = 0;
  let spouseRT = 0;
  let spouseAdjDiff = 0;
  let spouseCountsAsExemptDependent = false;
  const spouseIsFamilyEmp = Boolean(d.spouse_is_family_employee ?? d.spouseIsFamilyEmployee);
  const hasSpouse = Boolean(d.has_spouse ?? d.hasSpouse) && !spouseIsFamilyEmp;
  if (hasSpouse && income <= DEDUCTION_CAPS.spouse.taxpayerMaxIncome) {
    const tierIdx = income <= 9_000_000 ? 0 : income <= 9_500_000 ? 1 : 2;
    const spouseIncome = Math.max(0, toFiniteNumber(d.spouse_income ?? d.spouseIncome, 0));
    const spouseElderly = Boolean(d.spouse_elderly ?? d.spouseElderly);
    if (spouseIncome <= depLimit) {
      spouseCountsAsExemptDependent = true; // 同一生計配偶者 counts toward RT 非課税 headcount
      spouseIT = spouseElderly ? DEDUCTION_CAPS.spouse.elderlyByTier[tierIdx] : DEDUCTION_CAPS.spouse.generalByTier[tierIdx];
      spouseRT = spouseElderly ? DEDUCTION_CAPS.spouse.rtElderlyByTier[tierIdx] : DEDUCTION_CAPS.spouse.rtGeneralByTier[tierIdx];
      spouseAdjDiff = spouseElderly
        ? [100_000, 60_000, 30_000][tierIdx]
        : [50_000, 40_000, 20_000][tierIdx];
    } else if (spouseIncome <= DEDUCTION_CAPS.spouse.specialMaxIncome) {
      // Exact statutory NTA / 総務省 lookup tables for 配偶者特別控除 across tiers [<=9M, <=9.5M, <=10M]
      const SPECIAL_SPOUSE_IT_TABLE = [
        { max: 950_000,   tiers: [380_000, 260_000, 130_000] },
        { max: 1_000_000, tiers: [360_000, 240_000, 120_000] },
        { max: 1_050_000, tiers: [310_000, 210_000, 110_000] },
        { max: 1_100_000, tiers: [260_000, 180_000, 90_000] },
        { max: 1_150_000, tiers: [210_000, 140_000, 70_000] },
        { max: 1_200_000, tiers: [160_000, 110_000, 60_000] },
        { max: 1_250_000, tiers: [110_000, 80_000, 40_000] },
        { max: 1_300_000, tiers: [60_000, 40_000, 20_000] },
        { max: 1_330_000, tiers: [30_000, 20_000, 10_000] },
      ];
      const SPECIAL_SPOUSE_RT_TABLE = [
        { max: 950_000,   tiers: [330_000, 220_000, 110_000] },
        { max: 1_000_000, tiers: [330_000, 220_000, 110_000] },
        { max: 1_050_000, tiers: [310_000, 210_000, 110_000] },
        { max: 1_100_000, tiers: [260_000, 180_000, 90_000] },
        { max: 1_150_000, tiers: [210_000, 140_000, 70_000] },
        { max: 1_200_000, tiers: [160_000, 110_000, 60_000] },
        { max: 1_250_000, tiers: [110_000, 80_000, 40_000] },
        { max: 1_300_000, tiers: [60_000, 40_000, 20_000] },
        { max: 1_330_000, tiers: [30_000, 20_000, 10_000] },
      ];
      const itRow = SPECIAL_SPOUSE_IT_TABLE.find(r => spouseIncome <= r.max);
      const rtRow = SPECIAL_SPOUSE_RT_TABLE.find(r => spouseIncome <= r.max);
      spouseIT = itRow ? itRow.tiers[tierIdx] : 0;
      spouseRT = rtRow ? rtRow.tiers[tierIdx] : 0;
      spouseAdjDiff = Math.max(0, spouseIT - spouseRT);
    }
  }

  // 10. 扶養控除 + 特定親族特別控除
  const depGen = Math.max(0, Math.floor(toFiniteNumber(d.dependents_general ?? d.dependentsGeneral, 0)));
  const depSpec = Math.max(0, Math.floor(toFiniteNumber(d.dependents_specific ?? d.dependentsSpecific, 0))); // ages 19-22
  const depEld = Math.max(0, Math.floor(toFiniteNumber(d.dependents_elderly ?? d.dependentsElderly, 0)));
  const depEldCo = Math.max(0, Math.floor(toFiniteNumber(d.dependents_elderly_coresident ?? d.dependentsElderlyCoresident, 0)));

  const dependentsIT =
    depGen * DEDUCTION_CAPS.dependent.itGeneral +
    depSpec * DEDUCTION_CAPS.dependent.itSpecific +
    depEld * DEDUCTION_CAPS.dependent.itElderly +
    depEldCo * DEDUCTION_CAPS.dependent.itElderlyCoresident;
  const dependentsRT =
    depGen * DEDUCTION_CAPS.dependent.rtGeneral +
    depSpec * DEDUCTION_CAPS.dependent.rtSpecific +
    depEld * DEDUCTION_CAPS.dependent.rtElderly +
    depEldCo * DEDUCTION_CAPS.dependent.rtElderlyCoresident;

  // Support either array of relative incomes or single numeric field
  const specRelList = Array.isArray(d.specific_relatives ?? d.specificRelatives)
    ? (d.specific_relatives ?? d.specificRelatives)
    : toFiniteNumber(d.specific_relative_income ?? d.specificRelativeIncome, 0) > 0
      ? [toFiniteNumber(d.specific_relative_income ?? d.specificRelativeIncome, 0)]
      : [];
  let specificRelativeIT = 0;
  let specificRelativeRT = 0;
  for (const rel of specRelList) {
    const relInc = typeof rel === 'object' && rel !== null ? toFiniteNumber(rel.income, 0) : toFiniteNumber(rel, 0);
    const res = calcSpecificRelativeSpecialDeduction(relInc, y);
    specificRelativeIT += res.it;
    specificRelativeRT += res.rt;
  }

  // 11. 障害者控除
  const disGen = Math.max(0, Math.floor(toFiniteNumber(d.disability_general ?? d.disabilityGeneral, 0)));
  const disSpec = Math.max(0, Math.floor(toFiniteNumber(d.disability_special ?? d.disabilitySpecial, 0)));
  const disSpecCo = Math.max(0, Math.floor(toFiniteNumber(d.disability_special_coresident ?? d.disabilitySpecialCoresident, 0)));
  const disabilityIT =
    disGen * DEDUCTION_CAPS.disability.itGeneral +
    disSpec * DEDUCTION_CAPS.disability.itSpecial +
    disSpecCo * DEDUCTION_CAPS.disability.itSpecialCoresident;
  const disabilityRT =
    disGen * DEDUCTION_CAPS.disability.rtGeneral +
    disSpec * DEDUCTION_CAPS.disability.rtSpecial +
    disSpecCo * DEDUCTION_CAPS.disability.rtSpecialCoresident;

  // 12. ひとり親 / 寡婦 / 勤労学生
  const isSingleParent = Boolean(d.is_single_parent ?? d.isSingleParent) && income <= 5_000_000;
  const singleParentIT = isSingleParent ? DEDUCTION_CAPS.singleParent.getIT(y) : 0;
  const singleParentRT = isSingleParent ? DEDUCTION_CAPS.singleParent.getRT(y) : 0;

  const isWidow = !isSingleParent && Boolean(d.is_widow ?? d.isWidow) && income <= 5_000_000;
  const widowIT = isWidow ? DEDUCTION_CAPS.widow.it : 0;
  const widowRT = isWidow ? DEDUCTION_CAPS.widow.rt : 0;

  const isWorkingStudent = Boolean(d.is_working_student ?? d.isWorkingStudent) &&
    income <= DEDUCTION_CAPS.workingStudent.incomeLimit(y);
  const workingStudentIT = isWorkingStudent ? DEDUCTION_CAPS.workingStudent.it : 0;
  const workingStudentRT = isWorkingStudent ? DEDUCTION_CAPS.workingStudent.rt : 0;

  const personalDiffSum =
    LOCAL_TAX_RULES.residentTax.adjustmentDiffs.basic +
    spouseAdjDiff +
    depGen * LOCAL_TAX_RULES.residentTax.adjustmentDiffs.dependentGeneral +
    depSpec * LOCAL_TAX_RULES.residentTax.adjustmentDiffs.dependentSpecific +
    depEld * LOCAL_TAX_RULES.residentTax.adjustmentDiffs.dependentElderly +
    depEldCo * LOCAL_TAX_RULES.residentTax.adjustmentDiffs.dependentElderlyCoresident +
    disGen * LOCAL_TAX_RULES.residentTax.adjustmentDiffs.disabilityGeneral +
    disSpec * LOCAL_TAX_RULES.residentTax.adjustmentDiffs.disabilitySpecial +
    disSpecCo * LOCAL_TAX_RULES.residentTax.adjustmentDiffs.disabilitySpecialCoresident +
    (isSingleParent ? (d.single_parent_is_father ? LOCAL_TAX_RULES.residentTax.adjustmentDiffs.singleParentFather : LOCAL_TAX_RULES.residentTax.adjustmentDiffs.singleParentMother) : 0) +
    (isWidow ? LOCAL_TAX_RULES.residentTax.adjustmentDiffs.widow : 0) +
    (isWorkingStudent ? LOCAL_TAX_RULES.residentTax.adjustmentDiffs.workingStudent : 0);

  const items = [
    { key: 'basic', jp: '基礎控除', it: basicIT, rt: basicRT },
    { key: 'social_insurance', jp: '社会保険料控除', it: socialInsurance, rt: socialInsurance },
    { key: 'mutual_aid', jp: '小規模企業共済等掛金控除', it: smallEnterpriseMutualAid, rt: smallEnterpriseMutualAid },
    { key: 'life_insurance', jp: '生命保険料控除', it: lifeInsuranceIT, rt: lifeInsuranceRT, meta: { childUnder23CapApplied: applyChildCap } },
    { key: 'earthquake_insurance', jp: '地震保険料控除', it: earthquakeIT, rt: earthquakeRT },
    { key: 'medical', jp: medicalMode === 'self_medication' ? 'セルフメディケーション税制' : '医療費控除', it: medicalIT, rt: medicalIT },
    { key: 'donation', jp: '寄附金控除（ふるさと納税等）', it: donationIT, rt: 0, meta: { furusatoPaid, totalDonations } },
    { key: 'casualty', jp: '雑損控除', it: casualtyIT, rt: casualtyIT },
    { key: 'spouse', jp: '配偶者（特別）控除', it: spouseIT, rt: spouseRT },
    { key: 'dependents', jp: '扶養控除', it: dependentsIT, rt: dependentsRT },
    { key: 'specific_relative', jp: '特定親族特別控除', it: specificRelativeIT, rt: specificRelativeRT },
    { key: 'disability', jp: '障害者控除', it: disabilityIT, rt: disabilityRT },
    { key: 'single_parent', jp: 'ひとり親控除', it: singleParentIT, rt: singleParentRT },
    { key: 'widow', jp: '寡婦控除', it: widowIT, rt: widowRT },
    { key: 'working_student', jp: '勤労学生控除', it: workingStudentIT, rt: workingStudentRT },
  ];

  const totalIT = items.reduce((s, row) => s + row.it, 0);
  const totalRT = items.reduce((s, row) => s + row.rt, 0);
  // RT 非課税 headcount excludes 特定親族特別控除 and 配偶者特別控除 (only 同一生計配偶者 + 扶養親族)
  const dependentHeadcount = (spouseCountsAsExemptDependent ? 1 : 0) + depGen + depSpec + depEld + depEldCo;

  return {
    items,
    totalIT,
    totalRT,
    personalDiffSum,
    dependentHeadcount,
    furusatoPaid,
    childUnder23CapApplied: applyChildCap,
  };
}

/**
 * Main Tax Return Calculation Entry Point.
 */
export function computeTaxReturn({
  year = 2026,
  profile = {},
  resumos = [],
  registros = [],
  descontos = [],
  despesas = [],
  categoryOverrides = {},
  cogs = {},
  miscIncome = 0,
  householdConsumption = 0,
  badDebtReserve = 0,
  familyEmployees = [],
  carryforwardLoss = 0,
  deductions = {},
  withholdingPaid = 0,
  taxCredits = 0,
  fixedAssets = [],
  includeAssetsDepreciation = true,
  monthsOperated = 12,
  businessTaxType = null,
} = {}) {
  const y = toFiniteNumber(year, 2026);
  const isBlue = isBlueReturnProfile(profile, y);
  const warnings = [];
  const auditTrail = [];

  // ── 1. Gross Revenue (総収入金額) ──
  const rev = computeGrossRevenue({ resumos, registros, profile, miscIncome, householdConsumption });
  auditTrail.push({ step: 'revenue', label: '総収入金額 (Gross Revenue)', amount: rev.totalRevenue, source: rev.source });

  // ── 2. COGS (売上原価) ──
  const openingInv = Math.max(0, Math.round(toFiniteNumber(cogs.opening ?? cogs.openingInventory, 0)));
  const purchases = Math.max(0, Math.round(toFiniteNumber(cogs.purchases, 0)));
  const closingInv = Math.max(0, Math.round(toFiniteNumber(cogs.closing ?? cogs.closingInventory, 0)));
  const totalCogs = Math.max(0, openingInv + purchases - closingInv);
  const grossProfit = rev.totalRevenue - totalCogs;
  auditTrail.push({ step: 'cogs', label: '売上原価 (COGS)', amount: totalCogs });
  auditTrail.push({ step: 'gross_profit', label: '差引金額 (Gross Profit)', amount: grossProfit });

  // ── 3. Expense Classification & desconto_mensal Reconciliation (ZERO double-counting) ──
  const rawDespesas = Array.isArray(despesas) ? despesas : [];
  const rawDescontos = Array.isArray(descontos) ? descontos : [];

  const syncedDespesaByDescontoId = new Map();
  let syncedDespesaCount = 0;
  let syncedDespesaDeductible = 0;
  let businessDespesaDeductible = 0;
  let nonDeductibleExcludedTotal = 0;

  const byCode = {};
  for (const acct of NTA_EXPENSE_ACCOUNTS) {
    byCode[acct.code] = {
      code: acct.code,
      jp: acct.jp,
      blueLine: acct.blueLine,
      whiteLine: acct.whiteLine,
      apportionmentCommon: acct.apportionmentCommon,
      grossTotal: 0,
      deductibleTotal: 0,
      nonDeductibleTotal: 0,
      count: 0,
      overridden: false,
    };
  }

  for (const d of rawDespesas) {
    const gross = Math.max(0, Math.round(toFiniteNumber(d.valor, 0)));
    const ded = resolveExpenseDeductible(d);
    const nonDed = Math.max(0, gross - ded);
    const codeRaw = String(d.categoria_code || '16').padStart(2, '0');
    const code = byCode[codeRaw] ? codeRaw : '16';

    if (String(d.deductible_status || '').toLowerCase() === 'non_deductible' && toFiniteNumber(d.valor_dedutivel, 0) > 0) {
      warnings.push(`経費「${d.descricao || d.estabelecimento || d.id}」は non_deductible ですが valor_dedutivel > 0 のため ¥0 として計算しました。`);
    }

    const isSynced = isDespesaSyncedFromDesconto(d);
    if (isSynced) {
      syncedDespesaCount++;
      syncedDespesaDeductible += ded;
      if (d.desconto_mensal_id) {
        syncedDespesaByDescontoId.set(String(d.desconto_mensal_id), d);
      }
    } else {
      businessDespesaDeductible += ded;
    }

    nonDeductibleExcludedTotal += nonDed;
    byCode[code].grossTotal += gross;
    byCode[code].deductibleTotal += ded;
    byCode[code].nonDeductibleTotal += nonDed;
    byCode[code].count += 1;
  }

  // Integrate fixed assets depreciation onto line 11 (減価償却費)
  const assetsSummary = summarizeFixedAssets(fixedAssets, y, profile);
  if (includeAssetsDepreciation && assetsSummary.totalDeductibleDepreciation > 0) {
    byCode['11'].grossTotal += assetsSummary.totalDepreciation;
    byCode['11'].deductibleTotal += assetsSummary.totalDeductibleDepreciation;
    byCode['11'].fromAssetsTracker = assetsSummary.totalDeductibleDepreciation;
  }

  // Apply explicit UI category overrides if provided
  const overrides = categoryOverrides && typeof categoryOverrides === 'object' ? categoryOverrides : {};
  for (const [code, overrideVal] of Object.entries(overrides)) {
    if (byCode[code] && overrideVal !== null && overrideVal !== undefined && overrideVal !== '') {
      const n = Number(overrideVal);
      if (Number.isFinite(n) && n >= 0) {
        byCode[code].deductibleTotal = Math.round(n);
        byCode[code].overridden = true;
      }
    }
  }

  // Reconcile desconto_mensal records explicitly (never subtracted from revenue!)
  const totalDescontos = rawDescontos.length > 0
    ? rawDescontos.reduce((s, r) => s + Math.max(0, Math.round(toFiniteNumber(r.valor, 0))), 0)
    : rev.totalDescontosResumo;
  const unmatchedDescontos = rawDescontos.filter(dc => dc.id && !syncedDespesaByDescontoId.has(String(dc.id)));
  const unmatchedDescontosTotal = unmatchedDescontos.reduce((s, r) => s + Math.max(0, Math.round(toFiniteNumber(r.valor, 0))), 0);

  if (syncedDespesaCount > 0) {
    auditTrail.push({
      step: 'reconciliation',
      label: 'desconto_mensal 重複計上防止 (Double-Count Prevented)',
      amount: syncedDespesaDeductible,
      note: `${syncedDespesaCount} synced despesa rows counted ONCE as expenses; NOT subtracted from Gross Revenue.`,
    });
  }
  if (unmatchedDescontosTotal > 0) {
    warnings.push(`未同期の給与控除（desconto_mensal）が ${unmatchedDescontos.length} 件（¥${unmatchedDescontosTotal.toLocaleString('en-US')}）あります。必要経費に二重計上せず、照合タブで確認してください。`);
  }

  const expenseCategories = NTA_EXPENSE_ACCOUNTS.map(a => byCode[a.code]);
  const totalExpenses = expenseCategories.reduce((s, c) => s + c.deductibleTotal, 0);
  const cashTakeHome = rev.totalRevenue - totalDescontos;

  auditTrail.push({ step: 'expenses', label: '必要経費合計 (Total Deductible Expenses)', amount: totalExpenses });

  // ── 4. Income Before Special Adjustments ──
  const incomeBeforeReserves = grossProfit - totalExpenses;

  // 4a. 貸倒引当金繰入額 (Blue Return only; max 5.5% of year-end receivables)
  const badDebtAllowanceInput = Math.max(0, Math.round(toFiniteNumber(badDebtReserve, 0)));
  const appliedBadDebtReserve = isBlue ? badDebtAllowanceInput : 0;
  if (!isBlue && badDebtAllowanceInput > 0) {
    warnings.push('貸倒引当金は青色申告のみ適用可能です（白色申告は¥0）。');
  }

  const incomeBeforeFamily = incomeBeforeReserves - appliedBadDebtReserve;

  // 4b. 事業専従者給与 / 控除 (Art. 57)
  const empList = Array.isArray(familyEmployees) ? familyEmployees : [];
  let familyEmployeeDeduction = 0;
  if (isBlue) {
    // Blue Return: actual reasonable salary paid (requires prior 届出書)
    familyEmployeeDeduction = empList.reduce(
      (s, e) => s + Math.max(0, Math.round(toFiniteNumber(e.salary ?? e.valor ?? e.amount, 0))),
      0
    );
  } else if (empList.length > 0 && incomeBeforeFamily > 0) {
    // White Return: min(860k spouse / 500k other, incomeBeforeFamily / (count + 1))
    const perHeadCap = Math.floor(incomeBeforeFamily / (empList.length + 1));
    familyEmployeeDeduction = empList.reduce((s, e) => {
      const isSpouse = Boolean(e.isSpouse ?? e.is_spouse) || String(e.relation || '').toLowerCase() === 'spouse';
      const statutoryCap = isSpouse
        ? DEDUCTION_CAPS.whiteReturnFamilyEmployee.spouseMax
        : DEDUCTION_CAPS.whiteReturnFamilyEmployee.otherMax;
      return s + Math.min(statutoryCap, perHeadCap);
    }, 0);
  }

  const incomeBeforeBlueDeduction = incomeBeforeFamily - familyEmployeeDeduction;

  // 4c. 青色申告特別控除 (capped at positive incomeBeforeBlueDeduction)
  const blueTier = profile.blue_return_tier || (isBlue ? '65' : '0');
  const priorPriorYearRevenue = toFiniteNumber(profile.prior_prior_year_revenue, 0);
  const statutoryBlueDeduction = isBlue
    ? getBlueReturnDeduction(y, blueTier, priorPriorYearRevenue)
    : 0;
  const blueDeductionApplied = incomeBeforeBlueDeduction > 0
    ? Math.min(statutoryBlueDeduction, incomeBeforeBlueDeduction)
    : 0;

  if (isBlue && y >= 2027 && String(blueTier) === '55') {
    warnings.push('令和9年分（2027年）以降、紙提出の55万円控除は廃止されます。e-Tax提出で65万円、優良電子帳簿等で75万円になります。');
  }
  if (isBlue && y >= 2027 && statutoryBlueDeduction === 0 && priorPriorYearRevenue > 10_000_000) {
    warnings.push('前々年分の収入金額が1,000万円超のため、簡易簿記（10万円控除）は適用対象外（¥0）です。');
  }

  const businessIncomeAfterBlue = incomeBeforeBlueDeduction - blueDeductionApplied;

  // 4d. 純損失の繰越控除 (Art. 70, up to 3 years — Blue Return only unless casualty loss flag)
  const carryInput = Math.max(0, Math.round(toFiniteNumber(carryforwardLoss, 0)));
  const isCasualtyCarry = Boolean(deductions?.carryforward_loss_is_casualty ?? deductions?.carryforwardLossIsCasualty);
  const carryEligible = isBlue || isCasualtyCarry;
  if (!carryEligible && carryInput > 0) {
    warnings.push('純損失の繰越控除は青色申告のみ適用可能です（白色申告は被災事業用資産等の損失を除き¥0）。');
  }
  const carryforwardApplied = carryEligible && businessIncomeAfterBlue > 0
    ? Math.min(carryInput, businessIncomeAfterBlue)
    : 0;

  const finalBusinessIncome = businessIncomeAfterBlue - carryforwardApplied;
  const totalIncomeForDeductions = Math.max(0, finalBusinessIncome); // 合計所得金額 (floor 0)

  auditTrail.push({ step: 'bad_debt_reserve', label: '貸倒引当金繰入額', amount: appliedBadDebtReserve });
  auditTrail.push({ step: 'family_employee', label: isBlue ? '青色事業専従者給与' : '事業専従者控除', amount: familyEmployeeDeduction });
  auditTrail.push({ step: 'blue_deduction', label: '青色申告特別控除', amount: blueDeductionApplied });
  auditTrail.push({ step: 'carryforward_loss', label: '純損失の繰越控除', amount: carryforwardApplied });
  auditTrail.push({ step: 'business_income', label: '事業所得金額 (Business Income)', amount: finalBusinessIncome });

  // ── 5. 所得控除 (IT & RT separately) ──
  const ded = computeDeductions({
    deductions,
    totalIncomeBeforeDeductions: totalIncomeForDeductions,
    year: y,
  });

  // ── 6. National Income Tax (所得税 + 復興特別所得税 / 防衛特別所得税) ──
  const taxableIncomeIT = Math.floor(Math.max(0, totalIncomeForDeductions - ded.totalIT) / 1000) * 1000;
  const bracketCalc = calcBaseIncomeTax(taxableIncomeIT);
  const creditsApplied = Math.max(0, Math.round(toFiniteNumber(taxCredits, 0)));
  const baseTaxAfterCredits = Math.max(0, bracketCalc.baseTax - creditsApplied);
  const surtaxRates = getSurtaxRates(y);
  const reconstructionSurtax = Math.floor(baseTaxAfterCredits * surtaxRates.reconstruction);
  const defenseSurtax = Math.floor(baseTaxAfterCredits * surtaxRates.defense);
  const totalIncomeTaxWithSurtax = Math.floor((baseTaxAfterCredits + reconstructionSurtax + defenseSurtax) / 100) * 100;

  const withheld = Math.max(0, Math.round(toFiniteNumber(withholdingPaid, 0)));
  const declaredTaxPayable = totalIncomeTaxWithSurtax - withheld; // Negative => refund (還付)

  auditTrail.push({ step: 'deductions_it', label: '所得控除合計（所得税）', amount: ded.totalIT });
  auditTrail.push({ step: 'taxable_it', label: '課税される所得金額（所得税）', amount: taxableIncomeIT });
  auditTrail.push({ step: 'income_tax', label: '所得税・復興/防衛特別所得税', amount: totalIncomeTaxWithSurtax });

  // ── 7. Local Tax 1: 個人住民税 (Resident Tax) ──
  const rt = LOCAL_TAX_RULES.residentTax;
  const peopleCount = 1 + ded.dependentHeadcount;
  const exemptTotalThreshold = ded.dependentHeadcount === 0
    ? rt.exemptBaselineSingle
    : rt.exemptFormulaPerPerson * peopleCount + rt.exemptFormulaBaseAdd + rt.exemptRegionalAddWithDependents;
  const exemptIncomeLevyThreshold =
    rt.exemptFormulaPerPerson * peopleCount +
    rt.exemptFormulaBaseAdd +
    (ded.dependentHeadcount > 0 ? rt.incomeLevyExemptAddWithDependents : 0);

  const isExemptAllRT = totalIncomeForDeductions <= exemptTotalThreshold;
  const isExemptIncomeLevyOnlyRT = !isExemptAllRT && totalIncomeForDeductions <= exemptIncomeLevyThreshold;

  const taxableIncomeRT = Math.floor(Math.max(0, totalIncomeForDeductions - ded.totalRT) / 1000) * 1000;

  let adjustmentCredit = 0;
  if (totalIncomeForDeductions <= 25_000_000 && taxableIncomeRT > 0) {
    if (taxableIncomeRT <= 2_000_000) {
      adjustmentCredit = Math.round(Math.min(ded.personalDiffSum, taxableIncomeRT) * 0.05);
    } else {
      adjustmentCredit = Math.round(Math.max(2_500, (ded.personalDiffSum - (taxableIncomeRT - 2_000_000)) * 0.05));
    }
  }

  // Furusato resident tax credit estimate (basic 10% capped at 30% of 総所得金額等 + special capped at 20% of 所得割)
  const rawIncomeLevyRT = Math.floor(taxableIncomeRT * rt.incomeRate);
  const incomeLevyBeforeFurusato = Math.max(0, rawIncomeLevyRT - adjustmentCredit);
  const rtDonationEligible = Math.min(ded.furusatoPaid, Math.floor(totalIncomeForDeductions * 0.30));
  const rtDonationBase = Math.max(0, rtDonationEligible - 2_000);
  const furusatoCreditRT = rtDonationBase > 0
    ? Math.min(
        incomeLevyBeforeFurusato,
        Math.round(rtDonationBase * 0.10) +
          Math.min(
            Math.round(incomeLevyBeforeFurusato * 0.20),
            Math.round(rtDonationBase * Math.max(0, 1 - bracketCalc.rate * 1.021 - 0.10))
          )
      )
    : 0;

  const incomeLevyRT = isExemptAllRT || isExemptIncomeLevyOnlyRT
    ? 0
    : Math.max(0, Math.floor((incomeLevyBeforeFurusato - furusatoCreditRT) / 100) * 100);
  const prefecturalLevyRT = Math.round(incomeLevyRT * (rt.prefecturalRate / rt.incomeRate));
  const municipalLevyRT = incomeLevyRT - prefecturalLevyRT;
  const perCapitaLevyRT = isExemptAllRT ? 0 : rt.perCapitaTotal;
  const forestEnvTax = isExemptAllRT ? 0 : rt.forestEnvTax;
  const totalResidentTax = incomeLevyRT + perCapitaLevyRT + forestEnvTax;

  // ── 8. Local Tax 2: 個人事業税 (CRITICAL: adds back 青色申告特別控除 BEFORE ¥2.9M!) ──
  const months = Math.min(Math.max(Math.round(toFiniteNumber(monthsOperated, 12)), 1), 12);
  const bizType = String(businessTaxType || profile.business_tax_type || 'type1').toLowerCase();
  const bizRate = LOCAL_TAX_RULES.businessTax.rates[bizType] !== undefined
    ? LOCAL_TAX_RULES.businessTax.rates[bizType]
    : LOCAL_TAX_RULES.businessTax.rates.type1;

  // Add back 青色申告特別控除 (so tax base is incomeBeforeBlueDeduction minus prior-year carryforward losses!)
  const businessTaxBaseBeforeDeduction = Math.max(0, incomeBeforeBlueDeduction - carryforwardApplied);
  const proprietorDeduction = months < 12
    ? Math.round((LOCAL_TAX_RULES.businessTax.proprietorDeduction * months) / 12)
    : LOCAL_TAX_RULES.businessTax.proprietorDeduction;
  const businessTaxableIncome = Math.floor(Math.max(0, businessTaxBaseBeforeDeduction - proprietorDeduction) / 1000) * 1000;
  const totalBusinessTax = Math.floor((businessTaxableIncome * bizRate) / 100) * 100;

  auditTrail.push({
    step: 'resident_tax',
    label: '個人住民税（所得割＋均等割＋森林環境税）',
    amount: totalResidentTax,
  });
  auditTrail.push({
    step: 'business_tax',
    label: '個人事業税（青色控除加算後−290万円）',
    amount: totalBusinessTax,
    note: `Base before ¥${proprietorDeduction.toLocaleString('en-US')} deduction: ¥${businessTaxBaseBeforeDeduction.toLocaleString('en-US')}`,
  });

  const totalEstimatedTaxBurden =
    Math.max(0, totalIncomeTaxWithSurtax) +
    totalResidentTax +
    totalBusinessTax +
    assetsSummary.depreciableAssetTax.estimatedTax;

  return {
    year: y,
    regime: isBlue ? 'blue' : 'white',
    blueTier: isBlue ? String(blueTier) : '0',
    revenue: rev,
    cogs: {
      opening: openingInv,
      purchases,
      closing: closingInv,
      total: totalCogs,
    },
    grossProfit,
    expenses: {
      categories: expenseCategories,
      byCode,
      totalExpenses,
      businessDespesaDeductible,
      syncedDespesaDeductible,
      nonDeductibleExcludedTotal,
      depreciationFromAssets: includeAssetsDepreciation ? assetsSummary.totalDeductibleDepreciation : 0,
    },
    reconciliation: {
      grossRevenue: rev.totalRevenue,
      totalDescontos,
      cashTakeHome,
      syncedDespesaCount,
      syncedDespesaDeductible,
      unmatchedDescontosCount: unmatchedDescontos.length,
      unmatchedDescontosTotal,
      doubleCountPrevented: true,
    },
    adjustments: {
      incomeBeforeReserves,
      badDebtReserve: appliedBadDebtReserve,
      incomeBeforeFamily,
      familyEmployeeDeduction,
      incomeBeforeBlueDeduction,
      statutoryBlueDeduction,
      blueDeductionApplied,
      carryforwardApplied,
    },
    businessIncome: finalBusinessIncome,
    deductions: ded,
    incomeTax: {
      taxableIncome: taxableIncomeIT,
      marginalRate: bracketCalc.rate,
      quickDeduction: bracketCalc.quickDeduction,
      baseTax: bracketCalc.baseTax,
      taxCredits: creditsApplied,
      baseTaxAfterCredits,
      surtaxRates,
      reconstructionSurtax,
      defenseSurtax,
      totalTax: totalIncomeTaxWithSurtax,
      withholdingPaid: withheld,
      declaredTaxPayable, // Negative => refund (還付)
      isRefund: declaredTaxPayable < 0,
    },
    residentTax: {
      taxableIncome: taxableIncomeRT,
      isExemptAll: isExemptAllRT,
      isExemptIncomeLevyOnly: isExemptIncomeLevyOnlyRT,
      exemptTotalThreshold,
      exemptIncomeLevyThreshold,
      rawIncomeLevy: rawIncomeLevyRT,
      adjustmentCredit,
      furusatoCreditRT,
      incomeLevy: incomeLevyRT,
      prefecturalLevy: prefecturalLevyRT,
      municipalLevy: municipalLevyRT,
      perCapitaLevy: perCapitaLevyRT,
      forestEnvTax,
      totalTax: totalResidentTax,
    },
    businessTax: {
      type: bizType,
      rate: bizRate,
      baseBeforeDeduction: businessTaxBaseBeforeDeduction,
      proprietorDeduction,
      monthsOperated: months,
      taxableIncome: businessTaxableIncome,
      totalTax: totalBusinessTax,
    },
    assetsSummary,
    totalEstimatedTaxBurden,
    warnings: [...warnings, ...assetsSummary.warnings],
    auditTrail,
  };
}
