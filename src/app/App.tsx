import { useEffect, useRef, useState } from 'react'

import DashboardPage from '../features/dashboard/DashboardPage'
import ProductManagementPage, {
  type ProductManagementPageHandle,
} from '../features/products/ProductManagementPage'
import PosPage from '../features/sales/PosPage'
import ProcurementPage from '../features/suppliers/ProcurementPage'
import CashManagementPage from '../features/finance/CashManagementPage'
import ShiftPage from '../features/finance/ShiftPage'
import SettingsPage from '../features/settings/SettingsPage'
import ExpensesPage from '../features/finance/ExpensesPage'
import RecipesPage from '../features/production/RecipesPage'
import CustomersPage from '../features/customers/CustomersPage'
import PlatformPage from '../features/platform/PlatformPage'
import HomePage from '../features/home/HomePage'
import LoginPage, { type LoginSuccess } from '../features/auth/LoginPage'
import TenantStaffPage from '../features/settings/TenantStaffPage'
import StockTransfersPage from '../features/inventory/StockTransfersPage'

import { SESSION_KEY } from './session'
import { translations } from '../i18n'
import { normalizeDigitsInData } from '../i18n/numbers'

import type {
  Language,
  PageKey,
} from '../types'

import '../App.css'
import '../styles/components.css'
import '../features/sales/pos.css'
import '../styles/sales.css'
import '../styles/procurement.css'
import '../styles/cash-management.css'
import '../styles/invoice.css'
import '../features/finance/shift.css'
import '../features/settings/settings.css'
import './workspace-picker.css'

interface StoredSession {
  accessToken: string
  userName: string
  userEmail: string
  workspaces: LoginSuccess['workspaces']
  activeBranchId?: string
}

type PosOrderType = 'TAKEAWAY' | 'DINE_IN' | 'DELIVERY'

interface DesktopWindow extends Window {
  metrivoDesktop?: {
    authenticated: () => void
  }
}

function readPosOrderType(): PosOrderType | undefined {
  const value = new URLSearchParams(window.location.search).get('metrivoOrderType')
  return value === 'TAKEAWAY' || value === 'DINE_IN' || value === 'DELIVERY'
    ? value
    : undefined
}

function parseStoredSession(raw: string | null): StoredSession | null {
  try {
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredSession
    return parsed.accessToken ? normalizeDigitsInData(parsed) : null
  } catch {
    return null
  }
}

function readStoredSession(desktopMode: boolean): StoredSession | null {
  try {
    const storage = desktopMode ? window.localStorage : window.sessionStorage
    return parseStoredSession(storage.getItem(SESSION_KEY))
  } catch {
    return null
  }
}

function getActiveWorkspace(
  currentSession: StoredSession | null,
): LoginSuccess['workspaces'][number] | null {
  if (!currentSession) return null
  if (currentSession.workspaces.length === 1) return currentSession.workspaces[0]
  return currentSession.workspaces.find(
    (workspace) => workspace.branchId === currentSession.activeBranchId,
  ) ?? null
}

