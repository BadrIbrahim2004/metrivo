import { Transform } from 'class-transformer'
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator'

const QUANTITY_PATTERN = /^(0|[1-9]\d{0,11})(\.\d{1,6})?$/

export class CreateStockTransferDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  destinationBranchId!: string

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

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null
}

export class ListTransfersDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  productId?: string
}

export class ResolveStockTransferDto {
  @IsString()
  @IsIn(['RECEIVE', 'REJECT'])
  decision!: 'RECEIVE' | 'REJECT'

  @IsOptional()
  @Transform(({ value }) => typeof value === 'number' ? String(value) : value)
  @IsString()
  @Matches(QUANTITY_PATTERN)
  receivedQuantity?: string | number

  @IsOptional()
  @Transform(({ value }) => typeof value === 'number' ? String(value) : value)
  @IsString()
  @Matches(QUANTITY_PATTERN)
  returnedQuantity?: string | number

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  note?: string | null
}
