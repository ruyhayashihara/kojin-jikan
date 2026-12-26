-- ============================================================
-- Custom Payroll / Timesheet Cycle Migration (2026-12-26)
-- Idempotent migration adding:
--  1. perfil_usuario.ciclo_dia_inicio (1..31, default 1 = calendar month)
--  2. resumo_mensal.periodo_inicio / periodo_fim (DATE NULL; NULL = legacy)
--  3. desconto_mensal.periodo_inicio / periodo_fim (DATE NULL; NULL = legacy)
--
-- Notes:
--  - NO backfill is performed; existing rows keep NULL (legacy calendar month).
--  - Does NOT alter resumo_mensal UNIQUE constraint or trabalhador table.
-- ============================================================

-- 1. PERFIL_USUARIO: Custom payroll cycle start day (1..31)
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

-- 2. RESUMO_MENSAL: Saved period snapshot bounds (NULL = legacy calendar month)
ALTER TABLE resumo_mensal
  ADD COLUMN IF NOT EXISTS periodo_inicio DATE NULL,
  ADD COLUMN IF NOT EXISTS periodo_fim DATE NULL;

-- 3. DESCONTO_MENSAL: Saved period snapshot bounds (NULL = legacy calendar month)
ALTER TABLE desconto_mensal
  ADD COLUMN IF NOT EXISTS periodo_inicio DATE NULL,
  ADD COLUMN IF NOT EXISTS periodo_fim DATE NULL;
