BEGIN;

CREATE TABLE public."ProductionOrder" (
  id TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "idempotencyKey" VARCHAR(128) NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "negativeStockOverride" BOOLEAN NOT NULL DEFAULT FALSE,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductionOrder_id_tenant_branch_key"
    UNIQUE (id, "tenantId", "branchId"),
  CONSTRAINT "ProductionOrder_tenant_fkey"
    FOREIGN KEY ("tenantId") REFERENCES public."Tenant"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProductionOrder_branch_tenant_fkey"
    FOREIGN KEY ("branchId", "tenantId")
    REFERENCES public."Branch"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProductionOrder_actor_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES public."User"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ProductionOrder_tenant_branch_actor_idempotency_key"
  ON public."ProductionOrder" ("tenantId", "branchId", "actorUserId", "idempotencyKey");
CREATE INDEX "ProductionOrder_tenant_branch_created_idx"
  ON public."ProductionOrder" ("tenantId", "branchId", "createdAt");

CREATE TABLE public."ProductionOrderLine" (
  id TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "lineNumber" INTEGER NOT NULL,
  "recipeId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "productName" TEXT NOT NULL,
  "productSku" TEXT NOT NULL,
  "outputQuantity" NUMERIC(18, 6) NOT NULL,
  "baseUnit" VARCHAR(24) NOT NULL,
  "yieldQuantity" INTEGER NOT NULL,
  CONSTRAINT "ProductionOrderLine_quantity_positive"
    CHECK ("outputQuantity" > 0),
  CONSTRAINT "ProductionOrderLine_number_positive"
    CHECK ("lineNumber" > 0),
  CONSTRAINT "ProductionOrderLine_yield_positive"
    CHECK ("yieldQuantity" > 0),
  CONSTRAINT "ProductionOrderLine_id_tenant_key"
    UNIQUE (id, "tenantId"),
  CONSTRAINT "ProductionOrderLine_order_line_number_key"
    UNIQUE ("orderId", "tenantId", "lineNumber"),
  CONSTRAINT "ProductionOrderLine_order_tenant_branch_fkey"
    FOREIGN KEY ("orderId", "tenantId", "branchId")
    REFERENCES public."ProductionOrder"(id, "tenantId", "branchId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProductionOrderLine_recipe_tenant_fkey"
    FOREIGN KEY ("recipeId", "tenantId")
    REFERENCES public."Recipe"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProductionOrderLine_product_tenant_fkey"
    FOREIGN KEY ("productId", "tenantId")
    REFERENCES public."Product"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProductionOrderLine_product_branch_fkey"
    FOREIGN KEY ("tenantId", "productId", "branchId")
    REFERENCES public."ProductBranch"("tenantId", "productId", "branchId")
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "ProductionOrderLine_order_idx"
  ON public."ProductionOrderLine" ("orderId", "tenantId", "lineNumber");

ALTER TABLE public."InventoryMovement"
  ADD COLUMN "productionOrderLineId" TEXT,
  DROP CONSTRAINT "InventoryMovement_one_source_check",
  ADD CONSTRAINT "InventoryMovement_one_source_check" CHECK (
    num_nonnulls(
      "saleId", "saleReturnId", "purchaseItemId", "stockTransferId",
      "productionBatchId", "productionOrderLineId", "wasteRecordId",
      "stockCountId", "reversalOfMovementId"
    ) <= 1
  ),
  ADD CONSTRAINT "InventoryMovement_production_order_line_tenant_fkey"
    FOREIGN KEY ("productionOrderLineId", "tenantId")
    REFERENCES public."ProductionOrderLine"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "InventoryMovement_balance_nonnegative",
  ADD CONSTRAINT "InventoryMovement_balance_nonnegative" CHECK (
    "quantityAfter" >= 0
    OR "saleId" IS NOT NULL
    OR "productionOrderLineId" IS NOT NULL
    OR ("quantityBefore" < 0 AND "quantityDelta" > 0)
  );
CREATE UNIQUE INDEX "InventoryMovement_production_order_line_product_key"
  ON public."InventoryMovement" ("productionOrderLineId", "productId", "tenantId")
  WHERE "productionOrderLineId" IS NOT NULL;
CREATE INDEX "InventoryMovement_production_order_line_idx"
  ON public."InventoryMovement" ("productionOrderLineId", "tenantId")
  WHERE "productionOrderLineId" IS NOT NULL;

CREATE OR REPLACE FUNCTION public.enforce_nonnegative_inventory_movement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_quantity NUMERIC(18, 6);
  order_allows_negative BOOLEAN;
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
  IF NEW."productionOrderLineId" IS NOT NULL THEN
    SELECT po."negativeStockOverride"
      INTO order_allows_negative
      FROM public."ProductionOrderLine" pol
      JOIN public."ProductionOrder" po
        ON po.id = pol."orderId" AND po."tenantId" = pol."tenantId"
     WHERE pol.id = NEW."productionOrderLineId"
       AND pol."tenantId" = NEW."tenantId"
       AND pol."branchId" = NEW."branchId";
    IF order_allows_negative IS NULL THEN
      RAISE EXCEPTION 'Production order line is invalid for this movement';
    END IF;
  END IF;

  IF (
       NEW."quantityAfter" < 0
       AND NEW."saleId" IS NULL
       AND NOT (
         NEW."productionOrderLineId" IS NOT NULL
         AND order_allows_negative
       )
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
  ELSIF NEW."productionBatchId" IS NOT NULL
     OR NEW."productionOrderLineId" IS NOT NULL THEN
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

CREATE FUNCTION public.validate_production_order_movement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  order_line RECORD;
BEGIN
  IF NEW."productionOrderLineId" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT pol."recipeId", pol."productId", pol."outputQuantity"
    INTO order_line
    FROM public."ProductionOrderLine" pol
   WHERE pol.id = NEW."productionOrderLineId"
     AND pol."tenantId" = NEW."tenantId"
     AND pol."branchId" = NEW."branchId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order line does not match the movement branch';
  END IF;

  IF NEW."quantityDelta" > 0 THEN
    IF NEW."productId" <> order_line."productId"
       OR NEW."quantityDelta" <> order_line."outputQuantity" THEN
      RAISE EXCEPTION 'Production output must match its order line';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1
      FROM public."RecipeItem" ri
      JOIN public."Product" p
        ON p.id = ri."ingredientId" AND p."tenantId" = ri."tenantId"
     WHERE ri."recipeId" = order_line."recipeId"
       AND ri."tenantId" = NEW."tenantId"
       AND ri."ingredientId" = NEW."productId"
       AND p.type = 'RAW_MATERIAL'
  ) THEN
    RAISE EXCEPTION 'Production input must be a raw material in the order recipe';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "InventoryMovement_validate_production_order"
  BEFORE INSERT ON public."InventoryMovement"
  FOR EACH ROW EXECUTE FUNCTION public.validate_production_order_movement();

CREATE FUNCTION public.reject_production_order_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'Production orders are immutable';
END;
$$;
CREATE TRIGGER "ProductionOrder_no_mutation"
  BEFORE UPDATE OR DELETE ON public."ProductionOrder"
  FOR EACH ROW EXECUTE FUNCTION public.reject_production_order_mutation();
CREATE TRIGGER "ProductionOrderLine_no_mutation"
  BEFORE UPDATE OR DELETE ON public."ProductionOrderLine"
  FOR EACH ROW EXECUTE FUNCTION public.reject_production_order_mutation();

COMMIT;
