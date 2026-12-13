ALTER TABLE public."Tenant"
  ADD COLUMN "lastCustomerNumber" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public."Customer"
  ADD COLUMN "customerNumber" INTEGER;

WITH numbered_customers AS (
  SELECT id, "tenantId",
         ROW_NUMBER() OVER (
           PARTITION BY "tenantId"
           ORDER BY "createdAt", id
         )::INTEGER AS customer_number
  FROM public."Customer"
)
UPDATE public."Customer" customer
SET "customerNumber" = numbered_customers.customer_number
FROM numbered_customers
WHERE customer.id = numbered_customers.id
  AND customer."tenantId" = numbered_customers."tenantId";

UPDATE public."Tenant" tenant
SET "lastCustomerNumber" = COALESCE((
  SELECT MAX(customer."customerNumber")
  FROM public."Customer" customer
  WHERE customer."tenantId" = tenant.id
), 0);

ALTER TABLE public."Customer"
  ALTER COLUMN "customerNumber" SET NOT NULL;

CREATE UNIQUE INDEX "Customer_tenant_customerNumber_key"
  ON public."Customer" ("tenantId", "customerNumber");
