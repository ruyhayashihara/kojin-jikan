/**
 * Merchant Pattern Learning & AI Account Suggestion (V3 — AIスマート取引取込)
 * Pure, zero-DOM ESM module: deterministic local rule matching FIRST (0ms, no API call),
 * rule-based fiscal guardrails SECOND, and optional batched Gemini Flash fallback.
 */

import {
  NTA_EXPENSE_ACCOUNTS,
  classifyReceiptRuleBased,
  toFiniteNumber,
} from '../tax/rules-jp.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const FALLBACK_GEMINI_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-flash-latest',
];
const EXCLUDED_MODEL_TOKENS = ['tts', 'image', 'audio', 'live', 'embedding', 'robotics', 'computer-use', 'native-audio', 'veo', 'imagen', 'omni'];
const MODEL_CACHE_TTL_MS = 30 * 60 * 1000;
const MODEL_DISCOVERY_TIMEOUT_MS = 4000;
const REQUEST_TIMEOUT_MS = 14000;
const FALLBACK_STATUS = new Set([404, 429, 500, 503, 504]);
const MAX_CANDIDATE_MODELS = 5;

let cachedModels = { keyHash: '', expiresAt: 0, models: null };

function quickKeyTag(key) {
  const s = String(key || '');
  return `${s.length}:${s.slice(-6)}`;
}

function parseGeminiVersion(name) {
  const m = name.match(/^gemini-(\d+)(?:\.(\d+))?-flash/);
  if (!m) return 0;
  return Number(m[1]) * 100 + Number(m[2] || 0);
}

function isEligibleFlashModel(name, methods) {
  if (!Array.isArray(methods) || !methods.includes('generateContent')) return false;
  if (!name.startsWith('gemini-') || !name.includes('flash')) return false;
  if (name === 'gemini-2.5-flash-lite') return false;
  if (EXCLUDED_MODEL_TOKENS.some(tok => name.includes(tok))) return false;
  return true;
}

async function discoverLatestGeminiModels(apiKey, fetchImpl = fetch) {
  const tag = quickKeyTag(apiKey);
  const now = Date.now();
  if (cachedModels.models && cachedModels.keyHash === tag && now < cachedModels.expiresAt) {
    return cachedModels.models;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MODEL_DISCOVERY_TIMEOUT_MS);

  try {
    const res = await fetchImpl(`${GEMINI_API_BASE}?pageSize=100`, {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!res.ok) return FALLBACK_GEMINI_MODELS;

    const data = await res.json();
    const rawList = Array.isArray(data?.models) ? data.models : [];
    const available = [...new Set(
      rawList
        .map(item => ({
          name: String(item?.name || '').replace(/^models\//, '').trim(),
          methods: item?.supportedGenerationMethods || [],
        }))
        .filter(item => isEligibleFlashModel(item.name, item.methods))
        .map(item => item.name)
    )];

    if (available.length === 0) return FALLBACK_GEMINI_MODELS;

    const isStableLite = (n) => n.includes('flash-lite') && !n.includes('preview') && !n.includes('-exp') && n !== 'gemini-flash-lite-latest';
    const isStableFlash = (n) => n.includes('flash') && !n.includes('flash-lite') && !n.includes('preview') && !n.includes('-exp') && n !== 'gemini-flash-latest';

    const liteStable = available.filter(isStableLite).sort((a, b) => parseGeminiVersion(b) - parseGeminiVersion(a));
    const flashStable = available.filter(isStableFlash).sort((a, b) => parseGeminiVersion(b) - parseGeminiVersion(a));

    const selected = [];
    const addIfPresent = (name) => {
      if (name && available.includes(name) && !selected.includes(name) && selected.length < MAX_CANDIDATE_MODELS) {
        selected.push(name);
      }
    };

    addIfPresent('gemini-flash-lite-latest');
    if (liteStable[0]) addIfPresent(liteStable[0]);
    addIfPresent('gemini-2.5-flash');
    if (flashStable[0]) addIfPresent(flashStable[0]);
    addIfPresent('gemini-flash-latest');

    for (const extra of [...liteStable, ...flashStable, ...FALLBACK_GEMINI_MODELS]) {
      if (selected.length >= MAX_CANDIDATE_MODELS) break;
      if (!selected.includes(extra)) selected.push(extra);
    }

    cachedModels = { keyHash: tag, expiresAt: now + MODEL_CACHE_TTL_MS, models: selected };
    return selected;
  } catch {
    clearTimeout(timeoutId);
    return FALLBACK_GEMINI_MODELS;
  }
}

function extractTextFromGemini(result) {
  const parts = result?.candidates?.[0]?.content?.parts || [];
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i].text && !parts[i].thought) return parts[i].text;
  }
  for (const part of parts) {
    if (part.text) return part.text;
  }
  return '';
}

