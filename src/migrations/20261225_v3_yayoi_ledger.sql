-- ============================================================
-- マイ個人 V3 — やよいの青色申告 27 Double-Entry Ledger Schema
-- Migration: 20261225_v3_yayoi_ledger.sql
--
-- Idempotent PostgreSQL / Supabase migration adding:
--  1. chart_of_accounts       (勘定科目マスタ + NTA 01–18 seed)
--  2. fiscal_year_settings    (年度設定・優良な電子帳簿保存 opt-in)
--  3. opening_balances        (期首残高・元入金繰越)
--  4. journal_entries         (仕訳帳ヘッダ + idempotent source key)
--  5. journal_lines           (仕訳明細・借方/貸方)
--  6. journal_audit_log       (訂正・削除履歴 — append-only immutable)
--  7. Immutability triggers   (blocks DELETE & silent UPDATE on locked/excellent years)
--  8. merchant_rules          (AIスマート取引取込 学習ルール)
--  9. import_batches & imported_transactions (CSV取込履歴・SHA-256重複排除)
-- 10. apportionment_rules     (家事按分ルール・根拠記録 Art. 45)
--
-- Prerequisite: update_updated_at() function from supabase/migration.sql
-- ============================================================

-- ------------------------------------------------------------
-- 1. CHART_OF_ACCOUNTS (勘定科目マスタ)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chart_of_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name_jp TEXT NOT NULL,
  account_group TEXT NOT NULL CHECK (account_group IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  normal_side TEXT NOT NULL CHECK (normal_side IN ('debit', 'credit')),
  default_tax_class TEXT NOT NULL DEFAULT 'non_taxable',
  nta_line TEXT,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CHECK ((is_system = TRUE AND usuario_id IS NULL) OR (is_system = FALSE AND usuario_id IS NOT NULL))
);

-- Handle NULL usuario_id safely across all PostgreSQL versions
CREATE UNIQUE INDEX IF NOT EXISTS uq_chart_of_accounts_system_code
  ON chart_of_accounts (code)
  WHERE usuario_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_chart_of_accounts_user_code
  ON chart_of_accounts (usuario_id, code)
  WHERE usuario_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_chart_of_accounts_group
  ON chart_of_accounts (account_group, code);

ALTER TABLE chart_of_accounts ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'chart_of_accounts'
      AND policyname = 'Read system and own chart of accounts'
  ) THEN
    CREATE POLICY "Read system and own chart of accounts"
      ON chart_of_accounts FOR SELECT
      USING ((is_system = TRUE AND usuario_id IS NULL) OR auth.uid() = usuario_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'chart_of_accounts'
      AND policyname = 'Usuário cria próprias contas'
  ) THEN
    CREATE POLICY "Usuário cria próprias contas"
      ON chart_of_accounts FOR INSERT
      WITH CHECK (auth.uid() = usuario_id AND is_system = FALSE);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'chart_of_accounts'
      AND policyname = 'Usuário edita próprias contas'
  ) THEN
    CREATE POLICY "Usuário edita próprias contas"
      ON chart_of_accounts FOR UPDATE
      USING (auth.uid() = usuario_id AND is_system = FALSE)
      WITH CHECK (auth.uid() = usuario_id AND is_system = FALSE);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'chart_of_accounts'
      AND policyname = 'Usuário remove próprias contas'
  ) THEN
    CREATE POLICY "Usuário remove próprias contas"
      ON chart_of_accounts FOR DELETE
      USING (auth.uid() = usuario_id AND is_system = FALSE);
  END IF;
END $$;

