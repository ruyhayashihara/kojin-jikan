-- ============================================================
-- マイ個人 — Migração do Banco de Dados
-- Todas as tabelas + Row Level Security
-- Execute este script no SQL Editor do Supabase
-- ============================================================

-- ============================================================
-- 1. PERFIL_USUARIO
-- ============================================================
CREATE TABLE IF NOT EXISTS perfil_usuario (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  nome TEXT,
  moeda TEXT DEFAULT '¥',
  valor_hora_padrao NUMERIC(10,2) DEFAULT 0,
  regime_declaracao TEXT CHECK (regime_declaracao IN ('青色 Azul', '白色 Branco')),
  regime_por_ano JSONB DEFAULT '{}',
  registrado_invoice BOOLEAN DEFAULT FALSE,
  numero_invoice TEXT,
  my_number TEXT,
  ano_fiscal_atual INTEGER DEFAULT EXTRACT(YEAR FROM NOW()),
  ciclo_dia_inicio INTEGER NOT NULL DEFAULT 1 CHECK (ciclo_dia_inicio BETWEEN 1 AND 31),
  gemini_api_key TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE perfil_usuario ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Usuário vê apenas próprio perfil"
  ON perfil_usuario FOR SELECT
  USING (auth.uid() = id);

CREATE POLICY "Usuário insere próprio perfil"
  ON perfil_usuario FOR INSERT
  WITH CHECK (auth.uid() = id);

CREATE POLICY "Usuário atualiza próprio perfil"
  ON perfil_usuario FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

CREATE POLICY "Usuário deleta próprio perfil"
  ON perfil_usuario FOR DELETE
  USING (auth.uid() = id);

-- ============================================================
-- 2. REGISTRO_DIARIO
-- ============================================================
CREATE TABLE IF NOT EXISTS registro_diario (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  data DATE NOT NULL,
  dia_semana TEXT GENERATED ALWAYS AS (
    CASE EXTRACT(DOW FROM data)
      WHEN 0 THEN '日曜日 (Domingo)'
      WHEN 1 THEN '月曜日 (Segunda)'
      WHEN 2 THEN '火曜日 (Terça)'
      WHEN 3 THEN '水曜日 (Quarta)'
      WHEN 4 THEN '木曜日 (Quinta)'
      WHEN 5 THEN '金曜日 (Sexta)'
      WHEN 6 THEN '土曜日 (Sábado)'
    END
  ) STORED,
  hora_entrada TIME,
  hora_saida TIME,
  intervalo TIME,
  total_horas NUMERIC(5,2) GENERATED ALWAYS AS (
    CASE WHEN hora_entrada IS NOT NULL AND hora_saida IS NOT NULL THEN
      GREATEST(
        (EXTRACT(EPOCH FROM (hora_saida - hora_entrada)) - COALESCE(EXTRACT(EPOCH FROM intervalo), 0)) / 3600.0,
        0
      )
    ELSE 0 END
  ) STORED,
  observacao TEXT,
  mes INTEGER GENERATED ALWAYS AS (EXTRACT(MONTH FROM data)::INTEGER) STORED,
  ano INTEGER GENERATED ALWAYS AS (EXTRACT(YEAR FROM data)::INTEGER) STORED,
  tipo_calculo TEXT,
  valor_diario NUMERIC(10,2),
  horas_extras NUMERIC(5,2) DEFAULT 0,
  adicional_noturno NUMERIC(5,2) DEFAULT 0,
  adicional_fim_de_semana NUMERIC(5,2) DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE registro_diario ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Usuário vê próprios registros diários"
  ON registro_diario FOR SELECT
  USING (auth.uid() = usuario_id);

CREATE POLICY "Usuário insere próprios registros diários"
  ON registro_diario FOR INSERT
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário atualiza próprios registros diários"
  ON registro_diario FOR UPDATE
  USING (auth.uid() = usuario_id)
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário deleta próprios registros diários"
  ON registro_diario FOR DELETE
  USING (auth.uid() = usuario_id);

-- ============================================================
-- 3. DESCONTO_MENSAL
-- ============================================================
CREATE TABLE IF NOT EXISTS desconto_mensal (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ano INTEGER NOT NULL,
  mes INTEGER NOT NULL,
  periodo_inicio DATE NULL,
  periodo_fim DATE NULL,
  descricao TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('Fixo mensal', 'Por dia trabalhado')),
  valor NUMERIC(12,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE desconto_mensal ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Usuário vê próprios descontos"
  ON desconto_mensal FOR SELECT
  USING (auth.uid() = usuario_id);

CREATE POLICY "Usuário insere próprios descontos"
  ON desconto_mensal FOR INSERT
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário atualiza próprios descontos"
  ON desconto_mensal FOR UPDATE
  USING (auth.uid() = usuario_id)
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário deleta próprios descontos"
  ON desconto_mensal FOR DELETE
  USING (auth.uid() = usuario_id);

-- ============================================================
-- 4. RESUMO_MENSAL
-- ============================================================
CREATE TABLE IF NOT EXISTS resumo_mensal (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ano INTEGER NOT NULL,
  mes INTEGER NOT NULL,
  periodo_inicio DATE NULL,
  periodo_fim DATE NULL,
  total_horas NUMERIC(10,2) DEFAULT 0,
  valor_hora NUMERIC(10,2) DEFAULT 0,
  total_horas_extras NUMERIC(10,2) DEFAULT 0,
  total_horas_noturnas NUMERIC(10,2) DEFAULT 0,
  total_adicional_extra NUMERIC(12,2) DEFAULT 0,
  total_adicional_noturno NUMERIC(12,2) DEFAULT 0,
  subtotal_bruto NUMERIC(12,2) GENERATED ALWAYS AS (total_horas * valor_hora) STORED,
  total_descontos NUMERIC(12,2) DEFAULT 0,
  total_liquido NUMERIC(12,2) GENERATED ALWAYS AS ((total_horas * valor_hora) - total_descontos) STORED,
  total_despesas_dedutiveis NUMERIC(12,2) DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(usuario_id, ano, mes)
);

ALTER TABLE resumo_mensal ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Usuário vê próprios resumos"
  ON resumo_mensal FOR SELECT
  USING (auth.uid() = usuario_id);

CREATE POLICY "Usuário insere próprios resumos"
  ON resumo_mensal FOR INSERT
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário atualiza próprios resumos"
  ON resumo_mensal FOR UPDATE
  USING (auth.uid() = usuario_id)
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário deleta próprios resumos"
  ON resumo_mensal FOR DELETE
  USING (auth.uid() = usuario_id);

-- ============================================================
-- 5. RECIBO
-- ============================================================
CREATE TABLE IF NOT EXISTS recibo (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  imagem_url TEXT,
  texto_ocr TEXT,
  data_recibo DATE,
  estabelecimento TEXT,
  valor_total NUMERIC(12,2) DEFAULT 0,
  valor_consumo_tax NUMERIC(12,2) DEFAULT 0,
  valor_consumo_tax_8 NUMERIC(12,2) DEFAULT 0,
  valor_consumo_tax_10 NUMERIC(12,2) DEFAULT 0,
  numero_invoice TEXT,
  status_processamento TEXT DEFAULT 'pendente'
    CHECK (status_processamento IN ('pendente', 'processado', 'revisado')),
  confianca_ocr NUMERIC(5,2) DEFAULT 0
    CHECK (confianca_ocr >= 0 AND confianca_ocr <= 100),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE recibo ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Usuário vê próprios recibos"
  ON recibo FOR SELECT
  USING (auth.uid() = usuario_id);

CREATE POLICY "Usuário insere próprios recibos"
  ON recibo FOR INSERT
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário atualiza próprios recibos"
  ON recibo FOR UPDATE
  USING (auth.uid() = usuario_id)
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário deleta próprios recibos"
  ON recibo FOR DELETE
  USING (auth.uid() = usuario_id);

-- ============================================================
-- 6. DESPESA
-- ============================================================
CREATE TABLE IF NOT EXISTS despesa (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  recibo_id UUID REFERENCES recibo(id) ON DELETE SET NULL,
  desconto_mensal_id UUID REFERENCES desconto_mensal(id) ON DELETE CASCADE,
  data_recibo DATE,
  descricao TEXT,
  estabelecimento TEXT,
  valor NUMERIC(12,2) DEFAULT 0,
  valor_dedutivel NUMERIC(12,2) DEFAULT 0,
  categoria_code TEXT,
  categoria_nome TEXT,
  campo_formulario TEXT,
  classificacao_automatica BOOLEAN DEFAULT FALSE,
  revisado_usuario BOOLEAN DEFAULT FALSE,
  ano_fiscal INTEGER,
  mes INTEGER,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE despesa ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Usuário vê próprias despesas"
  ON despesa FOR SELECT
  USING (auth.uid() = usuario_id);

CREATE POLICY "Usuário insere próprias despesas"
  ON despesa FOR INSERT
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário atualiza próprias despesas"
  ON despesa FOR UPDATE
  USING (auth.uid() = usuario_id)
  WITH CHECK (auth.uid() = usuario_id);

CREATE POLICY "Usuário deleta próprias despesas"
  ON despesa FOR DELETE
  USING (auth.uid() = usuario_id);

-- ============================================================
-- Trigger para updated_at automático
-- ============================================================
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql
SET search_path = '';

CREATE TRIGGER perfil_usuario_updated_at
  BEFORE UPDATE ON perfil_usuario
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER resumo_mensal_updated_at
  BEFORE UPDATE ON resumo_mensal
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ============================================================
-- 8. MIGRAÇÕES INCREMENTAIS / ATUALIZAÇÕES IDEMPOTENTES
-- Horas Extras e Adicional Noturno (+25%) - Regras Trabalhistas do Japão
-- ============================================================
DO $$
BEGIN
  -- 8.1 Colunas na tabela registro_diario
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='registro_diario' AND column_name='horas_extras') THEN
    ALTER TABLE registro_diario ADD COLUMN horas_extras NUMERIC(5,2) DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='registro_diario' AND column_name='adicional_noturno') THEN
    ALTER TABLE registro_diario ADD COLUMN adicional_noturno NUMERIC(5,2) DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='registro_diario' AND column_name='adicional_fim_de_semana') THEN
    ALTER TABLE registro_diario ADD COLUMN adicional_fim_de_semana NUMERIC(5,2) DEFAULT 0;
  END IF;

  -- 8.2 Colunas na tabela resumo_mensal
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='resumo_mensal' AND column_name='total_horas_extras') THEN
    ALTER TABLE resumo_mensal ADD COLUMN total_horas_extras NUMERIC(10,2) DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='resumo_mensal' AND column_name='total_horas_noturnas') THEN
    ALTER TABLE resumo_mensal ADD COLUMN total_horas_noturnas NUMERIC(10,2) DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='resumo_mensal' AND column_name='total_adicional_extra') THEN
    ALTER TABLE resumo_mensal ADD COLUMN total_adicional_extra NUMERIC(12,2) DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='resumo_mensal' AND column_name='total_adicional_noturno') THEN
    ALTER TABLE resumo_mensal ADD COLUMN total_adicional_noturno NUMERIC(12,2) DEFAULT 0;
  END IF;
