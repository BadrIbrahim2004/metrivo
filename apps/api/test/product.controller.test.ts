import 'reflect-metadata'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'
import { UnauthorizedException } from '@nestjs/common'
import { RequireTenantPermission, TENANT_PERMISSION } from '../src/authz.decorator'
import {
  CreateInventoryMovementDto,
  CreateProductCategoryDto,
  CreateProductDto,
  NextProductCodeQueryDto,
  UpdateProductCategoryDto,
  UpdateProductDto,
} from '../src/product.dto'
import { ProductController } from '../src/product.controller'
import type { ProductService } from '../src/product.service'

function makeController() {
  const calls: Array<{ method: string; values: unknown[] }> = []
  const service = new Proxy({}, {
    get: (_target, property: string) => async (...values: unknown[]) => {
      calls.push({ method: property, values })
      return []
    },
  })
  return {
    controller: new ProductController(service as ProductService),
    calls,
  }
}

describe('ProductController', () => {
  it('applies tenant permissions to product and inventory operations', () => {
    assert.equal(
      Reflect.getMetadata(TENANT_PERMISSION, ProductController.prototype.list),
      'catalog.products.read',
    )
    assert.equal(
      Reflect.getMetadata(TENANT_PERMISSION, ProductController.prototype.create),
      'catalog.products.manage',
    )
    assert.equal(
      Reflect.getMetadata(TENANT_PERMISSION, ProductController.prototype.nextCode),
      'catalog.products.manage',
    )
    assert.equal(
      Reflect.getMetadata(TENANT_PERMISSION, ProductController.prototype.listCategories),
      'catalog.products.read',
    )
    assert.equal(
      Reflect.getMetadata(TENANT_PERMISSION, ProductController.prototype.createCategory),
      'catalog.products.manage',
    )
    assert.equal(
      Reflect.getMetadata(TENANT_PERMISSION, ProductController.prototype.updateCategory),
      'catalog.products.manage',
    )
    assert.equal(
      Reflect.getMetadata(TENANT_PERMISSION, ProductController.prototype.deleteCategory),
      'catalog.products.manage',
    )
    assert.equal(
      Reflect.getMetadata(TENANT_PERMISSION, ProductController.prototype.delete),
      'catalog.products.manage',
    )
    assert.equal(
      Reflect.getMetadata(TENANT_PERMISSION, ProductController.prototype.adjustInventory),
      'inventory.adjust',
    )
    assert.equal(typeof RequireTenantPermission, 'function')
  })

  it('passes authenticated actor and route tenant/branch identifiers to service', async () => {
    const { controller, calls } = makeController()
    await controller.create(
      { user: { userId: 'verified-user' } },
      'tenant-1',
      'branch-1',
      Object.assign(new CreateProductDto(), {
        sku: 'SKU-1',
        name: 'Coffee',
        categoryId: 'category-1',
        price: '1.25',
      }),
    )

    assert.deepEqual(calls[0].values.slice(0, 3), [
      'verified-user',
      'tenant-1',
      'branch-1',
    ])
  })

  it('passes the requested type when previewing the next product code', async () => {
    const { controller, calls } = makeController()
    await controller.nextCode(
      { user: { userId: 'verified-user' } },
      'tenant-1',
      'branch-1',
      Object.assign(new NextProductCodeQueryDto(), { type: 'RAW_MATERIAL' }),
    )

    assert.deepEqual(calls[0], {
      method: 'getNextProductSku',
      values: ['verified-user', 'tenant-1', 'branch-1', 'RAW_MATERIAL'],
    })
  })

  it('passes product branch and identifier values to the delete service', async () => {
    const { controller, calls } = makeController()
    await controller.delete(
      { user: { userId: 'verified-user' } },
      'tenant-1',
      'branch-1',
      'product-1',
    )

    assert.deepEqual(calls[0], {
      method: 'deleteProduct',
      values: ['verified-user', 'tenant-1', 'branch-1', 'product-1'],
    })
  })

  it('passes category deletion through the authorized tenant branch scope', async () => {
    const { controller, calls } = makeController()
    await controller.deleteCategory(
      { user: { userId: 'verified-user' } },
      'tenant-1',
      'branch-1',
      'category-1',
    )

    assert.deepEqual(calls[0], {
      method: 'deleteProductCategory',
      values: ['verified-user', 'tenant-1', 'branch-1', 'category-1'],
    })
  })

  it('rejects calls without an authenticated principal', async () => {
    const { controller, calls } = makeController()
    assert.throws(
      () => controller.list({}, 'tenant-1', 'branch-1'),
      UnauthorizedException,
    )
    assert.equal(calls.length, 0)
  })

  it('validates product price and non-zero inventory movement input', () => {
    const invalidProduct = plainToInstance(CreateProductDto, {
      sku: 'SKU-1',
      name: 'Coffee',
      price: '1.239',
    })

    it('requires a category when creating a product', () => {
      const missingCategory = plainToInstance(CreateProductDto, {
        name: 'Coffee',
        price: '1.25',
      })
      const validProduct = plainToInstance(CreateProductDto, {
        name: 'Coffee',
        categoryId: 'category-1',
        price: '1.25',
      })

      assert.ok(validateSync(missingCategory).some(({ property }) =>
        property === 'categoryId',
      ))
      assert.equal(validateSync(validProduct).length, 0)
    })

    it('validates product category names', () => {
      const valid = plainToInstance(CreateProductCategoryDto, {
        name: 'Cakes',
        branchIds: ['branch-1'],
      })
      const invalid = plainToInstance(UpdateProductCategoryDto, { name: ' ' })

      assert.equal(validateSync(valid).length, 0)
      assert.ok(validateSync(invalid).length > 0)
    })
    const invalidMovement = plainToInstance(CreateInventoryMovementDto, {
      quantityDelta: '0',
      reason: 'No change',
    })
    assert.ok(validateSync(invalidProduct).length > 0)
    assert.ok(validateSync(invalidMovement).length > 0)
  })

  it('validates the product type used for a code preview', () => {
    const validQuery = plainToInstance(NextProductCodeQueryDto, {
      type: 'RAW_MATERIAL',
    })
    const invalidQuery = plainToInstance(NextProductCodeQueryDto, {
      type: 'UNKNOWN',
    })

    assert.equal(validateSync(validQuery).length, 0)
    assert.ok(validateSync(invalidQuery).length > 0)
  })

  it('requires at least one branch when product branch assignments are supplied', () => {
    const noBranches = plainToInstance(UpdateProductDto, { branchIds: [] })
    const validBranches = plainToInstance(UpdateProductDto, {
      branchIds: ['branch-1'],
    })

    assert.ok(validateSync(noBranches).length > 0)
    assert.equal(validateSync(validBranches).length, 0)
  })
})
