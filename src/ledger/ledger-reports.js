/**
 * Double-Entry Ledger Reports & Balance Sheet Engine
 * (仕訳帳検索要件 / 総勘定元帳 / 合計残高試算表 / 損益計算書 / 貸借対照表 B/S / 元入金翌年繰越)
 * Pure ESM module — zero DOM or network dependencies.
 */

import {
  OWNER_ACCOUNT_CODES,
  SYSTEM_ACCOUNTS,
  mergeWithCustomAccounts,
} from './chart-of-accounts.js';
import { normalizeDateStr, toFiniteNumber } from '../tax/rules-jp.js';

function resolveLinesForEntry(entry, linesByEntryId) {
  if (Array.isArray(entry?.lines)) return entry.lines;
  if (linesByEntryId && entry?.id && linesByEntryId.has(entry.id)) {
    return linesByEntryId.get(entry.id);
  }
  return [];
}

function buildLinesMap(allLines = []) {
  if (!Array.isArray(allLines) || allLines.length === 0) return null;
  const map = new Map();
  for (const l of allLines) {
    const eid = l.entry_id ?? l.entryId;
    if (!eid) continue;
    if (!map.has(eid)) map.set(eid, []);
    map.get(eid).push(l);
  }
  return map;
}

function normalizeEntriesInput(entries = [], externalLines = null) {
  const list = Array.isArray(entries) ? entries : [];
  const linesMap = buildLinesMap(externalLines);
  return list.map((e) => ({
    ...e,
    lines: resolveLinesForEntry(e, linesMap),
  }));
}

function entryTotalDebit(entry) {
  const lines = Array.isArray(entry?.lines) ? entry.lines : [];
  return lines
    .filter((l) => String(l.side || '').toLowerCase() === 'debit')
    .reduce((sum, l) => sum + Math.round(toFiniteNumber(l.amount, 0)), 0);
}

/**
 * Only posted and reversed entries participate in ledger balances because
 * reversed originals are offset 1:1 by their 赤黒取消 reversal entries.
 * Draft entries are excluded.
 */
function isActiveForReports(entry) {
  const st = String(entry?.status || 'posted').toLowerCase();
  return st === 'posted' || st === 'reversed';
}

function buildAccountLookup(accounts = SYSTEM_ACCOUNTS) {
  const merged = Array.isArray(accounts) && accounts.length > 0
    ? mergeWithCustomAccounts(accounts)
    : SYSTEM_ACCOUNTS;
  return {
    list: merged,
    byCode: new Map(merged.map((a) => [a.code, a])),
  };
}

function normalizeOpeningBalances(openingBalances, accountLookup) {
  const result = new Map(); // code -> { debit, credit }

  const addBalance = (code, debit, credit) => {
    const key = String(code || '').trim();
    if (!key) return;
    const prev = result.get(key) || { debit: 0, credit: 0 };
    result.set(key, {
      debit: prev.debit + Math.round(Math.max(0, toFiniteNumber(debit, 0))),
      credit: prev.credit + Math.round(Math.max(0, toFiniteNumber(credit, 0))),
    });
  };

  if (Array.isArray(openingBalances)) {
    for (const row of openingBalances) {
      const code = row.account_code ?? row.accountCode ?? row.code;
      const d = row.debit_amount ?? row.debitAmount ?? row.debit ?? 0;
      const c = row.credit_amount ?? row.creditAmount ?? row.credit ?? 0;
      if (d || c) {
        addBalance(code, d, c);
      } else if (row.amount !== undefined && row.amount !== null) {
        const amt = Math.round(toFiniteNumber(row.amount, 0));
        const acct = accountLookup.byCode.get(String(code || '').trim());
        const isDebitNormal = !acct || acct.normalSide === 'debit';
        if ((amt >= 0 && isDebitNormal) || (amt < 0 && !isDebitNormal)) {
          addBalance(code, Math.abs(amt), 0);
        } else {
          addBalance(code, 0, Math.abs(amt));
        }
      }
    }
  } else if (openingBalances && typeof openingBalances === 'object') {
    for (const [code, val] of Object.entries(openingBalances)) {
      if (val && typeof val === 'object') {
        addBalance(
          code,
          val.debit_amount ?? val.debit ?? 0,
          val.credit_amount ?? val.credit ?? 0
        );
      } else {
        const amt = Math.round(toFiniteNumber(val, 0));
        const acct = accountLookup.byCode.get(String(code).trim());
        const isDebitNormal = !acct || acct.normalSide === 'debit';
        if ((amt >= 0 && isDebitNormal) || (amt < 0 && !isDebitNormal)) {
          addBalance(code, Math.abs(amt), 0);
        } else {
          addBalance(code, 0, Math.abs(amt));
        }
      }
    }
  }

  return result;
}

