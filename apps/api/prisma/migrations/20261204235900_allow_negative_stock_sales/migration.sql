BEGIN;

ALTER TABLE public."InventoryMovement"
  DROP CONSTRAINT "InventoryMovement_balance_nonnegative",
  ADD CONSTRAINT "InventoryMovement_balance_nonnegative"
    CHECK (
      "quantityAfter" >= 0
      OR "saleId" IS NOT NULL
      OR ("quantityBefore" < 0 AND "quantityDelta" > 0)
    );

CREATE OR REPLACE FUNCTION public.enforce_nonnegative_inventory_movement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_quantity NUMERIC(18, 6);
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtext(NEW."tenantId"),
    hashtext(NEW."branchId" || ':' || NEW."productId")
  );

  SELECT COALESCE(SUM("quantityDelta"), 0)
    INTO current_quantity
    FROM public."InventoryMovement"
   WHERE "tenantId" = NEW."tenantId"
     AND "branchId" = NEW."branchId"
     AND "productId" = NEW."productId";

  NEW."quantityBefore" := current_quantity;
  NEW."quantityAfter" := current_quantity + NEW."quantityDelta";
  IF (
       NEW."quantityAfter" < 0
       AND NEW."saleId" IS NULL
       AND NOT (current_quantity < 0 AND NEW."quantityDelta" > 0)
     )
     OR NEW."quantityAfter" > 2000000000 THEN
    RAISE EXCEPTION 'Inventory quantity would be out of range';
  END IF;

  IF NEW."purchaseItemId" IS NOT NULL THEN
    NEW."movementType" := 'PURCHASE';
  ELSIF NEW."saleId" IS NOT NULL THEN
    NEW."movementType" := 'SALE';
  ELSIF NEW."saleReturnId" IS NOT NULL THEN
    NEW."movementType" := 'RETURN';
  ELSIF NEW."stockTransferId" IS NOT NULL THEN
    NEW."movementType" := CASE WHEN NEW."quantityDelta" > 0
      THEN 'TRANSFER_IN'::public."InventoryMovementType"
      ELSE 'TRANSFER_OUT'::public."InventoryMovementType" END;
  ELSIF NEW."productionBatchId" IS NOT NULL THEN
    NEW."movementType" := CASE WHEN NEW."quantityDelta" > 0
      THEN 'PRODUCTION_IN'::public."InventoryMovementType"
      ELSE 'PRODUCTION_OUT'::public."InventoryMovementType" END;
  ELSIF NEW."wasteRecordId" IS NOT NULL THEN
    NEW."movementType" := 'WASTE';
  ELSIF NEW."stockCountId" IS NOT NULL THEN
    NEW."movementType" := 'STOCK_COUNT';
  ELSIF NEW."reversalOfMovementId" IS NOT NULL THEN
    NEW."movementType" := 'ADJUSTMENT';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
