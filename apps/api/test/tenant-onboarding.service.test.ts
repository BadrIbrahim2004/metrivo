import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BadRequestException, ConflictException } from '@nestjs/common'
import { TenantOnboardingService } from '../src/tenant-onboarding.service'
import { createPrismaMock } from './test-helpers'

function baseInput() {
  return {
    tenantName: 'Cairo Market',
    branchName: 'Main Branch',
    ownerEmail: 'Owner@Example.COM',
    ownerUsername: 'market.owner',
    ownerPassword: 'correct horse battery staple',
  }
}

describe('TenantOnboardingService', () => {
  it('rejects invalid input before any database work', async () => {
    const mock = createPrismaMock()
    const service = new TenantOnboardingService(mock.prisma)
    await assert.rejects(
      service.createTenant('owner-1', { ...baseInput(), tenantName: '   ' }),
      BadRequestException,
    )
    await assert.rejects(
      service.createTenant('owner-1', { ...baseInput(), branchName: '' }),
      BadRequestException,
    )
    await assert.rejects(
      service.createTenant('owner-1', { ...baseInput(), ownerEmail: 'not-an-email' }),
      BadRequestException,
    )
    await assert.rejects(
      service.createTenant('owner-1', { ...baseInput(), ownerUsername: 'x' }),
      BadRequestException,
    )
    await assert.rejects(
      service.createTenant('owner-1', { ...baseInput(), ownerPassword: '' }),
      BadRequestException,
    )
    await assert.rejects(
      service.createTenant('owner-1', { ...baseInput(), trialDays: 91 }),
      BadRequestException,
    )
    await assert.rejects(
      service.createTenant('owner-1', { ...baseInput(), trialDays: -1 }),
      BadRequestException,
    )
    assert.equal(mock.transactionCount, 0)
    assert.equal(mock.queryCalls.length, 0)
  })

  it('rejects a duplicate tenant name inside the transaction', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('FROM "PlatformOwnerRegistry"')) return [{ allowed: true }]
        if (call.text.includes('FROM "Tenant"') && call.text.includes('WHERE name')) {
          return [{ id: 'existing-tenant' }]
        }
        if (call.text.includes('FROM "PlatformModule"')) {
          return [{ key: 'cashier', name: 'Cashier', monthlyPrice: '0.00' }]
        }
        return []
      },
    })
    const service = new TenantOnboardingService(mock.prisma)
    await assert.rejects(
      service.createTenant('owner-1', baseInput()),
      ConflictException,
    )
  })

  it('refuses to onboard when the owner email or username is already in use', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('FROM "PlatformOwnerRegistry"')) return [{ allowed: true }]
        if (call.text.includes('FROM "Tenant"')) return []
        if (call.text.includes('FROM "User"')) return [{ id: 'existing-user' }]
        if (call.text.includes('FROM "PlatformModule"')) {
          return [{ key: 'cashier', name: 'Cashier', monthlyPrice: '0.00' }]
        }
        return []
      },
    })
    const service = new TenantOnboardingService(mock.prisma)
    await assert.rejects(
      service.createTenant('owner-1', baseInput()),
      ConflictException,
    )
  })

  it('creates the shop and manually configured owner account in one transaction', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('FROM "PlatformOwnerRegistry"')) return [{ allowed: true }]
        if (call.text.includes('FROM "Tenant"')) return []
        if (call.text.includes('INSERT INTO "User"')) return [{ id: 'new-owner' }]
        if (call.text.includes('FROM "User"')) return []
        if (call.text.includes('FROM "TenantRolePermission"')) {
          return [{ key: 'cash.read' }, { key: 'sales.create' }]
        }
        if (call.text.includes('FROM "PlatformModule"')) {
          return [{ key: 'cashier', name: 'Cashier', monthlyPrice: '0.00' }]
        }
        return []
      },
    })
    const service = new TenantOnboardingService(mock.prisma)
    const result = await service.createTenant('owner-1', {
      ...baseInput(),
      trialDays: 14,
    })
    // The account, membership, shop, role, trial, and audit are one transaction.
    const insertedTables = [...new Set(
      mock.executeCalls
        .map((call) => call.text.match(/INSERT INTO "(\w+)"/)?.[1] ?? 'unknown'),
    )]
    for (const table of ['Tenant', 'Branch', 'Role', 'TenantRolePermission',
      'TenantMembership', 'MembershipRole', 'BranchMembership',
      'SubscriptionPlan', 'TenantSubscription', 'TenantSubscriptionModule',
      'PlatformAuditLog']) {
      assert.ok(insertedTables.includes(table), `missing insert: ${table}`)
    }
    assert.equal(insertedTables.includes('TenantInvitation'), false)
    assert.ok(mock.executeCalls.length >= 8)
    assert.equal(result.subscriptionStatus, 'TRIAL')
    assert.equal(result.trialDays, 14)
    assert.equal(result.ownerUsername, 'market.owner')
    const subscriptionInsert = mock.executeCalls.find((call) =>
      call.text.includes('INSERT INTO "TenantSubscription"'),
    )
    assert.ok(subscriptionInsert)
    assert.ok(subscriptionInsert.text.includes('"priceSnapshot"'))
    assert.match(subscriptionInsert.text, /'0\.00'::numeric/)
    const userInsert = mock.queryCalls.find((call) =>
      call.text.includes('INSERT INTO "User"'),
    )
    assert.ok(userInsert)
    assert.ok(userInsert.values.includes('market.owner'))
    // The audit log records the onboarding action (the action name is a bound
    // parameter, so assert on the PlatformAuditLog insert instead).
    const audit = mock.executeCalls.find((call) =>
      call.text.includes('INSERT INTO "PlatformAuditLog"'),
    )
    assert.ok(audit)
  })

  it('skips the subscription when trialDays is 0 and returns NONE', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('FROM "PlatformOwnerRegistry"')) return [{ allowed: true }]
        if (call.text.includes('FROM "Tenant"')) return []
        if (call.text.includes('INSERT INTO "User"')) return [{ id: 'new-owner' }]
        if (call.text.includes('FROM "User"')) return []
        if (call.text.includes('FROM "TenantRolePermission"')) return []
        if (call.text.includes('FROM "PlatformModule"')) {
          return [{ key: 'cashier', name: 'Cashier', monthlyPrice: '0.00' }]
        }
        return []
      },
      executeResponder() {
        return 1
      },
    })
    const service = new TenantOnboardingService(mock.prisma)
    const result = await service.createTenant('owner-1', {
      ...baseInput(),
      trialDays: 0,
    })
    assert.equal(result.subscriptionStatus, 'NONE')
    assert.equal(result.trialDays, null)
    const planInsert = mock.executeCalls.find((call) =>
      call.text.includes('INSERT INTO "SubscriptionPlan"'),
    )
    const subscriptionInsert = mock.executeCalls.find((call) =>
      call.text.includes('INSERT INTO "TenantSubscription"'),
    )
    assert.equal(planInsert, undefined)
    assert.equal(subscriptionInsert, undefined)
  })

  it('never creates an invitation when creating the owner account directly', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('FROM "PlatformOwnerRegistry"')) return [{ allowed: true }]
        if (call.text.includes('FROM "Tenant"')) return []
        if (call.text.includes('INSERT INTO "User"')) return [{ id: 'new-owner' }]
        if (call.text.includes('FROM "User"')) return []
        if (call.text.includes('FROM "TenantRolePermission"')) {
          return [{ key: 'cash.read' }, { key: 'sales.create' }]
        }
        if (call.text.includes('FROM "PlatformModule"')) {
          return [{ key: 'cashier', name: 'Cashier', monthlyPrice: '0.00' }]
        }
        return []
      },
      executeResponder() {
        return 1
      },
    })
    const service = new TenantOnboardingService(mock.prisma)
    const result = await service.createTenant('owner-1', {
      ...baseInput(),
      trialDays: 7,
    })

    assert.equal(result.ownerUsername, 'market.owner')
    const userInsert = mock.queryCalls.find((call) =>
      call.text.includes('INSERT INTO "User"'),
    )
    const membershipInsert = mock.executeCalls.find((call) =>
      call.text.includes('INSERT INTO "TenantMembership"'),
    )
    const roleInsert = mock.executeCalls.find((call) =>
      call.text.includes('INSERT INTO "MembershipRole"'),
    )
    const invitationInsert = mock.executeCalls.find((call) =>
      call.text.includes('INSERT INTO "TenantInvitation"'),
    )
    assert.ok(userInsert)
    assert.ok(membershipInsert)
    assert.ok(roleInsert)
    assert.equal(invitationInsert, undefined)
  })

  it('normalizes the owner email and username in the account and response', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('FROM "PlatformOwnerRegistry"')) return [{ allowed: true }]
        if (call.text.includes('FROM "Tenant"')) return []
        if (call.text.includes('INSERT INTO "User"')) return [{ id: 'new-owner' }]
        if (call.text.includes('FROM "User"')) return []
        if (call.text.includes('FROM "TenantRolePermission"')) return []
        if (call.text.includes('FROM "PlatformModule"')) {
          return [{ key: 'cashier', name: 'Cashier', monthlyPrice: '0.00' }]
        }
        return []
      },
      executeResponder() {
        return 1
      },
    })
    const service = new TenantOnboardingService(mock.prisma)
    const result = await service.createTenant('owner-1', {
      ...baseInput(),
      ownerUsername: ' Market.Owner ',
    })
    assert.equal(result.ownerEmail, 'owner@example.com')
    assert.equal(result.ownerUsername, 'market.owner')
    const userInsert = mock.queryCalls.find((call) =>
      call.text.includes('INSERT INTO "User"'),
    )
    assert.ok(userInsert)
    assert.ok(userInsert.values.includes('owner@example.com'))
    assert.ok(userInsert.values.includes('market.owner'))
  })
})
