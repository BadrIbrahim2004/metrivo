BEGIN;

CREATE TYPE public."CashVaultMovementType" AS ENUM ('CASH_IN', 'CASH_OUT');
CREATE TYPE public."ExpenseCashSource" AS ENUM ('SHIFT', 'VAULT');

ALTER TABLE public."CashShift"
  ADD COLUMN "vaultDeposit" NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD CONSTRAINT "CashShift_vault_deposit_check" CHECK (
    "vaultDeposit" >= 0
    AND (
      (status = 'OPEN' AND "vaultDeposit" = 0)
      OR
      (status = 'CLOSED' AND "vaultDeposit" <= "countedCash")
    )
  );

ALTER TABLE public."CashAuditLog"
  ALTER COLUMN "cashShiftId" DROP NOT NULL;

ALTER TABLE public."SaleReturnSettlement"
  ALTER COLUMN "cashShiftId" DROP NOT NULL;

ALTER TABLE public."Expense"
  ADD COLUMN "cashSource" public."ExpenseCashSource";
UPDATE public."Expense"
   SET "cashSource" = CASE WHEN method = 'CASH' THEN 'SHIFT'::public."ExpenseCashSource" END;
ALTER TABLE public."Expense"
  DROP CONSTRAINT "Expense_cash_method_requires_shift",
  ADD CONSTRAINT "Expense_cash_source_check" CHECK (
    (
      method = 'CASH'
      AND (
        ("cashSource" = 'SHIFT' AND "cashShiftId" IS NOT NULL)
        OR ("cashSource" = 'VAULT' AND "cashShiftId" IS NULL)
      )
    )
    OR
    (
      method <> 'CASH'
      AND "cashSource" IS NULL
      AND "cashShiftId" IS NULL
    )
  );

