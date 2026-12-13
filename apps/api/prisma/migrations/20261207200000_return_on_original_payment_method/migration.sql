BEGIN;

ALTER TYPE public."CashSettlementMethod" ADD VALUE 'INSTAPAY';
ALTER TYPE public."CashSettlementMethod" ADD VALUE 'WALLET';
ALTER TYPE public."CashSettlementMethod" ADD VALUE 'FAWRY';

ALTER TABLE public."ElectronicWalletMovement"
  DROP CONSTRAINT "ElectronicWalletMovement_source_check";

ALTER TABLE public."ElectronicWalletMovement"
  ADD CONSTRAINT "ElectronicWalletMovement_source_check"
  CHECK ("sourceType" IN ('MANUAL', 'SALE', 'EXPENSE', 'EXPENSE_VOID', 'REFUND'));

COMMIT;
