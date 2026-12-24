/**
 * Chart of Accounts for Japanese Sole Proprietors (青色申告 / 複式簿記)
 * Pure ESM module — zero DOM or network dependencies.
 *
 * Single source of truth for account codes across:
 *  - src/migrations/20261225_v3_yayoi_ledger.sql
 *  - src/ledger/journal-engine.js
 *  - src/ledger/ledger-reports.js
 *  - src/ledger/ledger-sync.js
 *  - src/ledger/csv-importer.js / yayoi-export.js
 */

import { NTA_EXPENSE_ACCOUNTS } from '../tax/rules-jp.js';

export const ACCOUNT_GROUPS = Object.freeze([
  'asset',
  'liability',
  'equity',
  'revenue',
  'expense',
]);

export const OWNER_ACCOUNT_CODES = Object.freeze({
  DRAWINGS: '105',    // 事業主貸 (Asset side of B/S)
  BORROWINGS: '205',  // 事業主借 (Liability/Equity side of B/S)
  CAPITAL: '301',     // 元入金 (Equity)
});

export const DEFAULT_ACCOUNT_CODES = Object.freeze({
  CASH: '101',
  BANK: '102',
  AR: '103',
  INVENTORY: '104',
  OWNER_DRAWINGS: '105',
  EQUIPMENT: '111',
  VEHICLES: '112',
  BUILDINGS: '113',
  AP: '201',
  UNPAID: '202',
  LOAN: '203',
  DEPOSITS_RECEIVED: '204',
  OWNER_BORROWINGS: '205',
  CAPITAL: '301',
  SALES: '401',
  MISC_INCOME: '402',
  HOUSEHOLD_CONSUMPTION: '403',
  PURCHASES: '501',
  DEPRECIATION: '611',
  MISC_EXPENSE: '616',
});