END $$;

-- ============================================================
-- 9. GESTÃO DE TRABALHADORES & MULTI-PERFIL (INDIVIDUAL & GESTOR)
-- Ficha Cadastral no Padrão Japonês (履歴書・労働者名簿)
-- ============================================================

-- 9.1 Adiciona colunas de perfil e empresa em perfil_usuario
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='perfil_usuario' AND column_name='tipo_perfil') THEN
    ALTER TABLE perfil_usuario ADD COLUMN tipo_perfil TEXT DEFAULT 'individual' CHECK (tipo_perfil IN ('individual', 'gestor'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='perfil_usuario' AND column_name='nome_empresa') THEN
    ALTER TABLE perfil_usuario ADD COLUMN nome_empresa TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='perfil_usuario' AND column_name='telefone_corporativo') THEN
    ALTER TABLE perfil_usuario ADD COLUMN telefone_corporativo TEXT;
  END IF;
END $$;

-- 9.2 Criação da Tabela TRABALHADOR
CREATE TABLE IF NOT EXISTS trabalhador (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gestor_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  codigo_trabalhador TEXT NOT NULL,
  usuario_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

  -- Identificação Pessoal (履歴書基本情報)
  nome_alfabeto TEXT NOT NULL,
  nome_kanji TEXT,
  nome_kana TEXT,
  data_nascimento DATE,
  genero TEXT DEFAULT 'Não informado',
  foto_url TEXT,

  -- Endereço no Japão (現住所)
  cep TEXT,
  provincia TEXT,
  cidade_bairro TEXT,
  endereco_numero TEXT,
  telefone TEXT,
  email TEXT,

  -- Visto e Documentos Legais (在留資格・本人確認)
  tipo_visto TEXT,
  numero_zairyu TEXT,
  validade_zairyu DATE,
  nacionalidade TEXT DEFAULT 'Brasil',
  my_number TEXT,
  numero_invoice TEXT,

  -- Contrato de Trabalho e Salário (雇用・契約情報)
  tipo_contrato TEXT DEFAULT '業務委託',
  cargo_funcao TEXT,
  data_admissao DATE,
  tipo_calculo TEXT DEFAULT 'por_hora' CHECK (tipo_calculo IN ('por_hora', 'fixo')),
  valor_hora NUMERIC(10,2) DEFAULT 0,
  valor_diario NUMERIC(10,2) DEFAULT 0,

  -- Dados Bancários para Pagamento (給与振込先口座)
  banco_nome TEXT,
  banco_agencia TEXT,
  banco_tipo_conta TEXT DEFAULT '普通',
  banco_conta TEXT,
  banco_titular TEXT,

  -- Contato de Emergência (緊急連絡先)
  contato_emergencia_nome TEXT,
  contato_emergencia_parentesco TEXT,
  contato_emergencia_telefone TEXT,

  -- Licenças e Qualificações no Japão (免許・資格・特別教育)
  qualificacoes_licencas JSONB DEFAULT '[]'::jsonb,

  -- Status e Controle
  observacoes TEXT,
  ativo BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),

  UNIQUE(gestor_id, codigo_trabalhador)
);

