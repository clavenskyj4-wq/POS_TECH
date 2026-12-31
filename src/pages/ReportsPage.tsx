import React, { useMemo, useState } from 'react';
import {
  ArrowDownToLine,
  Award,
  CalendarRange,
  Clock,
  DollarSign,
  FileDown,
  FileSpreadsheet,
  Layers,
  Package,
  Percent,
  Printer,
  Receipt,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useTheme } from '../contexts/ThemeContext';
import {
  computeBiReportData,
  exportAccountingJournalCsv,
  exportFinancialReportPdf,
  printSimpleSalesReportTicket,
  exportSalesReportExcel,
} from '../services/reportService';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { formatCurrency } from '../utils/formatters';

type ReportPeriod = 'daily' | 'weekly' | 'monthly' | 'annual' | 'custom';
type BiTab = 'pnl' | 'products' | 'cashiers' | 'tax_aged' | 'abc_hourly';

const PERIOD_NAMES: Record<ReportPeriod, string> = {
  daily: 'Journalier',
  weekly: 'Hebdomadaire',
  monthly: 'Mensuel',
  annual: 'Annuel',
  custom: 'Personnalisé',
};

export const ReportsPage: React.FC = () => {
  const { activeTenant, activeTenantId, settings } = useTenant();
  const { isDark } = useTheme();
  const [period, setPeriod] = useState<ReportPeriod>('monthly');
  const [biTab, setBiTab] = useState<BiTab>('pnl');
  const [customFrom, setCustomFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [cashierFilter, setCashierFilter] = useState('all');
  const [paymentFilter, setPaymentFilter] = useState('all');

  const sales =
    useLiveQuery(() => db.sales.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const saleItems =
    useLiveQuery(() => db.saleItems.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const saleReturns =
    useLiveQuery(() => db.saleReturns.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const products =
    useLiveQuery(() => db.products.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const categories =
    useLiveQuery(() => db.categories.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const expenses =
    useLiveQuery(() => db.expenses.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const customers =
    useLiveQuery(() => db.customers.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const suppliers =
    useLiveQuery(() => db.suppliers.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const loyaltyTransactions =
    useLiveQuery(
      () => db.loyaltyTransactions.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];
  const mobileMoneyTransactions =
    useLiveQuery(
      () => db.mobileMoneyTransactions.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];

  const currency = settings?.currency || DEFAULT_CURRENCY;

  const uniqueCashiers = useMemo(() => {
    const set = new Set<string>();
    for (const s of sales) {
      if (s.cashier_name) set.add(s.cashier_name);
    }
    return Array.from(set).sort();
  }, [sales]);

  const dateBounds = useMemo(() => {
    const now = new Date();
    let start: Date;
    let end: Date = new Date(now);
    end.setHours(23, 59, 59, 999);

    if (period === 'custom') {
      start = customFrom ? new Date(`${customFrom}T00:00:00`) : new Date(now.getFullYear(), now.getMonth(), 1);
      end = customTo ? new Date(`${customTo}T23:59:59.999`) : end;
    } else {
      start = new Date(now);
      if (period === 'daily') start.setHours(0, 0, 0, 0);
      else if (period === 'weekly') {
        start.setDate(now.getDate() - 7);
        start.setHours(0, 0, 0, 0);
      } else if (period === 'monthly') {
        start.setDate(now.getDate() - 30);
        start.setHours(0, 0, 0, 0);
      } else {
        start.setFullYear(now.getFullYear() - 1);
        start.setHours(0, 0, 0, 0);
      }
    }
    return {
      startMs: start.getTime(),
      endMs: end.getTime(),
      startDateStr: start.toISOString().slice(0, 10),
      endDateStr: end.toISOString().slice(0, 10),
    };
  }, [period, customFrom, customTo]);

  const mobileMoneySummary = useMemo(() => {
    const opening = settings?.mobile_money_opening_balances || {};
    const completed = mobileMoneyTransactions.filter((transaction) => transaction.status === 'completed');
    const balanceFor = (provider: 'moncash' | 'natcash') =>
      (opening[provider] || 0) +
      completed
        .filter((transaction) => transaction.provider === provider)
        .reduce((balance, transaction) => {
          if (transaction.tx_type === 'deposit') return balance + transaction.total_amount;
          if (transaction.tx_type === 'withdrawal') return balance - transaction.total_amount;
          if (transaction.balance_direction === 'in') return balance + transaction.total_amount;
          if (transaction.balance_direction === 'out') return balance - transaction.total_amount;
          return balance;
        }, 0);
    const inPeriod = completed.filter((transaction) => {
      const timestamp = new Date(transaction.created_at).getTime();
      return timestamp >= dateBounds.startMs && timestamp <= dateBounds.endMs;
    });
    const periodNet = inPeriod.reduce((total, transaction) => {
      if (transaction.tx_type === 'deposit') return total + transaction.total_amount;
      if (transaction.tx_type === 'withdrawal') return total - transaction.total_amount;
      if (transaction.balance_direction === 'in') return total + transaction.total_amount;
      if (transaction.balance_direction === 'out') return total - transaction.total_amount;
      return total;
    }, 0);
    return {
      moncashBalance: balanceFor('moncash'),
      natcashBalance: balanceFor('natcash'),
      periodNet,
      periodCount: inPeriod.length,
    };
  }, [mobileMoneyTransactions, settings?.mobile_money_opening_balances, dateBounds]);

  const periodLabel = useMemo(() => {
    if (period === 'custom') {
      return `${customFrom || '—'} au ${customTo || '—'}`;
    }
    return PERIOD_NAMES[period];
  }, [period, customFrom, customTo]);

  const { activeSales, refundedSales, inRangeReturns, inRangeExpenses, inRangeLoyalty } = useMemo(() => {
    const matchSaleFilters = (s: (typeof sales)[number]) => {
      const t = new Date(s.created_at).getTime();
      if (t < dateBounds.startMs || t > dateBounds.endMs) return false;
      if (cashierFilter !== 'all' && s.cashier_name !== cashierFilter) return false;
      if (paymentFilter !== 'all' && s.payment_method !== paymentFilter) return false;
      return true;
    };

    const inRange = sales.filter(matchSaleFilters);
    const active = inRange.filter((s) => s.status !== 'cancelled' && s.status !== 'refunded');
    const refunded = inRange.filter((s) => s.status === 'refunded');

    const returns = saleReturns.filter((r) => {
      const t = new Date(r.created_at).getTime();
      return t >= dateBounds.startMs && t <= dateBounds.endMs;
    });

    const exp = expenses.filter((e) => {
      const d = (e.expense_date || e.created_at.slice(0, 10)).slice(0, 10);
      return d >= dateBounds.startDateStr && d <= dateBounds.endDateStr;
    });

    const loy = loyaltyTransactions.filter((lt) => {
      const t = new Date(lt.created_at).getTime();
      return t >= dateBounds.startMs && t <= dateBounds.endMs;
    });

    return {
      activeSales: active,
      refundedSales: refunded,
      inRangeReturns: returns,
      inRangeExpenses: exp,
      inRangeLoyalty: loy,
    };
  }, [sales, saleReturns, expenses, loyaltyTransactions, dateBounds, cashierFilter, paymentFilter]);

  const biData = useMemo(
    () =>
      computeBiReportData({
        activeSales,
        refundedOrReturnedSales: refundedSales,
        saleReturns: inRangeReturns,
        saleItems,
        products,
        categories,
        expensesInRange: inRangeExpenses,
        customers,
        suppliers,
        loyaltyTransactions: inRangeLoyalty,
        allSales: sales,
      }),
    [
      activeSales,
      refundedSales,
      inRangeReturns,
      saleItems,
      products,
      categories,
      inRangeExpenses,
      customers,
      suppliers,
      inRangeLoyalty,
      sales,
    ]
  );

  const chartSeries = useMemo(() => {
    const byDate = new Map<string, { revenue: number; cost: number }>();
    const saleMap = new Map(activeSales.map((s) => [s.id, s]));
    activeSales.forEach((s) => {
      const key = s.created_at.slice(0, 10);
      const cur = byDate.get(key) || { revenue: 0, cost: 0 };
      cur.revenue += s.total;
      byDate.set(key, cur);
    });
    saleItems.forEach((si) => {
      const s = saleMap.get(si.sale_id);
      if (!s) return;
      const key = s.created_at.slice(0, 10);
      const cur = byDate.get(key) || { revenue: 0, cost: 0 };
      cur.cost += si.unit_cost * si.quantity;
      byDate.set(key, cur);
    });
    return Array.from(byDate.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, val]) => ({
        date: date.slice(5),
        Ventes: Math.round(val.revenue * 100) / 100,
        Marge: Math.round((val.revenue - val.cost) * 100) / 100,
      }));
  }, [activeSales, saleItems]);

  const handleExportPdf = async () => {
    if (!activeTenant || !settings) return;
    await exportFinancialReportPdf({
      tenant: activeTenant,
      settings,
      periodLabel,
      totalRevenue: biData.pnl.netSalesTTC,
      totalCost: biData.pnl.cogs,
      totalExpenses: biData.pnl.expensesTotal,
      netProfit: biData.pnl.netProfit,
      transactionCount: biData.pnl.transactionCount,
      stockValue: biData.pnl.stockValueCost,
      sales: activeSales,
      biData,
    });
  };

  const handleExportExcel = () => {
    if (!activeTenant || !settings) return;
    exportSalesReportExcel({
      tenant: activeTenant,
      settings,
      sales: activeSales,
      products,
      expenses: inRangeExpenses,
      periodLabel,
      biData,
      loyaltyTransactions: inRangeLoyalty,
    });
  };

  const handleExportAccountingCsv = () => {
    if (!activeTenant || !settings) return;
    exportAccountingJournalCsv({
      tenant: activeTenant,
      settings,
      sales: activeSales,
      expenses: inRangeExpenses,
      periodLabel,
    });
  };

  const handlePrintSimpleTicket = async () => {
    if (!activeTenant || !settings) return;
    await printSimpleSalesReportTicket({
      tenant: activeTenant,
      settings,
      periodLabel,
      sales: activeSales,
      saleItems,
    });
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      {/* Header & Actions */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Rapports BI, P&amp;L &amp; Fiscalité</h1>
          <p className="text-sm text-slate-500">
            Compte de résultat (P&amp;L), TVA collectée, rentabilité produits/caissiers, balance âgée et exports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap bg-white p-1 rounded-xl border border-slate-200">
            {(Object.keys(PERIOD_NAMES) as ReportPeriod[]).map((p) => (
              <button
                key={p}
                title={`Afficher le rapport ${PERIOD_NAMES[p].toLowerCase()}`}
                onClick={() => setPeriod(p)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  period === p ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
                }`}
              >
                {PERIOD_NAMES[p]}
              </button>
            ))}
          </div>

          <button
            onClick={() => void handlePrintSimpleTicket()}
            title="Imprimer un ticket simple avec les produits vendus, le caissier et le total"
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#10B981] text-white text-xs font-bold hover:bg-[#059669]"
          >
            <Printer className="w-4 h-4" /> Ticket simple
          </button>
          <button
            onClick={handleExportPdf}
            title="Exporter le bilan financier BI complet au format PDF A4"
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#071F49] text-white text-xs font-bold hover:bg-[#0B2A63]"
          >
            <FileDown className="w-4 h-4" /> Export PDF BI
          </button>
          <button
            onClick={handleExportExcel}
            title="Exporter les feuilles P&L, ventes, rentabilité, balance âgée, ABC et stocks vers Excel"
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#10B981] text-white text-xs font-bold hover:bg-[#059669]"
          >
            <FileSpreadsheet className="w-4 h-4" /> Export Excel Multi-Feuilles
          </button>
          <button
            onClick={handleExportAccountingCsv}
            title="Exporter le journal comptable (écritures ventes, TVA et dépenses) au format CSV"
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
          >
            <FileSpreadsheet className="w-4 h-4" /> Export Comptable CSV
          </button>
        </div>
      </div>

      {/* Filters Row */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 flex flex-wrap items-center gap-3">
        {period === 'custom' && (
          <div className="flex flex-wrap items-center gap-2">
            <CalendarRange className="w-4 h-4 text-[#0875F9]" />
            <input
              type="date"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-[#071F49]"
            />
            <span className="text-xs text-slate-400">au</span>
            <input
              type="date"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-[#071F49]"
            />
          </div>
        )}

        <div className="flex items-center gap-2">
          <UserCheck className="w-4 h-4 text-slate-400" />
          <select
            value={cashierFilter}
            onChange={(e) => setCashierFilter(e.target.value)}
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-[#071F49]"
          >
            <option value="all">Tous les caissiers</option>
            {uniqueCashiers.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <Receipt className="w-4 h-4 text-slate-400" />
          <select
            value={paymentFilter}
            onChange={(e) => setPaymentFilter(e.target.value)}
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-[#071F49]"
          >
            <option value="all">Tous modes de paiement</option>
            <option value="cash">Espèces</option>
            <option value="card">Carte Bancaire</option>
            <option value="mobile_money">MonCash / NatCash</option>
            <option value="credit">Crédit Client</option>
            <option value="store_credit">Avoir Client</option>
            <option value="mixed">Paiement Mixte</option>
          </select>
        </div>

        <div className="ml-auto flex flex-wrap bg-slate-100 p-1 rounded-xl gap-0.5">
          {[
            { id: 'pnl', label: 'Synthèse P&L' },
            { id: 'products', label: 'Produits & Catégories' },
            { id: 'cashiers', label: 'Caissiers & Paiements' },
            { id: 'tax_aged', label: 'TVA & Balance Âgée' },
            { id: 'abc_hourly', label: 'ABC & Heures de Pointe' },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setBiTab(t.id as BiTab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                biTab === t.id ? 'bg-white text-[#071F49] shadow-xs' : 'text-slate-600 hover:text-[#071F49]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Top Financial KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <TrendingUp className="w-4 h-4 text-[#0875F9]" /> CA Net TTC
          </div>
          <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">
            {formatCurrency(biData.pnl.netSalesTTC, currency)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            {biData.pnl.transactionCount} ventes · Panier moy. {formatCurrency(biData.pnl.avgTicket, currency)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Percent className="w-4 h-4 text-[#7042DB]" /> Marge Brute HT
          </div>
          <p className="text-xl font-extrabold text-[#7042DB] tabular-nums mt-1">
            {formatCurrency(biData.pnl.grossProfit, currency)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            Taux de marge : <strong>{biData.pnl.grossMarginPct.toFixed(1)}%</strong>
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <DollarSign className="w-4 h-4 text-[#10B981]" /> Résultat Net Estimé
          </div>
          <p
            className={`text-xl font-extrabold tabular-nums mt-1 ${
              biData.pnl.netProfit >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
            }`}
          >
            {formatCurrency(biData.pnl.netProfit, currency)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            Dépenses : {formatCurrency(biData.pnl.expensesTotal, currency)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Receipt className="w-4 h-4 text-[#D97706]" /> TVA Collectée
          </div>
          <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">
            {formatCurrency(biData.pnl.taxCollected, currency)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            Base HT : {formatCurrency(biData.pnl.netSalesHT, currency)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Package className="w-4 h-4 text-[#0875F9]" /> Stock (Coût)
          </div>
          <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">
            {formatCurrency(biData.pnl.stockValueCost, currency)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            Vente pot. : {formatCurrency(biData.pnl.stockRetailValue, currency)}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <Wallet className="h-4 w-4 text-[#0875F9]" /> Solde MonCash
          </div>
          <p className="mt-2 text-xl font-extrabold tabular-nums text-[#071F49]">
            {formatCurrency(mobileMoneySummary.moncashBalance, currency)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <Wallet className="h-4 w-4 text-[#0875F9]" /> Solde NatCash
          </div>
          <p className="mt-2 text-xl font-extrabold tabular-nums text-[#071F49]">
            {formatCurrency(mobileMoneySummary.natcashBalance, currency)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <ArrowDownToLine className="h-4 w-4 text-[#10B981]" /> Flux mobile sur la période
          </div>
          <p className="mt-2 text-xl font-extrabold tabular-nums text-[#071F49]">
            {formatCurrency(mobileMoneySummary.periodNet, currency)}
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            {mobileMoneySummary.periodCount} opération(s) comptabilisée(s)
          </p>
        </div>
      </div>

      {/* TAB 1: SYNTHÈSE P&L */}
      {biTab === 'pnl' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
            <h2 className="text-base font-bold text-[#071F49] mb-4">
              Évolution Ventes &amp; Marges Brutes ({periodLabel})
            </h2>
            <div className="h-[310px]">
              <ResponsiveContainer width="100%" height={310}>
                <BarChart data={chartSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#24334D' : '#E2E8F0'} vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: isDark ? '#94A3B8' : '#64748B' }} />
                  <YAxis tick={{ fontSize: 11, fill: isDark ? '#94A3B8' : '#64748B' }} />
                  <Tooltip
                    formatter={(value) => formatCurrency(Number(value), currency)}
                    contentStyle={{
                      backgroundColor: isDark ? '#111B2E' : '#FFFFFF',
                      color: isDark ? '#F1F5F9' : '#071F49',
                      borderRadius: '12px',
                      border: `1px solid ${isDark ? '#24334D' : '#E2E8F0'}`,
                    }}
                  />
                  <Bar dataKey="Ventes" fill="#0875F9" radius={[6, 6, 0, 0]} />
                  <Bar dataKey="Marge" fill="#10B981" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-3">
            <h2 className="text-base font-bold text-[#071F49]">Compte de Résultat (P&amp;L)</h2>
            <div className="divide-y divide-slate-100 text-xs">
              {[
                { label: 'Ventes brutes HT', val: biData.pnl.grossSalesHT, cls: 'text-[#071F49]' },
                { label: 'Remises manuelles', val: -biData.pnl.manualDiscounts, cls: 'text-amber-600' },
                { label: 'Remises promotions', val: -biData.pnl.promoDiscounts, cls: 'text-amber-600' },
                { label: 'Remises fidélité', val: -biData.pnl.loyaltyDiscounts, cls: 'text-amber-600' },
                { label: 'Chiffre d’affaires net HT', val: biData.pnl.netSalesHT, cls: 'font-bold text-[#071F49]' },
                { label: 'Coût des marchandises (COGS)', val: -biData.pnl.cogs, cls: 'text-slate-600' },
                { label: 'Marge brute HT', val: biData.pnl.grossProfit, cls: 'font-bold text-[#0875F9]' },
                { label: 'Dépenses d’exploitation', val: -biData.pnl.expensesTotal, cls: 'text-[#EF4444]' },
                {
                  label: 'Résultat net estimé',
                  val: biData.pnl.netProfit,
                  cls: `font-extrabold text-sm ${biData.pnl.netProfit >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}`,
                },
              ].map((row) => (
                <div key={row.label} className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600">{row.label}</span>
                  <span className={`tabular-nums font-semibold ${row.cls}`}>
                    {formatCurrency(row.val, currency)}
                  </span>
                </div>
              ))}
            </div>

            <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200/80 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 font-bold text-amber-800">
                <Award className="w-4 h-4" /> Fidélité Clients
              </div>
              <div className="text-right tabular-nums text-amber-900">
                <span className="font-extrabold">+{biData.loyaltyStats.earnedPoints}</span> / -
                {biData.loyaltyStats.redeemedPoints} pts
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PRODUITS & CATÉGORIES */}
      {biTab === 'products' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#0875F9]" />
              <h2 className="text-sm font-extrabold text-[#071F49]">Rentabilité par Catégorie</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-2.5 px-4">Catégorie</th>
                    <th className="py-2.5 px-3 text-right">Qté</th>
                    <th className="py-2.5 px-3 text-right">CA</th>
                    <th className="py-2.5 px-3 text-right">Marge</th>
                    <th className="py-2.5 px-4 text-right">%</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {biData.categories.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">
                        Aucune vente sur la période sélectionnée.
                      </td>
                    </tr>
                  ) : (
                    biData.categories.map((c) => (
                      <tr key={c.categoryId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-bold text-[#071F49]">{c.categoryName}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{c.qtySold}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold">
                          {formatCurrency(c.revenue, currency)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-[#10B981]">
                          {formatCurrency(c.margin, currency)}
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums text-slate-600">
                          {c.marginPct.toFixed(1)}%
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center gap-2">
              <Package className="w-4 h-4 text-[#7042DB]" />
              <h2 className="text-sm font-extrabold text-[#071F49]">Top Produits par Chiffre d&apos;Affaires</h2>
            </div>
            <div className="overflow-x-auto max-h-[420px]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50">
                  <tr className="border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-2.5 px-4">Produit</th>
                    <th className="py-2.5 px-3 text-right">Qté</th>
                    <th className="py-2.5 px-3 text-right">CA</th>
                    <th className="py-2.5 px-3 text-right">Marge</th>
                    <th className="py-2.5 px-4 text-right">%</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {biData.topProducts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">
                        Aucune vente sur la période sélectionnée.
                      </td>
                    </tr>
                  ) : (
                    biData.topProducts.slice(0, 25).map((p) => (
                      <tr key={p.productId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <span className="font-bold text-[#071F49] block">{p.productName}</span>
                          <span className="text-[10px] text-slate-400">{p.sku}</span>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{p.qtySold}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold">
                          {formatCurrency(p.revenue, currency)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-[#10B981]">
                          {formatCurrency(p.margin, currency)}
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums text-slate-600">
                          {p.marginPct.toFixed(1)}%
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

      {/* TAB 3: CAISSIERS & MODES DE PAIEMENT */}
      {biTab === 'cashiers' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-[#0875F9]" />
              <h2 className="text-sm font-extrabold text-[#071F49]">Performance par Caissier</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-2.5 px-4">Caissier</th>
                    <th className="py-2.5 px-3 text-right">Tickets</th>
                    <th className="py-2.5 px-3 text-right">Panier moyen</th>
                    <th className="py-2.5 px-3 text-right">Remises</th>
                    <th className="py-2.5 px-4 text-right">Total Ventes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {biData.cashiers.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">
                        Aucune donnée caissier sur la période.
                      </td>
                    </tr>
                  ) : (
                    biData.cashiers.map((c) => (
                      <tr key={c.cashierName} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-bold text-[#071F49]">{c.cashierName}</td>
                        <td className="py-3 px-3 text-right tabular-nums">{c.txCount}</td>
                        <td className="py-3 px-3 text-right tabular-nums">
                          {formatCurrency(c.avgTicket, currency)}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums text-amber-600">
                          {formatCurrency(c.totalDiscounts, currency)}
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums font-extrabold text-[#071F49]">
                          {formatCurrency(c.totalSales, currency)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center gap-2">
              <Receipt className="w-4 h-4 text-[#10B981]" />
              <h2 className="text-sm font-extrabold text-[#071F49]">Répartition par Mode de Paiement</h2>
            </div>
            <div className="p-5 space-y-3">
              {biData.payments.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">Aucun encaissement sur cette période.</p>
              ) : (
                biData.payments.map((pm) => {
                  const pct =
                    biData.pnl.netSalesTTC > 0
                      ? Math.min(100, Math.round((pm.total / biData.pnl.netSalesTTC) * 100))
                      : 0;
                  return (
                    <div key={pm.method} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-[#071F49]">
                          {pm.label} <span className="text-slate-400 font-normal">({pm.txCount} tickets)</span>
                        </span>
                        <span className="font-extrabold tabular-nums text-[#071F49]">
                          {formatCurrency(pm.total, currency)} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div className="h-full bg-[#0875F9] rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: TVA & BALANCE ÂGÉE CLIENTS / FOURNISSEURS */}
      {biTab === 'tax_aged' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
              <p className="text-xs text-slate-500">Créances 0 – 30 jours</p>
              <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">
                {formatCurrency(biData.agedBuckets.d0_30, currency)}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
              <p className="text-xs text-slate-500">Créances 31 – 60 jours</p>
              <p className="text-xl font-extrabold text-[#D97706] tabular-nums mt-1">
                {formatCurrency(biData.agedBuckets.d31_60, currency)}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
              <p className="text-xs text-slate-500">Créances &gt; 60 jours (Risque)</p>
              <p className="text-xl font-extrabold text-[#EF4444] tabular-nums mt-1">
                {formatCurrency(biData.agedBuckets.d60Plus, currency)}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
              <p className="text-xs text-slate-500">Dettes Fournisseurs Ouvertes</p>
              <p className="text-xl font-extrabold text-[#7042DB] tabular-nums mt-1">
                {formatCurrency(biData.supplierPayablesTotal, currency)}
              </p>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-[#D97706]" />
                <h2 className="text-sm font-extrabold text-[#071F49]">
                  Balance Âgée des Créances Clients ({biData.agedReceivables.length})
                </h2>
              </div>
              <span className="text-xs font-bold text-[#071F49] tabular-nums">
                Total dû : {formatCurrency(biData.agedBuckets.total, currency)}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-2.5 px-4">Client</th>
                    <th className="py-2.5 px-4">Téléphone</th>
                    <th className="py-2.5 px-3 text-right">0–30 j</th>
                    <th className="py-2.5 px-3 text-right">31–60 j</th>
                    <th className="py-2.5 px-3 text-right">&gt; 60 j</th>
                    <th className="py-2.5 px-4 text-right">Solde Dû</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {biData.agedReceivables.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-400">
                        Aucune créance client ouverte à ce jour.
                      </td>
                    </tr>
                  ) : (
                    biData.agedReceivables.map((ar) => (
                      <tr key={ar.customerId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-bold text-[#071F49]">{ar.customerName}</td>
                        <td className="py-2.5 px-4 text-slate-500">{ar.phone}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {formatCurrency(ar.bucket0_30, currency)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-[#D97706] font-semibold">
                          {formatCurrency(ar.bucket31_60, currency)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-[#EF4444] font-bold">
                          {formatCurrency(ar.bucket60Plus, currency)}
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums font-extrabold text-[#071F49]">
                          {formatCurrency(ar.totalDue, currency)}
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

      {/* TAB 5: ANALYSE ABC PARETO & HEURES DE POINTE */}
      {biTab === 'abc_hourly' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-emerald-200/80 p-4">
              <p className="text-xs font-semibold text-emerald-700">Classe A (Top 80% CA)</p>
              <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">
                {biData.abcSummary.classACount} produit(s)
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Pèse {biData.abcSummary.classARevenuePct.toFixed(1)}% du chiffre d&apos;affaires
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-blue-200/80 p-4">
              <p className="text-xs font-semibold text-[#0875F9]">Classe B (80% – 95%)</p>
              <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">
                {biData.abcSummary.classBCount} produit(s)
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Rotation intermédiaire</p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
              <p className="text-xs font-semibold text-slate-500">Classe C (Derniers 5%)</p>
              <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">
                {biData.abcSummary.classCCount} produit(s)
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Faible contribution ou longue traîne</p>
            </div>
            <div className="bg-white rounded-2xl border border-amber-200/80 p-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#D97706]">
                <Clock className="w-3.5 h-3.5" /> Heure de Pointe
              </div>
              <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">
                {biData.abcSummary.peakHourLabel}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Pic CA : {formatCurrency(biData.abcSummary.peakHourRevenue, currency)}
              </p>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base font-bold text-[#071F49]">
                  Distribution Horaire des Ventes (24h · {periodLabel})
                </h2>
                <p className="text-xs text-slate-500">
                  Identifiez vos créneaux de forte affluence pour ajuster le planning caissiers.
                </p>
              </div>
            </div>
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={biData.hourlySales}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#24334D' : '#E2E8F0'} vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: isDark ? '#94A3B8' : '#64748B' }} />
                  <YAxis tick={{ fontSize: 11, fill: isDark ? '#94A3B8' : '#64748B' }} />
                  <Tooltip
                    formatter={(value) => [formatCurrency(Number(value), currency), 'CA horaire']}
                    contentStyle={{
                      backgroundColor: isDark ? '#111B2E' : '#FFFFFF',
                      color: isDark ? '#F1F5F9' : '#071F49',
                      borderRadius: '12px',
                      border: `1px solid ${isDark ? '#24334D' : '#E2E8F0'}`,
                    }}
                  />
                  <Bar dataKey="revenue" fill="#0875F9" radius={[5, 5, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-[#10B981]" />
                <h2 className="text-sm font-extrabold text-[#071F49]">
                  Classification ABC Pareto des Produits ({biData.abcProducts.length})
                </h2>
              </div>
              <span className="text-[11px] text-slate-500">
                A ≤ 80% CA cumulé · B ≤ 95% · C &gt; 95%
              </span>
            </div>
            <div className="overflow-x-auto max-h-[440px]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50 z-10">
                  <tr className="border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-2.5 px-4">Classe</th>
                    <th className="py-2.5 px-4">Produit</th>
                    <th className="py-2.5 px-3 text-right">Qté</th>
                    <th className="py-2.5 px-3 text-right">CA</th>
                    <th className="py-2.5 px-3 text-right">Part %</th>
                    <th className="py-2.5 px-3 text-right">% Cumulé</th>
                    <th className="py-2.5 px-4 text-right">Marge</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {biData.abcProducts.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        Aucune vente sur la période sélectionnée.
                      </td>
                    </tr>
                  ) : (
                    biData.abcProducts.map((row) => (
                      <tr key={row.productId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <span
                            className={`inline-flex items-center justify-center w-7 h-6 rounded-md text-[11px] font-extrabold ${
                              row.abcClass === 'A'
                                ? 'bg-emerald-50 text-[#10B981] border border-emerald-200'
                                : row.abcClass === 'B'
                                  ? 'bg-blue-50 text-[#0875F9] border border-blue-200'
                                  : 'bg-slate-100 text-slate-600 border border-slate-200'
                            }`}
                          >
                            {row.abcClass}
                          </span>
                        </td>
                        <td className="py-2.5 px-4">
                          <span className="font-bold text-[#071F49] block">{row.productName}</span>
                          <span className="text-[10px] text-slate-400">
                            {row.sku} · {row.categoryName}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{row.qtySold}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-[#071F49]">
                          {formatCurrency(row.revenue, currency)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{row.sharePct.toFixed(1)}%</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-[#0875F9]">
                          {row.cumulativePct.toFixed(1)}%
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums font-bold text-[#10B981]">
                          {formatCurrency(row.margin, currency)}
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
    </div>
  );
};
