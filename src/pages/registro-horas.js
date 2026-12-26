import { supabase } from '../supabaseClient.js';
import { navigate } from '../router.js';
import { renderSidebar, bindSidebarEvents } from '../sidebar.js';
import { classifyDesconto, buildDescontoDespesaMeta } from '../classify-desconto.js';
import { calcEffectiveDeductionAmount } from '../tax/rules-jp.js';
import { exportarMesPDF } from '../pdf-export.js';
import { escapeHtml } from '../security.js';
import { loadOrInitTrabalhadores, getRegistrosForWorkerMonth } from '../mock-data.js';
import { getLocale, getIntlLocale, MONTHS_SHORT, MONTHS_FULL, renderLangSwitcher } from '../i18n.js';
import { ot } from '../locales/ops-i18n.js';

import {
  readCicloDiaInicio,
  getLocalTodayDateStr,
  getCycleBounds,
  getCycleForDate,
  listCycleDates,
  formatCycleRange,
  resolveSavedPeriodBounds
} from '../cycle-utils.js';

const STORAGE_KEY_HORARIO_PADRAO = 'keiro_horario_padrao';

export function getHorarioPadrao() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_HORARIO_PADRAO);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        entrada: p.entrada || '08:00',
        saida: p.saida || '17:00',
        intervalo: p.intervalo !== undefined ? parseInt(p.intervalo, 10) : 60
      };
    }
  } catch (e) { }
  return { entrada: '08:00', saida: '17:00', intervalo: 60 };
}

export function setHorarioPadrao(padrao) {
  try {
    localStorage.setItem(STORAGE_KEY_HORARIO_PADRAO, JSON.stringify(padrao));
  } catch (e) { }
}

function normalizeDateKey(dateValue) {
  if (!dateValue) return '';
  if (typeof dateValue === 'string') {
    const sliced = dateValue.trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(sliced)) return sliced;
  }
  const parsed = new Date(dateValue);
  if (isNaN(parsed.getTime())) return '';
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
}

