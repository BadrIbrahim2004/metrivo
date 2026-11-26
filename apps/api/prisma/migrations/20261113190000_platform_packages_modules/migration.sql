BEGIN;

ALTER TYPE public."PlanPeriod" ADD VALUE IF NOT EXISTS 'LIFETIME';

ALTER TABLE public."SubscriptionPlan"
  ADD COLUMN "discountPercent" NUMERIC(5, 2) NOT NULL DEFAULT 0,
  ADD COLUMN "promotionEndsAt" TIMESTAMPTZ(6),
  ADD COLUMN "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD CONSTRAINT "SubscriptionPlan_discount_check"
    CHECK ("discountPercent" >= 0 AND "discountPercent" <= 100);

ALTER TABLE public."TenantSubscription"
  ADD COLUMN "priceSnapshot" NUMERIC(12, 2);

UPDATE public."TenantSubscription" ts
SET "priceSnapshot" = plan.price
FROM public."SubscriptionPlan" plan
WHERE plan.id = ts."planId";

ALTER TABLE public."TenantSubscription"
  ALTER COLUMN "priceSnapshot" SET NOT NULL,
  DROP CONSTRAINT "TenantSubscription_dates_check",
  ADD CONSTRAINT "TenantSubscription_dates_check" CHECK (
    (status = 'ACTIVE' AND "trialEndsAt" IS NULL)
    OR (status = 'TRIAL' AND "trialEndsAt" IS NOT NULL AND "currentPeriodEnd" IS NULL)
    OR status IN ('EXPIRED', 'SUSPENDED', 'CANCELLED')
  );

CREATE TABLE public."PlatformModule" (
  key VARCHAR(80) PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  "monthlyPrice" NUMERIC(12, 2) NOT NULL DEFAULT 0,
  "annualPrice" NUMERIC(12, 2) NOT NULL DEFAULT 0,
  "lifetimePrice" NUMERIC(12, 2) NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "isAvailable" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformModule_prices_nonnegative"
    CHECK ("monthlyPrice" >= 0 AND "annualPrice" >= 0 AND "lifetimePrice" >= 0)
);

CREATE TABLE public."SubscriptionPlanModule" (
  "planId" TEXT NOT NULL,
  "moduleKey" VARCHAR(80) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("planId", "moduleKey"),
  CONSTRAINT "SubscriptionPlanModule_plan_fkey"
    FOREIGN KEY ("planId") REFERENCES public."SubscriptionPlan"(id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SubscriptionPlanModule_module_fkey"
    FOREIGN KEY ("moduleKey") REFERENCES public."PlatformModule"(key)
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE public."TenantSubscriptionModule" (
  "tenantId" TEXT NOT NULL,
  "moduleKey" VARCHAR(80) NOT NULL,
  "moduleNameSnapshot" VARCHAR(100) NOT NULL,
  "priceSnapshot" NUMERIC(12, 2) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("tenantId", "moduleKey"),
  CONSTRAINT "TenantSubscriptionModule_tenant_fkey"
    FOREIGN KEY ("tenantId") REFERENCES public."Tenant"(id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TenantSubscriptionModule_module_fkey"
    FOREIGN KEY ("moduleKey") REFERENCES public."PlatformModule"(key)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TenantSubscriptionModule_price_nonnegative"
    CHECK ("priceSnapshot" >= 0)
);

INSERT INTO public."PlatformModule"
  (key, name, description, "isActive", "isAvailable")
VALUES
  ('cashier', 'Cashier', 'Point of sale, sales and cash shifts', TRUE, TRUE),
  ('inventory', 'Inventory', 'Products, suppliers, purchasing and stock control', TRUE, TRUE),
  ('customers', 'Customers', 'Customer profiles and purchase history', TRUE, TRUE),
  ('reports', 'Reports', 'Expenses and business reports', TRUE, TRUE),
  ('staff', 'Employees', 'Employee accounts and branch access', TRUE, TRUE),
  ('payroll', 'Payroll', 'Employee salaries and payroll', FALSE, FALSE);

INSERT INTO public."SubscriptionPlanModule" ("planId", "moduleKey")
SELECT plan.id, module.key
FROM public."SubscriptionPlan" plan
CROSS JOIN public."PlatformModule" module
WHERE plan."isActive" = TRUE
  AND module."isAvailable" = TRUE
ON CONFLICT DO NOTHING;

INSERT INTO public."TenantSubscriptionModule"
  ("tenantId", "moduleKey", "moduleNameSnapshot", "priceSnapshot")
SELECT ts."tenantId", module.key, module.name,
       CASE plan.period
         WHEN 'ANNUAL' THEN module."annualPrice"
         ELSE module."monthlyPrice"
       END
FROM public."TenantSubscription" ts
JOIN public."SubscriptionPlan" plan ON plan.id = ts."planId"
CROSS JOIN public."PlatformModule" module
WHERE module."isAvailable" = TRUE
ON CONFLICT DO NOTHING;

INSERT INTO public."PlatformRolePermission"
  ("platformRoleId", "platformPermissionId", "createdAt")
SELECT role.id,
       permission.id,
       CURRENT_TIMESTAMP
FROM public."PlatformRole" role
CROSS JOIN public."PlatformPermission" permission
WHERE role.key = 'PLATFORM_OWNER'
  AND permission.key IN ('platform.subscriptions.read', 'platform.subscriptions.manage')
ON CONFLICT ("platformRoleId", "platformPermissionId") DO NOTHING;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public."PlatformModule",
     public."SubscriptionPlanModule",
     public."TenantSubscriptionModule"
  TO metrivo;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public."SubscriptionPlan", public."TenantSubscription"
  TO metrivo;

COMMIT;
