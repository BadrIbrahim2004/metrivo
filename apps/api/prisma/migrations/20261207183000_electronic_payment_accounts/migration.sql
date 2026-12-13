BEGIN;

ALTER TABLE public."ElectronicWalletMovement"
  DROP CONSTRAINT "ElectronicWalletMovement_wallet_type_check";

ALTER TABLE public."ElectronicWalletMovement"
  ADD CONSTRAINT "ElectronicWalletMovement_wallet_type_check"
  CHECK ("walletType" IN (
    'VODAFONE_CASH',
    'INSTAPAY',
    'FAWRY',
    'CARD',
    'BANK_TRANSFER',
    'OTHER'
  ));

COMMIT;
