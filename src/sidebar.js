import { supabase } from './supabaseClient.js';
import { navigate, handleRoute } from './router.js';
import { exportarMesPDF } from './pdf-export.js';
import { openModalAtivacao } from './modal-ativacao.js';
import { isUsuarioAdmin } from './licencas-service.js';
import { clearAllLocalUserData } from './mock-data.js';
import { bindDialogAccessibility } from './auth-utils.js';
import { getLocale, LOCALE_META, MONTHS_FULL, formatCurrency, renderLangSwitcher, bindLangSwitcher, t } from './i18n.js';
import { lt } from './locales/ledger-i18n.js';
import { getLayoutVersion } from './layout-theme.js';
import {
  readCicloDiaInicio,
  getCycleBounds,
  getCycleForDate,
  getLocalTodayDateStr,
  formatCycleRange,
  resolveSavedPeriodBounds
} from './cycle-utils.js';

let activeLocaleChangeHandler = null;
let activeLayoutChangeHandler = null;
let activeBeforeInstallHandler = null;
let activeAppInstalledHandler = null;
let deferredPwaPrompt = null;

// Icon style depends on the selected layout version:
//   v1 -> bare stroke SVG (flat, CSS handles 1.8 stroke)
//   v2 -> gradient squircle tile (current default)
//   v3 -> tinted translucent tile, glyph in currentColor
//   v4 -> bare SVG, except the active item (filled glyph) and the
//         hamburger/theme buttons, which keep their tile
//   v5 -> bare stroke SVG (flat, CSS handles 2.6 stroke)
function wrapTile(icon, tile, options = {}) {
  const version = getLayoutVersion();
  if (version === 'v1' || version === 'v5') return icon;
  if (version === 'v4' && !options.keepTile) return options.filled || icon;
  if (!tile) return icon;
  const tint = version === 'v3' ? ' icon-tile-tint' : '';
  return `<span class="icon-tile${tint}" style="--tile-from:${tile[0]};--tile-to:${tile[1]}">${icon}</span>`;
}

function getGestorNavItems() {
  return [
    {
      id: 'gestor-dashboard', label: t('sidebar.nav.gestorDashboard'), href: '#/gestor-dashboard',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/></svg>',
      tile: ['#0A84FF', '#0040DD']
    },
    {
      id: 'gestor-trabalhadores', label: t('sidebar.nav.gestorTrabalhadores'), href: '#/gestor-trabalhadores',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16.5 21v-1.8a3.9 3.9 0 0 0-3.9-3.9H6.4a3.9 3.9 0 0 0-3.9 3.9V21"/><circle cx="9.5" cy="7.5" r="3.8"/><path d="M21.5 21v-1.8a3.9 3.9 0 0 0-2.9-3.77"/><path d="M15.2 3.9a3.9 3.9 0 0 1 0 7.2"/></svg>',
      tile: ['#64D2FF', '#0090D4']
    },
    {
      id: 'registro-horas', label: t('sidebar.nav.apontamentoHoras'), href: '#/registro-horas',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.2 1.9"/></svg>',
      tile: ['#48484A', '#1C1C1E']
    },
    {
      id: 'exportar-pdf', label: t('sidebar.nav.exportarFolhas'), href: '#exportar-pdf',
      isAction: true,
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13.9 3.5H7.2c-.94 0-1.7.76-1.7 1.7v13.6c0 .94.76 1.7 1.7 1.7h9.6c.94 0 1.7-.76 1.7-1.7V8.1z"/><path d="M13.9 3.5v4.6h4.6"/><path d="M12 11v4.8M9.9 13.9l2.1 2.1 2.1-2.1"/></svg>',
      tile: ['#FF6482', '#FF2D55']
    }
  ];
}

function getNavItems() {
  return [
    {
      id: 'dashboard', label: t('sidebar.nav.dashboard'), href: '#/dashboard',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/></svg>',
      tile: ['#0A84FF', '#0040DD']
    },
    {
      id: 'registro-horas', label: t('sidebar.nav.registroHoras'), href: '#/registro-horas',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.2 1.9"/></svg>',
      tile: ['#48484A', '#1C1C1E']
    },
    {
      id: 'recibos', label: t('sidebar.nav.recibos'), href: '#/recibos',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h10c.83 0 1.5.67 1.5 1.5v15.3l-3.25-1.95-3.25 1.95-3.25-1.95L5.5 20.3V5c0-.83.67-1.5 1.5-1.5z"/><path d="M9.3 8.4h5.4M9.3 11.9h5.4"/></svg>',
      tile: ['#FFB340', '#FF9500']
    },
    {
      id: 'despesas', label: t('sidebar.nav.despesas'), href: '#/despesas',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13.9 3.5H7.2c-.94 0-1.7.76-1.7 1.7v13.6c0 .94.76 1.7 1.7 1.7h9.6c.94 0 1.7-.76 1.7-1.7V8.1z"/><path d="M13.9 3.5v4.6h4.6"/><path d="M9 13.1h6M9 16.4h6"/></svg>',
      tile: ['#30D158', '#248A3D']
    },
    {
      id: 'historico', label: t('sidebar.nav.historico'), href: '#/historico',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12h3.7l2-5.5 4.3 11 2-5.5h5"/></svg>',
      tile: ['#FF6961', '#FF3B30']
    },
    {
      id: 'exportar-pdf', label: t('sidebar.nav.exportarPdf'), href: '#exportar-pdf',
      isAction: true,
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13.9 3.5H7.2c-.94 0-1.7.76-1.7 1.7v13.6c0 .94.76 1.7 1.7 1.7h9.6c.94 0 1.7-.76 1.7-1.7V8.1z"/><path d="M13.9 3.5v4.6h4.6"/><path d="M12 11v4.8M9.9 13.9l2.1 2.1 2.1-2.1"/></svg>',
      tile: ['#FF6482', '#FF2D55']
    },
  ];
}

function getAccountingNavItems() {
  return [
    {
      id: 'livro-diario', label: lt('nav.ledger'), href: '#/livro-diario',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 5.2A2.2 2.2 0 0 1 6.7 3h11.1a1.7 1.7 0 0 1 1.7 1.7v14.6a1.7 1.7 0 0 1-1.7 1.7H6.7a2.2 2.2 0 0 1-2.2-2.2Z"/><path d="M8.5 3v18"/><path d="M11.8 8.2h4.7M11.8 11.8h4.7"/></svg>',
      tile: ['#007AFF', '#0051B3']
    },
    {
      id: 'balanco', label: lt('nav.balanceSheet'), href: '#/balanco',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5v16.5"/><path d="M7 20h10"/><path d="M4.5 7.5h15"/><path d="M6.8 7.5 4.2 13a3 3 0 0 0 5.2 0Z"/><path d="M17.2 7.5 14.6 13a3 3 0 0 0 5.2 0Z"/></svg>',
      tile: ['#34C759', '#1F9D55']
    },
    {
      id: 'importar-extratos', label: lt('nav.smartImport'), href: '#/importar-extratos',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10.5"/><path d="m8.2 10.7 3.8 3.8 3.8-3.8"/><path d="M4.5 15.8v2.5a2.2 2.2 0 0 0 2.2 2.2h10.6a2.2 2.2 0 0 0 2.2-2.2v-2.5"/></svg>',
      tile: ['#0EA5E9', '#0284C7']
    },
  ];
}