/**
 * Full 電子帳簿保存法 検索要件 filter for 仕訳帳.
 * Supports date range (from-to), amount range (min-max), vendor/description text,
 * account code, status, sourceTable, and includeReversed.
 */
export function filterJournalEntries(entries = [], filters = {}, externalLines = null) {
  const normalized = normalizeEntriesInput(entries, externalLines);
  const from = normalizeDateStr(filters.from ?? filters.dateFrom ?? filters.startDate);
  const to = normalizeDateStr(filters.to ?? filters.dateTo ?? filters.endDate);
  const hasMin = filters.min !== undefined && filters.min !== null && filters.min !== '' ||
    filters.minAmount !== undefined && filters.minAmount !== null && filters.minAmount !== '';
  const hasMax = filters.max !== undefined && filters.max !== null && filters.max !== '' ||
    filters.maxAmount !== undefined && filters.maxAmount !== null && filters.maxAmount !== '';
  const minAmt = hasMin ? toFiniteNumber(filters.minAmount ?? filters.min, -Infinity) : -Infinity;
  const maxAmt = hasMax ? toFiniteNumber(filters.maxAmount ?? filters.max, Infinity) : Infinity;

  const query = String(filters.query ?? filters.search ?? filters.vendor ?? filters.description ?? '')
    .trim()
    .toLowerCase();
  const accountCode = filters.accountCode ?? filters.account_code
    ? String(filters.accountCode ?? filters.account_code).trim()
    : '';
  const statusFilter = filters.status ? String(filters.status).toLowerCase().trim() : '';
  const sourceTable = filters.sourceTable ?? filters.source_table
    ? String(filters.sourceTable ?? filters.source_table).trim()
    : '';
  const includeReversed = filters.includeReversed !== undefined ? Boolean(filters.includeReversed) : true;

  // Identify IDs of reversed originals so red-black pairs can be hidden together when includeReversed === false
  const reversedIds = new Set(
    normalized
      .filter((e) => String(e.status || '').toLowerCase() === 'reversed')
      .map((e) => e.id)
  );

  return normalized
    .filter((e) => {
      const st = String(e.status || 'posted').toLowerCase();
      if (!includeReversed) {
        if (st === 'reversed') return false;
        if (e.doc_type === 'red_black_reversal' && e.reverses_entry_id && reversedIds.has(e.reverses_entry_id)) {
          return false;
        }
      }
      if (statusFilter && statusFilter !== 'all' && st !== statusFilter) return false;
      if (sourceTable && String(e.source_table || '') !== sourceTable) return false;

      const d = normalizeDateStr(e.tx_date ?? e.txDate);
      if (from && (!d || d < from)) return false;
      if (to && (!d || d > to)) return false;

      const total = entryTotalDebit(e);
      if (hasMin && total < minAmt) return false;
      if (hasMax && total > maxAmt) return false;

      if (accountCode) {
        const hasAcct = e.lines.some((l) => String(l.account_code ?? l.accountCode ?? '') === accountCode);
        if (!hasAcct) return false;
      }

      if (query) {
        const haystack = [
          e.description,
          e.vendor_name,
          e.vendorName,
          e.invoice_number,
          e.entry_no,
          ...e.lines.map((l) => l.memo),
        ]
          .filter((x) => x !== null && x !== undefined)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }

      return true;
    })
    .sort((a, b) => {
      const da = String(a.tx_date || '');
      const db = String(b.tx_date || '');
      if (da !== db) return da.localeCompare(db);
      return Number(a.entry_no || 0) - Number(b.entry_no || 0);
    });
}

/**
 * 総勘定元帳 (General Ledger) for a single account code with running balance.
 */
