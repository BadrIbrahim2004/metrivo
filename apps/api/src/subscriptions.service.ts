import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { PrismaService } from './prisma.service'

export const SUBSCRIPTIONS_READ_PERMISSION = 'platform.subscriptions.read'
export const SUBSCRIPTIONS_MANAGE_PERMISSION = 'platform.subscriptions.manage'

export type PlanPeriod = 'MONTHLY' | 'ANNUAL' | 'LIFETIME'
export type SubscriptionStatus =
  | 'TRIAL'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'CANCELLED'
  | 'NONE'

export interface PlatformModuleRow {
  key: string
  name: string
  description: string
  monthlyPrice: string
  annualPrice: string
  lifetimePrice: string
  isActive: boolean
  isAvailable: boolean
}

export interface SubscriptionPlanRow {
  id: string
  name: string
  period: PlanPeriod
  price: string
  trialDays: number
  discountPercent: string
  promotionEndsAt: Date | null
  moduleKeys: string[]
  isActive: boolean
}

export interface TenantSubscriptionRow {
  tenantId: string
  tenantName: string
  branchCount: number
  createdAt: Date
  planId: string | null
  planName: string | null
  period: PlanPeriod | null
  priceSnapshot: string | null
  status: SubscriptionStatus
  trialEndsAt: Date | null
  currentPeriodEnd: Date | null
  moduleKeys: string[]
}

export type SubscriptionAction =
  | 'ACTIVATE'
  | 'START_TRIAL'
  | 'SUSPEND'
  | 'RESUME'
  | 'CANCEL'
  | 'EXPIRE'

const PLAN_PERIODS = ['MONTHLY', 'ANNUAL', 'LIFETIME'] as const
const DEFAULT_MODULE_KEYS = ['cashier']

function addPeriod(from: Date, period: Exclude<PlanPeriod, 'LIFETIME'>): Date {
  const next = new Date(from)
  if (period === 'MONTHLY') next.setMonth(next.getMonth() + 1)
  else next.setFullYear(next.getFullYear() + 1)
  return next
}

function normalizeModuleKeys(moduleKeys: string[] | undefined): string[] {
  if (moduleKeys === undefined) return [...DEFAULT_MODULE_KEYS]
  if (
    !Array.isArray(moduleKeys) ||
    moduleKeys.length === 0 ||
    moduleKeys.length > 20 ||
    moduleKeys.some((key) => typeof key !== 'string' || !/^[a-z0-9_-]{2,80}$/.test(key))
  ) {
    throw new BadRequestException('Select between 1 and 20 valid feature modules')
  }
  const unique = [...new Set(moduleKeys)]
  if (unique.length !== moduleKeys.length) {
    throw new BadRequestException('Feature modules must not be repeated')
  }
  return unique.sort()
}

function parseDiscount(value: number | undefined): number {
  const discount = value ?? 0
  if (
    typeof discount !== 'number' ||
    !Number.isFinite(discount) ||
    discount < 0 ||
    discount > 100 ||
    Math.round(discount * 100) !== discount * 100
  ) {
    throw new BadRequestException('Discount must be between 0 and 100 with at most 2 decimals')
  }
  return discount
}

function parsePromotionEnd(value: string | null | undefined): Date | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') {
    throw new BadRequestException('Invalid promotion end date')
  }
  const end = new Date(value)
  if (Number.isNaN(end.getTime())) {
    throw new BadRequestException('Invalid promotion end date')
  }
  return end
}

@Injectable()
export class SubscriptionsService {
  constructor(private readonly prisma: PrismaService) {}

  /** A tenant may operate only with a current trial or subscription. */
  private static isOperational(
    status: SubscriptionStatus,
    trialEndsAt: Date | null,
    currentPeriodEnd: Date | null,
    period: PlanPeriod,
    now = new Date(),
  ): boolean {
    if (status === 'ACTIVE') {
      return period === 'LIFETIME' ||
        (currentPeriodEnd !== null && currentPeriodEnd.getTime() >= now.getTime())
    }
    return status === 'TRIAL' &&
      trialEndsAt !== null &&
      trialEndsAt.getTime() >= now.getTime()
  }

