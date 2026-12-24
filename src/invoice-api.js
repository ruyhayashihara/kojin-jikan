/**
 * Módulo de verificação de Invoice via API da NTA
 * https://www.invoice-kohyo.nta.go.jp/
 */

import { getLocale } from './i18n.js';
import { ot } from './locales/ops-i18n.js';
import { escapeHtml } from './security.js';

const NTA_API_BASE = '/api/nta/company/invoice_name';

/**
 * Verifica um número de registro Invoice na API pública proxyada.
 * @param {string} invoiceNumber - ex: T1234567890123
 * @returns {Promise<{valid: boolean, data?: object, error?: string}>}
 */
export async function verifyInvoiceNumber(invoiceNumber) {
  const locale = getLocale();
  if (!invoiceNumber || !invoiceNumber.trim()) {
    return { valid: false, error: ot('invoice.errEmpty', {}, locale) };
  }

  const num = invoiceNumber.trim().replace(/^T/i, '');
  if (!/^\d{13}$/.test(num)) {
    return { valid: false, error: ot('invoice.errInvalidFormat', {}, locale) };
  }

  try {
    const res = await fetch(`${NTA_API_BASE}?id=T${num}`);

    if (!res.ok) {
      return { valid: false, error: ot('invoice.errApiStatus', { status: res.status }, locale) };
    }

    const textResult = await res.text();
    const companyName = textResult.trim();

    if (companyName && !companyName.toUpperCase().includes('ERROR')) {
      return {
        valid: true,
        data: {
          registrationNumber: `T${num}`,
          name: companyName,
          address: '',
          status: ot('invoice.statusActive', {}, locale),
          updateDate: new Date().toISOString().split('T')[0],
          registrationDate: '',
        },
      };
    } else {
      return { valid: false, error: ot('invoice.errNotFound', {}, locale) };
    }
  } catch (e) {
    console.error('Erro consultando Invoice:', e);
    return { valid: false, error: ot('invoice.errNetwork', {}, locale) };
  }
}

/**
 * Renders the verification result card HTML
 */
export function renderInvoiceVerifyResult(result) {
  if (!result) return '';
  const locale = getLocale();

  if (result.loading) {
    return `
      <div class="invoice-verify-card invoice-verify-loading">
        <div class="invoice-verify-spinner"></div>
        <span>${ot('invoice.checking', {}, locale)}</span>
      </div>
    `;
  }

  if (result.valid && result.data) {
    return `
      <div class="invoice-verify-card invoice-verify-valid">
        <div class="invoice-verify-header">
          <span class="invoice-verify-icon invoice-icon-valid">✅</span>
          <span class="invoice-verify-title">${ot('invoice.validTitle', {}, locale)}</span>
        </div>
        <div class="invoice-verify-details">
          ${result.data.name ? `<div class="invoice-detail"><span class="invoice-detail-label">${ot('invoice.companyName', {}, locale)}</span><span class="invoice-detail-value">${escapeHtml(result.data.name)}</span></div>` : ''}
          ${result.data.address ? `<div class="invoice-detail"><span class="invoice-detail-label">${ot('invoice.address', {}, locale)}</span><span class="invoice-detail-value">${escapeHtml(result.data.address)}</span></div>` : ''}
          <div class="invoice-detail"><span class="invoice-detail-label">${ot('invoice.statusLabel', {}, locale)}</span><span class="invoice-detail-value">${escapeHtml(result.data.status)}</span></div>
          ${result.data.registrationNumber ? `<div class="invoice-detail"><span class="invoice-detail-label">${ot('invoice.numberLabel', {}, locale)}</span><span class="invoice-detail-value">${escapeHtml(result.data.registrationNumber)}</span></div>` : ''}
        </div>
      </div>
    `;
  }

  return `
    <div class="invoice-verify-card invoice-verify-invalid">
      <div class="invoice-verify-header">
        <span class="invoice-verify-icon invoice-icon-invalid">❌</span>
        <span class="invoice-verify-title">${escapeHtml(result.error || ot('invoice.errNotFoundDefault', {}, locale))}</span>
      </div>
    </div>
  `;
}

/**
 * Returns an invoice status icon for the despesas table
 * @param {object} despesa - the expense object
 * @returns {string} HTML for the status icon
 */
export function getInvoiceStatusIcon(despesa) {
  const locale = getLocale();
  const num = despesa?.numero_invoice;
  if (!num) {
    return `<span class="invoice-dot invoice-dot-gray" title="${ot('invoice.noNumber', {}, locale)}">●</span>`;
  }
  if (despesa?.invoice_verificado) {
    return `<span class="invoice-dot invoice-dot-green" title="${ot('invoice.verified', {}, locale)}">●</span>`;
  }
  return `<span class="invoice-dot invoice-dot-amber" title="${ot('invoice.unverified', {}, locale)}">●</span>`;
}
