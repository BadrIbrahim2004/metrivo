BEGIN;

DO $$
BEGIN
  IF to_regclass('public."Product"') IS NULL
     OR to_regclass('public."InventoryMovement"') IS NULL
     OR to_regclass('public."Recipe"') IS NULL
     OR to_regclass('public."RecipeItem"') IS NULL
     OR to_regclass('public."PurchaseItem"') IS NULL
     OR to_regclass('public."ProductionBatch"') IS NULL
     OR to_regclass('public."WasteRecord"') IS NULL
     OR to_regclass('public."StockTransfer"') IS NULL
     OR to_regclass('public."SaleReturn"') IS NULL
     OR to_regclass('public."SaleItem"') IS NULL THEN
    RAISE EXCEPTION
      'Product, purchasing, recipe, transfer, sale, waste, and return migrations must precede inventory improvements';
  END IF;
END;
$$;

ALTER TYPE public."ProductType" RENAME TO "ProductType_old";
CREATE TYPE public."ProductType" AS ENUM (
  'RAW_MATERIAL',
  'FINISHED_GOOD',
  'RECIPE_PRODUCT'
);
ALTER TABLE public."Product"
  ALTER COLUMN type DROP DEFAULT,
  ALTER COLUMN type TYPE public."ProductType"
    USING (
      CASE type::text
        WHEN 'INGREDIENT' THEN 'RAW_MATERIAL'
        ELSE 'FINISHED_GOOD'
      END
    )::public."ProductType";
DROP TYPE public."ProductType_old";

ALTER TABLE public."Product"
  ALTER COLUMN type SET DEFAULT 'FINISHED_GOOD',
  ADD COLUMN barcode VARCHAR(128),
  ADD COLUMN "baseUnit" VARCHAR(24) NOT NULL DEFAULT 'piece',
  ADD COLUMN "unitCost" NUMERIC(18, 6) NOT NULL DEFAULT 0,
  ADD COLUMN "reorderLevel" NUMERIC(18, 6) NOT NULL DEFAULT 0,
  ADD CONSTRAINT "Product_unit_cost_nonnegative" CHECK ("unitCost" >= 0),
  ADD CONSTRAINT "Product_reorder_level_nonnegative" CHECK ("reorderLevel" >= 0);

UPDATE public."Product" p
SET type = 'RECIPE_PRODUCT'
WHERE EXISTS (
  SELECT 1 FROM public."Recipe" r
  WHERE r."productId" = p.id AND r."tenantId" = p."tenantId"
);

UPDATE public."Product" p
SET "unitCost" = COALESCE((
  SELECT pi."unitCost"
  FROM public."PurchaseItem" pi
  JOIN public."Purchase" pu
    ON pu.id = pi."purchaseId" AND pu."tenantId" = pi."tenantId"
  WHERE pi."tenantId" = p."tenantId"
    AND pi."productId" = p.id
    AND pu.status = 'RECEIVED'
  ORDER BY pu."receivedAt" DESC NULLS LAST, pu.id DESC
  LIMIT 1
), p.price);

CREATE UNIQUE INDEX "Product_tenant_barcode_key"
  ON public."Product" ("tenantId", barcode)
  WHERE barcode IS NOT NULL;
CREATE INDEX "Product_tenant_type_name_idx"
  ON public."Product" ("tenantId", type, name);

