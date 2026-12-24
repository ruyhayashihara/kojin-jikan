/**
 * Módulo de processamento de recibos com IA (Gemini Flash)
 * Extrai dados de recibos japoneses e classifica em categorias NTA.
 * Regras fiscais: reforma FY2026 (令和8年度税制改正) — ver src/tax/rules-jp.js
 * - Invoice System (適格請求書) e exceções de livro (帳簿のみ保存特例)
 * - Crédito de consumo transitório: 80% → 70% (2026-10-01) → 50% → 30% → 0%
 * - Dedutibilidade determinística (impostos/multas/IC charge/pessoal não dedutíveis)
 * - Pequenos ativos depreciáveis (<¥300k pré-2026-04-01 / <¥400k pós-2026-04-01)
 * - 電子帳簿保存法 (200 dpi / 24-bit, prazo de 7 dias úteis, retenção desde 15/03 do ano seguinte)
 */

import { getLocale } from './i18n.js';
import { ot, OPS_MESSAGES } from './locales/ops-i18n.js';
import {
    getTransitionalCreditRate,
    isValidInvoiceNumber,
    classifyReceiptRuleBased,
    getSmallAssetRule,
    getRetentionYears,
    calcEffectiveDeductionAmount,
    BOOK_ONLY_EXCEPTION_THRESHOLDS,
    NTA_EXPENSE_ACCOUNTS,
    toFiniteNumber,
} from './tax/rules-jp.js';

export { getTransitionalCreditRate, isValidInvoiceNumber };

const GEMINI_API_KEY = import.meta.env?.VITE_GEMINI_API_KEY;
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
    if (name === 'gemini-2.5-flash-lite') return false; // deprecated (404) for new keys
    if (EXCLUDED_MODEL_TOKENS.some(tok => name.includes(tok))) return false;
    return true;
}

/**
 * Descobre automaticamente os modelos Flash mais recentes disponíveis na chave do usuário.
 * Intercala `flash-lite` (baixa latência) e `flash` (maior capacidade) para nunca preencher
 * todos os slots com uma única família congestionada (ex.: pico 503 nos 3.x-flash).
 */
async function discoverLatestGeminiModels(apiKey) {
    const tag = quickKeyTag(apiKey);
    const now = Date.now();
    if (cachedModels.models && cachedModels.keyHash === tag && now < cachedModels.expiresAt) {
        return cachedModels.models;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), MODEL_DISCOVERY_TIMEOUT_MS);

    try {
        const res = await fetch(`${GEMINI_API_BASE}?pageSize=100`, {
            method: 'GET',
            headers: { 'x-goog-api-key': apiKey },
            signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (!res.ok) {
            console.warn(`[ai-receipt] Model discovery failed (${res.status}); using fallback list.`);
            return FALLBACK_GEMINI_MODELS;
        }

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

        if (available.length === 0) {
            return FALLBACK_GEMINI_MODELS;
        }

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

        // 1) Alias mais recente de flash-lite (rápido e resiliente a picos)
        addIfPresent('gemini-flash-lite-latest');
        // 2) Versão estável mais recente de flash-lite
        if (liteStable[0]) addIfPresent(liteStable[0]);
        // 3) gemini-2.5-flash (estável e confiável com thinkingBudget: 0)
        addIfPresent('gemini-2.5-flash');
        // 4) Versão estável mais recente de flash (ex.: 3.8-flash quando normalizar)
        if (flashStable[0]) addIfPresent(flashStable[0]);
        // 5) Alias gemini-flash-latest como último recurso
        addIfPresent('gemini-flash-latest');

        // Preenche eventuais espaços com o restante da descoberta / fallbacks
        for (const extra of [...liteStable, ...flashStable, ...FALLBACK_GEMINI_MODELS]) {
            if (selected.length >= MAX_CANDIDATE_MODELS) break;
            if (!selected.includes(extra)) selected.push(extra);
        }

        console.log('[ai-receipt] Auto-discovered Gemini models (diverse fast-first):', selected);
        cachedModels = { keyHash: tag, expiresAt: now + MODEL_CACHE_TTL_MS, models: selected };
        return selected;
    } catch (err) {
        clearTimeout(timeoutId);
        console.warn('[ai-receipt] Model discovery error; using fallback list:', err?.message || err);
        return FALLBACK_GEMINI_MODELS;
    }
}

const PROMPT_LANGUAGE_NAMES = {
    pt: 'Portuguese',
    jp: 'Japanese',
    en: 'English',
    es: 'Spanish',
};

const EXAMPLE_JUSTIFICATION = {
    pt: 'Compra em loja de conveniência classificada como material de consumo por se tratar de itens de uso diário.',
    jp: '日用品の購入であるため、消耗品費として分類しました。',
    en: 'Convenience store purchase classified as consumables for daily operational supplies.',
    es: 'Compra en tienda de conveniencia clasificada como material de consumo por tratarse de artículos de uso diario.',
};

const NON_STANDARD_CT_METHODS = new Set(['exempt', 'simplified', '2wari', '3wari']);
const NON_INVOICE_DOC_TYPES = new Set(['card_monthly_statement', 'internal_cash_slip']);
const ASSET_CATEGORY_CODES = new Set(['10', '11']); // 消耗品費 / 減価償却費
const NON_TAXABLE_CATEGORY_CODES = new Set(['01', '08', '11', '12', '15', '18']); // 租税公課/保険/減価償却/給料/利子/貸倒金
const HARD_NON_DEDUCTIBLE_RULES = new Set([
    'non_deductible_tax',
    'penalty_or_fine',
    'ic_card_charge',
    'social_insurance_personal',
    'small_enterprise_mutual_aid',
    'personal_medical',
]);

// A4 at 200 dpi (電子帳簿保存法 スキャナ保存)
export const SCANNER_MIN_LONG_EDGE_PX = 2338;
export const SCANNER_MIN_SHORT_EDGE_PX = 1654;

function str(v) {
    return (v === null || v === undefined) ? '' : String(v);
}

function isValidIsoDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').slice(0, 10));
}

function normalizeOptionalRatio(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    const ratio = n > 1 && n <= 100 ? n / 100 : n;
    return Math.min(Math.max(ratio, 0), 1);
}

function pushUnique(list, item) {
    if (!item) return;
    const s = String(item).trim();
    if (s && !list.includes(s)) list.push(s);
}

/**
 * Calcula dias úteis (seg–sex) estritamente após `startDateStr` até `endDateStr` (inclusive).
 * Retorna `null` se qualquer data for inválida.
 */
export function calcBusinessDaysBetween(startDateStr, endDateStr) {
    const start = str(startDateStr).slice(0, 10);
    const end = str(endDateStr).slice(0, 10);
    if (!isValidIsoDate(start) || !isValidIsoDate(end)) return null;

    const sDate = new Date(`${start}T00:00:00Z`);
    const eDate = new Date(`${end}T00:00:00Z`);
    if (Number.isNaN(sDate.getTime()) || Number.isNaN(eDate.getTime())) return null;
    if (eDate <= sDate) return 0;

    let count = 0;
    const cursor = new Date(sDate.getTime());
    // Limite de segurança para datas muito distantes
    const maxDays = 400;
    let steps = 0;
    while (cursor < eDate && steps < maxDays) {
        cursor.setUTCDate(cursor.getUTCDate() + 1);
        const day = cursor.getUTCDay();
        if (day !== 0 && day !== 6) count++;
        steps++;
    }
    return count;
}

