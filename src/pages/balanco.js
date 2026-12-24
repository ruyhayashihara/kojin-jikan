import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { getLocale, getIntlLocale, renderLangSwitcher } from '../i18n.js';
import { ot } from '../locales/ops-i18n.js';
import { lt } from '../locales/ledger-i18n.js';
import {
  OWNER_ACCOUNT_CODES,
  SYSTEM_ACCOUNTS,
  mergeWithCustomAccounts,
} from '../ledger/chart-of-accounts.js';
import {
  buildBalanceSheet,
  calcNextYearOpeningCapital,
} from '../ledger/ledger-reports.js';
import { toFiniteNumber } from '../tax/rules-jp.js';

const APPORTIONMENT_ACCOUNTS = ['603', '605', '608', '614', '615'];
const BASIS_TYPES = ['area_sqm', 'hours', 'distance_km', 'other'];

function isMissingLedgerSchemaError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || '');
  return (
    code === '42P01' ||
    code === '42703' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    /does not exist|schema cache|could not find the table|relation/i.test(msg)
  );
}

function showToast(message, type = 'success', durationMs = 3800) {
  const toast = document.createElement('div');
  const cls = type === 'error' ? 'toast-error' : (type === 'warning' ? 'toast-warning' : 'toast-success');
  toast.className = `toast ${cls}`;
  if (type === 'error') {
    toast.style.cssText = 'background:var(--color-error-bg, #fee2e2);color:var(--color-error, #b91c1c);border:1px solid var(--color-error-border, #fecaca);';
  } else if (type === 'warning') {
    toast.style.cssText = 'background:var(--color-warning-bg, #fef3c7);color:var(--color-warning, #92400e);border:1px solid var(--color-warning-border, #fde68a);';
  }
  toast.textContent = String(message || '');
  document.body.appendChild(toast);
  setTimeout(() => toast.classList.add('toast-show'), 10);
  setTimeout(() => {
    toast.classList.remove('toast-show');
    setTimeout(() => toast.remove(), 300);
  }, durationMs);
}

function formatYen(amount, intlLocale) {
  const n = Math.round(toFiniteNumber(amount, 0));
  const abs = Math.abs(n).toLocaleString(intlLocale);
  return n < 0 ? `−¥${abs}` : `¥${abs}`;
}

function loc(pt, jp, en, es, locale = getLocale()) {
  if (locale === 'jp') return jp;
  if (locale === 'en') return en;
  if (locale === 'es') return es;
  return pt;
}

function getAccountName(code, accounts, locale) {
  const acct = accounts.find((a) => String(a.code) === String(code));
  if (acct?.ntaLine) {
    const nome = ot(`ntaCategories.${acct.ntaLine}.nome`, {}, locale);
    if (locale === 'jp') return `${code} ${nome || acct.nameJp}`;
    const desc = ot(`ntaCategories.${acct.ntaLine}.descricao`, {}, locale);
    return `${code} ${desc || acct.nameJp} (${nome || acct.nameJp})`;
  }
  const translated = lt(`accounts.${code}`, {}, locale);
  if (translated && translated !== `accounts.${code}`) {
    return `${code} ${translated}`;
  }
  return `${code} ${acct?.nameJp || code}`;
}

