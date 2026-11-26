import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common'
import { ProductService } from '../src/product.service'
import { createPrismaMock } from './test-helpers'

const PRODUCT = {
  id: 'product-1',
  sku: 'SKU-1',
  name: 'Coffee',
  categoryId: 'category-1',
  category: 'Drinks',
  description: null,
  price: '12.50',
  isActive: true,
}

function authorizedMock(
  responder: (text: string, values: unknown[]) => unknown[] | undefined,
  categoryType: 'SALES' | 'RAW_MATERIAL' = 'SALES',
) {
  return createPrismaMock({
    queryResponder(call) {
      if (call.text.trimStart().startsWith('SELECT EXISTS') &&
          call.text.includes('FROM "TenantMembership" tm')) {
        return [{ allowed: true }]
      }
      if (
        call.text.includes('SELECT category.id, category.name') &&
        call.text.includes('FROM "ProductCategory"')
      ) {
        return call.values[0] !== 'category-1'
          ? []
          : [{
            id: 'category-1',
            name: 'Drinks',
            categoryType,
            branchIds: ['branch-1'],
          }]
      }
      return responder(call.text, call.values)
    },
  })
}

describe('ProductService', () => {
  it('scopes product and stock listing to an explicitly authorized tenant branch', async () => {
    const mock = authorizedMock((text) =>
      text.includes('FROM "Product" p')
        ? [{ ...PRODUCT, stock: '7' }]
        : undefined,
    )
    const service = new ProductService(mock.prisma)

    const products = await service.listProducts('user-1', 'tenant-1', 'branch-1')

    assert.equal(products[0].stock, '7')
    assert.equal(mock.queryCalls.length, 4)
    assert.ok(mock.queryCalls[0].values.includes('catalog.products.read'))
    assert.ok(mock.queryCalls[1].values.includes('inventory.read'))
    assert.match(mock.queryCalls[0].text, /"BranchMembership"/)
    assert.match(mock.queryCalls[2].text, /p\."tenantId" = \?/)
    assert.ok(mock.queryCalls[2].values.includes('tenant-1'))
    assert.ok(mock.queryCalls[2].values.includes('branch-1'))
    assert.ok(mock.queryCalls[2].values.includes('catalog.products.manage'))
    assert.match(mock.queryCalls[2].text, /p\."createdAt" AS "createdAt"/)
    assert.match(mock.queryCalls[2].text, /AS "branchIds"/)
  })

  it('denies a branch outside the authenticated membership scope before reading products', async () => {
    const mock = createPrismaMock({
      queryResults: [[{ allowed: false }]],
    })
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.listProducts('user-1', 'tenant-1', 'other-branch'),
      ForbiddenException,
    )
    assert.equal(mock.queryCalls.length, 1)
  })

  it('creates products with the authorized tenant and authenticated actor', async () => {
    const mock = authorizedMock((text) =>
      text.includes('INSERT INTO "Product"') ? [PRODUCT] : undefined,
    )
    const service = new ProductService(mock.prisma)

    const created = await service.createProduct(
      'user-1',
      'tenant-1',
      'branch-1',
      {
        sku: ' SKU-1 ',
        name: ' Coffee ',
        categoryId: 'category-1',
        price: '12.50',
      },
    )

    assert.equal(created.id, PRODUCT.id)
    const insert = mock.queryCalls.find((call) =>
      call.text.includes('INSERT INTO "Product"'),
    )
    assert.ok(insert)
    assert.ok(insert.values.includes('tenant-1'))
    assert.ok(insert.values.includes('user-1'))
    assert.ok(insert.values.includes('SKU-1'))
    assert.equal(insert.values[3], 'SKU-1')
  })

  it('preserves a supplied manufacturer barcode instead of replacing it', async () => {
    const mock = authorizedMock((text) =>
      text.includes('INSERT INTO "Product"') ? [PRODUCT] : undefined,
    )
    const service = new ProductService(mock.prisma)

    await service.createProduct(
      'user-1',
      'tenant-1',
      'branch-1',
      {
        sku: 'SKU-1',
        barcode: '5012345678900',
        name: 'Coffee',
        categoryId: 'category-1',
        price: '12.50',
      },
    )

    const insert = mock.queryCalls.find((call) =>
      call.text.includes('INSERT INTO "Product"'),
    )
    assert.ok(insert)
    assert.equal(insert.values[3], '5012345678900')
  })

  it('generates separate sequential codes for materials and sale products', async () => {
    const cases = [
      { type: 'RAW_MATERIAL' as const, maxCode: '9', expectedSku: 'RAW-0010' },
      { type: 'RECIPE_PRODUCT' as const, maxCode: '2', expectedSku: 'PRD-0003' },
    ]

    for (const testCase of cases) {
      const mock = authorizedMock((text) => {
        if (text.includes('MAX(substring(sku FROM')) {
          return [{ maxCode: testCase.maxCode }]
        }
        if (text.includes('INSERT INTO "Product"')) {
          return [{ ...PRODUCT, sku: testCase.expectedSku }]
        }
        return undefined
      }, testCase.type === 'RAW_MATERIAL' ? 'RAW_MATERIAL' : 'SALES')
      const service = new ProductService(mock.prisma)

      const created = await service.createProduct(
        'user-1',
        'tenant-1',
        'branch-1',
        {
          name: 'Test item',
          categoryId: 'category-1',
          price: '0',
          type: testCase.type,
        },
      )

      assert.equal(created.sku, testCase.expectedSku)
      assert.ok(mock.queryCalls.some((call) =>
        call.text.includes('pg_advisory_xact_lock'),
      ))
      const insert = mock.queryCalls.find((call) =>
        call.text.includes('INSERT INTO "Product"'),
      )
      assert.ok(insert?.values.includes(testCase.expectedSku))
      assert.equal(insert?.values[3], testCase.expectedSku)
    }
  })

  it('previews the next product code after checking branch management access', async () => {
    const mock = authorizedMock((text) => {
      if (text.includes('MAX(substring(sku FROM')) {
        return [{ maxCode: '9' }]
      }
      return undefined
    })

    it('creates branch-assigned product categories with trimmed names', async () => {
      const mock = authorizedMock((text) =>
        text.includes('INSERT INTO "ProductCategory"')
          ? [{ id: 'category-2', name: 'Cakes', categoryType: 'SALES' }]
          : undefined,
      )
      const service = new ProductService(mock.prisma)

      const category = await service.createProductCategory(
        'user-1',
        'tenant-1',
        'branch-1',
        { name: ' Cakes ', branchIds: ['branch-1', 'branch-2'] },
      )

      assert.deepEqual(category, {
        id: 'category-2',
        name: 'Cakes',
        categoryType: 'SALES',
        branchIds: ['branch-1', 'branch-2'],
      })
      const insert = mock.queryCalls.find((call) =>
        call.text.includes('INSERT INTO "ProductCategory"'),
      )
      assert.ok(insert?.values.includes('tenant-1'))
      assert.ok(insert?.values.includes('Cakes'))
      assert.equal(mock.executeCalls.filter((call) =>
        call.text.includes('INSERT INTO "ProductCategoryBranch"'),
      ).length, 2)
    })

    it('renames a product category without changing its identity', async () => {
      let categoryLookups = 0
      const mock = authorizedMock((text) => {
        if (text.includes('SELECT id') && text.includes('FROM "ProductCategory"')) {
          categoryLookups += 1
          return categoryLookups === 1
            ? [{ id: 'category-1', categoryType: 'SALES' }]
            : []
        }
        if (text.includes('FROM "ProductCategoryBranch"') && text.includes('SELECT "branchId"')) {
          return [{ branchId: 'branch-1' }]
        }
        if (text.includes('UPDATE "ProductCategory"')) {
          return [{ id: 'category-1', name: 'Sweets', categoryType: 'SALES' }]
        }
        return undefined
      })
      const service = new ProductService(mock.prisma)

      const updated = await service.updateProductCategory(
        'user-1',
        'tenant-1',
        'branch-1',
        'category-1',
        { name: ' Sweets ' },
      )

      assert.deepEqual(updated, {
        id: 'category-1',
        name: 'Sweets',
        categoryType: 'SALES',
        branchIds: ['branch-1'],
      })
      assert.ok(mock.queryCalls.some((call) =>
        call.text.includes('UPDATE "ProductCategory"') &&
        call.values.includes('Sweets'),
      ))
    })

    it('rejects product categories that belong to another tenant', async () => {
      const mock = authorizedMock((text) =>
        text.includes('INSERT INTO "Product"') ? [PRODUCT] : undefined,
      )
      const service = new ProductService(mock.prisma)

      await assert.rejects(
        service.createProduct('user-1', 'tenant-1', 'branch-1', {
          name: 'Coffee',
          categoryId: 'other-tenant-category',
          price: '12.50',
        }),
        BadRequestException,
      )
      assert.equal(mock.queryCalls.some((call) =>
        call.text.includes('INSERT INTO "Product"'),
      ), false)
    })

    it('rejects a product assignment when its section is not available in every branch', async () => {
      const mock = authorizedMock((text) =>
        text.includes('INSERT INTO "Product"') ? [PRODUCT] : undefined,
      )
      const service = new ProductService(mock.prisma)

      await assert.rejects(
        service.createProduct('user-1', 'tenant-1', 'branch-1', {
          name: 'Coffee',
          categoryId: 'category-1',
          price: '12.50',
          branchIds: ['branch-1', 'branch-2'],
        }),
        /Product category is not assigned to all selected branches/,
      )
      assert.equal(mock.queryCalls.some((call) =>
        call.text.includes('INSERT INTO "Product"'),
      ), false)
    })
    const service = new ProductService(mock.prisma)

    const preview = await service.getNextProductSku(
      'user-1',
      'tenant-1',
      'branch-1',
      'RAW_MATERIAL',
    )

    assert.deepEqual(preview, { sku: 'RAW-0010' })
    assert.ok(mock.queryCalls[0].values.includes('catalog.products.manage'))
    assert.ok(mock.queryCalls.some((call) =>
      call.text.includes('pg_advisory_xact_lock'),
    ))
  })

  it('rejects product updates when the ID belongs to another tenant', async () => {
    const mock = authorizedMock((text) =>
      text.includes('FROM "Product"')
        ? []
        : undefined,
    )
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.updateProduct('user-1', 'tenant-1', 'branch-1', 'foreign-product', {
        name: 'Changed',
      }),
      NotFoundException,
    )
    assert.equal(
      mock.queryCalls.some((call) => call.text.includes('UPDATE "Product"')),
      false,
    )
    assert.ok(mock.queryCalls[1].values.includes('tenant-1'))
  })

  it('updates manageable branch assignments while preserving inaccessible assignments', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('SELECT DISTINCT b.id AS "branchId"')) {
          return [{ branchId: 'branch-1' }, { branchId: 'branch-2' }]
        }
        if (call.text.includes('FROM "TenantMembership" tm')) {
          return [{ allowed: true }]
        }
        if (call.text.includes('UPDATE "Product"')) return [PRODUCT]
        if (call.text.includes('FROM "ProductBranch"')) {
          return [{ branchId: 'branch-1' }, { branchId: 'restricted-branch' }]
        }
        if (call.text.includes('FROM "Product"')) return [PRODUCT]
        return []
      },
    })
    const service = new ProductService(mock.prisma)

    await service.updateProduct('user-1', 'tenant-1', 'branch-1', 'product-1', {
      branchIds: ['branch-2'],
    })

    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes('INSERT INTO "ProductBranch"') &&
      call.values.includes('branch-2'),
    ))
    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes('DELETE FROM "ProductBranch"') &&
      call.values.includes('branch-1'),
    ))
    assert.equal(mock.executeCalls.some((call) =>
      call.text.includes('DELETE FROM "ProductBranch"') &&
      call.values.includes('restricted-branch'),
    ), false)
  })

  it('rejects branch assignments outside the user’s manageable scope', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('SELECT DISTINCT b.id AS "branchId"')) {
          return [{ branchId: 'branch-1' }]
        }
        if (call.text.includes('FROM "TenantMembership" tm')) {
          return [{ allowed: true }]
        }
        if (call.text.includes('FROM "Product"')) return [PRODUCT]
        return []
      },
    })
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.updateProduct('user-1', 'tenant-1', 'branch-1', 'product-1', {
        branchIds: ['foreign-branch'],
      }),
      ForbiddenException,
    )
    assert.equal(mock.queryCalls.some((call) =>
      call.text.includes('UPDATE "Product"'),
    ), false)
  })

  it('deletes products only when they have no history and all branches are manageable', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('SELECT DISTINCT b.id AS "branchId"')) {
          return [{ branchId: 'branch-1' }]
        }
        if (call.text.includes('FROM "TenantMembership" tm')) {
          return [{ allowed: true }]
        }
        if (call.text.includes('FROM "Product" p')) return [{ id: 'product-1' }]
        if (call.text.includes('FROM "ProductBranch"')) {
          return [{ branchId: 'branch-1' }]
        }
        if (call.text.includes('FROM "InventoryMovement"')) {
          return [{ exists: false }]
        }
        return []
      },
    })
    const service = new ProductService(mock.prisma)

    assert.deepEqual(
      await service.deleteProduct('user-1', 'tenant-1', 'branch-1', 'product-1'),
      { id: 'product-1' },
    )
    assert.ok(mock.executeCalls.some((call) =>
      call.text.includes('DELETE FROM "Product"'),
    ))
  })

  it('blocks deletion when historical records exist', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('SELECT DISTINCT b.id AS "branchId"')) {
          return [{ branchId: 'branch-1' }]
        }
        if (call.text.includes('FROM "TenantMembership" tm')) {
          return [{ allowed: true }]
        }
        if (call.text.includes('FROM "Product" p')) return [{ id: 'product-1' }]
        if (call.text.includes('FROM "ProductBranch"')) {
          return [{ branchId: 'branch-1' }]
        }
        if (call.text.includes('FROM "InventoryMovement"')) {
          return [{ exists: true }]
        }
        return []
      },
    })
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.deleteProduct('user-1', 'tenant-1', 'branch-1', 'product-1'),
      (error: unknown) =>
        error instanceof ConflictException && error.message === 'product-has-history',
    )
    assert.equal(mock.executeCalls.length, 0)
  })

  it('requires management access to every assigned branch before deleting', async () => {
    const mock = createPrismaMock({
      queryResponder(call) {
        if (call.text.includes('SELECT DISTINCT b.id AS "branchId"')) {
          return [{ branchId: 'branch-1' }]
        }
        if (call.text.includes('FROM "TenantMembership" tm')) {
          return [{ allowed: true }]
        }
        if (call.text.includes('FROM "Product" p')) return [{ id: 'product-1' }]
        if (call.text.includes('FROM "ProductBranch"')) {
          return [{ branchId: 'branch-1' }, { branchId: 'restricted-branch' }]
        }
        return []
      },
    })
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.deleteProduct('user-1', 'tenant-1', 'branch-1', 'product-1'),
      ForbiddenException,
    )
    assert.equal(mock.queryCalls.some((call) =>
      call.text.includes('FROM "InventoryMovement"'),
    ), false)
    assert.equal(mock.executeCalls.length, 0)
  })

  it('requires incoming stock to be recorded through purchases', async () => {
    const mock = authorizedMock(() => undefined)
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.createMovement(
        'user-1',
        'tenant-1',
        'branch-1',
        'product-1',
        { quantityDelta: '3', reason: 'Received stock' },
      ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        error.message.includes('purchase invoice'),
    )

    assert.equal(mock.executeCalls.length, 0)
  })

  it('rejects a movement that would make branch stock negative', async () => {
    const mock = authorizedMock((text) => {
      if (text.includes('pg_advisory_xact_lock')) return []
      if (text.includes('FROM "Product"')) return [{ id: 'product-1' }]
      if (text.includes('SUM("quantityDelta")')) return [{ quantity: '2' }]
      return undefined
    })
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.createMovement(
        'user-1',
        'tenant-1',
        'branch-1',
        'product-1',
        { quantityDelta: '-3', reason: 'Correct stock' },
      ),
      BadRequestException,
    )
    assert.equal(mock.executeCalls.length, 0)
  })
})

