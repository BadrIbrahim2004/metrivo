ALTER TABLE public."TenantInvitation"
  ADD COLUMN "isInitialOwner" BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE public."TenantInvitation" invitation
SET "isInitialOwner" = TRUE
FROM public."Role" role
WHERE role.id = invitation."roleId"
  AND role."tenantId" = invitation."tenantId"
  AND role.name = 'Owner';

UPDATE public."TenantMembership" tm
SET "branchAccessMode" = 'ALL_BRANCHES'
WHERE tm.status = 'ACTIVE'
  AND EXISTS (
    SELECT 1
    FROM public."MembershipRole" mr
    JOIN public."Role" r
      ON r.id = mr."roleId"
     AND r."tenantId" = mr."tenantId"
    WHERE mr."membershipId" = tm.id
      AND mr."tenantId" = tm."tenantId"
      AND r.name = 'Owner'
  );
