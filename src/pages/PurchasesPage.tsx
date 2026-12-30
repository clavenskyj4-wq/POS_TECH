import React, { useMemo, useState } from 'react';
import {
  Plus,
  PackageCheck,
  Trash2,
  TrendingUp,
  Eye,
  Printer,
  FileDown,
  XCircle,
  Sparkles,
  RefreshCw,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts, type PurchaseDraft } from '../contexts/DraftContext';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import {
  QuickAddFkButton,
  QuickProductModal,
  QuickSupplierModal,
} from '../components/common/QuickEntityModals';
import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  exportPurchaseOrderPdf,
  printPurchaseOrder,
  receivePurchaseItems,
} from '../services/inventoryService';
import {
  computeReplenishmentForecast,
  type ReplenishmentSuggestion,
} from '../services/replenishmentService';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { formatCurrency, formatDateTime } from '../utils/formatters';
import type { Purchase } from '../types/database';

interface ReceiptLineFormState {
  receiveQty: string;
  batchNumber: string;
  expirationDate: string;
}

export const PurchasesPage: React.FC = () => {
  const { activeTenantId, activeTenant, settings } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();
  const { drafts, setDraft, clearDraft } = useDrafts();

  const [statusFilter, setStatusFilter] = useState<'all' | Purchase['status']>('all');
  const [detailTarget, setDetailTarget] = useState<Purchase | null>(null);
  const [receiveTarget, setReceiveTarget] = useState<Purchase | null>(null);
  const [receiptForm, setReceiptForm] = useState<Record<string, ReceiptLineFormState>>({});
  const [receiving, setReceiving] = useState(false);
  const [receiveError, setReceiveError] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Purchase | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [purchaseError, setPurchaseError] = useState<string | null>(null);

  const [forecastOpen, setForecastOpen] = useState(false);
  const [targetCoverageDays, setTargetCoverageDays] = useState<number>(21);
  const [forecastLoading, setForecastLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<ReplenishmentSuggestion[]>([]);
  const [selectedForecastIds, setSelectedForecastIds] = useState<string[]>([]);
  const [customOrderQtys, setCustomOrderQtys] = useState<Record<string, number>>({});
  const [quickSupplierOpen, setQuickSupplierOpen] = useState(false);
  const [quickProductLineIdx, setQuickProductLineIdx] = useState<number | null>(null);

  const purchases =
    useLiveQuery(
      () => db.purchases.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];
  const purchaseItems =
    useLiveQuery(
      () => db.purchaseItems.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const suppliers =
    useLiveQuery(
      () => db.suppliers.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const products =
    useLiveQuery(
      () => db.products.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];

  const currency = settings?.currency || DEFAULT_CURRENCY;

  const itemsByPurchaseId = useMemo(() => {
    const map = new Map<string, typeof purchaseItems>();
    for (const item of purchaseItems) {
      const list = map.get(item.purchase_id) || [];
      list.push(item);
      map.set(item.purchase_id, list);
    }
    return map;
  }, [purchaseItems]);

  const filteredPurchases = useMemo(() => {
    if (statusFilter === 'all') return purchases;
    return purchases.filter((p) => p.status === statusFilter);
  }, [purchases, statusFilter]);

  const emptyDraft = useMemo<PurchaseDraft>(
    () => ({
      modalOpen: false,
      supplierId: suppliers[0]?.id || '',
      lines: [],
      paidAmount: '0',
      receiveNow: true,
      notes: '',
    }),
    [suppliers]
  );

  const draft = drafts.purchase || emptyDraft;
  const updateDraft = (updater: (prev: PurchaseDraft) => PurchaseDraft) => {
    setDraft('purchase', (prev) => updater(prev || emptyDraft));
  };

  const openNewOrder = () => {
    setPurchaseError(null);
    if (drafts.purchase && (drafts.purchase.lines.length > 0 || drafts.purchase.notes)) {
      updateDraft((prev) => ({
        ...prev,
        modalOpen: true,
        supplierId: prev.supplierId || suppliers[0]?.id || '',
      }));
      return;
    }
    const firstProd = products[0];
    setDraft('purchase', {
      modalOpen: true,
      supplierId: suppliers[0]?.id || '',
      lines: firstProd
        ? [
            {
              productId: firstProd.id,
              quantity: 10,
              unitCost: firstProd.purchase_price,
              salePrice: firstProd.sale_price,
              batchNumber: '',
              expirationDate: '',
            },
          ]
        : [],
      paidAmount: '0',
      receiveNow: true,
      notes: '',
    });
  };

  const handleCloseModal = () => {
    clearDraft('purchase');
  };

  const addLine = () => {
    if (products.length === 0) return;
    const p = products[0];
    updateDraft((prev) => ({
      ...prev,
      lines: [
        ...prev.lines,
        {
          productId: p.id,
          quantity: 10,
          unitCost: p.purchase_price,
          salePrice: p.sale_price,
          batchNumber: '',
          expirationDate: '',
        },
      ],
    }));
  };

  const orderTotal = draft.lines.reduce((acc, l) => acc + l.quantity * l.unitCost, 0);
  const potentialSaleTotal = draft.lines.reduce((acc, l) => acc + l.quantity * l.salePrice, 0);
  const estimatedMargin = potentialSaleTotal - orderTotal;

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPurchaseError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setPurchaseError(reqErr);
      return;
    }
    const effectiveSupplierId = draft.supplierId || suppliers[0]?.id || '';
    if (!effectiveSupplierId) {
      setPurchaseError('Veuillez sélectionner ou créer un fournisseur obligatoire (*).');
      return;
    }
    if (draft.lines.length === 0) {
      setPurchaseError('Veuillez ajouter au moins un produit à commander (*).');
      return;
    }
    if (!user) return;
    const sup = suppliers.find((s) => s.id === effectiveSupplierId);
    if (!sup) {
      setPurchaseError('Fournisseur introuvable.');
      return;
    }

    const mapped = draft.lines
      .map((l) => {
        const p = products.find((pr) => pr.id === l.productId);
        return p
          ? {
              productId: p.id,
              productName: p.name,
              quantity: l.quantity,
              unitCost: l.unitCost,
              salePrice: l.salePrice,
              batchNumber: l.batchNumber?.trim() || undefined,
              expirationDate: l.expirationDate?.trim() || undefined,
            }
          : null;
      })
      .filter(Boolean) as {
      productId: string;
      productName: string;
      quantity: number;
      unitCost: number;
      salePrice: number;
      batchNumber?: string;
      expirationDate?: string;
    }[];

    const pur = await createPurchaseOrder({
      tenantId: activeTenantId,
      supplierId: sup.id,
      supplierName: sup.name,
      items: mapped,
      paidAmount: parseFloat(draft.paidAmount) || 0,
      receiveImmediately: draft.receiveNow,
      notes: draft.notes.trim() || undefined,
      userId: user.id,
      userName: user.full_name,
    });
    clearDraft('purchase');
    showToast(
      'Commande créée',
      draft.receiveNow
        ? `${pur.purchase_number} réceptionnée, stock et prix mis à jour.`
        : `${pur.purchase_number} enregistrée.`,
      'success'
    );
  };

  const openReceiveModal = (purchase: Purchase) => {
    const lines = itemsByPurchaseId.get(purchase.id) || [];
    const nextForm: Record<string, ReceiptLineFormState> = {};
    for (const item of lines) {
      const remaining = Math.max(0, item.quantity - (item.received_qty || 0));
      nextForm[item.id] = {
        receiveQty: String(remaining),
        batchNumber: '',
        expirationDate: '',
      };
    }
    setReceiveError(null);
    setReceiptForm(nextForm);
    setReceiveTarget(purchase);
  };

  const setAllReceiveRemaining = (fillRemaining: boolean) => {
    if (!receiveTarget) return;
    const lines = itemsByPurchaseId.get(receiveTarget.id) || [];
    setReceiptForm((prev) => {
      const copy = { ...prev };
      for (const item of lines) {
        const remaining = Math.max(0, item.quantity - (item.received_qty || 0));
        copy[item.id] = {
          ...(copy[item.id] || { receiveQty: '0', batchNumber: '', expirationDate: '' }),
          receiveQty: fillRemaining ? String(remaining) : '0',
        };
      }
      return copy;
    });
  };

  const confirmReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !receiveTarget) return;
    setReceiveError(null);
    const items = itemsByPurchaseId.get(receiveTarget.id) || [];
    const payloadLines = items.map((item) => {
      const entry = receiptForm[item.id];
      const qty = Math.max(0, Math.floor(Number(entry?.receiveQty || 0)));
      return {
        purchaseItemId: item.id,
        receiveQty: qty,
        batchNumber: entry?.batchNumber?.trim() || undefined,
        expirationDate: entry?.expirationDate?.trim() || undefined,
      };
    });

    setReceiving(true);
    try {
      const updated = await receivePurchaseItems({
        tenantId: activeTenantId,
        purchaseId: receiveTarget.id,
        lines: payloadLines,
        userId: user.id,
        userName: user.full_name,
      });
      showToast(
        updated.status === 'received' ? 'Réception complète validée' : 'Réception partielle enregistrée',
        `${updated.purchase_number} · Le stock, les lots et les coûts ont été mis à jour.`,
        'success'
      );
      setReceiveTarget(null);
    } catch (err) {
      setReceiveError(err instanceof Error ? err.message : 'Échec réception');
    } finally {
      setReceiving(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!user || !cancelTarget) return;
    setCancelling(true);
    try {
      await cancelPurchaseOrder({
        tenantId: activeTenantId,
        purchaseId: cancelTarget.id,
        userId: user.id,
        userName: user.full_name,
      });
      showToast('Commande annulée', `${cancelTarget.purchase_number} a été annulée et la dette ajustée.`, 'info');
      setCancelTarget(null);
      if (detailTarget?.id === cancelTarget.id) {
        setDetailTarget(null);
      }
    } catch (err) {
      showToast('Annulation impossible', err instanceof Error ? err.message : 'Erreur', 'error');
    } finally {
      setCancelling(false);
    }
  };

  const handlePrintOrder = async (p: Purchase) => {
    if (!activeTenant || !settings) return;
    const items = itemsByPurchaseId.get(p.id) || [];
    await printPurchaseOrder({ tenant: activeTenant, settings, purchase: p, items });
  };

  const handleExportPdf = async (p: Purchase) => {
    if (!activeTenant || !settings) return;
    const items = itemsByPurchaseId.get(p.id) || [];
    await exportPurchaseOrderPdf({ tenant: activeTenant, settings, purchase: p, items });
    showToast('PDF généré', `Bon ${p.purchase_number} téléchargé.`, 'success');
  };

  const lowStockCount = useMemo(
    () => products.filter((p) => p.is_active && p.stock_qty <= p.min_stock_threshold).length,
    [products]
  );

  const loadForecast = async (days = targetCoverageDays) => {
    setForecastLoading(true);
    try {
      const list = await computeReplenishmentForecast(activeTenantId, days, 30);
      setSuggestions(list);
      setSelectedForecastIds(
        list.filter((s) => s.urgency === 'critical' || s.urgency === 'low').map((s) => s.productId)
      );
      const nextQtys: Record<string, number> = {};
      for (const item of list) {
        nextQtys[item.productId] = item.suggestedQty;
      }
      setCustomOrderQtys(nextQtys);
    } finally {
      setForecastLoading(false);
    }
  };

  const handleToggleForecastPanel = async () => {
    const next = !forecastOpen;
    setForecastOpen(next);
    if (next) {
      await loadForecast(targetCoverageDays);
    }
  };

  const handleGenerateDraftFromForecast = () => {
    const chosen = suggestions.filter((s) => selectedForecastIds.includes(s.productId));
    if (chosen.length === 0) {
      showToast('Sélection requise', 'Cochez au moins un produit à commander.', 'warning');
      return;
    }
    const supplierCounts = new Map<string, number>();
    for (const s of chosen) {
      if (s.lastSupplierId) {
        supplierCounts.set(s.lastSupplierId, (supplierCounts.get(s.lastSupplierId) || 0) + 1);
      }
    }
    let bestSupplierId = suppliers[0]?.id || '';
    let bestCount = -1;
    supplierCounts.forEach((cnt, sid) => {
      if (cnt > bestCount && suppliers.some((sup) => sup.id === sid)) {
        bestSupplierId = sid;
        bestCount = cnt;
      }
    });

    setDraft('purchase', {
      modalOpen: true,
      supplierId: bestSupplierId,
      lines: chosen.map((item) => ({
        productId: item.productId,
        quantity: Math.max(1, customOrderQtys[item.productId] ?? item.suggestedQty),
        unitCost: item.unitCost,
        salePrice: item.salePrice,
        batchNumber: '',
        expirationDate: '',
      })),
      paidAmount: '0',
      receiveNow: false,
      notes: `Réapprovisionnement intelligent (couverture cible ${targetCoverageDays} j)`,
    });
    setForecastOpen(false);
    showToast(
      'Bon de commande pré-rempli',
      `${chosen.length} article(s) ajouté(s) depuis les prévisions de stock.`,
      'success'
    );
  };

  const hasPendingDraft = Boolean(drafts.purchase && (drafts.purchase.modalOpen || drafts.purchase.lines.length > 0));
  const detailItems = detailTarget ? itemsByPurchaseId.get(detailTarget.id) || [] : [];
  const receiveItems = receiveTarget ? itemsByPurchaseId.get(receiveTarget.id) || [] : [];

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Achats & Réceptions</h1>
          <p className="text-sm text-slate-500">
            Commandez auprès des fournisseurs, gérez réceptions partielles ou complètes, lots FEFO et bons certifiés.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          <button
            type="button"
            onClick={handleToggleForecastPanel}
            title="Analyser la vitesse des ventes et générer des commandes de réapprovisionnement"
            className={`flex items-center gap-2 px-3.5 py-2.5 rounded-xl border text-xs font-bold transition-colors ${
              forecastOpen
                ? 'bg-[#071F49] border-[#071F49] text-white'
                : 'bg-white border-slate-200 text-[#071F49] hover:border-[#0875F9] hover:text-[#0875F9]'
            }`}
          >
            <Sparkles className="w-4 h-4 text-[#F59E0B]" />
            <span>Prévisions Réapprovisionnement</span>
            {lowStockCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-red-500 text-white text-[10px] font-extrabold tabular-nums">
                {lowStockCount}
              </span>
            )}
          </button>
          <button
            onClick={openNewOrder}
            title="Créer ou reprendre une commande fournisseur"
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
          >
            <Plus className="w-4 h-4" />
            {hasPendingDraft ? 'Reprendre la commande en cours' : "Nouvelle commande d'achat"}
          </button>
        </div>
      </div>

      {forecastOpen && (
        <div className="bg-white rounded-2xl border border-[#0875F9]/30 shadow-xs overflow-hidden">
          <div className="p-4 sm:p-5 navy-panel-gradient text-white flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-extrabold flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#FBBF24]" />
                Prévisions Intelligentes &amp; Réapprovisionnement Auto (30 derniers jours)
              </h2>
              <p className="text-xs text-blue-100/85 mt-0.5">
                Calcul automatique selon vos ventes quotidiennes, stock restant et seuils d&apos;alerte.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold text-blue-200">Couverture cible :</span>
              {[14, 21, 30, 45].map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => {
                    setTargetCoverageDays(days);
                    loadForecast(days);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                    targetCoverageDays === days
                      ? 'bg-[#0875F9] text-white'
                      : 'bg-white/10 text-blue-100 hover:bg-white/20'
                  }`}
                >
                  {days} j
                </button>
              ))}
              <button
                type="button"
                onClick={() => loadForecast(targetCoverageDays)}
                disabled={forecastLoading}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white"
                title="Recalculer les prévisions"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${forecastLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {forecastLoading ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Analyse de la vélocité des ventes et des stocks en cours...
            </div>
          ) : suggestions.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Aucun article ne nécessite de réapprovisionnement immédiat pour une couverture de {targetCoverageDays} jours.
            </div>
          ) : (
            <>
              <div className="overflow-x-auto max-h-[340px]">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3 w-10 text-center">
                        <input
                          type="checkbox"
                          checked={selectedForecastIds.length === suggestions.length}
                          onChange={(e) =>
                            setSelectedForecastIds(
                              e.target.checked ? suggestions.map((s) => s.productId) : []
                            )
                          }
                          className="accent-[#0875F9]"
                        />
                      </th>
                      <th className="py-2.5 px-3">Produit</th>
                      <th className="py-2.5 px-3 text-right">Stock / Seuil</th>
                      <th className="py-2.5 px-3 text-right">Ventes 30j (Vitesse)</th>
                      <th className="py-2.5 px-3 text-center">Couverture</th>
                      <th className="py-2.5 px-3">Dernier fournisseur</th>
                      <th className="py-2.5 px-3 text-center">Qté à commander</th>
                      <th className="py-2.5 px-3 text-right">Budget estimé</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {suggestions.map((s) => {
                      const checked = selectedForecastIds.includes(s.productId);
                      const qty = customOrderQtys[s.productId] ?? s.suggestedQty;
                      return (
                        <tr key={s.productId} className={checked ? 'bg-blue-50/30' : 'hover:bg-slate-50'}>
                          <td className="py-2.5 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedForecastIds((prev) =>
                                  prev.includes(s.productId)
                                    ? prev.filter((id) => id !== s.productId)
                                    : [...prev, s.productId]
                                )
                              }
                              className="accent-[#0875F9]"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold ${
                                  s.urgency === 'critical'
                                    ? 'bg-red-50 text-[#EF4444]'
                                    : s.urgency === 'low'
                                      ? 'bg-amber-50 text-[#D97706]'
                                      : 'bg-blue-50 text-[#0875F9]'
                                }`}
                              >
                                {s.urgency === 'critical' ? 'URGENT' : s.urgency === 'low' ? 'BAS' : 'À PRÉVOIR'}
                              </span>
                              <div>
                                <p className="font-bold text-[#071F49]">{s.productName}</p>
                                <p className="text-[10.5px] text-slate-400 font-mono">{s.sku}</p>
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums">
                            <strong className={s.currentStock <= s.minThreshold ? 'text-[#EF4444]' : 'text-[#071F49]'}>
                              {s.currentStock}
                            </strong>{' '}
                            <span className="text-slate-400">/ {s.minThreshold}</span>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-slate-600">
                            <strong>{s.soldLastLookback}</strong> u ({s.avgDailySales}/j)
                          </td>
                          <td className="py-2.5 px-3 text-center tabular-nums">
                            {s.currentStock <= 0 ? (
                              <span className="text-[#EF4444] font-extrabold">Rupture</span>
                            ) : s.daysOfCoverage !== null ? (
                              <span
                                className={`font-bold ${
                                  s.daysOfCoverage <= 3
                                    ? 'text-[#EF4444]'
                                    : s.daysOfCoverage <= 10
                                      ? 'text-[#D97706]'
                                      : 'text-[#0875F9]'
                                }`}
                              >
                                ~{s.daysOfCoverage} j
                              </span>
                            ) : (
                              <span className="text-slate-400">Seuil atteint</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">
                            {s.lastSupplierName || <span className="text-slate-400">—</span>}
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            <input
                              type="number"
                              min="1"
                              value={qty}
                              onChange={(e) =>
                                setCustomOrderQtys((prev) => ({
                                  ...prev,
                                  [s.productId]: Math.max(1, parseInt(e.target.value, 10) || 1),
                                }))
                              }
                              className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-center font-bold tabular-nums"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-right font-extrabold tabular-nums text-[#071F49]">
                            {formatCurrency(qty * s.unitCost, currency)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600">
                  <strong>{selectedForecastIds.length}</strong> article(s) sélectionné(s) · Budget estimé :{' '}
                  <strong className="text-[#071F49] tabular-nums">
                    {formatCurrency(
                      suggestions
                        .filter((s) => selectedForecastIds.includes(s.productId))
                        .reduce(
                          (acc, s) => acc + (customOrderQtys[s.productId] ?? s.suggestedQty) * s.unitCost,
                          0
                        ),
                      currency
                    )}
                  </strong>
                </div>
                <button
                  type="button"
                  onClick={handleGenerateDraftFromForecast}
                  disabled={selectedForecastIds.length === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  Générer le Bon de Commande ({selectedForecastIds.length})
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {(
          [
            { key: 'all', label: `Toutes (${purchases.length})` },
            { key: 'ordered', label: `En attente (${purchases.filter((p) => p.status === 'ordered').length})` },
            { key: 'partial', label: `Partielles (${purchases.filter((p) => p.status === 'partial').length})` },
            { key: 'received', label: `Réceptionnées (${purchases.filter((p) => p.status === 'received').length})` },
            { key: 'cancelled', label: `Annulées (${purchases.filter((p) => p.status === 'cancelled').length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            onClick={() => setStatusFilter(tab.key)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
              statusFilter === tab.key
                ? 'bg-[#071F49] text-white'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                <th className="py-3 px-4">N° Commande</th>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Fournisseur</th>
                <th className="py-3 px-4 text-center">Réception</th>
                <th className="py-3 px-4 text-right">Total</th>
                <th className="py-3 px-4 text-right">Payé</th>
                <th className="py-3 px-4">Statut</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredPurchases.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    Aucune commande dans cette catégorie.
                  </td>
                </tr>
              ) : (
                filteredPurchases.map((p) => {
                  const lines = itemsByPurchaseId.get(p.id) || [];
                  const totalQty = lines.reduce((acc, l) => acc + l.quantity, 0);
                  const receivedQty = lines.reduce(
                    (acc, l) => acc + (p.status === 'received' ? l.quantity : l.received_qty || 0),
                    0
                  );

                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono font-bold text-[#071F49]">{p.purchase_number}</td>
                      <td className="py-3 px-4 text-slate-500 tabular-nums">
                        {formatDateTime(p.created_at, settings?.date_format)}
                      </td>
                      <td className="py-3 px-4 font-semibold text-[#071F49]">{p.supplier_name}</td>
                      <td className="py-3 px-4 text-center tabular-nums text-slate-600 font-semibold">
                        {totalQty > 0 ? `${receivedQty} / ${totalQty}` : '—'}
                      </td>
                      <td className="py-3 px-4 text-right font-extrabold tabular-nums">
                        {formatCurrency(p.total_amount, currency)}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums text-slate-600">
                        {formatCurrency(p.paid_amount, currency)}
                      </td>
                      <td className="py-3 px-4">
                        {p.status === 'received' ? (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] font-bold">
                            Réceptionnée
                          </span>
                        ) : p.status === 'partial' ? (
                          <span className="px-2 py-0.5 rounded-md bg-blue-50 text-[#0875F9] font-bold">
                            Partielle
                          </span>
                        ) : p.status === 'ordered' ? (
                          <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706] font-bold">
                            En attente
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] font-bold">
                            Annulée
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => setDetailTarget(p)}
                            title="Voir le détail des articles"
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#071F49]"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handlePrintOrder(p)}
                            title="Imprimer le bon d'achat A4"
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#0875F9]"
                          >
                            <Printer className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleExportPdf(p)}
                            title="Télécharger en PDF A4"
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#0875F9]"
                          >
                            <FileDown className="w-4 h-4" />
                          </button>
                          {(p.status === 'ordered' || p.status === 'partial') && (
                            <button
                              onClick={() => openReceiveModal(p)}
                              title="Réceptionner tout ou partie des articles en stock"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#10B981] text-white text-xs font-bold hover:bg-[#059669]"
                            >
                              <PackageCheck className="w-3.5 h-3.5" />
                              Réceptionner
                            </button>
                          )}
                          {p.status === 'ordered' && (
                            <button
                              onClick={() => setCancelTarget(p)}
                              title="Annuler cette commande non réceptionnée"
                              className="p-1.5 rounded-lg text-red-500 hover:bg-red-50"
                            >
                              <XCircle className="w-4 h-4" />
                            </button>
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

      {/* Modal Création commande d'achat */}
      <Modal
        isOpen={draft.modalOpen}
        onClose={handleCloseModal}
        title="Nouvelle commande d'achat"
        subtitle="Vos lignes saisies restent sauvegardées si vous changez de module avant de fermer."
        size="xl"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Fournisseur <RequiredMark />
              </label>
              <div className="flex items-center gap-2">
                <select
                  required
                  value={draft.supplierId || suppliers[0]?.id || ''}
                  onChange={(e) => updateDraft((prev) => ({ ...prev, supplierId: e.target.value }))}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">Sélectionner un fournisseur...</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickSupplierOpen(true)}
                  title="Ajouter un nouveau fournisseur sans fermer la commande"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Montant payé comptant ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={draft.paidAmount}
                onChange={(e) => updateDraft((prev) => ({ ...prev, paidAmount: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
                placeholder="0.00"
              />
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#071F49]">
                Articles commandés <RequiredMark />
              </span>
              <button
                type="button"
                onClick={addLine}
                title="Ajouter une nouvelle ligne de produit à cette commande"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 text-xs font-bold text-[#0875F9] hover:bg-blue-100"
              >
                <Plus className="w-3.5 h-3.5" /> Ajouter une ligne
              </button>
            </div>

            {draft.lines.map((line, idx) => {
              const lineTotal = line.quantity * line.unitCost;
              const unitMargin = line.salePrice - line.unitCost;
              const marginPct = line.unitCost > 0 ? (unitMargin / line.unitCost) * 100 : 0;

              return (
                <div
                  key={idx}
                  className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                    <div className="sm:col-span-4">
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Produit <RequiredMark />
                      </label>
                      <div className="flex items-center gap-1.5">
                        <select
                          required
                          value={line.productId}
                          onChange={(e) => {
                            const p = products.find((pr) => pr.id === e.target.value);
                            updateDraft((prev) => ({
                              ...prev,
                              lines: prev.lines.map((l, i) =>
                                i === idx
                                  ? {
                                      ...l,
                                      productId: e.target.value,
                                      unitCost: p?.purchase_price ?? l.unitCost,
                                      salePrice: p?.sale_price ?? l.salePrice,
                                    }
                                  : l
                              ),
                            }));
                          }}
                          className="flex-1 min-w-0 rounded-lg border border-slate-300 px-2.5 py-2 text-xs bg-white"
                        >
                          <option value="">Choisir un produit...</option>
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                        <QuickAddFkButton
                          onClick={() => setQuickProductLineIdx(idx)}
                          title="Créer un nouveau produit sans fermer cette commande"
                        />
                      </div>
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Quantité <RequiredMark />
                      </label>
                      <input
                        type="number"
                        min="1"
                        required
                        value={line.quantity}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            lines: prev.lines.map((l, i) =>
                              i === idx ? { ...l, quantity: Math.max(1, parseInt(e.target.value, 10) || 1) } : l
                            ),
                          }))
                        }
                        className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs text-center tabular-nums bg-white"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Prix d&apos;achat ({currency}) <RequiredMark />
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={line.unitCost}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            lines: prev.lines.map((l, i) =>
                              i === idx ? { ...l, unitCost: parseFloat(e.target.value) || 0 } : l
                            ),
                          }))
                        }
                        className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs text-right tabular-nums bg-white"
                      />
                    </div>

                    <div className="sm:col-span-3">
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Prix de vente ({currency}) <RequiredMark />
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={line.salePrice}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            lines: prev.lines.map((l, i) =>
                              i === idx ? { ...l, salePrice: parseFloat(e.target.value) || 0 } : l
                            ),
                          }))
                        }
                        className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs text-right tabular-nums bg-white font-semibold text-[#0875F9]"
                      />
                    </div>

                    <div className="sm:col-span-1 flex justify-end pb-1">
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft((prev) => ({
                            ...prev,
                            lines: prev.lines.filter((_, i) => i !== idx),
                          }))
                        }
                        disabled={draft.lines.length <= 1}
                        className="p-2 rounded-lg text-red-500 hover:bg-red-50 disabled:opacity-40"
                        title="Supprimer cette ligne"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {draft.receiveNow && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                      <div>
                        <label className="block text-[10.5px] font-semibold text-slate-500 mb-0.5">
                          N° de Lot (optionnel — traçabilité FEFO)
                        </label>
                        <input
                          type="text"
                          value={line.batchNumber || ''}
                          onChange={(e) =>
                            updateDraft((prev) => ({
                              ...prev,
                              lines: prev.lines.map((l, i) =>
                                i === idx ? { ...l, batchNumber: e.target.value } : l
                              ),
                            }))
                          }
                          placeholder="Ex: LOT-2026-01"
                          className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs bg-white uppercase"
                        />
                      </div>
                      <div>
                        <label className="block text-[10.5px] font-semibold text-slate-500 mb-0.5">
                          Date d&apos;expiration du lot (optionnel)
                        </label>
                        <input
                          type="date"
                          value={line.expirationDate || ''}
                          onChange={(e) =>
                            updateDraft((prev) => ({
                              ...prev,
                              lines: prev.lines.map((l, i) =>
                                i === idx ? { ...l, expirationDate: e.target.value } : l
                              ),
                            }))
                          }
                          className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs bg-white"
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-200/70 text-[11px]">
                    <span className="text-slate-500">
                      Total achat ligne :{' '}
                      <strong className="text-[#071F49] tabular-nums">{formatCurrency(lineTotal, currency)}</strong>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 font-bold tabular-nums ${
                        unitMargin >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                      }`}
                    >
                      <TrendingUp className="w-3 h-3" />
                      MBB unitaire : {unitMargin >= 0 ? '+' : ''}
                      {formatCurrency(unitMargin, currency)} ({marginPct.toFixed(1)}%)
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Notes / Observations (optionnel)
            </label>
            <input
              type="text"
              value={draft.notes}
              onChange={(e) => updateDraft((prev) => ({ ...prev, notes: e.target.value }))}
              placeholder="Référence facture fournisseur, transporteur, remarques..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-[#071F49] cursor-pointer">
            <input
              type="checkbox"
              checked={draft.receiveNow}
              onChange={(e) => updateDraft((prev) => ({ ...prev, receiveNow: e.target.checked }))}
              className="rounded border-slate-300"
            />
            Réceptionner immédiatement (incrémenter le stock, créer les lots FEFO et mettre à jour prix)
          </label>

          {purchaseError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {purchaseError}
            </p>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100">
            <div className="space-y-0.5">
              <p className="text-sm font-extrabold text-[#071F49] tabular-nums">
                Total commande : {formatCurrency(orderTotal, currency)}
              </p>
              <p className="text-xs font-semibold text-[#10B981] tabular-nums">
                Marge brute prévisionnelle sur lot : {estimatedMargin >= 0 ? '+' : ''}
                {formatCurrency(estimatedMargin, currency)}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCloseModal}
                title="Fermer sans enregistrer la commande"
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Fermer
              </button>
              <button
                type="submit"
                title="Enregistrer la commande d'achat fournisseur"
                className="px-5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
              >
                Enregistrer la commande
              </button>
            </div>
          </div>
        </form>
      </Modal>

      {/* Modal Réception partielle ou complète avec lots */}
      <Modal
        isOpen={Boolean(receiveTarget)}
        onClose={() => setReceiveTarget(null)}
        title={`Réceptionner : ${receiveTarget?.purchase_number || ''}`}
        subtitle={`Fournisseur : ${receiveTarget?.supplier_name || ''} · Saisissez les quantités reçues et optionnellement N° de lot / péremption.`}
        size="xl"
        closeOnBackdrop={false}
      >
        <form onSubmit={confirmReceive} className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">
              Les quantités partielles mettent la commande en statut « Réception partielle ».
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setAllReceiveRemaining(true)}
                className="px-3 py-1.5 rounded-lg bg-emerald-50 text-[#10B981] text-[11px] font-bold hover:bg-emerald-100"
              >
                Tout solder
              </button>
              <button
                type="button"
                onClick={() => setAllReceiveRemaining(false)}
                className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-600 text-[11px] font-bold hover:bg-slate-200"
              >
                Tout mettre à 0
              </button>
            </div>
          </div>

          <div className="space-y-2.5 max-h-[55vh] overflow-y-auto pr-1">
            {receiveItems.map((item) => {
              const already = item.received_qty || 0;
              const remaining = Math.max(0, item.quantity - already);
              const formState = receiptForm[item.id] || {
                receiveQty: String(remaining),
                batchNumber: '',
                expirationDate: '',
              };
              const isDone = remaining === 0;

              return (
                <div
                  key={item.id}
                  className={`p-3 rounded-xl border ${
                    isDone ? 'bg-emerald-50/40 border-emerald-200/70' : 'bg-slate-50 border-slate-200'
                  } space-y-2`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-[#071F49]">{item.product_name}</p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        Commandé : <strong>{item.quantity}</strong> · Déjà reçu : <strong>{already}</strong> · Reliquat :{' '}
                        <strong className={remaining > 0 ? 'text-[#0875F9]' : 'text-[#10B981]'}>{remaining}</strong> · Coût :{' '}
                        {formatCurrency(item.unit_cost, currency)}
                      </p>
                    </div>
                    {isDone && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-[#10B981] text-[10.5px] font-bold">
                        Ligne soldée
                      </span>
                    )}
                  </div>

                  {!isDone && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                          Qté à réceptionner (max {remaining})
                        </label>
                        <input
                          type="number"
                          min="0"
                          max={remaining}
                          value={formState.receiveQty}
                          onChange={(e) =>
                            setReceiptForm((prev) => ({
                              ...prev,
                              [item.id]: { ...formState, receiveQty: e.target.value },
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-bold tabular-nums bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                          N° de Lot (optionnel)
                        </label>
                        <input
                          type="text"
                          value={formState.batchNumber}
                          onChange={(e) =>
                            setReceiptForm((prev) => ({
                              ...prev,
                              [item.id]: { ...formState, batchNumber: e.target.value },
                            }))
                          }
                          placeholder="LOT-..."
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs uppercase bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                          Expiration (optionnel)
                        </label>
                        <input
                          type="date"
                          value={formState.expirationDate}
                          onChange={(e) =>
                            setReceiptForm((prev) => ({
                              ...prev,
                              [item.id]: { ...formState, expirationDate: e.target.value },
                            }))
                          }
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs bg-white"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {receiveError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {receiveError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setReceiveTarget(null)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={receiving}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold disabled:opacity-50"
            >
              <PackageCheck className="w-4 h-4" />
              {receiving ? 'Validation...' : 'Valider la réception en stock'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Détails Bon de Commande */}
      <Modal
        isOpen={Boolean(detailTarget)}
        onClose={() => setDetailTarget(null)}
        title={`Bon d'achat : ${detailTarget?.purchase_number || ''}`}
        subtitle={`Fournisseur : ${detailTarget?.supplier_name || ''} · ${
          detailTarget ? formatDateTime(detailTarget.created_at, settings?.date_format) : ''
        }`}
        size="lg"
      >
        {detailTarget && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="bg-slate-50 rounded-xl p-3 border border-slate-200/80">
                <span className="text-[11px] text-slate-500 font-semibold">Total commande</span>
                <p className="text-sm font-extrabold text-[#071F49] tabular-nums">
                  {formatCurrency(detailTarget.total_amount, currency)}
                </p>
              </div>
              <div className="bg-slate-50 rounded-xl p-3 border border-slate-200/80">
                <span className="text-[11px] text-slate-500 font-semibold">Déjà réglé</span>
                <p className="text-sm font-extrabold text-[#10B981] tabular-nums">
                  {formatCurrency(detailTarget.paid_amount, currency)}
                </p>
              </div>
              <div className="bg-slate-50 rounded-xl p-3 border border-slate-200/80">
                <span className="text-[11px] text-slate-500 font-semibold">Reste à payer</span>
                <p className="text-sm font-extrabold text-[#EF4444] tabular-nums">
                  {formatCurrency(Math.max(0, detailTarget.total_amount - detailTarget.paid_amount), currency)}
                </p>
              </div>
            </div>

            {detailTarget.notes && (
              <p className="text-xs bg-blue-50/60 border border-blue-100 rounded-xl px-3 py-2 text-[#071F49]">
                <strong>Note :</strong> {detailTarget.notes}
              </p>
            )}

            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-2.5 px-3">Article</th>
                    <th className="py-2.5 px-3 text-right">Commandé</th>
                    <th className="py-2.5 px-3 text-right">Reçu</th>
                    <th className="py-2.5 px-3 text-right">Coût Unit.</th>
                    <th className="py-2.5 px-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {detailItems.map((it) => {
                    const rec = detailTarget.status === 'received' ? it.quantity : it.received_qty || 0;
                    return (
                      <tr key={it.id}>
                        <td className="py-2.5 px-3 font-semibold text-[#071F49]">{it.product_name}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{it.quantity}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-[#0875F9]">{rec}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{formatCurrency(it.unit_cost, currency)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold">
                          {formatCurrency(it.line_total, currency)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => handlePrintOrder(detailTarget)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
                >
                  <Printer className="w-3.5 h-3.5" /> Imprimer A4
                </button>
                <button
                  type="button"
                  onClick={() => handleExportPdf(detailTarget)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
                >
                  <FileDown className="w-3.5 h-3.5" /> PDF A4
                </button>
              </div>
              <div className="flex gap-2">
                {detailTarget.status === 'ordered' && (
                  <button
                    type="button"
                    onClick={() => setCancelTarget(detailTarget)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-red-50 text-[#EF4444] text-xs font-bold hover:bg-red-100"
                  >
                    <XCircle className="w-3.5 h-3.5" /> Annuler commande
                  </button>
                )}
                {(detailTarget.status === 'ordered' || detailTarget.status === 'partial') && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailTarget;
                      setDetailTarget(null);
                      openReceiveModal(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#10B981] text-white text-xs font-bold hover:bg-[#059669]"
                  >
                    <PackageCheck className="w-3.5 h-3.5" /> Réceptionner
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmModal
        isOpen={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        onConfirm={handleConfirmCancel}
        busy={cancelling}
        severity="danger"
        title="Annuler la commande fournisseur"
        message={`Confirmez-vous l'annulation de la commande ${cancelTarget?.purchase_number || ''} ?`}
        detail="La dette fournisseur non réglée associée à cette commande sera automatiquement déduite du solde fournisseur."
        confirmLabel="Annuler la commande"
      />

      <QuickSupplierModal
        isOpen={quickSupplierOpen}
        onClose={() => setQuickSupplierOpen(false)}
        onCreated={(sup) => updateDraft((prev) => ({ ...prev, supplierId: sup.id }))}
      />

      <QuickProductModal
        isOpen={quickProductLineIdx !== null}
        onClose={() => setQuickProductLineIdx(null)}
        onCreated={(prod) => {
          if (quickProductLineIdx === null) return;
          const targetIdx = quickProductLineIdx;
          updateDraft((prev) => ({
            ...prev,
            lines: prev.lines.map((l, i) =>
              i === targetIdx
                ? {
                    ...l,
                    productId: prod.id,
                    unitCost: prod.purchase_price,
                    salePrice: prod.sale_price,
                  }
                : l
            ),
          }));
          setQuickProductLineIdx(null);
        }}
      />
    </div>
  );
};
