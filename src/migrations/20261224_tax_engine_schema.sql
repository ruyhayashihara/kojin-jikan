-- ============================================================
-- FY2026 Tax Engine Complete Schema Migration (2026-12-24)
-- Idempotent migration adding:
--  1. perfil_usuario tax profile fields (consumption tax, blue tier, apportionment, etc.)
--  2. recibo & despesa FY2026 fiscal/invoice/preservation columns + JSONB indexes
--  3. tax_deductions (所得控除 per user/year)
--  4. fixed_assets (減価償却資産 tracker)
--  5. tax_checklist (per user/year, replacing unscoped localStorage)
--  6. Supabase Storage bucket policy guide for `recibos`
-- ============================================================

-- 1. PERFIL_USUARIO: FY2026 Sole Proprietor Tax Profile Columns
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS blue_return_tier TEXT DEFAULT '65' CHECK (blue_return_tier IN ('75', '65', '55', '10', '0'));
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS consumption_tax_method TEXT DEFAULT 'exempt' CHECK (consumption_tax_method IN ('exempt', '2wari', '3wari', 'simplified', 'standard'));
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS simplified_business_class INTEGER DEFAULT 5 CHECK (simplified_business_class BETWEEN 1 AND 6);
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS accounting_method TEXT DEFAULT 'tax_inclusive' CHECK (accounting_method IN ('tax_inclusive', 'tax_exclusive'));
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS invoice_small_amount_exception_eligible BOOLEAN DEFAULT FALSE;
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS employee_count INTEGER DEFAULT 0;
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS business_apportionment_ratio NUMERIC(5,4) DEFAULT 1.0000;
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS business_tax_type TEXT DEFAULT 'type1' CHECK (business_tax_type IN ('type1', 'type2', 'type3_standard', 'type3_reduced', 'exempt'));
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS prior_prior_year_revenue NUMERIC(14,2) DEFAULT 0;
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS has_carryforward_loss BOOLEAN DEFAULT FALSE;
ALTER TABLE perfil_usuario ADD COLUMN IF NOT EXISTS family_employees JSONB DEFAULT '[]'::jsonb;

-- 2. RECIBO: FY2026 Fiscal Classification & Electronic Preservation Columns
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS fiscal_data JSONB;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS preservation_data JSONB;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS document_type TEXT;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS payment_method TEXT;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS invoice_verificado BOOLEAN DEFAULT FALSE;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS storage_path TEXT;

CREATE INDEX IF NOT EXISTS idx_recibo_fiscal_data_gin ON recibo USING GIN (fiscal_data);
CREATE INDEX IF NOT EXISTS idx_recibo_credit_status ON recibo ((fiscal_data->>'credit_status'));

-- 3. DESPESA: Invoice, Tax Breakdown, Apportionment & FY2026 Fiscal Columns
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS numero_invoice TEXT;
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS invoice_verificado BOOLEAN DEFAULT FALSE;
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS valor_consumo_tax_8 NUMERIC(12,2) DEFAULT 0;
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS valor_consumo_tax_10 NUMERIC(12,2) DEFAULT 0;
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS apportionment_ratio NUMERIC(5,4);
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS fiscal_data JSONB;
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS preservation_data JSONB;
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS deductible_status TEXT CHECK (deductible_status IN ('deductible', 'partial_apportionment_required', 'non_deductible', 'needs_review'));
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS applied_credit_rate NUMERIC(5,4);
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS municipality_depreciation_alert BOOLEAN DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_despesa_fiscal_data_gin ON despesa USING GIN (fiscal_data);
CREATE INDEX IF NOT EXISTS idx_despesa_credit_status ON despesa ((fiscal_data->>'credit_status'));
CREATE INDEX IF NOT EXISTS idx_despesa_deductible_status ON despesa (deductible_status);
CREATE INDEX IF NOT EXISTS idx_despesa_numero_invoice ON despesa (numero_invoice);
CREATE INDEX IF NOT EXISTS idx_despesa_usuario_ano ON despesa (usuario_id, ano_fiscal);