describe('Product category deletion', () => {
  it('prevents removing a branch that still has products in the category', async () => {
    const mock = authorizedMock((text) => {
      if (text.includes('FOR UPDATE') && text.includes('FROM "ProductCategory"')) {
        return [{ id: 'category-1' }]
      }
      if (text.includes('SELECT "branchId"') && text.includes('FROM "ProductCategoryBranch"')) {
        return [{ branchId: 'branch-1' }, { branchId: 'branch-2' }]
      }
      if (text.includes('SELECT DISTINCT b.id AS "branchId"')) {
        return [{ branchId: 'branch-1' }, { branchId: 'branch-2' }]
      }
      if (text.includes('SELECT DISTINCT assignment."branchId"')) {
        return [{ branchId: 'branch-2' }]
      }
      return undefined
    })
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.updateProductCategory(
        'user-1',
        'tenant-1',
        'branch-1',
        'category-1',
        { name: 'Drinks', branchIds: ['branch-1'] },
      ),
      ConflictException,
    )
    assert.equal(mock.executeCalls.some((call) =>
      call.text.includes('DELETE FROM "ProductCategoryBranch"'),
    ), false)
  })

  it('deletes a category only after checking its tenant-scoped product references', async () => {
    const mock = authorizedMock((text) => {
      if (text.includes('FOR UPDATE') && text.includes('ProductCategory')) {
        return [{ id: 'category-1' }]
      }
      if (text.includes('AS "inUse"')) return [{ inUse: false }]
      return undefined
    })
    const service = new ProductService(mock.prisma)

    const result = await service.deleteProductCategory(
      'user-1',
      'tenant-1',
      'branch-1',
      'category-1',
    )

    assert.deepEqual(result, { id: 'category-1' })
    assert.equal(mock.executeCalls.length, 1)
    assert.match(mock.executeCalls[0].text, /DELETE FROM "ProductCategory"/)
    assert.ok(mock.executeCalls[0].values.includes('tenant-1'))
    assert.ok(mock.executeCalls[0].values.includes('category-1'))
  })

  it('refuses to delete a category that is still assigned to products', async () => {
    const mock = authorizedMock((text) => {
      if (text.includes('FOR UPDATE') && text.includes('ProductCategory')) {
        return [{ id: 'category-1' }]
      }
      if (text.includes('AS "inUse"')) return [{ inUse: true }]
      return undefined
    })
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.deleteProductCategory(
        'user-1',
        'tenant-1',
        'branch-1',
        'category-1',
      ),
      ConflictException,
    )
    assert.equal(mock.executeCalls.length, 0)
  })

  it('rejects duplicate category names regardless of letter case', async () => {
    const mock = authorizedMock((text) =>
      text.includes('LOWER(name)') ? [{ id: 'category-1' }] : undefined,
    )
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.createProductCategory(
        'user-1',
        'tenant-1',
        'branch-1',
        { name: ' cakes ', branchIds: ['branch-1'] },
      ),
      ConflictException,
    )
    assert.equal(mock.queryCalls.some((call) =>
      call.text.includes('INSERT INTO "ProductCategory"'),
    ), false)
  })
})

