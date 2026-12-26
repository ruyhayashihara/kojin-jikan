# Ciclo Personalizado de Folha / Ponto (`ciclo_dia_inicio`)

## Objetivo
Permitir que cada conta configure um dia de início de ciclo mensal de ponto/folha (`1..31`, com fim auto-derivado e clamp em meses curtos) nos fluxos de registro de horas, PDF, modal global de exportação e dashboard individual, preservando registros legados e mantendo apuração fiscal/contábil estritamente no ano-calendário (1 jan – 31 dez).

## Decisões Confirmadas

| ID | Tema | Decisão |
| --- | --- | --- |
| A1 | Modelo de entrada | Campo único `ciclo_dia_inicio` (`1..31`), com dia final auto-derivado para evitar lacunas/sobreposições (ex.: `21` → fim `20`). Padrão para usuários existentes: `1` (mês-calendário `1..último dia`). |
| A2 | Rótulo do mês de referência | **Mês de INÍCIO**: `2025-12-21` a `2026-01-20` é rotulado como **Dezembro 2025** (`ano=2025, mes=12`), nunca mês de fechamento. |
| A3 | Meses curtos (`29/30/31`) | Clamp automático para o último dia do mês (`末日締め`) quando o dia escolhido não existe (ex.: fev `28/29`, meses de `30` dias). |
| A4 | Escopo **IN** | Novo helper de ciclo, migração SQL + `configuracoes.js`, helpers usados por `registro-horas` em `mock-data.js`, `registro-horas.js`, `pdf-export.js`, `sidebar.js` (modal global), `dashboard.js` e i18n 4 idiomas (`pt`, `jp`, `en`, `es`). |
| A4 | Escopo **OUT** | **Não alterar**: `gestor-dashboard.js`, `historico.js`, lógica de data de `syncDescontoToDespesa`, `ledger-sync.js`, `despesas.js`, `recibos.js`. |
| A5 | Granularidade | Uma configuração por conta em `perfil_usuario`; no modo gestor aplica-se à equipe inteira (sem override em `trabalhador`). |
| A6 | Efeito retroativo | **Apenas daqui para frente**: preservar `resumo_mensal` / `desconto_mensal` já salvos, gravando `periodo_inicio` e `periodo_fim` (`DATE`) em registros novos/atualizados. Linhas antigas com `NULL` são tratadas como mês-calendário legado (`1..último dia`). |
| A7 | Impostos / Contabilidade | `declaracao`, `declaracao-navi`, `balanco`, `livro-diario`, `tax/*`, `ledger/*` permanecem no ano-calendário (`01/01–31/12`). Na virada de ano, a atribuição fiscal/tributária DEVE usar `registro_diario.data` real, não `resumo_mensal.(ano, mes)`. |

## Tarefas

- [ ] **1. Criar helper puro de ciclo** (`src/cycle-utils.js`, novo módulo ESM sem dependências):
  - Expor `normalizeCicloDiaInicio(v)`, `readCicloDiaInicio(dbPerfil, userId)` (lê `dbPerfil.ciclo_dia_inicio` com fallback para `localStorage` em `keiro_tax_profile_${userId}`, evitando dependência circular com `configuracoes.js`), `getDaysInMonthUTC(ano, mes)`, `getCycleBounds(ano, mes, cicloDiaInicio)`, `getCycleForDate(dateStr, cicloDiaInicio)`, `listCycleDates(inicio, fim)`, `formatCycleRange(inicio, fim, locale)` e `resolveSavedPeriodBounds(row, fallbackAno, fallbackMes)`.
  - Verify: importar via `node --input-type=module` e validar todos os casos de borda listados na seção de verificação.
- [ ] **2. Criar migração SQL idempotente e sincronizar schema**:
  - Nova migração `src/migrations/20261226_custom_payroll_cycle.sql` + espelho em `supabase/migration.sql`:
    - `perfil_usuario` (`L10-23`): adicionar `ciclo_dia_inicio INTEGER NOT NULL DEFAULT 1 CHECK (ciclo_dia_inicio BETWEEN 1 AND 31)`.
    - `resumo_mensal` (`L143-144`) e `desconto_mensal` (`L110-111`): adicionar `periodo_inicio DATE NULL` e `periodo_fim DATE NULL` (sem backfill; `NULL` = legado).
  - Verify: executar SQL duas vezes sem erro; confirmar `DEFAULT 1` em contas existentes e `NULL` em `resumo_mensal`/`desconto_mensal` legados.
