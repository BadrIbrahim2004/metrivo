import 'reflect-metadata'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TENANT_OWNER_ONLY } from '../src/authz.decorator'
import { TenantStaffController } from '../src/tenant-staff.controller'

describe('TenantStaffController', () => {
  it('requires an authenticated tenant owner for every staff management endpoint', () => {
    for (const method of [
      'list',
      'permissions',
      'create',
      'update',
      'remove',
    ] as const) {
      assert.equal(
        Reflect.getMetadata(
          TENANT_OWNER_ONLY,
          TenantStaffController.prototype[method],
        ),
        true,
      )
    }
  })
})
