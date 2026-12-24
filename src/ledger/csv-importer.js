/**
 * CSV Importer for Japanese Banks & Credit Cards (V3 — AIスマート取引取込)
 * Pure, zero-DOM ESM module: UTF-8 / Shift-JIS decoding, RFC-4180 parser,
 * preset detection, normalization, and SHA-256 deduplication fingerprints.
 */

import { toFiniteNumber } from '../tax/rules-jp.js';

// ─── Pure-JS SHA-256 (FIPS 180-4) for sync & non-HTTPS environments ───

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value, shift) {
  return (value >>> shift) | (value << (32 - shift));
}

function sha256HexSync(input) {
  const bytes = new TextEncoder().encode(String(input ?? ''));
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(v => v.toString(16).padStart(8, '0'))
    .join('');
}

function buildCanonicalFingerprintPayload(tx = {}) {
  const txDate = String(tx.txDate ?? tx.tx_date ?? '').trim().slice(0, 10);
  const amount = Math.abs(Math.round(toFiniteNumber(tx.amount, 0)));
  const direction = String(tx.direction || 'out').toLowerCase() === 'in' ? 'in' : 'out';
  const desc = String(tx.rawDescription ?? tx.raw_description ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const sourceType = String(tx.sourceType ?? tx.source_type ?? 'bank').trim().toLowerCase();
  const seqSuffix = tx.occurrenceIndex !== undefined && tx.occurrenceIndex !== null
    ? `#${tx.occurrenceIndex}`
    : '';
  return `${txDate}|${direction}|${amount}|${sourceType}|${desc}${seqSuffix}`;
}

/**
 * Computes SHA-256 hex digest for deduplication.
 * Uses WebCrypto (`crypto.subtle.digest`) when available, with identical pure-JS fallback.
 *
 * @param {object} tx - { txDate, rawDescription, amount, direction, sourceType, occurrenceIndex? }
 * @returns {Promise<string>} 64-char lowercase hex SHA-256 digest
 */
export async function computeFingerprint(tx) {
  const payload = buildCanonicalFingerprintPayload(tx);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle?.digest) {
    try {
      const encoded = new TextEncoder().encode(payload);
      const buf = await globalThis.crypto.subtle.digest('SHA-256', encoded);
      const view = new Uint8Array(buf);
      let hex = '';
      for (let i = 0; i < view.length; i++) {
        hex += view[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch {
      // Fall through to pure-JS SHA-256 (e.g., restricted context)
    }
  }
  return sha256HexSync(payload);
}

// ─── 1. Encoding Detection & Decoding (UTF-8 / Shift-JIS) ───

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (typeof input === 'string') {
    return new TextEncoder().encode(input);
  }
  throw new TypeError('decodeCsvBuffer expects an ArrayBuffer, TypedArray, or string.');
}

function hasUtf8Bom(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function stripLeadingBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function normalizeEncodingHint(hint) {
  const h = String(hint || 'auto').trim().toLowerCase();
  if (!h || h === 'auto') return 'auto';
  if (['utf-8', 'utf8'].includes(h)) return 'utf-8';
  if (['shift-jis', 'shift_jis', 'sjis', 'windows-31j', 'cp932', 'ms932'].includes(h)) {
    return 'shift-jis';
  }
  return h;
}

function decodeShiftJis(bytes) {
  try {
    return new TextDecoder('shift-jis').decode(bytes);
  } catch {
    return new TextDecoder('windows-31j').decode(bytes);
  }
}

function countMojibakeSignals(text) {
  const replacements = (text.match(/\uFFFD/g) || []).length;
  // Common UTF-8-as-SJIS or SJIS-as-UTF8 half-width/control garbage markers
  const controls = (text.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g) || []).length;
  return replacements * 5 + controls * 3;
}

function countJapaneseChars(text) {
  const matches = text.match(/[\u3040-\u30FF\u3400-\u9FFF]/g);
  return matches ? matches.length : 0;
}

/**
 * Decodes a CSV binary buffer into text, handling UTF-8 (stripping BOM)
 * and Shift-JIS (common in Japanese banks & credit cards).
 *
 * @param {ArrayBuffer|Uint8Array} arrayBuffer
 * @param {'auto'|'utf-8'|'shift-jis'} [hintEncoding='auto']
 * @returns {{ text: string, encoding: string, bomStripped: boolean }}
 */
export function decodeCsvBuffer(arrayBuffer, hintEncoding = 'auto') {
  const bytes = toUint8Array(arrayBuffer);
  const hint = normalizeEncodingHint(hintEncoding);
  const bom = hasUtf8Bom(bytes);

  if (hint === 'utf-8') {
    const raw = new TextDecoder('utf-8').decode(bytes);
    return {
      text: stripLeadingBom(raw),
      encoding: 'utf-8',
      bomStripped: bom || raw.charCodeAt(0) === 0xfeff,
    };
  }

  if (hint === 'shift-jis') {
    const raw = decodeShiftJis(bytes);
    return {
      text: stripLeadingBom(raw),
      encoding: 'shift-jis',
      bomStripped: raw.charCodeAt(0) === 0xfeff,
    };
  }

  // Auto-detect
  if (bom) {
    const raw = new TextDecoder('utf-8').decode(bytes);
    return { text: stripLeadingBom(raw), encoding: 'utf-8', bomStripped: true };
  }

  // Strict UTF-8 check: Shift-JIS Japanese bytes almost always fail fatal UTF-8 validation.
  try {
    const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const cleaned = stripLeadingBom(utf8Text);
    const utf8Signals = countMojibakeSignals(cleaned);
    if (utf8Signals === 0) {
      return {
        text: cleaned,
        encoding: 'utf-8',
        bomStripped: utf8Text.charCodeAt(0) === 0xfeff,
      };
    }

    // Fallback check against Shift-JIS when suspicious markers appear
    const sjisText = stripLeadingBom(decodeShiftJis(bytes));
    if (countMojibakeSignals(sjisText) < utf8Signals && countJapaneseChars(sjisText) >= countJapaneseChars(cleaned)) {
      return { text: sjisText, encoding: 'shift-jis', bomStripped: false };
    }
    return {
      text: cleaned,
      encoding: 'utf-8',
      bomStripped: utf8Text.charCodeAt(0) === 0xfeff,
    };
  } catch {
    // Invalid UTF-8 byte sequence -> decode as Shift-JIS
    const sjisText = stripLeadingBom(decodeShiftJis(bytes));
    return {
      text: sjisText,
      encoding: 'shift-jis',
      bomStripped: false,
    };
  }
}

// ─── 2. RFC-4180 CSV Parser ───

/**
 * Parses RFC-4180 CSV text into a 2D array of strings.
 * Properly handles quoted commas, escaped double quotes (""), embedded newlines, and CRLF/LF/CR.
 *
 * @param {string} text
 * @param {string} [delimiter=',']
 * @returns {string[][]}
 */
export function parseCsvRows(text, delimiter = ',') {
  const src = stripLeadingBom(String(text ?? ''));
  if (!src) return [];

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];

    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  // Push final field/row if non-empty trailing content exists
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Remove completely blank trailing rows (common with ending newline)
  while (rows.length > 0 && rows[rows.length - 1].every(cell => cell.trim() === '')) {
    rows.pop();
  }

  return rows;
}

// ─── 3. Presets & Header Auto-Detection ───

export const CSV_PRESETS = {
  rakuten_card: {
    id: 'rakuten_card',
    label: 'Rakuten Card (楽天カード)',
    sourceType: 'card',
    defaultDirection: 'out',
    defaultEncoding: 'utf-8',
    signatureHeaders: ['利用日', '利用店名・商品名', '利用金額'],
    columns: {
      date: ['利用日'],
      description: ['利用店名・商品名', '利用店名'],
      amount: ['利用金額', '支払総額'],
      outAmount: [],
      inAmount: [],
    },
  },
  mufg_bank: {
    id: 'mufg_bank',
    label: 'MUFG Bank (三菱UFJ銀行)',
    sourceType: 'bank',
    defaultDirection: null,
    defaultEncoding: 'shift-jis',
    signatureHeaders: ['日付', '摘要', '支払い金額', '預かり金額'],
    columns: {
      date: ['日付', 'お取引日'],
      description: ['摘要内容', '摘要'],
      outAmount: ['支払い金額', '出金金額', '支払金額'],
      inAmount: ['預かり金額', '入金金額', '預入金額'],
      amount: ['金額'],
    },
  },
  smbc_bank: {
    id: 'smbc_bank',
    label: 'SMBC Bank (三井住友銀行)',
    sourceType: 'bank',
    defaultDirection: null,
    defaultEncoding: 'shift-jis',
    signatureHeaders: ['年月日', 'お引出し', 'お預入れ', 'お取り扱い内容'],
    columns: {
      date: ['年月日', '取引日'],
      description: ['お取り扱い内容', '摘要', '内容'],
      outAmount: ['お引出し', '出金'],
      inAmount: ['お預入れ', '入金'],
      amount: ['金額'],
    },
  },
  paypay: {
    id: 'paypay',
    label: 'PayPay',
    sourceType: 'paypay',
    defaultDirection: null,
    defaultEncoding: 'utf-8',
    signatureHeaders: ['取引日', '出金金額（円）', '入金金額（円）', '取引先'],
    columns: {
      date: ['取引日', '日時'],
      description: ['取引先', '取引内容'],
      outAmount: ['出金金額（円）', '出金金額(円)', '出金'],
      inAmount: ['入金金額（円）', '入金金額(円)', '入金'],
      amount: ['金額'],
    },
  },
  yucho_bank: {
    id: 'yucho_bank',
    label: 'Japan Post Bank (ゆうちょ銀行)',
    sourceType: 'bank',
    defaultDirection: null,
    defaultEncoding: 'shift-jis',
    signatureHeaders: ['取引日', '受入金額（円）', '払出金額（円）', '詳細１'],
    columns: {
      date: ['取引日', '取扱日付'],
      description: ['詳細１', '詳細1', '詳細２', '詳細2'],
      outAmount: ['払出金額（円）', '払出金額(円)', '払出金額'],
      inAmount: ['受入金額（円）', '受入金額(円)', '受入金額'],
      amount: ['金額'],
    },
  },
  generic: {
    id: 'generic',
    label: 'Generic CSV',
    sourceType: 'bank',
    defaultDirection: null,
    defaultEncoding: 'auto',
    signatureHeaders: [],
    columns: {
      date: ['取引日', '利用日', '日付', '年月日', 'date', 'data', 'fecha', 'tx_date'],
      description: ['利用店名・商品名', 'お取り扱い内容', '摘要内容', '摘要', '詳細１', '取引先', '取引内容', '内容', 'メモ', 'description', 'descricao', 'descrição', 'merchant', 'vendor', 'desc'],
      outAmount: ['支払い金額', '支払金額', 'お引出し', '出金金額（円）', '出金金額(円)', '出金金額', '出金', '払出金額（円）', '払出金額(円)', '払出金額', 'debit', 'withdrawal', 'out', 'expense'],
      inAmount: ['預かり金額', '預入金額', 'お預入れ', '入金金額（円）', '入金金額(円)', '入金金額', '入金', '受入金額（円）', '受入金額(円)', '受入金額', 'credit', 'deposit', 'in', 'income'],
      amount: ['利用金額', '支払総額', '金額（円）', '金額(円)', '金額', 'amount', 'valor', 'value', 'total'],
    },
  },
};

function normalizeHeaderToken(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .trim()
    .toLowerCase();
}

function findColumnIndex(headersNorm, candidates = []) {
  for (const cand of candidates) {
    const normCand = normalizeHeaderToken(cand);
    const exactIdx = headersNorm.findIndex(h => h === normCand);
    if (exactIdx !== -1) return exactIdx;
  }
  for (const cand of candidates) {
    const normCand = normalizeHeaderToken(cand);
    if (!normCand) continue;
    const partialIdx = headersNorm.findIndex(h => h.includes(normCand));
    if (partialIdx !== -1) return partialIdx;
  }
  return -1;
}

function buildMappingFromPreset(headers, preset) {
  const headersNorm = headers.map(normalizeHeaderToken);
  const dateIdx = findColumnIndex(headersNorm, preset.columns.date);
  const descIdx = findColumnIndex(headersNorm, preset.columns.description);
  const outIdx = findColumnIndex(headersNorm, preset.columns.outAmount);
  const inIdx = findColumnIndex(headersNorm, preset.columns.inAmount);
  const amountIdx = findColumnIndex(headersNorm, preset.columns.amount);

  // For PayPay / Yuucho / MUFG, support combining secondary description columns if present
  const descExtraIndexes = [];
  if (preset.id === 'mufg_bank') {
    const baseIdx = findColumnIndex(headersNorm, ['摘要']);
    const detailIdx = findColumnIndex(headersNorm, ['摘要内容']);
    if (baseIdx !== -1 && detailIdx !== -1 && baseIdx !== detailIdx) {
      descExtraIndexes.push(baseIdx);
    }
  } else if (preset.id === 'paypay') {
    const actionIdx = findColumnIndex(headersNorm, ['取引内容']);
    if (actionIdx !== -1 && actionIdx !== descIdx) descExtraIndexes.push(actionIdx);
  } else if (preset.id === 'yucho_bank') {
    const detail2Idx = findColumnIndex(headersNorm, ['詳細２', '詳細2']);
    if (detail2Idx !== -1 && detail2Idx !== descIdx) descExtraIndexes.push(detail2Idx);
  }

  return {
    dateIndex: dateIdx,
    descriptionIndex: descIdx,
    descriptionExtraIndexes: descExtraIndexes,
    outAmountIndex: outIdx,
    inAmountIndex: inIdx,
    amountIndex: amountIdx,
    sourceType: preset.sourceType,
    defaultDirection: preset.defaultDirection,
  };
}

/**
 * Detects the best matching CSV preset from header strings.
 *
 * @param {string[]} headers
 * @returns {{ presetId: string, preset: object, confidence: number, mapping: object }}
 */
export function detectCsvPreset(headers = []) {
  const headersNorm = (Array.isArray(headers) ? headers : []).map(normalizeHeaderToken);
  let bestPreset = CSV_PRESETS.generic;
  let bestScore = 0;

  for (const preset of Object.values(CSV_PRESETS)) {
    if (preset.id === 'generic' || preset.signatureHeaders.length === 0) continue;
    let hits = 0;
    for (const sig of preset.signatureHeaders) {
      const normSig = normalizeHeaderToken(sig);
      if (headersNorm.some(h => h === normSig || (normSig.length >= 2 && h.includes(normSig)))) {
        hits++;
      }
    }
    const score = hits / preset.signatureHeaders.length;
    // Require strong match (at least 2 signature headers and >= 0.5 coverage)
    if (hits >= 2 && score > bestScore) {
      bestScore = score;
      bestPreset = preset;
    }
  }

  const mapping = buildMappingFromPreset(headers, bestPreset);
  const confidence = bestPreset.id === 'generic'
    ? (mapping.dateIndex !== -1 && (mapping.amountIndex !== -1 || mapping.outAmountIndex !== -1 || mapping.inAmountIndex !== -1) ? 0.5 : 0.1)
    : Number(Math.min(1, bestScore).toFixed(2));

  return {
    presetId: bestPreset.id,
    preset: bestPreset,
    confidence,
    mapping,
  };
}

// ─── 4. Date / Amount Parsing & Row Normalization ───

function parseJapaneseDate(raw) {
  const s = String(raw ?? '')
    .normalize('NFKC')
    .trim();
  if (!s) return null;

  // ISO or slashed/dotted date: YYYY/MM/DD, YYYY-MM-DD, YYYY.MM.DD (optionally with time)
  let m = s.match(/^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
  if (m) {
    const yyyy = m[1];
    const mm = m[2].padStart(2, '0');
    const dd = m[3].padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  // Compact YYYYMMDD
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) {
    return `${m[1]}-${m[2]}-${m[3]}`;
  }

  // Reiwa era date: R8.12.01 / 令和8年12月1日
  m = s.match(/^(?:令和|R)(\d{1,2})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/i);
  if (m) {
    const yyyy = String(2018 + Number(m[1]));
    const mm = m[2].padStart(2, '0');
    const dd = m[3].padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  return null;
}

function parseYenAmount(raw) {
  const cleaned = String(raw ?? '')
    .normalize('NFKC')
    .replace(/[¥￥円,\s]/g, '')
    .replace(/^[+＋]/, '')
    .trim();
  if (!cleaned || cleaned === '-') return null;

  const isNegative = /^[-▲△]/.test(cleaned) || /^\(.*\)$/.test(cleaned);
  const numStr = cleaned.replace(/^[-▲△(]+|[)]+$/g, '');
  if (!numStr || !/^\d+(?:\.\d+)?$/.test(numStr)) return null;

  const value = Math.round(Number(numStr));
  if (!Number.isFinite(value)) return null;
  return isNegative ? -value : value;
}

function resolveFieldIndex(headers, spec, fallbackIdx = -1) {
  if (typeof spec === 'number') return spec;
  if (typeof spec === 'string' && Array.isArray(headers) && headers.length > 0) {
    const normSpec = normalizeHeaderToken(spec);
    const idx = headers.findIndex(h => normalizeHeaderToken(h) === normSpec);
    if (idx !== -1) return idx;
  }
  return fallbackIdx;
}

/**
 * Normalizes parsed CSV rows into standard transaction objects with SHA-256 fingerprints.
 *
 * @param {string[][]} rows - Output of `parseCsvRows()`
 * @param {object} [mapping] - Column mapping (index or header name); auto-detected if omitted
 * @param {object} [opts] - `{ hasHeader = true, headerRowIndex = 0, sourceType, defaultDirection, skipZero = true }`
 * @returns {Array<{ txDate: string, rawDescription: string, amount: number, direction: 'in'|'out', sourceType: string, fingerprint: string, lineNo: number }>}
 */
export function normalizeTransactions(rows = [], mapping = null, opts = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];

  const hasHeader = opts.hasHeader !== false;
  const headerRowIndex = toFiniteNumber(opts.headerRowIndex, 0);
  const headers = hasHeader && rows[headerRowIndex] ? rows[headerRowIndex] : [];
  const dataRows = hasHeader ? rows.slice(headerRowIndex + 1) : rows;
  const auto = !mapping && hasHeader ? detectCsvPreset(headers) : null;
  const map = mapping || auto?.mapping || {};

  const dateIdx = resolveFieldIndex(headers, map.dateIndex ?? map.date, 0);
  const descIdx = resolveFieldIndex(headers, map.descriptionIndex ?? map.description, 1);
  const extraDescIndexes = Array.isArray(map.descriptionExtraIndexes)
    ? map.descriptionExtraIndexes.filter(i => typeof i === 'number' && i >= 0)
    : [];
  const outIdx = resolveFieldIndex(headers, map.outAmountIndex ?? map.outAmount, -1);
  const inIdx = resolveFieldIndex(headers, map.inAmountIndex ?? map.inAmount, -1);
  const amountIdx = resolveFieldIndex(headers, map.amountIndex ?? map.amount, -1);

  const sourceType = String(opts.sourceType ?? map.sourceType ?? auto?.preset?.sourceType ?? 'bank').toLowerCase();
  const defaultDirection = opts.defaultDirection ?? map.defaultDirection ?? auto?.preset?.defaultDirection ?? null;
  const skipZero = opts.skipZero !== false;

  const seenFingerprints = new Map();
  const results = [];

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    if (!Array.isArray(row) || row.every(c => String(c ?? '').trim() === '')) continue;

    const txDate = parseJapaneseDate(row[dateIdx]);
    if (!txDate) continue;

    const descParts = [];
    for (const exIdx of extraDescIndexes) {
      const part = String(row[exIdx] ?? '').trim();
      if (part) descParts.push(part);
    }
    const primaryDesc = descIdx >= 0 ? String(row[descIdx] ?? '').trim() : '';
    if (primaryDesc && !descParts.includes(primaryDesc)) descParts.push(primaryDesc);
    const rawDescription = descParts.join(' ').replace(/\s+/g, ' ').trim();

    let amount = 0;
    let direction = 'out';

    const outVal = outIdx >= 0 ? parseYenAmount(row[outIdx]) : null;
    const inVal = inIdx >= 0 ? parseYenAmount(row[inIdx]) : null;

    if (outVal !== null && Math.abs(outVal) > 0) {
      amount = Math.abs(outVal);
      // Negative value in an outgoing column represents a refund/reversal
      direction = outVal < 0 ? 'in' : 'out';
    } else if (inVal !== null && Math.abs(inVal) > 0) {
      amount = Math.abs(inVal);
      direction = inVal < 0 ? 'out' : 'in';
    } else if (amountIdx >= 0) {
      const rawAmt = parseYenAmount(row[amountIdx]);
      if (rawAmt === null) continue;
      if (defaultDirection === 'out' || defaultDirection === 'in') {
        amount = Math.abs(rawAmt);
        // Refunds on cards appear as negative amounts -> flip direction
        direction = rawAmt < 0 ? (defaultDirection === 'out' ? 'in' : 'out') : defaultDirection;
      } else {
        amount = Math.abs(rawAmt);
        direction = rawAmt < 0 ? 'out' : 'in';
      }
    } else {
      continue;
    }

    if (skipZero && amount <= 0) continue;

    const baseTx = { txDate, rawDescription, amount, direction, sourceType };
    const basePayload = buildCanonicalFingerprintPayload(baseTx);
    const count = seenFingerprints.get(basePayload) || 0;
    seenFingerprints.set(basePayload, count + 1);

    const fingerprint = sha256HexSync(
      count === 0 ? basePayload : buildCanonicalFingerprintPayload({ ...baseTx, occurrenceIndex: count })
    );

    results.push({
      txDate,
      rawDescription,
      amount,
      direction,
      sourceType,
      fingerprint,
      lineNo: (hasHeader ? headerRowIndex + 1 : 0) + i + 1,
    });
  }

  return results;
}
