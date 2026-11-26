CREATE TABLE public."ProductCategory" (
  id TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  name TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductCategory_pkey" PRIMARY KEY (id)
);

CREATE UNIQUE INDEX "ProductCategory_tenantId_name_key"
  ON public."ProductCategory"("tenantId", name);
CREATE UNIQUE INDEX "ProductCategory_id_tenantId_key"
  ON public."ProductCategory"(id, "tenantId");
ALTER TABLE public."Product"
  ADD COLUMN "categoryId" TEXT;
CREATE INDEX "Product_categoryId_idx"
  ON public."Product"("categoryId");

INSERT INTO public."ProductCategory" (id, "tenantId", name)
SELECT 'category_' || md5("tenantId" || ':' || normalized.name),
       normalized."tenantId",
       normalized.name
FROM (
  SELECT "tenantId", btrim(category) AS name
  FROM public."Product"
  WHERE category IS NOT NULL AND btrim(category) <> ''
  GROUP BY "tenantId", btrim(category)
) AS normalized;

UPDATE public."Product" AS product
SET "categoryId" = category.id
FROM public."ProductCategory" AS category
WHERE category."tenantId" = product."tenantId"
  AND category.name = btrim(product.category)
  AND product.category IS NOT NULL
  AND btrim(product.category) <> '';

ALTER TABLE public."Product"
  DROP COLUMN category;

ALTER TABLE public."ProductCategory"
  ADD CONSTRAINT "ProductCategory_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES public."Tenant"(id)
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."Product"
  ADD CONSTRAINT "Product_categoryId_tenantId_fkey"
  FOREIGN KEY ("categoryId", "tenantId")
  REFERENCES public."ProductCategory"(id, "tenantId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
