import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Printer,
  Eye,
  RotateCcw,
  XCircle,
  Calendar,
  CheckCircle2,
  Clock,
  QrCode,
  FileText,
  FileDown,
  Plus,
  ShoppingCart,
  Trash2,
  Wallet,
  FileSpreadsheet,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts } from '../contexts/DraftContext';
import { Modal } from '../components/common/Modal';
import {
  QuickAddFkButton,
  QuickCustomerModal,
  QuickProductModal,
} from '../components/common/QuickEntityModals';
import { ThermalReceiptModal } from '../components/pos/ThermalReceiptModal';
import { ReceiptVerifierModal } from '../components/pos/ReceiptVerifierModal';
import { recordSaleBalancePayment, voidOrRefundSale } from '../services/posService';
import { PAYMENT_METHOD_LABELS } from '../services/receiptService';
import {
  exportSalesHistoryExcel,
  exportSalesHistoryPdf,
} from '../services/reportService';
import {
  createQuote,
  exportQuotePdf,
  printQuote,
  QUOTE_STATUS_LABELS,
  updateQuoteStatus,
} from '../services/quoteService';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { formatCurrency, formatDate, formatDateTime } from '../utils/formatters';
import type { Payment, Quote, QuoteStatus, Sale, SaleItem } from '../types/database';

interface SalesPageProps {
  onOpenReturn?: (saleNumber: string) => void;
  onOpenPos?: () => void;
}