-- RLS para trabalhador
ALTER TABLE trabalhador ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'trabalhador' AND policyname = 'Gestor gerencia próprios trabalhadores') THEN
    CREATE POLICY "Gestor gerencia próprios trabalhadores"
      ON trabalhador FOR ALL
      USING (auth.uid() = gestor_id)
      WITH CHECK (auth.uid() = gestor_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'trabalhador' AND policyname = 'Trabalhador visualiza próprio registro') THEN
    CREATE POLICY "Trabalhador visualiza próprio registro"
      ON trabalhador FOR SELECT
      USING (auth.uid() = usuario_id);
  END IF;
END $$;

-- 9.3 Adiciona trabalhador_id nas tabelas operacionais e qualificações em trabalhador
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='trabalhador' AND column_name='qualificacoes_licencas') THEN
    ALTER TABLE trabalhador ADD COLUMN qualificacoes_licencas JSONB DEFAULT '[]'::jsonb;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='registro_diario' AND column_name='trabalhador_id') THEN
    ALTER TABLE registro_diario ADD COLUMN trabalhador_id UUID REFERENCES trabalhador(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='desconto_mensal' AND column_name='trabalhador_id') THEN
    ALTER TABLE desconto_mensal ADD COLUMN trabalhador_id UUID REFERENCES trabalhador(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='resumo_mensal' AND column_name='trabalhador_id') THEN
    ALTER TABLE resumo_mensal ADD COLUMN trabalhador_id UUID REFERENCES trabalhador(id) ON DELETE CASCADE;
  END IF;
