BEGIN;

ALTER TYPE public."StockTransferStatus" RENAME TO "StockTransferStatus_old";
CREATE TYPE public."StockTransferStatus" AS ENUM (
  'COMPLETED',
  'IN_TRANSIT',
  'RECEIVED',
  'RECEIVED_WITH_VARIANCE',
  'REJECTED'
);
ALTER TABLE public."StockTransfer"
  ALTER COLUMN status DROP DEFAULT,
  ALTER COLUMN status TYPE public."StockTransferStatus"
    USING status::text::public."StockTransferStatus",
  ALTER COLUMN status SET DEFAULT 'IN_TRANSIT';
DROP TYPE public."StockTransferStatus_old";

ALTER TABLE public."StockTransfer"
  ADD COLUMN "receivedQuantity" NUMERIC(18, 6) NOT NULL DEFAULT 0,
  ADD COLUMN "returnedQuantity" NUMERIC(18, 6) NOT NULL DEFAULT 0,
  ADD COLUMN "resolvedByUserId" TEXT,
  ADD COLUMN "resolvedAt" TIMESTAMPTZ(6),
  ADD COLUMN "resolutionNote" VARCHAR(500),
  ADD CONSTRAINT "StockTransfer_received_quantity_range"
    CHECK ("receivedQuantity" >= 0 AND "receivedQuantity" <= "baseQuantity"),
  ADD CONSTRAINT "StockTransfer_returned_quantity_range"
    CHECK ("returnedQuantity" >= 0 AND "returnedQuantity" <= "baseQuantity"),
  ADD CONSTRAINT "StockTransfer_resolution_fields_check" CHECK (
    (status IN ('COMPLETED', 'IN_TRANSIT')
      AND "receivedQuantity" = 0 AND "returnedQuantity" = 0
      AND "resolvedByUserId" IS NULL AND "resolvedAt" IS NULL
      AND "resolutionNote" IS NULL)
    OR (status = 'RECEIVED'
      AND "receivedQuantity" = "baseQuantity" AND "returnedQuantity" = 0
      AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL)
    OR (status = 'RECEIVED_WITH_VARIANCE'
      AND "receivedQuantity" > 0 AND "receivedQuantity" < "baseQuantity"
      AND "returnedQuantity" = 0
      AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL)
    OR (status = 'REJECTED'
      AND "receivedQuantity" = 0
      AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL)
  ),
  ADD CONSTRAINT "StockTransfer_resolver_fkey"
    FOREIGN KEY ("resolvedByUserId")
    REFERENCES public."User"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE;

DROP TRIGGER "StockTransfer_no_mutation" ON public."StockTransfer";
CREATE OR REPLACE FUNCTION public.guard_stock_transfer_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.status <> 'IN_TRANSIT'
     OR NEW.status NOT IN ('RECEIVED', 'RECEIVED_WITH_VARIANCE', 'REJECTED')
     OR (to_jsonb(NEW) - ARRAY[
       'status', 'receivedQuantity', 'returnedQuantity',
       'resolvedByUserId', 'resolvedAt', 'resolutionNote'
     ]) <> (to_jsonb(OLD) - ARRAY[
       'status', 'receivedQuantity', 'returnedQuantity',
       'resolvedByUserId', 'resolvedAt', 'resolutionNote'
     ]) THEN
    RAISE EXCEPTION 'Stock transfers may only be resolved once from IN_TRANSIT';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "StockTransfer_no_mutation"
  BEFORE UPDATE ON public."StockTransfer"
  FOR EACH ROW EXECUTE FUNCTION public.guard_stock_transfer_transition();

COMMIT;