- [ ] **3. Configuração do ciclo + fallback `localStorage`** (`src/pages/configuracoes.js`, `src/mock-data.js`):
  - Em `configuracoes.js` (`L11`, `L13-24`, `L34-89`, `L185-242`, `L534-592`): adicionar input numérico/select `ciclo_dia_inicio` (`1..31`) com prévia dinâmica do ciclo atual (ex.: `21 → fim 20`) e aviso de clamp em meses curtos.
  - Reutilizar `isMissingColumnError()` (`L84-89`) + `EXTENDED_TAX_PROFILE_KEYS` (`L13-24`) / `mergeTaxProfile()` (`L63-74`) para gravação/leitura interna em `configuracoes.js` sob `keiro_tax_profile_${userId}` (`L11`) caso a coluna ainda não esteja migrada (demais páginas devem usar `readCicloDiaInicio()` de `src/cycle-utils.js`, pois `mergeTaxProfile`/`readLocalTaxProfile` não são exportados e `configuracoes.js:4` já importa `src/sidebar.js`); limpar corretamente em deleção de conta (`L669-680`) e preservar/limpar conforme padrão em `clearAllLocalUserData` (`mock-data.js:595-618`).
  - Verify: salvar com coluna presente persiste em `perfil_usuario`; simulando `PGRST204`/`42703`, cai para `localStorage` e mantém valor após reload.
- [ ] **4. Atualizar helpers de consulta por intervalo em `src/mock-data.js`**:
  - `getRegistrosForWorkerMonth()` (`L738-767`): aceitar parâmetro opcional `{ inicio, fim }` (padrão retrocompatível = mês-calendário) e trocar `.eq('ano', year).eq('mes', month)` (`L748-749`) por `.gte('data', inicio).lte('data', fim)`; no fallback local (`L758-761`), trocar `r.data.startsWith('YYYY-MM')` por `r.data >= inicio && r.data <= fim`.
  - Não alterar a assinatura padrão de `getAllRegistrosForMonthEquipe()` (`L773-805`) usada por `gestor-dashboard.js` (fora de escopo).
  - Ajustar `generateYearRecordsForWorker()` (`L445-545`) apenas se necessário para gerar dados de teste cobrindo ciclos deslocados (sem quebrar uso atual em `L452, L458, L521`).
  - Verify: com ciclo `21..20`, registros de `2025-12-21` e `2026-01-20` retornam juntos; `2025-12-20` e `2026-01-21` ficam de fora.
- [ ] **5. Adaptar grade, queries e gravação em `src/pages/registro-horas.js`**:
  - Carregar `ciclo_dia_inicio` via `readCicloDiaInicio(dbPerfil, userId)` (`src/cycle-utils.js`, sem importar `configuracoes.js`). Na inicialização (`L194-201`), sem `keiro_nav_month`/`keiro_nav_year`, usar `getCycleForDate(hoje, cicloDiaInicio)`.
  - Substituir `getDaysInMonth` (`L35-37`) e o loop `1..daysInMonth` (`L626-627`) por `listCycleDates(inicio, fim)`. Precedência dos limites da grade (A6): **modo gestor** (`loadResumo()` em `L295-299` pula o Supabase) usa sempre `getCycleBounds(ano, mes, cicloDiaInicio)`; **modo individual** usa `resolveSavedPeriodBounds` se existir linha `resumo_mensal` salva para `(ano, mes)`, caso contrário `getCycleBounds` (mesmo que exista apenas `desconto_mensal` legado com `NULL`).
  - `loadRegistros()` (`L250-283`): consultar `registro_diario` por `.gte('data', inicio).lte('data', fim)` (nunca pelas colunas geradas `ano`/`mes` de `supabase/migration.sql:75-76`) e passar `{ inicio, fim }` a `getRegistrosForWorkerMonth`.
  - **Trocar chave de `registros` de inteiro de dia (`L257, L279`) para string `YYYY-MM-DD`**; atualizar `id="row-${dateStr}"` (`L674`), `openModalForDay(dateStr)` (`L1155-1158`), delete (`L1228`) e save (`L1267-1339`).
  - `saveResumo()` (`L343-387`) e `saveDesconto()` (`L431-462`): gravar `periodo_inicio` e `periodo_fim` explícitos mantendo `(ano, mes)` como mês de início (A2). **Não alterar** `syncDescontoToDespesa()` (`L478-538`).
  - Atualizar `periodHeading` (`L707-717, L763-775, L998-1006`) e passagem para `exportarMesPDF` (`L1060-1068`) com `{ periodoInicio, periodoFim, cicloDiaInicio, registros }`.
  - Verify: no ciclo `2025-12-21..2026-01-20`, editar `2025-12-21` e `2026-01-20` sem colisão de chave; confirmar `periodo_inicio`/`periodo_fim` gravados em `resumo_mensal` e `desconto_mensal`; confirmar que registro antigo com `NULL` continua exibido como `1..último dia`.