/**
 * Determina o status do prazo legal de digitalização (~7 dias úteis) em JS.
 * Documentos PDF (電子取引) são isentos do prazo de scanner.
 */
export function evaluateUploadDeadlineStatus(transactionDate, uploadDate, isElectronicTransaction = false) {
    if (isElectronicTransaction) return 'electronic_transaction';
    const bDays = calcBusinessDaysBetween(transactionDate, uploadDate);
    if (bDays === null) return 'unknown';
    return bDays <= 7 ? 'within_7_business_days' : 'late_warning';
}

/**
 * Calcula a data final de conservação (YYYY-MM-DD) contada a partir do prazo legal
 * de declaração do ano seguinte (15 de março de txYear + 1) + `retentionYears`.
 */
export function calcRetentionUntil(transactionDate, retentionYears = 7) {
    const tx = str(transactionDate).slice(0, 10);
    const years = Math.max(1, Math.round(toFiniteNumber(retentionYears, 7)));
    if (!isValidIsoDate(tx)) return null;
    const txYear = Number(tx.slice(0, 4));
    if (!Number.isFinite(txYear)) return null;
    return `${txYear + 1 + years}-03-15`;
}

/**
 * Converte um Blob/File em base64 + mimeType de forma transitória.
 */
function blobToBase64Parts(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const result = typeof reader.result === 'string' ? reader.result : '';
            const commaIdx = result.indexOf(',');
            if (commaIdx === -1) {
                reject(new Error(ot('aiReceipt.errInvalidImage')));
                return;
            }
            resolve({
                mimeType: blob.type || 'image/jpeg',
                base64: result.slice(commaIdx + 1),
            });
        };
        reader.onerror = () => reject(new Error(ot('aiReceipt.errInvalidImage')));
        reader.readAsDataURL(blob);
    });
}

/**
 * Monta o perfil fiscal do utilizador enviado junto à imagem (user_profile).
 * Lê APENAS colunas reais de `perfil_usuario` (nunca `regime`).
 *
 * @param {object} perfil - Registro de `perfil_usuario`
 * @param {object} [options] - `{ year, imageMeta }` ou objeto plano `imageMeta` (compatibilidade)
 */
export function buildUserProfile(perfil = {}, options = {}) {
    const safePerfil = perfil && typeof perfil === 'object' ? perfil : {};
    const safeOpts = options && typeof options === 'object' ? options : {};

    const isStructured = 'year' in safeOpts || 'imageMeta' in safeOpts;
    const imageMeta = isStructured
        ? (safeOpts.imageMeta && typeof safeOpts.imageMeta === 'object' ? safeOpts.imageMeta : {})
        : safeOpts;

    const currentYear = new Date().getFullYear();
    const fiscalYear = toFiniteNumber(
        isStructured ? safeOpts.year : safePerfil.ano_fiscal_atual,
        toFiniteNumber(safePerfil.ano_fiscal_atual, currentYear)
    );

    const regimePorAno = safePerfil.regime_por_ano && typeof safePerfil.regime_por_ano === 'object'
        ? safePerfil.regime_por_ano
        : {};
    const regimeStr = String(regimePorAno[fiscalYear] ?? regimePorAno[String(fiscalYear)] ?? safePerfil.regime_declaracao ?? '');
    const isBlue = /青色|azul|blue/i.test(regimeStr);

    const rawRatio = safePerfil.business_apportionment_ratio;
    const apportionmentRatio = normalizeOptionalRatio(rawRatio);

    const smallAmountEligible = typeof safePerfil.invoice_small_amount_exception_eligible === 'boolean'
        ? safePerfil.invoice_small_amount_exception_eligible
        : null;

    return {
        entity_type: 'sole_proprietor',
        fiscal_year: fiscalYear,
        tax_filing_type: isBlue ? 'blue' : 'white',
        regime_declaracao: regimeStr || (isBlue ? '青色申告' : '白色申告'),
        blue_return_tier: str(safePerfil.blue_return_tier) || (isBlue ? '65' : '0'),
        consumption_tax_method: str(safePerfil.consumption_tax_method) || 'exempt',
        simplified_business_class: toFiniteNumber(safePerfil.simplified_business_class, 5),
        accounting_method: str(safePerfil.accounting_method) || 'tax_inclusive',
        invoice_small_amount_exception_eligible: smallAmountEligible,
        employee_count: toFiniteNumber(safePerfil.employee_count, 0),
        business_apportionment_ratio: apportionmentRatio !== null ? apportionmentRatio : 1,
        business_tax_type: str(safePerfil.business_tax_type) || 'type1',
        prior_prior_year_revenue: toFiniteNumber(safePerfil.prior_prior_year_revenue, 0),
        has_carryforward_loss: Boolean(safePerfil.has_carryforward_loss),
        upload_date: new Date().toISOString().slice(0, 10),
        ...imageMeta,
    };
}

