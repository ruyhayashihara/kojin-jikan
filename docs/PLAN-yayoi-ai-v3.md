# PLAN — マイ個人 V3: Contabilidade IA Estilo やよいの青色申告 27

> **Branch:** `redesign-v3` (base: `redesign-v2 @ cdb5a74`)
> **Modo:** PLANNING ONLY (nenhum código escrito neste documento)
> **Project Type:** **WEB / PWA** (Vite 8 + Vanilla ESM + Supabase PostgreSQL/Storage + Gemini Flash auto-discovery)
> **Aviso legal obrigatório:** Este app é ferramenta de apoio à organização contábil e **não substitui** o parecer vinculativo de um 税理士 certificado nem a transmissão oficial assinada via e-Tax / マイナポータル.

---

## 1. Overview & Decisões Alinhadas

Transformar o **マイ個人** (que já possui motor fiscal FY2026, OCR de recibos com compressão mobile, controle de ativos fixos, imposto de consumo e 4 idiomas) em uma plataforma web/PWA inspirada nos pilares do **やよいの青色申告 27**, permitindo que trabalhadores autônomos (`個人事業主`) organizem uma **contabilidade em partidas dobradas (`複式簿記`) completa** sem precisar dominar `借方/貸方`.

### Decisões confirmadas pelo usuário
| Tema | Decisão |
|---|---|
| **Escopo (4 pilares)** | ① `複式簿記` (`仕訳帳` / `総勘定元帳` / `試算表` / `貸借対照表` B/S)<br>② `AIスマート取引取込` (CSV bancos/cartões JP + aprendizado por loja)<br>③ `優良な電子帳簿保存` (`訂正・削除履歴` imutável + estorno + opt-in anual ¥750k)<br>④ `かんたん取引入力` + `確定申告ナビ` (wizard sem `借方/貸方` + auditoria IA de anomalias) |
| **Experiência** | **Full Web / PWA** (desktop + mobile instalável na tela inicial, sem instalador Windows) |
| **Integração com base atual** | **Híbrido retrocompatível:** mantém `despesa`, `recibo`, `resumo_mensal`, `desconto_mensal` e `fixed_assets` gerando `journal_entries` (`仕訳`) automaticamente em segundo plano |
| **Prioridade fiscal** | **FY2026 (`令和8年分`) primeiro**, com chave opt-in de **`優良な電子帳簿保存`** preparada para **FY2027 (`令和9年分`, dedução de ¥750.000)** |

---

## 2. Success Criteria (Mensuráveis)

1. **Integridade contábil (`複式簿記`):** 100% das `journal_entries` lançadas satisfazem `Σ 借方 === Σ 貸方` (`diff === 0`) e geram `貸借対照表 (B/S)` balanceado (`資産 === 負債 + 純資産 + 事業所得`).
2. **Retrocompatibilidade sem dupla contagem:** sincronizar `despesa`, `recibo`, `resumo_mensal`, `desconto_mensal` e `fixed_assets` é **idempotente** (`UNIQUE (usuario_id, source_table, source_id)`).
3. **`優良な電子帳簿保存` (opt-in FY2027):** quando ativado para o ano fiscal, nenhuma linha de `journal_entries` pode ser apagada ou sobrescrita silenciosamente — toda correção gera par de estorno (**赤黒訂正仕訳**) + registro imutável em `journal_audit_log`.
4. **AIスマート取引取込:** importar CSV de banco/cartão japonês (Shift-JIS ou UTF-8), deduplicar por hash SHA-256, sugerir conta via `merchant_rules` (aprendizado local/DB) → fallback Gemini Flash → confirmar em lote para gerar `仕訳`.
5. **UX para leigos (`かんたん取引入力`):** registrar receita, despesa, transferência ou retirada pessoal em ≤ 3 campos sem ver `借方/貸方`, com modo avançado (`振替伝票`) opcional.
6. **PWA & Mobile:** instalável (`manifest.webmanifest` + Service Worker para shell offline), sem overflow horizontal em telas `≤ 640px`, preservando tema claro/escuro e opacidade legível (92–94%).
7. **Conformidade de repositório:** 4 idiomas (`pt`, `jp`, `en`, `es`) com paridade de chaves, zero hex roxo/violeta, `escapeHtml()` em toda saída dinâmica, `valor_dedutivel = 0` estrito, `npm run build` exit 0.

