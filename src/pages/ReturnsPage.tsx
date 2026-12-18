import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  RotateCcw,
  ArrowLeftRight,
  Printer,
  FileDown,
  Eye,
  ShieldAlert,
  Ticket,
  PackageCheck,
  AlertTriangle,
  Plus,
  Minus,
  CheckCircle2,
  Coins,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Modal } from '../components/common/Modal';
import { ProductImage } from '../components/common/ProductImage';
import {
  QuickAddFkButton,
  QuickCustomerModal,
  QuickProductModal,
} from '../components/common/QuickEntityModals';
import {
  exportReturnReceiptPdf,
  getSaleReturnableQuantities,
  printReturnReceipt,
  processSaleReturn,
  RETURN_REFUND_METHOD_LABELS,
  RETURN_TYPE_LABELS,
  type SaleLineReturnQuota,
} from '../services/returnService';
import { PAYMENT_METHOD_LABELS } from '../services/receiptService';
import { verifyTenantAdminPin } from '../utils/adminPin';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { formatCurrency, formatDateTime } from '../utils/formatters';
import type { Product, Sale, SaleReturn } from '../types/database';

interface ReturnsPageProps {
  initialTicketSearch?: string;
  onConsumeInitialTicket?: () => void;
}

type ReturnsTab = 'new' | 'history' | 'credits';

interface DraftReturnLine {
  quantity: number;
  condition: 'restock' | 'damaged';
}

interface DraftExchangeLine {
  product: Product;
  quantity: number;
}