export const SalesPage: React.FC<SalesPageProps> = ({ onOpenReturn, onOpenPos }) => {
  const { activeTenant, activeTenantId, settings } = useTenant();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();
  const { setPendingPosQuote } = useDrafts();

  const [mainTab, setMainTab] = useState<'sales' | 'quotes'>('sales');
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [cashierFilter, setCashierFilter] = useState('all');
  const [paymentFilter, setPaymentFilter] = useState('all');
  const [syncFilter, setSyncFilter] = useState<'all' | 'synced' | 'local'>('all');
  const [exportBusy, setExportBusy] = useState(false);
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const [quickProductLineIdx, setQuickProductLineIdx] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | Sale['status']>('all');

  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [receiptSale, setReceiptSale] = useState<{
    sale: Sale;
    items: SaleItem[];
    payments: Payment[];
  } | null>(null);

  const [voidTarget, setVoidTarget] = useState<{ sale: Sale; action: 'cancelled' | 'refunded' } | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState<string | null>(null);
  const [verifyOpen, setVerifyOpen] = useState(false);

  // Partial / Credit balance collection state
  const [settleTarget, setSettleTarget] = useState<Sale | null>(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [settleMethod, setSettleMethod] = useState<'cash' | 'card' | 'mobile_money'>('cash');
  const [settleRef, setSettleRef] = useState('');
  const [settleError, setSettleError] = useState<string | null>(null);
  const [settling, setSettling] = useState(false);

  // Quotes state
  const [quoteStatusFilter, setQuoteStatusFilter] = useState<'all' | QuoteStatus>('all');
  const [newQuoteOpen, setNewQuoteOpen] = useState(false);
  const [qCustomerId, setQCustomerId] = useState('');
  const [qDiscount, setQDiscount] = useState('0');
  const [qValidUntil, setQValidUntil] = useState(() =>
    new Date(Date.now() + 15 * 86400_000).toISOString().slice(0, 10)
  );
  const [qNotes, setQNotes] = useState('');
  const [qLines, setQLines] = useState<Array<{ productId: string; quantity: string }>>([]);
  const [qError, setQError] = useState<string | null>(null);
  const [inspectQuote, setInspectQuote] = useState<Quote | null>(null);

  const sales = useLiveQuery(
    () => db.sales.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
    [activeTenantId]
  ) || [];
  const allItems = useLiveQuery(
    () => db.saleItems.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const allPayments = useLiveQuery(
    () => db.payments.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const saleReturns = useLiveQuery(
    () => db.saleReturns.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const quotes = useLiveQuery(
    () => db.quotes.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
    [activeTenantId]
  ) || [];
  const customers = useLiveQuery(
    () => db.customers.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const products = useLiveQuery(
    () => db.products.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const uniqueCashiers = useMemo(
    () => Array.from(new Set(sales.map((sale) => sale.cashier_name).filter(Boolean))).sort(),
    [sales]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sales.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (dateFilter && !s.created_at.startsWith(dateFilter)) return false;
      const saleDate = s.created_at.slice(0, 10);
      if (dateFrom && saleDate < dateFrom) return false;
      if (dateTo && saleDate > dateTo) return false;
      if (cashierFilter !== 'all' && s.cashier_name !== cashierFilter) return false;
      if (paymentFilter !== 'all' && s.payment_method !== paymentFilter) return false;
      if (syncFilter === 'synced' && !s.synced) return false;
      if (syncFilter === 'local' && s.synced) return false;
      if (
        q &&
        !s.sale_number.toLowerCase().includes(q) &&
        !(s.customer_name || '').toLowerCase().includes(q) &&
        !s.cashier_name.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [sales, statusFilter, dateFilter, dateFrom, dateTo, cashierFilter, paymentFilter, syncFilter, search]);

  useEffect(() => {
    const handleTableEdit = (event: Event) => {
      const detail = (event as CustomEvent<{ row: HTMLTableRowElement }>).detail;
      const saleId = detail?.row.dataset.tableSaleId;
      if (!saleId) return;
      const sale = sales.find((item) => item.id === saleId);
      if (sale) setSelectedSale(sale);
    };
    document.addEventListener('table-explorer:edit', handleTableEdit);
    return () => document.removeEventListener('table-explorer:edit', handleTableEdit);
  }, [sales]);

  const openReceipt = (sale: Sale) => {
    const items = allItems.filter((i) => i.sale_id === sale.id);
    const payments = allPayments.filter((p) => p.sale_id === sale.id);
    setReceiptSale({ sale, items, payments });
  };

  const handleConfirmVoid = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setVoidError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setVoidError(reqErr);
      return;
    }
    if (!voidTarget || !user || !voidReason.trim()) return;
    try {
      await voidOrRefundSale({
        tenantId: activeTenantId,
        saleId: voidTarget.sale.id,
        action: voidTarget.action,
        reason: voidReason.trim(),
        userId: user.id,
        userName: user.full_name,
      });
      showToast(
        voidTarget.action === 'cancelled' ? 'Vente annulée' : 'Retour enregistré',
        `Le stock et la caisse ont été ajustés pour ${voidTarget.sale.sale_number}.`,
        'success'
      );
      setVoidTarget(null);
      setVoidReason('');
      setSelectedSale(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Opération impossible';
      setVoidError(msg);
      showToast('Erreur', msg, 'error');
    }
  };

  const openSettleModal = (sale: Sale) => {
    const remaining = Math.max(0, Math.round((sale.total - sale.paid_amount) * 100) / 100);
    setSettleError(null);
    setSettleAmount(remaining.toFixed(2));
    setSettleMethod('cash');
    setSettleRef('');
    setSettleTarget(sale);
  };

  const handleConfirmSettle = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSettleError(null);
    if (!settleTarget || !user) return;
    const amt = parseFloat(settleAmount);
    if (Number.isNaN(amt) || amt <= 0) {
      setSettleError('Veuillez saisir un montant valide supérieur à 0.');
      return;
    }
    setSettling(true);
    try {
      const updated = await recordSaleBalancePayment({
        tenantId: activeTenantId,
        saleId: settleTarget.id,
        amount: amt,
        method: settleMethod,
        reference: settleRef,
        userId: user.id,
        userName: user.full_name,
      });
      showToast(
        updated.status === 'completed' ? 'Vente soldée' : 'Acompte enregistré',
        `Encaissement enregistré sur ${updated.sale_number}.`,
        'success'
      );
      if (selectedSale?.id === updated.id) {
        setSelectedSale(updated);
      }
      setSettleTarget(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Impossible d’encaisser le solde';
      setSettleError(msg);
      showToast('Erreur', msg, 'error');
    } finally {
      setSettling(false);
    }
  };

  const statusBadge = (status: Sale['status'], paymentMethod?: Sale['payment_method']) => {
    switch (status) {
      case 'completed':
        return <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] text-[11px] font-bold">Payée</span>;
      case 'partial':
        return paymentMethod === 'credit' ? (
          <span className="px-2 py-0.5 rounded-md bg-purple-50 text-[#7042DB] text-[11px] font-bold">À crédit</span>
        ) : (
          <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#F59E0B] text-[11px] font-bold">Partiel</span>
        );
      case 'cancelled':
        return <span className="px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] text-[11px] font-bold">Annulée</span>;
      case 'refunded':
        return <span className="px-2 py-0.5 rounded-md bg-purple-50 text-[#7042DB] text-[11px] font-bold">Remboursée</span>;
    }
  };

  const filteredQuotes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return quotes.filter((qt) => {
      if (quoteStatusFilter !== 'all' && qt.status !== quoteStatusFilter) return false;
      if (
        q &&
        !qt.quote_number.toLowerCase().includes(q) &&
        !(qt.customer_name || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [quotes, quoteStatusFilter, search]);

  const quoteStats = useMemo(() => {
    const open = quotes.filter((q) => q.status === 'draft' || q.status === 'sent' || q.status === 'accepted');
    const converted = quotes.filter((q) => q.status === 'converted');
    const potential = open.reduce((a, q) => a + q.total, 0);
    return {
      total: quotes.length,
      openCount: open.length,
      convertedCount: converted.length,
      potential,
    };
  }, [quotes]);

  const openNewQuoteModal = () => {
    setQError(null);
    setQCustomerId('');
    setQDiscount('0');
    setQNotes('');
    setQValidUntil(new Date(Date.now() + 15 * 86400_000).toISOString().slice(0, 10));
    setQLines(products[0] ? [{ productId: products[0].id, quantity: '1' }] : []);
    setNewQuoteOpen(true);
  };

  const handleCreateQuote = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setQError(null);
    if (!user) return;
    try {
      const cust = customers.find((c) => c.id === qCustomerId);
      const quoteItems = qLines
        .map((l) => {
          const p = products.find((pr) => pr.id === l.productId);
          const qty = Math.max(1, parseInt(l.quantity, 10) || 1);
          if (!p) return null;
          return {
            product_id: p.id,
            product_name: p.name,
            sku: p.sku,
            unit_price: p.sale_price,
            unit_cost: p.purchase_price,
            quantity: qty,
            line_total: Math.round(p.sale_price * qty * 100) / 100,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const created = await createQuote({
        tenantId: activeTenantId,
        customerId: cust?.id,
        customerName: cust?.full_name,
        items: quoteItems,
        taxRate: settings?.tax_rate ?? 10,
        discountAmount: parseFloat(qDiscount) || 0,
        validUntil: qValidUntil,
        notes: qNotes,
        userId: user.id,
        userName: user.full_name,
      });
      setNewQuoteOpen(false);
      showToast('Devis créé', `${created.quote_number} enregistré.`, 'success');
    } catch (err) {
      setQError(err instanceof Error ? err.message : 'Erreur création devis');
    }
  };

  const handleConvertQuoteToPos = (quote: Quote) => {
    setPendingPosQuote(quote);
    onOpenPos?.();
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">
            {mainTab === 'sales' ? 'Historique des Ventes' : 'Devis & Factures Proforma'}
          </h1>
          <p className="text-sm text-slate-500">
            {mainTab === 'sales'
              ? 'Consultez les factures, réimprimez en Ticket ou A4, ou contrôlez l’authenticité via QR Code.'
              : 'Établissez des devis proforma avec sceau QR et convertissez-les en vente POS en un clic.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
          <div className="flex bg-white p-1 rounded-xl border border-slate-200">
            <button
              type="button"
              onClick={() => setMainTab('sales')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                mainTab === 'sales' ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
              }`}
            >
              Ventes ({sales.length})
            </button>
            <button
              type="button"
              onClick={() => setMainTab('quotes')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                mainTab === 'quotes' ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
              }`}
            >
              Devis &amp; Proforma ({quotes.length})
            </button>
          </div>
          {mainTab === 'sales' && (
            <>
              <button
                type="button"
                onClick={() => {
                  if (!activeTenant || !settings) return;
                  exportSalesHistoryExcel({
                    tenant: activeTenant,
                    settings,
                    sales: filtered,
                    saleItems: allItems,
                    filterLabel: dateFilter ? `Date : ${dateFilter}` : 'Historique filtré',
                  });
                  showToast('Export Excel réussi', `${filtered.length} vente(s) exportée(s) en Excel.`, 'success');
                }}
                title="Exporter les ventes affichées au format Excel (.xlsx)"
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/40 text-[#071F49] text-xs font-bold shadow-xs"
              >
                <FileSpreadsheet className="w-4 h-4 text-[#10B981]" />
                Excel
              </button>
              <button
                type="button"
                disabled={exportBusy}
                onClick={async () => {
                  if (!activeTenant || !settings) return;
                  setExportBusy(true);
                  try {
                    await exportSalesHistoryPdf({
                      tenant: activeTenant,
                      settings,
                      sales: filtered,
                      filterLabel: dateFilter ? `Date : ${dateFilter}` : 'Historique filtré',
                    });
                    showToast('Export PDF réussi', `${filtered.length} vente(s) exportée(s) en PDF.`, 'success');
                  } finally {
                    setExportBusy(false);
                  }
                }}
                title="Exporter les ventes affichées au format PDF"
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 hover:border-[#EF4444] hover:bg-red-50/40 text-[#071F49] text-xs font-bold shadow-xs disabled:opacity-60"
              >
                <FileDown className="w-4 h-4 text-[#EF4444]" />
                {exportBusy ? 'PDF...' : 'PDF'}
              </button>
            </>
          )}
          {mainTab === 'quotes' && (
            <button
              type="button"
              onClick={openNewQuoteModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
            >
              <Plus className="w-4 h-4" /> Nouveau Devis
            </button>
          )}
          <button
            type="button"
            onClick={() => setVerifyOpen(true)}
            title="Vérifier l'authenticité d'un reçu ou d'une facture via son QR Code ou numéro"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold"
          >
            <QrCode className="w-4 h-4 text-[#38BDF8]" />
            Vérifier QR
          </button>
        </div>
      </div>

      {mainTab === 'sales' ? (
        <>

      {/* Filters */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Rechercher par numéro de ticket, client ou caissier..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
          />
        </div>
        <div className="flex items-center gap-2 border border-slate-200 rounded-xl px-3 py-2">
          <Calendar className="w-4 h-4 text-slate-400" />
          <input
            type="date"
            aria-label="Filtrer les ventes par jour"
            title="Jour exact"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="text-xs font-semibold text-[#071F49] focus:outline-none"
          />
        </div>
        <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2">
          <span className="text-[11px] font-semibold text-slate-500">Du</span>
          <input
            type="date"
            aria-label="Date de début"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="text-xs font-semibold text-[#071F49] focus:outline-none"
          />
        </label>
        <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2">
          <span className="text-[11px] font-semibold text-slate-500">Au</span>
          <input
            type="date"
            aria-label="Date de fin"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="text-xs font-semibold text-[#071F49] focus:outline-none"
          />
        </label>
        <select
          value={cashierFilter}
          onChange={(e) => setCashierFilter(e.target.value)}
          aria-label="Filtrer par caissier"
          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-[#071F49]"
        >
          <option value="all">Tous les caissiers</option>
          {uniqueCashiers.map((cashier) => (
            <option key={cashier} value={cashier}>
              {cashier}
            </option>
          ))}
        </select>
        <select
          value={paymentFilter}
          onChange={(e) => setPaymentFilter(e.target.value)}
          aria-label="Filtrer par mode de paiement"
          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-[#071F49]"
        >
          <option value="all">Tous les paiements</option>
          {Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select
          value={syncFilter}
          onChange={(e) => setSyncFilter(e.target.value as 'all' | 'synced' | 'local')}
          aria-label="Filtrer par état de synchronisation"
          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-[#071F49]"
        >
          <option value="all">Tous les états</option>
          <option value="synced">Synchronisées</option>
          <option value="local">Locales uniquement</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | Sale['status'])}
          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-[#071F49]"
        >
          <option value="all">Tous les statuts</option>
          <option value="completed">Payées</option>
          <option value="partial">Partielles</option>
          <option value="cancelled">Annulées</option>
          <option value="refunded">Remboursées</option>
        </select>
        {(dateFilter || dateFrom || dateTo || search || statusFilter !== 'all' || cashierFilter !== 'all' || paymentFilter !== 'all' || syncFilter !== 'all') && (
          <button
            onClick={() => {
              setDateFilter('');
              setDateFrom('');
              setDateTo('');
              setSearch('');
              setStatusFilter('all');
              setCashierFilter('all');
              setPaymentFilter('all');
              setSyncFilter('all');
            }}
            title="Effacer tous les filtres de recherche"
            className="text-xs font-semibold text-[#0875F9] hover:underline"
          >
            Réinitialiser
          </button>
        )}
      </div>

      {/* Sales Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                <th className="py-3 px-4">N° Ticket</th>
                <th className="py-3 px-4">Date & Heure</th>
                <th className="py-3 px-4">Client</th>
                <th className="py-3 px-4">Caissier</th>
                <th className="py-3 px-4">Paiement</th>
                <th className="py-3 px-4 text-right">Total</th>
                <th className="py-3 px-4">Statut</th>
                <th className="py-3 px-4">Synchro</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    Aucune vente trouvée.
                  </td>
                </tr>
              ) : (
                filtered.map((s) => (
                  <tr
                    key={s.id}
                    data-table-sale-id={s.id}
                    className="hover:bg-slate-50/70 transition-colors"
                  >
                    <td className="py-3 px-4 font-mono font-bold text-[#071F49]">{s.sale_number}</td>
                    <td className="py-3 px-4 text-slate-600 tabular-nums">
                      {formatDateTime(s.created_at, settings?.date_format)}
                    </td>
                    <td className="py-3 px-4 font-medium text-[#071F49]">
                      {s.customer_name || 'Client comptoir'}
                    </td>
                    <td className="py-3 px-4 text-slate-600">{s.cashier_name}</td>
                    <td className="py-3 px-4 text-slate-600">
                      {PAYMENT_METHOD_LABELS[s.payment_method] || s.payment_method}
                    </td>
                    <td className="py-3 px-4 text-right font-extrabold text-[#071F49] tabular-nums">
                      <span>{formatCurrency(s.total, currency)}</span>
                      {s.status === 'partial' && s.total - s.paid_amount > 0.01 && (
                        <span className="block text-[10px] font-bold text-[#D97706]">
                          Reste : {formatCurrency(Math.max(0, s.total - s.paid_amount), currency)}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex flex-col items-start gap-1">
                        {statusBadge(s.status, s.payment_method)}
                        {saleReturns.some((r) => r.sale_id === s.id) && (
                          <span className="text-[10px] font-bold text-[#7042DB]">
                            Retour(s) : {saleReturns.filter((r) => r.sale_id === s.id).length}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      {s.synced ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Sync
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-600 font-semibold">
                          <Clock className="w-3.5 h-3.5" /> Local
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        {s.status === 'partial' && s.total - s.paid_amount > 0.01 && (
                          <button
                            onClick={() => openSettleModal(s)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-[#10B981] hover:bg-emerald-100 text-[11px] font-bold"
                            title="Encaisser le solde ou un acompte sur cette vente"
                          >
                            <Wallet className="w-3.5 h-3.5" /> Solde
                          </button>
                        )}
                        <button
                          onClick={() => setSelectedSale(s)}
                          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#0875F9]"
                          title="Détails"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => openReceipt(s)}
                          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#071F49]"
                          title="Réimprimer ticket"
                        >
                          <Printer className="w-4 h-4" />
                        </button>
                        {(s.status === 'completed' || s.status === 'partial') && hasPermission('sales.refund') && (
                          <button
                            onClick={() => {
                              if (onOpenReturn) {
                                onOpenReturn(s.sale_number);
                                return;
                              }
                              setVoidError(null);
                              setVoidTarget({ sale: s, action: 'refunded' });
                            }}
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-purple-50 hover:text-[#7042DB]"
                            title="Retour ou échange marchandise"
                          >
                            <RotateCcw className="w-4 h-4" />
                          </button>
                        )}
                        {(s.status === 'completed' || s.status === 'partial') && hasPermission('sales.void') && (
                          <button
                            onClick={() => {
                              setVoidError(null);
                              setVoidTarget({ sale: s, action: 'cancelled' });
                            }}
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-red-50 hover:text-[#EF4444]"
                            title="Annuler la vente"
                          >
                            <XCircle className="w-4 h-4" />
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
        </>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
              <p className="text-xs text-slate-500">Total Devis Proforma</p>
              <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">{quoteStats.total}</p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
              <p className="text-xs text-slate-500">Devis en cours</p>
              <p className="text-xl font-extrabold text-[#0875F9] tabular-nums mt-1">{quoteStats.openCount}</p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
              <p className="text-xs text-slate-500">Convertis en vente</p>
              <p className="text-xl font-extrabold text-[#10B981] tabular-nums mt-1">{quoteStats.convertedCount}</p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
              <p className="text-xs text-slate-500">Pipeline potentiel TTC</p>
              <p className="text-xl font-extrabold text-[#7042DB] tabular-nums mt-1">
                {formatCurrency(quoteStats.potential, currency)}
              </p>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Rechercher par numéro de devis ou client..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
            <select
              value={quoteStatusFilter}
              onChange={(e) => setQuoteStatusFilter(e.target.value as 'all' | QuoteStatus)}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-[#071F49]"
            >
              <option value="all">Tous les statuts</option>
              <option value="draft">Brouillon</option>
              <option value="sent">Envoyé</option>
              <option value="accepted">Accepté</option>
              <option value="converted">Converti en vente</option>
              <option value="expired">Expiré</option>
              <option value="cancelled">Annulé</option>
            </select>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-3 px-4">N° Devis</th>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Client</th>
                    <th className="py-3 px-4">Validité</th>
                    <th className="py-3 px-3 text-right">Total TTC</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredQuotes.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        Aucun devis proforma trouvé. Créez un devis depuis ce module ou directement depuis le panier POS.
                      </td>
                    </tr>
                  ) : (
                    filteredQuotes.map((q) => (
                      <tr key={q.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono font-bold text-[#071F49]">{q.quote_number}</td>
                        <td className="py-3 px-4 text-slate-500 tabular-nums">
                          {formatDateTime(q.created_at, settings?.date_format)}
                        </td>
                        <td className="py-3 px-4 font-semibold text-[#071F49]">
                          {q.customer_name || 'Client comptoir'}
                        </td>
                        <td className="py-3 px-4 text-slate-500 tabular-nums">
                          {q.valid_until ? formatDate(q.valid_until, settings?.date_format) : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-extrabold tabular-nums text-[#071F49]">
                          {formatCurrency(q.total, currency)}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                              q.status === 'converted'
                                ? 'bg-emerald-50 text-[#10B981]'
                                : q.status === 'accepted'
                                  ? 'bg-blue-50 text-[#0875F9]'
                                  : q.status === 'cancelled' || q.status === 'expired'
                                    ? 'bg-red-50 text-[#EF4444]'
                                    : 'bg-amber-50 text-[#D97706]'
                            }`}
                          >
                            {QUOTE_STATUS_LABELS[q.status]}
                          </span>
                          {q.converted_sale_number && (
                            <span className="block text-[10px] font-mono text-slate-400 mt-0.5">
                              → {q.converted_sale_number}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              onClick={() => setInspectQuote(q)}
                              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                              title="Détails du devis"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {activeTenant && settings && (
                              <>
                                <button
                                  onClick={() => printQuote({ tenant: activeTenant, settings, quote: q })}
                                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                                  title="Imprimer le devis A4"
                                >
                                  <Printer className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() => exportQuotePdf({ tenant: activeTenant, settings, quote: q })}
                                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                                  title="Télécharger PDF A4"
                                >
                                  <FileDown className="w-4 h-4" />
                                </button>
                              </>
                            )}
                            {q.status !== 'converted' && q.status !== 'cancelled' && (
                              <button
                                onClick={() => handleConvertQuoteToPos(q)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white font-bold"
                                title="Charger ce devis dans la caisse POS pour encaissement"
                              >
                                <ShoppingCart className="w-3.5 h-3.5" /> Convertir POS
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

      {/* Sale Details Modal */}
      <Modal
        isOpen={Boolean(selectedSale)}
        onClose={() => setSelectedSale(null)}
        title={`Détails de la vente ${selectedSale?.sale_number || ''}`}
      >
        {selectedSale && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-[13px] bg-slate-50 p-4 rounded-xl border border-slate-300">
              <div>
                <span className="text-xs font-semibold text-slate-700">Date :</span>
                <p className="font-bold text-[#071F49]">{formatDateTime(selectedSale.created_at)}</p>
              </div>
              <div>
                <span className="text-xs font-semibold text-slate-700">Caissier :</span>
                <p className="font-bold text-[#071F49]">{selectedSale.cashier_name}</p>
              </div>
              <div>
                <span className="text-xs font-semibold text-slate-700">Client :</span>
                <p className="font-bold text-[#071F49]">{selectedSale.customer_name || 'Client comptoir'}</p>
              </div>
              <div>
                <span className="text-xs font-semibold text-slate-700">Statut :</span>
                <div className="mt-0.5">{statusBadge(selectedSale.status, selectedSale.payment_method)}</div>
              </div>
            </div>

            <div className="border rounded-xl overflow-hidden border-slate-300">
              <table className="w-full text-[13px]">
                <thead className="bg-slate-100 border-b border-slate-300 text-xs font-bold text-[#071F49]">
                  <tr>
                    <th className="py-2.5 px-3 text-left">Produit</th>
                    <th className="py-2.5 px-3 text-center">Qté</th>
                    <th className="py-2.5 px-3 text-right">P.U.</th>
                    <th className="py-2.5 px-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {allItems
                    .filter((i) => i.sale_id === selectedSale.id)
                    .map((item) => (
                      <tr key={item.id}>
                        <td className="py-2.5 px-3 font-semibold text-[#071F49]">{item.product_name}</td>
                        <td className="py-2.5 px-3 text-center tabular-nums font-semibold">{item.quantity}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-medium">
                          {formatCurrency(item.unit_price, currency)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold tabular-nums text-[#071F49]">
                          {formatCurrency(item.line_total, currency)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap justify-between items-center gap-3 pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => {
                    const s = selectedSale;
                    setSelectedSale(null);
                    openReceipt(s);
                  }}
                  title="Ouvrir l'aperçu du ticket et imprimer ou exporter en PDF"
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
                >
                  <Printer className="w-4 h-4" />
                  Aperçu & Impression Ticket
                </button>
                {selectedSale.status === 'partial' && selectedSale.total - selectedSale.paid_amount > 0.01 && (
                  <button
                    onClick={() => openSettleModal(selectedSale)}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold"
                  >
                    <Wallet className="w-4 h-4" />
                    Encaisser solde ({formatCurrency(Math.max(0, selectedSale.total - selectedSale.paid_amount), currency)})
                  </button>
                )}
              </div>
              <div className="text-right">
                <span className="text-xs text-slate-500">Total TTC : </span>
                <span className="text-lg font-extrabold text-[#071F49] tabular-nums">
                  {formatCurrency(selectedSale.total, currency)}
                </span>
                {selectedSale.status === 'partial' && selectedSale.total - selectedSale.paid_amount > 0.01 && (
                  <p className="text-[11px] font-bold text-[#D97706] tabular-nums">
                    Payé : {formatCurrency(selectedSale.paid_amount, currency)} · Reste :{' '}
                    {formatCurrency(Math.max(0, selectedSale.total - selectedSale.paid_amount), currency)}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Partial / Credit Balance Collection Modal */}
      <Modal
        isOpen={Boolean(settleTarget)}
        onClose={() => setSettleTarget(null)}
        title="Encaisser un solde / règlement partiel"
        subtitle={
          settleTarget
            ? `Facture ${settleTarget.sale_number} · Reste dû : ${formatCurrency(
                Math.max(0, settleTarget.total - settleTarget.paid_amount),
                currency
              )}`
            : undefined
        }
        size="sm"
      >
        {settleTarget && (
          <form onSubmit={handleConfirmSettle} className="space-y-4">
            <div className="grid grid-cols-2 gap-3 bg-slate-50 rounded-xl p-3 border border-slate-200 text-xs">
              <div>
                <span className="text-slate-500">Total facture</span>
                <p className="font-extrabold text-[#071F49] tabular-nums">
                  {formatCurrency(settleTarget.total, currency)}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Déjà encaissé</span>
                <p className="font-extrabold text-[#10B981] tabular-nums">
                  {formatCurrency(settleTarget.paid_amount, currency)}
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Montant à encaisser ({currency}) <RequiredMark />
              </label>
              <input
                type="number"
                required
                min="0.01"
                max={Math.max(0.01, Math.round((settleTarget.total - settleTarget.paid_amount) * 100) / 100)}
                step="0.01"
                value={settleAmount}
                onChange={(e) => setSettleAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Mode de règlement
              </label>
              <select
                value={settleMethod}
                onChange={(e) =>
                  setSettleMethod(e.target.value as 'cash' | 'card' | 'mobile_money')
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold bg-white"
              >
                <option value="cash">Espèces</option>
                <option value="card">Carte Bancaire</option>
                <option value="mobile_money">MonCash / NatCash</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Référence paiement (optionnel)
              </label>
              <input
                type="text"
                value={settleRef}
                onChange={(e) => setSettleRef(e.target.value)}
                placeholder="Ex : Reçu MonCash #8421..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            {settleError && (
              <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                {settleError}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSettleTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={settling}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-60 text-white text-xs font-bold"
              >
                <Wallet className="w-3.5 h-3.5" />
                {settling ? 'Enregistrement...' : 'Valider l’encaissement'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Void / Refund Confirmation Modal */}
      <Modal
        isOpen={Boolean(voidTarget)}
        onClose={() => setVoidTarget(null)}
        title={voidTarget?.action === 'cancelled' ? 'Annulation contrôlée' : 'Retour de marchandise'}
        subtitle={`Ticket ${voidTarget?.sale.sale_number} · Le stock sera automatiquement réintégré.`}
        size="sm"
      >
        <form noValidate onSubmit={handleConfirmVoid} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Motif obligatoire (journalisé dans l&apos;audit) <RequiredMark />
            </label>
            <textarea
              required
              rows={3}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Ex : Erreur de caisse / Article retourné par le client..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
            />
          </div>
          {voidError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {voidError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setVoidTarget(null)}
              title="Annuler l'opération"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              title="Confirmer l'annulation ou le retour de marchandise"
              className="px-4 py-2 rounded-xl bg-[#EF4444] text-white text-xs font-bold"
            >
              Confirmer l&apos;opération
            </button>
          </div>
        </form>
      </Modal>

      {activeTenant && settings && (
        <ThermalReceiptModal
          isOpen={Boolean(receiptSale)}
          onClose={() => setReceiptSale(null)}
          tenant={activeTenant}
          settings={settings}
          sale={receiptSale?.sale || null}
          items={receiptSale?.items || []}
          payments={receiptSale?.payments || []}
        />
      )}

      <ReceiptVerifierModal
        isOpen={verifyOpen}
        onClose={() => setVerifyOpen(false)}
      />

      {/* Create Quote Modal */}
      <Modal
        isOpen={newQuoteOpen}
        onClose={() => setNewQuoteOpen(false)}
        title="Nouveau Devis / Facture Proforma"
        size="lg"
      >
        <form onSubmit={handleCreateQuote} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Client</label>
              <div className="flex items-center gap-1.5">
                <select
                  value={qCustomerId}
                  onChange={(e) => setQCustomerId(e.target.value)}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white font-semibold"
                >
                  <option value="">Client comptoir</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.full_name}
                    </option>
                  ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickCustomerOpen(true)}
                  title="Ajouter un nouveau client sans fermer le devis"
                  label="+"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Valable jusqu&apos;au</label>
              <input
                type="date"
                value={qValidUntil}
                onChange={(e) => setQValidUntil(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Remise ({currency})</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={qDiscount}
                onChange={(e) => setQDiscount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs tabular-nums font-bold"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#071F49]">Lignes du devis</span>
              <button
                type="button"
                onClick={() =>
                  setQLines((prev) => [...prev, { productId: products[0]?.id || '', quantity: '1' }])
                }
                className="text-xs font-bold text-[#0875F9] hover:underline"
              >
                + Ajouter un article
              </button>
            </div>
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {qLines.map((line, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <select
                    value={line.productId}
                    onChange={(e) =>
                      setQLines((prev) =>
                        prev.map((row, k) => (k === idx ? { ...row, productId: e.target.value } : row))
                      )
                    }
                    className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} — {formatCurrency(p.sale_price, currency)}
                      </option>
                    ))}
                  </select>
                  <QuickAddFkButton
                    onClick={() => setQuickProductLineIdx(idx)}
                    title="Créer un nouveau produit sans fermer ce devis"
                    label="+"
                  />
                  <input
                    type="number"
                    min="1"
                    value={line.quantity}
                    onChange={(e) =>
                      setQLines((prev) =>
                        prev.map((row, k) => (k === idx ? { ...row, quantity: e.target.value } : row))
                      )
                    }
                    className="w-24 rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold tabular-nums text-right"
                  />
                  {qLines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setQLines((prev) => prev.filter((_, k) => k !== idx))}
                      className="p-2 text-slate-400 hover:text-[#EF4444]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Conditions / Notes</label>
            <input
              type="text"
              value={qNotes}
              onChange={(e) => setQNotes(e.target.value)}
              placeholder="Ex : Validité 15 jours, livraison sous 48h..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          {qError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {qError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setNewQuoteOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              <FileText className="w-3.5 h-3.5" /> Enregistrer le devis
            </button>
          </div>
        </form>
      </Modal>

      {/* Inspect Quote Modal */}
      <Modal
        isOpen={Boolean(inspectQuote)}
        onClose={() => setInspectQuote(null)}
        title={`Devis ${inspectQuote?.quote_number || ''}`}
        size="md"
      >
        {inspectQuote && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-3.5 rounded-xl border border-slate-200">
              <div>
                <span className="text-slate-500">Client :</span>
                <p className="font-bold text-[#071F49]">{inspectQuote.customer_name || 'Client comptoir'}</p>
              </div>
              <div>
                <span className="text-slate-500">Statut :</span>
                <p className="font-bold text-[#0875F9]">{QUOTE_STATUS_LABELS[inspectQuote.status]}</p>
              </div>
            </div>
            <div className="border rounded-xl overflow-hidden border-slate-200">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3 text-left">Produit</th>
                    <th className="py-2 px-3 text-center">Qté</th>
                    <th className="py-2 px-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inspectQuote.items.map((item, idx) => (
                    <tr key={idx}>
                      <td className="py-2 px-3 font-semibold">{item.product_name}</td>
                      <td className="py-2 px-3 text-center tabular-nums">{item.quantity}</td>
                      <td className="py-2 px-3 text-right font-bold tabular-nums">
                        {formatCurrency(item.line_total, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <div className="flex flex-wrap gap-1.5">
                {inspectQuote.status !== 'converted' && inspectQuote.status !== 'cancelled' && (
                  <>
                    <button
                      onClick={async () => {
                        const updated = await updateQuoteStatus({
                          tenantId: activeTenantId,
                          quoteId: inspectQuote.id,
                          status: 'accepted',
                        });
                        setInspectQuote(updated);
                        showToast('Devis accepté', `${updated.quote_number} marqué accepté.`, 'success');
                      }}
                      className="px-3 py-1.5 rounded-xl bg-blue-50 text-[#0875F9] text-xs font-bold"
                    >
                      Marquer accepté
                    </button>
                    <button
                      onClick={() => {
                        const target = inspectQuote;
                        setInspectQuote(null);
                        handleConvertQuoteToPos(target);
                      }}
                      className="px-3 py-1.5 rounded-xl bg-[#10B981] text-white text-xs font-bold"
                    >
                      Convertir au POS
                    </button>
                  </>
                )}
              </div>
              <span className="text-base font-extrabold text-[#071F49] tabular-nums">
                {formatCurrency(inspectQuote.total, currency)}
              </span>
            </div>
          </div>
        )}
      </Modal>

      <QuickCustomerModal
        isOpen={quickCustomerOpen}
        onClose={() => setQuickCustomerOpen(false)}
        onCreated={(c) => setQCustomerId(c.id)}
      />
      <QuickProductModal
        isOpen={quickProductLineIdx !== null}
        onClose={() => setQuickProductLineIdx(null)}
        onCreated={(prod) => {
          if (quickProductLineIdx === null) return;
          const idx = quickProductLineIdx;
          setQLines((prev) =>
            prev.map((row, k) => (k === idx ? { ...row, productId: prod.id } : row))
          );
        }}
      />
    </div>
  );
};
