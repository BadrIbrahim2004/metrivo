/**
 * Bootstrap the first platform owner or a local shop owner.
 *
 * Safety properties:
 * - Never resets, deletes or overwrites existing data.
 * - Refuses to run if a platform owner already exists.
 * - Refuses to run against a non-local database host unless
 *   ALLOW_REMOTE_BOOTSTRAP=true is explicitly set (needed for the first
 *   production setup on a server).
 * - Password comes from BOOTSTRAP_ADMIN_PASSWORD, never hardcoded.
 *
 * Usage (from apps/api, after `npm run build`):
 *   node dist/scripts/bootstrap-local-admin.js
 */
import { Prisma, PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import * as argon2 from 'argon2'

async function main() {
  const databaseUrl = process.env.DATABASE_URL ?? ''
  let host: string
  try {
    host = new URL(databaseUrl).hostname
  } catch {
    throw new Error('DATABASE_URL must be set to a valid connection string')
  }
  const isLocal = ['localhost', '127.0.0.1', '::1', 'db'].includes(host)
  if (
    !isLocal &&
    process.env.ALLOW_REMOTE_BOOTSTRAP !== 'true'
  ) {
    throw new Error(
      `Refusing bootstrap: ${host} is not a local database host. ` +
      'Set ALLOW_REMOTE_BOOTSTRAP=true to bootstrap a remote/production database.',
    )
  }

  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase()
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD
  const ownerRole = process.env.BOOTSTRAP_OWNER_ROLE ?? 'metrivo_dev_owner'
  const usernameInput = process.env.BOOTSTRAP_ADMIN_USERNAME?.trim().toLowerCase()
  const minimumPasswordLength = ownerRole === 'metrivo_local_owner' ? 6 : 12
  const ownerName = process.env.BOOTSTRAP_ADMIN_NAME?.trim() ?? ''
  if (!email || !password || password.length < minimumPasswordLength) {
    throw new Error(
      `BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (min ${minimumPasswordLength} chars) are required`,
    )
  }
  if (
    usernameInput !== undefined &&
    !/^[a-z0-9._-]{3,32}$/.test(usernameInput)
  ) {
    throw new Error('BOOTSTRAP_ADMIN_USERNAME must be 3-32 letters, numbers, dots, underscores or hyphens')
  }
  if (ownerRole === 'metrivo_local_owner' && !usernameInput) {
    throw new Error('BOOTSTRAP_ADMIN_USERNAME is required for a local shop owner')
  }

  const prisma = new PrismaClient()
  try {
    const passwordHash = await argon2.hash(password)
    const userId = randomUUID()
    const username = usernameInput ?? `user-${userId.toLowerCase()}`
    if (ownerRole === 'metrivo_local_owner') {
      const tenantName = process.env.BOOTSTRAP_TENANT_NAME?.trim() ?? ''
      const branchName = process.env.BOOTSTRAP_BRANCH_NAME?.trim() ?? ''
      if (!tenantName || tenantName.length > 200 || !branchName || branchName.length > 200) {
        throw new Error('BOOTSTRAP_TENANT_NAME and BOOTSTRAP_BRANCH_NAME (1-200 characters) are required')
      }

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET ROLE metrivo_local_owner`
        const tenantId = randomUUID()
        const branchId = randomUUID()
        const roleId = randomUUID()
        const membershipId = randomUUID()
        const user = await tx.user.create({
          data: {
            id: userId,
            email,
            emailNormalized: email,
            username,
            name: ownerName || email,
            passwordHash,
            status: 'ACTIVE',
          },
        })
        await tx.$executeRaw`
          INSERT INTO "Tenant" (id, name, "createdAt", "updatedAt")
          VALUES (${tenantId}, ${tenantName}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `
        await tx.$executeRaw`
          INSERT INTO "Branch" (id, "tenantId", name, "createdAt", "updatedAt")
          VALUES (${branchId}, ${tenantId}, ${branchName}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `
        await tx.$executeRaw`
          INSERT INTO "Role" (id, "tenantId", name, "isInviteAssignable",
                              "createdAt", "updatedAt")
          VALUES (${roleId}, ${tenantId}, 'Owner', TRUE,
                  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `
        await tx.$executeRaw`
          INSERT INTO "TenantRolePermission" (id, "roleId", "permissionId",
                                              "createdAt", "updatedAt")
          SELECT 'trp-' || replace(gen_random_uuid()::text, '-', ''), ${roleId}, tp.id,
                 CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
          FROM "TenantPermission" tp
        `
        await tx.$executeRaw`
          INSERT INTO "TenantMembership"
            (id, "userId", "tenantId", status, "branchAccessMode", "createdAt", "updatedAt")
          VALUES
            (${membershipId}, ${user.id}, ${tenantId}, 'ACTIVE', 'ALL_BRANCHES',
             CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `
        await tx.$executeRaw`
          INSERT INTO "MembershipRole"
            (id, "membershipId", "tenantId", "roleId", "createdAt", "updatedAt")
          VALUES
            (${randomUUID()}, ${membershipId}, ${tenantId}, ${roleId},
             CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `
        await tx.$executeRaw`
          INSERT INTO "BranchMembership"
            (id, "membershipId", "tenantId", "branchId", "createdAt")
          VALUES
            (${randomUUID()}, ${membershipId}, ${tenantId}, ${branchId}, CURRENT_TIMESTAMP)
        `
      })
      console.log(`Local shop owner created: ${email}`)
      return
    }

    const ownerRoleCommand = ownerRole === 'metrivo_dev_owner'
      ? Prisma.sql`SET ROLE metrivo_dev_owner`
      : ownerRole === 'metrivo_local_owner'
        ? Prisma.sql`SET ROLE metrivo_local_owner`
        : null
    if (!ownerRoleCommand) {
      throw new Error('BOOTSTRAP_OWNER_ROLE is not an approved database owner role')
    }
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(ownerRoleCommand)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(127987, 1)`
      const existingOwner = await tx.platformOwnerRegistry.findUnique({
        where: { singleton: true },
      })
      if (existingOwner) return null
      const owners = await tx.$queryRaw<Array<{ initialized: boolean }>>`
        SELECT initialized FROM "PlatformOwnershipState" WHERE singleton = TRUE
      `;
      if (!owners[0] || owners[0].initialized) {
        throw new Error('Platform ownership state is missing or already initialized; refusing to bootstrap again')
      }
      const user = await tx.user.create({
        data: {
          id: userId,
          email,
          emailNormalized: email,
          username,
          name: ownerName || 'Platform Owner',
          passwordHash,
          status: 'ACTIVE',
        },
      })
      await tx.platformOwnerRegistry.create({
        data: { singleton: true, ownerUserId: userId },
      })
      await tx.userPlatformRole.create({
        data: { userId: user.id, platformRoleId: 'platform-owner-role' },
      })
      await tx.platformOwnershipState.update({
        where: { singleton: true },
        data: { initialized: true },
      })
      return user
    })
    if (!result) {
      console.log('Platform owner already exists; nothing to do.')
      return
    }
    console.log(`Bootstrap complete. Platform owner created: ${result.email}`)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
