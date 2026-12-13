BEGIN;

ALTER TABLE public."Tenant"
  ADD COLUMN "cashVaultEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "cashVaultScope" VARCHAR(20),
  ADD COLUMN "cashVaultCycleId" TEXT;

UPDATE public."Tenant"
   SET "cashVaultEnabled" = TRUE,
       "cashVaultScope" = 'BRANCH',
       "cashVaultCycleId" = gen_random_uuid()::text;

ALTER TABLE public."Tenant"
  ADD CONSTRAINT "Tenant_cash_vault_settings_check" CHECK (
    (
      "cashVaultEnabled" = TRUE
      AND "cashVaultScope" IS NOT NULL
      AND "cashVaultScope" IN ('BRANCH', 'TENANT')
      AND "cashVaultCycleId" IS NOT NULL
    )
    OR
    (
      "cashVaultEnabled" = FALSE
      AND "cashVaultScope" IS NULL
    )
  );

ALTER TABLE public."CashVaultMovement"
  ADD COLUMN "cashVaultCycleId" TEXT;

ALTER TABLE public."CashVaultMovement"
  DISABLE TRIGGER "CashVaultMovement_no_mutation";

UPDATE public."CashVaultMovement" movement
   SET "cashVaultCycleId" = tenant."cashVaultCycleId"
  FROM public."Tenant" tenant
 WHERE tenant.id = movement."tenantId";

ALTER TABLE public."CashVaultMovement"
  ENABLE TRIGGER "CashVaultMovement_no_mutation";

ALTER TABLE public."CashVaultMovement"
  ALTER COLUMN "cashVaultCycleId" SET NOT NULL,
  DROP CONSTRAINT "CashVaultMovement_source_check",
  ADD CONSTRAINT "CashVaultMovement_source_check" CHECK (
    "sourceType" IN (
      'MANUAL', 'SHIFT_CLOSE', 'EXPENSE', 'EXPENSE_VOID', 'REFUND',
      'OWNER_SETTLEMENT'
    )
  );

CREATE INDEX "CashVaultMovement_tenant_cycle_branch_created_idx"
  ON public."CashVaultMovement"
    ("tenantId", "cashVaultCycleId", "branchId", "createdAt");

CREATE FUNCTION public.assign_cash_vault_cycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  vault_enabled BOOLEAN;
  active_cycle TEXT;
BEGIN
  SELECT "cashVaultEnabled", "cashVaultCycleId"
    INTO vault_enabled, active_cycle
    FROM public."Tenant"
   WHERE id = NEW."tenantId"
   FOR UPDATE;

  IF NOT FOUND OR NOT vault_enabled OR active_cycle IS NULL THEN
    RAISE EXCEPTION 'Cash vault must be enabled before recording vault movements';
  END IF;

  NEW."cashVaultCycleId" := active_cycle;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "CashVaultMovement_assign_cycle"
  BEFORE INSERT ON public."CashVaultMovement"
  FOR EACH ROW EXECUTE FUNCTION public.assign_cash_vault_cycle();

COMMIT;