function getWeekdayUTC(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function formatRowDateDisplay(dateStr, spansTwoMonths, locale) {
  const [, mStr, dStr] = dateStr.split('-');
  const m = parseInt(mStr, 10);
  const d = parseInt(dStr, 10);
  if (!spansTwoMonths) {
    return locale === 'jp' ? `${d}日` : String(d);
  }
  if (locale === 'jp') return `${m}月${d}日`;
  if (locale === 'en') return `${mStr}/${dStr}`;
  return `${dStr}/${mStr}`;
}

function timeToDecimal(timeStr) {
  if (!timeStr) return 0;
  const [h, m] = timeStr.split(':').map(Number);
  return h + m / 60;
}

function decimalToHHMM(dec) {
  if (!dec || dec <= 0) return '—';
  const h = Math.floor(dec);
  const m = Math.round((dec - h) * 60);
  return `${h}h${String(m).padStart(2, '0')}`;
}

function formatHours(dec, locale = getLocale()) {
  const unit = ot('common.hoursUnitShort', {}, locale);
  if (dec === null || dec === undefined || isNaN(dec) || dec <= 0) return `0${unit}`;
  const num = parseFloat(Number(dec).toFixed(2));
  return `${num}${unit}`;
}

function formatHoursVal(dec) {
  if (dec === null || dec === undefined || isNaN(dec) || dec <= 0) return '0';
  return String(parseFloat(Number(dec).toFixed(2)));
}

function calcTotal(entrada, saida, intervalo) {
  if (!entrada || !saida) return 0;
  let start = timeToDecimal(entrada);
  let end = timeToDecimal(saida);
  if (end < start) end += 24;
  let diff = end - start;
  if (intervalo) diff -= timeToDecimal(intervalo);
  return diff > 0 ? Math.round(diff * 100) / 100 : 0;
}

/**
 * Regras Trabalhistas do Japão (労働基準法第32条 - 法定労働時間)
 * Jornada padrão estatutária = 8h diárias.
 */
function calcHorasExtras(totalHorasTrabalhadas) {
  if (!totalHorasTrabalhadas || totalHorasTrabalhadas <= 8) return 0;
  return Math.round((totalHorasTrabalhadas - 8) * 100) / 100;
}

/**
 * Regras Trabalhistas do Japão (労働基準法第37条第4項 - 深夜労働)
 * Faixa noturna estatutária: das 22:00 às 05:00.
 */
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

function calcDiaValores(record, valorHoraPadrao) {
  if (!record) {
    return {
      total: 0,
      horasExtras: 0,
      horasNoturnas: 0,
      taxaHoraria: valorHoraPadrao,
      baseValor: 0,
      adicionalExtra: 0,
      adicionalNoturno: 0,
      subtotal: 0
    };
  }

  const e = record.hora_entrada?.slice(0, 5);
  const s = record.hora_saida?.slice(0, 5);
  const i = record.intervalo ? record.intervalo.slice(0, 5) : '';
  const total = (e && s) ? calcTotal(e, s, i) : 0;

  let horasExtras = 0;
  if (record.horas_extras !== null && record.horas_extras !== undefined) {
    horasExtras = parseFloat(record.horas_extras) || 0;
  } else if (total > 0) {
    horasExtras = calcHorasExtras(total);
  }

  let horasNoturnas = 0;
  if (record.adicional_noturno !== null && record.adicional_noturno !== undefined) {
    horasNoturnas = parseFloat(record.adicional_noturno) || 0;
  } else if (e && s) {
    let intMin = 0;
    if (i) {
      const [ih, im] = i.split(':');
      intMin = parseInt(ih) * 60 + parseInt(im);
    }
    horasNoturnas = calcHorasNoturnas(e, s, intMin);
  }

  const tipoCalculo = record.tipo_calculo || 'por_hora';
  let baseValor = 0;
  let taxaHoraria = valorHoraPadrao;

  if (tipoCalculo === 'fixo') {
    baseValor = parseFloat(record.valor_diario) || 0;
    taxaHoraria = valorHoraPadrao > 0 ? valorHoraPadrao : (baseValor > 0 ? Math.round((baseValor / 8) * 100) / 100 : 0);
  } else {
    taxaHoraria = parseFloat(record.valor_diario) || valorHoraPadrao;
    baseValor = Math.round(total * taxaHoraria * 100) / 100;
  }

  const adicionalExtra = Math.round(horasExtras * taxaHoraria * 0.25 * 100) / 100;
  const adicionalNoturno = Math.round(horasNoturnas * taxaHoraria * 0.25 * 100) / 100;
  const subtotal = Math.round((baseValor + adicionalExtra + adicionalNoturno) * 100) / 100;

  return {
    total,
    horasExtras,
    horasNoturnas,
    taxaHoraria,
    baseValor,
    adicionalExtra,
    adicionalNoturno,
    subtotal
  };
}

function debounce(fn, ms = 600) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export async function renderRegistroHoras(app) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { navigate('/login'); return; }
  const userId = user.id;

  const _mShort = MONTHS_SHORT[getLocale()];
  void _mShort;

  const now = new Date();
  let selectedYear = now.getFullYear();
  let selectedMonth = now.getMonth() + 1;

  const navMonth = sessionStorage.getItem('keiro_nav_month');
  const navYear = sessionStorage.getItem('keiro_nav_year');
  const hasNavMonth = Boolean(navMonth);
  const hasNavYear = Boolean(navYear);
  if (navMonth) { selectedMonth = parseInt(navMonth, 10); sessionStorage.removeItem('keiro_nav_month'); }
  if (navYear) { selectedYear = parseInt(navYear, 10); sessionStorage.removeItem('keiro_nav_year'); }
  let periodInitialized = hasNavMonth && hasNavYear;

  let isGestor = sessionStorage.getItem('keiro_active_role') === 'gestor';
  let listaTrabalhadores = [];
  let selectedWorkerId = sessionStorage.getItem('keiro_gestor_selected_worker') || '';
  let selectedWorker = null;

  let perfil = null;
  let cicloDiaInicio = 1;
  let resumoRow = null;
  let resumoExists = false;
  let currentBounds = { ...getCycleBounds(selectedYear, selectedMonth, 1), isSaved: false, isLegacy: false };
  let registros = {};
  let descontos = [];
  let valorHora = 0;
  let perfilValorHora = 0;

  async function loadTrabalhadoresGestor() {
    if (!isGestor) return;
    try {
      const res = await loadOrInitTrabalhadores(userId, supabase);
      listaTrabalhadores = res.trabalhadores || [];
      if (selectedWorkerId) {
        selectedWorker = listaTrabalhadores.find(w => w.id === selectedWorkerId) || null;
      }
      if (!selectedWorker && listaTrabalhadores.length > 0) {
        selectedWorker = listaTrabalhadores[0];
        selectedWorkerId = selectedWorker.id;
        sessionStorage.setItem('keiro_gestor_selected_worker', selectedWorkerId);
      } else if (listaTrabalhadores.length === 0) {
        selectedWorker = null;
        selectedWorkerId = '';
        sessionStorage.removeItem('keiro_gestor_selected_worker');
      }
    } catch (e) {
      console.warn('Erro ao carregar lista de trabalhadores:', e);
    }
  }

  async function loadPerfil() {
    try {
      const { data } = await supabase.from('perfil_usuario').select('*').eq('id', userId).single();
      if (data) {
        perfil = data;
        perfilValorHora = data.valor_hora_padrao || 0;
        if (data.tipo_perfil) {
          isGestor = (data.tipo_perfil === 'gestor');
          sessionStorage.setItem('keiro_active_role', data.tipo_perfil);
        }
      }
    } catch (e) { }
  }

  async function loadRegistros() {
    registros = {};

    if (isGestor && selectedWorkerId) {
      const recs = await getRegistrosForWorkerMonth(
        selectedWorkerId,
        userId,
        selectedYear,
        selectedMonth,
        supabase,
        { inicio: currentBounds.inicio, fim: currentBounds.fim }
      );
      if (recs && recs.length > 0) {
        recs.forEach(r => {
          const dateKey = normalizeDateKey(r.data);
          if (dateKey) registros[dateKey] = r;
        });
        return;
      }
    }

    let query = supabase
      .from('registro_diario')
      .select('*')
      .gte('data', currentBounds.inicio)
      .lte('data', currentBounds.fim);

    if (isGestor && selectedWorkerId) {
      query = query.eq('trabalhador_id', selectedWorkerId);
    } else {
      query = query.eq('usuario_id', userId);
    }

    const { data } = await query;
    if (data) {
      data.forEach(r => {
        const dateKey = normalizeDateKey(r.data);
        if (dateKey) registros[dateKey] = r;
      });
    }
  }

  async function loadDescontos() {
    const { data } = await supabase
      .from('desconto_mensal')
      .select('*')
      .eq('usuario_id', userId)
      .eq('ano', selectedYear)
      .eq('mes', selectedMonth);
    descontos = data || [];
  }

  async function loadResumo() {
    resumoRow = null;
    resumoExists = false;
    if (isGestor) {
      valorHora = selectedWorker?.valor_hora || perfilValorHora || 0;
      return;
    }
    const { data } = await supabase
      .from('resumo_mensal')
      .select('*')
      .eq('usuario_id', userId)
      .eq('ano', selectedYear)
      .eq('mes', selectedMonth)
      .maybeSingle();
    resumoRow = data || null;
    resumoExists = Boolean(data);
    if (data && data.valor_hora > 0) {
      valorHora = data.valor_hora;
    } else {
      valorHora = perfilValorHora;
    }
  }

  function calcTotalsFromRecords() {
    let totalHoras = 0;
    let totalHorasExtras = 0;
    let totalHorasNoturnas = 0;
    let totalAdicionalExtra = 0;
    let totalAdicionalNoturno = 0;
    let subtotalBruto = 0;

    for (const r of Object.values(registros)) {
      if (!r) continue;
      const diaVals = calcDiaValores(r, valorHora);
      totalHoras += diaVals.total;
      totalHorasExtras += diaVals.horasExtras;
      totalHorasNoturnas += diaVals.horasNoturnas;
      totalAdicionalExtra += diaVals.adicionalExtra;
      totalAdicionalNoturno += diaVals.adicionalNoturno;
      subtotalBruto += diaVals.subtotal;
    }

    return {
      totalHoras: Math.round(totalHoras * 100) / 100,
      totalHorasExtras: Math.round(totalHorasExtras * 100) / 100,
      totalHorasNoturnas: Math.round(totalHorasNoturnas * 100) / 100,
      totalAdicionalExtra: Math.round(totalAdicionalExtra * 100) / 100,
      totalAdicionalNoturno: Math.round(totalAdicionalNoturno * 100) / 100,
      subtotalBruto: Math.round(subtotalBruto * 100) / 100,
    };
  }

  async function saveResumo() {
    const totals = calcTotalsFromRecords();
    const totalDesc = calcTotalDescontos();

    const basePayload = {
      usuario_id: userId,
      ano: selectedYear,
      mes: selectedMonth,
      total_horas: totals.totalHoras,
      valor_hora: valorHora,
      total_descontos: totalDesc,
    };

    const periodFields = {
      periodo_inicio: currentBounds.inicio,
      periodo_fim: currentBounds.fim,
    };

    const fullPayload = {
      ...basePayload,
      total_horas_extras: totals.totalHorasExtras,
      total_horas_noturnas: totals.totalHorasNoturnas,
      total_adicional_extra: totals.totalAdicionalExtra,
      total_adicional_noturno: totals.totalAdicionalNoturno,
    };

    const fullWithPeriod = { ...fullPayload, ...periodFields };

    const { data: existing } = await supabase
      .from('resumo_mensal')
      .select('id')
      .eq('usuario_id', userId)
      .eq('ano', selectedYear)
      .eq('mes', selectedMonth)
      .maybeSingle();

    try {
      let savedWithPeriod = false;
      if (existing) {
        let { error } = await supabase.from('resumo_mensal').update(fullWithPeriod).eq('id', existing.id);
        if (!error) {
          savedWithPeriod = true;
        } else if (isMissingColumnError(error)) {
          ({ error } = await supabase.from('resumo_mensal').update(fullPayload).eq('id', existing.id));
          if (error) {
            await supabase.from('resumo_mensal').update(basePayload).eq('id', existing.id);
          }
        } else {
          await supabase.from('resumo_mensal').update(basePayload).eq('id', existing.id);
        }
      } else {
        let { error } = await supabase.from('resumo_mensal').insert(fullWithPeriod);
        if (!error) {
          savedWithPeriod = true;
        } else if (isMissingColumnError(error)) {
          ({ error } = await supabase.from('resumo_mensal').insert(fullPayload));
          if (error) {
            await supabase.from('resumo_mensal').insert(basePayload);
          }
        } else {
          await supabase.from('resumo_mensal').insert(basePayload);
        }
      }
      if (!isGestor && savedWithPeriod) {
        resumoRow = { ...(resumoRow || {}), ...fullWithPeriod };
        resumoExists = true;
      }
    } catch (e) {
      console.warn('Aviso ao sincronizar resumo_mensal:', e);
    }
  }

  const debouncedSaveResumo = debounce(saveResumo, 800);

  function calcTotalDescontos() {
    let total = 0;
    document.querySelectorAll('.desconto-valor').forEach(el => {
      total += parseFloat(el.value) || 0;
    });
    return Math.round(total * 100) / 100;
  }

  function updateCalculations() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const totals = calcTotalsFromRecords();
    const totalDesc = calcTotalDescontos();
    const totalLiquido = Math.round((totals.subtotalBruto - totalDesc) * 100) / 100;

    const elTotalHoras = document.getElementById('calc-total-horas');
    const elHorasExtras = document.getElementById('calc-horas-extras');
    const elHorasNoturnas = document.getElementById('calc-horas-noturnas');
    const elSubtotal = document.getElementById('calc-subtotal');
    const elTotalDesc = document.getElementById('calc-total-descontos');
    const elTotalLiq = document.getElementById('calc-total-liquido');

    if (elTotalHoras) elTotalHoras.textContent = `${formatHours(totals.totalHoras, locale)} (${decimalToHHMM(totals.totalHoras)})`;
    if (elHorasExtras) {
      elHorasExtras.textContent = `${formatHours(totals.totalHorasExtras, locale)} (+¥${Math.round(totals.totalAdicionalExtra).toLocaleString(intlLocale)})`;
    }
    if (elHorasNoturnas) {
      elHorasNoturnas.textContent = `${formatHours(totals.totalHorasNoturnas, locale)} (+¥${Math.round(totals.totalAdicionalNoturno).toLocaleString(intlLocale)})`;
    }
    if (elSubtotal) elSubtotal.textContent = `¥${Math.round(totals.subtotalBruto).toLocaleString(intlLocale)}`;
    if (elTotalDesc) elTotalDesc.textContent = `¥${Math.round(totalDesc).toLocaleString(intlLocale)}`;
    if (elTotalLiq) {
      elTotalLiq.textContent = `¥${Math.round(totalLiquido).toLocaleString(intlLocale)}`;
      elTotalLiq.className = 'calc-highlight ' + (totalLiquido >= 0 ? 'calc-positive' : 'calc-negative');
    }

    debouncedSaveResumo();
  }

  async function saveDesconto(desconto, index) {
    const descEl = document.querySelectorAll('.desconto-desc')[index];
    const tipoEl = document.querySelectorAll('.desconto-tipo')[index];
    const valorEl = document.querySelectorAll('.desconto-valor')[index];
    if (!descEl) return;

    const payload = {
      usuario_id: userId,
      ano: selectedYear,
      mes: selectedMonth,
      descricao: descEl.value || '',
      tipo: tipoEl.value || 'Fixo mensal',
      valor: parseFloat(valorEl.value) || 0,
    };
    const payloadWithPeriod = {
      ...payload,
      periodo_inicio: currentBounds.inicio,
      periodo_fim: currentBounds.fim,
    };

    let descontoId;
    if (desconto.id) {
      let res = await supabase.from('desconto_mensal').update(payloadWithPeriod).eq('id', desconto.id);
      if (res.error && isMissingColumnError(res.error)) {
        res = await supabase.from('desconto_mensal').update(payload).eq('id', desconto.id);
      }
      descontos[index] = {
        ...desconto,
        ...(res.error ? payload : payloadWithPeriod),
      };
      descontoId = desconto.id;
    } else {
      let res = await supabase.from('desconto_mensal').insert(payloadWithPeriod).select().single();
      if (res.error && isMissingColumnError(res.error)) {
        res = await supabase.from('desconto_mensal').insert(payload).select().single();
      }
      if (res.data) {
        descontos[index] = res.data;
        descontoId = res.data.id;
      }
    }

    if (descontoId && payload.descricao && payload.valor > 0) {
      await syncDescontoToDespesa(descontoId, payload);
    }

    updateCalculations();
  }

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

  async function syncDescontoToDespesa(descontoId, descontoPayload) {
    try {
      const locale = getLocale();
      const category = await classifyDesconto(descontoPayload.descricao, locale);
      const meta = buildDescontoDespesaMeta(category);

      const valorDedutivel = meta.deductible_status === 'non_deductible'
        ? 0
        : calcEffectiveDeductionAmount(descontoPayload.valor, meta.deductible_status, null);

      const lastDay = new Date(descontoPayload.ano, descontoPayload.mes, 0).getDate();
      const dateStr = `${descontoPayload.ano}-${String(descontoPayload.mes).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

      const basePayload = {
        usuario_id: userId,
        desconto_mensal_id: descontoId,
        data_recibo: dateStr,
        descricao: descontoPayload.descricao,
        estabelecimento: ot('registroHoras.salaryDeductionSource', {}, locale),
        valor: descontoPayload.valor,
        valor_dedutivel: valorDedutivel,
        categoria_code: category.code,
        categoria_nome: category.nome,
        campo_formulario: meta.campo_formulario,
        classificacao_automatica: true,
        revisado_usuario: false,
        ano_fiscal: descontoPayload.ano,
        mes: descontoPayload.mes,
      };

      const fullPayload = {
        ...basePayload,
        source: meta.source,
        deductible_status: meta.deductible_status,
      };

      const { data: existing } = await supabase
        .from('despesa')
        .select('id')
        .eq('desconto_mensal_id', descontoId)
        .maybeSingle();

      let res;
      if (existing) {
        res = await supabase.from('despesa').update(fullPayload).eq('id', existing.id);
        if (res.error && isMissingColumnError(res.error)) {
          console.warn('[sync] Missing FY2026 columns on despesa update, retrying base payload:', res.error.message);
          res = await supabase.from('despesa').update(basePayload).eq('id', existing.id);
        }
      } else {
        res = await supabase.from('despesa').insert(fullPayload);
        if (res.error && isMissingColumnError(res.error)) {
          console.warn('[sync] Missing FY2026 columns on despesa insert, retrying base payload:', res.error.message);
          res = await supabase.from('despesa').insert(basePayload);
        }
      }

      if (res?.error) {
        console.error('[sync] Error persisting synced despesa:', res.error);
      }
    } catch (e) {
      console.error('[sync] Error syncing desconto to despesa:', e);
    }
  }

  const debouncedSaveDesconto = debounce(saveDesconto, 500);

  async function deleteDesconto(index) {
    const desc = descontos[index];
    if (desc?.id) {
      await supabase.from('desconto_mensal').delete().eq('id', desc.id);
    }
    descontos.splice(index, 1);
    renderDescontos();
    updateCalculations();
  }

  function addDesconto() {
    descontos.push({ descricao: '', tipo: 'Fixo mensal', valor: 0 });
    renderDescontos();
  }

  function renderDescontos() {
    const locale = getLocale();
    const container = document.getElementById('descontos-list');
    if (!container) return;
    container.innerHTML = descontos.map((d, i) => `
      <div class="desconto-row" data-index="${i}">
        <input type="text" class="desconto-desc" placeholder="${ot('registroHoras.discountDescPlaceholder', {}, locale)}" value="${escapeHtml(d.descricao || '')}" />
        <select class="desconto-tipo">
          <option value="Fixo mensal" ${d.tipo === 'Fixo mensal' ? 'selected' : ''}>${ot('registroHoras.discountTypeMonthly', {}, locale)}</option>
          <option value="Por dia trabalhado" ${d.tipo === 'Por dia trabalhado' ? 'selected' : ''}>${ot('registroHoras.discountTypeDaily', {}, locale)}</option>
        </select>
        <div class="desconto-valor-wrap">
          <span class="currency-prefix">¥</span>
          <input type="number" class="desconto-valor" placeholder="0" step="0.01" value="${d.valor || ''}" />
        </div>
        <div class="desconto-actions">
          <button class="btn-icon btn-save-desconto" data-index="${i}" title="${ot('registroHoras.saveDiscountTitle', {}, locale)}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>
          </button>
          <button class="btn-icon btn-delete-desconto" data-index="${i}" title="${ot('registroHoras.removeDiscountTitle', {}, locale)}">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M4.5 2V1.5C4.5 0.948 4.948 0.5 5.5 0.5H10.5C11.052 0.5 11.5 0.948 11.5 1.5V2M1 3.5H15M2.5 3.5V14C2.5 14.552 2.948 15 3.5 15H12.5C13.052 15 13.5 14.552 13.5 14V3.5M6 6.5V12M10 6.5V12" stroke="currentColor" stroke-linecap="round"/></svg>
          </button>
        </div>
      </div>
    `).join('');

    container.querySelectorAll('.btn-save-desconto').forEach(btn => {
      btn.addEventListener('click', async () => {
        const idx = parseInt(btn.dataset.index);
        btn.innerHTML = '...';
        btn.disabled = true;
        await saveDesconto(descontos[idx], idx);
        btn.disabled = false;
        btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>';
      });
    });

    container.querySelectorAll('.desconto-desc, .desconto-tipo, .desconto-valor').forEach(el => {
      el.addEventListener('change', () => {
        const row = el.closest('.desconto-row');
        const idx = parseInt(row.dataset.index);
        debouncedSaveDesconto(descontos[idx], idx);
      });
    });

    container.querySelectorAll('.btn-delete-desconto').forEach(btn => {
      btn.addEventListener('click', () => deleteDesconto(parseInt(btn.dataset.index)));
    });
  }

  function buildTimesheetRows() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const weekdaysShort = ot('weekdaysShort', {}, locale);
    const minUnit = ot('common.minUnit', {}, locale);
    const colDate = ot('registroHoras.colDate', {}, locale);
    const colIn = ot('registroHoras.colIn', {}, locale);
    const colOut = ot('registroHoras.colOut', {}, locale);
    const colBreak = ot('registroHoras.colBreak', {}, locale);
    const colWorked = ot('registroHoras.colWorked', {}, locale);
    const colOvertime = ot('registroHoras.colOvertime', {}, locale);
    const colNight = ot('registroHoras.colNight', {}, locale);
    const colSubtotal = ot('registroHoras.colSubtotal', {}, locale);

    const cycleDates = listCycleDates(currentBounds.inicio, currentBounds.fim);
    const spansTwoMonths = currentBounds.inicio.slice(0, 7) !== currentBounds.fim.slice(0, 7);
    let rows = '';
    for (const dateStr of cycleDates) {
      const dow = getWeekdayUTC(dateStr);
      const record = registros[dateStr];
      const entrada = record?.hora_entrada?.slice(0, 5) || '';
      const saida = record?.hora_saida?.slice(0, 5) || '';
      const intervalo = record?.intervalo?.slice(0, 5) || '';
      const obs = record?.observacao || '';

      const diaVals = calcDiaValores(record, valorHora);
      const total = diaVals.total;

      let rowClass = 'timesheet-row';
      if (dow === 0) rowClass += ' row-weekend is-sunday';
      else if (dow === 6) rowClass += ' row-weekend is-saturday';
      if (diaVals.horasExtras > 0) rowClass += ' row-overtime';

      const hasData = entrada || saida || total > 0 || obs || record?.tipo_calculo === 'fixo';

      const txtEntrada = entrada || '-';
      const txtSaida = saida || '-';
      let txtIntervalo = '-';
      if (intervalo) {
        const [ih, im] = intervalo.split(':');
        const minTotais = parseInt(ih) * 60 + parseInt(im);
        txtIntervalo = minTotais > 0 ? `${minTotais}${locale === 'jp' ? minUnit : 'm'}` : '-';
      }
      let txtTotal = total > 0 ? `${formatHoursVal(total)}` : '-';
      if (obs) {
        txtTotal += ' *';
      }

      const txtExtra = diaVals.horasExtras > 0
        ? `<span class="badge-extra" title="${ot('registroHoras.extraTooltip', { h: formatHoursVal(diaVals.horasExtras) }, locale)}">${formatHoursVal(diaVals.horasExtras)}</span>`
        : '<span style="color: var(--color-text-muted);">—</span>';

      const txtNoturno = diaVals.horasNoturnas > 0
        ? `<span class="badge-noturno" title="${ot('registroHoras.nightTooltip', { h: formatHoursVal(diaVals.horasNoturnas) }, locale)}">${formatHoursVal(diaVals.horasNoturnas)}</span>`
        : '<span style="color: var(--color-text-muted);">—</span>';

      const txtSubtotal = (hasData && diaVals.subtotal > 0)
        ? `¥${Math.round(diaVals.subtotal).toLocaleString(intlLocale)}`
        : '-';

      const diaNome = weekdaysShort[dow];
      const dayDisplay = formatRowDateDisplay(dateStr, spansTwoMonths, locale);

      rows += `
        <tr id="row-${dateStr}" data-date="${dateStr}" class="${rowClass}">
          <td class="col-date" data-label="${colDate}" style="font-variant-numeric: tabular-nums;">
            ${dayDisplay}<br><span class="timesheet-day-name">(${diaNome})</span>
          </td>
          <td class="col-time" data-label="${colIn}">${txtEntrada}</td>
          <td class="col-time" data-label="${colOut}">${txtSaida}</td>
          <td class="col-time" data-label="${colBreak}">${txtIntervalo}</td>
          <td class="col-total" data-label="${colWorked}">${txtTotal}</td>
          <td class="col-extra" data-label="${colOvertime}">${txtExtra}</td>
          <td class="col-noturno" data-label="${colNight}">${txtNoturno}</td>
          <td class="col-subtotal" data-label="${colSubtotal}">${txtSubtotal}</td>
        </tr>
      `;
    }
    return rows;
  }

  async function renderPage() {
    const locale = getLocale();
    const intlLocale = getIntlLocale(locale);
    const monthsFull = MONTHS_FULL[locale] || MONTHS_FULL.pt;
    const weekdaysShort = ot('weekdaysShort', {}, locale);
    const hUnit = ot('common.hoursUnitShort', {}, locale);

    await loadPerfil();
    cicloDiaInicio = readCicloDiaInicio(perfil, userId);
    if (!periodInitialized) {
      const activeCycle = getCycleForDate(getLocalTodayDateStr(), cicloDiaInicio);
      if (!hasNavYear) selectedYear = activeCycle.ano;
      if (!hasNavMonth) selectedMonth = activeCycle.mes;
      periodInitialized = true;
    }
    if (isGestor) {
      await loadTrabalhadoresGestor();
    }
    await loadResumo();
    if (isGestor) {
      currentBounds = {
        ...getCycleBounds(selectedYear, selectedMonth, cicloDiaInicio),
        isSaved: false,
        isLegacy: false,
      };
    } else if (resumoRow) {
      currentBounds = resolveSavedPeriodBounds(resumoRow, selectedYear, selectedMonth);
    } else {
      currentBounds = {
        ...getCycleBounds(selectedYear, selectedMonth, cicloDiaInicio),
        isSaved: false,
        isLegacy: false,
      };
    }
    await Promise.all([loadRegistros(), loadDescontos()]);

    const horarioPadrao = getHorarioPadrao();

    const yearOptions = [];
    for (let y = selectedYear - 3; y <= selectedYear + 1; y++) {
      yearOptions.push(`<option value="${y}" ${y === selectedYear ? 'selected' : ''}>${y}</option>`);
    }
    const monthOptions = monthsFull.map((name, i) =>
      `<option value="${i + 1}" ${i + 1 === selectedMonth ? 'selected' : ''}>${name}</option>`
    );

    const periodHeading = locale === 'jp'
      ? `${selectedYear}年 ${monthsFull[selectedMonth - 1]}`
      : `${monthsFull[selectedMonth - 1]} ${selectedYear}`;
    const cycleRangeText = formatCycleRange(currentBounds.inicio, currentBounds.fim, locale);
    const cycleRangeHtml = ot('registroHoras.cycleRangeLabel', { range: cycleRangeText }, locale);
    const showLegacyBadge = !isGestor && resumoExists && currentBounds.isLegacy;

    app.innerHTML = `
      ${renderSidebar('registro-horas')}
      <div class="app-content-wrapper">
        <main class="main-content">
          <div class="page-container page-wide">
            <div class="page-header dashboard-page-header">
              <div>
                <h1>${ot('registroHoras.title', {}, locale)}</h1>
                <p>${ot('registroHoras.subtitle', {}, locale)}</p>
              </div>
              <div class="dashboard-header-actions">
                ${renderLangSwitcher({ extraClass: 'dashboard-lang-switcher-desktop' })}
              </div>
            </div>

            ${isGestor ? `
              <div class="card gestor-control-bar">
                <div class="gestor-control-left">
                  <span class="badge-role-gestor">${ot('registroHoras.gestorModeBadge', {}, locale)}</span>
                  <label for="gestor-worker-select" class="gestor-select-label">
                    ${ot('registroHoras.selectedWorker', {}, locale)}
                  </label>
                  <select id="gestor-worker-select" class="gestor-worker-select">
                    ${listaTrabalhadores.length === 0 ? `<option value="">${ot('registroHoras.noWorkers', {}, locale)}</option>` : ''}
                    ${listaTrabalhadores.map(w => `
                      <option value="${w.id}" ${w.id === selectedWorkerId ? 'selected' : ''}>
                        [${escapeHtml(w.codigo_trabalhador)}] ${escapeHtml(w.nome_alfabeto || w.nome_kanji)} (¥${(w.valor_hora || 0).toLocaleString(intlLocale)}/${hUnit})
                      </option>
                    `).join('')}
                  </select>
                </div>
                <div class="gestor-control-actions">
                  <a href="#/gestor-trabalhadores" class="btn btn-outline btn-sm">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                    <span>${ot('registroHoras.workerProfilesBtn', {}, locale)}</span>
                  </a>
                  <a href="#/gestor-dashboard" class="btn btn-outline btn-sm">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
                    <span>${ot('registroHoras.gestorOverviewBtn', {}, locale)}</span>
                  </a>
                </div>
              </div>
            ` : ''}

            <div class="period-selectors card">
              <div class="selectors-wrapper">
                <div class="selector-group">
                  <label for="sel-year">${ot('common.year', {}, locale)}</label>
                  <select id="sel-year">${yearOptions.join('')}</select>
                </div>
                <div class="selector-group">
                  <label for="sel-month">${ot('common.month', {}, locale)}</label>
                  <select id="sel-month">${monthOptions.join('')}</select>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap;">
                <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 0.2rem;">
                  <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                    <div class="period-label">${periodHeading}</div>
                    ${showLegacyBadge ? `<span class="fiscal-badge fiscal-badge-info" style="font-size: 0.72rem;">${escapeHtml(ot('registroHoras.legacyCalendarBadge', {}, locale))}</span>` : ''}
                  </div>
                  <div style="font-size: 0.78rem; color: var(--color-text-secondary); font-variant-numeric: tabular-nums;">${escapeHtml(cycleRangeHtml)}</div>
                </div>
                <button type="button" class="btn btn-outline" id="btn-export-pdf-mes" style="display: inline-flex; align-items: center; gap: 0.4rem; font-weight: 500; font-size: 0.85rem; padding: 0.45rem 0.85rem;" title="${ot('registroHoras.exportPdfTitle', {}, locale)}">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>
                  <span>${ot('registroHoras.exportPdfBtn', {}, locale)}</span>
                </button>
              </div>
            </div>

            <!-- Dica visual de rolagem para dispositivos móveis -->
            <div class="mobile-timesheet-hint">
              <span>⟷</span>
              <span>${ot('registroHoras.mobileScrollHint', {}, locale)}</span>
            </div>

            <div class="timesheet-wrapper card">
              <table class="timesheet-table">
                <thead>
                  <tr>
                    <th class="col-date" title="${ot('registroHoras.colDateTitle', {}, locale)}">${ot('registroHoras.colDate', {}, locale)}</th>
                    <th class="col-time" title="${ot('registroHoras.colInTitle', {}, locale)}">${ot('registroHoras.colIn', {}, locale)}</th>
                    <th class="col-time" title="${ot('registroHoras.colOutTitle', {}, locale)}">${ot('registroHoras.colOut', {}, locale)}</th>
                    <th class="col-time" title="${ot('registroHoras.colBreakTitle', {}, locale)}">${ot('registroHoras.colBreak', {}, locale)}</th>
                    <th class="col-total" title="${ot('registroHoras.colWorkedTitle', {}, locale)}">${ot('registroHoras.colWorked', {}, locale)}</th>
                    <th class="col-extra" title="${ot('registroHoras.colOvertimeTitle', {}, locale)}">${ot('registroHoras.colOvertime', {}, locale)}</th>
                    <th class="col-noturno" title="${ot('registroHoras.colNightTitle', {}, locale)}">${ot('registroHoras.colNight', {}, locale)}</th>
                    <th class="col-subtotal" title="${ot('registroHoras.colSubtotalTitle', {}, locale)}">${ot('registroHoras.colSubtotal', {}, locale)}</th>
                  </tr>
                </thead>
                <tbody id="timesheet-body">
                  ${buildTimesheetRows()}
                </tbody>
              </table>
            </div>

            <!-- Modal de Lançamento de Horas -->
            <div id="modal-horas" class="modal-overlay" style="display: none;">
              <div class="modal-content-card">
                <div class="modal-header-row" style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem;">
                  <div style="display: flex; align-items: center; gap: 0.5rem;">
                    <h2 id="modal-horas-title" class="modal-header-title">YYYY-MM-DD</h2>
                    <span class="modal-badge-law">${ot('registroHoras.lawBadge', {}, locale)}</span>
                  </div>
                  <button type="button" id="modal-btn-aplicar-padrao" class="btn btn-outline btn-sm" style="font-size: 0.75rem; padding: 0.2rem 0.55rem; display: inline-flex; align-items: center; gap: 0.3rem;" title="${ot('registroHoras.applyDefaultTitle', {}, locale)}">
                    <span>${ot('registroHoras.applyDefaultBtn', {}, locale)}</span>
                  </button>
                </div>
                <input type="hidden" id="modal-day" value="" />

                <div class="modal-form-grid-2">
                  <div class="modal-form-group">
                    <label for="modal-entrada" class="modal-form-label">${ot('registroHoras.entryTime', {}, locale)}</label>
                    <input type="time" id="modal-entrada" class="modal-input input-time" />
                  </div>
                  <div class="modal-form-group">
                    <label for="modal-saida" class="modal-form-label">${ot('registroHoras.exitTime', {}, locale)}</label>
                    <input type="time" id="modal-saida" class="modal-input input-time" />
                  </div>
                </div>

                <div class="modal-form-grid-2">
                  <div class="modal-form-group">
                    <label for="modal-intervalo" class="modal-form-label">${ot('registroHoras.breakMinutes', {}, locale)}</label>
                    <input type="number" id="modal-intervalo" class="modal-input" placeholder="60" min="0" step="1" />
                  </div>
                  <div class="modal-form-group">
                    <label for="modal-total-preview" class="modal-form-label">${ot('registroHoras.netWorkedTime', {}, locale)}</label>
                    <input type="text" id="modal-total-preview" readonly class="modal-input modal-input-readonly" value="0${hUnit}" />
                  </div>
                </div>

                <!-- Adicionais: Horas Extras (>8h) e Adicional Noturno (22h-5h) com +25% -->
                <div class="modal-adicionais-panel">
                  <div class="modal-adicionais-header">
                    <span>${ot('registroHoras.overtimePanelTitle', {}, locale)}</span>
                    <span class="hint">${ot('registroHoras.autoCalcHint', {}, locale)}</span>
                  </div>
                  <div class="modal-form-grid-2">
                    <div class="modal-form-group">
                      <label for="modal-extra" class="modal-label-extra">${ot('registroHoras.overtimeLabel', {}, locale)}</label>
                      <div class="modal-input-unit-wrap">
                        <input type="number" id="modal-extra" class="modal-input" step="0.01" min="0" value="0" />
                        <span class="modal-unit-tag">${hUnit}</span>
                      </div>
                    </div>
                    <div class="modal-form-group">
                      <label for="modal-adicional-noturno" class="modal-label-noturno">${ot('registroHoras.nightShiftLabel', {}, locale)}</label>
                      <div class="modal-input-unit-wrap">
                        <input type="number" id="modal-adicional-noturno" class="modal-input" step="0.01" min="0" value="0" />
                        <span class="modal-unit-tag">${hUnit}</span>
                      </div>
                    </div>
                  </div>
                  <input type="hidden" id="modal-adicional-fim-semana" value="0" />
                </div>

                <div class="modal-form-grid-2">
                  <div class="modal-form-group">
                    <label for="modal-tipo-calculo" class="modal-form-label">${ot('registroHoras.calcTypeLabel', {}, locale)}</label>
                    <select id="modal-tipo-calculo" class="modal-input">
                      <option value="por_hora">${ot('registroHoras.calcHourly', {}, locale)}</option>
                      <option value="fixo">${ot('registroHoras.calcDailyFixed', {}, locale)}</option>
                    </select>
                  </div>
                  <div class="modal-form-group">
                    <label for="modal-valor-diario" class="modal-form-label">${ot('registroHoras.valueYenLabel', {}, locale)}</label>
                    <input type="number" id="modal-valor-diario" class="modal-input" step="1" />
                  </div>
                </div>

                <div class="modal-form-group" style="margin-bottom: 0.85rem;">
                  <label for="modal-obs" class="modal-form-label">${ot('registroHoras.notesLabel', {}, locale)}</label>
                  <input type="text" id="modal-obs" class="modal-input" placeholder="${ot('registroHoras.notesPlaceholder', {}, locale)}" />
                </div>

                <!-- Preview de Subtotal diário com breakdown claro -->
                <div id="modal-breakdown" class="modal-breakdown-panel">
                  <div class="modal-breakdown-row">
                    <span>${ot('registroHoras.breakdownBase', {}, locale)}</span>
                    <span id="modal-prev-base">¥0</span>
                  </div>
                  <div class="modal-breakdown-row row-extra">
                    <span>${ot('registroHoras.breakdownExtra', {}, locale)}</span>
                    <span id="modal-prev-extra">+¥0</span>
                  </div>
                  <div class="modal-breakdown-row row-noturno">
                    <span>${ot('registroHoras.breakdownNight', {}, locale)}</span>
                    <span id="modal-prev-noturno">+¥0</span>
                  </div>
                  <div class="modal-breakdown-total">
                    <span>${ot('registroHoras.breakdownTotal', {}, locale)}</span>
                    <span id="modal-prev-subtotal" class="subtotal-accent">¥0</span>
                  </div>
                </div>

                <div class="modal-actions-row">
                  <button type="button" id="modal-btn-excluir" class="btn btn-outline btn-sm" style="color: var(--color-error); border-color: var(--color-error-border); display: none;">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
                    <span>${ot('common.delete', {}, locale)}</span>
                  </button>
                  <div class="modal-actions-right">
                    <button type="button" id="modal-btn-cancelar" class="btn btn-outline">${ot('common.cancel', {}, locale)}</button>
                    <button type="button" id="modal-btn-salvar" class="btn btn-primary">${ot('common.save', {}, locale)}</button>
                  </div>
                </div>
              </div>
            </div>

            <div class="calc-footer card">
              <div class="calc-grid">
                <div class="calc-item">
                  <span class="calc-label">${ot('registroHoras.totalHours', {}, locale)}</span>
                  <span class="calc-value" id="calc-total-horas">${formatHours(calcTotalsFromRecords().totalHoras, locale)} (${decimalToHHMM(calcTotalsFromRecords().totalHoras)})</span>
                </div>
                <div class="calc-item">
                  <span class="calc-label calc-label-extra">${ot('registroHoras.overtimeTotal', {}, locale)}</span>
                  <span class="calc-value calc-label-extra" id="calc-horas-extras" style="font-size: var(--font-size-base);">0${hUnit}</span>
                </div>
                <div class="calc-item">
                  <span class="calc-label calc-label-noturno">${ot('registroHoras.nightTotal', {}, locale)}</span>
                  <span class="calc-value calc-label-noturno" id="calc-horas-noturnas" style="font-size: var(--font-size-base);">0${hUnit}</span>
                </div>
                <div class="calc-item">
                  <span class="calc-label">${ot('registroHoras.hourlyRate', {}, locale)}</span>
                  <div class="calc-input-wrap">
                    <span class="currency-prefix">¥</span>
                    <input type="number" id="calc-valor-hora" value="${valorHora}" step="0.01" class="calc-input" />
                  </div>
                </div>
                <div class="calc-item">
                  <span class="calc-label" title="${ot('registroHoras.defaultScheduleTitle', {}, locale)}">${ot('registroHoras.defaultSchedule', {}, locale)}</span>
                  <div class="calc-input-wrap" style="display: flex; align-items: center; gap: 4px;">
                    <input type="time" id="cfg-padrao-entrada" value="${horarioPadrao.entrada}" class="calc-input" style="width: 86px; padding: 0.35rem 0.25rem; font-size: var(--font-size-sm); text-align: center;" title="${ot('registroHoras.defaultEntryTitle', {}, locale)}" />
                    <span style="color: var(--color-text-secondary); font-size: 0.8rem; font-weight: 600;">〜</span>
                    <input type="time" id="cfg-padrao-saida" value="${horarioPadrao.saida}" class="calc-input" style="width: 86px; padding: 0.35rem 0.25rem; font-size: var(--font-size-sm); text-align: center;" title="${ot('registroHoras.defaultExitTitle', {}, locale)}" />
                  </div>
                </div>
                <div class="calc-item">
                  <span class="calc-label" title="${ot('registroHoras.defaultBreakTitle', {}, locale)}">${ot('registroHoras.defaultBreak', {}, locale)}</span>
                  <div class="calc-input-wrap" style="display: flex; align-items: center; gap: 4px;">
                    <input type="number" id="cfg-padrao-intervalo" value="${horarioPadrao.intervalo}" min="0" step="1" class="calc-input" style="width: 70px; padding: 0.35rem 0.4rem; font-size: var(--font-size-sm); text-align: center;" placeholder="60" title="${ot('registroHoras.defaultBreakTitle', {}, locale)}" />
                    <span style="font-size: var(--font-size-xs); color: var(--color-text-secondary); font-weight: 500;">${ot('common.minUnit', {}, locale)}</span>
                    <span id="badge-padrao-salvo" style="display: none; font-size: 0.85rem; color: var(--color-success); margin-left: 2px;" title="${ot('common.saved', {}, locale)}">✓</span>
                  </div>
                </div>
                <div class="calc-item calc-item-accent">
                  <span class="calc-label">${ot('registroHoras.grossSubtotal', {}, locale)}</span>
                  <span class="calc-value calc-bold" id="calc-subtotal">¥${Math.round(calcTotalsFromRecords().subtotalBruto).toLocaleString(intlLocale)}</span>
                </div>
              </div>
            </div>

            <div class="descontos-section card">
              <div class="descontos-header">
                <h2>${ot('registroHoras.monthlyDiscounts', {}, locale)}</h2>
                <button id="btn-add-desconto" class="btn btn-outline btn-sm">${ot('registroHoras.addDiscount', {}, locale)}</button>
              </div>
              <div id="descontos-list"></div>
              <div class="descontos-footer">
                <div class="calc-item">
                  <span class="calc-label">${ot('registroHoras.totalDiscounts', {}, locale)}</span>
                  <span class="calc-value" id="calc-total-descontos">¥0</span>
                </div>
                <div class="calc-item">
                  <span class="calc-label">${ot('registroHoras.netMonthlyTotal', {}, locale)}</span>
                  <span class="calc-highlight calc-positive" id="calc-total-liquido">¥0</span>
                </div>
              </div>
            </div>
          </div>
        </main>
      </div>
    `;

    // Bind events
    bindSidebarEvents(() => renderPage());

    document.getElementById('gestor-worker-select')?.addEventListener('change', async (e) => {
      selectedWorkerId = e.target.value;
      sessionStorage.setItem('keiro_gestor_selected_worker', selectedWorkerId);
      selectedWorker = listaTrabalhadores.find(w => w.id === selectedWorkerId) || null;
      await renderPage();
    });

    document.getElementById('sel-year').addEventListener('change', (e) => {
      selectedYear = parseInt(e.target.value);
      renderPage();
    });

    document.getElementById('sel-month').addEventListener('change', (e) => {
      selectedMonth = parseInt(e.target.value);
      renderPage();
    });

    function saveHorarioPadraoFromInputs() {
      const ent = document.getElementById('cfg-padrao-entrada')?.value || '08:00';
      const sai = document.getElementById('cfg-padrao-saida')?.value || '17:00';
      const intRaw = parseInt(document.getElementById('cfg-padrao-intervalo')?.value, 10);
      const intMin = isNaN(intRaw) ? 60 : Math.max(0, intRaw);

      setHorarioPadrao({ entrada: ent, saida: sai, intervalo: intMin });

      const badge = document.getElementById('badge-padrao-salvo');
      if (badge) {
        badge.style.display = 'inline';
        setTimeout(() => {
          if (badge) badge.style.display = 'none';
        }, 1500);
      }
    }

    document.getElementById('cfg-padrao-entrada')?.addEventListener('input', saveHorarioPadraoFromInputs);
    document.getElementById('cfg-padrao-saida')?.addEventListener('input', saveHorarioPadraoFromInputs);
    document.getElementById('cfg-padrao-intervalo')?.addEventListener('input', saveHorarioPadraoFromInputs);

    document.getElementById('btn-export-pdf-mes')?.addEventListener('click', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('btn-export-pdf-mes');
      if (btn) btn.disabled = true;

      let printWin = null;
      try {
        printWin = window.open('about:blank', '_blank');
        if (printWin) {
          const isDark = document.documentElement.getAttribute('data-theme') === 'dark' || document.documentElement.classList.contains('dark');
          const bg = isDark ? 'linear-gradient(135deg,#061428 0%,#0D2140 50%,#081222 100%)' : 'linear-gradient(135deg,#CFE6FA 0%,#EBF5FF 50%,#BFDDF5 100%)';
          const cardBg = isDark ? 'rgba(22,28,40,0.68)' : 'rgba(255,255,255,0.72)';
          const cardBorder = isDark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.85)';
          const fg = isDark ? '#F8FAFC' : '#0F172A';
          const muted = isDark ? '#CBD5E1' : '#475569';
          printWin.document.write(`<!DOCTYPE html><html><head><title>${escapeHtml(ot('registroHoras.pdfPopupTitle', {}, locale))}</title></head><body style="display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:${bg};color:${fg};font-family:'DM Sans','Noto Sans JP',system-ui,sans-serif;"><div style="text-align:center;padding:28px 36px;border-radius:22px;background:${cardBg};border:1px solid ${cardBorder};backdrop-filter:blur(22px) saturate(190%);-webkit-backdrop-filter:blur(22px) saturate(190%);box-shadow:0 24px 60px -16px rgba(10,28,60,0.22);"><div style="font-size:26px;margin-bottom:12px;">⏳</div><div style="font-size:16px;font-weight:600;margin-bottom:6px;">${escapeHtml(ot('registroHoras.pdfGenerating', {}, locale))}</div><div style="font-size:14px;color:${muted};">${escapeHtml(ot('registroHoras.pdfWait', {}, locale))}</div></div></body></html>`);
          printWin.document.close();
        }
      } catch (errOpen) { }

      try {
        const exportPerfil = (isGestor && selectedWorker) ? {
          ...perfil,
          nome: selectedWorker.nome_alfabeto || selectedWorker.nome_kanji,
          nome_kanji: selectedWorker.nome_kanji,
          nome_kana: selectedWorker.nome_kana,
          numero_invoice: selectedWorker.numero_invoice,
          codigo_trabalhador: selectedWorker.codigo_trabalhador,
          valor_hora_padrao: selectedWorker.valor_hora || valorHora
        } : perfil;

        await exportarMesPDF({
          ano: selectedYear,
          mes: selectedMonth,
          userId,
          perfil: exportPerfil,
          registros,
          descontos,
          valorHora,
          targetWindow: printWin,
          periodoInicio: currentBounds.inicio,
          periodoFim: currentBounds.fim,
          cicloDiaInicio
        });
      } catch (err) {
        if (printWin && !printWin.closed) printWin.close();
        console.error('Erro ao exportar PDF:', err);
        alert(ot('registroHoras.pdfError', {}, locale) + (err.message || err));
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    const modal = document.getElementById('modal-horas');
    const mTitle = document.getElementById('modal-horas-title');
    const mDay = document.getElementById('modal-day');
    const mEnt = document.getElementById('modal-entrada');
    const mSai = document.getElementById('modal-saida');
    const mInt = document.getElementById('modal-intervalo');
    const mTotalPreview = document.getElementById('modal-total-preview');
    const mExtra = document.getElementById('modal-extra');
    const mAdicionalNoturno = document.getElementById('modal-adicional-noturno');
    const mAdicionalFimSemana = document.getElementById('modal-adicional-fim-semana');
    const mObs = document.getElementById('modal-obs');
    const mTipoCalculo = document.getElementById('modal-tipo-calculo');
    const mValorDiario = document.getElementById('modal-valor-diario');

    const mPrevBase = document.getElementById('modal-prev-base');
    const mPrevExtra = document.getElementById('modal-prev-extra');
    const mPrevNoturno = document.getElementById('modal-prev-noturno');
    const mPrevSubtotal = document.getElementById('modal-prev-subtotal');

    function updateModalCalculations(autoUpdateHours = true) {
      const e = mEnt.value;
      const s = mSai.value;
      const intMin = parseInt(mInt.value) || 0;
      const intStr = intMin > 0 ? `0${Math.floor(intMin / 60)}:` + String(intMin % 60).padStart(2, '0') : '';
      const total = (e && s) ? calcTotal(e, s, intStr) : 0;

      if (mTotalPreview) {
        mTotalPreview.value = total > 0 ? formatHours(total, locale) : `0${hUnit}`;
      }

      if (autoUpdateHours) {
        if (e && s) {
          const autoExtra = calcHorasExtras(total);
          const autoNoturno = calcHorasNoturnas(e, s, intMin);
          mExtra.value = autoExtra > 0 ? formatHoursVal(autoExtra) : '0';
          mAdicionalNoturno.value = autoNoturno > 0 ? formatHoursVal(autoNoturno) : '0';
        } else {
          mExtra.value = '0';
          mAdicionalNoturno.value = '0';
        }
      }

      const tipoCalculo = mTipoCalculo.value;
      const valInput = parseFloat(mValorDiario.value) || 0;
      const hExtras = parseFloat(mExtra.value) || 0;
      const hNoturnas = parseFloat(mAdicionalNoturno.value) || 0;

      let taxaHoraria = valorHora;
      let baseValor = 0;

      if (tipoCalculo === 'fixo') {
        baseValor = valInput;
        taxaHoraria = valorHora > 0 ? valorHora : (baseValor > 0 ? Math.round((baseValor / 8) * 100) / 100 : 0);
      } else {
        taxaHoraria = valInput > 0 ? valInput : valorHora;
        baseValor = Math.round(total * taxaHoraria * 100) / 100;
      }

      const valorExtra = Math.round(hExtras * taxaHoraria * 0.25 * 100) / 100;
      const valorNoturno = Math.round(hNoturnas * taxaHoraria * 0.25 * 100) / 100;
      const totalEstimado = Math.round((baseValor + valorExtra + valorNoturno) * 100) / 100;

      if (mPrevBase) mPrevBase.textContent = `¥${Math.round(baseValor).toLocaleString(intlLocale)}`;
      if (mPrevExtra) mPrevExtra.textContent = `+¥${Math.round(valorExtra).toLocaleString(intlLocale)} (${formatHours(hExtras, locale)} × 25%)`;
      if (mPrevNoturno) mPrevNoturno.textContent = `+¥${Math.round(valorNoturno).toLocaleString(intlLocale)} (${formatHours(hNoturnas, locale)} × 25%)`;
      if (mPrevSubtotal) mPrevSubtotal.textContent = `¥${Math.round(totalEstimado).toLocaleString(intlLocale)}`;
    }

    mEnt.addEventListener('input', () => updateModalCalculations(true));
    mSai.addEventListener('input', () => updateModalCalculations(true));
    mInt.addEventListener('input', () => updateModalCalculations(true));
    mTipoCalculo.addEventListener('change', () => updateModalCalculations(false));
    mValorDiario.addEventListener('input', () => updateModalCalculations(false));
    mExtra.addEventListener('input', () => updateModalCalculations(false));
    mAdicionalNoturno.addEventListener('input', () => updateModalCalculations(false));

    function openModalForDay(dateStr) {
      if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
      const record = registros[dateStr];
      mTitle.textContent = ot('registroHoras.modalTitle', { date: dateStr }, locale);
      mDay.value = dateStr;

      const btnExcluir = document.getElementById('modal-btn-excluir');
      if (record) {
        if (btnExcluir) btnExcluir.style.display = 'inline-flex';
        mEnt.value = record.hora_entrada?.slice(0, 5) || '';
        mSai.value = record.hora_saida?.slice(0, 5) || '';

        let intMin = 0;
        if (record.intervalo) {
          const [h, m] = record.intervalo.split(':');
          intMin = parseInt(h) * 60 + parseInt(m);
        }
        mInt.value = intMin || '';
        mObs.value = record.observacao || '';
        mTipoCalculo.value = record.tipo_calculo || 'por_hora';
        mValorDiario.value = record.valor_diario ?? (record.tipo_calculo === 'fixo' ? '' : valorHora);

        const hasSavedExtras = record.horas_extras !== null && record.horas_extras !== undefined;
        const hasSavedNoturno = record.adicional_noturno !== null && record.adicional_noturno !== undefined;

        if (hasSavedExtras) {
          mExtra.value = record.horas_extras;
        }
        if (hasSavedNoturno) {
          mAdicionalNoturno.value = record.adicional_noturno;
        }

        if (mAdicionalFimSemana) {
          mAdicionalFimSemana.value = record.adicional_fim_de_semana || 0;
        }

        if (!hasSavedExtras && !hasSavedNoturno) {
          updateModalCalculations(true);
        } else {
          updateModalCalculations(false);
        }
      } else {
        const padrao = getHorarioPadrao();
        mEnt.value = padrao.entrada;
        mSai.value = padrao.saida;
        mInt.value = String(padrao.intervalo);
        mObs.value = '';
        mTipoCalculo.value = 'por_hora';
        mValorDiario.value = valorHora;
        if (mAdicionalFimSemana) mAdicionalFimSemana.value = 0;
        if (btnExcluir) btnExcluir.style.display = 'none';
        updateModalCalculations(true);
      }

      modal.style.display = 'flex';
    }

    document.getElementById('modal-btn-aplicar-padrao')?.addEventListener('click', () => {
      const padrao = getHorarioPadrao();
      mEnt.value = padrao.entrada;
      mSai.value = padrao.saida;
      mInt.value = String(padrao.intervalo);
      updateModalCalculations(true);
    });

    document.getElementById('modal-btn-cancelar').addEventListener('click', () => {
      modal.style.display = 'none';
      mDay.value = '';
    });

    document.getElementById('modal-btn-excluir')?.addEventListener('click', async () => {
      const dateStr = mDay.value;
      if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
      const diaNome = weekdaysShort[getWeekdayUTC(dateStr)];
      const spansTwoMonths = currentBounds.inicio.slice(0, 7) !== currentBounds.fim.slice(0, 7);
      const dayLabel = formatRowDateDisplay(dateStr, spansTwoMonths, locale);
      if (confirm(ot('registroHoras.confirmDeleteDay', { day: dayLabel, weekday: diaNome }, locale))) {
        const btnExcluir = document.getElementById('modal-btn-excluir');
        if (btnExcluir) btnExcluir.disabled = true;
        try {
          const row = registros[dateStr];
          if (row?.id) {
            if (!String(row.id).startsWith('mock-')) {
              await supabase.from('registro_diario').delete().eq('id', row.id);
            }
          }
          delete registros[dateStr];
          modal.style.display = 'none';
          mDay.value = '';
          document.getElementById('timesheet-body').innerHTML = buildTimesheetRows();
          updateCalculations();
        } finally {
          if (btnExcluir) btnExcluir.disabled = false;
        }
      }
    });

    document.getElementById('modal-btn-salvar').addEventListener('click', async () => {
      const dateStr = mDay.value;
      if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;

      const btn = document.getElementById('modal-btn-salvar');
      btn.disabled = true;
      btn.textContent = '...';

      try {
        const entrada = mEnt.value;
        const saida = mSai.value;
        const intMin = parseInt(mInt.value) || 0;
        const obs = mObs.value;
        const tipoCalculo = mTipoCalculo.value;
        const valorDiario = parseFloat(mValorDiario.value) || 0;

        const intStr = intMin > 0 ? `0${Math.floor(intMin / 60)}:` + String(intMin % 60).padStart(2, '0') : null;
        const row = registros[dateStr];

        if (!entrada && !saida && !obs) {
          if (row?.id) {
            await supabase.from('registro_diario').delete().eq('id', row.id);
            delete registros[dateStr];
          }
        } else {
          const payload = {
            usuario_id: userId,
            data: dateStr,
            hora_entrada: entrada || null,
            hora_saida: saida || null,
            intervalo: intStr,
            observacao: obs || null,
            tipo_calculo: tipoCalculo,
            valor_diario: valorDiario,
            horas_extras: parseFloat(mExtra.value) || 0,
            adicional_noturno: parseFloat(mAdicionalNoturno.value) || 0,
            adicional_fim_de_semana: parseFloat(mAdicionalFimSemana?.value) || 0,
          };
          if (isGestor && selectedWorkerId) {
            payload.trabalhador_id = selectedWorkerId;
          }

          if (row?.id) {
            const { error: updateErr } = await supabase.from('registro_diario').update(payload).eq('id', row.id);
            if (updateErr) {
              const basicPayload = {
                usuario_id: userId,
                data: dateStr,
                hora_entrada: entrada || null,
                hora_saida: saida || null,
                intervalo: intStr,
                observacao: obs || null,
                tipo_calculo: tipoCalculo,
                valor_diario: valorDiario,
              };
              if (isGestor && selectedWorkerId) {
                basicPayload.trabalhador_id = selectedWorkerId;
              }
              const { error: basicErr } = await supabase.from('registro_diario').update(basicPayload).eq('id', row.id);
              if (basicErr) {
                alert(ot('registroHoras.errUpdateDb', { msg: basicErr.message || updateErr.message }, locale));
                return;
              }
            }
            registros[dateStr] = { ...row, ...payload };
          } else {
            let { data: newRow, error: insertErr } = await supabase.from('registro_diario').insert(payload).select().single();
            if (insertErr) {
              const basicPayload = {
                usuario_id: userId,
                data: dateStr,
                hora_entrada: entrada || null,
                hora_saida: saida || null,
                intervalo: intStr,
                observacao: obs || null,
                tipo_calculo: tipoCalculo,
                valor_diario: valorDiario,
              };
              if (isGestor && selectedWorkerId) {
                basicPayload.trabalhador_id = selectedWorkerId;
              }
              const resBasic = await supabase.from('registro_diario').insert(basicPayload).select().single();
              if (resBasic.error) {
                alert(ot('registroHoras.errSaveDb', { msg: resBasic.error.message || insertErr.message }, locale));
                return;
              }
              newRow = resBasic.data;
            }
            if (newRow) {
              registros[dateStr] = { ...newRow, ...payload };
            } else {
              alert(ot('registroHoras.errUnexpectedSave', {}, locale));
              return;
            }
          }
        }

        modal.style.display = 'none';
        mDay.value = '';
        document.getElementById('timesheet-body').innerHTML = buildTimesheetRows();
        updateCalculations();
      } finally {
        btn.disabled = false;
        btn.textContent = ot('common.save', {}, locale);
      }
    });

    document.getElementById('timesheet-body').addEventListener('click', (e) => {
      const row = e.target.closest('tr.timesheet-row');
      if (row) {
        const dateStr = row.dataset.date || (row.getAttribute('id') || '').replace(/^row-/, '');
        if (dateStr) {
          openModalForDay(dateStr);
        }
      }
    });

    document.getElementById('calc-valor-hora').addEventListener('input', (e) => {
      valorHora = parseFloat(e.target.value) || 0;
      document.getElementById('timesheet-body').innerHTML = buildTimesheetRows();
      updateCalculations();
    });

    document.getElementById('btn-add-desconto').addEventListener('click', addDesconto);

    renderDescontos();
    updateCalculations();
  }

  await renderPage();
}