export function buildReceiptPrompt(locale = getLocale(), userProfile = null) {
    const langName = PROMPT_LANGUAGE_NAMES[locale] || 'Portuguese';
    const exampleJust = EXAMPLE_JUSTIFICATION[locale] || EXAMPLE_JUSTIFICATION.pt;
    const profileBlock = userProfile
        ? `\nuser_profile (contexto fiscal do utilizador):\n${JSON.stringify(userProfile)}\n`
        : '';

    const accountList = NTA_EXPENSE_ACCOUNTS.map(a => `${a.code}=${a.jp}`).join(', ');
    const accountEnum = NTA_EXPENSE_ACCOUNTS.map(a => a.code).join('|');

    return `You are an expert fiscal classification engine for Japanese receipts, updated to the FY2026 tax reform (令和8年度税制改正), in force on 2026-12-23.
Analyze the receipt image or PDF together with the user fiscal profile (user_profile JSON) and determine with rigor:
(1) structured OCR data, (2) validity under the Invoice System (適格請求書 / 適格簡易請求書), (3) consumption tax credit eligibility by transaction date, (4) deductibility and 勘定科目, (5) electronic preservation compliance (電子帳簿保存法), (6) follow-up questions when the document cannot prove mandatory facts.
${profileBlock}
MANDATORY LEGAL RULES (JAPAN - FY2026):

A. DOCUMENT TYPE & INVOICE SYSTEM
- document_type: "qualified_invoice" | "simplified_qualified_invoice" | "non_qualified_receipt" | "card_store_slip" | "card_monthly_statement" | "internal_cash_slip" | "tax_notice" | "ic_charge_receipt" | "general_document" | "unknown".
- Invoice registration number format: "T" + exactly 13 digits (^T\\d{13}$). Never invent it; return null if illegible.
- qualified_invoice requires: issuer name + T+13 number, transaction date, item description (8% items marked e.g. * or ※), totals per rate (8% and/or 10%) with rate stated, tax amount per rate (only one rounding per rate — flag has_single_rounding_per_tax_rate_issue=true if multiple tax roundings appear), recipient name.
- simplified_qualified_invoice (retail, restaurants, taxis, parking, convenience stores): recipient name optional; needs rate OR tax per rate.
- card_monthly_statement and internal_cash_slip (出金伝票) do NOT replace a qualified invoice for consumption tax credit. If total >= 50000 JPY paid by card, check for "クレジットカード利用" (stamp duty exemption).

B. CONSUMPTION TAX CREDIT BY TRANSACTION DATE
- If consumption_tax_method is "exempt", "simplified", "2wari" or "3wari": credit_status "not_applicable_regime", applied_credit_rate 0.0.
- Standard regime: non-taxable/exempt items → credit_rate 0. Valid T+13 invoice meeting requirements → credit_rate 1.0 (full_credit).
- book_only_exception (帳簿のみ保存特例), credit_rate 1.0: public passenger transport < 30000 JPY per transaction; vending/automatic services < 30000 JPY; collected admission tickets / postage stamps on meter; metal scrap from 2026-09-01 for eligible traders; small_amount_under_10k if invoice_small_amount_exception_eligible == true, transaction <= 2029-09-30 and tax-inclusive total < 10000 JPY (evaluate the whole transaction, never per item).
- Transitional measure (経過措置) by transaction date when no invoice and no exception: until 2026-09-30 → 0.80; 2026-10-01..2028-09-30 → 0.70; 2028-10-01..2030-09-30 → 0.50; 2030-10-01..2031-09-30 → 0.30; from 2031-10-01 → 0.00 (credit_status "partial_transitional").
- In tax_excluded accounting, add the non-creditable tax portion (e.g. 30%) to the effective cost BEFORE testing the 10000 JPY or 400000 JPY thresholds.
- If period starts >= 2026-10-01: flag that the annual cap per single non-registered vendor is now 100000000 JPY.

C. DEDUCTIBILITY, LIMITS & 勘定科目
- Non-deductible (deductible_status "non_deductible"): income/profit/residence/inheritance taxes (所得税, 復興特別所得税, 防衛特別所得税 from 2027, 法人税, 住民税, 相続税); penalties and late interest (延滞税, 加算税, 罰金, 科料, 過料) and traffic fines (交通反則金) even on duty; IC card charges (Suica/PASMO/ICOCA) at charge time; personal health/pension premiums (国民健康保険料, 国民年金); clearly private expenses (household groceries, suits スーツ, watches, hairdresser, cosmetics - suggest 医療費控除 when applicable).
- Meals & drinks: corporation with external partners and effective value per person <= 10000 JPY (from 2024-04-01) plus the 5 mandatory records → can be excluded from 交際費等 (会議費); > 10000 JPY per person → EVERYTHING goes to 交際費等; internal-only meals → 福利厚生費 / 会議費 / 交際費等. sole_proprietor: do not apply the 10000 JPY rule mechanically - ask for business purpose and participants (requires_user_confirmation).
- Gifts (お中元/お歳暮), golf, taxis after dinners: 交際費等 (outside the 10000 JPY rule). Mixed take-away 8% vs dine-in 10%.
- Depreciable assets per unit: < 100000 JPY → 消耗品費; 100000..< 200000 → 一括償却資産 (3y) or normal; 200000..< 400000 (acquired >= 2026-04-01; < 300000 before 2026-04-01) → 少額減価償却資産 if blue return, <= 400 employees (<= 500 before 2026-04-01), annual total <= 3000000 JPY (flag municipal 償却資産税); >= threshold → normal depreciation (減価償却費). Use acquisition/delivery date, not order date.
- Repairs < 200000 JPY per job (or cycle <= 3 years) → 修繕費; value increase/new function → 資本的支出; ambiguous and < 600000 JPY (or <= 10% prior-year cost) → 修繕費, else requires_user_confirmation.
- Travel/transport: trains/taxis/hotels/tolls → 旅費交通費; fuel/maintenance → 車両費; car insurance → 支払保険料 (tax-exempt); automobile tax → 租税公課 (non-taxable for credit).

D. ELECTRONIC PRESERVATION (電子帳簿保存法 - スキャナ保存)
- Check legibility: cut-offs, glare or shadows hiding date, amount or T number.
- With metadata: >= 200 dpi (approx. >= 2338x1654 px for A4) and 24-bit RGB color. PDFs are electronic transactions (電子取引).
- upload_deadline_status: warn if upload exceeds ~7 business days from transaction date.
- retention_years_recommended: corporation 7 (10 with loss carryforward); sole_proprietor + blue 7 (5 if base income <= 3M JPY and not standard VAT); sole_proprietor + white 5 (but 7 if standard VAT).

E. NTA ACCOUNT CODE
- Map the suggested 勘定科目 to exactly one code: ${accountList}.

F. RESPONSE FORMAT
Respond ONLY with valid JSON (no markdown, no code blocks), exactly this shape:
{"extracted_data":{"document_type":"string","vendor_name":"string|null","vendor_address":"string|null","recipient_name":"string|null","transaction_date":"YYYY-MM-DD|null","invoice_registration_number":"string|null","payment_method":"cash|credit_card|ic_card|bank_transfer|other|unknown","card_payment_stated_on_receipt":false,"total_amount_tax_inclusive":0,"rate_10_gross":0,"rate_8_reduced_gross":0,"exempt_or_non_taxable":0,"tax_rate_10_tax":0,"tax_rate_8_reduced_tax":0,"has_reduced_tax_marker":false,"has_single_rounding_per_tax_rate_issue":false,"line_items_summary":["string"]},"consumption_tax_assessment":{"invoice_compliance_status":"compliant|simplified_compliant|non_compliant|not_required_exception|not_applicable","credit_status":"full_credit|partial_transitional|no_credit|not_applicable_regime","applied_credit_rate":0.0,"book_only_exception_applied":"none|public_transit_under_30k|vending_under_30k|small_amount_under_10k|ticket_collected|postage_stamp|travel_allowance|metal_scrap|other","non_deductible_tax_added_to_cost_jpy":0,"effective_amount_for_thresholds_jpy":0,"notes":"string"},"accounting_classification":{"deductible_status":"deductible|partial_apportionment_required|non_deductible|needs_review","nta_category_code":"${accountEnum}","primary_account_jp":"string","alternative_accounts_jp":["string"],"special_tax_regime_eligible":"none|under_100k_expense|lump_sum_3yr_under_200k|sme_instant_under_400k|repair_under_200k|repair_under_600k|meal_exclusion_under_10k","municipal_depreciable_asset_tax_alert":false,"stamp_duty_exempt_by_card":false,"justification_text":"brief explanation in ${langName}"},"electronic_preservation_check":{"image_legibility":"good|warning|unreadable","meets_200dpi_and_color_24bit":"pass|fail|unknown","upload_deadline_status":"within_7_business_days|late_warning|electronic_transaction|unknown","missing_mandatory_fields":["string"],"retention_years_recommended":7},"requires_user_confirmation":false,"follow_up_questions":["string in ${langName}"],"risk_flags":["string"],"confidence_score":0.0}
- All amounts and taxes are numbers in yen (no ¥ symbol). transaction_date in YYYY-MM-DD; if unclear use today.
- Never invent registration numbers, dates or amounts: return null/0 and flag in missing_mandatory_fields and follow_up_questions.
- justification_text and follow_up_questions MUST be written in ${langName}.

Example:
{"extracted_data":{"document_type":"simplified_qualified_invoice","vendor_name":"セブンイレブン 新宿店","vendor_address":null,"recipient_name":null,"transaction_date":"2026-03-01","invoice_registration_number":"T1234567890123","payment_method":"cash","card_payment_stated_on_receipt":false,"total_amount_tax_inclusive":1580,"rate_10_gross":700,"rate_8_reduced_gross":880,"exempt_or_non_taxable":0,"tax_rate_10_tax":63,"tax_rate_8_reduced_tax":65,"has_reduced_tax_marker":true,"has_single_rounding_per_tax_rate_issue":false,"line_items_summary":["おにぎり等"]},"consumption_tax_assessment":{"invoice_compliance_status":"simplified_compliant","credit_status":"full_credit","applied_credit_rate":1.0,"book_only_exception_applied":"none","non_deductible_tax_added_to_cost_jpy":0,"effective_amount_for_thresholds_jpy":1580,"notes":""},"accounting_classification":{"deductible_status":"deductible","nta_category_code":"10","primary_account_jp":"消耗品費","alternative_accounts_jp":[],"special_tax_regime_eligible":"under_100k_expense","municipal_depreciable_asset_tax_alert":false,"stamp_duty_exempt_by_card":false,"justification_text":"${exampleJust}"},"electronic_preservation_check":{"image_legibility":"good","meets_200dpi_and_color_24bit":"unknown","upload_deadline_status":"within_7_business_days","missing_mandatory_fields":[],"retention_years_recommended":7},"requires_user_confirmation":false,"follow_up_questions":[],"risk_flags":[],"confidence_score":0.92}`;
}