### Non-Goals (fora do escopo imediato da V3 core)
- Assinatura eletrônica direta com cartão My Number / IC reader (usuário importa ou envia no site oficial e-Tax / マイナポータル).
- Open Banking OAuth direto com bancos japoneses (Zengin/API bancária paga); V3 usa **importação CSV/OFX** (segura, gratuita e universal).
- Substituição de parecer de `税理士` ou entrega automática sem revisão humana.

---

## 3. Arquitetura de Fluxo de Dados

```mermaid
flowchart LR
  subgraph Input["Entradas (compatíveis com V2)"]
    A["Registro de Horas<br/>(resumo_mensal / desconto_mensal)"]
    B["Recibos OCR<br/>(recibo + Storage)"]
    C["Despesas Manuais<br/>(despesa)"]
    D["Ativos Fixos<br/>(fixed_assets)"]
    E["AIスマート取引取込<br/>(CSV Banco/Cartão JP)"]
    F["かんたん取引入力<br/>(Wizard sem 借方/貸方)"]
  end

  subgraph Bridge["Camada de Sincronização & IA"]
    G["ledger-sync.js<br/>(idempotente: source_table + source_id)"]
    H["smart-import.js + Gemini<br/>(merchant_rules + SHA-256 dedup)"]
  end

  subgraph Core["Núcleo 複式簿記 & 電帳法"]
    J["journal_entries + journal_lines<br/>(Σ借方 = Σ貸方)"]
    K["journal_audit_log<br/>(imutável / 赤黒訂正)"]
    L["opening_balances +<br/>apportionment_rules"]
  end

  subgraph Reports["Saídas & 確定申告ナビ"]
    M["仕訳帳 / 総勘定元帳 / 試算表"]
    N["青色申告決算書 4 páginas<br/>(P&L + 家事按分 + 償却 + B/S)"]
    O["AI Copilot de Anomalias<br/>(checklist + auditoria)"]
    P["Exportação 弥生CSV / Print A4"]
  end

  A --> G
  B --> G
  C --> G
  D --> G
  E --> H --> J
  F --> J
  G --> J
  J <--> K
  L --> N
  J --> M
  J --> N
  J --> O
  N --> P
```

---

## 4. Schema de Banco Planejado (`src/migrations/20261225_v3_yayoi_ledger.sql`)

> Todas as tabelas com **RLS por `auth.uid() = usuario_id`** e `ADD COLUMN IF NOT EXISTS` / `CREATE TABLE IF NOT EXISTS` (idempotente).