export function buildGeneralLedger(entries = [], openingBalances = [], accountCode, accounts = SYSTEM_ACCOUNTS, externalLines = null) {
  const code = String(accountCode || '').trim();
  const lookup = buildAccountLookup(accounts);
  const account = lookup.byCode.get(code) || {
    code,
    nameJp: code,
    accountGroup: 'expense',
    normalSide: 'debit',
  };
  const openMap = normalizeOpeningBalances(openingBalances, lookup);
  const openRec = openMap.get(code) || { debit: 0, credit: 0 };
  const isDebitNormal = account.normalSide === 'debit';
  const openingBalance = isDebitNormal
    ? openRec.debit - openRec.credit
    : openRec.credit - openRec.debit;

  const sorted = normalizeEntriesInput(entries, externalLines)
    .filter(isActiveForReports)
    .sort((a, b) => {
      const da = String(a.tx_date || '');
      const db = String(b.tx_date || '');
      if (da !== db) return da.localeCompare(db);
      return Number(a.entry_no || 0) - Number(b.entry_no || 0);
    });

  let running = openingBalance;
  let totalDebit = 0;
  let totalCredit = 0;
  const rows = [];

  for (const e of sorted) {
    const matchingLines = e.lines.filter((l) => String(l.account_code ?? l.accountCode ?? '') === code);
    if (matchingLines.length === 0) continue;

    for (const line of matchingLines) {
      const side = String(line.side || '').toLowerCase();
      const amt = Math.round(toFiniteNumber(line.amount, 0));
      const debit = side === 'debit' ? amt : 0;
      const credit = side === 'credit' ? amt : 0;
      totalDebit += debit;
      totalCredit += credit;
      running += isDebitNormal ? (debit - credit) : (credit - debit);

      const counterAccounts = Array.from(new Set(
        e.lines
          .filter((cl) => String(cl.side || '').toLowerCase() !== side)
          .map((cl) => String(cl.account_code ?? cl.accountCode ?? ''))
          .filter(Boolean)
      ));

      rows.push({
        entryId: e.id,
        entryNo: e.entry_no,
        txDate: e.tx_date,
        description: line.memo || e.description || '',
        entryDescription: e.description || '',
        vendorName: e.vendor_name || '',
        counterAccounts,
        debit,
        credit,
        balance: running,
        status: e.status,
        reversesEntryId: e.reverses_entry_id ?? null,
      });
    }
  }

  return {
    account,
    openingBalance,
    rows,
    totalDebit,
    totalCredit,
    closingBalance: running,
  };
}

/**
 * 合計残高試算表 (Trial Balance) across all accounts with opening or period activity.
 */
export function buildTrialBalance(entries = [], openingBalances = [], accounts = SYSTEM_ACCOUNTS, externalLines = null) {
  const lookup = buildAccountLookup(accounts);
  const openMap = normalizeOpeningBalances(openingBalances, lookup);
  const movementMap = new Map(); // code -> { debit, credit }

  const activeEntries = normalizeEntriesInput(entries, externalLines).filter(isActiveForReports);
  for (const e of activeEntries) {
    for (const l of e.lines) {
      const code = String(l.account_code ?? l.accountCode ?? '').trim();
      if (!code) continue;
      const prev = movementMap.get(code) || { debit: 0, credit: 0 };
      const amt = Math.round(toFiniteNumber(l.amount, 0));
      if (String(l.side || '').toLowerCase() === 'debit') {
        prev.debit += amt;
      } else if (String(l.side || '').toLowerCase() === 'credit') {
        prev.credit += amt;
      }
      movementMap.set(code, prev);
    }
  }

  const allCodes = Array.from(
    new Set([
      ...openMap.keys(),
      ...movementMap.keys(),
    ])
  ).sort((a, b) => a.localeCompare(b, 'en'));

  const rows = [];
  const totals = {
    openingDebit: 0,
    openingCredit: 0,
    periodDebit: 0,
    periodCredit: 0,
    closingDebit: 0,
    closingCredit: 0,
  };

  for (const code of allCodes) {
    const acct = lookup.byCode.get(code) || {
      code,
      nameJp: code,
      accountGroup: 'expense',
      normalSide: 'debit',
    };
    const open = openMap.get(code) || { debit: 0, credit: 0 };
    const mov = movementMap.get(code) || { debit: 0, credit: 0 };

    const netDebit = (open.debit + mov.debit) - (open.credit + mov.credit);
    const closingDebit = netDebit > 0 ? netDebit : 0;
    const closingCredit = netDebit < 0 ? Math.abs(netDebit) : 0;

    totals.openingDebit += open.debit;
    totals.openingCredit += open.credit;
    totals.periodDebit += mov.debit;
    totals.periodCredit += mov.credit;
    totals.closingDebit += closingDebit;
    totals.closingCredit += closingCredit;

    rows.push({
      code,
      nameJp: acct.nameJp,
      accountGroup: acct.accountGroup,
      normalSide: acct.normalSide,
      ntaLine: acct.ntaLine ?? null,
      openingDebit: open.debit,
      openingCredit: open.credit,
      periodDebit: mov.debit,
      periodCredit: mov.credit,
      closingDebit,
      closingCredit,
      netBalance: acct.normalSide === 'debit' ? netDebit : -netDebit,
    });
  }

  const openingDiff = totals.openingDebit - totals.openingCredit;
  const periodDiff = totals.periodDebit - totals.periodCredit;
  const closingDiff = totals.closingDebit - totals.closingCredit;

  return {
    rows,
    totals: {
      ...totals,
      openingDiff,
      periodDiff,
      closingDiff,
    },
    isOpeningBalanced: openingDiff === 0,
    isPeriodBalanced: periodDiff === 0,
    isBalanced: openingDiff === 0 && periodDiff === 0 && closingDiff === 0,
  };
}