-- Seed standard Japanese sole-proprietor accounts + NTA expense lines 01–18
-- (matches src/tax/rules-jp.js NTA_EXPENSE_ACCOUNTS)
INSERT INTO chart_of_accounts (
  usuario_id, code, name_jp, account_group, normal_side, default_tax_class, nta_line, is_system
)
VALUES
  -- Assets (資産)
  (NULL, '101', '現金',         'asset',     'debit',  'non_taxable', NULL, TRUE),
  (NULL, '102', '普通預金',     'asset',     'debit',  'non_taxable', NULL, TRUE),
  (NULL, '103', '売掛金',       'asset',     'debit',  'non_taxable', NULL, TRUE),
  (NULL, '104', '棚卸資産',     'asset',     'debit',  'non_taxable', NULL, TRUE),
  (NULL, '105', '事業主貸',     'asset',     'debit',  'non_taxable', NULL, TRUE),
  (NULL, '111', '工具器具備品', 'asset',     'debit',  'taxable',     NULL, TRUE),
  (NULL, '112', '車両運搬具',   'asset',     'debit',  'taxable',     NULL, TRUE),
  (NULL, '113', '建物',         'asset',     'debit',  'taxable',     NULL, TRUE),

  -- Liabilities (負債)
  (NULL, '201', '買掛金',       'liability', 'credit', 'non_taxable', NULL, TRUE),
  (NULL, '202', '未払金',       'liability', 'credit', 'non_taxable', NULL, TRUE),
  (NULL, '203', '借入金',       'liability', 'credit', 'non_taxable', NULL, TRUE),
  (NULL, '204', '預り金',       'liability', 'credit', 'non_taxable', NULL, TRUE),
  (NULL, '205', '事業主借',     'liability', 'credit', 'non_taxable', NULL, TRUE),

  -- Equity (純資産)
  (NULL, '301', '元入金',       'equity',    'credit', 'non_taxable', NULL, TRUE),

  -- Revenue (収益)
  (NULL, '401', '売上高',       'revenue',   'credit', 'taxable',     NULL, TRUE),
  (NULL, '402', '雑収入',       'revenue',   'credit', 'taxable',     NULL, TRUE),
  (NULL, '403', '家事消費',     'revenue',   'credit', 'taxable',     NULL, TRUE),

  -- Cost of goods sold (売上原価)
  (NULL, '501', '仕入高',       'expense',   'debit',  'taxable',     NULL, TRUE),

  -- NTA Expense Accounts 01–18 (青色申告決算書・収支内訳書)
  (NULL, '601', '租税公課',     'expense',   'debit',  'non_taxable', '01', TRUE),
  (NULL, '602', '荷造運賃',     'expense',   'debit',  'taxable',     '02', TRUE),
  (NULL, '603', '水道光熱費',   'expense',   'debit',  'taxable',     '03', TRUE),
  (NULL, '604', '旅費交通費',   'expense',   'debit',  'taxable',     '04', TRUE),
  (NULL, '605', '通信費',       'expense',   'debit',  'taxable',     '05', TRUE),
  (NULL, '606', '広告宣伝費',   'expense',   'debit',  'taxable',     '06', TRUE),
  (NULL, '607', '接待交際費',   'expense',   'debit',  'taxable',     '07', TRUE),
  (NULL, '608', '損害保険料',   'expense',   'debit',  'exempt',      '08', TRUE),
  (NULL, '609', '修繕費',       'expense',   'debit',  'taxable',     '09', TRUE),
  (NULL, '610', '消耗品費',     'expense',   'debit',  'taxable',     '10', TRUE),
  (NULL, '611', '減価償却費',   'expense',   'debit',  'non_taxable', '11', TRUE),
  (NULL, '612', '給料賃金',     'expense',   'debit',  'non_taxable', '12', TRUE),
  (NULL, '613', '外注工賃',     'expense',   'debit',  'taxable',     '13', TRUE),
  (NULL, '614', '地代家賃',     'expense',   'debit',  'taxable',     '14', TRUE),
  (NULL, '615', '利子割引料',   'expense',   'debit',  'exempt',      '15', TRUE),
  (NULL, '616', '雑費',         'expense',   'debit',  'taxable',     '16', TRUE),
  (NULL, '617', '福利厚生費',   'expense',   'debit',  'taxable',     '17', TRUE),
  (NULL, '618', '貸倒金',       'expense',   'debit',  'non_taxable', '18', TRUE)
ON CONFLICT (code) WHERE usuario_id IS NULL
DO UPDATE SET
  name_jp = EXCLUDED.name_jp,
  account_group = EXCLUDED.account_group,
  normal_side = EXCLUDED.normal_side,
  default_tax_class = EXCLUDED.default_tax_class,
  nta_line = EXCLUDED.nta_line,
  is_system = TRUE;