CREATE TABLE public."CashVaultMovement" (
  id TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "idempotencyKey" VARCHAR(128) NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  type public."CashVaultMovementType" NOT NULL,
  "sourceType" VARCHAR(32) NOT NULL,
  "sourceId" TEXT,
  amount NUMERIC(12, 2) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CashVaultMovement_amount_positive" CHECK (amount > 0),
  CONSTRAINT "CashVaultMovement_reason_nonblank"
    CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  CONSTRAINT "CashVaultMovement_source_check" CHECK (
    "sourceType" IN ('MANUAL', 'SHIFT_CLOSE', 'EXPENSE', 'EXPENSE_VOID', 'REFUND')
  ),
  CONSTRAINT "CashVaultMovement_source_id_check" CHECK (
    ("sourceType" = 'MANUAL' AND "sourceId" IS NULL)
    OR ("sourceType" <> 'MANUAL' AND "sourceId" IS NOT NULL)
  ),
  CONSTRAINT "CashVaultMovement_tenant_actor_idempotency_key"
    UNIQUE ("tenantId", "actorUserId", "idempotencyKey"),
  CONSTRAINT "CashVaultMovement_tenant_fkey"
    FOREIGN KEY ("tenantId") REFERENCES public."Tenant"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CashVaultMovement_branch_tenant_fkey"
    FOREIGN KEY ("branchId", "tenantId")
    REFERENCES public."Branch"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CashVaultMovement_actor_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES public."User"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CashVaultMovement_source_unique"
  ON public."CashVaultMovement" ("tenantId", "branchId", "sourceType", "sourceId")
  WHERE "sourceId" IS NOT NULL;
CREATE INDEX "CashVaultMovement_tenant_branch_created_idx"
  ON public."CashVaultMovement" ("tenantId", "branchId", "createdAt");

CREATE OR REPLACE FUNCTION public.guard_cash_shift_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.status <> 'OPEN' OR NEW.status <> 'CLOSED'
     OR NEW.id <> OLD.id OR NEW."tenantId" <> OLD."tenantId"
     OR NEW."branchId" <> OLD."branchId"
     OR NEW."openedByUserId" <> OLD."openedByUserId"
     OR NEW."openingCash" <> OLD."openingCash"
     OR NEW."openedAt" <> OLD."openedAt"
     OR OLD."vaultDeposit" <> 0
     OR NEW."vaultDeposit" < 0
     OR NEW."vaultDeposit" > NEW."countedCash" THEN
    RAISE EXCEPTION 'Cash shifts may only transition once from OPEN to CLOSED';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.record_shift_vault_deposit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public."CashVaultMovement"
    (id, "tenantId", "branchId", "actorUserId", "idempotencyKey", "requestHash",
     type, "sourceType", "sourceId", amount, reason, "createdAt")
  VALUES
    ('shift-vault-' || NEW.id, NEW."tenantId", NEW."branchId", NEW."closedByUserId",
     'shift-close-' || NEW.id, repeat('0', 64), 'CASH_IN', 'SHIFT_CLOSE', NEW.id,
     NEW."vaultDeposit", 'Shift close transfer', CURRENT_TIMESTAMP);
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CashShift_vault_deposit"
  AFTER UPDATE OF status ON public."CashShift"
  FOR EACH ROW
  WHEN (OLD.status = 'OPEN' AND NEW.status = 'CLOSED' AND NEW."vaultDeposit" > 0)
  EXECUTE FUNCTION public.record_shift_vault_deposit();

CREATE OR REPLACE FUNCTION public.validate_cash_ledger_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  shift_status public."CashShiftStatus";
BEGIN
  IF NEW."cashShiftId" IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT status INTO shift_status
    FROM public."CashShift"
   WHERE id = NEW."cashShiftId"
     AND "tenantId" = NEW."tenantId"
     AND "branchId" = NEW."branchId"
   FOR UPDATE;
  IF NOT FOUND OR shift_status <> 'OPEN' THEN
    RAISE EXCEPTION 'Cash ledger entries require an open shift in the same branch';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_cash_refund_drawer_balance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  expected_cash NUMERIC(12, 2);
BEGIN
  IF NEW.method <> 'CASH' OR NEW."cashShiftId" IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM public."CashShift"
   WHERE id = NEW."cashShiftId" AND "tenantId" = NEW."tenantId"
   FOR UPDATE;
  SELECT public.compute_expected_drawer_cash(NEW."cashShiftId", NEW."tenantId")
    INTO expected_cash;
  IF NEW.amount > expected_cash THEN
    RAISE EXCEPTION 'Cash drawer balance is insufficient for refund settlement';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.record_vault_refund_settlement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.method = 'CASH' AND NEW."cashShiftId" IS NULL THEN
    INSERT INTO public."CashVaultMovement"
      (id, "tenantId", "branchId", "actorUserId", "idempotencyKey", "requestHash",
       type, "sourceType", "sourceId", amount, reason, "createdAt")
    VALUES
      ('refund-vault-' || NEW."saleReturnId", NEW."tenantId", NEW."branchId",
       NEW."actorUserId", 'refund-vault-' || NEW."saleReturnId", repeat('0', 64),
       'CASH_OUT', 'REFUND', NEW."saleReturnId", NEW.amount,
       'Cash refund settlement', NEW."settledAt");
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "SaleReturnSettlement_vault_refund"
  AFTER INSERT ON public."SaleReturnSettlement"
  FOR EACH ROW EXECUTE FUNCTION public.record_vault_refund_settlement();

CREATE OR REPLACE FUNCTION public.validate_expense_shift_and_balance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  shift_status public."CashShiftStatus";
  expected_cash NUMERIC(12, 2);
BEGIN
  IF NEW.method <> 'CASH' OR NEW."cashSource" = 'VAULT' THEN
    RETURN NEW;
  END IF;
  SELECT status INTO shift_status
    FROM public."CashShift"
   WHERE id = NEW."cashShiftId"
     AND "tenantId" = NEW."tenantId"
     AND "branchId" = NEW."branchId"
   FOR UPDATE;
  IF NOT FOUND OR shift_status <> 'OPEN' THEN
    RAISE EXCEPTION 'Cash expenses from the drawer require an open shift';
  END IF;
  SELECT public.compute_expected_drawer_cash(NEW."cashShiftId", NEW."tenantId")
    INTO expected_cash;
  IF NEW.amount > expected_cash THEN
    RAISE EXCEPTION 'Cash drawer balance is insufficient for this expense';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.record_vault_expense_movement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.method = 'CASH' AND NEW."cashSource" = 'VAULT' THEN
    INSERT INTO public."CashVaultMovement"
      (id, "tenantId", "branchId", "actorUserId", "idempotencyKey", "requestHash",
       type, "sourceType", "sourceId", amount, reason, "createdAt")
    VALUES
      ('expense-vault-' || NEW.id, NEW."tenantId", NEW."branchId", NEW."actorUserId",
       'expense-vault-' || NEW.id, repeat('0', 64), 'CASH_OUT', 'EXPENSE', NEW.id,
       NEW.amount, NEW.category || ': ' || NEW.description, NEW."createdAt");
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Expense_vault_movement"
  AFTER INSERT ON public."Expense"
  FOR EACH ROW EXECUTE FUNCTION public.record_vault_expense_movement();

CREATE FUNCTION public.reverse_vault_expense_movement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.status = 'ACTIVE' AND NEW.status = 'VOIDED'
     AND NEW.method = 'CASH' AND NEW."cashSource" = 'VAULT' THEN
    INSERT INTO public."CashVaultMovement"
      (id, "tenantId", "branchId", "actorUserId", "idempotencyKey", "requestHash",
       type, "sourceType", "sourceId", amount, reason, "createdAt")
    VALUES
      ('expense-void-vault-' || NEW.id, NEW."tenantId", NEW."branchId",
       NEW."voidedByUserId", 'expense-void-vault-' || NEW.id, repeat('0', 64),
       'CASH_IN', 'EXPENSE_VOID', NEW.id, NEW.amount,
       'Expense void reversal: ' || NEW.category, NEW."voidedAt");
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Expense_vault_void_reversal"
  AFTER UPDATE OF status ON public."Expense"
  FOR EACH ROW EXECUTE FUNCTION public.reverse_vault_expense_movement();

CREATE TRIGGER "CashVaultMovement_no_mutation"
  BEFORE UPDATE OR DELETE ON public."CashVaultMovement"
  FOR EACH ROW EXECUTE FUNCTION public.reject_cash_ledger_mutation();
CREATE TRIGGER "CashVaultMovement_no_truncate"
  BEFORE TRUNCATE ON public."CashVaultMovement"
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_cash_ledger_mutation();

REVOKE ALL ON TABLE public."CashVaultMovement" FROM PUBLIC;

COMMIT;