export default function App() {
  const [desktopMode] = useState(
    () => new URLSearchParams(window.location.search).get('metrivoDesktop') === '1',
  )
  const [session, setSession] = useState<StoredSession | null>(
    () => readStoredSession(desktopMode),
  )
  const [initialPosOrderType] = useState<PosOrderType | undefined>(readPosOrderType)
  const [activePage, setActivePage] = useState<PageKey>(
    () => initialPosOrderType ? 'sales' : 'home',
  )
  const [openPurchaseForm, setOpenPurchaseForm] = useState(false)
  const [language, setLanguage] = useState<Language>('ar')
  const [search, setSearch] = useState('')
  const [productActionAvailable, setProductActionAvailable] = useState(false)
  const productManagementPageRef = useRef<ProductManagementPageHandle>(null)

  const t = translations[language]
  const availableWorkspaces = session?.workspaces ?? []
  const activeWorkspace = getActiveWorkspace(session)
  const activeWorkspaces = activeWorkspace ? [activeWorkspace] : []

  useEffect(() => {
    if (!desktopMode) return
    function syncDesktopSession(event: StorageEvent) {
      if (event.key !== SESSION_KEY) return
      const next = parseStoredSession(event.newValue)
      setSession(next)
      setActivePage(next && initialPosOrderType ? 'sales' : 'home')
      setSearch('')
    }
    window.addEventListener('storage', syncDesktopSession)
    return () => window.removeEventListener('storage', syncDesktopSession)
  }, [desktopMode, initialPosOrderType])

  function handleLogin(success: LoginSuccess) {
    const stored: StoredSession = {
      accessToken: success.accessToken,
      userName: success.userName,
      userEmail: success.userEmail,
      workspaces: success.workspaces,
      activeBranchId: success.workspaces.length === 1
        ? success.workspaces[0].branchId
        : undefined,
    }
    try {
      const storage = desktopMode ? window.localStorage : window.sessionStorage
      storage.setItem(SESSION_KEY, JSON.stringify(stored))
    } catch {
      // storage unavailable — session still works for this tab
    }
    setSession(stored)
    setActivePage(initialPosOrderType ? 'sales' : 'home')
    setSearch('')
    if (desktopMode) (window as DesktopWindow).metrivoDesktop?.authenticated()
  }

  function handleBranchChange(branchId: string) {
    if (!session || !session.workspaces.some((workspace) => workspace.branchId === branchId)) {
      return
    }

    const updatedSession = { ...session, activeBranchId: branchId }
    try {
      const storage = desktopMode ? window.localStorage : window.sessionStorage
      storage.setItem(SESSION_KEY, JSON.stringify(updatedSession))
    } catch {
      // The active branch still updates for this app window if storage is unavailable.
    }
    setSession(updatedSession)
    setActivePage(initialPosOrderType ? 'sales' : 'home')
    setSearch('')
  }

  function handleLogout() {
    try {
      const storage = desktopMode ? window.localStorage : window.sessionStorage
      storage.removeItem(SESSION_KEY)
    } catch {
      // Session state still clears in this window if storage is unavailable.
    }
    setSession(null)
    setActivePage('home')
    setSearch('')
  }

  function handleLanguageChange() {
    setLanguage((current) => (current === 'ar' ? 'en' : 'ar'))
  }

  // ---- Gate: nothing opens before sign-in ----
  if (!session) {
    return (
      <LoginPage
        t={t}
        language={language}
        onLanguageChange={handleLanguageChange}
        onLogin={handleLogin}
        desktopMode={desktopMode}
      />
    )
  }

  // Platform-only account: dedicated console, no shop chrome.
  if (availableWorkspaces.length === 0) {
    return (
      <div
        className={`app-shell platform-shell${language === 'en' ? ' english' : ''}`}
        dir={language === 'ar' ? 'rtl' : 'ltr'}
        lang={language}
      >
        <main className="main-content">
          <PlatformPage
            t={t}
            language={language}
            sessionToken={session.accessToken}
            onSessionExpired={handleLogout}
          />
        </main>
        <button type="button" className="platform-switch button-secondary"
          onClick={handleLogout}>
          {t.productManagement.logout}
        </button>
      </div>
    )
  }

  if (!activeWorkspace) {
    return (
      <main
        className={`workspace-picker${language === 'en' ? ' english' : ''}`}
        dir={language === 'ar' ? 'rtl' : 'ltr'}
        lang={language}
      >
        <header className="workspace-picker-header">
          <p>{t.loginPage.chooseBranchGreeting} {session.userName}</p>
          <h1>{t.loginPage.chooseBranchTitle}</h1>
          <span>{t.loginPage.chooseBranchHint}</span>
        </header>
        <div className="workspace-picker-grid">
          {availableWorkspaces.map((workspace) => (
            <button
              key={workspace.branchId}
              type="button"
              className="workspace-picker-card"
              onClick={() => handleBranchChange(workspace.branchId)}
            >
              <strong>{workspace.tenantName}</strong>
              <span>{workspace.branchName}</span>
            </button>
          ))}
        </div>
        <button type="button" className="workspace-picker-logout" onClick={handleLogout}>
          {t.productManagement.logout}
        </button>
      </main>
    )
  }

  const shellClass = language === 'en' ? 'app-shell english' : 'app-shell'

  // ---- Card-based home (module launcher) ----
  if (activePage === 'home') {
    return (
      <div className={shellClass} dir={language === 'ar' ? 'rtl' : 'ltr'} lang={language}>
        <HomePage
          t={t}
          language={language}
          sessionToken={session.accessToken}
          workspaces={activeWorkspaces}
          onSessionExpired={handleLogout}
          onOpenModule={setActivePage}
        />
        <button type="button" className="platform-switch button-secondary"
          onClick={handleLogout}>
          {t.productManagement.logout}
        </button>
      </div>
    )
  }

  // ---- Cashier: full-screen POS with its own chrome ----
  if (activePage === 'sales') {
    return (
      <div className={shellClass} dir={language === 'ar' ? 'rtl' : 'ltr'} lang={language}>
        <PosPage
          t={t}
          language={language}
          sessionToken={session.accessToken}
          workspaces={activeWorkspaces}
          onSessionExpired={handleLogout}
          onExitPos={() => setActivePage('home')}
          initialOrderType={initialPosOrderType}
        />
      </div>
    )
  }

  // ---- Shift: dedicated full-page open/close screen ----
  if (activePage === 'shift') {
    return (
      <div className={shellClass} dir={language === 'ar' ? 'rtl' : 'ltr'} lang={language}>
        <ShiftPage
          t={t}
          language={language}
          sessionToken={session.accessToken}
          workspaces={activeWorkspaces}
          onSessionExpired={handleLogout}
          onExit={() => setActivePage('home')}
        />
      </div>
    )
  }

  // ---- Settings: invite users, change password, language, roles ----
  if (activePage === 'settings') {
    return (
      <div className={shellClass} dir={language === 'ar' ? 'rtl' : 'ltr'} lang={language}>
        <SettingsPage
          t={t}
          language={language}
          sessionToken={session.accessToken}
          workspaces={activeWorkspaces}
          availableWorkspaces={availableWorkspaces}
          activeBranchId={activeWorkspace.branchId}
          onSessionExpired={handleLogout}
          onBranchChange={handleBranchChange}
          onExit={() => setActivePage('home')}
          onLanguageChange={handleLanguageChange}
          onManageStaff={() => setActivePage('staff')}
        />
      </div>
    )
  }

  if (activePage === 'staff') {
    return (
      <div className={shellClass} dir={language === 'ar' ? 'rtl' : 'ltr'} lang={language}>
        <TenantStaffPage
          t={t}
          language={language}
          sessionToken={session.accessToken}
          tenantId={activeWorkspace.tenantId}
          branches={availableWorkspaces.filter(
            (workspace) => workspace.tenantId === activeWorkspace.tenantId,
          )}
          onSessionExpired={handleLogout}
          onExit={() => setActivePage('settings')}
        />
      </div>
    )
  }

  if (activePage === 'transfers') {
    const tenantBranches = availableWorkspaces.filter(
      (workspace) => workspace.tenantId === activeWorkspace.tenantId,
    )
    return (
      <div className={shellClass} dir={language === 'ar' ? 'rtl' : 'ltr'} lang={language}>
        <StockTransfersPage
          t={t}
          language={language}
          sessionToken={session.accessToken}
          branches={tenantBranches}
          onSessionExpired={handleLogout}
          onExit={() => setActivePage('inventory')}
        />
      </div>
    )
  }

  // ---- Every other module: full-page, focused, with a slim return header ----
  return (
    <div className={shellClass} dir={language === 'ar' ? 'rtl' : 'ltr'} lang={language}>
      <header className="module-bar">
        <button type="button" className="module-back" onClick={() => setActivePage('home')}>
          ← الرئيسية
        </button>
        <strong>{t.nav[activePage]}</strong>
        <div className="module-bar-actions">
          {activePage === 'products' && (
            <>
              <button
                type="button"
                className="button-secondary module-product-action"
                disabled={!productActionAvailable}
                onClick={() => productManagementPageRef.current?.openCategoryManager()}
              >
                {t.productManagement.manageCategories}
              </button>
              <button
                type="button"
                className="button-primary module-product-action"
                disabled={!productActionAvailable}
                onClick={() => productManagementPageRef.current?.openAddOrEditProduct()}
              >
                {t.productManagement.addOrEditProduct}
              </button>
            </>
          )}
          <button type="button" className="module-logout" onClick={handleLogout}>
            {t.productManagement.logout}
          </button>
        </div>
      </header>

      <main className="module-main">
        {activePage === 'dashboard' ? (
          <DashboardPage
            t={t}
            language={language}
            search={search}
            onNewSale={() => setActivePage('sales')}
            sessionToken={session.accessToken}
            workspaces={activeWorkspaces}
            onSessionExpired={handleLogout}
          />
        ) : activePage === 'suppliers' ? (
          <ProcurementPage
            t={t}
            language={language}
            sessionToken={session.accessToken}
            workspaces={activeWorkspaces}
            onSessionExpired={handleLogout}
            openPurchaseForm={openPurchaseForm}
            onPurchaseFormOpened={() => setOpenPurchaseForm(false)}
          />
        ) : activePage === 'finance' ? (
          <CashManagementPage
            t={t}
            language={language}
            sessionToken={session.accessToken}
            workspaces={activeWorkspaces}
            onSessionExpired={handleLogout}
          />
        ) : activePage === 'expenses' ? (
          <ExpensesPage
            t={t}
            language={language}
            sessionToken={session.accessToken}
            workspaces={activeWorkspaces}
            onSessionExpired={handleLogout}
          />
        ) : activePage === 'production' ? (
          <RecipesPage
            t={t}
            language={language}
            sessionToken={session.accessToken}
            workspaces={activeWorkspaces}
            onSessionExpired={handleLogout}
          />
        ) : activePage === 'customers' ? (
          <CustomersPage
            t={t}
            language={language}
            sessionToken={session.accessToken}
            workspaces={activeWorkspaces}
            onSessionExpired={handleLogout}
          />
        ) : activePage === 'products' ? (
          <ProductManagementPage
            ref={productManagementPageRef}
            t={t}
            sessionToken={session.accessToken}
            workspaces={activeWorkspaces}
            onAddOrEditReadyChange={setProductActionAvailable}
            onSessionExpired={handleLogout}
            onOpenRecipes={() => setActivePage('production')}
          />
        ) : activePage === 'inventory' ? (
          <ProductManagementPage
            t={t}
            sessionToken={session.accessToken}
            workspaces={activeWorkspaces}
            onSessionExpired={handleLogout}
            mode="inventory"
            onOpenTransfers={() => setActivePage('transfers')}
            onOpenPurchases={() => {
              setOpenPurchaseForm(true)
              setActivePage('suppliers')
            }}
          />
        ) : (
          <section className="page-content placeholder-page">
            <h1>{t.nav[activePage]}</h1>
            <p>{t.common.comingSoon}</p>
          </section>
        )}
      </main>
    </div>
  )
}