| Tabela | Finalidade | Campos-chave |
|---|---|---|
| `chart_of_accounts` | Plano de contas padrão NTA + contas `事業主貸`/`事業主借`/`元入金` + contas customizadas do usuário | `code`, `name_jp`, `account_group` (`asset\|liability\|equity\|revenue\|expense`), `normal_side` (`debit\|credit`), `default_tax_class`, `nta_line`, `is_system`, `usuario_id` (nullable p/ padrão global) |
| `fiscal_year_settings` | Controle anual estilo **Yayoi 27** (`優良な電子帳簿保存` decidido no início do ano!) | `usuario_id`, `ano_fiscal`, `excellent_electronic_books_enabled` (bool), `eb_notice_filed` (bool), `etax_enabled` (bool), `locked_at`, `opening_balance_confirmed` |
| `opening_balances` | Saldos iniciais (`期首残高`) para B/S e rolagem de `元入金` | `usuario_id`, `ano_fiscal`, `account_code`, `debit_amount`, `credit_amount` |
| `journal_entries` | Cabeçalho do `仕訳帳` | `id`, `usuario_id`, `ano_fiscal`, `entry_no` (sequencial anual), `tx_date`, `description`, `vendor_name`, `invoice_number`, `doc_type`, `source_table`, `source_id`, `status` (`draft\|posted\|reversed`), `reverses_entry_id`, `version`, `created_at`, `updated_at` — **UNIQUE parcial em `(usuario_id, source_table, source_id)` quando `status = 'posted'`** |
| `journal_lines` | Linhas `借方 / 貸方` (balanceamento estrito `ΣD = ΣC`) | `id`, `entry_id`, `line_no`, `account_code`, `side` (`debit\|credit`), `amount` (`>= 0`), `tax_class`, `tax_rate`, `tax_amount`, `credit_rate`, `apportionment_ratio`, `memo` |
| `journal_audit_log` | **Trilha imutável** (`訂正・削除履歴`, exigida p/ ¥750k FY2027) | `id`, `usuario_id`, `entry_id`, `action` (`create\|correct\|reverse\|delete_attempt_blocked\|lock_year`), `reason`, `before_snapshot` (JSONB), `after_snapshot` (JSONB), `actor_id`, `created_at` (**sem política de UPDATE/DELETE — append-only!**) |
| `merchant_rules` | Memória de aprendizado do **AIスマート取引取込** | `usuario_id`, `pattern_normalized`, `vendor_display`, `account_code`, `counter_account_code`, `tax_class`, `apportionment_ratio`, `deductible_status`, `hit_count`, `confidence`, `last_used_at` |
| `import_batches` & `imported_transactions` | Histórico de CSVs bancários/cartão + deduplicação | Batch: `id`, `filename`, `source_type` (`bank\|card\|emoney\|paypay`), `encoding`, `row_count`, `imported_count`. Row: `fingerprint_sha256` (**UNIQUE por usuário**), `tx_date`, `raw_description`, `amount`, `direction` (`in\|out`), `suggested_account_code`, `match_source` (`rule\|ai\|manual`), `status` (`pending\|approved\|ignored`), `linked_entry_id` |
| `apportionment_rules` | Regras fixas de `家事按分` por categoria + prova (Art. 45) | `usuario_id`, `ano_fiscal`, `account_code`, `ratio` (`0..1`), `basis_type` (`area_sqm\|hours\|distance_km\|other`), `basis_note`, `proof_summary` |

**Regra de rolagem de `元入金` (implementada no motor puro):**
```
翌年期首 元入金 = 当期期首 元入金 + 青色申告特別控除前の所得金額 + 期末 事業主借 − 期末 事業主貸
```

---

## 5. Estrutura de Arquivos Planejada

```
public/
  manifest.webmanifest          # Configuração PWA (マイ個人, ícones, cores sem roxo)
  sw.js                         # Service Worker leve (cache apenas de shell estático; nunca cacheia auth/Supabase)
src/
  migrations/
    20261225_v3_yayoi_ledger.sql
  ledger/                       # Módulos ESM puros (sem DOM, testáveis via Node)
    chart-of-accounts.js        # Plano padrão NTA (incl. 17/18 + 事業主貸/借/元入金 + 現金/普通預金/売掛金/買掛金/未払金)
    journal-engine.js           # Criação, validação ΣD=ΣC, estorno 赤黒訂正 e hash de integridade
    ledger-reports.js           # 仕訳帳, 総勘定元帳, 試算表, P&L, B/S (貸借対照表) e rolagem 元入金
    ledger-sync.js              # Ponte idempotente: despesa / recibo / resumo_mensal / desconto / fixed_assets → 仕訳
    csv-importer.js             # Parser CSV (Shift-JIS/UTF-8), presets bancos/cartões JP, SHA-256 fingerprint
    merchant-learning.js        # Normalização de lojas + regras de aprendizado AIスマート取引取込
    yayoi-export.js             # Exportação CSV formato 弥生会計インポート (25 colunas) + PDF 4 páginas
    ai-auditor.js               # Auditoria pré-declaração (regras determinísticas + resumo Gemini)
  pages/
    livro-diario.js             # かんたん取引入力 + 仕訳帳 + 総勘定元帳 + 試算表 + filtros 電帳法
    balanco.js                  # 期首残高, 家事按分 por categoria, 貸借対照表 (B/S) + comparação anual
    importar-extratos.js        # AIスマート取引取込 (upload CSV → revisão em lote → aprovar → gera 仕訳)
    declaracao-navi.js          # 確定申告ナビ (wizard guiado FY2026/2027 + checklist 優良電子帳簿 + anomalias IA)
  locales/
    ledger-i18n.js              # Chaves PT / JP / EN / ES para toda a V3 (paridade 100%)
```

---

## 6. Task Breakdown (Fases & Dependências)

