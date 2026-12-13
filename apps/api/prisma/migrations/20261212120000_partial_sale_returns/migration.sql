BEGIN;

ALTER TABLE public."SaleReturn"
  DROP CONSTRAINT "SaleReturn_sale_tenant_key";
CREATE INDEX "SaleReturn_sale_tenant_idx"
  ON public."SaleReturn" ("saleId", "tenantId");

CREATE OR REPLACE FUNCTION public.validate_sale_return()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  sale_total NUMERIC(12, 2);
  prior_refund NUMERIC(12, 2);
BEGIN
  SELECT s.total,
         COALESCE((
           SELECT SUM(sr."refundAmount")
             FROM public."SaleReturn" sr
            WHERE sr."saleId" = s.id
              AND sr."tenantId" = s."tenantId"
         ), 0)
    INTO sale_total, prior_refund
    FROM public."Sale" s
   WHERE s.id = NEW."saleId"
     AND s."tenantId" = NEW."tenantId"
     AND s."branchId" = NEW."branchId"
     AND s.status = 'COMPLETED'
   FOR UPDATE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale return must reference a completed sale in the same branch';
  END IF;
  IF NEW."refundAmount" > sale_total - prior_refund THEN
    RAISE EXCEPTION 'Sale return refund exceeds the remaining sale amount';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.validate_sale_return_item()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  return_sale_id TEXT;
  item_sale_id TEXT;
  item_product_id TEXT;
  sold_quantity INTEGER;
  prior_returned_quantity BIGINT;
BEGIN
  SELECT sr."saleId"
    INTO return_sale_id
    FROM public."SaleReturn" sr
   WHERE sr.id = NEW."saleReturnId"
     AND sr."tenantId" = NEW."tenantId"
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale return item must reference a sale return';
  END IF;

  SELECT si."saleId", si."productId", si.quantity
    INTO item_sale_id, item_product_id, sold_quantity
    FROM public."SaleItem" si
   WHERE si.id = NEW."saleItemId"
     AND si."tenantId" = NEW."tenantId"
   FOR UPDATE;
  IF NOT FOUND OR item_sale_id <> return_sale_id
     OR item_product_id <> NEW."productId" THEN
    RAISE EXCEPTION 'Sale return item must match a product on the original sale';
  END IF;

  SELECT COALESCE(SUM(sri.quantity), 0)
    INTO prior_returned_quantity
    FROM public."SaleReturnItem" sri
    JOIN public."SaleReturn" sr
      ON sr.id = sri."saleReturnId"
     AND sr."tenantId" = sri."tenantId"
   WHERE sr."saleId" = return_sale_id
     AND sri."saleItemId" = NEW."saleItemId"
     AND sri."tenantId" = NEW."tenantId";
  IF NEW.quantity > sold_quantity - prior_returned_quantity THEN
    RAISE EXCEPTION 'Sale return quantity exceeds the quantity sold';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "SaleReturnItem_validate"
  BEFORE INSERT ON public."SaleReturnItem"
  FOR EACH ROW EXECUTE FUNCTION public.validate_sale_return_item();

CREATE OR REPLACE FUNCTION public.require_sale_return_inventory()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public."SaleReturnItem" sri
     WHERE sri."saleReturnId" = NEW.id
       AND sri."tenantId" = NEW."tenantId"
  ) THEN
    RAISE EXCEPTION 'Sale return must contain at least one returned item';
  END IF;

  IF EXISTS (
    SELECT sri."productId"
      FROM public."SaleReturnItem" sri
     WHERE sri."saleReturnId" = NEW.id
       AND sri."tenantId" = NEW."tenantId"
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
         SELECT 1
           FROM public."SaleReturnItem" sri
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

COMMIT;