/**
 * 損益計算書 (Profit & Loss) derived strictly from double-entry journal entries,
 * ready for reconciliation against src/tax/income-tax-engine.js.
 */
export function buildProfitAndLoss(entries = [], accounts = SYSTEM_ACCOUNTS, externalLines = null) {
  const lookup = buildAccountLookup(accounts);
  const netByCode = new Map();

  for (const e of normalizeEntriesInput(entries, externalLines).filter(isActiveForReports)) {
    for (const l of e.lines) {
      const code = String(l.account_code ?? l.accountCode ?? '').trim();
      const acct = lookup.byCode.get(code);
      if (!acct) continue;
      if (acct.accountGroup !== 'revenue' && acct.accountGroup !== 'expense') continue;

      const amt = Math.round(toFiniteNumber(l.amount, 0));
      const side = String(l.side || '').toLowerCase();
      const delta = acct.accountGroup === 'revenue'
        ? (side === 'credit' ? amt : -amt)
        : (side === 'debit' ? amt : -amt);
      netByCode.set(code, (netByCode.get(code) || 0) + delta);
    }
  }

  const revenueRows = [];
  const expenseRows = [];
  const byNtaCode = {};
  let totalRevenue = 0;
  let cogs = 0;
  let totalExpenses = 0;

  for (const acct of lookup.list) {
    if (acct.accountGroup !== 'revenue' && acct.accountGroup !== 'expense') continue;
    const amount = netByCode.get(acct.code) || 0;
    if (acct.accountGroup === 'revenue') {
      totalRevenue += amount;
      if (amount !== 0) {
        revenueRows.push({ code: acct.code, nameJp: acct.nameJp, amount });
      }
    } else if (acct.code === '501' || acct.isCogs) {
      cogs += amount;
    } else {
      totalExpenses += amount;
      if (acct.ntaLine) {
        byNtaCode[acct.ntaLine] = amount;
      }
      if (amount !== 0) {
        expenseRows.push({
          code: acct.code,
          ntaLine: acct.ntaLine ?? null,
          nameJp: acct.nameJp,
          amount,
        });
      }
    }
  }

  const grossProfit = totalRevenue - cogs;
  const incomeBeforeBlue = grossProfit - totalExpenses;

  return {
    revenue: {
      rows: revenueRows,
      sales: netByCode.get('401') || 0,
      miscIncome: netByCode.get('402') || 0,
      householdConsumption: netByCode.get('403') || 0,
      total: totalRevenue,
    },
    cogs,
    grossProfit,
    expenses: {
      rows: expenseRows,
      byNtaCode,
      total: totalExpenses,
    },
    incomeBeforeBlue,
  };
}

/**
 * Official Yayoi / NTA Blue Return roll-forward formula for next year's opening capital (元入金):
 *   翌年期首元入金 = 期首元入金 + 青色申告特別控除前の所得金額 + 期末事業主借 − 期末事業主貸
 */
