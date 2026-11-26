BEGIN;

CREATE TABLE public."ProductCategoryBranch" (
  "tenantId" TEXT NOT NULL,
  "categoryId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductCategoryBranch_pkey"
    PRIMARY KEY ("tenantId", "categoryId", "branchId"),
  CONSTRAINT "ProductCategoryBranch_categoryId_tenantId_fkey"
    FOREIGN KEY ("categoryId", "tenantId")
    REFERENCES public."ProductCategory"(id, "tenantId")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ProductCategoryBranch_branchId_tenantId_fkey"
    FOREIGN KEY ("branchId", "tenantId")
    REFERENCES public."Branch"(id, "tenantId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO public."ProductCategoryBranch" ("tenantId", "categoryId", "branchId")
SELECT category."tenantId", category.id, branch.id
FROM public."ProductCategory" category
JOIN public."Branch" branch ON branch."tenantId" = category."tenantId"
ON CONFLICT DO NOTHING;

CREATE INDEX "ProductCategoryBranch_tenantId_branchId_categoryId_idx"
  ON public."ProductCategoryBranch" ("tenantId", "branchId", "categoryId");

COMMIT;