describe('Product category type separation', () => {
  it('rejects assigning a sales section to a raw material', async () => {
    const mock = authorizedMock((text) =>
      text.includes('INSERT INTO "Product"') ? [PRODUCT] : undefined,
    )
    const service = new ProductService(mock.prisma)

    await assert.rejects(
      service.createProduct('user-1', 'tenant-1', 'branch-1', {
        name: 'Flour',
        categoryId: 'category-1',
        price: '0',
        type: 'RAW_MATERIAL',
      }),
      /Product category type does not match product type/,
    )
    assert.equal(mock.queryCalls.some((call) =>
      call.text.includes('INSERT INTO "Product"'),
    ), false)
  })

  it('allows a raw material group to use the same name as a sales section', async () => {
    const mock = authorizedMock((text) => {
      if (text.includes('LOWER(name)')) return []
      if (text.includes('INSERT INTO "ProductCategory"')) {
        return [{
          id: 'raw-category-1',
          name: 'Drinks',
          categoryType: 'RAW_MATERIAL',
        }]
      }
      return undefined
    })
    const service = new ProductService(mock.prisma)

    const category = await service.createProductCategory(
      'user-1',
      'tenant-1',
      'branch-1',
      {
        name: 'Drinks',
        categoryType: 'RAW_MATERIAL',
        branchIds: ['branch-1'],
      },
    )

    assert.equal(category.categoryType, 'RAW_MATERIAL')
    const duplicateLookup = mock.queryCalls.find((call) =>
      call.text.includes('LOWER(name)'),
    )
    assert.ok(duplicateLookup?.values.includes('RAW_MATERIAL'))
    const insert = mock.queryCalls.find((call) =>
      call.text.includes('INSERT INTO "ProductCategory"'),
    )
    assert.ok(insert?.text.includes('"categoryType"'))
    assert.ok(insert?.values.includes('RAW_MATERIAL'))
  })
})