-- ------------------------------------------------------------
-- 2. FISCAL_YEAR_SETTINGS (年度設定・優良な電子帳簿保存)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fiscal_year_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ano_fiscal INTEGER NOT NULL CHECK (ano_fiscal BETWEEN 2000 AND 2100),
  excellent_electronic_books_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  eb_notice_filed BOOLEAN NOT NULL DEFAULT FALSE,
  etax_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  locked_at TIMESTAMPTZ,
  opening_balance_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (usuario_id, ano_fiscal)
);

ALTER TABLE fiscal_year_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'fiscal_year_settings'
      AND policyname = 'Usuário gerencia próprias configurações fiscais anuais'
  ) THEN
    CREATE POLICY "Usuário gerencia próprias configurações fiscais anuais"
      ON fiscal_year_settings FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS fiscal_year_settings_updated_at ON fiscal_year_settings;
CREATE TRIGGER fiscal_year_settings_updated_at
  BEFORE UPDATE ON fiscal_year_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ------------------------------------------------------------
-- 3. OPENING_BALANCES (期首残高)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS opening_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ano_fiscal INTEGER NOT NULL CHECK (ano_fiscal BETWEEN 2000 AND 2100),
  account_code TEXT NOT NULL,
  debit_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit_amount >= 0),
  credit_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (usuario_id, ano_fiscal, account_code)
);

CREATE INDEX IF NOT EXISTS idx_opening_balances_usuario_ano
  ON opening_balances (usuario_id, ano_fiscal);

ALTER TABLE opening_balances ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'opening_balances'
      AND policyname = 'Usuário gerencia próprios saldos iniciais'
  ) THEN
    CREATE POLICY "Usuário gerencia próprios saldos iniciais"
      ON opening_balances FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS opening_balances_updated_at ON opening_balances;
CREATE TRIGGER opening_balances_updated_at
  BEFORE UPDATE ON opening_balances
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ------------------------------------------------------------
-- 4. JOURNAL_ENTRIES (仕訳帳ヘッダ)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ano_fiscal INTEGER NOT NULL CHECK (ano_fiscal BETWEEN 2000 AND 2100),
  entry_no INTEGER NOT NULL CHECK (entry_no >= 1),
  tx_date DATE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  vendor_name TEXT,
  invoice_number TEXT,
  doc_type TEXT,
  source_table TEXT,
  source_id TEXT,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'reversed')),
  reverses_entry_id UUID REFERENCES journal_entries(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  integrity_hash TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Idempotent sync key: prevent double-counting active posted source records
CREATE UNIQUE INDEX IF NOT EXISTS uq_journal_entries_source_posted
  ON journal_entries (usuario_id, source_table, source_id)
  WHERE source_table IS NOT NULL AND source_id IS NOT NULL AND status = 'posted';

-- Search indexes (電帳法 検索要件: 日付・取引先・年度)
CREATE INDEX IF NOT EXISTS idx_journal_entries_usuario_ano
  ON journal_entries (usuario_id, ano_fiscal, entry_no);

CREATE INDEX IF NOT EXISTS idx_journal_entries_usuario_tx_date
  ON journal_entries (usuario_id, tx_date);

CREATE INDEX IF NOT EXISTS idx_journal_entries_usuario_vendor
  ON journal_entries (usuario_id, vendor_name);

CREATE INDEX IF NOT EXISTS idx_journal_entries_usuario_status
  ON journal_entries (usuario_id, status);

CREATE INDEX IF NOT EXISTS idx_journal_entries_reverses
  ON journal_entries (reverses_entry_id)
  WHERE reverses_entry_id IS NOT NULL;

ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'journal_entries'
      AND policyname = 'Usuário gerencia próprios lançamentos contábeis'
  ) THEN
    CREATE POLICY "Usuário gerencia próprios lançamentos contábeis"
      ON journal_entries FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS journal_entries_updated_at ON journal_entries;
CREATE TRIGGER journal_entries_updated_at
  BEFORE UPDATE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ------------------------------------------------------------
