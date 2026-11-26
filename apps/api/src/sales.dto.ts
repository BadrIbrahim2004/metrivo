import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator'
import { Type } from 'class-transformer'
import { SaleOrderType, SalePaymentMethod } from '@prisma/client'

const MONEY_PATTERN = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/

export class CreateSaleLineDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  productId!: string

  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity!: number
}

export class CreateSaleDto {
  @IsOptional()
  @IsEnum(SaleOrderType)
  orderType?: SaleOrderType

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CreateSaleLineDto)
  lines!: CreateSaleLineDto[]

  @IsOptional()
  @IsString()
  @Matches(MONEY_PATTERN)
  discount?: string

  @IsOptional()
  @IsString()
  @Matches(MONEY_PATTERN)
  surcharge?: string

  @IsOptional()
  @IsString()
  @MaxLength(200)
  customerName?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(40)
  customerPhone?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(500)
  deliveryAddress?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(40)
  tableNumber?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(300)
  orderNote?: string | null

  @IsOptional()
  @IsString()
  @Matches(MONEY_PATTERN)
  deliveryFee?: string

  @IsOptional()
  @IsString()
  @MaxLength(200)
  adjustmentReason?: string | null

  @IsEnum(SalePaymentMethod)
  paymentMethod!: SalePaymentMethod

  @IsOptional()
  @IsString()
  @Matches(MONEY_PATTERN)
  cashReceived?: string
}

export class CreateSaleReturnDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  restockProductIds?: string[]
}
