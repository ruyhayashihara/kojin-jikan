-- FY2026 Fiscal Classification Fields Migration
-- Adds fiscal_data and preservation_data JSON columns to support
-- the Japanese tax reform (令和8年度税制改正) receipt classification
-- See: kakutei_2026.md for full fiscal rules

-- Add fiscal classification fields to recibo table
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS fiscal_data JSONB;
ALTER TABLE recibo ADD COLUMN IF NOT EXISTS preservation_data JSONB;

-- Add fiscal classification fields to despesa table
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS fiscal_data JSONB;
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS preservation_data JSONB;
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS deductible_status TEXT CHECK (deductible_status IN ('deductible', 'partial_apportionment_required', 'non_deductible', 'needs_review'));
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS applied_credit_rate DECIMAL(4,2);
ALTER TABLE despesa ADD COLUMN IF NOT EXISTS municipality_depreciation_alert BOOLEAN DEFAULT FALSE;

-- Create Gin index for JSONB queries (useful for fiscal_data queries)
CREATE INDEX IF NOT EXISTS idx_recibo_fiscal_data_gin ON recibo USING GIN (fiscal_data);
CREATE INDEX IF NOT EXISTS idx_despesa_fiscal_data_gin ON despesa USING GIN (fiscal_data);

-- Create check index on credit status
CREATE INDEX IF NOT EXISTS idx_recibo_credit_status ON recibo ((fiscal_data->>'credit_status'));
CREATE INDEX IF NOT EXISTS idx_despesa_credit_status ON despesa ((fiscal_data->>'credit_status'));

-- Create check index on deduction status
CREATE INDEX IF NOT EXISTS idx_despesa_deductible_status ON despesa (deductible_status);