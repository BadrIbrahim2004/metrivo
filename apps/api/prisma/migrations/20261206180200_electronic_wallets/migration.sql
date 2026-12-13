BEGIN;

ALTER TABLE public."Tenant"
  ADD COLUMN "electronicWalletsEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "electronicWalletsScope" VARCHAR(20),
  ADD COLUMN "electronicWalletsCycleId" TEXT,
  ADD CONSTRAINT "Tenant_electronic_wallets_settings_check" CHECK (
    (
      "electronicWalletsEnabled" = TRUE
      AND "electronicWalletsScope" IN ('BRANCH', 'TENANT')
      AND "electronicWalletsCycleId" IS NOT NULL
    )
    OR
    (
      "electronicWalletsEnabled" = FALSE
      AND "electronicWalletsScope" IS NULL
      AND "electronicWalletsCycleId" IS NULL
    )
  );

ALTER TYPE public."ExpensePaymentMethod" ADD VALUE 'INSTAPAY';
ALTER TYPE public."ExpensePaymentMethod" ADD VALUE 'WALLET';
ALTER TYPE public."ExpensePaymentMethod" ADD VALUE 'FAWRY';

ALTER TABLE public."Expense"
  ADD COLUMN "walletCycleId" TEXT;

CREATE TABLE public."ElectronicWalletMovement" (
  id TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "cycleId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "idempotencyKey" VARCHAR(128) NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "walletType" VARCHAR(24) NOT NULL,
  direction VARCHAR(8) NOT NULL,
  "sourceType" VARCHAR(24) NOT NULL,
  "sourceId" TEXT,
  amount NUMERIC(12, 2) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ElectronicWalletMovement_wallet_type_check"
    CHECK ("walletType" IN ('VODAFONE_CASH', 'INSTAPAY', 'FAWRY')),
  CONSTRAINT "ElectronicWalletMovement_direction_check"
    CHECK (direction IN ('IN', 'OUT')),
  CONSTRAINT "ElectronicWalletMovement_source_check"
    CHECK ("sourceType" IN ('MANUAL', 'SALE', 'EXPENSE', 'EXPENSE_VOID')),
  CONSTRAINT "ElectronicWalletMovement_source_id_check"
    CHECK (
      ("sourceType" = 'MANUAL' AND "sourceId" IS NULL)
      OR ("sourceType" <> 'MANUAL' AND "sourceId" IS NOT NULL)
    ),
  CONSTRAINT "ElectronicWalletMovement_amount_check"
    CHECK (amount > 0),
  CONSTRAINT "ElectronicWalletMovement_reason_check"
    CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  CONSTRAINT "ElectronicWalletMovement_tenant_actor_idempotency_key"
    UNIQUE ("tenantId", "actorUserId", "idempotencyKey"),
  CONSTRAINT "ElectronicWalletMovement_tenant_fkey"
    FOREIGN KEY ("tenantId") REFERENCES public."Tenant"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ElectronicWalletMovement_branch_tenant_fkey"
    FOREIGN KEY ("branchId", "tenantId")
    REFERENCES public."Branch"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ElectronicWalletMovement_actor_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES public."User"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ElectronicWalletMovement_source_unique"
  ON public."ElectronicWalletMovement"
    ("tenantId", "cycleId", "walletType", "sourceType", "sourceId")
  WHERE "sourceId" IS NOT NULL;
CREATE INDEX "ElectronicWalletMovement_balance_idx"
  ON public."ElectronicWalletMovement"
    ("tenantId", "cycleId", "walletType", "branchId");
CREATE INDEX "ElectronicWalletMovement_history_idx"
  ON public."ElectronicWalletMovement"
    ("tenantId", "branchId", "cycleId", "createdAt" DESC);

CREATE FUNCTION public.reject_electronic_wallet_movement_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'Electronic wallet movements are immutable';
END;
$$;
CREATE TRIGGER "ElectronicWalletMovement_no_mutation"
  BEFORE UPDATE OR DELETE ON public."ElectronicWalletMovement"
  FOR EACH ROW EXECUTE FUNCTION public.reject_electronic_wallet_movement_mutation();
CREATE TRIGGER "ElectronicWalletMovement_no_truncate"
  BEFORE TRUNCATE ON public."ElectronicWalletMovement"
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_electronic_wallet_movement_mutation();

CREATE OR REPLACE FUNCTION public.guard_expense_void_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.status <> 'ACTIVE' OR NEW.status <> 'VOIDED'
     OR NEW.id <> OLD.id OR NEW."tenantId" <> OLD."tenantId"
     OR NEW."branchId" <> OLD."branchId"
     OR NEW."cashShiftId" IS DISTINCT FROM OLD."cashShiftId"
     OR NEW."cashSource" IS DISTINCT FROM OLD."cashSource"
     OR NEW."walletCycleId" IS DISTINCT FROM OLD."walletCycleId"
     OR NEW."actorUserId" <> OLD."actorUserId"
     OR NEW."idempotencyKey" <> OLD."idempotencyKey"
     OR NEW."requestHash" <> OLD."requestHash"
     OR NEW.category <> OLD.category OR NEW.description <> OLD.description
     OR NEW.amount <> OLD.amount OR NEW.method <> OLD.method
     OR NEW."expenseDate" <> OLD."expenseDate"
     OR NEW."createdAt" <> OLD."createdAt"
     OR NEW."voidedByUserId" IS NULL OR NEW."voidedAt" IS NULL THEN
    RAISE EXCEPTION 'Expenses may only transition once from ACTIVE to VOIDED';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON TABLE public."ElectronicWalletMovement" FROM PUBLIC;

COMMIT;
