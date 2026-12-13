BEGIN;

ALTER TABLE public."CashShift"
  ADD COLUMN "cashierName" VARCHAR(120);

COMMIT;
