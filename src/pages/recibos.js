import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import {
  getNtaCategories,
  processReceiptWithAI,
  getConfiancaColor,
  buildUserProfile,
  createManualReceiptResult,
  applyDeterministicFiscalValidation,
  SCANNER_MIN_LONG_EDGE_PX,
  SCANNER_MIN_SHORT_EDGE_PX,
} from '../ai-receipt.js';
import { verifyInvoiceNumber, renderInvoiceVerifyResult } from '../invoice-api.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { getLocale, getIntlLocale, renderLangSwitcher } from '../i18n.js';
import { ot } from '../locales/ops-i18n.js';
import { tt } from '../locales/tax-i18n.js';
import { calcEffectiveDeductionAmount, isValidInvoiceNumber, toFiniteNumber } from '../tax/rules-jp.js';
import { buildSyncedJournalEntries } from '../ledger/ledger-sync.js';

const BASE_PROFILE_SELECT = 'gemini_api_key, regime_declaracao, regime_por_ano, ano_fiscal_atual';
const EXTENDED_PROFILE_SELECT = [
  BASE_PROFILE_SELECT,
  'blue_return_tier',
  'consumption_tax_method',
  'simplified_business_class',
  'accounting_method',
  'invoice_small_amount_exception_eligible',
  'employee_count',
  'business_apportionment_ratio',
  'business_tax_type',
  'prior_prior_year_revenue',
  'has_carryforward_loss',
].join(', ');

const MAX_LONG_EDGE_PX = 2400; // Preserva ≥200dpi A4 (2338×1654px) evitando OOM no Android
const JPEG_QUALITY = 0.85;
const MAX_PDF_BYTES = 15 * 1024 * 1024; // 15 MB

const SUPPORTED_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const UNSUPPORTED_EXT_RE = /\.(heic|heif|dng|raw|cr2|cr3|nef|arw|orf|rw2|tiff|tif)$/i;

const DOC_TYPE_KEYS = {
  qualified_invoice: 'aiReceipt.fiscalDocQualified',
  simplified_qualified_invoice: 'aiReceipt.fiscalDocSimplified',
  non_qualified_receipt: 'aiReceipt.fiscalDocNonQualified',
  card_store_slip: 'aiReceipt.fiscalDocCardStoreSlip',
  card_monthly_statement: 'aiReceipt.fiscalDocCardStatement',
  internal_cash_slip: 'aiReceipt.fiscalDocCashSlip',
  tax_notice: 'aiReceipt.fiscalDocTaxNotice',
  ic_charge_receipt: 'aiReceipt.fiscalDocIcCharge',
  general_document: 'aiReceipt.fiscalDocGeneral',
  unknown: 'aiReceipt.fiscalDocUnknown',
};

const EXT_FROM_MIME = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

function loc(pt, jp, en, es, locale = getLocale()) {
  if (locale === 'jp') return jp;
  if (locale === 'en') return en;
  if (locale === 'es') return es;
  return pt;
}

function isMissingColumnError(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  const details = String(error.details || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('could not find the') ||
    details.includes('does not exist')
  );
}

function isMissingTableError(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || error.details || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('does not exist')) ||
    msg.includes('schema cache')
  );
}

function isLedgerLockError(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '23514' ||
    msg.includes('locked') ||
    msg.includes('優良な電子帳簿') ||
    msg.includes('append-only') ||
    msg.includes('赤黒訂正')
  );
}

