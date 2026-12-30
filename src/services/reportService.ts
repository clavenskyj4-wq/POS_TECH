import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';
import type {
  Category,
  Customer,
  Expense,
  LoyaltyTransaction,
  Product,
  Sale,
  SaleItem,
  SaleReturn,
  Supplier,
  Tenant,
  TenantSettings,
} from '../types/database';
import { formatCurrency, formatDateTime } from '../utils/formatters';
import { loadImageForPdf } from '../utils/imageHelper';
import {
  buildReceiptSecurityBundle,
  escapeHtmlForPrint,
  generateReceiptQrDataUrl,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';

const PAYMENT_METHOD_LABELS_BI: Record<string, string> = {
  cash: 'Espèces',
  card: 'Carte Bancaire',
  mobile_money: 'MonCash / NatCash',
  bank_transfer: 'Virement',
  credit: 'Crédit Client',
  store_credit: 'Avoir Client',
  mixed: 'Paiement Mixte',
};

export interface BiPnlMetrics {
  grossSalesHT: number;
  manualDiscounts: number;
  promoDiscounts: number;
  loyaltyDiscounts: number;
  totalDiscounts: number;
  returnsCount: number;
  returnsTotal: number;
  netSalesTTC: number;
  taxCollected: number;
  netSalesHT: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
  expensesTotal: number;
  netProfit: number;
  transactionCount: number;
  avgTicket: number;
  stockValueCost: number;
  stockRetailValue: number;
}

export interface CategoryBiRow {
  categoryId: string;
  categoryName: string;
  qtySold: number;
  revenue: number;
  cost: number;
  margin: number;
  marginPct: number;
}

export interface ProductBiRow {
  productId: string;
  sku: string;
  productName: string;
  categoryName: string;
  qtySold: number;
  revenue: number;
  cost: number;
  margin: number;
  marginPct: number;
}

export interface CashierBiRow {
  cashierName: string;
  txCount: number;
  totalSales: number;
  avgTicket: number;
  totalDiscounts: number;
}

export interface PaymentBiRow {
  method: string;
  label: string;
  txCount: number;
  total: number;
}

export interface AgedReceivableRow {
  customerId: string;
  customerName: string;
  phone: string;
  totalDue: number;
  bucket0_30: number;
  bucket31_60: number;
  bucket60Plus: number;
  oldestDate: string;
}

export interface AbcProductRow {
  productId: string;
  sku: string;
  productName: string;
  categoryName: string;
  qtySold: number;
  revenue: number;
  margin: number;
  sharePct: number;
  cumulativePct: number;
  abcClass: 'A' | 'B' | 'C';
}

export interface HourlySalesPoint {
  hour: number;
  label: string;
  txCount: number;
  revenue: number;
}

export interface BiReportData {
  pnl: BiPnlMetrics;
  categories: CategoryBiRow[];
  topProducts: ProductBiRow[];
  cashiers: CashierBiRow[];
  payments: PaymentBiRow[];
  agedReceivables: AgedReceivableRow[];
  agedBuckets: {
    d0_30: number;
    d31_60: number;
    d60Plus: number;
    total: number;
  };
  supplierPayablesTotal: number;
  topDebtSuppliers: Array<{ id: string; name: string; balanceDue: number }>;
  loyaltyStats: {
    earnedPoints: number;
    redeemedPoints: number;
    activeMembers: number;
    outstandingPoints: number;
  };
  abcProducts: AbcProductRow[];
  abcSummary: {
    classACount: number;
    classARevenuePct: number;
    classBCount: number;
    classCCount: number;
    peakHourLabel: string;
    peakHourRevenue: number;
  };
  hourlySales: HourlySalesPoint[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function computeBiReportData(params: {
  activeSales: Sale[];
  refundedOrReturnedSales: Sale[];
  saleReturns: SaleReturn[];
  saleItems: SaleItem[];
  products: Product[];
  categories: Category[];
  expensesInRange: Expense[];
  customers: Customer[];
  suppliers: Supplier[];
  loyaltyTransactions: LoyaltyTransaction[];
  allSales: Sale[];
}): BiReportData {
  const {
    activeSales,
    refundedOrReturnedSales,
    saleReturns,
    saleItems,
    products,
    categories,
    expensesInRange,
    customers,
    suppliers,
    loyaltyTransactions,
    allSales,
  } = params;

  const activeSaleIds = new Set(activeSales.map((s) => s.id));
  const productMap = new Map(products.map((p) => [p.id, p]));
  const categoryMap = new Map(categories.map((c) => [c.id, c.name]));

  const grossSalesHT = r2(activeSales.reduce((a, s) => a + (s.subtotal || 0), 0));
  const manualDiscounts = r2(activeSales.reduce((a, s) => a + (s.discount_amount || 0), 0));
  const promoDiscounts = r2(activeSales.reduce((a, s) => a + (s.promo_discount_amount || 0), 0));
  const loyaltyDiscounts = r2(activeSales.reduce((a, s) => a + (s.loyalty_discount_amount || 0), 0));
  const totalDiscounts = r2(manualDiscounts + promoDiscounts + loyaltyDiscounts);

  const returnsTotal =
    saleReturns.length > 0
      ? r2(saleReturns.reduce((a, ret) => a + (ret.net_refund_amount || 0), 0))
      : r2(refundedOrReturnedSales.reduce((a, s) => a + (s.total || 0), 0));
  const returnsCount = saleReturns.length > 0 ? saleReturns.length : refundedOrReturnedSales.length;

  const netSalesTTC = r2(activeSales.reduce((a, s) => a + (s.total || 0), 0));
  const taxCollected = r2(activeSales.reduce((a, s) => a + (s.tax_amount || 0), 0));
  const netSalesHT = r2(Math.max(0, netSalesTTC - taxCollected));

  const activeItems = saleItems.filter((si) => activeSaleIds.has(si.sale_id));
  const cogs = r2(activeItems.reduce((a, si) => a + (si.unit_cost || 0) * si.quantity, 0));
  const grossProfit = r2(netSalesHT - cogs);
  const grossMarginPct = netSalesHT > 0 ? r2((grossProfit / netSalesHT) * 100) : 0;

  const expensesTotal = r2(expensesInRange.reduce((a, e) => a + (e.amount || 0), 0));
  const netProfit = r2(grossProfit - expensesTotal);
  const transactionCount = activeSales.length;
  const avgTicket = transactionCount > 0 ? r2(netSalesTTC / transactionCount) : 0;

  const stockValueCost = r2(products.reduce((a, p) => a + p.purchase_price * p.stock_qty, 0));
  const stockRetailValue = r2(products.reduce((a, p) => a + p.sale_price * p.stock_qty, 0));

  // Category & Product Profitability
  const catAgg = new Map<string, CategoryBiRow>();
  const prodAgg = new Map<string, ProductBiRow>();

  for (const si of activeItems) {
    const prod = productMap.get(si.product_id);
    const catId = prod?.category_id || 'uncategorized';
    const catName = (prod?.category_id && categoryMap.get(prod.category_id)) || 'Sans catégorie';
    const lineRev = si.line_total || si.unit_price * si.quantity;
    const lineCost = (si.unit_cost || 0) * si.quantity;

    const cRow = catAgg.get(catId) || {
      categoryId: catId,
      categoryName: catName,
      qtySold: 0,
      revenue: 0,
      cost: 0,
      margin: 0,
      marginPct: 0,
    };
    cRow.qtySold += si.quantity;
    cRow.revenue += lineRev;
    cRow.cost += lineCost;
    catAgg.set(catId, cRow);

    const pRow = prodAgg.get(si.product_id) || {
      productId: si.product_id,
      sku: prod?.sku || '—',
      productName: si.product_name,
      categoryName: catName,
      qtySold: 0,
      revenue: 0,
      cost: 0,
      margin: 0,
      marginPct: 0,
    };
    pRow.qtySold += si.quantity;
    pRow.revenue += lineRev;
    pRow.cost += lineCost;
    prodAgg.set(si.product_id, pRow);
  }

  const categoriesList = Array.from(catAgg.values())
    .map((c) => {
      const revenue = r2(c.revenue);
      const cost = r2(c.cost);
      const margin = r2(revenue - cost);
      return {
        ...c,
        revenue,
        cost,
        margin,
        marginPct: revenue > 0 ? r2((margin / revenue) * 100) : 0,
      };
    })
    .sort((a, b) => b.revenue - a.revenue);

  const topProductsList = Array.from(prodAgg.values())
    .map((p) => {
      const revenue = r2(p.revenue);
      const cost = r2(p.cost);
      const margin = r2(revenue - cost);
      return {
        ...p,
        revenue,
        cost,
        margin,
        marginPct: revenue > 0 ? r2((margin / revenue) * 100) : 0,
      };
    })
    .sort((a, b) => b.revenue - a.revenue);

  // Cashier & Payment Breakdown
  const cashierAgg = new Map<string, CashierBiRow>();
  const paymentAgg = new Map<string, PaymentBiRow>();

  for (const s of activeSales) {
    const cName = s.cashier_name || 'Caissier';
    const cRow = cashierAgg.get(cName) || {
      cashierName: cName,
      txCount: 0,
      totalSales: 0,
      avgTicket: 0,
      totalDiscounts: 0,
    };
    cRow.txCount += 1;
    cRow.totalSales += s.total;
    cRow.totalDiscounts +=
      (s.discount_amount || 0) + (s.promo_discount_amount || 0) + (s.loyalty_discount_amount || 0);
    cashierAgg.set(cName, cRow);

    const mKey = s.payment_method || 'cash';
    const pRow = paymentAgg.get(mKey) || {
      method: mKey,
      label: PAYMENT_METHOD_LABELS_BI[mKey] || mKey,
      txCount: 0,
      total: 0,
    };
    pRow.txCount += 1;
    pRow.total += s.total;
    paymentAgg.set(mKey, pRow);
  }

  const cashiers = Array.from(cashierAgg.values())
    .map((c) => ({
      ...c,
      totalSales: r2(c.totalSales),
      totalDiscounts: r2(c.totalDiscounts),
      avgTicket: c.txCount > 0 ? r2(c.totalSales / c.txCount) : 0,
    }))
    .sort((a, b) => b.totalSales - a.totalSales);

  const payments = Array.from(paymentAgg.values())
    .map((p) => ({ ...p, total: r2(p.total) }))
    .sort((a, b) => b.total - a.total);

  // Aged Customer Receivables (Balance Âgée)
  const nowMs = Date.now();
  const agedReceivables: AgedReceivableRow[] = [];
  let d0_30 = 0;
  let d31_60 = 0;
  let d60Plus = 0;

  for (const c of customers) {
    if ((c.balance_due || 0) <= 0.01) continue;
    const custCreditSales = allSales
      .filter(
        (s) =>
          s.customer_id === c.id &&
          s.status !== 'cancelled' &&
          s.status !== 'refunded' &&
          (s.payment_method === 'credit' || s.status === 'partial' || s.total > s.paid_amount + 0.01)
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    let remainingToAllocate = c.balance_due;
    let b0 = 0;
    let b31 = 0;
    let b60 = 0;
    let oldest = c.updated_at || c.created_at;

    for (const cs of custCreditSales) {
      if (remainingToAllocate <= 0.01) break;
      const openAmt = Math.max(0, cs.total - cs.paid_amount);
      const alloc = Math.min(remainingToAllocate, openAmt > 0 ? openAmt : remainingToAllocate);
      const ageDays = Math.max(0, Math.floor((nowMs - new Date(cs.created_at).getTime()) / 86400000));
      if (ageDays <= 30) b0 += alloc;
      else if (ageDays <= 60) b31 += alloc;
      else b60 += alloc;
      remainingToAllocate = r2(remainingToAllocate - alloc);
      if (cs.created_at < oldest) oldest = cs.created_at;
    }

    if (remainingToAllocate > 0.01) {
      const fallbackDays = Math.max(
        0,
        Math.floor((nowMs - new Date(c.updated_at || c.created_at).getTime()) / 86400000)
      );
      if (fallbackDays <= 30) b0 += remainingToAllocate;
      else if (fallbackDays <= 60) b31 += remainingToAllocate;
      else b60 += remainingToAllocate;
    }

    b0 = r2(b0);
    b31 = r2(b31);
    b60 = r2(b60);
    d0_30 = r2(d0_30 + b0);
    d31_60 = r2(d31_60 + b31);
    d60Plus = r2(d60Plus + b60);

    agedReceivables.push({
      customerId: c.id,
      customerName: c.full_name,
      phone: c.phone || '—',
      totalDue: r2(c.balance_due),
      bucket0_30: b0,
      bucket31_60: b31,
      bucket60Plus: b60,
      oldestDate: oldest,
    });
  }
  agedReceivables.sort((a, b) => b.totalDue - a.totalDue);

  const supplierPayablesTotal = r2(suppliers.reduce((a, s) => a + (s.balance_owed || 0), 0));
  const topDebtSuppliers = suppliers
    .filter((s) => (s.balance_owed || 0) > 0.01)
    .map((s) => ({ id: s.id, name: s.name, balanceDue: r2(s.balance_owed) }))
    .sort((a, b) => b.balanceDue - a.balanceDue);

  const earnedPoints = loyaltyTransactions
    .filter((t) => t.points_delta > 0)
    .reduce((a, t) => a + t.points_delta, 0);
  const redeemedPoints = loyaltyTransactions
    .filter((t) => t.points_delta < 0)
    .reduce((a, t) => a + Math.abs(t.points_delta), 0);
  const activeMembers = customers.filter((c) => (c.loyalty_lifetime_points || 0) > 0).length;
  const outstandingPoints = customers.reduce((a, c) => a + (c.loyalty_points || 0), 0);

  // Phase 9: ABC Pareto Classification (80% A / 15% B / 5% C)
  const totalProdRevenue = topProductsList.reduce((acc, p) => acc + Math.max(0, p.revenue), 0);
  let cumulativeRev = 0;
  let classACount = 0;
  let classBCount = 0;
  let classCCount = 0;
  let classARev = 0;

  const abcProducts: AbcProductRow[] = topProductsList.map((p, index) => {
    const prevCumPct = totalProdRevenue > 0 ? (cumulativeRev / totalProdRevenue) * 100 : 0;
    cumulativeRev += Math.max(0, p.revenue);
    const sharePct = totalProdRevenue > 0 ? r2((Math.max(0, p.revenue) / totalProdRevenue) * 100) : 0;
    const cumulativePct = totalProdRevenue > 0 ? r2(Math.min(100, (cumulativeRev / totalProdRevenue) * 100)) : 0;

    let abcClass: 'A' | 'B' | 'C' = 'C';
    if (p.revenue > 0 && (index === 0 || prevCumPct < 80)) {
      abcClass = 'A';
      classACount += 1;
      classARev += p.revenue;
    } else if (p.revenue > 0 && prevCumPct < 95) {
      abcClass = 'B';
      classBCount += 1;
    } else {
      classCCount += 1;
    }

    return {
      productId: p.productId,
      sku: p.sku,
      productName: p.productName,
      categoryName: p.categoryName,
      qtySold: p.qtySold,
      revenue: p.revenue,
      margin: p.margin,
      sharePct,
      cumulativePct,
      abcClass,
    };
  });

  const classARevenuePct = totalProdRevenue > 0 ? r2((classARev / totalProdRevenue) * 100) : 0;

  // Phase 9: 24h Peak-Hour Aggregation
  const hourlyBuckets: HourlySalesPoint[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}h`,
    txCount: 0,
    revenue: 0,
  }));

  for (const s of activeSales) {
    const dt = new Date(s.created_at);
    const h = Number.isNaN(dt.getTime()) ? 12 : dt.getHours();
    const bucket = hourlyBuckets[h];
    if (bucket) {
      bucket.txCount += 1;
      bucket.revenue = r2(bucket.revenue + (s.total || 0));
    }
  }

  let peakHour = hourlyBuckets[0];
  for (const hb of hourlyBuckets) {
    if (hb.revenue > peakHour.revenue) {
      peakHour = hb;
    }
  }

  return {
    pnl: {
      grossSalesHT,
      manualDiscounts,
      promoDiscounts,
      loyaltyDiscounts,
      totalDiscounts,
      returnsCount,
      returnsTotal,
      netSalesTTC,
      taxCollected,
      netSalesHT,
      cogs,
      grossProfit,
      grossMarginPct,
      expensesTotal,
      netProfit,
      transactionCount,
      avgTicket,
      stockValueCost,
      stockRetailValue,
    },
    categories: categoriesList,
    topProducts: topProductsList,
    cashiers,
    payments,
    agedReceivables,
    agedBuckets: {
      d0_30,
      d31_60,
      d60Plus,
      total: r2(d0_30 + d31_60 + d60Plus),
    },
    supplierPayablesTotal,
    topDebtSuppliers,
    loyaltyStats: {
      earnedPoints,
      redeemedPoints,
      activeMembers,
      outstandingPoints,
    },
    abcProducts,
    abcSummary: {
      classACount,
      classARevenuePct,
      classBCount,
      classCCount,
      peakHourLabel: peakHour && peakHour.revenue > 0 ? peakHour.label : '—',
      peakHourRevenue: peakHour ? peakHour.revenue : 0,
    },
    hourlySales: hourlyBuckets,
  };
}

export function exportSalesReportExcel(params: {
  tenant: Tenant;
  settings: TenantSettings;
  sales: Sale[];
  products: Product[];
  expenses: Expense[];
  periodLabel: string;
  biData?: BiReportData;
  loyaltyTransactions?: LoyaltyTransaction[];
}): void {
  const wb = XLSX.utils.book_new();

  const companyMetaRows = [
    { Champ: 'Entreprise', Valeur: params.tenant.name },
    { Champ: 'Adresse', Valeur: `${params.tenant.address || ''} ${params.tenant.city || ''}`.trim() || '—' },
    { Champ: 'Téléphone', Valeur: params.tenant.phone || '—' },
    { Champ: 'E-mail', Valeur: params.tenant.email || '—' },
    { Champ: 'Période', Valeur: params.periodLabel },
    { Champ: 'Devise', Valeur: params.settings.currency },
    { Champ: 'Généré le', Valeur: formatDateTime(new Date().toISOString(), params.settings.date_format) },
  ];

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(companyMetaRows), 'Entreprise');

  if (params.biData) {
    const p = params.biData.pnl;
    const pnlRows = [
      { Poste: 'Ventes brutes HT (avant remises)', Montant: p.grossSalesHT },
      { Poste: 'Remises manuelles', Montant: -p.manualDiscounts },
      { Poste: 'Remises promotions', Montant: -p.promoDiscounts },
      { Poste: 'Remises fidélité', Montant: -p.loyaltyDiscounts },
      { Poste: 'TVA collectée', Montant: p.taxCollected },
      { Poste: 'Chiffre d’affaires net TTC', Montant: p.netSalesTTC },
      { Poste: 'Chiffre d’affaires net HT', Montant: p.netSalesHT },
      { Poste: 'Coût des marchandises vendues (COGS)', Montant: -p.cogs },
      { Poste: 'Marge brute HT', Montant: p.grossProfit },
      { Poste: 'Taux de marge brute (%)', Montant: p.grossMarginPct },
      { Poste: 'Dépenses d’exploitation', Montant: -p.expensesTotal },
      { Poste: 'Résultat net estimé', Montant: p.netProfit },
      { Poste: `Retours / Remboursements (${p.returnsCount})`, Montant: p.returnsTotal },
      { Poste: 'Créances clients (Balance âgée)', Montant: params.biData.agedBuckets.total },
      { Poste: 'Dettes fournisseurs', Montant: params.biData.supplierPayablesTotal },
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(pnlRows), 'Compte de Résultat');
  }

  const salesRows = params.sales.map((s) => ({
    'Numéro Ticket': s.sale_number,
    'Date': formatDateTime(s.created_at, params.settings.date_format),
    'Magasin': s.store_name || 'Magasin principal',
    'Client': s.customer_name || 'Client comptoir',
    'Caissier': s.cashier_name,
    'Sous-total': s.subtotal,
    'Remise manuelle': s.discount_amount,
    'Remise promo': s.promo_discount_amount || 0,
    'Remise fidélité': s.loyalty_discount_amount || 0,
    'TVA': s.tax_amount,
    'Total TTC': s.total,
    'Payé': s.paid_amount,
    'Paiement': PAYMENT_METHOD_LABELS_BI[s.payment_method] || s.payment_method,
    'Statut': s.status,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(salesRows), 'Ventes');

  if (params.biData) {
    const catRows = params.biData.categories.map((c) => ({
      Catégorie: c.categoryName,
      'Qté vendue': c.qtySold,
      'CA réalisé': c.revenue,
      'Coût marchandises': c.cost,
      'Marge brute': c.margin,
      'Taux marge (%)': c.marginPct,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(catRows), 'Rentabilité Catégories');

    const topProdRows = params.biData.topProducts.slice(0, 100).map((p) => ({
      SKU: p.sku,
      Produit: p.productName,
      Catégorie: p.categoryName,
      'Qté vendue': p.qtySold,
      'CA réalisé': p.revenue,
      'Coût': p.cost,
      'Marge': p.margin,
      'Marge (%)': p.marginPct,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(topProdRows), 'Top Produits');

    const cashierRows = params.biData.cashiers.map((c) => ({
      Caissier: c.cashierName,
      Transactions: c.txCount,
      'Total Ventes': c.totalSales,
      'Panier Moyen': c.avgTicket,
      'Remises accordées': c.totalDiscounts,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cashierRows), 'Performance Caissiers');

    const agedRows = params.biData.agedReceivables.map((r) => ({
      Client: r.customerName,
      Téléphone: r.phone,
      '0-30 jours': r.bucket0_30,
      '31-60 jours': r.bucket31_60,
      '> 60 jours': r.bucket60Plus,
      'Total dû': r.totalDue,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(agedRows), 'Balance Âgée Clients');

    if (params.biData.abcProducts.length > 0) {
      const abcRows = params.biData.abcProducts.map((a) => ({
        Classe: a.abcClass,
        SKU: a.sku,
        Produit: a.productName,
        Catégorie: a.categoryName,
        'Qté vendue': a.qtySold,
        'CA réalisé': a.revenue,
        'Part (%)': a.sharePct,
        '% Cumulé': a.cumulativePct,
        Marge: a.margin,
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(abcRows), 'Analyse ABC');
    }

    const hourlyRows = params.biData.hourlySales.map((h) => ({
      Tranche: h.label,
      Transactions: h.txCount,
      'Chiffre Affaires': h.revenue,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hourlyRows), 'Heures de Pointe');
  }

  const stockRows = params.products.map((p) => ({
    'SKU': p.sku,
    'Code-barres': p.barcode,
    'Produit': p.name,
    "Prix d'achat": p.purchase_price,
    'Prix de vente': p.sale_price,
    'Stock actuel': p.stock_qty,
    'Seuil alerte': p.min_stock_threshold,
    'Expiration': p.expiration_date || '—',
    'Valeur stock (achat)': Math.round(p.purchase_price * p.stock_qty * 100) / 100,
    'Valeur stock (vente)': Math.round(p.sale_price * p.stock_qty * 100) / 100,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stockRows), 'Stock & Valorisation');

  const expenseRows = params.expenses.map((e) => ({
    'Date': e.expense_date,
    'Catégorie': e.category,
    'Description': e.description,
    'Mode': e.payment_method,
    'Montant': e.amount,
    'Responsable': e.user_name,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(expenseRows), 'Dépenses');

  if (params.loyaltyTransactions && params.loyaltyTransactions.length > 0) {
    const loyaltyRows = params.loyaltyTransactions.map((lt) => ({
      Date: formatDateTime(lt.created_at, params.settings.date_format),
      Client: lt.customer_name,
      Type: lt.tx_type,
      Points: lt.points_delta,
      'Solde après': lt.balance_after,
      Description: lt.notes || lt.reference_code || '—',
      Opérateur: lt.user_name,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(loyaltyRows), 'Fidélité Clients');
  }

  const filename = `POS_TECH-BI-${params.tenant.slug}-${params.periodLabel.replace(/[^a-zA-Z0-9_-]+/g, '_')}.xlsx`;
  XLSX.writeFile(wb, filename);
}

export function exportAccountingJournalCsv(params: {
  tenant: Tenant;
  settings: TenantSettings;
  sales: Sale[];
  expenses: Expense[];
  periodLabel: string;
}): void {
  const esc = (val: string | number) => {
    const str = String(val ?? '').replace(/"/g, '""');
    return `"${str}"`;
  };

  const lines: string[] = [
    ['Date', 'Piece', 'Journal', 'Compte', 'Libelle', 'Debit', 'Credit', 'Devise'].map(esc).join(';'),
  ];

  const orderedSales = [...params.sales].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const s of orderedSales) {
    const dateStr = s.created_at.slice(0, 10);
    const totalTTC = r2(s.total || 0);
    const taxAmt = r2(s.tax_amount || 0);
    const baseHT = r2(Math.max(0, totalTTC - taxAmt));
    const isCredit = s.payment_method === 'credit' || s.status === 'partial';
    const debitAccount = isCredit ? '411000' : s.payment_method === 'card' ? '512000' : '570000';
    const labelBase = `Vente ${s.sale_number}${s.customer_name ? ` - ${s.customer_name}` : ''}`;

    lines.push(
      [dateStr, s.sale_number, 'VTE', debitAccount, labelBase, totalTTC.toFixed(2), '0.00', params.settings.currency]
        .map(esc)
        .join(';')
    );
    lines.push(
      [dateStr, s.sale_number, 'VTE', '707000', `${labelBase} (HT)`, '0.00', baseHT.toFixed(2), params.settings.currency]
        .map(esc)
        .join(';')
    );
    if (taxAmt > 0) {
      lines.push(
        [dateStr, s.sale_number, 'VTE', '445710', `${labelBase} (TVA)`, '0.00', taxAmt.toFixed(2), params.settings.currency]
          .map(esc)
          .join(';')
      );
    }
  }

  const orderedExpenses = [...params.expenses].sort((a, b) =>
    (a.expense_date || a.created_at).localeCompare(b.expense_date || b.created_at)
  );
  for (const e of orderedExpenses) {
    const dateStr = (e.expense_date || e.created_at).slice(0, 10);
    const amt = r2(e.amount || 0);
    const piece = `DEP-${e.id.slice(0, 8).toUpperCase()}`;
    const label = `${e.category} - ${e.description}`;
    const creditAccount = e.payment_method === 'card' ? '512000' : '570000';

    lines.push(
      [dateStr, piece, 'ACH', '606000', label, amt.toFixed(2), '0.00', params.settings.currency]
        .map(esc)
        .join(';')
    );
    lines.push(
      [dateStr, piece, 'ACH', creditAccount, `Règlement ${label}`, '0.00', amt.toFixed(2), params.settings.currency]
        .map(esc)
        .join(';')
    );
  }

  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `Journal-Comptable-${params.tenant.slug}-${params.periodLabel.replace(/[^a-zA-Z0-9_-]+/g, '_')}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function exportFinancialReportPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  periodLabel: string;
  totalRevenue: number;
  totalCost: number;
  totalExpenses: number;
  netProfit: number;
  transactionCount: number;
  stockValue: number;
  sales: Sale[];
  biData?: BiReportData;
}): Promise<void> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const { tenant, settings, biData } = params;
  const logo = await loadImageForPdf(tenant.logo_url);

  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 34, 'F');

  let textX = 14;
  if (logo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(14, 5, 24, 24, 3, 3, 'F');
      const ratio = Math.min(20 / logo.width, 20 / logo.height);
      const drawW = logo.width * ratio;
      const drawH = logo.height * ratio;
      doc.addImage(
        logo.dataUrl,
        logo.format,
        14 + (24 - drawW) / 2,
        5 + (24 - drawH) / 2,
        drawW,
        drawH
      );
      textX = 44;
    } catch {
      textX = 14;
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(`${tenant.name} — Bilan Financier & BI`, textX, 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Période : ${params.periodLabel}${tenant.phone ? ` · Tél : ${tenant.phone}` : ''}`, textX, 21.5);
  doc.text(`Généré le ${formatDateTime(new Date().toISOString(), settings.date_format)}`, textX, 27.5);

  let y = 44;
  const ensureSpace = (needed: number) => {
    if (y + needed > 276) {
      doc.addPage();
      y = 18;
    }
  };

  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text('Compte de Résultat (P&L) & TVA Collectée', 14, y);
  y += 7;

  const summaryRows: Array<[string, string]> = biData
    ? [
        ['Ventes brutes HT (avant remises)', formatCurrency(biData.pnl.grossSalesHT, settings.currency)],
        ['Total remises (Manuelles + Promo + Fidélité)', `-${formatCurrency(biData.pnl.totalDiscounts, settings.currency)}`],
        ['TVA collectée sur la période', formatCurrency(biData.pnl.taxCollected, settings.currency)],
        ['Chiffre d’affaires net TTC', formatCurrency(biData.pnl.netSalesTTC, settings.currency)],
        ['Chiffre d’affaires net HT', formatCurrency(biData.pnl.netSalesHT, settings.currency)],
        ['Coût des marchandises vendues (COGS)', `-${formatCurrency(biData.pnl.cogs, settings.currency)}`],
        [`Marge brute HT (${biData.pnl.grossMarginPct.toFixed(1)}%)`, formatCurrency(biData.pnl.grossProfit, settings.currency)],
        ['Dépenses d’exploitation', `-${formatCurrency(biData.pnl.expensesTotal, settings.currency)}`],
        ['Résultat net estimé', formatCurrency(biData.pnl.netProfit, settings.currency)],
        [`Retours / Remboursements (${biData.pnl.returnsCount})`, formatCurrency(biData.pnl.returnsTotal, settings.currency)],
        ['Créances clients / Dettes fournisseurs', `${formatCurrency(biData.agedBuckets.total, settings.currency)} / ${formatCurrency(biData.supplierPayablesTotal, settings.currency)}`],
        ['Valorisation actuelle du stock (Coût)', formatCurrency(params.stockValue, settings.currency)],
      ]
    : [
        ['Chiffre d’affaires total', formatCurrency(params.totalRevenue, settings.currency)],
        ['Coût des marchandises vendues', formatCurrency(params.totalCost, settings.currency)],
        ['Dépenses d’exploitation', formatCurrency(params.totalExpenses, settings.currency)],
        ['Bénéfice net estimé', formatCurrency(params.netProfit, settings.currency)],
        ['Nombre de transactions', String(params.transactionCount)],
        ['Valorisation actuelle du stock', formatCurrency(params.stockValue, settings.currency)],
      ];

  doc.setFontSize(9.5);
  for (const [label, value] of summaryRows) {
    ensureSpace(8);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(60, 75, 100);
    doc.text(label, 14, y);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(7, 31, 73);
    doc.text(value, 196, y, { align: 'right' });
    doc.setDrawColor(230, 236, 245);
    doc.line(14, y + 2, 196, y + 2);
    y += 7;
  }

  if (biData && biData.topProducts.length > 0) {
    y += 5;
    ensureSpace(22);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(7, 31, 73);
    doc.text('Top Produits par Rentabilité', 14, y);
    y += 6;

    doc.setFontSize(8);
    doc.setFillColor(243, 246, 251);
    doc.rect(14, y - 4, 182, 6.5, 'F');
    doc.text('Produit', 16, y);
    doc.text('Qté', 105, y, { align: 'right' });
    doc.text('CA', 140, y, { align: 'right' });
    doc.text('Marge', 174, y, { align: 'right' });
    doc.text('%', 194, y, { align: 'right' });
    y += 6;

    doc.setFont('helvetica', 'normal');
    for (const prod of biData.topProducts.slice(0, 10)) {
      ensureSpace(7);
      doc.setTextColor(7, 31, 73);
      doc.text(prod.productName.slice(0, 38), 16, y);
      doc.text(String(prod.qtySold), 105, y, { align: 'right' });
      doc.text(formatCurrency(prod.revenue, settings.currency), 140, y, { align: 'right' });
      doc.text(formatCurrency(prod.margin, settings.currency), 174, y, { align: 'right' });
      doc.text(`${prod.marginPct.toFixed(1)}%`, 194, y, { align: 'right' });
      y += 5.8;
    }
  }

  if (biData && biData.cashiers.length > 0) {
    y += 5;
    ensureSpace(20);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(7, 31, 73);
    doc.text('Performance par Caissier', 14, y);
    y += 6;

    doc.setFontSize(8);
    doc.setFillColor(243, 246, 251);
    doc.rect(14, y - 4, 182, 6.5, 'F');
    doc.text('Caissier', 16, y);
    doc.text('Tickets', 110, y, { align: 'right' });
    doc.text('Panier moyen', 152, y, { align: 'right' });
    doc.text('Total Ventes', 194, y, { align: 'right' });
    y += 6;

    doc.setFont('helvetica', 'normal');
    for (const c of biData.cashiers.slice(0, 8)) {
      ensureSpace(7);
      doc.setTextColor(7, 31, 73);
      doc.text(c.cashierName.slice(0, 36), 16, y);
      doc.text(String(c.txCount), 110, y, { align: 'right' });
      doc.text(formatCurrency(c.avgTicket, settings.currency), 152, y, { align: 'right' });
      doc.text(formatCurrency(c.totalSales, settings.currency), 194, y, { align: 'right' });
      y += 5.8;
    }
  }

  if (biData && biData.agedReceivables.length > 0) {
    y += 5;
    ensureSpace(20);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(7, 31, 73);
    doc.text('Balance Âgée Clients (Créances Ouvertes)', 14, y);
    y += 6;

    doc.setFontSize(8);
    doc.setFillColor(243, 246, 251);
    doc.rect(14, y - 4, 182, 6.5, 'F');
    doc.text('Client', 16, y);
    doc.text('0-30 j', 112, y, { align: 'right' });
    doc.text('31-60 j', 142, y, { align: 'right' });
    doc.text('> 60 j', 168, y, { align: 'right' });
    doc.text('Total dû', 194, y, { align: 'right' });
    y += 6;

    doc.setFont('helvetica', 'normal');
    for (const ar of biData.agedReceivables.slice(0, 10)) {
      ensureSpace(7);
      doc.setTextColor(7, 31, 73);
      doc.text(ar.customerName.slice(0, 32), 16, y);
      doc.text(formatCurrency(ar.bucket0_30, settings.currency), 112, y, { align: 'right' });
      doc.text(formatCurrency(ar.bucket31_60, settings.currency), 142, y, { align: 'right' });
      doc.text(formatCurrency(ar.bucket60Plus, settings.currency), 168, y, { align: 'right' });
      doc.text(formatCurrency(ar.totalDue, settings.currency), 194, y, { align: 'right' });
      y += 5.8;
    }
  }

  y += 5;
  ensureSpace(22);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(7, 31, 73);
  doc.text('Dernières Transactions', 14, y);
  y += 6;

  doc.setFontSize(8);
  doc.setFillColor(243, 246, 251);
  doc.rect(14, y - 4, 182, 6.5, 'F');
  doc.text('Ticket', 16, y);
  doc.text('Date', 54, y);
  doc.text('Client', 92, y);
  doc.text('Statut', 142, y);
  doc.text('Total', 194, y, { align: 'right' });
  y += 6;

  doc.setFont('helvetica', 'normal');
  for (const s of params.sales.slice(0, 18)) {
    ensureSpace(7);
    doc.setTextColor(7, 31, 73);
    doc.text(s.sale_number, 16, y);
    doc.text(formatDateTime(s.created_at, settings.date_format), 54, y);
    doc.text((s.customer_name || 'Client comptoir').slice(0, 24), 92, y);
    doc.text(s.status, 142, y);
    doc.text(formatCurrency(s.total, settings.currency), 194, y, { align: 'right' });
    y += 5.8;
  }

  // QR Anti-forgery seal
  const reportRef = `BIL-${tenant.slug.slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'X')}-${new Date()
    .toISOString()
    .slice(2, 10)
    .replace(/-/g, '')}`;
  const secBundle = buildReceiptSecurityBundle({
    docType: 'REPORT',
    ref: reportRef,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: biData ? biData.pnl.netSalesTTC : params.totalRevenue,
    currency: settings.currency,
    createdAt: new Date().toISOString().slice(0, 16),
    actor: tenant.name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => null);

  ensureSpace(34);
  y += 4;
  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, y, 182, 26, 2.5, 2.5, 'FD');
  if (qrDataUrl) {
    try {
      doc.addImage(qrDataUrl, 'PNG', 18, y + 2, 22, 22);
    } catch {
      // ignore
    }
  }
  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('CERTIFICAT ANTI-FALSIFICATION · BILAN FINANCIER BI', 45, y + 8.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Réf : ${reportRef} · Sceau : ${secBundle.signatureCode}`, 45, y + 14.5);
  doc.text(`Période : ${params.periodLabel}`, 45, y + 20);

  doc.save(`POS_TECH-Bilan-BI-${tenant.slug}-${params.periodLabel.replace(/[^a-zA-Z0-9_-]+/g, '_')}.pdf`);
}

export async function exportCustomerLedgerPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  customer: {
    full_name: string;
    phone?: string;
    email?: string;
    address?: string;
    credit_authorized?: boolean;
    balance_due: number;
  };
  ledger: {
    entries: Array<{
      date: string;
      reference: string;
      kindLabel: string;
      paymentLabel: string;
      statusLabel: string;
      cashierName: string;
      itemLines: string[];
      debit: number;
      credit: number;
      runningBalance: number;
      isCancelled?: boolean;
    }>;
    totalPurchased: number;
    totalPaid: number;
    closingBalance: number;
  };
}): Promise<void> {
  const { tenant, settings, customer, ledger } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logo = await loadImageForPdf(tenant.logo_url);

  const drawHeader = () => {
    doc.setFillColor(7, 31, 73);
    doc.rect(0, 0, 210, 34, 'F');

    let textX = 14;
    if (logo) {
      try {
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(14, 5, 24, 24, 3, 3, 'F');
        const ratio = Math.min(20 / logo.width, 20 / logo.height);
        const drawW = logo.width * ratio;
        const drawH = logo.height * ratio;
        doc.addImage(
          logo.dataUrl,
          logo.format,
          14 + (24 - drawW) / 2,
          5 + (24 - drawH) / 2,
          drawW,
          drawH
        );
        textX = 44;
      } catch {
        textX = 14;
      }
    }

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(`${tenant.name.toUpperCase()} — GRAND LIVRE CLIENT`, textX, 14);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(
      `${tenant.address ? `${tenant.address}${tenant.city ? ', ' + tenant.city : ''} · ` : ''}${
        tenant.phone ? `Tél : ${tenant.phone}` : ''
      }`,
      textX,
      21
    );
    doc.text(`Édité le ${formatDateTime(new Date().toISOString(), settings.date_format)}`, textX, 27);
  };

  drawHeader();

  let y = 42;
  doc.setFillColor(244, 247, 252);
  doc.roundedRect(14, y, 182, 24, 2.5, 2.5, 'F');
  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`Client : ${customer.full_name}`, 18, y + 7);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(70, 85, 110);
  doc.text(
    `Tél : ${customer.phone || '—'} · Email : ${customer.email || '—'}`,
    18,
    y + 13
  );
  doc.text(
    `Adresse : ${customer.address || '—'} · Statut crédit : ${
      customer.credit_authorized ? 'Autorisé au crédit' : 'Comptant uniquement'
    }`,
    18,
    y + 19
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(7, 31, 73);
  doc.text('Solde Dû :', 192, y + 8, { align: 'right' });
  doc.setFontSize(12);
  doc.setTextColor(customer.balance_due > 0 ? 217 : 16, customer.balance_due > 0 ? 119 : 185, customer.balance_due > 0 ? 6 : 129);
  doc.text(formatCurrency(customer.balance_due, settings.currency), 192, y + 16, { align: 'right' });

  y += 30;
  doc.setFontSize(8.5);
  doc.setTextColor(7, 31, 73);
  doc.text(`Total Achats : ${formatCurrency(ledger.totalPurchased, settings.currency)}`, 14, y);
  doc.text(`Total Versé : ${formatCurrency(ledger.totalPaid, settings.currency)}`, 82, y);
  doc.text(`Solde Final : ${formatCurrency(ledger.closingBalance, settings.currency)}`, 196, y, {
    align: 'right',
  });
  y += 5;

  const drawTableHeader = () => {
    doc.setFillColor(7, 31, 73);
    doc.rect(14, y, 182, 7, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.text('Date / Pièce', 16, y + 4.8);
    doc.text('Détails de l’opération', 54, y + 4.8);
    doc.text('Débit', 148, y + 4.8, { align: 'right' });
    doc.text('Crédit', 172, y + 4.8, { align: 'right' });
    doc.text('Solde', 194, y + 4.8, { align: 'right' });
    y += 9;
  };

  drawTableHeader();

  for (const entry of ledger.entries) {
    const wrappedDetails = doc.splitTextToSize(
      `${entry.kindLabel} (${entry.statusLabel}) · Caissier : ${entry.cashierName}\n${entry.itemLines.join('\n')}`,
      82
    ) as string[];
    const rowHeight = Math.max(11, wrappedDetails.length * 3.8 + 4);

    if (y + rowHeight > 278) {
      doc.addPage();
      y = 16;
      drawTableHeader();
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(7, 31, 73);
    doc.text(entry.reference, 16, y + 3);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(90, 105, 130);
    doc.text(formatDateTime(entry.date, settings.date_format), 16, y + 7);

    doc.setFontSize(7.2);
    doc.setTextColor(entry.isCancelled ? 140 : 30, entry.isCancelled ? 140 : 41, entry.isCancelled ? 150 : 59);
    doc.text(wrappedDetails, 54, y + 3);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(7, 31, 73);
    doc.text(entry.debit > 0 ? formatCurrency(entry.debit, settings.currency) : '—', 148, y + 3.5, {
      align: 'right',
    });
    doc.setTextColor(16, 185, 129);
    doc.text(entry.credit > 0 ? formatCurrency(entry.credit, settings.currency) : '—', 172, y + 3.5, {
      align: 'right',
    });
    doc.setTextColor(entry.runningBalance > 0 ? 217 : 7, entry.runningBalance > 0 ? 119 : 31, entry.runningBalance > 0 ? 6 : 73);
    doc.text(formatCurrency(entry.runningBalance, settings.currency), 194, y + 3.5, {
      align: 'right',
    });

    y += rowHeight;
    doc.setDrawColor(230, 236, 245);
    doc.line(14, y - 1, 196, y - 1);
  }

  const ledgerRef = `GLV-${customer.full_name.slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'X')}-${new Date()
    .toISOString()
    .slice(2, 10)
    .replace(/-/g, '')}`;
  const secBundle = buildReceiptSecurityBundle({
    docType: 'LEDGER',
    ref: ledgerRef,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: customer.balance_due,
    currency: settings.currency,
    createdAt: new Date().toISOString().slice(0, 16),
    actor: customer.full_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => null);

  if (y + 36 > 282) {
    doc.addPage();
    y = 18;
  } else {
    y += 5;
  }

  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, y, 182, 28, 2.5, 2.5, 'FD');
  if (qrDataUrl) {
    try {
      doc.addImage(qrDataUrl, 'PNG', 18, y + 2.5, 23, 23);
    } catch {
      // ignore
    }
  }
  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('CERTIFICAT ANTI-FALSIFICATION · GRAND LIVRE CLIENT', 46, y + 9);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Réf : ${ledgerRef} · Sceau : ${secBundle.signatureCode}`, 46, y + 15);
  doc.text("Scannez le QR code pour vérifier l'authenticité de ce relevé.", 46, y + 20.5);

  const slugName = customer.full_name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  doc.save(`Grand-Livre-${slugName}.pdf`);
}

export function exportProductsCatalogExcel(params: {
  tenant: Tenant;
  settings: TenantSettings;
  products: Product[];
  categories: Category[];
  suppliers: Supplier[];
  filterLabel?: string;
}): void {
  const { tenant, settings, products, categories, suppliers, filterLabel } = params;
  const catMap = new Map(categories.map((c) => [c.id, c.name]));
  const supMap = new Map(suppliers.map((s) => [s.id, s.name]));

  const wb = XLSX.utils.book_new();
  const metaRows = [
    { Champ: 'Entreprise', Valeur: tenant.name },
    { Champ: 'Document', Valeur: 'Catalogue Produits & Valeur de Stock' },
    { Champ: 'Filtre', Valeur: filterLabel || 'Tous les produits' },
    { Champ: 'Nombre d’articles', Valeur: products.length },
    { Champ: 'Devise', Valeur: settings.currency },
    { Champ: 'Exporté le', Valeur: formatDateTime(new Date().toISOString(), settings.date_format) },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(metaRows), 'Résumé');

  const productRows = products.map((p) => {
    const mbb = p.sale_price - p.purchase_price;
    const stockCostVal = p.purchase_price * p.stock_qty;
    const stockRetailVal = p.sale_price * p.stock_qty;
    return {
      SKU: p.sku,
      'Code-barres': p.barcode,
      Produit: p.name,
      Catégorie: catMap.get(p.category_id) || '—',
      Fournisseur: p.supplier_id ? supMap.get(p.supplier_id) || '—' : '—',
      "Prix d'achat": p.purchase_price,
      'Prix de vente': p.sale_price,
      'MBB Unitaire': mbb,
      Stock: p.stock_qty,
      'Seuil min': p.min_stock_threshold,
      Expiration: p.expiration_date || '—',
      'Valeur stock (Coût)': stockCostVal,
      'Valeur stock (Vente)': stockRetailVal,
      Statut: p.is_active ? 'Actif' : 'Inactif',
    };
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(productRows), 'Produits');

  const slug = tenant.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  XLSX.writeFile(wb, `Produits-${slug}-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export async function exportProductsCatalogPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  products: Product[];
  categories: Category[];
  suppliers: Supplier[];
  filterLabel?: string;
}): Promise<void> {
  const { tenant, settings, products, categories, suppliers, filterLabel } = params;
  const catMap = new Map(categories.map((c) => [c.id, c.name]));
  const supMap = new Map(suppliers.map((s) => [s.id, s.name]));
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const logo = await loadImageForPdf(tenant.logo_url);

  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 297, 30, 'F');

  let textX = 14;
  if (logo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(14, 4, 22, 22, 2.5, 2.5, 'F');
      const r = Math.min(20 / logo.width, 20 / logo.height);
      const dw = logo.width * r;
      const dh = logo.height * r;
      doc.addImage(logo.dataUrl, logo.format, 14 + (22 - dw) / 2, 4 + (22 - dh) / 2, dw, dh);
      textX = 41;
    } catch {
      // ignore logo error
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(`${tenant.name.toUpperCase()} — CATALOGUE PRODUITS`, textX, 13);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(191, 219, 254);
  doc.text(
    `${filterLabel || 'Tous les articles'} · ${products.length} produit(s) · Devise : ${settings.currency} · Généré le ${formatDateTime(
      new Date().toISOString(),
      settings.date_format
    )}`,
    textX,
    21
  );

  const totalCostValue = products.reduce((s, p) => s + p.purchase_price * p.stock_qty, 0);
  const totalRetailValue = products.reduce((s, p) => s + p.sale_price * p.stock_qty, 0);
  const totalQty = products.reduce((s, p) => s + p.stock_qty, 0);

  let y = 37;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, y, 269, 12, 2, 2, 'FD');
  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(`Articles : ${products.length}`, 18, y + 7.5);
  doc.text(`Unités en stock : ${totalQty}`, 78, y + 7.5);
  doc.text(`Valeur coût : ${formatCurrency(totalCostValue, settings.currency)}`, 145, y + 7.5);
  doc.text(`Valeur vente : ${formatCurrency(totalRetailValue, settings.currency)}`, 280, y + 7.5, {
    align: 'right',
  });
  y += 17;

  const drawHeader = () => {
    doc.setFillColor(7, 31, 73);
    doc.rect(14, y, 269, 8, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('Produit', 16, y + 5.4);
    doc.text('Code-barres / SKU', 84, y + 5.4);
    doc.text('Catégorie', 124, y + 5.4);
    doc.text('Fournisseur', 162, y + 5.4);
    doc.text('Achat', 214, y + 5.4, { align: 'right' });
    doc.text('Vente', 240, y + 5.4, { align: 'right' });
    doc.text('MBB', 262, y + 5.4, { align: 'right' });
    doc.text('Stock', 281, y + 5.4, { align: 'right' });
    y += 10;
  };

  drawHeader();

  for (const p of products) {
    if (y > 194) {
      doc.addPage();
      y = 14;
      drawHeader();
    }
    const mbb = p.sale_price - p.purchase_price;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(7, 31, 73);
    doc.text(p.name.slice(0, 34), 16, y + 3.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);
    doc.text(`${p.barcode} / ${p.sku}`.slice(0, 22), 84, y + 3.5);
    doc.text((catMap.get(p.category_id) || '—').slice(0, 18), 124, y + 3.5);
    doc.text((p.supplier_id ? supMap.get(p.supplier_id) || '—' : '—').slice(0, 16), 162, y + 3.5);
    doc.text(formatCurrency(p.purchase_price, settings.currency), 214, y + 3.5, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(7, 31, 73);
    doc.text(formatCurrency(p.sale_price, settings.currency), 240, y + 3.5, { align: 'right' });
    doc.setTextColor(mbb >= 0 ? 4 : 220, mbb >= 0 ? 120 : 38, mbb >= 0 ? 87 : 38);
    doc.text(formatCurrency(mbb, settings.currency), 262, y + 3.5, { align: 'right' });
    doc.setTextColor(p.stock_qty <= p.min_stock_threshold ? 217 : 7, p.stock_qty <= p.min_stock_threshold ? 119 : 31, p.stock_qty <= p.min_stock_threshold ? 6 : 73);
    doc.text(`${p.stock_qty}`, 281, y + 3.5, { align: 'right' });

    y += 6.5;
    doc.setDrawColor(226, 232, 240);
    doc.line(14, y - 0.5, 283, y - 0.5);
  }

  const slug = tenant.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  doc.save(`Catalogue-Produits-${slug}-${new Date().toISOString().slice(0, 10)}.pdf`);
}

export function exportSalesHistoryExcel(params: {
  tenant: Tenant;
  settings: TenantSettings;
  sales: Sale[];
  saleItems?: SaleItem[];
  filterLabel?: string;
}): void {
  const { tenant, settings, sales, saleItems = [], filterLabel } = params;
  const wb = XLSX.utils.book_new();

  const totalRevenue = sales
    .filter((s) => s.status !== 'cancelled' && s.status !== 'refunded')
    .reduce((sum, s) => sum + s.total, 0);
  const totalPaid = sales
    .filter((s) => s.status !== 'cancelled' && s.status !== 'refunded')
    .reduce((sum, s) => sum + s.paid_amount, 0);

  const summaryRows = [
    { Champ: 'Entreprise', Valeur: tenant.name },
    { Champ: 'Document', Valeur: 'Historique des Ventes' },
    { Champ: 'Filtre', Valeur: filterLabel || 'Toutes les ventes' },
    { Champ: 'Nombre de tickets', Valeur: sales.length },
    { Champ: 'Total Ventes TTC (actives)', Valeur: totalRevenue },
    { Champ: 'Total Encaissé', Valeur: totalPaid },
    { Champ: 'Devise', Valeur: settings.currency },
    { Champ: 'Exporté le', Valeur: formatDateTime(new Date().toISOString(), settings.date_format) },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Résumé');

  const saleRows = sales.map((s) => ({
    'N° Facture': s.sale_number,
    Date: formatDateTime(s.created_at, settings.date_format),
    Magasin: s.store_name || 'Principal',
    Client: s.customer_name || 'Client comptoir',
    Caissier: s.cashier_name,
    'Sous-total': s.subtotal,
    Remise: (s.discount_amount || 0) + (s.promo_discount_amount || 0) + (s.loyalty_discount_amount || 0),
    TVA: s.tax_amount,
    'Total TTC': s.total,
    Encaissé: s.paid_amount,
    'Reste / Crédit': Math.max(0, s.total - s.paid_amount),
    Paiement: PAYMENT_METHOD_LABELS_BI[s.payment_method] || s.payment_method,
    Statut: s.status,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(saleRows), 'Ventes');

  if (saleItems.length > 0) {
    const saleMap = new Map(sales.map((s) => [s.id, s]));
    const detailRows = saleItems
      .filter((i) => saleMap.has(i.sale_id))
      .map((i) => {
        const s = saleMap.get(i.sale_id)!;
        return {
          'N° Facture': s.sale_number,
          Date: formatDateTime(s.created_at, settings.date_format),
          Article: i.product_name,
          Quantité: i.quantity,
          'Prix Unitaire': i.unit_price,
          'Total Ligne': i.line_total,
        };
      });
    if (detailRows.length > 0) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detailRows), 'Détails Articles');
    }
  }

  const slug = tenant.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  XLSX.writeFile(wb, `Ventes-${slug}-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export async function printSimpleSalesReportTicket(params: {
  tenant: Tenant;
  settings: TenantSettings;
  periodLabel: string;
  sales: Sale[];
  saleItems: SaleItem[];
}): Promise<void> {
  const { tenant, settings, periodLabel, sales, saleItems } = params;
  const activeSales = sales.filter((sale) => sale.status !== 'cancelled' && sale.status !== 'refunded');
  const activeSaleById = new Map(activeSales.map((sale) => [sale.id, sale]));
  const cashierGroups = new Map<
    string,
    { cashier: string; quantity: number; total: number; lines: Map<string, { product: string; quantity: number; total: number }> }
  >();

  for (const item of saleItems) {
    const sale = activeSaleById.get(item.sale_id);
    if (!sale) continue;

    const cashier = sale.cashier_name || 'Non précisé';
    const group = cashierGroups.get(cashier) || {
      cashier,
      quantity: 0,
      total: 0,
      lines: new Map(),
    };
    const line = group.lines.get(item.product_name) || {
      product: item.product_name,
      quantity: 0,
      total: 0,
    };
    line.quantity += item.quantity;
    line.total += item.line_total;
    group.quantity += item.quantity;
    group.total += item.line_total;
    group.lines.set(item.product_name, line);
    cashierGroups.set(cashier, group);
  }

  const groups = Array.from(cashierGroups.values()).sort((a, b) => a.cashier.localeCompare(b.cashier));
  const totalRevenue = activeSales.reduce((sum, sale) => sum + sale.total, 0);
  const totalQuantity = groups.reduce((sum, group) => sum + group.quantity, 0);
  const e = escapeHtmlForPrint;
  const rowsHtml = groups.length
    ? groups
        .map((group) => {
          const cashierLines = Array.from(group.lines.values())
            .sort((a, b) => a.product.localeCompare(b.product))
            .map(
              (line) => `<tr>
                <td class="product">${e(line.product)}</td>
                <td class="num">${e(line.quantity)}</td>
                <td class="num amount">${e(formatCurrency(line.total, settings.currency))}</td>
              </tr>`
            )
            .join('');
          return `<tbody class="cashier-group">
            <tr class="cashier-row">
              <td colspan="3"><span class="cashier">${e(group.cashier)}</span><span class="cashier-meta">${e(group.quantity)} article(s) · ${e(formatCurrency(group.total, settings.currency))}</span></td>
            </tr>
            ${cashierLines}
          </tbody>`;
        })
        .join('')
    : '<tbody><tr><td class="empty" colspan="3">Aucun produit vendu pour cette période.</td></tr></tbody>';
  const logoHtml = tenant.logo_url
    ? `<img class="logo" src="${e(tenant.logo_url)}" alt="" />`
    : '';
  const html = `<!doctype html>
    <html lang="fr">
    <head>
      <meta charset="utf-8" />
      <title>Ticket récapitulatif des ventes</title>
      <style>
        @page { size: A4; margin: 14mm; }
        body { margin: 0; color: #071F49; font: 12px Arial, sans-serif; background: #fff; }
        .header { display: flex; align-items: center; gap: 14px; border-bottom: 4px solid #0875F9; padding: 0 0 14px; }
        .logo { max-width: 72px; max-height: 56px; object-fit: contain; }
        h1 { margin: 0; font-size: 22px; letter-spacing: -.3px; }
        .muted { color: #64748B; margin-top: 5px; font-size: 11px; }
        .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 16px 0; }
        .metric { border: 1px solid #DCE8F5; border-radius: 10px; background: #F8FBFF; padding: 10px 12px; }
        .metric-label { display: block; color: #64748B; font-size: 10px; text-transform: uppercase; letter-spacing: .5px; }
        .metric strong { display: block; margin-top: 3px; font-size: 16px; }
        table { width: 100%; border-collapse: collapse; }
        th { background: #071F49; color: #fff; padding: 9px 10px; text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: .45px; }
        td { border-bottom: 1px solid #E2E8F0; padding: 7px 10px; }
        .cashier-row td { background: #EFF6FF; border-bottom: 1px solid #BFDBFE; padding: 8px 10px; }
        .cashier { color: #071F49; font-size: 13px; font-weight: 800; }
        .cashier-meta { float: right; color: #475569; font-size: 10px; }
        .product { padding-left: 18px; font-weight: 600; }
        .amount { font-weight: 700; }
        .num { text-align: right; white-space: nowrap; }
        .empty { color: #64748B; text-align: center; padding: 24px; }
        tfoot td { border-top: 3px solid #071F49; border-bottom: 0; font-weight: 800; font-size: 14px; padding-top: 11px; }
        .footer { display: flex; justify-content: space-between; margin-top: 16px; color: #64748B; font-size: 10px; }
        tr { break-inside: avoid; }
      </style>
    </head>
    <body>
      <header class="header">
        ${logoHtml}
        <div>
          <h1>Ventes — ticket récapitulatif</h1>
          <div class="muted">${e(tenant.name)} · ${e(periodLabel)}</div>
        </div>
      </header>
      <div class="summary">
        <div class="metric"><span class="metric-label">Ventes</span><strong>${activeSales.length}</strong></div>
        <div class="metric"><span class="metric-label">Articles vendus</span><strong>${totalQuantity}</strong></div>
        <div class="metric"><span class="metric-label">Chiffre d'affaires</span><strong>${e(formatCurrency(totalRevenue, settings.currency))}</strong></div>
      </div>
      <table>
        <thead><tr><th>Produit vendu</th><th class="num">Quantité</th><th class="num">Total</th></tr></thead>
        ${rowsHtml}
        <tfoot><tr><td>TOTAL DES VENTES</td><td class="num">${totalQuantity}</td><td class="num">${e(
          formatCurrency(totalRevenue, settings.currency)
        )}</td></tr></tfoot>
      </table>
      <div class="footer"><span>Rapport généré par POS_TECH</span><span>Imprimé le ${e(formatDateTime(new Date().toISOString(), settings.date_format))}</span></div>
    </body>
    </html>`;

  await printHtmlViaHiddenFrame(html);
}

export async function exportSalesHistoryPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  sales: Sale[];
  filterLabel?: string;
}): Promise<void> {
  const { tenant, settings, sales, filterLabel } = params;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const logo = await loadImageForPdf(tenant.logo_url);

  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 297, 30, 'F');

  let textX = 14;
  if (logo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(14, 4, 22, 22, 2.5, 2.5, 'F');
      const r = Math.min(20 / logo.width, 20 / logo.height);
      const dw = logo.width * r;
      const dh = logo.height * r;
      doc.addImage(logo.dataUrl, logo.format, 14 + (22 - dw) / 2, 4 + (22 - dh) / 2, dw, dh);
      textX = 41;
    } catch {
      // ignore logo error
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(`${tenant.name.toUpperCase()} — HISTORIQUE DES VENTES`, textX, 13);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(191, 219, 254);
  doc.text(
    `${filterLabel || 'Toutes les ventes'} · ${sales.length} facture(s) · Devise : ${settings.currency} · Généré le ${formatDateTime(
      new Date().toISOString(),
      settings.date_format
    )}`,
    textX,
    21
  );

  const activeSales = sales.filter((s) => s.status !== 'cancelled' && s.status !== 'refunded');
  const totalRevenue = activeSales.reduce((sum, s) => sum + s.total, 0);
  const totalPaid = activeSales.reduce((sum, s) => sum + s.paid_amount, 0);

  let y = 37;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, y, 269, 12, 2, 2, 'FD');
  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(`Total Factures : ${sales.length}`, 18, y + 7.5);
  doc.text(`CA Net TTC : ${formatCurrency(totalRevenue, settings.currency)}`, 96, y + 7.5);
  doc.text(`Total Encaissé : ${formatCurrency(totalPaid, settings.currency)}`, 190, y + 7.5);
  doc.text(`Crédit / Solde : ${formatCurrency(Math.max(0, totalRevenue - totalPaid), settings.currency)}`, 280, y + 7.5, {
    align: 'right',
  });
  y += 17;

  const drawHeader = () => {
    doc.setFillColor(7, 31, 73);
    doc.rect(14, y, 269, 8, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('N° Facture', 16, y + 5.4);
    doc.text('Date', 56, y + 5.4);
    doc.text('Client', 96, y + 5.4);
    doc.text('Caissier', 142, y + 5.4);
    doc.text('Paiement', 180, y + 5.4);
    doc.text('Statut', 216, y + 5.4);
    doc.text('Encaissé', 252, y + 5.4, { align: 'right' });
    doc.text('Total TTC', 281, y + 5.4, { align: 'right' });
    y += 10;
  };

  drawHeader();

  const statusText: Record<Sale['status'], string> = {
    completed: 'Payée',
    partial: 'Partiel / Crédit',
    cancelled: 'Annulée',
    refunded: 'Remboursée',
  };

  for (const s of sales) {
    if (y > 194) {
      doc.addPage();
      y = 14;
      drawHeader();
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(7, 31, 73);
    doc.text(s.sale_number, 16, y + 3.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);
    doc.text(formatDateTime(s.created_at, settings.date_format), 56, y + 3.5);
    doc.text((s.customer_name || 'Client comptoir').slice(0, 22), 96, y + 3.5);
    doc.text(s.cashier_name.slice(0, 18), 142, y + 3.5);
    doc.text((PAYMENT_METHOD_LABELS_BI[s.payment_method] || s.payment_method).slice(0, 16), 180, y + 3.5);
    doc.text(statusText[s.status] || s.status, 216, y + 3.5);
    doc.text(formatCurrency(s.paid_amount, settings.currency), 252, y + 3.5, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(7, 31, 73);
    doc.text(formatCurrency(s.total, settings.currency), 281, y + 3.5, { align: 'right' });

    y += 6.5;
    doc.setDrawColor(226, 232, 240);
    doc.line(14, y - 0.5, 283, y - 0.5);
  }

  const slug = tenant.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  doc.save(`Historique-Ventes-${slug}-${new Date().toISOString().slice(0, 10)}.pdf`);
}

