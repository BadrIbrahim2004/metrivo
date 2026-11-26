import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ForbiddenException, NotFoundException } from '@nestjs/common'
import { TenantStaffService } from '../src/tenant-staff.service'
import { createPrismaMock } from './test-helpers'

const staffInput = {
  username: 'cashier.one',
  email: 'cashier@example.com',
  name: 'Cashier One',
  roleName: 'Cashier',
  password: 'pass123',
  branchIds: ['branch-1', 'branch-2'],
  permissionKeys: ['sales.create', 'catalog.products.read'],
}

describe('TenantStaffService', () => {
  it('creates one tenant-scoped employee with selected branches and permissions', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes("r.name = 'Owner'")) return [{ allowed: true }]
        if (call.text.includes('FROM "User"')) return []
        if (call.text.includes('FROM "Branch"')) {
          return [{ id: 'branch-1' }, { id: 'branch-2' }]
        }
        if (call.text.includes('FROM "TenantPermission"')) {
          return [{ key: 'sales.create' }, { key: 'catalog.products.read' }]
        }
        return []
      },
    })
    const service = new TenantStaffService(mock.prisma)

    const result = await service.createStaff('owner-1', 'tenant-1', staffInput)

    assert.ok(result.membershipId)
    assert.equal(mock.transactionOptions[0]?.isolationLevel, 'Serializable')
    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes('"BranchAccessMode"'),
    ))
    const branchAssignments = mock.executeCalls.filter((call) =>
      call.text.includes('INSERT INTO "BranchMembership"'),
    )
    assert.equal(branchAssignments.length, 2)
    assert.ok(branchAssignments[0]?.values.includes('branch-1'))
    assert.ok(branchAssignments[1]?.values.includes('branch-2'))
    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes('INSERT INTO "TenantRolePermission"'),
    ))
    const createAudit = mock.executeCalls.find((call) =>
      call.text.includes('"TenantAuditLog"'),
    )
    assert.ok(createAudit)
    assert.ok(createAudit.values.includes('STAFF_MEMBER_CREATED'))
  })

  it('does not create an employee with a branch outside the tenant', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes("r.name = 'Owner'")) return [{ allowed: true }]
        if (call.text.includes('FROM "User"')) return []
        if (call.text.includes('FROM "Branch"')) return [{ id: 'branch-1' }]
        return []
      },
    })
    const service = new TenantStaffService(mock.prisma)

    await assert.rejects(
      service.createStaff('owner-1', 'tenant-1', staffInput),
      NotFoundException,
    )
    assert.equal(mock.executeCalls.length, 0)
  })

  it('does not allow a non-owner to manage shop employees', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes("r.name = 'Owner'")) return [{ allowed: false }]
        return []
      },
    })
    const service = new TenantStaffService(mock.prisma)

    await assert.rejects(
      service.createStaff('staff-1', 'tenant-1', staffInput),
      ForbiddenException,
    )
    assert.equal(mock.executeCalls.length, 0)
  })

  it('updates a staff member role, permissions, branches, and login details', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes("r.name = 'Owner'")) return [{ allowed: true }]
        if (call.text.includes('FOR UPDATE')) {
          return [{
            id: 'membership-1',
            userId: 'user-1',
            username: 'cashier.one',
            emailNormalized: 'cashier@example.com',
            name: 'Cashier One',
          }]
        }
        if (call.text.includes('COUNT(*)::int AS count')) return [{ count: 0 }]
        if (call.text.includes('FROM "User"')) return []
        if (call.text.includes('FROM "Branch"')) return [{ id: 'branch-2' }]
        if (call.text.includes('FROM "TenantPermission"')) {
          return [{ key: 'inventory.read' }]
        }
        if (call.text.includes('FROM "MembershipRole"')) {
          return [{ id: 'role-1', name: 'staff-membership-1', memberCount: 1 }]
        }
        return []
      },
    })
    const service = new TenantStaffService(mock.prisma)

    assert.deepEqual(
      await service.updateStaff('owner-1', 'tenant-1', 'membership-1', {
        username: 'cashier.updated',
        email: 'updated@example.com',
        name: 'Cashier One',
        roleName: 'Stock manager',
        password: 'newpass1',
        branchIds: ['branch-2'],
        permissionKeys: ['inventory.read'],
      }),
      { updated: true },
    )
    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes('DELETE FROM "BranchMembership"'),
    ))
    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes('DELETE FROM "TenantRolePermission"'),
    ))
    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes('"passwordHash" ='),
    ))
    const audit = mock.executeCalls.find((call) =>
      call.text.includes('"TenantAuditLog"'),
    )
    assert.ok(audit)
    assert.ok(audit.values.includes('STAFF_MEMBER_UPDATED'))
  })

  it('removes tenant access while preserving user and transaction history', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes("r.name = 'Owner'")) return [{ allowed: true }]
        if (call.text.includes('FOR UPDATE')) {
          return [{ id: 'membership-1', userId: 'user-1' }]
        }
        return []
      },
    })
    const service = new TenantStaffService(mock.prisma)

    assert.deepEqual(
      await service.removeStaff('owner-1', 'tenant-1', 'membership-1'),
      { removed: true },
    )
    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes("status = 'REMOVED'::\"MembershipStatus\""),
    ))
    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes("status = 'DISABLED'::\"UserStatus\""),
    ))
    const removeAudit = mock.executeCalls.find((call) =>
      call.text.includes('"TenantAuditLog"'),
    )
    assert.ok(removeAudit)
    assert.ok(removeAudit.values.includes('STAFF_MEMBER_REMOVED'))
  })
})