### Phase 0 — Fundação de Banco & Contas (P0)
| ID | Tarefa | Agente | Skills | Dep. | INPUT → OUTPUT → VERIFY |
|---|---|---|---|---|---|
| **V3-01** | Criar `20261225_v3_yayoi_ledger.sql` (schema + RLS + trigger append-only em `journal_audit_log`) | `database-architect` | `database-design` | — | Seção 4 → migration SQL idempotente → Revisão SQL + validação de constraints/RLS |
| **V3-02** | Criar `src/ledger/chart-of-accounts.js` (todas contas `資産/負債/純資産/収益/費用` incl. `事業主貸`/`事業主借`/`元入金`) | `backend-specialist` | `clean-code` | V3-01 | `NTA_EXPENSE_ACCOUNTS` (`rules-jp.js`) → módulo ESM puro → `node --input-type=module` valida unicidade e grupos |
| **V3-03** | Criar `src/locales/ledger-i18n.js` com paridade PT/JP/EN/ES | `frontend-specialist` | `i18n-localization` | V3-02 | Labels V3 → 4 locales completos → script Node confirma contagem idêntica de chaves |

### Phase 1 — Núcleo 複式簿記 & `優良な電子帳簿保存` (P0)
| ID | Tarefa | Agente | Skills | Dep. | INPUT → OUTPUT → VERIFY |
|---|---|---|---|---|---|
| **V3-04** | Criar `src/ledger/journal-engine.js` (`validateBalanced`, `createJournalEntry`, `reverseAndCorrectEntry` 赤黒訂正, `buildAuditSnapshot`) | `backend-specialist` | `clean-code`, `testing-patterns` | V3-01, V3-02 | Lançamentos brutos → motor puro balanceado → testes Node: rejeita `ΣD ≠ ΣC`, gera par de estorno exato |
| **V3-05** | Criar `src/ledger/ledger-reports.js` (`仕訳帳`, `総勘定元帳`, `試算表`, `B/S 貸借対照表`, rolagem `元入金`, `検索要件`) | `backend-specialist` | `clean-code`, `testing-patterns` | V3-04 | `journal_entries` + `opening_balances` → relatórios exatos → testes Node: `資産 === 負債 + 元入金 + 事業所得 + 事業主借 − 事業主貸` |
| **V3-06** | Criar `src/ledger/ledger-sync.js` (ponte idempotente de `resumo_mensal`, `desconto_mensal`, `despesa`, `recibo`, `fixed_assets` → `仕訳`) | `backend-specialist` | `clean-code`, `testing-patterns` | V3-04 | Dados atuais V2 → lançamentos sincronizados 1:1 → testes Node: rodar 2× gera 0 duplicatas e mantém `valor_dedutivel = 0` |

### Phase 2 — UI: `かんたん取引入力`, `仕訳帳`, `総勘定元帳` & `貸借対照表` (P1)
| ID | Tarefa | Agente | Skills | Dep. | INPUT → OUTPUT → VERIFY |
|---|---|---|---|---|---|
| **V3-07** | Criar `src/pages/livro-diario.js` (abas: `かんたん取引入力` sem `借方/貸方`, `振替伝票` avançada, `仕訳帳` com busca `検索要件` e botão *Estornar/Corrigir*, `総勘定元帳`, `試算表`) | `frontend-specialist` | `frontend-design`, `mestre-ux-ui` | V3-03..06 | Motor contábil → página responsiva (zero-scroll mobile) + trilha visual de `訂正・削除履歴` → `node --check` + teste visual claro/escuro |
| **V3-08** | Criar `src/pages/balanco.js` (edição guiada de `期首残高`, tabela de `家事按分` por categoria com prova m²/h/km, e visualização oficial de `貸借対照表` B/S + botão *Fechar Ano / 翌年繰越*) | `frontend-specialist` | `frontend-design`, `mestre-ux-ui` | V3-05, V3-07 | `ledger-reports.js` → tela B/S balanceada em tempo real → `node --check` + validação de equilíbrio `差額 ¥0` |
| **V3-09** | Atualizar `src/router.js` e `src/sidebar.js` com novas rotas (`#/livro-diario`, `#/balanco`, `#/importar-extratos`, `#/declaracao-navi`) | `frontend-specialist` | `clean-code` | V3-07, V3-08 | Menu existente → navegação organizada (agrupada por *Contabilidade* / *Declaração*) → links funcionam desktop & mobile |

