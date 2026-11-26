BEGIN;

CREATE TYPE public."SaleOrderType" AS ENUM ('TAKEAWAY', 'DINE_IN', 'DELIVERY');

ALTER TABLE public."Customer"
  ADD COLUMN address VARCHAR(500);

ALTER TABLE public."Sale"
  ALTER COLUMN "customerName" TYPE VARCHAR(200),
  ADD COLUMN "orderType" public."SaleOrderType" NOT NULL DEFAULT 'TAKEAWAY',
  ADD COLUMN "customerPhone" VARCHAR(40),
  ADD COLUMN "deliveryAddress" VARCHAR(500),
  ADD COLUMN "tableNumber" VARCHAR(40),
  ADD COLUMN "orderNote" VARCHAR(300),
  ADD COLUMN "deliveryFee" NUMERIC(12, 2) NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "Customer_tenant_normalized_name_key"
  ON public."Customer" ("tenantId", lower(btrim(name)));

CREATE UNIQUE INDEX "Customer_tenant_normalized_phone_key"
  ON public."Customer" (
    "tenantId",
    regexp_replace(
      translate(phone, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
      '[^0-9]',
      '',
      'g'
    )
  )
  WHERE phone IS NOT NULL
    AND regexp_replace(
      translate(phone, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
      '[^0-9]',
      '',
      'g'
    ) <> '';

CREATE INDEX "Sale_tenant_orderType_created_idx"
  ON public."Sale" ("tenantId", "branchId", "orderType", "createdAt");

ALTER TABLE public."Sale"
  ADD CONSTRAINT "Sale_deliveryFee_nonnegative"
    CHECK ("deliveryFee" >= 0),
  ADD CONSTRAINT "Sale_dineIn_table_required"
    CHECK ("orderType" <> 'DINE_IN' OR COALESCE(length(btrim("tableNumber")), 0) > 0),
  ADD CONSTRAINT "Sale_delivery_details_required"
    CHECK (
      "orderType" <> 'DELIVERY'
      OR (
        COALESCE(length(btrim("customerName")), 0) > 0
        AND COALESCE(length(btrim("customerPhone")), 0) > 0
        AND COALESCE(length(btrim("deliveryAddress")), 0) > 0
      )
    );

COMMIT;