export const AI_RECEIPT_PROMPT = buildReceiptPrompt('pt');

// Derivado diretamente de NTA_EXPENSE_ACCOUNTS (single source of truth)
function getNtaCategoryCodes() {
    return NTA_EXPENSE_ACCOUNTS.map(a => ({
        code: a.code,
        nome: a.jp,
        campo: `expenses_${a.code}`,
    }));
}

/**
 * Returns official NTA categories localized for the active language.
 */
export function getNtaCategories(locale = getLocale()) {
    const dict = (OPS_MESSAGES[locale] || OPS_MESSAGES.pt).ntaCategories || {};
    const ptDict = OPS_MESSAGES.pt.ntaCategories || {};
    return getNtaCategoryCodes().map(({ code, nome, campo }) => {
        const entry = dict[code] || ptDict[code];
        const descricao = entry?.descricao || nome;
        return {
            code,
            nome,
            descricao,
            label: locale === 'jp' ? nome : descricao,
            campo,
        };
    });
}

export function getNtaCategoryLabel(code, locale = getLocale()) {
    const cat = getNtaCategories(locale).find(c => c.code === code);
    return cat ? cat.label : '';
}

// 16+ categorias oficiais da NTA (legacy export)
export const NTA_CATEGORIAS = getNtaCategories('pt');

/**
 * Extrai o base64 e mimeType de um data URL ou converte Blob/File transitoriamente.
 */
async function resolveImageInputToBase64(imageInput) {
    if (imageInput instanceof Blob) {
        return await blobToBase64Parts(imageInput);
    }
    const match = String(imageInput || '').match(/^data:([^;]+);base64,(.+)$/);
    if (!match) throw new Error(ot('aiReceipt.errInvalidImage'));
    return { mimeType: match[1], base64: match[2] };
}

/**
 * Extrai o texto da resposta do Gemini (suporte a thinking models)
 */
function extractTextFromGemini(result) {
    const parts = result.candidates?.[0]?.content?.parts || [];

    for (let i = parts.length - 1; i >= 0; i--) {
        if (parts[i].text && !parts[i].thought) {
            return parts[i].text;
        }
    }
    for (const part of parts) {
        if (part.text) return part.text;
    }
    return '';
}

/**
 * Extrai JSON de uma string (remove markdown code fences)
 */
function extractJSON(text) {
    let clean = String(text || '');
    clean = clean.replace(/```json\n?/gi, '');
    clean = clean.replace(/```\n?/g, '');
    clean = clean.trim();

    const start = clean.indexOf('{');
    const end = clean.lastIndexOf('}');

    if (start === -1 || end === -1 || end <= start) {
        return null;
    }

    return clean.substring(start, end + 1);
}

/**
 * Estima imposto de consumo incluído quando o LLM retorna tax=0 em itens tributáveis.
 */
function estimateIncludedConsumptionTax({ valorTotal, rate8Gross, rate10Gross, exemptOrNonTaxable, catCode }) {
    if (valorTotal <= 0 || NON_TAXABLE_CATEGORY_CODES.has(catCode)) {
        return { estimated: false, tax8: 0, tax10: 0, total: 0 };
    }
    const exempt = Math.max(0, exemptOrNonTaxable);
    if (exempt >= valorTotal) {
        return { estimated: false, tax8: 0, tax10: 0, total: 0 };
    }
    if (rate8Gross > 0 || rate10Gross > 0) {
        const est8 = Math.floor(rate8Gross * 8 / 108);
        const est10 = Math.floor(rate10Gross * 10 / 110);
        return { estimated: true, tax8: est8, tax10: est10, total: est8 + est10 };
    }
    const taxableBase = Math.max(0, valorTotal - exempt);
    const est10 = Math.floor(taxableBase * 10 / 110);
    return { estimated: true, tax8: 0, tax10: est10, total: est10 };
}

/**
 * Pós-validação determinística FY2026 (estilo escritório contábil japonês).
 * Garante conformidade estrita mesmo se o LLM errar alíquotas, números T ou regras de dedutibilidade.
 *
 * @param {object} result - Dados extraídos/editados
 * @param {object|null} userProfile - Perfil fiscal (buildUserProfile)
 * @param {string} [locale] - Idioma ativo
 * @param {object} [options] - `{ allowUserOverrideNonDeductible?: boolean }`
 */
