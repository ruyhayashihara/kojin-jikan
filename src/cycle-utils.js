export const TAX_PROFILE_STORAGE_PREFIX = 'keiro_tax_profile_';

const MS_PER_DAY = 86_400_000;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatYMD(ano, mes, dia) {
  return `${String(ano).padStart(4, '0')}-${pad2(mes)}-${pad2(dia)}`;
}

function parseYMD(dateStr) {
  if (typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim().slice(0, 10);
  const match = YMD_RE.exec(trimmed);
  if (!match) return null;
  const ano = Number(match[1]);
  const mes = Number(match[2]);
  const dia = Number(match[3]);
  if (mes < 1 || mes > 12 || dia < 1 || dia > getDaysInMonthUTC(ano, mes)) {
    return null;
  }
  return { ano, mes, dia, ymd: trimmed };
}

function shiftMonth(ano, mes, delta) {
  const zeroBased = (ano * 12) + (mes - 1) + delta;
  const nextAno = Math.floor(zeroBased / 12);
  const nextMes = (zeroBased % 12 + 12) % 12 + 1;
  return { ano: nextAno, mes: nextMes };
}

function addDaysUTC(dateStr, days) {
  const parsed = parseYMD(dateStr);
  if (!parsed) {
    throw new Error(`Invalid date string: ${dateStr}`);
  }
  const dt = new Date(Date.UTC(parsed.ano, parsed.mes - 1, parsed.dia) + (days * MS_PER_DAY));
  return formatYMD(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function parseValidCicloDay(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 31) return null;
  return n;
}

/**
 * Normalize a cycle start day into an integer in 1..31.
 * Defaults to 1 for null, undefined, empty string, boolean, or NaN.
 */
export function normalizeCicloDiaInicio(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return 1;
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  const intVal = Math.trunc(n);
  if (intVal < 1) return 1;
  if (intVal > 31) return 31;
  return intVal;
}

/**
 * Resolve ciclo_dia_inicio from DB profile first, then localStorage fallback
 * under keiro_tax_profile_${userId}, defaulting to 1.
 */
export function readCicloDiaInicio(dbPerfil, userId) {
  const fromDb = parseValidCicloDay(dbPerfil?.ciclo_dia_inicio);
  if (fromDb !== null) return fromDb;

  if (userId && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(`${TAX_PROFILE_STORAGE_PREFIX}${userId}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        const fromLocal = parseValidCicloDay(parsed?.ciclo_dia_inicio);
        if (fromLocal !== null) return fromLocal;
      }
    } catch {
      // Ignore storage / JSON parse errors
    }
  }

  return 1;
}

/**
 * Return local calendar date formatted as YYYY-MM-DD (never toISOString()).
 */
export function getLocalTodayDateStr(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return formatYMD(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/**
 * Return number of days in a given month (mes is 1..12) using UTC math.
 */
export function getDaysInMonthUTC(ano, mes) {
  return new Date(Date.UTC(Number(ano), Number(mes), 0)).getUTCDate();
}

/**
 * Compute inclusive cycle bounds for reference month (ano, mes) under closing-month rule (締め月).
 * - cicloDiaInicio === 1 -> calendar month (1..lastDay of ano/mes).
 * - cicloDiaInicio > 1   -> starts on clamped day in previous month, ends on clamped day - 1 in (ano, mes).
 *   Example (21): (2027, 1) => 2026-12-21 .. 2027-01-20.
 * Guarantees continuity invariant: addDaysUTC(bounds(m).fim, 1) === bounds(m+1).inicio.
 */
export function getCycleBounds(ano, mes, cicloDiaInicio) {
  const y = Number(ano);
  const m = Number(mes);
  const norm = normalizeCicloDiaInicio(cicloDiaInicio);

  if (norm === 1) {
    const lastDay = getDaysInMonthUTC(y, m);
    return {
      ano: y,
      mes: m,
      inicio: formatYMD(y, m, 1),
      fim: formatYMD(y, m, lastDay),
      cicloDiaInicio: 1,
      clampedStart: false,
      clampedEnd: false,
    };
  }

  const prev = shiftMonth(y, m, -1);
  const daysInStartMonth = getDaysInMonthUTC(prev.ano, prev.mes);
  const startDay = Math.min(norm, daysInStartMonth);
  const inicio = formatYMD(prev.ano, prev.mes, startDay);

  const daysInEndMonth = getDaysInMonthUTC(y, m);
  const nextStartDay = Math.min(norm, daysInEndMonth);
  const nextInicio = formatYMD(y, m, nextStartDay);
  const fim = addDaysUTC(nextInicio, -1);

  return {
    ano: y,
    mes: m,
    inicio,
    fim,
    cicloDiaInicio: norm,
    clampedStart: norm > daysInStartMonth,
    clampedEnd: norm > daysInEndMonth,
  };
}

/**
 * Find the cycle (reference year/month = closing month / 締め月) containing dateStr.
 * Example (21): '2026-12-21' => { ano: 2027, mes: 1, inicio: '2026-12-21', fim: '2027-01-20' }.
 */
export function getCycleForDate(dateStr, cicloDiaInicio) {
  const parsed = parseYMD(String(dateStr || '').slice(0, 10)) || parseYMD(getLocalTodayDateStr());
  const norm = normalizeCicloDiaInicio(cicloDiaInicio);

  if (norm === 1) {
    const cal = getCycleBounds(parsed.ano, parsed.mes, 1);
    return { ano: cal.ano, mes: cal.mes, inicio: cal.inicio, fim: cal.fim };
  }

  const monthStartDay = Math.min(norm, getDaysInMonthUTC(parsed.ano, parsed.mes));
  const monthStart = formatYMD(parsed.ano, parsed.mes, monthStartDay);

  if (parsed.ymd >= monthStart) {
    const next = shiftMonth(parsed.ano, parsed.mes, 1);
    const nextBounds = getCycleBounds(next.ano, next.mes, norm);
    return { ano: nextBounds.ano, mes: nextBounds.mes, inicio: nextBounds.inicio, fim: nextBounds.fim };
  }

  const currentBounds = getCycleBounds(parsed.ano, parsed.mes, norm);
  return { ano: currentBounds.ano, mes: currentBounds.mes, inicio: currentBounds.inicio, fim: currentBounds.fim };
}

/**
 * Return inclusive list of YYYY-MM-DD strings from inicio through fim (UTC).
 */
export function listCycleDates(inicio, fim) {
  const start = parseYMD(String(inicio || '').slice(0, 10));
  const end = parseYMD(String(fim || '').slice(0, 10));
  if (!start || !end || end.ymd < start.ymd) return [];

  const dates = [];
  let cursorMs = Date.UTC(start.ano, start.mes - 1, start.dia);
  const endMs = Date.UTC(end.ano, end.mes - 1, end.dia);

  while (cursorMs <= endMs) {
    const dt = new Date(cursorMs);
    dates.push(formatYMD(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()));
    cursorMs += MS_PER_DAY;
  }

  return dates;
}

/**
 * Format an inclusive cycle date range according to UI locale.
 * pt/es: DD/MM/YYYY – DD/MM/YYYY
 * jp:    YYYY/MM/DD ～ YYYY/MM/DD
 * en:    YYYY-MM-DD – YYYY-MM-DD
 */
export function formatCycleRange(inicio, fim, locale = 'pt') {
  const start = parseYMD(String(inicio || '').slice(0, 10));
  const end = parseYMD(String(fim || '').slice(0, 10));
  if (!start || !end) return '';

  if (locale === 'jp') {
    return `${start.ano}/${pad2(start.mes)}/${pad2(start.dia)} ～ ${end.ano}/${pad2(end.mes)}/${pad2(end.dia)}`;
  }
  if (locale === 'en') {
    return `${start.ymd} – ${end.ymd}`;
  }
  return `${pad2(start.dia)}/${pad2(start.mes)}/${start.ano} – ${pad2(end.dia)}/${pad2(end.mes)}/${end.ano}`;
}

/**
 * Resolve saved period snapshot bounds from resumo_mensal / desconto_mensal row.
 * Falls back to legacy calendar month (1..lastDay) when NULL.
 */
export function resolveSavedPeriodBounds(row, fallbackAno, fallbackMes) {
  if (row?.periodo_inicio && row?.periodo_fim) {
    return {
      inicio: String(row.periodo_inicio).slice(0, 10),
      fim: String(row.periodo_fim).slice(0, 10),
      isSaved: true,
      isLegacy: false,
    };
  }

  const y = Number(fallbackAno);
  const m = Number(fallbackMes);
  const lastDay = getDaysInMonthUTC(y, m);
  return {
    inicio: formatYMD(y, m, 1),
    fim: formatYMD(y, m, lastDay),
    isSaved: false,
    isLegacy: true,
  };
}

/**
 * Return derived end day hint for settings UI preview.
 * startDay === 1 -> calendar month (endDay: null)
 * startDay > 1   -> endDay = startDay - 1
 */
export function getDerivedEndDayHint(cicloDiaInicio) {
  const startDay = normalizeCicloDiaInicio(cicloDiaInicio);
  if (startDay === 1) {
    return { startDay: 1, endDay: null, isCalendarMonth: true };
  }
  return { startDay, endDay: startDay - 1, isCalendarMonth: false };
}
