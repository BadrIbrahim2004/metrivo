import 'reflect-metadata'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import {
  type CallHandler,
  type ExecutionContext,
  Module,
  type NestInterceptor,
  ValidationPipe,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { PrismaClient } from '@prisma/client'
import type { AddressInfo } from 'node:net'
import { SalesController } from '../src/sales.controller'
import { SalesService } from '../src/sales.service'
import { StockTransfersController } from '../src/stock-transfers.controller'
import { StockTransfersService } from '../src/stock-transfers.service'
import { PrismaService } from '../src/prisma.service'
import { ProcurementService } from '../src/procurement.service'
import { ProductService } from '../src/product.service'
import { RecipesService } from '../src/recipes.service'

const TEST_DATABASE = 'metrivo_pos_test'
const TEST_USERNAME = 'metrivo_pos_test_app'
const TEST_MARKER = process.env.METRIVO_TEST_IDENTITY_MARKER
const SALE_PATH = (tenantId: string, branchId: string) =>
  `/api/tenants/${encodeURIComponent(tenantId)}` +
  `/branches/${encodeURIComponent(branchId)}/sales`
const TRANSFER_PATH = (tenantId: string, branchId: string) =>
  `/api/tenants/${encodeURIComponent(tenantId)}` +
  `/branches/${encodeURIComponent(branchId)}/transfers`

let prisma: PrismaClient
let servicePrisma: PrismaService
let app: Awaited<ReturnType<typeof NestFactory.create>>
let baseUrl: string
let currentActorId = ''

class TestPrincipalInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<{
      user?: { userId: string }
    }>()
    request.user = { userId: currentActorId }
    return next.handle()
  }
}

interface Fixture {
  userId: string
  tenantId: string
  branchId: string
  productId: string
  price: string
  cashShiftId: string
  roleId: string
  membershipId: string
  destinationBranchId?: string
}

async function createFixture(stock: number, price = '10.50'): Promise<Fixture> {
  const suffix = randomUUID()
  const userId = `pos-user-${suffix}`
  const tenantId = `pos-tenant-${suffix}`
  const branchId = `pos-branch-${suffix}`
  const cashShiftId = `pos-shift-${suffix}`
  const roleId = `pos-role-${suffix}`
  const membershipId = `pos-membership-${suffix}`
  const productId = `pos-product-${suffix}`
  const user = await prisma.user.create({
    data: {
      id: userId,
      email: `${suffix}@pos-test.invalid`,
      emailNormalized: `${suffix}@pos-test.invalid`,
      username: `pos-${suffix}`,
      name: 'POS Integration User',
      status: 'ACTIVE',
    },
  })
  await prisma.tenant.create({
    data: { id: tenantId, name: `POS Test ${suffix}` },
  })
  await prisma.branch.create({
    data: { id: branchId, tenantId, name: `Branch ${suffix}` },
  })
  await prisma.$executeRaw`
    INSERT INTO "CashShift"
      (id, "tenantId", "branchId", "openedByUserId", status, "openingCash")
    VALUES
      (${cashShiftId}, ${tenantId}, ${branchId}, ${userId},
       'OPEN'::"CashShiftStatus", 0)
  `
  await prisma.tenantPermission.upsert({
    where: { key: 'sales.create' },
    create: {
      id: `permission-sales-create-${suffix}`,
      key: 'sales.create',
      description: 'Create sales in authorized branches',
    },
    update: {},
  })
  await prisma.tenantPermission.upsert({
    where: { key: 'sales.read' },
    create: {
      id: `permission-sales-read-${suffix}`,
      key: 'sales.read',
      description: 'Read sales in authorized branches',
    },
    update: {},
  })
  await prisma.role.create({
    data: { id: roleId, tenantId, name: 'POS Test Role' },
  })
  const createPermission = await prisma.tenantPermission.findUniqueOrThrow({
    where: { key: 'sales.create' },
  })
  const readPermission = await prisma.tenantPermission.findUniqueOrThrow({
    where: { key: 'sales.read' },
  })
  await prisma.tenantRolePermission.createMany({
    data: [
      { id: `role-create-${suffix}`, roleId, permissionId: createPermission.id },
      { id: `role-read-${suffix}`, roleId, permissionId: readPermission.id },
    ],
  })
  await prisma.tenantMembership.create({
    data: {
      id: membershipId,
      userId,
      tenantId,
      status: 'ACTIVE',
      branchAccessMode: 'SELECTED_BRANCHES',
    },
  })
  await prisma.membershipRole.create({
    data: {
      id: `member-role-${suffix}`,
      membershipId,
      tenantId,
      roleId,
    },
  })
  await prisma.branchMembership.create({
    data: {
      id: `branch-member-${suffix}`,
      membershipId,
      tenantId,
      branchId,
    },
  })
  await prisma.product.create({
    data: {
      id: productId,
      tenantId,
      sku: `POS-${suffix}`,
      name: 'Snapshot Coffee',
      price,
      createdByUserId: user.id,
    },
  })
  await prisma.$executeRaw`
    INSERT INTO "ProductBranch" ("tenantId", "productId", "branchId")
    VALUES (${tenantId}, ${productId}, ${branchId})
  `
  if (stock > 0) {
    await prisma.inventoryMovement.create({
      data: {
        id: `opening-${suffix}`,
        tenantId,
        branchId,
        productId,
        actorUserId: user.id,
        quantityDelta: stock,
        reason: 'POS integration opening stock',
      },
    })
  }
  currentActorId = userId
  return { userId, tenantId, branchId, productId, price, cashShiftId, roleId, membershipId }
}

