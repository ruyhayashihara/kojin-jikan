import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { getNtaCategories, getNtaCategoryLabel } from '../ai-receipt.js';
import { getInvoiceStatusIcon } from '../invoice-api.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { getLocale, getIntlLocale, MONTHS_FULL, renderLangSwitcher } from '../i18n.js';
import { ot } from '../locales/ops-i18n.js';
import { tt } from '../locales/tax-i18n.js';
import { calcEffectiveDeductionAmount, isValidInvoiceNumber, toFiniteNumber } from '../tax/rules-jp.js';
import { buildSyncedJournalEntries } from '../ledger/ledger-sync.js';

function isMissingColumnError(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('could not find the')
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

/**
 * Resolve estritamente valor_dedutivel sem nunca sobrescrever `0` com `valor`!
 */
function resolveDeductible(d) {
  if (d.valor_dedutivel !== null && d.valor_dedutivel !== undefined && d.valor_dedutivel !== '') {
    const n = Number(d.valor_dedutivel);
    if (Number.isFinite(n)) return n;
  }
  const v = Number(d.valor);
  return Number.isFinite(v) ? v : 0;
}

function parseStrictNumber(raw, fallback = 0) {
  if (raw === null || raw === undefined) return fallback;
  const s = String(raw).trim();
  if (s === '') return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

function isSyncedFromPayroll(d) {
  return d.source === 'desconto_mensal' || Boolean(d.desconto_mensal_id);
}

function getDeductibleLabel(status, locale) {
  if (status === 'partial_apportionment_required') return ot('aiReceipt.fiscalDeductiblePartial', {}, locale);
  if (status === 'non_deductible') return ot('aiReceipt.fiscalDeductibleNo', {}, locale);
  if (status === 'needs_review') return ot('aiReceipt.fiscalDeductibleReview', {}, locale);
  if (status === 'deductible') return ot('aiReceipt.fiscalDeductibleYes', {}, locale);
  return '';
}

function getDeductibleBadgeClass(status) {
  if (status === 'non_deductible') return 'fiscal-badge-error';
  if (status === 'partial_apportionment_required' || status === 'needs_review') return 'fiscal-badge-warning';
  return 'fiscal-badge-success';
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

export async function renderDespesas(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { navigate('/login'); return; }

  const currentYear = new Date().getFullYear();
  let selectedYear = currentYear;
  let filtroMes = 0; // 0 = Todos
  let filtroCategoria = '';
  let filtroStatus = '';
  let filtroDedutibilidade = '';
  let filtroDataInicio = '';
  let filtroDataFim = '';
  let filtroFornecedor = '';
  let filtroValorMin = '';
  let filtroValorMax = '';
  let despesas = [];
  let recibosById = new Map();
  let editingDespesa = null;
  let previewRecibo = null;
  let previewState = { loading: false, signedUrl: '', error: '' };
  let loadErrorMsg = '';
  let editErrorMsg = '';

  function loc(pt, jp, en, es, locale = getLocale()) {
    if (locale === 'jp') return jp;
    if (locale === 'en') return en;
    if (locale === 'es') return es;
    return pt;
  }

  // --- Load ---
  async function loadDespesas() {
    loadErrorMsg = '';
    const { data, error } = await supabase
      .from('despesa')
      .select('*')
      .eq('usuario_id', user.id)
      .eq('ano_fiscal', selectedYear)
      .order('data_recibo', { ascending: false });

    if (error) {
      console.error('[despesas] Error loading:', error);
      loadErrorMsg = error.message || ot('common.unknownError', {}, getLocale());
      despesas = [];
      recibosById = new Map();
      return;
    }
    despesas = data || [];

    // Link despesas to recibos (for preview modal & preservation metadata)
    recibosById = new Map();
    const reciboIds = [...new Set(despesas.map(d => d.recibo_id).filter(Boolean))];
    if (reciboIds.length > 0) {
      let recRes = await supabase
        .from('recibo')
        .select('id, storage_path, imagem_url, document_type, preservation_data, fiscal_data, numero_invoice')
        .in('id', reciboIds);
      if (recRes.error && isMissingColumnError(recRes.error)) {
        recRes = await supabase
          .from('recibo')
          .select('id, imagem_url')
          .in('id', reciboIds);
      }
      if (!recRes.error && Array.isArray(recRes.data)) {
        for (const r of recRes.data) {
          recibosById.set(String(r.id), r);
        }
      }
    }
  }

  async function openReciboPreview(reciboId) {
    const rec = recibosById.get(String(reciboId));
    if (!rec) return;
    previewRecibo = rec;
    previewState = { loading: true, signedUrl: '', error: '' };
    renderContent();

    const locale = getLocale();
    if (rec.storage_path) {
      try {
        const { data, error } = await supabase.storage
          .from('recibos')
          .createSignedUrl(rec.storage_path, 300);
        if (!error && data?.signedUrl) {
          previewState = { loading: false, signedUrl: data.signedUrl, error: '' };
          renderContent();
          return;
        }
        // Fallback to imagem_url if valid and not truncated
        const fallbackUrl = typeof rec.imagem_url === 'string' && !rec.imagem_url.endsWith('...') ? rec.imagem_url : '';
        if (fallbackUrl) {
          previewState = { loading: false, signedUrl: fallbackUrl, error: '' };
        } else {
          previewState = {
            loading: false,
            signedUrl: '',
            error: loc(
              'Não foi possível gerar link seguro do comprovante (verifique o bucket "recibos").',
              '領収書の署名付きURLを生成できませんでした（「recibos」バケットを確認してください）。',
              'Could not create signed URL for receipt (check the "recibos" storage bucket).',
              'No se pudo generar el enlace seguro del comprobante (verifique el bucket "recibos").',
              locale
            ),
          };
        }
      } catch (err) {
        previewState = { loading: false, signedUrl: '', error: err?.message || ot('common.unknownError', {}, locale) };
      }
    } else if (typeof rec.imagem_url === 'string' && rec.imagem_url.trim() !== '' && !rec.imagem_url.endsWith('...')) {
      previewState = { loading: false, signedUrl: rec.imagem_url, error: '' };
    } else {
      previewState = {
        loading: false,
        signedUrl: '',
        error: loc(
          'Nenhuma imagem de comprovante disponível para este lançamento.',
          'この経費に添付された領収書画像はありません。',
          'No receipt image available for this expense.',
          'No hay imagen de comprobante disponible para este gasto.',
          locale
        ),
      };
    }
    renderContent();
  }

  // --- Filter ---
  function getFilteredDespesas() {
    const qVendor = filtroFornecedor.trim().toLowerCase();
    return despesas.filter(d => {
      if (filtroMes > 0 && d.mes !== filtroMes) return false;
      if (filtroCategoria && d.categoria_code !== filtroCategoria) return false;
      if (filtroStatus === 'revisado' && !d.revisado_usuario) return false;
      if (filtroStatus === 'pendente' && d.revisado_usuario) return false;
      if (filtroDedutibilidade && (d.deductible_status || '') !== filtroDedutibilidade) return false;
      if (filtroDataInicio && String(d.data_recibo || '') < filtroDataInicio) return false;
      if (filtroDataFim && String(d.data_recibo || '') > filtroDataFim) return false;
      if (qVendor) {
        const hay = `${d.estabelecimento || ''} ${d.descricao || ''}`.toLowerCase();
        if (!hay.includes(qVendor)) return false;
      }
      if (filtroValorMin !== '' && toFiniteNumber(d.valor, 0) < parseStrictNumber(filtroValorMin, 0)) return false;
      if (filtroValorMax !== '' && toFiniteNumber(d.valor, 0) > parseStrictNumber(filtroValorMax, Infinity)) return false;
      return true;
    });
  }

  // --- Calculations ---
  function calcCategoryTotals(filtered, locale) {
    const totals = {};
    getNtaCategories(locale).forEach(c => { totals[c.code] = { ...c, total: 0, count: 0 }; });
    filtered.forEach(d => {
      if (totals[d.categoria_code]) {
        totals[d.categoria_code].total += toFiniteNumber(d.valor, 0);
        totals[d.categoria_code].count++;
      }
    });
    return Object.values(totals).filter(t => t.count > 0).sort((a, b) => b.total - a.total);
  }

  function calcStats(filtered) {
    const total = filtered.reduce((s, d) => s + resolveDeductible(d), 0);
    const revisadas = filtered.filter(d => d.revisado_usuario).length;
    const pendentes = filtered.length - revisadas;
    const pctRevisadas = filtered.length > 0 ? Math.round((revisadas / filtered.length) * 100) : 0;
    return { total: Math.round(total * 100) / 100, revisadas, pendentes, pctRevisadas };
  }

  // --- V3-17 non-blocking ledger sync helpers ---
  async function trySyncDespesaToLedger(despesaRow, year, locale) {
    try {
      if (!despesaRow?.id) return { skipped: 'missing_id' };
      const txYear = Number(String(despesaRow.data_recibo || '').slice(0, 4)) || year;

      const fRes = await supabase
        .from('fiscal_year_settings')
        .select('ano_fiscal, locked_at, excellent_electronic_books_enabled')
        .eq('usuario_id', user.id)
        .eq('ano_fiscal', txYear)
        .maybeSingle();

      if (fRes.error) {
        if (isMissingTableError(fRes.error)) return { skipped: 'migration_missing' };
        console.warn('[despesas] V3 fiscal_year_settings check skipped:', fRes.error.message);
        return { skipped: 'settings_error' };
      }
      const fiscalSettings = fRes.data || null;
      if (fiscalSettings?.locked_at) {
        return { skipped: 'year_locked' };
      }

      const existingRes = await supabase
        .from('journal_entries')
        .select('id, entry_no, source_table, source_id, status')
        .eq('usuario_id', user.id)
        .eq('ano_fiscal', txYear);

      if (existingRes.error) {
        if (isMissingTableError(existingRes.error)) return { skipped: 'migration_missing' };
        console.warn('[despesas] V3 journal_entries check skipped:', existingRes.error.message);
        return { skipped: 'ledger_error' };
      }

      const existingEntries = existingRes.data || [];
      const alreadyPosted = existingEntries.find(
        e => e.source_table === 'despesa' && String(e.source_id) === String(despesaRow.id) && e.status === 'posted'
      );
      if (alreadyPosted) {
        showToast(escapeHtml(loc(
          'Despesa atualizada. O lançamento já existente no 仕訳帳 não foi alterado — use 赤黒訂正 em #/livro-diario se precisar corrigir.',
          '経費を更新しました。仕訳帳の既存仕訳は保護されているため、金額・科目変更は仕訳帳（#/livro-diario）で赤黒訂正を行ってください。',
          'Expense updated. Existing journal entry was preserved — use red-black reversal in #/livro-diario if adjustment is needed.',
          'Gasto actualizado. El asiento existente en 仕訳帳 se preservó; use reversión en #/livro-diario si necesita ajustarlo.',
          locale
        )), 'warning', 5200);
        return { skipped: 'already_exists' };
      }

      const syncOut = buildSyncedJournalEntries({
        year: txYear,
        despesas: [{
          ...despesaRow,
          data_despesa: despesaRow.data_recibo || despesaRow.data_despesa,
        }],
        existingEntries,
        profile: {},
        fiscalSettings,
        usuarioId: user.id,
        actorId: user.id,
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
            'Despesa salva, mas o ano está travado no 仕訳帳 (優良な電子帳簿保存).',
            '経費は保存済みですが、仕訳帳がロックされているため自動記帳をスキップしました。',
            'Expense saved, but journal auto-sync was skipped (year locked / excellent mode).',
            'Gasto guardado, pero se omitió la sincronización contable (año bloqueado).',
            locale
          )), 'warning', 4800);
          return { skipped: 'locked_or_excellent' };
        }
        console.warn('[despesas] V3 journal_entries insert skipped:', insEntry.error.message);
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
          console.warn('[despesas] V3 journal_lines insert warning:', insLines.error.message);
        }
      }

      if (syncOut.auditLog?.length > 0) {
        const { id: _tmpAuditId, entry_id: _tmpAuditRef, ...auditPayload } = syncOut.auditLog[0];
        const insAudit = await supabase.from('journal_audit_log').insert({
          ...auditPayload,
          entry_id: dbEntryId,
          usuario_id: user.id,
          actor_id: user.id,
        });
        if (insAudit.error) {
          console.warn('[despesas] V3 journal_audit_log insert warning:', insAudit.error.message);
        }
      }

      return { synced: true, entryId: dbEntryId };
    } catch (err) {
      if (!isMissingTableError(err)) {
        console.warn('[despesas] Non-blocking V3 ledger sync failed:', err?.message || err);
      }
      return { skipped: 'exception' };
    }
  }

  async function warnIfLinkedJournalEntryExists(despesaId, locale) {
    try {
      const checkRes = await supabase
        .from('journal_entries')
        .select('id, entry_no')
        .eq('usuario_id', user.id)
        .eq('source_table', 'despesa')
        .eq('source_id', String(despesaId))
        .eq('status', 'posted')
        .limit(1);

      if (checkRes.error) {
        if (isMissingTableError(checkRes.error)) return;
        return;
      }
      if (Array.isArray(checkRes.data) && checkRes.data.length > 0) {
        showToast(escapeHtml(loc(
          'Atenção: existe um lançamento vinculado no 仕訳帳 que NÃO foi excluído. Faça a reversão (赤黒訂正) em #/livro-diario.',
          '注意：仕訳帳に紐付く仕訳が存在するため自動削除は行っていません。#/livro-diario から赤黒訂正で取り消してください。',
          'Note: a linked journal entry was NOT deleted. Please reverse it (赤黒訂正) in #/livro-diario.',
          'Aviso: el asiento vinculado en 仕訳帳 NO fue eliminado. Reviértalo (赤黒訂正) en #/livro-diario.',
          locale
        )), 'warning', 6000);
      }
    } catch {
      // Never block V2 delete flow
    }
  }

  // --- Delete ---
  async function deleteDespesa(id) {
    const locale = getLocale();
    const confirmed = await showConfirmModal(
      ot('despesas.confirmDeleteTitle', {}, locale),
      ot('despesas.confirmDeleteMsg', {}, locale),
      locale
    );
    if (!confirmed) return;

    const despesa = despesas.find(d => String(d.id) === String(id));
    if (despesa?.desconto_mensal_id) {
      const { error } = await supabase.from('desconto_mensal').delete().eq('id', despesa.desconto_mensal_id);
      if (error) {
        console.error('[despesa] Error deleting linked desconto:', error);
        showToast(escapeHtml(error.message || ot('common.unknownError', {}, locale)), 'error', 5000);
        return;
      }
    } else {
      const { error } = await supabase.from('despesa').delete().eq('id', id);
      if (error) {
        console.error('[despesa] Error deleting:', error);
        showToast(escapeHtml(error.message || ot('common.unknownError', {}, locale)), 'error', 5000);
        return;
      }
    }
    despesas = despesas.filter(d => String(d.id) !== String(id));
    renderContent();
    // Never silently delete a V3 journal_entry — only warn gracefully if one exists
    await warnIfLinkedJournalEntryExists(id, locale);
  }

  // Custom confirm modal (replaces window.confirm)
  function showConfirmModal(title, message, locale = getLocale()) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.42);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1rem;backdrop-filter:blur(10px) saturate(150%);-webkit-backdrop-filter:blur(10px) saturate(150%);';
      overlay.innerHTML = `
        <div class="card" style="max-width:380px;width:100%;padding:1.5rem;border-radius:var(--radius-xl, 22px);box-shadow:var(--shadow-xl);color:var(--color-text);">
          <h3 style="margin:0 0 0.5rem;font-size:1.1rem;color:var(--color-text);">⚠️ ${escapeHtml(title)}</h3>
          <p style="margin:0 0 1.5rem;color:var(--color-text-secondary);font-size:0.9rem;">${escapeHtml(message)}</p>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">
            <button id="confirm-cancel" class="btn btn-outline">${ot('common.cancel', {}, locale)}</button>
            <button id="confirm-ok" class="btn" style="background:#dc2626;color:#fff;border:1px solid #b91c1c;border-radius:999px;padding:0.65rem 1rem;font-weight:600;cursor:pointer;box-shadow:0 6px 16px -6px rgba(220,38,38,0.45);">${ot('common.deleteConfirm', {}, locale)}</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);

      overlay.querySelector('#confirm-cancel').addEventListener('click', () => {
        overlay.remove();
        resolve(false);
      });
      overlay.querySelector('#confirm-ok').addEventListener('click', () => {
        overlay.remove();
        resolve(true);
      });
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) { overlay.remove(); resolve(false); }
      });
    });
  }

  // --- Save (edit modal) ---
  async function saveEdit() {
    if (!editingDespesa) return;
    const locale = getLocale();
    editErrorMsg = '';

    const catCode = document.getElementById('edit-cat')?.value || editingDespesa.categoria_code || '16';
    const catObj = getNtaCategories(locale).find(c => c.code === catCode);
    const dataRecibo = document.getElementById('edit-data')?.value || editingDespesa.data_recibo || null;
    const valor = Math.max(0, parseStrictNumber(document.getElementById('edit-valor')?.value, 0));
    const dedStatus = document.getElementById('edit-deductible-status')?.value || editingDespesa.deductible_status || 'deductible';
    const ratioPctRaw = document.getElementById('edit-apportionment-pct')?.value;
    const ratioPct = dedStatus === 'non_deductible'
      ? 0
      : Math.min(Math.max(parseStrictNumber(ratioPctRaw, 100), 0), 100);
    const ratio = ratioPct / 100;

    // Respeita `0` estritamente! Se o usuário editou valor_dedutivel, preserva; se non_deductible, força 0
    const rawDedInput = document.getElementById('edit-dedutivel')?.value;
    const valorDedutivel = dedStatus === 'non_deductible'
      ? 0
      : Math.max(0, parseStrictNumber(rawDedInput, calcEffectiveDeductionAmount(valor, dedStatus, ratio)));

    const numInvoice = (document.getElementById('edit-invoice')?.value || '').trim();
    const invoiceVerificado = document.getElementById('edit-invoice-verificado')?.checked === true;
    const tax8 = Math.max(0, parseStrictNumber(document.getElementById('edit-tax-8')?.value, 0));
    const tax10 = Math.max(0, parseStrictNumber(document.getElementById('edit-tax-10')?.value, 0));
    const creditPctRaw = document.getElementById('edit-credit-rate')?.value;
    const appliedCreditRate = creditPctRaw === '' || creditPctRaw === undefined
      ? null
      : Math.min(Math.max(parseStrictNumber(creditPctRaw, 0), 0), 100) / 100;
    const municipalAlert = document.getElementById('edit-municipal-alert')?.checked === true;

    const basePayload = {
      data_recibo: dataRecibo,
      estabelecimento: document.getElementById('edit-estab')?.value ?? '',
      descricao: document.getElementById('edit-desc')?.value ?? '',
      categoria_code: catCode,
      categoria_nome: catObj?.nome || editingDespesa.categoria_nome || '',
      campo_formulario: catObj?.campo || `expenses_${catCode}`,
      valor,
      valor_dedutivel: valorDedutivel,
      revisado_usuario: document.getElementById('edit-revisado')?.checked === true,
    };

    const fullPayload = {
      ...basePayload,
      deductible_status: dedStatus,
      apportionment_ratio: ratio,
      numero_invoice: numInvoice || null,
      invoice_verificado: invoiceVerificado && Boolean(numInvoice) && isValidInvoiceNumber(numInvoice),
      valor_consumo_tax_8: tax8,
      valor_consumo_tax_10: tax10,
      applied_credit_rate: appliedCreditRate,
      municipality_depreciation_alert: municipalAlert,
    };

    let appliedPayload = fullPayload;
    let usedLegacyFallback = false;

    const updateRes = await supabase.from('despesa').update(fullPayload).eq('id', editingDespesa.id);
    if (updateRes.error) {
      if (isMissingColumnError(updateRes.error)) {
        console.warn('[despesas] Missing FY2026 columns on update, retrying base payload:', updateRes.error.message);
        const retryRes = await supabase.from('despesa').update(basePayload).eq('id', editingDespesa.id);
        if (retryRes.error) {
          editErrorMsg = retryRes.error.message || ot('common.unknownError', {}, locale);
          showToast(escapeHtml(editErrorMsg), 'error', 5000);
          renderContent();
          return;
        }
        appliedPayload = basePayload;
        usedLegacyFallback = true;
      } else {
        editErrorMsg = updateRes.error.message || ot('common.unknownError', {}, locale);
        showToast(escapeHtml(editErrorMsg), 'error', 5000);
        renderContent();
        return;
      }
    }

    // Sync back to desconto_mensal if linked
    if (editingDespesa.desconto_mensal_id) {
      const { error: descErr } = await supabase
        .from('desconto_mensal')
        .update({
          descricao: basePayload.descricao,
          valor: basePayload.valor,
        })
        .eq('id', editingDespesa.desconto_mensal_id);
      if (descErr) {
        showToast(escapeHtml(descErr.message || ot('common.unknownError', {}, locale)), 'warning', 4500);
      }
    }

    const idx = despesas.findIndex(d => d.id === editingDespesa.id);
    const updatedRow = idx >= 0
      ? { ...despesas[idx], ...appliedPayload }
      : { ...editingDespesa, ...appliedPayload };
    if (idx >= 0) despesas[idx] = updatedRow;
    editingDespesa = null;
    editErrorMsg = '';
    renderContent();

    if (usedLegacyFallback) {
      showToast(escapeHtml(ot('aiReceipt.fiscalStorageWarning', {}, locale)), 'warning', 5000);
    }

    // V3-17 non-blocking auto-sync hook
    await trySyncDespesaToLedger(updatedRow, selectedYear, locale);
  }

  // --- New manual expense ---
  async function createManual() {
    const locale = getLocale();
    const today = new Date();
    const dateStr = today.toISOString().split('T')[0];
    const miscCat = getNtaCategories(locale).find(c => c.code === '16');
    const basePayload = {
      usuario_id: user.id,
      data_recibo: dateStr,
      descricao: '',
      estabelecimento: '',
      valor: 0,
      valor_dedutivel: 0,
      categoria_code: '16',
      categoria_nome: miscCat?.nome || '雑費',
      campo_formulario: 'expenses_16',
      classificacao_automatica: false,
      revisado_usuario: false,
      ano_fiscal: selectedYear,
      mes: today.getMonth() + 1,
    };

    const fullPayload = {
      ...basePayload,
      source: 'manual',
      deductible_status: 'needs_review',
      apportionment_ratio: 1,
    };

    let res = await supabase.from('despesa').insert(fullPayload).select().single();
    if (res.error && isMissingColumnError(res.error)) {
      res = await supabase.from('despesa').insert(basePayload).select().single();
    }

    if (res.error || !res.data) {
      const msg = res.error?.message || ot('common.unknownError', {}, locale);
      console.error('[despesas] Error creating manual expense:', res.error);
      showToast(escapeHtml(msg), 'error', 5000);
      return;
    }

    despesas.unshift(res.data);
    editingDespesa = res.data;
    editErrorMsg = '';
    renderContent();

    // V3-17 non-blocking auto-sync hook (no-op for ¥0 drafts until saved with amount)
    if (Number(res.data.valor) > 0) {
      await trySyncDespesaToLedger(res.data, selectedYear, locale);
    }
  }

  // --- Render row fiscal badges ---
  function renderFiscalBadges(d, locale) {
    const badges = [];
    if (isSyncedFromPayroll(d)) {
      badges.push(`<span class="fiscal-badge fiscal-badge-info" title="${escapeHtml(tt('pl.reconciliationTitle', {}, locale))}">${escapeHtml(ot('registroHoras.salaryDeductionSource', {}, locale))}</span>`);
    }
    if (d.deductible_status) {
      const label = getDeductibleLabel(d.deductible_status, locale);
      if (label) {
        badges.push(`<span class="fiscal-badge ${getDeductibleBadgeClass(d.deductible_status)}">${escapeHtml(label)}</span>`);
      }
    }
    if (d.applied_credit_rate !== null && d.applied_credit_rate !== undefined && d.applied_credit_rate !== '') {
      const pct = Math.round(toFiniteNumber(d.applied_credit_rate, 0) * 100);
      const cls = pct >= 100 ? 'fiscal-badge-success' : (pct > 0 ? 'fiscal-badge-warning' : 'fiscal-badge-neutral');
      badges.push(`<span class="fiscal-badge ${cls}">${pct}%</span>`);
    }
    if (d.apportionment_ratio !== null && d.apportionment_ratio !== undefined && d.apportionment_ratio !== '') {
      const rPct = Math.round(toFiniteNumber(d.apportionment_ratio, 1) * 100);
      if (rPct < 100) {
        badges.push(`<span class="fiscal-badge fiscal-badge-neutral">${escapeHtml(ot('aiReceipt.fiscalApportionment', {}, locale))}: ${rPct}%</span>`);
      }
    }
    if (d.municipality_depreciation_alert === true) {
      badges.push(`<span class="fiscal-badge fiscal-badge-warning" title="${escapeHtml(ot('aiReceipt.fiscalMunicipalAlert', {}, locale))}">⚠️ 償却資産税</span>`);
    }
    const tax8 = toFiniteNumber(d.valor_consumo_tax_8, 0);
    const tax10 = toFiniteNumber(d.valor_consumo_tax_10, 0);
    if (tax8 > 0) badges.push(`<span class="fiscal-badge fiscal-badge-neutral">8%: ¥${Math.round(tax8)}</span>`);
    if (tax10 > 0) badges.push(`<span class="fiscal-badge fiscal-badge-neutral">10%: ¥${Math.round(tax10)}</span>`);

    if (badges.length === 0) return '';
    return `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;">${badges.join('')}</div>`;
  }

  // --- Render content (table + panels) ---
  function renderContent() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const categories = getNtaCategories(locale);
    const filtered = getFilteredDespesas();
    const catTotals = calcCategoryTotals(filtered, locale);
    const stats = calcStats(filtered);
    const subtotalFiltered = filtered.reduce((s, d) => s + toFiniteNumber(d.valor, 0), 0);
    const maxCatTotal = catTotals.length > 0 ? catTotals[0].total : 1;

    const contentEl = document.getElementById('despesas-content');
    if (!contentEl) return;

    const editValor = editingDespesa ? toFiniteNumber(editingDespesa.valor, 0) : 0;
    const editDed = editingDespesa ? resolveDeductible(editingDespesa) : 0;
    const editDedStatus = editingDespesa?.deductible_status || 'deductible';
    const editRatioPct = editingDespesa
      ? (editDedStatus === 'non_deductible'
        ? 0
        : (editingDespesa.apportionment_ratio !== null && editingDespesa.apportionment_ratio !== undefined && editingDespesa.apportionment_ratio !== ''
          ? Math.round(toFiniteNumber(editingDespesa.apportionment_ratio, 1) * 100)
          : (editValor > 0 ? Math.round((editDed / editValor) * 100) : 100)))
      : 100;
    const editCreditPct = editingDespesa && editingDespesa.applied_credit_rate !== null && editingDespesa.applied_credit_rate !== undefined && editingDespesa.applied_credit_rate !== ''
      ? Math.round(toFiniteNumber(editingDespesa.applied_credit_rate, 0) * 100)
      : '';

    contentEl.innerHTML = `
      ${loadErrorMsg ? `
        <div class="alert alert-danger" style="margin-bottom: var(--space-4);">
          ${escapeHtml(loadErrorMsg)}
        </div>
      ` : ''}

      <!-- Table -->
      <div class="card despesas-table-card">
        <div class="despesas-table-wrap">
          <table class="despesas-table">
            <thead>
              <tr>
                <th>${ot('despesas.colDate', {}, locale)}</th>
                <th>${ot('despesas.colStore', {}, locale)}</th>
                <th>${ot('despesas.colDesc', {}, locale)}</th>
                <th>${ot('despesas.colCategory', {}, locale)}</th>
                <th class="col-num">${ot('despesas.colValue', {}, locale)}</th>
                <th>${ot('despesas.colInvoice', {}, locale)}</th>
                <th>${ot('despesas.colStatus', {}, locale)}</th>
                <th>${ot('despesas.colActions', {}, locale)}</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0 ? `
                <tr><td colspan="8" class="empty-state">${ot('despesas.emptyState', {}, locale)}</td></tr>
              ` : filtered.map(d => {
                const catDisplay = getNtaCategoryLabel(d.categoria_code, locale) || d.categoria_nome || '';
                const valorNum = toFiniteNumber(d.valor, 0);
                const dedNum = resolveDeductible(d);
                const showDedSub = Math.round(dedNum) !== Math.round(valorNum);
                return `
                <tr class="despesa-row">
                  <td class="col-date-sm">${escapeHtml(d.data_recibo) || '—'}</td>
                  <td class="col-estab">${escapeHtml(d.estabelecimento) || '—'}</td>
                  <td class="col-desc-sm">
                    <div>${escapeHtml(d.descricao || '')}</div>
                    ${renderFiscalBadges(d, locale)}
                  </td>
                  <td class="col-cat-sm">
                    <span class="cat-badge">${escapeHtml(d.categoria_code || '?')}</span>
                    <span class="cat-name-jp">${escapeHtml(catDisplay)}</span>
                  </td>
                  <td class="col-num col-valor">
                    <div>¥${valorNum.toLocaleString(intlLocale)}</div>
                    ${showDedSub ? `<div style="font-size:0.75em;color:${dedNum === 0 ? 'var(--color-error, #dc2626)' : 'var(--color-text-secondary)'};">${escapeHtml(ot('despesas.editDeductible', {}, locale))}: ¥${dedNum.toLocaleString(intlLocale)}</div>` : ''}
                  </td>
                  <td class="col-status">
                    <div>${getInvoiceStatusIcon(d)}</div>
                    ${d.numero_invoice ? `<div style="font-size:0.7em;color:var(--color-text-secondary);white-space:nowrap;">${escapeHtml(d.numero_invoice)}</div>` : ''}
                  </td>
                  <td class="col-status">
                    ${d.revisado_usuario
                      ? `<span class="status-icon status-reviewed" title="${ot('despesas.statusReviewed', {}, locale)}">✓</span>`
                      : `<span class="status-icon status-pending" title="${ot('despesas.statusPending', {}, locale)}">⏳</span>`
                    }
                  </td>
                  <td class="col-actions">
                    ${d.recibo_id && recibosById.has(String(d.recibo_id)) ? `
                      <button class="btn-icon btn-preview-recibo" data-recibo-id="${escapeHtml(d.recibo_id)}" title="${escapeHtml(loc('Ver comprovante', '領収書を表示', 'View receipt', 'Ver comprobante', locale))}">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                      </button>
                    ` : ''}
                    <button class="btn-icon btn-edit-despesa" data-id="${escapeHtml(d.id)}" title="${ot('common.edit', {}, locale)}">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                    </button>
                    <button class="btn-icon btn-delete-despesa-item" data-id="${escapeHtml(d.id)}" title="${ot('common.delete', {}, locale)}">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                    </button>
                  </td>
                </tr>
              `;
              }).join('')}
            </tbody>
            <tfoot>
              <tr class="despesas-subtotal-row">
                <td colspan="4"><strong>${ot('despesas.filteredSubtotal', { count: filtered.length }, locale)}</strong></td>
                <td class="col-num"><strong>¥${Math.round(subtotalFiltered).toLocaleString(intlLocale)}</strong></td>
                <td colspan="3"></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <!-- Category Totals Table -->
      ${catTotals.length > 0 ? `
      <div class="card cat-totals-card">
        <h3 class="section-title">${ot('despesas.catTotalsTitle', {}, locale)}</h3>
        <table class="cat-totals-table">
          <thead>
            <tr>
              <th>${ot('despesas.colCode', {}, locale)}</th>
              <th>${ot('despesas.colName', {}, locale)}</th>
              <th class="col-num">${ot('despesas.colQty', {}, locale)}</th>
              <th class="col-num">${ot('despesas.colTotalYen', {}, locale)}</th>
            </tr>
          </thead>
          <tbody>
            ${catTotals.map(c => `
              <tr>
                <td><span class="cat-badge">${escapeHtml(c.code)}</span></td>
                <td>${escapeHtml(c.label)}</td>
                <td class="col-num">${c.count}</td>
                <td class="col-num"><strong>¥${Math.round(c.total).toLocaleString(intlLocale)}</strong></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      ` : ''}

      <!-- Summary Panel -->
      <div class="despesas-summary">
        <div class="card summary-panel">
          <h3 class="section-title">${ot('despesas.summaryYearTitle', { year: selectedYear }, locale)}</h3>
          <div class="summary-stat summary-stat-highlight">
            <span class="summary-stat-label">${ot('despesas.totalDeductible', {}, locale)}</span>
            <span class="summary-stat-value">¥${Math.round(stats.total).toLocaleString(intlLocale)}</span>
          </div>
          <div class="summary-stat-row">
            <div class="summary-stat">
              <span class="summary-stat-label">${ot('despesas.statusReviewedPlural', {}, locale)}</span>
              <span class="summary-stat-value summary-green">${stats.revisadas}</span>
            </div>
            <div class="summary-stat">
              <span class="summary-stat-label">${ot('despesas.statusPendingPlural', {}, locale)}</span>
              <span class="summary-stat-value summary-amber">${stats.pendentes}</span>
            </div>
          </div>
          <div class="review-progress">
            <div class="review-progress-bar">
              <div class="review-progress-fill" style="width:${stats.pctRevisadas}%"></div>
            </div>
            <span class="review-progress-label">${ot('despesas.pctReviewed', { pct: stats.pctRevisadas }, locale)}</span>
          </div>
        </div>

        ${catTotals.length > 0 ? `
        <div class="card summary-panel">
          <h3 class="section-title">${ot('despesas.byCategoryTitle', {}, locale)}</h3>
          <div class="hbar-chart">
            ${catTotals.map(c => `
              <div class="hbar-row">
                <span class="hbar-label">${escapeHtml(c.code)} ${escapeHtml(c.label)}</span>
                <div class="hbar-track">
                  <div class="hbar-fill" style="width:${Math.max((c.total / maxCatTotal) * 100, 3)}%"></div>
                </div>
                <span class="hbar-value">¥${Math.round(c.total).toLocaleString(intlLocale)}</span>
              </div>
            `).join('')}
          </div>
        </div>
        ` : ''}
      </div>

      <!-- Edit Modal -->
      ${editingDespesa ? `
      <div class="modal-overlay" id="edit-modal-overlay">
        <div class="modal card">
          <div class="modal-header">
            <h2>${ot('despesas.editTitle', {}, locale)}</h2>
            <button class="btn-icon" id="btn-close-modal" title="${ot('common.close', {}, locale)}">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="modal-body">
            ${editErrorMsg ? `
              <div class="alert alert-danger" style="margin-bottom: var(--space-3);">
                ${escapeHtml(editErrorMsg)}
              </div>
            ` : ''}
            ${isSyncedFromPayroll(editingDespesa) ? `
              <div class="alert alert-info" style="margin-bottom: var(--space-3); font-size: var(--font-size-xs);">
                <span class="fiscal-badge fiscal-badge-info">${escapeHtml(ot('registroHoras.salaryDeductionSource', {}, locale))}</span>
                <span style="margin-left: 6px;">${escapeHtml(tt('pl.reconciliationTitle', {}, locale))}</span>
              </div>
            ` : ''}
            <div class="form-grid">
              <div class="form-group">
                <label for="edit-data">${ot('despesas.editDate', {}, locale)}</label>
                <input type="date" id="edit-data" value="${escapeHtml(editingDespesa.data_recibo || '')}" />
              </div>
              <div class="form-group">
                <label for="edit-estab">${ot('despesas.editStore', {}, locale)}</label>
                <input type="text" id="edit-estab" value="${escapeHtml(editingDespesa.estabelecimento)}" />
              </div>
              <div class="form-group form-group-full">
                <label for="edit-desc">${ot('despesas.editDesc', {}, locale)}</label>
                <textarea id="edit-desc" rows="2" style="resize:vertical;font-size:var(--font-size-sm);">${escapeHtml(editingDespesa.descricao)}</textarea>
              </div>
              <div class="form-group">
                <label for="edit-cat">${ot('despesas.editCat', {}, locale)}</label>
                <select id="edit-cat">
                  ${categories.map(c => `<option value="${escapeHtml(c.code)}" ${c.code === editingDespesa.categoria_code ? 'selected' : ''}>${escapeHtml(c.code)} | ${escapeHtml(c.label)}</option>`).join('')}
                </select>
              </div>
              <div class="form-group">
                <label for="edit-valor">${ot('despesas.editValue', {}, locale)}</label>
                <input type="number" id="edit-valor" value="${editValor}" step="1" min="0" />
              </div>

              <div class="form-group">
                <label for="edit-deductible-status">${escapeHtml(ot('aiReceipt.fiscalDeductible', {}, locale))}</label>
                <select id="edit-deductible-status">
                  <option value="deductible" ${editDedStatus === 'deductible' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductibleYes', {}, locale))}</option>
                  <option value="partial_apportionment_required" ${editDedStatus === 'partial_apportionment_required' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductiblePartial', {}, locale))}</option>
                  <option value="non_deductible" ${editDedStatus === 'non_deductible' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductibleNo', {}, locale))}</option>
                  <option value="needs_review" ${editDedStatus === 'needs_review' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductibleReview', {}, locale))}</option>
                </select>
              </div>
              <div class="form-group">
                <label for="edit-apportionment-pct">${escapeHtml(ot('aiReceipt.fiscalApportionment', {}, locale))} (%)</label>
                <input type="number" id="edit-apportionment-pct" value="${editRatioPct}" min="0" max="100" step="1" ${editDedStatus === 'non_deductible' ? 'disabled' : ''} />
              </div>
              <div class="form-group">
                <label for="edit-dedutivel">${ot('despesas.editDeductible', {}, locale)}</label>
                <input type="number" id="edit-dedutivel" value="${editDed}" step="1" min="0" />
              </div>
              <div class="form-group">
                <label for="edit-credit-rate">${escapeHtml(ot('aiReceipt.fiscalCredit', {}, locale))} (%)</label>
                <input type="number" id="edit-credit-rate" value="${escapeHtml(editCreditPct)}" min="0" max="100" step="1" placeholder="70 / 80 / 100" />
              </div>

              <div class="form-group">
                <label for="edit-tax-8">${ot('recibos.tax8Label', {}, locale)}</label>
                <input type="number" id="edit-tax-8" value="${toFiniteNumber(editingDespesa.valor_consumo_tax_8, 0)}" min="0" step="1" />
              </div>
              <div class="form-group">
                <label for="edit-tax-10">${ot('recibos.tax10Label', {}, locale)}</label>
                <input type="number" id="edit-tax-10" value="${toFiniteNumber(editingDespesa.valor_consumo_tax_10, 0)}" min="0" step="1" />
              </div>
              <div class="form-group form-group-full">
                <label for="edit-invoice">${ot('recibos.invoiceLabel', {}, locale)}</label>
                <input type="text" id="edit-invoice" value="${escapeHtml(editingDespesa.numero_invoice || '')}" placeholder="T0000000000000" />
              </div>
              <div class="form-group">
                <label class="checkbox-label">
                  <input type="checkbox" id="edit-invoice-verificado" ${editingDespesa.invoice_verificado ? 'checked' : ''} />
                  ${escapeHtml(ot('invoice.verified', {}, locale))}
                </label>
              </div>
              <div class="form-group">
                <label class="checkbox-label">
                  <input type="checkbox" id="edit-municipal-alert" ${editingDespesa.municipality_depreciation_alert ? 'checked' : ''} />
                  償却資産税
                </label>
              </div>
              <div class="form-group form-group-full">
                <label class="checkbox-label">
                  <input type="checkbox" id="edit-revisado" ${editingDespesa.revisado_usuario ? 'checked' : ''} />
                  ${ot('despesas.editMarkReviewed', {}, locale)}
                </label>
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-outline" id="btn-cancel-edit">${ot('common.cancel', {}, locale)}</button>
            <button class="btn btn-primary" id="btn-save-edit">${ot('despesas.saveChanges', {}, locale)}</button>
          </div>
        </div>
      </div>
      ` : ''}

      <!-- Receipt Preview Modal (電帳法) -->
      ${previewRecibo ? (() => {
        const pd = previewRecibo.preservation_data && typeof previewRecibo.preservation_data === 'object' ? previewRecibo.preservation_data : null;
        const isPdf = (previewState.signedUrl || '').toLowerCase().includes('.pdf') ||
          String(previewState.signedUrl || '').startsWith('data:application/pdf') ||
          String(previewRecibo.storage_path || '').toLowerCase().endsWith('.pdf');
        const safeUrl = /^(https?:|data:image\/|data:application\/pdf|blob:)/i.test(previewState.signedUrl || '')
          ? previewState.signedUrl
          : '';
        return `
        <div class="modal-overlay" id="recibo-preview-overlay">
          <div class="modal card" style="max-width:680px;width:95%;">
            <div class="modal-header">
              <h2>${escapeHtml(loc('Comprovante / 電子保存情報', '領収書プレビュー・電帳法情報', 'Receipt Preview & Preservation', 'Comprobante y Conservación', locale))}</h2>
              <button class="btn-icon" id="btn-close-preview" title="${ot('common.close', {}, locale)}">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>
            <div class="modal-body">
              ${previewState.loading ? `<p style="text-align:center;color:var(--color-text-secondary);">${escapeHtml(loc('Carregando...', '読み込み中...', 'Loading...', 'Cargando...', locale))}</p>` : ''}
              ${previewState.error ? `<div class="alert alert-warning" style="margin-bottom:var(--space-3);">${escapeHtml(previewState.error)}</div>` : ''}
              ${!previewState.loading && safeUrl ? (
                isPdf
                  ? `<div style="text-align:center;padding:1.25rem;border:1px solid var(--color-border);border-radius:var(--radius-md);margin-bottom:var(--space-3);">
                      <div style="font-size:2rem;margin-bottom:0.5rem;">📄</div>
                      <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">${escapeHtml(loc('Abrir PDF em nova aba', 'PDFを新しいタブで開く', 'Open PDF in new tab', 'Abrir PDF en nueva pestaña', locale))}</a>
                    </div>`
                  : `<div style="text-align:center;margin-bottom:var(--space-3);"><img src="${escapeHtml(safeUrl)}" alt="${escapeHtml(loc('Comprovante', '領収書', 'Receipt', 'Comprobante', locale))}" style="max-width:100%;max-height:420px;object-fit:contain;border-radius:var(--radius-md);border:1px solid var(--color-border);" /></div>`
              ) : ''}
              ${pd ? `
                <div class="fiscal-panel" style="font-size:0.85rem;">
                  <div class="fiscal-panel-row"><strong>${escapeHtml(loc('Documento', '書類種別', 'Document type', 'Tipo de documento', locale))}:</strong> <span>${escapeHtml(previewRecibo.document_type || pd.document_type || '—')}</span></div>
                  ${pd.upload_deadline_status ? `<div class="fiscal-panel-row"><strong>${escapeHtml(loc('Prazo de upload', '入力期限', 'Upload deadline', 'Plazo de carga', locale))}:</strong> <span>${escapeHtml(pd.upload_deadline_status)}</span></div>` : ''}
                  ${pd.retention_years ? `<div class="fiscal-panel-row"><strong>${escapeHtml(loc('Guarda legal', '保存期間', 'Retention', 'Retención', locale))}:</strong> <span>${escapeHtml(String(pd.retention_years))} ${escapeHtml(loc('anos', '年', 'yrs', 'años', locale))}${pd.retention_until ? ` (→ ${escapeHtml(String(pd.retention_until))})` : ''}</span></div>` : ''}
                  ${pd.image_width_px && pd.image_height_px ? `<div class="fiscal-panel-row"><strong>${escapeHtml(loc('Resolução original', '元画像解像度', 'Original resolution', 'Resolución original', locale))}:</strong> <span>${escapeHtml(String(pd.image_width_px))}×${escapeHtml(String(pd.image_height_px))} px</span></div>` : ''}
                </div>
              ` : ''}
            </div>
            <div class="modal-footer">
              <button class="btn btn-outline" id="btn-close-preview-footer">${ot('common.close', {}, locale)}</button>
            </div>
          </div>
        </div>`;
      })() : ''}
    `;

    bindContentEvents();
  }

  function recalcModalDeductible() {
    const valor = Math.max(0, parseStrictNumber(document.getElementById('edit-valor')?.value, 0));
    const status = document.getElementById('edit-deductible-status')?.value || 'deductible';
    const ratioEl = document.getElementById('edit-apportionment-pct');
    const dedEl = document.getElementById('edit-dedutivel');
    if (ratioEl) {
      ratioEl.disabled = status === 'non_deductible';
      if (status === 'non_deductible') ratioEl.value = '0';
      else if (status === 'deductible' && parseStrictNumber(ratioEl.value, 0) === 0) ratioEl.value = '100';
    }
    const ratio = status === 'non_deductible' ? 0 : Math.min(Math.max(parseStrictNumber(ratioEl?.value, 100), 0), 100) / 100;
    if (dedEl) {
      dedEl.value = String(calcEffectiveDeductionAmount(valor, status, ratio));
    }
  }

  function bindContentEvents() {
    document.querySelectorAll('.btn-preview-recibo').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openReciboPreview(btn.dataset.reciboId);
      });
    });
    document.getElementById('btn-close-preview')?.addEventListener('click', () => { previewRecibo = null; renderContent(); });
    document.getElementById('btn-close-preview-footer')?.addEventListener('click', () => { previewRecibo = null; renderContent(); });
    document.getElementById('recibo-preview-overlay')?.addEventListener('click', (e) => {
      if (e.target.id === 'recibo-preview-overlay') { previewRecibo = null; renderContent(); }
    });
    document.querySelectorAll('.btn-edit-despesa').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        editingDespesa = despesas.find(d => String(d.id) === id);
        editErrorMsg = '';
        renderContent();
      });
    });
    document.querySelectorAll('.btn-delete-despesa-item').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteDespesa(btn.dataset.id);
      });
    });
    document.getElementById('btn-close-modal')?.addEventListener('click', () => { editingDespesa = null; editErrorMsg = ''; renderContent(); });
    document.getElementById('btn-cancel-edit')?.addEventListener('click', () => { editingDespesa = null; editErrorMsg = ''; renderContent(); });
    document.getElementById('btn-save-edit')?.addEventListener('click', saveEdit);
    document.getElementById('edit-modal-overlay')?.addEventListener('click', (e) => {
      if (e.target.id === 'edit-modal-overlay') { editingDespesa = null; editErrorMsg = ''; renderContent(); }
    });
    document.getElementById('edit-deductible-status')?.addEventListener('change', recalcModalDeductible);
    document.getElementById('edit-apportionment-pct')?.addEventListener('input', recalcModalDeductible);
    document.getElementById('edit-valor')?.addEventListener('input', recalcModalDeductible);
  }

  // --- Render page shell ---
  async function renderPage() {
    const locale = getLocale();
    const monthsFull = MONTHS_FULL[locale] || MONTHS_FULL.pt;
    const categories = getNtaCategories(locale);

    await loadDespesas();

    const yearOpts = [];
    for (let y = currentYear - 3; y <= currentYear + 1; y++) {
      yearOpts.push(`<option value="${y}" ${y === selectedYear ? 'selected' : ''}>${y}</option>`);
    }

    const monthOpts = [`<option value="0">${ot('common.all', {}, locale)}</option>`]
      .concat(monthsFull.map((n, i) => `<option value="${i + 1}" ${filtroMes === i + 1 ? 'selected' : ''}>${escapeHtml(n)}</option>`));

    const catOpts = [`<option value="">${ot('common.allFem', {}, locale)}</option>`]
      .concat(categories.map(c => `<option value="${escapeHtml(c.code)}" ${filtroCategoria === c.code ? 'selected' : ''}>${escapeHtml(c.code)} | ${escapeHtml(c.label)}</option>`));

    app.innerHTML = `
      ${renderSidebar('despesas')}
    <div class="app-content-wrapper">
      <main class="main-content">
        <div class="page-container page-wide">
          <div class="page-header-row">
            <div class="page-header">
              <h1>${ot('despesas.title', {}, locale)}</h1>
              <p>${ot('despesas.subtitle', {}, locale)}</p>
            </div>
            <div class="page-header-actions">
              ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
              <div class="selector-group">
                <label for="sel-year-desp">${ot('common.fiscalYear', {}, locale)}</label>
                <select id="sel-year-desp">${yearOpts.join('')}</select>
              </div>
              <button class="btn btn-primary" id="btn-nova-despesa">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                ${ot('despesas.newManual', {}, locale)}
              </button>
            </div>
          </div>

          <div class="filter-panel card">
            <div class="filter-grid">
              <div class="filter-item">
                <label for="f-mes">${ot('despesas.filterMonth', {}, locale)}</label>
                <select id="f-mes">${monthOpts.join('')}</select>
              </div>
              <div class="filter-item">
                <label for="f-cat">${ot('despesas.filterCategory', {}, locale)}</label>
                <select id="f-cat">${catOpts.join('')}</select>
              </div>
              <div class="filter-item">
                <label for="f-status">${ot('despesas.filterStatus', {}, locale)}</label>
                <select id="f-status">
                  <option value="" ${filtroStatus === '' ? 'selected' : ''}>${ot('common.allFem', {}, locale)}</option>
                  <option value="revisado" ${filtroStatus === 'revisado' ? 'selected' : ''}>${ot('despesas.statusReviewedPlural', {}, locale)}</option>
                  <option value="pendente" ${filtroStatus === 'pendente' ? 'selected' : ''}>${ot('despesas.statusPendingPlural', {}, locale)}</option>
                </select>
              </div>
              <div class="filter-item">
                <label for="f-dedutibilidade">${escapeHtml(ot('aiReceipt.fiscalDeductible', {}, locale))}</label>
                <select id="f-dedutibilidade">
                  <option value="" ${filtroDedutibilidade === '' ? 'selected' : ''}>${ot('common.allFem', {}, locale)}</option>
                  <option value="deductible" ${filtroDedutibilidade === 'deductible' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductibleYes', {}, locale))}</option>
                  <option value="partial_apportionment_required" ${filtroDedutibilidade === 'partial_apportionment_required' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductiblePartial', {}, locale))}</option>
                  <option value="non_deductible" ${filtroDedutibilidade === 'non_deductible' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductibleNo', {}, locale))}</option>
                  <option value="needs_review" ${filtroDedutibilidade === 'needs_review' ? 'selected' : ''}>${escapeHtml(ot('aiReceipt.fiscalDeductibleReview', {}, locale))}</option>
                </select>
              </div>
              <div class="filter-item">
                <label>${escapeHtml(loc('Período (取引年月日)', '取引年月日（範囲）', 'Date range (取引年月日)', 'Rango de fechas', locale))}</label>
                <div class="filter-range">
                  <input type="date" id="f-data-inicio" value="${escapeHtml(filtroDataInicio)}" aria-label="${escapeHtml(loc('Data inicial', '開始日', 'Start date', 'Fecha inicio', locale))}" />
                  <span class="filter-range-sep">—</span>
                  <input type="date" id="f-data-fim" value="${escapeHtml(filtroDataFim)}" aria-label="${escapeHtml(loc('Data final', '終了日', 'End date', 'Fecha fin', locale))}" />
                </div>
              </div>
              <div class="filter-item">
                <label for="f-fornecedor">${escapeHtml(loc('Fornecedor / 取引先', '取引先・内容検索', 'Vendor / 取引先', 'Proveedor / 取引先', locale))}</label>
                <input type="text" id="f-fornecedor" placeholder="${escapeHtml(loc('Buscar loja ou descrição...', '店舗名・摘要で検索...', 'Search vendor or description...', 'Buscar tienda o descripción...', locale))}" value="${escapeHtml(filtroFornecedor)}" />
              </div>
              <div class="filter-item">
                <label>${ot('despesas.filterValue', {}, locale)}</label>
                <div class="filter-range">
                  <input type="number" id="f-val-min" placeholder="${ot('despesas.filterMin', {}, locale)}" value="${escapeHtml(filtroValorMin)}" />
                  <span class="filter-range-sep">—</span>
                  <input type="number" id="f-val-max" placeholder="${ot('despesas.filterMax', {}, locale)}" value="${escapeHtml(filtroValorMax)}" />
                </div>
              </div>
            </div>
          </div>

          <div id="despesas-content"></div>
        </div>
      </main>
    </div>
    `;

    // Bind shell events
    bindSidebarEvents(() => renderPage());

    document.getElementById('sel-year-desp').addEventListener('change', (e) => {
      selectedYear = parseInt(e.target.value, 10);
      renderPage();
    });

    document.getElementById('btn-nova-despesa').addEventListener('click', createManual);

    // Filters
    const applyFilters = () => {
      filtroMes = parseInt(document.getElementById('f-mes').value, 10);
      filtroCategoria = document.getElementById('f-cat').value;
      filtroStatus = document.getElementById('f-status').value;
      filtroDedutibilidade = document.getElementById('f-dedutibilidade').value;
      filtroDataInicio = document.getElementById('f-data-inicio')?.value || '';
      filtroDataFim = document.getElementById('f-data-fim')?.value || '';
      filtroFornecedor = document.getElementById('f-fornecedor')?.value || '';
      filtroValorMin = document.getElementById('f-val-min').value;
      filtroValorMax = document.getElementById('f-val-max').value;
      renderContent();
    };
    ['f-mes', 'f-cat', 'f-status', 'f-dedutibilidade', 'f-data-inicio', 'f-data-fim'].forEach(id => {
      document.getElementById(id)?.addEventListener('change', applyFilters);
    });
    ['f-val-min', 'f-val-max', 'f-fornecedor'].forEach(id => {
      document.getElementById(id)?.addEventListener('input', applyFilters);
    });

    renderContent();
  }

  await renderPage();
}
