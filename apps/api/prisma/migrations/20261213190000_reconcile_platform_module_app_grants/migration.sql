BEGIN;

DO $$
DECLARE
  app_role TEXT;
BEGIN
  FOR app_role IN
    SELECT rolname
    FROM pg_roles
    WHERE rolname IN ('metrivo_dev_app', 'metrivo_app')
  LOOP
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON public."PlatformModule", public."SubscriptionPlanModule", public."TenantSubscriptionModule", public."SubscriptionPlan", public."TenantSubscription" TO %I',
      app_role
    );
  END LOOP;
END;
$$;

COMMIT;
