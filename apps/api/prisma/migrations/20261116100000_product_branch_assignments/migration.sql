BEGIN;

CREATE TABLE public."ProductBranch" (
  "tenantId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductBranch_pkey"
    PRIMARY KEY ("tenantId", "productId", "branchId"),
  CONSTRAINT "ProductBranch_productId_tenantId_fkey"
    FOREIGN KEY ("productId", "tenantId")
    REFERENCES public."Product"(id, "tenantId")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ProductBranch_branchId_tenantId_fkey"
    FOREIGN KEY ("branchId", "tenantId")
    REFERENCES public."Branch"(id, "tenantId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO public."ProductBranch" ("tenantId", "productId", "branchId")
SELECT p."tenantId", p.id, b.id
FROM public."Product" p
JOIN public."Branch" b ON b."tenantId" = p."tenantId"
ON CONFLICT DO NOTHING;

CREATE INDEX "ProductBranch_tenantId_branchId_productId_idx"
  ON public."ProductBranch" ("tenantId", "branchId", "productId");

ALTER TABLE public."InventoryMovement"
  ADD CONSTRAINT "InventoryMovement_tenantId_productId_branchId_fkey"
  FOREIGN KEY ("tenantId", "productId", "branchId")
  REFERENCES public."ProductBranch"("tenantId", "productId", "branchId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
