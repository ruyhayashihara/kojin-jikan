/**
 * Yayoi Accounting 25-Column Journal CSV Exporter (V3 — 弥生会計インポート形式)
 * Pure, zero-DOM ESM module compliant with RFC-4180 quoting and Yayoi 25-col layout.
 */

import { NTA_EXPENSE_ACCOUNTS, toFiniteNumber } from '../tax/rules-jp.js';

export const YAYOI_CSV_HEADERS = [
  '識別フラグ',
  '伝票No.',
  '決算',
  '取引日付',
  '借方勘定科目',
  '借方補助科目',
  '借方部門',
  '借方税区分',
  '借方金額',
  '借方税金額',
  '貸方勘定科目',
  '貸方補助科目',
  '貸方部門',
  '貸方税区分',
  '貸方金額',
  '貸方税金額',
  '摘要',
  '番号',
  '期日',
  'タイプ',
  '生成元',
  '仕訳メモ',
  '付箋1',
  '付箋2',
  '調整',
];

// Default Japanese account names aligned with `chart-of-accounts.js` (used if caller omits `accounts`)
const BUILTIN_ACCOUNT_NAMES_JP = {
  '101': '現金',
  '102': '普通預金',
  '103': '売掛金',
  '104': '棚卸資産',
  '105': '事業主貸',
  '111': '工具器具備品',
  '112': '車両運搬具',
  '113': '建物',
  '201': '買掛金',
  '202': '未払金',
  '203': '借入金',
  '204': '預り金',
  '205': '事業主借',
  '301': '元入金',
  '401': '売上高',
  '402': '雑収入',
  '403': '家事消費',
  '501': '仕入高',
  ...Object.fromEntries(
    NTA_EXPENSE_ACCOUNTS.map(a => [String(600 + Number(a.code)), a.jp])
  ),
};

const YAYOI_TAX_CLASS_MAP = {
  taxable_10: '課対仕入10%',
  taxable_8: '課対仕入軽8%',
  taxable: '課対仕入10%',
  taxable_purchase_10: '課対仕入10%',
  taxable_purchase_8: '課対仕入軽8%',
  taxable_sales_10: '課税売上10%',
  taxable_sales_8: '課税売上軽8%',
  exempt: '非課仕入',
  exempt_sales: '非課売上',
  exempt_purchase: '非課仕入',
  non_taxable: '対象外',
  out_of_scope: '対象外',
  none: '対象外',
};

function csvQuote(value) {
  const s = String(value ?? '');
  return `"${s.replace(/"/g, '""')}"`;
}

