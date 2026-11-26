import { BadRequestException } from '@nestjs/common'

const MICRO = 1_000_000n

const STANDARD_UNITS: Record<string, { dimension: string; toCanonical: bigint }> = {
  g: { dimension: 'mass', toCanonical: MICRO },
  kg: { dimension: 'mass', toCanonical: 1_000n * MICRO },
  mg: { dimension: 'mass', toCanonical: 1_000n },
  ml: { dimension: 'volume', toCanonical: MICRO },
  l: { dimension: 'volume', toCanonical: 1_000n * MICRO },
  liter: { dimension: 'volume', toCanonical: 1_000n * MICRO },
  piece: { dimension: 'count', toCanonical: MICRO },
  pc: { dimension: 'count', toCanonical: MICRO },
  unit: { dimension: 'count', toCanonical: MICRO },
}

export function parseQuantityMicros(value: unknown): bigint {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d{0,11})(\.\d{1,6})?$/.test(value)
  ) {
    throw new BadRequestException('Invalid inventory quantity')
  }
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * MICRO + BigInt(fraction.padEnd(6, '0'))
}

export function formatQuantityMicros(value: bigint): string {
  if (value < 0n) {
    return `-${formatQuantityMicros(-value)}`
  }
  const whole = value / MICRO
  const fraction = (value % MICRO).toString().padStart(6, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole.toString()
}

export function convertToBaseMicros(
  quantity: unknown,
  unitCode: unknown,
  baseUnit: unknown,
  customFactorToBase?: string | null,
): bigint {
  const normalizedUnit = normalizeUnitCode(unitCode)
  const normalizedBase = normalizeUnitCode(baseUnit)
  const quantityMicros = parseQuantityMicros(quantity)

  let factorToBaseMicros: bigint
  if (normalizedUnit === normalizedBase) {
    factorToBaseMicros = MICRO
  } else {
    const source = STANDARD_UNITS[normalizedUnit]
    const base = STANDARD_UNITS[normalizedBase]
    if (source && base) {
      if (source.dimension !== base.dimension) {
        throw new BadRequestException('Inventory units are not compatible')
      }
      factorToBaseMicros = (source.toCanonical * MICRO) / base.toCanonical
    } else if (customFactorToBase) {
      if (!base || base.dimension !== 'count' || !['box', 'carton'].includes(normalizedUnit)) {
        throw new BadRequestException('Inventory units are not compatible')
      }
      factorToBaseMicros = parseQuantityMicros(customFactorToBase)
    } else {
      throw new BadRequestException('Inventory units are not compatible')
    }
  }

  const converted = quantityMicros * factorToBaseMicros
  if (converted % MICRO !== 0n) {
    throw new BadRequestException('Converted quantity exceeds supported precision')
  }
  return converted / MICRO
}

export function normalizeUnitCode(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[a-z][a-z0-9_-]{0,23}$/i.test(value.trim())
  ) {
    throw new BadRequestException('Invalid inventory unit')
  }
  const unit = value.trim().toLowerCase()
  if (unit === 'pcs' || unit === 'pieces') return 'piece'
  if (unit === 'liter' || unit === 'litre') return 'l'
  return unit
}

export function isBaseUnit(value: unknown): value is 'g' | 'ml' | 'piece' {
  return value === 'g' || value === 'ml' || value === 'piece'
}
