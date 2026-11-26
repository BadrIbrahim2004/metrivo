import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { AppTranslations } from '../../i18n'
import type { PageSession } from '../../types'
import { authedFetch, usePageSession } from '../../app/usePageSession'

interface WorkspaceBranch {
  tenantId: string
  tenantName: string
  branchId: string
  branchName: string
}

interface Product {
  id: string
  sku: string
  name: string
  categoryId: string | null
  category: string | null
  description: string | null
  price: string
  type: 'RAW_MATERIAL' | 'FINISHED_GOOD' | 'RECIPE_PRODUCT'
  baseUnit: string
  unitCost: string
  reorderLevel: string
  barcode: string | null
  unitConversions?: Array<{ unitCode: string; factorToBase: string }>
  isActive: boolean
  stock: string
}

interface ProductListItem extends Product {
  createdAt: string
  branchIds: string[]
}

interface ProductCategory {
  id: string
  name: string
  categoryType: 'SALES' | 'RAW_MATERIAL'
  branchIds: string[]
}

type ProductCategoryType = ProductCategory['categoryType']

interface InventoryMovement {
  id: string
  quantityDelta: string
  movementType: string
  reason: string
  createdAt: string
  actorUserId: string
}

interface ProductManagementPageProps extends PageSession {
  t: AppTranslations
  mode?: 'products' | 'inventory'
  onOpenRecipes?: () => void
  onOpenTransfers?: () => void
  onOpenPurchases?: () => void
  onAddOrEditReadyChange?: (ready: boolean) => void
}

export interface ProductManagementPageHandle {
  openAddOrEditProduct: () => void
  openCategoryManager: (selectNewCategory?: boolean) => void
}

interface InventoryCount {
  id: string
  status: 'DRAFT' | 'APPROVED' | 'CANCELLED'
  note: string | null
  createdAt: string
  approvedAt: string | null
  items: Array<{
    productId: string
    productName: string
    expectedQuantity: string
    countedQuantity: string
    difference: string
  }>
}

interface ProductCardProps {
  product: Product
  token: string
  workspace: WorkspaceBranch
  t: AppTranslations
  mode: 'products' | 'inventory'
  onEdit?: () => void
  onSessionExpired: () => void
}

function productFormKey(product: Product): string {
  return JSON.stringify([
    product.id,
    product.name,
    product.sku,
    product.categoryId,
    product.category,
    product.price,
    product.type,
    product.baseUnit,
    product.unitCost,
    product.reorderLevel,
    product.barcode,
    product.unitConversions,
  ])
}

function matchesProductSearch(product: Product, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase()
  return !normalizedQuery ||
    product.name.toLowerCase().includes(normalizedQuery) ||
    product.sku.toLowerCase().includes(normalizedQuery) ||
    (product.barcode ?? '').toLowerCase().includes(normalizedQuery)
}

function latestProduct(products: ProductListItem[]): ProductListItem | undefined {
  return products.reduce<ProductListItem | undefined>((latest, product) => {
    if (!latest) return product
    const productCreatedAt = Date.parse(product.createdAt)
    const latestCreatedAt = Date.parse(latest.createdAt)
    return productCreatedAt > latestCreatedAt ||
      (productCreatedAt === latestCreatedAt && product.id.localeCompare(latest.id) > 0)
      ? product
      : latest
  }, undefined)
}

function categoryTypeForProductType(type: Product['type']): ProductCategoryType {
  return type === 'RAW_MATERIAL' ? 'RAW_MATERIAL' : 'SALES'
}

