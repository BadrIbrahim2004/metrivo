const PERMISSION_MODULE_PREFIXES: ReadonlyArray<{
  moduleKey: string
  prefixes: readonly string[]
}> = [
  { moduleKey: 'cashier', prefixes: ['sales.', 'cash.', 'refunds.'] },
  {
    moduleKey: 'inventory',
    prefixes: ['catalog.products.', 'inventory.', 'suppliers.', 'purchases.', 'recipes.'],
  },
  { moduleKey: 'customers', prefixes: ['customers.'] },
  { moduleKey: 'reports', prefixes: ['expenses.', 'reports.'] },
  { moduleKey: 'staff', prefixes: ['tenant.members.'] },
]

export function featureModuleForPermission(permissionKey: string): string | null {
  return PERMISSION_MODULE_PREFIXES.find(({ prefixes }) =>
    prefixes.some((prefix) => permissionKey.startsWith(prefix)),
  )?.moduleKey ?? null
}