  async assertTenantOperational(
    tx: Prisma.TransactionClient,
    tenantId: string,
    now = new Date(),
  ): Promise<void> {
    const rows = await tx.$queryRaw<Array<{
      status: SubscriptionStatus
      trialEndsAt: Date | null
      currentPeriodEnd: Date | null
      period: PlanPeriod
    }>>`
      SELECT ts.status::text AS status, ts."trialEndsAt", ts."currentPeriodEnd",
             plan.period::text AS period
      FROM "TenantSubscription" ts
      JOIN "SubscriptionPlan" plan ON plan.id = ts."planId"
      WHERE ts."tenantId" = ${tenantId}
    `
    const subscription = rows[0]
    if (
      !subscription ||
      !SubscriptionsService.isOperational(
        subscription.status,
        subscription.trialEndsAt,
        subscription.currentPeriodEnd,
        subscription.period,
        now,
      )
    ) {
      throw new ForbiddenException(
        subscription
          ? `This shop's subscription is ${subscription.status.toLowerCase()}`
          : 'This shop has no active subscription',
      )
    }
  }

  async listModules(actorUserId: string): Promise<PlatformModuleRow[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertPlatformPermission(tx, actorUserId, SUBSCRIPTIONS_READ_PERMISSION)
      return tx.$queryRaw<PlatformModuleRow[]>`
        SELECT key, name, description,
               "monthlyPrice"::text AS "monthlyPrice",
               "annualPrice"::text AS "annualPrice",
               "lifetimePrice"::text AS "lifetimePrice",
               "isActive", "isAvailable"
        FROM "PlatformModule"
        ORDER BY "isAvailable" DESC, name
      `
    })
  }

  async updateModule(
    actorUserId: string,
    moduleKey: string,
    input: {
      monthlyPrice: string
      annualPrice: string
      lifetimePrice: string
      isActive: boolean
    },
  ): Promise<PlatformModuleRow> {
    if (!/^[a-z0-9_-]{2,80}$/.test(moduleKey)) {
      throw new BadRequestException('Invalid module key')
    }
    const monthlyPrice = this.parseMoney(input?.monthlyPrice, false)
    const annualPrice = this.parseMoney(input?.annualPrice, false)
    const lifetimePrice = this.parseMoney(input?.lifetimePrice, false)
    if (typeof input?.isActive !== 'boolean') {
      throw new BadRequestException('Module active state is required')
    }
    return this.prisma.$transaction(async (tx) => {
      await this.assertPlatformPermission(tx, actorUserId, SUBSCRIPTIONS_MANAGE_PERMISSION)
      const current = await tx.$queryRaw<Array<{ isAvailable: boolean }>>`
        SELECT "isAvailable" FROM "PlatformModule" WHERE key = ${moduleKey} FOR UPDATE
      `
      if (!current[0]) throw new NotFoundException('Feature module not found')
      if (input.isActive && !current[0].isAvailable) {
        throw new ConflictException('This feature is not available in the application yet')
      }
      const rows = await tx.$queryRaw<PlatformModuleRow[]>`
        UPDATE "PlatformModule"
        SET "monthlyPrice" = ${this.formatMoney(monthlyPrice)}::numeric,
            "annualPrice" = ${this.formatMoney(annualPrice)}::numeric,
            "lifetimePrice" = ${this.formatMoney(lifetimePrice)}::numeric,
            "isActive" = ${input.isActive},
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE key = ${moduleKey}
        RETURNING key, name, description,
                  "monthlyPrice"::text AS "monthlyPrice",
                  "annualPrice"::text AS "annualPrice",
                  "lifetimePrice"::text AS "lifetimePrice",
                  "isActive", "isAvailable"
      `
      await this.writeAudit(tx, actorUserId, null, 'MODULE_PRICING_UPDATED', {
        moduleKey, isActive: input.isActive,
      })
      return rows[0]
    })
  }

  async listPlans(actorUserId: string): Promise<SubscriptionPlanRow[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertPlatformPermission(tx, actorUserId, SUBSCRIPTIONS_READ_PERMISSION)
      return tx.$queryRaw<SubscriptionPlanRow[]>`
        SELECT plan.id, plan.name, plan.period::text AS period,
               plan.price::text AS price, plan."trialDays",
               plan."discountPercent"::text AS "discountPercent",
               plan."promotionEndsAt", plan."isActive",
               COALESCE(
                 ARRAY(
                   SELECT link."moduleKey"
                   FROM "SubscriptionPlanModule" link
                   WHERE link."planId" = plan.id
                   ORDER BY link."moduleKey"
                 ),
                 ARRAY[]::text[]
               ) AS "moduleKeys"
        FROM "SubscriptionPlan" plan
        ORDER BY plan."isActive" DESC, plan.period, plan.price, plan.name
      `
    })
  }

  async createPlan(
    actorUserId: string,
    input: {
      name: string
      period: PlanPeriod
      price: string
      trialDays: number
      moduleKeys?: string[]
      discountPercent?: number
      promotionEndsAt?: string | null
    },
  ): Promise<SubscriptionPlanRow> {
    const values = this.validatePlanInput(input)
    return this.prisma.$transaction(async (tx) => {
      await this.assertPlatformPermission(tx, actorUserId, SUBSCRIPTIONS_MANAGE_PERMISSION)
      await this.assertModulesAvailable(tx, values.moduleKeys)
      const duplicate = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "SubscriptionPlan"
        WHERE name = ${values.name} AND period = ${values.period}::"PlanPeriod"
      `
      if (duplicate[0]) {
        throw new ConflictException('A plan with this name and period already exists')
      }
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "SubscriptionPlan"
          (id, name, period, price, "trialDays", "discountPercent",
           "promotionEndsAt", "isActive", "createdAt", "updatedAt")
        VALUES
          (${randomUUID()}, ${values.name}, ${values.period}::"PlanPeriod",
           ${this.formatMoney(values.price)}::numeric, ${values.trialDays},
           ${values.discountPercent}::numeric, ${values.promotionEndsAt}, TRUE,
           CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        RETURNING id
      `
      const planId = rows[0].id
      await this.replacePlanModules(tx, planId, values.moduleKeys)
      await this.writeAudit(tx, actorUserId, null, 'PLAN_CREATED', {
        planId, name: values.name, period: values.period,
        moduleKeys: values.moduleKeys,
      })
      return this.getPlan(tx, planId)
    })
  }

  async updatePlan(
    actorUserId: string,
    planId: string,
    input: {
      name: string
      price: string
      trialDays: number
      moduleKeys: string[]
      discountPercent: number
      promotionEndsAt?: string | null
      isActive: boolean
    },
  ): Promise<SubscriptionPlanRow> {
    const values = this.validatePlanInput({
      ...input,
      period: 'MONTHLY',
    })
    if (typeof input?.isActive !== 'boolean') {
      throw new BadRequestException('Plan active state is required')
    }
    return this.prisma.$transaction(async (tx) => {
      await this.assertPlatformPermission(tx, actorUserId, SUBSCRIPTIONS_MANAGE_PERMISSION)
      await this.assertModulesAvailable(tx, values.moduleKeys)
      const current = await tx.$queryRaw<Array<{ period: PlanPeriod }>>`
        SELECT period::text AS period FROM "SubscriptionPlan"
        WHERE id = ${planId} FOR UPDATE
      `
      if (!current[0]) throw new NotFoundException('Subscription plan not found')
      const duplicate = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "SubscriptionPlan"
        WHERE name = ${values.name}
          AND period = ${current[0].period}::"PlanPeriod"
          AND id <> ${planId}
      `
      if (duplicate[0]) {
        throw new ConflictException('A plan with this name and period already exists')
      }
      await tx.$executeRaw`
        UPDATE "SubscriptionPlan"
        SET name = ${values.name},
            price = ${this.formatMoney(values.price)}::numeric,
            "trialDays" = ${values.trialDays},
            "discountPercent" = ${values.discountPercent}::numeric,
            "promotionEndsAt" = ${values.promotionEndsAt},
            "isActive" = ${input.isActive},
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${planId}
      `
      await this.replacePlanModules(tx, planId, values.moduleKeys)
      await this.writeAudit(tx, actorUserId, null, 'PLAN_UPDATED', {
        planId, name: values.name, moduleKeys: values.moduleKeys,
      })
      return this.getPlan(tx, planId)
    })
  }

  async listTenantSubscriptions(actorUserId: string): Promise<TenantSubscriptionRow[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertPlatformPermission(tx, actorUserId, SUBSCRIPTIONS_READ_PERMISSION)
      return tx.$queryRaw<TenantSubscriptionRow[]>`
        SELECT t.id AS "tenantId", t.name AS "tenantName", t."createdAt",
               (SELECT count(*)::int FROM "Branch" b WHERE b."tenantId" = t.id)
                 AS "branchCount",
               ts."planId", plan.name AS "planName",
               plan.period::text AS period,
               ts."priceSnapshot"::text AS "priceSnapshot",
               CASE
                 WHEN ts.id IS NULL THEN 'NONE'
                 WHEN ts.status = 'TRIAL' AND ts."trialEndsAt" < CURRENT_TIMESTAMP THEN 'EXPIRED'
                 WHEN ts.status = 'ACTIVE'
                   AND plan.period <> 'LIFETIME'
                   AND ts."currentPeriodEnd" < CURRENT_TIMESTAMP THEN 'EXPIRED'
                 ELSE ts.status::text
               END AS status,
               ts."trialEndsAt", ts."currentPeriodEnd",
               COALESCE(
                 ARRAY(
                   SELECT module."moduleKey"
                   FROM "TenantSubscriptionModule" module
                   WHERE module."tenantId" = t.id
                   ORDER BY module."moduleKey"
                 ),
                 ARRAY[]::text[]
               ) AS "moduleKeys"
        FROM "Tenant" t
        LEFT JOIN "TenantSubscription" ts ON ts."tenantId" = t.id
        LEFT JOIN "SubscriptionPlan" plan ON plan.id = ts."planId"
        ORDER BY t.name, t.id
        LIMIT 500
      `
    })
  }

  async startOrChangeSubscription(
    actorUserId: string,
    tenantId: string,
    input: {
      planId: string
      startTrial: boolean
      moduleKeys?: string[]
      customPrice?: string
      renew?: boolean
    },
  ): Promise<TenantSubscriptionRow> {
    if (!input?.planId || typeof input.planId !== 'string' || input.planId.length > 128) {
      throw new BadRequestException('A valid subscription plan is required')
    }
    if (typeof input.startTrial !== 'boolean') {
      throw new BadRequestException('Trial state is required')
    }
    const selectedModuleKeys = input.moduleKeys === undefined
      ? undefined
      : normalizeModuleKeys(input.moduleKeys)
    const customPrice = input.customPrice === undefined
      ? null
      : this.parseMoney(input.customPrice, false)
    if (input.renew !== undefined && typeof input.renew !== 'boolean') {
      throw new BadRequestException('Renew state must be a boolean')
    }

    return this.prisma.$transaction(async (tx) => {
      await this.assertPlatformPermission(tx, actorUserId, SUBSCRIPTIONS_MANAGE_PERMISSION)
      const plans = await tx.$queryRaw<Array<{
        id: string
        period: PlanPeriod
        trialDays: number
        isActive: boolean
        price: string
        discountPercent: string
        promotionEndsAt: Date | null
      }>>`
        SELECT id, period::text AS period, "trialDays", "isActive",
               price::text AS price, "discountPercent"::text AS "discountPercent",
               "promotionEndsAt"
        FROM "SubscriptionPlan"
        WHERE id = ${input.planId} AND "isActive" = TRUE
        FOR UPDATE
      `
      const plan = plans[0]
      if (!plan) throw new NotFoundException('Active plan not found')
      const tenants = await tx.$queryRaw<Array<{ id: string; name: string }>>`
        SELECT id, name FROM "Tenant" WHERE id = ${tenantId}
      `
      if (!tenants[0]) throw new NotFoundException('Tenant not found')

      const existing = await tx.$queryRaw<Array<{
        id: string
        status: SubscriptionStatus
        currentPeriodEnd: Date | null
      }>>`
        SELECT id, status::text AS status, "currentPeriodEnd"
        FROM "TenantSubscription"
        WHERE "tenantId" = ${tenantId}
        FOR UPDATE
      `
      const existingSubscription = existing[0]
      if (existingSubscription?.status === 'ACTIVE' && !input.renew) {
        throw new ConflictException('Active subscriptions can only be changed during renewal')
      }

      const packageModuleRows = await tx.$queryRaw<Array<{ moduleKey: string }>>`
        SELECT "moduleKey" FROM "SubscriptionPlanModule"
        WHERE "planId" = ${plan.id}
        ORDER BY "moduleKey"
      `
      const moduleKeys = selectedModuleKeys ??
        packageModuleRows.map(({ moduleKey }) => moduleKey)
      if (moduleKeys.length === 0) {
        throw new BadRequestException('The package must include at least one feature module')
      }
      const modules = await this.getAvailableModules(tx, moduleKeys)
      const modulePriceCents = modules.reduce(
        (total, module) => total + this.parseMoney(this.modulePrice(module, plan.period), false),
        0n,
      )
      const matchesPackage = this.sameKeys(
        moduleKeys,
        packageModuleRows.map(({ moduleKey }) => moduleKey),
      )
      const basePrice = customPrice ??
        (matchesPackage ? this.parseMoney(plan.price, false) : modulePriceCents)
      if (basePrice === 0n && customPrice === null) {
        throw new BadRequestException(
          'Set prices for the selected modules or enter a custom price for this shop',
        )
      }
      const promotionActive = Number(plan.discountPercent) > 0 &&
        (!plan.promotionEndsAt || plan.promotionEndsAt.getTime() >= Date.now())
      const priceCents = customPrice !== null || !promotionActive
        ? basePrice
        : basePrice - (basePrice * BigInt(Math.round(Number(plan.discountPercent) * 100))) / 10_000n

      const now = new Date()
      const startsTrial = input.startTrial && plan.trialDays > 0
      const trialEndsAt = startsTrial
        ? new Date(now.getTime() + plan.trialDays * 86_400_000)
        : null
      const currentPeriodEnd = startsTrial || plan.period === 'LIFETIME'
        ? null
        : addPeriod(
            input.renew &&
              existingSubscription?.status === 'ACTIVE' &&
              existingSubscription.currentPeriodEnd &&
              existingSubscription.currentPeriodEnd.getTime() >= now.getTime()
              ? existingSubscription.currentPeriodEnd
              : now,
            plan.period,
          )
      const status: Exclude<SubscriptionStatus, 'NONE'> = startsTrial ? 'TRIAL' : 'ACTIVE'
      const priceSnapshot = this.formatMoney(priceCents)

      if (existingSubscription) {
        await tx.$executeRaw`
          UPDATE "TenantSubscription"
          SET "planId" = ${plan.id},
              status = ${status}::"SubscriptionStatus",
              "trialEndsAt" = ${trialEndsAt},
              "currentPeriodEnd" = ${currentPeriodEnd},
              "priceSnapshot" = ${priceSnapshot}::numeric,
              "suspendedAt" = NULL,
              "cancelledAt" = NULL,
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE id = ${existingSubscription.id}
        `
        await tx.$executeRaw`
          DELETE FROM "TenantSubscriptionModule" WHERE "tenantId" = ${tenantId}
        `
      } else {
        await tx.$executeRaw`
          INSERT INTO "TenantSubscription"
            (id, "tenantId", "planId", status, "trialEndsAt", "currentPeriodEnd",
             "priceSnapshot", "createdAt", "updatedAt")
          VALUES
            (${randomUUID()}, ${tenantId}, ${plan.id},
             ${status}::"SubscriptionStatus", ${trialEndsAt}, ${currentPeriodEnd},
             ${priceSnapshot}::numeric, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `
      }
      for (const module of modules) {
        await tx.$executeRaw`
          INSERT INTO "TenantSubscriptionModule"
            ("tenantId", "moduleKey", "moduleNameSnapshot", "priceSnapshot")
          VALUES
            (${tenantId}, ${module.key}, ${module.name},
             ${this.modulePrice(module, plan.period)}::numeric)
        `
      }

      await this.writeAudit(tx, actorUserId, tenantId, 'SUBSCRIPTION_ASSIGNED', {
        planId: plan.id,
        startTrial: startsTrial,
        renew: input.renew ?? false,
        moduleKeys,
        priceSnapshot,
        period: plan.period,
      })
      return this.getSubscriptionRow(tx, tenantId)
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  }

  async changeSubscriptionState(
    actorUserId: string,
    tenantId: string,
    action: SubscriptionAction,
  ): Promise<TenantSubscriptionRow> {
    if (
      !['ACTIVATE', 'START_TRIAL', 'SUSPEND', 'RESUME', 'CANCEL', 'EXPIRE'].includes(action)
    ) {
      throw new BadRequestException('Invalid subscription action')
    }
    return this.prisma.$transaction(async (tx) => {
      await this.assertPlatformPermission(tx, actorUserId, SUBSCRIPTIONS_MANAGE_PERMISSION)
      const rows = await tx.$queryRaw<Array<{
        id: string
        status: SubscriptionStatus
        period: PlanPeriod
        trialEndsAt: Date | null
        currentPeriodEnd: Date | null
      }>>`
        SELECT ts.id, ts.status::text AS status, plan.period::text AS period,
               ts."trialEndsAt", ts."currentPeriodEnd"
        FROM "TenantSubscription" ts
        JOIN "SubscriptionPlan" plan ON plan.id = ts."planId"
        WHERE ts."tenantId" = ${tenantId}
        FOR UPDATE OF ts
      `
      const subscription = rows[0]
      if (!subscription) throw new NotFoundException('Tenant subscription not found')
      const current = subscription.status
      let status: Exclude<SubscriptionStatus, 'NONE'>
      let suspendedAt: Date | null = null
      let cancelledAt: Date | null = null
      switch (action) {
        case 'SUSPEND':
          if (
            !SubscriptionsService.isOperational(
              current,
              subscription.trialEndsAt,
              subscription.currentPeriodEnd,
              subscription.period,
            )
          ) {
            throw new ConflictException('Only operational subscriptions can be suspended')
          }
          status = 'SUSPENDED'
          suspendedAt = new Date()
          break
        case 'RESUME':
          if (current !== 'SUSPENDED') {
            throw new ConflictException('Only suspended subscriptions can be resumed')
          }
          status = subscription.period === 'LIFETIME' ||
            (subscription.currentPeriodEnd !== null &&
              subscription.currentPeriodEnd.getTime() >= Date.now())
            ? 'ACTIVE'
            : 'EXPIRED'
          break
        case 'CANCEL':
          if (current === 'CANCELLED') {
            throw new ConflictException('Subscription is already cancelled')
          }
          status = 'CANCELLED'
          cancelledAt = new Date()
          break
        case 'EXPIRE':
          if (current !== 'ACTIVE' && current !== 'TRIAL') {
            throw new ConflictException('Only active or trial subscriptions can be expired')
          }
          status = 'EXPIRED'
          break
        default:
          throw new BadRequestException('Use startOrChangeSubscription to activate or start a trial')
      }
      await tx.$executeRaw`
        UPDATE "TenantSubscription"
        SET status = ${status}::"SubscriptionStatus",
            "suspendedAt" = ${suspendedAt},
            "cancelledAt" = ${cancelledAt},
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${subscription.id}
      `
      await this.writeAudit(tx, actorUserId, tenantId, `SUBSCRIPTION_${action}`, {
        from: current, to: status,
      })
      return this.getSubscriptionRow(tx, tenantId)
    })
  }

  private validatePlanInput(input: {
    name: string
    period: PlanPeriod
    price: string
    trialDays: number
    moduleKeys?: string[]
    discountPercent?: number
    promotionEndsAt?: string | null
  }) {
    const name = input?.name?.trim()
    if (!name || name.length > 100) {
      throw new BadRequestException('Invalid plan name')
    }
    if (!PLAN_PERIODS.includes(input?.period)) {
      throw new BadRequestException('Invalid plan period')
    }
    const price = this.parseMoney(input?.price)
    if (!Number.isSafeInteger(input?.trialDays) || input.trialDays < 0 || input.trialDays > 365) {
      throw new BadRequestException('Invalid trial days')
    }
    return {
      name,
      period: input.period,
      price,
      trialDays: input.trialDays,
      moduleKeys: normalizeModuleKeys(input.moduleKeys),
      discountPercent: parseDiscount(input.discountPercent),
      promotionEndsAt: parsePromotionEnd(input.promotionEndsAt),
    }
  }

  private async assertModulesAvailable(
    tx: Prisma.TransactionClient,
    moduleKeys: string[],
  ): Promise<void> {
    const modules = await this.getAvailableModules(tx, moduleKeys)
    if (modules.length !== moduleKeys.length) {
      throw new BadRequestException('One or more selected feature modules are unavailable')
    }
  }

  private async getAvailableModules(
    tx: Prisma.TransactionClient,
    moduleKeys: string[],
  ): Promise<PlatformModuleRow[]> {
    return tx.$queryRaw<PlatformModuleRow[]>`
      SELECT key, name, description,
             "monthlyPrice"::text AS "monthlyPrice",
             "annualPrice"::text AS "annualPrice",
             "lifetimePrice"::text AS "lifetimePrice",
             "isActive", "isAvailable"
      FROM "PlatformModule"
      WHERE key = ANY(${moduleKeys}::text[])
        AND "isActive" = TRUE
        AND "isAvailable" = TRUE
      ORDER BY key
    `
  }

  private async replacePlanModules(
    tx: Prisma.TransactionClient,
    planId: string,
    moduleKeys: string[],
  ): Promise<void> {
    await tx.$executeRaw`
      DELETE FROM "SubscriptionPlanModule" WHERE "planId" = ${planId}
    `
    for (const moduleKey of moduleKeys) {
      await tx.$executeRaw`
        INSERT INTO "SubscriptionPlanModule" ("planId", "moduleKey")
        VALUES (${planId}, ${moduleKey})
      `
    }
  }

  private async getPlan(
    tx: Prisma.TransactionClient,
    planId: string,
  ): Promise<SubscriptionPlanRow> {
    const rows = await tx.$queryRaw<SubscriptionPlanRow[]>`
      SELECT plan.id, plan.name, plan.period::text AS period,
             plan.price::text AS price, plan."trialDays",
             plan."discountPercent"::text AS "discountPercent",
             plan."promotionEndsAt", plan."isActive",
             COALESCE(
               ARRAY(
                 SELECT link."moduleKey"
                 FROM "SubscriptionPlanModule" link
                 WHERE link."planId" = plan.id
                 ORDER BY link."moduleKey"
               ),
               ARRAY[]::text[]
             ) AS "moduleKeys"
      FROM "SubscriptionPlan" plan
      WHERE plan.id = ${planId}
    `
    if (!rows[0]) throw new NotFoundException('Subscription plan not found')
    return rows[0]
  }

  private async getSubscriptionRow(
    tx: Prisma.TransactionClient,
    tenantId: string,
  ): Promise<TenantSubscriptionRow> {
    const rows = await tx.$queryRaw<TenantSubscriptionRow[]>`
      SELECT t.id AS "tenantId", t.name AS "tenantName", t."createdAt",
             (SELECT count(*)::int FROM "Branch" b WHERE b."tenantId" = t.id)
               AS "branchCount",
             ts."planId", plan.name AS "planName", plan.period::text AS period,
             ts."priceSnapshot"::text AS "priceSnapshot",
             CASE
               WHEN ts.status = 'TRIAL' AND ts."trialEndsAt" < CURRENT_TIMESTAMP THEN 'EXPIRED'
               WHEN ts.status = 'ACTIVE'
                 AND plan.period <> 'LIFETIME'
                 AND ts."currentPeriodEnd" < CURRENT_TIMESTAMP THEN 'EXPIRED'
               ELSE ts.status::text
             END AS status,
             ts."trialEndsAt", ts."currentPeriodEnd",
             COALESCE(
               ARRAY(
                 SELECT module."moduleKey"
                 FROM "TenantSubscriptionModule" module
                 WHERE module."tenantId" = t.id
                 ORDER BY module."moduleKey"
               ),
               ARRAY[]::text[]
             ) AS "moduleKeys"
      FROM "Tenant" t
      JOIN "TenantSubscription" ts ON ts."tenantId" = t.id
      JOIN "SubscriptionPlan" plan ON plan.id = ts."planId"
      WHERE t.id = ${tenantId}
    `
    if (!rows[0]) throw new NotFoundException('Tenant subscription not found')
    return rows[0]
  }

  private async assertPlatformPermission(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    permissionKey: string,
  ): Promise<void> {
    if (!actorUserId) throw new ForbiddenException('Authenticated user is required')
    const rows = await tx.$queryRaw<Array<{ allowed: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM "UserPlatformRole" upr
        JOIN "PlatformRolePermission" prp ON prp."platformRoleId" = upr."platformRoleId"
        JOIN "PlatformPermission" pp ON pp.id = prp."platformPermissionId"
        WHERE upr."userId" = ${actorUserId} AND pp.key = ${permissionKey}
      ) AS allowed
    `
    if (!rows[0]?.allowed) {
      throw new ForbiddenException('Platform permission required')
    }
  }

  private async writeAudit(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    tenantId: string | null,
    action: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO "SubscriptionAuditLog"
        (id, "tenantId", "actorUserId", action, metadata, "occurredAt")
      VALUES
        (${randomUUID()}, ${tenantId}, ${actorUserId}, ${action},
         ${JSON.stringify(metadata)}::jsonb, CURRENT_TIMESTAMP)
    `
  }

  private modulePrice(module: PlatformModuleRow, period: PlanPeriod): string {
    if (period === 'MONTHLY') return module.monthlyPrice
    if (period === 'ANNUAL') return module.annualPrice
    return module.lifetimePrice
  }

  private sameKeys(left: string[], right: string[]): boolean {
    return left.length === right.length &&
      [...left].sort().every((key, index) => key === [...right].sort()[index])
  }

  private parseMoney(value: string, positive = true): bigint {
    if (
      typeof value !== 'string' ||
      !/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(value) ||
      (positive && /^0(?:\.0{1,2})?$/.test(value))
    ) {
      throw new BadRequestException('Invalid monetary amount')
    }
    const [whole, fraction = ''] = value.split('.')
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  }

  private formatMoney(cents: bigint): string {
    return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`
  }
}
