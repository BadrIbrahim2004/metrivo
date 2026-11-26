import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsBoolean,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator'
import { Transform } from 'class-transformer'

const MONEY_PATTERN = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/
const QUANTITY_PATTERN = /^(0|[1-9]\d{0,11})(\.\d{1,6})?$/
const PAYMENT_METHODS = ['CASH', 'CARD', 'BANK_TRANSFER', 'OTHER'] as const

export class CreateSupplierDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string | null

  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string | null
}

export class UpdateSupplierDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string | null

  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string | null

  @IsOptional()
  @IsBoolean()
  isActive?: boolean
}

export class PurchaseLineDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  productId!: string

  @Transform(({ value }) => typeof value === 'number' ? String(value) : value)
  @IsString()
  @Matches(QUANTITY_PATTERN)
  quantity!: string | number

  @IsOptional()
  @IsString()
  @Matches(/^[a-z][a-z0-9_-]{0,23}$/i)
  unitCode?: string

  @IsString()
  @Matches(MONEY_PATTERN)
  unitCost!: string
}

export class CreatePurchaseDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  supplierId!: string

  @IsOptional()
  @IsString()
  @MaxLength(100)
  supplierInvoiceNumber?: string | null

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  items!: PurchaseLineDto[]
}

export class CreateSupplierPaymentDto {
  @IsString()
  @Matches(MONEY_PATTERN)
  amount!: string

  @IsString()
  @IsIn(PAYMENT_METHODS)
  method!: (typeof PAYMENT_METHODS)[number]
}
