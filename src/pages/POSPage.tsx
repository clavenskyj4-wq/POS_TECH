import React, { useMemo, useState } from 'react';
import {
  Search,
  ScanBarcode,
  Plus,
  Minus,
  Trash2,
  PauseCircle,
  Banknote,
  UserPlus,
  Clock,
  Tag,
  Lock,
  Award,
  FileText,
  Keyboard,
} from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts } from '../contexts/DraftContext';
import { ProductImage } from '../components/common/ProductImage';
import { PaymentModal } from '../components/pos/PaymentModal';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { PhoneInput } from '../components/common/PhoneInput';
import { completeSale, type CheckoutPaymentLine } from '../services/posService';
import {
  calculateEarnedPoints,
  calculateLoyaltyRedemption,
  getLoyaltyTier,
  LOYALTY_TIER_META,
} from '../services/loyaltyService';
import { createQuote, markQuoteConverted } from '../services/quoteService';
import {
  doesPromotionMatchCustomer,
  doesPromotionMatchProduct,
  evaluateCartPromotions,
  isPromotionCurrentlyValid,
} from '../services/promotionEngine';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import { DEFAULT_CURRENCY, getCurrencySymbol } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { formatCurrency, formatRelativeTime, generateUuid } from '../utils/formatters';
import type { CartItem, Customer, Product, SuspendedCart } from '../types/database';

const POS_PRODUCT_CARD_CLIP_PATH =
  'polygon(18% 0, 82% 0, 100% 13%, 100% 87%, 82% 100%, 18% 100%, 0 87%, 0 13%)';