function getTaxFilingNavItems() {
  return [
    {
      id: 'declaracao-navi', label: lt('nav.filingNavi'), href: '#/declaracao-navi',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><polygon points="15.4 8.6 13.6 13.6 8.6 15.4 10.4 10.4 15.4 8.6"/></svg>',
      tile: ['#14B8A6', '#0F766E']
    },
    {
      id: 'declaracao', label: t('sidebar.nav.declaracao'), href: '#/declaracao',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M8.4 12.3l2.5 2.5 4.7-5.2"/></svg>',
      tile: ['#00C7BE', '#00A0AF']
    },
  ];
}

function getSecondaryItems() {
  return [
    {
      id: 'ativar-chave', label: t('sidebar.nav.ativarChave'), href: '#ativar-chave',
      isAction: true,
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.8" cy="15.9" r="3.6"/><path d="M10.4 13.3L19.6 4.1M16.3 5.7l2.7 2.7M13.6 8.4l1.9 1.9"/></svg>',
      tile: ['#F59E0B', '#D97706']
    },
    {
      id: 'admin-licencas', label: t('sidebar.nav.adminLicencas'), href: '#/admin-licencas',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.2l6.8 2.5v5.3c0 4.8-2.9 8-6.8 9.8-3.9-1.8-6.8-5-6.8-9.8V5.7z"/></svg>',
      tile: ['#5AC8FA', '#007AFF']
    },
    {
      id: 'configuracoes', label: t('sidebar.nav.configuracoes'), href: '#/configuracoes',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.1"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
      tile: ['#98989D', '#636366']
    },
  ];
}

const ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
const ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const ICON_COLLAPSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';
const ICON_EXPAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';
const ICON_LOGOUT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>';
// Filled glyph variants (v4): the active nav item renders a filled monochrome
// icon instead of the stroke one. Internal details are carved out with
// fill-rule so they read as background-colored cutouts on any surface.
const FILLED_ICONS = {
  dashboard: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M12 2.5A9.5 9.5 0 1 0 21.5 12 9.51 9.51 0 0 0 12 2.5Zm1.06 4.6v5.17a1 1 0 0 1-.47.85l-3.05 1.8a1.05 1.05 0 0 1-1.08-1.8l2.48-1.47V7.1a1.06 1.06 0 1 1 2.12 0Z"/></svg>',
  receipt: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M7 3.5h10c.83 0 1.5.67 1.5 1.5v15.3a.55.55 0 0 1-.84.47L15.25 18.9 12 20.85 8.75 18.9l-2.41 1.87a.55.55 0 0 1-.84-.47V5c0-.83.67-1.5 1.5-1.5Zm2.3 4.9h5.4a.9.9 0 0 1 0 1.8H9.3a.9.9 0 0 1 0-1.8Zm0 3.5h5.4a.9.9 0 0 1 0 1.8H9.3a.9.9 0 0 1 0-1.8Z"/></svg>',
  doc: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M7.2 3.5h6.7L19.5 8v10.8c0 .94-.76 1.7-1.7 1.7H7.2c-.94 0-1.7-.76-1.7-1.7V5.2c0-.94.76-1.7 1.7-1.7Zm6.7 1.7v3.4a.9.9 0 0 0 .9.9h3.24L13.9 5.2ZM9 13.1a.9.9 0 0 1 .9-.9h4.2a.9.9 0 0 1 0 1.8H9.9a.9.9 0 0 1-.9-.9Zm.9 1.6h4.2a.9.9 0 0 1 0 1.8H9.9a.9.9 0 0 1 0-1.8Z"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M12 2.5A9.5 9.5 0 1 0 21.5 12 9.51 9.51 0 0 0 12 2.5Zm3.67 6.62a1.05 1.05 0 0 1 0 1.49l-3.65 4.1a1.05 1.05 0 0 1-1.55-.06l-2.2-2.7a1.05 1.05 0 1 1 1.5-1.42l1.5 1.78 2.9-3.19a1.05 1.05 0 0 1 1.5 0Z"/></svg>',
  pulse: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M2.6 12a1.5 1.5 0 0 1 1.5-1.5h2.28l1.7-4.66a1.5 1.5 0 0 1 2.79-.05l3.13 8.42 1.53-3.87a1.5 1.5 0 0 1 1.4-.95h3.47a1.5 1.5 0 0 1 0 3h-2.46l-2.55 6.44a1.5 1.5 0 0 1-2.77-.02L9.55 9.4l-.9 2.47a1.5 1.5 0 0 1-1.4.98H4.1A1.5 1.5 0 0 1 2.6 12Z"/></svg>',
  pdf: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M7.2 3.5h6.7L19.5 8v10.8c0 .94-.76 1.7-1.7 1.7H7.2c-.94 0-1.7-.76-1.7-1.7V5.2c0-.94.76-1.7 1.7-1.7Zm6.7 1.7v3.4a.9.9 0 0 0 .9.9h3.24L13.9 5.2Zm-1.05 5.98c.49 0 .87.4.84.89-.03.62-.13 1.7-.44 2.82.2.34.44.68.73.96.35.34.76.6 1.24.7l.02.01c.35-.23.73-.38 1.12-.38.4 0 .84.17.84.63 0 .42-.38.66-.83.66-.47 0-1-.19-1.46-.5a8.6 8.6 0 0 1-1.35.18c.28.44.47.87.47 1.24 0 .45-.28.78-.74.78-.44 0-.66-.34-.66-.74 0-.5.3-1.06.76-1.6a10.6 10.6 0 0 0-.68-1.35c-.5.05-.94.05-1.27.02-.54-.06-.9-.4-.84-.92.05-.46.5-.68.97-.6.36.06.76.2 1.16.4.18-.63.28-1.24.31-1.68a.86.86 0 0 1 .87-.82Zm-3.66 4.02c.3 0 .55.12.72.33.16.2.22.46.17.73-.08.47-.5.8-1.05.8-.3 0-.6-.08-.85-.2-.13.4-.34.77-.64 1.06-.36.35-.83.53-1.36.5-.6-.03-.98-.45-.95-1 .03-.52.48-.9 1.1-.87.3.01.6.1.9.24.17-.5.24-1.02.25-1.5a.85.85 0 0 1 .83-.85c.3-.02.6.03.88.16.07-.2.15-.4.25-.4Z"/></svg>',
  key: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M15.6 3.1a5.3 5.3 0 0 0-5.03 6.99L3.3 17.36a1.05 1.05 0 0 0-.3.74V20c0 .55.45 1 1 1h2.5c.28 0 .5-.22.5-.5v-1.55h1.55c.28 0 .5-.22.5-.5v-1.55h1.55c.2 0 .38-.11.46-.29l.87-1.87a5.3 5.3 0 1 0 3.67-11.64Zm1.7 5.35a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0Z"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M11.43 3.3a1.7 1.7 0 0 1 1.14 0l6.8 2.5c.6.22 1 .79 1 1.43v5.27c0 5.45-3.32 9.04-7.5 11a.98.98 0 0 1-.74 0c-4.18-1.96-7.5-5.55-7.5-11V7.23c0-.64.4-1.21 1-1.43l6.8-2.5Z"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M10.7 2.8a2.6 2.6 0 0 1 2.6 0c.35.2.78.28 1.18.2a2.6 2.6 0 0 1 2.54 1.05c.24.33.58.57.98.7a2.6 2.6 0 0 1 1.79 3.19 1.5 1.5 0 0 0 0 .92 2.6 2.6 0 0 1-1.79 3.19c-.4.13-.74.37-.98.7a2.6 2.6 0 0 1-2.54 1.05 2.6 2.6 0 0 0-1.18.2 2.6 2.6 0 0 1-2.6 0 2.6 2.6 0 0 0-1.18-.2 2.6 2.6 0 0 1-2.54-1.05 2.6 2.6 0 0 0-.98-.7 2.6 2.6 0 0 1-1.79-3.19 1.5 1.5 0 0 0 0-.92 2.6 2.6 0 0 1 1.79-3.19c.4-.13.74-.37.98-.7A2.6 2.6 0 0 1 9.52 3a2.6 2.6 0 0 0 1.18-.2Zm1.85 8.25a1 1 0 1 0-1.1-1.67 1 1 0 0 0 1.1 1.67Z"/></svg>',
  'exportar-pdf': '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M7.2 3.5h6.7L19.5 8v10.8c0 .94-.76 1.7-1.7 1.7H7.2c-.94 0-1.7-.76-1.7-1.7V5.2c0-.94.76-1.7 1.7-1.7Zm6.7 1.7v3.4a.9.9 0 0 0 .9.9h3.24L13.9 5.2Zm-4.55 6.25c.28 0 .5.22.5.5v4.15c0 .28-.22.5-.5.5s-.5-.22-.5-.5v-4.15c0-.28.22-.5.5-.5Zm-1.8.9c.2.2.2.52 0 .71l-1.15 1.14 1.15 1.15c.2.2.2.51 0 .7-.2.2-.51.2-.7 0L8.3 14.6a.5.5 0 0 1 0-.7l1.55-1.56c.2-.2.51-.2.7 0Zm4.9 0c.2-.2.51-.2.7 0l1.56 1.55a.5.5 0 0 1 0 .71l-1.55 1.55c-.2.2-.51.2-.7 0-.2-.2-.2-.51 0-.7l1.14-1.15-1.15-1.15c-.2-.2-.2-.51 0-.71Z"/></svg>',
  'livro-diario': '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M6.7 3h11.1A1.7 1.7 0 0 1 19.5 4.7v14.6a1.7 1.7 0 0 1-1.7 1.7H6.7a2.2 2.2 0 0 1-2.2-2.2V5.2A2.2 2.2 0 0 1 6.7 3Zm1.8 2v14h9.2V5H8.5Zm2.5 3a.9.9 0 0 1 .9-.9h3.8a.9.9 0 0 1 0 1.8h-3.8a.9.9 0 0 1-.9-.9Zm0 3.6a.9.9 0 0 1 .9-.9h3.8a.9.9 0 0 1 0 1.8h-3.8a.9.9 0 0 1-.9-.9Z"/></svg>',
  balanco: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 2.6a1 1 0 0 1 1 1V6h6.5a1 1 0 1 1 0 2h-1.2l2.15 4.65a.9.9 0 0 1 .05.6 3.7 3.7 0 0 1-7 0 .9.9 0 0 1 .05-.6L15.7 8H13v10.8h3.8a1 1 0 1 1 0 2H7.2a1 1 0 1 1 0-2H11V8H8.3l2.15 4.65a.9.9 0 0 1 .05.6 3.7 3.7 0 0 1-7 0 .9.9 0 0 1 .05-.6L5.7 8H4.5a1 1 0 1 1 0-2H11V3.6a1 1 0 0 1 1-1Z"/></svg>',
  'importar-extratos': '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 3a1.2 1.2 0 0 1 1.2 1.2v7.9l2.1-2.1a1.2 1.2 0 1 1 1.7 1.7l-4.15 4.15a1.2 1.2 0 0 1-1.7 0L7 11.7A1.2 1.2 0 1 1 8.7 10l2.1 2.1V4.2A1.2 1.2 0 0 1 12 3ZM4.5 15.6a1.2 1.2 0 0 1 1.2 1.2v1.6c0 .44.36.8.8.8h11c.44 0 .8-.36.8-.8v-1.6a1.2 1.2 0 1 1 2.4 0v1.6a3.2 3.2 0 0 1-3.2 3.2h-11a3.2 3.2 0 0 1-3.2-3.2v-1.6a1.2 1.2 0 0 1 1.2-1.2Z"/></svg>',
  'declaracao-navi': '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M12 2.5A9.5 9.5 0 1 0 21.5 12 9.51 9.51 0 0 0 12 2.5Zm3.82 5.68a.9.9 0 0 1 .22.95l-2 5.2a.9.9 0 0 1-.52.52l-5.2 2a.9.9 0 0 1-1.17-1.17l2-5.2a.9.9 0 0 1 .52-.52l5.2-2a.9.9 0 0 1 .95.22Z"/></svg>',
  declaracao: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M12 2.5A9.5 9.5 0 1 0 21.5 12 9.51 9.51 0 0 0 12 2.5Zm3.67 6.62a1.05 1.05 0 0 1 0 1.49l-3.65 4.1a1.05 1.05 0 0 1-1.55-.06l-2.2-2.7a1.05 1.05 0 1 1 1.5-1.42l1.5 1.78 2.9-3.19a1.05 1.05 0 0 1 1.5 0Z"/></svg>'
};