-- 5. JOURNAL_LINES (仕訳明細・借方/貸方)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS journal_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL CHECK (line_no >= 1),
  account_code TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('debit', 'credit')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  tax_class TEXT NOT NULL DEFAULT 'non_taxable',
  tax_rate NUMERIC(5,4) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 1),
  tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  credit_rate NUMERIC(5,4) CHECK (credit_rate IS NULL OR (credit_rate >= 0 AND credit_rate <= 1)),
  apportionment_ratio NUMERIC(5,4) CHECK (apportionment_ratio IS NULL OR (apportionment_ratio >= 0 AND apportionment_ratio <= 1)),
  memo TEXT,
  UNIQUE (entry_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_journal_lines_entry_id
  ON journal_lines (entry_id);

CREATE INDEX IF NOT EXISTS idx_journal_lines_account_code
  ON journal_lines (account_code);

CREATE INDEX IF NOT EXISTS idx_journal_lines_amount
  ON journal_lines (amount);

ALTER TABLE journal_lines ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'journal_lines'
      AND policyname = 'Usuário gerencia próprias linhas de仕訳'
  ) THEN
    CREATE POLICY "Usuário gerencia próprias linhas de仕訳"
      ON journal_lines FOR ALL
      USING (
        EXISTS (
          SELECT 1 FROM journal_entries je
          WHERE je.id = journal_lines.entry_id
            AND je.usuario_id = auth.uid()
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM journal_entries je
          WHERE je.id = journal_lines.entry_id
            AND je.usuario_id = auth.uid()
        )
      );
  END IF;
END $$;

-- ------------------------------------------------------------
-- 6. JOURNAL_AUDIT_LOG (訂正・削除履歴 — Append-Only Immutable)
-- ------------------------------------------------------------
-- Intentionally omits ON DELETE SET NULL FK on entry_id so historical
-- audit rows stay immutable even if an unlocked draft entry is deleted.
CREATE TABLE IF NOT EXISTS journal_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entry_id UUID,
  action TEXT NOT NULL CHECK (action IN ('create', 'correct', 'reverse', 'delete_attempt_blocked', 'lock_year')),
  reason TEXT,
  before_snapshot JSONB,
  after_snapshot JSONB,
  actor_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journal_audit_log_usuario_created
  ON journal_audit_log (usuario_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_journal_audit_log_entry_id
  ON journal_audit_log (entry_id)
  WHERE entry_id IS NOT NULL;

ALTER TABLE journal_audit_log ENABLE ROW LEVEL SECURITY;

-- Strict append-only RLS: SELECT + INSERT only (NO UPDATE or DELETE policies)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'journal_audit_log'
      AND policyname = 'Usuário consulta próprio histórico de auditoria'
  ) THEN
    CREATE POLICY "Usuário consulta próprio histórico de auditoria"
      ON journal_audit_log FOR SELECT
      USING (auth.uid() = usuario_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'journal_audit_log'
      AND policyname = 'Usuário registra eventos de auditoria'
  ) THEN
    CREATE POLICY "Usuário registra eventos de auditoria"
      ON journal_audit_log FOR INSERT
      WITH CHECK (auth.uid() = usuario_id AND (actor_id IS NULL OR actor_id = auth.uid()));
  END IF;
END $$;

-- Block UPDATE and DELETE on journal_audit_log itself (even via service/admin roles)
CREATE OR REPLACE FUNCTION prevent_journal_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'journal_audit_log is append-only (優良な電子帳簿保存): % operations are prohibited', TG_OP
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_journal_audit_log_immutable ON journal_audit_log;
CREATE TRIGGER trg_journal_audit_log_immutable
  BEFORE UPDATE OR DELETE ON journal_audit_log
  FOR EACH ROW EXECUTE FUNCTION prevent_journal_audit_log_mutation();

-- ------------------------------------------------------------
-- 7. IMMUTABILITY TRIGGERS ON JOURNAL_ENTRIES & JOURNAL_LINES
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_journal_entries_immutability()
RETURNS TRIGGER AS $$
DECLARE
  v_locked BOOLEAN := FALSE;
  v_excellent BOOLEAN := FALSE;