function ensureScopedStyles() {
  if (document.getElementById('v3-balanco-styles')) return;
  const style = document.createElement('style');
  style.id = 'v3-balanco-styles';
  style.textContent = `
    .bs-banner {
      display: flex;
      align-items: flex-start;
      gap: 0.65rem;
      padding: 0.85rem 1rem;
      border-radius: var(--radius-md);
      margin-bottom: var(--space-4);
      font-size: var(--font-size-sm);
      border: 1px solid var(--color-border);
      background: var(--color-surface);
    }
    .bs-banner.is-warn {
      background: var(--color-warning-bg, #fef3c7);
      border-color: var(--color-warning-border, #fcd34d);
      color: var(--color-warning, #92400e);
    }
    .bs-banner.is-danger {
      background: var(--color-error-bg, #fee2e2);
      border-color: var(--color-error-border, #fca5a5);
      color: var(--color-error, #991b1b);
    }
    :is([data-theme='dark'], .dark) .bs-banner.is-warn {
      background: rgba(245, 158, 11, 0.14);
      border-color: rgba(245, 158, 11, 0.35);
      color: #fde68a;
    }
    :is([data-theme='dark'], .dark) .bs-banner.is-danger {
      background: rgba(239, 68, 68, 0.14);
      border-color: rgba(239, 68, 68, 0.35);
      color: #fca5a5;
    }
    .bs-two-col {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--space-4);
    }
    @media (max-width: 820px) {
      .bs-two-col {
        grid-template-columns: 1fr;
      }
    }
    .bs-side-card {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .bs-section-head {
      font-size: 0.92rem;
      font-weight: 700;
      color: var(--color-text);
      padding-bottom: 0.45rem;
      border-bottom: 2px solid var(--color-border);
      margin: 0.25rem 0 0.35rem;
    }
    .bs-table {
      width: 100%;
      border-collapse: collapse;
      font-size: var(--font-size-sm);
    }
    .bs-table th,
    .bs-table td {
      padding: 0.48rem 0.5rem;
      border-bottom: 1px solid var(--color-border-subtle);
    }
    .bs-table th {
      text-align: left;
      font-size: 0.76rem;
      color: var(--color-text-secondary);
      font-weight: 600;
    }
    .bs-num {
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .bs-total-row {
      background: var(--color-surface-subtle, rgba(148, 163, 184, 0.08));
      font-weight: 700;
    }
    .bs-roll-card {
      margin-top: var(--space-4);
      border-left: 4px solid var(--color-primary);
    }
    .bs-formula {
      padding: 0.65rem 0.9rem;
      border-radius: var(--radius-md);
      background: var(--color-surface-subtle, rgba(148, 163, 184, 0.08));
      border: 1px solid var(--color-border-subtle);
      font-size: 0.85rem;
      color: var(--color-text);
      margin: 0.65rem 0 0.9rem;
    }
    .bs-roll-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 0.65rem;
      margin-bottom: var(--space-4);
    }
    .bs-roll-item {
      padding: 0.65rem 0.85rem;
      border-radius: var(--radius-md);
      border: 1px solid var(--color-border-subtle);
      background: var(--color-surface);
    }
    .bs-roll-item-label {
      font-size: 0.74rem;
      color: var(--color-text-secondary);
    }
    .bs-roll-item-val {
      font-size: 1.05rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      margin-top: 2px;
    }
    .bs-input {
      width: 100%;
      min-width: 100px;
      padding: 0.42rem 0.55rem;
      border-radius: var(--radius-sm, 8px);
      border: 1px solid var(--color-border);
      background: var(--color-surface-solid);
      color: var(--color-text);
      font-family: var(--font-family);
      font-size: 0.86rem;
    }
    .bs-input-num {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .bs-balance-footer {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
      padding: 0.85rem 1rem;
      margin-top: var(--space-3);
      border-radius: var(--radius-md);
      background: var(--color-surface-subtle, rgba(148, 163, 184, 0.08));
      border: 1px solid var(--color-border-subtle);
    }
    .bs-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 0.5rem;
      margin-top: var(--space-4);
    }
  `;
  document.head.appendChild(style);
}

