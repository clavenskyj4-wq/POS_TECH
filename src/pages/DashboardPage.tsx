import React, { useEffect, useMemo, useState } from 'react';
import {
  TrendingUp,
  Receipt,
  Package,
  Users,
  Calendar,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Wifi,
  WifiOff,
  RefreshCw,
  HardDrive,
  ShoppingCart,
  Maximize2,
  Trash2,
  PauseCircle,
  CreditCard,
  Plus,
  Minus,
  ScanBarcode,
  CupSoda,
  Utensils,
  Sparkles,
  Monitor,
  LayoutGrid,
  Lock,
  Search,
  Truck,
  ShoppingBag,
  Smartphone,
  Wallet,
  RotateCcw,
  Settings,
  PieChart as PieChartIcon,
  UserCog,
  BadgePercent,
  FileSearch,
  IdCard,
  X,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts } from '../contexts/DraftContext';
import { useTheme } from '../contexts/ThemeContext';
import { ProductImage } from '../components/common/ProductImage';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { QuickAddFkButton, QuickCustomerModal } from '../components/common/QuickEntityModals';
import { TrialCountdownCard } from '../components/common/TrialCountdownCard';
import { PaymentModal } from '../components/pos/PaymentModal';
import { completeSale, type CheckoutPaymentLine } from '../services/posService';
import { DEFAULT_CURRENCY, getCurrencySymbol } from '../utils/currencies';
import {
  formatCompactCurrency,
  formatCurrency,
  formatNumber,
  formatRelativeTime,
  generateUuid,
} from '../utils/formatters';
import type {
  AppModuleId,
  CartItem,
  PermissionCode,
  Product,
  SinglePaymentMethod,
} from '../types/database';

interface DashboardPageProps {
  onNavigate: (mod: AppModuleId) => void;
}

type PeriodFilter = 'day' | 'week' | 'month' | 'year';

const PERIOD_LABELS: Record<PeriodFilter, string> = {
  day: "Aujourd'hui",
  week: 'Cette semaine',
  month: 'Ce mois',
  year: 'Cette année',
};

const CAT_ICONS: Record<string, React.FC<{ className?: string }>> = {
  CupSoda,
  Utensils,
  Sparkles,
  Monitor,
  LayoutGrid,
};

