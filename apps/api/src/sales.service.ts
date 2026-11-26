import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { Prisma, SaleOrderType, SalePaymentMethod } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import { lockCustomerIdentity, normalizeCustomerName, normalizeCustomerPhone } from './customer-identity'
import { PrismaService } from './prisma.service'
import { CreateSaleDto, CreateSaleReturnDto } from './sales.dto'
import {
  SALES_CREATE_PERMISSION,
  SALES_READ_PERMISSION,
  SALES_RETURN_PERMISSION,
} from './product-permissions'
import {
  formatQuantityMicros,
  parseQuantityMicros,
} from './inventory-units'

const MAX_TOTAL_CENTS = 999_999_999_999n

function compareProductId(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export interface CatalogProduct {
  id: string
  sku: string
  name: string
  category: string | null
  price: string
  stock: string
  type: 'FINISHED_GOOD' | 'RECIPE_PRODUCT'
}

interface LockedProduct {
  id: string
  sku: string
  name: string
  price: string
  type: 'RAW_MATERIAL' | 'FINISHED_GOOD' | 'RECIPE_PRODUCT'
}

export interface SaleItemResult {
  id: string
  productId: string
  productName: string
  productSku: string
  productType: string
  quantity: number
  unitPrice: string
  lineTotal: string
}

export interface SaleDetail {
  id: string
  invoiceNumber: string
  tenantId: string
  branchId: string
  actorUserId: string
  status: string
  paymentMethod: SalePaymentMethod
  subtotal: string
  discount: string
  surcharge: string
  customerName: string | null
  customerPhone: string | null
  deliveryAddress: string | null
  tableNumber: string | null
  orderNote: string | null
  orderType: SaleOrderType
  deliveryFee: string
  adjustmentReason: string | null
  cashReceived: string | null
  changeDue: string | null
  total: string
  createdAt: Date
  items: SaleItemResult[]
}

export interface SaleCustomer {
  id: string
  name: string
  phone: string | null
  address: string | null
}

export interface SaleSummary extends Omit<SaleDetail, 'items'> {
  itemCount: number
  returnId: string | null
  refundAmount: string | null
  refundStatus: string | null
}

@Injectable()
export class SalesService {
  constructor(private readonly prisma: PrismaService) {}

  async getCatalog(
    actorUserId: string,
    tenantId: string,
    branchId: string,
  ): Promise<CatalogProduct[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, SALES_CREATE_PERMISSION,
      )
      return tx.$queryRaw<CatalogProduct[]>`
        SELECT p.id, p.sku, p.name, category.name AS category,
               p.price::text AS price,
               p.type::text AS type,
               CASE WHEN p.type = 'RECIPE_PRODUCT' THEN COALESCE((
                 SELECT FLOOR(MIN(
                   COALESCE((
                     SELECT SUM(im."quantityDelta")
                     FROM "InventoryMovement" im
                     WHERE im."tenantId" = p."tenantId"
                       AND im."branchId" = ${branchId}
                       AND im."productId" = ri."ingredientId"
                   ), 0) * r."yieldQuantity" /
                     (ri."baseQuantity" * (1 + ri."wastePercent" / 100))
                 ))::text
                 FROM "Recipe" r
                 JOIN "RecipeItem" ri
                   ON ri."recipeId" = r.id AND ri."tenantId" = r."tenantId"
                 WHERE r."tenantId" = p."tenantId" AND r."productId" = p.id
               ), '0')
               ELSE COALESCE(SUM(m."quantityDelta"), 0)::text END AS stock
        FROM "Product" p
        LEFT JOIN "ProductCategory" category
          ON category.id = p."categoryId"
         AND category."tenantId" = p."tenantId"
        LEFT JOIN "InventoryMovement" m
          ON m."productId" = p.id
         AND m."tenantId" = p."tenantId"
         AND m."branchId" = ${branchId}
        WHERE p."tenantId" = ${tenantId}
          AND p."isActive" = TRUE
          AND p.type IN ('FINISHED_GOOD', 'RECIPE_PRODUCT')
          AND EXISTS (
            SELECT 1 FROM "ProductBranch" pb
            WHERE pb."tenantId" = p."tenantId"
              AND pb."productId" = p.id
              AND pb."branchId" = ${branchId}
          )
          AND NOT EXISTS (
            SELECT 1
            FROM "Recipe" r
            JOIN "RecipeItem" ri ON ri."recipeId" = r.id AND ri."tenantId" = r."tenantId"
            WHERE r."tenantId" = p."tenantId" AND r."productId" = p.id
              AND NOT EXISTS (
                SELECT 1 FROM "ProductBranch" ingredient_branch
                WHERE ingredient_branch."tenantId" = ri."tenantId"
                  AND ingredient_branch."productId" = ri."ingredientId"
                  AND ingredient_branch."branchId" = ${branchId}
              )
          )
        GROUP BY p.id, category.name
        ORDER BY p.name, p.id
        LIMIT 500
      `
    })
  }

  async searchCustomers(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    search: string,
  ): Promise<SaleCustomer[]> {
    const query = search.trim()
    if (query.length < 2 || query.length > 200) return []
    const phoneDigits = normalizeCustomerPhone(query)
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, SALES_CREATE_PERMISSION,
      )
      return tx.$queryRaw<SaleCustomer[]>`
        SELECT id, name, phone, address
        FROM "Customer"
        WHERE "tenantId" = ${tenantId}
          AND "isActive" = TRUE
          AND (
            name ILIKE '%' || ${query} || '%'
            OR (${phoneDigits} <> '' AND regexp_replace(
              translate(COALESCE(phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
              '[^0-9]', '', 'g'
            ) LIKE '%' || ${phoneDigits} || '%')
          )
        ORDER BY name, id
        LIMIT 10
      `
    })
  }

  async createSale(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    idempotencyKey: string,
    input: CreateSaleDto,
  ): Promise<SaleDetail> {
    if (!input || typeof input !== 'object') {
      throw new BadRequestException('Invalid sale request')
    }
    const discountCents = this.parseMoney(input.discount ?? '0')
    const surchargeCents = this.parseMoney(input.surcharge ?? '0')
    const deliveryFeeCents = this.parseMoney(input.deliveryFee ?? '0')
    const orderType = input.orderType ?? SaleOrderType.TAKEAWAY
    const customerName = this.normalizeOptionalText(input.customerName)
    const customerPhone = this.normalizeOptionalText(input.customerPhone)
    const deliveryAddress = this.normalizeOptionalText(input.deliveryAddress)
    const tableNumber = this.normalizeOptionalText(input.tableNumber)
    const orderNote = this.normalizeOptionalText(input.orderNote)
    const adjustmentReason = this.normalizeOptionalText(input.adjustmentReason)
    const lines = this.validateLines(input)
    if (!Object.values(SaleOrderType).includes(orderType)) {
      throw new BadRequestException('Invalid order type')
    }
    if (orderType === SaleOrderType.DINE_IN && !tableNumber) {
      throw new BadRequestException('A table number is required for dine-in orders')
    }
    if (
      orderType === SaleOrderType.DELIVERY &&
      (!customerName || !customerPhone || !deliveryAddress ||
        !normalizeCustomerPhone(customerPhone))
    ) {
      throw new BadRequestException('Delivery orders require customer name, phone, and address')
    }
    if (orderType !== SaleOrderType.DELIVERY &&
      (customerPhone || deliveryAddress || deliveryFeeCents > 0n)) {
      throw new BadRequestException('Delivery details are only valid for delivery orders')
    }
    if (orderType !== SaleOrderType.DINE_IN && tableNumber) {
      throw new BadRequestException('A table number is only valid for dine-in orders')
    }
    if (discountCents > 0n && surchargeCents > 0n) {
      throw new BadRequestException('A sale cannot have both a discount and a surcharge')
    }
    if (
      !actorUserId ||
      !tenantId ||
      !branchId ||
      !/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)
    ) {
      throw new BadRequestException('Invalid sale request')
    }
    if (!Object.values(SalePaymentMethod).includes(input.paymentMethod)) {
      throw new BadRequestException('Invalid payment method')
    }
    if (input.paymentMethod !== SalePaymentMethod.CASH && input.cashReceived !== undefined) {
      throw new BadRequestException('Cash received is only valid for cash payments')
    }
    const tenderedCents = input.cashReceived === undefined
      ? null
      : this.parseMoney(input.cashReceived)

    const normalizedRequest: Record<string, unknown> = {
      lines: [...lines].sort((a, b) => compareProductId(a.productId, b.productId)),
      discount: discountCents.toString(),
      paymentMethod: input.paymentMethod,
      orderType,
    }
    if (deliveryFeeCents > 0n) normalizedRequest.deliveryFee = deliveryFeeCents.toString()
    if (customerPhone) normalizedRequest.customerPhone = customerPhone
    if (deliveryAddress) normalizedRequest.deliveryAddress = deliveryAddress
    if (tableNumber) normalizedRequest.tableNumber = tableNumber
    if (orderNote) normalizedRequest.orderNote = orderNote
    if (surchargeCents > 0n) normalizedRequest.surcharge = surchargeCents.toString()
    if (customerName) normalizedRequest.customerName = customerName
    if (adjustmentReason) normalizedRequest.adjustmentReason = adjustmentReason
    if (tenderedCents !== null) normalizedRequest.cashReceived = tenderedCents.toString()
    const requestBodyHash = JSON.stringify(normalizedRequest)
    const requestHash = createHash('sha256')
      .update(requestBodyHash)
      .digest('hex')

    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, SALES_CREATE_PERMISSION,
      )

      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(
          hashtext(${tenantId}),
          hashtext(${'sale:' + actorUserId + ':' + idempotencyKey})
        )::text
      `
      const prior = await tx.$queryRaw<Array<{ id: string; requestHash: string }>>`
        SELECT id, "requestHash"
        FROM "Sale"
        WHERE "tenantId" = ${tenantId}
          AND "branchId" = ${branchId}
          AND "actorUserId" = ${actorUserId}
          AND "idempotencyKey" = ${idempotencyKey}
      `
      if (prior[0]) {
        if (prior[0].requestHash.trim() !== requestHash) {
          throw new ConflictException('Idempotency key was used for a different sale')
        }
        return this.getSaleInTransaction(
          tx, tenantId, branchId, prior[0].id,
        )
      }

      let customerId: string | null = null
      if (orderType === SaleOrderType.DELIVERY && customerName && customerPhone && deliveryAddress) {
        await lockCustomerIdentity(tx, tenantId, customerName, customerPhone)
        const normalizedName = normalizeCustomerName(customerName)
        const normalizedPhone = normalizeCustomerPhone(customerPhone)
        const matchedCustomers = await tx.$queryRaw<Array<{
          id: string
          name: string
          phone: string | null
        }>>`
          SELECT id, name, phone
          FROM "Customer"
          WHERE "tenantId" = ${tenantId}
            AND (
              lower(btrim(name)) = ${normalizedName}
              OR regexp_replace(
                translate(COALESCE(phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
                '[^0-9]', '', 'g'
              ) = ${normalizedPhone}
            )
          FOR UPDATE
        `
        if (
          matchedCustomers.length > 1 ||
          (matchedCustomers[0] &&
            (normalizeCustomerName(matchedCustomers[0].name) !== normalizedName ||
              normalizeCustomerPhone(matchedCustomers[0].phone ?? '') !== normalizedPhone))
        ) {
          throw new ConflictException('Customer name or phone belongs to another customer')
        }
        const matched = matchedCustomers[0]
        if (matched) {
          customerId = matched.id
          await tx.$executeRaw`
            UPDATE "Customer"
            SET address = ${deliveryAddress}, "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = ${customerId} AND "tenantId" = ${tenantId}
          `
        } else {
          customerId = randomUUID()
          await tx.$executeRaw`
            INSERT INTO "Customer"
              (id, "tenantId", name, phone, address, "isActive", "createdByUserId",
               "createdAt", "updatedAt")
            VALUES
              (${customerId}, ${tenantId}, ${customerName}, ${customerPhone},
               ${deliveryAddress}, TRUE, ${actorUserId}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          `
        }
      }

      const cashShift = input.paymentMethod === SalePaymentMethod.CASH
        ? (await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id
            FROM "CashShift"
            WHERE "tenantId" = ${tenantId}
              AND "branchId" = ${branchId}
              AND status = 'OPEN'
            FOR UPDATE
          `)[0]
        : undefined
      if (input.paymentMethod === SalePaymentMethod.CASH && !cashShift) {
        throw new ConflictException('Cash sale requires an open shift')
      }

      const products = new Map<string, LockedProduct>()
      const soldProducts = [...lines].sort((a, b) => compareProductId(a.productId, b.productId))
      for (const line of soldProducts) {
        await tx.$queryRaw`
          SELECT pg_advisory_xact_lock(
            hashtext(${tenantId}),
            hashtext(${branchId + ':' + line.productId})
          )::text
        `
        const rows = await tx.$queryRaw<LockedProduct[]>`
          SELECT id, sku, name, price::text AS price, type::text AS type
          FROM "Product"
          WHERE id = ${line.productId}
            AND "tenantId" = ${tenantId}
            AND "isActive" = TRUE
            AND EXISTS (
              SELECT 1 FROM "ProductBranch" pb
              WHERE pb."tenantId" = "Product"."tenantId"
                AND pb."productId" = "Product".id
                AND pb."branchId" = ${branchId}
            )
          FOR UPDATE
        `
        if (!rows[0]) {
          throw new NotFoundException('Product not found or inactive')
        }
        if (rows[0].type === 'RAW_MATERIAL') {
          throw new BadRequestException('Raw materials cannot be sold directly')
        }
        products.set(line.productId, rows[0])
      }

      const ingredientDemand = new Map<string, bigint>()
      for (const line of soldProducts) {
        const product = products.get(line.productId)!
        if (product.type !== 'RECIPE_PRODUCT') {
          const stockRows = await tx.$queryRaw<Array<{ quantity: string }>>`
            SELECT COALESCE(SUM("quantityDelta"), 0)::text AS quantity
            FROM "InventoryMovement"
            WHERE "tenantId" = ${tenantId}
              AND "branchId" = ${branchId}
              AND "productId" = ${line.productId}
          `
          if (parseQuantityMicros(stockRows[0]?.quantity ?? '0') < BigInt(line.quantity) * 1_000_000n) {
            throw new BadRequestException(`Insufficient stock for ${product.name}`)
          }
          continue
        }

        const recipeRows = await tx.$queryRaw<Array<{
          id: string
          yieldQuantity: number
        }>>`
          SELECT id, "yieldQuantity"
          FROM "Recipe"
          WHERE "tenantId" = ${tenantId} AND "productId" = ${line.productId}
          FOR SHARE
        `
        const recipe = recipeRows[0]
        if (!recipe) {
          throw new ConflictException(`Recipe is required for ${product.name}`)
        }
        const components = await tx.$queryRaw<Array<{
          ingredientId: string
          quantity: string
          wastePercent: string
        }>>`
          SELECT ri."ingredientId", ri."baseQuantity"::text AS quantity,
                 ri."wastePercent"::text AS "wastePercent"
          FROM "RecipeItem" ri
          WHERE ri."tenantId" = ${tenantId} AND ri."recipeId" = ${recipe.id}
          ORDER BY ri."ingredientId"
        `
        if (!components.length) {
          throw new ConflictException(`Recipe has no ingredients for ${product.name}`)
        }
        for (const component of components) {
          const baseQuantity = parseQuantityMicros(component.quantity)
          const wastePercent = parseQuantityMicros(component.wastePercent)
          const perYield =
            baseQuantity + (baseQuantity * wastePercent) / (100n * 1_000_000n)
          const total = perYield * BigInt(line.quantity)
          const needed = (total + BigInt(recipe.yieldQuantity) - 1n) /
            BigInt(recipe.yieldQuantity)
          ingredientDemand.set(
            component.ingredientId,
            (ingredientDemand.get(component.ingredientId) ?? 0n) + needed,
          )
        }
      }

      for (const ingredientId of [...ingredientDemand.keys()].sort(compareProductId)) {
        await tx.$queryRaw`
          SELECT pg_advisory_xact_lock(
            hashtext(${tenantId}),
            hashtext(${branchId + ':' + ingredientId})
          )::text
        `
        const ingredients = await tx.$queryRaw<Array<{ name: string; type: string }>>`
          SELECT name, type::text AS type
          FROM "Product"
          WHERE id = ${ingredientId}
            AND "tenantId" = ${tenantId}
            AND "isActive" = TRUE
            AND EXISTS (
              SELECT 1 FROM "ProductBranch" pb
              WHERE pb."tenantId" = "Product"."tenantId"
                AND pb."productId" = "Product".id
                AND pb."branchId" = ${branchId}
            )
          FOR UPDATE
        `
        if (!ingredients[0] || ingredients[0].type !== 'RAW_MATERIAL') {
          throw new ConflictException('Recipe ingredient is missing or inactive')
        }
        const stockRows = await tx.$queryRaw<Array<{ quantity: string }>>`
          SELECT COALESCE(SUM("quantityDelta"), 0)::text AS quantity
          FROM "InventoryMovement"
          WHERE "tenantId" = ${tenantId}
            AND "branchId" = ${branchId}
            AND "productId" = ${ingredientId}
        `
        const available = parseQuantityMicros(stockRows[0]?.quantity ?? '0')
        if (available < ingredientDemand.get(ingredientId)!) {
          throw new ConflictException(
            `Insufficient ingredient stock for ${ingredients[0].name}`,
          )
        }
      }

      let subtotalCents = 0n
      const pricedLines = lines.map((line) => {
        const product = products.get(line.productId)
        if (!product) {
          throw new NotFoundException('Product not found or inactive')
        }
        const unitPriceCents = this.parseMoney(product.price)
        const lineTotalCents = unitPriceCents * BigInt(line.quantity)
        subtotalCents += lineTotalCents
        return { ...line, product, unitPriceCents, lineTotalCents }
      })

      if (
        subtotalCents > MAX_TOTAL_CENTS ||
        discountCents > subtotalCents ||
        subtotalCents - discountCents + surchargeCents + deliveryFeeCents > MAX_TOTAL_CENTS
      ) {
        throw new BadRequestException('Sale total is out of range')
      }

      const saleId = randomUUID()
      const invoiceNumber = `POS-${Date.now()}-${randomUUID().slice(0, 8)}`
      const subtotal = this.formatMoney(subtotalCents)
      const discount = this.formatMoney(discountCents)
      const surcharge = this.formatMoney(surchargeCents)
      const deliveryFee = this.formatMoney(deliveryFeeCents)
      const total = this.formatMoney(subtotalCents - discountCents + surchargeCents + deliveryFeeCents)
      const totalCents = subtotalCents - discountCents + surchargeCents + deliveryFeeCents
      const cashReceivedCents = input.paymentMethod === SalePaymentMethod.CASH
        ? tenderedCents ?? totalCents
        : null
      if (cashReceivedCents !== null && cashReceivedCents < totalCents) {
        throw new BadRequestException('Cash received cannot be less than the sale total')
      }
      const changeDueCents = cashReceivedCents === null
        ? null
        : cashReceivedCents - totalCents

      await tx.$executeRaw`
        INSERT INTO "Sale"
          (id, "tenantId", "branchId", "actorUserId", "invoiceNumber",
           "idempotencyKey", "requestHash", status, "paymentMethod",
           subtotal, discount, surcharge, "customerName", "adjustmentReason",
           "customerId", "customerPhone", "deliveryAddress", "orderType",
           "tableNumber", "orderNote", "deliveryFee", "cashShiftId",
           "cashReceived", "changeDue", total, "createdAt")
        VALUES
          (${saleId}, ${tenantId}, ${branchId}, ${actorUserId},
           ${invoiceNumber}, ${idempotencyKey}, ${requestHash}, 'COMPLETED',
           ${input.paymentMethod}::"SalePaymentMethod", ${subtotal}::numeric,
           ${discount}::numeric, ${surcharge}::numeric, ${customerName},
           ${adjustmentReason}, ${customerId}, ${customerPhone}, ${deliveryAddress},
           ${orderType}::"SaleOrderType", ${tableNumber}, ${orderNote},
           ${deliveryFee}::numeric, ${cashShift?.id ?? null},
           ${cashReceivedCents === null ? null : this.formatMoney(cashReceivedCents)}::numeric,
           ${changeDueCents === null ? null : this.formatMoney(changeDueCents)}::numeric,
           ${total}::numeric, CURRENT_TIMESTAMP)
      `

      for (const line of pricedLines) {
        await tx.$executeRaw`
          INSERT INTO "SaleItem"
            (id, "tenantId", "saleId", "productId", "productName",
             "productSku", quantity, "unitPrice", "lineTotal")
          VALUES
            (${randomUUID()}, ${tenantId}, ${saleId}, ${line.product.id},
             ${line.product.name}, ${line.product.sku}, ${line.quantity},
             ${this.formatMoney(line.unitPriceCents)}::numeric,
             ${this.formatMoney(line.lineTotalCents)}::numeric)
        `
        if (line.product.type === 'FINISHED_GOOD') {
          await tx.$executeRaw`
            INSERT INTO "InventoryMovement"
              (id, "tenantId", "branchId", "productId", "actorUserId",
               "quantityDelta", "movementType", reason, "saleId", "createdAt")
            VALUES
              (${randomUUID()}, ${tenantId}, ${branchId}, ${line.product.id},
               ${actorUserId}, ${-line.quantity}, 'SALE',
               ${'Sale ' + invoiceNumber}, ${saleId}, CURRENT_TIMESTAMP)
          `
        }
      }

      for (const [ingredientId, needed] of ingredientDemand) {
        await tx.$executeRaw`
          INSERT INTO "InventoryMovement"
            (id, "tenantId", "branchId", "productId", "actorUserId",
             "quantityDelta", "movementType", reason, "saleId", "createdAt")
          VALUES
            (${randomUUID()}, ${tenantId}, ${branchId}, ${ingredientId},
             ${actorUserId}, ${formatQuantityMicros(-needed)}::numeric, 'SALE',
             ${'Recipe components for sale ' + invoiceNumber}, ${saleId},
             CURRENT_TIMESTAMP)
        `
      }

      return this.getSaleInTransaction(
        tx, tenantId, branchId, saleId,
      )
    })
  }

  async listSales(
    actorUserId: string,
    tenantId: string,
    branchId: string,
  ): Promise<SaleSummary[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, SALES_READ_PERMISSION,
      )
      return tx.$queryRaw<SaleSummary[]>`
        SELECT s.id, s."invoiceNumber", s."tenantId", s."branchId",
               s."actorUserId", s.status::text AS status,
               s."paymentMethod"::text AS "paymentMethod",
               s.subtotal::text AS subtotal, s.discount::text AS discount,
               s.surcharge::text AS surcharge, s."customerName",
               s."customerPhone", s."deliveryAddress", s."tableNumber",
               s."orderNote", s."orderType"::text AS "orderType",
               s."deliveryFee"::text AS "deliveryFee",
               s."adjustmentReason", s.total::text AS total, s."createdAt",
               s."cashReceived"::text AS "cashReceived",
               s."changeDue"::text AS "changeDue",
               sr.id AS "returnId", sr."refundAmount"::text AS "refundAmount",
               sr."refundStatus"::text AS "refundStatus",
               (SELECT COUNT(*)::int FROM "SaleItem" si
                WHERE si."saleId" = s.id AND si."tenantId" = s."tenantId")
                 AS "itemCount"
        FROM "Sale" s
        LEFT JOIN "SaleReturn" sr
          ON sr."saleId" = s.id AND sr."tenantId" = s."tenantId"
        WHERE s."tenantId" = ${tenantId}
          AND s."branchId" = ${branchId}
        ORDER BY s."createdAt" DESC, s.id DESC
        LIMIT 100
      `
    })
  }

  async getSale(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    saleId: string,
  ): Promise<SaleDetail> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, SALES_READ_PERMISSION,
      )
      return this.getSaleInTransaction(
        tx, tenantId, branchId, saleId,
      )
    })
  }

  async returnFullSale(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    saleId: string,
    idempotencyKey: string,
    input: CreateSaleReturnDto,
  ): Promise<{ id: string; refundAmount: string; refundStatus: string }> {
    const reason = input?.reason?.trim()
    if (
      !/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey) ||
      !reason ||
      reason.length < 5 ||
      reason.length > 500 ||
      !Array.isArray(input.restockProductIds ?? []) ||
      (input.restockProductIds?.length ?? 0) > 100
    ) {
      throw new BadRequestException('Invalid sale return request')
    }
    const requestedRestock = [...new Set(input.restockProductIds ?? [])].sort(compareProductId)
    if (requestedRestock.length !== (input.restockProductIds?.length ?? 0)) {
      throw new BadRequestException('Restock products must be unique')
    }
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ saleId, reason, restockProductIds: requestedRestock }))
      .digest('hex')

    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, SALES_RETURN_PERMISSION,
      )
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(
          hashtext(${tenantId}),
          hashtext(${'sale-return:' + actorUserId + ':' + idempotencyKey})
        )::text
      `
      const prior = await tx.$queryRaw<Array<{
        id: string
        requestHash: string
        refundAmount: string
        refundStatus: string
      }>>`
        SELECT id, "requestHash", "refundAmount"::text AS "refundAmount",
               "refundStatus"::text AS "refundStatus"
        FROM "SaleReturn"
        WHERE "tenantId" = ${tenantId} AND "branchId" = ${branchId}
          AND "actorUserId" = ${actorUserId} AND "idempotencyKey" = ${idempotencyKey}
      `
      if (prior[0]) {
        if (prior[0].requestHash.trim() !== requestHash) {
          throw new ConflictException('Idempotency key was used for a different return')
        }
        return {
          id: prior[0].id,
          refundAmount: prior[0].refundAmount,
          refundStatus: prior[0].refundStatus,
        }
      }

      const sales = await tx.$queryRaw<Array<{ id: string; status: string; total: string }>>`
        SELECT id, status::text AS status, total::text AS total
        FROM "Sale"
        WHERE id = ${saleId} AND "tenantId" = ${tenantId} AND "branchId" = ${branchId}
        FOR UPDATE
      `
      const sale = sales[0]
      if (!sale || sale.status !== 'COMPLETED') {
        throw new NotFoundException('Completed sale not found')
      }
      const existingReturn = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "SaleReturn"
        WHERE "saleId" = ${saleId} AND "tenantId" = ${tenantId}
      `
      if (existingReturn[0]) throw new ConflictException('Sale has already been returned')

      const items = await tx.$queryRaw<Array<{
        saleItemId: string
        productId: string
        quantity: number
        productType: string
      }>>`
        SELECT si.id AS "saleItemId", si."productId", si.quantity,
               p.type::text AS "productType"
        FROM "SaleItem" si
        JOIN "Product" p ON p.id = si."productId" AND p."tenantId" = si."tenantId"
        WHERE si."saleId" = ${saleId} AND si."tenantId" = ${tenantId}
        ORDER BY si."productId"
        FOR SHARE OF si, p
      `
      if (!items.length) throw new ConflictException('Sale has no items')
      const eligibleProducts = new Set(
        items.filter((item) => item.productType === 'FINISHED_GOOD')
          .map((item) => item.productId),
      )
      if (requestedRestock.some((productId) => !eligibleProducts.has(productId))) {
        throw new BadRequestException('Only finished goods can be restocked after a return')
      }

      const returnId = randomUUID()
      await tx.$executeRaw`
        INSERT INTO "SaleReturn"
          (id, "tenantId", "branchId", "saleId", "actorUserId",
           "idempotencyKey", "requestHash", reason, "refundAmount",
           "refundStatus", "createdAt")
        VALUES
          (${returnId}, ${tenantId}, ${branchId}, ${saleId}, ${actorUserId},
           ${idempotencyKey}, ${requestHash}, ${reason},
           ${sale.total}::numeric, 'PENDING', CURRENT_TIMESTAMP)
      `

      const restockByProduct = new Map<string, bigint>()
      for (const item of items) {
        const restock = item.productType === 'FINISHED_GOOD' &&
          requestedRestock.includes(item.productId)
          ? BigInt(item.quantity)
          : 0n
        await tx.$executeRaw`
          INSERT INTO "SaleReturnItem"
            (id, "tenantId", "saleReturnId", "saleItemId", "productId",
             quantity, "restockQuantity")
          VALUES
            (${randomUUID()}, ${tenantId}, ${returnId}, ${item.saleItemId},
             ${item.productId}, ${item.quantity}, ${restock.toString()}::numeric)
        `
        if (restock > 0n) {
          restockByProduct.set(item.productId, (restockByProduct.get(item.productId) ?? 0n) + restock)
        }
      }
      for (const [productId, quantity] of [...restockByProduct].sort(([a], [b]) => compareProductId(a, b))) {
        await tx.$executeRaw`
          INSERT INTO "InventoryMovement"
            (id, "tenantId", "branchId", "productId", "actorUserId",
             "quantityDelta", "movementType", reason, "saleReturnId", "createdAt")
          VALUES
            (${randomUUID()}, ${tenantId}, ${branchId}, ${productId}, ${actorUserId},
             ${quantity.toString()}::numeric, 'RETURN',
             ${'Restock from return ' + returnId}, ${returnId}, CURRENT_TIMESTAMP)
        `
      }
      return {
        id: returnId,
        refundAmount: sale.total,
        refundStatus: 'PENDING',
      }
    })
  }

  private async getSaleInTransaction(
    tx: Prisma.TransactionClient,
    tenantId: string,
    branchId: string,
    saleId: string,
  ): Promise<SaleDetail> {
    const rows = await tx.$queryRaw<SaleDetail[]>`
      SELECT id, "invoiceNumber", "tenantId", "branchId", "actorUserId",
             status::text AS status, "paymentMethod"::text AS "paymentMethod",
             subtotal::text AS subtotal, discount::text AS discount,
             surcharge::text AS surcharge, "customerName", "adjustmentReason",
             "customerPhone", "deliveryAddress", "tableNumber", "orderNote",
             "orderType"::text AS "orderType", "deliveryFee"::text AS "deliveryFee",
             "cashReceived"::text AS "cashReceived",
             "changeDue"::text AS "changeDue",
             total::text AS total, "createdAt"
      FROM "Sale"
      WHERE id = ${saleId}
        AND "tenantId" = ${tenantId}
        AND "branchId" = ${branchId}
    `
    if (!rows[0]) {
      throw new NotFoundException('Sale not found')
    }
    const items = await tx.$queryRaw<SaleItemResult[]>`
      SELECT si.id, si."productId", si."productName", si."productSku", si.quantity,
             p.type::text AS "productType",
             si."unitPrice"::text AS "unitPrice",
             si."lineTotal"::text AS "lineTotal"
      FROM "SaleItem" si
      JOIN "Product" p ON p.id = si."productId" AND p."tenantId" = si."tenantId"
      WHERE si."saleId" = ${saleId} AND si."tenantId" = ${tenantId}
      ORDER BY si.id
    `
    return { ...rows[0], items }
  }

  private validateLines(input: CreateSaleDto): CreateSaleDto['lines'] {
    if (
      !Array.isArray(input.lines) ||
      input.lines.length === 0 ||
      input.lines.length > 100
    ) {
      throw new BadRequestException('At least one sale line is required')
    }
    const seen = new Set<string>()
    for (const line of input.lines) {
      if (
        !line ||
        typeof line.productId !== 'string' ||
        line.productId.length === 0 ||
        line.productId.length > 128 ||
        !Number.isSafeInteger(line.quantity) ||
        line.quantity < 1 ||
        line.quantity > 1_000_000 ||
        seen.has(line.productId)
      ) {
        throw new BadRequestException('Invalid sale line')
      }
      seen.add(line.productId)
    }
    return input.lines
  }

  private parseMoney(value: string): bigint {
    if (typeof value !== 'string' || !/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(value)) {
      throw new BadRequestException('Invalid monetary amount')
    }
    const [whole, fraction = ''] = value.split('.')
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  }

  private formatMoney(cents: bigint): string {
    return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`
  }

  private normalizeOptionalText(value: string | null | undefined): string | null {
    const normalized = value?.trim()
    return normalized ? normalized : null
  }

  private async assertBranchPermission(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    tenantId: string,
    branchId: string,
    permissionKey: string,
  ): Promise<void> {
    if (!actorUserId || !tenantId || !branchId) {
      throw new ForbiddenException('Tenant and branch access are required')
    }
    const rows = await tx.$queryRaw<Array<{ allowed: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM "TenantMembership" tm
        JOIN "User" u
          ON u.id = tm."userId"
         AND u.status = 'ACTIVE'
        JOIN "Branch" b
          ON b."tenantId" = tm."tenantId"
         AND b.id = ${branchId}
        JOIN "MembershipRole" mr
          ON mr."membershipId" = tm.id
         AND mr."tenantId" = tm."tenantId"
        JOIN "Role" r
          ON r.id = mr."roleId"
         AND r."tenantId" = mr."tenantId"
        JOIN "TenantRolePermission" trp ON trp."roleId" = r.id
        JOIN "TenantPermission" tp ON tp.id = trp."permissionId"
        WHERE tm."userId" = ${actorUserId}
          AND tm."tenantId" = ${tenantId}
          AND tm.status = 'ACTIVE'
          AND tp.key = ${permissionKey}
          AND (
            tm."branchAccessMode" = 'ALL_BRANCHES'
            OR EXISTS (
              SELECT 1
              FROM "BranchMembership" bm
              WHERE bm."membershipId" = tm.id
                AND bm."tenantId" = tm."tenantId"
                AND bm."branchId" = b.id
            )
          )
      ) AS allowed
    `
    if (!rows[0]?.allowed) {
      throw new ForbiddenException('Branch permission required')
    }
  }
}