- [ ] **6. Adaptar exportação PDF em `src/pdf-export.js`**:
  - Receber `periodoInicio`, `periodoFim` e `cicloDiaInicio` (com fallback para `resolveSavedPeriodBounds`).
  - Consultas `registro_diario` (`L101-105`): filtrar por `.gte('data', periodoInicio).lte('data', periodoFim)`. Consultas `desconto_mensal` (`L124-128`) e `resumo_mensal` (`L139-143`): manter `(ano, mes)` e respeitar snapshot `periodo_inicio`/`periodo_fim`.
  - Trocar `mapRegistros[d]` (`L108-109`) para chave `YYYY-MM-DD` (em sincronia com `registro-horas.js`) e substituir `daysInMonth` / `for (d = 1..daysInMonth)` (`L152, L163-164`) por `listCycleDates(periodoInicio, periodoFim)`.
  - Exibir intervalo de datas junto ao rótulo do mês de início em `periodFormatted` (`L280`), `<title>`/filename (`L336`) e meta/toolbar (`L593, L612`).
  - Verify: PDF de `2025-12` com início `21` lista exatamente 31 linhas (`2025-12-21` a `2026-01-20`), sem colisão e com rótulo + intervalo corretos.
- [ ] **7. Adaptar modal global de exportação em `src/sidebar.js`**:
  - No modal (`L346-402`, selects `export-sel-year` `L360` e `export-sel-month` `L364`), carregar `ciclo_dia_inicio` via `readCicloDiaInicio(dbPerfil, userId)` (`src/cycle-utils.js`, sem dependência circular com `configuracoes.js`) e exibir o intervalo do período selecionado no preview (`export-preview-card`).
  - Em `L647-648, L694-699, L710-714`: resolver `bounds` via snapshot de `resumo_mensal` (ou `getCycleBounds` se não houver resumo) e trocar o fallback de `registro_diario` de `.eq('ano', y).eq('mes', m)` para `.gte('data', inicio).lte('data', fim)`.
  - Ao abrir/exportar (`L771-772, L802`), enviar `periodoInicio`/`periodoFim`/`cicloDiaInicio` para `exportarMesPDF`.
  - Verify: selecionar `2025-12` no modal global mostra `2025-12-21 – 2026-01-20`, prévia bate com `registro-horas.js` e PDF gerado é idêntico ao botão interno.
- [ ] **8. Adaptar dashboard individual em `src/pages/dashboard.js`**:
  - Carregar `ciclo_dia_inicio` via `readCicloDiaInicio(dbPerfil, userId)` (`src/cycle-utils.js`) e calcular ciclo atual (`currentCycleYear`, `currentCycleMonth`) com `getCycleForDate(hoje, cicloDiaInicio)` (`L36-40`).
  - **Separar ano fiscal vs ano do ciclo**: manter `showKakuteiAlert` (`L41`) e `kakuteiBody` (`L135`, `{ year: currentYear }`) no ano-calendário `currentYear`.
  - Consultar `resumo_mensal` (`L46-52`) por `ano = currentCycleYear`; popular `monthData[1..12]` (`L56-74`) usando `cm = monthData[currentCycleMonth]` e exibir o intervalo salvo (`resolveSavedPeriodBounds`) no card de ciclo atual, subtítulo (`L142` com `currentCycleYear`) e linhas da tabela anual (`L81-121, L194, L202, L210, L218, L223, L230`).
  - No clique em `.summary-row` (`L293-300`), gravar `keiro_nav_year` com `String(currentCycleYear)` (`L298`) em vez de `currentYear` (evita que em `2026-01-10` com ciclo `21` clicar em Dezembro abra `2026-12` em vez de `2025-12`).
  - Verify: em `2026-01-10` com ciclo `21`, alerta Kakutei usa `2026`, card "Ciclo atual" destaca **Dezembro 2025** (`2025-12-21 – 2026-01-20`) e clique abre `2025-12` em `/registro-horas`.