export const ReturnsPage: React.FC<ReturnsPageProps> = ({
  initialTicketSearch,
  onConsumeInitialTicket,
}) => {
  const { activeTenant, activeTenantId, settings, isOnline, triggerSync } = useTenant();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<ReturnsTab>('new');
  const [ticketQuery, setTicketQuery] = useState(initialTicketSearch || '');
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [quotas, setQuotas] = useState<SaleLineReturnQuota[]>([]);
  const [lineDrafts, setLineDrafts] = useState<Record<string, DraftReturnLine>>({});

  const [mode, setMode] = useState<'refund' | 'exchange'>('refund');
  const [resolutionMethod, setResolutionMethod] = useState<'cash' | 'card' | 'mobile_money' | 'store_credit'>('cash');
  const [exchangeSearch, setExchangeSearch] = useState('');
  const [exchangeLines, setExchangeLines] = useState<DraftExchangeLine[]>([]);
  const [creditCustomerId, setCreditCustomerId] = useState('');
  const [reason, setReason] = useState('');
  const [referenceCode, setReferenceCode] = useState('');
  const [notes, setNotes] = useState('');
  const [adminPin, setAdminPin] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [historySearch, setHistorySearch] = useState('');
  const [previewReturn, setPreviewReturn] = useState<SaleReturn | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const [quickExchangeProductOpen, setQuickExchangeProductOpen] = useState(false);

  const sales =
    useLiveQuery(
      () => db.sales.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];

  const saleReturns =
    useLiveQuery(
      () => db.saleReturns.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];

  const products =
    useLiveQuery(() => db.products.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];

  const customers =
    useLiveQuery(() => db.customers.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];

  const cashRegisters =
    useLiveQuery(() => db.cashRegisters.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const refundAuthThreshold = settings?.refund_auth_threshold ?? 5000;
  const canProcessReturns = hasPermission('sales.refund');
  const openRegister = cashRegisters.find((r) => r.status === 'open');

  // Auto-select ticket when navigated from SalesPage
  useEffect(() => {
    if (!initialTicketSearch || sales.length === 0) return;
    setTab('new');
    setTicketQuery(initialTicketSearch);
    const exact = sales.find(
      (s) => s.sale_number.toLowerCase() === initialTicketSearch.trim().toLowerCase()
    );
    if (exact) {
      setSelectedSale(exact);
      onConsumeInitialTicket?.();
    }
  }, [initialTicketSearch, sales, onConsumeInitialTicket]);

  // Load returnable quantities whenever selectedSale or saleReturns changes
  useEffect(() => {
    let active = true;
    if (!selectedSale) {
      setQuotas([]);
      setLineDrafts({});
      return;
    }
    getSaleReturnableQuantities(activeTenantId, selectedSale).then((res) => {
      if (!active) return;
      setQuotas(res);
      const initial: Record<string, DraftReturnLine> = {};
      for (const q of res) {
        initial[q.saleItem.id] = { quantity: 0, condition: 'restock' };
      }
      setLineDrafts(initial);
      setCreditCustomerId(selectedSale.customer_id || '');
      setFormError(null);
      setAdminPin('');
    });
    return () => {
      active = false;
    };
  }, [activeTenantId, selectedSale, saleReturns.length]);

  const matchingSales = useMemo(() => {
    const q = ticketQuery.trim().toLowerCase();
    const eligible = sales.filter((s) => s.status !== 'cancelled');
    if (!q) return eligible.slice(0, 8);
    return eligible
      .filter(
        (s) =>
          s.sale_number.toLowerCase().includes(q) ||
          (s.customer_name || '').toLowerCase().includes(q) ||
          s.cashier_name.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [sales, ticketQuery]);

  const exchangeCatalog = useMemo(() => {
    const q = exchangeSearch.trim().toLowerCase();
    return products
      .filter((p) => p.is_active && p.stock_qty > 0)
      .filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [products, exchangeSearch]);

  const returnedSubtotal = useMemo(() => {
    let total = 0;
    for (const q of quotas) {
      const draft = lineDrafts[q.saleItem.id];
      if (!draft || draft.quantity <= 0) continue;
      total += q.effectiveUnitValue * draft.quantity;
    }
    return Math.round(total * 100) / 100;
  }, [quotas, lineDrafts]);

  const exchangeSubtotal = useMemo(() => {
    if (mode !== 'exchange') return 0;
    return Math.round(
      exchangeLines.reduce((sum, l) => sum + l.product.sale_price * l.quantity, 0) * 100
    ) / 100;
  }, [mode, exchangeLines]);

  const netDiff = Math.round((returnedSubtotal - exchangeSubtotal) * 100) / 100;
  const netRefundAmount = netDiff > 0 ? netDiff : 0;
  const netAdditionalPaid = netDiff < 0 ? Math.abs(netDiff) : 0;
  const requiresAdminPin = netRefundAmount > 0 && netRefundAmount >= refundAuthThreshold;

  const totalRemainingReturnable = useMemo(
    () => quotas.reduce((sum, q) => sum + q.remainingQty, 0),
    [quotas]
  );

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return saleReturns;
    return saleReturns.filter(
      (r) =>
        r.return_number.toLowerCase().includes(q) ||
        r.sale_number.toLowerCase().includes(q) ||
        (r.customer_name || '').toLowerCase().includes(q) ||
        (r.store_credit_code || '').toLowerCase().includes(q) ||
        r.reason.toLowerCase().includes(q)
    );
  }, [saleReturns, historySearch]);

  const customersWithCredits = useMemo(
    () =>
      customers
        .filter((c) => (c.store_credit_balance || 0) > 0)
        .sort((a, b) => (b.store_credit_balance || 0) - (a.store_credit_balance || 0)),
    [customers]
  );

  const issuedVouchers = useMemo(
    () => saleReturns.filter((r) => r.store_credit_issued > 0 && r.store_credit_code),
    [saleReturns]
  );

  const totalActiveStoreCredits = useMemo(
    () => customersWithCredits.reduce((s, c) => s + (c.store_credit_balance || 0), 0),
    [customersWithCredits]
  );

  const handleSelectAllRemaining = () => {
    const next: Record<string, DraftReturnLine> = {};
    for (const q of quotas) {
      next[q.saleItem.id] = {
        quantity: q.remainingQty,
        condition: lineDrafts[q.saleItem.id]?.condition || 'restock',
      };
    }
    setLineDrafts(next);
  };

  const addExchangeProduct = (prod: Product) => {
    setExchangeLines((prev) => {
      const existing = prev.find((l) => l.product.id === prod.id);
      if (existing) {
        if (existing.quantity + 1 > prod.stock_qty) {
          showToast('Stock maximal', `Stock disponible : ${prod.stock_qty}.`, 'warning');
          return prev;
        }
        return prev.map((l) =>
          l.product.id === prod.id ? { ...l, quantity: l.quantity + 1 } : l
        );
      }
      return [...prev, { product: prod, quantity: 1 }];
    });
  };

  const updateExchangeQty = (productId: string, delta: number) => {
    setExchangeLines((prev) =>
      prev
        .map((l) => {
          if (l.product.id !== productId) return l;
          const nextQty = l.quantity + delta;
          if (nextQty <= 0) return null;
          if (nextQty > l.product.stock_qty) {
            showToast('Stock insuffisant', `Stock maximal : ${l.product.stock_qty}.`, 'warning');
            return l;
          }
          return { ...l, quantity: nextQty };
        })
        .filter(Boolean) as DraftExchangeLine[]
    );
  };

  const handleSubmitReturn = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);

    if (!canProcessReturns) {
      setFormError("Votre rôle ne dispose pas de l'autorisation pour effectuer des retours ou remboursements.");
      return;
    }

    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setFormError(reqErr);
      return;
    }

    if (!selectedSale || !user) {
      setFormError('Veuillez sélectionner un ticket de vente.');
      return;
    }

    const selectedLines = quotas
      .map((q) => {
        const d = lineDrafts[q.saleItem.id];
        return {
          saleItemId: q.saleItem.id,
          quantity: d?.quantity || 0,
          condition: d?.condition || 'restock',
        };
      })
      .filter((l) => l.quantity > 0);

    if (selectedLines.length === 0) {
      setFormError('Sélectionnez au moins une quantité à retourner.');
      return;
    }

    if (mode === 'exchange' && exchangeLines.length === 0) {
      setFormError("Sélectionnez au moins un article de remplacement pour l'échange.");
      return;
    }

    let authorizedBy: string | undefined;
    if (requiresAdminPin) {
      if (!adminPin.trim()) {
        setFormError(
          `Un code PIN administrateur est requis pour tout remboursement supérieur ou égal à ${formatCurrency(
            refundAuthThreshold,
            currency
          )}.`
        );
        return;
      }
      const pinCheck = await verifyTenantAdminPin({
        tenantId: activeTenantId,
        enteredPin: adminPin,
        isOnline,
      });
      if (!pinCheck.valid) {
        setFormError(pinCheck.error || 'Code PIN administrateur invalide.');
        return;
      }
      authorizedBy = pinCheck.authorName;
    }

    setSubmitting(true);
    try {
      const created = await processSaleReturn({
        tenantId: activeTenantId,
        sale: selectedSale,
        selectedLines,
        mode,
        resolutionMethod,
        exchangeLines: mode === 'exchange' ? exchangeLines : undefined,
        reason: reason.trim(),
        customerIdForCredit: creditCustomerId || undefined,
        referenceCode: referenceCode.trim() || undefined,
        notes: notes.trim() || undefined,
        userId: user.id,
        userName: user.full_name,
        authorizedBy,
        currency,
      });

      showToast(
        `${RETURN_TYPE_LABELS[created.return_type]} enregistré`,
        created.store_credit_code
          ? `Bon d'avoir ${created.store_credit_code} émis (${formatCurrency(created.store_credit_issued, currency)}).`
          : `Document ${created.return_number} certifié.`,
        'success'
      );

      setPreviewReturn(created);
      setReason('');
      setReferenceCode('');
      setNotes('');
      setAdminPin('');
      setExchangeLines([]);
      setMode('refund');
      if (isOnline) triggerSync();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Impossible de traiter le retour.';
      setFormError(msg);
      showToast('Erreur retour', msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Retours, Échanges &amp; Avoirs</h1>
          <p className="text-sm text-slate-500">
            Traitez les retours partiels ou complets, échanges et avoirs clients sans jamais altérer les factures historiques.
          </p>
        </div>

        <div className="flex bg-white p-1 rounded-xl border border-slate-200 self-start">
          {[
            { id: 'new', label: 'Nouveau retour / échange', title: 'Rechercher un ticket et traiter un retour ou échange' },
            { id: 'history', label: `Historique (${saleReturns.length})`, title: 'Consulter tous les retours et remboursements' },
            { id: 'credits', label: `Avoirs clients (${customersWithCredits.length})`, title: 'Consulter les soldes et codes d’avoirs clients' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as ReturnsTab)}
              title={t.title}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                tab === t.id ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Retours enregistrés</p>
          <p className="text-2xl font-extrabold text-[#071F49] tabular-nums mt-1">{saleReturns.length}</p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Total remboursé</p>
          <p className="text-2xl font-extrabold text-[#EF4444] tabular-nums mt-1">
            {formatCurrency(
              saleReturns.reduce((s, r) => s + (r.refund_method !== 'store_credit' ? r.net_refund_amount : 0), 0),
              currency
            )}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Avoirs clients actifs</p>
          <p className="text-2xl font-extrabold text-[#0875F9] tabular-nums mt-1">
            {formatCurrency(totalActiveStoreCredits, currency)}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Seuil PIN Admin</p>
          <p className="text-2xl font-extrabold text-[#071F49] tabular-nums mt-1">
            {formatCurrency(refundAuthThreshold, currency)}
          </p>
        </div>
      </div>

      {tab === 'new' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Ticket lookup */}
          <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200/80 p-4 space-y-3">
            <h2 className="text-sm font-extrabold text-[#071F49] flex items-center gap-2">
              <Ticket className="w-4 h-4 text-[#0875F9]" />
              1. Sélectionner le ticket d&apos;origine
            </h2>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={ticketQuery}
                onChange={(e) => setTicketQuery(e.target.value)}
                placeholder="N° ticket (ex: FAC-...), client ou caissier..."
                className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
              {matchingSales.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">
                  Aucune facture éligible trouvée.
                </p>
              ) : (
                matchingSales.map((s) => {
                  const active = selectedSale?.id === s.id;
                  const prevReturns = saleReturns.filter((r) => r.sale_id === s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedSale(s)}
                      title={`Sélectionner le ticket ${s.sale_number}`}
                      className={`w-full text-left py-3 px-3 rounded-xl transition-colors ${
                        active ? 'bg-blue-50 border border-[#0875F9]' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-extrabold text-[#071F49]">
                          {s.sale_number}
                        </span>
                        <span className="text-xs font-extrabold text-[#0875F9] tabular-nums">
                          {formatCurrency(s.total, currency)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1">
                        <span className="truncate">{s.customer_name || 'Client comptoir'}</span>
                        <span className="tabular-nums shrink-0">
                          {formatDateTime(s.created_at, settings?.date_format)}
                        </span>
                      </div>
                      {prevReturns.length > 0 && (
                        <p className="text-[10.5px] font-bold text-[#7042DB] mt-1">
                          {prevReturns.length} retour(s) déjà enregistré(s)
                        </p>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right: Return / Exchange Builder */}
          <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200/80 p-5">
            {!selectedSale ? (
              <div className="py-20 text-center space-y-2">
                <RotateCcw className="w-10 h-10 text-slate-300 mx-auto" />
                <p className="text-sm font-bold text-[#071F49]">
                  Sélectionnez une vente à gauche pour démarrer un retour ou un échange
                </p>
                <p className="text-xs text-slate-500">
                  La facture d&apos;origine reste intacte : le retour crée une écriture corrective certifiée et ajustable en stock/caisse.
                </p>
              </div>
            ) : (
              <form noValidate onSubmit={handleSubmitReturn} className="space-y-5">
                {/* Original Sale Header */}
                <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-extrabold text-[#071F49]">
                        {selectedSale.sale_number}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-blue-50 text-[#0875F9] text-[11px] font-bold">
                        {PAYMENT_METHOD_LABELS[selectedSale.payment_method] || selectedSale.payment_method}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      Client : <strong className="text-[#071F49]">{selectedSale.customer_name || 'Client comptoir'}</strong> ·
                      Caissier : {selectedSale.cashier_name} · {formatDateTime(selectedSale.created_at, settings?.date_format)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] text-slate-500">Total d&apos;origine</p>
                    <p className="text-base font-extrabold text-[#071F49] tabular-nums">
                      {formatCurrency(selectedSale.total, currency)}
                    </p>
                  </div>
                </div>

                {totalRemainingReturnable === 0 ? (
                  <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs text-amber-800 flex items-center gap-2.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      Tous les articles de ce ticket ont déjà été entièrement retournés sur des opérations précédentes.
                    </span>
                  </div>
                ) : (
                  <>
                    {/* Step 2: Items to return */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                          2. Articles à retourner &amp; état du stock
                        </h3>
                        <button
                          type="button"
                          onClick={handleSelectAllRemaining}
                          title="Pré-remplir les quantités maximales retournables pour tous les articles"
                          className="text-xs font-bold text-[#0875F9] hover:underline"
                        >
                          Tout retourner ({totalRemainingReturnable})
                        </button>
                      </div>

                      <div className="border border-slate-200 rounded-xl overflow-hidden">
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                              <tr>
                                <th className="py-2.5 px-3">Article</th>
                                <th className="py-2.5 px-3 text-center">Vendu / Reste</th>
                                <th className="py-2.5 px-3 text-right">Valeur unitaire</th>
                                <th className="py-2.5 px-3 text-center">Qté retour</th>
                                <th className="py-2.5 px-3">État marchandise</th>
                                <th className="py-2.5 px-3 text-right">Sous-total</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {quotas.map((q) => {
                                const draft = lineDrafts[q.saleItem.id] || {
                                  quantity: 0,
                                  condition: 'restock' as const,
                                };
                                const lineTotal =
                                  Math.round(q.effectiveUnitValue * draft.quantity * 100) / 100;
                                return (
                                  <tr key={q.saleItem.id}>
                                    <td className="py-2.5 px-3 font-bold text-[#071F49]">
                                      {q.saleItem.product_name}
                                      {q.alreadyReturnedQty > 0 && (
                                        <span className="block text-[10px] font-normal text-purple-600">
                                          Déjà retourné : {q.alreadyReturnedQty}
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-3 text-center tabular-nums">
                                      <span className="font-bold">{q.soldQty}</span>
                                      <span className="text-slate-400"> / </span>
                                      <span className="font-bold text-[#0875F9]">{q.remainingQty}</span>
                                    </td>
                                    <td className="py-2.5 px-3 text-right tabular-nums">
                                      {formatCurrency(q.effectiveUnitValue, currency)}
                                    </td>
                                    <td className="py-2.5 px-3 text-center">
                                      <input
                                        type="number"
                                        min="0"
                                        max={q.remainingQty}
                                        disabled={q.remainingQty === 0}
                                        value={draft.quantity}
                                        onChange={(e) => {
                                          const raw = Math.max(
                                            0,
                                            Math.min(q.remainingQty, Math.floor(Number(e.target.value) || 0))
                                          );
                                          setLineDrafts((prev) => ({
                                            ...prev,
                                            [q.saleItem.id]: { ...draft, quantity: raw },
                                          }));
                                        }}
                                        className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-center font-bold tabular-nums disabled:bg-slate-100"
                                      />
                                    </td>
                                    <td className="py-2.5 px-3">
                                      <select
                                        disabled={draft.quantity === 0}
                                        value={draft.condition}
                                        onChange={(e) =>
                                          setLineDrafts((prev) => ({
                                            ...prev,
                                            [q.saleItem.id]: {
                                              ...draft,
                                              condition: e.target.value as 'restock' | 'damaged',
                                            },
                                          }))
                                        }
                                        className="rounded-lg border border-slate-300 px-2 py-1 text-[11px] font-semibold bg-white disabled:bg-slate-100"
                                      >
                                        <option value="restock">Remis en stock (vendable)</option>
                                        <option value="damaged">Endommagé (hors stock)</option>
                                      </select>
                                    </td>
                                    <td className="py-2.5 px-3 text-right font-extrabold tabular-nums text-[#071F49]">
                                      {formatCurrency(lineTotal, currency)}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>

                    {/* Step 3: Mode Refund vs Exchange */}
                    <div className="space-y-3">
                      <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                        3. Type d&apos;opération
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => setMode('refund')}
                          title="Rembourser ou créditer un avoir client sans reprise d'articles"
                          className={`flex items-center gap-3 p-3 rounded-xl border text-left transition-colors ${
                            mode === 'refund'
                              ? 'border-[#0875F9] bg-blue-50/70'
                              : 'border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <RotateCcw className="w-5 h-5 text-[#0875F9] shrink-0" />
                          <div>
                            <p className="text-xs font-extrabold text-[#071F49]">Remboursement / Avoir</p>
                            <p className="text-[11px] text-slate-500">Espèces, Carte, Mobile Money ou Avoir</p>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setMode('exchange')}
                          title="Échanger les articles retournés contre d'autres articles en stock"
                          className={`flex items-center gap-3 p-3 rounded-xl border text-left transition-colors ${
                            mode === 'exchange'
                              ? 'border-[#0875F9] bg-blue-50/70'
                              : 'border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <ArrowLeftRight className="w-5 h-5 text-[#0875F9] shrink-0" />
                          <div>
                            <p className="text-xs font-extrabold text-[#071F49]">Échange marchandise</p>
                            <p className="text-[11px] text-slate-500">Calcul automatique de la différence nette</p>
                          </div>
                        </button>
                      </div>

                      {mode === 'exchange' && (
                        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <p className="text-xs font-extrabold text-[#071F49]">
                              Articles de remplacement remis au client
                            </p>
                            <div className="flex items-center gap-2 w-full sm:w-auto">
                              <div className="relative flex-1 sm:w-60">
                                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                                <input
                                  type="text"
                                  value={exchangeSearch}
                                  onChange={(e) => setExchangeSearch(e.target.value)}
                                  placeholder="Rechercher produit d'échange..."
                                  className="w-full rounded-xl border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs"
                                />
                              </div>
                              <QuickAddFkButton
                                onClick={() => setQuickExchangeProductOpen(true)}
                                title="Créer un nouveau produit de remplacement"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 max-h-40 overflow-y-auto">
                            {exchangeCatalog.map((prod) => (
                              <button
                                key={prod.id}
                                type="button"
                                onClick={() => addExchangeProduct(prod)}
                                title={`Ajouter ${prod.name} à l'échange`}
                                className="flex items-center gap-2 bg-white border border-slate-200 hover:border-[#0875F9] rounded-xl p-2 text-left"
                              >
                                <ProductImage
                                  src={prod.image_url}
                                  visualKey={prod.visual_key}
                                  alt={prod.name}
                                  className="w-8 h-8 shrink-0"
                                />
                                <div className="min-w-0">
                                  <p className="text-[11px] font-bold text-[#071F49] truncate">{prod.name}</p>
                                  <p className="text-[10px] font-extrabold text-[#0875F9] tabular-nums">
                                    {formatCurrency(prod.sale_price, currency)} · ({prod.stock_qty})
                                  </p>
                                </div>
                              </button>
                            ))}
                          </div>

                          {exchangeLines.length > 0 && (
                            <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                              {exchangeLines.map((ex) => (
                                <div key={ex.product.id} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                                  <div className="min-w-0">
                                    <p className="font-bold text-[#071F49] truncate">{ex.product.name}</p>
                                    <p className="text-[11px] text-slate-500 tabular-nums">
                                      {formatCurrency(ex.product.sale_price, currency)} / {ex.product.unit}
                                    </p>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => updateExchangeQty(ex.product.id, -1)}
                                      title="Diminuer la quantité"
                                      className="w-6 h-6 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center"
                                    >
                                      <Minus className="w-3 h-3" />
                                    </button>
                                    <span className="w-6 text-center font-bold tabular-nums">{ex.quantity}</span>
                                    <button
                                      type="button"
                                      onClick={() => updateExchangeQty(ex.product.id, 1)}
                                      title="Augmenter la quantité"
                                      className="w-6 h-6 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center"
                                    >
                                      <Plus className="w-3 h-3" />
                                    </button>
                                    <span className="w-24 text-right font-extrabold tabular-nums text-[#071F49]">
                                      {formatCurrency(ex.product.sale_price * ex.quantity, currency)}
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Financial summary & method */}
                    <div className="rounded-2xl bg-[#071F49] text-white p-4 grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
                      <div>
                        <p className="text-[11px] text-blue-200">Valeur retournée</p>
                        <p className="text-lg font-extrabold tabular-nums">
                          {formatCurrency(returnedSubtotal, currency)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-blue-200">Valeur échange</p>
                        <p className="text-lg font-extrabold tabular-nums">
                          {formatCurrency(exchangeSubtotal, currency)}
                        </p>
                      </div>
                      <div className="sm:text-right">
                        <p className="text-[11px] text-blue-200">
                          {netRefundAmount > 0
                            ? 'Différence à rembourser / avoir'
                            : netAdditionalPaid > 0
                              ? 'Complément à encaisser'
                              : 'Solde échange'}
                        </p>
                        <p
                          className={`text-xl font-extrabold tabular-nums ${
                            netRefundAmount > 0
                              ? 'text-[#38BDF8]'
                              : netAdditionalPaid > 0
                                ? 'text-[#FBBF24]'
                                : 'text-[#10B981]'
                          }`}
                        >
                          {netRefundAmount > 0
                            ? formatCurrency(netRefundAmount, currency)
                            : netAdditionalPaid > 0
                              ? `+${formatCurrency(netAdditionalPaid, currency)}`
                              : 'Parité (0.00)'}
                        </p>
                      </div>
                    </div>

                    {/* Resolution Method & Reason */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          {netAdditionalPaid > 0
                            ? 'Mode d’encaissement du complément'
                            : 'Mode de remboursement / compensation'}{' '}
                          <RequiredMark />
                        </label>
                        <select
                          required
                          value={resolutionMethod}
                          onChange={(e) =>
                            setResolutionMethod(
                              e.target.value as 'cash' | 'card' | 'mobile_money' | 'store_credit'
                            )
                          }
                          className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
                        >
                          <option value="cash">
                            Espèces {openRegister ? `(Caisse : ${formatCurrency(openRegister.current_balance, currency)})` : '(Caisse fermée)'}
                          </option>
                          <option value="store_credit">Avoir client (Bon d&apos;achat AVR-...)</option>
                          <option value="card">Carte bancaire</option>
                          <option value="mobile_money">Mobile Money (MonCash / NatCash)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Client rattaché (pour Avoir client)
                        </label>
                        <div className="flex items-center gap-2">
                          <select
                            value={creditCustomerId}
                            onChange={(e) => setCreditCustomerId(e.target.value)}
                            className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
                          >
                            <option value="">Client comptoir (bon code AVR uniquement)</option>
                            {customers.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.full_name} {c.phone ? `(${c.phone})` : ''}
                              </option>
                            ))}
                          </select>
                          <QuickAddFkButton
                            onClick={() => setQuickCustomerOpen(true)}
                            title="Ajouter un nouveau client sans quitter le retour"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Motif obligatoire du retour <RequiredMark />
                        </label>
                        <input
                          type="text"
                          required
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          placeholder="Ex : Produit défectueux, erreur de taille, échange..."
                          className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Référence / Note complémentaire
                        </label>
                        <input
                          type="text"
                          value={referenceCode}
                          onChange={(e) => setReferenceCode(e.target.value)}
                          placeholder="Ex : Réf transaction ou commentaire interne"
                          className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                    </div>

                    {requiresAdminPin && (
                      <div className="rounded-2xl bg-amber-50 border border-amber-300 p-4 space-y-2.5">
                        <div className="flex items-start gap-2.5 text-amber-900">
                          <ShieldAlert className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
                          <div className="text-xs">
                            <p className="font-extrabold">
                              Autorisation Administrateur requise (Montant ≥ {formatCurrency(refundAuthThreshold, currency)})
                            </p>
                            <p className="text-amber-800 mt-0.5">
                              Saisissez le code PIN d&apos;un administrateur ou gérant pour valider ce remboursement.
                            </p>
                          </div>
                        </div>
                        <input
                          type="password"
                          required
                          autoComplete="off"
                          value={adminPin}
                          onChange={(e) => setAdminPin(e.target.value)}
                          placeholder="Code PIN administrateur..."
                          className="w-full sm:w-64 rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm font-bold tracking-widest"
                        />
                      </div>
                    )}

                    {formError && (
                      <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                        {formError}
                      </p>
                    )}

                    <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => setSelectedSale(null)}
                        title="Annuler et choisir un autre ticket"
                        className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        Annuler
                      </button>
                      <button
                        type="submit"
                        disabled={submitting || returnedSubtotal <= 0}
                        title="Valider l'opération corrective et générer le justificatif certifié"
                        className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] disabled:opacity-50 text-white text-xs font-bold"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        {submitting ? 'Traitement...' : 'Valider le retour / échange'}
                      </button>
                    </div>
                  </>
                )}
              </form>
            )}
          </div>
        </div>
      )}

      {tab === 'history' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Rechercher par N° retour, N° ticket, code avoir ou motif..."
                className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-3 px-4">N° Retour / Ticket</th>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Client</th>
                    <th className="py-3 px-4">Type &amp; Stock</th>
                    <th className="py-3 px-4">Règlement</th>
                    <th className="py-3 px-4 text-right">Impact Net</th>
                    <th className="py-3 px-4">Motif / Opérateur</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredHistory.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        Aucun retour ou échange enregistré.
                      </td>
                    </tr>
                  ) : (
                    filteredHistory.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <p className="font-mono font-bold text-[#071F49]">{r.return_number}</p>
                          <p className="font-mono text-[11px] text-slate-500">{r.sale_number}</p>
                        </td>
                        <td className="py-3 px-4 text-slate-600 tabular-nums whitespace-nowrap">
                          {formatDateTime(r.created_at, settings?.date_format)}
                        </td>
                        <td className="py-3 px-4 font-semibold text-[#071F49]">
                          {r.customer_name || 'Client comptoir'}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-bold text-[#071F49]">
                            {RETURN_TYPE_LABELS[r.return_type]}
                          </span>
                          <span className="block text-[11px] text-slate-500">
                            {r.return_condition === 'restock'
                              ? 'Remis en stock'
                              : r.return_condition === 'damaged'
                                ? 'Endommagé (hors stock)'
                                : 'Stock mixte'}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-semibold text-[#071F49]">
                            {RETURN_REFUND_METHOD_LABELS[r.refund_method]}
                          </p>
                          {r.store_credit_code && (
                            <p className="font-mono text-[11px] font-bold text-[#0875F9]">
                              {r.store_credit_code}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-extrabold tabular-nums whitespace-nowrap">
                          {r.net_refund_amount > 0 ? (
                            <span className="text-[#EF4444]">
                              -{formatCurrency(r.net_refund_amount, currency)}
                            </span>
                          ) : r.net_additional_paid > 0 ? (
                            <span className="text-[#10B981]">
                              +{formatCurrency(r.net_additional_paid, currency)}
                            </span>
                          ) : (
                            <span className="text-slate-600">Parité 0.00</span>
                          )}
                        </td>
                        <td className="py-3 px-4 max-w-[240px]">
                          <p className="truncate text-[#071F49] font-medium" title={r.reason}>
                            {r.reason}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            {r.processed_by_name}
                            {r.authorized_by ? ` · PIN : ${r.authorized_by}` : ''}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setPreviewReturn(r)}
                              title="Afficher les détails et le justificatif du retour"
                              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#0875F9]"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {activeTenant && settings && (
                              <button
                                type="button"
                                onClick={() =>
                                  printReturnReceipt({
                                    saleReturn: r,
                                    tenant: activeTenant,
                                    settings,
                                  })
                                }
                                title="Imprimer le justificatif de retour"
                                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#071F49]"
                              >
                                <Printer className="w-4 h-4" />
                              </button>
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
        </div>
      )}

      {tab === 'credits' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center gap-2">
              <Coins className="w-4 h-4 text-[#0875F9]" />
              <h2 className="text-sm font-extrabold text-[#071F49]">
                Soldes d&apos;avoirs disponibles par client
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {customersWithCredits.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">
                  Aucun client ne possède actuellement d&apos;avoir actif.
                </p>
              ) : (
                customersWithCredits.map((c) => (
                  <div key={c.id} className="px-4 py-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-bold text-[#071F49]">{c.full_name}</p>
                      <p className="text-[11px] text-slate-500">{c.phone || c.email || '—'}</p>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-blue-50 text-[#0875F9] font-extrabold tabular-nums">
                      {formatCurrency(c.store_credit_balance || 0, currency)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center gap-2">
              <PackageCheck className="w-4 h-4 text-[#10B981]" />
              <h2 className="text-sm font-extrabold text-[#071F49]">
                Bons d&apos;avoir émis (AVR)
              </h2>
            </div>
            <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
              {issuedVouchers.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">
                  Aucun bon d&apos;avoir généré pour le moment.
                </p>
              ) : (
                issuedVouchers.map((r) => (
                  <div key={r.id} className="px-4 py-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-mono font-extrabold text-[#0875F9]">{r.store_credit_code}</p>
                      <p className="text-[11px] text-slate-500">
                        {r.customer_name || 'Client comptoir'} · Retour {r.return_number}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-extrabold text-[#071F49] tabular-nums">
                        {formatCurrency(r.store_credit_issued, currency)}
                      </p>
                      <p className="text-[10.5px] text-slate-400 tabular-nums">
                        {formatDateTime(r.created_at, settings?.date_format)}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Return Details & Print Modal */}
      <Modal
        isOpen={Boolean(previewReturn)}
        onClose={() => setPreviewReturn(null)}
        title={`Justificatif Retour ${previewReturn?.return_number || ''}`}
        subtitle={`Ticket d'origine : ${previewReturn?.sale_number || ''}`}
        size="lg"
      >
        {previewReturn && activeTenant && settings && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs">
              <div>
                <span className="text-slate-500">Type</span>
                <p className="font-bold text-[#071F49]">{RETURN_TYPE_LABELS[previewReturn.return_type]}</p>
              </div>
              <div>
                <span className="text-slate-500">Mode</span>
                <p className="font-bold text-[#071F49]">
                  {RETURN_REFUND_METHOD_LABELS[previewReturn.refund_method]}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Client</span>
                <p className="font-bold text-[#071F49]">{previewReturn.customer_name || 'Client comptoir'}</p>
              </div>
              <div>
                <span className="text-slate-500">Opérateur</span>
                <p className="font-bold text-[#071F49]">{previewReturn.processed_by_name}</p>
              </div>
            </div>

            {previewReturn.store_credit_code && (
              <div className="rounded-xl bg-blue-50 border border-blue-200 p-3 flex items-center justify-between text-xs">
                <span className="font-semibold text-[#071F49]">Bon d&apos;avoir client généré :</span>
                <span className="font-mono text-sm font-extrabold text-[#0875F9]">
                  {previewReturn.store_credit_code} ({formatCurrency(previewReturn.store_credit_issued, currency)})
                </span>
              </div>
            )}

            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3 text-left">Article retourné</th>
                    <th className="py-2 px-3">Condition</th>
                    <th className="py-2 px-3 text-center">Qté</th>
                    <th className="py-2 px-3 text-right">Montant</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {previewReturn.returned_items.map((item, idx) => (
                    <tr key={`${item.sale_item_id}-${idx}`}>
                      <td className="py-2 px-3 font-semibold text-[#071F49]">{item.product_name}</td>
                      <td className="py-2 px-3">
                        {item.condition === 'restock' ? 'Remis en stock' : 'Endommagé (hors stock)'}
                      </td>
                      <td className="py-2 px-3 text-center tabular-nums">{item.quantity}</td>
                      <td className="py-2 px-3 text-right font-bold tabular-nums">
                        {formatCurrency(item.line_total, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {previewReturn.exchange_items && previewReturn.exchange_items.length > 0 && (
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3 text-left">Article remis en échange</th>
                      <th className="py-2 px-3 text-center">Qté</th>
                      <th className="py-2 px-3 text-right">Montant</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {previewReturn.exchange_items.map((ex, idx) => (
                      <tr key={`${ex.product_id}-${idx}`}>
                        <td className="py-2 px-3 font-semibold text-[#071F49]">{ex.product_name}</td>
                        <td className="py-2 px-3 text-center tabular-nums">{ex.quantity}</td>
                        <td className="py-2 px-3 text-right font-bold tabular-nums">
                          {formatCurrency(ex.line_total, currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-1">
              <p>
                <strong>Motif :</strong> {previewReturn.reason}
              </p>
              {previewReturn.authorized_by && (
                <p className="text-[#D97706] font-semibold">
                  Autorisation PIN Admin : {previewReturn.authorized_by}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={exportingPdf}
                onClick={async () => {
                  setExportingPdf(true);
                  try {
                    await exportReturnReceiptPdf({
                      saleReturn: previewReturn,
                      tenant: activeTenant,
                      settings,
                      format: '80mm',
                    });
                  } finally {
                    setExportingPdf(false);
                  }
                }}
                title="Télécharger le justificatif de retour en format ticket 80mm PDF"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-bold text-[#071F49] hover:bg-slate-50"
              >
                <FileDown className="w-4 h-4 text-[#0875F9]" />
                PDF 80mm
              </button>
              <button
                type="button"
                disabled={exportingPdf}
                onClick={async () => {
                  setExportingPdf(true);
                  try {
                    await exportReturnReceiptPdf({
                      saleReturn: previewReturn,
                      tenant: activeTenant,
                      settings,
                      format: 'a4',
                    });
                  } finally {
                    setExportingPdf(false);
                  }
                }}
                title="Télécharger le justificatif de retour au format A4 PDF"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-bold text-[#071F49] hover:bg-slate-50"
              >
                <FileDown className="w-4 h-4 text-[#0875F9]" />
                PDF A4
              </button>
              <button
                type="button"
                onClick={() =>
                  printReturnReceipt({
                    saleReturn: previewReturn,
                    tenant: activeTenant,
                    settings,
                  })
                }
                title="Imprimer le justificatif de retour certifié"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
              >
                <Printer className="w-4 h-4" />
                Imprimer
              </button>
            </div>
          </div>
        )}
      </Modal>

      <QuickCustomerModal
        isOpen={quickCustomerOpen}
        onClose={() => setQuickCustomerOpen(false)}
        onCreated={(customer) => setCreditCustomerId(customer.id)}
      />

      <QuickProductModal
        isOpen={quickExchangeProductOpen}
        onClose={() => setQuickExchangeProductOpen(false)}
        onCreated={(prod) => addExchangeProduct(prod)}
      />
    </div>
  );
};