export function applyDeterministicFiscalValidation(result, userProfile = null, locale = getLocale(), options = {}) {
    const profile = userProfile && typeof userProfile === 'object' ? userProfile : {};
    const allowOverrideNonDed = options.allowUserOverrideNonDeductible === true;
    const ctMethod = String(profile.consumption_tax_method || 'exempt').toLowerCase();
    const accountingMethod = String(profile.accounting_method || 'tax_inclusive').toLowerCase();
    const fiscalYear = toFiniteNumber(profile.fiscal_year, new Date().getFullYear());
    const uploadDate = str(profile.upload_date).slice(0, 10) || new Date().toISOString().slice(0, 10);
    const isPdf = profile.is_pdf === true;

    const today = new Date().toISOString().slice(0, 10);
    const transactionDate = str(result.dataRecibo).slice(0, 10) || today;
    const valorTotal = Math.max(0, toFiniteNumber(result.valorTotal, 0));
    const valorTax8 = Math.max(0, toFiniteNumber(result.valorConsumotax8, 0));
    const valorTax10 = Math.max(0, toFiniteNumber(result.valorConsumotax10, 0));
    const totalTax = valorTax8 + valorTax10;
    const rate10Gross = Math.max(0, toFiniteNumber(result.rate10Gross, 0));
    const rate8ReducedGross = Math.max(0, toFiniteNumber(result.rate8ReducedGross, 0));
    const exemptOrNonTaxable = Math.max(0, toFiniteNumber(result.exemptOrNonTaxable, 0));
    const catCode = String(result.categoriaCode || '16').padStart(2, '0');
    const docType = str(result.documentType) || 'unknown';
    const invoiceNumber = str(result.numeroInvoice).trim();
    const invoiceFormatValid = invoiceNumber ? isValidInvoiceNumber(invoiceNumber) : null;

    const riskFlags = Array.isArray(result.riskFlags) ? [...result.riskFlags] : [];
    const followUpQuestions = Array.isArray(result.followUpQuestions) ? [...result.followUpQuestions] : [];
    let requiresUserConfirmation = result.requiresUserConfirmation === true;

    const fiscal = { ...(result.fiscal || {}) };
    const accounting = { ...(result.accounting || {}) };
    const preservation = { ...(result.preservation || {}) };

    // 1. Validação estrita ^T\d{13}$ e rejeição de extratos de cartão / 出金伝票
    let complianceStatus = str(fiscal.invoiceComplianceStatus) || 'non_compliant';
    const isDisallowedInvoiceDoc = NON_INVOICE_DOC_TYPES.has(docType);

    if (isDisallowedInvoiceDoc) {
        complianceStatus = 'non_compliant';
        pushUnique(
            riskFlags,
            docType === 'card_monthly_statement' ? 'CARD_STATEMENT_NOT_INVOICE' : 'INTERNAL_SLIP_NOT_INVOICE'
        );
        requiresUserConfirmation = true;
    } else if (invoiceNumber && invoiceFormatValid === false) {
        if (complianceStatus === 'compliant' || complianceStatus === 'simplified_compliant') {
            complianceStatus = 'non_compliant';
        }
        pushUnique(riskFlags, 'INVALID_INVOICE_FORMAT');
        requiresUserConfirmation = true;
    } else if (!invoiceNumber && (complianceStatus === 'compliant' || complianceStatus === 'simplified_compliant')) {
        complianceStatus = 'non_compliant';
        pushUnique(riskFlags, 'MISSING_INVOICE_NUMBER');
        requiresUserConfirmation = true;
    }

    if (result.hasSingleRoundingPerTaxRateIssue === true) {
        pushUnique(riskFlags, 'MULTIPLE_TAX_ROUNDING_ISSUE');
        requiresUserConfirmation = true;
    }

    // 2. Classificação baseada em regras determinísticas (impostos/multas/IC charge/pessoal)
    const ruleCheck = classifyReceiptRuleBased({
        vendor_name: result.estabelecimento,
        estabelecimento: result.estabelecimento,
        description: result.justificativa,
        descricao: result.justificativa,
        line_items_summary: result.lineItemsSummary,
        documentType: docType,
        categoryCode: catCode,
    });

    let deductibleStatus = str(accounting.deductibleStatus) || 'needs_review';
    let personalDeductionHint = null;
    const isHardNonDeductibleRule = ruleCheck.matched &&
        ruleCheck.deductibleStatus === 'non_deductible' &&
        HARD_NON_DEDUCTIBLE_RULES.has(ruleCheck.rule);

    if (ruleCheck.matched && ruleCheck.deductibleStatus === 'non_deductible') {
        personalDeductionHint = ruleCheck.personalDeductionHint || null;
        pushUnique(riskFlags, ruleCheck.riskFlag || 'NON_DEDUCTIBLE_RULE_MATCH');
        if (ruleCheck.reason) pushUnique(riskFlags, ruleCheck.reason);
        if (personalDeductionHint) {
            pushUnique(followUpQuestions, `${personalDeductionHint} (${ruleCheck.reason || ot('aiReceipt.fiscalNonDeductibleTax', {}, locale)})`);
        }
        requiresUserConfirmation = true;

        if (!allowOverrideNonDed) {
            deductibleStatus = 'non_deductible';
        }
    } else if (ruleCheck.deductibleStatus === 'partial_apportionment_required' && deductibleStatus === 'deductible' && !allowOverrideNonDed) {
        deductibleStatus = 'partial_apportionment_required';
        requiresUserConfirmation = true;
    }

    // 3. Enforcement determinístico de BOOK_ONLY_EXCEPTION_THRESHOLDS e crédito de consumo
    let creditStatus = str(fiscal.creditStatus) || 'no_credit';
    let appliedCreditRate = toFiniteNumber(fiscal.appliedCreditRate, 0);
    let bookOnlyException = str(fiscal.bookOnlyException || fiscal.book_only_exception_applied) || 'none';

    if (bookOnlyException === 'public_transit_under_30k') {
        const limit = BOOK_ONLY_EXCEPTION_THRESHOLDS?.public_transit_under_30k ?? 30_000;
        if (valorTotal >= limit) {
            bookOnlyException = 'none';
            pushUnique(riskFlags, 'BOOK_ONLY_EXCEPTION_EXCEEDS_30K');
            requiresUserConfirmation = true;
        }
    } else if (bookOnlyException === 'vending_under_30k') {
        const limit = BOOK_ONLY_EXCEPTION_THRESHOLDS?.vending_under_30k ?? 30_000;
        if (valorTotal >= limit) {
            bookOnlyException = 'none';
            pushUnique(riskFlags, 'BOOK_ONLY_EXCEPTION_EXCEEDS_30K');
            requiresUserConfirmation = true;
        }
    } else if (bookOnlyException === 'metal_scrap') {
        const effFrom = BOOK_ONLY_EXCEPTION_THRESHOLDS?.metal_scrap_effective_from ?? '2026-09-01';
        if (transactionDate < effFrom) {
            bookOnlyException = 'none';
            pushUnique(riskFlags, 'METAL_SCRAP_BEFORE_EFFECTIVE_DATE');
            requiresUserConfirmation = true;
        }
    } else if (bookOnlyException === 'small_amount_under_10k') {
        const eligibleFlag = profile.invoice_small_amount_exception_eligible === true;
        if (!eligibleFlag || valorTotal <= 0 || valorTotal >= 10_000 || transactionDate > '2029-09-30') {
            bookOnlyException = 'none';
            pushUnique(riskFlags, 'SMALL_AMOUNT_EXCEPTION_NOT_ELIGIBLE');
            requiresUserConfirmation = true;
        }
    }

    if (NON_STANDARD_CT_METHODS.has(ctMethod)) {
        // Nunca confia em crédito retornado pelo LLM para regimes não-padrão
        creditStatus = 'not_applicable_regime';
        appliedCreditRate = 0;
    } else if (isDisallowedInvoiceDoc) {
        // Extrato mensal de cartão / 出金伝票 nunca dá crédito de imposto
        creditStatus = 'no_credit';
        appliedCreditRate = 0;
    } else {
        const hasValidInvoice = invoiceFormatValid === true &&
            (complianceStatus === 'compliant' || complianceStatus === 'simplified_compliant');
        const hasValidBookException = bookOnlyException !== 'none';

        if (deductibleStatus === 'non_deductible' || creditStatus === 'no_credit') {
            if (!hasValidInvoice && !hasValidBookException && deductibleStatus === 'non_deductible') {
                creditStatus = 'no_credit';
                appliedCreditRate = 0;
            } else if (creditStatus === 'no_credit') {
                appliedCreditRate = 0;
            }
        } else if (hasValidInvoice || hasValidBookException) {
            creditStatus = 'full_credit';
            appliedCreditRate = 1.0;
        } else {
            const transitionalRate = getTransitionalCreditRate(transactionDate);
            appliedCreditRate = transitionalRate;
            creditStatus = transitionalRate > 0 ? 'partial_transitional' : 'no_credit';
        }
    }

    // 4. Imposto não creditável adicionado ao custo (税抜経理) & valor efetivo para limites
    let nonDeductibleTaxAddedToCostJpy = 0;
    let effectiveAmountForThresholdsJpy = Math.round(valorTotal);

    if (ctMethod === 'standard' && accountingMethod === 'tax_exclusive' && valorTotal > 0) {
        let taxForCalc = totalTax;
        if (taxForCalc === 0 && deductibleStatus !== 'non_deductible') {
            const est = estimateIncludedConsumptionTax({
                valorTotal,
                rate8Gross: rate8ReducedGross,
                rate10Gross,
                exemptOrNonTaxable,
                catCode,
            });
            if (est.estimated && est.total > 0) {
                taxForCalc = est.total;
                pushUnique(riskFlags, 'TAX_AMOUNT_ESTIMATED');
                requiresUserConfirmation = true;
            }
        }
        if (taxForCalc > 0) {
            const nonCreditableRatio = Math.max(0, 1 - appliedCreditRate);
            nonDeductibleTaxAddedToCostJpy = Math.round(taxForCalc * nonCreditableRatio);
            effectiveAmountForThresholdsJpy = Math.max(0, Math.round(valorTotal - taxForCalc + nonDeductibleTaxAddedToCostJpy));
        }
    }

    // 5. Regras de pequenos ativos depreciáveis — restritas a categorias de equipamentos/ativos ('10', '11')
    let specialRegime = str(accounting.specialRegime) || 'none';
    let municipalTaxAlert = accounting.municipalTaxAlert === true;
    const isAssetCategory = ASSET_CATEGORY_CODES.has(catCode);
    const smallAssetRule = getSmallAssetRule(transactionDate, fiscalYear);

    if (isAssetCategory && effectiveAmountForThresholdsJpy >= 100_000 && deductibleStatus !== 'non_deductible') {
        const isBlue = String(profile.tax_filing_type || '').toLowerCase() === 'blue';
        const empCount = toFiniteNumber(profile.employee_count, 0);
        const smeEligible = isBlue && empCount <= smallAssetRule.employeeLimit;

        if (effectiveAmountForThresholdsJpy < 200_000) {
            if (specialRegime === 'none' || specialRegime === 'under_100k_expense') {
                specialRegime = 'lump_sum_3yr_under_200k';
            }
            pushUnique(riskFlags, 'ASSET_100K_TO_200K_LUMP_SUM_3YR');
            requiresUserConfirmation = true;
        } else if (smallAssetRule.active && effectiveAmountForThresholdsJpy < smallAssetRule.thresholdJpy) {
            if (smeEligible) {
                specialRegime = smallAssetRule.regimeKey;
                municipalTaxAlert = true;
                pushUnique(riskFlags, `SMALL_DEPRECIABLE_ASSET_UNDER_${smallAssetRule.thresholdJpy}`);
            } else {
                specialRegime = 'none';
                municipalTaxAlert = true;
                pushUnique(riskFlags, 'SME_INSTANT_INELIGIBLE');
                pushUnique(riskFlags, 'DEPRECIABLE_ASSET_NORMAL');
            }
            requiresUserConfirmation = true;
        } else {
            specialRegime = 'none';
            municipalTaxAlert = true;
            pushUnique(riskFlags, 'DEPRECIABLE_ASSET_NORMAL');
            requiresUserConfirmation = true;
        }
    } else if (!isAssetCategory) {
        // Evita falsos alertas de 償却資産税 em aluguel, honorários, reparos ou viagens
        if (specialRegime.startsWith('sme_instant_') || specialRegime === 'lump_sum_3yr_under_200k') {
            specialRegime = 'none';
        }
        municipalTaxAlert = false;
    }

    // Alerta de imposto de selo (印紙税) para compras em cartão >= ¥50.000
    const stampDutyExemptByCard = accounting.stampDutyExemptByCard === true || result.cardPaymentStatedOnReceipt === true;
    if (effectiveAmountForThresholdsJpy >= 50_000 && result.paymentMethod === 'credit_card' && !stampDutyExemptByCard) {
        pushUnique(riskFlags, 'CHECK_STAMP_DUTY_EXEMPTION');
    }

    // 6. Conservação eletrônica (電子帳簿保存法) — prazo de 7 dias úteis, 200 dpi/24-bit e retenção desde 15/03 do ano seguinte
    const computedRetention = getRetentionYears(profile);
    const retentionYears = userProfile
        ? computedRetention
        : Math.max(toFiniteNumber(preservation.retentionYears, 0), computedRetention, 5);
    const retentionUntil = calcRetentionUntil(transactionDate, retentionYears);

    const uploadDeadlineStatus = evaluateUploadDeadlineStatus(transactionDate, uploadDate, isPdf);
    if (uploadDeadlineStatus === 'late_warning') {
        pushUnique(riskFlags, 'UPLOAD_EXCEEDS_7_BUSINESS_DAYS');
    }

    let meets200Dpi = str(preservation.meets200Dpi) || 'unknown';
    const imgW = toFiniteNumber(profile.image_width_px, 0);
    const imgH = toFiniteNumber(profile.image_height_px, 0);
    if (isPdf) {
        meets200Dpi = 'not_applicable_electronic';
    } else if (imgW > 0 && imgH > 0) {
        const longEdge = Math.max(imgW, imgH);
        const shortEdge = Math.min(imgW, imgH);
        const colorOk = profile.is_color_24bit !== false;
        if (longEdge >= SCANNER_MIN_LONG_EDGE_PX && shortEdge >= SCANNER_MIN_SHORT_EDGE_PX && colorOk) {
            meets200Dpi = 'pass';
        } else {
            meets200Dpi = 'fail';
            pushUnique(riskFlags, 'IMAGE_BELOW_200DPI_A4');
            requiresUserConfirmation = true;
        }
    }

    // 7. Rateio empresarial (家事按分) e valor dedutível estrito (nunca perde 0!)
    let apportionmentRatio = null;
    let apportionmentRatioNeedsConfirm = false;

    if (deductibleStatus === 'non_deductible') {
        apportionmentRatio = 0;
    } else if (deductibleStatus === 'partial_apportionment_required') {
        const explicitRatio = normalizeOptionalRatio(result.apportionmentRatio);
        const profileRatio = normalizeOptionalRatio(profile.business_apportionment_ratio);
        if (explicitRatio !== null) {
            apportionmentRatio = explicitRatio;
        } else if (profileRatio !== null && profileRatio < 1) {
            apportionmentRatio = profileRatio;
            apportionmentRatioNeedsConfirm = true;
        } else {
            apportionmentRatio = null;
            apportionmentRatioNeedsConfirm = true;
            requiresUserConfirmation = true;
        }
    } else {
        const explicitRatio = normalizeOptionalRatio(result.apportionmentRatio);
        apportionmentRatio = explicitRatio !== null ? explicitRatio : 1;
    }

    const valorDedutivel = calcEffectiveDeductionAmount(
        valorTotal,
        deductibleStatus,
        apportionmentRatio
    );

    const displayApportionmentRatio = apportionmentRatio !== null
        ? apportionmentRatio
        : (deductibleStatus === 'partial_apportionment_required' ? 0.5 : 1);

    return {
        ...result,
        dataRecibo: transactionDate,
        categoriaCode: catCode,
        valorTotal,
        valorConsumotax8: valorTax8,
        valorConsumotax10: valorTax10,
        valorConsumotax: totalTax,
        rate10Gross,
        rate8ReducedGross,
        exemptOrNonTaxable,
        numeroInvoice: invoiceNumber,
        invoiceFormatValid,
        apportionmentRatio: displayApportionmentRatio,
        apportionmentRatioNeedsConfirm,
        valorDedutivel,
        personalDeductionHint,
        hardNonDeductibleRule: isHardNonDeductibleRule,
        fiscal: {
            ...fiscal,
            invoiceComplianceStatus: complianceStatus,
            creditStatus,
            appliedCreditRate,
            bookOnlyException,
            nonDeductibleTaxAddedToCostJpy,
            effectiveAmountForThresholdsJpy,
            notes: str(fiscal.notes),
        },
        accounting: {
            ...accounting,
            deductibleStatus,
            specialRegime,
            municipalTaxAlert,
            stampDutyExemptByCard,
        },
        preservation: {
            ...preservation,
            meets200Dpi,
            uploadDeadlineStatus,
            retentionYears,
            retentionUntil,
            missingMandatoryFields: Array.isArray(preservation.missingMandatoryFields)
                ? preservation.missingMandatoryFields.map(str)
                : [],
        },
        requiresUserConfirmation,
        followUpQuestions,
        riskFlags,
    };
}

