import React, { useMemo, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  ClipboardList,
  AlertTriangle,
  RefreshCw,
  Search,
  Layers,
  CalendarClock,
  Plus,
  CheckCircle2,
  FileDown,
  Printer,
  ShoppingBag,
  Lock,
  ScanBarcode,
  Save,
  Trash2,
  Eye,
  Store as StoreIcon,
  ArrowLeftRight,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts } from '../contexts/DraftContext';
import { ProductImage } from '../components/common/ProductImage';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { PhoneInput } from '../components/common/PhoneInput';
import {
  QuickAddFkButton,
  QuickCategoryModal,
  QuickProductModal,
  QuickStoreModal,
  QuickSupplierModal,
} from '../components/common/QuickEntityModals';
import {
  adjustBatchRemainingQty,
  adjustProductStock,
  cancelInventoryCount,
  createInventoryCountSession,
  createStockBatch,
  exportInventoryCountPdf,
  getBatchExpiryStatus,
  printInventoryCountReport,
  saveInventoryCountLines,
  validateInventoryCount,
} from '../services/inventoryService';
import {
  cancelStockTransfer,
  createStockTransfer,
  createStoreLocation,
  ensureStoreStocksForStore,
  exportTransferPdf,
  printTransferOrder,
  receiveStockTransfer,
} from '../services/storeTransferService';
import { verifyTenantAdminPin } from '../utils/adminPin';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { formatCurrency, formatDate, formatDateTime } from '../utils/formatters';
import type {
  InventoryCount,
  InventoryCountLine,
  Product,
  StockBatch,
  StockMovementType,
  StockTransfer,
  StoreType,
} from '../types/database';

interface StockPageProps {
  onNavigatePurchases?: () => void;
}

type StockTab = 'levels' | 'batches' | 'inventories' | 'transfers' | 'alerts' | 'history';
type BatchFilter = 'all' | 'expired' | 'urgent' | 'soon' | 'active';

