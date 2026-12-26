import { supabase } from './supabaseClient.js';
import { getLocale, getIntlLocale, LOCALE_META, MONTHS_FULL } from './i18n.js';
import { gt, getPdfWeekdays } from './locales/gestor-i18n.js';
import {
  normalizeCicloDiaInicio,
  readCicloDiaInicio,
  getCycleBounds,
  listCycleDates,
  formatCycleRange,
  resolveSavedPeriodBounds,
} from './cycle-utils.js';

function timeToDecimal(timeStr) {
  if (!timeStr) return 0;
  const [h, m] = timeStr.split(':').map(Number);
  return h + (m || 0) / 60;
}

function decimalToHHMM(dec) {
  if (!dec || dec <= 0) return '0h00';
  const h = Math.floor(dec);
  const m = Math.round((dec - h) * 60);
  return `${h}h${String(m).padStart(2, '0')}`;
}

function formatHours(dec) {
  if (dec === null || dec === undefined || isNaN(dec) || dec <= 0) return '0h';
  const num = parseFloat(Number(dec).toFixed(2));
  return `${num}h`;
}

function calcTotalHoras(entrada, saida, intervalo) {
  if (!entrada || !saida) return 0;
  let start = timeToDecimal(entrada);
  let end = timeToDecimal(saida);
  if (end < start) end += 24;
  let diff = end - start;
  if (intervalo) diff -= timeToDecimal(intervalo);
  return diff > 0 ? Math.round(diff * 100) / 100 : 0;
}

function calcHorasExtras(total) {
  if (!total || total <= 8) return 0;
  return Math.round((total - 8) * 100) / 100;
}

function calcHorasNoturnas(entrada, saida, intervaloMinutos = 0) {
  if (!entrada || !saida) return 0;
  let start = timeToDecimal(entrada);
  let end = timeToDecimal(saida);
  if (end < start) end += 24;

  const o1 = Math.max(0, Math.min(end, 5) - Math.max(start, 0));
  const o2 = Math.max(0, Math.min(end, 24) - Math.max(start, 22));
  const o3 = Math.max(0, Math.min(end, 29) - Math.max(start, 24));
  const grossNight = o1 + o2 + o3;
  if (grossNight <= 0) return 0;

  const totalGross = end - start;
  const breakHours = (intervaloMinutos || 0) / 60;
  const dayGross = totalGross - grossNight;

  let nightDeduction = 0;
  if (breakHours > dayGross) {
    nightDeduction = breakHours - dayGross;
  }
  const netNight = Math.max(0, grossNight - nightDeduction);
  return Math.round(netNight * 100) / 100;
}

/**
 * Exporta folha de ponto e resumo mensal em formato PDF profissional
 */