CREATE TABLE public."ProductUnitConversion" (
  id TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "unitCode" VARCHAR(24) NOT NULL,
  "factorToBase" NUMERIC(18, 6) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductUnitConversion_factor_positive" CHECK ("factorToBase" > 0),
  CONSTRAINT "ProductUnitConversion_id_product_unit_key"
    UNIQUE ("productId", "unitCode"),
  CONSTRAINT "ProductUnitConversion_product_tenant_fkey"
    FOREIGN KEY ("productId", "tenantId")
    REFERENCES public."Product"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "ProductUnitConversion_tenant_product_idx"
  ON public."ProductUnitConversion" ("tenantId", "productId");

ALTER TABLE public."RecipeItem"
  ADD COLUMN "unitCode" VARCHAR(24) NOT NULL DEFAULT 'piece',
  ADD COLUMN "baseQuantity" NUMERIC(18, 6);
UPDATE public."RecipeItem" ri
SET "unitCode" = p."baseUnit",
    "baseQuantity" = ri.quantity
FROM public."Product" p
WHERE p.id = ri."ingredientId" AND p."tenantId" = ri."tenantId";
ALTER TABLE public."RecipeItem"
  ALTER COLUMN quantity TYPE NUMERIC(18, 6) USING quantity::numeric,
  ALTER COLUMN "baseQuantity" SET NOT NULL,
  ADD CONSTRAINT "RecipeItem_base_quantity_positive" CHECK ("baseQuantity" > 0);

ALTER TABLE public."WasteRecord"
  ALTER COLUMN quantity TYPE NUMERIC(18, 6) USING quantity::numeric,
  ADD COLUMN "unitCode" VARCHAR(24) NOT NULL DEFAULT 'piece',
  ADD COLUMN "baseQuantity" NUMERIC(18, 6);
UPDATE public."WasteRecord" w
SET "unitCode" = p."baseUnit",
    "baseQuantity" = w.quantity
FROM public."Product" p
WHERE p.id = w."productId" AND p."tenantId" = w."tenantId";
ALTER TABLE public."WasteRecord"
  ALTER COLUMN "baseQuantity" SET NOT NULL,
  ADD CONSTRAINT "WasteRecord_base_quantity_positive" CHECK ("baseQuantity" > 0);

ALTER TABLE public."PurchaseItem"
  ADD COLUMN "unitCode" VARCHAR(24) NOT NULL DEFAULT 'piece',
  ADD COLUMN "baseQuantity" NUMERIC(18, 6),
  ADD COLUMN "baseUnitCost" NUMERIC(18, 6);
UPDATE public."PurchaseItem" pi
SET "unitCode" = p."baseUnit",
    "baseQuantity" = pi.quantity,
    "baseUnitCost" = pi."unitCost"
FROM public."Product" p
WHERE p.id = pi."productId" AND p."tenantId" = pi."tenantId";
ALTER TABLE public."PurchaseItem"
  ALTER COLUMN quantity TYPE NUMERIC(18, 6) USING quantity::numeric,
  ALTER COLUMN "baseQuantity" SET NOT NULL,
  ALTER COLUMN "baseUnitCost" SET NOT NULL,
  ADD CONSTRAINT "PurchaseItem_base_quantity_positive" CHECK ("baseQuantity" > 0),
  ADD CONSTRAINT "PurchaseItem_base_unit_cost_nonnegative" CHECK ("baseUnitCost" >= 0);

ALTER TABLE public."StockTransfer"
  ALTER COLUMN quantity TYPE NUMERIC(18, 6) USING quantity::numeric,
  ADD COLUMN "unitCode" VARCHAR(24) NOT NULL DEFAULT 'piece',
  ADD COLUMN "baseQuantity" NUMERIC(18, 6);
UPDATE public."StockTransfer" st
SET "unitCode" = p."baseUnit",
    "baseQuantity" = st.quantity
FROM public."Product" p
WHERE p.id = st."productId" AND p."tenantId" = st."tenantId";
ALTER TABLE public."StockTransfer"
  ALTER COLUMN "baseQuantity" SET NOT NULL,
  ADD CONSTRAINT "StockTransfer_base_quantity_positive" CHECK ("baseQuantity" > 0);

CREATE TYPE public."InventoryMovementType" AS ENUM (
  'PURCHASE',
  'ISSUE',
  'ADJUSTMENT',
  'STOCK_COUNT',
  'WASTE',
  'SALE',
  'PRODUCTION_IN',
  'PRODUCTION_OUT',
  'TRANSFER_IN',
  'TRANSFER_OUT',
  'RETURN'
);

CREATE TYPE public."InventoryCountStatus" AS ENUM (
  'DRAFT',
  'APPROVED',
  'CANCELLED'
);

CREATE TABLE public."InventoryCount" (
  id TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "approvedByUserId" TEXT,
  "idempotencyKey" VARCHAR(128) NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  status public."InventoryCountStatus" NOT NULL DEFAULT 'DRAFT',
  note VARCHAR(500),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedAt" TIMESTAMPTZ(6),
  CONSTRAINT "InventoryCount_id_tenant_key" UNIQUE (id, "tenantId"),
  CONSTRAINT "InventoryCount_tenant_branch_actor_idempotency_key"
    UNIQUE ("tenantId", "branchId", "createdByUserId", "idempotencyKey"),
  CONSTRAINT "InventoryCount_status_fields_check" CHECK (
    (status = 'DRAFT' AND "approvedByUserId" IS NULL AND "approvedAt" IS NULL)
    OR (status = 'APPROVED' AND "approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL)
    OR (status = 'CANCELLED' AND "approvedByUserId" IS NULL AND "approvedAt" IS NULL)
  ),
  CONSTRAINT "InventoryCount_tenant_fkey"
    FOREIGN KEY ("tenantId") REFERENCES public."Tenant"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InventoryCount_branch_tenant_fkey"
    FOREIGN KEY ("branchId", "tenantId")
    REFERENCES public."Branch"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InventoryCount_creator_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES public."User"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InventoryCount_approver_fkey"
    FOREIGN KEY ("approvedByUserId") REFERENCES public."User"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "InventoryCount_tenant_branch_created_idx"
  ON public."InventoryCount" ("tenantId", "branchId", "createdAt");

CREATE TABLE public."InventoryCountItem" (
  id TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "countId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "expectedQuantity" NUMERIC(18, 6) NOT NULL,
  "countedQuantity" NUMERIC(18, 6) NOT NULL,
  difference NUMERIC(18, 6) NOT NULL,
  CONSTRAINT "InventoryCountItem_values_nonnegative" CHECK (
    "expectedQuantity" >= 0 AND "countedQuantity" >= 0
  ),
  CONSTRAINT "InventoryCountItem_difference_matches"
    CHECK (difference = "countedQuantity" - "expectedQuantity"),
  CONSTRAINT "InventoryCountItem_count_product_key"
    UNIQUE ("countId", "productId", "tenantId"),
  CONSTRAINT "InventoryCountItem_count_tenant_fkey"
    FOREIGN KEY ("countId", "tenantId")
    REFERENCES public."InventoryCount"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InventoryCountItem_product_tenant_fkey"
    FOREIGN KEY ("productId", "tenantId")
    REFERENCES public."Product"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "InventoryCountItem_tenant_product_idx"
  ON public."InventoryCountItem" ("tenantId", "productId");

ALTER TABLE public."ProductionBatch"
  ADD CONSTRAINT "ProductionBatch_id_tenant_key" UNIQUE (id, "tenantId");
ALTER TABLE public."WasteRecord"
  ADD CONSTRAINT "WasteRecord_id_tenant_key" UNIQUE (id, "tenantId");

ALTER TABLE public."InventoryMovement"
  ALTER COLUMN "quantityDelta" TYPE NUMERIC(18, 6)
    USING "quantityDelta"::numeric,
  ADD COLUMN "movementType" public."InventoryMovementType"
    NOT NULL DEFAULT 'ADJUSTMENT',
  ADD COLUMN "quantityBefore" NUMERIC(18, 6) NOT NULL DEFAULT 0,
  ADD COLUMN "quantityAfter" NUMERIC(18, 6) NOT NULL DEFAULT 0,
  ADD COLUMN "productionBatchId" TEXT,
  ADD COLUMN "wasteRecordId" TEXT,
  ADD COLUMN "stockCountId" TEXT,
  ADD COLUMN "reversalOfMovementId" TEXT;

UPDATE public."InventoryMovement"
SET "movementType" = CASE
  WHEN "purchaseItemId" IS NOT NULL THEN 'PURCHASE'::public."InventoryMovementType"
  WHEN "saleId" IS NOT NULL THEN 'SALE'::public."InventoryMovementType"
  WHEN "saleReturnId" IS NOT NULL THEN 'RETURN'::public."InventoryMovementType"
  WHEN "stockTransferId" IS NOT NULL AND "quantityDelta" > 0 THEN 'TRANSFER_IN'::public."InventoryMovementType"
  WHEN "stockTransferId" IS NOT NULL THEN 'TRANSFER_OUT'::public."InventoryMovementType"
  WHEN reason LIKE 'Production batch %' AND "quantityDelta" > 0 THEN 'PRODUCTION_IN'::public."InventoryMovementType"
  WHEN reason LIKE 'Production batch %' THEN 'PRODUCTION_OUT'::public."InventoryMovementType"
  WHEN reason LIKE 'Waste: %' THEN 'WASTE'::public."InventoryMovementType"
  ELSE 'ADJUSTMENT'::public."InventoryMovementType"
END;

UPDATE public."InventoryMovement" im
SET "productionBatchId" = pb.id
FROM public."ProductionBatch" pb
WHERE im.reason = 'Production batch ' || pb.id
  AND im."tenantId" = pb."tenantId"
  AND im."branchId" = pb."branchId";

WITH balances AS (
  SELECT id,
         SUM("quantityDelta") OVER (
           PARTITION BY "tenantId", "branchId", "productId"
           ORDER BY "createdAt", id
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
         ) AS after_quantity
  FROM public."InventoryMovement"
)
UPDATE public."InventoryMovement" im
SET "quantityAfter" = balances.after_quantity,
    "quantityBefore" = balances.after_quantity - im."quantityDelta"
FROM balances
WHERE balances.id = im.id;

ALTER TABLE public."InventoryMovement"
  ADD CONSTRAINT "InventoryMovement_balance_matches"
    CHECK ("quantityAfter" = "quantityBefore" + "quantityDelta"),
  ADD CONSTRAINT "InventoryMovement_balance_nonnegative"
    CHECK ("quantityBefore" >= 0 AND "quantityAfter" >= 0),
  ADD CONSTRAINT "InventoryMovement_count_tenant_fkey"
    FOREIGN KEY ("stockCountId", "tenantId")
    REFERENCES public."InventoryCount"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "InventoryMovement_production_tenant_fkey"
    FOREIGN KEY ("productionBatchId", "tenantId")
    REFERENCES public."ProductionBatch"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "InventoryMovement_waste_tenant_fkey"
    FOREIGN KEY ("wasteRecordId", "tenantId")
    REFERENCES public."WasteRecord"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "InventoryMovement_reversal_fkey"
    FOREIGN KEY ("reversalOfMovementId")
    REFERENCES public."InventoryMovement"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "InventoryMovement_one_source_check" CHECK (
    num_nonnulls(
      "saleId", "saleReturnId", "purchaseItemId", "stockTransferId",
      "productionBatchId", "wasteRecordId", "stockCountId",
      "reversalOfMovementId"
    ) <= 1
  );

CREATE UNIQUE INDEX "InventoryMovement_production_product_key"
  ON public."InventoryMovement" ("productionBatchId", "productId", "tenantId")
  WHERE "productionBatchId" IS NOT NULL;
CREATE UNIQUE INDEX "InventoryMovement_waste_product_key"
  ON public."InventoryMovement" ("wasteRecordId", "productId", "tenantId")
  WHERE "wasteRecordId" IS NOT NULL;
CREATE UNIQUE INDEX "InventoryMovement_count_product_key"
  ON public."InventoryMovement" ("stockCountId", "productId", "tenantId")
  WHERE "stockCountId" IS NOT NULL;
CREATE UNIQUE INDEX "InventoryMovement_reversal_once_key"
  ON public."InventoryMovement" ("reversalOfMovementId")
  WHERE "reversalOfMovementId" IS NOT NULL;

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
  IF NEW."quantityAfter" < 0 OR NEW."quantityAfter" > 2000000000 THEN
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

DROP TRIGGER IF EXISTS "InventoryMovement_enforce_nonnegative_stock"
  ON public."InventoryMovement";
CREATE TRIGGER "InventoryMovement_enforce_nonnegative_stock"
  BEFORE INSERT ON public."InventoryMovement"
  FOR EACH ROW EXECUTE FUNCTION public.enforce_nonnegative_inventory_movement();

CREATE UNIQUE INDEX "SaleItem_id_tenant_key"
  ON public."SaleItem" (id, "tenantId");
CREATE TABLE public."SaleReturnItem" (
  id TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "saleReturnId" TEXT NOT NULL,
  "saleItemId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  "restockQuantity" NUMERIC(18, 6) NOT NULL DEFAULT 0,
  CONSTRAINT "SaleReturnItem_quantity_positive" CHECK (quantity > 0),
  CONSTRAINT "SaleReturnItem_restock_range"
    CHECK ("restockQuantity" >= 0 AND "restockQuantity" <= quantity),
  CONSTRAINT "SaleReturnItem_return_sale_item_key"
    UNIQUE ("saleReturnId", "saleItemId", "tenantId"),
  CONSTRAINT "SaleReturnItem_id_tenant_key" UNIQUE (id, "tenantId"),
  CONSTRAINT "SaleReturnItem_return_tenant_fkey"
    FOREIGN KEY ("saleReturnId", "tenantId")
    REFERENCES public."SaleReturn"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SaleReturnItem_sale_item_tenant_fkey"
    FOREIGN KEY ("saleItemId", "tenantId")
    REFERENCES public."SaleItem"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SaleReturnItem_product_tenant_fkey"
    FOREIGN KEY ("productId", "tenantId")
    REFERENCES public."Product"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "SaleReturnItem_tenant_product_idx"
  ON public."SaleReturnItem" ("tenantId", "productId");

INSERT INTO public."SaleReturnItem"
  (id, "tenantId", "saleReturnId", "saleItemId", "productId",
   quantity, "restockQuantity")
SELECT
  'legacy-return-' || sr.id || '-' || si.id,
  sr."tenantId", sr.id, si.id, si."productId", si.quantity, si.quantity
FROM public."SaleReturn" sr
JOIN public."SaleItem" si
  ON si."saleId" = sr."saleId" AND si."tenantId" = sr."tenantId";

CREATE OR REPLACE FUNCTION public.validate_sale_return_movement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  expected_quantity NUMERIC(18, 6);
BEGIN
  IF NEW."saleReturnId" IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW."saleId" IS NOT NULL OR NEW."quantityDelta" <= 0 THEN
    RAISE EXCEPTION 'Sale return movements must restore stock without a sale link';
  END IF;

  SELECT COALESCE(SUM(sri."restockQuantity"), 0)
    INTO expected_quantity
    FROM public."SaleReturn" sr
    JOIN public."SaleReturnItem" sri
      ON sri."saleReturnId" = sr.id AND sri."tenantId" = sr."tenantId"
   WHERE sr.id = NEW."saleReturnId"
     AND sr."tenantId" = NEW."tenantId"
     AND sr."branchId" = NEW."branchId"
     AND sri."productId" = NEW."productId";

  IF expected_quantity = 0 OR expected_quantity <> NEW."quantityDelta" THEN
    RAISE EXCEPTION 'Sale return movement must match the confirmed restock quantity';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.require_sale_return_inventory()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public."SaleItem" si
      LEFT JOIN public."SaleReturnItem" sri
        ON sri."saleItemId" = si.id AND sri."tenantId" = si."tenantId"
       AND sri."saleReturnId" = NEW.id
     WHERE si."saleId" = NEW."saleId"
       AND si."tenantId" = NEW."tenantId"
       AND (sri.id IS NULL OR sri.quantity <> si.quantity)
  ) THEN
    RAISE EXCEPTION 'Sale return must account for every sold item';
  END IF;

  IF EXISTS (
    SELECT sri."productId"
      FROM public."SaleReturnItem" sri
     WHERE sri."saleReturnId" = NEW.id AND sri."tenantId" = NEW."tenantId"
     GROUP BY sri."productId"
    HAVING MAX(sri."restockQuantity") > 0
       AND COALESCE((
         SELECT SUM(im."quantityDelta")
           FROM public."InventoryMovement" im
          WHERE im."saleReturnId" = NEW.id
            AND im."tenantId" = NEW."tenantId"
            AND im."branchId" = NEW."branchId"
            AND im."productId" = sri."productId"
       ), 0) <> SUM(sri."restockQuantity")
  ) OR EXISTS (
    SELECT 1
      FROM public."InventoryMovement" im
     WHERE im."saleReturnId" = NEW.id
       AND im."tenantId" = NEW."tenantId"
       AND im."branchId" = NEW."branchId"
       AND NOT EXISTS (
         SELECT 1 FROM public."SaleReturnItem" sri
          WHERE sri."saleReturnId" = NEW.id
            AND sri."tenantId" = NEW."tenantId"
            AND sri."productId" = im."productId"
            AND sri."restockQuantity" > 0
       )
  ) THEN
    RAISE EXCEPTION 'Sale return inventory does not match confirmed restock quantities';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.guard_inventory_count_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.status <> 'DRAFT'
     OR NEW.status NOT IN ('APPROVED', 'CANCELLED')
     OR (to_jsonb(NEW) - ARRAY['status', 'approvedByUserId', 'approvedAt'])
        <> (to_jsonb(OLD) - ARRAY['status', 'approvedByUserId', 'approvedAt']) THEN
    RAISE EXCEPTION 'Inventory counts may only transition once from DRAFT';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "InventoryCount_transition_guard"
  BEFORE UPDATE ON public."InventoryCount"
  FOR EACH ROW EXECUTE FUNCTION public.guard_inventory_count_transition();
CREATE TRIGGER "InventoryCount_no_delete"
  BEFORE DELETE ON public."InventoryCount"
  FOR EACH ROW EXECUTE FUNCTION public.reject_inventory_movement_mutation();
CREATE TRIGGER "InventoryCountItem_no_mutation"
  BEFORE UPDATE OR DELETE ON public."InventoryCountItem"
  FOR EACH ROW EXECUTE FUNCTION public.reject_inventory_movement_mutation();
CREATE FUNCTION public.guard_inventory_count_item_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."InventoryCount"
    WHERE id = NEW."countId" AND "tenantId" = NEW."tenantId"
      AND status = 'DRAFT'
  ) THEN
    RAISE EXCEPTION 'Count items may only be added to draft counts';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "InventoryCountItem_draft_only"
  BEFORE INSERT ON public."InventoryCountItem"
  FOR EACH ROW EXECUTE FUNCTION public.guard_inventory_count_item_insert();

INSERT INTO public."TenantPermission" (id, key, description)
VALUES
  ('permission-inventory-count-manage', 'inventory.count.manage', 'Create and review branch inventory counts'),
  ('permission-inventory-count-approve', 'inventory.count.approve', 'Approve inventory count adjustments')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public."TenantRolePermission"
  (id, "roleId", "permissionId", "createdAt", "updatedAt")
SELECT 'trp-' || replace(gen_random_uuid()::text, '-', ''),
       existing."roleId", added.id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM public."TenantRolePermission" existing
JOIN public."TenantPermission" inventory_adjust
  ON inventory_adjust.id = existing."permissionId"
 AND inventory_adjust.key = 'inventory.adjust'
CROSS JOIN public."TenantPermission" added
WHERE added.key IN ('inventory.count.manage', 'inventory.count.approve')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

REVOKE ALL ON TABLE public."ProductUnitConversion" FROM PUBLIC;
REVOKE ALL ON TABLE public."InventoryCount" FROM PUBLIC;
REVOKE ALL ON TABLE public."InventoryCountItem" FROM PUBLIC;
REVOKE ALL ON TABLE public."SaleReturnItem" FROM PUBLIC;

COMMIT;
