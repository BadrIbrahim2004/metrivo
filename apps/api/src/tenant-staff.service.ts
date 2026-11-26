import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { isEmail } from 'class-validator'
import { randomUUID } from 'node:crypto'
import { hashPassword } from './auth/password-hashing'
import { normalizeEmail } from './auth/email-normalization'
import { PrismaService } from './prisma.service'
import type {
  CreateTenantStaffDto,
  UpdateTenantStaffDto,
} from './tenant-staff.dto'

interface TenantOwnerRow {
  allowed: boolean
}

interface StaffRow {
  membershipId: string
  userId: string
  username: string
  email: string
  name: string | null
  roleId: string | null
  roleName: string | null
  branchAccessMode: 'ALL_BRANCHES' | 'SELECTED_BRANCHES'
  hasMultipleMemberships: boolean
}

export interface StaffPermissionOption {
  key: string
  description: string
}

interface StaffBranchRow {
  membershipId: string
  branchId: string
  branchName: string
}

interface StaffAssignedPermissionRow {
  membershipId: string
  permissionKey: string
}

interface StaffTargetRow {
  id: string
  userId: string
  username?: string
  emailNormalized?: string
  name?: string | null
}

interface UserIdentifierRow {
  id: string
}

const USERNAME_PATTERN = /^[a-z0-9._-]{3,32}$/
const MAX_BRANCHES = 500
const MAX_PERMISSIONS = 100

@Injectable()
export class TenantStaffService {
  constructor(private readonly prisma: PrismaService) {}

  async listStaff(
    actorUserId: string,
    tenantId: string,
  ): Promise<Array<{
    membershipId: string
    userId: string
    username: string
    email: string
    name: string | null
    roleName: string
    branchIds: string[]
    branchNames: string[]
    permissionKeys: string[]
    canEditCredentials: boolean
  }>> {
    await this.assertTenantOwner(this.prisma, actorUserId, tenantId)

    const members = await this.prisma.$queryRaw<StaffRow[]>`
      SELECT DISTINCT ON (tm.id)
        tm.id AS "membershipId",
        u.id AS "userId",
        u.username,
        u.email,
        u.name,
        r.id AS "roleId",
        COALESCE(r.description, r.name) AS "roleName",
        tm."branchAccessMode"::text AS "branchAccessMode",
        (
          SELECT COUNT(*) > 1
          FROM "TenantMembership" otherMembership
          WHERE otherMembership."userId" = u.id
            AND otherMembership.status = 'ACTIVE'
        ) AS "hasMultipleMemberships"
      FROM "TenantMembership" tm
      JOIN "User" u ON u.id = tm."userId"
      LEFT JOIN "MembershipRole" mr
        ON mr."membershipId" = tm.id
       AND mr."tenantId" = tm."tenantId"
      LEFT JOIN "Role" r
        ON r.id = mr."roleId"
       AND r."tenantId" = mr."tenantId"
      WHERE tm."tenantId" = ${tenantId}
        AND tm.status = 'ACTIVE'
        AND u.status = 'ACTIVE'
        AND COALESCE(r.name, '') <> 'Owner'
        AND NOT EXISTS (
          SELECT 1 FROM "UserPlatformRole" upr
          WHERE upr."userId" = u.id
        )
      ORDER BY tm.id, r.id
    `
    if (members.length === 0) return []

    const membershipIds = members.map(({ membershipId }) => membershipId)
    const branches = await this.prisma.$queryRaw<StaffBranchRow[]>`
      SELECT bm."membershipId", b.id AS "branchId", b.name AS "branchName"
      FROM "BranchMembership" bm
      JOIN "Branch" b
        ON b.id = bm."branchId"
       AND b."tenantId" = bm."tenantId"
      WHERE bm."tenantId" = ${tenantId}
        AND bm."membershipId" IN (${Prisma.join(membershipIds)})
    `
    const allBranches = members.some(
      ({ branchAccessMode }) => branchAccessMode === 'ALL_BRANCHES',
    )
      ? await this.prisma.$queryRaw<Array<{ id: string; name: string }>>`
          SELECT id, name FROM "Branch" WHERE "tenantId" = ${tenantId}
          ORDER BY name
        `
      : []
    const permissionRows =
      await this.prisma.$queryRaw<StaffAssignedPermissionRow[]>`
        SELECT mr."membershipId", tp.key AS "permissionKey"
        FROM "MembershipRole" mr
        JOIN "TenantRolePermission" trp ON trp."roleId" = mr."roleId"
        JOIN "TenantPermission" tp ON tp.id = trp."permissionId"
        WHERE mr."tenantId" = ${tenantId}
          AND mr."membershipId" IN (${Prisma.join(membershipIds)})
        ORDER BY tp.key
      `

    const branchesByMember = new Map<string, StaffBranchRow[]>()
    for (const branch of branches) {
      const current = branchesByMember.get(branch.membershipId) ?? []
      current.push(branch)
      branchesByMember.set(branch.membershipId, current)
    }
    const permissionsByMember = new Map<string, string[]>()
    for (const row of permissionRows) {
      const current = permissionsByMember.get(row.membershipId) ?? []
      current.push(row.permissionKey)
      permissionsByMember.set(row.membershipId, current)
    }

    return members.map((member) => {
      const memberBranches: Array<{ branchId: string; branchName: string }> =
        member.branchAccessMode === 'ALL_BRANCHES'
          ? allBranches.map(({ id, name }) => ({ branchId: id, branchName: name }))
          : (branchesByMember.get(member.membershipId) ?? []).map(
              ({ branchId, branchName }) => ({ branchId, branchName }),
            )
      return {
        membershipId: member.membershipId,
        userId: member.userId,
        username: member.username,
        email: member.email,
        name: member.name,
        roleName: member.roleName ?? '',
        branchIds: memberBranches.map(({ branchId }) => branchId),
        branchNames: memberBranches.map(({ branchName }) => branchName),
        permissionKeys: permissionsByMember.get(member.membershipId) ?? [],
        canEditCredentials: !member.hasMultipleMemberships,
      }
    })
  }