- [ ] **9. Internacionalização (4 idiomas) e conformidade `DESIGN.md`**:
  - Adicionar chaves sincronizadas em `pt`, `jp`, `en`, `es`:
    - `src/locales/ops-i18n.js` (`configuracoes`, `registroHoras`; `pt L373`, `jp L793`, `en L1213`, `es L1633`).
    - `src/i18n.js` (`exportModal L95/387/679/971`, `dashboard L133/425/717/1009`).
    - `src/locales/gestor-i18n.js` (`pdfExport`; `pt L1064-1070`, `jp L1482-1483`, `en L1896`, `es L2308-2309`).
  - Regras `DESIGN.md`: **sem roxo/magenta** (`L239`), `tabular-nums` em datas/horas/valores `¥` (`L155, L233`), manter termos japoneses em kanji junto ao idioma (`締め日` / `末日締め` / `対象期間`, `L157, L234`), colapsar grids `>2` colunas para 1 coluna em `≤600px` (`L166-168, L236`).
  - Verify: alternar `pt` → `jp` → `en` → `es` em `configuracoes`, `registro-horas`, modal global e `dashboard` sem chaves faltantes ou overflow em `375px`.
- [ ] **10. Verificação final (testes unitários + fluxos manuais + checagem A7)**:
  - Rodar checks unitários de `src/cycle-utils.js` (abaixo) + `npm run build` + fluxos manuais no navegador.
  - Confirmar em revisão que nenhum módulo fora de escopo foi tocado e que a nota A7 de atribuição fiscal por `registro_diario.data` está documentada para os módulos `declaracao.js`/`declaracao-navi.js`/`income-tax-engine.js`.

## Regras de Borda e Contratos Técnicos

- **Fórmula de clamp (UTC, sem DST/fuso, zero lacunas/sobreposições)**:
  ```js
  // startOfCycle(ano, mes, inicio): YYYY-MM-DD com d = Math.min(inicio, daysInMonthUTC(ano, mes))
  // endOfCycle(ano, mes, inicio):   addDaysUTC(startOfCycle(nextAno, nextMes, inicio), -1)
  // getCycleForDate(dateStr, inicio): se dateStr >= startOfCycle(Y, M, inicio) -> (Y, M), senão (prevY, prevM)
  ```
  Validações-chave:
  - `inicio=1`, `2026-02` → `2026-02-01..2026-02-28` (`2024-02` → `..2024-02-29`).
  - `inicio=21`, `2025-12` → `2025-12-21..2026-01-20` (rótulo: **Dezembro 2025**).
  - `inicio=31`, `2026-01` → `2026-01-31..2026-02-27`; `2026-02` → `2026-02-28..2026-03-30`; `2024-01` → `2024-01-31..2024-02-28`; `2024-02` → `2024-02-29..2024-03-30`.
  - `inicio=30`, `2026-02` → `2026-02-28..2026-03-29`; `2026-04` → `2026-04-30..2026-05-29`.
- **Chave `YYYY-MM-DD` (anti-colisão)**: `registro-horas.js` (`L257, L279`) e `pdf-export.js` (`L108-109`) hoje usam dia inteiro (`1..31`); em ciclo cruzando dois meses há dias repetidos se ambos existirem — por isso ambos DEVEM usar `YYYY-MM-DD` em lockstep.
- **Queries em `registro_diario`**: `supabase/migration.sql:75-76` define `mes`/`ano` como colunas `GENERATED ALWAYS AS (EXTRACT(... FROM data)) STORED` (sempre mês/ano-calendário). Toda leitura de ciclo deve usar `.gte('data', inicio).lte('data', fim)`.
- **Snapshot A6**: `resumo_mensal` / `desconto_mensal` gravam `periodo_inicio` e `periodo_fim` (`DATE`) no momento de salvar. Leitura: se ambos forem `NOT NULL`, usar esse intervalo exato; se `NULL`, usar mês-calendário (`YYYY-MM-01..YYYY-MM-<últimoDia>`).
- **Virada de ano fiscal A7 (importante)**: `src/pages/declaracao.js:281-287`, `src/pages/declaracao-navi.js:535-544` e `src/tax/income-tax-engine.js:81-106` hoje consultam `resumo_mensal`/`desconto_mensal`/`registro_diario` por `.eq('ano', selectedYear)`. Com ciclo `2025-12-21..2026-01-20` rotulado `ano=2025, mes=12`, usar `resumo_mensal.(ano, mes)` distorceria a receita de 1–20 jan no Kakutei Shinkoku. A atribuição tributária/contábil deve ler `registro_diario.data` dentro de `YYYY-01-01..YYYY-12-31` (manter `balanco.js`, `livro-diario.js`, `tax/*`, `ledger/*` estritamente em ano-calendário). Além disso, `income-tax-engine.js:81-106` prioriza `resumo_mensal` sempre que `resumos.length > 0` e só cai para `registro_diario` quando vazio — como `registro_diario` não guarda `valor_hora` diário nem adicionais em `¥` (apenas horas e `valor_diario`), o ajuste futuro de A7 também precisa definir a regra de taxa/adicionais ao recompor receita por `registro_diario.data`.

