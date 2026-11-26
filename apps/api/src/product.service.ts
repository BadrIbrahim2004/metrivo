import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import { PrismaService } from './prisma.service'
import { PRODUCT_CATEGORY_TYPES } from './product.dto'
import {
  INVENTORY_ADJUST_PERMISSION,
  INVENTORY_COUNT_APPROVE_PERMISSION,
  INVENTORY_COUNT_MANAGE_PERMISSION,
  INVENTORY_READ_PERMISSION,
  PRODUCT_MANAGE_PERMISSION,
  PRODUCT_READ_PERMISSION,
} from './product-permissions'
import type {
  CreateInventoryMovementDto,
  CreateInventoryCountDto,
  CreateProductDto,
  CreateProductCategoryDto,
  ProductCategoryType,
  ProductUnitConversionDto,
  UpdateProductCategoryDto,
  UpdateProductDto,
} from './product.dto'
import {
  formatQuantityMicros,
  isBaseUnit,
  parseQuantityMicros,
} from './inventory-units'

const MAX_STOCK_MICROS = 2_000_000_000n * 1_000_000n

export interface ProductRow {
  id: string
  sku: string
  barcode: string | null
  name: string
  categoryId: string | null
  category: string | null
  description: string | null
  price: string
  type: 'RAW_MATERIAL' | 'FINISHED_GOOD' | 'RECIPE_PRODUCT'
  baseUnit: string
  unitCost: string
  reorderLevel: string
  unitConversions?: ProductUnitConversionDto[]
  isActive: boolean
  stock?: string
}

export interface ProductCategoryRow {
  id: string
  name: string
  categoryType: ProductCategoryType
  branchIds: string[]
}

function categoryTypeForProductType(
  type: ProductRow['type'],
): ProductCategoryType {
  return type === 'RAW_MATERIAL' ? 'RAW_MATERIAL' : 'SALES'
}

function normalizeProductCategoryName(value: string): string {
  const name = value.trim()
  if (!name || name.length > 120) {
    throw new BadRequestException('Enter a valid product category name')
  }
  return name
}

export interface ProductListRow extends ProductRow {
  createdAt: Date
  branchIds: string[]
}

export interface MovementRow {
  id: string
  quantityDelta: string
  movementType: string
  quantityBefore: string
  quantityAfter: string
  reason: string
  createdAt: Date
  actorUserId: string
}

export interface InventoryCountRow {
  id: string
  status: 'DRAFT' | 'APPROVED' | 'CANCELLED'
  note: string | null
  createdAt: Date
  approvedAt: Date | null
  items: Array<{
    productId: string
    productName: string
    expectedQuantity: string
    countedQuantity: string
    difference: string
  }>
}

@Injectable()
export class ProductService {
  constructor(private readonly prisma: PrismaService) {}