function ProductCard({
  product,
  token,
  workspace,
  t,
  mode,
  onEdit,
  onSessionExpired,
}: ProductCardProps) {
  const [movements, setMovements] = useState<InventoryMovement[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const basePath =
    `/api/tenants/${encodeURIComponent(workspace.tenantId)}` +
    `/branches/${encodeURIComponent(workspace.branchId)}/products/` +
    encodeURIComponent(product.id)

  async function loadMovements() {
    setBusy(true)
    setError('')
    try {
      const result = await authedFetch<InventoryMovement[]>(
        `${basePath}/movements`,
        token,
        onSessionExpired,
      )
      setMovements(result)
    } catch {
      setError(t.productManagement.requestFailed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className={`product-card${mode === 'products' ? ' product-card-compact' : ''}`}>
      <div className="product-card-heading">
        <div>
          <span className="product-sku">{product.sku}</span>
          <span className={`product-status ${product.isActive ? 'is-active' : ''}`}>
            {product.isActive
              ? t.productManagement.active
              : t.productManagement.inactive}
          </span>
        </div>
        <strong className={Number(product.stock) <= Number(product.reorderLevel) ? 'product-stock-low' : undefined}>
          {product.stock} {product.baseUnit} {t.productManagement.stock}
        </strong>
      </div>

      {mode === 'products' && (
        <div className="product-card-summary">
          <div className="product-card-details">
            <strong>{product.name}</strong>
            <span className={`product-category-badge${product.categoryId ? '' : ' is-unassigned'}`}>
              {product.category || t.productManagement.uncategorized}
            </span>
          </div>
          <button type="button" className="button-secondary" onClick={onEdit}>
            {t.productManagement.editProduct}
          </button>
        </div>
      )}

      {mode === 'inventory' && (
        <div className="product-card-actions">
          <button
            type="button"
            className="button-secondary"
            disabled={busy}
            onClick={() => {
              if (movements === null) void loadMovements()
              else setMovements(null)
            }}
          >
            {t.productManagement.movements}
          </button>
        </div>
      )}

      {error && <p className="product-error" role="alert">{error}</p>}
      {movements && (
        <ul className="movement-list">
          {movements.length === 0
            ? <li>{t.productManagement.noMovements}</li>
            : movements.map((movement) => (
              <li key={movement.id}>
                <strong>{movement.quantityDelta.startsWith('-') ? '' : '+'}{movement.quantityDelta}</strong>
                <span>{movement.reason}</span>
                <time>{new Date(movement.createdAt).toLocaleString('en-EG-u-nu-latn')}</time>
              </li>
            ))}
        </ul>
      )}
    </article>
  )
}

const ProductManagementPage = forwardRef<ProductManagementPageHandle, ProductManagementPageProps>(function ProductManagementPage({
  t,
  sessionToken,
  workspaces,
  onSessionExpired,
  onOpenRecipes,
  onOpenTransfers,
  onOpenPurchases,
  onAddOrEditReadyChange,
  mode = 'products',
}, ref) {
  const session = usePageSession({ sessionToken, workspaces, onSessionExpired })
  const token = session.token
  const [selectedBranchId, setSelectedBranchId] = useState(session.branchId)
  const [products, setProducts] = useState<ProductListItem[]>([])
  const [productCategories, setProductCategories] = useState<ProductCategory[]>([])
  const [counts, setCounts] = useState<InventoryCount[]>([])
  const [loadedBranchId, setLoadedBranchId] = useState('')
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const [type, setType] = useState<Product['type']>('FINISHED_GOOD')
  const [baseUnit, setBaseUnit] = useState('piece')
  const [reorderLevel, setReorderLevel] = useState('0')
  const [barcode, setBarcode] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [productModalOpen, setProductModalOpen] = useState(false)
  const [categoryModalOpen, setCategoryModalOpen] = useState(false)
  const [categoryManagerType, setCategoryManagerType] = useState<ProductCategoryType>('SALES')
  const [categoryFormOpen, setCategoryFormOpen] = useState(false)
  const [categoryName, setCategoryName] = useState('')
  const [editingCategoryId, setEditingCategoryId] = useState('')
  const [selectedCategoryId, setSelectedCategoryId] = useState('')
  const [categoryBranchIds, setCategoryBranchIds] = useState<string[]>([])
  const [categoryBusy, setCategoryBusy] = useState(false)
  const [categoryError, setCategoryError] = useState('')
  const [categorySearch, setCategorySearch] = useState('')
  const [categorySearchOpen, setCategorySearchOpen] = useState(false)
  const [pendingCategoryDeleteId, setPendingCategoryDeleteId] = useState('')
  const [selectCreatedCategory, setSelectCreatedCategory] = useState(false)
  const [productSearchOpen, setProductSearchOpen] = useState(false)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [createdSku, setCreatedSku] = useState('')
  const [createdBarcode, setCreatedBarcode] = useState('')
  const [nextSku, setNextSku] = useState('')
  const [codePreviewLoading, setCodePreviewLoading] = useState(false)
  const [codePreviewError, setCodePreviewError] = useState('')
  const codePreviewRequestId = useRef(0)
  const [selectedProductBranchIds, setSelectedProductBranchIds] = useState<string[]>([])
  const [editingProductId, setEditingProductId] = useState('')
  const [editSearch, setEditSearch] = useState('')
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [lowStockOnly, setLowStockOnly] = useState(false)
  const [countValues, setCountValues] = useState<Record<string, string>>({})
  const [countNote, setCountNote] = useState('')
  const [countBusy, setCountBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [recipeSetupNeeded, setRecipeSetupNeeded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)

  const workspace = workspaces.find(
    ({ branchId }) => branchId === selectedBranchId,
  )
  const tenantBranches = workspace
    ? workspaces.filter(({ tenantId }) => tenantId === workspace.tenantId)
    : []

  async function loadNextProductCode(productType: Product['type']) {
    if (!token || !workspace) return
    const requestId = ++codePreviewRequestId.current
    setNextSku('')
    setCodePreviewError('')
    setCodePreviewLoading(true)
    const path =
      `/api/tenants/${encodeURIComponent(workspace.tenantId)}` +
      `/branches/${encodeURIComponent(workspace.branchId)}` +
      `/products/next-code?type=${encodeURIComponent(productType)}`
    try {
      const { sku } = await authedFetch<{ sku: string }>(
        path,
        token,
        onSessionExpired,
      )
      if (requestId === codePreviewRequestId.current) setNextSku(sku)
    } catch {
      if (requestId === codePreviewRequestId.current) {
        setCodePreviewError(t.productManagement.codePreviewUnavailable)
      }
    } finally {
      if (requestId === codePreviewRequestId.current) setCodePreviewLoading(false)
    }
  }

  useEffect(() => {
    const currentWorkspace = workspaces.find(
      ({ branchId }) => branchId === selectedBranchId,
    )
    if (!token || !currentWorkspace) return
    let cancelled = false
    const path =
      `/api/tenants/${encodeURIComponent(currentWorkspace.tenantId)}` +
      `/branches/${encodeURIComponent(currentWorkspace.branchId)}/products`
    const countsPath = path.replace(/\/products$/, '/inventory-counts')
    const categoriesPath = path.replace(/\/products$/, '/product-categories')
    void Promise.all([
      authedFetch<ProductListItem[]>(path, token, onSessionExpired),
      authedFetch<ProductCategory[]>(categoriesPath, token, onSessionExpired),
      mode === 'inventory'
        ? authedFetch<InventoryCount[]>(countsPath, token, onSessionExpired)
        : Promise.resolve([] as InventoryCount[]),
    ])
      .then(([result, categoryRows, countRows]) => {
        if (!cancelled) {
          setProducts(result)
          setProductCategories(categoryRows)
          setCounts(countRows)
          setCountValues(Object.fromEntries(result.map((product) => [product.id, product.stock ?? '0'])))
          setLoadedBranchId(currentWorkspace.branchId)
        }
      })
      .catch(() => {
        if (!cancelled) setError(t.productManagement.requestFailed)
      })
    return () => {
      cancelled = true
    }
  }, [token, workspaces, selectedBranchId, refresh, mode, t.productManagement.requestFailed, onSessionExpired])

  async function saveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!workspace || !token) return
    const expectedCategoryType = categoryTypeForProductType(type)
    if (editingProductId && !editingProduct) {
      setError(t.productManagement.requestFailed)
      return
    }
    if (selectedProductBranchIds.length === 0) {
      setError(t.productManagement.selectAtLeastOneBranch)
      return
    }
    const chosenCategory = productCategories.find(({ id }) => id === categoryId)
    if (!chosenCategory || chosenCategory.categoryType !== expectedCategoryType) {
      setError(expectedCategoryType === 'RAW_MATERIAL'
        ? t.productManagement.rawMaterialGroupRequired
        : t.productManagement.salesSectionRequired)
      return
    }
    if (selectedProductBranchIds.some((branchId) => !chosenCategory.branchIds.includes(branchId))) {
      setError(t.productManagement.productCategoryBranchMismatch)
      return
    }
    setLoading(true)
    setError('')
    try {
      const path =
        `/api/tenants/${encodeURIComponent(workspace.tenantId)}` +
        `/branches/${encodeURIComponent(workspace.branchId)}/products`
      if (editingProduct) {
        await authedFetch<Product>(
          `${path}/${encodeURIComponent(editingProduct.id)}`,
          token,
          onSessionExpired,
          {
            method: 'PATCH',
            body: JSON.stringify({
              name,
              categoryId,
              price: type === 'RAW_MATERIAL' ? '0' : price,
              type,
              baseUnit,
              reorderLevel,
              barcode: barcode || null,
              branchIds: selectedProductBranchIds,
              ...(baseUnit !== editingProduct.baseUnit ? { unitConversions: [] } : {}),
            }),
          },
        )
        setNotice(t.productManagement.productUpdated)
        setLoadedBranchId('')
        setRefresh((value) => value + 1)
        if (!selectedProductBranchIds.includes(workspace.branchId)) {
          setProductModalOpen(false)
          setEditingProductId('')
        }
        return
      }

      const created = await authedFetch<Product>(path, token, onSessionExpired, {
        method: 'POST',
        body: JSON.stringify({
          name, price: type === 'RAW_MATERIAL' ? '0' : price,
          categoryId,
          type, baseUnit, reorderLevel,
          barcode: barcode || undefined,
          branchIds: selectedProductBranchIds,
        }),
      })
      setName('')
      setPrice('')
      setType('FINISHED_GOOD')
      setBaseUnit('piece')
      setReorderLevel('0')
      setCategoryId('')
      setBarcode('')
      setCreatedSku(created.sku)
      setCreatedBarcode(created.barcode ?? created.sku)
      setNotice(`${t.productManagement.productCreated} ${t.productManagement.sku}: ${created.sku}`)
      setRecipeSetupNeeded(type === 'RECIPE_PRODUCT')
      void loadNextProductCode('FINISHED_GOOD')
      setRefresh((value) => value + 1)
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : ''
      setError(message === 'Product category is not assigned to all selected branches'
        ? t.productManagement.productCategoryBranchMismatch
        : message === 'Product category type does not match product type'
          ? t.productManagement.categoryTypeMismatch
        : t.productManagement.requestFailed)
    } finally {
      setLoading(false)
    }
  }

  async function createCount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!workspace || !token || countBusy) return
    const countItems = products.filter((product) => product.isActive).map((product) => ({
      productId: product.id,
      countedQuantity: countValues[product.id] ?? product.stock ?? '0',
    }))
    if (!countItems.length) return
    setCountBusy(true)
    setError('')
    setNotice('')
    try {
      const path =
        `/api/tenants/${encodeURIComponent(workspace.tenantId)}` +
        `/branches/${encodeURIComponent(workspace.branchId)}/inventory-counts`
      await authedFetch<InventoryCount>(path, token, onSessionExpired, {
        method: 'POST',
        headers: { 'Idempotency-Key': `count-${crypto.randomUUID()}` },
        body: JSON.stringify({ items: countItems, note: countNote || undefined }),
      })
      setCountNote('')
      setNotice(t.productManagement.countSaved)
      setRefresh((value) => value + 1)
    } catch {
      setError(t.productManagement.requestFailed)
    } finally {
      setCountBusy(false)
    }
  }

  async function approveCount(countId: string) {
    if (!workspace || !token || countBusy) return
    setCountBusy(true)
    setError('')
    setNotice('')
    try {
      const path =
        `/api/tenants/${encodeURIComponent(workspace.tenantId)}` +
        `/branches/${encodeURIComponent(workspace.branchId)}` +
        `/inventory-counts/${encodeURIComponent(countId)}/approve`
      await authedFetch<InventoryCount>(path, token, onSessionExpired, {
        method: 'POST',
      })
      setNotice(t.productManagement.countApproved)
      setRefresh((value) => value + 1)
    } catch {
      setError(t.productManagement.requestFailed)
    } finally {
      setCountBusy(false)
    }
  }

  const uncategorizedFilter = '__uncategorized__'
  const hasUncategorizedProducts = products.some((product) => !product.categoryId)
  const hasProductFilters = Boolean(
    search.trim() || typeFilter || categoryFilter || lowStockOnly,
  )
  const visibleProducts = products.filter((product) => {
    const matchesText = matchesProductSearch(product, search)
    const stock = Number(product.stock ?? 0)
    const reorder = Number(product.reorderLevel ?? 0)
    return matchesText &&
      (!typeFilter || product.type === typeFilter) &&
      (!categoryFilter ||
        (categoryFilter === uncategorizedFilter
          ? !product.categoryId
          : product.categoryId === categoryFilter)) &&
      (!lowStockOnly || stock <= reorder)
  })
  const visibleCategories = [...productCategories].sort((left, right) =>
    left.categoryType.localeCompare(right.categoryType) ||
    left.name.localeCompare(right.name),
  )
  const productCategoryType = categoryTypeForProductType(type)
  const productAssignableCategories = visibleCategories.filter(
    (category) => category.categoryType === productCategoryType,
  )
  const categoryManagerCategories = visibleCategories.filter(
    (category) => category.categoryType === categoryManagerType,
  )
  const categorySearchResults = categoryManagerCategories.filter((category) =>
    category.name.toLocaleLowerCase().includes(categorySearch.trim().toLocaleLowerCase()),
  )
  const selectedCategory = categoryManagerCategories.find(({ id }) => id === selectedCategoryId)
  const selectedCategoryIndex = selectedCategory
    ? categoryManagerCategories.findIndex(({ id }) => id === selectedCategory.id)
    : -1
  const productNavigation = [...products].sort((left, right) =>
    Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
    left.id.localeCompare(right.id),
  )
  const editMatches = [...productNavigation].reverse().filter((product) =>
    matchesProductSearch(product, editSearch),
  )
  const editingProduct = products.find((product) => product.id === editingProductId)
  const editingIndex = productNavigation.findIndex(
    (product) => product.id === editingProductId,
  )
  const createCodePreview = createdSku || nextSku
  const createBarcodePreview = createdBarcode || barcode.trim() || createCodePreview

  function logout() {
    onSessionExpired()
  }

  function closeProductModal() {
    if (loading) return
    codePreviewRequestId.current += 1
    setProductModalOpen(false)
    setProductSearchOpen(false)
    setDeleteConfirmOpen(false)
    setEditingProductId('')
    setEditSearch('')
    setCreatedSku('')
    setCreatedBarcode('')
    setNextSku('')
    setCodePreviewLoading(false)
    setCodePreviewError('')
    setRecipeSetupNeeded(false)
    setError('')
    setNotice('')
    setCategoryId('')
  }

  function selectProductForEdit(product: ProductListItem) {
    codePreviewRequestId.current += 1
    setEditingProductId(product.id)
    setProductModalOpen(true)
    setProductSearchOpen(false)
    setDeleteConfirmOpen(false)
    setEditSearch('')
    setError('')
    setNotice('')
    setCreatedSku('')
    setCreatedBarcode('')
    setNextSku('')
    setCodePreviewLoading(false)
    setCodePreviewError('')
    setRecipeSetupNeeded(false)
    setSelectedProductBranchIds(product.branchIds ?? [selectedBranchId])
    setName(product.name)
    setPrice(product.price)
    setType(product.type)
    setBaseUnit(product.baseUnit)
    setReorderLevel(product.reorderLevel)
    setCategoryId(product.categoryId ?? '')
    setBarcode(product.barcode ?? '')
  }

  function openNewProductModal() {
    setEditingProductId('')
    setProductSearchOpen(false)
    setDeleteConfirmOpen(false)
    setError('')
    setNotice('')
    setCreatedSku('')
    setCreatedBarcode('')
    setNextSku('')
    setRecipeSetupNeeded(false)
    setSelectedProductBranchIds(selectedBranchId ? [selectedBranchId] : [])
    setName('')
    setPrice('')
    setType('FINISHED_GOOD')
    setBaseUnit('piece')
    setReorderLevel('0')
    setCategoryId('')
    setBarcode('')
    setProductModalOpen(true)
    void loadNextProductCode('FINISHED_GOOD')
  }

  function openAddOrEditProduct() {
    if (!selectedBranchId || loadedBranchId !== selectedBranchId) return
    const lastProduct = latestProduct(products)
    if (!lastProduct) {
      openNewProductModal()
      return
    }
    selectProductForEdit(lastProduct)
  }

  function openCategoryManager(selectNewCategory = false) {
    setCategoryManagerType(categoryTypeForProductType(type))
    setCategoryName('')
    setEditingCategoryId('')
    setCategoryError('')
    setCategorySearch('')
    setCategorySearchOpen(false)
    setPendingCategoryDeleteId('')
    setSelectedCategoryId('')
    setCategoryBranchIds(selectNewCategory && selectedProductBranchIds.length
      ? selectedProductBranchIds
      : selectedBranchId ? [selectedBranchId] : [])
    setSelectCreatedCategory(selectNewCategory)
    setCategoryFormOpen(true)
    setCategoryModalOpen(true)
  }

  function switchCategoryManagerType(categoryType: ProductCategoryType) {
    if (categoryBusy || categoryType === categoryManagerType) return
    setCategoryManagerType(categoryType)
    setCategoryName('')
    setEditingCategoryId('')
    setCategoryError('')
    setCategorySearch('')
    setCategorySearchOpen(false)
    setPendingCategoryDeleteId('')
    setSelectedCategoryId('')
    setCategoryBranchIds(selectedBranchId ? [selectedBranchId] : [])
    setSelectCreatedCategory(false)
    setCategoryFormOpen(true)
  }

  function closeCategoryManager() {
    if (categoryBusy) return
    setCategoryModalOpen(false)
    setCategoryName('')
    setEditingCategoryId('')
    setCategoryError('')
    setCategorySearch('')
    setCategorySearchOpen(false)
    setPendingCategoryDeleteId('')
    setSelectedCategoryId('')
    setCategoryBranchIds([])
    setSelectCreatedCategory(false)
    setCategoryFormOpen(false)
  }

  function selectCategoryForEdit(category: ProductCategory) {
    if (category.categoryType !== categoryManagerType) return
    setSelectedCategoryId(category.id)
    setEditingCategoryId(category.id)
    setCategoryName(category.name)
    setCategoryBranchIds(category.branchIds)
    setCategoryError('')
    setPendingCategoryDeleteId('')
    setCategoryFormOpen(true)
    setCategorySearchOpen(false)
  }

  async function saveCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!workspace || !token || categoryBusy) return
    if (!categoryName.trim()) {
      setCategoryError(t.productManagement.categoryNameRequired)
      return
    }
    if (categoryBranchIds.length === 0) {
      setCategoryError(t.productManagement.categoryBranchRequired)
      return
    }
    setCategoryBusy(true)
    setCategoryError('')
    try {
      const path =
        `/api/tenants/${encodeURIComponent(workspace.tenantId)}` +
        `/branches/${encodeURIComponent(workspace.branchId)}/product-categories`
      const saved = await authedFetch<ProductCategory>(
        editingCategoryId
          ? `${path}/${encodeURIComponent(editingCategoryId)}`
          : path,
        token,
        onSessionExpired,
        {
          method: editingCategoryId ? 'PATCH' : 'POST',
          body: JSON.stringify({
            name: categoryName.trim(),
            ...(!editingCategoryId ? { categoryType: categoryManagerType } : {}),
            branchIds: categoryBranchIds,
          }),
        },
      )
      setProductCategories((current) => {
        const remaining = current.filter(({ id }) => id !== saved.id)
        return (saved.branchIds.includes(selectedBranchId)
          ? [...remaining, saved]
          : remaining).sort((left, right) =>
          left.categoryType.localeCompare(right.categoryType) ||
          left.name.localeCompare(right.name),
        )
      })
      setSelectedCategoryId(saved.id)
      setCategoryBranchIds(saved.branchIds)
      if (editingCategoryId) {
        setLoadedBranchId('')
        setRefresh((value) => value + 1)
      } else {
        if (
          selectCreatedCategory &&
          categoryManagerType === categoryTypeForProductType(type) &&
          saved.branchIds.includes(selectedBranchId)
        ) {
          setCategoryId(saved.id)
        }
        setSelectCreatedCategory(false)
      }
      setCategoryName(saved.name)
      setEditingCategoryId(saved.id)
      setCategoryError('')
      setCategoryFormOpen(true)
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : ''
      setCategoryError(
        message === 'Product category already exists'
          ? t.productManagement.categoryAlreadyExists
          : message === 'Product category is assigned to products in branches that would be removed'
            ? t.productManagement.categoryBranchInUse
            : message === 'Select one or more valid product category branches'
              ? t.productManagement.categoryBranchRequired
              : t.productManagement.requestFailed,
      )
    } finally {
      setCategoryBusy(false)
    }
  }

  async function deleteCategory(category: ProductCategory) {
    if (!workspace || !token || categoryBusy) return
    setCategoryBusy(true)
    setCategoryError('')
    try {
      const path =
        `/api/tenants/${encodeURIComponent(workspace.tenantId)}` +
        `/branches/${encodeURIComponent(workspace.branchId)}/product-categories/` +
        encodeURIComponent(category.id)
      await authedFetch<{ id: string }>(path, token, onSessionExpired, {
        method: 'DELETE',
      })
      setProductCategories((current) => current.filter(({ id }) => id !== category.id))
      if (selectedCategoryId === category.id) {
        setSelectedCategoryId('')
        setEditingCategoryId('')
        setCategoryName('')
        setCategoryBranchIds(selectedBranchId ? [selectedBranchId] : [])
        setCategoryFormOpen(true)
      }
      if (categoryFilter === category.id) setCategoryFilter('')
      if (categoryId === category.id) setCategoryId('')
      if (editingCategoryId === category.id) {
        setEditingCategoryId('')
        setCategoryName('')
      }
      setPendingCategoryDeleteId('')
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : ''
      setCategoryError(message === 'Product category is in use'
        ? t.productManagement.categoryInUse
        : t.productManagement.requestFailed)
      setPendingCategoryDeleteId('')
    } finally {
      setCategoryBusy(false)
    }
  }

  useImperativeHandle(ref, () => ({ openAddOrEditProduct, openCategoryManager }))

  useEffect(() => {
    if (mode !== 'products') return
    onAddOrEditReadyChange?.(
      Boolean(selectedBranchId && loadedBranchId === selectedBranchId),
    )
    return () => onAddOrEditReadyChange?.(false)
  }, [loadedBranchId, mode, onAddOrEditReadyChange, selectedBranchId])

  async function toggleEditingProductActive() {
    if (!editingProduct || !workspace || !token) return
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const path =
        `/api/tenants/${encodeURIComponent(workspace.tenantId)}` +
        `/branches/${encodeURIComponent(workspace.branchId)}/products/` +
        encodeURIComponent(editingProduct.id)
      await authedFetch<Product>(path, token, onSessionExpired, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !editingProduct.isActive }),
      })
      setNotice(t.productManagement.productUpdated)
      setLoadedBranchId('')
      setRefresh((value) => value + 1)
    } catch {
      setError(t.productManagement.requestFailed)
    } finally {
      setLoading(false)
    }
  }

  async function deleteEditingProduct() {
    if (!editingProduct || !workspace || !token || loading) return
    setDeleteConfirmOpen(false)
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const path =
        `/api/tenants/${encodeURIComponent(workspace.tenantId)}` +
        `/branches/${encodeURIComponent(workspace.branchId)}/products/` +
        encodeURIComponent(editingProduct.id)
      await authedFetch<{ id: string }>(path, token, onSessionExpired, {
        method: 'DELETE',
      })
      setProductModalOpen(false)
      setEditingProductId('')
      setNotice(t.productManagement.productDeleted)
      setLoadedBranchId('')
      setRefresh((value) => value + 1)
    } catch (caught) {
      setError(caught instanceof Error && caught.message === 'product-has-history'
        ? t.productManagement.productDeleteHasHistory
        : t.productManagement.requestFailed)
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="page-content product-management-page">
      {mode === 'inventory' && (
        <header className="product-management-heading">
          <div>
            <h1>{t.ui.cardInventory}</h1>
            <p>{t.productManagement.inventoryHint}</p>
          </div>
          {token && (
          <div className="product-management-actions">
            {onOpenPurchases && (
              <button type="button" className="button-primary" onClick={onOpenPurchases}>
                {t.productManagement.openPurchases}
              </button>
            )}
            {onOpenTransfers && (
              <button type="button" className="button-secondary" onClick={onOpenTransfers}>
                {t.productManagement.openTransfers}
              </button>
            )}
            <button type="button" className="button-secondary" onClick={logout}>
              {t.productManagement.logout}
            </button>
          </div>
          )}
        </header>
      )}

      <>
          {workspaces.length === 0 && (
            <p className="product-empty">{t.productManagement.noBranches}</p>
          )}

          {workspace && (
            <>
              <div className="product-filters product-filter-bar">
                <label className="branch-picker">
                  {t.productManagement.chooseBranch}
                  <select
                    value={selectedBranchId}
                    onChange={(event) => {
                      setProducts([])
                      setProductCategories([])
                      setCategoryFilter('')
                      setCounts([])
                      setLoadedBranchId('')
                      setError('')
                      setSelectedBranchId(event.target.value)
                    }}
                  >
                    {workspaces.map((branch) => (
                      <option key={`${branch.tenantId}:${branch.branchId}`} value={branch.branchId}>
                        {branch.tenantName} — {branch.branchName}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t.productManagement.search}
                  <input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
                <label>
                  {t.productManagement.type}
                  <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
                    <option value="">{t.productManagement.typeFilter}</option>
                    <option value="RAW_MATERIAL">{t.productManagement.rawMaterial}</option>
                    <option value="FINISHED_GOOD">{t.productManagement.finishedGood}</option>
                    <option value="RECIPE_PRODUCT">{t.productManagement.recipeProduct}</option>
                  </select>
                </label>
                <label className="product-section-filter">
                  {t.productManagement.filterBySection}
                  <select
                    value={categoryFilter}
                    onChange={(event) => setCategoryFilter(event.target.value)}
                  >
                    <option value="">{t.productManagement.categoryFilter}</option>
                    {productCategories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.categoryType === 'RAW_MATERIAL'
                          ? t.productManagement.rawMaterialGroup
                          : t.productManagement.salesSection}
                        : {category.name}
                      </option>
                    ))}
                    {hasUncategorizedProducts && (
                      <option value={uncategorizedFilter}>
                        {t.productManagement.uncategorizedFilter}
                      </option>
                    )}
                  </select>
                </label>
                <label className="product-low-stock-filter">
                  <input type="checkbox" checked={lowStockOnly} onChange={(event) => setLowStockOnly(event.target.checked)} />
                  {t.productManagement.lowStock}
                </label>
              </div>
              {loadedBranchId !== workspace.branchId && !error && (
                <p>{t.productManagement.loading}</p>
              )}
              {loadedBranchId === workspace.branchId && visibleProducts.length === 0 && (
                <div className="product-empty">
                  <p>{products.length > 0 && hasProductFilters
                    ? t.productManagement.noProductsMatch
                    : t.productManagement.noProducts}</p>
                  {products.length > 0 && hasProductFilters && (
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={() => {
                        setSearch('')
                        setTypeFilter('')
                        setCategoryFilter('')
                        setLowStockOnly(false)
                      }}
                    >
                      {t.productManagement.clearProductFilters}
                    </button>
                  )}
                </div>
              )}
              <div className={`product-list${mode === 'products' ? ' product-list-compact' : ''}`}>
                {visibleProducts.map((product) => (
                  <ProductCard
                    key={productFormKey(product)}
                    product={product}
                    token={token}
                    workspace={workspace}
                    t={t}
                    mode={mode}
                    onEdit={() => selectProductForEdit(product)}
                    onSessionExpired={onSessionExpired}
                  />
                ))}
              </div>

              {mode === 'inventory' && loadedBranchId === workspace.branchId && (
                <>
                  <form className="product-create-panel" onSubmit={(event) => void createCount(event)}>
                    <h2>{t.productManagement.stockCount}</h2>
                    <div className="inventory-count-table">
                      {products.filter((product) => product.isActive).map((product) => (
                        <label key={product.id}>
                          <span>{product.name} ({product.baseUnit})</span>
                          <span>{t.productManagement.stock}: {product.stock}</span>
                          <input
                            type="number"
                            min="0"
                            step="0.000001"
                            required
                            aria-label={`${t.productManagement.countedQuantity}: ${product.name}`}
                            value={countValues[product.id] ?? product.stock ?? '0'}
                            onChange={(event) => setCountValues((current) => ({
                              ...current, [product.id]: event.target.value,
                            }))}
                          />
                        </label>
                      ))}
                    </div>
                    <label className="product-note-field">
                      {t.productManagement.countNote}
                      <input maxLength={500} value={countNote} onChange={(event) => setCountNote(event.target.value)} />
                    </label>
                    <button className="button-primary" disabled={countBusy || !products.some((product) => product.isActive)}>
                      {t.productManagement.createCount}
                    </button>
                  </form>

                  <section className="product-create-panel">
                    <h2>{t.productManagement.stockCount}</h2>
                    {counts.length === 0 ? <p>{t.productManagement.noCounts}</p> : (
                      <div className="inventory-count-history">
                        {counts.map((count) => (
                          <article key={count.id}>
                            <div>
                              <strong>{count.status === 'APPROVED' ? t.productManagement.approved : t.productManagement.draft}</strong>
                              <span>{new Date(count.createdAt).toLocaleString()}</span>
                              {count.note && <span>{count.note}</span>}
                              <ul>
                                {count.items.map((item) => (
                                  <li key={item.productId}>
                                    {item.productName}: {item.expectedQuantity} → {item.countedQuantity} ({item.difference})
                                  </li>
                                ))}
                              </ul>
                            </div>
                            {count.status === 'DRAFT' && (
                              <button type="button" className="button-primary" disabled={countBusy} onClick={() => void approveCount(count.id)}>
                                {t.productManagement.approveCount}
                              </button>
                            )}
                          </article>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
            </>
          )}
        </>

      {categoryModalOpen && workspace && (
        <div
          className="product-modal-backdrop product-category-manager-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeCategoryManager()
          }}
        >
          <section
            className="product-modal product-category-manager"
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-category-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') closeCategoryManager()
            }}
          >
            <header className="product-modal-heading">
              <div>
                <h2 id="product-category-title">{t.productManagement.categoriesTitle}</h2>
                <p>{t.productManagement.categoryManagerHint}</p>
              </div>
              <button
                type="button"
                className="product-modal-close"
                aria-label={t.productManagement.close}
                onClick={closeCategoryManager}
                disabled={categoryBusy}
              >
                ×
              </button>
            </header>
            <div
              className="product-category-type-tabs"
              role="group"
              aria-label={t.productManagement.categoryTypeSelector}
            >
              <button
                type="button"
                className={categoryManagerType === 'SALES' ? 'button-primary' : 'button-secondary'}
                aria-pressed={categoryManagerType === 'SALES'}
                disabled={categoryBusy}
                onClick={() => switchCategoryManagerType('SALES')}
              >
                {t.productManagement.salesSection}
              </button>
              <button
                type="button"
                className={categoryManagerType === 'RAW_MATERIAL' ? 'button-primary' : 'button-secondary'}
                aria-pressed={categoryManagerType === 'RAW_MATERIAL'}
                disabled={categoryBusy}
                onClick={() => switchCategoryManagerType('RAW_MATERIAL')}
              >
                {t.productManagement.rawMaterialGroup}
              </button>
            </div>
            <div className="product-category-toolbar">
              <button
                type="button"
                className="button-secondary product-category-search-button"
                disabled={categoryBusy}
                onClick={() => {
                  setCategorySearch('')
                  setCategorySearchOpen(true)
                }}
              >
                {categoryManagerType === 'RAW_MATERIAL'
                  ? t.productManagement.searchRawMaterialGroups
                  : t.productManagement.searchCategory}
              </button>
              <button
                type="button"
                className="button-primary"
                disabled={categoryBusy}
                onClick={() => {
                  setEditingCategoryId('')
                  setCategoryName('')
                  setCategoryError('')
                  setCategoryBranchIds(selectedBranchId ? [selectedBranchId] : [])
                  setSelectedCategoryId('')
                  setPendingCategoryDeleteId('')
                  setCategoryFormOpen(true)
                }}
              >
                {categoryManagerType === 'RAW_MATERIAL'
                  ? t.productManagement.newRawMaterialGroup
                  : t.productManagement.newCategory}
              </button>
              <div className="product-category-navigation">
                <button
                  type="button"
                  className="button-secondary"
                  disabled={categoryBusy || selectedCategoryIndex <= 0}
                  onClick={() => {
                    selectCategoryForEdit(categoryManagerCategories[selectedCategoryIndex - 1])
                  }}
                >
                  {t.productManagement.previous}
                </button>
                <span>
                  {selectedCategoryIndex < 0
                    ? `0 / ${categoryManagerCategories.length}`
                    : `${selectedCategoryIndex + 1} / ${categoryManagerCategories.length}`}
                </span>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={categoryBusy || selectedCategoryIndex >= categoryManagerCategories.length - 1}
                  onClick={() => {
                    const nextIndex = selectedCategoryIndex < 0 ? 0 : selectedCategoryIndex + 1
                    selectCategoryForEdit(categoryManagerCategories[nextIndex])
                  }}
                >
                  {t.productManagement.next}
                </button>
              </div>
              <button
                type="button"
                className="button-secondary"
                disabled={categoryBusy || !selectedCategory || Boolean(editingCategoryId)}
                onClick={() => {
                  if (!selectedCategory) return
                  selectCategoryForEdit(selectedCategory)
                }}
              >
                {t.productManagement.editCategory}
              </button>
              <button
                type="button"
                className="button-secondary product-delete-button"
                disabled={categoryBusy || !selectedCategory}
                onClick={() => {
                  if (selectedCategory) setPendingCategoryDeleteId(selectedCategory.id)
                  setCategoryError('')
                }}
              >
                {t.productManagement.deleteCategory}
              </button>
            </div>
            {categoryError && <p className="product-error" role="alert">{categoryError}</p>}
            {selectedCategory && pendingCategoryDeleteId === selectedCategory.id && (
              <div className="product-category-confirm product-category-delete-confirm">
                <span>{t.productManagement.deleteCategoryConfirm}</span>
                <button
                  type="button"
                  className="button-secondary product-delete-button"
                  disabled={categoryBusy}
                  onClick={() => void deleteCategory(selectedCategory)}
                >
                  {t.productManagement.confirmCategoryDelete}
                </button>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={categoryBusy}
                  onClick={() => setPendingCategoryDeleteId('')}
                >
                  {t.productManagement.cancelCategoryDelete}
                </button>
              </div>
            )}
            {categoryFormOpen && (
              <form className="product-create-form product-category-form" onSubmit={(event) => void saveCategory(event)}>
              <h3 className="product-category-form-title">
                {editingCategoryId
                  ? categoryManagerType === 'RAW_MATERIAL'
                    ? t.productManagement.editRawMaterialGroupTitle
                    : t.productManagement.editCategoryTitle
                  : categoryManagerType === 'RAW_MATERIAL'
                    ? t.productManagement.newRawMaterialGroupTitle
                    : t.productManagement.newCategoryTitle}
              </h3>
              <label className="product-category-name-field">
                {t.productManagement.categoryName}
                <input
                  required
                  maxLength={120}
                  value={categoryName}
                  onChange={(event) => setCategoryName(event.target.value)}
                  autoComplete="off"
                  autoFocus
                />
              </label>
              <div
                className="product-category-branches"
                role="group"
                aria-label={t.productManagement.categoryBranches}
              >
                <div className="product-category-branches-heading">
                  <strong>{t.productManagement.categoryBranches}</strong>
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={categoryBusy || tenantBranches.length === 0}
                    onClick={() => setCategoryBranchIds(tenantBranches.map(({ branchId }) => branchId))}
                  >
                    {t.productManagement.allBranches}
                  </button>
                </div>
                <div className="product-branch-options">
                  {tenantBranches.map((branch) => (
                    <label key={branch.branchId} className="product-branch-option">
                      <input
                        type="checkbox"
                        checked={categoryBranchIds.includes(branch.branchId)}
                        onChange={(event) => {
                          setCategoryBranchIds((current) => event.target.checked
                            ? [...current, branch.branchId]
                            : current.filter((id) => id !== branch.branchId))
                        }}
                      />
                      <span>{branch.branchName}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="product-modal-actions">
                <button type="submit" className="button-primary" disabled={categoryBusy}>
                  {t.productManagement.saveCategory}
                </button>
                {editingCategoryId && (
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={categoryBusy}
                    onClick={() => {
                      setEditingCategoryId('')
                      setCategoryName('')
                      setCategoryError('')
                      setCategoryBranchIds(selectedBranchId ? [selectedBranchId] : [])
                      setCategoryFormOpen(false)
                    }}
                  >
                    {t.productManagement.cancelCategoryEdit}
                  </button>
                )}
              </div>
              </form>
            )}
          </section>
        </div>
      )}
      {categorySearchOpen && (
        <div
          className="product-search-backdrop product-category-search-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setCategorySearchOpen(false)
          }}
        >
          <section
            className="product-search-dialog product-category-search-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="search-category-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                setCategorySearchOpen(false)
              }
            }}
          >
            <header className="product-modal-heading">
              <h3 id="search-category-title">
                {categoryManagerType === 'RAW_MATERIAL'
                  ? t.productManagement.searchRawMaterialGroups
                  : t.productManagement.searchCategory}
              </h3>
              <button
                type="button"
                className="product-modal-close"
                aria-label={t.productManagement.close}
                onClick={() => setCategorySearchOpen(false)}
              >
                ×
              </button>
            </header>
            <label className="product-modal-search">
              {categoryManagerType === 'RAW_MATERIAL'
                ? t.productManagement.searchRawMaterialGroups
                : t.productManagement.categorySearch}
              <input
                type="search"
                autoComplete="off"
                autoFocus
                value={categorySearch}
                onChange={(event) => setCategorySearch(event.target.value)}
              />
            </label>
            <div className="product-search-results">
              {categorySearchResults.length === 0
                ? (
                  <p>{categoryManagerCategories.length === 0
                    ? categoryManagerType === 'RAW_MATERIAL'
                      ? t.productManagement.noRawMaterialGroups
                      : t.productManagement.noCategories
                    : t.productManagement.noCategorySearchResults}</p>
                )
                : categorySearchResults.map((category) => (
                  <button
                    type="button"
                    key={category.id}
                    onClick={() => selectCategoryForEdit(category)}
                  >
                    <span>{category.branchIds.map((branchId) =>
                      tenantBranches.find(({ branchId: id }) => id === branchId)?.branchName ?? branchId,
                    ).join('، ')}</span>
                    <strong>{category.name}</strong>
                  </button>
                ))}
            </div>
          </section>
        </div>
      )}
      {productModalOpen && workspace && (
        <div
          className="product-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeProductModal()
          }}
        >
          <section
            className="product-modal product-edit-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-editor-title"
          >
            <header className="product-modal-heading">
              <div>
                <h2 id="product-editor-title">{t.productManagement.addOrEditProduct}</h2>
                <p>{t.productManagement.createProductHint}</p>
              </div>
              <button
                type="button"
                className="product-modal-close"
                aria-label={t.productManagement.close}
                onClick={closeProductModal}
                disabled={loading}
              >
                ×
              </button>
            </header>
            <div className="product-editor-toolbar">
              <button
                type="button"
                className="button-secondary"
                disabled={!editingProduct || editingIndex <= 0}
                onClick={() => selectProductForEdit(productNavigation[editingIndex - 1])}
              >
                {t.productManagement.previous}
              </button>
              <button
                type="button"
                className="button-secondary"
                disabled={!editingProduct || editingIndex >= productNavigation.length - 1}
                onClick={() => selectProductForEdit(productNavigation[editingIndex + 1])}
              >
                {t.productManagement.next}
              </button>
              <button
                type="button"
                className="button-secondary"
                onClick={() => {
                  setEditSearch('')
                  setProductSearchOpen(true)
                }}
              >
                {t.productManagement.searchProduct}
              </button>
              <button
                type="button"
                className="button-primary"
                onClick={openNewProductModal}
              >
                {t.productManagement.newProduct}
              </button>
            </div>
            {productSearchOpen && (
              <div
                className="product-search-backdrop"
                onMouseDown={(event) => {
                  if (event.target === event.currentTarget) setProductSearchOpen(false)
                }}
              >
                <section
                  className="product-search-dialog"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="search-product-title"
                >
                  <header className="product-modal-heading">
                    <h3 id="search-product-title">{t.productManagement.searchProductToEdit}</h3>
                    <button
                      type="button"
                      className="product-modal-close"
                      aria-label={t.productManagement.close}
                      onClick={() => setProductSearchOpen(false)}
                    >
                      ×
                    </button>
                  </header>
                  <label className="product-modal-search">
                    {t.productManagement.searchProductToEdit}
                    <input
                      autoComplete="off"
                      autoFocus
                      value={editSearch}
                      onChange={(event) => setEditSearch(event.target.value)}
                    />
                  </label>
                  <div className="product-search-results">
                    {editMatches.length === 0
                      ? <p>{t.productManagement.noProducts}</p>
                      : editMatches.map((product) => (
                        <button
                          type="button"
                          key={product.id}
                          onClick={() => selectProductForEdit(product)}
                        >
                          <span>{product.sku}</span>
                          <strong>{product.name}</strong>
                        </button>
                      ))}
                  </div>
                </section>
              </div>
            )}
            <form
              className="product-create-form"
              onChange={() => {
                if (!editingProduct && createdSku) {
                  setCreatedSku('')
                  setCreatedBarcode('')
                  setNotice('')
                }
              }}
              onSubmit={(event) => void saveProduct(event)}
            >
              <div
                className="product-branch-selector"
                role="group"
                aria-label={t.productManagement.productBranches}
              >
                <span className="product-branch-selector-label">
                  {t.productManagement.productBranches}
                </span>
                  <button
                    type="button"
                    className="button-secondary product-branch-select-all"
                    onClick={() => setSelectedProductBranchIds(tenantBranches.map(({ branchId }) => branchId))}
                    disabled={tenantBranches.length === 0}
                  >
                    {t.productManagement.allBranches}
                  </button>
                  <div className="product-branch-options">
                    {tenantBranches.map((branch) => (
                      <label key={branch.branchId} className="product-branch-option">
                        <input
                          type="checkbox"
                          checked={selectedProductBranchIds.includes(branch.branchId)}
                          onChange={(event) => {
                            setSelectedProductBranchIds((current) => event.target.checked
                              ? [...current, branch.branchId]
                              : current.filter((branchId) => branchId !== branch.branchId))
                          }}
                        />
                        <span>{branch.branchName}</span>
                      </label>
                    ))}
                  </div>
              </div>
              <div className="product-edit-grid product-create-identity-grid">
                <label>
                  {editingProduct || createdSku
                    ? t.productManagement.sku
                    : t.productManagement.nextCodePreview}
                  <input
                    dir="ltr"
                    value={editingProduct?.sku ?? createCodePreview}
                    readOnly
                    placeholder={codePreviewLoading
                      ? t.productManagement.codePreviewLoading
                      : t.productManagement.codeGeneratedOnSave}
                  />
                </label>
                <label>
                  {t.productManagement.name}
                  <input
                    required
                    maxLength={200}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <label>
                  {t.productManagement.type}
                  <select value={type} onChange={(event) => {
                    const nextType = event.target.value as Product['type']
                    setType(nextType)
                    setPrice(nextType === 'RAW_MATERIAL' ? '0' : type === 'RAW_MATERIAL' ? '' : price)
                  if (categoryTypeForProductType(nextType) !== categoryTypeForProductType(type)) {
                    setCategoryId('')
                  }
                    if (!editingProduct) void loadNextProductCode(nextType)
                  }}>
                    <option value="RAW_MATERIAL">{t.productManagement.rawMaterial}</option>
                    <option value="FINISHED_GOOD">{t.productManagement.finishedGood}</option>
                    <option value="RECIPE_PRODUCT">{t.productManagement.recipeProduct}</option>
                  </select>
                </label>
                <div className="product-section-picker">
                  <label htmlFor="product-section-select">
                    {type === 'RAW_MATERIAL'
                      ? t.productManagement.rawMaterialGroup
                      : t.productManagement.salesSection}
                  </label>
                  <div className="product-section-control">
                    <select
                      id="product-section-select"
                      required
                      value={categoryId}
                      onChange={(event) => setCategoryId(event.target.value)}
                    >
                      <option value="">
                        {type === 'RAW_MATERIAL'
                          ? t.productManagement.selectRawMaterialGroup
                          : t.productManagement.selectCategory}
                      </option>
                      {productAssignableCategories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="button-secondary product-category-add"
                      onClick={() => openCategoryManager(true)}
                    >
                      {type === 'RAW_MATERIAL'
                        ? t.productManagement.manageRawMaterialGroupsAction
                        : t.productManagement.manageSectionsAction}
                    </button>
                  </div>
                  <span className="product-section-hint">
                    {productAssignableCategories.length === 0
                      ? type === 'RAW_MATERIAL'
                        ? t.productManagement.noRawMaterialGroups
                        : t.productManagement.noCategories
                      : type === 'RAW_MATERIAL'
                        ? t.productManagement.rawMaterialGroupSelectionHint
                        : t.productManagement.sectionSelectionHint}
                  </span>
                </div>
                <p className="product-type-hint">
                  {type === 'RAW_MATERIAL'
                    ? t.productManagement.rawMaterialHelp
                    : type === 'RECIPE_PRODUCT'
                      ? t.productManagement.recipeProductHelp
                      : t.productManagement.finishedGoodHelp}
                </p>
                <p className="product-type-hint">
                  {type === 'RAW_MATERIAL'
                    ? t.productManagement.rawMaterialCostHint
                    : type === 'RECIPE_PRODUCT'
                      ? t.productManagement.recipeCostHint
                      : t.productManagement.purchaseCostHint}
                </p>
                {codePreviewError && (
                  <p className="product-type-hint product-error" role="alert">
                    {codePreviewError}
                  </p>
                )}
              </div>
              <div className="product-edit-grid product-create-stock-grid">
                <label>
                  {t.productManagement.baseUnit}
                  <select value={baseUnit} onChange={(event) => setBaseUnit(event.target.value)}>
                    <option value="g">{t.productManagement.unitGram}</option>
                    <option value="ml">{t.productManagement.unitMilliliter}</option>
                    <option value="piece">{t.productManagement.unitPiece}</option>
                  </select>
                </label>
                {type !== 'RAW_MATERIAL' && (
                  <label>
                    {t.productManagement.price}
                    <input required inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
                  </label>
                )}
                <label>
                  {t.productManagement.reorderLevel}
                  <input required inputMode="decimal" value={reorderLevel} onChange={(event) => setReorderLevel(event.target.value)} />
                </label>
                <label>
                  {editingProduct || createdBarcode
                    ? t.productManagement.barcode
                    : t.productManagement.barcodePreview}
                  <input
                    value={editingProduct
                      ? editingProduct.barcode ?? editingProduct.sku
                      : createBarcodePreview}
                    readOnly
                    placeholder={t.productManagement.barcodeGeneratedOnSave}
                  />
                </label>
                <label>
                  {t.productManagement.externalBarcode}
                  <input maxLength={128} value={barcode} onChange={(event) => setBarcode(event.target.value)} />
                </label>
                <p className="product-type-hint">{t.productManagement.baseUnitHelp}</p>
              </div>
              {error && <p className="product-error" role="alert">{error}</p>}
              {notice && <p className="product-success" role="status">{notice}</p>}
              <div className="product-modal-actions">
                <button
                  type="submit"
                  className="button-primary"
                  disabled={loading || selectedProductBranchIds.length === 0}
                >
                  {editingProduct ? t.productManagement.save : t.productManagement.addProduct}
                </button>
                {editingProduct && (
                  <>
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={loading}
                      onClick={() => void toggleEditingProductActive()}
                    >
                      {editingProduct.isActive
                        ? t.productManagement.deactivate
                        : t.productManagement.activate}
                    </button>
                    <button
                      type="button"
                      className="button-secondary product-delete-button"
                      disabled={loading}
                      onClick={() => setDeleteConfirmOpen(true)}
                    >
                      {t.productManagement.deleteProduct}
                    </button>
                  </>
                )}
                {recipeSetupNeeded && onOpenRecipes && (
                  <button type="button" className="button-secondary" onClick={onOpenRecipes}>
                    {t.productManagement.openRecipeSetup}
                  </button>
                )}
              </div>
            </form>
          </section>
        </div>
      )}
      {!productModalOpen && error && <p className="product-error" role="alert">{error}</p>}
      {!productModalOpen && notice && <p className="product-success" role="status">{notice}</p>}
      {deleteConfirmOpen && editingProduct && (
        <div
          className="product-modal-backdrop product-confirm-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !loading) {
              setDeleteConfirmOpen(false)
            }
          }}
        >
          <section
            className="product-modal product-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="product-delete-title"
            aria-describedby="product-delete-description"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !loading) {
                setDeleteConfirmOpen(false)
              }
            }}
          >
            <h3 id="product-delete-title">{t.productManagement.deleteProduct}</h3>
            <p id="product-delete-description">
              {t.productManagement.deleteProductConfirm}
            </p>
            <div className="product-modal-actions product-confirm-actions">
              <button
                type="button"
                className="button-secondary"
                disabled={loading}
                autoFocus
                onClick={() => setDeleteConfirmOpen(false)}
              >
                {t.productManagement.close}
              </button>
              <button
                type="button"
                className="button-primary product-confirm-delete"
                disabled={loading}
                onClick={() => void deleteEditingProduct()}
              >
                {t.productManagement.deleteProduct}
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  )
})

export default ProductManagementPage