export async function exportarMesPDF({
  ano,
  mes,
  userId = null,
  perfil = null,
  registros = null,
  descontos = null,
  valorHora = null,
  targetWindow = null,
  periodoInicio = null,
  periodoFim = null,
  cicloDiaInicio = null,
}) {
  const locale = getLocale();
  const intlLocale = getIntlLocale(locale);
  const htmlLang = LOCALE_META[locale]?.htmlLang || 'pt-BR';
  const MESES_NOME = MONTHS_FULL[locale] || MONTHS_FULL.pt;
  const WEEKDAYS_SHORT = getPdfWeekdays(locale);

  let finalUserId = userId;
  if (!finalUserId) {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      alert(gt('pdfExport.authRequired', {}, locale));
      return;
    }
    finalUserId = user.id;
  }

  // 1. Carrega perfil se necessário
  let finalPerfil = perfil;
  if (!finalPerfil) {
    try {
      const { data } = await supabase.from('perfil_usuario').select('*').eq('id', finalUserId).single();
      finalPerfil = data || {};
    } catch (e) {
      finalPerfil = {};
    }
  }

  // 2. Resolve ciclo e carrega resumo mensal gravado para obter limites salvos (A2/A6)
  const effectiveCiclo = cicloDiaInicio !== null && cicloDiaInicio !== undefined
    ? normalizeCicloDiaInicio(cicloDiaInicio)
    : readCicloDiaInicio(finalPerfil, finalUserId);

  let resumoGravado = null;
  try {
    const { data } = await supabase
      .from('resumo_mensal')
      .select('*')
      .eq('usuario_id', finalUserId)
      .eq('ano', ano)
      .eq('mes', mes)
      .maybeSingle();
    resumoGravado = data;
  } catch (e) { }

  let inicio;
  let fim;
  if (periodoInicio && periodoFim) {
    inicio = String(periodoInicio).slice(0, 10);
    fim = String(periodoFim).slice(0, 10);
  } else if (resumoGravado) {
    const savedBounds = resolveSavedPeriodBounds(resumoGravado, ano, mes);
    inicio = savedBounds.inicio;
    fim = savedBounds.fim;
  } else {
    const cycleBounds = getCycleBounds(ano, mes, effectiveCiclo);
    inicio = cycleBounds.inicio;
    fim = cycleBounds.fim;
  }

  const calendarBounds = getCycleBounds(ano, mes, 1);
  const isCustomRange = inicio !== calendarBounds.inicio || fim !== calendarBounds.fim;
  const crossesMonths = inicio.slice(0, 7) !== fim.slice(0, 7);

  // 3. Carrega registros diários pelo intervalo real [inicio, fim] (chave YYYY-MM-DD anti-colisão)
  let mapRegistros = {};
  if (registros && typeof registros === 'object') {
    Object.entries(registros).forEach(([k, r]) => {
      if (!r) return;
      if (/^\d{4}-\d{2}-\d{2}/.test(k)) {
        mapRegistros[k.slice(0, 10)] = r;
      } else if (r.data && /^\d{4}-\d{2}-\d{2}/.test(String(r.data))) {
        mapRegistros[String(r.data).slice(0, 10)] = r;
      } else if (/^\d{1,2}$/.test(k)) {
        const dd = String(k).padStart(2, '0');
        mapRegistros[`${ano}-${String(mes).padStart(2, '0')}-${dd}`] = r;
      }
    });
  } else {
    try {
      const { data } = await supabase
        .from('registro_diario')
        .select('*')
        .eq('usuario_id', finalUserId)
        .gte('data', inicio)
        .lte('data', fim);
      if (data) {
        data.forEach(r => {
          const dateKey = r.data ? String(r.data).slice(0, 10) : '';
          if (dateKey) mapRegistros[dateKey] = r;
        });
      }
    } catch (e) {
      console.warn('Erro ao carregar registros diários:', e);
    }
  }

  // 4. Carrega descontos mensais se não foram fornecidos
  let listDescontos = [];
  if (Array.isArray(descontos)) {
    listDescontos = descontos;
  } else {
    try {
      const { data } = await supabase
        .from('desconto_mensal')
        .select('*')
        .eq('usuario_id', finalUserId)
        .eq('ano', ano)
        .eq('mes', mes);
      listDescontos = data || [];
    } catch (e) {
      console.warn('Erro ao carregar descontos:', e);
    }
  }

  const taxaPadrao = valorHora !== null && valorHora !== undefined
    ? Number(valorHora)
    : (resumoGravado?.valor_hora || finalPerfil.valor_hora_padrao || 0);

  const cycleDates = listCycleDates(inicio, fim);

  // 5. Processamento dos dias
  let totalHorasMes = 0;
  let totalHorasExtrasMes = 0;
  let totalHorasNoturnasMes = 0;
  let subtotalBrutoMes = 0;
  let diasTrabalhados = 0;

  const rowsData = [];

  for (const dateStr of cycleDates) {
    const [yStr, mStr, dStr] = dateStr.split('-');
    const yNum = parseInt(yStr, 10);
    const mNum = parseInt(mStr, 10);
    const dNum = parseInt(dStr, 10);
    const dateObj = new Date(Date.UTC(yNum, mNum - 1, dNum));
    const dow = dateObj.getUTCDay(); // 0 = Dom, 6 = Sáb
    const dayLabel = crossesMonths
      ? (locale === 'jp' || locale === 'en' ? `${mStr}/${dStr}` : `${dStr}/${mStr}`)
      : String(dNum);
    const record = mapRegistros[dateStr];

    let entrada = '';
    let saida = '';
    let intervaloStr = '';
    let intervaloMin = 0;
    let total = 0;
    let horasExtras = 0;
    let horasNoturnas = 0;
    let subtotalDia = 0;
    let obs = '';

    if (record) {
      entrada = record.hora_entrada ? record.hora_entrada.slice(0, 5) : '';
      saida = record.hora_saida ? record.hora_saida.slice(0, 5) : '';
      if (record.intervalo) {
        const [ih, im] = record.intervalo.split(':');
        intervaloMin = parseInt(ih || 0) * 60 + parseInt(im || 0);
        intervaloStr = intervaloMin > 0 ? `${intervaloMin}m` : '—';
      } else {
        intervaloStr = '—';
      }

      const intCalcStr = intervaloMin > 0 ? `0${Math.floor(intervaloMin / 60)}:` + String(intervaloMin % 60).padStart(2, '0') : '';
      total = (entrada && saida) ? calcTotalHoras(entrada, saida, intCalcStr) : (Number(record.total_horas) || 0);

      if (record.horas_extras !== null && record.horas_extras !== undefined) {
        horasExtras = parseFloat(record.horas_extras) || 0;
      } else {
        horasExtras = calcHorasExtras(total);
      }

      if (record.adicional_noturno !== null && record.adicional_noturno !== undefined) {
        horasNoturnas = parseFloat(record.adicional_noturno) || 0;
      } else {
        horasNoturnas = calcHorasNoturnas(entrada, saida, intervaloMin);
      }

      const tipoCalc = record.tipo_calculo || 'por_hora';
      const valDiario = parseFloat(record.valor_diario) || 0;
      let taxa = taxaPadrao;

      if (tipoCalc === 'fixo') {
        subtotalDia = valDiario;
        taxa = taxaPadrao > 0 ? taxaPadrao : (subtotalDia > 0 ? subtotalDia / 8 : 0);
      } else {
        taxa = valDiario > 0 ? valDiario : taxaPadrao;
        subtotalDia = Math.round(total * taxa * 100) / 100;
      }

      // Adicionais de 25% (Legislação Japão)
      const valExtra = Math.round(horasExtras * taxa * 0.25 * 100) / 100;
      const valNoturno = Math.round(horasNoturnas * taxa * 0.25 * 100) / 100;
      subtotalDia = Math.round((subtotalDia + valExtra + valNoturno) * 100) / 100;

      obs = record.observacao || '';

      if (total > 0 || subtotalDia > 0) {
        diasTrabalhados++;
        totalHorasMes += total;
        totalHorasExtrasMes += horasExtras;
        totalHorasNoturnasMes += horasNoturnas;
        subtotalBrutoMes += subtotalDia;
      }
    }

    rowsData.push({
      dateStr,
      dia: dNum,
      dayLabel,
      dow,
      dowLabel: WEEKDAYS_SHORT[dow],
      isWeekend: dow === 0 || dow === 6,
      isSunday: dow === 0,
      isSaturday: dow === 6,
      entrada: entrada || '—',
      saida: saida || '—',
      intervalo: intervaloStr || '—',
      total,
      horasExtras,
      horasNoturnas,
      subtotalDia,
      obs
    });
  }

  // 6. Cálculo de descontos
  let totalDescontos = 0;
  const descontosDetalhados = listDescontos.map(d => {
    let valorFinal = 0;
    if (d.tipo === 'Por dia trabalhado') {
      valorFinal = (d.valor || 0) * diasTrabalhados;
    } else {
      valorFinal = d.valor || 0;
    }
    totalDescontos += valorFinal;
    const tipoLabel = d.tipo === 'Por dia trabalhado'
      ? gt('pdfExport.discountTypePerDay', {}, locale)
      : gt('pdfExport.discountTypeFixed', {}, locale);
    return {
      descricao: d.descricao || gt('pdfExport.discountFallback', {}, locale),
      tipo: tipoLabel,
      valor: valorFinal
    };
  });

  const totalLiquido = Math.round((subtotalBrutoMes - totalDescontos) * 100) / 100;
  const adicionalExtraYen = Math.round(totalHorasExtrasMes * taxaPadrao * 0.25);
  const adicionalNoturnoYen = Math.round(totalHorasNoturnasMes * taxaPadrao * 0.25);

  const nomeUsuario = finalPerfil.nome || gt('pdfExport.defaultWorkerName', {}, locale);
  const myNumberLabel = locale === 'jp' ? 'マイナンバー' : 'My Number';
  const invoiceLabel = locale === 'jp' ? 'インボイス登録番号' : 'Invoice (T)';
  const myNumber = finalPerfil.my_number ? `${myNumberLabel}: ***-****-${finalPerfil.my_number.slice(-4)}` : '';
  const numInvoice = finalPerfil.numero_invoice ? `${invoiceLabel}: ${finalPerfil.numero_invoice}` : '';
  const dataHoje = new Date().toLocaleDateString(intlLocale);
  const monthFormatted = locale === 'jp' ? `${ano}年 ${mes}月` : `${MESES_NOME[mes - 1]} ${ano}`;
  const rangeFormatted = formatCycleRange(inicio, fim, locale);
  const periodFormatted = isCustomRange
    ? gt('pdfExport.periodRangeFormat', { month: monthFormatted, range: rangeFormatted }, locale)
    : monthFormatted;
  const pdfTitle = `${ano}-${String(mes).padStart(2, '0')}`;
  const showCycleNote = isCustomRange;

  // 7. Montagem do HTML para impressão / PDF
  const rowsHtml = rowsData.map(r => {
    let dayClass = '';
    let dayColor = '#334155';
    if (r.isSunday) { dayClass = 'day-sunday'; dayColor = '#dc2626'; }
    else if (r.isSaturday) { dayClass = 'day-saturday'; dayColor = '#2563eb'; }

    return `
      <tr class="${r.total > 0 ? 'row-worked' : 'row-empty'} ${dayClass}">
        <td class="col-center col-day" style="font-weight: 600; color: ${dayColor};">${escapeHtml(r.dayLabel)} (${escapeHtml(r.dowLabel)})</td>
        <td class="col-center col-nowrap">${r.entrada}</td>
        <td class="col-center col-nowrap">${r.saida}</td>
        <td class="col-center col-nowrap">${r.intervalo}</td>
        <td class="col-center col-nowrap" style="font-weight: 600;">${r.total > 0 ? formatHours(r.total) : '—'}</td>
        <td class="col-center col-nowrap col-extra">${r.horasExtras > 0 ? `+${formatHours(r.horasExtras)}` : '—'}</td>
        <td class="col-center col-nowrap col-noturno">${r.horasNoturnas > 0 ? `+${formatHours(r.horasNoturnas)}` : '—'}</td>
        <td class="col-right col-nowrap" style="font-weight: 600;">${r.subtotalDia > 0 ? `¥${Math.round(r.subtotalDia).toLocaleString('ja-JP')}` : '—'}</td>
        <td class="col-obs">${r.obs ? escapeHtml(r.obs) : ''}</td>
      </tr>
    `;
  }).join('');

  const descontosHtml = descontosDetalhados.length > 0 ? `
    <div class="section-block">
      <div class="section-title">${escapeHtml(gt('pdfExport.discountsTitle', {}, locale))}</div>
      <table class="data-table">
        <thead>
          <tr>
            <th style="width: 60%; text-align: left;">${escapeHtml(gt('pdfExport.discountsDesc', {}, locale))}</th>
            <th class="col-center col-nowrap" style="width: 22%;">${escapeHtml(gt('pdfExport.discountsType', {}, locale))}</th>
            <th class="col-right col-nowrap" style="width: 18%;">${escapeHtml(gt('pdfExport.discountsValue', {}, locale))}</th>
          </tr>
        </thead>
        <tbody>
          ${descontosDetalhados.map(d => `
            <tr>
              <td>${escapeHtml(d.descricao)}</td>
              <td class="col-center col-nowrap">${escapeHtml(d.tipo)}</td>
              <td class="col-right col-nowrap" style="color: #b91c1c; font-weight: 600;">-¥${Math.round(d.valor).toLocaleString('ja-JP')}</td>
            </tr>
          `).join('')}
          <tr class="total-row">
            <td colspan="2"><strong>${escapeHtml(gt('pdfExport.discountsTotal', {}, locale))}</strong></td>
            <td class="col-right col-nowrap" style="color: #b91c1c;"><strong>-¥${Math.round(totalDescontos).toLocaleString('ja-JP')}</strong></td>
          </tr>
        </tbody>
      </table>
    </div>
  ` : '';

  const html = `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(pdfTitle)}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 8mm 10mm 8mm 10mm;
    }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Kaku Gothic ProN", "Meiryo", sans-serif;
      color: #0f172a;
      background: #e2e8f0;
      font-size: 8.5pt;
      line-height: 1.3;
      -webkit-font-smoothing: antialiased;
    }

    .no-print {
      position: sticky;
      top: 0;
      background: #1e293b;
      color: #fff;
      padding: 10px 20px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1);
      z-index: 9999;
    }
    .no-print-btn {
      background: #4f46e5;
      color: #fff;
      border: none;
      padding: 8px 18px;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .no-print-btn:hover { background: #4338ca; }
    .no-print-btn-secondary {
      background: #475569;
      color: #fff;
      border: none;
      padding: 8px 14px;
      border-radius: 6px;
      font-size: 13px;
      cursor: pointer;
    }

    .report-page {
      width: 210mm;
      box-sizing: border-box;
      margin: 16px auto;
      padding: 8mm 10mm;
      background: #ffffff;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
      border-radius: 2px;
    }

    /* Cabeçalho */
    .header-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 6px;
    }
    .header-table td {
      vertical-align: top;
    }
    .doc-title {
      font-size: 16pt;
      font-weight: 800;
      letter-spacing: -0.3px;
      color: #1e1b4b;
      line-height: 1.2;
      margin-bottom: 2px;
    }
    .doc-subtitle {
      font-size: 8pt;
      color: #64748b;
      font-weight: 500;
    }
    .meta-box {
      text-align: right;
      font-size: 8pt;
      color: #475569;
      line-height: 1.35;
      font-variant-numeric: tabular-nums;
    }
    .meta-box strong { color: #0f172a; font-size: 8.5pt; }

    /* Cards de Resumo */
    .summary-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
      margin-bottom: 6px;
    }
    .summary-card {
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 5px 8px;
      background: #f8fafc;
    }
    .summary-card.highlight {
      background: #eef2ff;
      border-color: #818cf8;
    }
    .summary-card.accent {
      background: #ecfdf5;
      border-color: #34d399;
    }
    .sc-label {
      font-size: 6.8pt;
      color: #64748b;
      font-weight: 600;
      text-transform: uppercase;
      margin-bottom: 2px;
    }
    .sc-val {
      font-size: 11pt;
      font-weight: 700;
      color: #0f172a;
      line-height: 1.2;
      font-variant-numeric: tabular-nums;
    }
    .sc-val.accent { color: #047857; }
    .sc-sub {
      font-size: 6.8pt;
      color: #64748b;
      margin-top: 1px;
    }

    /* Legislação e avisos */
    .law-badge {
      background: #fffbeb;
      border: 1px solid #fde68a;
      border-radius: 4px;
      padding: 3px 8px;
      font-size: 7.2pt;
      color: #92400e;
      margin-bottom: 6px;
      display: flex;
      justify-content: space-between;
      line-height: 1.25;
    }

    /* Tabela de Horas */
    .data-table {
      width: 100%;
      table-layout: fixed;
      border-collapse: collapse;
      margin-bottom: 6px;
      font-size: 7.8pt;
      font-variant-numeric: tabular-nums;
    }
    .data-table th, .data-table td {
      border: 1px solid #cbd5e1;
      padding: 2.5px 4px;
      line-height: 1.25;
      vertical-align: middle;
    }
    .data-table th {
      background: #f1f5f9;
      color: #334155;
      font-weight: 700;
      text-align: center;
      font-size: 7.2pt;
    }
    .col-center { text-align: center; }
    .col-right { text-align: right; }
    .col-nowrap { white-space: nowrap; }
    .col-day { white-space: nowrap; font-variant-numeric: tabular-nums; }
    .col-obs { font-size: 7pt; color: #475569; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

    .col-extra { color: #b45309; }
    .col-noturno { color: #6d28d9; }

    .day-sunday { background: #fef2f2; }
    .day-saturday { background: #eff6ff; }
    .row-worked { font-weight: 500; }
    .row-empty { color: #94a3b8; }

    .total-row {
      background: #e2e8f0;
      font-weight: 700;
      font-size: 8.2pt;
    }

    .section-block {
      margin-bottom: 6px;
    }
    .section-title {
      font-size: 7.5pt;
      font-weight: 700;
      color: #334155;
      margin-bottom: 2px;
    }

    /* Carimbos / Assinaturas */
    .stamp-table {
      width: 100%;
      margin-top: 6px;
      border-collapse: collapse;
    }
    .stamp-table td {
      border: 1px solid #cbd5e1;
      vertical-align: top;
      padding: 4px 6px;
      width: 50%;
    }
    .stamp-title {
      font-size: 7.5pt;
      color: #64748b;
      font-weight: 600;
      margin-bottom: 20px;
    }
    .stamp-sub {
      font-size: 7pt;
      color: #94a3b8;
      text-align: right;
    }

    @media print {
      @page {
        size: A4 portrait;
        margin: 8mm 10mm 8mm 10mm;
      }
      .no-print { display: none !important; }
      html, body {
        background: #ffffff !important;
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
      }
      .report-page {
        width: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        box-shadow: none !important;
        border-radius: 0 !important;
      }
      body {
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
        font-size: 8pt;
      }
      tr { page-break-inside: avoid; }
      .stamp-table { page-break-inside: avoid; }
      .section-block { page-break-inside: avoid; }
    }
  </style>
</head>
<body>

  <div class="no-print">
    <div style="font-size: 13px;">
      📄 <strong>${escapeHtml(gt('pdfExport.toolbarLabel', {}, locale))}</strong> ${escapeHtml(periodFormatted)} — ${escapeHtml(nomeUsuario)}
    </div>
    <div style="display: flex; gap: 8px;">
      <button class="no-print-btn" onclick="document.title=${escapeHtml(JSON.stringify(pdfTitle))};window.print();">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>
        ${escapeHtml(gt('pdfExport.printBtn', {}, locale))}
      </button>
      <button class="no-print-btn-secondary" onclick="window.close();">${escapeHtml(gt('pdfExport.closeBtn', {}, locale))}</button>
    </div>
  </div>

  <div class="report-page">
    <table class="header-table">
      <tr>
        <td>
          <div class="doc-title">${escapeHtml(gt('pdfExport.docTitle', {}, locale))}</div>
          <div class="doc-subtitle">${escapeHtml(gt('pdfExport.docSubtitle', {}, locale))}</div>
        </td>
        <td class="meta-box">
          <div><strong>${escapeHtml(gt('pdfExport.periodLabel', {}, locale))}</strong> ${escapeHtml(periodFormatted)}</div>
          ${showCycleNote ? `<div style="font-size: 6.8pt; color: #64748b; margin-top: 1px;">${escapeHtml(gt('pdfExport.cycleNote', {}, locale))}</div>` : ''}
          <div><strong>${escapeHtml(gt('pdfExport.nameLabel', {}, locale))}</strong> ${escapeHtml(nomeUsuario)}</div>
          ${finalPerfil.codigo_trabalhador ? `<div><strong>${escapeHtml(gt('pdfExport.idLabel', {}, locale))}</strong> ${escapeHtml(finalPerfil.codigo_trabalhador)}</div>` : ''}
          ${taxaPadrao > 0 ? `<div><strong>${escapeHtml(gt('pdfExport.rateLabel', {}, locale))}</strong> ¥${taxaPadrao.toLocaleString('ja-JP')}${escapeHtml(gt('pdfExport.rateUnit', {}, locale))}</div>` : ''}
          ${numInvoice ? `<div>${escapeHtml(numInvoice)}</div>` : ''}
          ${myNumber ? `<div>${escapeHtml(myNumber)}</div>` : ''}
          <div style="font-size: 7.5pt; color: #94a3b8; margin-top: 2px;">${escapeHtml(gt('pdfExport.issuedLabel', {}, locale))} ${escapeHtml(dataHoje)}</div>
        </td>
      </tr>
    </table>

    <div class="law-badge">
      <span>⚖️ ${gt('pdfExport.lawBadge', {}, locale)}</span>
      <span>${escapeHtml(gt('pdfExport.daysWorkedBadge', { days: diasTrabalhados }, locale))}</span>
    </div>

    <!-- Cards de Resumo -->
    <div class="summary-grid">
      <div class="summary-card">
        <div class="sc-label">${escapeHtml(gt('pdfExport.summaryTotalHours', {}, locale))}</div>
        <div class="sc-val">${formatHours(totalHorasMes)}</div>
        <div class="sc-sub">${escapeHtml(gt('pdfExport.summaryDaysSub', { hhmm: decimalToHHMM(totalHorasMes), days: diasTrabalhados }, locale))}</div>
      </div>
      <div class="summary-card">
        <div class="sc-label">${escapeHtml(gt('pdfExport.summaryPremiumHours', {}, locale))}</div>
        <div class="sc-val" style="font-size: 11pt;">
          <span style="color:#b45309;">${formatHours(totalHorasExtrasMes)} ${escapeHtml(gt('pdfExport.summaryExtraShort', {}, locale))}</span> /
          <span style="color:#6d28d9;">${formatHours(totalHorasNoturnasMes)} ${escapeHtml(gt('pdfExport.summaryNightShort', {}, locale))}</span>
        </div>
        <div class="sc-sub">+¥${(adicionalExtraYen + adicionalNoturnoYen).toLocaleString('ja-JP')} (+25%)</div>
      </div>
      <div class="summary-card highlight">
        <div class="sc-label">${escapeHtml(gt('pdfExport.summaryGrossTotal', {}, locale))}</div>
        <div class="sc-val">¥${Math.round(subtotalBrutoMes).toLocaleString('ja-JP')}</div>
        <div class="sc-sub">${escapeHtml(gt('pdfExport.summaryGrossSub', {}, locale))}</div>
      </div>
      <div class="summary-card accent">
        <div class="sc-label">${escapeHtml(gt('pdfExport.summaryNetTotal', {}, locale))}</div>
        <div class="sc-val accent">¥${Math.round(totalLiquido).toLocaleString('ja-JP')}</div>
        <div class="sc-sub">${escapeHtml(gt('pdfExport.summaryNetSub', { discounts: Math.round(totalDescontos).toLocaleString('ja-JP') }, locale))}</div>
      </div>
    </div>

    <!-- Tabela Diária -->
    <table class="data-table">
      <thead>
        <tr>
          <th class="col-nowrap" style="width: ${crossesMonths ? '12.5%' : '10.5%'};">${escapeHtml(gt('pdfExport.colDay', {}, locale))}</th>
          <th class="col-nowrap" style="width: 8%;">${escapeHtml(gt('pdfExport.colIn', {}, locale))}</th>
          <th class="col-nowrap" style="width: 8.5%;">${escapeHtml(gt('pdfExport.colOut', {}, locale))}</th>
          <th class="col-nowrap" style="width: 6.5%;">${escapeHtml(gt('pdfExport.colBreak', {}, locale))}</th>
          <th class="col-nowrap" style="width: 6.5%;">${escapeHtml(gt('pdfExport.colHours', {}, locale))}</th>
          <th style="width: 9.5%;">${escapeHtml(gt('pdfExport.colExtra', {}, locale))}</th>
          <th style="width: 9.5%;">${escapeHtml(gt('pdfExport.colNight', {}, locale))}</th>
          <th class="col-nowrap" style="width: 11%;">${escapeHtml(gt('pdfExport.colSubtotal', {}, locale))}</th>
          <th style="width: ${crossesMonths ? '28%' : '30%'};">${escapeHtml(gt('pdfExport.colNotes', {}, locale))}</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr class="total-row">
          <td colspan="4" class="col-center col-nowrap"><strong>${escapeHtml(gt('pdfExport.totalsLabel', {}, locale))}</strong></td>
          <td class="col-center col-nowrap"><strong>${formatHours(totalHorasMes)}</strong></td>
          <td class="col-center col-nowrap col-extra"><strong>${formatHours(totalHorasExtrasMes)}</strong></td>
          <td class="col-center col-nowrap col-noturno"><strong>${formatHours(totalHorasNoturnasMes)}</strong></td>
          <td class="col-right col-nowrap"><strong>¥${Math.round(subtotalBrutoMes).toLocaleString('ja-JP')}</strong></td>
          <td class="col-center col-nowrap" style="font-size: 7.3pt;">${escapeHtml(gt('pdfExport.totalsDays', { days: diasTrabalhados }, locale))}</td>
        </tr>
      </tbody>
    </table>

    ${descontosHtml}

    <!-- Assinaturas e Carimbos -->
    <table class="stamp-table">
      <tr>
        <td>
          <div class="stamp-title">${escapeHtml(gt('pdfExport.stampWorkerTitle', {}, locale))}</div>
          <div class="stamp-sub">${escapeHtml(gt('pdfExport.stampWorkerSub', {}, locale))}</div>
        </td>
        <td>
          <div class="stamp-title">${escapeHtml(gt('pdfExport.stampCompanyTitle', {}, locale))}</div>
          <div class="stamp-sub">${escapeHtml(gt('pdfExport.stampCompanySub', {}, locale))}</div>
        </td>
      </tr>
    </table>
  </div>

  <script>
    const __pdfTitle = ${JSON.stringify(pdfTitle)};
    document.title = __pdfTitle;
    // Dispara a impressão automaticamente ao carregar a página
    const __triggerPrint = () => {
      document.title = __pdfTitle;
      setTimeout(() => {
        document.title = __pdfTitle;
        window.print();
      }, 350);
    };
    if (document.readyState === 'loading') {
      window.addEventListener('DOMContentLoaded', __triggerPrint, { once: true });
    } else {
      __triggerPrint();
    }
  </script>
</body>
</html>`;

  // 8. Abre uma nova aba e injeta o documento gerado de forma resiliente
  let printWindow = targetWindow;
  if (!printWindow || printWindow.closed) {
    try {
      printWindow = window.open('', '_blank');
    } catch (e) { }
  }

  if (printWindow && !printWindow.closed) {
    try {
      printWindow.document.open();
      printWindow.document.write(html);
      printWindow.document.close();
      printWindow.document.title = pdfTitle;
      return;
    } catch (e) { }
  }

  // Fallback 1: Blob URL (evita restrições de cross-origin ou pop-ups bloqueados em navegadores móveis/Safari)
  try {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
    const blobUrl = URL.createObjectURL(blob);
    const win = window.open(blobUrl, '_blank');
    if (win) return;
  } catch (e) { }

  // Fallback 2: Iframe invisível para disparar a janela de impressão diretamente na mesma aba
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  iframe.contentWindow.document.open();
  iframe.contentWindow.document.write(html);
  iframe.contentWindow.document.close();
  setTimeout(() => {
    const previousTitle = document.title;
    document.title = pdfTitle;
    let restored = false;
    const restoreTitle = () => {
      if (restored) return;
      restored = true;
      if (document.title === pdfTitle) {
        document.title = previousTitle;
      }
    };
    window.addEventListener('afterprint', restoreTitle, { once: true });
    iframe.contentWindow?.addEventListener('afterprint', restoreTitle, { once: true });
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => {
      restoreTitle();
      iframe.remove();
    }, 60000);
  }, 400);
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
