CREATE OR REPLACE FUNCTION public.validate_expense_shift_and_balance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  shift_status public."CashShiftStatus";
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
    RAISE EXCEPTION 'Cash expenses require an open cash shift';
  END IF;
  RETURN NEW;
END;
$$;
