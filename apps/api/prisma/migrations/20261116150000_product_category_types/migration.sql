BEGIN;

CREATE TYPE public."ProductCategoryType" AS ENUM ('SALES', 'RAW_MATERIAL');

ALTER TABLE public."ProductCategory"
  ADD COLUMN "categoryType" public."ProductCategoryType" NOT NULL DEFAULT 'SALES';

DROP INDEX public."ProductCategory_tenantId_name_key";

CREATE UNIQUE INDEX "ProductCategory_tenantId_categoryType_name_key"
  ON public."ProductCategory"("tenantId", "categoryType", name);

INSERT INTO public."ProductCategory"
  (id, "tenantId", name, "categoryType", "createdAt", "updatedAt")
SELECT 'raw_' || category.id, category."tenantId", category.name, 'RAW_MATERIAL',
       category."createdAt", category."updatedAt"
FROM public."ProductCategory" category
WHERE EXISTS (
  SELECT 1
  FROM public."Product" product
  WHERE product."tenantId" = category."tenantId"
    AND product."categoryId" = category.id
    AND product.type = 'RAW_MATERIAL'
);

INSERT INTO public."ProductCategoryBranch"
  ("tenantId", "categoryId", "branchId", "createdAt")
SELECT assignment."tenantId", 'raw_' || assignment."categoryId",
       assignment."branchId", assignment."createdAt"
FROM public."ProductCategoryBranch" assignment
WHERE EXISTS (
  SELECT 1
  FROM public."Product" product
  WHERE product."tenantId" = assignment."tenantId"
    AND product."categoryId" = assignment."categoryId"
    AND product.type = 'RAW_MATERIAL'
);

UPDATE public."Product" product
SET "categoryId" = 'raw_' || product."categoryId"
WHERE product.type = 'RAW_MATERIAL'
  AND product."categoryId" IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM public."ProductCategory" category
    WHERE category.id = 'raw_' || product."categoryId"
      AND category."tenantId" = product."tenantId"
      AND category."categoryType" = 'RAW_MATERIAL'
  );

COMMIT;