const BASE_SYSTEM_ACCOUNTS = [
  // ── Assets (資産の部) ──
  {
    code: '101',
    nameJp: '現金',
    accountGroup: 'asset',
    normalSide: 'debit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'cash',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '102',
    nameJp: '普通預金',
    accountGroup: 'asset',
    normalSide: 'debit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'deposits',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '103',
    nameJp: '売掛金',
    accountGroup: 'asset',
    normalSide: 'debit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'accounts_receivable',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '104',
    nameJp: '棚卸資産',
    accountGroup: 'asset',
    normalSide: 'debit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'inventory',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '105',
    nameJp: '事業主貸',
    accountGroup: 'asset',
    normalSide: 'debit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'owner_drawings',
    isSystem: true,
    isOwnerAccount: true,
    isFixedAsset: false,
  },
  {
    code: '111',
    nameJp: '工具器具備品',
    accountGroup: 'asset',
    normalSide: 'debit',
    defaultTaxClass: 'taxable',
    ntaLine: null,
    bsLine: 'equipment',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: true,
  },
  {
    code: '112',
    nameJp: '車両運搬具',
    accountGroup: 'asset',
    normalSide: 'debit',
    defaultTaxClass: 'taxable',
    ntaLine: null,
    bsLine: 'vehicles',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: true,
  },
  {
    code: '113',
    nameJp: '建物',
    accountGroup: 'asset',
    normalSide: 'debit',
    defaultTaxClass: 'taxable',
    ntaLine: null,
    bsLine: 'buildings',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: true,
  },

  // ── Liabilities (負債の部) ──
  {
    code: '201',
    nameJp: '買掛金',
    accountGroup: 'liability',
    normalSide: 'credit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'accounts_payable',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '202',
    nameJp: '未払金',
    accountGroup: 'liability',
    normalSide: 'credit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'other_payable',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '203',
    nameJp: '借入金',
    accountGroup: 'liability',
    normalSide: 'credit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'loans_payable',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '204',
    nameJp: '預り金',
    accountGroup: 'liability',
    normalSide: 'credit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'deposits_received',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '205',
    nameJp: '事業主借',
    accountGroup: 'liability',
    normalSide: 'credit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'owner_borrowings',
    isSystem: true,
    isOwnerAccount: true,
    isFixedAsset: false,
  },

  // ── Equity (純資産 / 資本の部) ──
  {
    code: '301',
    nameJp: '元入金',
    accountGroup: 'equity',
    normalSide: 'credit',
    defaultTaxClass: 'out_of_scope',
    ntaLine: null,
    bsLine: 'opening_capital',
    isSystem: true,
    isOwnerAccount: true,
    isFixedAsset: false,
  },

  // ── Revenue (収益 / 収入の部) ──
  {
    code: '401',
    nameJp: '売上高',
    accountGroup: 'revenue',
    normalSide: 'credit',
    defaultTaxClass: 'taxable',
    ntaLine: null,
    plLine: 'sales',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '402',
    nameJp: '雑収入',
    accountGroup: 'revenue',
    normalSide: 'credit',
    defaultTaxClass: 'taxable',
    ntaLine: null,
    plLine: 'misc_income',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
  {
    code: '403',
    nameJp: '家事消費',
    accountGroup: 'revenue',
    normalSide: 'credit',
    defaultTaxClass: 'taxable',
    ntaLine: null,
    plLine: 'household_consumption',
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },

  // ── COGS (売上原価) ──
  {
    code: '501',
    nameJp: '仕入高',
    accountGroup: 'expense',
    normalSide: 'debit',
    defaultTaxClass: 'taxable',
    ntaLine: null,
    plLine: 'purchases',
    isCogs: true,
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  },
];

// Map ALL 18 NTA expense accounts 1:1 ('01'..'18' → '601'..'618')
const NTA_MAPPED_EXPENSE_ACCOUNTS = NTA_EXPENSE_ACCOUNTS.map((a) => {
  const num = Number(a.code);
  const code = String(600 + num);
  return {
    code,
    nameJp: a.jp,
    accountGroup: 'expense',
    normalSide: 'debit',
    defaultTaxClass: a.taxClass || 'taxable',
    ntaLine: a.code,
    blueLine: a.blueLine,
    whiteLine: a.whiteLine,
    defaultDeductible: a.defaultDeductible,
    apportionmentCommon: Boolean(a.apportionmentCommon),
    plLine: `expense_${a.code}`,
    isCogs: false,
    isSystem: true,
    isOwnerAccount: false,
    isFixedAsset: false,
  };
});

export const SYSTEM_ACCOUNTS = Object.freeze(
  [...BASE_SYSTEM_ACCOUNTS, ...NTA_MAPPED_EXPENSE_ACCOUNTS].map((a) => Object.freeze(a))
);

const SYSTEM_ACCOUNT_MAP = new Map(SYSTEM_ACCOUNTS.map((a) => [a.code, a]));
const NTA_TO_ACCOUNT_CODE = new Map(
  NTA_MAPPED_EXPENSE_ACCOUNTS.map((a) => [a.ntaLine, a.code])
);
const ACCOUNT_TO_NTA_CODE = new Map(
  NTA_MAPPED_EXPENSE_ACCOUNTS.map((a) => [a.code, a.ntaLine])
);

function normalizeAccountRecord(raw = {}) {
  const code = String(raw.code || '').trim();
  if (!code) return null;
  const accountGroup = String(raw.accountGroup ?? raw.account_group ?? 'expense').toLowerCase().trim();
  if (!ACCOUNT_GROUPS.includes(accountGroup)) return null;
  const defaultSide = (accountGroup === 'asset' || accountGroup === 'expense') ? 'debit' : 'credit';
  const normalSideRaw = String(raw.normalSide ?? raw.normal_side ?? defaultSide).toLowerCase().trim();
  const normalSide = normalSideRaw === 'debit' || normalSideRaw === 'credit' ? normalSideRaw : defaultSide;

  return {
    code,
    nameJp: String(raw.nameJp ?? raw.name_jp ?? code).trim(),
    accountGroup,
    normalSide,
    defaultTaxClass: String(raw.defaultTaxClass ?? raw.default_tax_class ?? 'out_of_scope').trim(),
    ntaLine: raw.ntaLine ?? raw.nta_line ?? null,
    blueLine: raw.blueLine ?? null,
    whiteLine: raw.whiteLine ?? null,
    defaultDeductible: raw.defaultDeductible ?? null,
    apportionmentCommon: Boolean(raw.apportionmentCommon ?? false),
    isCogs: Boolean(raw.isCogs ?? code === '501'),
    isSystem: Boolean(raw.isSystem ?? raw.is_system ?? false),
    isOwnerAccount: Boolean(raw.isOwnerAccount ?? ['105', '205', '301'].includes(code)),
    isFixedAsset: Boolean(raw.isFixedAsset ?? ['111', '112', '113'].includes(code)),
    bsLine: raw.bsLine ?? null,
    plLine: raw.plLine ?? null,
    usuarioId: raw.usuarioId ?? raw.usuario_id ?? null,
  };
}

/**
 * Converts an NTA 2-digit expense code ('01'..'18', or numeric 1..18)
 * to a ledger account code ('601'..'618').
 * If an already-mapped '601'..'618' code is passed, returns it directly.
 */
export function ntaCodeToAccountCode(code) {
  if (code === null || code === undefined || code === '') return null;
  const raw = String(code).trim();
  if (NTA_TO_ACCOUNT_CODE.has(raw)) return NTA_TO_ACCOUNT_CODE.get(raw);
  if (/^\d{1,2}$/.test(raw)) {
    const padded = raw.padStart(2, '0');
    return NTA_TO_ACCOUNT_CODE.get(padded) || null;
  }
  if (ACCOUNT_TO_NTA_CODE.has(raw)) return raw;
  return null;
}

/**
 * Converts a ledger expense account code ('601'..'618') back to its
 * 2-digit NTA expense code ('01'..'18'). Returns null for non-NTA accounts.
 */
export function accountCodeToNtaCode(acctCode) {
  if (acctCode === null || acctCode === undefined || acctCode === '') return null;
  return ACCOUNT_TO_NTA_CODE.get(String(acctCode).trim()) || null;
}

/**
 * Merges SYSTEM_ACCOUNTS with user-defined custom accounts (from DB/localStorage).
 * System accounts retain their structural accountGroup/normalSide so B/S invariants
 * can never be corrupted; custom accounts with unique codes are appended cleanly.
 */
export function mergeWithCustomAccounts(customAccounts = []) {
  const merged = new Map();
  for (const acct of SYSTEM_ACCOUNTS) {
    merged.set(acct.code, { ...acct });
  }
  if (!Array.isArray(customAccounts)) {
    return Array.from(merged.values()).sort((a, b) => a.code.localeCompare(b.code, 'en'));
  }

  for (const raw of customAccounts) {
    const norm = normalizeAccountRecord(raw);
    if (!norm) continue;
    if (SYSTEM_ACCOUNT_MAP.has(norm.code)) {
      const sys = merged.get(norm.code);
      merged.set(norm.code, {
        ...sys,
        nameJp: norm.nameJp || sys.nameJp,
        defaultTaxClass: norm.defaultTaxClass || sys.defaultTaxClass,
      });
    } else {
      merged.set(norm.code, { ...norm, isSystem: false });
    }
  }

  return Array.from(merged.values()).sort((a, b) => a.code.localeCompare(b.code, 'en'));
}

/**
 * Looks up a single account by code (checking merged custom accounts if provided).
 */
export function getAccountByCode(code, customAccounts = []) {
  const key = String(code || '').trim();
  if (!key) return null;
  if (Array.isArray(customAccounts) && customAccounts.length > 0) {
    const list = mergeWithCustomAccounts(customAccounts);
    return list.find((a) => a.code === key) || null;
  }
  return SYSTEM_ACCOUNT_MAP.get(key) || null;
}

/**
 * Groups accounts by accountGroup: { asset, liability, equity, revenue, expense }.
 * Accepts either custom accounts to merge with SYSTEM_ACCOUNTS, or a full merged list.
 */
export function getAccountsByGroup(customAccounts = []) {
  const list = mergeWithCustomAccounts(customAccounts);
  const grouped = {
    asset: [],
    liability: [],
    equity: [],
    revenue: [],
    expense: [],
  };
  for (const acct of list) {
    if (grouped[acct.accountGroup]) {
      grouped[acct.accountGroup].push(acct);
    }
  }
  return grouped;
}