### Phase 3 — `AIスマート取引取込` (CSV Bancos/Cartões JP + Aprendizado) (P1)
| ID | Tarefa | Agente | Skills | Dep. | INPUT → OUTPUT → VERIFY |
|---|---|---|---|---|---|
| **V3-10** | Criar `src/ledger/csv-importer.js` (leitura UTF-8 e **Shift-JIS via `TextDecoder('shift-jis')`**, mapeamento de colunas automático + presets Rakuten/MUFG/SMBC/PayPay/genérico, `SHA-256` dedup) | `backend-specialist` | `clean-code`, `testing-patterns` | V3-01 | Arquivos CSV reais/sintéticos → array normalizado + fingerprint → testes Node com Shift-JIS e duplicatas |
| **V3-11** | Criar `src/ledger/merchant-learning.js` (consulta `merchant_rules` → fallback **Gemini auto-discovery** em lote com timeout 14s → salva correções do usuário como novas regras) | `backend-specialist` | `clean-code` | V3-02, V3-10 | Transações pendentes → sugestões com confiança + explicação → teste Node: 2ª ocorrência da mesma loja casa pela regra local sem chamar LLM |
| **V3-12** | Criar `src/pages/importar-extratos.js` (dropzone CSV → preview/mapeamento → tabela de revisão em lote → aprovar selecionados → cria `仕訳` + aprende regras) | `frontend-specialist` | `frontend-design`, `mestre-ux-ui` | V3-03, V3-10, V3-11 | Upload CSV → fluxo guiado de 3 etapas (Upload → Revisão IA → Lançado) → `node --check` + teste mobile |

### Phase 4 — `確定申告ナビ`, Auditoria IA & Exportação 弥生CSV / 4-pág PDF (P1)
| ID | Tarefa | Agente | Skills | Dep. | INPUT → OUTPUT → VERIFY |
|---|---|---|---|---|---|
| **V3-13** | Criar `src/ledger/ai-auditor.js` (auditoria determinística pré-declaração: B/S desequilibrado, `desconto_mensal` não conciliado, recibos sem T+13 / atrasados >7 dias úteis, `家事按分` sem prova, `優良電子帳簿` requisitos FY2027 ¥750k, compras suspeitas/duplicadas + resumo opcional Gemini) | `backend-specialist` | `clean-code` | V3-05, V3-06 | Dados completos do ano → lista de alertas com severidade (`error/warn/ok`) e link direto para correção → testes Node |
| **V3-14** | Criar `src/pages/declaracao-navi.js` (wizard estilo **Yayoi 確定申告ナビ**: ① Configurações & `優良電子帳簿` ② Sincronizar & Revisar `仕訳` ③ `家事按分` & `期末棚卸` & Ativos ④ Deduções ⑤ Auditoria IA ⑥ Exportar) + botão de ativação `優良電子帳簿` em `configuracoes.js` | `frontend-specialist` | `frontend-design`, `mestre-ux-ui` | V3-08, V3-13 | Estado anual → progresso visual em etapas + atalhos de correção → `node --check` + revisão mobile |
| **V3-15** | Criar `src/ledger/yayoi-export.js` e evoluir `src/tax/pdf-return.js` para gerar **青色申告決算書 4 páginas** (1: P&L, 2: Mensal/専従者/家事按分, 3: 減価償却費, 4: **貸借対照表 B/S**) + **CSV 25 colunas compatível com `弥生会計`** (`Shift-JIS` / `UTF-8 BOM`) | `backend-specialist` | `clean-code` | V3-05, V3-13 | Relatórios anuais → HTML A4 4 páginas (`table-layout: fixed`, `nowrap`, sem roxo) + CSV Yayoi → validação de colunas & build |