async function createTransferFixture(stock: number): Promise<Fixture> {
  const fixture = await createFixture(stock)
  const destination = await prisma.branch.create({
    data: {
      id: `transfer-destination-${randomUUID()}`,
      tenantId: fixture.tenantId,
      name: `Transfer destination ${randomUUID()}`,
    },
  })
  await prisma.$executeRaw`
    INSERT INTO "ProductBranch" ("tenantId", "productId", "branchId")
    VALUES (${fixture.tenantId}, ${fixture.productId}, ${destination.id})
    ON CONFLICT DO NOTHING
  `
  await prisma.tenantPermission.upsert({
    where: { key: 'inventory.transfer' },
    create: {
      id: `permission-inventory-transfer-${randomUUID()}`,
      key: 'inventory.transfer',
      description: 'Move stock between authorized branches',
    },
    update: {},
  })
  const transferPermission = await prisma.tenantPermission.findUniqueOrThrow({
    where: { key: 'inventory.transfer' },
  })
  await prisma.tenantRolePermission.create({
    data: {
      id: `role-transfer-${randomUUID()}`,
      roleId: fixture.roleId,
      permissionId: transferPermission.id,
    },
  })
  await prisma.branchMembership.create({
    data: {
      id: `branch-member-transfer-${randomUUID()}`,
      membershipId: fixture.membershipId,
      tenantId: fixture.tenantId,
      branchId: destination.id,
    },
  })
  return { ...fixture, destinationBranchId: destination.id }
}

async function grantPermissions(fixture: Fixture, keys: string[]) {
  for (const key of keys) {
    const permission = await prisma.tenantPermission.upsert({
      where: { key },
      create: {
        id: `test-permission-${key.replaceAll('.', '-')}`,
        key,
        description: `Integration permission ${key}`,
      },
      update: {},
    })
    await prisma.tenantRolePermission.create({
      data: {
        id: `role-permission-${randomUUID()}`,
        roleId: fixture.roleId,
        permissionId: permission.id,
      },
    })
  }
}

function saleBody(
  productId: string,
  quantity: number,
  extra: Record<string, unknown> = {},
) {
  return {
    lines: [{ productId, quantity }],
    discount: '0.00',
    paymentMethod: 'CASH',
    ...extra,
  }
}

