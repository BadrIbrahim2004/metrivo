import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  BadgePercent,
  Boxes,
  Building2,
  CalendarClock,
  Check,
  Clock3,
  CreditCard,
  Gauge,
  Layers3,
  PackageCheck,
  Pencil,
  Plus,
  Search,
  Store,
  UsersRound,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { AppTranslations } from '../../i18n'
import { numberLocale } from '../../i18n/numbers'
import type { Language } from '../../types'
import { authedFetch } from '../../app/usePageSession'
import './platform.css'

type PlanPeriod = 'MONTHLY' | 'ANNUAL' | 'LIFETIME'
type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'CANCELLED' | 'NONE'
type Section = 'overview' | 'shops' | 'packages' | 'modules'

interface PlanRow {
  id: string
  name: string
  period: PlanPeriod
  price: string
  trialDays: number
  discountPercent: string
  promotionEndsAt: string | null
  moduleKeys: string[]
  isActive: boolean
}

interface ModuleRow {
  key: string
  name: string
  description: string
  monthlyPrice: string
  annualPrice: string
  lifetimePrice: string
  isActive: boolean
  isAvailable: boolean
}

interface ShopRow {
  tenantId: string
  tenantName: string
  branchCount: number
  createdAt: string
  planId: string | null
  planName: string | null
  period: PlanPeriod | null
  priceSnapshot: string | null
  status: SubscriptionStatus
  trialEndsAt: string | null
  currentPeriodEnd: string | null
  moduleKeys: string[]
}

interface OnboardingResult {
  tenantId: string
  branchId: string
  ownerEmail: string
  ownerUsername: string
  trialDays: number | null
  subscriptionStatus: 'TRIAL' | 'NONE'
}

interface PlatformPageProps {
  t: AppTranslations
  language: Language
  sessionToken: string
  onSessionExpired: () => void
}

interface PlanDraft {
  id?: string
  name: string
  period: PlanPeriod
  price: string
  trialDays: string
  discountPercent: string
  promotionEndsAt: string
  moduleKeys: string[]
  isActive: boolean
}

interface ShopDraft {
  tenantName: string
  branchName: string
  ownerEmail: string
  ownerUsername: string
  ownerPassword: string
  trialDays: string
  moduleKeys: string[]
}

interface SubscriptionDraft {
  shop: ShopRow
  planId: string
  moduleKeys: string[]
  customPrice: string
  startTrial: boolean
  renew: boolean
}

const EMPTY_PLAN: PlanDraft = {
  name: '',
  period: 'MONTHLY',
  price: '',
  trialDays: '0',
  discountPercent: '0',
  promotionEndsAt: '',
  moduleKeys: ['cashier'],
  isActive: true,
}

const EMPTY_SHOP: ShopDraft = {
  tenantName: '',
  branchName: '',
  ownerEmail: '',
  ownerUsername: '',
  ownerPassword: '',
  trialDays: '14',
  moduleKeys: ['cashier'],
}

const STATUS_LABELS: Record<SubscriptionStatus, 'trial' | 'active' | 'expired' | 'suspended' | 'cancelled' | 'none'> = {
  TRIAL: 'trial',
  ACTIVE: 'active',
  EXPIRED: 'expired',
  SUSPENDED: 'suspended',
  CANCELLED: 'cancelled',
  NONE: 'none',
}

const MODULE_NAMES: Record<string, 'moduleCashier' | 'moduleInventory' | 'moduleCustomers' | 'moduleReports' | 'moduleStaff' | 'modulePayroll'> = {
  cashier: 'moduleCashier',
  inventory: 'moduleInventory',
  customers: 'moduleCustomers',
  reports: 'moduleReports',
  staff: 'moduleStaff',
  payroll: 'modulePayroll',
}

const MODULE_ICONS: Record<string, LucideIcon> = {
  cashier: CreditCard,
  inventory: Boxes,
  customers: UsersRound,
  reports: Gauge,
  staff: UsersRound,
  payroll: CreditCard,
}

async function apiRequest<T>(
  path: string,
  token: string,
  onSessionExpired: () => void,
  init?: RequestInit,
): Promise<T> {
  return authedFetch<T>(path, token, onSessionExpired, init)
}

function money(value: string | null | undefined, language: Language): string {
  if (value === null || value === undefined || value === '') return '—'
  return new Intl.NumberFormat(numberLocale(language), {
    style: 'currency',
    currency: 'EGP',
    maximumFractionDigits: 2,
  }).format(Number(value))
}

function formatDate(value: string | null, language: Language): string {
  if (!value) return ''
  return new Intl.DateTimeFormat(numberLocale(language), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(value))
}

function dateUntil(shop: ShopRow): string | null {
  if (shop.period === 'LIFETIME' && shop.status === 'ACTIVE') return null
  return shop.status === 'TRIAL' ? shop.trialEndsAt : shop.currentPeriodEnd
}

function moduleName(moduleKey: string, t: AppTranslations): string {
  const translationKey = MODULE_NAMES[moduleKey]
  return translationKey ? t.platform[translationKey] : moduleKey
}

function periodName(period: PlanPeriod, t: AppTranslations['platform']): string {
  if (period === 'MONTHLY') return t.monthly
  if (period === 'ANNUAL') return t.annual
  return t.lifetime
}