BEGIN
  SELECT
    COALESCE(fys.locked_at IS NOT NULL, FALSE),
    COALESCE(fys.excellent_electronic_books_enabled, FALSE)
  INTO v_locked, v_excellent
  FROM fiscal_year_settings fys
  WHERE fys.usuario_id = OLD.usuario_id
    AND fys.ano_fiscal = OLD.ano_fiscal;

  IF NOT COALESCE(v_locked, FALSE) AND NOT COALESCE(v_excellent, FALSE) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Cannot delete journal entry % (year % is locked or under 優良な電子帳簿保存). Use 赤黒訂正仕訳 reversal instead.', OLD.id, OLD.ano_fiscal
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Allow posting a draft while the year is unlocked (even if excellent mode is active)
    IF OLD.status = 'draft' AND NEW.status = 'posted' AND NOT COALESCE(v_locked, FALSE) THEN
      RETURN NEW;
    END IF;

    -- Allow ONLY status transition posted -> reversed (赤黒訂正仕訳) with core fields unchanged
    IF OLD.status = 'posted'
       AND NEW.status = 'reversed'
       AND NEW.id = OLD.id
       AND NEW.usuario_id = OLD.usuario_id
       AND NEW.ano_fiscal = OLD.ano_fiscal
       AND NEW.entry_no = OLD.entry_no
       AND NEW.tx_date = OLD.tx_date
       AND NEW.description IS NOT DISTINCT FROM OLD.description
       AND NEW.vendor_name IS NOT DISTINCT FROM OLD.vendor_name
       AND NEW.invoice_number IS NOT DISTINCT FROM OLD.invoice_number
       AND NEW.doc_type IS NOT DISTINCT FROM OLD.doc_type
       AND NEW.source_table IS NOT DISTINCT FROM OLD.source_table
       AND NEW.source_id IS NOT DISTINCT FROM OLD.source_id
       AND NEW.reverses_entry_id IS NOT DISTINCT FROM OLD.reverses_entry_id
       AND NEW.version IN (OLD.version, OLD.version + 1)
       AND NEW.integrity_hash IS NOT DISTINCT FROM OLD.integrity_hash
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Cannot silently modify journal entry % (year % is locked or under 優良な電子帳簿保存). Only posted -> reversed transition is permitted via 赤黒訂正仕訳.', OLD.id, OLD.ano_fiscal
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_journal_entries_immutability ON journal_entries;
CREATE TRIGGER trg_journal_entries_immutability
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION enforce_journal_entries_immutability();

-- Also guard journal_lines against silent edits/deletes on locked/excellent posted entries
CREATE OR REPLACE FUNCTION enforce_journal_lines_immutability()
RETURNS TRIGGER AS $$
DECLARE
  v_status TEXT;
  v_locked BOOLEAN := FALSE;
  v_excellent BOOLEAN := FALSE;
BEGIN
  SELECT
    je.status,
    COALESCE(fys.locked_at IS NOT NULL, FALSE),
    COALESCE(fys.excellent_electronic_books_enabled, FALSE)
  INTO v_status, v_locked, v_excellent
  FROM journal_entries je
  LEFT JOIN fiscal_year_settings fys
    ON fys.usuario_id = je.usuario_id
   AND fys.ano_fiscal = je.ano_fiscal
  WHERE je.id = OLD.entry_id;

  IF (COALESCE(v_locked, FALSE) OR COALESCE(v_excellent, FALSE))
     AND COALESCE(v_status, 'posted') <> 'draft' THEN
    RAISE EXCEPTION 'Cannot % journal_lines for entry % (year is locked or under 優良な電子帳簿保存). Use 赤黒訂正仕訳 reversal instead.', TG_OP, OLD.entry_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_journal_lines_immutability ON journal_lines;
CREATE TRIGGER trg_journal_lines_immutability
  BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION enforce_journal_lines_immutability();

-- ------------------------------------------------------------
-- 8. MERCHANT_RULES (AIスマート取引取込 学習ルール)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS merchant_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  pattern_normalized TEXT NOT NULL,
  vendor_display TEXT,
  account_code TEXT NOT NULL,
  counter_account_code TEXT,
  tax_class TEXT NOT NULL DEFAULT 'taxable',
  apportionment_ratio NUMERIC(5,4) NOT NULL DEFAULT 1.0000 CHECK (apportionment_ratio >= 0 AND apportionment_ratio <= 1),
  deductible_status TEXT NOT NULL DEFAULT 'deductible' CHECK (deductible_status IN ('deductible', 'partial_apportionment_required', 'non_deductible', 'needs_review')),
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 0),
  confidence NUMERIC(4,3) NOT NULL DEFAULT 0.750 CHECK (confidence >= 0 AND confidence <= 1),
  last_used_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (usuario_id, pattern_normalized)
);

