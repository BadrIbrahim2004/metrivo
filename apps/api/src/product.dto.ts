import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  ArrayUnique,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator'
import { Type } from 'class-transformer'

const PRICE_PATTERN = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/
const UNIT_COST_PATTERN = /^(0|[1-9]\d{0,9})(\.\d{1,6})?$/
const QUANTITY_PATTERN = /^(0|[1-9]\d{0,11})(\.\d{1,6})?$/
export const PRODUCT_TYPES = ['RAW_MATERIAL', 'FINISHED_GOOD', 'RECIPE_PRODUCT'] as const
export const PRODUCT_CATEGORY_TYPES = ['SALES', 'RAW_MATERIAL'] as const
export type ProductCategoryType = (typeof PRODUCT_CATEGORY_TYPES)[number]

export class NextProductCodeQueryDto {
  @IsOptional()
  @IsIn(PRODUCT_TYPES)
  type?: (typeof PRODUCT_TYPES)[number]
}

export class ProductUnitConversionDto {
  @IsString()
  @Matches(/^(box|carton)$/)
  unitCode!: string

  @IsString()
  @Matches(/^[1-9]\d{0,8}(\.\d{1,6})?$/)
  factorToBase!: string
}

export class CreateProductDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sku?: string

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  categoryId!: string

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(128)
  barcode?: string | null

  @IsOptional()
  @IsIn(PRODUCT_TYPES)
  type?: (typeof PRODUCT_TYPES)[number]

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(128, { each: true })
  branchIds?: string[]

  @IsOptional()
  @IsIn(['g', 'ml', 'piece'])
  baseUnit?: string

  @IsOptional()
  @IsString()
  @Matches(UNIT_COST_PATTERN)
  unitCost?: string

  @IsOptional()
  @IsString()
  @Matches(QUANTITY_PATTERN)
  reorderLevel?: string

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @ValidateNested({ each: true })
  @Type(() => ProductUnitConversionDto)
  unitConversions?: ProductUnitConversionDto[]

  @IsString()
  @Matches(PRICE_PATTERN)
  price!: string
}

export class UpdateProductDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  branchIds?: string[]

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sku?: string

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  categoryId?: string

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null

  @IsOptional()
  @IsString()
  @MaxLength(128)
  barcode?: string | null

  @IsOptional()
  @IsIn(PRODUCT_TYPES)
  type?: (typeof PRODUCT_TYPES)[number]

  @IsOptional()
  @IsIn(['g', 'ml', 'piece'])
  baseUnit?: string

  @IsOptional()
  @IsString()
  @Matches(UNIT_COST_PATTERN)
  unitCost?: string

  @IsOptional()
  @IsString()
  @Matches(QUANTITY_PATTERN)
  reorderLevel?: string

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @ValidateNested({ each: true })
  @Type(() => ProductUnitConversionDto)
  unitConversions?: ProductUnitConversionDto[]

  @IsOptional()
  @IsString()
  @Matches(PRICE_PATTERN)
  price?: string

  @IsOptional()
  @IsBoolean()
  isActive?: boolean
}

export class CreateProductCategoryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(/\S/)
  name!: string

  @IsOptional()
  @IsIn(PRODUCT_CATEGORY_TYPES)
  categoryType?: ProductCategoryType

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(128, { each: true })
  branchIds!: string[]
}

export class UpdateProductCategoryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(/\S/)
  name!: string

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(128, { each: true })
  branchIds?: string[]
}

export class CreateInventoryMovementDto {
  @Matches(/^-?(?=.*[1-9])(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/)
  quantityDelta!: string

  @IsOptional()
  @IsIn(['ISSUE', 'ADJUSTMENT'])
  movementType?: 'ISSUE' | 'ADJUSTMENT'

  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string
}

export class InventoryCountItemDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  productId!: string

  @IsString()
  @Matches(QUANTITY_PATTERN)
  countedQuantity!: string
}

export class CreateInventoryCountDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => InventoryCountItemDto)
  items!: InventoryCountItemDto[]

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string
}