### Phase 5 — PWA Instalável & Polimento Final (P2)
| ID | Tarefa | Agente | Skills | Dep. | INPUT → OUTPUT → VERIFY |
|---|---|---|---|---|---|
| **V3-16** | Adicionar `public/manifest.webmanifest`, `public/sw.js` (shell cache apenas, exclui `/rest/`, `/auth/`, `generativelanguage.googleapis.com`) e meta tags em `index.html` + banner discreto de instalação mobile | `frontend-specialist` | `mobile-design`, `performance-profiling` | V3-09 | `index.html` + ícones `public/` → app instalável como PWA no Android/iOS → Lighthouse / DevTools manifest check |
| **V3-17** | Integrar **hook pós-salvamento opcional** em `src/pages/recibos.js` e `src/pages/despesas.js` (chama `ledger-sync` ao salvar, mantendo fallback silencioso se migration V3 não tiver rodado) | `backend-specialist` | `clean-code` | V3-06 | Save hooks existentes → sincronização automática 1:1 → zero erro em schema V2 ou V3 |

---

## 7. Módulos Contábeis Complementares (Backlog Pós-Core V3)
Ficam registrados para **V3.1** (após validar o núcleo acima):
- **`定率法` (declining-balance)** em `depreciation.js`
- **`開業費 / 繰延資産`** (amortização arbitrária Art. 50)
- **`期末棚卸` estruturada** (`原価法 / 低価法`)
- **`貸倒引当金` calculado por contas a receber** (teto `5.5% / 3.3%`, 戻入額)
- **`給与所得`** (+ mínimo `¥740k`), `不動産所得`, `雑所得` e **70 indústrias** de `個人事業税`
- **API oficial NTA Web-API** (`web-api.invoice-kohyo.nta.go.jp`, exige App ID do usuário)
- **Rascunho XML `.xtx` e-Tax** (requer validação contra schema NTA vigente)

---

## 8. Riscos & Mitigações

| Risco | Mitigação |
|---|---|
| Migration SQL V3 ainda não aplicada no Supabase quando o app abrir | Detecção `isMissingTableError` / `isMissingColumnError` com aviso claro para executar `20261225_v3_yayoi_ledger.sql` (sem quebrar V2) |
| Dupla contagem entre `despesa`, `desconto_mensal` e `journal_entries` | Índice `UNIQUE (usuario_id, source_table, source_id)` + regra estrita `source = 'desconto_mensal'` já existente |
| Perda da dedução de **¥750.000** em 2027 por edição destrutiva | Quando `excellent_electronic_books_enabled = true`, bloquear UPDATE/DELETE no cliente e no banco (trigger + RLS) e forçar **赤黒訂正仕訳** |
| CSV bancário japonês em **Shift-JIS** virar mojibake (`文字化け`) | Detecção automática UTF-8 vs Shift-JIS via `TextDecoder` com preview das 5 primeiras linhas antes da importação |
| Queda/503 na API do Gemini durante importação em lote | Priorizar `merchant_rules` (local, 0ms) → fallback Gemini usando a descoberta automática diversificada já validada (`flash-lite-latest` / `3.5-flash-lite` / `2.5-flash` com timeout 14s) |

---

## 9. Phase X — Verification Checklist (Definition of Done)

- [ ] **Migrations & RLS:** `20261225_v3_yayoi_ledger.sql` revisado (idempotente, RLS por `auth.uid()`, `journal_audit_log` append-only)
- [ ] **Unit Tests (Node ESM):** `journal-engine`, `ledger-reports` (equilíbrio B/S + rolagem `元入金`), `ledger-sync` (idempotência), `csv-importer` (Shift-JIS + dedup), `merchant-learning`, `yayoi-export`
- [ ] **i18n Parity:** `ledger-i18n.js` com 100% de paridade entre `pt`, `jp`, `en`, `es`
- [ ] **Segurança & Estilo:** zero `valor_dedutivel ||`, zero hex roxo/violeta, `escapeHtml` em toda interpolação, zero segredos no código
- [ ] **Scripts de Auditoria:** `python .agent/skills/vulnerability-scanner/scripts/security_scan.py .` e `node --check` em todos os arquivos novos/editados
- [ ] **Build:** `npm run build` exit 0
- [ ] **Teste Mobile & PWA:** `livro-diario`, `balanco`, `importar-extratos`, `declaracao-navi` testados sem scroll horizontal indesejado, tema claro/escuro legível e `manifest.webmanifest` válido
- [ ] **PDF 4 Páginas:** `table-layout: fixed`, zero quebra indevida em colunas numéricas/data em PT/JP/EN/ES