/**
 * Processa a imagem/PDF do recibo com Gemini API.
 * Aceita `Blob`/`File` (recomendado no mobile — base64 existe apenas transitoriamente)
 * ou data URL string (compatibilidade).
 *
 * @param {Blob|File|string} imageInput - Blob/File ou Base64 data URL
 * @param {string|null} userApiKey - Chave de API do Gemini do usuário (opcional)
 * @param {object|null} userProfile - Perfil fiscal (buildUserProfile) enviado ao modelo
 * @returns {Promise<object>} Dados extraídos + avaliação fiscal FY2026 validada
 */
export async function processReceiptWithAI(imageInput, userApiKey = null, userProfile = null, options = {}) {
    const locale = getLocale();
    const onStatus = typeof options?.onStatus === 'function' ? options.onStatus : null;
    const apiKeyToUse = userApiKey || GEMINI_API_KEY;

    if (!apiKeyToUse) {
        throw new Error(ot('aiReceipt.errMissingKey', {}, locale));
    }

    let { mimeType, base64 } = await resolveImageInputToBase64(imageInput);
    const prompt = buildReceiptPrompt(locale, userProfile);

    console.log('[ai-receipt] Calling Gemini API (FY2026 rules)...');

    const contentsPayload = [{
        parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: base64 } }
        ]
    }];

    // Libera referência ao base64 imediatamente após montar o payload
    base64 = '';
    mimeType = '';

    const modelList = await discoverLatestGeminiModels(apiKeyToUse);
    let response = null;
    let lastErrorStatus = 0;
    let lastErrorText = '';
    let usedModel = modelList[0];

    for (let m = 0; m < modelList.length; m++) {
        const model = modelList[m];
        const url = `${GEMINI_API_BASE}/${model}:generateContent`;
        const generationConfig = {
            temperature: 0.1,
            maxOutputTokens: 2048,
            responseMimeType: 'application/json',
        };
        // Desativa thinking tokens em modelos 2.5 para reduzir latência de ~25s para ~2-4s
        if (model.startsWith('gemini-2.5-')) {
            generationConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        const bodyJson = JSON.stringify({
            contents: contentsPayload,
            generationConfig,
        });

        usedModel = model;
        const t0 = Date.now();
        console.log(`[ai-receipt] Calling ${model} (timeout ${REQUEST_TIMEOUT_MS}ms)...`);
        if (onStatus) onStatus(model, m + 1, modelList.length);

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

        try {
            response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': apiKeyToUse,
                },
                body: bodyJson,
                signal: controller.signal,
            });
        } catch (fetchErr) {
            clearTimeout(timeoutId);
            const elapsed = Date.now() - t0;
            const isTimeout = fetchErr?.name === 'AbortError';
            lastErrorStatus = isTimeout ? 504 : 0;
            lastErrorText = isTimeout
                ? `Timeout after ${Math.round(elapsed / 1000)}s on ${model}`
                : (fetchErr?.message || 'Network error');
            console.warn(`[ai-receipt] ${model} ${isTimeout ? 'timed out' : 'network error'} (${elapsed}ms):`, lastErrorText);
            response = null;
            continue;
        }
        clearTimeout(timeoutId);

        const elapsed = Date.now() - t0;
        if (response.ok) {
            console.log(`[ai-receipt] Success with ${model} in ${elapsed}ms`);
            break;
        }

        lastErrorStatus = response.status;
        lastErrorText = await response.text();
        console.warn(`[ai-receipt] ${model} failed (${lastErrorStatus}) in ${elapsed}ms:`, lastErrorText);

        // Erros de chave/permissão (401/403) param imediatamente
        if (!FALLBACK_STATUS.has(lastErrorStatus)) {
            throw new Error(ot('aiReceipt.errApi', { status: lastErrorStatus, detail: lastErrorText }, locale));
        }
    }

    if (!response || !response.ok) {
        console.error('[ai-receipt] All Gemini models failed:', lastErrorStatus, lastErrorText);
        throw new Error(ot('aiReceipt.errApi', { status: lastErrorStatus || 504, detail: lastErrorText }, locale));
    }

    const result = await response.json();
    const text = extractTextFromGemini(result);

    console.log('[ai-receipt] Gemini response text:', text);

    const jsonStr = extractJSON(text);

    if (!jsonStr) {
        console.error('[ai-receipt] Could not extract JSON from:', text);
        throw new Error(ot('aiReceipt.errParse', {}, locale));
    }

    const parsed = JSON.parse(jsonStr);

    const ex = parsed.extracted_data || {};
    const tax = parsed.consumption_tax_assessment || {};
    const acc = parsed.accounting_classification || {};
    const pres = parsed.electronic_preservation_check || {};

    const today = new Date().toISOString().split('T')[0];
    const catCode = String(acc.nta_category_code || '16').padStart(2, '0');
    const cats = getNtaCategories(locale);
    const matchedCat = cats.find(c => c.code === catCode) || cats[cats.length - 1];
    const transactionDate = str(ex.transaction_date) || today;
    const invoiceNumber = str(ex.invoice_registration_number).trim();
    const valorTax8 = toFiniteNumber(ex.tax_rate_8_reduced_tax, 0);
    const valorTax10 = toFiniteNumber(ex.tax_rate_10_tax, 0);
    const confiancaRaw = toFiniteNumber(parsed.confidence_score, 0.5);

    const rawResult = {
        dataRecibo: transactionDate,
        estabelecimento: str(ex.vendor_name) || ot('aiReceipt.unknownStore', {}, locale),
        vendorAddress: str(ex.vendor_address) || null,
        recipientName: str(ex.recipient_name) || null,
        valorTotal: toFiniteNumber(ex.total_amount_tax_inclusive, 0),
        rate10Gross: toFiniteNumber(ex.rate_10_gross, 0),
        rate8ReducedGross: toFiniteNumber(ex.rate_8_reduced_gross, 0),
        exemptOrNonTaxable: toFiniteNumber(ex.exempt_or_non_taxable, 0),
        valorConsumotax8: valorTax8,
        valorConsumotax10: valorTax10,
        valorConsumotax: valorTax8 + valorTax10,
        hasReducedTaxMarker: ex.has_reduced_tax_marker === true,
        cardPaymentStatedOnReceipt: ex.card_payment_stated_on_receipt === true,
        hasSingleRoundingPerTaxRateIssue: ex.has_single_rounding_per_tax_rate_issue === true,
        numeroInvoice: invoiceNumber,
        categoriaCode: matchedCat.code,
        categoriaNome: matchedCat.nome,
        confianca: Math.min(Math.max(confiancaRaw, 0), 1),
        justificativa: str(acc.justification_text) || ot('aiReceipt.defaultJustification', {}, locale),
        lineItemsSummary: Array.isArray(ex.line_items_summary) ? ex.line_items_summary.map(str) : [],
        documentType: str(ex.document_type) || 'unknown',
        paymentMethod: str(ex.payment_method) || 'unknown',
        invoiceFormatValid: invoiceNumber ? isValidInvoiceNumber(invoiceNumber) : null,
        fiscal: {
            invoiceComplianceStatus: str(tax.invoice_compliance_status) || 'non_compliant',
            creditStatus: str(tax.credit_status) || 'no_credit',
            appliedCreditRate: toFiniteNumber(tax.applied_credit_rate, 0),
            bookOnlyException: str(tax.book_only_exception_applied) || 'none',
            nonDeductibleTaxAddedToCostJpy: toFiniteNumber(tax.non_deductible_tax_added_to_cost_jpy, 0),
            effectiveAmountForThresholdsJpy: toFiniteNumber(tax.effective_amount_for_thresholds_jpy, 0),
            notes: str(tax.notes),
        },
        accounting: {
            deductibleStatus: str(acc.deductible_status) || 'needs_review',
            primaryAccountJp: str(acc.primary_account_jp) || matchedCat.nome,
            alternativeAccountsJp: Array.isArray(acc.alternative_accounts_jp) ? acc.alternative_accounts_jp.map(str) : [],
            specialRegime: str(acc.special_tax_regime_eligible) || 'none',
            municipalTaxAlert: acc.municipal_depreciable_asset_tax_alert === true,
            stampDutyExemptByCard: acc.stamp_duty_exempt_by_card === true,
        },
        preservation: {
            imageLegibility: str(pres.image_legibility) || 'unknown',
            meets200Dpi: str(pres.meets_200dpi_and_color_24bit) || 'unknown',
            uploadDeadlineStatus: str(pres.upload_deadline_status) || 'unknown',
            missingMandatoryFields: Array.isArray(pres.missing_mandatory_fields) ? pres.missing_mandatory_fields.map(str) : [],
            retentionYears: toFiniteNumber(pres.retention_years_recommended, 7),
        },
        requiresUserConfirmation: parsed.requires_user_confirmation === true,
        followUpQuestions: Array.isArray(parsed.follow_up_questions) ? parsed.follow_up_questions.map(str) : [],
        riskFlags: Array.isArray(parsed.risk_flags) ? parsed.risk_flags.map(str) : [],
        manualEntry: false,
    };

    const validated = applyDeterministicFiscalValidation(rawResult, userProfile, locale);
    console.log('[ai-receipt] Validated FY2026 result:', validated);
    return validated;
}