export function calcNextYearOpeningCapital({
  openingCapital = 0,
  incomeBeforeBlue = 0,
  ownerBorrowings = 0,
  ownerDrawings = 0,
} = {}) {
  return Math.round(
    toFiniteNumber(openingCapital, 0) +
    toFiniteNumber(incomeBeforeBlue, 0) +
    toFiniteNumber(ownerBorrowings, 0) -
    toFiniteNumber(ownerDrawings, 0)
  );
}

/**
 * 貸借対照表 (Balance Sheet — 青色申告決算書 第4ページ).
 *
 * Official layout:
 *  資産の部 (Assets):           ordinary assets + 期末 事業主貸 (105)
 *  負債・資本の部 (L + E):      liabilities (ex 205) + 期末 事業主借 (205) + 期首 元入金 (301) + 青色申告特別控除前の所得金額
 *
 * Fundamental invariant: totalAssets === totalLiabilitiesAndEquity (diff === 0).
 */
export function buildBalanceSheet(entries = [], openingBalances = [], accounts = SYSTEM_ACCOUNTS, yearOptions = {}, externalLines = null) {
  const lookup = buildAccountLookup(accounts);
  const trial = buildTrialBalance(entries, openingBalances, lookup.list, externalLines);
  const pnl = buildProfitAndLoss(entries, lookup.list, externalLines);

  const assetItems = [];
  const liabilityItems = [];
  let ownerDrawings = 0;
  let ownerBorrowings = 0;
  let openingCapital = 0;

  for (const row of trial.rows) {
    if (row.code === OWNER_ACCOUNT_CODES.DRAWINGS) {
      ownerDrawings = row.closingDebit - row.closingCredit;
      continue;
    }
    if (row.code === OWNER_ACCOUNT_CODES.BORROWINGS) {
      ownerBorrowings = row.closingCredit - row.closingDebit;
      continue;
    }
    if (row.code === OWNER_ACCOUNT_CODES.CAPITAL) {
      openingCapital = row.closingCredit - row.closingDebit;
      continue;
    }

    if (row.accountGroup === 'asset') {
      const amt = row.closingDebit - row.closingCredit;
      if (amt !== 0) {
        assetItems.push({ code: row.code, nameJp: row.nameJp, amount: amt });
      }
    } else if (row.accountGroup === 'liability') {
      const amt = row.closingCredit - row.closingDebit;
      if (amt !== 0) {
        liabilityItems.push({ code: row.code, nameJp: row.nameJp, amount: amt });
      }
    }
  }

  // Note: If any opening P&L balance existed directly in openingBalances, include delta accurately
  const businessAssetsTotal = assetItems.reduce((s, r) => s + r.amount, 0);
  const totalAssets = businessAssetsTotal + ownerDrawings;

  const totalLiabilities = liabilityItems.reduce((s, r) => s + r.amount, 0);
  const incomeBeforeBlue = pnl.incomeBeforeBlue;
  const equityItems = [
    { code: OWNER_ACCOUNT_CODES.BORROWINGS, nameJp: '事業主借', amount: ownerBorrowings },
    { code: OWNER_ACCOUNT_CODES.CAPITAL, nameJp: '元入金', amount: openingCapital },
    { code: 'INCOME_BEFORE_BLUE', nameJp: '青色申告特別控除前の所得金額', amount: incomeBeforeBlue },
  ];
  const totalEquitySection = ownerBorrowings + openingCapital + incomeBeforeBlue;
  const totalLiabilitiesAndEquity = totalLiabilities + totalEquitySection;
  const diff = totalAssets - totalLiabilitiesAndEquity;

  const nextYearOpeningCapital = calcNextYearOpeningCapital({
    openingCapital,
    incomeBeforeBlue,
    ownerBorrowings,
    ownerDrawings,
  });

  return {
    year: yearOptions.year ?? null,
    assets: {
      items: assetItems,
      businessAssetsTotal,
      ownerDrawings,
      total: totalAssets,
    },
    liabilities: {
      items: liabilityItems,
      total: totalLiabilities,
    },
    equity: {
      items: equityItems,
      openingCapital,
      ownerBorrowings,
      ownerDrawings,
      incomeBeforeBlue,
      total: totalEquitySection,
    },
    totalAssets,
    totalLiabilitiesAndEquity,
    diff,
    isBalanced: diff === 0,
    nextYearOpeningCapital,
    pnl,
    trialBalance: trial,
  };
}