function extractJsonArray(text) {
  const clean = String(text || '')
    .replace(/```json\n?/gi, '')
    .replace(/```\n?/g, '')
    .trim();
  const start = clean.indexOf('[');
  const end = clean.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(clean.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// ─── 1. Merchant Pattern Normalization ───

const NOISE_PREFIX_SUFFIX_PATTERNS = [
  /カード利用/g,
  /クレジット利用/g,
  /デビット利用/g,
  /Vデビット/g,
  /口座振替/g,
  /自動引落/g,
  /振込手数料?/g,
  /PAYPAY\s*\*/gi,
  /SQ\s*\*/gi,
  /AMZN\s*\*/gi,
  /STRIPE\s*\*/gi,
  /SP\s*\*/gi,
  /\(カ\)|（カ）|カ\)|カ）/g,
  /\(株\)|（株）|株式会社|㈱/g,
  /\(有\)|（有）|有限会社|㈲/g,
  /\(同\)|（同）|合同会社/g,
  /\(ド\)|\(ユ\)|ド\)|ユ\)/g,
  /\b(?:VISA|MASTER|MASTERCARD|JCB|AMEX|IC)\b/gi,
];

/**
 * Normalizes a raw bank/card transaction description into a stable merchant key.
 * Applies Unicode NFKC (converting half-width katakana `ﾗｸﾃﾝ` -> `ラクテン` and full-width ASCII/digits),
 * uppercases ASCII, and strips dates, reference codes, card noise, and corporate markers.
 *
 * @param {string} rawDescription
 * @returns {string}
 */