export const POSPage: React.FC = () => {
  const { activeTenant, activeTenantId, activeStore, settings, isOnline, triggerSync } = useTenant();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();
  const { openSaleReceipt, pendingPosQuote, setPendingPosQuote, posCart: cart, setPosCart: setCart } =
    useDrafts();

  const [selectedCat, setSelectedCat] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [discountInput, setDiscountInput] = useState<string>('0');
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [suspendedOpen, setSuspendedOpen] = useState(false);
  const [quickCustOpen, setQuickCustOpen] = useState(false);
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustCredit, setNewCustCredit] = useState(false);
  const [quickCustError, setQuickCustError] = useState<string | null>(null);
  const [confirmClearCart, setConfirmClearCart] = useState(false);
  const [deleteSuspendedTarget, setDeleteSuspendedTarget] = useState<SuspendedCart | null>(null);
  const [useLoyaltyPoints, setUseLoyaltyPoints] = useState(false);
  const [activeQuoteId, setActiveQuoteId] = useState<string | null>(null);
  const [activeQuoteNumber, setActiveQuoteNumber] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const categories = useLiveQuery(
    () => db.categories.where('tenant_id').equals(activeTenantId).sortBy('sort_order'),
    [activeTenantId]
  ) || [];
  const products = useLiveQuery(
    () => db.products.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const productBarcodes = useLiveQuery(
    () => db.productBarcodes.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const customers = useLiveQuery(
    () => db.customers.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const suspendedCarts = useLiveQuery(
    () => db.suspendedCarts.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
    [activeTenantId]
  ) || [];
  const cashRegisters = useLiveQuery(
    () => db.cashRegisters.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  );
  const promotions =
    useLiveQuery(
      () => db.promotions.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];

  const isRegisterOpen =
    cashRegisters === undefined ? true : cashRegisters.some((r) => r.status === 'open');

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const taxRate = settings?.tax_rate ?? 10;

  useEffect(() => {
    if (!pendingPosQuote || pendingPosQuote.tenant_id !== activeTenantId || products.length === 0) return;
    const loaded: CartItem[] = [];
    for (const qItem of pendingPosQuote.items) {
      const prod = products.find((p) => p.id === qItem.product_id);
      if (prod && prod.stock_qty > 0) {
        loaded.push({
          product: prod,
          quantity: Math.min(qItem.quantity, prod.stock_qty),
        });
      }
    }
    setCart(loaded);
    setSelectedCustomerId(pendingPosQuote.customer_id || '');
    setDiscountInput(String(pendingPosQuote.discount_amount || 0));
    setActiveQuoteId(pendingPosQuote.id);
    setActiveQuoteNumber(pendingPosQuote.quote_number);
    setPendingPosQuote(null);
    showToast(
      `Devis ${pendingPosQuote.quote_number} chargé`,
      `${loaded.length} article(s) prêt(s) pour encaissement.`,
      'info'
    );
  }, [pendingPosQuote, activeTenantId, products, setPendingPosQuote, showToast]);

  const altBarcodeToProductId = useMemo(() => {
    const map = new Map<string, string>();
    for (const pb of productBarcodes) {
      map.set(pb.barcode.toLowerCase(), pb.product_id);
    }
    return map;
  }, [productBarcodes]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => p.is_active)
      .filter((p) => selectedCat === 'all' || p.category_id === selectedCat)
      .filter((p) => {
        if (!q) return true;
        const altPid = altBarcodeToProductId.get(q);
        return (
          p.name.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          altPid === p.id
        );
      });
  }, [products, selectedCat, search, altBarcodeToProductId]);

  const addToCart = (prod: Product) => {
    if (!isRegisterOpen) {
      showToast(
        'Caisse fermée',
        'La caisse est fermée par un administrateur. Aucune vente n’est possible.',
        'error'
      );
      return;
    }
    if (prod.stock_qty <= 0) {
      showToast('Stock épuisé', `${prod.name} est en rupture de stock.`, 'warning');
      return;
    }
    setCart((prev) => {
      const idx = prev.findIndex((i) => i.product.id === prod.id);
      if (idx >= 0) {
        const nextQty = prev[idx].quantity + 1;
        if (nextQty > prod.stock_qty) {
          showToast('Stock maximal', `Disponible : ${prod.stock_qty} ${prod.unit}.`, 'warning');
          return prev;
        }
        return prev.map((i, k) => (k === idx ? { ...i, quantity: nextQty } : i));
      }
      return [...prev, { product: prod, quantity: 1 }];
    });
  };

  const updateQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((i) => {
          if (i.product.id !== productId) return i;
          const next = i.quantity + delta;
          if (next <= 0) return null;
          if (next > i.product.stock_qty) {
            showToast('Stock maximal atteint', `Seulement ${i.product.stock_qty} disponible(s).`, 'warning');
            return i;
          }
          return { ...i, quantity: next };
        })
        .filter(Boolean) as CartItem[]
    );
  };

  const setManualQuantity = (productId: string, value: string) => {
    const quantity = Number(value);
    if (!Number.isSafeInteger(quantity) || quantity < 1) return;

    setCart((prev) =>
      prev.map((item) => {
        if (item.product.id !== productId) return item;
        if (quantity > item.product.stock_qty) {
          showToast(
            'Stock maximal atteint',
            `Seulement ${item.product.stock_qty} disponible(s).`,
            'warning'
          );
          return item;
        }
        return { ...item, quantity };
      })
    );
  };

  const handleBarcodeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && search.trim()) {
      const q = search.trim().toLowerCase();
      const altProdId = altBarcodeToProductId.get(q);
      const exact =
        products.find((p) => p.barcode.toLowerCase() === q || p.sku.toLowerCase() === q) ||
        (altProdId ? products.find((p) => p.id === altProdId) : undefined);
      if (exact) {
        addToCart(exact);
        setSearch('');
      } else if (filteredProducts.length === 1) {
        addToCart(filteredProducts[0]);
        setSearch('');
      }
    }
  };

  const promoEval = useMemo(
    () =>
      evaluateCartPromotions({
        items: cart,
        promotions,
        customerId: selectedCustomerId || undefined,
      }),
    [cart, promotions, selectedCustomerId]
  );

  const activeCatalogPromos = useMemo(() => {
    const now = new Date();
    return promotions.filter(
      (p) => isPromotionCurrentlyValid(p, now) && doesPromotionMatchCustomer(p, selectedCustomerId || undefined)
    );
  }, [promotions, selectedCustomerId]);

  const selectedCustomer = customers.find((c) => c.id === selectedCustomerId);
  const subtotal = promoEval.originalSubtotal;
  const promoDiscount = promoEval.totalPromoDiscount;
  const afterPromoSubtotal = promoEval.discountedSubtotal;
  const discountAmount = Math.min(afterPromoSubtotal, Math.max(0, parseFloat(discountInput) || 0));
  const afterManualSubtotal = Math.max(0, Math.round((afterPromoSubtotal - discountAmount) * 100) / 100);

  const loyaltyEnabled = settings?.loyalty_enabled !== false;
  const loyaltyRedemption = useMemo(() => {
    if (!useLoyaltyPoints || !loyaltyEnabled || !selectedCustomer) {
      return { pointsToRedeem: 0, discountAmount: 0 };
    }
    return calculateLoyaltyRedemption({
      availablePoints: selectedCustomer.loyalty_points || 0,
      maxEligibleSubtotal: afterManualSubtotal,
      pointValue: settings?.loyalty_point_value ?? 1,
    });
  }, [useLoyaltyPoints, loyaltyEnabled, selectedCustomer, afterManualSubtotal, settings?.loyalty_point_value]);

  const taxableBase = Math.max(
    0,
    Math.round((afterManualSubtotal - loyaltyRedemption.discountAmount) * 100) / 100
  );
  const taxAmount = Math.round(taxableBase * (taxRate / 100) * 100) / 100;
  const total = Math.round((taxableBase + taxAmount) * 100) / 100;
  const estimatedPointsEarned = selectedCustomer ? calculateEarnedPoints(total, settings) : 0;

  const handleSuspend = useCallback(async () => {
    if (cart.length === 0) return;
    await db.suspendedCarts.add({
      id: generateUuid(),
      tenant_id: activeTenantId,
      label: selectedCustomer ? `Client : ${selectedCustomer.full_name}` : `Ticket en attente`,
      customer_id: selectedCustomerId || undefined,
      items: cart.map((c) => ({
        product_id: c.product.id,
        product_name: c.product.name,
        unit_price: c.product.sale_price,
        quantity: c.quantity,
      })),
      created_at: new Date().toISOString(),
    });
    setCart([]);
    setSelectedCustomerId('');
    setDiscountInput('0');
    showToast('Panier mis en attente', 'Vous pouvez le reprendre à tout moment.', 'info');
  }, [cart, activeTenantId, selectedCustomer, selectedCustomerId, showToast]);

  const handleRestoreSuspended = async (sc: SuspendedCart) => {
    const restored: CartItem[] = [];
    for (const item of sc.items) {
      const prod = products.find((p) => p.id === item.product_id);
      if (prod && prod.stock_qty > 0) {
        restored.push({ product: prod, quantity: Math.min(item.quantity, prod.stock_qty) });
      }
    }
    setCart(restored);
    if (sc.customer_id) setSelectedCustomerId(sc.customer_id);
    await db.suspendedCarts.delete(sc.id);
    setSuspendedOpen(false);
    showToast('Ticket repris', `${restored.length} article(s) rechargé(s) dans le panier.`, 'success');
  };

  const handleQuickCustomer = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setQuickCustError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setQuickCustError(reqErr);
      return;
    }
    if (!newCustName.trim()) return;
    const now = new Date().toISOString();
    const id = generateUuid();
    const newCustomer: Customer = {
      id,
      tenant_id: activeTenantId,
      full_name: newCustName.trim(),
      phone: sanitizePhoneForStorage(newCustPhone),
      credit_authorized: newCustCredit,
      balance_due: 0,
      total_spent: 0,
      visit_count: 0,
      created_at: now,
      updated_at: now,
    };
    await db.customers.add(newCustomer);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'customers',
      operation: 'upsert',
      recordId: id,
      payload: newCustomer,
    });
    setSelectedCustomerId(id);
    setNewCustName('');
    setNewCustPhone('');
    setNewCustCredit(false);
    setQuickCustOpen(false);
    showToast('Client ajouté', 'Le client a été sélectionné pour cette vente.', 'success');
  };

  const handleSaveAsQuote = useCallback(async () => {
    if (cart.length === 0 || !user) return;
    try {
      const quote = await createQuote({
        tenantId: activeTenantId,
        customerId: selectedCustomer?.id,
        customerName: selectedCustomer?.full_name,
        items: cart.map((c) => ({
          product_id: c.product.id,
          product_name: c.product.name,
          sku: c.product.sku,
          unit_price: c.product.sale_price,
          unit_cost: c.product.purchase_price,
          quantity: c.quantity,
          line_total: Math.round(c.product.sale_price * c.quantity * 100) / 100,
        })),
        taxRate,
        discountAmount: discountAmount + promoDiscount + loyaltyRedemption.discountAmount,
        notes: activeStore ? `Magasin : ${activeStore.name}` : undefined,
        userId: user.id,
        userName: user.full_name,
      });
      setCart([]);
      setDiscountInput('0');
      setSelectedCustomerId('');
      setUseLoyaltyPoints(false);
      setActiveQuoteId(null);
      setActiveQuoteNumber(null);
      showToast(
        'Devis proforma créé',
        `${quote.quote_number} enregistré dans Ventes > Devis & Proforma.`,
        'success'
      );
    } catch (err) {
      showToast('Erreur devis', err instanceof Error ? err.message : 'Création impossible', 'error');
    }
  }, [
    cart,
    user,
    activeTenantId,
    selectedCustomer?.id,
    selectedCustomer?.full_name,
    taxRate,
    discountAmount,
    promoDiscount,
    loyaltyRedemption.discountAmount,
    activeStore,
    showToast,
  ]);

  // POS Pro Keyboard Shortcuts: F2 Search/Scan · F4 Payer · F8 Attente · F9 Devis
  useEffect(() => {
    const anyModalOpen =
      paymentOpen ||
      suspendedOpen ||
      quickCustOpen ||
      confirmClearCart ||
      Boolean(deleteSuspendedTarget);
    if (anyModalOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'F4') {
        e.preventDefault();
        if (!isRegisterOpen) {
          showToast('Caisse fermée', 'Ouvrez la caisse avant d’encaisser.', 'error');
          return;
        }
        if (cart.length > 0) {
          setPaymentOpen(true);
        }
      } else if (e.key === 'F8') {
        e.preventDefault();
        if (cart.length > 0) {
          handleSuspend();
        }
      } else if (e.key === 'F9') {
        e.preventDefault();
        if (cart.length > 0) {
          handleSaveAsQuote();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    paymentOpen,
    suspendedOpen,
    quickCustOpen,
    confirmClearCart,
    deleteSuspendedTarget,
    isRegisterOpen,
    cart.length,
    handleSuspend,
    handleSaveAsQuote,
    showToast,
  ]);

  const handleCheckoutConfirm = async (payments: CheckoutPaymentLine[], notes?: string) => {
    if (!user) return;
    const res = await completeSale({
      tenantId: activeTenantId,
      cashierId: user.id,
      cashierName: user.full_name,
      customerId: selectedCustomer?.id,
      customerName: selectedCustomer?.full_name,
      storeId: activeStore?.id,
      storeName: activeStore?.name,
      items: cart,
      taxRate,
      discountAmount,
      promoDiscountAmount: promoDiscount,
      appliedPromotions: promoEval.appliedPromotions,
      loyaltyPointsRedeemed: loyaltyRedemption.pointsToRedeem,
      loyaltyDiscountAmount: loyaltyRedemption.discountAmount,
      payments,
      allowPartial: settings?.allow_partial_payments ?? true,
      notes: activeQuoteNumber
        ? `${notes ? `${notes} · ` : ''}Issu du devis ${activeQuoteNumber}`
        : notes,
      isOffline: !isOnline,
    });
    if (activeQuoteId) {
      await markQuoteConverted({
        tenantId: activeTenantId,
        quoteId: activeQuoteId,
        saleId: res.sale.id,
        saleNumber: res.sale.sale_number,
        userId: user.id,
        userName: user.full_name,
      });
    }
    setCart([]);
    setDiscountInput('0');
    setSelectedCustomerId('');
    setUseLoyaltyPoints(false);
    setActiveQuoteId(null);
    setActiveQuoteNumber(null);
    openSaleReceipt({
      tenantId: activeTenantId,
      sale: res.sale,
      items: res.items,
      payments: res.payments,
    });
    if (isOnline) triggerSync();
  };

  return (
    <div className="mx-auto w-full max-w-none space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Point de Vente (Caisse)</h1>
          <p className="text-sm text-slate-500">
            {activeStore ? `${activeStore.name} · ` : ''}
            {isRegisterOpen ? 'Caisse ouverte' : 'Caisse fermée (ventes bloquées)'} ·{' '}
            {isOnline ? 'Synchronisation temps réel' : 'Mode Hors Ligne IndexedDB actif'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setSuspendedOpen(true)}
            title="Voir et reprendre les paniers mis en attente"
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
          >
            <Clock className="w-4 h-4 text-[#F59E0B]" />
            <span>Paniers suspendus ({suspendedCarts.length})</span>
          </button>
        </div>
      </div>

      {!isRegisterOpen && (
        <div className="rounded-2xl bg-red-50 border border-red-200 px-4 py-3 flex items-center gap-3 text-red-800">
          <div className="w-9 h-9 rounded-xl bg-red-100 text-[#EF4444] flex items-center justify-center shrink-0">
            <Lock className="w-4 h-4" />
          </div>
          <div className="text-xs">
            <p className="font-extrabold">Module Trésorerie / Caisse fermé — Aucune vente possible</p>
            <p className="text-red-700 mt-0.5">
              La caisse a été verrouillée. Demandez à un administrateur de la réouvrir avec son code admin dans{' '}
              <span className="font-bold">Trésorerie / Caisse</span>.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        {/* Left Catalogue Area */}
        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs lg:col-span-9">
          {/* Search & Barcode Bar */}
          <div className="flex flex-col gap-3 border-b border-slate-100 bg-[#071F49] p-4 text-white sm:flex-row">
            <div className="relative flex-1">
              <ScanBarcode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={handleBarcodeKeyDown}
                placeholder="Scanner un code-barres (Entrée) ou rechercher un produit / SKU (F2)..."
                className="w-full rounded-xl bg-white text-[#071F49] pl-9 pr-4 py-2.5 text-sm focus:outline-none"
                autoFocus
              />
            </div>
            <label className="flex min-w-0 items-center gap-2">
              <span className="sr-only">Filtrer les produits par catégorie</span>
              <select
                value={selectedCat}
                onChange={(e) => setSelectedCat(e.target.value)}
                aria-label="Filtrer les produits par catégorie"
                className="w-full min-w-0 rounded-xl border border-white/15 bg-white px-3 py-2.5 text-xs font-semibold text-[#071F49] focus:outline-none focus:ring-2 focus:ring-[#38BDF8] sm:w-48"
              >
                <option value="all">Toutes les catégories</option>
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex shrink-0 items-center gap-2 text-xs text-blue-200">
              <Search className="w-4 h-4" />
              <span className="tabular-nums">{filteredProducts.length} produits</span>
            </div>
          </div>

          <div className="grid min-h-[540px] grid-cols-2 content-start gap-3 bg-[#F8FAFD] p-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            {filteredProducts.length === 0 ? (
              <div className="col-span-full py-16 text-center text-sm text-slate-400">
                Aucun produit trouvé pour cette recherche.
              </div>
            ) : (
              filteredProducts.map((prod) => {
                const out = prod.stock_qty <= 0;
                const disabledCard = out || !isRegisterOpen;
                const low = prod.stock_qty > 0 && prod.stock_qty <= prod.min_stock_threshold;
                const hasPromo = activeCatalogPromos.some((pr) => doesPromotionMatchProduct(pr, prod));
                return (
                  <button
                    key={prod.id}
                    onClick={() => addToCart(prod)}
                    disabled={disabledCard}
                    title={
                      !isRegisterOpen
                        ? 'Caisse fermée par un administrateur'
                        : out
                          ? `${prod.name} (rupture de stock)`
                          : `Ajouter ${prod.name} au panier`
                    }
                    style={{ clipPath: POS_PRODUCT_CARD_CLIP_PATH }}
                    className={`group relative flex min-h-[200px] w-full flex-col items-center p-[2px] text-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0875F9] focus-visible:ring-offset-2 ${
                      disabledCard
                        ? 'cursor-not-allowed bg-slate-300 opacity-60'
                        : 'bg-[#071F49] hover:-translate-y-0.5 hover:bg-[#0875F9] hover:drop-shadow-[0_8px_12px_rgba(7,31,73,0.2)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute inset-[2px] bg-gradient-to-br from-white via-[#F8FBFF] to-[#EAF3FF] transition-colors ${
                        disabledCard ? '' : 'group-hover:from-white group-hover:to-[#F0F6FF]'
                      }`}
                      style={{ clipPath: POS_PRODUCT_CARD_CLIP_PATH }}
                    />
                    <div className="relative z-10 flex w-full flex-1 flex-col items-center px-3 py-2.5">
                      <span className="flex w-full items-center justify-between gap-1">
                        {hasPromo ? (
                          <span className="rounded-md bg-[#E8F1FF] px-1.5 py-0.5 text-[10px] font-extrabold text-[#0875F9]">
                            Promo
                          </span>
                        ) : (
                          <span />
                        )}
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                            out
                              ? 'bg-red-50 text-red-600'
                              : low
                                ? 'bg-amber-50 text-amber-700'
                                : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {out ? 'Rupture' : `${prod.stock_qty} disp.`}
                        </span>
                      </span>
                      <ProductImage
                        src={prod.image_url}
                        visualKey={prod.visual_key}
                        alt={prod.name}
                        className="my-2 h-20 w-20 shadow-2xs"
                      />
                      <span className="line-clamp-2 text-xs font-bold text-[#071F49] transition-colors group-hover:text-[#0875F9]">
                        {prod.name}
                      </span>
                      <span className="mt-0.5 text-[10px] font-mono text-slate-500">{prod.barcode}</span>
                      <span className="mt-1.5 inline-flex rounded-md border border-[#D7E7FF] bg-white/80 px-2.5 py-1 text-sm font-extrabold tabular-nums text-[#0875F9]">
                        {formatCurrency(prod.sale_price, currency)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Cart Panel */}
        <div className="flex min-h-[600px] flex-col rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs lg:col-span-3">
          {/* Customer Selector */}
          <div className="pb-3 border-b border-slate-100 space-y-2">
            <div className="flex items-center gap-2">
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-[#071F49] focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              >
                <option value="">Client comptoir (anonyme)</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.full_name} {c.credit_authorized ? '★ Crédit' : ''} {c.phone ? `(${c.phone})` : ''}
                  </option>
                ))}
              </select>
              <button
                onClick={() => setQuickCustOpen(true)}
                className="p-2 rounded-xl bg-blue-50 text-[#0875F9] hover:bg-blue-100 transition-colors"
                title="Ajouter un nouveau client"
              >
                <UserPlus className="w-4 h-4" />
              </button>
            </div>
            {selectedCustomer && (
              <div className="space-y-1.5 px-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span
                    className={`px-2 py-0.5 rounded-md font-bold ${
                      selectedCustomer.credit_authorized
                        ? 'bg-emerald-50 text-[#10B981]'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {selectedCustomer.credit_authorized ? 'Crédit autorisé' : 'Comptant uniquement'}
                  </span>
                  <div className="flex items-center gap-2 tabular-nums">
                    {(selectedCustomer.store_credit_balance || 0) > 0 && (
                      <span className="font-bold text-[#0875F9]">
                        Avoir : {formatCurrency(selectedCustomer.store_credit_balance || 0, currency)}
                      </span>
                    )}
                    {selectedCustomer.balance_due > 0 && (
                      <span className="font-bold text-amber-700">
                        Dû : {formatCurrency(selectedCustomer.balance_due, currency)}
                      </span>
                    )}
                  </div>
                </div>
                {loyaltyEnabled && (
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-indigo-50/70 border border-indigo-200/80 px-2.5 py-1.5 text-[11px]">
                    <span className="inline-flex items-center gap-1 font-bold text-indigo-800">
                      <Award className="w-3.5 h-3.5 text-indigo-600" />
                      {LOYALTY_TIER_META[selectedCustomer.loyalty_tier || getLoyaltyTier(selectedCustomer.loyalty_lifetime_points || 0)].label} · {(selectedCustomer.loyalty_points || 0).toLocaleString('fr-FR')} pts
                    </span>
                    {(selectedCustomer.loyalty_points || 0) > 0 && cart.length > 0 && (
                      <label className="inline-flex items-center gap-1.5 font-bold text-[#0875F9] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={useLoyaltyPoints}
                          onChange={(e) => setUseLoyaltyPoints(e.target.checked)}
                          className="accent-[#0875F9]"
                        />
                        Utiliser points
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Cart Items */}
          <div className="flex-1 overflow-y-auto py-2 divide-y divide-slate-100 max-h-[340px]">
            {cart.length === 0 ? (
              <div className="py-16 text-center text-xs text-slate-400">
                Panier vide. Scannez un code-barres ou sélectionnez des articles.
              </div>
            ) : (
              cart.map((item) => {
                const linePromo = promoEval.lineResults[item.product.id];
                const hasLineDisc = linePromo && linePromo.lineDiscount > 0;
                return (
                  <div key={item.product.id} className="py-2.5 flex items-center gap-2.5">
                    <ProductImage
                      src={item.product.image_url}
                      visualKey={item.product.visual_key}
                      alt={item.product.name}
                      className="w-10 h-10"
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold text-[#071F49] truncate">{item.product.name}</p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {formatCurrency(item.product.sale_price, currency)} / {item.product.unit}
                      </p>
                      {hasLineDisc && (
                        <p className="text-[10px] font-bold text-[#10B981] truncate">
                          {linePromo.appliedPromoNames.join(', ')} (-{formatCurrency(linePromo.lineDiscount, currency)})
                          {linePromo.freeUnits > 0 ? ` · ${linePromo.freeUnits} offert(s)` : ''}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => updateQty(item.product.id, -1)}
                        title={`Diminuer la quantité de ${item.product.name}`}
                        className="w-6 h-6 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <input
                        type="number"
                        min={1}
                        max={item.product.stock_qty}
                        step={1}
                        value={item.quantity}
                        onChange={(e) => setManualQuantity(item.product.id, e.currentTarget.value)}
                        onFocus={(e) => e.currentTarget.select()}
                        aria-label={`Quantité de ${item.product.name}`}
                        className="w-12 rounded-md border border-slate-200 bg-white px-1 py-1 text-center text-xs font-bold tabular-nums text-[#071F49] outline-none focus:border-[#0875F9]"
                      />
                      <button
                        onClick={() => updateQty(item.product.id, 1)}
                        title={`Augmenter la quantité de ${item.product.name}`}
                        className="w-6 h-6 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                    <div className="text-right min-w-[64px]">
                      {hasLineDisc ? (
                        <>
                          <p className="text-[10px] line-through text-slate-400 tabular-nums">
                            {formatCurrency(linePromo.originalLineTotal, currency)}
                          </p>
                          <p className="text-xs font-extrabold text-[#10B981] tabular-nums">
                            {formatCurrency(linePromo.finalLineTotal, currency)}
                          </p>
                        </>
                      ) : (
                        <p className="text-xs font-extrabold text-[#071F49] tabular-nums">
                          {formatCurrency(item.product.sale_price * item.quantity, currency)}
                        </p>
                      )}
                      <button
                        onClick={() => setCart((prev) => prev.filter((c) => c.product.id !== item.product.id))}
                        title={`Retirer ${item.product.name} du panier`}
                        className="text-[10px] text-red-500 hover:underline"
                      >
                        Retirer
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Totals & Actions */}
          <div className="pt-3 border-t border-slate-200 space-y-2.5 mt-auto">
            {promoEval.appliedPromotions.length > 0 && (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-[11px] space-y-0.5">
                <p className="font-extrabold text-[#10B981]">
                  Promotions actives ({promoEval.appliedPromotions.length})
                </p>
                {promoEval.appliedPromotions.map((ap) => (
                  <div key={ap.promotion_id} className="flex justify-between text-emerald-800">
                    <span className="truncate pr-2">• {ap.name}</span>
                    <span className="font-bold tabular-nums shrink-0">
                      -{formatCurrency(ap.discount_amount, currency)}
                    </span>
                  </div>
                ))}
                {promoEval.blockedByStackingCount > 0 && (
                  <p className="text-[10px] text-amber-700 pt-0.5">
                    {promoEval.blockedByStackingCount} autre(s) offre(s) non cumulable(s) ignorée(s).
                  </p>
                )}
              </div>
            )}

            {hasPermission('pos.discount') && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 text-slate-600 font-medium">
                  <Tag className="w-3.5 h-3.5 text-[#0875F9]" />
                  Remise ({settings?.currency_symbol || getCurrencySymbol(currency)})
                </span>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  className="w-24 rounded-lg border border-slate-200 px-2.5 py-1 text-right text-xs font-bold tabular-nums"
                />
              </div>
            )}

            <div className="space-y-1 text-xs">
              <div className="flex justify-between text-slate-500">
                <span>Sous-total</span>
                <span className="font-semibold text-[#071F49] tabular-nums">
                  {formatCurrency(subtotal, currency)}
                </span>
              </div>
              {promoDiscount > 0 && (
                <div className="flex justify-between text-[#10B981]">
                  <span>Économies promotions</span>
                  <span className="font-bold tabular-nums">-{formatCurrency(promoDiscount, currency)}</span>
                </div>
              )}
              {discountAmount > 0 && (
                <div className="flex justify-between text-emerald-600">
                  <span>Remise appliquée</span>
                  <span className="font-semibold tabular-nums">-{formatCurrency(discountAmount, currency)}</span>
                </div>
              )}
              {loyaltyRedemption.discountAmount > 0 && (
                <div className="flex justify-between text-indigo-600 font-semibold">
                  <span>Remise fidélité ({loyaltyRedemption.pointsToRedeem} pts)</span>
                  <span className="tabular-nums">-{formatCurrency(loyaltyRedemption.discountAmount, currency)}</span>
                </div>
              )}
              <div className="flex justify-between text-slate-500">
                <span>TVA ({taxRate}%)</span>
                <span className="font-semibold text-[#071F49] tabular-nums">
                  {formatCurrency(taxAmount, currency)}
                </span>
              </div>
              {selectedCustomer && estimatedPointsEarned > 0 && (
                <div className="flex justify-between text-[11px] font-bold text-indigo-600">
                  <span>Points fidélité à gagner</span>
                  <span className="tabular-nums">+{estimatedPointsEarned} pts</span>
                </div>
              )}
            </div>

            <div className="rounded-xl bg-[#0875F9] text-white px-4 py-3 flex items-center justify-between">
              <span className="text-sm font-bold">Total à payer</span>
              <span className="text-xl font-extrabold tabular-nums">{formatCurrency(total, currency)}</span>
            </div>

            {activeQuoteNumber && (
              <div className="rounded-xl bg-blue-50 border border-blue-200 px-3 py-2 flex items-center justify-between text-xs text-[#0875F9] font-bold">
                <span>Conversion du devis {activeQuoteNumber}</span>
                <button
                  type="button"
                  onClick={() => {
                    setActiveQuoteId(null);
                    setActiveQuoteNumber(null);
                  }}
                  className="text-[11px] underline"
                >
                  Détacher
                </button>
              </div>
            )}

            <div className="space-y-2">
              <button
                onClick={() => {
                  if (!isRegisterOpen) {
                    showToast(
                      'Caisse fermée',
                      'Ouvrez la caisse avec le code administrateur avant d’encaisser.',
                      'error'
                    );
                    return;
                  }
                  setPaymentOpen(true);
                }}
                disabled={cart.length === 0 || !isRegisterOpen}
                title={
                  !isRegisterOpen
                    ? 'Encaissement impossible : la caisse est fermée par un administrateur'
                    : "Passer à l'encaissement et générer le ticket (F4)"
                }
                className="flex w-full items-center justify-between gap-3 rounded-xl bg-[#10B981] px-4 py-3 text-left text-white shadow-sm transition-colors hover:bg-[#059669] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="flex items-center gap-3">
                  <Banknote className="h-5 w-5 shrink-0" />
                  <span>
                    <span className="block text-sm font-extrabold">Encaisser la vente</span>
                    <span className="block text-[11px] font-medium text-emerald-50">
                      Valider le paiement et générer le ticket
                    </span>
                  </span>
                </span>
                <span className="shrink-0 rounded-lg bg-white/15 px-2 py-1 text-[11px] font-bold">
                  F4
                </span>
              </button>

              <div className="grid grid-cols-3 gap-2">
                <button
                  onClick={handleSuspend}
                  disabled={cart.length === 0}
                  title="Mettre ce panier en attente pour le reprendre plus tard"
                  className="flex items-center justify-center gap-1.5 rounded-xl bg-amber-500 py-2.5 text-xs font-bold text-white transition-colors hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <PauseCircle className="h-4 w-4" />
                  Attente
                </button>
                <button
                  onClick={handleSaveAsQuote}
                  disabled={cart.length === 0}
                  title="Enregistrer le panier actuel en Devis / Facture Proforma"
                  className="flex items-center justify-center gap-1.5 rounded-xl bg-[#7042DB] py-2.5 text-xs font-bold text-white transition-colors hover:bg-[#5B2EC4] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <FileText className="h-4 w-4" />
                  Devis
                </button>
                <button
                  onClick={() => setConfirmClearCart(true)}
                  disabled={cart.length === 0}
                  title="Annuler la vente et vider le panier"
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 py-2.5 text-xs font-bold text-red-700 transition-colors hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" />
                  Annuler
                </button>
              </div>
            </div>

            <div className="flex items-center justify-center gap-3 pt-1 text-[10.5px] font-semibold text-slate-400">
              <span className="inline-flex items-center gap-1">
                <Keyboard className="w-3 h-3" /> Raccourcis :
              </span>
              <span>F2 Recherche</span>
              <span>·</span>
              <span>F4 Payer</span>
              <span>·</span>
              <span>F8 Attente</span>
              <span>·</span>
              <span>F9 Devis</span>
            </div>
          </div>
        </div>
      </div>

      {/* Modals */}
      <PaymentModal
        isOpen={paymentOpen}
        onClose={() => setPaymentOpen(false)}
        total={total}
        currency={currency}
        exchangeRates={settings?.exchange_rates}
        allowPartial={settings?.allow_partial_payments ?? true}
        customerId={selectedCustomer?.id}
        customerName={selectedCustomer?.full_name}
        creditAuthorized={Boolean(selectedCustomer?.credit_authorized)}
        storeCreditAvailable={selectedCustomer?.store_credit_balance || 0}
        onConfirm={handleCheckoutConfirm}
      />

      <Modal
        isOpen={suspendedOpen}
        onClose={() => setSuspendedOpen(false)}
        title="Paniers en attente"
        subtitle="Reprenez un ticket mis en attente sans ressaisir les articles"
      >
        {suspendedCarts.length === 0 ? (
          <p className="text-sm text-slate-500 text-center py-8">Aucun panier suspendu actuellement.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {suspendedCarts.map((sc) => (
              <div key={sc.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-[#071F49]">{sc.label}</p>
                  <p className="text-xs text-slate-500">
                    {sc.items.length} article(s) · {formatRelativeTime(sc.created_at)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setDeleteSuspendedTarget(sc)}
                    title="Supprimer ce panier suspendu"
                    className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-red-600 hover:bg-red-50"
                  >
                    Supprimer
                  </button>
                  <button
                    onClick={() => handleRestoreSuspended(sc)}
                    title="Recharger ce panier dans la caisse"
                    className="px-3 py-1.5 rounded-lg bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
                  >
                    Reprendre
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        isOpen={quickCustOpen}
        onClose={() => {
          setQuickCustError(null);
          setQuickCustOpen(false);
        }}
        title="Nouveau client rapide"
        size="sm"
      >
        <form noValidate onSubmit={handleQuickCustomer} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Nom complet <RequiredMark />
            </label>
            <input
              type="text"
              required
              value={newCustName}
              onChange={(e) => setNewCustName(e.target.value)}
              placeholder="Ex : Camille Bernard"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
            <PhoneInput
              value={newCustPhone}
              onChange={setNewCustPhone}
            />
          </div>
          <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 cursor-pointer">
            <input
              type="checkbox"
              checked={newCustCredit}
              onChange={(e) => setNewCustCredit(e.target.checked)}
              className="w-4 h-4 accent-[#0875F9]"
            />
            <span className="text-xs font-semibold text-[#071F49]">
              Autoriser les achats à crédit pour ce client
            </span>
          </label>
          {quickCustError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {quickCustError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setQuickCustError(null);
                setQuickCustOpen(false);
              }}
              title="Annuler la création du client"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              title="Enregistrer le client et le sélectionner pour cette vente"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              Enregistrer
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        isOpen={confirmClearCart}
        onClose={() => setConfirmClearCart(false)}
        onConfirm={() => {
          setCart([]);
          setDiscountInput('0');
          setConfirmClearCart(false);
        }}
        severity="warning"
        title="Vider le panier"
        message="Voulez-vous vraiment annuler la vente en cours et vider le panier ?"
        detail={`${cart.length} ligne(s) · Total : ${formatCurrency(total, currency)}`}
        confirmLabel="Vider le panier"
      />

      <ConfirmModal
        isOpen={Boolean(deleteSuspendedTarget)}
        onClose={() => setDeleteSuspendedTarget(null)}
        onConfirm={async () => {
          if (!deleteSuspendedTarget) return;
          await db.suspendedCarts.delete(deleteSuspendedTarget.id);
          setDeleteSuspendedTarget(null);
          showToast('Panier supprimé', 'Le ticket en attente a été supprimé.', 'info');
        }}
        severity="danger"
        title="Supprimer le panier en attente"
        message={`Confirmez-vous la suppression de « ${deleteSuspendedTarget?.label || ''} » ?`}
        confirmLabel="Supprimer"
      />
    </div>
  );
};