END $$;

-- 9.4 Trigger automático para criação do perfil ao registrar usuário no Auth
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.perfil_usuario (id, nome, tipo_perfil, nome_empresa)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'nome', ''),
    COALESCE(NEW.raw_user_meta_data->>'tipo_perfil', 'individual'),
    NEW.raw_user_meta_data->>'nome_empresa'
  )
  ON CONFLICT (id) DO UPDATE SET
    nome = COALESCE(EXCLUDED.nome, perfil_usuario.nome),
    tipo_perfil = COALESCE(EXCLUDED.tipo_perfil, perfil_usuario.tipo_perfil),
    nome_empresa = COALESCE(EXCLUDED.nome_empresa, perfil_usuario.nome_empresa);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================
-- 10. FY2026 TAX ENGINE SCHEMA (SYNCED WITH src/migrations/20261224_tax_engine_schema.sql)
-- ============================================================

-- 10.1 PERFIL_USUARIO: FY2026 Sole Proprietor Tax Profile Columns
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

-- 10.2 RECIBO: FY2026 Fiscal Classification & Electronic Preservation Columns
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS fiscal_data JSONB;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS preservation_data JSONB;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS document_type TEXT;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS payment_method TEXT;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS invoice_verificado BOOLEAN DEFAULT FALSE;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS storage_path TEXT;

