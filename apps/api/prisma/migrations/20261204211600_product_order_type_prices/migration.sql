BEGIN;

ALTER TABLE public."Product"
  ADD COLUMN "takeawayPrice" NUMERIC(12, 2),
  ADD COLUMN "dineInPrice" NUMERIC(12, 2),
  ADD COLUMN "deliveryPrice" NUMERIC(12, 2),
  ADD CONSTRAINT "Product_takeaway_price_nonnegative"
    CHECK ("takeawayPrice" IS NULL OR "takeawayPrice" >= 0),
  ADD CONSTRAINT "Product_dine_in_price_nonnegative"
    CHECK ("dineInPrice" IS NULL OR "dineInPrice" >= 0),
  ADD CONSTRAINT "Product_delivery_price_nonnegative"
    CHECK ("deliveryPrice" IS NULL OR "deliveryPrice" >= 0);

COMMIT;