export const DashboardPage: React.FC<DashboardPageProps> = ({ onNavigate }) => {
  const {
    activeTenant,
    activeTenantId,
    settings,
    isOnline,
    lastSyncAt,
    pendingSyncCount,
    triggerSync,
    syncMode,
  } = useTenant();
  const { user, activeRole, hasPermission } = useAuth();
  const { showToast } = useToast();
  const { openSaleReceipt } = useDrafts();
  const { isDark } = useTheme();

  const [period, setPeriod] = useState<PeriodFilter>('week');
  const [storageMb, setStorageMb] = useState<string>('12.5 MB');
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');

  // Embedded POS state
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [posSearch, setPosSearch] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [confirmClearCart, setConfirmClearCart] = useState(false);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setGlobalSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then((est) => {
        if (est.usage) {
          const mb = Math.max(0.4, est.usage / (1024 * 1024));
          setStorageMb(`${mb.toFixed(1)} MB`);
        }
      });
    }
  }, []);

  // Live IndexedDB queries strictly scoped by activeTenantId
  const sales = useLiveQuery(
    () => db.sales.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const saleItems = useLiveQuery(
    () => db.saleItems.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const payments = useLiveQuery(
    () => db.payments.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const products = useLiveQuery(
    () => db.products.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const categories = useLiveQuery(
    () => db.categories.where('tenant_id').equals(activeTenantId).sortBy('sort_order'),
    [activeTenantId]
  ) || [];
  const customers = useLiveQuery(
    () => db.customers.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const auditLogs = useLiveQuery(
    () => db.auditLogs.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
    [activeTenantId]
  ) || [];
  const cashRegisters = useLiveQuery(
    () => db.cashRegisters.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  );
  const extraSearchData = useLiveQuery(async () => {
    if (!globalSearchOpen) return null;
    const [suppliers, purchases, mobileMoney, quotes, returns, expenses, promotions] = await Promise.all([
      db.suppliers.where('tenant_id').equals(activeTenantId).toArray(),
      db.purchases.where('tenant_id').equals(activeTenantId).toArray(),
      db.mobileMoneyTransactions.where('tenant_id').equals(activeTenantId).toArray(),
      db.quotes.where('tenant_id').equals(activeTenantId).toArray(),
      db.saleReturns.where('tenant_id').equals(activeTenantId).toArray(),
      db.expenses.where('tenant_id').equals(activeTenantId).toArray(),
      db.promotions.where('tenant_id').equals(activeTenantId).toArray(),
    ]);
    return { suppliers, purchases, mobileMoney, quotes, returns, expenses, promotions };
  }, [activeTenantId, globalSearchOpen]);

  const isRegisterOpen =
    cashRegisters === undefined ? true : cashRegisters.some((r) => r.status === 'open');
  const selectedCustomer = customers.find((c) => c.id === selectedCustomerId);

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const currencySymbol = settings?.currency_symbol || getCurrencySymbol(currency);
  const taxRate = settings?.tax_rate ?? 10;

  // Set default category to first category (Boissons) on initial load to match reference image
  useEffect(() => {
    if (categories.length > 0 && selectedCategoryId === 'all') {
      setSelectedCategoryId(categories[0].id);
    }
  }, [categories, selectedCategoryId]);

  const validSales = useMemo(
    () => sales.filter((s) => s.status !== 'cancelled' && s.status !== 'refunded'),
    [sales]
  );

  const filteredSales = useMemo(() => {
    const now = new Date();
    const cutoff = new Date(now);
    if (period === 'day') {
      cutoff.setHours(0, 0, 0, 0);
    } else if (period === 'week') {
      cutoff.setDate(now.getDate() - 7);
    } else if (period === 'month') {
      cutoff.setDate(now.getDate() - 30);
    } else {
      cutoff.setFullYear(now.getFullYear() - 1);
    }
    return validSales.filter((s) => new Date(s.created_at) >= cutoff);
  }, [validSales, period]);

  const filteredSaleIds = useMemo(() => new Set(filteredSales.map((s) => s.id)), [filteredSales]);

  const kpis = useMemo(() => {
    const totalRevenue = filteredSales.reduce((acc, s) => acc + s.total, 0);
    const txCount = filteredSales.length;
    const unitsSold = saleItems
      .filter((si) => filteredSaleIds.has(si.sale_id))
      .reduce((acc, si) => acc + si.quantity, 0);
    const activeClients = customers.length;
    return { totalRevenue, txCount, unitsSold, activeClients };
  }, [filteredSales, filteredSaleIds, saleItems, customers.length]);

  // Sales Chart Series
  const chartData = useMemo(() => {
    if (period === 'day') {
      const hours = ['08h', '10h', '12h', '14h', '16h', '18h', '20h'];
      return hours.map((label, idx) => {
        const minH = 8 + idx * 2;
        const maxH = minH + 2;
        const val = filteredSales
          .filter((s) => {
            const h = new Date(s.created_at).getHours();
            return h >= minH && h < maxH;
          })
          .reduce((a, s) => a + s.total, 0);
        return { name: label, total: Math.round(val * 100) / 100 };
      });
    }
    if (period === 'week') {
      const days = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
      const map: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 0: 0 };
      filteredSales.forEach((s) => {
        const d = new Date(s.created_at).getDay();
        map[d] = (map[d] || 0) + s.total;
      });
      const order = [1, 2, 3, 4, 5, 6, 0];
      return order.map((dayNum, i) => ({
        name: days[i],
        total: Math.round((map[dayNum] || 0) * 100) / 100,
      }));
    }
    if (period === 'month') {
      return ['Sem 1', 'Sem 2', 'Sem 3', 'Sem 4'].map((label, idx) => {
        const now = Date.now();
        const start = now - (4 - idx) * 7 * 86400_000;
        const end = now - (3 - idx) * 7 * 86400_000;
        const val = filteredSales
          .filter((s) => {
            const t = new Date(s.created_at).getTime();
            return t >= start && t < end;
          })
          .reduce((a, s) => a + s.total, 0);
        return { name: label, total: Math.round(val * 100) / 100 };
      });
    }
    const months = ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Juin', 'Juil', 'Août', 'Sep', 'Oct', 'Nov', 'Déc'];
    return months.map((m, idx) => {
      const val = filteredSales
        .filter((s) => new Date(s.created_at).getMonth() === idx)
        .reduce((a, s) => a + s.total, 0);
      return { name: m, total: Math.round(val * 100) / 100 };
    });
  }, [filteredSales, period]);

  // Top 4 Best Selling Products
  const topProducts = useMemo(() => {
    const qtyMap = new Map<string, number>();
    saleItems.forEach((si) => {
      qtyMap.set(si.product_id, (qtyMap.get(si.product_id) || 0) + si.quantity);
    });
    const list = products
      .map((p) => ({ product: p, qty: qtyMap.get(p.id) || 0 }))
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 4);
    const maxQty = Math.max(1, list[0]?.qty || 1);
    return list.map((item) => ({ ...item, pct: Math.round((item.qty / maxQty) * 100) }));
  }, [products, saleItems]);

  // Low stock alerts
  const lowStockProducts = useMemo(() => {
    return products
      .filter((p) => p.stock_qty <= p.min_stock_threshold)
      .sort((a, b) => a.stock_qty - b.stock_qty)
      .slice(0, 4);
  }, [products]);

  // Payment breakdown donut
  const paymentBreakdown = useMemo(() => {
    const sums: Record<SinglePaymentMethod, number> = {
      cash: 0,
      card: 0,
      mobile_money: 0,
      credit: 0,
      store_credit: 0,
    };
    payments
      .filter((p) => filteredSaleIds.has(p.sale_id))
      .forEach((p) => {
        sums[p.method] = (sums[p.method] || 0) + p.amount;
      });
    const sumAll = sums.cash + sums.card + sums.mobile_money + sums.credit + sums.store_credit;
    const total = Math.max(0.01, sumAll);
    const data = [
      { name: 'Espèces', value: sums.cash, pct: ((sums.cash / total) * 100).toFixed(1), color: '#0875F9' },
      { name: 'Carte Bancaire', value: sums.card, pct: ((sums.card / total) * 100).toFixed(1), color: '#10B981' },
      { name: 'Mobile Money', value: sums.mobile_money, pct: ((sums.mobile_money / total) * 100).toFixed(1), color: '#F59E0B' },
      { name: 'Crédit', value: sums.credit, pct: ((sums.credit / total) * 100).toFixed(1), color: '#7042DB' },
    ];
    if (sums.store_credit > 0) {
      data.push({
        name: 'Avoir client',
        value: sums.store_credit,
        pct: ((sums.store_credit / total) * 100).toFixed(1),
        color: '#06B6D4',
      });
    }
    return {
      total: sumAll,
      data,
    };
  }, [payments, filteredSaleIds]);

  // Embedded POS filtered products
  const posProducts = useMemo(() => {
    const q = posSearch.trim().toLowerCase();
    return products
      .filter((p) => p.is_active)
      .filter((p) => (q ? true : selectedCategoryId === 'all' || p.category_id === selectedCategoryId))
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.barcode.includes(q) || p.sku.toLowerCase().includes(q))
      .slice(0, 6);
  }, [products, selectedCategoryId, posSearch]);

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
      showToast('Rupture de stock', `${prod.name} n'est plus disponible en stock.`, 'warning');
      return;
    }
    setCart((prev) => {
      const idx = prev.findIndex((i) => i.product.id === prod.id);
      if (idx >= 0) {
        const nextQty = prev[idx].quantity + 1;
        if (nextQty > prod.stock_qty) {
          showToast('Stock maximal atteint', `Seulement ${prod.stock_qty} en stock.`, 'warning');
          return prev;
        }
        return prev.map((i, k) => (k === idx ? { ...i, quantity: nextQty } : i));
      }
      return [...prev, { product: prod, quantity: 1 }];
    });
  };

  const updateCartQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((i) => {
          if (i.product.id !== productId) return i;
          const next = i.quantity + delta;
          if (next <= 0) return null;
          if (next > i.product.stock_qty) return i;
          return { ...i, quantity: next };
        })
        .filter(Boolean) as CartItem[]
    );
  };

  const cartSubtotal = cart.reduce((a, i) => a + i.product.sale_price * i.quantity, 0);
  const cartTax = Math.round(cartSubtotal * (taxRate / 100) * 100) / 100;
  const cartTotal = Math.round((cartSubtotal + cartTax) * 100) / 100;

  const handleBarcodeEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && posSearch.trim()) {
      const exact = products.find(
        (p) => p.barcode === posSearch.trim() || p.sku.toLowerCase() === posSearch.trim().toLowerCase()
      );
      if (exact) {
        addToCart(exact);
        setPosSearch('');
      } else if (posProducts.length === 1) {
        addToCart(posProducts[0]);
        setPosSearch('');
      }
    }
  };

  const handleSuspendCart = async () => {
    if (cart.length === 0) return;
    await db.suspendedCarts.add({
      id: generateUuid(),
      tenant_id: activeTenantId,
      label: `Panier ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`,
      items: cart.map((c) => ({
        product_id: c.product.id,
        product_name: c.product.name,
        unit_price: c.product.sale_price,
        quantity: c.quantity,
      })),
      created_at: new Date().toISOString(),
    });
    setCart([]);
    showToast('Panier suspendu', 'Retrouvez ce ticket dans le module Point de Vente.', 'info');
  };

  const handleCheckoutConfirm = async (paymentLines: CheckoutPaymentLine[], notes?: string) => {
    if (!user) return;
    const result = await completeSale({
      tenantId: activeTenantId,
      cashierId: user.id,
      cashierName: user.full_name,
      customerId: selectedCustomer?.id,
      customerName: selectedCustomer?.full_name,
      items: cart,
      taxRate,
      discountAmount: 0,
      payments: paymentLines,
      allowPartial: settings?.allow_partial_payments ?? true,
      notes,
      isOffline: !isOnline,
    });
    setCart([]);
    setSelectedCustomerId('');
    openSaleReceipt({
      tenantId: activeTenantId,
      sale: result.sale,
      items: result.items,
      payments: result.payments,
    });
    if (isOnline) {
      triggerSync();
    }
  };

  const MiniBars = ({ barClass = 'bg-white' }: { barClass?: string }) => (
    <div className="flex items-end gap-1 h-9">
      {[32, 48, 40, 62, 54, 78, 95].map((h, i) => (
        <span
          key={i}
          style={{ height: `${h}%` }}
          className={`w-1.5 rounded-t ${barClass}`}
        />
      ))}
    </div>
  );

  const SYSTEM_MODULES: {
    id: AppModuleId;
    label: string;
    keywords: string;
    icon: React.FC<{ className?: string }>;
    requiredPerm?: PermissionCode;
    requiredAnyPerm?: PermissionCode[];
  }[] = [
    { id: 'pos', label: 'Point de Vente (Caisse)', keywords: 'caisse vendre ticket panier pos', icon: ShoppingCart, requiredPerm: 'pos.sell' },
    { id: 'sales', label: 'Ventes & Factures', keywords: 'ventes factures recus paiements', icon: Receipt, requiredPerm: 'sales.view' },
    { id: 'returns', label: 'Retours & Échanges', keywords: 'retours remboursement echange', icon: RotateCcw, requiredPerm: 'sales.refund' },
    { id: 'products', label: 'Produits & Catalogue', keywords: 'produits articles sku code barre prix', icon: Package, requiredPerm: 'products.view' },
    { id: 'categories', label: 'Catégories', keywords: 'categories rayons familles', icon: LayoutGrid, requiredPerm: 'products.view' },
    { id: 'stock', label: 'Stock & Inventaire', keywords: 'stock inventaire lots fefo transfert', icon: HardDrive, requiredPerm: 'products.view' },
    { id: 'promotions', label: 'Promotions & Tarifs', keywords: 'promotions remises rabais tarifs', icon: BadgePercent, requiredPerm: 'promotions.manage' },
    { id: 'customers', label: 'Clients & Fidélité', keywords: 'clients credit dette fidelite points', icon: Users, requiredPerm: 'customers.write' },
    { id: 'suppliers', label: 'Fournisseurs', keywords: 'fournisseurs contacts dettes', icon: Truck, requiredPerm: 'suppliers.write' },
    { id: 'purchases', label: 'Achats & Approvisionnements', keywords: 'achats commandes reception', icon: ShoppingBag, requiredPerm: 'purchases.write' },
    { id: 'treasury', label: 'Trésorerie & Dépenses', keywords: 'tresorerie caisse depenses sessions', icon: Wallet, requiredAnyPerm: ['treasury.write', 'pos.sell'] },
    { id: 'mobile_money', label: 'MonCash / NatCash', keywords: 'moncash natcash mobile money depot retrait transfert', icon: Smartphone, requiredAnyPerm: ['treasury.write', 'pos.sell'] },
    { id: 'reports', label: 'Rapports & Exportations', keywords: 'rapports pdf excel tva marges', icon: PieChartIcon, requiredPerm: 'reports.export' },
    { id: 'hr', label: 'Ressources Humaines (RH)', keywords: 'rh employes personnel salaires paie conges presences', icon: IdCard, requiredPerm: 'hr.manage' },
    { id: 'users', label: 'Utilisateurs & Rôles', keywords: 'utilisateurs equipe pin roles caissier', icon: UserCog, requiredPerm: 'users.manage' },
    { id: 'audit', label: "Journal d'Audit", keywords: 'audit logs historique securite', icon: FileSearch, requiredPerm: 'audit.view' },
    { id: 'settings', label: 'Paramètres Entreprise', keywords: 'parametres devise tva recu logo supabase', icon: Settings, requiredPerm: 'settings.manage' },
  ];

  const accessibleModules = SYSTEM_MODULES.filter((m) => {
    if (m.requiredPerm) return hasPermission(m.requiredPerm);
    if (m.requiredAnyPerm && m.requiredAnyPerm.length > 0) {
      return m.requiredAnyPerm.some((p) => hasPermission(p));
    }
    return true;
  });

  const navigateFromSearch = (mod: AppModuleId, requiredPerm?: PermissionCode) => {
    if (requiredPerm && !hasPermission(requiredPerm)) {
      showToast(
        'Accès restreint',
        `Votre rôle (${activeRole?.name || 'Utilisateur'}) ne permet pas d'accéder à ce module.`,
        'warning'
      );
      return;
    }
    setGlobalSearchOpen(false);
    setGlobalSearchQuery('');
    onNavigate(mod);
  };

  const globalSearchResults = useMemo(() => {
    const q = globalSearchQuery.trim().toLowerCase();
    if (!q) return null;

    const matchText = (...fields: (string | number | undefined | null)[]) =>
      fields.some((f) => f !== undefined && f !== null && String(f).toLowerCase().includes(q));

    const modules = accessibleModules.filter((m) => matchText(m.label, m.keywords)).slice(0, 6);
    const matchedProducts = products
      .filter((p) => matchText(p.name, p.sku, p.barcode, p.description))
      .slice(0, 6);
    const matchedCategories = categories.filter((c) => matchText(c.name)).slice(0, 4);
    const matchedSales = sales
      .filter((s) => matchText(s.sale_number, s.customer_name, s.cashier_name, s.notes, s.status))
      .slice(0, 6);
    const matchedCustomers = customers
      .filter((c) => matchText(c.full_name, c.phone, c.email, c.address))
      .slice(0, 6);
    const matchedSuppliers = (extraSearchData?.suppliers || [])
      .filter((s) => matchText(s.name, s.contact_name, s.phone, s.email, s.address))
      .slice(0, 5);
    const matchedPurchases = (extraSearchData?.purchases || [])
      .filter((p) => matchText(p.purchase_number, p.supplier_name, p.status, p.notes))
      .slice(0, 5);
    const matchedMobileMoney = (extraSearchData?.mobileMoney || [])
      .filter((m) => matchText(m.reference, m.provider, m.tx_type, m.phone_number, m.cashier_name, m.notes))
      .slice(0, 5);
    const matchedQuotes = (extraSearchData?.quotes || [])
      .filter((qt) => matchText(qt.quote_number, qt.customer_name, qt.notes, qt.status))
      .slice(0, 4);
    const matchedReturns = (extraSearchData?.returns || [])
      .filter((r) => matchText(r.return_number, r.sale_number, r.reason, r.customer_name))
      .slice(0, 4);
    const matchedExpenses = (extraSearchData?.expenses || [])
      .filter((ex) => matchText(ex.description, ex.category, ex.user_name))
      .slice(0, 4);
    const matchedPromotions = (extraSearchData?.promotions || [])
      .filter((pr) => matchText(pr.name, pr.promo_type, pr.description))
      .slice(0, 4);

    const total =
      modules.length +
      matchedProducts.length +
      matchedCategories.length +
      matchedSales.length +
      matchedCustomers.length +
      matchedSuppliers.length +
      matchedPurchases.length +
      matchedMobileMoney.length +
      matchedQuotes.length +
      matchedReturns.length +
      matchedExpenses.length +
      matchedPromotions.length;

    return {
      total,
      modules,
      products: matchedProducts,
      categories: matchedCategories,
      sales: matchedSales,
      customers: matchedCustomers,
      suppliers: matchedSuppliers,
      purchases: matchedPurchases,
      mobileMoney: matchedMobileMoney,
      quotes: matchedQuotes,
      returns: matchedReturns,
      expenses: matchedExpenses,
      promotions: matchedPromotions,
    };
  }, [globalSearchQuery, products, categories, sales, customers, extraSearchData]);

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Tableau de Bord</h1>
          <p className="text-sm text-slate-500">Vue d'ensemble de votre activité commerciale</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setGlobalSearchOpen(true)}
            title="Rechercher n'importe quel élément dans le système (Ctrl+K)"
            className="flex items-center gap-2 bg-white hover:bg-blue-50/60 border border-slate-200 hover:border-[#0875F9]/50 rounded-xl px-3.5 py-2 text-xs font-bold text-[#071F49] shadow-xs transition-colors"
          >
            <Search className="w-4 h-4 text-[#0875F9] shrink-0" />
            <span>Rechercher dans le système...</span>
            <kbd className="hidden md:inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono text-slate-500">
              Ctrl K
            </kbd>
          </button>

          <div className="relative flex items-center bg-white border border-slate-200 rounded-xl px-3 py-2 shadow-xs">
            <Calendar className="w-4 h-4 text-slate-500 mr-2 shrink-0" />
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value as PeriodFilter)}
              className="text-xs font-bold text-[#071F49] bg-transparent focus:outline-none cursor-pointer pr-2"
              aria-label="Sélectionner la période"
            >
              {(Object.keys(PERIOD_LABELS) as PeriodFilter[]).map((key) => (
                <option key={key} value={key}>
                  {PERIOD_LABELS[key]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Live server-synced Free Trial Countdown */}
      <TrialCountdownCard variant="dashboard" />

      {/* 4 Solid Opaque KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-2xl kpi-card-blue text-white p-5 shadow-md border border-[#044FC1] flex items-end justify-between">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-[#044FC1] border border-[#38BDF8] flex items-center justify-center shrink-0">
              <TrendingUp className="w-5 h-5 text-white" />
            </div>
            <div>
              <p className="text-xs font-semibold text-white">Ventes Totales</p>
              <p className="text-2xl font-extrabold tabular-nums text-white mt-0.5">
                {formatCurrency(kpis.totalRevenue, currency)}
              </p>
              <p className="text-xs font-bold text-[#A7F3D0] mt-1">↑ +12.5%</p>
            </div>
          </div>
          <MiniBars barClass="bg-[#BAE6FD]" />
        </div>

        <div className="rounded-2xl kpi-card-emerald text-white p-5 shadow-md border border-[#047857] flex items-end justify-between">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-[#047857] border border-[#6EE7B7] flex items-center justify-center shrink-0">
              <Receipt className="w-5 h-5 text-white" />
            </div>
            <div>
              <p className="text-xs font-semibold text-white">Transactions</p>
              <p className="text-2xl font-extrabold tabular-nums text-white mt-0.5">{formatNumber(kpis.txCount)}</p>
              <p className="text-xs font-bold text-[#D1FAE5] mt-1">↑ +8.7%</p>
            </div>
          </div>
          <MiniBars barClass="bg-[#A7F3D0]" />
        </div>

        <div className="rounded-2xl kpi-card-purple text-white p-5 shadow-md border border-[#4E24B3] flex items-end justify-between">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-[#4E24B3] border border-[#C4B5FD] flex items-center justify-center shrink-0">
              <Package className="w-5 h-5 text-white" />
            </div>
            <div>
              <p className="text-xs font-semibold text-white">Produits Vendus</p>
              <p className="text-2xl font-extrabold tabular-nums text-white mt-0.5">{formatNumber(kpis.unitsSold)}</p>
              <p className="text-xs font-bold text-[#EDE9FE] mt-1">↑ +15.2%</p>
            </div>
          </div>
          <MiniBars barClass="bg-[#DDD6FE]" />
        </div>

        <div className="rounded-2xl kpi-card-amber text-white p-5 shadow-md border border-[#B45309] flex items-end justify-between">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-[#B45309] border border-[#FDE68A] flex items-center justify-center shrink-0">
              <Users className="w-5 h-5 text-white" />
            </div>
            <div>
              <p className="text-xs font-semibold text-white">Clients Actifs</p>
              <p className="text-2xl font-extrabold tabular-nums text-white mt-0.5">{formatNumber(kpis.activeClients)}</p>
              <p className="text-xs font-bold text-[#FEF3C7] mt-1">↑ +11.1%</p>
            </div>
          </div>
          <MiniBars barClass="bg-[#FDE68A]" />
        </div>
      </div>

      {/* Middle Row: Sales Evolution + Top Products + Low Stock */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Évolution des Ventes */}
        <div className="lg:col-span-5 bg-white dark:bg-[#111B2E] rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 shadow-xs flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#071F49] dark:text-slate-100" />
              <h2 className="text-base font-bold text-[#071F49] dark:text-slate-100">Évolution des Ventes</h2>
            </div>
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#16233A] p-0.5 rounded-lg">
              {(['day', 'week', 'month', 'year'] as PeriodFilter[]).map((p) => (
                <button
                  key={p}
                  title={`Afficher l'évolution : ${PERIOD_LABELS[p]}`}
                  onClick={() => setPeriod(p)}
                  className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    period === p
                      ? 'bg-white dark:bg-[#0875F9] text-[#0875F9] dark:text-white shadow-xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-[#071F49] dark:hover:text-slate-100'
                  }`}
                >
                  {p === 'day' ? 'Jour' : p === 'week' ? 'Sem' : p === 'month' ? 'Mois' : 'An'}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 min-h-[210px]">
            <ResponsiveContainer width="100%" height={210}>
              <AreaChart data={chartData} margin={{ top: 8, right: 10, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="salesBlueGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0875F9" stopOpacity={isDark ? 0.34 : 0.22} />
                    <stop offset="95%" stopColor="#0875F9" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke={isDark ? '#24334D' : '#E2E8F0'}
                  vertical={false}
                />
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 11, fill: isDark ? '#94A3B8' : '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: isDark ? '#94A3B8' : '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => formatCompactCurrency(Number(v), currencySymbol)}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#071F49',
                    borderRadius: '10px',
                    border: isDark ? '1px solid #24334D' : 'none',
                    color: '#FFFFFF',
                    fontSize: '12px',
                    fontWeight: 700,
                  }}
                  formatter={(value) => [formatCurrency(Number(value), currency), 'Ventes']}
                />
                <Area
                  type="monotone"
                  dataKey="total"
                  stroke="#0875F9"
                  strokeWidth={2.5}
                  fill="url(#salesBlueGradient)"
                  dot={{ r: 4, fill: '#0875F9', stroke: isDark ? '#111B2E' : '#FFFFFF', strokeWidth: 2 }}
                  activeDot={{ r: 6, fill: '#0875F9', stroke: isDark ? '#111B2E' : '#FFFFFF', strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Produits les Plus Vendus */}
        <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Package className="w-4 h-4 text-[#071F49]" />
              <h2 className="text-base font-bold text-[#071F49]">Produits les Plus Vendus</h2>
            </div>
            <button
              onClick={() => onNavigate('reports')}
              title="Ouvrir les rapports complets de ventes"
              className="flex items-center gap-1 text-xs font-semibold text-[#0875F9] hover:underline"
            >
              <span>Voir plus</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 flex-1">
            {topProducts.map((item, idx) => (
              <div key={item.product.id} className="py-2.5 flex items-center gap-3">
                <span className="w-4 text-xs font-bold text-slate-400 tabular-nums">{idx + 1}</span>
                <ProductImage
                  src={item.product.image_url}
                  visualKey={item.product.visual_key}
                  alt={item.product.name}
                  className="w-10 h-10"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-[#071F49] truncate">{item.product.name}</p>
                    <span className="text-xs font-semibold text-slate-600 tabular-nums shrink-0">
                      {item.qty} ventes
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#0875F9]"
                      style={{ width: `${Math.max(8, item.pct)}%` }}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Stock Faible */}
        <div className="lg:col-span-3 bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#F59E0B]" />
              <h2 className="text-base font-bold text-[#071F49]">Stock Faible</h2>
            </div>
            <button
              onClick={() => onNavigate('stock')}
              title="Consulter la gestion complète des stocks et alertes"
              className="flex items-center gap-1 text-xs font-semibold text-[#0875F9] hover:underline"
            >
              <span>Voir tout</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 flex-1">
            {lowStockProducts.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Tous les niveaux de stock sont nominaux.
              </div>
            ) : (
              lowStockProducts.map((p) => {
                const isCritical = p.stock_qty <= 5;
                const isLow = p.stock_qty > 5 && p.stock_qty <= 10;
                return (
                  <div key={p.id} className="py-2.5 flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ProductImage
                        src={p.image_url}
                        visualKey={p.visual_key}
                        alt={p.name}
                        className="w-10 h-10"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#071F49] truncate">{p.name}</p>
                        <p
                          className={`text-[11px] font-medium tabular-nums ${
                            isCritical ? 'text-[#EF4444]' : 'text-slate-500'
                          }`}
                        >
                          Stock: {p.stock_qty} unités
                        </p>
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap shrink-0 ${
                        isCritical
                          ? 'bg-red-50 text-[#EF4444] border border-red-200'
                          : isLow
                            ? 'bg-amber-50 text-[#D97706] border border-amber-200'
                            : 'bg-blue-50 text-[#0875F9] border border-blue-200'
                      }`}
                    >
                      {isCritical ? '→ Critique' : isLow ? '→ Faible' : 'À surveiller'}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Bottom Row: Left Analytics + Activity | Right Embedded Quick POS */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left Half */}
        <div className="xl:col-span-6 flex flex-col gap-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Répartition des Paiements */}
            <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
              <div className="flex items-center gap-2 mb-3">
                <CreditCard className="w-4 h-4 text-[#071F49]" />
                <h2 className="text-sm font-bold text-[#071F49]">Répartition des Paiements</h2>
              </div>
              <div className="flex items-center gap-3">
                <div className="relative w-28 h-28 shrink-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={paymentBreakdown.data}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={33}
                        outerRadius={48}
                        paddingAngle={2}
                      >
                        {paymentBreakdown.data.map((entry, idx) => (
                          <Cell key={idx} fill={entry.color} />
                        ))}
                      </Pie>
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <span className="text-xs font-extrabold text-[#071F49] tabular-nums">
                      {formatCompactCurrency(paymentBreakdown.total, currencySymbol)}
                    </span>
                  </div>
                </div>
                <div className="flex-1 space-y-2">
                  {paymentBreakdown.data.map((item) => (
                    <div key={item.name} className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="text-slate-600 truncate">{item.name}</span>
                      </div>
                      <span className="font-bold text-[#071F49] tabular-nums">{item.pct}%</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* État du Système */}
            <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
              <h2 className="text-sm font-bold text-[#071F49] mb-3">État du Système</h2>
              <div className="flex items-center gap-2.5 mb-3 pb-2.5 border-b border-slate-100">
                <CheckCircle2 className={`w-6 h-6 shrink-0 ${isOnline ? 'text-[#10B981]' : 'text-[#F59E0B]'}`} />
                <p className="text-xs font-bold text-[#071F49]">
                  {isOnline ? 'Tout fonctionne parfaitement !' : 'Mode hors ligne actif (IndexedDB)'}
                </p>
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-slate-600">
                    {isOnline ? <Wifi className="w-3.5 h-3.5 text-[#0875F9]" /> : <WifiOff className="w-3.5 h-3.5 text-amber-500" />}
                    Connexion Internet
                  </span>
                  <span className={`font-bold ${isOnline ? 'text-[#10B981]' : 'text-amber-600'}`}>
                    {isOnline ? 'Activée' : 'Hors ligne'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-slate-600">
                    <RefreshCw className="w-3.5 h-3.5 text-[#0875F9]" />
                    Dernière synchro
                  </span>
                  <span className="font-bold text-[#10B981]">{formatRelativeTime(lastSyncAt)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-slate-600">
                    <HardDrive className="w-3.5 h-3.5 text-[#0875F9]" />
                    Stockage local
                  </span>
                  <span className="font-bold text-[#071F49] tabular-nums">{storageMb}</span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
                  <span>Moteur : {syncMode === 'supabase' ? 'Supabase + Dexie' : 'Dexie Offline-First'}</span>
                  <span>{pendingSyncCount} en file</span>
                </div>
              </div>
            </div>
          </div>

          {/* Activité Récente */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs flex-1">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-[#071F49]">Activité Récente</h2>
                <button
                  onClick={() => triggerSync()}
                  className="text-[#0875F9] hover:bg-blue-50 p-1 rounded-lg"
                  title="Actualiser"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
              <button
                onClick={() => onNavigate('sales')}
                title="Voir l'historique détaillé des ventes"
                className="flex items-center gap-1 text-xs font-semibold text-[#0875F9] hover:underline"
              >
                <span>Voir toutes les activités</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {auditLogs.slice(0, 4).map((log) => (
                <div key={log.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        log.severity === 'warning' || log.severity === 'critical'
                          ? 'bg-[#F59E0B]'
                          : log.entity_type === 'sync'
                            ? 'bg-[#0875F9]'
                            : 'bg-[#10B981]'
                      }`}
                    />
                    <span className="font-bold text-[#071F49] truncate">{log.action}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-slate-500 hidden sm:inline truncate max-w-[140px]">
                      {log.details}
                    </span>
                    <span className="text-slate-400 tabular-nums">{formatRelativeTime(log.created_at)}</span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                        log.severity === 'warning' || log.severity === 'critical'
                          ? 'bg-amber-50 text-amber-700'
                          : log.entity_type === 'sync'
                            ? 'bg-blue-50 text-[#0875F9]'
                            : 'bg-emerald-50 text-[#10B981]'
                      }`}
                    >
                      {log.severity === 'warning'
                        ? 'Attention'
                        : log.entity_type === 'sync'
                          ? 'Terminée'
                          : isOnline
                            ? 'En ligne'
                            : 'Local'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right Half: Embedded Point de Vente Widget matching reference image */}
        <div className="xl:col-span-6 bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden flex flex-col">
          {/* Dark Navy POS Header */}
          <div className="bg-[#071F49] text-white px-4 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 shrink-0">
              <ShoppingCart className="w-4 h-4 text-white" />
              <span className="text-sm font-bold">Point de Vente</span>
            </div>
            <div className="flex items-center gap-2 flex-1 max-w-xs">
              <div className="relative flex-1">
                <ScanBarcode className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Scanner ou rechercher..."
                  value={posSearch}
                  onChange={(e) => setPosSearch(e.target.value)}
                  onKeyDown={handleBarcodeEnter}
                  className="no-dark-surface w-full rounded-lg bg-white text-[#071F49] pl-8 pr-3 py-1.5 text-xs focus:outline-none"
                />
              </div>
              <button
                onClick={() => onNavigate('pos')}
                className="p-1.5 rounded-lg bg-[#0875F9] hover:bg-[#0662D4] text-white transition-colors shrink-0"
                title="Ouvrir le Point de Vente plein écran"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            </div>
          </div>

          {!isRegisterOpen && (
            <div className="bg-red-50 border-b border-red-200 px-4 py-2 flex items-center justify-between gap-2 text-xs text-red-800">
              <div className="flex items-center gap-2 font-bold">
                <Lock className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                <span>Caisse fermée : ventes bloquées jusqu&apos;à réouverture par code admin.</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('treasury')}
                title="Ouvrir le module Trésorerie pour déverrouiller la caisse"
                className="text-[11px] font-bold text-[#0875F9] hover:underline shrink-0"
              >
                Trésorerie →
              </button>
            </div>
          )}

          {/* POS Inner Workspace */}
          <div className="flex-1 grid grid-cols-1 md:grid-cols-12 min-h-[320px]">
            {/* Categories Strip + Product Grid */}
            <div className="md:col-span-7 flex border-b md:border-b-0 md:border-r border-slate-200">
              {/* Categories Column */}
              <div className="w-28 bg-slate-50/80 border-r border-slate-200 p-2 space-y-1 shrink-0">
                {categories.map((cat) => {
                  const Icon = CAT_ICONS[cat.icon] || LayoutGrid;
                  const active = selectedCategoryId === cat.id;
                  return (
                    <button
                      key={cat.id}
                      title={`Filtrer par catégorie : ${cat.name}`}
                      onClick={() => {
                        setSelectedCategoryId(cat.id);
                        setPosSearch('');
                      }}
                      className={`w-full flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-[11px] font-semibold transition-colors text-left ${
                        active
                          ? 'bg-[#0875F9] text-white shadow-xs'
                          : 'text-[#071F49] hover:bg-slate-200/60'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{cat.name}</span>
                    </button>
                  );
                })}
              </div>

              {/* 3x2 Product Cards Grid */}
              <div className="flex-1 p-2.5 grid grid-cols-2 sm:grid-cols-3 gap-2 content-start bg-[#F8FAFD] dark:bg-[#0E1729]">
                {posProducts.map((prod) => (
                  <button
                    key={prod.id}
                    disabled={!isRegisterOpen || prod.stock_qty <= 0}
                    title={
                      !isRegisterOpen
                        ? 'Caisse fermée : ventes bloquées'
                        : `Ajouter ${prod.name} au panier rapide`
                    }
                    onClick={() => addToCart(prod)}
                    className={`bg-white dark:bg-[#16233A] rounded-xl border border-slate-200/80 dark:border-slate-800 p-2 flex flex-col items-center text-center transition-all group ${
                      !isRegisterOpen || prod.stock_qty <= 0
                        ? 'opacity-55 cursor-not-allowed'
                        : 'hover:border-[#0875F9] hover:shadow-sm'
                    }`}
                  >
                    <ProductImage
                      src={prod.image_url}
                      visualKey={prod.visual_key}
                      alt={prod.name}
                      className="w-16 h-16 mb-1.5"
                    />
                    <p className="text-[11px] font-bold text-[#071F49] dark:text-slate-100 leading-tight line-clamp-2 group-hover:text-[#0875F9] dark:group-hover:text-[#38BDF8]">
                      {prod.name}
                    </p>
                    <p className="text-xs font-extrabold text-[#071F49] dark:text-slate-200 tabular-nums mt-1">
                      {formatCurrency(prod.sale_price, currency)}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            {/* Cart & Actions Panel */}
            <div className="md:col-span-5 flex flex-col justify-between p-3 bg-white dark:bg-[#111B2E]">
              <div className="pb-2 mb-1.5 border-b border-slate-100">
                <div className="flex items-center gap-1.5">
                  <select
                    value={selectedCustomerId}
                    onChange={(e) => setSelectedCustomerId(e.target.value)}
                    aria-label="Sélectionner un client pour la caisse rapide"
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-[#071F49] focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                  >
                    <option value="">Client comptoir (anonyme)</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.full_name} {c.credit_authorized ? '★ Crédit' : ''}
                      </option>
                    ))}
                  </select>
                  <QuickAddFkButton
                    onClick={() => setQuickCustomerOpen(true)}
                    title="Ajouter un nouveau client"
                    label="Ajouter"
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto max-h-[160px]">
                <div className="grid grid-cols-12 text-[10px] font-bold text-slate-400 pb-1.5 border-b border-slate-100">
                  <span className="col-span-6">Produit</span>
                  <span className="col-span-3 text-center">Qté</span>
                  <span className="col-span-3 text-right">Total</span>
                </div>
                {cart.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">
                    Cliquez sur un produit pour l'ajouter au panier
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {cart.map((item) => (
                      <div key={item.product.id} className="py-1.5 grid grid-cols-12 items-center gap-1 text-[11px]">
                        <span className="col-span-6 font-semibold text-[#071F49] truncate">
                          {item.product.name}
                        </span>
                        <div className="col-span-3 flex items-center justify-center gap-1">
                          <button
                            onClick={() => updateCartQty(item.product.id, -1)}
                            title={`Diminuer la quantité de ${item.product.name}`}
                            className="w-4 h-4 rounded bg-slate-100 dark:bg-[#1D2D49] hover:bg-slate-200 dark:hover:bg-[#243656] flex items-center justify-center"
                          >
                            <Minus className="w-2.5 h-2.5" />
                          </button>
                          <span className="font-bold tabular-nums">{item.quantity}</span>
                          <button
                            onClick={() => updateCartQty(item.product.id, 1)}
                            title={`Augmenter la quantité de ${item.product.name}`}
                            className="w-4 h-4 rounded bg-slate-100 dark:bg-[#1D2D49] hover:bg-slate-200 dark:hover:bg-[#243656] flex items-center justify-center"
                          >
                            <Plus className="w-2.5 h-2.5" />
                          </button>
                        </div>
                        <span className="col-span-3 text-right font-bold tabular-nums text-[#071F49] dark:text-slate-100">
                          {formatCurrency(item.product.sale_price * item.quantity, currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-2 border-t border-slate-100 space-y-2">
                <div className="space-y-0.5 text-xs">
                  <div className="flex justify-between text-slate-500">
                    <span>Sous-total</span>
                    <span className="font-semibold text-[#071F49] tabular-nums">
                      {formatCurrency(cartSubtotal, currency)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-500">
                    <span>TVA ({taxRate}%)</span>
                    <span className="font-semibold text-[#071F49] tabular-nums">
                      {formatCurrency(cartTax, currency)}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl bg-[#0875F9] text-white px-3.5 py-2 flex items-center justify-between">
                  <span className="text-xs font-bold">Total</span>
                  <span className="text-base font-extrabold tabular-nums">
                    {formatCurrency(cartTotal, currency)}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    onClick={() => setConfirmClearCart(true)}
                    disabled={cart.length === 0}
                    title="Vider le panier rapide"
                    className="flex items-center justify-center gap-1 rounded-xl bg-slate-200 dark:bg-[#1D2D49] hover:bg-slate-300 dark:hover:bg-[#243656] disabled:opacity-50 text-[#071F49] dark:text-slate-100 py-2 text-[11px] font-bold transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Annuler
                  </button>
                  <button
                    onClick={handleSuspendCart}
                    disabled={cart.length === 0}
                    title="Mettre le panier en attente"
                    className="flex items-center justify-center gap-1 rounded-xl bg-[#F59E0B] hover:bg-[#D97706] disabled:opacity-50 text-white py-2 text-[11px] font-bold transition-colors"
                  >
                    <PauseCircle className="w-3.5 h-3.5" />
                    Suspendre
                  </button>
                  <button
                    onClick={() => {
                      if (!isRegisterOpen) {
                        showToast(
                          'Caisse fermée',
                          'La caisse doit être ouverte par un administrateur pour encaisser.',
                          'error'
                        );
                        return;
                      }
                      setPaymentModalOpen(true);
                    }}
                    disabled={cart.length === 0 || !isRegisterOpen}
                    title={
                      !isRegisterOpen
                        ? 'Encaissement impossible : la caisse est fermée'
                        : 'Encaisser et générer le ticket'
                    }
                    className="flex items-center justify-center gap-1 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-50 text-white py-2 text-[11px] font-bold transition-colors"
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    Paiement
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Payment & Thermal Receipt Modals */}
      <PaymentModal
        isOpen={paymentModalOpen}
        onClose={() => setPaymentModalOpen(false)}
        total={cartTotal}
        currency={currency}
        allowPartial={settings?.allow_partial_payments ?? true}
        customerId={selectedCustomer?.id}
        customerName={selectedCustomer?.full_name}
        creditAuthorized={Boolean(selectedCustomer?.credit_authorized)}
        onConfirm={handleCheckoutConfirm}
      />

      <ConfirmModal
        isOpen={confirmClearCart}
        onClose={() => setConfirmClearCart(false)}
        onConfirm={() => {
          setCart([]);
          setConfirmClearCart(false);
        }}
        severity="warning"
        title="Vider le panier"
        message="Voulez-vous vraiment annuler les articles saisis dans la caisse rapide ?"
        detail={`${cart.length} article(s) · Total : ${formatCurrency(cartTotal, currency)}`}
        confirmLabel="Vider le panier"
      />

      {/* Global System Search Modal */}
      <Modal
        isOpen={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        title="Recherche Globale dans le Système"
        subtitle="Recherchez instantanément produits, ventes, clients, fournisseurs, achats, MonCash/NatCash, devis ou modules."
        size="lg"
      >
        <div className="space-y-4">
          <div className="relative">
            <Search className="w-4 h-4 text-[#0875F9] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus
              value={globalSearchQuery}
              onChange={(e) => setGlobalSearchQuery(e.target.value)}
              placeholder="Tapez un nom de produit, code-barres, n° de ticket, client, fournisseur, référence MonCash, module..."
              className="w-full rounded-xl border border-slate-300 bg-slate-50/70 focus:bg-white pl-10 pr-9 py-2.5 text-sm text-[#071F49] focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
            />
            {globalSearchQuery && (
              <button
                type="button"
                onClick={() => setGlobalSearchQuery('')}
                title="Effacer la recherche"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-[#071F49]"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {!globalSearchResults ? (
            <div className="space-y-3">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Accès rapide aux modules du système
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {accessibleModules.slice(0, 8).map((mod) => {
                  const Icon = mod.icon;
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() => navigateFromSearch(mod.id, mod.requiredPerm)}
                      className="flex items-center justify-between gap-2.5 p-2.5 rounded-xl border border-slate-200/80 hover:border-[#0875F9]/50 hover:bg-blue-50/40 text-left transition-colors"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span className="w-8 h-8 rounded-lg bg-[#0875F9]/10 text-[#0875F9] flex items-center justify-center shrink-0">
                          <Icon className="w-4 h-4" />
                        </span>
                        <span className="text-xs font-bold text-[#071F49] truncate">{mod.label}</span>
                      </span>
                      <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    </button>
                  );
                })}
              </div>
            </div>
          ) : globalSearchResults.total === 0 ? (
            <div className="py-10 text-center space-y-1.5">
              <p className="text-sm font-bold text-[#071F49]">
                Aucun résultat pour « {globalSearchQuery.trim()} »
              </p>
              <p className="text-xs text-slate-500">
                Essayez un autre mot-clé (nom d&apos;article, téléphone, numéro de reçu, fournisseur ou module).
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {globalSearchResults.modules.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                    Modules ({globalSearchResults.modules.length})
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {globalSearchResults.modules.map((mod) => {
                      const Icon = mod.icon;
                      return (
                        <button
                          key={mod.id}
                          type="button"
                          onClick={() => navigateFromSearch(mod.id, mod.requiredPerm)}
                          className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 hover:bg-blue-50 border border-slate-200/80 text-left transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <Icon className="w-4 h-4 text-[#0875F9] shrink-0" />
                            <span className="text-xs font-bold text-[#071F49] truncate">{mod.label}</span>
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-[#0875F9] shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {globalSearchResults.products.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                    Produits ({globalSearchResults.products.length})
                  </p>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
                    {globalSearchResults.products.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => navigateFromSearch('products', 'products.view')}
                        className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white hover:bg-blue-50/40 text-left transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <ProductImage src={p.image_url} alt={p.name} className="w-8 h-8 rounded-lg object-cover shrink-0" />
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-[#071F49] truncate">{p.name}</p>
                            <p className="text-[11px] text-slate-500 truncate">
                              SKU: {p.sku} · Code: {p.barcode || '—'} · Stock: {p.stock_qty}
                            </p>
                          </div>
                        </div>
                        <span className="text-xs font-extrabold text-[#0875F9] tabular-nums shrink-0">
                          {formatCurrency(p.sale_price, currency)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {globalSearchResults.sales.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                    Ventes &amp; Reçus ({globalSearchResults.sales.length})
                  </p>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
                    {globalSearchResults.sales.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => navigateFromSearch('sales', 'sales.view')}
                        className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white hover:bg-blue-50/40 text-left transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#071F49] truncate">
                            {s.sale_number} {s.customer_name ? `· ${s.customer_name}` : ''}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            Caissier: {s.cashier_name} · {formatRelativeTime(s.created_at)}
                          </p>
                        </div>
                        <span className="text-xs font-extrabold text-[#10B981] tabular-nums shrink-0">
                          {formatCurrency(s.total, currency)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {globalSearchResults.customers.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                    Clients ({globalSearchResults.customers.length})
                  </p>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
                    {globalSearchResults.customers.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => navigateFromSearch('customers')}
                        className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white hover:bg-blue-50/40 text-left transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#071F49] truncate">{c.full_name}</p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {c.phone || 'Sans téléphone'} {c.email ? `· ${c.email}` : ''}
                          </p>
                        </div>
                        <span className="text-xs font-bold text-slate-600 tabular-nums shrink-0">
                          Solde dû: {formatCurrency(c.balance_due, currency)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {globalSearchResults.suppliers.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                    Fournisseurs ({globalSearchResults.suppliers.length})
                  </p>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
                    {globalSearchResults.suppliers.map((sup) => (
                      <button
                        key={sup.id}
                        type="button"
                        onClick={() => navigateFromSearch('suppliers')}
                        className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white hover:bg-blue-50/40 text-left transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#071F49] truncate">{sup.name}</p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {sup.phone || sup.email || sup.contact_name || 'Fournisseur'}
                          </p>
                        </div>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {globalSearchResults.purchases.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                    Achats ({globalSearchResults.purchases.length})
                  </p>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
                    {globalSearchResults.purchases.map((pur) => (
                      <button
                        key={pur.id}
                        type="button"
                        onClick={() => navigateFromSearch('purchases')}
                        className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white hover:bg-blue-50/40 text-left transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#071F49] truncate">
                            {pur.purchase_number} · {pur.supplier_name}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">Statut: {pur.status}</p>
                        </div>
                        <span className="text-xs font-extrabold text-[#071F49] tabular-nums shrink-0">
                          {formatCurrency(pur.total_amount, currency)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {globalSearchResults.mobileMoney.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                    MonCash / NatCash ({globalSearchResults.mobileMoney.length})
                  </p>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
                    {globalSearchResults.mobileMoney.map((mm) => (
                      <button
                        key={mm.id}
                        type="button"
                        onClick={() => navigateFromSearch('mobile_money')}
                        className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white hover:bg-blue-50/40 text-left transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#071F49] truncate">
                            {mm.provider.toUpperCase()} · {mm.reference || mm.phone_number}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {mm.tx_type} · {mm.phone_number}
                          </p>
                        </div>
                        <span className="text-xs font-extrabold text-[#0875F9] tabular-nums shrink-0">
                          {formatCurrency(mm.amount, currency)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(globalSearchResults.categories.length > 0 ||
                globalSearchResults.quotes.length > 0 ||
                globalSearchResults.returns.length > 0 ||
                globalSearchResults.expenses.length > 0 ||
                globalSearchResults.promotions.length > 0) && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                    Autres résultats
                  </p>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
                    {globalSearchResults.categories.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => navigateFromSearch('categories', 'products.view')}
                        className="w-full flex items-center justify-between px-3.5 py-2 bg-white hover:bg-blue-50/40 text-left text-xs"
                      >
                        <span className="font-bold text-[#071F49]">Catégorie : {cat.name}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                      </button>
                    ))}
                    {globalSearchResults.quotes.map((qt) => (
                      <button
                        key={qt.id}
                        type="button"
                        onClick={() => navigateFromSearch('pos', 'pos.sell')}
                        className="w-full flex items-center justify-between px-3.5 py-2 bg-white hover:bg-blue-50/40 text-left text-xs"
                      >
                        <span className="font-bold text-[#071F49]">
                          Devis {qt.quote_number} {qt.customer_name ? `· ${qt.customer_name}` : ''}
                        </span>
                        <span className="font-bold text-[#0875F9] tabular-nums">
                          {formatCurrency(qt.total, currency)}
                        </span>
                      </button>
                    ))}
                    {globalSearchResults.returns.map((ret) => (
                      <button
                        key={ret.id}
                        type="button"
                        onClick={() => navigateFromSearch('returns', 'sales.refund')}
                        className="w-full flex items-center justify-between px-3.5 py-2 bg-white hover:bg-blue-50/40 text-left text-xs"
                      >
                        <span className="font-bold text-[#071F49]">
                          Retour {ret.return_number} (Ticket {ret.sale_number})
                        </span>
                        <span className="font-bold text-[#EF4444] tabular-nums">
                          {formatCurrency(ret.net_refund_amount, currency)}
                        </span>
                      </button>
                    ))}
                    {globalSearchResults.expenses.map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        onClick={() => navigateFromSearch('treasury')}
                        className="w-full flex items-center justify-between px-3.5 py-2 bg-white hover:bg-blue-50/40 text-left text-xs"
                      >
                        <span className="font-bold text-[#071F49]">
                          Dépense : {ex.description} ({ex.category})
                        </span>
                        <span className="font-bold text-slate-700 tabular-nums">
                          {formatCurrency(ex.amount, currency)}
                        </span>
                      </button>
                    ))}
                    {globalSearchResults.promotions.map((pr) => (
                      <button
                        key={pr.id}
                        type="button"
                        onClick={() => navigateFromSearch('promotions', 'promotions.manage')}
                        className="w-full flex items-center justify-between px-3.5 py-2 bg-white hover:bg-blue-50/40 text-left text-xs"
                      >
                        <span className="font-bold text-[#071F49]">Promotion : {pr.name}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>

      <QuickCustomerModal
        isOpen={quickCustomerOpen}
        onClose={() => setQuickCustomerOpen(false)}
        onCreated={(customer) => setSelectedCustomerId(customer.id)}
      />
    </div>
  );
};