CREATE INDEX IF NOT EXISTS idx_merchant_rules_usuario_hits
  ON merchant_rules (usuario_id, hit_count DESC);

ALTER TABLE merchant_rules ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'merchant_rules'
      AND policyname = 'Usuário gerencia próprias regras de estabelecimentos'
  ) THEN
    CREATE POLICY "Usuário gerencia próprias regras de estabelecimentos"
      ON merchant_rules FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS merchant_rules_updated_at ON merchant_rules;
CREATE TRIGGER merchant_rules_updated_at
  BEFORE UPDATE ON merchant_rules
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ------------------------------------------------------------
-- 9. IMPORT_BATCHES & IMPORTED_TRANSACTIONS (CSV取込・重複排除)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'bank' CHECK (source_type IN ('bank', 'card', 'emoney', 'paypay')),
  encoding TEXT NOT NULL DEFAULT 'auto',
  row_count INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  imported_count INTEGER NOT NULL DEFAULT 0 CHECK (imported_count >= 0),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_import_batches_usuario_created
  ON import_batches (usuario_id, created_at DESC);

ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'import_batches'
      AND policyname = 'Usuário gerencia próprios lotes de importação'
  ) THEN
    CREATE POLICY "Usuário gerencia próprios lotes de importação"
      ON import_batches FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS imported_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  batch_id UUID REFERENCES import_batches(id) ON DELETE SET NULL,
  fingerprint_sha256 TEXT NOT NULL,
  tx_date DATE NOT NULL,
  raw_description TEXT NOT NULL,
  amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  suggested_account_code TEXT,
  match_source TEXT CHECK (match_source IS NULL OR match_source IN ('rule', 'ai', 'manual')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'ignored')),
  linked_entry_id UUID REFERENCES journal_entries(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (usuario_id, fingerprint_sha256)
);

CREATE INDEX IF NOT EXISTS idx_imported_transactions_usuario_status
  ON imported_transactions (usuario_id, status);

CREATE INDEX IF NOT EXISTS idx_imported_transactions_batch_id
  ON imported_transactions (batch_id)
  WHERE batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_imported_transactions_usuario_tx_date
  ON imported_transactions (usuario_id, tx_date);

ALTER TABLE imported_transactions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'imported_transactions'
      AND policyname = 'Usuário gerencia próprias transações importadas'
  ) THEN
    CREATE POLICY "Usuário gerencia próprias transações importadas"
      ON imported_transactions FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS imported_transactions_updated_at ON imported_transactions;
CREATE TRIGGER imported_transactions_updated_at
  BEFORE UPDATE ON imported_transactions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ------------------------------------------------------------
-- 10. APPORTIONMENT_RULES (家事按分ルール・所得税法 Art. 45)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS apportionment_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ano_fiscal INTEGER NOT NULL CHECK (ano_fiscal BETWEEN 2000 AND 2100),
  account_code TEXT NOT NULL,
  ratio NUMERIC(5,4) NOT NULL CHECK (ratio >= 0 AND ratio <= 1),
  basis_type TEXT NOT NULL DEFAULT 'other' CHECK (basis_type IN ('area_sqm', 'hours', 'distance_km', 'other')),
  basis_note TEXT,
  proof_summary TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (usuario_id, ano_fiscal, account_code)
);

CREATE INDEX IF NOT EXISTS idx_apportionment_rules_usuario_ano
  ON apportionment_rules (usuario_id, ano_fiscal);

ALTER TABLE apportionment_rules ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'apportionment_rules'
      AND policyname = 'Usuário gerencia próprias regras de rateio'
  ) THEN
    CREATE POLICY "Usuário gerencia próprias regras de rateio"
      ON apportionment_rules FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS apportionment_rules_updated_at ON apportionment_rules;
CREATE TRIGGER apportionment_rules_updated_at
  BEFORE UPDATE ON apportionment_rules
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
