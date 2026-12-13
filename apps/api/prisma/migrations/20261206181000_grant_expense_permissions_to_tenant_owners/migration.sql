BEGIN;

INSERT INTO public."TenantRolePermission"
  (id, "roleId", "permissionId", "createdAt", "updatedAt")
SELECT 'trp-' || replace(gen_random_uuid()::text, '-', ''),
       role.id,
       permission.id,
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP
FROM public."Role" role
JOIN public."TenantPermission" permission
  ON permission.key IN ('expenses.read', 'expenses.manage')
WHERE role.name = 'Owner'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

COMMIT;
