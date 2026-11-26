import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { AppTranslations } from '../../i18n'
import type { Language, PageSession } from '../../types'
import { authedFetch, authedPost } from '../../app/usePageSession'
import './tenant-staff.css'

interface TenantStaffPageProps {
  t: AppTranslations
  language: Language
  sessionToken: string
  tenantId: string
  branches: PageSession['workspaces']
  onSessionExpired: () => void
  onExit: () => void
}

interface StaffMember {
  membershipId: string
  userId: string
  username: string
  email: string
  name: string | null
  roleName: string
  branchIds: string[]
  branchNames: string[]
  permissionKeys: string[]
  canEditCredentials: boolean
}

interface PermissionOption {
  key: string
  description: string
}

interface StaffForm {
  username: string
  email: string
  name: string
  roleName: string
  password: string
  branchIds: string[]
  permissionKeys: string[]
}

const EMPTY_FORM: StaffForm = {
  username: '',
  email: '',
  name: '',
  roleName: '',
  password: '',
  branchIds: [],
  permissionKeys: [],
}

const PERMISSION_GROUPS: Record<string, { ar: string; en: string }> = {
  sales: { ar: 'الكاشير والمبيعات', en: 'Cashier & sales' },
  products: { ar: 'الأصناف', en: 'Products' },
  inventory: { ar: 'المخزون', en: 'Inventory' },
  customers: { ar: 'العملاء', en: 'Customers' },
  suppliers: { ar: 'الموردون', en: 'Suppliers' },
  purchases: { ar: 'المشتريات', en: 'Purchases' },
  cash: { ar: 'الخزنة والورديات', en: 'Cash & shifts' },
  expenses: { ar: 'المصروفات', en: 'Expenses' },
  recipes: { ar: 'الوصفات والإنتاج', en: 'Recipes & production' },
  reports: { ar: 'التقارير', en: 'Reports' },
  team: { ar: 'إدارة الموظفين', en: 'Staff management' },
}

const PERMISSION_LABELS: Record<string, { ar: string; en: string }> = {
  'sales.create': { ar: 'إنشاء عملية بيع', en: 'Create sales' },
  'sales.read': { ar: 'عرض المبيعات', en: 'View sales' },
  'sales.return': { ar: 'إرجاع المبيعات', en: 'Return sales' },
  'catalog.products.read': { ar: 'عرض الأصناف', en: 'View products' },
  'catalog.products.manage': { ar: 'إضافة وتعديل الأصناف', en: 'Add and edit products' },
  'inventory.read': { ar: 'عرض المخزون', en: 'View inventory' },
  'inventory.adjust': { ar: 'تعديل المخزون', en: 'Adjust inventory' },
  'inventory.count.manage': { ar: 'إنشاء ومراجعة الجرد', en: 'Create and review stock counts' },
  'inventory.count.approve': { ar: 'اعتماد تسويات الجرد', en: 'Approve stock count adjustments' },
  'inventory.transfer': { ar: 'نقل المخزون بين الفروع', en: 'Transfer stock between branches' },
  'inventory.waste': { ar: 'تسجيل الهالك', en: 'Record waste' },
  'customers.read': { ar: 'عرض العملاء', en: 'View customers' },
  'customers.manage': { ar: 'إضافة وتعديل العملاء', en: 'Manage customers' },
  'suppliers.read': { ar: 'عرض الموردين', en: 'View suppliers' },
  'suppliers.manage': { ar: 'إضافة وتعديل الموردين', en: 'Manage suppliers' },
  'purchases.read': { ar: 'عرض المشتريات', en: 'View purchases' },
  'purchases.create': { ar: 'إنشاء مشتريات', en: 'Create purchases' },
  'purchases.receive': { ar: 'استلام المشتريات', en: 'Receive purchases' },
  'purchases.cancel': { ar: 'إلغاء المشتريات', en: 'Cancel purchases' },
  'purchases.pay': { ar: 'تسجيل مدفوعات الموردين', en: 'Record supplier payments' },
  'cash.read': { ar: 'عرض الخزنة والورديات', en: 'View cash and shifts' },
  'cash.manage': { ar: 'إدارة الخزنة والورديات', en: 'Manage cash and shifts' },
  'refunds.settle': { ar: 'تسوية المبالغ المستردة', en: 'Settle refunds' },
  'expenses.read': { ar: 'عرض المصروفات', en: 'View expenses' },
  'expenses.manage': { ar: 'إضافة وإلغاء المصروفات', en: 'Manage expenses' },
  'recipes.read': { ar: 'عرض الوصفات', en: 'View recipes' },
  'recipes.manage': { ar: 'إدارة الوصفات والإنتاج', en: 'Manage recipes and production' },
  'reports.read': { ar: 'عرض التقارير', en: 'View reports' },
  'tenant.members.manage': { ar: 'إدارة صلاحيات الفروع', en: 'Manage branch access' },
}