## Verificação

1. **Testes unitários (`src/cycle-utils.js`)** via `node`:
   - `inicio=1` (mês comum, fev comum `2026-02`, fev bissexto `2024-02`, dez→jan).
   - `inicio=21` (`2025-12` → `2025-12-21..2026-01-20`; `getCycleForDate('2026-01-05', 21)` → `{ano:2025, mes:12}`; `getCycleForDate('2026-01-21', 21)` → `{ano:2026, mes:1}`).
   - `inicio=29`, `30`, `31` atravessando jan→fev→mar→abr em ano comum (`2026`) e bissexto (`2024`), garantindo continuidade exata (`fim(m) + 1 dia === inicio(m+1)`).
   - `resolveSavedPeriodBounds` com `periodo_inicio/fim` preenchidos vs `NULL` (fallback calendário).
2. **Fluxos manuais no navegador**:
   - Padrão (`1`): usuário existente abre `registro-horas`, `dashboard`, modal global e PDF sem mudança de datas.
   - Alterar `ciclo_dia_inicio` para `21` em `configuracoes`: reload mantém valor (DB e simulação sem coluna via `localStorage`).
   - Abrir `2025-12` em `registro-horas`: grade mostra `2025-12-21` a `2026-01-20`; salvar batida em ambos os meses e reabrir sem sobrescrever/colidir.
   - Salvar resumo/desconto e verificar `periodo_inicio`/`periodo_fim` explícitos no registro e preservação de resumo antigo com `NULL`.
   - Gerar PDF por `registro-horas` e pelo modal global em `sidebar.js` e confirmar paridade de linhas, totais e rótulo.
   - Alternar 4 idiomas (`pt`, `jp`, `en`, `es`) e verificar layout em `375px` e modo escuro.
3. **Build**: `npm run build` sem erros.

## Fora do escopo / Pontos para confirmar antes de implementar

- **(a) Alerta de transição ao mudar o ciclo no meio do mês/ano**: alterar `ciclo_dia_inicio` de `1` para `21` (ou vice-versa) pode fazer dias já cobertos por um resumo legado reaparecerem no primeiro ciclo novo (ex.: `21..31` do mês anterior). Confirmar se desejam exibir aviso de sobreposição em `configuracoes.js` (e se haverá regra de bloqueio ou apenas alerta informativo).
- **(b) Nuance A4 vs A5 (`gestor-dashboard.js`)**: A5 define que no modo gestor o ciclo aplica-se à equipe inteira, mas A4 deixou `gestor-dashboard.js` fora do escopo (continua mostrando mês-calendário em `L61-72` enquanto `registro-horas.js` em modo gestor usará o ciclo da conta). Confirmar se essa diferença temporária é intencional.
- **(c) Bugs pré-existentes detectados na auditoria (#11) — NÃO corrigir silenciosamente**:
  - `resumo_mensal` possui `UNIQUE(usuario_id, ano, mes)` omitindo `trabalhador_id` (`supabase/migration.sql:157`, coluna adicionada em `L428`), e `saveResumo()` (`src/pages/registro-horas.js:343-387`) também omite `trabalhador_id` no modo gestor.
  - `calcTotalDescontos()` (`src/pages/registro-horas.js:391-397`) soma `.desconto-valor` bruto ignorando `tipo === 'Por dia trabalhado'` (o número de dias trabalhados muda conforme o tamanho do ciclo).
- **(d) Ajuste de código da virada de ano (A7)**: `declaracao.js`, `declaracao-navi.js` e `income-tax-engine.js` filtram por `.eq('ano', selectedYear)`, e `income-tax-engine.js:81-106` prioriza `resumo_mensal` sempre que `resumos.length > 0` (caindo para `registro_diario` apenas quando vazio). Como `registro_diario` não armazena `valor_hora` por dia nem totais em `¥` de adicional extra/noturno (apenas horas e `valor_diario`), o PR futuro de A7 exigirá também definir a regra de taxa/adicionais ao recompor receita por `registro_diario.data` (`01/01–31/12`), não apenas trocar `.eq('ano', selectedYear)`. Confirmar se esse PR entra logo após este plano ou em etapa separada.