-- 4. TAX_DEDUCTIONS (所得控除 per user & fiscal year)
CREATE TABLE IF NOT EXISTS tax_deductions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ano_fiscal INTEGER NOT NULL,
  social_insurance NUMERIC(12,2) DEFAULT 0,
  small_enterprise_mutual_aid NUMERIC(12,2) DEFAULT 0,
  life_insurance_new_general NUMERIC(12,2) DEFAULT 0,
  life_insurance_new_medical NUMERIC(12,2) DEFAULT 0,
  life_insurance_new_pension NUMERIC(12,2) DEFAULT 0,
  life_insurance_old_general NUMERIC(12,2) DEFAULT 0,
  life_insurance_old_pension NUMERIC(12,2) DEFAULT 0,
  has_child_under_23 BOOLEAN DEFAULT FALSE,
  earthquake_insurance NUMERIC(12,2) DEFAULT 0,
  old_long_term_casualty NUMERIC(12,2) DEFAULT 0,
  medical_expenses NUMERIC(12,2) DEFAULT 0,
  medical_reimbursed NUMERIC(12,2) DEFAULT 0,
  use_self_medication BOOLEAN DEFAULT FALSE,
  self_medication_expenses NUMERIC(12,2) DEFAULT 0,
  furusato_nozei NUMERIC(12,2) DEFAULT 0,
  donations_other NUMERIC(12,2) DEFAULT 0,
  casualty_net_loss NUMERIC(12,2) DEFAULT 0,
  disaster_related_expenses NUMERIC(12,2) DEFAULT 0,
  has_spouse BOOLEAN DEFAULT FALSE,
  spouse_income NUMERIC(12,2) DEFAULT 0,
  spouse_elderly BOOLEAN DEFAULT FALSE,
  spouse_is_family_employee BOOLEAN DEFAULT FALSE,
  dependents_general INTEGER DEFAULT 0,
  dependents_specific INTEGER DEFAULT 0,
  dependents_elderly INTEGER DEFAULT 0,
  dependents_elderly_coresident INTEGER DEFAULT 0,
  specific_relatives JSONB DEFAULT '[]'::jsonb,
  disability_general INTEGER DEFAULT 0,
  disability_special INTEGER DEFAULT 0,
  disability_special_coresident INTEGER DEFAULT 0,
  is_single_parent BOOLEAN DEFAULT FALSE,
  single_parent_is_father BOOLEAN DEFAULT FALSE,
  is_widow BOOLEAN DEFAULT FALSE,
  is_working_student BOOLEAN DEFAULT FALSE,
  withholding_paid NUMERIC(12,2) DEFAULT 0,
  tax_credits NUMERIC(12,2) DEFAULT 0,
  carryforward_loss NUMERIC(12,2) DEFAULT 0,
  bad_debt_reserve NUMERIC(12,2) DEFAULT 0,
  cogs_opening NUMERIC(12,2) DEFAULT 0,
  cogs_purchases NUMERIC(12,2) DEFAULT 0,
  cogs_closing NUMERIC(12,2) DEFAULT 0,
  misc_income NUMERIC(12,2) DEFAULT 0,
  household_consumption NUMERIC(12,2) DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(usuario_id, ano_fiscal)
);

ALTER TABLE tax_deductions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'tax_deductions' AND policyname = 'Usuário gerencia próprias deduções fiscais') THEN
    CREATE POLICY "Usuário gerencia próprias deduções fiscais"
      ON tax_deductions FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS tax_deductions_updated_at ON tax_deductions;
CREATE TRIGGER tax_deductions_updated_at
  BEFORE UPDATE ON tax_deductions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- 5. FIXED_ASSETS (減価償却資産・償却資産税)
CREATE TABLE IF NOT EXISTS fixed_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category_code TEXT DEFAULT '11',
  acquisition_date DATE NOT NULL,
  cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  useful_life_years INTEGER DEFAULT 4 CHECK (useful_life_years >= 1),
  method TEXT DEFAULT 'straight_line' CHECK (method IN ('immediate_100k', 'lump_sum_3yr', 'sme_instant', 'straight_line')),
  depreciation_rate NUMERIC(6,4),
  business_ratio NUMERIC(5,4) DEFAULT 1.0000,
  depreciable_asset_taxable BOOLEAN DEFAULT TRUE,
  notes TEXT,
  recibo_id UUID REFERENCES recibo(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE fixed_assets ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'fixed_assets' AND policyname = 'Usuário gerencia próprios ativos fixos') THEN
    CREATE POLICY "Usuário gerencia próprios ativos fixos"
      ON fixed_assets FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS fixed_assets_updated_at ON fixed_assets;
CREATE TRIGGER fixed_assets_updated_at
  BEFORE UPDATE ON fixed_assets
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- 6. TAX_CHECKLIST (per user/year — replaces unscoped localStorage)
CREATE TABLE IF NOT EXISTS tax_checklist (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ano_fiscal INTEGER NOT NULL,
  items JSONB DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(usuario_id, ano_fiscal)
);

ALTER TABLE tax_checklist ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'tax_checklist' AND policyname = 'Usuário gerencia próprio checklist fiscal') THEN
    CREATE POLICY "Usuário gerencia próprio checklist fiscal"
      ON tax_checklist FOR ALL
      USING (auth.uid() = usuario_id)
      WITH CHECK (auth.uid() = usuario_id);
  END IF;
END $$;

DROP TRIGGER IF EXISTS tax_checklist_updated_at ON tax_checklist;
CREATE TRIGGER tax_checklist_updated_at
  BEFORE UPDATE ON tax_checklist
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ============================================================
-- 7. SUPABASE STORAGE BUCKET POLICY GUIDE: `recibos`
-- Execute in Supabase Dashboard -> Storage (or SQL editor if storage schema enabled):
--
--   INSERT INTO storage.buckets (id, name, public)
--   VALUES ('recibos', 'recibos', false)
--   ON CONFLICT (id) DO NOTHING;
--
--   CREATE POLICY "Users read own receipts"
--     ON storage.objects FOR SELECT
--     USING (bucket_id = 'recibos' AND auth.uid()::text = (storage.foldername(name))[1]);
--
--   CREATE POLICY "Users upload own receipts"
--     ON storage.objects FOR INSERT
--     WITH CHECK (bucket_id = 'recibos' AND auth.uid()::text = (storage.foldername(name))[1]);
--
--   CREATE POLICY "Users delete own receipts"
--     ON storage.objects FOR DELETE
--     USING (bucket_id = 'recibos' AND auth.uid()::text = (storage.foldername(name))[1]);
--
-- Recommended object path: `{auth.uid()}/{year}/{recibo_id}.{ext}`
-- ============================================================