export const StockPage: React.FC<StockPageProps> = ({ onNavigatePurchases }) => {
  const { activeTenant, activeTenantId, stores, settings, subscription, isOnline } = useTenant();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();
  const { setDraft } = useDrafts();

  const [tab, setTab] = useState<StockTab>('levels');
  const [search, setSearch] = useState('');

  // Quick manual adjustment modal
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedProd, setSelectedProd] = useState<Product | null>(null);
  const [moveType, setMoveType] = useState<StockMovementType>('in');
  const [qtyInput, setQtyInput] = useState('10');
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // Batch (Lot) creation & adjustment modals
  const [batchFilter, setBatchFilter] = useState<BatchFilter>('all');
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchProdId, setBatchProdId] = useState('');
  const [batchNumInput, setBatchNumInput] = useState('');
  const [batchQtyInput, setBatchQtyInput] = useState('10');
  const [batchExpInput, setBatchExpInput] = useState('');
  const [batchCostInput, setBatchCostInput] = useState('');
  const [batchSupplierId, setBatchSupplierId] = useState('');
  const [batchAddToStock, setBatchAddToStock] = useState(true);
  const [batchError, setBatchError] = useState<string | null>(null);

  const [adjustBatchTarget, setAdjustBatchTarget] = useState<StockBatch | null>(null);
  const [adjustBatchQty, setAdjustBatchQty] = useState('0');
  const [adjustBatchReason, setAdjustBatchReason] = useState('');
  const [adjustBatchError, setAdjustBatchError] = useState<string | null>(null);

  // Physical Inventory Count state
  const [newInvModalOpen, setNewInvModalOpen] = useState(false);
  const [newInvCategoryId, setNewInvCategoryId] = useState('');
  const [newInvNotes, setNewInvNotes] = useState('');
  const [activeCountId, setActiveCountId] = useState<string | null>(null);
  const [draftLinesMap, setDraftLinesMap] = useState<Record<string, InventoryCountLine[]>>({});
  const [invSearch, setInvSearch] = useState('');
  const [invPinModalOpen, setInvPinModalOpen] = useState(false);
  const [invPinInput, setInvPinInput] = useState('');
  const [invPinError, setInvPinError] = useState<string | null>(null);
  const [invBusy, setInvBusy] = useState(false);
  const [cancelCountTarget, setCancelCountTarget] = useState<InventoryCount | null>(null);
  const [inspectCount, setInspectCount] = useState<InventoryCount | null>(null);

  // History filter
  const [movFilter, setMovFilter] = useState<string>('all');

  // Multi-store & Transfers state
  const [storeModalOpen, setStoreModalOpen] = useState(false);
  const [storeForm, setStoreForm] = useState({
    name: '',
    code: '',
    storeType: 'retail' as StoreType,
    city: '',
    address: '',
    phone: '',
  });
  const [storeError, setStoreError] = useState<string | null>(null);
  const [selectedMatrixStoreId, setSelectedMatrixStoreId] = useState<string>('');

  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [trfFromId, setTrfFromId] = useState('');
  const [trfToId, setTrfToId] = useState('');
  const [trfNotes, setTrfNotes] = useState('');
  const [trfLines, setTrfLines] = useState<Array<{ productId: string; quantity: string }>>([]);
  const [trfError, setTrfError] = useState<string | null>(null);
  const [cancelTransferTarget, setCancelTransferTarget] = useState<StockTransfer | null>(null);
  const [quickProductTarget, setQuickProductTarget] = useState<
    { type: 'batch' } | { type: 'transfer'; idx: number } | null
  >(null);
  const [quickSupplierOpen, setQuickSupplierOpen] = useState(false);
  const [quickCategoryOpen, setQuickCategoryOpen] = useState(false);
  const [quickStoreTarget, setQuickStoreTarget] = useState<'from' | 'to' | null>(null);

  const products =
    useLiveQuery(
      () => db.products.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const productBarcodes =
    useLiveQuery(
      () => db.productBarcodes.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const categories =
    useLiveQuery(
      () => db.categories.where('tenant_id').equals(activeTenantId).sortBy('sort_order'),
      [activeTenantId]
    ) || [];
  const suppliers =
    useLiveQuery(
      () => db.suppliers.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const batches =
    useLiveQuery(
      () => db.stockBatches.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const inventoryCounts =
    useLiveQuery(
      () => db.inventoryCounts.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];
  const allCountLines =
    useLiveQuery(
      () => db.inventoryCountLines.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const movements =
    useLiveQuery(
      () => db.stockMovements.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];
  const storeStocks =
    useLiveQuery(
      () => db.storeStocks.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const stockTransfers =
    useLiveQuery(
      () => db.stockTransfers.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];
  const stockTransferItems =
    useLiveQuery(
      () => db.stockTransferItems.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const saasPlans = useLiveQuery(() => db.saasPlans.toArray(), []) || [];

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const varianceAuthThreshold = settings?.inventory_variance_auth_threshold ?? 5000;
  const canAdjust = hasPermission('stock.adjust');
  const canPurchase = hasPermission('purchases.write');

  const maxStoresAllowed = useMemo(() => {
    const planDef = subscription ? saasPlans.find((p) => p.code === subscription.plan) : undefined;
    return subscription?.max_stores ?? planDef?.max_stores ?? 9999;
  }, [subscription, saasPlans]);

  const storeStockLookup = useMemo(() => {
    const map = new Map<string, number>();
    for (const ss of storeStocks) {
      map.set(`${ss.store_id}::${ss.product_id}`, ss.quantity);
    }
    return map;
  }, [storeStocks]);

  const getStoreProductQty = (storeId: string, prod: Product) => {
    const key = `${storeId}::${prod.id}`;
    if (storeStockLookup.has(key)) return storeStockLookup.get(key) || 0;
    const st = stores.find((s) => s.id === storeId);
    return st?.is_default ? prod.stock_qty : 0;
  };

  const altBarcodeToProductId = useMemo(() => {
    const map = new Map<string, string>();
    for (const pb of productBarcodes) {
      map.set(pb.barcode.toLowerCase(), pb.product_id);
    }
    return map;
  }, [productBarcodes]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    const altPid = altBarcodeToProductId.get(q);
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q) ||
        altPid === p.id
    );
  }, [products, search, altBarcodeToProductId]);

  const lowStockList = useMemo(
    () =>
      products
        .filter((p) => p.stock_qty <= p.min_stock_threshold)
        .sort((a, b) => a.stock_qty - b.stock_qty),
    [products]
  );

  const stockValuation = useMemo(() => {
    let costValue = 0;
    let retailValue = 0;
    for (const p of products) {
      costValue += p.purchase_price * p.stock_qty;
      retailValue += p.sale_price * p.stock_qty;
    }
    const expSoonBatches = batches.filter((b) => {
      if (b.remaining_qty <= 0 || !b.expiration_date) return false;
      const st = getBatchExpiryStatus(b.expiration_date);
      return st.code === 'expired' || st.code === 'urgent' || st.code === 'soon';
    });
    return {
      costValue: Math.round(costValue * 100) / 100,
      retailValue: Math.round(retailValue * 100) / 100,
      expAlertCount: expSoonBatches.length,
    };
  }, [products, batches]);

  const filteredBatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...batches]
      .filter((b) => {
        if (q && !b.product_name.toLowerCase().includes(q) && !b.batch_number.toLowerCase().includes(q)) {
          return false;
        }
        const st = getBatchExpiryStatus(b.expiration_date);
        if (batchFilter === 'expired') return b.remaining_qty > 0 && st.code === 'expired';
        if (batchFilter === 'urgent') return b.remaining_qty > 0 && (st.code === 'expired' || st.code === 'urgent');
        if (batchFilter === 'soon') return b.remaining_qty > 0 && (st.code === 'expired' || st.code === 'urgent' || st.code === 'soon');
        if (batchFilter === 'active') return b.remaining_qty > 0;
        return true;
      })
      .sort((a, b) => {
        if (a.expiration_date && b.expiration_date) return a.expiration_date.localeCompare(b.expiration_date);
        if (a.expiration_date) return -1;
        if (b.expiration_date) return 1;
        return b.created_at.localeCompare(a.created_at);
      });
  }, [batches, batchFilter, search]);

  const filteredMovements = useMemo(() => {
    const q = search.trim().toLowerCase();
    return movements.filter((m) => {
      if (movFilter !== 'all' && m.movement_type !== movFilter) return false;
      if (q && !m.product_name.toLowerCase().includes(q) && !(m.reason || '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [movements, movFilter, search]);

  const openMovementModal = (prod: Product, type: StockMovementType) => {
    setFormError(null);
    setSelectedProd(prod);
    setMoveType(type);
    setQtyInput(type === 'inventory' ? String(prod.stock_qty) : '10');
    setReason(
      type === 'in'
        ? 'Approvisionnement manuel'
        : type === 'out'
          ? 'Sortie / perte / casse'
          : 'Inventaire physique'
    );
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setFormError(reqErr);
      return;
    }
    if (!selectedProd || !user) return;
    try {
      await adjustProductStock({
        tenantId: activeTenantId,
        productId: selectedProd.id,
        movementType: moveType,
        quantityInput: parseInt(qtyInput, 10) || 0,
        reason: reason.trim(),
        userId: user.id,
        userName: user.full_name,
      });
      setModalOpen(false);
      showToast('Stock mis à jour', `${selectedProd.name} actualisé avec traçabilité.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Échec ajustement';
      setFormError(msg);
      showToast('Erreur', msg, 'error');
    }
  };

  const openCreateBatch = () => {
    setBatchError(null);
    const defaultProd = products[0];
    setBatchProdId(defaultProd?.id || '');
    setBatchNumInput(`LOT-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(10 + Math.random() * 89)}`);
    setBatchQtyInput('20');
    setBatchExpInput('');
    setBatchCostInput(defaultProd ? String(defaultProd.purchase_price) : '0');
    setBatchSupplierId('');
    setBatchAddToStock(true);
    setBatchModalOpen(true);
  };

  const handleCreateBatch = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBatchError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setBatchError(reqErr);
      return;
    }
    if (!user) return;
    const sup = suppliers.find((s) => s.id === batchSupplierId);
    try {
      const created = await createStockBatch({
        tenantId: activeTenantId,
        productId: batchProdId,
        batchNumber: batchNumInput,
        quantity: parseInt(batchQtyInput, 10) || 0,
        expirationDate: batchExpInput || undefined,
        unitCost: parseFloat(batchCostInput) || 0,
        supplierId: sup?.id,
        supplierName: sup?.name,
        addToProductStock: batchAddToStock,
        userId: user.id,
        userName: user.full_name,
      });
      setBatchModalOpen(false);
      showToast('Lot enregistré', `Lot ${created.batch_number} créé.`, 'success');
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : 'Erreur création lot');
    }
  };

  const handleAdjustBatch = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAdjustBatchError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setAdjustBatchError(reqErr);
      return;
    }
    if (!adjustBatchTarget || !user) return;
    try {
      await adjustBatchRemainingQty({
        tenantId: activeTenantId,
        batchId: adjustBatchTarget.id,
        newRemainingQty: parseInt(adjustBatchQty, 10) || 0,
        reason: adjustBatchReason.trim(),
        userId: user.id,
        userName: user.full_name,
      });
      setAdjustBatchTarget(null);
      showToast('Lot mis à jour', `Quantité du lot ${adjustBatchTarget.batch_number} ajustée.`, 'success');
    } catch (err) {
      setAdjustBatchError(err instanceof Error ? err.message : 'Erreur ajustement lot');
    }
  };

  // Active inventory count helpers
  const activeCount = useMemo(
    () => inventoryCounts.find((c) => c.id === activeCountId && c.status === 'draft') || null,
    [inventoryCounts, activeCountId]
  );

  const activeCountLines = useMemo(() => {
    if (!activeCount) return [];
    if (draftLinesMap[activeCount.id]) return draftLinesMap[activeCount.id];
    return allCountLines.filter((l) => l.count_id === activeCount.id);
  }, [activeCount, draftLinesMap, allCountLines]);

  const activeCountMetrics = useMemo(() => {
    let discrepancy = 0;
    let netQty = 0;
    let netValue = 0;
    for (const l of activeCountLines) {
      const vQty = l.counted_qty - l.expected_qty;
      if (vQty !== 0) discrepancy++;
      netQty += vQty;
      netValue += vQty * l.unit_cost;
    }
    return {
      discrepancy,
      netQty,
      netValue: Math.round(netValue * 100) / 100,
    };
  }, [activeCountLines]);

  const filteredActiveCountLines = useMemo(() => {
    const q = invSearch.trim().toLowerCase();
    if (!q) return activeCountLines;
    const altPid = altBarcodeToProductId.get(q);
    return activeCountLines.filter(
      (l) =>
        l.product_name.toLowerCase().includes(q) ||
        l.sku.toLowerCase().includes(q) ||
        l.barcode.toLowerCase().includes(q) ||
        altPid === l.product_id
    );
  }, [activeCountLines, invSearch, altBarcodeToProductId]);

  const handleStartInventoryCount = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!user) return;
    const cat = categories.find((c) => c.id === newInvCategoryId);
    try {
      const res = await createInventoryCountSession({
        tenantId: activeTenantId,
        categoryId: cat?.id,
        categoryName: cat?.name || 'Tout le catalogue',
        notes: newInvNotes,
        userId: user.id,
        userName: user.full_name,
      });
      setDraftLinesMap((prev) => ({ ...prev, [res.count.id]: res.lines }));
      setActiveCountId(res.count.id);
      setNewInvModalOpen(false);
      setNewInvNotes('');
      setTab('inventories');
      showToast('Inventaire démarré', `Session ${res.count.count_number} ouverte (${res.lines.length} articles).`, 'success');
    } catch (err) {
      showToast('Impossible de démarrer', err instanceof Error ? err.message : 'Erreur', 'warning');
    }
  };

  const updateCountedLine = (lineId: string, newQty: number) => {
    if (!activeCount) return;
    const cleanQty = Math.max(0, Math.floor(newQty));
    setDraftLinesMap((prev) => {
      const base = prev[activeCount.id] || allCountLines.filter((l) => l.count_id === activeCount.id);
      const next = base.map((l) => {
        if (l.id !== lineId) return l;
        const vQty = cleanQty - l.expected_qty;
        return {
          ...l,
          counted_qty: cleanQty,
          variance_qty: vQty,
          variance_value: Math.round(vQty * l.unit_cost * 100) / 100,
        };
      });
      return { ...prev, [activeCount.id]: next };
    });
  };

  const handleInvScanKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || !invSearch.trim() || !activeCount) return;
    e.preventDefault();
    const q = invSearch.trim().toLowerCase();
    const altPid = altBarcodeToProductId.get(q);
    const match = activeCountLines.find(
      (l) => l.barcode.toLowerCase() === q || l.sku.toLowerCase() === q || (altPid && l.product_id === altPid)
    );
    if (match) {
      updateCountedLine(match.id, match.counted_qty + 1);
      showToast('+1 scanné', `${match.product_name} → compté : ${match.counted_qty + 1}`, 'info');
      setInvSearch('');
    }
  };

  const handleSaveInvDraft = async () => {
    if (!activeCount) return;
    setInvBusy(true);
    try {
      await saveInventoryCountLines({
        tenantId: activeTenantId,
        countId: activeCount.id,
        lines: activeCountLines,
      });
      showToast('Brouillon enregistré', `Session ${activeCount.count_number} sauvegardée.`, 'success');
    } catch (err) {
      showToast('Erreur', err instanceof Error ? err.message : 'Sauvegarde impossible', 'error');
    } finally {
      setInvBusy(false);
    }
  };

  const triggerValidateInventory = () => {
    if (!activeCount) return;
    if (Math.abs(activeCountMetrics.netValue) >= varianceAuthThreshold) {
      setInvPinInput('');
      setInvPinError(null);
      setInvPinModalOpen(true);
    } else {
      void executeValidateInventory();
    }
  };

  const executeValidateInventory = async (authorizedBy?: string) => {
    if (!activeCount || !user) return;
    setInvBusy(true);
    try {
      const validated = await validateInventoryCount({
        tenantId: activeTenantId,
        countId: activeCount.id,
        lines: activeCountLines,
        userId: user.id,
        userName: user.full_name,
        authorizedBy,
      });
      setInvPinModalOpen(false);
      setActiveCountId(null);
      showToast(
        'Inventaire validé',
        `${validated.count_number} appliqué (${validated.discrepancy_items} écart(s) corrigé(s)).`,
        'success'
      );
    } catch (err) {
      showToast('Erreur validation', err instanceof Error ? err.message : 'Échec validation', 'error');
    } finally {
      setInvBusy(false);
    }
  };

  const handleConfirmInvPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setInvPinError(null);
    const res = await verifyTenantAdminPin({
      tenantId: activeTenantId,
      enteredPin: invPinInput,
      isOnline,
    });
    if (!res.valid) {
      setInvPinError(res.error || 'Code PIN administrateur invalide.');
      return;
    }
    await executeValidateInventory(res.authorName);
  };

  const handleReorderProducts = (targets: Product[]) => {
    if (targets.length === 0) return;
    setDraft('purchase', {
      modalOpen: true,
      supplierId: suppliers[0]?.id || '',
      lines: targets.map((p) => ({
        productId: p.id,
        quantity: Math.max(p.min_stock_threshold * 2 - p.stock_qty, p.min_stock_threshold, 5),
        unitCost: p.purchase_price,
        salePrice: p.sale_price,
      })),
      paidAmount: '0',
      receiveNow: false,
      notes: 'Réapprovisionnement automatique depuis alertes stock faible',
    });
    onNavigatePurchases?.();
  };

  const handleCreateStore = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setStoreError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setStoreError(reqErr);
      return;
    }
    if (!user) return;
    try {
      const created = await createStoreLocation({
        tenantId: activeTenantId,
        name: storeForm.name,
        code: storeForm.code,
        storeType: storeForm.storeType,
        city: storeForm.city,
        address: storeForm.address,
        phone: sanitizePhoneForStorage(storeForm.phone),
        userId: user.id,
        userName: user.full_name,
      });
      setStoreModalOpen(false);
      setStoreForm({ name: '', code: '', storeType: 'retail', city: '', address: '', phone: '' });
      showToast('Magasin créé', `${created.name} (${created.code}) est prêt.`, 'success');
    } catch (err) {
      setStoreError(err instanceof Error ? err.message : 'Erreur création magasin');
    }
  };

  const openTransferModal = async () => {
    setTrfError(null);
    const defStore = stores.find((s) => s.is_default) || stores[0];
    const secStore = stores.find((s) => s.id !== defStore?.id) || defStore;
    if (defStore) await ensureStoreStocksForStore(activeTenantId, defStore.id, defStore.is_default);
    if (secStore && secStore.id !== defStore?.id) {
      await ensureStoreStocksForStore(activeTenantId, secStore.id, secStore.is_default);
    }
    setTrfFromId(defStore?.id || '');
    setTrfToId(secStore && secStore.id !== defStore?.id ? secStore.id : '');
    setTrfNotes('');
    setTrfLines(products[0] ? [{ productId: products[0].id, quantity: '1' }] : []);
    setTransferModalOpen(true);
  };

  const handleCreateTransfer = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTrfError(null);
    if (!user) return;
    try {
      const { transfer } = await createStockTransfer({
        tenantId: activeTenantId,
        fromStoreId: trfFromId,
        toStoreId: trfToId,
        items: trfLines.map((l) => ({
          productId: l.productId,
          quantity: parseInt(l.quantity, 10) || 0,
        })),
        notes: trfNotes,
        userId: user.id,
        userName: user.full_name,
      });
      setTransferModalOpen(false);
      showToast(
        'Transfert expédié',
        `${transfer.transfer_number} (${transfer.total_items} unités) en transit vers ${transfer.to_store_name}.`,
        'success'
      );
    } catch (err) {
      setTrfError(err instanceof Error ? err.message : 'Erreur lors du transfert');
    }
  };

  const handleReceiveTransfer = async (transfer: StockTransfer) => {
    if (!user) return;
    try {
      await receiveStockTransfer({
        tenantId: activeTenantId,
        transferId: transfer.id,
        userId: user.id,
        userName: user.full_name,
      });
      showToast(
        'Transfert réceptionné',
        `Stock crédité dans ${transfer.to_store_name} (${transfer.transfer_number}).`,
        'success'
      );
    } catch (err) {
      showToast('Erreur réception', err instanceof Error ? err.message : 'Erreur', 'error');
    }
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Gestion des Stocks, Lots &amp; Inventaires</h1>
          <p className="text-sm text-slate-500">
            Suivi temps réel, traçabilité FEFO des lots/péremptions, inventaires physiques et réapprovisionnement.
          </p>
        </div>

        <div className="flex flex-wrap bg-white p-1 rounded-xl border border-slate-200 self-start gap-0.5">
          {[
            { id: 'levels', label: `Niveaux (${products.length})` },
            { id: 'batches', label: `Lots / Péremption (${batches.length})` },
            { id: 'inventories', label: `Inventaires (${inventoryCounts.length})` },
            { id: 'transfers', label: `Magasins & Transferts (${stores.length})` },
            { id: 'alerts', label: `Alertes (${lowStockList.length})` },
            { id: 'history', label: `Mouvements (${movements.length})` },
          ].map((t) => (
            <button
              key={t.id}
              title={`Afficher l'onglet ${t.label}`}
              onClick={() => setTab(t.id as StockTab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                tab === t.id ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Valuation & Alert KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Valorisation Stock (Coût d&apos;achat)</p>
          <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">
            {formatCurrency(stockValuation.costValue, currency)}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Valeur Vente Potentielle</p>
          <p className="text-xl font-extrabold text-[#0875F9] tabular-nums mt-1">
            {formatCurrency(stockValuation.retailValue, currency)}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Alertes Seuil Bas / Rupture</p>
          <p className={`text-xl font-extrabold tabular-nums mt-1 ${lowStockList.length > 0 ? 'text-[#EF4444]' : 'text-[#10B981]'}`}>
            {lowStockList.length} article(s)
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Lots expirés ou &le; 30 jours</p>
          <p className={`text-xl font-extrabold tabular-nums mt-1 ${stockValuation.expAlertCount > 0 ? 'text-[#D97706]' : 'text-[#10B981]'}`}>
            {stockValuation.expAlertCount} lot(s)
          </p>
        </div>
      </div>

      {/* Search & Contextual Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3.5 rounded-2xl border border-slate-200/80">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher produit, SKU, lot ou code-barres..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {tab === 'batches' && canAdjust && (
            <button
              onClick={openCreateBatch}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
            >
              <Plus className="w-4 h-4" /> Nouveau lot / péremption
            </button>
          )}
          {tab === 'inventories' && canAdjust && (
            <button
              onClick={() => setNewInvModalOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
            >
              <ClipboardList className="w-4 h-4" /> Nouvel inventaire physique
            </button>
          )}
          {tab === 'alerts' && canPurchase && lowStockList.length > 0 && onNavigatePurchases && (
            <button
              onClick={() => handleReorderProducts(lowStockList)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold"
            >
              <ShoppingBag className="w-4 h-4" /> Commander tout le réapprovisionnement ({lowStockList.length})
            </button>
          )}
          {tab === 'transfers' && canAdjust && (
            <>
              <button
                onClick={() => {
                  setStoreError(null);
                  setStoreModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-[#071F49] text-xs font-bold"
              >
                <StoreIcon className="w-4 h-4 text-[#0875F9]" /> Nouveau magasin ({stores.length}/
                {maxStoresAllowed < 9000 ? maxStoresAllowed : '∞'})
              </button>
              <button
                onClick={openTransferModal}
                disabled={stores.length < 2}
                title={stores.length < 2 ? 'Créez au moins 2 magasins pour effectuer un transfert' : 'Transférer du stock entre magasins'}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] disabled:opacity-50 text-white text-xs font-bold"
              >
                <ArrowLeftRight className="w-4 h-4" /> Nouveau transfert
              </button>
            </>
          )}
        </div>
      </div>

      {/* TAB 1 & 4: LEVELS & ALERTS */}
      {(tab === 'levels' || tab === 'alerts') && (
        <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                  <th className="py-3 px-4">Produit</th>
                  <th className="py-3 px-4">SKU / Code-barres</th>
                  <th className="py-3 px-4 text-right">Stock actuel</th>
                  <th className="py-3 px-4 text-right">Seuil alerte</th>
                  {tab === 'alerts' && <th className="py-3 px-4 text-right">Qté suggérée</th>}
                  <th className="py-3 px-4">État</th>
                  <th className="py-3 px-4 text-right">Actions rapides</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {(tab === 'alerts' ? lowStockList : filteredProducts).map((p) => {
                  const isCrit = p.stock_qty <= 5;
                  const isLow = p.stock_qty <= p.min_stock_threshold;
                  const suggestedQty = Math.max(p.min_stock_threshold * 2 - p.stock_qty, p.min_stock_threshold, 5);
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-3">
                          <ProductImage src={p.image_url} visualKey={p.visual_key} alt={p.name} className="w-10 h-10" />
                          <div>
                            <span className="font-bold text-[#071F49] block">{p.name}</span>
                            {p.expiration_date && (
                              <span className="text-[10px] text-slate-400">
                                Exp. la plus proche : {formatDate(p.expiration_date)}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-500">
                        {p.sku} · {p.barcode}
                      </td>
                      <td className="py-2.5 px-4 text-right font-extrabold tabular-nums text-[#071F49]">
                        {p.stock_qty} {p.unit}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-slate-500">
                        {p.min_stock_threshold}
                      </td>
                      {tab === 'alerts' && (
                        <td className="py-2.5 px-4 text-right font-bold tabular-nums text-[#0875F9]">
                          +{suggestedQty} {p.unit}
                        </td>
                      )}
                      <td className="py-2.5 px-4">
                        {isCrit ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] font-bold">
                            <AlertTriangle className="w-3 h-3" /> Critique
                          </span>
                        ) : isLow ? (
                          <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706] font-bold">Faible</span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] font-bold">Normal</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {tab === 'alerts' && canPurchase && onNavigatePurchases && (
                            <button
                              onClick={() => handleReorderProducts([p])}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0875F9] text-white hover:bg-[#0662D4] font-bold"
                            >
                              <ShoppingBag className="w-3.5 h-3.5" /> Commander
                            </button>
                          )}
                          {canAdjust && (
                            <>
                              <button
                                onClick={() => openMovementModal(p, 'in')}
                                title="Enregistrer une entrée en stock"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-[#10B981] hover:bg-emerald-100 font-bold"
                              >
                                <ArrowUpCircle className="w-3.5 h-3.5" /> Entrée
                              </button>
                              <button
                                onClick={() => openMovementModal(p, 'out')}
                                title="Enregistrer une sortie de stock (perte, casse, retrait)"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 text-[#EF4444] hover:bg-red-100 font-bold"
                              >
                                <ArrowDownCircle className="w-3.5 h-3.5" /> Sortie
                              </button>
                              <button
                                onClick={() => openMovementModal(p, 'inventory')}
                                title="Corriger le stock après inventaire physique"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 text-[#0875F9] hover:bg-blue-100 font-bold"
                              >
                                <ClipboardList className="w-3.5 h-3.5" /> Ajuster
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: BATCHES & EXPIRATION (FEFO) */}
      {tab === 'batches' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'all', label: 'Tous les lots' },
              { id: 'active', label: 'Lots actifs (> 0)' },
              { id: 'expired', label: 'Expirés' },
              { id: 'urgent', label: 'Urgent ≤ 7j' },
              { id: 'soon', label: 'Proche ≤ 30j' },
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setBatchFilter(f.id as BatchFilter)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                  batchFilter === f.id
                    ? 'bg-[#071F49] text-white border-[#071F49]'
                    : 'bg-white text-slate-600 border-slate-200 hover:text-[#071F49]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-3 px-4">N° Lot</th>
                    <th className="py-3 px-4">Produit</th>
                    <th className="py-3 px-4">Fournisseur</th>
                    <th className="py-3 px-4">Date d&apos;expiration</th>
                    <th className="py-3 px-4">Statut FEFO</th>
                    <th className="py-3 px-4 text-right">Restant / Initial</th>
                    <th className="py-3 px-4 text-right">Coût Unit.</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredBatches.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400">
                        Aucun lot enregistré pour ce filtre. Les ventes POS décrémentent automatiquement vos lots par ordre FEFO.
                      </td>
                    </tr>
                  ) : (
                    filteredBatches.map((b) => {
                      const st = getBatchExpiryStatus(b.expiration_date);
                      return (
                        <tr key={b.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-4 font-mono font-bold text-[#071F49]">{b.batch_number}</td>
                          <td className="py-2.5 px-4 font-bold text-[#071F49]">{b.product_name}</td>
                          <td className="py-2.5 px-4 text-slate-500">{b.supplier_name || '—'}</td>
                          <td className="py-2.5 px-4 tabular-nums text-slate-600">
                            {b.expiration_date ? formatDate(b.expiration_date) : 'Aucune'}
                          </td>
                          <td className="py-2.5 px-4">
                            {b.remaining_qty <= 0 ? (
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 font-bold">Épuisé</span>
                            ) : st.code === 'expired' ? (
                              <span className="px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] font-bold">{st.label}</span>
                            ) : st.code === 'urgent' ? (
                              <span className="px-2 py-0.5 rounded-md bg-orange-50 text-orange-600 font-bold">{st.label}</span>
                            ) : st.code === 'soon' ? (
                              <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706] font-bold">{st.label}</span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] font-bold">{st.label}</span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-right font-extrabold tabular-nums text-[#071F49]">
                            {b.remaining_qty} / {b.initial_qty}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums text-slate-600">
                            {formatCurrency(b.unit_cost, currency)}
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            {canAdjust && (
                              <button
                                onClick={() => {
                                  setAdjustBatchError(null);
                                  setAdjustBatchTarget(b);
                                  setAdjustBatchQty(String(b.remaining_qty));
                                  setAdjustBatchReason('Contrôle lot / retrait périmé');
                                }}
                                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#071F49] font-bold"
                              >
                                Ajuster
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PHYSICAL INVENTORY COUNTS */}
      {tab === 'inventories' && (
        <div className="space-y-4">
          {activeCount ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 shadow-xs">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-extrabold text-[#0875F9]">{activeCount.count_number}</span>
                    <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706] text-[11px] font-bold">
                      Brouillon en cours
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Périmètre : <strong>{activeCount.category_name}</strong> · {activeCountLines.length} articles · Écarts détectés :{' '}
                    <strong className={activeCountMetrics.discrepancy > 0 ? 'text-[#D97706]' : 'text-[#10B981]'}>
                      {activeCountMetrics.discrepancy}
                    </strong>{' '}
                    · Impact net :{' '}
                    <strong className={activeCountMetrics.netValue < 0 ? 'text-[#EF4444]' : 'text-[#071F49]'}>
                      {formatCurrency(activeCountMetrics.netValue, currency)}
                    </strong>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveCountId(null)}
                    className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50"
                  >
                    Retour à la liste
                  </button>
                  <button
                    type="button"
                    disabled={invBusy}
                    onClick={handleSaveInvDraft}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#071F49] text-xs font-bold"
                  >
                    <Save className="w-3.5 h-3.5" /> Enregistrer brouillon
                  </button>
                  <button
                    type="button"
                    disabled={invBusy}
                    onClick={triggerValidateInventory}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold"
                  >
                    {Math.abs(activeCountMetrics.netValue) >= varianceAuthThreshold ? (
                      <Lock className="w-3.5 h-3.5" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    Valider &amp; Réconcilier le stock
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                <ScanBarcode className="w-4 h-4 text-[#0875F9] shrink-0" />
                <input
                  type="text"
                  value={invSearch}
                  onChange={(e) => setInvSearch(e.target.value)}
                  onKeyDown={handleInvScanKeyDown}
                  placeholder="Scannez un code-barres (Entrée = +1 unité comptée) ou filtrez un article..."
                  className="flex-1 bg-transparent text-xs focus:outline-none"
                />
              </div>

              <div className="overflow-x-auto max-h-[520px] overflow-y-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left border-collapse">
                  <thead className="sticky top-0 bg-slate-50 z-10">
                    <tr className="border-b border-slate-200 text-[11px] font-bold text-slate-500">
                      <th className="py-2.5 px-3">Article</th>
                      <th className="py-2.5 px-3">SKU / Code-barres</th>
                      <th className="py-2.5 px-3 text-right">Stock théorique</th>
                      <th className="py-2.5 px-3 text-right">Quantité comptée</th>
                      <th className="py-2.5 px-3 text-right">Écart</th>
                      <th className="py-2.5 px-3 text-right">Impact coût</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filteredActiveCountLines.map((line) => {
                      const vQty = line.counted_qty - line.expected_qty;
                      const vVal = Math.round(vQty * line.unit_cost * 100) / 100;
                      return (
                        <tr key={line.id} className={vQty !== 0 ? 'bg-amber-50/40' : 'hover:bg-slate-50/60'}>
                          <td className="py-2 px-3 font-bold text-[#071F49]">{line.product_name}</td>
                          <td className="py-2 px-3 font-mono text-slate-500">
                            {line.sku} · {line.barcode}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums text-slate-600">{line.expected_qty}</td>
                          <td className="py-2 px-3 text-right">
                            <input
                              type="number"
                              min="0"
                              value={line.counted_qty}
                              onChange={(e) => updateCountedLine(line.id, parseInt(e.target.value, 10) || 0)}
                              className="w-24 text-right rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-extrabold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                            />
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-extrabold tabular-nums ${
                              vQty === 0 ? 'text-slate-400' : vQty > 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                            }`}
                          >
                            {vQty >= 0 ? `+${vQty}` : vQty}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums font-bold text-[#071F49]">
                            {formatCurrency(vVal, currency)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                      <th className="py-3 px-4">N° Session</th>
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Périmètre</th>
                      <th className="py-3 px-4 text-right">Articles / Écarts</th>
                      <th className="py-3 px-4 text-right">Impact Valeur</th>
                      <th className="py-3 px-4">Statut</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {inventoryCounts.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-slate-400">
                          Aucune session d&apos;inventaire physique enregistrée. Cliquez sur « Nouvel inventaire physique » pour démarrer un comptage.
                        </td>
                      </tr>
                    ) : (
                      inventoryCounts.map((c) => (
                        <tr key={c.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 font-mono font-bold text-[#071F49]">{c.count_number}</td>
                          <td className="py-3 px-4 text-slate-500 tabular-nums">
                            {formatDateTime(c.validated_at || c.created_at, settings?.date_format)}
                          </td>
                          <td className="py-3 px-4 font-semibold text-[#071F49]">{c.category_name}</td>
                          <td className="py-3 px-4 text-right tabular-nums">
                            {c.total_items} art. ·{' '}
                            <strong className={c.discrepancy_items > 0 ? 'text-[#D97706]' : 'text-[#10B981]'}>
                              {c.discrepancy_items} écart(s)
                            </strong>
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-extrabold tabular-nums ${
                              c.variance_cost_value < 0 ? 'text-[#EF4444]' : 'text-[#071F49]'
                            }`}
                          >
                            {formatCurrency(c.variance_cost_value, currency)}
                          </td>
                          <td className="py-3 px-4">
                            {c.status === 'validated' ? (
                              <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] font-bold">Validé</span>
                            ) : c.status === 'draft' ? (
                              <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706] font-bold">Brouillon</span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 font-bold">Annulé</span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {c.status === 'draft' && canAdjust && (
                                <>
                                  <button
                                    onClick={() => setActiveCountId(c.id)}
                                    className="px-2.5 py-1 rounded-lg bg-[#0875F9] text-white font-bold"
                                  >
                                    Reprendre
                                  </button>
                                  <button
                                    onClick={() => setCancelCountTarget(c)}
                                    className="p-1.5 rounded-lg text-slate-400 hover:text-[#EF4444] hover:bg-red-50"
                                    title="Annuler le brouillon"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                              {c.status === 'validated' && activeTenant && settings && (
                                <>
                                  <button
                                    onClick={() => setInspectCount(c)}
                                    className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                                    title="Consulter les détails"
                                  >
                                    <Eye className="w-4 h-4" />
                                  </button>
                                  <button
                                    onClick={() =>
                                      exportInventoryCountPdf({
                                        tenant: activeTenant,
                                        settings,
                                        count: c,
                                        lines: allCountLines.filter((l) => l.count_id === c.id),
                                      })
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#071F49] font-bold inline-flex items-center gap-1"
                                  >
                                    <FileDown className="w-3.5 h-3.5" /> PDF
                                  </button>
                                  <button
                                    onClick={() =>
                                      printInventoryCountReport({
                                        tenant: activeTenant,
                                        settings,
                                        count: c,
                                        lines: allCountLines.filter((l) => l.count_id === c.id),
                                      })
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-[#071F49] text-white font-bold inline-flex items-center gap-1"
                                  >
                                    <Printer className="w-3.5 h-3.5" /> Imprimer
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4B: MULTI-STORES & TRANSFERS */}
      {tab === 'transfers' && (
        <div className="space-y-5">
          {/* Stores Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {stores.map((st) => {
              const totalUnits = products.reduce((sum, p) => sum + getStoreProductQty(st.id, p), 0);
              const selected = selectedMatrixStoreId === st.id;
              return (
                <div
                  key={st.id}
                  onClick={() => setSelectedMatrixStoreId(selected ? '' : st.id)}
                  className={`bg-white rounded-2xl border p-4 cursor-pointer transition-all ${
                    selected ? 'border-[#0875F9] ring-2 ring-[#0875F9]/20' : 'border-slate-200/80 hover:border-[#0875F9]/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-blue-50 text-[#0875F9] flex items-center justify-center shrink-0">
                        <StoreIcon className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="text-sm font-extrabold text-[#071F49]">{st.name}</p>
                        <p className="text-[11px] text-slate-500">
                          {st.code} · {st.store_type === 'warehouse' ? 'Entrepôt' : 'Point de vente'}
                        </p>
                      </div>
                    </div>
                    {st.is_default && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] text-[10px] font-bold">
                        Principal
                      </span>
                    )}
                  </div>
                  <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
                    <span className="text-slate-500">{st.city || 'Ville non définie'}</span>
                    <span className="font-extrabold text-[#071F49] tabular-nums">{totalUnits} unités en stock</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Store Stock Matrix */}
          {stores.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
              <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-extrabold text-[#071F49]">
                  Disponibilité par Magasin / Succursale
                </h2>
                <select
                  value={selectedMatrixStoreId}
                  onChange={(e) => setSelectedMatrixStoreId(e.target.value)}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold text-[#071F49]"
                >
                  <option value="">Comparer tous les magasins</option>
                  {stores.map((st) => (
                    <option key={st.id} value={st.id}>
                      Uniquement : {st.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="overflow-x-auto max-h-[340px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50">
                    <tr className="border-b border-slate-200 text-[11px] font-bold text-slate-500">
                      <th className="py-2.5 px-4">Produit</th>
                      <th className="py-2.5 px-3">SKU</th>
                      {(selectedMatrixStoreId
                        ? stores.filter((s) => s.id === selectedMatrixStoreId)
                        : stores
                      ).map((st) => (
                        <th key={st.id} className="py-2.5 px-3 text-right">
                          {st.name}
                        </th>
                      ))}
                      <th className="py-2.5 px-4 text-right">Total Catalogue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredProducts.slice(0, 50).map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="py-2 px-4 font-bold text-[#071F49]">{p.name}</td>
                        <td className="py-2 px-3 font-mono text-slate-500">{p.sku}</td>
                        {(selectedMatrixStoreId
                          ? stores.filter((s) => s.id === selectedMatrixStoreId)
                          : stores
                        ).map((st) => {
                          const q = getStoreProductQty(st.id, p);
                          return (
                            <td
                              key={st.id}
                              className={`py-2 px-3 text-right tabular-nums font-bold ${
                                q <= 0 ? 'text-slate-400' : 'text-[#071F49]'
                              }`}
                            >
                              {q}
                            </td>
                          );
                        })}
                        <td className="py-2 px-4 text-right tabular-nums font-extrabold text-[#0875F9]">
                          {p.stock_qty}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Transfers Table */}
          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-sm font-extrabold text-[#071F49]">
                Bons de Transfert Inter-Magasins ({stockTransfers.length})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-3 px-4">N° Transfert</th>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Source → Destination</th>
                    <th className="py-3 px-3 text-right">Unités</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stockTransfers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-400">
                        Aucun transfert inter-magasins enregistré.
                      </td>
                    </tr>
                  ) : (
                    stockTransfers.map((trf) => {
                      const items = stockTransferItems.filter((ti) => ti.transfer_id === trf.id);
                      return (
                        <tr key={trf.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 font-mono font-bold text-[#071F49]">
                            {trf.transfer_number}
                          </td>
                          <td className="py-3 px-4 text-slate-500 tabular-nums">
                            {formatDateTime(trf.created_at, settings?.date_format)}
                          </td>
                          <td className="py-3 px-4 font-semibold text-[#071F49]">
                            {trf.from_store_name} → <span className="text-[#0875F9]">{trf.to_store_name}</span>
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums font-extrabold">
                            {trf.total_items}
                          </td>
                          <td className="py-3 px-4">
                            {trf.status === 'received' ? (
                              <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] font-bold">
                                Reçu
                              </span>
                            ) : trf.status === 'cancelled' ? (
                              <span className="px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] font-bold">
                                Annulé
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706] font-bold">
                                En transit
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {trf.status === 'in_transit' && canAdjust && (
                                <>
                                  <button
                                    onClick={() => handleReceiveTransfer(trf)}
                                    className="px-2.5 py-1 rounded-lg bg-[#10B981] text-white font-bold hover:bg-[#059669]"
                                  >
                                    Réceptionner
                                  </button>
                                  <button
                                    onClick={() => setCancelTransferTarget(trf)}
                                    className="px-2.5 py-1 rounded-lg bg-red-50 text-[#EF4444] font-bold hover:bg-red-100"
                                  >
                                    Annuler
                                  </button>
                                </>
                              )}
                              {activeTenant && settings && (
                                <>
                                  <button
                                    onClick={() =>
                                      exportTransferPdf({
                                        tenant: activeTenant,
                                        settings,
                                        transfer: trf,
                                        items,
                                      })
                                    }
                                    className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#071F49] font-bold inline-flex items-center gap-1"
                                  >
                                    <FileDown className="w-3.5 h-3.5" /> PDF
                                  </button>
                                  <button
                                    onClick={() =>
                                      printTransferOrder({
                                        tenant: activeTenant,
                                        settings,
                                        transfer: trf,
                                        items,
                                      })
                                    }
                                    className="px-2 py-1 rounded-lg bg-[#071F49] text-white font-bold inline-flex items-center gap-1"
                                  >
                                    <Printer className="w-3.5 h-3.5" /> Imprimer
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: MOVEMENTS HISTORY */}
      {tab === 'history' && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'all', label: 'Tous' },
              { id: 'sale', label: 'Ventes' },
              { id: 'purchase', label: 'Achats' },
              { id: 'return', label: 'Retours' },
              { id: 'exchange', label: 'Échanges' },
              { id: 'inventory', label: 'Inventaires' },
              { id: 'transfer_out', label: 'Transferts sortants' },
              { id: 'transfer_in', label: 'Transferts reçus' },
              { id: 'in', label: 'Entrées' },
              { id: 'out', label: 'Sorties' },
            ].map((t) => (
              <button
                key={t.id}
                onClick={() => setMovFilter(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${
                  movFilter === t.id
                    ? 'bg-[#071F49] text-white border-[#071F49]'
                    : 'bg-white text-slate-600 border-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Produit</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4 text-right">Variation</th>
                    <th className="py-3 px-4 text-right">Avant → Après</th>
                    <th className="py-3 px-4">Motif</th>
                    <th className="py-3 px-4">Opérateur</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredMovements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 text-slate-500 tabular-nums">
                        {formatDateTime(m.created_at, settings?.date_format)}
                      </td>
                      <td className="py-2.5 px-4 font-bold text-[#071F49]">{m.product_name}</td>
                      <td className="py-2.5 px-4 uppercase font-bold text-[10px] text-slate-600">{m.movement_type}</td>
                      <td
                        className={`py-2.5 px-4 text-right font-extrabold tabular-nums ${
                          m.quantity_delta >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                        }`}
                      >
                        {m.quantity_delta >= 0 ? `+${m.quantity_delta}` : m.quantity_delta}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-slate-600">
                        {m.previous_qty} → {m.new_qty}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">{m.reason}</td>
                      <td className="py-2.5 px-4 text-slate-500">{m.user_name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Quick Stock Movement Modal */}
      <Modal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title={
          moveType === 'in'
            ? `Entrée de stock : ${selectedProd?.name}`
            : moveType === 'out'
              ? `Sortie de stock : ${selectedProd?.name}`
              : `Inventaire rapide : ${selectedProd?.name}`
        }
        size="sm"
      >
        <form noValidate onSubmit={handleSubmit} className="space-y-4">
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex justify-between text-xs">
            <span className="text-slate-500">Stock actuel :</span>
            <span className="font-bold text-[#071F49] tabular-nums">
              {selectedProd?.stock_qty} {selectedProd?.unit}
            </span>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              {moveType === 'inventory' ? 'Nouvelle quantité comptée' : 'Quantité du mouvement'} <RequiredMark />
            </label>
            <input
              type="number"
              min="0"
              required
              value={qtyInput}
              onChange={(e) => setQtyInput(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Motif / Justification <RequiredMark />
            </label>
            <input
              type="text"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex : Réception fournisseur, inventaire..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          {formError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {formError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Valider
            </button>
          </div>
        </form>
      </Modal>

      {/* New Batch Modal */}
      <Modal
        isOpen={batchModalOpen}
        onClose={() => setBatchModalOpen(false)}
        title="Enregistrer un nouveau lot / date de péremption"
        size="md"
      >
        <form noValidate onSubmit={handleCreateBatch} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Produit <RequiredMark />
            </label>
            <div className="flex items-center gap-2">
              <select
                required
                value={batchProdId}
                onChange={(e) => {
                  setBatchProdId(e.target.value);
                  const p = products.find((pr) => pr.id === e.target.value);
                  if (p) setBatchCostInput(String(p.purchase_price));
                }}
                className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">Sélectionner un produit...</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.sku})
                  </option>
                ))}
              </select>
              <QuickAddFkButton
                onClick={() => setQuickProductTarget({ type: 'batch' })}
                title="Créer un nouveau produit sans fermer le lot"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Numéro de lot <RequiredMark />
              </label>
              <input
                type="text"
                required
                value={batchNumInput}
                onChange={(e) => setBatchNumInput(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Quantité du lot <RequiredMark />
              </label>
              <input
                type="number"
                min="1"
                required
                value={batchQtyInput}
                onChange={(e) => setBatchQtyInput(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
              />
            </div>
            <div>
              <label className="flex items-center gap-1 text-xs font-semibold text-slate-600 mb-1">
                <CalendarClock className="w-3.5 h-3.5 text-[#0875F9]" /> Date d&apos;expiration
              </label>
              <input
                type="date"
                value={batchExpInput}
                onChange={(e) => setBatchExpInput(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Coût unitaire ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={batchCostInput}
                onChange={(e) => setBatchCostInput(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Fournisseur (optionnel)</label>
            <div className="flex items-center gap-2">
              <select
                value={batchSupplierId}
                onChange={(e) => setBatchSupplierId(e.target.value)}
                className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">Aucun fournisseur lié</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <QuickAddFkButton
                onClick={() => setQuickSupplierOpen(true)}
                title="Ajouter un nouveau fournisseur sans fermer ce lot"
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-[#071F49] cursor-pointer">
            <input
              type="checkbox"
              checked={batchAddToStock}
              onChange={(e) => setBatchAddToStock(e.target.checked)}
              className="rounded border-slate-300 text-[#0875F9]"
            />
            Ajouter cette quantité au stock vendable du produit (créera un mouvement d&apos;entrée)
          </label>
          {batchError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {batchError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setBatchModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              <Layers className="w-3.5 h-3.5" /> Enregistrer le lot
            </button>
          </div>
        </form>
      </Modal>

      {/* Adjust Batch Modal */}
      <Modal
        isOpen={Boolean(adjustBatchTarget)}
        onClose={() => setAdjustBatchTarget(null)}
        title={`Ajuster le lot ${adjustBatchTarget?.batch_number || ''}`}
        size="sm"
      >
        {adjustBatchTarget && (
          <form noValidate onSubmit={handleAdjustBatch} className="space-y-4">
            <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs space-y-1">
              <p className="font-bold text-[#071F49]">{adjustBatchTarget.product_name}</p>
              <p className="text-slate-500">
                Restant actuel : <strong className="tabular-nums">{adjustBatchTarget.remaining_qty}</strong> /{' '}
                {adjustBatchTarget.initial_qty}
              </p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nouvelle quantité restante <RequiredMark />
              </label>
              <input
                type="number"
                min="0"
                required
                value={adjustBatchQty}
                onChange={(e) => setAdjustBatchQty(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Motif <RequiredMark />
              </label>
              <input
                type="text"
                required
                value={adjustBatchReason}
                onChange={(e) => setAdjustBatchReason(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            {adjustBatchError && (
              <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                {adjustBatchError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAdjustBatchTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
              >
                Annuler
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold">
                Appliquer
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Start New Inventory Count Modal */}
      <Modal
        isOpen={newInvModalOpen}
        onClose={() => setNewInvModalOpen(false)}
        title="Démarrer une session d'inventaire physique"
        size="sm"
      >
        <form onSubmit={handleStartInventoryCount} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Périmètre du comptage</label>
            <div className="flex items-center gap-2">
              <select
                value={newInvCategoryId}
                onChange={(e) => setNewInvCategoryId(e.target.value)}
                className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">Tout le catalogue ({products.filter((p) => p.is_active).length} produits)</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    Catégorie : {c.name}
                  </option>
                ))}
              </select>
              <QuickAddFkButton
                onClick={() => setQuickCategoryOpen(true)}
                title="Créer une nouvelle catégorie"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Notes (optionnel)</label>
            <input
              type="text"
              value={newInvNotes}
              onChange={(e) => setNewInvNotes(e.target.value)}
              placeholder="Ex : Inventaire mensuel rayon boissons..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setNewInvModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button type="submit" className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold">
              Ouvrir le comptage
            </button>
          </div>
        </form>
      </Modal>

      {/* Admin PIN Modal for Large Inventory Variances */}
      <Modal
        isOpen={invPinModalOpen}
        onClose={() => setInvPinModalOpen(false)}
        title="Autorisation Administrateur requise"
        size="sm"
      >
        <form onSubmit={handleConfirmInvPin} className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800">
            L&apos;écart financier net de cet inventaire ({formatCurrency(activeCountMetrics.netValue, currency)}) atteint ou dépasse le seuil de sécurité ({formatCurrency(varianceAuthThreshold, currency)}). Saisissez un code PIN Administrateur.
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Code PIN Administrateur <RequiredMark />
            </label>
            <input
              type="password"
              required
              autoFocus
              value={invPinInput}
              onChange={(e) => setInvPinInput(e.target.value)}
              placeholder="••••"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono tracking-widest"
            />
          </div>
          {invPinError && <p className="text-xs font-semibold text-[#EF4444]">{invPinError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setInvPinModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={invBusy}
              className="px-4 py-2 rounded-xl bg-[#10B981] text-white text-xs font-bold"
            >
              Autoriser &amp; Valider
            </button>
          </div>
        </form>
      </Modal>

      {/* Inspect Validated Inventory Modal */}
      <Modal
        isOpen={Boolean(inspectCount)}
        onClose={() => setInspectCount(null)}
        title={`Procès-Verbal ${inspectCount?.count_number || ''}`}
        size="lg"
      >
        {inspectCount && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <p className="text-slate-500">Périmètre</p>
                <p className="font-bold text-[#071F49] mt-0.5">{inspectCount.category_name}</p>
              </div>
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <p className="text-slate-500">Articles comptés</p>
                <p className="font-bold text-[#071F49] mt-0.5">{inspectCount.total_items}</p>
              </div>
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <p className="text-slate-500">Écarts</p>
                <p className="font-bold text-[#D97706] mt-0.5">{inspectCount.discrepancy_items}</p>
              </div>
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <p className="text-slate-500">Impact financier</p>
                <p className="font-bold text-[#071F49] mt-0.5 tabular-nums">
                  {formatCurrency(inspectCount.variance_cost_value, currency)}
                </p>
              </div>
            </div>
            <div className="max-h-72 overflow-y-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                  <tr>
                    <th className="py-2 px-3">Article</th>
                    <th className="py-2 px-3 text-right">Théorique</th>
                    <th className="py-2 px-3 text-right">Compté</th>
                    <th className="py-2 px-3 text-right">Écart</th>
                    <th className="py-2 px-3 text-right">Impact</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {allCountLines
                    .filter((l) => l.count_id === inspectCount.id)
                    .map((l) => (
                      <tr key={l.id}>
                        <td className="py-2 px-3 font-semibold text-[#071F49]">{l.product_name}</td>
                        <td className="py-2 px-3 text-right tabular-nums">{l.expected_qty}</td>
                        <td className="py-2 px-3 text-right tabular-nums font-bold">{l.counted_qty}</td>
                        <td
                          className={`py-2 px-3 text-right tabular-nums font-bold ${
                            l.variance_qty === 0 ? 'text-slate-400' : l.variance_qty > 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                          }`}
                        >
                          {l.variance_qty >= 0 ? `+${l.variance_qty}` : l.variance_qty}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {formatCurrency(l.variance_value, currency)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmModal
        isOpen={Boolean(cancelCountTarget)}
        onClose={() => setCancelCountTarget(null)}
        onConfirm={async () => {
          if (!cancelCountTarget) return;
          await cancelInventoryCount({ tenantId: activeTenantId, countId: cancelCountTarget.id });
          if (activeCountId === cancelCountTarget.id) setActiveCountId(null);
          setCancelCountTarget(null);
          showToast('Brouillon annulé', 'La session d’inventaire a été annulée.', 'info');
        }}
        title="Annuler cette session d'inventaire ?"
        message={`Voulez-vous annuler le brouillon ${cancelCountTarget?.count_number || ''} ?`}
        confirmLabel="Annuler l'inventaire"
        severity="warning"
      />

      {/* Create Store Modal */}
      <Modal
        isOpen={storeModalOpen}
        onClose={() => setStoreModalOpen(false)}
        title="Nouveau magasin ou entrepôt"
        subtitle={`Quota actuel : ${stores.length} / ${maxStoresAllowed < 9000 ? maxStoresAllowed : 'Illimité'}`}
        size="md"
      >
        <form noValidate onSubmit={handleCreateStore} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom du point de vente <RequiredMark />
              </label>
              <input
                type="text"
                required
                placeholder="Ex : Succursale Pétion-Ville"
                value={storeForm.name}
                onChange={(e) => setStoreForm({ ...storeForm, name: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Code court</label>
              <input
                type="text"
                placeholder="Ex : PVL"
                value={storeForm.code}
                onChange={(e) => setStoreForm({ ...storeForm, code: e.target.value.toUpperCase() })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono uppercase"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Type</label>
              <select
                value={storeForm.storeType}
                onChange={(e) => setStoreForm({ ...storeForm, storeType: e.target.value as StoreType })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="retail">Boutique / Point de vente</option>
                <option value="warehouse">Entrepôt / Dépôt</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Ville</label>
              <input
                type="text"
                value={storeForm.city}
                onChange={(e) => setStoreForm({ ...storeForm, city: e.target.value })}
                placeholder="Port-au-Prince"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Adresse</label>
              <input
                type="text"
                value={storeForm.address}
                onChange={(e) => setStoreForm({ ...storeForm, address: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
              <PhoneInput
                value={storeForm.phone}
                onChange={(val) => setStoreForm({ ...storeForm, phone: val })}
              />
            </div>
          </div>
          {storeError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {storeError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setStoreModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              Créer le magasin
            </button>
          </div>
        </form>
      </Modal>

      {/* New Inter-Store Transfer Modal */}
      <Modal
        isOpen={transferModalOpen}
        onClose={() => setTransferModalOpen(false)}
        title="Nouveau transfert de stock inter-magasins"
        subtitle="Le stock source est déduit à l'expédition et crédité à destination lors de la réception."
        size="lg"
      >
        <form onSubmit={handleCreateTransfer} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Magasin Source <RequiredMark />
              </label>
              <div className="flex items-center gap-2">
                <select
                  required
                  value={trfFromId}
                  onChange={(e) => setTrfFromId(e.target.value)}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white font-semibold"
                >
                  {stores.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name} ({st.code})
                    </option>
                  ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickStoreTarget('from')}
                  title="Créer un nouveau magasin / dépôt"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Magasin Destinataire <RequiredMark />
              </label>
              <div className="flex items-center gap-2">
                <select
                  required
                  value={trfToId}
                  onChange={(e) => setTrfToId(e.target.value)}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white font-semibold"
                >
                  <option value="">Choisir un magasin...</option>
                  {stores
                    .filter((st) => st.id !== trfFromId)
                    .map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name} ({st.code})
                      </option>
                    ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickStoreTarget('to')}
                  title="Créer un nouveau magasin / dépôt destinataire"
                />
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#071F49]">Articles à transférer</span>
              <button
                type="button"
                onClick={() =>
                  setTrfLines((prev) => [
                    ...prev,
                    { productId: products[0]?.id || '', quantity: '1' },
                  ])
                }
                className="text-xs font-bold text-[#0875F9] hover:underline"
              >
                + Ajouter un article
              </button>
            </div>
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {trfLines.map((line, idx) => {
                const prod = products.find((p) => p.id === line.productId);
                const avail = prod && trfFromId ? getStoreProductQty(trfFromId, prod) : 0;
                return (
                  <div key={idx} className="flex items-center gap-2">
                    <select
                      value={line.productId}
                      onChange={(e) =>
                        setTrfLines((prev) =>
                          prev.map((row, k) => (k === idx ? { ...row, productId: e.target.value } : row))
                        )
                      }
                      className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
                    >
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} (Disp. source : {trfFromId ? getStoreProductQty(trfFromId, p) : 0})
                        </option>
                      ))}
                    </select>
                    <QuickAddFkButton
                      onClick={() => setQuickProductTarget({ type: 'transfer', idx })}
                      title="Créer un nouveau produit sans fermer ce transfert"
                    />
                    <input
                      type="number"
                      min="1"
                      max={Math.max(1, avail)}
                      value={line.quantity}
                      onChange={(e) =>
                        setTrfLines((prev) =>
                          prev.map((row, k) => (k === idx ? { ...row, quantity: e.target.value } : row))
                        )
                      }
                      className="w-24 rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold tabular-nums text-right"
                    />
                    {trfLines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setTrfLines((prev) => prev.filter((_, k) => k !== idx))}
                        className="p-2 text-slate-400 hover:text-[#EF4444]"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Notes / Transporteur</label>
            <input
              type="text"
              value={trfNotes}
              onChange={(e) => setTrfNotes(e.target.value)}
              placeholder="Ex : Livraison interne véhicule #2..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          {trfError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {trfError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setTransferModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" /> Expédier le transfert
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        isOpen={Boolean(cancelTransferTarget)}
        onClose={() => setCancelTransferTarget(null)}
        onConfirm={async () => {
          if (!cancelTransferTarget || !user) return;
          await cancelStockTransfer({
            tenantId: activeTenantId,
            transferId: cancelTransferTarget.id,
            userId: user.id,
            userName: user.full_name,
          });
          setCancelTransferTarget(null);
          showToast('Transfert annulé', 'Le stock source a été restitué.', 'info');
        }}
        title="Annuler ce transfert inter-magasins ?"
        message={`Les articles de ${cancelTransferTarget?.transfer_number || ''} seront réintégrés dans ${cancelTransferTarget?.from_store_name || ''}.`}
        confirmLabel="Annuler et restituer"
        severity="warning"
      />

      <QuickProductModal
        isOpen={quickProductTarget !== null}
        onClose={() => setQuickProductTarget(null)}
        onCreated={(prod) => {
          if (!quickProductTarget) return;
          if (quickProductTarget.type === 'batch') {
            setBatchProdId(prod.id);
            setBatchCostInput(String(prod.purchase_price));
          } else {
            const idx = quickProductTarget.idx;
            setTrfLines((prev) =>
              prev.map((row, k) => (k === idx ? { ...row, productId: prod.id } : row))
            );
          }
          setQuickProductTarget(null);
        }}
      />

      <QuickSupplierModal
        isOpen={quickSupplierOpen}
        onClose={() => setQuickSupplierOpen(false)}
        onCreated={(sup) => setBatchSupplierId(sup.id)}
      />

      <QuickCategoryModal
        isOpen={quickCategoryOpen}
        onClose={() => setQuickCategoryOpen(false)}
        onCreated={(cat) => setNewInvCategoryId(cat.id)}
      />

      <QuickStoreModal
        isOpen={quickStoreTarget !== null}
        onClose={() => setQuickStoreTarget(null)}
        onCreated={(store) => {
          if (quickStoreTarget === 'from') setTrfFromId(store.id);
          else if (quickStoreTarget === 'to') setTrfToId(store.id);
          setQuickStoreTarget(null);
        }}
      />
    </div>
  );
};