export async function renderBalanco(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    navigate('/login');
    return;
  }

  ensureScopedStyles();

  const currentYear = new Date().getFullYear();
  let selectedYear = currentYear;
  let activeTab = 'balanceSheet'; // balanceSheet | openingBalances | apportionment
  let migrationMissing = false;
  let loadErrorMsg = '';
  let isSaving = false;

  let allAccounts = [...SYSTEM_ACCOUNTS];
  let fiscalSettings = null;
  let openingBalances = [];
  let entries = [];
  let apportionmentDraft = [];
  let openingDraft = {}; // code -> { debit: number, credit: number }

  function getBalanceSheetAccounts() {
    return allAccounts.filter((a) => ['asset', 'liability', 'equity'].includes(a.accountGroup));
  }

  function hydrateOpeningDraft() {
    const draft = {};
    for (const acct of getBalanceSheetAccounts()) {
      const existing = openingBalances.find((r) => String(r.account_code) === String(acct.code));
      draft[acct.code] = {
        debit: existing ? Math.round(toFiniteNumber(existing.debit_amount, 0)) : 0,
        credit: existing ? Math.round(toFiniteNumber(existing.credit_amount, 0)) : 0,
      };
    }
    openingDraft = draft;
  }

  function hydrateApportionmentDraft(rules = []) {
    apportionmentDraft = APPORTIONMENT_ACCOUNTS.map((code) => {
      const existing = rules.find((r) => String(r.account_code) === code);
      return {
        account_code: code,
        ratioPct: existing ? Math.round(toFiniteNumber(existing.ratio, 1) * 100) : 100,
        basis_type: existing?.basis_type || 'other',
        basis_note: existing?.basis_note || '',
        proof_summary: existing?.proof_summary || '',
      };
    });
  }

  async function loadAllData() {
    migrationMissing = false;
    loadErrorMsg = '';

    const [
      accountsRes,
      fiscalRes,
      openingRes,
      entriesRes,
      apportRes,
    ] = await Promise.allSettled([
      supabase.from('chart_of_accounts').select('*').or(`usuario_id.is.null,usuario_id.eq.${user.id}`).order('code', { ascending: true }),
      supabase.from('fiscal_year_settings').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear).maybeSingle(),
      supabase.from('opening_balances').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
      supabase.from('journal_entries').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
      supabase.from('apportionment_rules').select('*').eq('usuario_id', user.id).eq('ano_fiscal', selectedYear),
    ]);

    const errors = [];
    for (const r of [accountsRes, fiscalRes, openingRes, entriesRes, apportRes]) {
      if (r.status === 'fulfilled' && r.value?.error) errors.push(r.value.error);
      else if (r.status === 'rejected') errors.push(r.reason);
    }

    if (errors.some(isMissingLedgerSchemaError)) {
      migrationMissing = true;
      allAccounts = [...SYSTEM_ACCOUNTS];
      fiscalSettings = null;
      openingBalances = [];
      entries = [];
      hydrateOpeningDraft();
      hydrateApportionmentDraft([]);
      return;
    }

    if (openingRes.status === 'fulfilled' && openingRes.value?.error) {
      loadErrorMsg = openingRes.value.error.message || ot('common.unknownError', {}, getLocale());
    }

    const dbAccounts = (accountsRes.status === 'fulfilled' && !accountsRes.value.error ? accountsRes.value.data : []) || [];
    allAccounts = mergeWithCustomAccounts(dbAccounts.filter((a) => !a.is_system));
    fiscalSettings = (fiscalRes.status === 'fulfilled' && !fiscalRes.value.error ? fiscalRes.value.data : null) || null;
    openingBalances = (openingRes.status === 'fulfilled' && !openingRes.value.error ? openingRes.value.data : []) || [];
    const rules = (apportRes.status === 'fulfilled' && !apportRes.value.error ? apportRes.value.data : []) || [];

    const rawEntries = (entriesRes.status === 'fulfilled' && !entriesRes.value.error ? entriesRes.value.data : []) || [];
    const entryIds = rawEntries.map((e) => e.id).filter(Boolean);
    const linesByEntry = new Map();

    if (entryIds.length > 0) {
      const chunkSize = 200;
      for (let i = 0; i < entryIds.length; i += chunkSize) {
        const chunk = entryIds.slice(i, i + chunkSize);
        const { data: linesData, error: linesErr } = await supabase
          .from('journal_lines')
          .select('*')
          .in('entry_id', chunk);
        if (linesErr) {
          if (isMissingLedgerSchemaError(linesErr)) {
            migrationMissing = true;
            break;
          }
          loadErrorMsg = linesErr.message || ot('common.unknownError', {}, getLocale());
          break;
        }
        for (const l of linesData || []) {
          if (!linesByEntry.has(l.entry_id)) linesByEntry.set(l.entry_id, []);
          linesByEntry.get(l.entry_id).push({
            ...l,
            amount: Math.round(toFiniteNumber(l.amount, 0)),
          });
        }
      }
    }

    entries = rawEntries.map((e) => ({
      ...e,
      lines: linesByEntry.get(e.id) || [],
    }));

    hydrateOpeningDraft();
    hydrateApportionmentDraft(rules);
  }

  function openingAmountForCode(code, isDebitNormal) {
    const row = openingBalances.find((r) => String(r.account_code) === String(code));
    if (!row) return 0;
    const d = Math.round(toFiniteNumber(row.debit_amount, 0));
    const c = Math.round(toFiniteNumber(row.credit_amount, 0));
    return isDebitNormal ? (d - c) : (c - d);
  }

  function calcOpeningTotals() {
    let debit = 0;
    let credit = 0;
    for (const val of Object.values(openingDraft)) {
      debit += Math.round(Math.max(0, toFiniteNumber(val.debit, 0)));
      credit += Math.round(Math.max(0, toFiniteNumber(val.credit, 0)));
    }
    return { debit, credit, diff: debit - credit, isBalanced: debit === credit };
  }

  async function saveOpeningBalances(confirmFlag = false) {
    const locale = getLocale();
    if (migrationMissing || isSaving) return;
    isSaving = true;

    try {
      const payload = [];
      for (const acct of getBalanceSheetAccounts()) {
        const vals = openingDraft[acct.code] || { debit: 0, credit: 0 };
        const d = Math.round(Math.max(0, toFiniteNumber(vals.debit, 0)));
        const c = Math.round(Math.max(0, toFiniteNumber(vals.credit, 0)));
        payload.push({
          usuario_id: user.id,
          ano_fiscal: selectedYear,
          account_code: acct.code,
          debit_amount: d,
          credit_amount: c,
        });
      }

      const { error } = await supabase
        .from('opening_balances')
        .upsert(payload, { onConflict: 'usuario_id,ano_fiscal,account_code' });
      if (error) throw error;

      if (confirmFlag) {
        const { error: fsErr } = await supabase
          .from('fiscal_year_settings')
          .upsert({
            usuario_id: user.id,
            ano_fiscal: selectedYear,
            opening_balance_confirmed: true,
          }, { onConflict: 'usuario_id,ano_fiscal' });
        if (fsErr) throw fsErr;
      }

      await loadAllData();
      showToast(lt('balanco.toasts.openingSaved', {}, locale), 'success');
      renderTabContent();
      renderHeaderBadges();
    } catch (err) {
      console.error('[balanco] Save opening error:', err);
      showToast(lt('balanco.toasts.error', { msg: err?.message || ot('common.unknownError', {}, locale) }, locale), 'error', 5000);
    } finally {
      isSaving = false;
    }
  }

  async function saveApportionmentRules() {
    const locale = getLocale();
    if (migrationMissing || isSaving) return;
    isSaving = true;

    try {
      const payload = apportionmentDraft.map((row) => ({
        usuario_id: user.id,
        ano_fiscal: selectedYear,
        account_code: row.account_code,
        ratio: Math.round(Math.min(Math.max(toFiniteNumber(row.ratioPct, 100), 0), 100)) / 100,
        basis_type: BASIS_TYPES.includes(row.basis_type) ? row.basis_type : 'other',
        basis_note: String(row.basis_note || '').trim(),
        proof_summary: String(row.proof_summary || '').trim(),
      }));

      const { error } = await supabase
        .from('apportionment_rules')
        .upsert(payload, { onConflict: 'usuario_id,ano_fiscal,account_code' });
      if (error) throw error;

      showToast(lt('balanco.toasts.apportionmentSaved', {}, locale), 'success');
    } catch (err) {
      console.error('[balanco] Save apportionment error:', err);
      showToast(lt('balanco.toasts.error', { msg: err?.message || ot('common.unknownError', {}, locale) }, locale), 'error', 5000);
    } finally {
      isSaving = false;
    }
  }

  async function handleRollForward(bs) {
    const locale = getLocale();
    if (migrationMissing || isSaving) return;
    const nextYear = selectedYear + 1;
    const confirmed = window.confirm(
      lt('balanco.rollForward.confirm', { year: selectedYear, nextYear }, locale)
    );
    if (!confirmed) return;

    isSaving = true;
    try {
      const nextCapital = calcNextYearOpeningCapital({
        openingCapital: bs.equity.openingCapital,
        incomeBeforeBlue: bs.equity.incomeBeforeBlue,
        ownerBorrowings: bs.equity.ownerBorrowings,
        ownerDrawings: bs.equity.ownerDrawings,
      });

      const rows = [];

      // Ordinary assets (carry closing balances; reset 105 事業主貸 to 0)
      for (const item of bs.assets.items) {
        if (item.code === OWNER_ACCOUNT_CODES.DRAWINGS) continue;
        rows.push({
          usuario_id: user.id,
          ano_fiscal: nextYear,
          account_code: item.code,
          debit_amount: item.amount > 0 ? Math.round(item.amount) : 0,
          credit_amount: item.amount < 0 ? Math.abs(Math.round(item.amount)) : 0,
        });
      }

      // Ordinary liabilities (carry closing balances; reset 205 事業主借 to 0)
      for (const item of bs.liabilities.items) {
        if (item.code === OWNER_ACCOUNT_CODES.BORROWINGS) continue;
        rows.push({
          usuario_id: user.id,
          ano_fiscal: nextYear,
          account_code: item.code,
          debit_amount: item.amount < 0 ? Math.abs(Math.round(item.amount)) : 0,
          credit_amount: item.amount > 0 ? Math.round(item.amount) : 0,
        });
      }

      // Reset owner temp accounts explicitly
      rows.push({
        usuario_id: user.id,
        ano_fiscal: nextYear,
        account_code: OWNER_ACCOUNT_CODES.DRAWINGS,
        debit_amount: 0,
        credit_amount: 0,
      });
      rows.push({
        usuario_id: user.id,
        ano_fiscal: nextYear,
        account_code: OWNER_ACCOUNT_CODES.BORROWINGS,
        debit_amount: 0,
        credit_amount: 0,
      });

      // Next year opening capital (元入金)
      rows.push({
        usuario_id: user.id,
        ano_fiscal: nextYear,
        account_code: OWNER_ACCOUNT_CODES.CAPITAL,
        debit_amount: nextCapital < 0 ? Math.abs(Math.round(nextCapital)) : 0,
        credit_amount: nextCapital >= 0 ? Math.round(nextCapital) : 0,
      });

      const { error } = await supabase
        .from('opening_balances')
        .upsert(rows, { onConflict: 'usuario_id,ano_fiscal,account_code' });
      if (error) throw error;

      showToast(lt('balanco.rollForward.success', { nextYear }, locale), 'success', 4500);
    } catch (err) {
      console.error('[balanco] Roll-forward error:', err);
      showToast(lt('balanco.toasts.error', { msg: err?.message || ot('common.unknownError', {}, locale) }, locale), 'error', 5000);
    } finally {
      isSaving = false;
    }
  }

  function renderHeaderBadges() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const host = document.getElementById('bs-header-badges');
    if (!host) return;
    const bs = buildBalanceSheet(entries, openingBalances, allAccounts, { year: selectedYear });
    const balBadge = bs.isBalanced
      ? `<span class="fiscal-badge fiscal-badge-success">${escapeHtml(lt('balanco.badges.balanced', {}, locale))}</span>`
      : `<span class="fiscal-badge fiscal-badge-error">${escapeHtml(lt('balanco.badges.unbalanced', { diff: Math.abs(bs.diff).toLocaleString(intlLocale) }, locale))}</span>`;
    const confBadge = fiscalSettings?.opening_balance_confirmed
      ? `<span class="fiscal-badge fiscal-badge-info">${escapeHtml(lt('balanco.badges.confirmed', {}, locale))}</span>`
      : `<span class="fiscal-badge fiscal-badge-neutral">${escapeHtml(lt('balanco.badges.pending', {}, locale))}</span>`;
    host.innerHTML = `${balBadge} ${confBadge}`;
  }

  function renderBalanceSheetTab(locale, intlLocale) {
    const bs = buildBalanceSheet(entries, openingBalances, allAccounts, { year: selectedYear });
    const nextYear = selectedYear + 1;
    const nextCapital = calcNextYearOpeningCapital({
      openingCapital: bs.equity.openingCapital,
      incomeBeforeBlue: bs.equity.incomeBeforeBlue,
      ownerBorrowings: bs.equity.ownerBorrowings,
      ownerDrawings: bs.equity.ownerDrawings,
    });

    const balBadge = bs.isBalanced
      ? `<span class="fiscal-badge fiscal-badge-success">${escapeHtml(lt('balanco.badges.balanced', {}, locale))}</span>`
      : `<span class="fiscal-badge fiscal-badge-error">${escapeHtml(lt('balanco.badges.unbalanced', { diff: Math.abs(bs.diff).toLocaleString(intlLocale) }, locale))}</span>`;

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;margin-bottom:var(--space-3);">
        <div id="bs-header-badges" style="display:flex;flex-wrap:wrap;gap:0.4rem;">
          ${balBadge}
          <span class="fiscal-badge ${fiscalSettings?.opening_balance_confirmed ? 'fiscal-badge-info' : 'fiscal-badge-neutral'}">
            ${escapeHtml(lt(fiscalSettings?.opening_balance_confirmed ? 'balanco.badges.confirmed' : 'balanco.badges.pending', {}, locale))}
          </span>
        </div>
        <span style="font-size:0.8rem;color:var(--color-text-secondary);">${selectedYear}-01-01 — ${selectedYear}-12-31</span>
      </div>

      <div class="bs-two-col">
        <!-- Left column: Assets -->
        <div class="card bs-side-card">
          <div class="bs-section-head">${escapeHtml(lt('balanco.sections.assets', {}, locale))}</div>
          <div class="despesas-table-wrap">
            <table class="bs-table">
              <thead>
                <tr>
                  <th>${escapeHtml(lt('balanco.sections.colAccount', {}, locale))}</th>
                  <th class="bs-num">${escapeHtml(lt('balanco.sections.colOpening', {}, locale))}</th>
                  <th class="bs-num">${escapeHtml(lt('balanco.sections.colClosing', {}, locale))}</th>
                </tr>
              </thead>
              <tbody>
                ${bs.assets.items.length === 0 && bs.assets.ownerDrawings === 0 ? `
                  <tr><td colspan="3" style="color:var(--color-text-secondary);text-align:center;padding:1rem;">—</td></tr>
                ` : bs.assets.items.map((item) => `
                  <tr>
                    <td>${escapeHtml(getAccountName(item.code, allAccounts, locale))}</td>
                    <td class="bs-num">${formatYen(openingAmountForCode(item.code, true), intlLocale)}</td>
                    <td class="bs-num">${formatYen(item.amount, intlLocale)}</td>
                  </tr>
                `).join('')}
                <tr>
                  <td>${escapeHtml(lt('balanco.sections.ownerDrawings', {}, locale))}</td>
                  <td class="bs-num">${formatYen(openingAmountForCode('105', true), intlLocale)}</td>
                  <td class="bs-num">${formatYen(bs.assets.ownerDrawings, intlLocale)}</td>
                </tr>
              </tbody>
              <tfoot>
                <tr class="bs-total-row">
                  <td>${escapeHtml(lt('balanco.sections.totalAssets', {}, locale))}</td>
                  <td class="bs-num">—</td>
                  <td class="bs-num">${formatYen(bs.totalAssets, intlLocale)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        <!-- Right column: Liabilities + Equity -->
        <div class="card bs-side-card">
          <div class="bs-section-head">${escapeHtml(lt('balanco.sections.liabilities', {}, locale))}</div>
          <div class="despesas-table-wrap">
            <table class="bs-table">
              <thead>
                <tr>
                  <th>${escapeHtml(lt('balanco.sections.colAccount', {}, locale))}</th>
                  <th class="bs-num">${escapeHtml(lt('balanco.sections.colOpening', {}, locale))}</th>
                  <th class="bs-num">${escapeHtml(lt('balanco.sections.colClosing', {}, locale))}</th>
                </tr>
              </thead>
              <tbody>
                ${bs.liabilities.items.length === 0 ? `
                  <tr><td colspan="3" style="color:var(--color-text-secondary);text-align:center;padding:0.75rem;">—</td></tr>
                ` : bs.liabilities.items.map((item) => `
                  <tr>
                    <td>${escapeHtml(getAccountName(item.code, allAccounts, locale))}</td>
                    <td class="bs-num">${formatYen(openingAmountForCode(item.code, false), intlLocale)}</td>
                    <td class="bs-num">${formatYen(item.amount, intlLocale)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>

          <div class="bs-section-head" style="margin-top:0.85rem;">${escapeHtml(lt('balanco.sections.equity', {}, locale))}</div>
          <div class="despesas-table-wrap">
            <table class="bs-table">
              <tbody>
                <tr>
                  <td>${escapeHtml(lt('balanco.sections.ownerBorrowings', {}, locale))}</td>
                  <td class="bs-num">${formatYen(openingAmountForCode('205', false), intlLocale)}</td>
                  <td class="bs-num">${formatYen(bs.equity.ownerBorrowings, intlLocale)}</td>
                </tr>
                <tr>
                  <td>${escapeHtml(lt('balanco.sections.openingCapital', {}, locale))}</td>
                  <td class="bs-num">${formatYen(openingAmountForCode('301', false), intlLocale)}</td>
                  <td class="bs-num">${formatYen(bs.equity.openingCapital, intlLocale)}</td>
                </tr>
                <tr>
                  <td>${escapeHtml(lt('balanco.sections.incomeBeforeBlue', {}, locale))}</td>
                  <td class="bs-num">—</td>
                  <td class="bs-num" style="font-weight:600;">${formatYen(bs.equity.incomeBeforeBlue, intlLocale)}</td>
                </tr>
              </tbody>
              <tfoot>
                <tr class="bs-total-row">
                  <td>${escapeHtml(lt('balanco.sections.totalLiabilitiesAndEquity', {}, locale))}</td>
                  <td class="bs-num">—</td>
                  <td class="bs-num">${formatYen(bs.totalLiabilitiesAndEquity, intlLocale)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </div>

      <!-- Roll-forward card (翌年繰越) -->
      <div class="card bs-roll-card">
        <h2 style="font-size:1.05rem;font-weight:700;margin:0;">${escapeHtml(lt('balanco.rollForward.title', {}, locale))}</h2>
        <div class="bs-formula">${escapeHtml(lt('balanco.rollForward.formula', {}, locale))}</div>

        <div class="bs-roll-grid">
          <div class="bs-roll-item">
            <div class="bs-roll-item-label">${escapeHtml(lt('balanco.sections.openingCapital', {}, locale))}</div>
            <div class="bs-roll-item-val">${formatYen(bs.equity.openingCapital, intlLocale)}</div>
          </div>
          <div class="bs-roll-item">
            <div class="bs-roll-item-label">+ ${escapeHtml(lt('balanco.sections.incomeBeforeBlue', {}, locale))}</div>
            <div class="bs-roll-item-val">${formatYen(bs.equity.incomeBeforeBlue, intlLocale)}</div>
          </div>
          <div class="bs-roll-item">
            <div class="bs-roll-item-label">+ ${escapeHtml(lt('balanco.sections.ownerBorrowings', {}, locale))}</div>
            <div class="bs-roll-item-val">${formatYen(bs.equity.ownerBorrowings, intlLocale)}</div>
          </div>
          <div class="bs-roll-item">
            <div class="bs-roll-item-label">− ${escapeHtml(lt('balanco.sections.ownerDrawings', {}, locale))}</div>
            <div class="bs-roll-item-val">${formatYen(bs.equity.ownerDrawings, intlLocale)}</div>
          </div>
          <div class="bs-roll-item" style="border-color:var(--color-primary);">
            <div class="bs-roll-item-label">${escapeHtml(lt('balanco.rollForward.nextYearCapital', { nextYear }, locale))}</div>
            <div class="bs-roll-item-val" style="color:var(--color-primary-text, var(--color-primary));">${formatYen(nextCapital, intlLocale)}</div>
          </div>
        </div>

        <div class="bs-actions">
          <button type="button" class="btn btn-primary" id="btn-roll-forward" ${migrationMissing || isSaving ? 'disabled' : ''}>
            ${escapeHtml(lt('balanco.rollForward.actionBtn', { nextYear }, locale))}
          </button>
        </div>
      </div>
    `;
  }

  function renderOpeningBalancesTab(locale, intlLocale) {
    const accounts = getBalanceSheetAccounts();
    const totals = calcOpeningTotals();
    const badge = totals.isBalanced
      ? `<span class="fiscal-badge fiscal-badge-success">${escapeHtml(lt('balanco.badges.balanced', {}, locale))}</span>`
      : `<span class="fiscal-badge fiscal-badge-error">${escapeHtml(lt('balanco.badges.unbalanced', { diff: Math.abs(totals.diff).toLocaleString(intlLocale) }, locale))}</span>`;

    return `
      <div class="card">
        <div style="margin-bottom:var(--space-3);">
          <h2 style="font-size:1.05rem;font-weight:700;margin:0 0 0.25rem;">${escapeHtml(lt('balanco.opening.title', {}, locale))}</h2>
          <p style="font-size:var(--font-size-sm);color:var(--color-text-secondary);margin:0;">${escapeHtml(lt('balanco.opening.desc', {}, locale))}</p>
        </div>

        <div class="despesas-table-wrap">
          <table class="bs-table">
            <thead>
              <tr>
                <th>${escapeHtml(lt('balanco.sections.colAccount', {}, locale))}</th>
                <th>${escapeHtml(loc('Grupo', '区分', 'Group', 'Grupo', locale))}</th>
                <th class="bs-num">${escapeHtml(lt('balanco.opening.colDebit', {}, locale))}</th>
                <th class="bs-num">${escapeHtml(lt('balanco.opening.colCredit', {}, locale))}</th>
              </tr>
            </thead>
            <tbody>
              ${accounts.map((acct) => {
                const vals = openingDraft[acct.code] || { debit: 0, credit: 0 };
                return `
                  <tr>
                    <td>
                      <span class="cat-badge">${escapeHtml(acct.code)}</span>
                      <span>${escapeHtml(getAccountName(acct.code, allAccounts, locale).replace(`${acct.code} `, ''))}</span>
                    </td>
                    <td style="font-size:0.78rem;color:var(--color-text-secondary);">${escapeHtml(lt(`accounts.groups.${acct.accountGroup}`, {}, locale))}</td>
                    <td class="bs-num">
                      <input type="number" class="bs-input bs-input-num op-debit" data-code="${escapeHtml(acct.code)}" min="0" step="1" value="${escapeHtml(vals.debit)}" />
                    </td>
                    <td class="bs-num">
                      <input type="number" class="bs-input bs-input-num op-credit" data-code="${escapeHtml(acct.code)}" min="0" step="1" value="${escapeHtml(vals.credit)}" />
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>

        <div class="bs-balance-footer">
          <div style="display:flex;flex-wrap:wrap;gap:1.25rem;font-size:var(--font-size-sm);font-variant-numeric:tabular-nums;">
            <span>${escapeHtml(lt('balanco.opening.colDebit', {}, locale))}: <strong id="op-total-debit">${formatYen(totals.debit, intlLocale)}</strong></span>
            <span>${escapeHtml(lt('balanco.opening.colCredit', {}, locale))}: <strong id="op-total-credit">${formatYen(totals.credit, intlLocale)}</strong></span>
          </div>
          <div id="op-balance-badge">${badge}</div>
        </div>

        <div class="bs-actions">
          <button type="button" class="btn btn-outline" id="btn-save-opening" ${migrationMissing || isSaving ? 'disabled' : ''}>
            ${escapeHtml(lt('balanco.opening.saveBtn', {}, locale))}
          </button>
          <button type="button" class="btn btn-primary" id="btn-confirm-opening" ${migrationMissing || isSaving || !totals.isBalanced ? 'disabled' : ''}>
            ${escapeHtml(lt('balanco.opening.confirmBtn', {}, locale))}
          </button>
        </div>
      </div>
    `;
  }

  function renderApportionmentTab(locale) {
    return `
      <div class="card">
        <div style="margin-bottom:var(--space-3);">
          <h2 style="font-size:1.05rem;font-weight:700;margin:0 0 0.25rem;">${escapeHtml(lt('balanco.apportionment.title', {}, locale))}</h2>
          <p style="font-size:var(--font-size-sm);color:var(--color-text-secondary);margin:0;">${escapeHtml(lt('balanco.apportionment.desc', {}, locale))}</p>
        </div>

        <div class="despesas-table-wrap">
          <table class="bs-table">
            <thead>
              <tr>
                <th>${escapeHtml(lt('balanco.apportionment.colCategory', {}, locale))}</th>
                <th style="width:110px;">${escapeHtml(lt('balanco.apportionment.colRatio', {}, locale))}</th>
                <th style="width:165px;">${escapeHtml(lt('balanco.apportionment.colBasisType', {}, locale))}</th>
                <th>${escapeHtml(lt('balanco.apportionment.colBasisNote', {}, locale))}</th>
                <th>${escapeHtml(lt('balanco.apportionment.colProof', {}, locale))}</th>
              </tr>
            </thead>
            <tbody>
              ${apportionmentDraft.map((row, idx) => `
                <tr>
                  <td style="white-space:nowrap;font-weight:500;">${escapeHtml(getAccountName(row.account_code, allAccounts, locale))}</td>
                  <td>
                    <input type="number" class="bs-input bs-input-num ap-ratio" data-idx="${idx}" min="0" max="100" step="1" value="${escapeHtml(row.ratioPct)}" />
                  </td>
                  <td>
                    <select class="bs-input ap-basis-type" data-idx="${idx}">
                      ${BASIS_TYPES.map((bt) => `<option value="${bt}" ${row.basis_type === bt ? 'selected' : ''}>${escapeHtml(lt(`balanco.apportionment.basisTypes.${bt}`, {}, locale))}</option>`).join('')}
                    </select>
                  </td>
                  <td>
                    <input type="text" class="bs-input ap-basis-note" data-idx="${idx}" value="${escapeHtml(row.basis_note)}" placeholder="${escapeHtml(lt('balanco.apportionment.proofPlaceholder', {}, locale))}" />
                  </td>
                  <td>
                    <input type="text" class="bs-input ap-proof" data-idx="${idx}" value="${escapeHtml(row.proof_summary)}" placeholder="${escapeHtml(loc('Ex: Contrato / Planta PDF', '例：賃貸借契約書・間取り図', 'e.g. Lease / Floor plan', 'Ej: Contrato / Plano', locale))}" />
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <div class="bs-actions">
          <button type="button" class="btn btn-primary" id="btn-save-apportionment" ${migrationMissing || isSaving ? 'disabled' : ''}>
            ${escapeHtml(lt('balanco.apportionment.saveBtn', {}, locale))}
          </button>
        </div>
      </div>
    `;
  }

  function renderTabContent() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const host = document.getElementById('bs-tab-content');
    if (!host) return;

    if (activeTab === 'balanceSheet') {
      host.innerHTML = renderBalanceSheetTab(locale, intlLocale);
      const bs = buildBalanceSheet(entries, openingBalances, allAccounts, { year: selectedYear });
      document.getElementById('btn-roll-forward')?.addEventListener('click', () => handleRollForward(bs));
    } else if (activeTab === 'openingBalances') {
      host.innerHTML = renderOpeningBalancesTab(locale, intlLocale);
      const refreshOpeningFooter = () => {
        const totals = calcOpeningTotals();
        const dEl = document.getElementById('op-total-debit');
        const cEl = document.getElementById('op-total-credit');
        const bEl = document.getElementById('op-balance-badge');
        const confBtn = document.getElementById('btn-confirm-opening');
        if (dEl) dEl.textContent = formatYen(totals.debit, intlLocale);
        if (cEl) cEl.textContent = formatYen(totals.credit, intlLocale);
        if (bEl) {
          bEl.innerHTML = totals.isBalanced
            ? `<span class="fiscal-badge fiscal-badge-success">${escapeHtml(lt('balanco.badges.balanced', {}, locale))}</span>`
            : `<span class="fiscal-badge fiscal-badge-error">${escapeHtml(lt('balanco.badges.unbalanced', { diff: Math.abs(totals.diff).toLocaleString(intlLocale) }, locale))}</span>`;
        }
        if (confBtn) confBtn.disabled = migrationMissing || isSaving || !totals.isBalanced;
      };

      document.querySelectorAll('.op-debit').forEach((el) => {
        el.addEventListener('input', (e) => {
          const code = e.target.dataset.code;
          openingDraft[code] = { ...(openingDraft[code] || { debit: 0, credit: 0 }), debit: e.target.value };
          refreshOpeningFooter();
        });
      });
      document.querySelectorAll('.op-credit').forEach((el) => {
        el.addEventListener('input', (e) => {
          const code = e.target.dataset.code;
          openingDraft[code] = { ...(openingDraft[code] || { debit: 0, credit: 0 }), credit: e.target.value };
          refreshOpeningFooter();
        });
      });
      document.getElementById('btn-save-opening')?.addEventListener('click', () => saveOpeningBalances(false));
      document.getElementById('btn-confirm-opening')?.addEventListener('click', () => saveOpeningBalances(true));
    } else {
      host.innerHTML = renderApportionmentTab(locale);
      document.querySelectorAll('.ap-ratio').forEach((el) => {
        el.addEventListener('input', (e) => {
          apportionmentDraft[Number(e.target.dataset.idx)].ratioPct = e.target.value;
        });
      });
      document.querySelectorAll('.ap-basis-type').forEach((el) => {
        el.addEventListener('change', (e) => {
          apportionmentDraft[Number(e.target.dataset.idx)].basis_type = e.target.value;
        });
      });
      document.querySelectorAll('.ap-basis-note').forEach((el) => {
        el.addEventListener('input', (e) => {
          apportionmentDraft[Number(e.target.dataset.idx)].basis_note = e.target.value;
        });
      });
      document.querySelectorAll('.ap-proof').forEach((el) => {
        el.addEventListener('input', (e) => {
          apportionmentDraft[Number(e.target.dataset.idx)].proof_summary = e.target.value;
        });
      });
      document.getElementById('btn-save-apportionment')?.addEventListener('click', saveApportionmentRules);
    }
  }

  async function renderPage() {
    const locale = getLocale();
    await loadAllData();

    const years = [];
    for (let y = currentYear + 1; y >= currentYear - 4; y--) {
      years.push(`<option value="${y}" ${y === selectedYear ? 'selected' : ''}>${locale === 'jp' ? `${y}年` : y}</option>`);
    }

    const tabs = [
      { id: 'balanceSheet', label: lt('balanco.tabs.balanceSheet', {}, locale) },
      { id: 'openingBalances', label: lt('balanco.tabs.openingBalances', {}, locale) },
      { id: 'apportionment', label: lt('balanco.tabs.apportionment', {}, locale) },
    ];

    app.innerHTML = `
      <div class="dashboard-layout">
        ${renderSidebar('balanco')}
        <main class="main-content">
          <div class="page-container">
            <div class="page-header">
              <div>
                <h1>${escapeHtml(lt('balanco.title', {}, locale))}</h1>
                <p>${escapeHtml(lt('balanco.subtitle', {}, locale))}</p>
              </div>
              <div class="page-header-actions">
                ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
                <div class="selector-group">
                  <label for="sel-year-bs">${escapeHtml(ot('common.fiscalYear', {}, locale))}</label>
                  <select id="sel-year-bs">${years.join('')}</select>
                </div>
              </div>
            </div>

            ${migrationMissing ? `
              <div class="bs-banner is-warn" role="alert">
                <span>⚠️</span>
                <div>${escapeHtml(lt('livroDiario.warnings.migrationPending', {}, locale))}</div>
              </div>
            ` : ''}

            ${loadErrorMsg ? `
              <div class="bs-banner is-danger" role="alert">
                <span>⚠️</span>
                <div>${escapeHtml(loadErrorMsg)}</div>
              </div>
            ` : ''}

            <div class="tax-tabs" role="tablist">
              ${tabs.map((tab) => `
                <button type="button" role="tab" class="tax-tab ${activeTab === tab.id ? 'tax-tab-active' : ''}" data-bs-tab="${tab.id}" aria-selected="${activeTab === tab.id}">
                  ${escapeHtml(tab.label)}
                </button>
              `).join('')}
            </div>

            <div id="bs-tab-content"></div>
          </div>
        </main>
      </div>
    `;

    bindSidebarEvents(() => renderPage());

    document.getElementById('sel-year-bs')?.addEventListener('change', (e) => {
      selectedYear = Number(e.target.value) || currentYear;
      renderPage();
    });

    document.querySelectorAll('[data-bs-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.bsTab;
        document.querySelectorAll('[data-bs-tab]').forEach((b) => {
          const active = b.dataset.bsTab === activeTab;
          b.classList.toggle('tax-tab-active', active);
          b.setAttribute('aria-selected', String(active));
        });
        renderTabContent();
      });
    });

    renderTabContent();
  }

  await renderPage();
}
