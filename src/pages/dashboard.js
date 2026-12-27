import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { escapeHtml } from '../security.js';
import { obterStatusPlano } from '../licencas-service.js';
import { openModalAtivacao } from '../modal-ativacao.js';
import { getLocale, formatCurrency, MONTHS_SHORT, MONTHS_FULL, renderLangSwitcher, t } from '../i18n.js';
import {
  readCicloDiaInicio,
  getLocalTodayDateStr,
  getCycleBounds,
  getCycleForDate,
  formatCycleRange,
  resolveSavedPeriodBounds,
} from '../cycle-utils.js';

function formatCompactCycleRange(inicio, fim, locale) {
  if (!inicio || !fim) return '';
  const [, sm, sd] = String(inicio).slice(0, 10).split('-');
  const [, em, ed] = String(fim).slice(0, 10).split('-');
  if (!sm || !sd || !em || !ed) return '';
  if (locale === 'jp') return `${sm}/${sd}～${em}/${ed}`;
  if (locale === 'en') return `${sm}-${sd}–${em}-${ed}`;
  return `${sd}/${sm}–${ed}/${em}`;
}

function getPlanDisplayName(statusPlano, locale) {
  if (statusPlano?.isAdmin) return t('licencas.adminUnlimited', {}, locale);
  if (statusPlano?.isPro) {
    if (statusPlano.tipoPlano === 'individual_pro') return t('licencas.proIndividual', {}, locale);
    if (Number.isFinite(statusPlano.limite)) return t('licencas.customGestor', { limit: statusPlano.limite }, locale);
    return t('licencas.proGestor', {}, locale);
  }
  return t('licencas.freeIndividual', {}, locale);
}

function formatHours(dec, locale = getLocale()) {
  if (dec === null || dec === undefined || isNaN(dec) || dec <= 0) {
    return `<span class="month-full">${t('dashboard.hoursUnitFull', { n: 0 }, locale)}</span><span class="month-short">${t('dashboard.hoursUnitShort', { n: 0 }, locale)}</span>`;
  }
  const num = parseFloat(Number(dec).toFixed(2));
  return `<span class="month-full">${t('dashboard.hoursUnitFull', { n: num }, locale)}</span><span class="month-short">${t('dashboard.hoursUnitShort', { n: num }, locale)}</span>`;
}

