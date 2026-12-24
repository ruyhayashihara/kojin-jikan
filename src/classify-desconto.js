/**
 * Módulo de classificação de descontos → categorias NTA
 * Abordagem híbrida: 1) Regras por palavras-chave  2) Fallback localizado
 *
 * Alinhado com `NTA_EXPENSE_ACCOUNTS` de `./tax/rules-jp.js` (single source of truth).
 *
 * NOTA DE RECONCILIAÇÃO (não dupla contagem):
 * Itens sincronizados de `desconto_mensal` para `despesa` devem carregar
 * `source: 'desconto_mensal'` (helper `buildDescontoDespesaMeta`), para que
 * `src/tax/income-tax-engine.js` e a UI de despesas identifiquem claramente a origem
 * e nunca subtraiam o mesmo desconto da folha duas vezes.
 */

import { getLocale } from './i18n.js';
import { getNtaCategories } from './ai-receipt.js';
import { NTA_EXPENSE_ACCOUNT_MAP, classifyReceiptRuleBased } from './tax/rules-jp.js';

export const DESCONTO_EXPENSE_SOURCE = 'desconto_mensal';

// Mapeamento de palavras-chave (JP, PT, EN, ES) → código de categoria NTA
const KEYWORD_MAP = [
    // 01 - 租税公課 (Impostos e taxas públicas)
    {
        keywords: [
            '所得税', '住民税', '源泉徴収', '固定資産税', '事業税', '印紙税', '消費税', '税金',
            'imposto', 'taxa', 'tributo', 'irpf', 'tax', 'withholding', 'impuesto', 'retención',
        ],
        code: '01',
    },

    // 02 - 荷造運賃 (Embalagem e frete)
    {
        keywords: [
            '送料', '運賃', '配送', '荷造', '宅配', '郵便',
            'frete', 'envio', 'embalagem', 'correio', 'shipping', 'freight', 'postage', 'envío', 'paquetería',
        ],
        code: '02',
    },

    // 03 - 水道光熱費 (Água, luz e gás)
    {
        keywords: [
            '電気', '水道', 'ガス', '光熱', '電力', '上下水道',
            'água', 'agua', 'luz', 'energia', 'elétrica', 'gás', 'gas', 'electricity', 'water', 'utilities', 'electricidad',
        ],
        code: '03',
    },

    // 04 - 旅費交通費 (Transporte e viagens)
    {
        keywords: [
            '交通', '電車', 'バス', 'タクシー', '新幹線', '飛行機', '通勤', '定期', '旅費', 'suica', 'pasmo', 'icoca',
            'transporte', 'passagem', 'trem', 'ônibus', 'táxi', 'viagem', 'combustível', 'pedágio',
            'transport', 'train', 'bus', 'taxi', 'travel', 'commute', 'viaje', 'autobús',
        ],
        code: '04',
    },

    // 05 - 通信費 (Comunicação)
    {
        keywords: [
            '通信', '電話', 'インターネット', 'wifi', '携帯', 'スマホ', 'ネット', 'サーバー', 'ドメイン',
            'telefone', 'celular', 'internet', 'comunicação', 'phone', 'mobile', 'telecom', 'teléfono', 'comunicación',
        ],
        code: '05',
    },

    // 06 - 広告宣伝費 (Publicidade)
    {
        keywords: [
            '広告', '宣伝', 'マーケティング', 'pr', '販促', 'チラシ', 'ポスター',
            'publicidade', 'anúncio', 'marketing', 'propaganda', 'advertising', 'ads', 'publicidad',
        ],
        code: '06',
    },

    // 07 - 接待交際費 (Entretenimento profissional)
    {
        keywords: [
            '接待', '交際', '会食', '飲み会', '贈答', 'お中元', 'お歳暮', 'ギフト',
            'confraternização', 'presente', 'brinde', 'entertainment', 'gift', 'representación', 'regalo',
        ],
        code: '07',
    },

    // 08 - 損害保険料 (Seguros)
    {
        keywords: [
            '保険', '社会保険', '労災保険', '雇用保険', '健康保険', '厚生年金', '国民年金', '国民健康', '生命保険', '損害保険', '火災保険', '賠償保険',
            'seguro', 'shakai hoken', 'rousai', 'kenko hoken', 'nenkin', 'previdência', 'pensão',
            'insurance', 'pension', 'social security', 'pensión', 'seguro social',
        ],
        code: '08',
    },

    // 09 - 修繕費 (Reparos e manutenção)
    {
        keywords: [
            '修繕', '修理', 'メンテナンス', '補修', '改修',
            'reparo', 'manutenção', 'conserto', 'repair', 'maintenance', 'reparación', 'mantenimiento',
        ],
        code: '09',
    },

    // 10 - 消耗品費 (Material de consumo)
    {
        keywords: [
            '消耗品', '文房具', '事務用品', 'コピー用紙', 'インク', 'トナー', 'usb', 'ケーブル',
            'material', 'papelaria', 'suprimento', 'epi', 'uniforme', 'luva', 'bota', 'ferramenta',
            'supplies', 'consumables', 'stationery', 'uniform', 'tools', 'suministros', 'papelería', 'herramienta',
        ],
        code: '10',
    },

    // 11 - 減価償却費 (Depreciação)
    {
        keywords: [
            '減価償却', '償却', 'パソコン購入', 'pc購入', '設備',
            'depreciação', 'equipamento', 'depreciation', 'equipment', 'depreciación', 'equipo',
        ],
        code: '11',
    },

    // 12 - 給料賃金 (Salários pagos)
    {
        keywords: [
            '給料', '賃金', '給与', 'アルバイト', 'パート', '人件費',
            'salário', 'pagamento', 'folha', 'salary', 'wages', 'payroll', 'salario', 'nómina',
        ],
        code: '12',
    },

    // 13 - 外注工賃 (Serviços terceirizados)
    {
        keywords: [
            '外注', '業務委託', '委託費', 'フリーランス', '下請',
            'terceirizado', 'freelance', 'outsourcing', 'contractor', 'subcontratado',
        ],
        code: '13',
    },

    // 14 - 地代家賃 (Aluguel)
    {
        keywords: [
            '家賃', '賃貸', '地代', 'オフィス', '事務所', 'レンタル', 'コワーキング',
            'aluguel', 'moradia', 'apartamento', 'quarto', 'dormitório', 'escritório',
            'rent', 'housing', 'apartment', 'dormitory', 'office', 'alquiler', 'vivienda', 'oficina',
        ],
        code: '14',
    },

    // 15 - 利子割引料 (Juros financeiros)
    {
        keywords: [
            '利子', '利息', '金利', 'ローン', '借入', '割引',
            'juros', 'empréstimo', 'financiamento', 'interest', 'loan', 'intereses', 'préstamo',
        ],
        code: '15',
    },

    // 16 - 雑費 (Despesas diversas) — fallback
    {
        keywords: [
            '雑費', 'その他', '雑',
            'diversos', 'outros', 'outras', 'misc', 'miscellaneous', 'other', 'varios', 'otros',
        ],
        code: '16',
    },
];

