import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { AppTranslations } from '../../i18n'
import type { Language, PageSession } from '../../types'
import { authedFetch, usePageSession } from '../../app/usePageSession'
import './stock-transfers.css'

interface WorkspaceBranch {
  tenantId: string
  tenantName: string
  branchId: string
  branchName: string
}

interface Product {
  id: string
  name: string
  sku: string
  baseUnit: string
  stock: string
  isActive: boolean
  unitConversions?: Array<{ unitCode: string; factorToBase: string }>
}

interface StockTransfer {
  id: string
  sourceBranchId: string
  destinationBranchId: string
  productId: string
  productName: string
  quantity: string
  unitCode: string
  baseUnit: string
  baseQuantity: string
  status: 'COMPLETED' | 'IN_TRANSIT' | 'RECEIVED' | 'RECEIVED_WITH_VARIANCE' | 'REJECTED'
  note: string | null
  receivedQuantity: string
  returnedQuantity: string
  resolutionNote: string | null
  resolvedAt: string | null
  createdAt: string
}

interface StockTransfersPageProps extends Omit<PageSession, 'workspaces'> {
  t: AppTranslations
  language: Language
  branches: WorkspaceBranch[]
  onExit: () => void
}

function statusLabel(
  status: StockTransfer['status'],
  t: AppTranslations['stockTransfers'],
): string {
  switch (status) {
    case 'COMPLETED': return t.statusCompleted
    case 'IN_TRANSIT': return t.statusInTransit
    case 'RECEIVED': return t.statusReceived
    case 'RECEIVED_WITH_VARIANCE': return t.statusReceivedWithVariance
    case 'REJECTED': return t.statusRejected
  }
}

