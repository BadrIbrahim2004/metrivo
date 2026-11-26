import type { Prisma } from '@prisma/client'

const DIGIT_TRANSLATION: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
}

export function normalizeCustomerName(name: string): string {
  return name.trim().toLocaleLowerCase()
}

export function normalizeCustomerPhone(phone: string): string {
  return [...phone.trim()]
    .map((character) => DIGIT_TRANSLATION[character] ?? character)
    .join('')
    .replace(/\D/g, '')
}

export async function lockCustomerIdentity(
  tx: Prisma.TransactionClient,
  tenantId: string,
  name: string,
  phone: string | null,
): Promise<void> {
  const keys = [
    `customer-name:${normalizeCustomerName(name)}`,
    ...(phone ? [`customer-phone:${normalizeCustomerPhone(phone)}`] : []),
  ].sort()

  for (const key of keys) {
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(
        hashtext(${tenantId}),
        hashtext(${key})
      )::text
    `
  }
}
