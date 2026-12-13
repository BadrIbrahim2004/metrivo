ALTER TABLE "Sale"
  ADD COLUMN "replacesSaleId" TEXT;

ALTER TABLE "Sale"
  ADD CONSTRAINT "Sale_replacesSaleId_fkey"
  FOREIGN KEY ("replacesSaleId")
  REFERENCES "Sale"(id)
  ON DELETE RESTRICT
  ON UPDATE CASCADE;

CREATE UNIQUE INDEX "Sale_replacesSaleId_key"
  ON "Sale"("replacesSaleId");
