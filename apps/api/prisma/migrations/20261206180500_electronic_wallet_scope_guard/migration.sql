BEGIN;

ALTER TABLE public."Tenant"
  ADD CONSTRAINT "Tenant_electronic_wallet_scope_required" CHECK (
    NOT "electronicWalletsEnabled"
    OR "electronicWalletsScope" IS NOT NULL
  );

COMMIT;
