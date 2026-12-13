ALTER TABLE "Sale"
  ADD COLUMN "voidedAt" TIMESTAMPTZ(6),
  ADD COLUMN "voidReason" VARCHAR(500),
  ADD COLUMN "voidedByUserId" TEXT,
  ADD COLUMN "voidIdempotencyKey" VARCHAR(128),
  ADD COLUMN "voidRequestHash" CHAR(64);

ALTER TABLE "Sale"
  ADD CONSTRAINT "Sale_voidedByUserId_fkey"
  FOREIGN KEY ("voidedByUserId")
  REFERENCES "User"(id)
  ON DELETE RESTRICT
  ON UPDATE CASCADE;

CREATE UNIQUE INDEX "Sale_tenantId_branchId_voidedByUserId_voidIdempotencyKey_key"
  ON "Sale"("tenantId", "branchId", "voidedByUserId", "voidIdempotencyKey");

ALTER TABLE "Sale"
  ADD CONSTRAINT "Sale_void_audit_consistent"
  CHECK (
    (
      "voidedAt" IS NULL
      AND "voidReason" IS NULL
      AND "voidedByUserId" IS NULL
      AND "voidIdempotencyKey" IS NULL
      AND "voidRequestHash" IS NULL
    )
    OR
    (
      "voidedAt" IS NOT NULL
      AND "voidReason" IS NOT NULL
      AND length(trim("voidReason")) BETWEEN 5 AND 500
      AND "voidedByUserId" IS NOT NULL
      AND "voidIdempotencyKey" IS NOT NULL
      AND "voidRequestHash" IS NOT NULL
    )
  );

CREATE OR REPLACE FUNCTION public.reject_sale_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
    AND OLD."voidedAt" IS NULL
    AND OLD."voidReason" IS NULL
    AND OLD."voidedByUserId" IS NULL
    AND OLD."voidIdempotencyKey" IS NULL
    AND OLD."voidRequestHash" IS NULL
    AND NEW."voidedAt" IS NOT NULL
    AND NEW."voidReason" IS NOT NULL
    AND NEW."voidedByUserId" IS NOT NULL
    AND NEW."voidIdempotencyKey" IS NOT NULL
    AND NEW."voidRequestHash" IS NOT NULL
    AND (to_jsonb(OLD) - ARRAY[
      'voidedAt', 'voidReason', 'voidedByUserId',
      'voidIdempotencyKey', 'voidRequestHash'
    ]) = (to_jsonb(NEW) - ARRAY[
      'voidedAt', 'voidReason', 'voidedByUserId',
      'voidIdempotencyKey', 'voidRequestHash'
    ]) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Completed sales are immutable';
END;
$$;