export async function renderDashboard(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { navigate('/login'); return; }

  const locale = getLocale();
  const MESES_CURTO = MONTHS_SHORT[locale] || MONTHS_SHORT.pt;
  const MESES_FULL = MONTHS_FULL[locale] || MONTHS_FULL.pt;
  const MESES_NOME = MESES_FULL;

  const now = new Date();
  const currentYear = now.getFullYear(); // Calendar year (strictly for Kakutei Shinkoku / A7)
  const currentCalendarMonth = now.getMonth() + 1; // 1-based calendar month

  // Check 確定申告 period (Jan 1 – Mar 17, calendar year)
  const showKakuteiAlert = (currentCalendarMonth === 1) || (currentCalendarMonth === 2) || (currentCalendarMonth === 3 && now.getDate() <= 17);

  // Load ciclo_dia_inicio from perfil_usuario (safe fallback to localStorage if column not migrated)
  let perfilRow = null;
  try {
    const { data: perfilData, error: perfilError } = await supabase
      .from('perfil_usuario')
      .select('ciclo_dia_inicio')
      .eq('id', user.id)
      .maybeSingle();
    if (!perfilError && perfilData) {
      perfilRow = perfilData;
    }
  } catch (e) { }
  const cicloDiaInicio = readCicloDiaInicio(perfilRow, user.id);

  // Active payroll cycle (labeled by closing month / 締め月)
  const todayStr = getLocalTodayDateStr(now);
  const activeCycle = getCycleForDate(todayStr, cicloDiaInicio);
  const currentCycleYear = activeCycle.ano;
  const currentCycleMonth = activeCycle.mes;

  // Load all resumos for the active cycle year
  let resumos = [];
  try {
    const { data } = await supabase
      .from('resumo_mensal')
      .select('*')
      .eq('usuario_id', user.id)
      .eq('ano', currentCycleYear)
      .order('mes', { ascending: true });
    resumos = data || [];
  } catch (e) { }

  // Build monthly data map with saved snapshot or computed cycle bounds
  const monthData = {};
  for (let m = 1; m <= 12; m++) {
    monthData[m] = {
      total_horas: 0,
      valor_hora: 0,
      subtotal_bruto: 0,
      total_descontos: 0,
      total_liquido: 0,
      bounds: getCycleBounds(currentCycleYear, m, cicloDiaInicio),
    };
  }
  resumos.forEach(r => {
    const m = Number(r.mes);
    if (m < 1 || m > 12) return;
    const adicional = (parseFloat(r.total_adicional_extra) || 0) + (parseFloat(r.total_adicional_noturno) || 0);
    const bruto = ((r.total_horas || 0) * (r.valor_hora || 0)) + adicional;
    const liq = bruto - (r.total_descontos || 0);
    monthData[m] = {
      total_horas: r.total_horas || 0,
      valor_hora: r.valor_hora || 0,
      subtotal_bruto: Math.round(bruto * 100) / 100,
      total_descontos: r.total_descontos || 0,
      total_liquido: Math.round(liq * 100) / 100,
      bounds: resolveSavedPeriodBounds(r, currentCycleYear, m),
    };
  });

  // Current cycle stats
  const cm = monthData[currentCycleMonth];
  const currentRangeText = formatCycleRange(cm.bounds.inicio, cm.bounds.fim, locale);
  const isCustomCurrentCycle = cicloDiaInicio !== 1 || cm.bounds.inicio.slice(8, 10) !== '01';
  const currentCycleCardSub = isCustomCurrentCycle
    ? t('dashboard.currentCycleSubtitle', {}, locale)
    : t('dashboard.currentMonth', {}, locale);

  // Chart data – find max absolute value for scaling
  const chartValues = Object.values(monthData).map(d => d.total_liquido);
  const maxAbsValue = Math.max(Math.abs(Math.max(...chartValues)), Math.abs(Math.min(...chartValues)), 1);

  // Build chart bars
  const chartBars = MESES_CURTO.map((label, i) => {
    const val = monthData[i + 1].total_liquido;
    const heightPct = Math.abs(val) / maxAbsValue * 100;
    const isNeg = val < 0;
    return `
      <div class="chart-bar-group">
        <div class="chart-bar-container">
          <div class="chart-bar ${isNeg ? 'chart-bar-negative' : ''}" style="height: ${Math.max(heightPct, 2)}%" title="${formatCurrency(val, locale)}">
            ${val !== 0 ? `
              <span class="chart-bar-value chart-bar-value-full">${formatCurrency(val, locale)}</span>
              <span class="chart-bar-value chart-bar-value-short">${val >= 1000 ? '¥' + Math.round(val / 1000) + 'k' : formatCurrency(val, locale)}</span>
            ` : ''}
          </div>
        </div>
        <span class="chart-label"><span class="month-full">${MESES_FULL[i]}</span><span class="month-short">${label}</span></span>
      </div>
    `;
  }).join('');

  // Build summary table rows
  const tableRows = MESES_CURTO.map((name, i) => {
    const m = i + 1;
    const d = monthData[m];
    const isCurrentMonth = m === currentCycleMonth;
    const hasData = d.total_horas > 0 || d.total_descontos > 0;
    const fullRange = formatCycleRange(d.bounds.inicio, d.bounds.fim, locale);
    const compactRange = formatCompactCycleRange(d.bounds.inicio, d.bounds.fim, locale);
    return `
      <tr class="summary-row ${isCurrentMonth ? 'summary-row-current' : ''} ${hasData ? 'summary-row-clickable' : ''}" data-month="${m}">
        <td class="col-month">
          <span class="month-full">${MESES_FULL[i]}</span><span class="month-short">${name}</span>
          ${compactRange ? `<span title="${escapeHtml(fullRange)}" style="display: block; font-size: clamp(0.58rem, 0.72em, 0.72rem); font-weight: 400; color: var(--color-text-muted); font-variant-numeric: tabular-nums; white-space: nowrap;">${escapeHtml(compactRange)}</span>` : ''}
        </td>
        <td class="col-num">${d.total_horas > 0 ? formatHours(d.total_horas, locale) : '—'}</td>
        <td class="col-num">${formatCurrency(d.subtotal_bruto > 0 ? d.subtotal_bruto : 0, locale)}</td>
        <td class="col-num col-discount">${formatCurrency(d.total_descontos > 0 ? d.total_descontos : 0, locale)}</td>
        <td class="col-num ${d.total_liquido >= 0 ? 'col-positive' : 'col-negative'}">${formatCurrency(d.total_liquido !== 0 ? d.total_liquido : 0, locale)}</td>
      </tr>
    `;
  }).join('');

  // Annual totals
  const annualHoras = Object.values(monthData).reduce((s, d) => s + d.total_horas, 0);
  const annualBruto = Object.values(monthData).reduce((s, d) => s + d.subtotal_bruto, 0);
  const annualDescontos = Object.values(monthData).reduce((s, d) => s + d.total_descontos, 0);
  const annualLiquido = Object.values(monthData).reduce((s, d) => s + d.total_liquido, 0);

  // Consulta status do plano do usuário individual
  const statusPlano = await obterStatusPlano(user, 'individual', 1);

  app.innerHTML = `
    ${renderSidebar('dashboard')}
    <div class="app-content-wrapper">
      <main class="main-content">
        <div class="page-container page-wide">

          ${showKakuteiAlert ? `
          <div class="kakutei-alert">
            <span class="kakutei-icon">⚠️</span>
            <span><strong>${t('dashboard.kakuteiTitle', {}, locale)}</strong> ${t('dashboard.kakuteiBody', { year: currentYear }, locale)}</span>
          </div>
          ` : ''}

          <div class="page-header dashboard-page-header">
            <div>
              <h1>${t('sidebar.nav.dashboard', {}, locale)}</h1>
              <p style="font-variant-numeric: tabular-nums;">${locale === 'jp' ? `${currentCycleYear}年 ${MESES_NOME[currentCycleMonth - 1]}` : `${MESES_NOME[currentCycleMonth - 1]} ${currentCycleYear}`}</p>
              <span style="display: block; font-size: 0.8rem; color: var(--color-text-muted); font-variant-numeric: tabular-nums; margin-top: 0.15rem;">${escapeHtml(t('dashboard.currentCycleSubtitle', {}, locale))} · ${escapeHtml(t('dashboard.currentCycleRange', { range: currentRangeText }, locale))}</span>
            </div>
            <div class="dashboard-header-actions">
              ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
              ${statusPlano.isAdmin ? `
                <a href="#/admin-licencas" class="btn btn-outline" style="font-size: 0.82rem; padding: 0.45rem 0.9rem; display: inline-flex; align-items: center; gap: 0.4rem;">
                  <span>⚙️ ${t('sidebar.nav.adminLicencas', {}, locale)}</span>
                </a>
              ` : (!statusPlano.isPro ? `
                <button type="button" class="btn btn-primary" id="btn-ind-ativar-chave" style="font-size: 0.82rem; padding: 0.45rem 0.95rem; display: inline-flex; align-items: center; gap: 0.4rem;">
                  <span>🔑 ${t('dashboard.activateKey', {}, locale)}</span>
                </button>
              ` : `
                <span class="badge-plan-pro" style="font-size: 0.8rem; padding: 5px 12px; display: inline-flex; align-items: center; gap: 0.35rem;">
                  <span>👑</span> PRO
                </span>
              `)}
            </div>
          </div>

          <!-- Banner de Status do Perfil Individual (Padronizado Claro/Escuro) -->
          <div class="plan-status-card ${statusPlano.isAdmin ? 'plan-admin' : (statusPlano.isPro ? 'plan-pro' : 'plan-free')}">
            <div style="display: flex; align-items: center; gap: 0.75rem;">
              <span style="font-size: 1.4rem;">${statusPlano.isPro ? '👑' : '👤'}</span>
              <div>
                <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                  <span class="plan-card-title">${escapeHtml(getPlanDisplayName(statusPlano, locale))}</span>
                  <span class="${statusPlano.isPro ? 'badge-plan-pro' : 'badge-plan-free'}">
                    ${statusPlano.isPro ? t('dashboard.planActive', {}, locale) : t('dashboard.planFree', {}, locale)}
                  </span>
                </div>
                <div class="plan-card-desc">
                  ${statusPlano.isPro
                    ? `<code class="plan-code-badge">${escapeHtml(statusPlano.isAdmin ? t('licencas.adminCode', {}, locale) : (statusPlano.chaveCodigo || 'PRO'))}</code>`
                    : t('dashboard.upgradeBannerSub', {}, locale)}
                </div>
              </div>
            </div>
            ${!statusPlano.isPro ? `
              <button type="button" class="btn btn-outline" id="btn-ind-ativar-chave-banner" style="font-size: 0.82rem; padding: 0.45rem 0.9rem;">
                🔑 ${t('dashboard.activateKey', {}, locale)}
              </button>
            ` : ''}
          </div>

          <div class="bento-grid">
            <div class="bento-card">
              <div class="bento-icon bento-icon-blue">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              </div>
              <div class="bento-label">${t('dashboard.hoursWorked', {}, locale)}</div>
              <div class="bento-value">${formatHours(cm.total_horas, locale)}</div>
              <div class="bento-sub">${escapeHtml(MESES_NOME[currentCycleMonth - 1])}<span style="display: block; font-size: 0.72rem; font-variant-numeric: tabular-nums;">${escapeHtml(currentRangeText)}</span></div>
            </div>
            <div class="bento-card">
              <div class="bento-icon bento-icon-indigo">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
              </div>
              <div class="bento-label">${t('dashboard.grossValue', {}, locale)}</div>
              <div class="bento-value">${formatCurrency(cm.subtotal_bruto > 0 ? cm.subtotal_bruto : 0, locale)}</div>
              <div class="bento-sub">${escapeHtml(currentCycleCardSub)}</div>
            </div>
            <div class="bento-card bento-card-red">
              <div class="bento-icon bento-icon-red">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 13 12 18 17 13"/><line x1="12" y1="6" x2="12" y2="18"/></svg>
              </div>
              <div class="bento-label">${t('dashboard.discounts', {}, locale)}</div>
              <div class="bento-value">${formatCurrency(cm.total_descontos > 0 ? cm.total_descontos : 0, locale)}</div>
              <div class="bento-sub">${escapeHtml(currentCycleCardSub)}</div>
            </div>
            <div class="bento-card bento-card-green bento-card-highlight">
              <div class="bento-icon bento-icon-green">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
              </div>
              <div class="bento-label">${t('dashboard.netValue', {}, locale)}</div>
              <div class="bento-value">${formatCurrency(cm.total_liquido !== 0 ? cm.total_liquido : 0, locale)}</div>
              <div class="bento-sub">${escapeHtml(currentCycleCardSub)}</div>
            </div>
          </div>

          <div class="chart-section card">
            <h2 class="section-title">${t('dashboard.chartTitle', { year: currentCycleYear }, locale)}</h2>
            <div class="chart-container">
              ${chartBars}
            </div>
          </div>

          <div class="annual-table card">
            <h2 class="section-title">${t('dashboard.annualTitle', { year: currentCycleYear }, locale)}</h2>
            <table class="summary-table">
              <thead>
                <tr>
                  <th>${t('dashboard.colMonth', {}, locale)}</th>
                  <th class="col-num"><span class="month-full">${t('dashboard.colHoursFull', {}, locale)}</span><span class="month-short">${t('dashboard.colHoursShort', {}, locale)}</span></th>
                  <th class="col-num">${t('dashboard.colGross', {}, locale)}</th>
                  <th class="col-num"><span class="month-full">${t('dashboard.colDiscountFull', {}, locale)}</span><span class="month-short">${t('dashboard.colDiscountShort', {}, locale)}</span></th>
                  <th class="col-num"><span class="month-full">${t('dashboard.colNetFull', {}, locale)}</span><span class="month-short">${t('dashboard.colNetShort', {}, locale)}</span></th>
                </tr>
              </thead>
              <tbody>
                ${tableRows}
              </tbody>
              <tfoot>
                <tr class="summary-total-row">
                  <td><strong>${t('dashboard.total', {}, locale)}</strong></td>
                  <td class="col-num"><strong>${annualHoras > 0 ? formatHours(annualHoras, locale) : '—'}</strong></td>
                  <td class="col-num"><strong>${formatCurrency(annualBruto > 0 ? annualBruto : 0, locale)}</strong></td>
                  <td class="col-num col-discount"><strong>${formatCurrency(annualDescontos > 0 ? annualDescontos : 0, locale)}</strong></td>
                  <td class="col-num ${annualLiquido >= 0 ? 'col-positive' : 'col-negative'}"><strong>${formatCurrency(annualLiquido !== 0 ? annualLiquido : 0, locale)}</strong></td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div class="quick-actions">
            <div class="quick-actions-grid">
              <a href="#/registro-horas" class="quick-btn">
                <div class="quick-btn-icon quick-btn-blue">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                </div>
                <span>${t('dashboard.quickRegister', {}, locale)}</span>
              </a>
              <a href="#/recibos" class="quick-btn">
                <div class="quick-btn-icon quick-btn-amber">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                </div>
                <span>${t('dashboard.quickReceipt', {}, locale)}</span>
              </a>
              <a href="#/despesas" class="quick-btn">
                <div class="quick-btn-icon quick-btn-emerald">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
                </div>
                <span>${t('sidebar.nav.despesas', {}, locale)}</span>
              </a>
              <a href="#/declaracao" class="quick-btn">
                <div class="quick-btn-icon quick-btn-rose">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
                </div>
                <span>${t('dashboard.quickTax', {}, locale)}</span>
              </a>
            </div>
          </div>

        </div>
      </main>
    </div>
  `;

  bindSidebarEvents(() => renderDashboard(app));

  // Event: clickable summary rows → navigate to registro-horas with month
  document.querySelectorAll('.summary-row').forEach(row => {
    row.addEventListener('click', () => {
      const m = row.dataset.month;
      // Store selected month in sessionStorage for registro-horas to pick up
      sessionStorage.setItem('keiro_nav_month', m);
      sessionStorage.setItem('keiro_nav_year', String(currentCycleYear));
      navigate('/registro-horas');
    });
  });

  // Evento: Ativar Chave PRO no Dashboard Individual
  const handlerAtivar = () => {
    openModalAtivacao({
      onSucesso: () => renderDashboard(app)
    });
  };
  document.getElementById('btn-ind-ativar-chave')?.addEventListener('click', handlerAtivar);
  document.getElementById('btn-ind-ativar-chave-banner')?.addEventListener('click', handlerAtivar);
}