export default function StockTransfersPage({
  t,
  language,
  branches,
  sessionToken,
  onSessionExpired,
  onExit,
}: StockTransfersPageProps) {
  const session = usePageSession({
    sessionToken,
    workspaces: branches,
    onSessionExpired,
  })
  const tenantBranches = useMemo(
    () => branches.filter((branch) => branch.tenantId === branches[0]?.tenantId),
    [branches],
  )
  const [sourceBranchId, setSourceBranchId] = useState(session.branchId)
  const [destinationBranchId, setDestinationBranchId] = useState('')
  const [historyBranchId, setHistoryBranchId] = useState(session.branchId)
  const [productState, setProductState] = useState<{
    branchId: string
    items: Product[]
  } | null>(null)
  const [productId, setProductId] = useState('')
  const [quantity, setQuantity] = useState('')
  const [transferNote, setTransferNote] = useState('')
  const [chosenUnitCode, setChosenUnitCode] = useState('')
  const [receiveQuantities, setReceiveQuantities] = useState<Record<string, string>>({})
  const [returnQuantities, setReturnQuantities] = useState<Record<string, string>>({})
  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({})
  const [transferState, setTransferState] = useState<{
    branchId: string
    refresh: number
    items: StockTransfer[]
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  const workspace = tenantBranches.find((branch) => branch.branchId === sourceBranchId)
  const historyBranch = tenantBranches.find((branch) => branch.branchId === historyBranchId)
  const products = session.token && workspace && productState?.branchId === sourceBranchId
    ? productState.items
    : []
  const transfers = session.token && historyBranch &&
      transferState?.branchId === historyBranchId && transferState.refresh === refresh
    ? transferState.items
    : []
  const loading = Boolean(
    session.token &&
    historyBranch &&
    (transferState?.branchId !== historyBranchId || transferState.refresh !== refresh),
  )
  const selectedProduct = products.find((product) => product.id === productId)
  const transferTexts = t.stockTransfers
  const productTexts = t.productManagement

  function branchPath(branch: WorkspaceBranch, endpoint: string) {
    return `/api/tenants/${encodeURIComponent(branch.tenantId)}` +
      `/branches/${encodeURIComponent(branch.branchId)}/${endpoint}`
  }

  useEffect(() => {
    if (!session.token || !workspace) return
    let cancelled = false
    void authedFetch<Product[]>(
      branchPath(workspace, 'products'),
      session.token,
      onSessionExpired,
    )
      .then((result) => {
        if (cancelled) return
        const activeProducts = result.filter((product) => product.isActive)
        setProductState({ branchId: workspace.branchId, items: activeProducts })
        setProductId((current) =>
          activeProducts.some((product) => product.id === current)
            ? current
            : activeProducts[0]?.id ?? '',
        )
      })
      .catch(() => {
        if (!cancelled) setError(productTexts.requestFailed)
      })
    return () => { cancelled = true }
  }, [session.token, workspace, sourceBranchId, refresh, onSessionExpired, productTexts.requestFailed])

  useEffect(() => {
    if (!session.token || !historyBranch) return
    let cancelled = false
    void authedFetch<StockTransfer[]>(
      branchPath(historyBranch, 'transfers'),
      session.token,
      onSessionExpired,
    )
      .then((result) => {
        if (!cancelled) {
          setTransferState({
            branchId: historyBranch.branchId,
            refresh,
            items: result,
          })
        }
      })
      .catch(() => {
        if (cancelled) return
        setTransferState({
          branchId: historyBranch.branchId,
          refresh,
          items: [],
        })
        setError(productTexts.requestFailed)
      })
    return () => { cancelled = true }
  }, [session.token, historyBranch, historyBranchId, refresh, onSessionExpired, productTexts.requestFailed])

  const productUnits = selectedProduct
    ? [
        { unitCode: selectedProduct.baseUnit, factorToBase: '1' },
        ...(selectedProduct.unitConversions ?? []),
      ]
    : []
  const unitCode = selectedProduct && productUnits.some((unit) => unit.unitCode === chosenUnitCode)
    ? chosenUnitCode
    : selectedProduct?.baseUnit ?? ''
  const selectedUnit = productUnits.find((unit) => unit.unitCode === unitCode)
  const maxQuantity = selectedProduct && selectedUnit
    ? Number(selectedProduct.stock) / Number(selectedUnit.factorToBase)
    : undefined

  async function createTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!workspace || !destinationBranchId || !selectedProduct || !session.token || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await authedFetch<StockTransfer>(
        branchPath(workspace, 'transfers'),
        session.token,
        onSessionExpired,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': `transfer-${crypto.randomUUID()}` },
          body: JSON.stringify({
            destinationBranchId,
            productId: selectedProduct.id,
            quantity,
            unitCode,
            note: transferNote.trim() || undefined,
          }),
        },
      )
      setQuantity('')
      setTransferNote('')
      setNotice(transferTexts.created)
      setRefresh((value) => value + 1)
    } catch {
      setError(productTexts.requestFailed)
    } finally {
      setBusy(false)
    }
  }

  async function resolveTransfer(transfer: StockTransfer, decision: 'RECEIVE' | 'REJECT') {
    if (!session.token || busy) return
    const target = tenantBranches.find(
      (branch) => branch.branchId === transfer.destinationBranchId,
    )
    if (!target) return
    if (decision === 'REJECT' && !window.confirm(transferTexts.confirmReject)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await authedFetch<StockTransfer>(
        branchPath(target, `transfers/${encodeURIComponent(transfer.id)}/receive`),
        session.token,
        onSessionExpired,
        {
          method: 'PATCH',
          body: JSON.stringify({
            decision,
            receivedQuantity: decision === 'RECEIVE'
              ? receiveQuantities[transfer.id] ?? transfer.baseQuantity
              : '0',
            returnedQuantity: decision === 'REJECT'
              ? returnQuantities[transfer.id] ?? '0'
              : '0',
            note: resolutionNotes[transfer.id]?.trim() || undefined,
          }),
        },
      )
      setNotice(decision === 'RECEIVE' ? transferTexts.received : transferTexts.rejected)
      setRefresh((value) => value + 1)
    } catch {
      setError(productTexts.requestFailed)
    } finally {
      setBusy(false)
    }
  }

  const branchName = (branchId: string) =>
    tenantBranches.find((branch) => branch.branchId === branchId)?.branchName ?? branchId

  return (
    <section className="page-content stock-transfers-page">
      <header className="product-management-heading">
        <div>
          <h1>{transferTexts.title}</h1>
          <p>{transferTexts.subtitle}</p>
        </div>
        <button type="button" className="button-secondary" onClick={onExit}>
          {t.common.home}
        </button>
      </header>

      <form className="product-create-panel stock-transfer-form" onSubmit={(event) => void createTransfer(event)}>
        <h2>{transferTexts.newTransfer}</h2>
        <div className="product-edit-grid">
          <label>
            {transferTexts.sourceBranch}
            <select
              required
              value={sourceBranchId}
              onChange={(event) => {
                setSourceBranchId(event.target.value)
              }}
            >
              {tenantBranches.map((branch) => (
                <option key={branch.branchId} value={branch.branchId}>
                  {branch.branchName}
                </option>
              ))}
            </select>
          </label>
          <label>
            {transferTexts.destinationBranch}
            <select
              required
              value={destinationBranchId}
              onChange={(event) => setDestinationBranchId(event.target.value)}
            >
              <option value="">{transferTexts.chooseBranch}</option>
              {tenantBranches
                .filter((branch) => branch.branchId !== sourceBranchId)
                .map((branch) => (
                  <option key={branch.branchId} value={branch.branchId}>
                    {branch.branchName}
                  </option>
                ))}
            </select>
          </label>
          <label>
            {transferTexts.product}
            <select required value={productId} onChange={(event) => setProductId(event.target.value)}>
              {products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name} ({product.sku})
                </option>
              ))}
            </select>
          </label>
          <label>
            {transferTexts.quantity}
            <input
              required
              type="number"
              min="0.000001"
              max={maxQuantity}
              step="0.000001"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
          </label>
          <label>
            {transferTexts.unit}
            <select required value={unitCode} onChange={(event) => setChosenUnitCode(event.target.value)}>
              {productUnits.map((unit) => (
                <option key={unit.unitCode} value={unit.unitCode}>
                  {unit.unitCode}
                </option>
              ))}
            </select>
          </label>
          <div className="stock-transfer-available">
            <span>{transferTexts.available}</span>
            <strong>{selectedProduct?.stock ?? '0'} {selectedProduct?.baseUnit ?? ''}</strong>
          </div>
          <label>
            {transferTexts.transferNote}
            <input
              maxLength={500}
              value={transferNote}
              onChange={(event) => setTransferNote(event.target.value)}
            />
          </label>
        </div>
        <button
          type="submit"
          className="button-primary"
          disabled={busy || products.length === 0 || !destinationBranchId}
        >
          {busy ? productTexts.loading : transferTexts.create}
        </button>
      </form>

      <section className="product-create-panel stock-transfer-history">
        <div className="stock-transfer-history-heading">
          <h2>{transferTexts.history}</h2>
          <label>
            {transferTexts.branch}
            <select value={historyBranchId} onChange={(event) => setHistoryBranchId(event.target.value)}>
              {tenantBranches.map((branch) => (
                <option key={branch.branchId} value={branch.branchId}>{branch.branchName}</option>
              ))}
            </select>
          </label>
        </div>
        {loading ? <p>{productTexts.loading}</p> : transfers.length === 0 ? (
          <p>{transferTexts.emptyHistory}</p>
        ) : (
          <div className="stock-transfer-list">
            {transfers.map((transfer) => {
              const isIncoming = transfer.destinationBranchId === historyBranchId
              const received = receiveQuantities[transfer.id] ?? transfer.baseQuantity
              return (
                <article key={transfer.id} className="stock-transfer-card">
                  <div className="stock-transfer-card-heading">
                    <div>
                      <strong>{transfer.productName}</strong>
                      <span>
                        {branchName(transfer.sourceBranchId)} → {branchName(transfer.destinationBranchId)}
                      </span>
                    </div>
                    <span className={`stock-transfer-status status-${transfer.status.toLowerCase()}`}>
                      {statusLabel(transfer.status, transferTexts)}
                    </span>
                  </div>
                  <dl>
                    <div><dt>{transferTexts.quantity}</dt><dd>{transfer.quantity} {transfer.unitCode}</dd></div>
                    <div><dt>{transferTexts.inBaseUnit}</dt><dd>{transfer.baseQuantity} {transfer.baseUnit}</dd></div>
                    <div><dt>{transferTexts.date}</dt><dd>{new Date(transfer.createdAt).toLocaleString(language === 'ar' ? 'ar-EG' : 'en-US')}</dd></div>
                    {transfer.status !== 'IN_TRANSIT' && (
                      <>
                        <div><dt>{transferTexts.receivedQuantity}</dt><dd>{transfer.receivedQuantity} {transfer.baseUnit}</dd></div>
                        <div><dt>{transferTexts.returnedQuantity}</dt><dd>{transfer.returnedQuantity} {transfer.baseUnit}</dd></div>
                      </>
                    )}
                  </dl>
                  {(transfer.note || transfer.resolutionNote) && (
                    <p className="stock-transfer-note">
                      {transfer.note}{transfer.note && transfer.resolutionNote ? ' — ' : ''}{transfer.resolutionNote}
                    </p>
                  )}
                  {isIncoming && transfer.status === 'IN_TRANSIT' && (
                    <div className="stock-transfer-resolution">
                      <label>
                        {transferTexts.receivedQuantity} ({transfer.baseUnit})
                        <input
                          type="number"
                          min="0.000001"
                          max={transfer.baseQuantity}
                          step="0.000001"
                          value={received}
                          onChange={(event) => setReceiveQuantities((current) => ({
                            ...current, [transfer.id]: event.target.value,
                          }))}
                        />
                      </label>
                      <label>
                        {transferTexts.resolutionNote}
                        <input
                          maxLength={500}
                          value={resolutionNotes[transfer.id] ?? ''}
                          onChange={(event) => setResolutionNotes((current) => ({
                            ...current, [transfer.id]: event.target.value,
                          }))}
                        />
                      </label>
                      <button
                        type="button"
                        className="button-primary"
                        disabled={busy}
                        onClick={() => void resolveTransfer(transfer, 'RECEIVE')}
                      >
                        {transferTexts.confirmReceive}
                      </button>
                      <label>
                        {transferTexts.returnedQuantity} ({transfer.baseUnit})
                        <input
                          type="number"
                          min="0"
                          max={transfer.baseQuantity}
                          step="0.000001"
                          value={returnQuantities[transfer.id] ?? transfer.baseQuantity}
                          onChange={(event) => setReturnQuantities((current) => ({
                            ...current, [transfer.id]: event.target.value,
                          }))}
                        />
                      </label>
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={busy}
                        onClick={() => void resolveTransfer(transfer, 'REJECT')}
                      >
                        {transferTexts.reject}
                      </button>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {error && <p className="product-error" role="alert">{error}</p>}
      {notice && <p className="product-success" role="status">{notice}</p>}
    </section>
  )
}