function parseNumericInput(raw, fallback = 0) {
  if (raw === null || raw === undefined) return fallback;
  const s = String(raw).trim();
  if (s === '') return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

function formatBytes(bytes) {
  const b = toFiniteNumber(bytes, 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function getComplianceStatusLabel(status, locale) {
  const s = String(status || '').toLowerCase();
  if (s === 'compliant') return loc('Conforme (適格請求書)', '適格請求書準拠', 'Compliant (qualified invoice)', 'Conforme (factura calificada)', locale);
  if (s === 'simplified_compliant') return loc('Fatura simplificada válida', '適格簡易請求書準拠', 'Simplified invoice compliant', 'Factura simplificada válida', locale);
  if (s === 'non_compliant') return loc('Não conforme (sem fatura qualificada)', 'インボイス要件未充足', 'Non-compliant (no qualified invoice)', 'No conforme (sin factura calificada)', locale);
  if (s === 'not_required_exception') return loc('Exceção legal (dispensa fatura)', '帳簿のみ保存特例', 'Book-only legal exception', 'Excepción legal (solo libros)', locale);
  if (s === 'not_applicable') return loc('Não aplicável', '対象外', 'Not applicable', 'No aplicable', locale);
  return ot('aiReceipt.fiscalDocUnknown', {}, locale);
}

function getSpecialRegimeLabel(regime, locale) {
  const r = String(regime || '').toLowerCase();
  if (r === 'under_100k_expense') return loc('Despesa imediata (< ¥100.000)', '消耗品費（10万円未満・全額経費）', 'Immediate expense (< ¥100,000)', 'Gasto inmediato (< ¥100.000)', locale);
  if (r === 'lump_sum_3yr_under_200k') return loc('Amortização em 3 anos (< ¥200.000)', '一括償却資産（3年均等）', '3-yr lump-sum (< ¥200,000)', 'Amortización 3 años (< ¥200.000)', locale);
  if (r === 'sme_instant_under_300k_pre_apr2026') return loc('Ativo de pequeno valor (< ¥300.000, até mar/2026)', '少額減価償却資産（30万円未満・〜2026/03）', 'Small asset instant (< ¥300,000 pre-Apr 2026)', 'Activo pequeño (< ¥300.000 pre-abr 2026)', locale);
  if (r === 'sme_instant_under_400k') return loc('Ativo de pequeno valor (< ¥400.000, FY2026)', '少額減価償却資産（40万円未満・FY2026）', 'Small asset instant (< ¥400,000 FY2026)', 'Activo pequeño (< ¥400.000 FY2026)', locale);
  if (r === 'repair_under_200k') return loc('Reparo imediato (< ¥200.000)', '修繕費（20万円未満）', 'Repair expense (< ¥200,000)', 'Reparación (< ¥200.000)', locale);
  if (r === 'repair_under_600k') return loc('Reparo provável (< ¥600.000)', '修繕費（60万円未満基準）', 'Likely repair (< ¥600,000)', 'Reparación probable (< ¥600.000)', locale);
  if (r === 'meal_exclusion_under_10k') return loc('Exclusão de refeição (≤ ¥10.000/pessoa, PJ)', '飲食費1万円以下除外（法人）', 'Meal exclusion (≤ ¥10,000/person, corp)', 'Exclusión comida (≤ ¥10.000/persona, PJ)', locale);
  return regime;
}

function formatRiskFlag(rawFlag, locale) {
  const f = String(rawFlag || '').trim();
  const upper = f.toUpperCase();
  if (!f) return '';
  if (upper.includes('ALCOHOL')) return loc('Bebida alcoólica: confirme se foi consumo pessoal ou despesa com cliente/parceiro.', '酒類が含まれています：私用か接待等の業務利用か確認してください。', 'Contains alcohol: confirm whether personal or client/business related.', 'Contiene alcohol: confirme si fue personal o de negocio.', locale);
  if (upper === 'SCANNER_PRESERVATION_LATE_UPLOAD' || upper === 'UPLOAD_EXCEEDS_7_BUSINESS_DAYS') return loc('Prazo de ~7 dias úteis para digitalização (電帳法) pode ter sido excedido.', 'スキャナ保存の目安（約7営業日）を超えている可能性があります。', 'Scanner upload may exceed the ~7 business-day guideline.', 'La digitalización puede exceder el plazo de ~7 días hábiles.', locale);
  if (upper === 'IMAGE_BELOW_200DPI_A4') return loc('Imagem abaixo de 200 dpi A4 (2338×1654 px) — guarde o comprovante original.', '画像解像度がA4 200dpi（2338×1654px）未満です。原本の保管を推奨します。', 'Image is below A4 200 dpi (2338×1654 px) — keep the original receipt.', 'Imagen inferior a A4 200 dpi (2338×1654 px): conserve el original.', locale);
  if (upper === 'INVALID_INVOICE_FORMAT') return loc('Número T+13 dígitos com formato inválido.', '登録番号（T+13桁）の形式が正しくありません。', 'Invalid T+13 invoice registration format.', 'Formato inválido del número T+13.', locale);
  if (upper === 'MISSING_INVOICE_NUMBER') return loc('Número de registro T+13 ausente no recibo.', 'インボイス登録番号（T+13桁）が見つかりません。', 'T+13 invoice registration number is missing.', 'Falta el número de registro T+13.', locale);
  if (upper === 'DISALLOWED_DOCUMENT_FOR_INVOICE_CREDIT') return loc('Extrato mensal de cartão ou vale interno não dá direito a crédito de imposto.', 'カード利用明細・出金伝票は仕入税額控除の対象外です。', 'Card monthly statement or internal slip is not eligible for input tax credit.', 'El extracto mensual o vale interno no otorga crédito fiscal.', locale);
  if (upper === 'TAX_AMOUNT_ESTIMATED') return loc('Imposto de consumo estimado automaticamente — confira o valor no recibo.', '消費税額を自動推定しました。レシート記載額をご確認ください。', 'Consumption tax amount was estimated — please verify against the receipt.', 'Impuesto de consumo estimado — verifique en el recibo.', locale);
  if (upper === 'SMALL_AMOUNT_EXCEPTION_NOT_ELIGIBLE') return loc('Exceção de pequeno valor (< ¥10.000) não aplicável a este perfil/data.', '少額特例（1万円未満）の対象外です。', 'Small-amount exception (< ¥10,000) is not eligible for this profile/date.', 'La excepción de pequeño valor (< ¥10.000) no aplica.', locale);
  if (upper === 'ASSET_100K_TO_200K_LUMP_SUM_3YR') return loc('Item entre ¥100.000 e ¥199.999: elegível para amortização em 3 anos (一括償却資産).', '10万円以上20万円未満：一括償却資産（3年均等）の対象です。', 'Item ¥100k–¥199k: eligible for 3-year lump-sum depreciation.', 'Artículo ¥100k–¥199k: elegible para amortización en 3 años.', locale);
  if (upper.startsWith('SMALL_DEPRECIABLE_ASSET_UNDER_')) return loc('Ativo de pequeno valor: dedutível imediatamente (Declaração Azul), mas sujeito a 償却資産税.', '少額減価償却資産の特例：即時償却可ですが償却資産税の対象です。', 'Small depreciable asset: instant write-off eligible (Blue), taxable under municipal asset tax.', 'Activo pequeño: deducible al instante (Azul), sujeto a impuesto municipal.', locale);
  if (upper === 'SME_INSTANT_INELIGIBLE') return loc('Regra especial de ativo pequeno não elegível (exige Declaração Azul e limite de funcionários).', '少額特例の対象外（青色申告・従業員上限を満たしていません）。', 'Small-asset instant rule not eligible (requires Blue Return and employee limit).', 'Regla especial de activo pequeño no elegible.', locale);
  if (upper === 'DEPRECIABLE_ASSET_NORMAL') return loc('Ativo sujeito à depreciação normal (固定資産 / 減価償却費).', '通常の減価償却（固定資産）として計上が必要です。', 'Requires standard fixed-asset depreciation.', 'Requiere depreciación normal de activo fijo.', locale);
  if (upper === 'CHECK_STAMP_DUTY_EXEMPTION') return loc('Compra ≥ ¥50.000 no cartão: verifique se consta "クレジットカード利用" (isenção de selo).', '5万円以上のカード決済：収入印紙非課税のため「クレジットカード利用」の記載を確認してください。', 'Card purchase ≥ ¥50,000: check for "クレジットカード利用" (stamp duty exemption).', 'Compra ≥ ¥50.000 con tarjeta: verifique "クレジットカード利用" (exención de timbre).', locale);
  if (upper === 'IC_CHARGE_NOT_EXPENSE') return loc('Recarga de cartão IC (Suica/PASMO) não é despesa até ser efetivamente usada.', 'ICカードチャージは利用時まで経費計上できません。', 'IC card charge is not deductible until actually spent on transit.', 'La recarga de tarjeta IC no es deducible hasta su uso.', locale);
  if (upper === 'PRIVATE_EXPENSE_WARNING') return loc('Item geralmente considerado pessoal — confirme relação direta com o negócio.', '私用とみなされやすい項目です。業務との関連を確認してください。', 'Often treated as personal — confirm direct business purpose.', 'Suele considerarse personal — confirme relación con el negocio.', locale);
  if (upper === 'PERSONAL_DEDUCTION_NOT_EXPENSE') return loc('Não é despesa comercial — verifique lançamento como dedução pessoal (所得控除).', '事業経費ではなく、所得控除（社会保険料・医療費等）として申告してください。', 'Not a business expense — claim under personal income deductions instead.', 'No es gasto comercial — verifique deducción personal.', locale);
  if (upper === 'NON_DEDUCTIBLE_TAX' || upper === 'NON_DEDUCTIBLE_PENALTY') return loc('Imposto ou multa estritamente não dedutível (所得税法 Art. 45).', '所得税・住民税・罰金等は必要経費になりません（所得税法45条）。', 'Strictly non-deductible tax or penalty (Income Tax Act Art. 45).', 'Impuesto o multa estrictamente no deducible.', locale);
  if (upper === 'SINGLE_ROUNDING_PER_RATE_ISSUE') return loc('Atenção: o arredondamento do imposto deve ocorrer apenas uma vez por alíquota na fatura.', '消費税の端数処理は税率ごとに1回のみ認められます。', 'Tax rounding is only allowed once per tax rate per invoice.', 'El redondeo del impuesto solo se permite una vez por tasa.', locale);
  if (upper === 'POSSIBLE_PERSONAL_EXPENSE' || upper === 'POTENTIAL_PRIVATE_EXPENSE') return loc('Possível despesa pessoal — confirme se houve uso profissional.', '私的費用の可能性があります。業務利用か確認してください。', 'Possible personal expense — confirm business use.', 'Posible gasto personal — confirme uso profesional.', locale);
  // Fallback amigável para qualquer código UPPER_SNAKE_CASE vindo do LLM
  if (/^[A-Z0-9_]{6,}$/.test(f)) {
    const nice = f.replace(/_/g, ' ').toLowerCase();
    return nice.charAt(0).toUpperCase() + nice.slice(1);
  }
  return f;
}

function formatRiskFlagsList(flags, locale) {
  const out = [];
  for (const raw of (flags || [])) {
    const label = formatRiskFlag(raw, locale);
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

function getDocumentTypeLabel(docType, locale) {
  const key = DOC_TYPE_KEYS[docType] || DOC_TYPE_KEYS.unknown;
  return ot(key, {}, locale);
}

function getCreditLabel(creditStatus, creditRate, locale) {
  if (creditStatus === 'not_applicable_regime') return ot('aiReceipt.fiscalCreditNa', {}, locale);
  if (creditStatus === 'no_credit') return ot('aiReceipt.fiscalCreditNone', {}, locale);
  if (creditRate >= 1) return ot('aiReceipt.fiscalCreditFull', {}, locale);
  if (creditStatus === 'partial_transitional') return ot('aiReceipt.fiscalCreditTransitional', {}, locale);
  return ot('aiReceipt.fiscalCreditNone', {}, locale);
}

function getDeductibleLabel(status, locale) {
  if (status === 'partial_apportionment_required') return ot('aiReceipt.fiscalDeductiblePartial', {}, locale);
  if (status === 'non_deductible') return ot('aiReceipt.fiscalDeductibleNo', {}, locale);
  if (status === 'needs_review') return ot('aiReceipt.fiscalDeductibleReview', {}, locale);
  return ot('aiReceipt.fiscalDeductibleYes', {}, locale);
}

function getDeductibleBadgeClass(status) {
  if (status === 'non_deductible') return 'fiscal-badge-error';
  if (status === 'partial_apportionment_required' || status === 'needs_review') return 'fiscal-badge-warning';
  return 'fiscal-badge-success';
}

function getCreditBadgeClass(creditStatus, creditRate) {
  if (creditStatus === 'not_applicable_regime') return 'fiscal-badge-neutral';
  if (creditRate >= 1) return 'fiscal-badge-success';
  if (creditRate > 0) return 'fiscal-badge-warning';
  return 'fiscal-badge-error';
}

function showToast(html, type = 'success', durationMs = 3500) {
  const toast = document.createElement('div');
  toast.className = `toast ${type === 'success' ? 'toast-success' : `toast-${type}`}`;
  if (type === 'error') {
    toast.style.cssText = 'background:var(--color-error-bg, #fee2e2);color:var(--color-error, #b91c1c);border:1px solid var(--color-error-border, #fecaca);';
  } else if (type === 'warning') {
    toast.style.cssText = 'background:var(--color-warning-bg, #fef9c3);color:var(--color-warning, #92400e);border:1px solid var(--color-warning-border, #fde68a);';
  }
  toast.innerHTML = html;
  document.body.appendChild(toast);
  setTimeout(() => toast.classList.add('toast-show'), 10);
  setTimeout(() => {
    toast.classList.remove('toast-show');
    setTimeout(() => toast.remove(), 300);
  }, durationMs);
}

function generateUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Decodifica imagem via `createImageBitmap` (com orientação EXIF) com fallback `Image`.
 */
async function decodeImageSource(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => { try { bitmap.close(); } catch { /* noop */ } },
      };
    } catch {
      // Fallback para HTMLImageElement em browsers sem suporte a `imageOrientation`
    }
  }

  return await new Promise((resolve, reject) => {
    const tempUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => {
          img.src = '';
          URL.revokeObjectURL(tempUrl);
        },
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(tempUrl);
      reject(new Error('decode_failed'));
    };
    img.src = tempUrl;
  });
}

/**
 * Redimensiona imagens grandes via `<canvas>` offscreen para max 2400px no lado maior
 * (JPEG 0.85, RGB 24-bit), mantendo conformidade ≥200dpi A4 e evitando OOM no Android.
 */
async function compressImageForReceipt(file) {
  const decoded = await decodeImageSource(file);
  const originalWidth = decoded.width;
  const originalHeight = decoded.height;
  const longEdge = Math.max(originalWidth, originalHeight);
  const shortEdge = Math.min(originalWidth, originalHeight);
  const below200Dpi = longEdge < SCANNER_MIN_LONG_EDGE_PX || shortEdge < SCANNER_MIN_SHORT_EDGE_PX;

  const scale = longEdge > MAX_LONG_EDGE_PX ? MAX_LONG_EDGE_PX / longEdge : 1;
  const targetWidth = Math.max(1, Math.round(originalWidth * scale));
  const targetHeight = Math.max(1, Math.round(originalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('canvas_context_unavailable');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(decoded.source, 0, 0, targetWidth, targetHeight);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('to_blob_failed'))),
        'image/jpeg',
        JPEG_QUALITY
      );
    });

    return {
      blob,
      meta: {
        isPdf: false,
        fileName: file.name || 'receipt.jpg',
        mimeType: 'image/jpeg',
        originalWidth,
        originalHeight,
        savedWidth: targetWidth,
        savedHeight: targetHeight,
        isColor24bit: true,
        originalSizeBytes: file.size,
        sizeBytes: blob.size,
        below200Dpi,
      },
    };
  } finally {
    decoded.cleanup();
    // Libera backing store da GPU/RAM imediatamente
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Envia o Blob diretamente para o bucket privado `recibos` do Supabase Storage.
 * Sem base64 / `atob` / truncamento em 200 caracteres.
 */
async function uploadReceiptImage(blob, meta, userId, year) {
  if (!blob) {
    return { url: null, storagePath: null, failed: false, skipped: true };
  }
  const contentType = meta?.mimeType || blob.type || 'image/jpeg';
  const ext = EXT_FROM_MIME[contentType] || 'jpg';
  const path = `${userId}/${year}/${generateUuid()}.${ext}`;
  try {
    const { error } = await supabase.storage
      .from('recibos')
      .upload(path, blob, { contentType, upsert: false });
    if (error) {
      console.warn('[recibos] Storage upload unavailable:', error.message);
      return { url: null, storagePath: null, failed: true, error: error.message };
    }
    return { url: path, storagePath: path, failed: false };
  } catch (err) {
    console.warn('[recibos] Storage upload failed:', err);
    return { url: null, storagePath: null, failed: true, error: err?.message || 'upload_error' };
  }
}

export async function renderRecibos(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { navigate('/login'); return; }

  let currentStep = 1;
  let captureBlob = null;
  let capturePreviewUrl = null;
  let captureMeta = null;
  let isPreparingFile = false;
  let aiResult = null;
  let draft = null;
  let userGeminiKey = null;
  let userPerfilCompleto = null;
  let isSaving = false;
  let saveErrorBanner = '';
  let storageWarningBanner = '';

  function revokePreviewUrl() {
    if (capturePreviewUrl) {
      try {
        URL.revokeObjectURL(capturePreviewUrl);
      } catch { /* noop */ }
      capturePreviewUrl = null;
    }
  }

  function clearCapture() {
    revokePreviewUrl();
    captureBlob = null;
    captureMeta = null;
  }

  // Libera Object URL ao sair da rota `/recibos`
  const onHashChange = () => {
    if (!window.location.hash.includes('recibos')) {
      clearCapture();
      window.removeEventListener('hashchange', onHashChange);
    }
  };
  window.addEventListener('hashchange', onHashChange);

  // Busca o perfil do usuário (nunca seleciona a coluna inexistente `regime`)
  try {
    const extRes = await supabase
      .from('perfil_usuario')
      .select(EXTENDED_PROFILE_SELECT)
      .eq('id', user.id)
      .maybeSingle();

    if (extRes.error && isMissingColumnError(extRes.error)) {
      const baseRes = await supabase
        .from('perfil_usuario')
        .select(BASE_PROFILE_SELECT)
        .eq('id', user.id)
        .maybeSingle();
      if (!baseRes.error && baseRes.data) {
        userPerfilCompleto = baseRes.data;
        userGeminiKey = baseRes.data.gemini_api_key || null;
      }
    } else if (!extRes.error && extRes.data) {
      userPerfilCompleto = extRes.data;
      userGeminiKey = extRes.data.gemini_api_key || null;
    }
  } catch (e) {
    console.warn('[recibos] Failed to load perfil_usuario:', e);
  }

  function getActiveUserProfile(fiscalYearOverride = null) {
    const year = fiscalYearOverride || userPerfilCompleto?.ano_fiscal_atual || new Date().getFullYear();
    const imageMeta = captureMeta ? {
      is_pdf: captureMeta.isPdf === true,
      mime_type: captureMeta.mimeType,
      image_width_px: captureMeta.originalWidth || 0,
      image_height_px: captureMeta.originalHeight || 0,
      is_color_24bit: captureMeta.isColor24bit !== false,
      file_size_bytes: captureMeta.sizeBytes || 0,
    } : {};
    return buildUserProfile(userPerfilCompleto || {}, { year, imageMeta });
  }

  function initDraftFromResult(result) {
    const ratioRaw = result.apportionmentRatio;
    const ratioPct = result.accounting?.deductibleStatus === 'non_deductible'
      ? 0
      : Math.round((ratioRaw !== null && ratioRaw !== undefined ? Number(ratioRaw) : 1) * 100);

    draft = {
      dataRecibo: result.dataRecibo || new Date().toISOString().slice(0, 10),
      estabelecimento: result.estabelecimento || '',
      valorTotal: toFiniteNumber(result.valorTotal, 0),
      valorConsumotax8: toFiniteNumber(result.valorConsumotax8, 0),
      valorConsumotax10: toFiniteNumber(result.valorConsumotax10, 0),
      numeroInvoice: result.numeroInvoice || '',
      invoiceVerificado: false,
      categoriaCode: result.categoriaCode || '10',
      categoriaNome: result.categoriaNome || '',
      justificativa: result.justificativa || '',
      deductibleStatus: result.accounting?.deductibleStatus || 'needs_review',
      apportionmentRatioPct: Math.min(Math.max(ratioPct, 0), 100),
      apportionmentNeedsConfirm: result.apportionmentRatioNeedsConfirm === true,
      userOverrodeDeductible: false,
      manualEntry: result.manualEntry === true,
    };
  }

  function getDraftEffectiveDeductible() {
    if (!draft) return 0;
    const ratio = draft.deductibleStatus === 'non_deductible'
      ? 0
      : Math.min(Math.max(toFiniteNumber(draft.apportionmentRatioPct, 100), 0), 100) / 100;
    return calcEffectiveDeductionAmount(draft.valorTotal, draft.deductibleStatus, ratio);
  }

  function syncResultFromDraft(locale) {
    if (!aiResult || !draft) return;
    const cats = getNtaCategories(locale);
    const matchedCat = cats.find(c => c.code === draft.categoriaCode);
    const year = draft.dataRecibo ? Number(draft.dataRecibo.slice(0, 4)) : null;
    const profile = getActiveUserProfile(Number.isFinite(year) ? year : null);
    const ratio = draft.deductibleStatus === 'non_deductible'
      ? 0
      : Math.min(Math.max(toFiniteNumber(draft.apportionmentRatioPct, 100), 0), 100) / 100;

    aiResult = applyDeterministicFiscalValidation(
      {
        ...aiResult,
        dataRecibo: draft.dataRecibo,
        estabelecimento: draft.estabelecimento,
        valorTotal: draft.valorTotal,
        valorConsumotax8: draft.valorConsumotax8,
        valorConsumotax10: draft.valorConsumotax10,
        numeroInvoice: draft.numeroInvoice,
        categoriaCode: draft.categoriaCode,
        categoriaNome: matchedCat?.nome || draft.categoriaNome || aiResult.categoriaNome,
        justificativa: draft.justificativa,
        apportionmentRatio: ratio,
        accounting: {
          ...(aiResult.accounting || {}),
          deductibleStatus: draft.deductibleStatus,
        },
        manualEntry: draft.manualEntry,
      },
      profile,
      locale,
      { allowUserOverrideNonDeductible: draft.userOverrodeDeductible === true }
    );

    // Regras rígidas (impostos/multas/IC/médico) só bloqueiam automaticamente se o usuário não sobrepôs manualmente
    if (aiResult.hardNonDeductibleRule && !draft.userOverrodeDeductible) {
      draft.deductibleStatus = 'non_deductible';
      draft.apportionmentRatioPct = 0;
    } else if (draft.userOverrodeDeductible) {
      aiResult.accounting.deductibleStatus = draft.deductibleStatus;
    }
  }

  function renderUploadDeadlineBadge(uploadDeadlineStatus, locale) {
    if (uploadDeadlineStatus === 'late_warning') {
      return `
        <div class="alert alert-warning fiscal-warning" style="margin-top: var(--space-3);">
          ${ot('aiReceipt.fiscalAlert', {}, locale)}
          <strong>${ot('aiReceipt.fiscalUploadLate', {}, locale)}</strong>
        </div>
      `;
    }
    if (uploadDeadlineStatus === 'electronic_transaction') {
      return `<span class="fiscal-badge fiscal-badge-info">${escapeHtml(loc('電子取引 (PDF)', '電子取引（PDF）', 'Electronic Tx (PDF)', 'Transacción electr. (PDF)', locale))}</span>`;
    }
    if (uploadDeadlineStatus === 'within_7_business_days') {
      return `<span class="fiscal-badge fiscal-badge-success">${ot('aiReceipt.fiscalUploadOnTime', {}, locale)}</span>`;
    }
    return '';
  }

  function renderInvoiceFormatBadge(invoiceFormatValid, locale) {
    if (invoiceFormatValid === true) {
      return `<span class="fiscal-badge fiscal-badge-success">${ot('aiReceipt.fiscalInvoiceValid', {}, locale)}</span>`;
    }
    if (invoiceFormatValid === false) {
      return `<span class="fiscal-badge fiscal-badge-error">${ot('aiReceipt.fiscalInvoiceFormat', {}, locale)}</span>`;
    }
    return '';
  }

  function renderCapturePreviewBlock(locale, imgClass = 'preview-image') {
    if (!captureMeta) return '';
    if (captureMeta.isPdf) {
      return `
        <div class="card" style="padding: var(--space-4); text-align: center; border: 1px dashed var(--color-border);">
          <div style="font-size: 2.25rem; line-height: 1.2;">📄</div>
          <div style="font-weight: 600; margin-top: var(--space-2); word-break: break-word;">${escapeHtml(captureMeta.fileName || 'receipt.pdf')}</div>
          <div style="font-size: var(--font-size-xs); color: var(--color-text-secondary); margin-top: 4px;">
            PDF · ${escapeHtml(formatBytes(captureMeta.sizeBytes))}
          </div>
          <div style="margin-top: var(--space-2);">
            <span class="fiscal-badge fiscal-badge-info">${escapeHtml(loc('電子取引 (isento de 200dpi)', '電子取引（200dpi対象外）', 'Electronic Tx (no 200dpi check)', 'Electrónica (exenta 200dpi)', locale))}</span>
          </div>
        </div>
      `;
    }
    if (!capturePreviewUrl) return '';
    return `<img src="${capturePreviewUrl}" alt="${ot('recibos.previewAlt', {}, locale)}" class="${imgClass}" />`;
  }

  function renderFiscalPanel(locale, intlLocale) {
    if (!aiResult) return '';
    const fiscal = aiResult.fiscal || {};
    const accounting = aiResult.accounting || {};
    const preservation = aiResult.preservation || {};
    const creditRate = toFiniteNumber(fiscal.appliedCreditRate, 0);
    const creditStatus = fiscal.creditStatus || 'no_credit';
    const creditLabel = getCreditLabel(creditStatus, creditRate, locale);
    const deductStatus = draft?.deductibleStatus || accounting.deductibleStatus || 'needs_review';
    const deductLabel = getDeductibleLabel(deductStatus, locale);
    const retentionYears = toFiniteNumber(preservation.retentionYears, 7);
    const retentionUntil = preservation.retentionUntil || null;
    const docTypeLabel = getDocumentTypeLabel(aiResult.documentType, locale);
    const nonDedTax = toFiniteNumber(fiscal.nonDeductibleTaxAddedToCostJpy, 0);
    const effectiveAmount = toFiniteNumber(fiscal.effectiveAmountForThresholdsJpy, draft?.valorTotal || 0);
    const specialRegime = accounting.specialRegime && accounting.specialRegime !== 'none'
      ? accounting.specialRegime
      : '';
    const uploadStatus = preservation.uploadDeadlineStatus || 'unknown';
    const isLateUpload = uploadStatus === 'late_warning';

    return `
      <div class="fiscal-panel" style="margin-top: var(--space-4);">
        <div class="fiscal-panel-row">
          <span class="fiscal-badge fiscal-badge-info">${escapeHtml(ot('aiReceipt.fiscalDocument', {}, locale))}: ${escapeHtml(docTypeLabel)}</span>
          <span class="fiscal-badge fiscal-badge-neutral">${escapeHtml(getComplianceStatusLabel(fiscal.invoiceComplianceStatus, locale))}</span>
          ${renderInvoiceFormatBadge(aiResult.invoiceFormatValid, locale)}
        </div>

        <div class="fiscal-panel-row">
          <span class="fiscal-badge ${getCreditBadgeClass(creditStatus, creditRate)}">
            ${escapeHtml(ot('aiReceipt.fiscalCredit', {}, locale))}: ${escapeHtml(creditLabel)} (${Math.round(creditRate * 100)}%)
          </span>
          <span class="fiscal-badge ${getDeductibleBadgeClass(deductStatus)}" id="live-deduct-status-badge">
            ${escapeHtml(ot('aiReceipt.fiscalDeductible', {}, locale))}: ${escapeHtml(deductLabel)}
          </span>
          ${!isLateUpload ? renderUploadDeadlineBadge(uploadStatus, locale) : ''}
        </div>

        <div class="fiscal-panel-row" style="font-size: var(--font-size-xs); color: var(--color-text-secondary);">
          <span><strong>${escapeHtml(ot('aiReceipt.fiscalRetention', {}, locale))}:</strong> ${escapeHtml(ot('aiReceipt.fiscalRetentionYears', { years: retentionYears }, locale))}${retentionUntil ? ` (${escapeHtml(loc('até', '期限', 'until', 'hasta', locale))} ${escapeHtml(retentionUntil)})` : ''}</span>
          <span><strong>${escapeHtml(ot('aiReceipt.fiscalEffectiveAmount', {}, locale))}:</strong> ¥${Math.round(effectiveAmount).toLocaleString(intlLocale)}</span>
          ${nonDedTax > 0 ? `<span><strong>${escapeHtml(ot('aiReceipt.fiscalNonDeductibleTax', {}, locale))}:</strong> ¥${Math.round(nonDedTax).toLocaleString(intlLocale)}</span>` : ''}
        </div>

        ${preservation.meets200Dpi === 'fail' ? `
          <div class="fiscal-panel-row">
            <span class="fiscal-badge fiscal-badge-warning">⚠️ ${escapeHtml(loc(
              `Resolução abaixo de A4 200dpi (${SCANNER_MIN_LONG_EDGE_PX}×${SCANNER_MIN_SHORT_EDGE_PX}px)`,
              `解像度がA4 200dpi（${SCANNER_MIN_LONG_EDGE_PX}×${SCANNER_MIN_SHORT_EDGE_PX}px）未満です`,
              `Resolution below A4 200dpi (${SCANNER_MIN_LONG_EDGE_PX}×${SCANNER_MIN_SHORT_EDGE_PX}px)`,
              `Resolución inferior a A4 200dpi (${SCANNER_MIN_LONG_EDGE_PX}×${SCANNER_MIN_SHORT_EDGE_PX}px)`,
              locale
            ))}</span>
          </div>
        ` : ''}

        ${specialRegime ? `
          <div class="fiscal-panel-row">
            <span class="fiscal-badge fiscal-badge-info">${escapeHtml(ot('aiReceipt.fiscalSpecialRegime', {}, locale))}: ${escapeHtml(getSpecialRegimeLabel(specialRegime, locale))}</span>
          </div>
        ` : ''}

        ${accounting.stampDutyExemptByCard ? `
          <div class="fiscal-panel-row">
            <span class="fiscal-badge fiscal-badge-info">${escapeHtml(ot('aiReceipt.fiscalStampExempt', {}, locale))}</span>
          </div>
        ` : ''}

        ${aiResult.personalDeductionHint ? `
          <div class="fiscal-panel-row">
            <span class="fiscal-badge fiscal-badge-warning">${escapeHtml(aiResult.personalDeductionHint)}</span>
          </div>
        ` : ''}
      </div>

      ${isLateUpload ? renderUploadDeadlineBadge(uploadStatus, locale) : ''}

      ${accounting.municipalTaxAlert ? `
        <div class="alert alert-warning fiscal-warning" style="margin-top: var(--space-3);">
          ${escapeHtml(ot('aiReceipt.fiscalMunicipalAlert', {}, locale))}
        </div>
      ` : ''}

      ${aiResult.requiresUserConfirmation ? `
        <div class="alert alert-warning fiscal-confirm" style="margin-top: var(--space-3);">
          ${escapeHtml(ot('aiReceipt.fiscalAlert', {}, locale))} — ${escapeHtml(ot('aiReceipt.fiscalNoteDisclaimer', {}, locale))}
        </div>
      ` : ''}
    `;
  }

  function renderStepIndicator(locale) {
    return `
      <div class="wizard-steps">
        <div class="wizard-step ${currentStep >= 1 ? 'wizard-step-active' : ''} ${currentStep > 1 ? 'wizard-step-done' : ''}">
          <div class="wizard-step-num">${currentStep > 1 ? '✓' : '1'}</div>
          <span>${ot('recibos.stepCapture', {}, locale)}</span>
        </div>
        <div class="wizard-line ${currentStep > 1 ? 'wizard-line-done' : ''}"></div>
        <div class="wizard-step ${currentStep >= 2 ? 'wizard-step-active' : ''} ${currentStep > 2 ? 'wizard-step-done' : ''}">
          <div class="wizard-step-num">${currentStep > 2 ? '✓' : '2'}</div>
          <span>${ot('recibos.stepReview', {}, locale)}</span>
        </div>
        <div class="wizard-line ${currentStep > 2 ? 'wizard-line-done' : ''}"></div>
        <div class="wizard-step ${currentStep >= 3 ? 'wizard-step-active' : ''}">
          <div class="wizard-step-num">3</div>
          <span>${ot('recibos.stepClassify', {}, locale)}</span>
        </div>
      </div>
    `;
  }

  function renderStep1(locale) {
    return `
      <div class="wizard-content">
        ${!userGeminiKey ? `
          <div class="alert alert-warning" style="margin-bottom: var(--space-4);">
            ${ot('recibos.missingKeyAlert', {}, locale)}
            <div style="margin-top: var(--space-2); font-size: var(--font-size-sm);">
              ${escapeHtml(ot('aiReceipt.fiscalManualFallback', {}, locale))}
            </div>
          </div>
        ` : ''}
        ${!captureBlob ? `
          <div class="capture-zone">
            <div class="capture-icon">📷</div>
            <h2>${ot('recibos.captureHeading', {}, locale)}</h2>
            <p>${ot('recibos.captureDesc', {}, locale)}</p>
            <div class="capture-actions">
              <label class="btn btn-primary btn-lg capture-btn ${isPreparingFile ? 'disabled' : ''}" for="camera-input">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
                ${isPreparingFile ? escapeHtml(ot('recibos.processing', {}, locale)) : ot('recibos.takePhoto', {}, locale)}
              </label>
              <input type="file" id="camera-input" accept="image/jpeg,image/png,image/webp" capture="environment" style="display:none;" ${isPreparingFile ? 'disabled' : ''} />

              <label class="btn btn-outline btn-lg ${isPreparingFile ? 'disabled' : ''}" for="file-input">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                ${ot('recibos.uploadFile', {}, locale)}
              </label>
              <input type="file" id="file-input" accept="image/jpeg,image/png,image/webp,application/pdf" style="display:none;" ${isPreparingFile ? 'disabled' : ''} />

              <button type="button" class="btn btn-outline btn-lg" id="btn-manual-entry" ${isPreparingFile ? 'disabled' : ''}>
                ✍️ ${escapeHtml(ot('despesas.newManual', {}, locale))}
              </button>
            </div>
            <p class="capture-hint">${ot('recibos.acceptedFormats', {}, locale)}</p>
          </div>
        ` : `
          <div class="preview-zone">
            <h2>${ot('recibos.previewHeading', {}, locale)}</h2>
            <div class="preview-image-wrap">
              ${renderCapturePreviewBlock(locale, 'preview-image')}
            </div>
            ${captureMeta && !captureMeta.isPdf ? `
              <div style="text-align:center; font-size: var(--font-size-xs); color: var(--color-text-secondary); margin-bottom: var(--space-3);">
                ${escapeHtml(`${captureMeta.originalWidth}×${captureMeta.originalHeight}px → ${captureMeta.savedWidth}×${captureMeta.savedHeight}px · ${formatBytes(captureMeta.sizeBytes)}`)}
              </div>
              ${captureMeta.below200Dpi ? `
                <div class="alert alert-warning" style="margin-bottom: var(--space-3); font-size: var(--font-size-xs);">
                  ⚠️ ${escapeHtml(loc(
                    `Aviso: a imagem original (${captureMeta.originalWidth}×${captureMeta.originalHeight}px) está abaixo do recomendado para A4 200dpi (${SCANNER_MIN_LONG_EDGE_PX}×${SCANNER_MIN_SHORT_EDGE_PX}px).`,
                    `注意：元画像（${captureMeta.originalWidth}×${captureMeta.originalHeight}px）はA4 200dpi推奨（${SCANNER_MIN_LONG_EDGE_PX}×${SCANNER_MIN_SHORT_EDGE_PX}px）未満です。`,
                    `Warning: original image (${captureMeta.originalWidth}×${captureMeta.originalHeight}px) is below recommended A4 200dpi (${SCANNER_MIN_LONG_EDGE_PX}×${SCANNER_MIN_SHORT_EDGE_PX}px).`,
                    `Aviso: la imagen original (${captureMeta.originalWidth}×${captureMeta.originalHeight}px) está por debajo de A4 200dpi (${SCANNER_MIN_LONG_EDGE_PX}×${SCANNER_MIN_SHORT_EDGE_PX}px).`,
                    locale
                  ))}
                </div>
              ` : ''}
            ` : ''}
            <div class="preview-actions">
              <button class="btn btn-primary btn-lg" id="btn-process" ${!userGeminiKey ? `disabled title="${escapeHtml(ot('recibos.missingKeyTitle', {}, locale))}"` : ''}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a10 10 0 1 0 10 10"/><path d="M12 8v4l3 3"/></svg>
                ${ot('recibos.processWithAi', {}, locale)}
              </button>
              <button type="button" class="btn btn-outline btn-lg" id="btn-manual-entry">
                ✍️ ${escapeHtml(ot('despesas.newManual', {}, locale))}
              </button>
              <button class="btn btn-outline btn-lg" id="btn-cancel-capture">${ot('common.cancel', {}, locale)}</button>
            </div>
          </div>
        `}
      </div>
    `;
  }

  function getConfidenceBadgeStyle(conf) {
    if (conf.level === 'high') {
      return `background:var(--color-success-bg, ${conf.bg});color:var(--color-success, ${conf.color});border:1px solid var(--color-success-border, ${conf.border})`;
    }
    if (conf.level === 'medium') {
      return `background:var(--color-warning-bg, ${conf.bg});color:var(--color-warning, ${conf.color});border:1px solid var(--color-warning-border, ${conf.border})`;
    }
    return `background:var(--color-error-bg, ${conf.bg});color:var(--color-error, ${conf.color});border:1px solid var(--color-error-border, ${conf.border})`;
  }

  function renderStep2(locale, intlLocale) {
    if (!aiResult || !draft) return `<div class="wizard-content"><p>${ot('recibos.processing', {}, locale)}</p></div>`;
    const conf = getConfiancaColor(aiResult.confianca, locale);
    const pct = Math.round(aiResult.confianca * 100);
    const riskFlags = formatRiskFlagsList(aiResult.riskFlags, locale);
    const followUpQuestions = aiResult.followUpQuestions || [];

    return `
      <div class="wizard-content">
        <div class="review-layout">
          ${captureBlob ? `
            <div class="review-preview">
              ${renderCapturePreviewBlock(locale, 'review-thumb')}
            </div>
          ` : ''}
          <div class="review-fields card" ${!captureBlob ? 'style="grid-column: 1 / -1;"' : ''}>
            <div class="review-header">
              <h2>${ot('recibos.extractedHeading', {}, locale)}</h2>
              ${draft.manualEntry ? `
                <span class="fiscal-badge fiscal-badge-info">${escapeHtml(ot('despesas.newManual', {}, locale))}</span>
              ` : `
                <span class="confidence-badge" style="${getConfidenceBadgeStyle(conf)}">
                  ${ot('recibos.ocrBadge', { pct, label: conf.label }, locale)}
                </span>
              `}
            </div>

            <div class="form-grid">
              <div class="form-group">
                <label for="rev-data">${ot('recibos.receiptDate', {}, locale)}</label>
                <input type="date" id="rev-data" value="${escapeHtml(draft.dataRecibo)}" />
              </div>
              <div class="form-group">
                <label for="rev-estabelecimento">${ot('recibos.storeName', {}, locale)}</label>
                <input type="text" id="rev-estabelecimento" value="${escapeHtml(draft.estabelecimento)}" />
              </div>
              <div class="form-group">
                <label for="rev-valor">${ot('recibos.totalAmount', {}, locale)}</label>
                <input type="number" id="rev-valor" value="${draft.valorTotal}" step="1" min="0" />
              </div>
              <div class="form-group">
                <label for="rev-tax-8">${ot('recibos.tax8Label', {}, locale)}</label>
                <input type="number" id="rev-tax-8" value="${draft.valorConsumotax8}" step="1" min="0" />
              </div>
              <div class="form-group">
                <label for="rev-tax-10">${ot('recibos.tax10Label', {}, locale)}</label>
                <input type="number" id="rev-tax-10" value="${draft.valorConsumotax10}" step="1" min="0" />
              </div>
              <div class="form-group form-group-full">
                <label for="rev-invoice">${ot('recibos.invoiceLabel', {}, locale)}</label>
                <div class="invoice-field-row">
                  <input type="text" id="rev-invoice" value="${escapeHtml(draft.numeroInvoice)}" placeholder="T0000000000000" />
                  <button type="button" class="btn btn-outline btn-sm" id="btn-verify-invoice-recibo">🔍 ${ot('common.verify', {}, locale)}</button>
                </div>
                <div id="invoice-verify-result-recibo"></div>
              </div>
            </div>

            ${renderFiscalPanel(locale, intlLocale)}

            ${riskFlags.length > 0 ? `
              <div class="risk-warning-card card" style="margin-top: var(--space-4);">
                <h3 style="margin-bottom: var(--space-2); font-size: var(--font-size-sm);">${escapeHtml(ot('aiReceipt.fiscalRisk', {}, locale))}</h3>
                <ul style="margin: 0; padding-left: 1.2em;">
                  ${riskFlags.map(f => `<li>${escapeHtml(f)}</li>`).join('')}
                </ul>
              </div>
            ` : ''}

            ${followUpQuestions.length > 0 ? `
              <div class="followup-card card" style="margin-top: var(--space-4);">
                <h3 style="margin-bottom: var(--space-2); font-size: var(--font-size-sm);">${escapeHtml(ot('aiReceipt.fiscalFollowUp', {}, locale))}</h3>
                <ul style="margin: 0; padding-left: 1.2em;">
                  ${followUpQuestions.map(q => `<li>${escapeHtml(q)}</li>`).join('')}
                </ul>
              </div>
            ` : ''}

            <div class="review-nav">
              <button class="btn btn-outline" id="btn-back-step1">${ot('common.back', {}, locale)}</button>
              <button class="btn btn-primary" id="btn-to-step3">${ot('recibos.toStep3', {}, locale)}</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function renderStep3(locale, intlLocale) {
    if (!aiResult || !draft) return '';
    const conf = getConfiancaColor(aiResult.confianca, locale);
    const pct = Math.round(aiResult.confianca * 100);
    const categories = getNtaCategories(locale);
    const selectedCat = categories.find(c => c.code === draft.categoriaCode);
    const effectiveDeductible = getDraftEffectiveDeductible();
    const isNonDeductible = draft.deductibleStatus === 'non_deductible';
    const followUpQuestions = aiResult.followUpQuestions || [];
    const riskFlags = formatRiskFlagsList(aiResult.riskFlags, locale);

    return `
      <div class="wizard-content">
        <div class="classification-section card">
          <h2>${ot('recibos.classifyHeading', {}, locale)}</h2>

          ${saveErrorBanner ? `
            <div class="alert alert-danger" style="margin-bottom: var(--space-4);">
              <strong>${escapeHtml(ot('aiReceipt.fiscalSaveError', {}, locale))}</strong>
              <div style="font-size: var(--font-size-xs); margin-top: 4px;">${escapeHtml(saveErrorBanner)}</div>
            </div>
          ` : ''}

          ${storageWarningBanner ? `
            <div class="alert alert-warning" style="margin-bottom: var(--space-4);">
              ${escapeHtml(storageWarningBanner)}
            </div>
          ` : ''}

          <div class="ai-suggestion">
            <div class="ai-suggestion-header">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a10 10 0 1 0 10 10"/><path d="M12 8v4l3 3"/></svg>
              <span>${draft.manualEntry ? escapeHtml(ot('despesas.newManual', {}, locale)) : ot('recibos.aiSuggestion', {}, locale)}</span>
              ${!draft.manualEntry ? `
                <span class="confidence-badge confidence-badge-sm" style="${getConfidenceBadgeStyle(conf)}">
                  ${pct}%
                </span>
              ` : ''}
            </div>
            <div class="ai-suggestion-body">
              <div class="ai-category-display">
                <span class="ai-cat-code">${escapeHtml(draft.categoriaCode)}</span>
                <span class="ai-cat-pt">${escapeHtml(selectedCat?.label || draft.categoriaNome)}</span>
              </div>
              <div style="margin-top: var(--space-2); font-size: var(--font-size-sm); color: var(--color-text-secondary);">
                ${escapeHtml(draft.dataRecibo)} · ${escapeHtml(draft.estabelecimento || '—')} · ¥${Math.round(draft.valorTotal).toLocaleString(intlLocale)}
              </div>
            </div>
          </div>

          <div class="form-grid" style="margin-top: var(--space-5);">
            <div class="form-group form-group-full">
              <label for="class-categoria">${ot('recibos.categoryConfirmLabel', {}, locale)}</label>
              <select id="class-categoria">
                ${categories.map(c =>
                  `<option value="${escapeHtml(c.code)}" ${c.code === draft.categoriaCode ? 'selected' : ''}>${escapeHtml(c.code)} | ${escapeHtml(c.label)}</option>`
                ).join('')}
              </select>
            </div>

            <div class="form-group">
              <label for="class-deductible-status">${escapeHtml(ot('aiReceipt.fiscalDeductible', {}, locale))}</label>
              <select id="class-deductible-status">
                <option value="deductible" ${draft.deductibleStatus === 'deductible' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductibleYes', {}, locale))}</option>
                <option value="partial_apportionment_required" ${draft.deductibleStatus === 'partial_apportionment_required' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductiblePartial', {}, locale))}</option>
                <option value="non_deductible" ${draft.deductibleStatus === 'non_deductible' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductibleNo', {}, locale))}</option>
                <option value="needs_review" ${draft.deductibleStatus === 'needs_review' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductibleReview', {}, locale))}</option>
              </select>
            </div>

            <div class="form-group">
              <label for="class-apportionment-pct">${escapeHtml(ot('aiReceipt.fiscalApportionment', {}, locale))} (%)</label>
              <input type="number" id="class-apportionment-pct" min="0" max="100" step="1"
                value="${isNonDeductible ? 0 : draft.apportionmentRatioPct}"
                ${isNonDeductible ? 'disabled' : ''} />
              ${draft.apportionmentNeedsConfirm && draft.deductibleStatus === 'partial_apportionment_required' ? `
                <small style="color: var(--color-warning, #ca8a04);">${escapeHtml(tt('profile.defaultApportionmentHint', {}, locale))}</small>
              ` : ''}
            </div>

            <div class="form-group form-group-full">
              <div class="fiscal-panel-row" style="padding: var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-2, rgba(148,163,184,0.1));">
                <span><strong>${escapeHtml(ot('despesas.editDeductible', {}, locale))}:</strong></span>
                <strong id="live-deductible-amount" style="font-size: var(--font-size-lg);">¥${Math.round(effectiveDeductible).toLocaleString(intlLocale)}</strong>
                <span style="font-size: var(--font-size-xs); color: var(--color-text-secondary);">/ ¥${Math.round(draft.valorTotal).toLocaleString(intlLocale)}</span>
              </div>
            </div>

            <div class="form-group form-group-full">
              <label for="class-justificativa">${ot('recibos.justificationLabel', {}, locale)}</label>
              <textarea id="class-justificativa" rows="3" style="resize:vertical;font-size:var(--font-size-sm);">${escapeHtml(draft.justificativa)}</textarea>
            </div>
          </div>

          ${renderFiscalPanel(locale, intlLocale)}

          ${riskFlags.length > 0 ? `
            <div class="risk-warning-card card" style="margin-top: var(--space-3);">
              <h3 style="margin-bottom: var(--space-2); font-size: var(--font-size-sm);">${escapeHtml(ot('aiReceipt.fiscalRisk', {}, locale))}</h3>
              <ul style="margin: 0; padding-left: 1.2em;">
                ${riskFlags.map(f => `<li>${escapeHtml(f)}</li>`).join('')}
              </ul>
            </div>
          ` : ''}

          ${followUpQuestions.length > 0 ? `
            <div class="followup-card card" style="margin-top: var(--space-3);">
              <h3 style="margin-bottom: var(--space-2); font-size: var(--font-size-sm);">${escapeHtml(ot('aiReceipt.fiscalFollowUp', {}, locale))}</h3>
              <ul style="margin: 0; padding-left: 1.2em;">
                ${followUpQuestions.map(q => `<li>${escapeHtml(q)}</li>`).join('')}
              </ul>
            </div>
          ` : ''}

          <div class="classification-actions">
            <button class="btn btn-outline" id="btn-back-step2" ${isSaving ? 'disabled' : ''}>${ot('common.back', {}, locale)}</button>
            <div class="classification-save-group">
              <button class="btn btn-outline" id="btn-save-pending" ${isSaving ? 'disabled' : ''}>
                ${ot('recibos.savePending', {}, locale)}
              </button>
              <button class="btn btn-primary btn-lg" id="btn-save-reviewed" ${isSaving ? 'disabled' : ''}>
                ${ot('recibos.saveReviewed', {}, locale)}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function render() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    app.innerHTML = `
      ${renderSidebar('recibos')}
      <div class="app-content-wrapper">
        <main class="main-content">
          <div class="page-container">
            <div class="page-header dashboard-page-header">
              <div>
                <h1>${ot('recibos.title', {}, locale)}</h1>
                <p>${ot('recibos.subtitle', {}, locale)}</p>
              </div>
              <div class="dashboard-header-actions">
                ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
              </div>
            </div>
            ${renderStepIndicator(locale)}
            ${currentStep === 1 ? renderStep1(locale) : ''}
            ${currentStep === 2 ? renderStep2(locale, intlLocale) : ''}
            ${currentStep === 3 ? renderStep3(locale, intlLocale) : ''}
          </div>
        </main>
      </div>
    `;
    bindEvents();
    bindSidebarEvents(() => render());
  }

  async function handleFileSelection(file) {
    if (!file) return;
    const locale = getLocale();
    const fileName = file.name || '';
    const mime = String(file.type || '').toLowerCase();

    // Rejeita formatos não suportados (HEIC/RAW/DNG/TIFF) sem crashar o navegador
    if (UNSUPPORTED_EXT_RE.test(fileName) || (mime && !SUPPORTED_IMAGE_MIMES.has(mime) && mime !== 'application/pdf')) {
      showToast(escapeHtml(loc(
        'Formato não suportado. Use JPG, PNG, WebP ou PDF (HEIC/RAW não são suportados).',
        '非対応形式です。JPG・PNG・WebP・PDFをご使用ください（HEIC/RAW非対応）。',
        'Unsupported format. Please use JPG, PNG, WebP, or PDF (HEIC/RAW not supported).',
        'Formato no compatible. Use JPG, PNG, WebP o PDF (HEIC/RAW no soportados).',
        locale
      )), 'warning', 5000);
      return;
    }

    if (mime === 'application/pdf' || /\.pdf$/i.test(fileName)) {
      if (file.size > MAX_PDF_BYTES) {
        showToast(escapeHtml(loc(
          `PDF muito grande (${formatBytes(file.size)}). Limite máximo: 15 MB.`,
          `PDFが大きすぎます（${formatBytes(file.size)}）。上限は15MBです。`,
          `PDF too large (${formatBytes(file.size)}). Maximum size is 15 MB.`,
          `PDF demasiado grande (${formatBytes(file.size)}). Límite máximo: 15 MB.`,
          locale
        )), 'error', 5000);
        return;
      }
      clearCapture();
      captureBlob = file;
      capturePreviewUrl = null;
      captureMeta = {
        isPdf: true,
        fileName: fileName || 'receipt.pdf',
        mimeType: 'application/pdf',
        originalWidth: 0,
        originalHeight: 0,
        savedWidth: 0,
        savedHeight: 0,
        isColor24bit: true,
        originalSizeBytes: file.size,
        sizeBytes: file.size,
        below200Dpi: false,
      };
      render();
      return;
    }

    // Imagem raster: comprime via offscreen canvas (previne OOM no Android)
    isPreparingFile = true;
    render();
    try {
      const { blob, meta } = await compressImageForReceipt(file);
      clearCapture();
      captureBlob = blob;
      captureMeta = meta;
      capturePreviewUrl = URL.createObjectURL(blob);
    } catch (err) {
      console.error('[recibos] Failed to decode/compress image:', err);
      showToast(escapeHtml(loc(
        'Não foi possível processar a imagem (memória insuficiente ou arquivo corrompido). Tente tirar outra foto ou usar preenchimento manual.',
        '画像を処理できませんでした（メモリ不足またはファイル破損）。撮り直すか手入力をお試しください。',
        'Could not process image (low memory or corrupted file). Try retaking the photo or use manual entry.',
        'No se pudo procesar la imagen (memoria insuficiente o archivo dañado). Intente otra foto o entrada manual.',
        locale
      )), 'error', 6000);
    } finally {
      isPreparingFile = false;
      render();
    }
  }

  async function processImage() {
    if (!captureBlob) return;
    const locale = getLocale();
    const btn = document.getElementById('btn-process');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `
        <svg class="spinner" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10" stroke-linecap="round"/></svg>
        ${ot('recibos.processingWithAi', {}, locale)}
      `;
    }

    try {
      const userProfile = getActiveUserProfile();
      // Passa o Blob diretamente: base64 existe apenas transitoriamente dentro de processReceiptWithAI
      aiResult = await processReceiptWithAI(captureBlob, userGeminiKey, userProfile, {
        onStatus: (model, step, total) => {
          if (btn) {
            btn.innerHTML = `
              <svg class="spinner" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10" stroke-linecap="round"/></svg>
              ${escapeHtml(ot('recibos.processingWithAi', {}, locale))} (${escapeHtml(model)} ${step}/${total})
            `;
          }
        },
      });
      initDraftFromResult(aiResult);
      saveErrorBanner = '';
      storageWarningBanner = '';
      currentStep = 2;
      render();
    } catch (err) {
      showToast(escapeHtml(ot('recibos.errProcess', { msg: err.message || ot('common.unknownError', {}, locale) }, locale)), 'error', 5000);
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = ot('recibos.processWithAi', {}, locale);
      }
    }
  }

  function startManualEntry() {
    const userProfile = getActiveUserProfile();
    aiResult = createManualReceiptResult(
      { dataRecibo: new Date().toISOString().slice(0, 10) },
      userProfile
    );
    initDraftFromResult(aiResult);
    saveErrorBanner = '';
    storageWarningBanner = '';
    currentStep = 2;
    render();
  }

  async function insertWithSchemaFallback(table, fullPayload, basePayload) {
    const res = await supabase.from(table).insert(fullPayload).select().single();
    if (!res.error) {
      return { data: res.data, error: null, usedLegacySchema: false };
    }
    if (isMissingColumnError(res.error)) {
      console.warn(`[recibos] ${table} missing extended FY2026 columns, retrying base schema:`, res.error.message);
      const retryRes = await supabase.from(table).insert(basePayload).select().single();
      return { data: retryRes.data, error: retryRes.error, usedLegacySchema: !retryRes.error };
    }
    return { data: null, error: res.error, usedLegacySchema: false };
  }

  async function saveRecibo(status) {
    if (isSaving || !aiResult || !draft) return;
    const locale = getLocale();

    isSaving = true;
    saveErrorBanner = '';
    syncResultFromDraft(locale);

    const categories = getNtaCategories(locale);
    const dataRecibo = draft.dataRecibo || new Date().toISOString().slice(0, 10);
    const parsedDate = new Date(`${dataRecibo}T00:00:00`);
    const fiscalYear = Number.isNaN(parsedDate.getTime()) ? new Date().getFullYear() : parsedDate.getFullYear();
    const mes = Number.isNaN(parsedDate.getTime()) ? new Date().getMonth() + 1 : parsedDate.getMonth() + 1;

    const estabelecimento = draft.estabelecimento;
    const valorTotal = Math.max(0, toFiniteNumber(draft.valorTotal, 0));
    const valorTax8 = Math.max(0, toFiniteNumber(draft.valorConsumotax8, 0));
    const valorTax10 = Math.max(0, toFiniteNumber(draft.valorConsumotax10, 0));
    const valorTax = valorTax8 + valorTax10;
    const numInvoice = String(draft.numeroInvoice || '').trim();
    const catCode = draft.categoriaCode || '16';
    const selectedCat = categories.find(c => c.code === catCode);
    const justificativa = draft.justificativa || '';
    const confianca = Math.round(toFiniteNumber(aiResult.confianca, 0) * 100);

    const fiscal = aiResult.fiscal || {};
    const preservation = aiResult.preservation || {};
    const accounting = aiResult.accounting || {};

    const effectiveRatio = draft.deductibleStatus === 'non_deductible'
      ? 0
      : Math.min(Math.max(toFiniteNumber(draft.apportionmentRatioPct, 100), 0), 100) / 100;
    const deductibleAmount = calcEffectiveDeductionAmount(valorTotal, draft.deductibleStatus, effectiveRatio);

    // Upload direto do Blob para Supabase Storage (sem base64 / truncamento)
    const uploadRes = await uploadReceiptImage(captureBlob, captureMeta, user.id, fiscalYear);
    let usedStorageWarning = uploadRes.failed;

    const bookOnlyEx = fiscal.bookOnlyException || 'none';
    const fiscalDataObj = {
      document_type: aiResult.documentType || 'unknown',
      invoice_compliance_status: fiscal.invoiceComplianceStatus || 'non_compliant',
      credit_status: fiscal.creditStatus || 'no_credit',
      applied_credit_rate: toFiniteNumber(fiscal.appliedCreditRate, 0),
      // Escreve AMBAS as chaves para compatibilidade total com consumption-tax-engine.js
      book_only_exception_applied: bookOnlyEx,
      book_only_exception: bookOnlyEx,
      non_deductible_tax_added_to_cost_jpy: toFiniteNumber(fiscal.nonDeductibleTaxAddedToCostJpy, 0),
      effective_amount_for_thresholds_jpy: toFiniteNumber(fiscal.effectiveAmountForThresholdsJpy, valorTotal),
      special_tax_regime_eligible: accounting.specialRegime || 'none',
      stamp_duty_exempt_by_card: accounting.stampDutyExemptByCard === true,
      has_reduced_tax_marker: aiResult.hasReducedTaxMarker === true,
      card_payment_stated_on_receipt: aiResult.cardPaymentStatedOnReceipt === true,
      has_single_rounding_per_tax_rate_issue: aiResult.hasSingleRoundingPerTaxRateIssue === true,
      vendor_address: aiResult.vendorAddress || null,
      recipient_name: aiResult.recipientName || null,
      rate_10_gross: toFiniteNumber(aiResult.rate10Gross, 0),
      rate_8_reduced_gross: toFiniteNumber(aiResult.rate8ReducedGross, 0),
      exempt_or_non_taxable: toFiniteNumber(aiResult.exemptOrNonTaxable, 0),
      personal_deduction_hint: aiResult.personalDeductionHint || null,
      notes: fiscal.notes || '',
    };

    const preservationDataObj = {
      image_legibility: preservation.imageLegibility || 'unknown',
      meets_200dpi_and_color_24bit: preservation.meets200Dpi || 'unknown',
      image_width_px: captureMeta?.originalWidth || 0,
      image_height_px: captureMeta?.originalHeight || 0,
      is_color_24bit: captureMeta ? captureMeta.isColor24bit !== false : null,
      is_pdf: captureMeta?.isPdf === true,
      retention_years: toFiniteNumber(preservation.retentionYears, 7),
      retention_until: preservation.retentionUntil || null,
      upload_deadline_status: preservation.uploadDeadlineStatus || 'unknown',
      missing_mandatory_fields: Array.isArray(preservation.missingMandatoryFields)
        ? preservation.missingMandatoryFields
        : [],
    };

    const reciboBasePayload = {
      usuario_id: user.id,
      imagem_url: uploadRes.url,
      texto_ocr: justificativa,
      data_recibo: dataRecibo,
      estabelecimento,
      valor_total: valorTotal,
      valor_consumo_tax: valorTax,
      valor_consumo_tax_8: valorTax8,
      valor_consumo_tax_10: valorTax10,
      numero_invoice: numInvoice || null,
      status_processamento: status,
      confianca_ocr: confianca,
    };

    const reciboFullPayload = {
      ...reciboBasePayload,
      document_type: aiResult.documentType || 'unknown',
      payment_method: aiResult.paymentMethod || 'unknown',
      invoice_verificado: draft.invoiceVerificado === true,
      storage_path: uploadRes.storagePath,
      fiscal_data: fiscalDataObj,
      preservation_data: preservationDataObj,
    };

    const reciboInsert = await insertWithSchemaFallback('recibo', reciboFullPayload, reciboBasePayload);
    if (reciboInsert.error) {
      isSaving = false;
      saveErrorBanner = reciboInsert.error.message || ot('common.unknownError', {}, locale);
      showToast(escapeHtml(ot('aiReceipt.fiscalSaveError', {}, locale)), 'error', 5000);
      render();
      return;
    }

    const reciboId = reciboInsert.data?.id || null;
    if (reciboInsert.usedLegacySchema) {
      usedStorageWarning = true;
    }

    const despesaBasePayload = {
      usuario_id: user.id,
      recibo_id: reciboId,
      data_recibo: dataRecibo,
      descricao: justificativa,
      estabelecimento,
      valor: valorTotal,
      valor_dedutivel: deductibleAmount,
      categoria_code: catCode,
      categoria_nome: selectedCat?.nome || aiResult.categoriaNome,
      campo_formulario: selectedCat?.campo || `expenses_${catCode}`,
      classificacao_automatica: !draft.manualEntry,
      revisado_usuario: status === 'revisado',
      ano_fiscal: fiscalYear,
      mes,
    };

    const despesaFullPayload = {
      ...despesaBasePayload,
      numero_invoice: numInvoice || null,
      invoice_verificado: draft.invoiceVerificado === true,
      valor_consumo_tax_8: valorTax8,
      valor_consumo_tax_10: valorTax10,
      apportionment_ratio: effectiveRatio,
      source: draft.manualEntry ? 'manual' : 'ai_ocr',
      fiscal_data: fiscalDataObj,
      preservation_data: preservationDataObj,
      deductible_status: draft.deductibleStatus,
      applied_credit_rate: toFiniteNumber(fiscal.appliedCreditRate, 0),
      municipality_depreciation_alert: accounting.municipalTaxAlert === true,
    };

    const despesaInsert = await insertWithSchemaFallback('despesa', despesaFullPayload, despesaBasePayload);
    if (despesaInsert.error) {
      if (reciboId) {
        try {
          await supabase.from('recibo').delete().eq('id', reciboId);
        } catch (cleanupErr) {
          console.warn('[recibos] Orphan recibo cleanup failed:', cleanupErr);
        }
      }
      isSaving = false;
      saveErrorBanner = despesaInsert.error.message || ot('common.unknownError', {}, locale);
      showToast(escapeHtml(ot('aiReceipt.fiscalSaveError', {}, locale)), 'error', 5000);
      render();
      return;
    }

    if (despesaInsert.usedLegacySchema) {
      usedStorageWarning = true;
    }

    // V3-17 non-blocking auto-sync hook: despesa → journal_entries/lines/audit_log
    // Strictly wrapped so V2 saves NEVER fail if V3 migration is missing or year is locked.
    const savedDespesa = despesaInsert.data;
    if (savedDespesa?.id) {
      await trySyncDespesaToLedger(savedDespesa, user.id, fiscalYear, locale);
    }

    // Sucesso real — libera Blob/ObjectURL e reseta wizard
    isSaving = false;
    saveErrorBanner = '';
    storageWarningBanner = '';
    currentStep = 1;
    clearCapture();
    aiResult = null;
    draft = null;
    render();

    const statusLabel = status === 'revisado'
      ? ot('recibos.statusReviewed', {}, locale)
      : ot('recibos.statusPending', {}, locale);

    showToast(ot('recibos.toastSaved', { status: escapeHtml(statusLabel) }, locale), 'success', 3200);
    if (usedStorageWarning) {
      showToast(escapeHtml(ot('aiReceipt.fiscalStorageWarning', {}, locale)), 'warning', 5500);
    }
  }

  async function trySyncDespesaToLedger(despesaRow, userId, year, locale) {
    try {
      const fRes = await supabase
        .from('fiscal_year_settings')
        .select('ano_fiscal, locked_at, excellent_electronic_books_enabled')
        .eq('usuario_id', userId)
        .eq('ano_fiscal', year)
        .maybeSingle();

      if (fRes.error) {
        if (isMissingTableError(fRes.error)) return { skipped: 'migration_missing' };
        console.warn('[recibos] V3 fiscal_year_settings check skipped:', fRes.error.message);
        return { skipped: 'settings_error' };
      }
      const fiscalSettings = fRes.data || null;
      if (fiscalSettings?.locked_at) {
        return { skipped: 'year_locked' };
      }

      const existingRes = await supabase
        .from('journal_entries')
        .select('id, entry_no, source_table, source_id, status')
        .eq('usuario_id', userId)
        .eq('ano_fiscal', year);

      if (existingRes.error) {
        if (isMissingTableError(existingRes.error)) return { skipped: 'migration_missing' };
        console.warn('[recibos] V3 journal_entries check skipped:', existingRes.error.message);
        return { skipped: 'ledger_error' };
      }

      const existingEntries = existingRes.data || [];
      const syncOut = buildSyncedJournalEntries({
        year,
        despesas: [{
          ...despesaRow,
          data_despesa: despesaRow.data_recibo || despesaRow.data_despesa,
        }],
        existingEntries,
        profile: userPerfilCompleto || {},
        fiscalSettings,
        usuarioId: userId,
        actorId: userId,
      });

      if (!syncOut.entries.length) {
        return { skipped: 'no_entry_created' };
      }

      const entry = syncOut.entries[0];
      const { id: _tmpEntryId, lines = [], ...entryPayload } = entry;
      const insEntry = await supabase
        .from('journal_entries')
        .insert(entryPayload)
        .select('id')
        .single();

      if (insEntry.error) {
        if (isMissingTableError(insEntry.error)) return { skipped: 'migration_missing' };
        if (String(insEntry.error.code || '') === '23505') return { skipped: 'already_synced' };
        if (isLedgerLockError(insEntry.error)) {
          showToast(escapeHtml(loc(
            'Recibo salvo, mas o ano está travado no 仕訳帳 (優良な電子帳簿保存).',
            '領収書は保存済みですが、仕訳帳がロックされているため自動記帳をスキップしました。',
            'Receipt saved, but journal auto-sync was skipped (year locked / excellent mode).',
            'Recibo guardado, pero se omitió la sincronización contable (año bloqueado).'
            , locale
          )), 'warning', 4500);
          return { skipped: 'locked_or_excellent' };
        }
        console.warn('[recibos] V3 journal_entries insert skipped:', insEntry.error.message);
        return { skipped: 'insert_error' };
      }

      const dbEntryId = insEntry.data.id;
      const linePayloads = lines.map(({ id: _tmpLineId, entry_id: _tmpRef, ...rest }) => ({
        ...rest,
        entry_id: dbEntryId,
      }));
      if (linePayloads.length > 0) {
        const insLines = await supabase.from('journal_lines').insert(linePayloads);
        if (insLines.error) {
          console.warn('[recibos] V3 journal_lines insert warning:', insLines.error.message);
        }
      }

      if (syncOut.auditLog?.length > 0) {
        const { id: _tmpAuditId, entry_id: _tmpAuditRef, ...auditPayload } = syncOut.auditLog[0];
        const insAudit = await supabase.from('journal_audit_log').insert({
          ...auditPayload,
          entry_id: dbEntryId,
          usuario_id: userId,
          actor_id: userId,
        });
        if (insAudit.error) {
          console.warn('[recibos] V3 journal_audit_log insert warning:', insAudit.error.message);
        }
      }

      return { synced: true, entryId: dbEntryId };
    } catch (err) {
      if (!isMissingTableError(err)) {
        console.warn('[recibos] Non-blocking V3 ledger sync failed:', err?.message || err);
      }
      return { skipped: 'exception' };
    }
  }

  function updateLiveDeductibleDisplay() {
    if (!draft) return;
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const amountEl = document.getElementById('live-deductible-amount');
    if (amountEl) {
      amountEl.textContent = `¥${Math.round(getDraftEffectiveDeductible()).toLocaleString(intlLocale)}`;
    }
    const ratioInput = document.getElementById('class-apportionment-pct');
    if (ratioInput) {
      const isNonDed = draft.deductibleStatus === 'non_deductible';
      ratioInput.disabled = isNonDed;
      if (isNonDed) {
        ratioInput.value = '0';
      }
    }
    const badgeEl = document.getElementById('live-deduct-status-badge');
    if (badgeEl) {
      badgeEl.className = `fiscal-badge ${getDeductibleBadgeClass(draft.deductibleStatus)}`;
      badgeEl.textContent = `${ot('aiReceipt.fiscalDeductible', {}, locale)}: ${getDeductibleLabel(draft.deductibleStatus, locale)}`;
    }
  }

  function bindEvents() {
    // Step 1: file/camera inputs
    document.getElementById('camera-input')?.addEventListener('change', (e) => handleFileSelection(e.target.files?.[0]));
    document.getElementById('file-input')?.addEventListener('change', (e) => handleFileSelection(e.target.files?.[0]));

    // Step 1: process / manual / cancel
    document.getElementById('btn-process')?.addEventListener('click', processImage);
    document.getElementById('btn-manual-entry')?.addEventListener('click', startManualEntry);
    document.getElementById('btn-cancel-capture')?.addEventListener('click', () => {
      clearCapture();
      render();
    });

    // Step 2: live sync to draft (preserves 0!)
    document.getElementById('rev-data')?.addEventListener('change', (e) => {
      if (draft) draft.dataRecibo = e.target.value;
    });
    document.getElementById('rev-estabelecimento')?.addEventListener('input', (e) => {
      if (draft) draft.estabelecimento = e.target.value;
    });
    document.getElementById('rev-valor')?.addEventListener('input', (e) => {
      if (draft) draft.valorTotal = parseNumericInput(e.target.value, 0);
    });
    document.getElementById('rev-tax-8')?.addEventListener('input', (e) => {
      if (draft) draft.valorConsumotax8 = parseNumericInput(e.target.value, 0);
    });
    document.getElementById('rev-tax-10')?.addEventListener('input', (e) => {
      if (draft) draft.valorConsumotax10 = parseNumericInput(e.target.value, 0);
    });
    document.getElementById('rev-invoice')?.addEventListener('input', (e) => {
      if (draft) {
        draft.numeroInvoice = e.target.value.trim();
        draft.invoiceVerificado = false;
      }
    });

    // Step 2: navigation
    document.getElementById('btn-back-step1')?.addEventListener('click', () => {
      currentStep = 1;
      render();
    });
    document.getElementById('btn-to-step3')?.addEventListener('click', () => {
      syncResultFromDraft(getLocale());
      currentStep = 3;
      render();
    });

    // Invoice verification
    document.getElementById('btn-verify-invoice-recibo')?.addEventListener('click', async () => {
      const num = draft ? draft.numeroInvoice : (document.getElementById('rev-invoice')?.value || '');
      const container = document.getElementById('invoice-verify-result-recibo');
      if (!container) return;
      container.innerHTML = renderInvoiceVerifyResult({ loading: true });
      const result = await verifyInvoiceNumber(num);
      if (draft) draft.invoiceVerificado = result.valid === true;
      container.innerHTML = renderInvoiceVerifyResult(result);
    });

    // Step 3: live sync to draft (permite override manual de non_deductible em casos ambíguos)
    document.getElementById('class-categoria')?.addEventListener('change', (e) => {
      if (!draft) return;
      const locale = getLocale();
      const cats = getNtaCategories(locale);
      const selected = cats.find(c => c.code === e.target.value);
      draft.categoriaCode = e.target.value;
      draft.categoriaNome = selected?.nome || draft.categoriaNome;
    });
    document.getElementById('class-deductible-status')?.addEventListener('change', (e) => {
      if (!draft) return;
      draft.deductibleStatus = e.target.value;
      draft.apportionmentNeedsConfirm = false;
      draft.userOverrodeDeductible = true;
      if (e.target.value === 'non_deductible') {
        draft.apportionmentRatioPct = 0;
      } else if (e.target.value === 'deductible' && draft.apportionmentRatioPct === 0) {
        draft.apportionmentRatioPct = 100;
      }
      updateLiveDeductibleDisplay();
    });
    document.getElementById('class-apportionment-pct')?.addEventListener('input', (e) => {
      if (!draft) return;
      draft.apportionmentRatioPct = Math.min(Math.max(parseNumericInput(e.target.value, 0), 0), 100);
      draft.apportionmentNeedsConfirm = false;
      updateLiveDeductibleDisplay();
    });
    document.getElementById('class-justificativa')?.addEventListener('input', (e) => {
      if (draft) draft.justificativa = e.target.value;
    });

    // Step 3: back / save
    document.getElementById('btn-back-step2')?.addEventListener('click', () => {
      currentStep = 2;
      render();
    });
    document.getElementById('btn-save-reviewed')?.addEventListener('click', () => saveRecibo('revisado'));
    document.getElementById('btn-save-pending')?.addEventListener('click', () => saveRecibo('pendente'));
  }

  render();
}
