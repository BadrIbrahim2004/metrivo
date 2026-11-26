import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UnauthorizedException,
} from '@nestjs/common'
import { RequirePlatformPermission } from './authz.decorator'
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator'
import {
  SUBSCRIPTIONS_MANAGE_PERMISSION,
  SUBSCRIPTIONS_READ_PERMISSION,
  SubscriptionAction,
  SubscriptionsService,
} from './subscriptions.service'

const MONEY_PATTERN = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/
const PERIODS = ['MONTHLY', 'ANNUAL', 'LIFETIME'] as const
const ACTIONS = ['ACTIVATE', 'START_TRIAL', 'SUSPEND', 'RESUME', 'CANCEL', 'EXPIRE'] as const

class ModuleKeysDto {
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  moduleKeys!: string[]
}

export class CreatePlanDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string

  @IsString()
  @IsIn(PERIODS)
  period!: (typeof PERIODS)[number]

  @IsString()
  @Matches(MONEY_PATTERN)
  price!: string

  @IsInt()
  @Min(0)
  @Max(365)
  trialDays!: number

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  moduleKeys?: string[]

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number

  @IsOptional()
  @IsString()
  @MaxLength(40)
  promotionEndsAt?: string | null
}

export class UpdatePlanDto extends ModuleKeysDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string

  @IsString()
  @Matches(MONEY_PATTERN)
  price!: string

  @IsInt()
  @Min(0)
  @Max(365)
  trialDays!: number

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent!: number

  @IsOptional()
  @IsString()
  @MaxLength(40)
  promotionEndsAt?: string | null

  @IsBoolean()
  isActive!: boolean
}

export class UpdatePlatformModuleDto {
  @IsString()
  @Matches(MONEY_PATTERN)
  monthlyPrice!: string

  @IsString()
  @Matches(MONEY_PATTERN)
  annualPrice!: string

  @IsString()
  @Matches(MONEY_PATTERN)
  lifetimePrice!: string

  @IsBoolean()
  isActive!: boolean
}

export class AssignSubscriptionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  planId!: string

  @IsBoolean()
  startTrial!: boolean

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  moduleKeys?: string[]

  @IsOptional()
  @IsString()
  @Matches(MONEY_PATTERN)
  customPrice?: string

  @IsOptional()
  @IsBoolean()
  renew?: boolean
}

export class SubscriptionActionDto {
  @IsString()
  @IsIn(ACTIONS)
  action!: (typeof ACTIONS)[number]
}

interface SubscriptionsRequest {
  user?: { userId?: unknown }
}

@Controller('platform/subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) { }

  @RequirePlatformPermission(SUBSCRIPTIONS_READ_PERMISSION)
  @Get('modules')
  listModules(@Req() request: SubscriptionsRequest) {
    return this.subscriptions.listModules(this.requireActorId(request))
  }

  @RequirePlatformPermission(SUBSCRIPTIONS_MANAGE_PERMISSION)
  @Patch('modules/:moduleKey')
  updateModule(
    @Req() request: SubscriptionsRequest,
    @Param('moduleKey') moduleKey: string,
    @Body() input: UpdatePlatformModuleDto,
  ) {
    return this.subscriptions.updateModule(
      this.requireActorId(request),
      moduleKey,
      input,
    )
  }

  @RequirePlatformPermission(SUBSCRIPTIONS_READ_PERMISSION)
  @Get('plans')
  listPlans(@Req() request: SubscriptionsRequest) {
    return this.subscriptions.listPlans(this.requireActorId(request))
  }

  @RequirePlatformPermission(SUBSCRIPTIONS_MANAGE_PERMISSION)
  @Post('plans')
  createPlan(
    @Req() request: SubscriptionsRequest,
    @Body() input: CreatePlanDto,
  ) {
    return this.subscriptions.createPlan(this.requireActorId(request), {
      name: input.name,
      period: input.period,
      price: input.price,
      trialDays: input.trialDays,
      moduleKeys: input.moduleKeys,
      discountPercent: input.discountPercent,
      promotionEndsAt: input.promotionEndsAt,
    })
  }

  @RequirePlatformPermission(SUBSCRIPTIONS_MANAGE_PERMISSION)
  @Put('plans/:planId')
  updatePlan(
    @Req() request: SubscriptionsRequest,
    @Param('planId') planId: string,
    @Body() input: UpdatePlanDto,
  ) {
    return this.subscriptions.updatePlan(
      this.requireActorId(request),
      planId,
      input,
    )
  }

  @RequirePlatformPermission(SUBSCRIPTIONS_READ_PERMISSION)
  @Get('tenants')
  listTenantSubscriptions(@Req() request: SubscriptionsRequest) {
    return this.subscriptions.listTenantSubscriptions(this.requireActorId(request))
  }

  @RequirePlatformPermission(SUBSCRIPTIONS_MANAGE_PERMISSION)
  @Post('tenants/:tenantId/assign')
  assignSubscription(
    @Req() request: SubscriptionsRequest,
    @Param('tenantId') tenantId: string,
    @Body() input: AssignSubscriptionDto,
  ) {
    return this.subscriptions.startOrChangeSubscription(
      this.requireActorId(request), tenantId,
      {
        planId: input.planId,
        startTrial: input.startTrial,
        moduleKeys: input.moduleKeys,
        customPrice: input.customPrice,
        renew: input.renew,
      },
    )
  }

  @RequirePlatformPermission(SUBSCRIPTIONS_MANAGE_PERMISSION)
  @Post('tenants/:tenantId/action')
  changeState(
    @Req() request: SubscriptionsRequest,
    @Param('tenantId') tenantId: string,
    @Body() input: SubscriptionActionDto,
  ) {
    return this.subscriptions.changeSubscriptionState(
      this.requireActorId(request), tenantId, input.action as SubscriptionAction,
    )
  }

  private requireActorId(request: SubscriptionsRequest): string {
    const userId = request.user?.userId
    if (typeof userId !== 'string' || userId.length === 0) {
      throw new UnauthorizedException('Authenticated user is required')
    }
    return userId
  }
}
