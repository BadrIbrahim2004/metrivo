ALTER TABLE public."CashShift"
  ADD COLUMN "autoCloseAt" TIMESTAMPTZ(6),
  ADD COLUMN "autoClosed" BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX "CashShift_due_auto_close_idx"
  ON public."CashShift" ("autoCloseAt", id)
  WHERE status = 'OPEN' AND "autoCloseAt" IS NOT NULL;

ALTER TABLE public."CashShift"
  DROP CONSTRAINT "CashShift_closed_fields_check",
  ADD CONSTRAINT "CashShift_closed_fields_check" CHECK (
    (status = 'OPEN' AND "closedByUserId" IS NULL AND "closedAt" IS NULL
      AND "expectedCash" IS NULL AND "countedCash" IS NULL AND discrepancy IS NULL
      AND "autoClosed" = FALSE)
    OR
    (status = 'CLOSED' AND "closedAt" IS NOT NULL AND "expectedCash" IS NOT NULL
      AND (
        ("autoClosed" = TRUE AND "closedByUserId" IS NULL
          AND "countedCash" IS NULL AND discrepancy IS NULL AND "vaultDeposit" = 0)
        OR
        ("autoClosed" = FALSE AND "closedByUserId" IS NOT NULL
          AND "countedCash" IS NOT NULL
          AND discrepancy = "countedCash" - "expectedCash")
      )
    )
  );

ALTER TABLE public."CashAuditLog"
  ALTER COLUMN "actorUserId" DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.validate_cash_ledger_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  shift_status public."CashShiftStatus";
  auto_close_at TIMESTAMPTZ;
BEGIN
  IF NEW."cashShiftId" IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT status, "autoCloseAt"
    INTO shift_status, auto_close_at
    FROM public."CashShift"
   WHERE id = NEW."cashShiftId"
     AND "tenantId" = NEW."tenantId"
     AND "branchId" = NEW."branchId"
   FOR UPDATE;
  IF NOT FOUND OR shift_status <> 'OPEN'
     OR (auto_close_at IS NOT NULL AND auto_close_at <= CURRENT_TIMESTAMP) THEN
    RAISE EXCEPTION 'Cash ledger entries require a shift before its scheduled close';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_cash_sale_shift()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  shift_status public."CashShiftStatus";
  shift_branch TEXT;
  auto_close_at TIMESTAMPTZ;
BEGIN
  IF NEW."paymentMethod" <> 'CASH' THEN
    IF NEW."cashShiftId" IS NOT NULL THEN
      RAISE EXCEPTION 'Non-cash sales cannot be assigned to a cash shift';
    END IF;
    RETURN NEW;
  END IF;
  SELECT status, "branchId", "autoCloseAt"
    INTO shift_status, shift_branch, auto_close_at
    FROM public."CashShift"
   WHERE id = NEW."cashShiftId" AND "tenantId" = NEW."tenantId"
   FOR UPDATE;
  IF NOT FOUND OR shift_status <> 'OPEN' OR shift_branch <> NEW."branchId"
     OR (auto_close_at IS NOT NULL AND auto_close_at <= CURRENT_TIMESTAMP) THEN
    RAISE EXCEPTION 'Cash sales require a shift before its scheduled close';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.validate_expense_scheduled_shift_close()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  shift_status public."CashShiftStatus";
  auto_close_at TIMESTAMPTZ;
BEGIN
  IF NEW.method <> 'CASH' THEN
    RETURN NEW;
  END IF;
  SELECT status, "autoCloseAt"
    INTO shift_status, auto_close_at
    FROM public."CashShift"
   WHERE id = NEW."cashShiftId"
     AND "tenantId" = NEW."tenantId"
     AND "branchId" = NEW."branchId"
   FOR UPDATE;
  IF NOT FOUND OR shift_status <> 'OPEN'
     OR (auto_close_at IS NOT NULL AND auto_close_at <= CURRENT_TIMESTAMP) THEN
    RAISE EXCEPTION 'Cash expenses require a shift before its scheduled close';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Expense_scheduled_close_guard"
  BEFORE INSERT ON public."Expense"
  FOR EACH ROW EXECUTE FUNCTION public.validate_expense_scheduled_shift_close();
