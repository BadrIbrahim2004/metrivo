import { Transform } from 'class-transformer'
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator'
import { normalizeEmail } from './auth/email-normalization'

const normalizeUsername = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value

export class CreateTenantStaffDto {
  @Transform(normalizeUsername)
  @IsString()
  @Matches(/^[a-z0-9._-]{3,32}$/)
  username!: string

  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string

  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string

  @IsString()
  @MinLength(2)
  @MaxLength(80)
  roleName!: string

  @IsString()
  @MinLength(6)
  @MaxLength(128)
  password!: string

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(255, { each: true })
  branchIds!: string[]

  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(200, { each: true })
  permissionKeys!: string[]
}

export class UpdateTenantStaffDto {
  @Transform(normalizeUsername)
  @IsString()
  @Matches(/^[a-z0-9._-]{3,32}$/)
  username!: string

  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string

  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string

  @IsString()
  @MinLength(2)
  @MaxLength(80)
  roleName!: string

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(128)
  password?: string

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(255, { each: true })
  branchIds!: string[]

  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(200, { each: true })
  permissionKeys!: string[]
}
