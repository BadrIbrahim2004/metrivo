DROP TRIGGER "CashShift_transition_guard" ON public."CashShift";

UPDATE public."CashShift"
SET "autoCloseAt" = NULL
WHERE status = 'OPEN' AND "autoCloseAt" IS NOT NULL;

CREATE TRIGGER "CashShift_transition_guard"
  BEFORE UPDATE ON public."CashShift"
  FOR EACH ROW EXECUTE FUNCTION public.guard_cash_shift_transition();

DROP INDEX IF EXISTS public."CashShift_due_auto_close_idx";
DROP TRIGGER IF EXISTS "Expense_scheduled_close_guard" ON public."Expense";
DROP FUNCTION IF EXISTS public.validate_expense_scheduled_shift_close();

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

CREATE OR REPLACE FUNCTION public.validate_cash_sale_shift()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  shift_status public."CashShiftStatus";
  shift_branch TEXT;
BEGIN
  IF NEW."paymentMethod" <> 'CASH' THEN
    IF NEW."cashShiftId" IS NOT NULL THEN
      RAISE EXCEPTION 'Non-cash sales cannot be assigned to a cash shift';
    END IF;
    RETURN NEW;
  END IF;
  SELECT status, "branchId"
    INTO shift_status, shift_branch
    FROM public."CashShift"
   WHERE id = NEW."cashShiftId" AND "tenantId" = NEW."tenantId"
   FOR UPDATE;
  IF NOT FOUND OR shift_status <> 'OPEN' OR shift_branch <> NEW."branchId" THEN
    RAISE EXCEPTION 'Cash sales require an open cash shift in the same branch';
  END IF;
  RETURN NEW;
END;
$$;