function formatYayoiDate(rawDate) {
  const s = String(rawDate ?? '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.replace(/-/g, '/');
  if (/^\d{4}\/\d{2}\/\d{2}$/.test(s)) return s;
  return s;
}

function resolveAccountNameMap(accounts) {
  const map = { ...BUILTIN_ACCOUNT_NAMES_JP };
  if (Array.isArray(accounts)) {
    for (const acc of accounts) {
      if (!acc) continue;
      const code = String(acc.code ?? '');
      const nameJp = acc.name_jp ?? acc.nameJp ?? acc.jp ?? acc.name ?? '';
      if (code && nameJp) map[code] = String(nameJp);
    }
  } else if (accounts && typeof accounts === 'object') {
    for (const [k, v] of Object.entries(accounts)) {
      if (typeof v === 'string') map[k] = v;
      else if (v && typeof v === 'object') map[k] = v.name_jp ?? v.nameJp ?? v.jp ?? map[k] ?? k;
    }
  }
  return map;
}

function resolveYayoiTaxClass(line, isRevenueSide = false) {
  const raw = String(line?.tax_class ?? line?.taxClass ?? '').trim();
  const rate = toFiniteNumber(line?.tax_rate ?? line?.taxRate, 0);

  if (raw && YAYOI_TAX_CLASS_MAP[raw]) {
    if (isRevenueSide && raw === 'taxable_10') return '課税売上10%';
    if (isRevenueSide && raw === 'taxable_8') return '課税売上軽8%';
    if (isRevenueSide && raw === 'exempt') return '非課売上';
    return YAYOI_TAX_CLASS_MAP[raw];
  }

  // Already a Japanese Yayoi tax label
  if (/[\u3040-\u30FF\u4E00-\u9FFF]/.test(raw)) return raw;

  if (raw === 'taxable' || rate === 0.1 || rate === 10) {
    return isRevenueSide ? '課税売上10%' : '課対仕入10%';
  }
  if (rate === 0.08 || rate === 8) {
    return isRevenueSide ? '課税売上軽8%' : '課対仕入軽8%';
  }
  return '対象外';
}

function getEntryLines(entry) {
  if (Array.isArray(entry?.lines)) return entry.lines;
  if (Array.isArray(entry?.journal_lines)) return entry.journal_lines;
  return [];
}

function buildDescriptionText(entry) {
  const vendor = String(entry?.vendor_name ?? entry?.vendorName ?? '').trim();
  const desc = String(entry?.description ?? '').trim();
  if (vendor && desc && !desc.includes(vendor)) return `${vendor} / ${desc}`;
  return desc || vendor;
}

/**
 * Exports journal entries to 25-column 弥生会計インポート形式 CSV.
 *
 * Single entry (1 debit, 1 credit): flag `2000`, type `0`.
 * Compound entry (multiple debits and/or credits): first row `2111`, middle `2100`, last `2101`, type `3`.
 *
 * @param {object[]} entries - Journal entries with `.lines` (or `.journal_lines`)
 * @param {object[]|object} [accounts] - Chart of accounts for code -> Japanese name lookup
 * @param {object} [opts] - `{ includeBom = true, includeHeader = false, filterReversed = true, generator = 'マイ個人', lineEnding = '\r\n' }`
 * @returns {string}
 */
export function exportYayoiJournalCsv(entries = [], accounts = [], opts = {}) {
  const {
    includeBom = true,
    includeHeader = false,
    filterReversed = true,
    generator = 'マイ個人',
    lineEnding = '\r\n',
  } = opts || {};

  const nameMap = resolveAccountNameMap(accounts);
  const csvRows = [];

  if (includeHeader) {
    csvRows.push(YAYOI_CSV_HEADERS.map(csvQuote).join(','));
  }

  let seqNo = 1;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry) continue;
    const status = String(entry.status || 'posted').toLowerCase();
    if (filterReversed && status === 'reversed') continue;

    const lines = getEntryLines(entry);
    const debits = lines.filter(l => String(l?.side || '').toLowerCase() === 'debit');
    const credits = lines.filter(l => String(l?.side || '').toLowerCase() === 'credit');
    if (debits.length === 0 && credits.length === 0) continue;

    const rowCount = Math.max(debits.length, credits.length);
    const isCompound = rowCount > 1;
    const entryNo = String(entry.entry_no ?? entry.entryNo ?? seqNo);
    const closingMark = entry.is_closing || entry.isClosing ? '決' : '';
    const txDate = formatYayoiDate(entry.tx_date ?? entry.txDate);
    const description = buildDescriptionText(entry);
    const invoiceNo = String(entry.invoice_number ?? entry.invoiceNumber ?? '').trim();
    const memo = String(entry.memo ?? entry.reason ?? '').trim();
    const typeFlag = isCompound ? '3' : '0';

    for (let i = 0; i < rowCount; i++) {
      let idFlag = '2000';
      if (isCompound) {
        if (i === 0) idFlag = '2111';
        else if (i === rowCount - 1) idFlag = '2101';
        else idFlag = '2100';
      }

      const d = debits[i] || null;
      const c = credits[i] || null;

      const dCode = d ? String(d.account_code ?? d.accountCode ?? '') : '';
      const cCode = c ? String(c.account_code ?? c.accountCode ?? '') : '';

      const dName = d ? (nameMap[dCode] || dCode) : '';
      const cName = c ? (nameMap[cCode] || cCode) : '';

      const dIsRev = dCode.startsWith('4');
      const cIsRev = cCode.startsWith('4');

      const dTaxClass = d ? resolveYayoiTaxClass(d, dIsRev) : '';
      const cTaxClass = c ? resolveYayoiTaxClass(c, cIsRev) : '';

      const dAmount = d ? Math.round(toFiniteNumber(d.amount, 0)) : '';
      const cAmount = c ? Math.round(toFiniteNumber(c.amount, 0)) : '';

      const dTaxAmt = d ? (d.tax_amount ?? d.taxAmount ?? '') : '';
      const cTaxAmt = c ? (c.tax_amount ?? c.taxAmount ?? '') : '';

      const rowMemo = memo || (d?.memo || c?.memo || '');

      // Exactly 25 Yayoi columns
      const cols = [
        idFlag,                                 // 1. 識別フラグ
        entryNo,                                // 2. 伝票No.
        closingMark,                            // 3. 決算
        txDate,                                 // 4. 取引日付
        dName,                                  // 5. 借方勘定科目
        d?.sub_account ?? d?.subAccount ?? '',  // 6. 借方補助科目
        d?.department ?? '',                    // 7. 借方部門
        dTaxClass,                              // 8. 借方税区分
        dAmount,                                // 9. 借方金額
        dTaxAmt,                                // 10. 借方税金額
        cName,                                  // 11. 貸方勘定科目
        c?.sub_account ?? c?.subAccount ?? '',  // 12. 貸方補助科目
        c?.department ?? '',                    // 13. 貸方部門
        cTaxClass,                              // 14. 貸方税区分
        cAmount,                                // 15. 貸方金額
        cTaxAmt,                                // 16. 貸方税金額
        description,                            // 17. 摘要
        invoiceNo,                              // 18. 番号
        '',                                     // 19. 期日
        typeFlag,                               // 20. タイプ
        generator,                              // 21. 生成元
        rowMemo,                                // 22. 仕訳メモ
        '0',                                    // 23. 付箋1
        '0',                                    // 24. 付箋2
        'no',                                   // 25. 調整
      ];

      csvRows.push(cols.map(csvQuote).join(','));
    }
    seqNo++;
  }

  const body = csvRows.join(lineEnding);
  return includeBom ? `\uFEFF${body}` : body;
}

/**
 * Wraps CSV text in a downloadable Blob (UTF-8).
 *
 * @param {string} csvText
 * @param {string} [mimeType='text/csv;charset=utf-8']
 * @returns {Blob}
 */
export function buildDownloadableCsvBlob(csvText, mimeType = 'text/csv;charset=utf-8') {
  return new Blob([String(csvText ?? '')], { type: mimeType });
}
