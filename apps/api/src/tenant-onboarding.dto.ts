import { Transform } from 'class-transformer'
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator'

const normalizeUsername = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value

export class CreateTenantOnboardingDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  tenantName!: string

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  branchName!: string

  @IsString()
  @IsEmail({}, { message: 'ownerEmail must be a valid email address' })
  @MaxLength(254)
  ownerEmail!: string

  @Transform(normalizeUsername)
  @IsString()
  @Matches(/^[a-z0-9._-]{3,32}$/)
  ownerUsername!: string

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  ownerPassword!: string

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(90)
  trialDays?: number

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  moduleKeys?: string[]
}
