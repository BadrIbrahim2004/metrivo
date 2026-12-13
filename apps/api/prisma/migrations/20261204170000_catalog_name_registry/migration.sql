BEGIN;

DO $$
BEGIN
  IF EXISTS (
    WITH catalog_names AS (
      SELECT "tenantId",
             LOWER(REGEXP_REPLACE(BTRIM(name), '[[:space:]]+', ' ', 'g')) AS normalized_name
      FROM public."Product"
      UNION ALL
      SELECT "tenantId",
             LOWER(REGEXP_REPLACE(BTRIM(name), '[[:space:]]+', ' ', 'g')) AS normalized_name
      FROM public."ProductCategory"
    )
    SELECT 1
    FROM catalog_names
    GROUP BY "tenantId", normalized_name
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot enable catalog-wide unique names: resolve duplicate product and category names within each shop first';
  END IF;
END;
$$;

CREATE TABLE public."CatalogNameRegistry" (
  "tenantId" TEXT NOT NULL,
  "normalizedName" TEXT NOT NULL,
  "entityType" VARCHAR(16) NOT NULL,
  "entityId" TEXT NOT NULL,
  CONSTRAINT "CatalogNameRegistry_pkey" PRIMARY KEY ("tenantId", "normalizedName"),
  CONSTRAINT "CatalogNameRegistry_tenantId_entityType_entityId_key"
    UNIQUE ("tenantId", "entityType", "entityId"),
  CONSTRAINT "CatalogNameRegistry_entityType_check"
    CHECK ("entityType" IN ('PRODUCT', 'CATEGORY')),
  CONSTRAINT "CatalogNameRegistry_normalizedName_check"
    CHECK ("normalizedName" <> ''),
  CONSTRAINT "CatalogNameRegistry_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES public."Tenant"(id)
    ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO public."CatalogNameRegistry" ("tenantId", "normalizedName", "entityType", "entityId")
SELECT "tenantId",
       LOWER(REGEXP_REPLACE(BTRIM(name), '[[:space:]]+', ' ', 'g')),
       'PRODUCT',
       id
FROM public."Product";

INSERT INTO public."CatalogNameRegistry" ("tenantId", "normalizedName", "entityType", "entityId")
SELECT "tenantId",
       LOWER(REGEXP_REPLACE(BTRIM(name), '[[:space:]]+', ' ', 'g')),
       'CATEGORY',
       id
FROM public."ProductCategory";

CREATE OR REPLACE FUNCTION public.sync_catalog_name_registry()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  entity_type TEXT;
  normalized_name TEXT;
  old_normalized_name TEXT;
BEGIN
  entity_type := CASE TG_TABLE_NAME
    WHEN 'Product' THEN 'PRODUCT'
    WHEN 'ProductCategory' THEN 'CATEGORY'
    ELSE NULL
  END;

  IF entity_type IS NULL THEN
    RAISE EXCEPTION 'Catalog name registry trigger attached to unsupported table %', TG_TABLE_NAME;
  END IF;

  IF TG_OP = 'DELETE' THEN
    DELETE FROM public."CatalogNameRegistry"
    WHERE "tenantId" = OLD."tenantId"
      AND "entityType" = entity_type
      AND "entityId" = OLD.id;
    RETURN OLD;
  END IF;

  normalized_name := LOWER(REGEXP_REPLACE(BTRIM(NEW.name), '[[:space:]]+', ' ', 'g'));

  IF TG_OP = 'UPDATE' THEN
    old_normalized_name := LOWER(REGEXP_REPLACE(BTRIM(OLD.name), '[[:space:]]+', ' ', 'g'));
    IF NEW."tenantId" = OLD."tenantId" AND normalized_name = old_normalized_name THEN
      RETURN NEW;
    END IF;

    DELETE FROM public."CatalogNameRegistry"
    WHERE "tenantId" = OLD."tenantId"
      AND "entityType" = entity_type
      AND "entityId" = OLD.id;
  END IF;

  INSERT INTO public."CatalogNameRegistry" ("tenantId", "normalizedName", "entityType", "entityId")
  VALUES (NEW."tenantId", normalized_name, entity_type, NEW.id);

  RETURN NEW;
END;
$$;

CREATE TRIGGER "Product_catalog_name_registry"
AFTER INSERT OR UPDATE OR DELETE ON public."Product"
FOR EACH ROW EXECUTE FUNCTION public.sync_catalog_name_registry();

CREATE TRIGGER "ProductCategory_catalog_name_registry"
AFTER INSERT OR UPDATE OR DELETE ON public."ProductCategory"
FOR EACH ROW EXECUTE FUNCTION public.sync_catalog_name_registry();

COMMIT;