  async listProductCategories(
    actorUserId: string,
    tenantId: string,
    branchId: string,
  ): Promise<ProductCategoryRow[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, PRODUCT_READ_PERMISSION,
      )
      return tx.$queryRaw<ProductCategoryRow[]>`
        SELECT category.id, category.name,
               category."categoryType"::text AS "categoryType",
               ARRAY(
                 SELECT assignment."branchId"
                 FROM "ProductCategoryBranch" assignment
                 WHERE assignment."tenantId" = category."tenantId"
                   AND assignment."categoryId" = category.id
                 ORDER BY assignment."branchId"
               ) AS "branchIds"
        FROM "ProductCategory" category
        WHERE category."tenantId" = ${tenantId}
          AND EXISTS (
            SELECT 1
            FROM "ProductCategoryBranch" assignment
            WHERE assignment."tenantId" = category."tenantId"
              AND assignment."categoryId" = category.id
              AND assignment."branchId" = ${branchId}
          )
        ORDER BY category.name, category.id
      `
    })
  }

  async createProductCategory(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    input: CreateProductCategoryDto,
  ): Promise<ProductCategoryRow> {
    const name = normalizeProductCategoryName(input.name)
    const categoryType = input.categoryType ?? 'SALES'
    if (!PRODUCT_CATEGORY_TYPES.includes(categoryType)) {
      throw new BadRequestException('Select a valid product category type')
    }
    this.validateProductCategoryBranchIds(input.branchIds)
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, PRODUCT_MANAGE_PERMISSION,
      )
      for (const assignedBranchId of input.branchIds) {
        await this.assertBranchPermission(
          tx, actorUserId, tenantId, assignedBranchId, PRODUCT_MANAGE_PERMISSION,
        )
      }
      await tx.$queryRaw<Array<{ locked: number }>>`
        WITH category_lock AS MATERIALIZED (
          SELECT pg_advisory_xact_lock(
            hashtext(${`${tenantId}:${categoryType}`}), hashtext(LOWER(${name}))
          )
        )
        SELECT 1::integer AS locked FROM category_lock
      `
      const duplicate = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "ProductCategory"
        WHERE "tenantId" = ${tenantId}
          AND "categoryType" = ${categoryType}::"ProductCategoryType"
          AND LOWER(name) = LOWER(${name})
      `
      if (duplicate[0]) {
        throw new ConflictException('Product category already exists')
      }
      const rows = await tx.$queryRaw<ProductCategoryRow[]>`
        INSERT INTO "ProductCategory"
          (id, "tenantId", name, "categoryType", "createdAt", "updatedAt")
        VALUES (
          ${randomUUID()}, ${tenantId}, ${name},
          ${categoryType}::"ProductCategoryType", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        ON CONFLICT ("tenantId", "categoryType", name) DO NOTHING
        RETURNING id, name, "categoryType"::text AS "categoryType",
                  ARRAY[]::text[] AS "branchIds"
      `
      if (!rows[0]) {
        throw new ConflictException('Product category already exists')
      }
      for (const assignedBranchId of input.branchIds) {
        await tx.$executeRaw`
          INSERT INTO "ProductCategoryBranch" ("tenantId", "categoryId", "branchId")
          VALUES (${tenantId}, ${rows[0].id}, ${assignedBranchId})
        `
      }
      rows[0].branchIds = input.branchIds
      return rows[0]
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })
  }

  async updateProductCategory(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    categoryId: string,
    input: UpdateProductCategoryDto,
  ): Promise<ProductCategoryRow> {
    const name = normalizeProductCategoryName(input.name)
    if (input.branchIds !== undefined) {
      this.validateProductCategoryBranchIds(input.branchIds)
    }
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, PRODUCT_MANAGE_PERMISSION,
      )
      const existing = await tx.$queryRaw<Array<{
        id: string
        categoryType: ProductCategoryType
      }>>`
        SELECT id, "categoryType"::text AS "categoryType"
        FROM "ProductCategory"
        WHERE id = ${categoryId} AND "tenantId" = ${tenantId}
        FOR UPDATE
      `
      if (!existing[0]) {
        throw new NotFoundException('Product category not found')
      }
      const currentBranches = await tx.$queryRaw<Array<{ branchId: string }>>`
        SELECT "branchId"
        FROM "ProductCategoryBranch"
        WHERE "tenantId" = ${tenantId} AND "categoryId" = ${categoryId}
        FOR UPDATE
      `
      let branchIds = currentBranches.map(({ branchId: assignedBranchId }) => assignedBranchId)
      if (input.branchIds !== undefined) {
        const manageable = new Set(await this.listManageableBranchIds(
          tx, actorUserId, tenantId, PRODUCT_MANAGE_PERMISSION,
        ))
        const existingBranchIds = new Set(branchIds)
        if (input.branchIds.some((assignedBranchId) =>
          !manageable.has(assignedBranchId) && !existingBranchIds.has(assignedBranchId),
        )) {
          throw new ForbiddenException('Product category branch permission required')
        }
        branchIds = [...new Set([
          ...input.branchIds,
          ...branchIds.filter((assignedBranchId) => !manageable.has(assignedBranchId)),
        ])]
        const productBranches = await tx.$queryRaw<Array<{ branchId: string }>>`
          SELECT DISTINCT assignment."branchId"
          FROM "Product" product
          JOIN "ProductBranch" assignment
            ON assignment."tenantId" = product."tenantId"
           AND assignment."productId" = product.id
          WHERE product."tenantId" = ${tenantId}
            AND product."categoryId" = ${categoryId}
        `
        if (productBranches.some(({ branchId: assignedBranchId }) =>
          !branchIds.includes(assignedBranchId),
        )) {
          throw new ConflictException(
            'Product category is assigned to products in branches that would be removed',
          )
        }
        for (const assignedBranchId of branchIds) {
          await tx.$executeRaw`
            INSERT INTO "ProductCategoryBranch" ("tenantId", "categoryId", "branchId")
            VALUES (${tenantId}, ${categoryId}, ${assignedBranchId})
            ON CONFLICT ("tenantId", "categoryId", "branchId") DO NOTHING
          `
        }
        for (const { branchId: assignedBranchId } of currentBranches) {
          if (manageable.has(assignedBranchId) && !branchIds.includes(assignedBranchId)) {
            await tx.$executeRaw`
              DELETE FROM "ProductCategoryBranch"
              WHERE "tenantId" = ${tenantId}
                AND "categoryId" = ${categoryId}
                AND "branchId" = ${assignedBranchId}
            `
          }
        }
      }
      await tx.$queryRaw<Array<{ locked: number }>>`
        WITH category_lock AS MATERIALIZED (
          SELECT pg_advisory_xact_lock(
            hashtext(${`${tenantId}:${existing[0].categoryType}`}), hashtext(LOWER(${name}))
          )
        )
        SELECT 1::integer AS locked FROM category_lock
      `
      const duplicate = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "ProductCategory"
        WHERE "tenantId" = ${tenantId}
          AND "categoryType" = ${existing[0].categoryType}::"ProductCategoryType"
          AND LOWER(name) = LOWER(${name})
          AND id <> ${categoryId}
      `
      if (duplicate[0]) {
        throw new ConflictException('Product category already exists')
      }
      const rows = await tx.$queryRaw<ProductCategoryRow[]>`
        UPDATE "ProductCategory"
        SET name = ${name}, "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${categoryId} AND "tenantId" = ${tenantId}
        RETURNING id, name, "categoryType"::text AS "categoryType"
      `
      if (!rows[0]) {
        throw new NotFoundException('Product category not found')
      }
      rows[0].branchIds = branchIds
      return rows[0]
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

  async deleteProductCategory(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    categoryId: string,
  ): Promise<{ id: string }> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, PRODUCT_MANAGE_PERMISSION,
      )
      const existing = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "ProductCategory"
        WHERE id = ${categoryId} AND "tenantId" = ${tenantId}
        FOR UPDATE
      `
      if (!existing[0]) {
        throw new NotFoundException('Product category not found')
      }
      const assigned = await tx.$queryRaw<Array<{ inUse: boolean }>>`
        SELECT EXISTS (
          SELECT 1
          FROM "Product"
          WHERE "tenantId" = ${tenantId} AND "categoryId" = ${categoryId}
        ) AS "inUse"
      `
      if (assigned[0]?.inUse) {
        throw new ConflictException('Product category is in use')
      }
      await tx.$executeRaw`
        DELETE FROM "ProductCategory"
        WHERE id = ${categoryId} AND "tenantId" = ${tenantId}
      `
      return { id: categoryId }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

  async listProducts(
    actorUserId: string,
    tenantId: string,
    branchId: string,
  ): Promise<ProductListRow[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, PRODUCT_READ_PERMISSION,
      )
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, INVENTORY_READ_PERMISSION,
      )

      const products = await tx.$queryRaw<ProductListRow[]>`
        SELECT p.id, p.sku, p.barcode, p.name, p."categoryId",
               category.name AS category, p.description,
               p.price::text AS price, p.type::text AS type, p."baseUnit",
               p."unitCost"::text AS "unitCost",
               p."reorderLevel"::text AS "reorderLevel", p."isActive",
               p."createdAt" AS "createdAt",
               ARRAY(
                 SELECT assigned."branchId"
                 FROM "ProductBranch" assigned
                 JOIN "Branch" b
                   ON b.id = assigned."branchId"
                  AND b."tenantId" = assigned."tenantId"
                 WHERE assigned."tenantId" = p."tenantId"
                   AND assigned."productId" = p.id
                   AND EXISTS (
                     SELECT 1
                     FROM "TenantMembership" tm
                     JOIN "MembershipRole" mr
                       ON mr."membershipId" = tm.id
                      AND mr."tenantId" = tm."tenantId"
                     JOIN "Role" r
                       ON r.id = mr."roleId"
                      AND r."tenantId" = mr."tenantId"
                     JOIN "TenantRolePermission" trp ON trp."roleId" = r.id
                     JOIN "TenantPermission" tp ON tp.id = trp."permissionId"
                     WHERE tm."userId" = ${actorUserId}
                       AND tm."tenantId" = p."tenantId"
                       AND tm.status = 'ACTIVE'
                       AND tp.key = ${PRODUCT_MANAGE_PERMISSION}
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
                   )
                 ORDER BY assigned."branchId"
               ) AS "branchIds",
               COALESCE(SUM(m."quantityDelta"), 0)::text AS stock
        FROM "Product" p
        LEFT JOIN "ProductCategory" category
          ON category.id = p."categoryId"
         AND category."tenantId" = p."tenantId"
        LEFT JOIN "InventoryMovement" m
          ON m."productId" = p.id
         AND m."tenantId" = p."tenantId"
         AND m."branchId" = ${branchId}
        WHERE p."tenantId" = ${tenantId}
          AND EXISTS (
            SELECT 1 FROM "ProductBranch" pb
            WHERE pb."tenantId" = p."tenantId"
              AND pb."productId" = p.id
              AND pb."branchId" = ${branchId}
          )
        GROUP BY p.id, category.name
        ORDER BY p.name, p.id
        LIMIT 500
      `
      const conversions = await tx.$queryRaw<Array<{
        productId: string
        unitCode: string
        factorToBase: string
      }>>`
        SELECT "productId", "unitCode", "factorToBase"::text AS "factorToBase"
        FROM "ProductUnitConversion"
        WHERE "tenantId" = ${tenantId}
        ORDER BY "productId", "unitCode"
      `
      const conversionsByProduct = new Map<string, ProductRow['unitConversions']>()
      for (const conversion of conversions) {
        const productConversions = conversionsByProduct.get(conversion.productId) ?? []
        productConversions.push({
          unitCode: conversion.unitCode,
          factorToBase: conversion.factorToBase,
        })
        conversionsByProduct.set(conversion.productId, productConversions)
      }
      for (const product of products) {
        product.unitConversions = conversionsByProduct.get(product.id) ?? []
      }
      return products
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

  async getNextProductSku(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    type: ProductRow['type'],
  ): Promise<{ sku: string }> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, PRODUCT_MANAGE_PERMISSION,
      )
      return { sku: await this.generateProductSku(tx, tenantId, type) }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })
  }

  async createProduct(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    input: CreateProductDto,
  ): Promise<ProductRow> {
    this.validateProductInput(input)
    if (
      input.branchIds !== undefined &&
      (
        !Array.isArray(input.branchIds) ||
        input.branchIds.length === 0 ||
        input.branchIds.length > 100 ||
        new Set(input.branchIds).size !== input.branchIds.length ||
        input.branchIds.some((id) =>
          typeof id !== 'string' || !id.trim() || id.length > 128,
        )
      )
    ) {
      throw new BadRequestException('Select one or more valid product branches')
    }
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, PRODUCT_MANAGE_PERMISSION,
      )
      const branchIds = [...new Set(input.branchIds ?? [branchId])]
      for (const assignedBranchId of branchIds) {
        await this.assertBranchPermission(
          tx, actorUserId, tenantId, assignedBranchId, PRODUCT_MANAGE_PERMISSION,
        )
      }
      const baseUnit = input.baseUnit ?? 'piece'
      const productType = input.type ?? 'FINISHED_GOOD'
      const category = await this.assertProductCategory(
        tx, tenantId, input.categoryId, branchIds,
        categoryTypeForProductType(productType),
      )
      const sku = input.sku?.trim() || await this.generateProductSku(
        tx,
        tenantId,
        productType,
      )
      const barcode = this.cleanOptional(input.barcode) ?? sku
      const rows = await tx.$queryRaw<ProductRow[]>`
        INSERT INTO "Product"
          (id, "tenantId", sku, barcode, name, "categoryId", description, price,
           type, "baseUnit", "unitCost", "reorderLevel",
           "isActive", "createdByUserId", "createdAt", "updatedAt")
        VALUES
          (${randomUUID()}, ${tenantId}, ${sku},
           ${barcode}, ${input.name.trim()},
           ${category.id}, ${input.description?.trim() || null},
           ${input.price}::numeric, ${productType}::"ProductType",
           ${baseUnit}, ${input.unitCost ?? '0'}::numeric,
           ${input.reorderLevel ?? '0'}::numeric, TRUE, ${actorUserId}, CURRENT_TIMESTAMP,
           CURRENT_TIMESTAMP)
        RETURNING id, sku, barcode, name, "categoryId", description,
                  price::text AS price, type::text AS type, "baseUnit",
                  "unitCost"::text AS "unitCost",
                  "reorderLevel"::text AS "reorderLevel", "isActive"
      `
      rows[0].category = category.name
      for (const assignedBranchId of branchIds) {
        await tx.$executeRaw`
          INSERT INTO "ProductBranch" ("tenantId", "productId", "branchId")
          VALUES (${tenantId}, ${rows[0].id}, ${assignedBranchId})
        `
      }
      await this.replaceUnitConversions(
        tx, tenantId, rows[0].id, input.unitConversions ?? [],
      )
      rows[0].unitConversions = input.unitConversions ?? []
      return rows[0]
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })
  }

  async updateProduct(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    productId: string,
    input: UpdateProductDto,
  ): Promise<ProductRow> {
    this.validateProductInput(input)
    if (input.branchIds !== undefined) {
      this.validateProductBranchIds(input.branchIds)
    }
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, PRODUCT_MANAGE_PERMISSION,
      )
      const existingRows = await tx.$queryRaw<ProductRow[]>`
        SELECT p.id, p.sku, p.barcode, p.name, p."categoryId",
               category.name AS category, p.description,
               price::text AS price, type::text AS type, "baseUnit",
               "unitCost"::text AS "unitCost",
               "reorderLevel"::text AS "reorderLevel", "isActive"
        FROM "Product" p
        LEFT JOIN "ProductCategory" category
          ON category.id = p."categoryId"
         AND category."tenantId" = p."tenantId"
        WHERE p.id = ${productId} AND p."tenantId" = ${tenantId}
          AND EXISTS (
            SELECT 1 FROM "ProductBranch" pb
            WHERE pb."tenantId" = p."tenantId"
              AND pb."productId" = p.id
              AND pb."branchId" = ${branchId}
          )
        FOR UPDATE OF p
      `
      const existing = existingRows[0]
      if (!existing) {
        throw new NotFoundException('Product not found')
      }
      if (Object.prototype.hasOwnProperty.call(input, 'categoryId') && !input.categoryId) {
        throw new BadRequestException('A product category is required')
      }
      const existingBranchRows = await tx.$queryRaw<Array<{ branchId: string }>>`
        SELECT "branchId"
        FROM "ProductBranch"
        WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
      `
      const existingBranchIds = existingBranchRows.map(({ branchId }) => branchId)
      let productBranchIds = input.branchIds ?? existingBranchIds
      if (input.branchIds !== undefined) {
        const manageable = new Set(await this.listManageableBranchIds(
          tx, actorUserId, tenantId, PRODUCT_MANAGE_PERMISSION,
        ))
        if (input.branchIds.some((assignedBranchId) => !manageable.has(assignedBranchId))) {
          throw new ForbiddenException('Product branch permission required')
        }
        productBranchIds = [...new Set([
          ...input.branchIds,
          ...existingBranchIds.filter((assignedBranchId) => !manageable.has(assignedBranchId)),
        ])]
      }
      const requestedCategoryId = input.categoryId ?? existing.categoryId
      const productType = input.type ?? existing.type
      const category = requestedCategoryId
        ? await this.assertProductCategory(
          tx, tenantId, requestedCategoryId, productBranchIds,
          categoryTypeForProductType(productType),
        )
        : { id: null, name: null }

      const baseUnit = input.baseUnit ?? existing.baseUnit
      if (baseUnit !== existing.baseUnit) {
        const history = await tx.$queryRaw<Array<{ exists: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM "InventoryMovement"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
            UNION ALL
            SELECT 1 FROM "PurchaseItem"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
            UNION ALL
            SELECT 1 FROM "RecipeItem"
            WHERE "tenantId" = ${tenantId} AND "ingredientId" = ${productId}
          ) AS exists
        `
        if (history[0]?.exists) {
          throw new ConflictException(
            'The base unit cannot change after inventory history or recipe use exists',
          )
        }
      }
      if (input.type !== undefined && input.type !== existing.type) {
        const typeUsage = await tx.$queryRaw<Array<{
          recipeExists: boolean
          ingredientExists: boolean
        }>>`
          SELECT EXISTS (
                   SELECT 1 FROM "Recipe"
                   WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
                 ) AS "recipeExists",
                 EXISTS (
                   SELECT 1 FROM "RecipeItem"
                   WHERE "tenantId" = ${tenantId} AND "ingredientId" = ${productId}
                 ) AS "ingredientExists"
        `
        if (
          (typeUsage[0]?.recipeExists && input.type !== 'RECIPE_PRODUCT') ||
          (typeUsage[0]?.ingredientExists && input.type !== 'RAW_MATERIAL')
        ) {
          throw new ConflictException('Product type conflicts with its existing recipes')
        }
      }

      if (input.branchIds !== undefined) {
        await this.updateProductBranches(
          tx, actorUserId, tenantId, productId, input.branchIds,
        )
      }

      const rows = await tx.$queryRaw<ProductRow[]>`
        UPDATE "Product"
        SET sku = ${input.sku === undefined ? existing.sku : input.sku.trim()},
            barcode = ${input.barcode === undefined ? existing.barcode : this.cleanOptional(input.barcode)},
            name = ${input.name === undefined ? existing.name : input.name.trim()},
            "categoryId" = ${category.id},
            description = ${input.description === undefined ? existing.description : input.description?.trim() || null},
            price = ${input.price === undefined ? existing.price : input.price}::numeric,
            type = ${productType}::"ProductType",
            "baseUnit" = ${baseUnit},
            "unitCost" = ${input.unitCost === undefined ? existing.unitCost : input.unitCost}::numeric,
            "reorderLevel" = ${input.reorderLevel === undefined ? existing.reorderLevel : input.reorderLevel}::numeric,
            "isActive" = ${input.isActive === undefined ? existing.isActive : input.isActive},
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${productId} AND "tenantId" = ${tenantId}
        RETURNING id, sku, barcode, name, "categoryId", description,
                  price::text AS price, type::text AS type, "baseUnit",
                  "unitCost"::text AS "unitCost",
                  "reorderLevel"::text AS "reorderLevel", "isActive"
      `
      if (!rows[0]) {
        throw new NotFoundException('Product not found')
      }
      rows[0].category = category.name
      if (input.unitConversions !== undefined) {
        await this.replaceUnitConversions(
          tx, tenantId, productId, input.unitConversions,
        )
        rows[0].unitConversions = input.unitConversions
      }
      return rows[0]
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

  async deleteProduct(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    productId: string,
  ): Promise<{ id: string }> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, PRODUCT_MANAGE_PERMISSION,
      )
      const products = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT p.id
        FROM "Product" p
        WHERE p.id = ${productId}
          AND p."tenantId" = ${tenantId}
          AND EXISTS (
            SELECT 1 FROM "ProductBranch" pb
            WHERE pb."tenantId" = p."tenantId"
              AND pb."productId" = p.id
              AND pb."branchId" = ${branchId}
          )
        FOR UPDATE
      `
      if (!products[0]) {
        throw new NotFoundException('Product not found')
      }

      const assignments = await tx.$queryRaw<Array<{ branchId: string }>>`
        SELECT "branchId"
        FROM "ProductBranch"
        WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
      `
      const manageableBranchIds = new Set(
        await this.listManageableBranchIds(
          tx, actorUserId, tenantId, PRODUCT_MANAGE_PERMISSION,
        ),
      )
      if (assignments.some(({ branchId: assignedBranchId }) =>
        !manageableBranchIds.has(assignedBranchId),
      )) {
        throw new ForbiddenException('Product is assigned to a branch you cannot manage')
      }

      const history = await tx.$queryRaw<Array<{ exists: boolean }>>`
        SELECT
          EXISTS (
            SELECT 1 FROM "InventoryMovement"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
            UNION ALL
            SELECT 1 FROM "PurchaseItem"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
            UNION ALL
            SELECT 1 FROM "Recipe"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
            UNION ALL
            SELECT 1 FROM "RecipeItem"
            WHERE "tenantId" = ${tenantId} AND "ingredientId" = ${productId}
            UNION ALL
            SELECT 1 FROM "SaleItem"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
            UNION ALL
            SELECT 1 FROM "InventoryCountItem"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
            UNION ALL
            SELECT 1 FROM "SaleReturnItem"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
            UNION ALL
            SELECT 1 FROM "WasteRecord"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
            UNION ALL
            SELECT 1 FROM "StockTransfer"
            WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
          ) AS exists
      `
      if (history[0]?.exists) {
        throw new ConflictException('product-has-history')
      }

      await tx.$executeRaw`
        DELETE FROM "ProductUnitConversion"
        WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
      `
      const deleted = await tx.$executeRaw`
        DELETE FROM "Product"
        WHERE id = ${productId} AND "tenantId" = ${tenantId}
      `
      if (!deleted) {
        throw new NotFoundException('Product not found')
      }
      return { id: productId }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

  async getStock(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    productId: string,
  ): Promise<{ productId: string; branchId: string; quantity: string }> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, INVENTORY_READ_PERMISSION,
      )
      const rows = await tx.$queryRaw<Array<{ quantity: string }>>`
        SELECT COALESCE(SUM(m."quantityDelta"), 0)::text AS quantity
        FROM "Product" p
        LEFT JOIN "InventoryMovement" m
          ON m."productId" = p.id
         AND m."tenantId" = p."tenantId"
         AND m."branchId" = ${branchId}
        WHERE p.id = ${productId} AND p."tenantId" = ${tenantId}
          AND EXISTS (
            SELECT 1 FROM "ProductBranch" pb
            WHERE pb."tenantId" = p."tenantId"
              AND pb."productId" = p.id
              AND pb."branchId" = ${branchId}
          )
        GROUP BY p.id
      `
      if (!rows[0]) {
        throw new NotFoundException('Product not found')
      }
      return { productId, branchId, quantity: rows[0].quantity }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

      async listInventoryCounts(
        actorUserId: string,
        tenantId: string,
        branchId: string,
      ): Promise<InventoryCountRow[]> {
        return this.prisma.$transaction(async (tx) => {
          await this.assertBranchPermission(
            tx, actorUserId, tenantId, branchId, INVENTORY_READ_PERMISSION,
          )
          const counts = await tx.$queryRaw<Array<Omit<InventoryCountRow, 'items'>>>`
            SELECT id, status::text AS status, note, "createdAt", "approvedAt"
            FROM "InventoryCount"
            WHERE "tenantId" = ${tenantId} AND "branchId" = ${branchId}
            ORDER BY "createdAt" DESC, id DESC
            LIMIT 100
          `
          return Promise.all(counts.map(async (count) => ({
            ...count,
            items: await tx.$queryRaw<InventoryCountRow['items']>`
              SELECT ci."productId", p.name AS "productName",
                     ci."expectedQuantity"::text AS "expectedQuantity",
                     ci."countedQuantity"::text AS "countedQuantity",
                     ci.difference::text AS difference
              FROM "InventoryCountItem" ci
              JOIN "Product" p ON p.id = ci."productId" AND p."tenantId" = ci."tenantId"
              WHERE ci."tenantId" = ${tenantId} AND ci."countId" = ${count.id}
              ORDER BY p.name, ci."productId"
            `,
          })))
        })
      }

      async createInventoryCount(
        actorUserId: string,
        tenantId: string,
        branchId: string,
        idempotencyKey: string,
        input: CreateInventoryCountDto,
      ): Promise<InventoryCountRow> {
        if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
          throw new BadRequestException('Invalid idempotency key')
        }
        if (!input || !Array.isArray(input.items) || input.items.length < 1) {
          throw new BadRequestException('An inventory count must include products')
        }
        const items = input.items.map((item) => {
          if (typeof item?.productId !== 'string' || !item.productId) {
            throw new BadRequestException('Inventory count products must be unique')
          }
          const counted = parseQuantityMicros(item?.countedQuantity)
          if (counted > MAX_STOCK_MICROS) {
            throw new BadRequestException('Counted quantity is out of range')
          }
          return { productId: item?.productId, counted, countedQuantity: formatQuantityMicros(counted) }
        }).sort((a, b) => a.productId.localeCompare(b.productId))
        if (new Set(items.map((item) => item.productId)).size !== items.length) {
          throw new BadRequestException('Inventory count products must be unique')
        }
        const note = input.note?.trim() || null
        if (note && note.length > 500) throw new BadRequestException('Invalid inventory count note')
        const requestHash = createHash('sha256')
          .update(JSON.stringify({ items: items.map(({ productId, countedQuantity }) => ({ productId, countedQuantity })), note }))
          .digest('hex')

        return this.prisma.$transaction(async (tx) => {
          await this.assertBranchPermission(
            tx, actorUserId, tenantId, branchId, INVENTORY_COUNT_MANAGE_PERMISSION,
          )
          await tx.$queryRaw`
            SELECT pg_advisory_xact_lock(
              hashtext(${tenantId}),
              hashtext(${'inventory-count:' + branchId + ':' + actorUserId + ':' + idempotencyKey})
            )::text
          `
          const prior = await tx.$queryRaw<Array<{ id: string; requestHash: string }>>`
            SELECT id, "requestHash" FROM "InventoryCount"
            WHERE "tenantId" = ${tenantId} AND "branchId" = ${branchId}
              AND "createdByUserId" = ${actorUserId} AND "idempotencyKey" = ${idempotencyKey}
          `
          if (prior[0]) {
            if (prior[0].requestHash.trim() !== requestHash) {
              throw new ConflictException('Idempotency key was used for a different inventory count')
            }
            return this.getInventoryCount(tx, tenantId, branchId, prior[0].id)
          }

          const countId = randomUUID()
          await tx.$executeRaw`
            INSERT INTO "InventoryCount"
              (id, "tenantId", "branchId", "createdByUserId", "idempotencyKey",
               "requestHash", status, note, "createdAt")
            VALUES
              (${countId}, ${tenantId}, ${branchId}, ${actorUserId}, ${idempotencyKey},
               ${requestHash}, 'DRAFT', ${note}, CURRENT_TIMESTAMP)
          `
          for (const item of items) {
            const products = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id FROM "Product"
              WHERE id = ${item.productId} AND "tenantId" = ${tenantId} AND "isActive" = TRUE
                AND EXISTS (
                  SELECT 1 FROM "ProductBranch" pb
                  WHERE pb."tenantId" = "Product"."tenantId"
                    AND pb."productId" = "Product".id
                    AND pb."branchId" = ${branchId}
                )
              FOR UPDATE
            `
            if (!products[0]) throw new NotFoundException('Active product not found')
            const stock = await tx.$queryRaw<Array<{ quantity: string }>>`
              SELECT COALESCE(SUM("quantityDelta"), 0)::text AS quantity
              FROM "InventoryMovement"
              WHERE "tenantId" = ${tenantId} AND "branchId" = ${branchId}
                AND "productId" = ${item.productId}
            `
            const expected = parseQuantityMicros(stock[0]?.quantity ?? '0')
            await tx.$executeRaw`
              INSERT INTO "InventoryCountItem"
                (id, "tenantId", "countId", "productId", "expectedQuantity",
                 "countedQuantity", difference)
              VALUES
                (${randomUUID()}, ${tenantId}, ${countId}, ${item.productId},
                 ${formatQuantityMicros(expected)}::numeric,
                 ${item.countedQuantity}::numeric,
                 ${formatQuantityMicros(item.counted - expected)}::numeric)
            `
          }
          return this.getInventoryCount(tx, tenantId, branchId, countId)
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
      }

      async approveInventoryCount(
        actorUserId: string,
        tenantId: string,
        branchId: string,
        countId: string,
      ): Promise<InventoryCountRow> {
        return this.prisma.$transaction(async (tx) => {
          await this.assertBranchPermission(
            tx, actorUserId, tenantId, branchId, INVENTORY_COUNT_APPROVE_PERMISSION,
          )
          const counts = await tx.$queryRaw<Array<{ id: string; status: string }>>`
            SELECT id, status::text AS status
            FROM "InventoryCount"
            WHERE id = ${countId} AND "tenantId" = ${tenantId} AND "branchId" = ${branchId}
            FOR UPDATE
          `
          if (!counts[0]) throw new NotFoundException('Inventory count not found')
          if (counts[0].status !== 'DRAFT') {
            throw new ConflictException('Only draft inventory counts can be approved')
          }
          const items = await tx.$queryRaw<Array<{
            productId: string
            expectedQuantity: string
            countedQuantity: string
          }>>`
            SELECT "productId", "expectedQuantity"::text AS "expectedQuantity",
                   "countedQuantity"::text AS "countedQuantity"
            FROM "InventoryCountItem"
            WHERE "tenantId" = ${tenantId} AND "countId" = ${countId}
            ORDER BY "productId"
            FOR UPDATE
          `
          if (!items.length) throw new ConflictException('Inventory count has no items')
          for (const item of items) {
            await tx.$queryRaw`
              SELECT pg_advisory_xact_lock(
                hashtext(${tenantId}), hashtext(${branchId + ':' + item.productId})
              )::text
            `
            const products = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id FROM "Product"
              WHERE id = ${item.productId} AND "tenantId" = ${tenantId}
                AND EXISTS (
                  SELECT 1 FROM "ProductBranch" pb
                  WHERE pb."tenantId" = "Product"."tenantId"
                    AND pb."productId" = "Product".id
                    AND pb."branchId" = ${branchId}
                )
              FOR UPDATE
            `
            if (!products[0]) throw new NotFoundException('Product not found')
            const stock = await tx.$queryRaw<Array<{ quantity: string }>>`
              SELECT COALESCE(SUM("quantityDelta"), 0)::text AS quantity
              FROM "InventoryMovement"
              WHERE "tenantId" = ${tenantId} AND "branchId" = ${branchId}
                AND "productId" = ${item.productId}
            `
            if (parseQuantityMicros(stock[0]?.quantity ?? '0') !== parseQuantityMicros(item.expectedQuantity)) {
              throw new ConflictException('Stock changed after the count was created; create a new count')
            }
            const difference = parseQuantityMicros(item.countedQuantity) - parseQuantityMicros(item.expectedQuantity)
            if (difference !== 0n) {
              await tx.$executeRaw`
                INSERT INTO "InventoryMovement"
                  (id, "tenantId", "branchId", "productId", "actorUserId",
                   "quantityDelta", "movementType", reason, "stockCountId", "createdAt")
                VALUES
                  (${randomUUID()}, ${tenantId}, ${branchId}, ${item.productId}, ${actorUserId},
                   ${formatQuantityMicros(difference)}::numeric, 'STOCK_COUNT',
                   ${'Approved inventory count ' + countId}, ${countId}, CURRENT_TIMESTAMP)
              `
            }
          }
          await tx.$executeRaw`
            UPDATE "InventoryCount"
            SET status = 'APPROVED', "approvedByUserId" = ${actorUserId},
                "approvedAt" = CURRENT_TIMESTAMP
            WHERE id = ${countId} AND "tenantId" = ${tenantId} AND "branchId" = ${branchId}
          `
          return this.getInventoryCount(tx, tenantId, branchId, countId)
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
      }

      private async getInventoryCount(
        tx: Prisma.TransactionClient,
        tenantId: string,
        branchId: string,
        countId: string,
      ): Promise<InventoryCountRow> {
        const rows = await tx.$queryRaw<Array<Omit<InventoryCountRow, 'items'>>>`
          SELECT id, status::text AS status, note, "createdAt", "approvedAt"
          FROM "InventoryCount"
          WHERE id = ${countId} AND "tenantId" = ${tenantId} AND "branchId" = ${branchId}
        `
        if (!rows[0]) throw new NotFoundException('Inventory count not found')
        const items = await tx.$queryRaw<InventoryCountRow['items']>`
          SELECT ci."productId", p.name AS "productName",
                 ci."expectedQuantity"::text AS "expectedQuantity",
                 ci."countedQuantity"::text AS "countedQuantity",
                 ci.difference::text AS difference
          FROM "InventoryCountItem" ci
          JOIN "Product" p ON p.id = ci."productId" AND p."tenantId" = ci."tenantId"
          WHERE ci."tenantId" = ${tenantId} AND ci."countId" = ${countId}
          ORDER BY p.name, ci."productId"
        `
        return { ...rows[0], items }
      }
  async listMovements(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    productId: string,
  ): Promise<MovementRow[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, INVENTORY_READ_PERMISSION,
      )
      const products = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Product"
        WHERE id = ${productId} AND "tenantId" = ${tenantId}
          AND EXISTS (
            SELECT 1 FROM "ProductBranch" pb
            WHERE pb."tenantId" = "Product"."tenantId"
              AND pb."productId" = "Product".id
              AND pb."branchId" = ${branchId}
          )
      `
      if (!products[0]) {
        throw new NotFoundException('Product not found')
      }
      return tx.$queryRaw<MovementRow[]>`
        SELECT id, "quantityDelta"::text AS "quantityDelta",
               "movementType"::text AS "movementType",
               "quantityBefore"::text AS "quantityBefore",
               "quantityAfter"::text AS "quantityAfter",
               reason, "createdAt", "actorUserId"
        FROM "InventoryMovement"
        WHERE "tenantId" = ${tenantId}
          AND "branchId" = ${branchId}
          AND "productId" = ${productId}
        ORDER BY "createdAt" DESC, id DESC
        LIMIT 100
      `
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

  async createMovement(
    actorUserId: string,
    tenantId: string,
    branchId: string,
    productId: string,
    input: CreateInventoryMovementDto,
  ): Promise<{ id: string; quantityDelta: string; quantity: string }> {
    const isNegative = input.quantityDelta.startsWith('-')
    const quantityDeltaMicros =
      parseQuantityMicros(isNegative ? input.quantityDelta.slice(1) : input.quantityDelta) *
      (isNegative ? -1n : 1n)
    const reason = input.reason.trim()
    if (quantityDeltaMicros > 0n) {
      throw new BadRequestException(
        'Incoming stock must be recorded through a purchase invoice',
      )
    }
    if (
      quantityDeltaMicros === 0n ||
      reason.length < 3 ||
      reason.length > 500
    ) {
      throw new BadRequestException('Invalid inventory movement')
    }

    return this.prisma.$transaction(async (tx) => {
      await this.assertBranchPermission(
        tx, actorUserId, tenantId, branchId, INVENTORY_ADJUST_PERMISSION,
      )
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(
          hashtext(${tenantId}),
          hashtext(${branchId + ':' + productId})
        )
      `
      const products = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Product"
        WHERE id = ${productId} AND "tenantId" = ${tenantId}
          AND EXISTS (
            SELECT 1 FROM "ProductBranch" pb
            WHERE pb."tenantId" = "Product"."tenantId"
              AND pb."productId" = "Product".id
              AND pb."branchId" = ${branchId}
          )
        FOR UPDATE
      `
      if (!products[0]) {
        throw new NotFoundException('Product not found')
      }
      const currentRows = await tx.$queryRaw<Array<{ quantity: string }>>`
        SELECT COALESCE(SUM("quantityDelta"), 0)::text AS quantity
        FROM "InventoryMovement"
        WHERE "tenantId" = ${tenantId}
          AND "branchId" = ${branchId}
          AND "productId" = ${productId}
      `
      const currentQuantity = parseQuantityMicros(currentRows[0]?.quantity ?? '0')
      const updatedQuantity = currentQuantity + quantityDeltaMicros
      if (updatedQuantity < 0n || updatedQuantity > MAX_STOCK_MICROS) {
        throw new BadRequestException('Inventory quantity would be out of range')
      }

      const movementId = randomUUID()
      await tx.$executeRaw`
        INSERT INTO "InventoryMovement"
          (id, "tenantId", "branchId", "productId", "actorUserId",
           "quantityDelta", "movementType", reason, "createdAt")
        VALUES
          (${movementId}, ${tenantId}, ${branchId}, ${productId},
           ${actorUserId}, ${formatQuantityMicros(quantityDeltaMicros)}::numeric,
           ${input.movementType ?? 'ADJUSTMENT'}::"InventoryMovementType",
           ${reason}, CURRENT_TIMESTAMP)
      `
      return {
        id: movementId,
        quantityDelta: formatQuantityMicros(quantityDeltaMicros),
        quantity: formatQuantityMicros(updatedQuantity),
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

  private validateProductInput(
    input: CreateProductDto | UpdateProductDto,
  ): void {
    if (
      input.sku !== undefined &&
      (typeof input.sku !== 'string' || !input.sku.trim())
    ) {
      throw new BadRequestException('Product SKU is required')
    }
    if (input.name !== undefined && !input.name.trim()) {
      throw new BadRequestException('Product name is required')
    }
    if (
      input.price !== undefined &&
      !/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(input.price)
    ) {
      throw new BadRequestException('Product price must have at most two decimals')
    }
    if (input.unitCost !== undefined && !/^(0|[1-9]\d{0,9})(\.\d{1,6})?$/.test(input.unitCost)) {
      throw new BadRequestException('Product unit cost must have at most six decimals')
    }
    if (input.baseUnit !== undefined && !isBaseUnit(input.baseUnit)) {
      throw new BadRequestException('Product base unit must be g, ml, or piece')
    }
    if (
      input.barcode !== undefined &&
      input.barcode !== null &&
      (!input.barcode.trim() || input.barcode.trim().length > 128)
    ) {
      throw new BadRequestException('Invalid product barcode')
    }
    if (input.reorderLevel !== undefined) {
      parseQuantityMicros(input.reorderLevel)
    }
    if (input.unitConversions !== undefined) {
      const seen = new Set<string>()
      for (const conversion of input.unitConversions) {
        if (
          !['box', 'carton'].includes(conversion.unitCode) ||
          seen.has(conversion.unitCode) ||
          parseQuantityMicros(conversion.factorToBase) <= 0n
        ) {
          throw new BadRequestException('Invalid product unit conversion')
        }
        seen.add(conversion.unitCode)
      }
    }
    if (Object.keys(input).length === 0) {
      throw new BadRequestException('At least one product field is required')
    }
  }

  private async generateProductSku(
    tx: Prisma.TransactionClient,
    tenantId: string,
    type: ProductRow['type'],
  ): Promise<string> {
    const prefix = type === 'RAW_MATERIAL' ? 'RAW' : 'PRD'
    // ReadCommitted refreshes the sequence lookup after a transaction waits for this lock.
    await tx.$queryRaw<Array<{ locked: number }>>`
      WITH sequence_lock AS MATERIALIZED (
        SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${prefix}))
      )
      SELECT 1::integer AS locked
      FROM sequence_lock
    `
    const rows = await tx.$queryRaw<Array<{ maxCode: string }>>`
      SELECT COALESCE(
        MAX(substring(sku FROM ${prefix.length + 2}::integer)::numeric),
        0
      )::text AS "maxCode"
      FROM "Product"
      WHERE "tenantId" = ${tenantId}
        AND sku ~ ${`^${prefix}-[0-9]+$`}
    `
    const maxCode = rows[0]?.maxCode
    if (!maxCode || !/^\d+$/.test(maxCode)) {
      throw new ConflictException('Unable to allocate a product code')
    }

    const nextCode = (BigInt(maxCode) + 1n).toString().padStart(4, '0')
    const sku = `${prefix}-${nextCode}`
    if (sku.length > 64) {
      throw new ConflictException('Product code sequence is exhausted')
    }
    return sku
  }

  private cleanOptional(value: string | null | undefined): string | null {
    return value?.trim() || null
  }

  private async assertProductCategory(
    tx: Prisma.TransactionClient,
    tenantId: string,
    categoryId: string,
    branchIds: string[],
    categoryType: ProductCategoryType,
  ): Promise<ProductCategoryRow> {
    const rows = await tx.$queryRaw<ProductCategoryRow[]>`
      SELECT category.id, category.name,
             category."categoryType"::text AS "categoryType",
             ARRAY(
               SELECT assignment."branchId"
               FROM "ProductCategoryBranch" assignment
               WHERE assignment."tenantId" = category."tenantId"
                 AND assignment."categoryId" = category.id
               ORDER BY assignment."branchId"
             ) AS "branchIds"
      FROM "ProductCategory" category
      WHERE category.id = ${categoryId} AND category."tenantId" = ${tenantId}
    `
    if (!rows[0]) {
      throw new BadRequestException('Select a valid product category')
    }
    if (rows[0].categoryType !== categoryType) {
      throw new BadRequestException('Product category type does not match product type')
    }
    if (branchIds.some((branchId) => !rows[0].branchIds.includes(branchId))) {
      throw new BadRequestException(
        'Product category is not assigned to all selected branches',
      )
    }
    return rows[0]
  }

  private async replaceUnitConversions(
    tx: Prisma.TransactionClient,
    tenantId: string,
    productId: string,
    conversions: ProductUnitConversionDto[],
  ): Promise<void> {
    if (conversions.length && !conversions.every((item) => ['box', 'carton'].includes(item.unitCode))) {
      throw new BadRequestException('Only box and carton conversions are configurable')
    }
    if (conversions.length) {
      const products = await tx.$queryRaw<Array<{ baseUnit: string }>>`
        SELECT "baseUnit" FROM "Product"
        WHERE id = ${productId} AND "tenantId" = ${tenantId}
      `
      if (products[0]?.baseUnit !== 'piece') {
        throw new BadRequestException('Packaging conversions require piece as the base unit')
      }
    }
    await tx.$executeRaw`
      DELETE FROM "ProductUnitConversion"
      WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
    `
    for (const conversion of conversions) {
      await tx.$executeRaw`
        INSERT INTO "ProductUnitConversion"
          (id, "tenantId", "productId", "unitCode", "factorToBase", "createdAt")
        VALUES
          (${randomUUID()}, ${tenantId}, ${productId}, ${conversion.unitCode},
           ${conversion.factorToBase}::numeric, CURRENT_TIMESTAMP)
      `
    }
  }

  private validateProductBranchIds(branchIds: string[]): void {
    if (
      !Array.isArray(branchIds) ||
      branchIds.length === 0 ||
      branchIds.length > 100 ||
      new Set(branchIds).size !== branchIds.length ||
      branchIds.some((id) =>
        typeof id !== 'string' || !id.trim() || id.length > 128,
      )
    ) {
      throw new BadRequestException('Select one or more valid product branches')
    }
  }

  private validateProductCategoryBranchIds(branchIds: string[]): void {
    if (
      !Array.isArray(branchIds) ||
      branchIds.length === 0 ||
      branchIds.length > 100 ||
      new Set(branchIds).size !== branchIds.length ||
      branchIds.some((id) =>
        typeof id !== 'string' || !id.trim() || id.length > 128,
      )
    ) {
      throw new BadRequestException('Select one or more valid product category branches')
    }
  }

  private async updateProductBranches(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    tenantId: string,
    productId: string,
    requestedBranchIds: string[],
  ): Promise<void> {
    const manageableBranchIds = new Set(
      await this.listManageableBranchIds(
        tx, actorUserId, tenantId, PRODUCT_MANAGE_PERMISSION,
      ),
    )
    if (requestedBranchIds.some((id) => !manageableBranchIds.has(id))) {
      throw new ForbiddenException('Product branch permission required')
    }

    const existing = await tx.$queryRaw<Array<{ branchId: string }>>`
      SELECT "branchId"
      FROM "ProductBranch"
      WHERE "tenantId" = ${tenantId} AND "productId" = ${productId}
      FOR UPDATE
    `
    const existingBranchIds = new Set(existing.map(({ branchId }) => branchId))
    const requested = new Set(requestedBranchIds)
    const remainingBranchIds = new Set([
      ...[...existingBranchIds].filter((id) =>
        !manageableBranchIds.has(id) || requested.has(id),
      ),
      ...requestedBranchIds,
    ])
    if (remainingBranchIds.size === 0) {
      throw new BadRequestException('A product must be assigned to at least one branch')
    }

    for (const assignedBranchId of requestedBranchIds) {
      await tx.$executeRaw`
        INSERT INTO "ProductBranch" ("tenantId", "productId", "branchId")
        VALUES (${tenantId}, ${productId}, ${assignedBranchId})
        ON CONFLICT ("tenantId", "productId", "branchId") DO NOTHING
      `
    }
    for (const assignedBranchId of existingBranchIds) {
      if (manageableBranchIds.has(assignedBranchId) && !requested.has(assignedBranchId)) {
        await tx.$executeRaw`
          DELETE FROM "ProductBranch"
          WHERE "tenantId" = ${tenantId}
            AND "productId" = ${productId}
            AND "branchId" = ${assignedBranchId}
        `
      }
    }
  }

  private async listManageableBranchIds(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    tenantId: string,
    permissionKey: string,
  ): Promise<string[]> {
    const rows = await tx.$queryRaw<Array<{ branchId: string }>>`
      SELECT DISTINCT b.id AS "branchId"
      FROM "TenantMembership" tm
      JOIN "Branch" b ON b."tenantId" = tm."tenantId"
      JOIN "MembershipRole" mr
        ON mr."membershipId" = tm.id AND mr."tenantId" = tm."tenantId"
      JOIN "Role" r
        ON r.id = mr."roleId" AND r."tenantId" = mr."tenantId"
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
      ORDER BY b.id
    `
    return rows.map(({ branchId }) => branchId)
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