function onboardingErrorMessage(error: unknown, t: AppTranslations): string {
  const message = error instanceof Error ? error.message : ''
  if (message.includes('An account already exists with this email or username')) {
    return t.onboarding.ownerIdentityExists
  }
  if (message.includes('A tenant with this name already exists')) {
    return t.onboarding.tenantNameExists
  }
  if (message.includes('feature modules are unavailable')) {
    return t.onboarding.modulesUnavailable
  }
  if (message.includes('platform owner required')) {
    return t.onboarding.ownerPermissionRequired
  }
  return t.platform.requestFailed
}

export default function PlatformPage({
  t,
  language,
  sessionToken,
  onSessionExpired,
}: PlatformPageProps) {
  const copy = t.platform
  const [section, setSection] = useState<Section>('overview')
  const [plans, setPlans] = useState<PlanRow[]>([])
  const [shops, setShops] = useState<ShopRow[]>([])
  const [modules, setModules] = useState<ModuleRow[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [planDraft, setPlanDraft] = useState<PlanDraft | null>(null)
  const [shopDraft, setShopDraft] = useState<ShopDraft | null>(null)
  const [subscriptionDraft, setSubscriptionDraft] = useState<SubscriptionDraft | null>(null)
  const [onboardingResult, setOnboardingResult] = useState<OnboardingResult | null>(null)
  const [moduleDrafts, setModuleDrafts] = useState<Record<string, {
    monthlyPrice: string
    annualPrice: string
    lifetimePrice: string
    isActive: boolean
  }>>({})

  const loadState = useCallback(async () => {
    if (!sessionToken) return
    setLoading(true)
    setError('')
    try {
      const [planList, shopList, moduleList] = await Promise.all([
        apiRequest<PlanRow[]>('/api/platform/subscriptions/plans', sessionToken, onSessionExpired),
        apiRequest<ShopRow[]>('/api/platform/subscriptions/tenants', sessionToken, onSessionExpired),
        apiRequest<ModuleRow[]>('/api/platform/subscriptions/modules', sessionToken, onSessionExpired),
      ])
      setPlans(planList)
      setShops(shopList)
      setModules(moduleList)
      setModuleDrafts(Object.fromEntries(moduleList.map((module) => [
        module.key,
        {
          monthlyPrice: module.monthlyPrice,
          annualPrice: module.annualPrice,
          lifetimePrice: module.lifetimePrice,
          isActive: module.isActive,
        },
      ])))
    } catch {
      setError(copy.requestFailed)
    } finally {
      setLoading(false)
    }
  }, [sessionToken, onSessionExpired, copy.requestFailed])

  useEffect(() => {
    void loadState()
  }, [loadState])

  const activeShops = shops.filter((shop) => shop.status === 'ACTIVE')
  const trialShops = shops.filter((shop) => shop.status === 'TRIAL')
  const expiringShops = useMemo(() => {
    const now = Date.now()
    const horizon = now + 14 * 24 * 60 * 60 * 1000
    return shops
      .filter((shop) => shop.status === 'ACTIVE' || shop.status === 'TRIAL')
      .filter((shop) => {
        const date = dateUntil(shop)
        if (!date) return false
        const end = new Date(date).getTime()
        return end >= now && end <= horizon
      })
      .sort((left, right) =>
        new Date(dateUntil(left) ?? 0).getTime() - new Date(dateUntil(right) ?? 0).getTime(),
      )
  }, [shops])
  const monthlyCount = shops.filter((shop) =>
    (shop.status === 'ACTIVE' || shop.status === 'TRIAL') && shop.period === 'MONTHLY',
  ).length
  const annualCount = shops.filter((shop) =>
    (shop.status === 'ACTIVE' || shop.status === 'TRIAL') && shop.period === 'ANNUAL',
  ).length
  const lifetimeCount = shops.filter((shop) =>
    shop.status === 'ACTIVE' && shop.period === 'LIFETIME',
  ).length
  const filteredShops = shops.filter((shop) =>
    `${shop.tenantName} ${shop.planName ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()),
  )
  function showNotice(message: string) {
    setNotice(message)
    window.setTimeout(() => setNotice(''), 3500)
  }

  function toggleModule(keys: string[], key: string): string[] {
    return keys.includes(key)
      ? keys.filter((item) => item !== key)
      : [...keys, key]
  }

  async function createShop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!shopDraft || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await apiRequest<OnboardingResult>(
        '/api/platform/tenants',
        sessionToken,
        onSessionExpired,
        {
          method: 'POST',
          body: JSON.stringify({
            tenantName: shopDraft.tenantName.trim(),
            branchName: shopDraft.branchName.trim(),
            ownerEmail: shopDraft.ownerEmail.trim(),
            ownerUsername: shopDraft.ownerUsername.trim(),
            ownerPassword: shopDraft.ownerPassword,
            trialDays: Number(shopDraft.trialDays),
            moduleKeys: shopDraft.moduleKeys,
          }),
        },
      )
      setShopDraft(null)
      setOnboardingResult(result)
      await loadState()
      showNotice(t.onboarding.tenantCreated)
    } catch (error) {
      setError(onboardingErrorMessage(error, t))
    } finally {
      setBusy(false)
    }
  }

  function openNewPlan() {
    setPlanDraft({ ...EMPTY_PLAN, moduleKeys: ['cashier'] })
  }

  function openEditPlan(plan: PlanRow) {
    setPlanDraft({
      id: plan.id,
      name: plan.name,
      period: plan.period,
      price: plan.price,
      trialDays: String(plan.trialDays),
      discountPercent: plan.discountPercent,
      promotionEndsAt: plan.promotionEndsAt?.slice(0, 10) ?? '',
      moduleKeys: plan.moduleKeys,
      isActive: plan.isActive,
    })
  }

  async function savePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!planDraft || busy) return
    if (planDraft.moduleKeys.length === 0) {
      setError(copy.selectModule)
      return
    }
    setBusy(true)
    setError('')
    try {
      const payload = {
        name: planDraft.name.trim(),
        period: planDraft.period,
        price: planDraft.price,
        trialDays: Number(planDraft.trialDays),
        discountPercent: Number(planDraft.discountPercent),
        promotionEndsAt: planDraft.promotionEndsAt
          ? new Date(`${planDraft.promotionEndsAt}T23:59:59`).toISOString()
          : null,
        moduleKeys: planDraft.moduleKeys,
        isActive: planDraft.isActive,
      }
      if (planDraft.id) {
        await apiRequest(
          `/api/platform/subscriptions/plans/${encodeURIComponent(planDraft.id)}`,
          sessionToken,
          onSessionExpired,
          { method: 'PUT', body: JSON.stringify(payload) },
        )
        showNotice(copy.planUpdated)
      } else {
        await apiRequest(
          '/api/platform/subscriptions/plans',
          sessionToken,
          onSessionExpired,
          { method: 'POST', body: JSON.stringify(payload) },
        )
        showNotice(copy.planCreated)
      }
      setPlanDraft(null)
      await loadState()
    } catch {
      setError(copy.requestFailed)
    } finally {
      setBusy(false)
    }
  }

  function openSubscription(shop: ShopRow) {
    const plan = plans.find((item) => item.id === shop.planId && item.isActive)
      ?? plans.find((item) => item.isActive)
    setSubscriptionDraft({
      shop,
      planId: plan?.id ?? '',
      moduleKeys: shop.moduleKeys.length > 0
        ? shop.moduleKeys
        : plan?.moduleKeys ?? ['cashier'],
      customPrice: '',
      startTrial: shop.status === 'TRIAL',
      renew: shop.status === 'ACTIVE' || shop.status === 'EXPIRED',
    })
  }

  async function saveSubscription(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!subscriptionDraft || busy) return
    if (subscriptionDraft.moduleKeys.length === 0) {
      setError(copy.selectModule)
      return
    }
    setBusy(true)
    setError('')
    try {
      await apiRequest(
        `/api/platform/subscriptions/tenants/${encodeURIComponent(subscriptionDraft.shop.tenantId)}/assign`,
        sessionToken,
        onSessionExpired,
        {
          method: 'POST',
          body: JSON.stringify({
            planId: subscriptionDraft.planId,
            moduleKeys: subscriptionDraft.moduleKeys,
            customPrice: subscriptionDraft.customPrice.trim() || undefined,
            startTrial: subscriptionDraft.startTrial,
            renew: subscriptionDraft.renew,
          }),
        },
      )
      setSubscriptionDraft(null)
      await loadState()
      showNotice(copy.subscriptionAssigned)
    } catch {
      setError(copy.requestFailed)
    } finally {
      setBusy(false)
    }
  }

  async function changeState(shop: ShopRow, action: 'SUSPEND' | 'RESUME' | 'CANCEL') {
    if (busy) return
    if (action === 'CANCEL' && !window.confirm(copy.confirmCancel)) return
    setBusy(true)
    setError('')
    try {
      await apiRequest(
        `/api/platform/subscriptions/tenants/${encodeURIComponent(shop.tenantId)}/action`,
        sessionToken,
        onSessionExpired,
        { method: 'POST', body: JSON.stringify({ action }) },
      )
      await loadState()
      showNotice(copy.stateChanged)
    } catch {
      setError(copy.requestFailed)
    } finally {
      setBusy(false)
    }
  }

  async function saveModule(module: ModuleRow) {
    const draft = moduleDrafts[module.key]
    if (!draft || busy) return
    setBusy(true)
    setError('')
    try {
      await apiRequest(
        `/api/platform/subscriptions/modules/${encodeURIComponent(module.key)}`,
        sessionToken,
        onSessionExpired,
        { method: 'PATCH', body: JSON.stringify(draft) },
      )
      await loadState()
      showNotice(copy.moduleUpdated)
    } catch {
      setError(copy.requestFailed)
    } finally {
      setBusy(false)
    }
  }

  const navItems: Array<{ key: Section; label: string; icon: LucideIcon }> = [
    { key: 'overview', label: copy.overview, icon: Gauge },
    { key: 'shops', label: copy.shops, icon: Store },
    { key: 'packages', label: copy.packages, icon: Layers3 },
    { key: 'modules', label: copy.modulePrices, icon: Boxes },
  ]

  const heading = {
    overview: [copy.overviewTitle, copy.overviewSubtitle],
    shops: [copy.shopsTitle, copy.shopsSubtitle],
    packages: [copy.packagesTitle, copy.packagesSubtitle],
    modules: [copy.modulePrices, copy.modulesSubtitle],
  }[section]

  return (
    <section className="platform-page">
      <header className="platform-hero">
        <div className="platform-hero-copy">
          <span className="platform-eyebrow">{copy.ownerConsole}</span>
          <h1>{copy.title}</h1>
          <p>{copy.subtitle}</p>
        </div>
        <div className="platform-hero-actions">
          <span className="platform-owner-pill"><Check size={16} /> {copy.ownerRole}</span>
          <button type="button" className="platform-button platform-button-light"
            onClick={() => setShopDraft({ ...EMPTY_SHOP, moduleKeys: ['cashier'] })}>
            <Plus size={18} /> {copy.addShop}
          </button>
        </div>
      </header>

      <nav className="platform-nav" aria-label={copy.ownerConsole}>
        {navItems.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button"
            className={section === key ? 'platform-nav-item is-active' : 'platform-nav-item'}
            onClick={() => setSection(key)}>
            <Icon size={18} /> <span>{label}</span>
          </button>
        ))}
        <button type="button" className="platform-logout"
          onClick={onSessionExpired}>{t.productManagement.logout}</button>
      </nav>

      <div className="platform-section-heading">
        <div>
          <h2>{heading[0]}</h2>
          <p>{heading[1]}</p>
        </div>
        {section === 'packages' && (
          <button type="button" className="platform-button platform-button-primary" onClick={openNewPlan}>
            <Plus size={17} /> {copy.newPackage}
          </button>
        )}
        {section === 'shops' && (
          <button type="button" className="platform-button platform-button-primary"
            onClick={() => setShopDraft({ ...EMPTY_SHOP, moduleKeys: ['cashier'] })}>
            <Plus size={17} /> {copy.addShop}
          </button>
        )}
      </div>

      {error && <p className="platform-alert platform-alert-error" role="alert">{error}</p>}
      {notice && <p className="platform-alert platform-alert-success" role="status">{notice}</p>}
      {loading ? (
        <div className="platform-loading" role="status">{copy.loading}</div>
      ) : (
        <>
          {section === 'overview' && (
            <div className="platform-overview">
              <div className="platform-stats-grid">
                <StatCard icon={Store} label={copy.totalShops} value={shops.length} accent="green" />
                <StatCard icon={PackageCheck} label={copy.activeShops} value={activeShops.length} accent="blue" />
                <StatCard icon={CalendarClock} label={copy.expiringSoon} value={expiringShops.length} accent="amber" />
                <StatCard icon={Clock3} label={copy.trialShops} value={trialShops.length} accent="purple" />
              </div>

              <div className="platform-period-grid">
                <PeriodCard icon={CreditCard} label={copy.monthlySubscriptions} value={monthlyCount} period={copy.monthly} />
                <PeriodCard icon={CalendarClock} label={copy.annualSubscriptions} value={annualCount} period={copy.annual} />
                <PeriodCard icon={BadgePercent} label={copy.lifetimeSubscriptions} value={lifetimeCount} period={copy.lifetime} />
              </div>

              <div className="platform-overview-grid">
                <section className="platform-panel">
                  <PanelHeading icon={CalendarClock} title={copy.expiringTitle}
                    caption={copy.expiringHint} />
                  {expiringShops.length === 0 ? (
                    <EmptyState text={copy.noExpiring} />
                  ) : (
                    <div className="platform-expiring-list">
                      {expiringShops.slice(0, 5).map((shop) => (
                        <article key={shop.tenantId} className="platform-expiring-row">
                          <span className="platform-shop-avatar"><Store size={19} /></span>
                          <span className="platform-expiring-copy">
                            <strong>{shop.tenantName}</strong>
                            <small>{shop.planName || copy.noSubscription}</small>
                          </span>
                          <span className="platform-expiring-date">{formatDate(dateUntil(shop), language)}</span>
                          <button type="button" className="platform-icon-button"
                            aria-label={copy.manageSubscription}
                            onClick={() => openSubscription(shop)}>
                            <Pencil size={16} />
                          </button>
                        </article>
                      ))}
                    </div>
                  )}
                </section>

                <section className="platform-panel">
                  <PanelHeading icon={Building2} title={copy.recentShops}
                    caption={copy.recentShopsHint} />
                  {shops.length === 0 ? (
                    <EmptyState text={copy.noShops} action={copy.addFirstShop}
                      onAction={() => setShopDraft({ ...EMPTY_SHOP, moduleKeys: ['cashier'] })} />
                  ) : (
                    <div className="platform-expiring-list">
                      {shops.slice(0, 5).map((shop) => (
                        <article key={shop.tenantId} className="platform-expiring-row">
                          <span className="platform-shop-avatar"><Store size={19} /></span>
                          <span className="platform-expiring-copy">
                            <strong>{shop.tenantName}</strong>
                            <small>{shop.planName || copy.noSubscription} · {copy[STATUS_LABELS[shop.status]]}</small>
                          </span>
                          <span className="platform-status-dot" data-status={shop.status} />
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              <section className="platform-quick-actions">
                <button type="button" className="platform-quick-card"
                  onClick={() => setShopDraft({ ...EMPTY_SHOP, moduleKeys: ['cashier'] })}>
                  <span className="platform-quick-icon green"><Plus size={21} /></span>
                  <span><strong>{copy.addShop}</strong><small>{copy.addShopHint}</small></span>
                </button>
                <button type="button" className="platform-quick-card"
                  onClick={() => setSection('packages')}>
                  <span className="platform-quick-icon purple"><Layers3 size={21} /></span>
                  <span><strong>{copy.managePackages}</strong><small>{copy.managePackagesHint}</small></span>
                </button>
                <button type="button" className="platform-quick-card"
                  onClick={() => setSection('modules')}>
                  <span className="platform-quick-icon amber"><Boxes size={21} /></span>
                  <span><strong>{copy.modulePrices}</strong><small>{copy.modulePricesHint}</small></span>
                </button>
              </section>
            </div>
          )}

          {section === 'shops' && (
            <div className="platform-shops-view">
              <div className="platform-search">
                <Search size={18} />
                <input value={search} onChange={(event) => setSearch(event.target.value)}
                  placeholder={copy.searchShops} aria-label={copy.searchShops} />
                <span>{filteredShops.length} / {shops.length}</span>
              </div>
              {filteredShops.length === 0 ? (
                <EmptyState text={shops.length ? copy.noSearchResults : copy.noShops}
                  action={!shops.length ? copy.addFirstShop : undefined}
                  onAction={() => setShopDraft({ ...EMPTY_SHOP, moduleKeys: ['cashier'] })} />
              ) : (
                <div className="platform-shop-grid">
                  {filteredShops.map((shop) => (
                    <ShopCard key={shop.tenantId} shop={shop} t={t} language={language}
                      onManage={() => openSubscription(shop)}
                      onSuspend={() => void changeState(shop, 'SUSPEND')}
                      onResume={() => void changeState(shop, 'RESUME')}
                      onCancel={() => void changeState(shop, 'CANCEL')}
                      busy={busy} />
                  ))}
                </div>
              )}
            </div>
          )}

          {section === 'packages' && (
            plans.length === 0 ? (
              <EmptyState text={copy.noPlans} action={copy.createFirstPackage} onAction={openNewPlan} />
            ) : (
              <div className="platform-package-grid">
                {plans.map((plan) => (
                  <article key={plan.id} className={`platform-package-card${plan.isActive ? '' : ' is-inactive'}`}>
                    <div className="platform-package-top">
                      <span className="platform-package-icon"><Layers3 size={20} /></span>
                      <span className={`platform-plan-status${plan.isActive ? ' is-active' : ''}`}>
                        {plan.isActive ? copy.available : copy.inactive}
                      </span>
                    </div>
                    <h3>{plan.name}</h3>
                    <span className="platform-package-period">{periodName(plan.period, copy)}</span>
                    <div className="platform-package-price">
                      <strong>{money(plan.price, language)}</strong>
                      <span>{plan.period === 'LIFETIME' ? copy.oneTime : plan.period === 'MONTHLY' ? copy.perMonth : copy.perYear}</span>
                    </div>
                    {Number(plan.discountPercent) > 0 && (
                      <p className="platform-promo-line"><BadgePercent size={16} />
                        {copy.discount} {Number(plan.discountPercent)}%
                        {plan.promotionEndsAt && ` · ${copy.until} ${formatDate(plan.promotionEndsAt, language)}`}
                      </p>
                    )}
                    <div className="platform-module-chips">
                      {plan.moduleKeys.map((key) => <span key={key}>{moduleName(key, t)}</span>)}
                    </div>
                    <div className="platform-package-footer">
                      <span>{copy.trialDays}: {plan.trialDays}</span>
                      <button type="button" className="platform-button platform-button-outline"
                        onClick={() => openEditPlan(plan)}>
                        <Pencil size={15} /> {copy.editPackage}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )
          )}

          {section === 'modules' && (
            <div className="platform-module-grid">
              {modules.map((module) => {
                const Icon = MODULE_ICONS[module.key] ?? Boxes
                const draft = moduleDrafts[module.key]
                if (!draft) return null
                return (
                  <article key={module.key} className={`platform-module-card${module.isAvailable ? '' : ' is-coming-soon'}`}>
                    <div className="platform-module-heading">
                      <span className="platform-module-icon"><Icon size={21} /></span>
                      <div><h3>{moduleName(module.key, t)}</h3>
                        <p>{module.isAvailable ? copy.moduleEditableHint : copy.comingSoon}</p>
                      </div>
                      {!module.isAvailable && <span className="platform-coming-soon">{copy.comingSoon}</span>}
                    </div>
                    <div className="platform-module-prices">
                      <MoneyField label={copy.monthly} value={draft.monthlyPrice}
                        onChange={(value) => setModuleDrafts((current) => ({
                          ...current, [module.key]: { ...draft, monthlyPrice: value },
                        }))} />
                      <MoneyField label={copy.annual} value={draft.annualPrice}
                        onChange={(value) => setModuleDrafts((current) => ({
                          ...current, [module.key]: { ...draft, annualPrice: value },
                        }))} />
                      <MoneyField label={copy.lifetime} value={draft.lifetimePrice}
                        onChange={(value) => setModuleDrafts((current) => ({
                          ...current, [module.key]: { ...draft, lifetimePrice: value },
                        }))} />
                    </div>
                    <div className="platform-module-footer">
                      <label className="platform-toggle">
                        <input type="checkbox" checked={draft.isActive}
                          disabled={!module.isAvailable}
                          onChange={(event) => setModuleDrafts((current) => ({
                            ...current,
                            [module.key]: { ...draft, isActive: event.target.checked },
                          }))} />
                        <span>{copy.activeForSale}</span>
                      </label>
                      <button type="button" className="platform-button platform-button-outline"
                        disabled={busy} onClick={() => void saveModule(module)}>
                        {copy.savePrices}
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </>
      )}

      {shopDraft && (
        <Modal title={copy.addShop} onClose={() => setShopDraft(null)}>
          <form className="platform-form" onSubmit={(event) => void createShop(event)}>
            <div className="platform-form-grid">
              <label>{t.onboarding.tenantName}
                <input required maxLength={200} value={shopDraft.tenantName}
                  onChange={(event) => setShopDraft({ ...shopDraft, tenantName: event.target.value })} />
              </label>
              <label>{t.onboarding.firstBranch}
                <input required maxLength={200} value={shopDraft.branchName}
                  onChange={(event) => setShopDraft({ ...shopDraft, branchName: event.target.value })} />
              </label>
              <label className="platform-form-wide">{t.onboarding.ownerEmail}
                <input type="email" required maxLength={254} value={shopDraft.ownerEmail}
                  onChange={(event) => setShopDraft({ ...shopDraft, ownerEmail: event.target.value })} />
              </label>
              <label className="platform-form-wide">{t.onboarding.ownerUsername}
                <input type="text" required minLength={3} maxLength={32}
                  pattern="[a-zA-Z0-9._-]{3,32}" autoComplete="username"
                  autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  value={shopDraft.ownerUsername}
                  onChange={(event) => setShopDraft({
                    ...shopDraft, ownerUsername: event.target.value,
                  })} />
              </label>
              <label className="platform-form-wide">{t.onboarding.ownerPassword}
                <input type="password" required minLength={12} maxLength={128}
                  autoComplete="new-password" value={shopDraft.ownerPassword}
                  onChange={(event) => setShopDraft({ ...shopDraft, ownerPassword: event.target.value })}
                  placeholder={t.onboarding.ownerPasswordPlaceholder} />
              </label>
              <label>{t.onboarding.trialDays}
                <input type="number" min="0" max="90" required value={shopDraft.trialDays}
                  onChange={(event) => setShopDraft({ ...shopDraft, trialDays: event.target.value })} />
              </label>
            </div>
            <ModulePicker modules={modules} selected={shopDraft.moduleKeys}
              onToggle={(key) => setShopDraft({
                ...shopDraft,
                moduleKeys: toggleModule(shopDraft.moduleKeys, key),
              })} t={t} />
            <div className="platform-form-actions">
              <button type="button" className="platform-button platform-button-outline"
                onClick={() => setShopDraft(null)}>{copy.cancel}</button>
              <button type="submit" className="platform-button platform-button-primary" disabled={busy}>
                <Plus size={17} /> {t.onboarding.create}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {planDraft && (
        <Modal title={planDraft.id ? copy.editPackage : copy.newPackage}
          onClose={() => setPlanDraft(null)}>
          <form className="platform-form" onSubmit={(event) => void savePlan(event)}>
            <div className="platform-form-grid">
              <label>{copy.packageName}
                <input required maxLength={100} value={planDraft.name}
                  onChange={(event) => setPlanDraft({ ...planDraft, name: event.target.value })} />
              </label>
              <label>{copy.billingPeriod}
                <select value={planDraft.period} disabled={Boolean(planDraft.id)}
                  onChange={(event) => setPlanDraft({
                    ...planDraft, period: event.target.value as PlanPeriod,
                  })}>
                  <option value="MONTHLY">{copy.monthly}</option>
                  <option value="ANNUAL">{copy.annual}</option>
                  <option value="LIFETIME">{copy.lifetime}</option>
                </select>
              </label>
              <label>{copy.packagePrice} ({copy.egp})
                <input type="number" min="0.01" step="0.01" required value={planDraft.price}
                  onChange={(event) => setPlanDraft({ ...planDraft, price: event.target.value })} />
              </label>
              <label>{t.onboarding.trialDays}
                <input type="number" min="0" max="365" required value={planDraft.trialDays}
                  onChange={(event) => setPlanDraft({ ...planDraft, trialDays: event.target.value })} />
              </label>
              <label>{copy.discountPercent}
                <input type="number" min="0" max="100" step="0.01" value={planDraft.discountPercent}
                  onChange={(event) => setPlanDraft({ ...planDraft, discountPercent: event.target.value })} />
              </label>
              <label>{copy.promotionEnd}
                <input type="date" value={planDraft.promotionEndsAt}
                  onChange={(event) => setPlanDraft({ ...planDraft, promotionEndsAt: event.target.value })} />
              </label>
            </div>
            <ModulePicker modules={modules} selected={planDraft.moduleKeys}
              onToggle={(key) => setPlanDraft({
                ...planDraft,
                moduleKeys: toggleModule(planDraft.moduleKeys, key),
              })} t={t} />
            {planDraft.id && (
              <label className="platform-toggle platform-plan-active-toggle">
                <input type="checkbox" checked={planDraft.isActive}
                  onChange={(event) => setPlanDraft({ ...planDraft, isActive: event.target.checked })} />
                <span>{copy.availableForNewShops}</span>
              </label>
            )}
            <div className="platform-form-actions">
              <button type="button" className="platform-button platform-button-outline"
                onClick={() => setPlanDraft(null)}>{copy.cancel}</button>
              <button type="submit" className="platform-button platform-button-primary" disabled={busy}>
                <Check size={17} /> {copy.savePackage}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {subscriptionDraft && (
        <Modal title={`${copy.manageSubscription} · ${subscriptionDraft.shop.tenantName}`}
          onClose={() => setSubscriptionDraft(null)}>
          <form className="platform-form" onSubmit={(event) => void saveSubscription(event)}>
            <div className="platform-form-grid">
              <label className="platform-form-wide">{copy.choosePackage}
                <select required value={subscriptionDraft.planId}
                  onChange={(event) => {
                    const plan = plans.find((item) => item.id === event.target.value)
                    setSubscriptionDraft({
                      ...subscriptionDraft,
                      planId: event.target.value,
                      moduleKeys: plan?.moduleKeys ?? [],
                    })
                  }}>
                  <option value="">—</option>
                  {plans.filter((plan) => plan.isActive).map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.name} · {periodName(plan.period, copy)} · {money(plan.price, language)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <ModulePicker modules={modules} selected={subscriptionDraft.moduleKeys}
              onToggle={(key) => setSubscriptionDraft({
                ...subscriptionDraft,
                moduleKeys: toggleModule(subscriptionDraft.moduleKeys, key),
              })} t={t} />
            <div className="platform-form-grid">
              <label>{copy.customPrice} ({copy.egp})
                <input type="number" min="0" step="0.01" value={subscriptionDraft.customPrice}
                  placeholder={copy.usePackagePrice}
                  onChange={(event) => setSubscriptionDraft({
                    ...subscriptionDraft, customPrice: event.target.value,
                  })} />
              </label>
              <label className="platform-toggle platform-checkbox-field">
                <input type="checkbox" checked={subscriptionDraft.startTrial}
                  onChange={(event) => setSubscriptionDraft({
                    ...subscriptionDraft, startTrial: event.target.checked,
                  })} />
                <span>{copy.startTrial}</span>
              </label>
            </div>
            {subscriptionDraft.shop.status === 'ACTIVE' || subscriptionDraft.shop.status === 'EXPIRED' ? (
              <label className="platform-toggle platform-plan-active-toggle">
                <input type="checkbox" checked={subscriptionDraft.renew}
                  onChange={(event) => setSubscriptionDraft({
                    ...subscriptionDraft, renew: event.target.checked,
                  })} />
                <span>{copy.renewOrChangePackage}</span>
              </label>
            ) : null}
            <p className="platform-form-note">{copy.snapshotHint}</p>
            <div className="platform-form-actions">
              <button type="button" className="platform-button platform-button-outline"
                onClick={() => setSubscriptionDraft(null)}>{copy.cancel}</button>
              <button type="submit" className="platform-button platform-button-primary" disabled={busy}>
                <Check size={17} /> {copy.saveSubscription}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {onboardingResult && (
        <Modal title={t.onboarding.accountReady}
          onClose={() => setOnboardingResult(null)}>
          <div className="platform-invitation-result">
            <p>{t.onboarding.accountCreated}</p>
            <dl>
              <div><dt>{t.onboarding.tenantId}</dt><dd>{onboardingResult.tenantId}</dd></div>
              <div><dt>{t.onboarding.ownerEmail}</dt><dd>{onboardingResult.ownerEmail}</dd></div>
              <div><dt>{t.onboarding.ownerUsername}</dt><dd>{onboardingResult.ownerUsername}</dd></div>
              <div><dt>{t.onboarding.trialDays}</dt><dd>{onboardingResult.trialDays ?? 0}</dd></div>
            </dl>
            <p>{t.onboarding.accountLoginHint}</p>
          </div>
        </Modal>
      )}
    </section>
  )
}

function StatCard({
  icon: Icon,
  label,
  value,
  accent,
}: {
  icon: LucideIcon
  label: string
  value: number
  accent: string
}) {
  return (
    <article className={`platform-stat-card accent-${accent}`}>
      <span className="platform-stat-icon"><Icon size={21} /></span>
      <span className="platform-stat-copy"><small>{label}</small><strong>{value}</strong></span>
      <span className="platform-stat-decoration" />
    </article>
  )
}

function PeriodCard({
  icon: Icon,
  label,
  value,
  period,
}: {
  icon: LucideIcon
  label: string
  value: number
  period: string
}) {
  return (
    <article className="platform-period-card">
      <span><Icon size={19} /></span>
      <div><small>{label}</small><strong>{value}</strong></div>
      <em>{period}</em>
    </article>
  )
}

function PanelHeading({
  icon: Icon,
  title,
  caption,
}: {
  icon: LucideIcon
  title: string
  caption: string
}) {
  return (
    <header className="platform-panel-heading">
      <span><Icon size={18} /></span>
      <div><h3>{title}</h3><p>{caption}</p></div>
    </header>
  )
}

function EmptyState({
  text,
  action,
  onAction,
}: {
  text: string
  action?: string
  onAction?: () => void
}) {
  return (
    <div className="platform-empty">
      <span><Store size={22} /></span>
      <p>{text}</p>
      {action && onAction && <button type="button" onClick={onAction}>{action}</button>}
    </div>
  )
}

function ShopCard({
  shop,
  t,
  language,
  onManage,
  onSuspend,
  onResume,
  onCancel,
  busy,
}: {
  shop: ShopRow
  t: AppTranslations
  language: Language
  onManage: () => void
  onSuspend: () => void
  onResume: () => void
  onCancel: () => void
  busy: boolean
}) {
  const copy = t.platform
  const Icon = shop.period === 'LIFETIME' ? BadgePercent : shop.period === 'ANNUAL' ? CalendarClock : CreditCard
  const endDate = dateUntil(shop)
  return (
    <article className="platform-shop-card">
      <header className="platform-shop-card-heading">
        <span className="platform-shop-avatar large"><Store size={21} /></span>
        <div><h3>{shop.tenantName}</h3><small>{shop.branchCount} · {copy.branches}</small></div>
        <span className={`platform-status-badge status-${shop.status.toLowerCase()}`}>
          {copy[STATUS_LABELS[shop.status]]}
        </span>
      </header>
      <div className="platform-shop-meta">
        <span><Icon size={16} />{shop.planName || copy.noSubscription}</span>
        {shop.period && <span>{periodName(shop.period, copy)}</span>}
        <strong>{shop.priceSnapshot ? money(shop.priceSnapshot, language) : '—'}</strong>
      </div>
      <div className="platform-shop-modules">
        {shop.moduleKeys.length === 0
          ? <small>{copy.noModules}</small>
          : shop.moduleKeys.map((key) => <span key={key}>{moduleName(key, t)}</span>)}
      </div>
      <div className="platform-shop-renewal">
        <span>{copy.nextRenewal}</span>
        <strong>{shop.period === 'LIFETIME' && shop.status === 'ACTIVE'
          ? copy.noExpiry
          : endDate ? formatDate(endDate, language) : '—'}</strong>
      </div>
      <footer className="platform-shop-actions">
        <button type="button" className="platform-button platform-button-primary"
          onClick={onManage}>{copy.manageSubscription}</button>
        {(shop.status === 'ACTIVE' || shop.status === 'TRIAL') && (
          <button type="button" className="platform-icon-button" title={copy.suspend}
            aria-label={copy.suspend} disabled={busy} onClick={onSuspend}><Clock3 size={16} /></button>
        )}
        {shop.status === 'SUSPENDED' && (
          <button type="button" className="platform-icon-button" title={copy.resume}
            aria-label={copy.resume} disabled={busy} onClick={onResume}><Check size={16} /></button>
        )}
        {shop.status !== 'CANCELLED' && shop.status !== 'NONE' && (
          <button type="button" className="platform-icon-button danger" title={copy.cancelLabel}
            aria-label={copy.cancelLabel} disabled={busy} onClick={onCancel}><X size={16} /></button>
        )}
      </footer>
    </article>
  )
}

function ModulePicker({
  modules,
  selected,
  onToggle,
  t,
}: {
  modules: ModuleRow[]
  selected: string[]
  onToggle: (key: string) => void
  t: AppTranslations
}) {
  const copy = t.platform
  return (
    <fieldset className="platform-module-picker">
      <legend>{copy.includedModules}</legend>
      <div className="platform-module-picker-grid">
        {modules.map((module) => {
          const Icon = MODULE_ICONS[module.key] ?? Boxes
          const checked = selected.includes(module.key)
          return (
            <label key={module.key}
              className={`platform-module-option${checked ? ' is-selected' : ''}${!module.isAvailable || !module.isActive ? ' is-disabled' : ''}`}>
              <input type="checkbox" checked={checked}
                disabled={!module.isAvailable || !module.isActive}
                onChange={() => onToggle(module.key)} />
              <Icon size={18} />
              <span>{moduleName(module.key, t)}</span>
              {!module.isAvailable && <small>{copy.comingSoon}</small>}
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

function MoneyField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className="platform-money-field">
      <span>{label} <small>EGP</small></span>
      <input type="number" min="0" step="0.01" value={value}
        onChange={(event) => onChange(event.target.value)} />
    </label>
  )
}

function Modal({
  title,
  children,
  onClose,
}: {
  title: string
  children: ReactNode
  onClose: () => void
}) {
  return (
    <div className="platform-modal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section className="platform-modal" role="dialog" aria-modal="true" aria-label={title}>
        <header><h2>{title}</h2><button type="button" onClick={onClose} aria-label="Close"><X size={19} /></button></header>
        {children}
      </section>
    </div>
  )
}
