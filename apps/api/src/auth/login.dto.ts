import { Transform } from 'class-transformer'
import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator'
import { normalizeEmail } from './email-normalization'

export class LoginDto {
  @ValidateIf((credentials: LoginDto) => !credentials.email)
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value.includes('@') ? normalizeEmail(value) : value.trim().toLowerCase()
      : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(254)
  identifier?: string

  @ValidateIf((credentials: LoginDto) => !credentials.identifier)
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string
}