/**
 * Cria um resultado estruturado para preenchimento manual (sem chave Gemini ou se OCR falhar),
 * aplicando exatamente o mesmo motor determinístico FY2026.
 */
export function createManualReceiptResult(defaults = {}, userProfile = null) {
    const locale = getLocale();
    const today = new Date().toISOString().split('T')[0];
    const cats = getNtaCategories(locale);
    const catCode = String(defaults.categoriaCode || '10').padStart(2, '0');
    const matchedCat = cats.find(c => c.code === catCode) || cats[cats.length - 1];
    const valorTax8 = Math.max(0, toFiniteNumber(defaults.valorConsumotax8, 0));
    const valorTax10 = Math.max(0, toFiniteNumber(defaults.valorConsumotax10, 0));
    const invoiceNumber = str(defaults.numeroInvoice).trim();
    const hasValidInv = invoiceNumber ? isValidInvoiceNumber(invoiceNumber) : false;

    const raw = {
        dataRecibo: str(defaults.dataRecibo) || today,
        estabelecimento: str(defaults.estabelecimento),
        vendorAddress: str(defaults.vendorAddress) || null,
        recipientName: str(defaults.recipientName) || null,
        valorTotal: Math.max(0, toFiniteNumber(defaults.valorTotal, 0)),
        rate10Gross: Math.max(0, toFiniteNumber(defaults.rate10Gross, 0)),
        rate8ReducedGross: Math.max(0, toFiniteNumber(defaults.rate8ReducedGross, 0)),
        exemptOrNonTaxable: Math.max(0, toFiniteNumber(defaults.exemptOrNonTaxable, 0)),
        valorConsumotax8: valorTax8,
        valorConsumotax10: valorTax10,
        valorConsumotax: valorTax8 + valorTax10,
        hasReducedTaxMarker: defaults.hasReducedTaxMarker === true,
        cardPaymentStatedOnReceipt: defaults.cardPaymentStatedOnReceipt === true,
        hasSingleRoundingPerTaxRateIssue: defaults.hasSingleRoundingPerTaxRateIssue === true,
        numeroInvoice: invoiceNumber,
        categoriaCode: matchedCat.code,
        categoriaNome: matchedCat.nome,
        confianca: 1.0,
        justificativa: str(defaults.justificativa),
        lineItemsSummary: Array.isArray(defaults.lineItemsSummary) ? defaults.lineItemsSummary.map(str) : [],
        documentType: str(defaults.documentType) || (hasValidInv ? 'qualified_invoice' : 'non_qualified_receipt'),
        paymentMethod: str(defaults.paymentMethod) || 'unknown',
        invoiceFormatValid: invoiceNumber ? hasValidInv : null,
        apportionmentRatio: defaults.apportionmentRatio,
        fiscal: {
            invoiceComplianceStatus: hasValidInv ? 'compliant' : 'non_compliant',
            creditStatus: hasValidInv ? 'full_credit' : 'partial_transitional',
            appliedCreditRate: hasValidInv ? 1.0 : getTransitionalCreditRate(defaults.dataRecibo || today),
            bookOnlyException: str(defaults.bookOnlyException) || 'none',
            nonDeductibleTaxAddedToCostJpy: 0,
            effectiveAmountForThresholdsJpy: Math.max(0, toFiniteNumber(defaults.valorTotal, 0)),
            notes: '',
        },
        accounting: {
            deductibleStatus: str(defaults.deductibleStatus) || 'deductible',
            primaryAccountJp: matchedCat.nome,
            alternativeAccountsJp: [],
            specialRegime: 'none',
            municipalTaxAlert: false,
            stampDutyExemptByCard: defaults.stampDutyExemptByCard === true,
        },
        preservation: {
            imageLegibility: 'unknown',
            meets200Dpi: 'unknown',
            uploadDeadlineStatus: 'unknown',
            missingMandatoryFields: [],
            retentionYears: getRetentionYears(userProfile || {}),
            retentionUntil: null,
        },
        requiresUserConfirmation: false,
        followUpQuestions: [],
        riskFlags: [],
        manualEntry: true,
    };

    return applyDeterministicFiscalValidation(raw, userProfile, locale);
}

/**
 * Retorna a cor do badge de confiança
 */
export function getConfiancaColor(confianca, locale = getLocale()) {
    const pct = confianca * 100;
    if (pct >= 80) return { bg: '#dcfce7', color: '#16a34a', border: '#bbf7d0', level: 'high', label: ot('aiReceipt.confHigh', {}, locale) };
    if (pct >= 50) return { bg: '#fef9c3', color: '#ca8a04', border: '#fde68a', level: 'medium', label: ot('aiReceipt.confMedium', {}, locale) };
    return { bg: '#fee2e2', color: '#dc2626', border: '#fecaca', level: 'low', label: ot('aiReceipt.confLow', {}, locale) };
}