async function postSale(
  fixture: Fixture,
  idempotencyKey: string,
  body: unknown,
  target = fixture,
) {
  return fetch(`${baseUrl}${SALE_PATH(target.tenantId, target.branchId)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
  })
}

describe('Sales POS on isolated PostgreSQL', () => {
  before(async () => {
    const databaseUrl = process.env.METRIVO_TEST_DATABASE_URL
    const databasePort = process.env.METRIVO_TEST_DATABASE_PORT
    assert.ok(TEST_MARKER, 'METRIVO_TEST_IDENTITY_MARKER is required')
    assert.ok(databaseUrl, 'METRIVO_TEST_DATABASE_URL is required')
    assert.ok(databasePort, 'METRIVO_TEST_DATABASE_PORT is required')
    const parsed = new URL(databaseUrl)
    assert.equal(parsed.protocol, 'postgresql:')
    assert.equal(parsed.hostname, '127.0.0.1')
    assert.equal(parsed.port, databasePort)
    assert.equal(parsed.username, TEST_USERNAME)
    assert.equal(parsed.pathname, `/${TEST_DATABASE}`)
    assert.equal(process.env.DATABASE_URL, databaseUrl)

    prisma = new PrismaClient({
      datasources: { db: { url: databaseUrl } },
    })
    servicePrisma = new PrismaService()
    await servicePrisma.$connect()
    const identity = await prisma.$queryRaw<Array<{
      databaseName: string
      databaseUser: string
      serverPort: number
      marker: string
    }>>`
      SELECT current_database() AS "databaseName",
             current_user AS "databaseUser",
             inet_server_port() AS "serverPort",
             (SELECT identity_value
              FROM public.metrivo_pos_test_identity
              WHERE identity_key = 'environment') AS marker
    `
    assert.equal(identity[0]?.databaseName, TEST_DATABASE)
    assert.equal(identity[0]?.databaseUser, TEST_USERNAME)
    assert.equal(Number(identity[0]?.serverPort), 5432)
    assert.equal(identity[0]?.marker, TEST_MARKER)

    class ConnectedSalesTestModule {}
    Module({
      controllers: [SalesController, StockTransfersController],
      providers: [
        SalesService,
        StockTransfersService,
        { provide: PrismaService, useValue: prisma },
      ],
    })(ConnectedSalesTestModule)
    app = await NestFactory.create(ConnectedSalesTestModule, { logger: false })
    app.setGlobalPrefix('api')
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    )
    app.useGlobalInterceptors(new TestPrincipalInterceptor())
    await app.listen(0, '127.0.0.1')
    const address = app.getHttpServer().address() as AddressInfo
    baseUrl = `http://127.0.0.1:${address.port}`
  })

  after(async () => {
    if (app) await app.close()
    if (servicePrisma) await servicePrisma.$disconnect()
    if (prisma) await prisma.$disconnect()
  })

  it('commits invoice, price snapshots, and stock movements as one sale', async () => {
    const fixture = await createFixture(5)
    const response = await postSale(
      fixture,
      `integration-${randomUUID()}`,
      saleBody(fixture.productId, 2),
    )
    assert.equal(response.status, 201)
    const sale = await response.json() as {
      id: string
      invoiceNumber: string
      subtotal: string
      total: string
      items: Array<{ productName: string; productSku: string; unitPrice: string }>
    }
    assert.match(sale.invoiceNumber, /^POS-/)
    assert.equal(sale.subtotal, '21.00')
    assert.equal(sale.total, '21.00')
    assert.equal(sale.items[0]?.productName, 'Snapshot Coffee')
    assert.equal(sale.items[0]?.productSku.startsWith('POS-'), true)
    assert.equal(sale.items[0]?.unitPrice, '10.50')

    const movement = await prisma.inventoryMovement.findFirstOrThrow({
      where: { saleId: sale.id, tenantId: fixture.tenantId },
    })
    assert.equal(Number(movement.quantityDelta), -2)
    const stock = await prisma.inventoryMovement.aggregate({
      where: {
        tenantId: fixture.tenantId,
        branchId: fixture.branchId,
        productId: fixture.productId,
      },
      _sum: { quantityDelta: true },
    })
    assert.equal(Number(stock._sum.quantityDelta), 3)
    assert.equal(
      await prisma.saleItem.count({ where: { saleId: sale.id } }),
      1,
    )

    await prisma.product.update({
      where: { id: fixture.productId },
      data: { name: 'Renamed Coffee', price: '99.99' },
    })
    const detailResponse = await fetch(
      `${baseUrl}${SALE_PATH(fixture.tenantId, fixture.branchId)}/${sale.id}`,
    )
    assert.equal(detailResponse.status, 200)
    const detail = await detailResponse.json() as typeof sale
    assert.equal(detail.items[0]?.productName, 'Snapshot Coffee')
    assert.equal(detail.items[0]?.unitPrice, '10.50')
  })

  it('rejects client-supplied product prices and totals at the HTTP boundary', async () => {
    const fixture = await createFixture(5)
    const response = await postSale(
      fixture,
      `integration-${randomUUID()}`,
      saleBody(fixture.productId, 1, {
        unitPrice: '0.01',
        subtotal: '0.01',
        total: '0.01',
      }),
    )
    assert.equal(response.status, 400)
    assert.equal(await prisma.sale.count({ where: { tenantId: fixture.tenantId } }), 0)
  })

  it('rolls back invoice and items when the stock ledger insert fails', async () => {
    const fixture = await createFixture(4)
    await prisma.$executeRaw`
      UPDATE public.pos_test_controls
      SET fail_sale_inventory_insert = TRUE
      WHERE singleton = TRUE
    `
    try {
      const response = await postSale(
        fixture,
        `integration-${randomUUID()}`,
        saleBody(fixture.productId, 1),
      )
      assert.equal(response.status, 500)
    } finally {
      await prisma.$executeRaw`
        UPDATE public.pos_test_controls
        SET fail_sale_inventory_insert = FALSE
        WHERE singleton = TRUE
      `
    }
    assert.equal(await prisma.sale.count({ where: { tenantId: fixture.tenantId } }), 0)
    assert.equal(
      await prisma.saleItem.count({ where: { tenantId: fixture.tenantId } }),
      0,
    )
    assert.equal(
      await prisma.inventoryMovement.count({
        where: { tenantId: fixture.tenantId, saleId: { not: null } },
      }),
      0,
    )
  })

  it('rejects a sale quantity greater than available branch stock', async () => {
    const fixture = await createFixture(1)
    const response = await postSale(
      fixture,
      `integration-${randomUUID()}`,
      saleBody(fixture.productId, 2),
    )
    assert.equal(response.status, 400)
    assert.equal(await prisma.sale.count({ where: { tenantId: fixture.tenantId } }), 0)
  })

  it('serializes concurrent sales and never oversells the final unit', async () => {
    const fixture = await createFixture(1)
    const responses = await Promise.all([
      postSale(
        fixture,
        `integration-${randomUUID()}`,
        saleBody(fixture.productId, 1),
      ),
      postSale(
        fixture,
        `integration-${randomUUID()}`,
        saleBody(fixture.productId, 1),
      ),
    ])
    assert.deepEqual(
      responses.map((response) => response.status).sort(),
      [201, 400],
    )
    const total = await prisma.inventoryMovement.aggregate({
      where: {
        tenantId: fixture.tenantId,
        branchId: fixture.branchId,
        productId: fixture.productId,
      },
      _sum: { quantityDelta: true },
    })
    assert.equal(Number(total._sum.quantityDelta), 0)
    assert.equal(await prisma.sale.count({ where: { tenantId: fixture.tenantId } }), 1)
  })

  it('returns the same sale for a retried idempotency key and conflicts on a changed request', async () => {
    const fixture = await createFixture(5)
    const key = `integration-${randomUUID()}`
    const body = saleBody(fixture.productId, 1)
    const first = await postSale(fixture, key, body)
    const repeated = await postSale(fixture, key, body)
    assert.equal(first.status, 201)
    assert.equal(repeated.status, 201)
    const firstSale = await first.json() as { id: string }
    const retrySale = await repeated.json() as { id: string }
    assert.equal(retrySale.id, firstSale.id)
    assert.equal(await prisma.sale.count({ where: { tenantId: fixture.tenantId } }), 1)
    assert.equal(
      await prisma.inventoryMovement.count({
        where: { tenantId: fixture.tenantId, saleId: { not: null } },
      }),
      1,
    )

    const changed = await postSale(
      fixture,
      key,
      saleBody(fixture.productId, 1, { discount: '1.00' }),
    )
    assert.equal(changed.status, 409)
    assert.equal(await prisma.sale.count({ where: { tenantId: fixture.tenantId } }), 1)
  })

  it('denies a branch and tenant outside the caller membership scope', async () => {
    const own = await createFixture(2)
    const siblingBranch = await prisma.branch.create({
      data: {
        id: `unassigned-branch-${randomUUID()}`,
        tenantId: own.tenantId,
        name: `Unassigned ${randomUUID()}`,
      },
    })
    const foreign = await createFixture(2)
    currentActorId = own.userId
    const branchResponse = await postSale(
      own,
      `integration-${randomUUID()}`,
      saleBody(own.productId, 1),
      { ...own, branchId: siblingBranch.id },
    )
    const tenantResponse = await postSale(
      own,
      `integration-${randomUUID()}`,
      saleBody(foreign.productId, 1),
      foreign,
    )
    assert.equal(branchResponse.status, 403)
    assert.equal(tenantResponse.status, 403)
    assert.equal(await prisma.sale.count({ where: { tenantId: own.tenantId } }), 0)
    assert.equal(await prisma.sale.count({ where: { tenantId: foreign.tenantId } }), 0)
  })

  it('enforces unique invoice numbers in PostgreSQL', async () => {
    const fixture = await createFixture(0)
    const invoiceNumber = `POS-CONSTRAINT-${randomUUID()}`
    const common = {
      tenantId: fixture.tenantId,
      branchId: fixture.branchId,
      cashShiftId: fixture.cashShiftId,
      actorUserId: fixture.userId,
      invoiceNumber,
      requestHash: 'a'.repeat(64),
      status: 'COMPLETED' as const,
      paymentMethod: 'CASH' as const,
      subtotal: '1.00',
      discount: '0.00',
      total: '1.00',
    }
    await prisma.sale.create({
      data: {
        id: `constraint-sale-${randomUUID()}`,
        ...common,
        idempotencyKey: `constraint-${randomUUID()}`,
      },
    })
    await assert.rejects(
      prisma.sale.create({
        data: {
          id: `constraint-sale-${randomUUID()}`,
          ...common,
          idempotencyKey: `constraint-${randomUUID()}`,
        },
      }),
      (error: unknown) =>
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002',
    )
  })

  it('deducts source stock on dispatch and records only physically received stock', async () => {
    const fixture = await createTransferFixture(10)
    const created = await fetch(
      `${baseUrl}${TRANSFER_PATH(fixture.tenantId, fixture.branchId)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `transfer-${randomUUID()}`,
        },
        body: JSON.stringify({
          destinationBranchId: fixture.destinationBranchId,
          productId: fixture.productId,
          quantity: '4',
          unitCode: 'piece',
        }),
      },
    )
    assert.equal(created.status, 201)
    const transfer = await created.json() as { id: string; status: string }
    assert.equal(transfer.status, 'IN_TRANSIT')
    const sourceAfterDispatch = await prisma.inventoryMovement.aggregate({
      where: {
        tenantId: fixture.tenantId,
        branchId: fixture.branchId,
        productId: fixture.productId,
      },
      _sum: { quantityDelta: true },
    })
    assert.equal(Number(sourceAfterDispatch._sum.quantityDelta), 6)

    const received = await fetch(
      `${baseUrl}${TRANSFER_PATH(fixture.tenantId, fixture.destinationBranchId!)}` +
        `/${encodeURIComponent(transfer.id)}/receive`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'RECEIVE',
          receivedQuantity: '3',
          returnedQuantity: '0',
          note: 'One unit missing in transit',
        }),
      },
    )
    assert.equal(received.status, 200)
    const resolved = await received.json() as {
      status: string
      receivedQuantity: string
    }
    assert.equal(resolved.status, 'RECEIVED_WITH_VARIANCE')
    assert.equal(Number(resolved.receivedQuantity), 3)
    const destinationStock = await prisma.inventoryMovement.aggregate({
      where: {
        tenantId: fixture.tenantId,
        branchId: fixture.destinationBranchId,
        productId: fixture.productId,
      },
      _sum: { quantityDelta: true },
    })
    assert.equal(Number(destinationStock._sum.quantityDelta), 3)
  })

  it('restores only the quantity physically returned when a transfer is rejected', async () => {
    const fixture = await createTransferFixture(5)
    const created = await fetch(
      `${baseUrl}${TRANSFER_PATH(fixture.tenantId, fixture.branchId)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `transfer-${randomUUID()}`,
        },
        body: JSON.stringify({
          destinationBranchId: fixture.destinationBranchId,
          productId: fixture.productId,
          quantity: '3',
          unitCode: 'piece',
        }),
      },
    )
    assert.equal(created.status, 201)
    const transfer = await created.json() as { id: string }

    const rejected = await fetch(
      `${baseUrl}${TRANSFER_PATH(fixture.tenantId, fixture.destinationBranchId!)}` +
        `/${encodeURIComponent(transfer.id)}/receive`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'REJECT',
          returnedQuantity: '2',
          note: 'Two units physically returned',
        }),
      },
    )
    assert.equal(rejected.status, 200)
    const resolved = await rejected.json() as {
      status: string
      returnedQuantity: string
    }
    assert.equal(resolved.status, 'REJECTED')
    assert.equal(Number(resolved.returnedQuantity), 2)
    const sourceStock = await prisma.inventoryMovement.aggregate({
      where: {
        tenantId: fixture.tenantId,
        branchId: fixture.branchId,
        productId: fixture.productId,
      },
      _sum: { quantityDelta: true },
    })
    const destinationStock = await prisma.inventoryMovement.aggregate({
      where: {
        tenantId: fixture.tenantId,
        branchId: fixture.destinationBranchId,
        productId: fixture.productId,
      },
      _sum: { quantityDelta: true },
    })
    assert.equal(Number(sourceStock._sum.quantityDelta), 4)
    assert.equal(Number(destinationStock._sum.quantityDelta ?? 0), 0)
    assert.equal(
      await prisma.inventoryMovement.count({
        where: { tenantId: fixture.tenantId, reversalOfMovementId: { not: null } },
      }),
      1,
    )
  })

  it('integrates purchasing, unit conversion, counts, waste, recipes, sales, and returns', async () => {
    const fixture = await createFixture(4, '8.00')
    await grantPermissions(fixture, [
      'catalog.products.manage',
      'catalog.products.read',
      'inventory.read',
      'inventory.count.manage',
      'inventory.count.approve',
      'inventory.waste',
      'recipes.manage',
      'suppliers.manage',
      'purchases.create',
      'purchases.receive',
      'sales.return',
    ])

    const products = new ProductService(servicePrisma)
    const procurement = new ProcurementService(servicePrisma)
    const recipes = new RecipesService(servicePrisma)
    const sales = new SalesService(servicePrisma)
    const category = await products.createProductCategory(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      {
        name: `Integration section ${randomUUID()}`,
        branchIds: [fixture.branchId],
      },
    )
    const rawMaterialGroup = await products.createProductCategory(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      {
        name: `Integration material group ${randomUUID()}`,
        categoryType: 'RAW_MATERIAL',
        branchIds: [fixture.branchId],
      },
    )
    const secondBranch = await prisma.branch.create({
      data: {
        id: `assigned-branch-${randomUUID()}`,
        tenantId: fixture.tenantId,
        name: `Assigned branch ${randomUUID()}`,
      },
    })
    await prisma.branchMembership.create({
      data: {
        id: `assigned-branch-member-${randomUUID()}`,
        membershipId: fixture.membershipId,
        tenantId: fixture.tenantId,
        branchId: secondBranch.id,
      },
    })
    const sharedCategory = await products.updateProductCategory(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      category.id,
      { name: category.name, branchIds: [fixture.branchId, secondBranch.id] },
    )
    assert.deepEqual(
      new Set(sharedCategory.branchIds),
      new Set([fixture.branchId, secondBranch.id]),
    )
    const sharedProduct = await products.createProduct(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      {
        name: 'Available in selected branches',
        categoryId: category.id,
        price: '2.00',
        branchIds: [fixture.branchId, secondBranch.id],
      },
    )
    const firstBranchProducts = await products.listProducts(
      fixture.userId, fixture.tenantId, fixture.branchId,
    )
    const secondBranchProducts = await products.listProducts(
      fixture.userId, fixture.tenantId, secondBranch.id,
    )
    assert.ok(firstBranchProducts.some(({ id }) => id === sharedProduct.id))
    assert.ok(secondBranchProducts.some(({ id }) => id === sharedProduct.id))
    assert.equal(sharedProduct.category, category.name)
    assert.ok((await products.listProductCategories(
      fixture.userId, fixture.tenantId, secondBranch.id,
    )).some(({ id }) => id === category.id))
    const renamedCategory = await products.updateProductCategory(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      category.id,
      { name: `${category.name} renamed` },
    )
    const catalog = await sales.getCatalog(
      fixture.userId, fixture.tenantId, fixture.branchId,
    )
    assert.equal(
      catalog.find(({ id }) => id === sharedProduct.id)?.category,
      renamedCategory.name,
    )

    const localOnlyProduct = await products.createProduct(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      {
        name: 'Available in one branch',
        categoryId: category.id,
        price: '1.00',
        branchIds: [fixture.branchId],
      },
    )
    const refreshedSecondBranchProducts = await products.listProducts(
      fixture.userId, fixture.tenantId, secondBranch.id,
    )
    assert.ok(!refreshedSecondBranchProducts.some(({ id }) => id === localOnlyProduct.id))
    await assert.rejects(
      sales.createSale(
        fixture.userId,
        fixture.tenantId,
        secondBranch.id,
        `unavailable-${randomUUID()}`,
        {
          lines: [{ productId: localOnlyProduct.id, quantity: 1 }],
          discount: '0.00',
          paymentMethod: 'CARD',
        },
      ),
      (error: unknown) =>
        error instanceof Error && error.message.includes('Product not found'),
    )

    const ingredient = await products.createProduct(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      {
        name: 'Integration Coffee Beans',
        categoryId: rawMaterialGroup.id,
        type: 'RAW_MATERIAL',
        baseUnit: 'g',
        price: '0',
      },
    )
    assert.equal(rawMaterialGroup.categoryType, 'RAW_MATERIAL')
    assert.ok(!(await sales.getCatalog(
      fixture.userId, fixture.tenantId, fixture.branchId,
    )).some(({ id }) => id === ingredient.id))
    assert.match(ingredient.sku, /^RAW-\d{4,}$/)
    assert.equal(ingredient.barcode, ingredient.sku)
    const supplier = await procurement.createSupplier(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      { name: `Integration Supplier ${randomUUID()}` },
    )
    const purchase = await procurement.createPurchase(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      `purchase-${randomUUID()}`,
      {
        supplierId: supplier.id,
        items: [{
          productId: ingredient.id,
          quantity: '2',
          unitCode: 'kg',
          unitCost: '1.50',
        }],
      },
    )
    assert.equal(purchase.status, 'DRAFT')
    assert.equal(Number(purchase.items[0]?.baseQuantity), 2000)
    const received = await procurement.receivePurchase(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      purchase.id,
    )
    assert.equal(received.status, 'RECEIVED')
    assert.equal(
      Number((await products.getStock(
        fixture.userId,
        fixture.tenantId,
        fixture.branchId,
        ingredient.id,
      )).quantity),
      2000,
    )

    const count = await products.createInventoryCount(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      `count-${randomUUID()}`,
      {
        note: 'Integration count',
        items: [{ productId: ingredient.id, countedQuantity: '1990' }],
      },
    )
    assert.equal(Number(count.items[0]?.expectedQuantity), 2000)
    assert.equal(Number(count.items[0]?.difference), -10)
    const approvedCount = await products.approveInventoryCount(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      count.id,
    )
    assert.equal(approvedCount.status, 'APPROVED')
    assert.equal(
      Number((await products.getStock(
        fixture.userId,
        fixture.tenantId,
        fixture.branchId,
        ingredient.id,
      )).quantity),
      1990,
    )

    const waste = await recipes.recordWaste(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      `waste-${randomUUID()}`,
      {
        productId: ingredient.id,
        quantity: '5',
        unitCode: 'g',
        reason: 'Integration waste',
      },
    )
    assert.equal(waste.status, 'ACTIVE')
    assert.equal(
      Number((await products.getStock(
        fixture.userId,
        fixture.tenantId,
        fixture.branchId,
        ingredient.id,
      )).quantity),
      1985,
    )
    const voidedWaste = await recipes.voidWaste(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      waste.id,
    )
    assert.equal(voidedWaste.status, 'VOIDED')
    assert.equal(
      Number((await products.getStock(
        fixture.userId,
        fixture.tenantId,
        fixture.branchId,
        ingredient.id,
      )).quantity),
      1990,
    )

    const recipeProduct = await products.createProduct(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      {
        name: 'Integration Latte',
        categoryId: category.id,
        type: 'RECIPE_PRODUCT',
        baseUnit: 'piece',
        price: '8.00',
      },
    )
    assert.match(recipeProduct.sku, /^PRD-\d{4,}$/)
    assert.equal(recipeProduct.barcode, recipeProduct.sku)
    const recipe = await recipes.saveRecipe(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      {
        productId: recipeProduct.id,
        yieldQuantity: 1,
        items: [{ ingredientId: ingredient.id, quantity: '18', unitCode: 'g' }],
      },
    )
    assert.equal(Number(recipe.items[0]?.baseQuantity), 18)
    assert.equal(Number(recipe.estimatedCost), 0.03)

    const batch = await recipes.produceBatch(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      `batch-${randomUUID()}`,
      { recipeId: recipe.id, batchQuantity: 1 },
    )
    assert.equal(batch.batchQuantity, 1)
    assert.equal(
      Number((await products.getStock(
        fixture.userId,
        fixture.tenantId,
        fixture.branchId,
        ingredient.id,
      )).quantity),
      1972,
    )

    const saleKey = `recipe-sale-${randomUUID()}`
    const recipeSaleInput = {
      lines: [{ productId: recipeProduct.id, quantity: 1 }],
      discount: '0.00',
      paymentMethod: 'CARD' as const,
    }
    const recipeSale = await sales.createSale(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      saleKey,
      recipeSaleInput,
    )
    const retriedSale = await sales.createSale(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      saleKey,
      recipeSaleInput,
    )
    assert.equal(retriedSale.id, recipeSale.id)
    assert.equal(
      Number((await products.getStock(
        fixture.userId,
        fixture.tenantId,
        fixture.branchId,
        ingredient.id,
      )).quantity),
      1954,
    )

    const unavailableProduct = await products.createProduct(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      {
        sku: `SHORT-${randomUUID()}`,
        name: 'Insufficient Ingredient Recipe',
        categoryId: category.id,
        type: 'RECIPE_PRODUCT',
        baseUnit: 'piece',
        price: '1.00',
      },
    )
    await recipes.saveRecipe(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      {
        productId: unavailableProduct.id,
        yieldQuantity: 1,
        items: [{ ingredientId: ingredient.id, quantity: '5000', unitCode: 'g' }],
      },
    )
    await assert.rejects(
      sales.createSale(
        fixture.userId,
        fixture.tenantId,
        fixture.branchId,
        `shortage-sale-${randomUUID()}`,
        {
          lines: [{ productId: unavailableProduct.id, quantity: 1 }],
          discount: '0.00',
          paymentMethod: 'CARD',
        },
      ),
      (error: unknown) =>
        error instanceof Error && error.message.includes('Insufficient ingredient stock'),
    )
    assert.equal(
      await prisma.sale.count({
        where: { tenantId: fixture.tenantId, id: { not: recipeSale.id } },
      }),
      0,
    )
    const finishedGoodSale = await sales.createSale(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      `finished-sale-${randomUUID()}`,
      {
        lines: [{ productId: fixture.productId, quantity: 1 }],
        discount: '0.00',
        paymentMethod: 'CARD',
      },
    )
    const returned = await sales.returnFullSale(
      fixture.userId,
      fixture.tenantId,
      fixture.branchId,
      finishedGoodSale.id,
      `return-${randomUUID()}`,
      {
        reason: 'Integration customer return',
        restockProductIds: [fixture.productId],
      },
    )
    assert.equal(returned.refundStatus, 'PENDING')
    assert.equal(
      Number((await products.getStock(
        fixture.userId,
        fixture.tenantId,
        fixture.branchId,
        fixture.productId,
      )).quantity),
      4,
    )
  })
})