export function normalizeMerchantPattern(rawDescription) {
  let s = String(rawDescription ?? '')
    .normalize('NFKC')
    .toUpperCase();

  // Strip dates (YYYY/MM/DD, YYYY-MM-DD, MM/DD, MM.DD, M月D日) and times (HH:MM)
  s = s.replace(/\b\d{4}[\/\-.年]\d{1,2}[\/\-.月]\d{1,2}日?\b/g, ' ');
  s = s.replace(/\b\d{1,2}[\/.]\d{1,2}\b/g, ' ');
  s = s.replace(/\b\d{1,2}月\d{1,2}日\b/g, ' ');
  s = s.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');

  // Strip card/corporate boilerplate noise
  for (const re of NOISE_PREFIX_SUFFIX_PATTERNS) {
    s = s.replace(re, ' ');
  }

  // Strip branch/reference codes (#123, NO.456, standalone 4+ digit sequences)
  s = s.replace(/(?:#|NO\.?)\s*\d+/gi, ' ');
  s = s.replace(/\b\d{4,}\b/g, ' ');
  s = s.replace(/\b\d+号店\b/g, ' ');

  // Clean stray separators and collapse whitespace
  s = s.replace(/[*・._,;:()[\]{}\/\\|]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();

  return s;
}

function getLeadingToken(pattern) {
  const first = String(pattern || '').split(' ')[0] || '';
  return first;
}

function hasSufficientTokenLength(token) {
  if (!token) return false;
  const hasJapanese = /[\u3040-\u30FF\u3400-\u9FFF]/.test(token);
  return hasJapanese ? token.length >= 2 : token.length >= 3;
}

// ─── 2. Deterministic Rule Matching & Confidence Ramp ───

function readRuleField(rule, snake, camel, fallback = null) {
  if (rule[snake] !== undefined && rule[snake] !== null) return rule[snake];
  if (rule[camel] !== undefined && rule[camel] !== null) return rule[camel];
  return fallback;
}

/**
 * Deterministically matches a transaction against saved `merchant_rules`.
 *
 * @param {object} tx - `{ rawDescription | raw_description | description, direction?, sourceType? }`
 * @param {object[]} rules
 * @returns {object|null} Best rule match or `null`
 */
export function matchMerchantRule(tx, rules = []) {
  if (!Array.isArray(rules) || rules.length === 0) return null;

  const rawDesc = tx?.rawDescription ?? tx?.raw_description ?? tx?.description ?? '';
  const txPattern = normalizeMerchantPattern(rawDesc);
  if (!txPattern) return null;
  const txLead = getLeadingToken(txPattern);

  let best = null;

  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    const rawRulePat = readRuleField(rule, 'pattern_normalized', 'patternNormalized', '') ||
      readRuleField(rule, 'vendor_display', 'vendorDisplay', '');
    const rulePat = normalizeMerchantPattern(rawRulePat);
    if (!rulePat) continue;

    const ruleLead = getLeadingToken(rulePat);
    let matchType = null;
    let specificity = 0;

    if (txPattern === rulePat) {
      matchType = 'exact';
      specificity = 4;
    } else if (hasSufficientTokenLength(rulePat) && txPattern.includes(rulePat)) {
      matchType = 'rule_in_tx';
      specificity = 3 + Math.min(0.9, rulePat.length / 40);
    } else if (hasSufficientTokenLength(txPattern) && rulePat.includes(txPattern)) {
      matchType = 'tx_in_rule';
      specificity = 2.5 + Math.min(0.4, txPattern.length / 40);
    } else if (
      hasSufficientTokenLength(txLead) &&
      hasSufficientTokenLength(ruleLead) &&
      txLead === ruleLead
    ) {
      matchType = 'leading_token';
      specificity = 2 + Math.min(0.4, txLead.length / 40);
    }

    if (!matchType) continue;

    const hitCount = Math.max(1, toFiniteNumber(readRuleField(rule, 'hit_count', 'hitCount', 1), 1));
    const confidence = Math.min(
      0.99,
      Math.max(0.5, toFiniteNumber(readRuleField(rule, 'confidence', 'confidence', 0.75), 0.75))
    );
    const score = specificity * 10 + confidence * 2 + Math.min(hitCount, 50) * 0.05;

    if (!best || score > best.score) {
      const accountCode = String(readRuleField(rule, 'account_code', 'accountCode', '616'));
      const counterAccountCode = readRuleField(rule, 'counter_account_code', 'counterAccountCode', null);
      const taxClass = readRuleField(rule, 'tax_class', 'taxClass', 'taxable_10');
      const apportionmentRatio = readRuleField(rule, 'apportionment_ratio', 'apportionmentRatio', 1);
      const deductibleStatus = readRuleField(rule, 'deductible_status', 'deductibleStatus', 'deductible');

      best = {
        rule,
        matchType,
        score: Number(score.toFixed(3)),
        suggestion: {
          accountCode,
          counterAccountCode,
          taxClass,
          apportionmentRatio: toFiniteNumber(apportionmentRatio, 1),
          deductibleStatus,
          confidence,
          hitCount,
          matchSource: 'rule',
          patternNormalized: rulePat,
          reason: `Matched learned rule "${rulePat}" (${matchType}, hits: ${hitCount})`,
        },
      };
    }
  }

  return best;
}

function calcConfidenceRamp(hitCount) {
  const hits = Math.max(1, Math.round(toFiniteNumber(hitCount, 1)));
  // Smooth ramp from 0.75 (hit 1) up to 0.99 (hit 8+)
  const table = [0.75, 0.82, 0.87, 0.91, 0.94, 0.96, 0.98, 0.99];
  return hits <= table.length ? table[hits - 1] : 0.99;
}

/**
 * Creates a new learned merchant rule or increments an existing one (`hit_count + 1`, confidence `0.75 -> 0.99`).
 * Returns a new immutable array without mutating `existingRules`.
 *
 * @param {object[]} existingRules
 * @param {object} input
 * @returns {{ rules: object[], rule: object, isNew: boolean }}
 */
export function buildOrUpdateMerchantRule(existingRules = [], input = {}) {
  const list = Array.isArray(existingRules) ? [...existingRules] : [];
  const rawDescription = input.rawDescription ?? input.raw_description ?? input.vendorDisplay ?? '';
  const patternNormalized = normalizeMerchantPattern(rawDescription);
  if (!patternNormalized) {
    throw new Error('Cannot build merchant rule from empty description.');
  }

  const accountCode = String(input.accountCode ?? input.account_code ?? '616');
  const counterAccountCode = input.counterAccountCode ?? input.counter_account_code ?? null;
  const taxClass = String(input.taxClass ?? input.tax_class ?? 'taxable_10');
  const rawRatio = input.apportionmentRatio ?? input.apportionment_ratio;
  const apportionmentRatio = (rawRatio === null || rawRatio === undefined || rawRatio === '')
    ? 1
    : Math.min(1, Math.max(0, toFiniteNumber(rawRatio, 1)));
  const deductibleStatus = String(input.deductibleStatus ?? input.deductible_status ?? 'deductible');
  const vendorDisplay = String(input.vendorDisplay ?? input.vendor_display ?? rawDescription).trim() || patternNormalized;
  const nowIso = new Date().toISOString();

  const existingIdx = list.findIndex(r => {
    const p = normalizeMerchantPattern(readRuleField(r, 'pattern_normalized', 'patternNormalized', ''));
    return p === patternNormalized;
  });

  if (existingIdx !== -1) {
    const prev = list[existingIdx];
    const nextHitCount = Math.max(1, toFiniteNumber(readRuleField(prev, 'hit_count', 'hitCount', 1), 1)) + 1;
    const nextConfidence = calcConfidenceRamp(nextHitCount);
    const updated = {
      ...prev,
      pattern_normalized: patternNormalized,
      vendor_display: vendorDisplay,
      account_code: accountCode,
      counter_account_code: counterAccountCode,
      tax_class: taxClass,
      apportionment_ratio: apportionmentRatio,
      deductible_status: deductibleStatus,
      hit_count: nextHitCount,
      confidence: nextConfidence,
      last_used_at: nowIso,
    };
    list[existingIdx] = updated;
    return { rules: list, rule: updated, isNew: false };
  }

  const created = {
    pattern_normalized: patternNormalized,
    vendor_display: vendorDisplay,
    account_code: accountCode,
    counter_account_code: counterAccountCode,
    tax_class: taxClass,
    apportionment_ratio: apportionmentRatio,
    deductible_status: deductibleStatus,
    hit_count: 1,
    confidence: calcConfidenceRamp(1),
    last_used_at: nowIso,
  };
  list.push(created);
  return { rules: list, rule: created, isNew: true };
}

// ─── 3. Deterministic Pre-Check + Optional Batched Gemini Flash Fallback ───

function ntaCodeToLedgerCode(ntaCode) {
  const num = Number(String(ntaCode || '').trim());
  if (!Number.isFinite(num) || num < 1 || num > 18) return '616';
  return String(600 + num);
}

const QUICK_VENDOR_KEYWORDS = [
  { accountCode: '604', taxClass: 'taxable_10', keywords: ['JR', 'SUICA', 'PASMO', 'ICOCA', 'メトロ', '地下鉄', '電車', 'タクシー', 'GOタクシー', 'UBER', '新幹線', 'ETC', '高速', 'JAL', 'ANA', 'ホテル'] },
  { accountCode: '605', taxClass: 'taxable_10', keywords: ['NTT', 'DOCOMO', 'ドコモ', 'KDDI', 'AU ', 'SOFTBANK', 'ソフトバンク', '楽天モバイル', 'AWS', 'GOOGLE', 'GITHUB', 'SLACK', 'ZOOM', 'OPENAI', 'CLOUD', 'ドメイン', 'サーバー'] },
  { accountCode: '603', taxClass: 'taxable_10', keywords: ['東京電力', '関西電力', '中部電力', '電力', '電気料金', '東京ガス', '大阪ガス', 'ガス料金', '水道局', '水道料金'] },
  { accountCode: '602', taxClass: 'taxable_10', keywords: ['ヤマト', '佐川', '日本郵便', 'ゆうパック', 'クロネコ', '郵便'] },
  { accountCode: '614', taxClass: 'non_taxable', keywords: ['家賃', '賃料', '駐車場'] },
  { accountCode: '610', taxClass: 'taxable_10', keywords: ['AMAZON', 'アマゾン', 'ヨドバシ', 'ビックカメラ', 'モノタロウ', 'ASKUL', 'アスクル', 'ダイソー', 'セリア', '文具'] },
  { accountCode: '606', taxClass: 'taxable_10', keywords: ['META ADS', 'FACEBOOK ADS', 'GOOGLE ADS', '広告'] },
];

function applyDeterministicKeywordCheck(tx) {
  const direction = String(tx?.direction || 'out').toLowerCase() === 'in' ? 'in' : 'out';
  const rawDesc = String(tx?.rawDescription ?? tx?.raw_description ?? '');
  const norm = normalizeMerchantPattern(rawDesc);

  if (direction === 'in') {
    return null; // Let AI or manual handle income vs refund vs owner deposit
  }

  // First check FY2026 statutory non-deductible guardrails (taxes, fines, IC charge, social insurance, medical)
  const check = classifyReceiptRuleBased({
    vendor_name: rawDesc,
    description: rawDesc,
  });

  if (check.matched && check.deductibleStatus === 'non_deductible') {
    return {
      accountCode: '105', // 事業主貸 — strictly never deduct!
      counterAccountCode: null,
      taxClass: 'out_of_scope',
      apportionmentRatio: 0,
      deductibleStatus: 'non_deductible',
      confidence: 0.92,
      hitCount: 0,
      matchSource: 'rule',
      reason: check.reason || 'Non-deductible guardrail -> 事業主貸',
    };
  }

  if (check.matched && check.rule === 'deductible_business_tax') {
    return {
      accountCode: '601', // 租税公課
      counterAccountCode: null,
      taxClass: 'out_of_scope',
      apportionmentRatio: check.deductibleStatus === 'partial_apportionment_required' ? 0.5 : 1,
      deductibleStatus: check.deductibleStatus || 'deductible',
      confidence: 0.85,
      hitCount: 0,
      matchSource: 'rule',
      reason: check.reason,
    };
  }

  // Common Japanese vendor keyword heuristic
  const upperRaw = rawDesc.normalize('NFKC').toUpperCase();
  for (const group of QUICK_VENDOR_KEYWORDS) {
    if (group.keywords.some(kw => upperRaw.includes(kw.toUpperCase()) || norm.includes(kw.toUpperCase()))) {
      const isApportionment = ['603', '605', '614'].includes(group.accountCode);
      return {
        accountCode: group.accountCode,
        counterAccountCode: null,
        taxClass: group.taxClass,
        apportionmentRatio: isApportionment ? 0.5 : 1,
        deductibleStatus: isApportionment ? 'partial_apportionment_required' : 'deductible',
        confidence: 0.72,
        hitCount: 0,
        matchSource: 'rule',
        reason: `Keyword heuristic matched ${group.accountCode}`,
      };
    }
  }

  return null;
}

const VALID_SYSTEM_CODES = new Set([
  '101', '102', '103', '104', '105', '111', '112', '113',
  '201', '202', '203', '204', '205',
  '301', '401', '402', '403', '501',
  ...NTA_EXPENSE_ACCOUNTS.map(a => ntaCodeToLedgerCode(a.code)),
]);

async function callGeminiBatchSuggestions(unmatchedItems, { apiKey, locale = 'pt', fetchImpl = fetch }) {
  const accountList = [
    '105=事業主貸 (personal/non-deductible)',
    '205=事業主借 (owner deposit)',
    '401=売上高 (sales revenue)',
    '402=雑収入 (misc income)',
    '501=仕入高 (cost of goods sold)',
    ...NTA_EXPENSE_ACCOUNTS.map(a => `${ntaCodeToLedgerCode(a.code)}=${a.jp}`),
  ].join(', ');

  const payloadItems = unmatchedItems.map(item => ({
    idx: item.idx,
    date: item.tx.txDate,
    dir: item.tx.direction,
    amount: item.tx.amount,
    desc: item.tx.rawDescription,
  }));

  const prompt = `You are a Japanese sole proprietor bookkeeping assistant (青色申告 2026).
Classify each bank/card transaction into the best account code from: ${accountList}.
Rules:
- Outgoing (dir="out") personal taxes (住民税/所得税), health/pension (国保/国民年金), traffic fines, IC card charges, medical bills -> 105 (事業主貸), deductibleStatus="non_deductible".
- Incoming (dir="in") business revenue -> 401; owner personal deposits -> 205; misc/refunds -> 402.
- Mixed household/business accounts (603 水道光熱費, 605 通信費, 608 損害保険料, 614 地代家賃, 615 利子割引料) -> deductibleStatus="partial_apportionment_required".
Respond ONLY with a valid JSON array (no markdown):
[{"idx":0,"accountCode":"604","taxClass":"taxable_10","deductibleStatus":"deductible","confidence":0.8,"reason":"brief reason (${locale})"}]

Transactions:
${JSON.stringify(payloadItems)}`;

  const modelList = await discoverLatestGeminiModels(apiKey, fetchImpl);
  let lastStatus = 0;

  for (const model of modelList) {
    const generationConfig = {
      temperature: 0.1,
      maxOutputTokens: 2048,
      responseMimeType: 'application/json',
    };
    if (model.startsWith('gemini-2.5-')) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const res = await fetchImpl(`${GEMINI_API_BASE}/${model}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        const text = extractTextFromGemini(data);
        return extractJsonArray(text) || [];
      }

      lastStatus = res.status;
      if (!FALLBACK_STATUS.has(lastStatus)) break;
    } catch {
      clearTimeout(timeoutId);
      lastStatus = 504;
      continue;
    }
  }

  return [];
}

/**
 * Suggests account codes for a batch of imported transactions:
 *  1) Local `merchant_rules` FIRST (0ms, zero API calls)
 *  2) Deterministic fiscal guardrails & keyword heuristics
 *  3) Optional batched Gemini Flash fallback (only for unmatched items when `apiKey` or `callAiFn` is supplied)
 *
 * @param {object[]} transactions
 * @param {object[]} rules
 * @param {object} [options] - `{ apiKey, locale = 'pt', fetchImpl, callAiFn, defaultPaymentAccount }`
 * @returns {Promise<{ suggestions: object[], stats: { ruleHits: number, aiHits: number, manualFallbacks: number, aiCalled: boolean } }>}
 */
export async function suggestAccountsForBatch(transactions = [], rules = [], options = {}) {
  const {
    apiKey = null,
    locale = 'pt',
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    callAiFn = null,
    defaultPaymentAccount = null,
  } = options || {};

  const suggestions = new Array(transactions.length);
  const unmatched = [];
  let ruleHits = 0;
  let aiHits = 0;
  let manualFallbacks = 0;
  let aiCalled = false;

  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];
    const sourceCounter = defaultPaymentAccount || (tx.sourceType === 'card' ? '202' : '102');

    // Step 1: Local learned rules (0ms)
    const matched = matchMerchantRule(tx, rules);
    if (matched) {
      suggestions[i] = {
        ...tx,
        ...matched.suggestion,
        counterAccountCode: matched.suggestion.counterAccountCode || sourceCounter,
      };
      ruleHits++;
      continue;
    }

    // Step 2: Deterministic fiscal guardrail / keyword check
    const det = applyDeterministicKeywordCheck(tx);
    if (det) {
      suggestions[i] = {
        ...tx,
        ...det,
        counterAccountCode: det.counterAccountCode || sourceCounter,
      };
      ruleHits++;
      continue;
    }

    unmatched.push({ idx: i, tx, sourceCounter });
  }

  // Step 3: Optional batched AI fallback ONLY for still-unmatched rows
  if (unmatched.length > 0 && (typeof callAiFn === 'function' || (apiKey && fetchImpl))) {
    aiCalled = true;
    let aiRows = [];
    try {
      if (typeof callAiFn === 'function') {
        aiRows = await callAiFn(unmatched.map(u => ({ idx: u.idx, ...u.tx })), { locale }) || [];
      } else {
        aiRows = await callGeminiBatchSuggestions(unmatched, { apiKey, locale, fetchImpl });
      }
    } catch {
      aiRows = [];
    }

    const aiByIdx = new Map();
    for (const row of Array.isArray(aiRows) ? aiRows : []) {
      if (row && Number.isInteger(row.idx)) aiByIdx.set(row.idx, row);
    }

    for (const item of unmatched) {
      const ai = aiByIdx.get(item.idx);
      const code = ai?.accountCode ? String(ai.accountCode) : '';
      if (code && VALID_SYSTEM_CODES.has(code)) {
        suggestions[item.idx] = {
          ...item.tx,
          accountCode: code,
          counterAccountCode: item.sourceCounter,
          taxClass: String(ai.taxClass || (item.tx.direction === 'in' ? 'taxable_sales_10' : 'taxable_10')),
          apportionmentRatio: ['603', '605', '608', '614', '615'].includes(code) ? 0.5 : (code === '105' ? 0 : 1),
          deductibleStatus: String(ai.deductibleStatus || (code === '105' ? 'non_deductible' : 'deductible')),
          confidence: Math.min(0.95, Math.max(0.3, toFiniteNumber(ai.confidence, 0.7))),
          hitCount: 0,
          matchSource: 'ai',
          reason: String(ai.reason || 'Gemini Flash suggestion'),
        };
        aiHits++;
      } else {
        suggestions[item.idx] = buildManualFallback(item.tx, item.sourceCounter);
        manualFallbacks++;
      }
    }
  } else {
    for (const item of unmatched) {
      suggestions[item.idx] = buildManualFallback(item.tx, item.sourceCounter);
      manualFallbacks++;
    }
  }

  return {
    suggestions,
    stats: { ruleHits, aiHits, manualFallbacks, aiCalled },
  };
}

function buildManualFallback(tx, sourceCounter) {
  const isIncoming = String(tx?.direction || 'out').toLowerCase() === 'in';
  return {
    ...tx,
    accountCode: isIncoming ? '401' : '616',
    counterAccountCode: sourceCounter,
    taxClass: isIncoming ? 'taxable_sales_10' : 'taxable_10',
    apportionmentRatio: 1,
    deductibleStatus: isIncoming ? 'deductible' : 'needs_review',
    confidence: 0,
    hitCount: 0,
    matchSource: 'manual',
    reason: 'Needs manual account review',
  };
}