function enrichWithNtaAccount(cat, descricao, method, confidence) {
    const account = NTA_EXPENSE_ACCOUNT_MAP[cat.code] || NTA_EXPENSE_ACCOUNT_MAP['16'];
    const rule = classifyReceiptRuleBased({
        descricao,
        categoryCode: cat.code,
    });

    const deductibleStatus = rule.matched && rule.deductibleStatus
        ? rule.deductibleStatus
        : (account?.defaultDeductible || 'needs_review');

    return {
        ...cat,
        nome: account?.jp || cat.nome,
        campo: `expenses_${cat.code}`,
        method,
        confidence,
        // Metadados alinhados com rules-jp.js e reconciliação de folha
        source: DESCONTO_EXPENSE_SOURCE,
        taxClass: account?.taxClass || 'taxable',
        apportionmentCommon: Boolean(account?.apportionmentCommon),
        deductibleStatus,
        personalDeductionHint: rule.personalDeductionHint || null,
        riskFlag: rule.riskFlag || null,
        reconcileNoDoubleCount: true,
    };
}

/**
 * Helper para anexar metadados de origem/reconciliação em payloads de `despesa`
 * criados a partir de `desconto_mensal` (evita dupla contagem no income-tax-engine).
 *
 * @param {object} category - Retorno de `classifyDesconto` / `classifyByKeywords`
 * @param {object} [overrides] - Campos extras opcionais
 * @returns {{ source: string, deductible_status: string, campo_formulario: string }}
 */
export function buildDescontoDespesaMeta(category = {}, overrides = {}) {
    const code = String(category.code || '16').padStart(2, '0');
    const account = NTA_EXPENSE_ACCOUNT_MAP[code] || NTA_EXPENSE_ACCOUNT_MAP['16'];
    return {
        source: DESCONTO_EXPENSE_SOURCE,
        deductible_status: category.deductibleStatus || account?.defaultDeductible || 'needs_review',
        campo_formulario: category.campo || `expenses_${code}`,
        ...overrides,
    };
}

/**
 * Classifica uma descrição de desconto usando palavras-chave
 * @param {string} descricao - Descrição do desconto (ex: "社会保険", "Aluguel")
 * @param {string} [locale] - Idioma ativo
 * @returns {object | null}
 */
export function classifyByKeywords(descricao, locale = getLocale()) {
    if (!descricao || descricao.trim() === '') return null;

    const text = descricao.toLowerCase().trim();
    const cats = getNtaCategories(locale);

    for (const rule of KEYWORD_MAP) {
        for (const keyword of rule.keywords) {
            if (text.includes(keyword.toLowerCase())) {
                const cat = cats.find(c => c.code === rule.code);
                if (cat) {
                    return enrichWithNtaAccount(cat, descricao, 'keyword', 0.9);
                }
            }
        }
    }

    return null;
}

/**
 * Classificação híbrida: regras primeiro, depois fallback localizado (categoria 16)
 * @param {string} descricao - Descrição do desconto
 * @param {string} [locale] - Idioma ativo
 * @returns {Promise<object>}
 */
export async function classifyDesconto(descricao, locale = getLocale()) {
    const keywordResult = classifyByKeywords(descricao, locale);
    if (keywordResult) {
        console.log(`[classify] Keyword match: "${descricao}" → ${keywordResult.code} ${keywordResult.label}`);
        return keywordResult;
    }

    const cats = getNtaCategories(locale);
    const fallback = cats.find(c => c.code === '16') || cats[cats.length - 1];
    console.log(`[classify] No keyword match for "${descricao}", defaulting to 16 (${fallback.label})`);
    return enrichWithNtaAccount(fallback, descricao, 'fallback', 0.3);
}