function getGroupKey(permissionKey: string): string {
  if (permissionKey.startsWith('catalog.products.')) return 'products'
  if (permissionKey.startsWith('refunds.')) return 'cash'
  if (permissionKey.startsWith('tenant.')) return 'team'
  return permissionKey.split('.')[0] ?? 'other'
}

function permissionLabel(permission: PermissionOption, language: Language): string {
  return PERMISSION_LABELS[permission.key]?.[language] ?? permission.description
}

export default function TenantStaffPage({
  t,
  language,
  sessionToken,
  tenantId,
  branches,
  onSessionExpired,
  onExit,
}: TenantStaffPageProps) {
  const apiPath = `/api/tenants/${encodeURIComponent(tenantId)}/staff`
  const [staff, setStaff] = useState<StaffMember[]>([])
  const [permissions, setPermissions] = useState<PermissionOption[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState<StaffMember | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<StaffForm>(EMPTY_FORM)

  const permissionGroups = useMemo(() => {
    const groups = new Map<string, PermissionOption[]>()
    for (const permission of permissions) {
      const key = getGroupKey(permission.key)
      const current = groups.get(key) ?? []
      current.push(permission)
      groups.set(key, current)
    }
    return [...groups.entries()]
  }, [permissions])

  const fetchData = useCallback(async () => {
    const [staffResult, permissionResult] = await Promise.all([
      authedFetch<StaffMember[]>(apiPath, sessionToken, onSessionExpired),
      authedFetch<PermissionOption[]>(
        `${apiPath}/permissions`,
        sessionToken,
        onSessionExpired,
      ),
    ])
    return { staffResult, permissionResult }
  }, [apiPath, sessionToken, onSessionExpired])

  const loadData = useCallback(async () => {
    const { staffResult, permissionResult } = await fetchData()
    setStaff(staffResult)
    setPermissions(permissionResult)
  }, [fetchData])

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const { staffResult, permissionResult } = await fetchData()
        if (cancelled) return
        setStaff(staffResult)
        setPermissions(permissionResult)
      } catch {
        if (!cancelled) setError(t.ui.staffLoadFailed)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [fetchData, t.ui.staffLoadFailed])

  function startCreate() {
    setEditing(null)
    setFormOpen(true)
    setForm({
      ...EMPTY_FORM,
      branchIds: branches.length === 1 ? [branches[0].branchId] : [],
    })
    setError('')
    setNotice('')
  }

  function startEdit(member: StaffMember) {
    setEditing(member)
    setFormOpen(true)
    setForm({
      username: member.username,
      email: member.email,
      name: member.name ?? '',
      roleName: member.roleName,
      password: '',
      branchIds: member.branchIds,
      permissionKeys: member.permissionKeys,
    })
    setError('')
    setNotice('')
  }

  function toggleValue(
    current: string[],
    value: string,
    checked: boolean,
  ): string[] {
    if (checked) return current.includes(value) ? current : [...current, value]
    return current.filter((item) => item !== value)
  }

  async function saveStaff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (form.branchIds.length === 0) {
      setError(t.ui.staffBranchRequired)
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const payload = {
        username: form.username.trim().toLowerCase(),
        email: form.email.trim(),
        name: form.name.trim(),
        roleName: form.roleName.trim(),
        branchIds: form.branchIds,
        permissionKeys: form.permissionKeys,
        ...(form.password ? { password: form.password } : {}),
      }
      if (editing) {
        await authedFetch<{ updated: true }>(
          `${apiPath}/${encodeURIComponent(editing.membershipId)}`,
          sessionToken,
          onSessionExpired,
          { method: 'PUT', body: JSON.stringify(payload) },
        )
      } else {
        if (form.password.length < 6) {
          setError(t.ui.staffPasswordTooShort)
          return
        }
        await authedPost<{ membershipId: string }>(
          apiPath,
          sessionToken,
          onSessionExpired,
          { body: JSON.stringify(payload) },
        )
      }
      await loadData()
      setEditing(null)
      setFormOpen(false)
      setForm(EMPTY_FORM)
      setNotice(editing ? t.ui.staffSaved : t.ui.staffCreated)
    } catch (saveError) {
      setError(
        saveError instanceof Error && saveError.message === 'conflict-shift'
          ? t.ui.staffIdentityConflict
          : t.ui.staffSaveFailed,
      )
    } finally {
      setSaving(false)
    }
  }

  async function removeStaff(member: StaffMember) {
    if (!window.confirm(t.ui.staffDeleteConfirm.replace('{name}', member.name ?? member.username))) {
      return
    }
    setError('')
    setNotice('')
    try {
      await authedFetch<{ removed: true }>(
        `${apiPath}/${encodeURIComponent(member.membershipId)}`,
        sessionToken,
        onSessionExpired,
        { method: 'DELETE' },
      )
      await loadData()
      setNotice(t.ui.staffRemoved)
    } catch {
      setError(t.ui.staffRemoveFailed)
    }
  }

  return (
    <section
      className="tenant-staff-page"
      dir={language === 'ar' ? 'rtl' : 'ltr'}
      lang={language}
    >
      <header className="shift-head">
        <button type="button" className="module-back" onClick={onExit}>
          {t.ui.staffBackBtn}
        </button>
        <strong>{t.ui.staffPageTitle}</strong>
        <button type="button" className="module-logout" onClick={onSessionExpired}>
          {t.productManagement.logout}
        </button>
      </header>

      <main className="tenant-staff-content">
        {error && <p className="product-error" role="alert">{error}</p>}
        {notice && <p className="product-success" role="status">{notice}</p>}

        {formOpen ? (
          <section className="tenant-staff-card">
            <h1>{editing ? t.ui.staffEditTitle : t.ui.staffCreateTitle}</h1>
            <p className="settings-hint">{t.ui.staffFormHint}</p>
            <form className="tenant-staff-form" onSubmit={(event) => void saveStaff(event)}>
              <label>
                {t.ui.staffNameLabel}
                <input
                  required
                  maxLength={100}
                  value={form.name}
                  disabled={Boolean(editing && !editing.canEditCredentials)}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </label>
              <label>
                {t.ui.staffUsernameLabel}
                <input
                  required
                  minLength={3}
                  maxLength={32}
                  pattern="[A-Za-z0-9._-]+"
                  autoCapitalize="none"
                  dir="ltr"
                  value={form.username}
                  disabled={Boolean(editing && !editing.canEditCredentials)}
                  onChange={(event) => setForm({ ...form, username: event.target.value })}
                />
              </label>
              <label>
                {t.ui.staffEmailLabel}
                <input
                  type="email"
                  required
                  maxLength={254}
                  dir="ltr"
                  value={form.email}
                  disabled={Boolean(editing && !editing.canEditCredentials)}
                  onChange={(event) => setForm({ ...form, email: event.target.value })}
                />
              </label>
              <label>
                {t.ui.staffRoleLabel}
                <input
                  required
                  minLength={2}
                  maxLength={80}
                  value={form.roleName}
                  onChange={(event) => setForm({ ...form, roleName: event.target.value })}
                />
              </label>
              <label>
                {editing ? t.ui.staffResetPasswordLabel : t.ui.staffPasswordLabel}
                <input
                  type="password"
                  minLength={6}
                  maxLength={128}
                  required={!editing}
                  autoComplete="new-password"
                  value={form.password}
                  disabled={Boolean(editing && !editing.canEditCredentials)}
                  onChange={(event) => setForm({ ...form, password: event.target.value })}
                />
                <small className="settings-hint">{t.ui.staffPasswordHint}</small>
              </label>
              {editing && !editing.canEditCredentials && (
                <p className="staff-warning">{t.ui.staffSharedAccountHint}</p>
              )}

              <fieldset className="staff-option-group">
                <legend>{t.ui.staffBranchesTitle}</legend>
                <p className="settings-hint">{t.ui.staffBranchesHint}</p>
                <div className="staff-option-grid">
                  {branches.map((branch) => (
                    <label key={branch.branchId} className="staff-option">
                      <input
                        type="checkbox"
                        checked={form.branchIds.includes(branch.branchId)}
                        onChange={(event) => setForm({
                          ...form,
                          branchIds: toggleValue(
                            form.branchIds,
                            branch.branchId,
                            event.target.checked,
                          ),
                        })}
                      />
                      <span>{branch.tenantName} — {branch.branchName}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <fieldset className="staff-option-group">
                <legend>{t.ui.staffPermissionsTitle}</legend>
                <p className="settings-hint">{t.ui.staffPermissionsHint}</p>
                <div className="staff-permission-groups">
                  {permissionGroups.map(([group, groupPermissions]) => (
                    <section key={group} className="staff-permission-group">
                      <h2>
                        {PERMISSION_GROUPS[group]?.[language] ?? group}
                      </h2>
                      {groupPermissions.map((permission) => (
                        <label key={permission.key} className="staff-option">
                          <input
                            type="checkbox"
                            checked={form.permissionKeys.includes(permission.key)}
                            onChange={(event) => setForm({
                              ...form,
                              permissionKeys: toggleValue(
                                form.permissionKeys,
                                permission.key,
                                event.target.checked,
                              ),
                            })}
                          />
                          <span>{permissionLabel(permission, language)}</span>
                        </label>
                      ))}
                    </section>
                  ))}
                </div>
              </fieldset>

              <div className="staff-form-actions">
                <button type="button" className="staff-secondary" onClick={() => {
                  setEditing(null)
                  setFormOpen(false)
                  setForm(EMPTY_FORM)
                }}>
                  {t.ui.staffCancelBtn}
                </button>
                <button type="submit" className="settings-confirm" disabled={saving}>
                  {saving ? t.productManagement.loading : t.ui.staffSaveBtn}
                </button>
              </div>
            </form>
          </section>
        ) : (
          <section className="tenant-staff-card">
            <div className="tenant-staff-heading">
              <div>
                <h1>{t.ui.staffPageTitle}</h1>
                <p className="settings-hint">{t.ui.staffPageHint}</p>
              </div>
              <button type="button" className="settings-confirm" onClick={startCreate}>
                {t.ui.staffAddBtn}
              </button>
            </div>
            {loading ? (
              <p className="muted-note">{t.productManagement.loading}</p>
            ) : staff.length === 0 ? (
              <p className="muted-note">{t.ui.staffEmpty}</p>
            ) : (
              <div className="tenant-staff-list">
                {staff.map((member) => (
                  <article key={member.membershipId} className="tenant-staff-member">
                    <div className="staff-member-heading">
                      <div>
                        <h2>{member.name || member.username}</h2>
                        <p>{member.roleName}</p>
                      </div>
                      <div className="staff-member-actions">
                        <button type="button" className="staff-secondary"
                          onClick={() => startEdit(member)}>
                          {t.ui.staffEditBtn}
                        </button>
                        <button type="button" className="staff-danger"
                          onClick={() => void removeStaff(member)}>
                          {t.ui.staffDeleteBtn}
                        </button>
                      </div>
                    </div>
                    <p className="staff-identity" dir="ltr">
                      @{member.username} · {member.email}
                    </p>
                    <p className="staff-member-scope">
                      {t.ui.staffBranchesTitle}: {
                        member.branchNames.join(language === 'ar' ? '، ' : ', ')
                      }
                    </p>
                    <p className="staff-member-scope">
                      {t.ui.staffPermissionsTitle}: {member.permissionKeys.length}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}
      </main>
    </section>
  )
}