  async listPermissionOptions(
    actorUserId: string,
    tenantId: string,
  ): Promise<StaffPermissionOption[]> {
    await this.assertTenantOwner(this.prisma, actorUserId, tenantId)
    return this.prisma.$queryRaw<StaffPermissionOption[]>`
      SELECT key, description
      FROM "TenantPermission"
      WHERE "supportEligible" = FALSE
      ORDER BY key
    `
  }

  async createStaff(
    actorUserId: string,
    tenantId: string,
    input: CreateTenantStaffDto,
  ): Promise<{ membershipId: string }> {
    const data = this.validateInput(input)
    const normalizedEmail = normalizeEmail(data.email)
    if (!data.password) {
      throw new BadRequestException('A password is required')
    }
    await this.assertTenantOwner(this.prisma, actorUserId, tenantId)
    const passwordHash = await hashPassword(data.password)
    const membershipId = randomUUID()
    const roleId = randomUUID()
    const userId = randomUUID()
    const roleKey = `staff-${membershipId}`

    return this.prisma.$transaction(async (tx) => {
      await this.assertTenantOwner(tx, actorUserId, tenantId)
      await this.lockIdentifiers(tx, normalizedEmail, data.username)
      const duplicate = await tx.$queryRaw<UserIdentifierRow[]>`
        SELECT id FROM "User"
        WHERE "emailNormalized" = ${normalizedEmail}
           OR username = ${data.username}
        LIMIT 1
      `
      if (duplicate[0]) {
        throw new ConflictException('Email or username is already in use')
      }
      await this.assertBranchAndPermissionScope(
        tx,
        tenantId,
        data.branchIds,
        data.permissionKeys,
      )

      await tx.$executeRaw`
        INSERT INTO "User"
          (id, email, "emailNormalized", username, name, "passwordHash",
           status, "createdAt", "updatedAt")
        VALUES (
          ${userId}, ${data.email}, ${normalizedEmail}, ${data.username},
          ${data.name}, ${passwordHash}, 'ACTIVE',
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
      `
      await this.insertMembership(
        tx,
        membershipId,
        userId,
        tenantId,
        roleId,
        roleKey,
        data.roleName,
        data.branchIds,
        data.permissionKeys,
      )
      await this.writeAudit(tx, {
        tenantId,
        actorUserId,
        membershipId,
        action: 'STAFF_MEMBER_CREATED',
        metadata: {
          username: data.username,
          branchIds: data.branchIds,
          permissionKeys: data.permissionKeys,
        },
      })
      return { membershipId }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

  async updateStaff(
    actorUserId: string,
    tenantId: string,
    membershipId: string,
    input: UpdateTenantStaffDto,
  ): Promise<{ updated: true }> {
    const data = this.validateInput(input, false)
    const normalizedEmail = normalizeEmail(data.email)
    await this.assertTenantOwner(this.prisma, actorUserId, tenantId)
    const passwordHash = data.password
      ? await hashPassword(data.password)
      : undefined

    await this.prisma.$transaction(async (tx) => {
      await this.assertTenantOwner(tx, actorUserId, tenantId)
      const targetRows = await tx.$queryRaw<StaffTargetRow[]>`
        SELECT tm.id, tm."userId", u.username, u."emailNormalized", u.name
        FROM "TenantMembership" tm
        JOIN "User" u ON u.id = tm."userId"
        WHERE tm.id = ${membershipId}
          AND tm."tenantId" = ${tenantId}
          AND tm.status = 'ACTIVE'
          AND u.status = 'ACTIVE'
          AND tm."userId" <> ${actorUserId}
          AND NOT EXISTS (
            SELECT 1
            FROM "MembershipRole" mr
            JOIN "Role" r
              ON r.id = mr."roleId"
             AND r."tenantId" = mr."tenantId"
            WHERE mr."membershipId" = tm.id
              AND mr."tenantId" = tm."tenantId"
              AND r.name = 'Owner'
          )
          AND NOT EXISTS (
            SELECT 1 FROM "UserPlatformRole" upr
            WHERE upr."userId" = tm."userId"
          )
        FOR UPDATE
      `
      const target = targetRows[0]
      if (!target) throw new NotFoundException('Staff member not found')

      await this.lockIdentifiers(tx, normalizedEmail, data.username)
      const duplicate = await tx.$queryRaw<UserIdentifierRow[]>`
        SELECT id FROM "User"
        WHERE ("emailNormalized" = ${normalizedEmail}
            OR username = ${data.username})
          AND id <> ${target.userId}
        LIMIT 1
      `
      if (duplicate[0]) {
        throw new ConflictException('Email or username is already in use')
      }

      const otherMemberships = await tx.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count
        FROM "TenantMembership"
        WHERE "userId" = ${target.userId}
          AND status = 'ACTIVE'
          AND id <> ${membershipId}
      `
      if (
        (otherMemberships[0]?.count ?? 0) > 0 &&
        (passwordHash ||
          normalizedEmail !== target.emailNormalized ||
          data.username !== target.username ||
          data.name !== target.name)
      ) {
        throw new ForbiddenException(
          'Login details cannot be changed while the account belongs to another shop',
        )
      }

      await this.assertBranchAndPermissionScope(
        tx,
        tenantId,
        data.branchIds,
        data.permissionKeys,
      )
      await tx.$executeRaw`
        UPDATE "User"
        SET email = ${data.email},
            "emailNormalized" = ${normalizedEmail},
            username = ${data.username},
            name = ${data.name},
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${target.userId}
      `
      if (passwordHash) {
        await tx.$executeRaw`
          UPDATE "User"
          SET "passwordHash" = ${passwordHash},
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE id = ${target.userId}
        `
      }

      await tx.$executeRaw`
        UPDATE "TenantMembership"
        SET "branchAccessMode" = 'SELECTED_BRANCHES'::"BranchAccessMode",
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${membershipId}
          AND "tenantId" = ${tenantId}
      `
      await tx.$executeRaw`
        DELETE FROM "BranchMembership"
        WHERE "membershipId" = ${membershipId}
          AND "tenantId" = ${tenantId}
      `
      await this.insertBranches(tx, membershipId, tenantId, data.branchIds)
      await this.replaceMemberRole(
        tx,
        membershipId,
        tenantId,
        data.roleName,
        data.permissionKeys,
      )
      await this.writeAudit(tx, {
        tenantId,
        actorUserId,
        membershipId,
        action: 'STAFF_MEMBER_UPDATED',
        metadata: {
          username: data.username,
          branchIds: data.branchIds,
          permissionKeys: data.permissionKeys,
          passwordChanged: Boolean(passwordHash),
        },
      })
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })

    return { updated: true }
  }

  async removeStaff(
    actorUserId: string,
    tenantId: string,
    membershipId: string,
  ): Promise<{ removed: true }> {
    await this.prisma.$transaction(async (tx) => {
      await this.assertTenantOwner(tx, actorUserId, tenantId)
      const targets = await tx.$queryRaw<StaffTargetRow[]>`
        SELECT tm.id, tm."userId"
        FROM "TenantMembership" tm
        WHERE tm.id = ${membershipId}
          AND tm."tenantId" = ${tenantId}
          AND tm.status = 'ACTIVE'
          AND tm."userId" <> ${actorUserId}
          AND NOT EXISTS (
            SELECT 1
            FROM "MembershipRole" mr
            JOIN "Role" r
              ON r.id = mr."roleId"
             AND r."tenantId" = mr."tenantId"
            WHERE mr."membershipId" = tm.id
              AND mr."tenantId" = tm."tenantId"
              AND r.name = 'Owner'
          )
          AND NOT EXISTS (
            SELECT 1 FROM "UserPlatformRole" upr
            WHERE upr."userId" = tm."userId"
          )
        FOR UPDATE
      `
      const target = targets[0]
      if (!target) throw new NotFoundException('Staff member not found')

      await tx.$executeRaw`
        UPDATE "TenantMembership"
        SET status = 'REMOVED'::"MembershipStatus",
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${membershipId}
          AND "tenantId" = ${tenantId}
      `
      await tx.$executeRaw`
        UPDATE "User"
        SET status = 'DISABLED'::"UserStatus",
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${target.userId}
          AND NOT EXISTS (
            SELECT 1 FROM "TenantMembership"
            WHERE "userId" = ${target.userId}
              AND status = 'ACTIVE'
          )
          AND NOT EXISTS (
            SELECT 1 FROM "UserPlatformRole"
            WHERE "userId" = ${target.userId}
          )
      `
      await this.writeAudit(tx, {
        tenantId,
        actorUserId,
        membershipId,
        action: 'STAFF_MEMBER_REMOVED',
        metadata: {},
      })
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })

    return { removed: true }
  }

  private validateInput(
    input: CreateTenantStaffDto | UpdateTenantStaffDto,
    creating = true,
  ): {
    email: string
    username: string
    name: string
    roleName: string
    branchIds: string[]
    permissionKeys: string[]
    password?: string
  } {
    const email = typeof input?.email === 'string' ? input.email.trim() : ''
    const username = typeof input?.username === 'string'
      ? input.username.trim().toLowerCase()
      : ''
    const name = typeof input?.name === 'string' ? input.name.trim() : ''
    const roleName = typeof input?.roleName === 'string'
      ? input.roleName.trim()
      : ''
    const branchIds = input?.branchIds
    const permissionKeys = input?.permissionKeys
    const password = input?.password
    if (
      !email ||
      email.length > 254 ||
      !USERNAME_PATTERN.test(username) ||
      name.length < 2 ||
      name.length > 100 ||
      roleName.length < 2 ||
      roleName.length > 80 ||
      !Array.isArray(branchIds) ||
      branchIds.length === 0 ||
      branchIds.length > MAX_BRANCHES ||
      branchIds.some((id) => typeof id !== 'string' || id.length === 0) ||
      new Set(branchIds).size !== branchIds.length ||
      !Array.isArray(permissionKeys) ||
      permissionKeys.length > MAX_PERMISSIONS ||
      permissionKeys.some((key) => typeof key !== 'string' || key.length === 0) ||
      new Set(permissionKeys).size !== permissionKeys.length ||
      (creating && (typeof password !== 'string' || password.length < 6 || password.length > 128)) ||
      (!creating && password !== undefined &&
        (typeof password !== 'string' || password.length < 6 || password.length > 128))
    ) {
      throw new BadRequestException('Invalid staff member details')
    }
    if (!isEmail(normalizeEmail(email))) {
      throw new BadRequestException('A valid email address is required')
    }
    return {
      email,
      username,
      name,
      roleName,
      branchIds,
      permissionKeys,
      password,
    }
  }

  private async assertTenantOwner(
    tx: Prisma.TransactionClient | PrismaService,
    actorUserId: string,
    tenantId: string,
  ): Promise<void> {
    if (!actorUserId || !tenantId) {
      throw new BadRequestException('A tenant and authenticated owner are required')
    }
    const rows = await tx.$queryRaw<TenantOwnerRow[]>`
      SELECT EXISTS (
        SELECT 1
        FROM "TenantMembership" tm
        JOIN "User" u ON u.id = tm."userId" AND u.status = 'ACTIVE'
        JOIN "MembershipRole" mr
          ON mr."membershipId" = tm.id
         AND mr."tenantId" = tm."tenantId"
        JOIN "Role" r
          ON r.id = mr."roleId"
         AND r."tenantId" = mr."tenantId"
        WHERE tm."userId" = ${actorUserId}
          AND tm."tenantId" = ${tenantId}
          AND tm.status = 'ACTIVE'
          AND r.name = 'Owner'
      ) AS allowed
    `
    if (!rows[0]?.allowed) {
      throw new ForbiddenException('Tenant owner required')
    }
  }

  private async lockIdentifiers(
    tx: Prisma.TransactionClient,
    emailNormalized: string,
    username: string,
  ): Promise<void> {
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(127987, hashtext(${emailNormalized}))
    `
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(127988, hashtext(${username}))
    `
  }

  private async assertBranchAndPermissionScope(
    tx: Prisma.TransactionClient,
    tenantId: string,
    branchIds: string[],
    permissionKeys: string[],
  ): Promise<void> {
    const branchRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Branch"
      WHERE "tenantId" = ${tenantId}
        AND id IN (${Prisma.join(branchIds)})
    `
    if (branchRows.length !== branchIds.length) {
      throw new NotFoundException('One or more branches were not found in this shop')
    }
    if (permissionKeys.length === 0) return
    const permissionRows = await tx.$queryRaw<Array<{ key: string }>>`
      SELECT key FROM "TenantPermission"
      WHERE "supportEligible" = FALSE
        AND key IN (${Prisma.join(permissionKeys)})
    `
    if (permissionRows.length !== permissionKeys.length) {
      throw new BadRequestException('One or more permissions are not available')
    }
  }

  private async insertMembership(
    tx: Prisma.TransactionClient,
    membershipId: string,
    userId: string,
    tenantId: string,
    roleId: string,
    roleKey: string,
    roleName: string,
    branchIds: string[],
    permissionKeys: string[],
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO "TenantMembership"
        (id, "userId", "tenantId", status, "branchAccessMode",
         "createdAt", "updatedAt")
      VALUES (
        ${membershipId}, ${userId}, ${tenantId}, 'ACTIVE',
        'SELECTED_BRANCHES'::"BranchAccessMode",
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      )
    `
    await this.insertBranches(tx, membershipId, tenantId, branchIds)
    await tx.$executeRaw`
      INSERT INTO "Role"
        (id, "tenantId", name, description, "isInviteAssignable",
         "createdAt", "updatedAt")
      VALUES (
        ${roleId}, ${tenantId}, ${roleKey}, ${roleName}, FALSE,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      )
    `
    await tx.$executeRaw`
      INSERT INTO "MembershipRole"
        (id, "membershipId", "tenantId", "roleId", "createdAt", "updatedAt")
      VALUES (
        ${randomUUID()}, ${membershipId}, ${tenantId}, ${roleId},
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      )
    `
    await this.insertRolePermissions(tx, roleId, permissionKeys)
  }

  private async insertBranches(
    tx: Prisma.TransactionClient,
    membershipId: string,
    tenantId: string,
    branchIds: string[],
  ): Promise<void> {
    for (const branchId of branchIds) {
      await tx.$executeRaw`
        INSERT INTO "BranchMembership"
          (id, "membershipId", "tenantId", "branchId", "createdAt")
        VALUES
          (${randomUUID()}, ${membershipId}, ${tenantId},
           ${branchId}, CURRENT_TIMESTAMP)
      `
    }
  }

  private async replaceMemberRole(
    tx: Prisma.TransactionClient,
    membershipId: string,
    tenantId: string,
    roleName: string,
    permissionKeys: string[],
  ): Promise<void> {
    const assignedRoles = await tx.$queryRaw<
      Array<{ id: string; name: string; memberCount: number }>
    >`
      SELECT r.id, r.name,
             (
               SELECT COUNT(*)::int
               FROM "MembershipRole" otherMembershipRole
               WHERE otherMembershipRole."roleId" = r.id
             ) AS "memberCount"
      FROM "MembershipRole" mr
      JOIN "Role" r
        ON r.id = mr."roleId"
       AND r."tenantId" = mr."tenantId"
      WHERE mr."membershipId" = ${membershipId}
        AND mr."tenantId" = ${tenantId}
      ORDER BY r.id
    `
    const reusableRole = assignedRoles.find(
      (role) => role.name.startsWith('staff-') && role.memberCount === 1,
    )
    let roleId: string
    if (reusableRole && assignedRoles.length === 1) {
      roleId = reusableRole.id
      await tx.$executeRaw`
        UPDATE "Role"
        SET description = ${roleName}, "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${roleId}
          AND "tenantId" = ${tenantId}
      `
      await tx.$executeRaw`
        DELETE FROM "TenantRolePermission" WHERE "roleId" = ${roleId}
      `
    } else {
      roleId = randomUUID()
      await tx.$executeRaw`
        DELETE FROM "MembershipRole"
        WHERE "membershipId" = ${membershipId}
          AND "tenantId" = ${tenantId}
      `
      await tx.$executeRaw`
        INSERT INTO "Role"
          (id, "tenantId", name, description, "isInviteAssignable",
           "createdAt", "updatedAt")
        VALUES (
          ${roleId}, ${tenantId}, ${`staff-${membershipId}-${randomUUID()}`},
          ${roleName}, FALSE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
      `
      await tx.$executeRaw`
        INSERT INTO "MembershipRole"
          (id, "membershipId", "tenantId", "roleId", "createdAt", "updatedAt")
        VALUES (
          ${randomUUID()}, ${membershipId}, ${tenantId}, ${roleId},
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
      `
    }
    await this.insertRolePermissions(tx, roleId, permissionKeys)
  }

  private async insertRolePermissions(
    tx: Prisma.TransactionClient,
    roleId: string,
    permissionKeys: string[],
  ): Promise<void> {
    if (permissionKeys.length === 0) return
    await tx.$executeRaw`
      INSERT INTO "TenantRolePermission"
        (id, "roleId", "permissionId", "createdAt", "updatedAt")
      SELECT 'trp-' || replace(gen_random_uuid()::text, '-', ''),
             ${roleId}, tp.id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM "TenantPermission" tp
      WHERE tp.key IN (${Prisma.join(permissionKeys)})
        AND tp."supportEligible" = FALSE
    `
  }

  private async writeAudit(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string
      actorUserId: string
      membershipId: string
      action: string
      metadata: Record<string, unknown>
    },
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO "TenantAuditLog"
        (id, "tenantId", "actorUserId", "targetMembershipId",
         action, metadata, "occurredAt")
      VALUES (
        ${randomUUID()}, ${input.tenantId}, ${input.actorUserId},
        ${input.membershipId}, ${input.action},
        ${JSON.stringify(input.metadata)}::jsonb, CURRENT_TIMESTAMP
      )
    `
  }
}