// Tint the filled glyph with the item's tile color so the active item keeps
// its identity without the gradient tile.
function tintFilled(glyph, tile) {
  return glyph.replace('<svg ', `<svg class="sidebar-icon-filled" style="color:${tile ? tile[0] : 'currentColor'}" `);
}

function getFilledGlyph(itemId, icon, tile) {
  return tintFilled(FILLED_ICONS[itemId] || icon, tile);
}
const ICON_HAMBURGER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4.5 6.5h15M4.5 12h15M4.5 17.5h15"/></svg>';

// Sync active role attribute for Liquid Glass theme context (Sky vs Shadow)
function syncRoleAttr() {
  const role = sessionStorage.getItem('keiro_active_role') === 'gestor' ? 'gestor' : 'individual';
  document.documentElement.setAttribute('data-role', role);
  document.body?.setAttribute('data-role', role);
}

// Initialize theme
function initTheme() {
  const saved = localStorage.getItem('keiro_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  document.documentElement.classList.toggle('dark', saved === 'dark');
  syncRoleAttr();
}

// Initialize sidebar collapsed state
function isSidebarCollapsed() {
  return localStorage.getItem('keiro_sidebar') === 'collapsed';
}

export function renderSidebar(activePage) {
  const collapsed = isSidebarCollapsed();
  const theme = localStorage.getItem('keiro_theme') || 'light';
  const isDark = theme === 'dark';
  const isGestor = sessionStorage.getItem('keiro_active_role') === 'gestor';
  const isAdmin = sessionStorage.getItem('keiro_is_admin') === 'true';
  const locale = getLocale();
  const htmlLang = LOCALE_META[locale]?.htmlLang || 'pt-BR';
  document.documentElement.lang = htmlLang;
  document.title = t('pageTitle', {}, locale);
  const navList = isGestor ? getGestorNavItems() : getNavItems();
  const accountingList = isGestor ? [] : getAccountingNavItems();
  const taxFilingList = isGestor ? [] : getTaxFilingNavItems();

  // Apenas administradores autorizados visualizam o item admin-licencas
  // Administradores já possuem acesso completo e irrestrito (não necessitam de ativar chave)
  const secondaryList = getSecondaryItems().filter(item => {
    if (item.id === 'admin-licencas') {
      return isAdmin;
    }
    if (item.id === 'ativar-chave' && isAdmin) {
      return false;
    }
    return true;
  });

  function renderItem(item) {
    const version = getLayoutVersion();
    const filledIcon = version === 'v4' && !item.isAction && item.id === activePage
      ? getFilledGlyph(item.id, item.icon, item.tile)
      : null;
    if (item.isAction) {
      return `
        <button type="button" class="sidebar-item sidebar-action-btn" id="sidebar-action-${item.id}" title="${item.label}">
          <span class="sidebar-icon">${wrapTile(item.icon, item.tile, { filled: filledIcon })}</span>
          <span class="sidebar-label">${item.label}</span>
        </button>`;
    }
    const isActive = item.id === activePage;
    return `
      <a href="${item.href}" class="sidebar-item ${isActive ? 'sidebar-item-active' : ''}" id="sidebar-item-${item.id}" title="${item.label}" ${isActive ? 'aria-current="page"' : ''}>
        <span class="sidebar-icon" aria-hidden="true">${wrapTile(item.icon, item.tile, { filled: filledIcon })}</span>
        <span class="sidebar-label">${item.label}</span>
      </a>`;
  }

  return `
    <!-- Mobile top bar -->
    <header class="mobile-topbar">
      <a href="${isGestor ? '#/gestor-dashboard' : '#/dashboard'}" class="mobile-brand">
        <img src="/logo.png" alt="" class="logo-icon-sm" width="28" height="28" />
        <span class="mobile-brand-title" lang="${htmlLang}">${t('brand')}</span>
        ${isGestor ? `<span class="badge-role-gestor" style="margin-left: 6px;">${t('roleBadgeGestor')}</span>` : ''}
      </a>
      <div class="mobile-topbar-actions">
        ${renderLangSwitcher({ compact: true })}
        <button type="button" class="mobile-menu-btn" id="mobile-menu-btn" aria-label="${t('sidebar.openMenu')}" aria-expanded="false" aria-controls="sidebar">
          <span aria-hidden="true">${wrapTile(ICON_HAMBURGER, ['#0A84FF', '#0040DD'], { keepTile: true })}</span>
        </button>
      </div>
    </header>

    <!-- Sidebar overlay (mobile) -->
    <div class="sidebar-overlay" id="sidebar-overlay"></div>

    <!-- Sidebar -->
    <aside class="sidebar ${collapsed ? 'sidebar-collapsed' : ''}" id="sidebar" aria-label="${t('sidebar.menuAria')}">
      <div class="sidebar-header">
        <a href="${isGestor ? '#/gestor-dashboard' : '#/dashboard'}" class="sidebar-brand">
          <img src="/logo.png" alt="" class="sidebar-brand-icon" width="32" height="32" />
          <span class="sidebar-brand-text" lang="${htmlLang}">${t('brand')}</span>
          ${isGestor ? `<span class="badge-role-gestor" style="margin-left: 6px;">${t('roleBadgeGestor')}</span>` : ''}
        </a>
        <button type="button" class="sidebar-collapse-btn" id="sidebar-collapse-btn" aria-label="${collapsed ? t('sidebar.expandMenu') : t('sidebar.collapseMenu')}" aria-expanded="${!collapsed}" title="${collapsed ? t('sidebar.expandMenu') : t('sidebar.collapseMenu')}">
          <span aria-hidden="true">${collapsed ? ICON_EXPAND : ICON_COLLAPSE}</span>
        </button>
      </div>

      <nav class="sidebar-nav" aria-label="${t('sidebar.navAria')}">
        <div class="sidebar-section">
          ${navList.map(renderItem).join('')}
        </div>

        ${accountingList.length ? `
        <div class="sidebar-divider"></div>
        <div class="sidebar-section" role="group" aria-labelledby="sidebar-group-accounting">
          <div id="sidebar-group-accounting" class="sidebar-label" style="font-size: 0.68rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--color-text-muted); padding: 0.25rem 0.75rem 0.15rem; line-height: 1.2;">${lt('nav.groupAccounting')}</div>
          ${accountingList.map(renderItem).join('')}
        </div>` : ''}

        ${taxFilingList.length ? `
        <div class="sidebar-divider"></div>
        <div class="sidebar-section" role="group" aria-labelledby="sidebar-group-tax-filing">
          <div id="sidebar-group-tax-filing" class="sidebar-label" style="font-size: 0.68rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--color-text-muted); padding: 0.25rem 0.75rem 0.15rem; line-height: 1.2;">${lt('nav.groupTaxFiling')}</div>
          ${taxFilingList.map(renderItem).join('')}
        </div>` : ''}

        <div class="sidebar-divider"></div>

        <div class="sidebar-section">
          <button type="button" class="sidebar-item" id="btn-toggle-role" style="font-size: 0.8rem; font-weight: 500; color: var(--color-text-secondary);" title="${isGestor ? t('sidebar.switchToIndividualTitle') : t('sidebar.switchToGestorTitle')}">
            <span class="sidebar-icon" aria-hidden="true">${isGestor ? '👤' : '🏢'}</span>
            <span class="sidebar-label">${isGestor ? t('sidebar.switchToIndividual') : t('sidebar.switchToGestor')}</span>
          </button>
          ${secondaryList.map(renderItem).join('')}
          <button type="button" class="sidebar-item sidebar-logout" id="sidebar-logout" title="${t('sidebar.logout')}">
            <span class="sidebar-icon" aria-hidden="true">${ICON_LOGOUT}</span>
            <span class="sidebar-label">${t('sidebar.logout')}</span>
          </button>
        </div>
      </nav>

      <div class="sidebar-footer">
        <button type="button" class="sidebar-theme-btn" id="sidebar-theme-btn" title="${isDark ? t('sidebar.lightModeTitle') : t('sidebar.darkModeTitle')}">
          <span class="sidebar-icon" aria-hidden="true">${wrapTile(isDark ? ICON_SUN : ICON_MOON, isDark ? ['#F59E0B', '#D97706'] : ['#48484A', '#1C1C1E'], { keepTile: true })}</span>
          <span class="sidebar-label">${isDark ? t('sidebar.lightMode') : t('sidebar.darkMode')}</span>
        </button>
      </div>
    </aside>

    <!-- PWA install banner (shown only when browser fires beforeinstallprompt) -->
    <div id="pwa-install-banner" role="region" aria-label="${lt('pwa.title')}" style="display: none; position: fixed; right: 16px; bottom: 16px; z-index: 450; max-width: 340px; width: calc(100% - 32px); padding: 0.9rem 1rem; border-radius: 18px; background: var(--color-surface); border: 1px solid var(--color-border); box-shadow: var(--shadow-xl); backdrop-filter: blur(22px) saturate(190%); -webkit-backdrop-filter: blur(22px) saturate(190%); color: var(--color-text); gap: 0.7rem; flex-direction: column;">
      <div style="display: flex; align-items: center; gap: 0.7rem;">
        <img src="/logo.png" alt="" width="36" height="36" style="border-radius: 10px; flex-shrink: 0;" />
        <div style="min-width: 0;">
          <div style="font-size: 0.86rem; font-weight: 600; line-height: 1.25;">${lt('pwa.title')}</div>
          <div style="font-size: 0.76rem; color: var(--color-text-muted); line-height: 1.35; margin-top: 2px;">${lt('pwa.desc')}</div>
        </div>
      </div>
      <div style="display: flex; justify-content: flex-end; gap: 0.5rem;">
        <button type="button" id="pwa-dismiss-btn" class="btn btn-outline" style="min-height: 36px; padding: 0.3rem 0.75rem; font-size: 0.78rem; border-radius: 999px;">${lt('pwa.dismissBtn')}</button>
        <button type="button" id="pwa-install-btn" class="btn btn-primary" style="min-height: 36px; padding: 0.3rem 0.85rem; font-size: 0.78rem; border-radius: 999px;">${lt('pwa.installBtn')}</button>
      </div>
    </div>

    <!-- Modal Global de Exportação de Mês em PDF -->
    <div id="modal-export-mes-global" class="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="modal-export-title" style="display: none;">
      <div class="modal card" style="max-width: 480px; width: 92%; max-height: 90dvh; overflow-y: auto; padding: 1.5rem 1.6rem; border-radius: 24px; background: var(--color-surface); border: 1px solid var(--color-border); box-shadow: var(--shadow-xl); backdrop-filter: blur(26px) saturate(200%); -webkit-backdrop-filter: blur(26px) saturate(200%);">
        <div class="modal-header" style="margin-bottom: 1.15rem; padding-bottom: 0.9rem; border-bottom: 1px solid var(--color-border-subtle); display: flex; justify-content: space-between; align-items: flex-start; gap: 0.75rem;">
          <div style="min-width: 0;">
            <h2 id="modal-export-title" style="font-family: var(--font-display, 'Plus Jakarta Sans', 'Noto Sans JP', system-ui, sans-serif); font-size: 1.15rem; font-weight: 600; letter-spacing: -0.02em; color: var(--color-text); margin: 0;">${t('exportModal.title')}</h2>
            <p style="font-size: 0.8rem; color: var(--color-text-muted); margin: 3px 0 0;">${t('exportModal.subtitle')}</p>
          </div>
          <button type="button" id="modal-export-close-btn" aria-label="${t('exportModal.close')}" style="width: 44px; height: 44px; border-radius: 999px; background: var(--color-primary-50); border: 1px solid var(--color-border-subtle); font-size: 1.25rem; cursor: pointer; color: var(--color-text-secondary); line-height: 1; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;">&times;</button>
        </div>

        <div class="modal-body" style="display: flex; flex-direction: column; gap: 1rem; margin-bottom: 1.25rem;">
          <div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.75rem;">
            <div class="form-group" style="gap: 0.3rem; min-width: 0;">
              <label for="export-sel-year" style="font-size: 0.8rem; font-weight: 600; color: var(--color-text);">${t('exportModal.year')}</label>
              <select id="export-sel-year" style="width: 100%; min-width: 0; min-height: 44px; padding: 0 0.85rem; border-radius: 14px; border: 1px solid var(--color-border-subtle); background: var(--color-surface-solid); color: var(--color-text); font-family: var(--font-family, 'DM Sans', 'Noto Sans JP', system-ui, sans-serif); font-size: 16px;"></select>
            </div>
            <div class="form-group" style="gap: 0.3rem; min-width: 0;">
              <label for="export-sel-month" style="font-size: 0.8rem; font-weight: 600; color: var(--color-text);">${t('exportModal.month')}</label>
              <select id="export-sel-month" style="width: 100%; min-width: 0; min-height: 44px; padding: 0 0.85rem; border-radius: 14px; border: 1px solid var(--color-border-subtle); background: var(--color-surface-solid); color: var(--color-text); font-family: var(--font-family, 'DM Sans', 'Noto Sans JP', system-ui, sans-serif); font-size: 16px;"></select>
            </div>
          </div>

          <!-- Card de Prévia do Mês -->
          <div id="export-preview-card" aria-live="polite" style="background: var(--color-primary-50); border: 1px solid var(--color-border-subtle); border-radius: 16px; padding: 0.95rem 1rem; display: flex; flex-direction: column; gap: 0.6rem;">
            <div style="font-size: 0.82rem; font-weight: 600; color: var(--color-text); display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
              <span id="export-preview-title">—</span>
              <span id="export-preview-status" style="font-size: 0.75rem; font-weight: 600; color: var(--color-success);">${t('exportModal.loading')}</span>
            </div>
            <div id="export-preview-range" style="font-size: 0.76rem; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; margin-top: -0.25rem;">—</div>
            <div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.55rem; font-size: 0.82rem;">
              <div style="min-width: 0;"><span style="color: var(--color-text-muted);">${t('exportModal.workedHours')}</span> <strong id="export-preview-horas" style="color: var(--color-text);">0h</strong></div>
              <div style="min-width: 0;"><span style="color: var(--color-text-muted);">${t('exportModal.overtime')}</span> <strong id="export-preview-extras" style="color: var(--color-warning);">0h</strong></div>
              <div style="min-width: 0;"><span style="color: var(--color-text-muted);">${t('exportModal.nightShift')}</span> <strong id="export-preview-noturno" style="color: var(--color-primary-text, var(--color-primary));">0h</strong></div>
              <div style="min-width: 0;"><span style="color: var(--color-text-muted);">${t('exportModal.estimatedNet')}</span> <strong id="export-preview-liquido" style="color: var(--color-success);">¥ 0</strong></div>
            </div>
          </div>

          <div style="font-size: 0.76rem; color: var(--color-text-muted); line-height: 1.45;">
            <span aria-hidden="true">⚖️</span> <em>${t('exportModal.footnote')}</em>
          </div>
        </div>

        <div class="modal-footer" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem; padding-top: 1rem; border-top: 1px solid var(--color-border-subtle);">
          <button type="button" id="modal-export-btn-goto" class="btn btn-outline" style="font-size: 0.82rem; min-height: 44px; padding: 0.5rem 0.95rem; border-radius: 999px;" title="${t('exportModal.openTimesheetTitle')}">
            ${t('exportModal.openTimesheet')}
          </button>
          <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
            <button type="button" id="modal-export-btn-cancel" class="btn btn-outline" style="font-size: 0.82rem; min-height: 44px; padding: 0.5rem 0.95rem; border-radius: 999px;">
              ${t('exportModal.cancel')}
            </button>
            <button type="button" id="modal-export-btn-confirm" class="btn btn-primary" style="font-size: 0.82rem; min-height: 44px; padding: 0.5rem 1.05rem; border-radius: 999px; display: inline-flex; align-items: center; gap: 0.35rem;">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
              ${t('exportModal.exportPdf')}
            </button>
          </div>
        </div>
      </div>
    </div>`;
}

export function bindSidebarEvents(onLocaleChange) {
  initTheme();

  const handleLocaleUpdate = typeof onLocaleChange === 'function'
    ? onLocaleChange
    : () => handleRoute();

  if (activeLocaleChangeHandler) {
    window.removeEventListener('kojin:localechange', activeLocaleChangeHandler);
  }
  activeLocaleChangeHandler = (e) => {
    if (document.getElementById('sidebar')) {
      handleLocaleUpdate(e?.detail?.locale);
    }
  };
  window.addEventListener('kojin:localechange', activeLocaleChangeHandler);

  // Re-render the current page when the layout version changes
  // (same pattern as the locale change handler above).
  if (activeLayoutChangeHandler) {
    window.removeEventListener('kojin:layoutchange', activeLayoutChangeHandler);
  }
  activeLayoutChangeHandler = () => {
    if (document.getElementById('sidebar')) {
      handleLocaleUpdate();
    }
  };
  window.addEventListener('kojin:layoutchange', activeLayoutChangeHandler);

  bindLangSwitcher(document);

  // PWA install prompt banner
  const pwaBanner = document.getElementById('pwa-install-banner');
  const isPwaDismissed = () => {
    try { return localStorage.getItem('keiro_pwa_dismissed') === '1'; } catch { return false; }
  };
  const showPwaBannerIfReady = () => {
    if (pwaBanner && deferredPwaPrompt && !isPwaDismissed()) {
      pwaBanner.style.display = 'flex';
    }
  };
  showPwaBannerIfReady();

  if (activeBeforeInstallHandler) {
    window.removeEventListener('beforeinstallprompt', activeBeforeInstallHandler);
  }
  activeBeforeInstallHandler = (e) => {
    e.preventDefault();
    deferredPwaPrompt = e;
    const banner = document.getElementById('pwa-install-banner');
    if (banner && !isPwaDismissed()) {
      banner.style.display = 'flex';
    }
  };
  window.addEventListener('beforeinstallprompt', activeBeforeInstallHandler);

  if (activeAppInstalledHandler) {
    window.removeEventListener('appinstalled', activeAppInstalledHandler);
  }
  activeAppInstalledHandler = () => {
    deferredPwaPrompt = null;
    const banner = document.getElementById('pwa-install-banner');
    if (banner) banner.style.display = 'none';
  };
  window.addEventListener('appinstalled', activeAppInstalledHandler);

  document.getElementById('pwa-install-btn')?.addEventListener('click', async () => {
    if (!deferredPwaPrompt) return;
    try {
      await deferredPwaPrompt.prompt();
      await deferredPwaPrompt.userChoice;
    } catch {
      // Ignore user cancellation errors
    } finally {
      deferredPwaPrompt = null;
      if (pwaBanner) pwaBanner.style.display = 'none';
    }
  });

  document.getElementById('pwa-dismiss-btn')?.addEventListener('click', () => {
    try { localStorage.setItem('keiro_pwa_dismissed', '1'); } catch { /* ignore */ }
    if (pwaBanner) pwaBanner.style.display = 'none';
  });

  const sidebarEl = document.getElementById('sidebar');
  const overlayEl = document.getElementById('sidebar-overlay');
  const mobileMenuBtn = document.getElementById('mobile-menu-btn');
  const mobileMq = window.matchMedia?.('(max-width: 768px)');
  let detachDrawerDialog = () => {};

  function syncDrawerInert() {
    if (!sidebarEl) return;
    const isMobile = Boolean(mobileMq?.matches);
    const isOpen = sidebarEl.classList.contains('sidebar-mobile-open');
    sidebarEl.toggleAttribute('inert', isMobile && !isOpen);
    mobileMenuBtn?.setAttribute('aria-expanded', String(isOpen));
  }

  function closeMobileDrawer(restoreFocus = false) {
    detachDrawerDialog();
    detachDrawerDialog = () => {};
    sidebarEl?.classList.remove('sidebar-mobile-open');
    overlayEl?.classList.remove('sidebar-overlay-visible');
    syncDrawerInert();
    if (restoreFocus) mobileMenuBtn?.focus();
  }

  syncDrawerInert();
  mobileMq?.addEventListener('change', syncDrawerInert);

  // Mobile menu toggle
  mobileMenuBtn?.addEventListener('click', () => {
    sidebarEl?.classList.add('sidebar-mobile-open');
    overlayEl?.classList.add('sidebar-overlay-visible');
    syncDrawerInert();
    if (sidebarEl) {
      detachDrawerDialog = bindDialogAccessibility(sidebarEl, () => closeMobileDrawer(true));
      sidebarEl.querySelector('a, button')?.focus();
    }
  });

  // Close sidebar (overlay click)
  overlayEl?.addEventListener('click', () => closeMobileDrawer(true));

  // Collapse/expand toggle (desktop)
  document.getElementById('sidebar-collapse-btn')?.addEventListener('click', () => {
    if (!sidebarEl) return;
    const isCollapsed = sidebarEl.classList.toggle('sidebar-collapsed');
    localStorage.setItem('keiro_sidebar', isCollapsed ? 'collapsed' : 'expanded');
    const btn = document.getElementById('sidebar-collapse-btn');
    if (btn) {
      btn.innerHTML = `<span aria-hidden="true">${isCollapsed ? ICON_EXPAND : ICON_COLLAPSE}</span>`;
      const lbl = isCollapsed ? t('sidebar.expandMenu') : t('sidebar.collapseMenu');
      btn.setAttribute('aria-label', lbl);
      btn.setAttribute('aria-expanded', String(!isCollapsed));
      btn.title = lbl;
    }
  });

  // Theme toggle
  document.getElementById('sidebar-theme-btn')?.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    document.documentElement.classList.toggle('dark', next === 'dark');
    localStorage.setItem('keiro_theme', next);
    // Update button
    const btn = document.getElementById('sidebar-theme-btn');
    if (btn) {
      const icon = btn.querySelector('.sidebar-icon');
      const label = btn.querySelector('.sidebar-label');
      if (icon) icon.innerHTML = wrapTile(next === 'dark' ? ICON_SUN : ICON_MOON, next === 'dark' ? ['#F59E0B', '#D97706'] : ['#48484A', '#1C1C1E'], { keepTile: true });
      if (label) label.textContent = next === 'dark' ? t('sidebar.lightMode') : t('sidebar.darkMode');
      btn.title = next === 'dark' ? t('sidebar.lightModeTitle') : t('sidebar.darkModeTitle');
    }
  });

  // Role toggle (Individual <-> Gestor)
  document.getElementById('btn-toggle-role')?.addEventListener('click', (e) => {
    e.preventDefault();
    const isGestor = sessionStorage.getItem('keiro_active_role') === 'gestor';
    const nextRole = isGestor ? 'individual' : 'gestor';
    sessionStorage.setItem('keiro_active_role', nextRole);
    syncRoleAttr();
    navigate(nextRole === 'gestor' ? '/gestor-dashboard' : '/dashboard');
  });

  // Logout
  document.getElementById('sidebar-logout')?.addEventListener('click', async () => {
    clearAllLocalUserData();
    await supabase.auth.signOut();
    navigate('/login');
  });

  // Sincronização e auditoria de permissão de Administrador
  supabase.auth.getUser().then(({ data: { user } }) => {
    if (user) {
      const adminStatus = isUsuarioAdmin(user);
      sessionStorage.setItem('keiro_is_admin', adminStatus ? 'true' : 'false');

      const adminItem = document.getElementById('sidebar-item-admin-licencas');
      if (adminStatus && !adminItem) {
        // Se for admin e o link ainda não estava presente no DOM
        const configItem = document.getElementById('sidebar-item-configuracoes');
        if (configItem && configItem.parentElement) {
          const a = document.createElement('a');
          a.href = '#/admin-licencas';
          a.className = 'sidebar-item' + (window.location.hash.includes('admin-licencas') ? ' sidebar-item-active' : '');
          a.id = 'sidebar-item-admin-licencas';
          a.title = t('sidebar.nav.adminLicencas');
          a.innerHTML = `
            <span class="sidebar-icon">${wrapTile('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.2l6.8 2.5v5.3c0 4.8-2.9 8-6.8 9.8-3.9-1.8-6.8-5-6.8-9.8V5.7z"/></svg>', ['#5AC8FA', '#007AFF'])}</span>
            <span class="sidebar-label">${t('sidebar.nav.adminLicencas')}</span>
          `;
          configItem.parentElement.insertBefore(a, configItem);
        }
      } else if (!adminStatus && adminItem) {
        // Se NÃO for admin, remove do menu imediatamente
        adminItem.remove();
      }

      if (adminStatus) {
        // Administrador tem acesso completo liberado e não precisa do botão de ativar chave
        document.getElementById('sidebar-action-ativar-chave')?.remove();
      }
    } else {
      sessionStorage.removeItem('keiro_is_admin');
      document.getElementById('sidebar-item-admin-licencas')?.remove();
    }
  }).catch((err) => { console.warn('Falha ao sincronizar permissão de administrador:', err); });

  // Close sidebar on nav link click (mobile)
  document.querySelectorAll('.sidebar-item').forEach(item => {
    item.addEventListener('click', () => closeMobileDrawer(false));
  });

  // Modal de Ativação de Chave / Licença
  document.getElementById('sidebar-action-ativar-chave')?.addEventListener('click', (e) => {
    e.preventDefault();
    document.getElementById('sidebar')?.classList.remove('sidebar-mobile-open');
    document.getElementById('sidebar-overlay')?.classList.remove('sidebar-overlay-visible');
    openModalAtivacao({
      onSucesso: () => {
        window.location.reload();
      }
    });
  });

  // Modal Global de Exportação de Mês em PDF
  const btnExportPdf = document.getElementById('sidebar-action-exportar-pdf');
  const modalExport = document.getElementById('modal-export-mes-global');
  const selExpYear = document.getElementById('export-sel-year');
  const selExpMonth = document.getElementById('export-sel-month');
  const btnExpConfirm = document.getElementById('modal-export-btn-confirm');
  const btnExpGoto = document.getElementById('modal-export-btn-goto');
  const btnExpCancel = document.getElementById('modal-export-btn-cancel');
  const btnExpClose = document.getElementById('modal-export-close-btn');

  if (btnExportPdf && modalExport) {
    const activeLocale = getLocale();
    const MESES_NOME = MONTHS_FULL[activeLocale] || MONTHS_FULL.pt;
    const now = new Date();
    const currYear = now.getFullYear();
    const currMonth = now.getMonth() + 1;

    let cachedCicloUserId = null;
    let cachedCicloDiaInicio = 1;
    let cicloLoadedForUser = false;
    let selectorOverridden = false;
    let activeExportBounds = null;
    let activeExportCicloDiaInicio = 1;
    let activeExportKey = null;
    let previewRequestSeq = 0;

    async function resolveUserCicloDiaInicio(user, forceRefresh = false) {
      if (!user) return 1;
      if (!forceRefresh && cicloLoadedForUser && cachedCicloUserId === user.id) {
        return cachedCicloDiaInicio;
      }
      let dbPerfil = null;
      try {
        const { data, error } = await supabase
          .from('perfil_usuario')
          .select('ciclo_dia_inicio')
          .eq('id', user.id)
          .maybeSingle();
        if (!error) dbPerfil = data;
      } catch {
        // Fallback para localStorage / padrão 1 dentro de readCicloDiaInicio
      }
      cachedCicloUserId = user.id;
      cachedCicloDiaInicio = readCicloDiaInicio(dbPerfil, user.id);
      cicloLoadedForUser = true;
      return cachedCicloDiaInicio;
    }

    // Popula opções de ano
    if (selExpYear && selExpYear.children.length === 0) {
      for (let y = currYear - 3; y <= currYear + 1; y++) {
        const opt = document.createElement('option');
        opt.value = y;
        opt.textContent = activeLocale === 'jp' ? `${y}年` : String(y);
        if (y === currYear) opt.selected = true;
        selExpYear.appendChild(opt);
      }
    }

    // Popula opções de mês
    if (selExpMonth && selExpMonth.children.length === 0) {
      MESES_NOME.forEach((name, i) => {
        const m = i + 1;
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = name;
        if (m === currMonth) opt.selected = true;
        selExpMonth.appendChild(opt);
      });
    }

    async function updateExportPreview(preloadedUser = null, preloadedCiclo = null) {
      const reqId = ++previewRequestSeq;
      const currentLocale = getLocale();
      const mesesPreview = MONTHS_FULL[currentLocale] || MONTHS_FULL.pt;
      const y = parseInt(selExpYear?.value, 10) || currYear;
      const m = parseInt(selExpMonth?.value, 10) || currMonth;
      const titleEl = document.getElementById('export-preview-title');
      const rangeEl = document.getElementById('export-preview-range');
      const statusEl = document.getElementById('export-preview-status');
      const hEl = document.getElementById('export-preview-horas');
      const exEl = document.getElementById('export-preview-extras');
      const notEl = document.getElementById('export-preview-noturno');
      const liqEl = document.getElementById('export-preview-liquido');

      if (titleEl) titleEl.textContent = currentLocale === 'jp' ? `${y}年 ${mesesPreview[m - 1]}` : `${mesesPreview[m - 1]} ${y}`;
      if (rangeEl) rangeEl.textContent = '—';
      if (statusEl) { statusEl.textContent = t('exportModal.fetching'); statusEl.style.color = 'var(--color-text-muted)'; }

      try {
        const user = preloadedUser || (await supabase.auth.getUser()).data?.user;
        if (!user || reqId !== previewRequestSeq) return;

        const cicloDiaInicio = preloadedCiclo ?? await resolveUserCicloDiaInicio(user);
        if (reqId !== previewRequestSeq) return;

        // Busca resumo mensal pelo mês de fechamento (ano, mes)
        const { data: res } = await supabase
          .from('resumo_mensal')
          .select('*')
          .eq('usuario_id', user.id)
          .eq('ano', y)
          .eq('mes', m)
          .maybeSingle();
        if (reqId !== previewRequestSeq) return;

        const bounds = res
          ? resolveSavedPeriodBounds(res, y, m)
          : getCycleBounds(y, m, cicloDiaInicio);

        activeExportBounds = bounds;
        activeExportCicloDiaInicio = cicloDiaInicio;
        activeExportKey = `${y}-${m}`;

        if (rangeEl) {
          rangeEl.textContent = t('exportModal.periodRangeLabel', {
            range: formatCycleRange(bounds.inicio, bounds.fim, currentLocale)
          });
        }

        if (res && (parseFloat(res.total_horas) > 0 || parseFloat(res.subtotal_bruto) > 0)) {
          if (statusEl) { statusEl.textContent = t('exportModal.consolidated'); statusEl.style.color = 'var(--color-success)'; }
          if (hEl) hEl.textContent = `${parseFloat(Number(res.total_horas).toFixed(2))}h`;
          if (exEl) exEl.textContent = `${parseFloat(Number(res.total_horas_extras || 0).toFixed(2))}h`;
          if (notEl) notEl.textContent = `${parseFloat(Number(res.total_horas_noturnas || 0).toFixed(2))}h`;
          if (liqEl) liqEl.textContent = formatCurrency(Math.round(res.total_liquido || 0), currentLocale);
        } else {
          // Se não houver resumo consolidado, consulta registros diários pelo intervalo do ciclo
          const { data: regs } = await supabase
            .from('registro_diario')
            .select('total_horas, horas_extras, adicional_noturno, valor_diario')
            .eq('usuario_id', user.id)
            .gte('data', bounds.inicio)
            .lte('data', bounds.fim);
          if (reqId !== previewRequestSeq) return;

          if (regs && regs.length > 0) {
            const sumHoras = regs.reduce((s, r) => s + (parseFloat(r.total_horas) || 0), 0);
            const sumExtras = regs.reduce((s, r) => s + (parseFloat(r.horas_extras) || 0), 0);
            const sumNoturno = regs.reduce((s, r) => s + (parseFloat(r.adicional_noturno) || 0), 0);
            if (statusEl) { statusEl.textContent = t('exportModal.daysRecorded', { count: regs.length }); statusEl.style.color = 'var(--color-success)'; }
            if (hEl) hEl.textContent = `${parseFloat(sumHoras.toFixed(2))}h`;
            if (exEl) exEl.textContent = `${parseFloat(sumExtras.toFixed(2))}h`;
            if (notEl) notEl.textContent = `${parseFloat(sumNoturno.toFixed(2))}h`;
            if (liqEl) liqEl.textContent = t('exportModal.calculatedInPdf');
          } else {
            if (statusEl) { statusEl.textContent = t('exportModal.noRecords'); statusEl.style.color = 'var(--color-text-muted)'; }
            if (hEl) hEl.textContent = '0h';
            if (exEl) exEl.textContent = '0h';
            if (notEl) notEl.textContent = '0h';
            if (liqEl) liqEl.textContent = '¥ 0';
          }
        }
      } catch (e) {
        if (reqId !== previewRequestSeq) return;
        if (statusEl) { statusEl.textContent = t('exportModal.fetchError'); statusEl.style.color = 'var(--color-error)'; }
      }
    }

    let detachExportDialog = () => {};
    let exportOpener = null;

    function closeExportModal() {
      detachExportDialog();
      detachExportDialog = () => {};
      modalExport.style.display = 'none';
      exportOpener?.focus();
      exportOpener = null;
    }

    btnExportPdf.addEventListener('click', async (e) => {
      e.preventDefault();
      exportOpener = btnExportPdf;
      closeMobileDrawer(false);
      modalExport.style.display = 'flex';
      detachExportDialog = bindDialogAccessibility(modalExport, closeExportModal);
      selExpYear?.focus();

      let user = null;
      let cicloDiaInicio = 1;
      try {
        user = (await supabase.auth.getUser()).data?.user || null;
        cicloDiaInicio = await resolveUserCicloDiaInicio(user, true);
      } catch {
        cicloDiaInicio = readCicloDiaInicio(null, null);
      }

      if (!selectorOverridden) {
        const defaultCycle = getCycleForDate(getLocalTodayDateStr(), cicloDiaInicio);
        if (selExpYear) selExpYear.value = String(defaultCycle.ano);
        if (selExpMonth) selExpMonth.value = String(defaultCycle.mes);
      }

      await updateExportPreview(user, cicloDiaInicio);
    });

    selExpYear?.addEventListener('change', () => {
      selectorOverridden = true;
      updateExportPreview();
    });
    selExpMonth?.addEventListener('change', () => {
      selectorOverridden = true;
      updateExportPreview();
    });

    btnExpClose?.addEventListener('click', closeExportModal);
    btnExpCancel?.addEventListener('click', closeExportModal);
    modalExport.addEventListener('click', (e) => {
      if (e.target === modalExport) closeExportModal();
    });

    btnExpGoto?.addEventListener('click', () => {
      const y = selExpYear?.value || String(currYear);
      const m = selExpMonth?.value || String(currMonth);
      sessionStorage.setItem('keiro_nav_year', y);
      sessionStorage.setItem('keiro_nav_month', m);
      closeExportModal();
      navigate('/registro-horas');
    });

    btnExpConfirm?.addEventListener('click', async () => {
      const y = parseInt(selExpYear?.value) || currYear;
      const m = parseInt(selExpMonth?.value) || currMonth;
      btnExpConfirm.disabled = true;
      btnExpConfirm.textContent = t('exportModal.generating');

      let printWin = null;
      try {
        printWin = window.open('about:blank', '_blank');
        if (printWin) {
          const isDarkPopup = document.documentElement.classList.contains('dark') || document.documentElement.getAttribute('data-theme') === 'dark';
          const bgPopup = isDarkPopup
            ? 'linear-gradient(135deg,#061428 0%,#0d2140 50%,#081222 100%)'
            : 'linear-gradient(135deg,#cfe6fa 0%,#ebf5ff 50%,#bfddf5 100%)';
          const cardPopup = isDarkPopup
            ? 'background:rgba(22,28,40,0.62);border:1px solid rgba(255,255,255,0.14);color:#f8fafc;'
            : 'background:rgba(255,255,255,0.68);border:1px solid rgba(255,255,255,0.78);color:#0f172a;';
          const mutedPopup = isDarkPopup ? '#cbd5e1' : '#334155';
          const htmlLang = LOCALE_META[getLocale()]?.htmlLang || 'pt-BR';
          printWin.document.write(`<!DOCTYPE html><html lang="${htmlLang}"><head><title>${t('exportModal.generating')}</title></head><body style="font-family:'Plus Jakarta Sans','DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:${bgPopup};"><div style="text-align:center;padding:28px 36px;border-radius:24px;backdrop-filter:blur(22px) saturate(190%);-webkit-backdrop-filter:blur(22px) saturate(190%);box-shadow:0 24px 60px -16px rgba(10,28,60,0.22);${cardPopup}"><div style="font-size:26px;margin-bottom:12px;">⏳</div><div style="font-size:16px;font-weight:600;margin-bottom:6px;letter-spacing:-0.015em;">${t('exportModal.popupTitle')}</div><div style="font-size:13px;color:${mutedPopup};">${t('exportModal.popupSubtitle')}</div></div></body></html>`);
          printWin.document.close();
        }
      } catch (e) { }

      try {
        let exportCicloDiaInicio = activeExportCicloDiaInicio;
        let exportBounds = (activeExportKey === `${y}-${m}` && activeExportBounds) ? activeExportBounds : null;
        if (!exportBounds) {
          const { data: { user } } = await supabase.auth.getUser();
          exportCicloDiaInicio = await resolveUserCicloDiaInicio(user);
          if (user) {
            const { data: res, error: resError } = await supabase
              .from('resumo_mensal')
              .select('periodo_inicio, periodo_fim')
              .eq('usuario_id', user.id)
              .eq('ano', y)
              .eq('mes', m)
              .maybeSingle();
            exportBounds = (!resError && res)
              ? resolveSavedPeriodBounds(res, y, m)
              : getCycleBounds(y, m, exportCicloDiaInicio);
          } else {
            exportBounds = getCycleBounds(y, m, exportCicloDiaInicio);
          }
        }
        await exportarMesPDF({
          ano: y,
          mes: m,
          periodoInicio: exportBounds.inicio,
          periodoFim: exportBounds.fim,
          cicloDiaInicio: exportCicloDiaInicio,
          targetWindow: printWin
        });
        modalExport.style.display = 'none';
      } catch (err) {
        if (printWin && !printWin.closed) printWin.close();
        console.error('Erro ao exportar PDF:', err);
        alert(t('exportModal.exportError') + (err.message || err));
      } finally {
        btnExpConfirm.disabled = false;
        btnExpConfirm.innerHTML = `
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
          ${t('exportModal.exportPdf')}
        `;
      }
    });
  }
}