CREATE INDEX IF NOT EXISTS idx_recibo_fiscal_data_gin ON recibo USING GIN (fiscal_data);
CREATE INDEX IF NOT EXISTS idx_recibo_credit_status ON recibo ((fiscal_data->>'credit_status'));

-- 10.3 DESPESA: Invoice, Tax Breakdown, Apportionment & FY2026 Fiscal Columns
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

-- 10.4 TAX_DEDUCTIONS (所得控除 per user & fiscal year)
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

-- 10.5 FIXED_ASSETS (減価償却資産・償却資産税)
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

-- 10.6 TAX_CHECKLIST (per user/year — replaces unscoped localStorage)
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

-- 10.7 SUPABASE STORAGE BUCKET POLICY GUIDE: `recibos`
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
-- 11. CUSTOM PAYROLL CYCLE (SYNCED WITH src/migrations/20261226_custom_payroll_cycle.sql)
-- ============================================================

-- 11.1 PERFIL_USUARIO: Custom payroll cycle start day (1..31, default 1)
ALTER TABLE perfil_usuario
  ADD COLUMN IF NOT EXISTS ciclo_dia_inicio INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'perfil_usuario'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%ciclo_dia_inicio%'
  ) THEN
    ALTER TABLE perfil_usuario
      ADD CONSTRAINT perfil_usuario_ciclo_dia_inicio_check
      CHECK (ciclo_dia_inicio BETWEEN 1 AND 31);
  END IF;
END $$;

-- 11.2 RESUMO_MENSAL: Saved period snapshot bounds (NULL = legacy calendar month)
ALTER TABLE resumo_mensal
  ADD COLUMN IF NOT EXISTS periodo_inicio DATE NULL,
  ADD COLUMN IF NOT EXISTS periodo_fim DATE NULL;

-- 11.3 DESCONTO_MENSAL: Saved period snapshot bounds (NULL = legacy calendar month)
ALTER TABLE desconto_mensal
  ADD COLUMN IF NOT EXISTS periodo_inicio DATE NULL,
  ADD COLUMN IF NOT EXISTS periodo_fim DATE NULL;



