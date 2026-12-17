import { db } from '../offline/dexieDb';
import { getSupabaseClient, isSupabaseConfigured } from '../database/supabaseClient';
import { generateUuid } from '../utils/formatters';
import { cleanupKeepOnlyClavens } from '../offline/seedLocalData';
import { recordAuditEvent } from '../services/auditService';
import { isPlatformSuperAdminEmail } from '../utils/superAdminAuth';
import type { Category, Customer, Product, Supplier, SyncQueueItem } from '../types/database';

export interface SyncProgress {
  isSyncing: boolean;
  pendingCount: number;
  lastSyncAt: string | null;
  lastError: string | null;
  mode: 'supabase' | 'local';
}

const DEVICE_ID_KEY = 'pos_tech_device_id';
const LEGACY_DEVICE_ID_KEY = 'pos_pro_device_id';
const LAST_SYNC_KEY = 'pos_tech_last_sync_at';
const LEGACY_LAST_SYNC_KEY = 'pos_pro_last_sync_at';

const DEMO_ONLY_USER_IDS = new Set([
  'aaaa2222-2222-4222-8222-222222222222',
  'aaaa3333-3333-4333-8333-333333333333',
  'aaaa4444-4444-4444-8444-444444444444',
  'aaaa5555-5555-4555-8555-555555555555',
]);

const DEMO_USER_IDS = new Set([
  'aaaa1111-1111-4111-8111-111111111111',
  ...DEMO_ONLY_USER_IDS,
]);

export const DEMO_TENANT_IDS = new Set([
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
]);
const REMOVED_DEMO_TENANT_ID = '22222222-2222-4222-8222-222222222222';

function sanitizeActorId(actorId: string | undefined, authUserId: string | undefined): string | null {
  if (!actorId || DEMO_USER_IDS.has(actorId)) {
    return authUserId || null;
  }
  return actorId;
}

function sanitizeRecordForSupabase(
  tableName: string,
  record: Record<string, unknown>,
  authUserId?: string
): Record<string, unknown> {
  const clean = { ...record };
  delete clean.visual_key;
  delete clean.synced;
  delete clean.customer_name;

  if (tableName === 'products') {
    if (!clean.expiration_date) {
      clean.expiration_date = null;
    }
    if (!clean.supplier_id) {
      clean.supplier_id = null;
    }
    if (!clean.supplier_name) {
      clean.supplier_name = null;
    }
  } else if (tableName === 'sales') {
    clean.cashier_id = sanitizeActorId(clean.cashier_id as string | undefined, authUserId);
    if (!clean.store_id) clean.store_id = null;
  } else if (tableName === 'mobile_money_transactions') {
    clean.cashier_id = sanitizeActorId(clean.cashier_id as string | undefined, authUserId);
  } else if (tableName === 'purchases') {
    clean.created_by = sanitizeActorId(clean.created_by as string | undefined, authUserId);
  } else if (tableName === 'cash_registers') {
    clean.opened_by = sanitizeActorId(clean.opened_by as string | undefined, authUserId);
  } else if (tableName === 'cash_sessions') {
    clean.opened_by = sanitizeActorId(clean.opened_by as string | undefined, authUserId);
    if (clean.closed_by) {
      clean.closed_by = sanitizeActorId(clean.closed_by as string | undefined, authUserId);
    }
  } else if (tableName === 'sale_returns') {
    clean.processed_by = sanitizeActorId(clean.processed_by as string | undefined, authUserId);
    if (!clean.session_id) clean.session_id = null;
  } else if (tableName === 'promotions') {
    if (clean.created_by) {
      clean.created_by = sanitizeActorId(clean.created_by as string | undefined, authUserId);
    }
    if (!clean.end_at) clean.end_at = null;
  } else if (tableName === 'stock_batches') {
    if (!clean.expiration_date) clean.expiration_date = null;
    if (!clean.purchase_id) clean.purchase_id = null;
    if (!clean.supplier_id) clean.supplier_id = null;
  } else if (tableName === 'inventory_counts') {
    clean.counted_by = sanitizeActorId(clean.counted_by as string | undefined, authUserId);
    if (clean.validated_by) {
      clean.validated_by = sanitizeActorId(clean.validated_by as string | undefined, authUserId);
    }
    if (!clean.category_id) clean.category_id = null;
    if (!clean.validated_at) clean.validated_at = null;
  } else if (tableName === 'supplier_payments') {
    clean.paid_by = sanitizeActorId(clean.paid_by as string | undefined, authUserId);
    if (!clean.purchase_id) clean.purchase_id = null;
    if (!clean.session_id) clean.session_id = null;
  } else if (tableName === 'loyalty_transactions') {
    clean.user_id = sanitizeActorId(clean.user_id as string | undefined, authUserId);
    if (!clean.sale_id) clean.sale_id = null;
  } else if (tableName === 'stock_transfers') {
    clean.created_by = sanitizeActorId(clean.created_by as string | undefined, authUserId);
    if (clean.received_by) {
      clean.received_by = sanitizeActorId(clean.received_by as string | undefined, authUserId);
    }
    if (!clean.received_at) clean.received_at = null;
  } else if (tableName === 'quotes') {
    clean.created_by = sanitizeActorId(clean.created_by as string | undefined, authUserId);
    if (!clean.customer_id) clean.customer_id = null;
    if (!clean.store_id) clean.store_id = null;
    if (!clean.converted_sale_id) clean.converted_sale_id = null;
  } else if (tableName === 'employees') {
    if (!clean.store_id) clean.store_id = null;
    if (!clean.linked_user_id) clean.linked_user_id = null;
  } else if (tableName === 'employee_attendances') {
    if (clean.recorded_by) {
      clean.recorded_by = sanitizeActorId(clean.recorded_by as string | undefined, authUserId);
    } else {
      clean.recorded_by = null;
    }
  } else if (tableName === 'employee_leaves') {
    if (!clean.approved_at) clean.approved_at = null;
  } else if (tableName === 'employee_payrolls') {
    if (clean.created_by) {
      clean.created_by = sanitizeActorId(clean.created_by as string | undefined, authUserId);
    } else {
      clean.created_by = null;
    }
    if (!clean.paid_at) clean.paid_at = null;
    if (!clean.expense_id) clean.expense_id = null;
  } else if (
    tableName === 'stock_movements' ||
    tableName === 'cash_transactions' ||
    tableName === 'expenses' ||
    tableName === 'audit_logs'
  ) {
    clean.user_id = sanitizeActorId(clean.user_id as string | undefined, authUserId);
  }

  return clean;
}

function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_ID_KEY) || localStorage.getItem(LEGACY_DEVICE_ID_KEY);
  if (!id) {
    id = `POS-${generateUuid().slice(0, 8).toUpperCase()}`;
  }
  localStorage.setItem(DEVICE_ID_KEY, id);
  localStorage.removeItem(LEGACY_DEVICE_ID_KEY);
  return id;
}

export function getLastSyncAt(): string {
  const saved = localStorage.getItem(LAST_SYNC_KEY) || localStorage.getItem(LEGACY_LAST_SYNC_KEY);
  if (saved) {
    localStorage.setItem(LAST_SYNC_KEY, saved);
    localStorage.removeItem(LEGACY_LAST_SYNC_KEY);
    return saved;
  }
  return new Date(Date.now() - 2 * 60_000).toISOString();
}

export async function enqueueSyncOperation(params: {
  tenantId: string;
  clientOpId?: string;
  tableName: string;
  operation: SyncQueueItem['operation'];
  recordId: string;
  payload: unknown;
}): Promise<void> {
  const now = new Date().toISOString();
  await db.syncQueue.add({
    id: generateUuid(),
    tenant_id: params.tenantId,
    client_op_id: params.clientOpId || generateUuid(),
    table_name: params.tableName,
    operation: params.operation,
    record_id: params.recordId,
    payload: JSON.stringify(params.payload),
    status: 'pending',
    retry_count: 0,
    created_at: now,
    updated_at: now,
  });
}

export async function checkTenantLinkedInSupabase(tenantId: string): Promise<boolean> {
  const supabase = getSupabaseClient();
  if (!supabase) return false;
  const { data: sess } = await supabase.auth.getSession();
  const authUser = sess.session?.user;
  if (!authUser) return false;

  const { data } = await supabase
    .from('tenants')
    .select('id')
    .eq('id', tenantId)
    .maybeSingle();

  return Boolean(data?.id);
}

export async function pullTenantFromSupabase(tenantId: string): Promise<{ pulled: number; error?: string }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { pulled: 0 };

  const { data: sess } = await supabase.auth.getSession();
  if (!sess.session?.user) {
    return { pulled: 0, error: 'Session Supabase Auth requise pour importer les données.' };
  }

  let pulled = 0;
  try {
    const existingProducts = await db.products.where('tenant_id').equals(tenantId).toArray();
    const visualKeyById = new Map(existingProducts.map((p) => [p.id, p.visual_key]));

    const [
      catRes,
      prodRes,
      custRes,
      supRes,
      salesRes,
      saleItemsRes,
      payRes,
      purRes,
      purItemsRes,
      movRes,
      regRes,
      sessionRes,
      cashTxRes,
      expRes,
      mmRes,
      auditRes,
      returnsRes,
      promoRes,
      barcodesRes,
      batchesRes,
      invCountsRes,
      invLinesRes,
      supPaysRes,
      loyaltyRes,
      storesRes,
      storeStocksRes,
      transfersRes,
      transferItemsRes,
      quotesRes,
      employeesRes,
      attendancesRes,
      leavesRes,
      payrollsRes,
      setRes,
    ] = await Promise.all([
      supabase.from('categories').select('*').eq('tenant_id', tenantId),
      supabase.from('products').select('*').eq('tenant_id', tenantId),
      supabase.from('customers').select('*').eq('tenant_id', tenantId),
      supabase.from('suppliers').select('*').eq('tenant_id', tenantId),
      supabase.from('sales').select('*').eq('tenant_id', tenantId),
      supabase.from('sale_items').select('*').eq('tenant_id', tenantId),
      supabase.from('payments').select('*').eq('tenant_id', tenantId),
      supabase.from('purchases').select('*').eq('tenant_id', tenantId),
      supabase.from('purchase_items').select('*').eq('tenant_id', tenantId),
      supabase.from('stock_movements').select('*').eq('tenant_id', tenantId),
      supabase.from('cash_registers').select('*').eq('tenant_id', tenantId),
      supabase.from('cash_sessions').select('*').eq('tenant_id', tenantId),
      supabase.from('cash_transactions').select('*').eq('tenant_id', tenantId),
      supabase.from('expenses').select('*').eq('tenant_id', tenantId),
      supabase.from('mobile_money_transactions').select('*').eq('tenant_id', tenantId),
      supabase.from('audit_logs').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(500),
      supabase.from('sale_returns').select('*').eq('tenant_id', tenantId),
      supabase.from('promotions').select('*').eq('tenant_id', tenantId),
      supabase.from('product_barcodes').select('*').eq('tenant_id', tenantId),
      supabase.from('stock_batches').select('*').eq('tenant_id', tenantId),
      supabase.from('inventory_counts').select('*').eq('tenant_id', tenantId),
      supabase.from('inventory_count_lines').select('*').eq('tenant_id', tenantId),
      supabase.from('supplier_payments').select('*').eq('tenant_id', tenantId),
      supabase.from('loyalty_transactions').select('*').eq('tenant_id', tenantId),
      supabase.from('stores').select('*').eq('tenant_id', tenantId),
      supabase.from('store_stocks').select('*').eq('tenant_id', tenantId),
      supabase.from('stock_transfers').select('*').eq('tenant_id', tenantId),
      supabase.from('stock_transfer_items').select('*').eq('tenant_id', tenantId),
      supabase.from('quotes').select('*').eq('tenant_id', tenantId),
      supabase.from('employees').select('*').eq('tenant_id', tenantId),
      supabase.from('employee_attendances').select('*').eq('tenant_id', tenantId),
      supabase.from('employee_leaves').select('*').eq('tenant_id', tenantId),
      supabase.from('employee_payrolls').select('*').eq('tenant_id', tenantId),
      supabase.from('tenant_settings').select('*').eq('tenant_id', tenantId).maybeSingle(),
    ]);

    if (catRes.data?.length) {
      await db.categories.bulkPut(catRes.data);
      pulled += catRes.data.length;
    }
    if (prodRes.data?.length) {
      const mappedProducts = prodRes.data.map((p) => ({
        ...p,
        visual_key: visualKeyById.get(p.id),
      }));
      await db.products.bulkPut(mappedProducts);
      pulled += mappedProducts.length;
    }
    if (custRes.data?.length) {
      await db.customers.bulkPut(custRes.data);
      pulled += custRes.data.length;
    }
    if (supRes.data?.length) {
      await db.suppliers.bulkPut(supRes.data);
      pulled += supRes.data.length;
    }
    if (salesRes.data?.length) {
      const mapped = salesRes.data.map((s) => ({ ...s, synced: true }));
      await db.sales.bulkPut(mapped);
      pulled += mapped.length;
    }
    if (saleItemsRes.data?.length) {
      await db.saleItems.bulkPut(saleItemsRes.data);
      pulled += saleItemsRes.data.length;
    }
    if (payRes.data?.length) {
      await db.payments.bulkPut(payRes.data);
      pulled += payRes.data.length;
    }
    if (purRes.data?.length) {
      await db.purchases.bulkPut(purRes.data);
      pulled += purRes.data.length;
    }
    if (purItemsRes.data?.length) {
      await db.purchaseItems.bulkPut(purItemsRes.data);
      pulled += purItemsRes.data.length;
    }
    if (movRes.data?.length) {
      await db.stockMovements.bulkPut(movRes.data);
      pulled += movRes.data.length;
    }
    if (regRes.data?.length) {
      await db.cashRegisters.bulkPut(regRes.data);
      pulled += regRes.data.length;
    }
    if (sessionRes.data?.length) {
      await db.cashSessions.bulkPut(sessionRes.data);
      pulled += sessionRes.data.length;
    }
    if (cashTxRes.data?.length) {
      await db.cashTransactions.bulkPut(cashTxRes.data);
      pulled += cashTxRes.data.length;
    }
    if (expRes.data?.length) {
      await db.expenses.bulkPut(expRes.data);
      pulled += expRes.data.length;
    }
    if (mmRes.data?.length) {
      await db.mobileMoneyTransactions.bulkPut(mmRes.data);
      pulled += mmRes.data.length;
    }
    if (auditRes.data?.length) {
      await db.auditLogs.bulkPut(auditRes.data);
      pulled += auditRes.data.length;
    }
    if (returnsRes.data?.length) {
      await db.saleReturns.bulkPut(returnsRes.data);
      pulled += returnsRes.data.length;
    }
    if (promoRes.data?.length) {
      await db.promotions.bulkPut(promoRes.data);
      pulled += promoRes.data.length;
    }
    if (barcodesRes.data?.length) {
      await db.productBarcodes.bulkPut(barcodesRes.data);
      pulled += barcodesRes.data.length;
    }
    if (batchesRes.data?.length) {
      await db.stockBatches.bulkPut(batchesRes.data);
      pulled += batchesRes.data.length;
    }
    if (invCountsRes.data?.length) {
      await db.inventoryCounts.bulkPut(invCountsRes.data);
      pulled += invCountsRes.data.length;
    }
    if (invLinesRes.data?.length) {
      await db.inventoryCountLines.bulkPut(invLinesRes.data);
      pulled += invLinesRes.data.length;
    }
    if (supPaysRes.data?.length) {
      await db.supplierPayments.bulkPut(supPaysRes.data);
      pulled += supPaysRes.data.length;
    }
    if (loyaltyRes.data?.length) {
      await db.loyaltyTransactions.bulkPut(loyaltyRes.data);
      pulled += loyaltyRes.data.length;
    }
    if (storesRes.data?.length) {
      await db.stores.bulkPut(storesRes.data);
      pulled += storesRes.data.length;
    }
    if (storeStocksRes.data?.length) {
      await db.storeStocks.bulkPut(storeStocksRes.data);
      pulled += storeStocksRes.data.length;
    }
    if (transfersRes.data?.length) {
      await db.stockTransfers.bulkPut(transfersRes.data);
      pulled += transfersRes.data.length;
    }
    if (transferItemsRes.data?.length) {
      await db.stockTransferItems.bulkPut(transferItemsRes.data);
      pulled += transferItemsRes.data.length;
    }
    if (quotesRes.data?.length) {
      await db.quotes.bulkPut(quotesRes.data);
      pulled += quotesRes.data.length;
    }
    if (employeesRes.data?.length) {
      await db.employees.bulkPut(employeesRes.data);
      pulled += employeesRes.data.length;
    }
    if (attendancesRes.data?.length) {
      await db.employeeAttendances.bulkPut(attendancesRes.data);
      pulled += attendancesRes.data.length;
    }
    if (leavesRes.data?.length) {
      await db.employeeLeaves.bulkPut(leavesRes.data);
      pulled += leavesRes.data.length;
    }
    if (payrollsRes.data?.length) {
      await db.employeePayrolls.bulkPut(payrollsRes.data);
      pulled += payrollsRes.data.length;
    }
    if (setRes.data) {
      await db.tenantSettings.put(setRes.data);
      pulled += 1;
    }

    return { pulled };
  } catch (err) {
    return {
      pulled,
      error: err instanceof Error ? err.message : 'Erreur lecture Supabase',
    };
  }
}

export async function pushTenantSnapshotToSupabase(tenantId: string): Promise<{ pushed: number; error?: string }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { pushed: 0, error: 'Client Supabase non configuré.' };
  }

  const { data: sessionData } = await supabase.auth.getSession();
  const authUserId = sessionData.session?.user?.id;
  if (!authUserId) {
    return {
      pushed: 0,
      error: "Session Supabase Auth requise. Connectez-vous avec votre email et mot de passe Supabase ci-dessus avant d'exporter.",
    };
  }

  const isLinked = await checkTenantLinkedInSupabase(tenantId);
  if (!isLinked) {
    return {
      pushed: 0,
      error:
        "Cette entreprise est uniquement locale (démo). Cliquez sur « Initialiser mon entreprise sur Supabase » ci-dessous pour la créer sur PostgreSQL avec votre compte.",
    };
  }

  let pushed = 0;
  try {
    const [
      tenant,
      settings,
      categories,
      products,
      customers,
      suppliers,
      registers,
      cashSessions,
      sales,
      saleItems,
      payments,
      purchases,
      purchaseItems,
      stockMovements,
      cashTransactions,
      expenses,
      mobileMoneyTransactions,
      auditLogs,
      saleReturns,
      promotions,
      productBarcodes,
      stockBatches,
      inventoryCounts,
      inventoryCountLines,
      supplierPayments,
      loyaltyTransactions,
      stores,
      storeStocks,
      stockTransfers,
      stockTransferItems,
      quotes,
      employees,
      employeeAttendances,
      employeeLeaves,
      employeePayrolls,
    ] = await Promise.all([
      db.tenants.get(tenantId),
      db.tenantSettings.where('tenant_id').equals(tenantId).first(),
      db.categories.where('tenant_id').equals(tenantId).toArray(),
      db.products.where('tenant_id').equals(tenantId).toArray(),
      db.customers.where('tenant_id').equals(tenantId).toArray(),
      db.suppliers.where('tenant_id').equals(tenantId).toArray(),
      db.cashRegisters.where('tenant_id').equals(tenantId).toArray(),
      db.cashSessions.where('tenant_id').equals(tenantId).toArray(),
      db.sales.where('tenant_id').equals(tenantId).toArray(),
      db.saleItems.where('tenant_id').equals(tenantId).toArray(),
      db.payments.where('tenant_id').equals(tenantId).toArray(),
      db.purchases.where('tenant_id').equals(tenantId).toArray(),
      db.purchaseItems.where('tenant_id').equals(tenantId).toArray(),
      db.stockMovements.where('tenant_id').equals(tenantId).toArray(),
      db.cashTransactions.where('tenant_id').equals(tenantId).toArray(),
      db.expenses.where('tenant_id').equals(tenantId).toArray(),
      db.mobileMoneyTransactions.where('tenant_id').equals(tenantId).toArray(),
      db.auditLogs.where('tenant_id').equals(tenantId).toArray(),
      db.saleReturns.where('tenant_id').equals(tenantId).toArray(),
      db.promotions.where('tenant_id').equals(tenantId).toArray(),
      db.productBarcodes.where('tenant_id').equals(tenantId).toArray(),
      db.stockBatches.where('tenant_id').equals(tenantId).toArray(),
      db.inventoryCounts.where('tenant_id').equals(tenantId).toArray(),
      db.inventoryCountLines.where('tenant_id').equals(tenantId).toArray(),
      db.supplierPayments.where('tenant_id').equals(tenantId).toArray(),
      db.loyaltyTransactions.where('tenant_id').equals(tenantId).toArray(),
      db.stores.where('tenant_id').equals(tenantId).toArray(),
      db.storeStocks.where('tenant_id').equals(tenantId).toArray(),
      db.stockTransfers.where('tenant_id').equals(tenantId).toArray(),
      db.stockTransferItems.where('tenant_id').equals(tenantId).toArray(),
      db.quotes.where('tenant_id').equals(tenantId).toArray(),
      db.employees.where('tenant_id').equals(tenantId).toArray(),
      db.employeeAttendances.where('tenant_id').equals(tenantId).toArray(),
      db.employeeLeaves.where('tenant_id').equals(tenantId).toArray(),
      db.employeePayrolls.where('tenant_id').equals(tenantId).toArray(),
    ]);

    if (tenant) {
      const { error } = await supabase.from('tenants').upsert(tenant, { onConflict: 'id' });
      if (error) throw error;
      pushed += 1;
    }
    if (settings) {
      const { error } = await supabase.from('tenant_settings').upsert(settings, { onConflict: 'tenant_id' });
      if (error) throw error;
      pushed += 1;
    }
    if (categories.length) {
      const { error } = await supabase.from('categories').upsert(categories, { onConflict: 'id' });
      if (error) throw error;
      pushed += categories.length;
    }
    if (products.length) {
      const cleanProducts = products.map((p) => sanitizeRecordForSupabase('products', p as unknown as Record<string, unknown>, authUserId));
      const { error } = await supabase.from('products').upsert(cleanProducts, { onConflict: 'id' });
      if (error) {
        if ((error.message || '').includes('supplier_')) {
          const fallbackProducts = cleanProducts.map((p) => {
            const copy = { ...p };
            delete copy.supplier_id;
            delete copy.supplier_name;
            return copy;
          });
          const { error: fbErr } = await supabase.from('products').upsert(fallbackProducts, { onConflict: 'id' });
          if (fbErr) throw fbErr;
        } else {
          throw error;
        }
      }
      pushed += cleanProducts.length;
    }
    if (customers.length) {
      const { error } = await supabase.from('customers').upsert(customers, { onConflict: 'id' });
      if (error) throw error;
      pushed += customers.length;
    }
    if (stores.length) {
      const { error } = await supabase.from('stores').upsert(stores, { onConflict: 'id' });
      if (error) throw error;
      pushed += stores.length;
    }
    if (suppliers.length) {
      const { error } = await supabase.from('suppliers').upsert(suppliers, { onConflict: 'id' });
      if (error) throw error;
      pushed += suppliers.length;
    }
    if (registers.length) {
      const cleanRegs = registers.map((r) => sanitizeRecordForSupabase('cash_registers', r as unknown as Record<string, unknown>, authUserId));
      const { error } = await supabase.from('cash_registers').upsert(cleanRegs, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanRegs.length;
    }
    if (cashSessions.length) {
      const cleanSessions = cashSessions.map((cs) =>
        sanitizeRecordForSupabase('cash_sessions', cs as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('cash_sessions').upsert(cleanSessions, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
      pushed += cleanSessions.length;
    }
    if (sales.length) {
      const cleanSales = sales.map((s) => sanitizeRecordForSupabase('sales', s as unknown as Record<string, unknown>, authUserId));
      const { error } = await supabase.from('sales').upsert(cleanSales, { onConflict: 'tenant_id,client_op_id' });
      if (error) throw error;
      await Promise.all(sales.map((s) => db.sales.update(s.id, { synced: true })));
      pushed += cleanSales.length;
    }
    if (saleItems.length) {
      const { error } = await supabase.from('sale_items').upsert(saleItems, { onConflict: 'id' });
      if (error) throw error;
      pushed += saleItems.length;
    }
    if (payments.length) {
      const { error } = await supabase.from('payments').upsert(payments, { onConflict: 'id' });
      if (error) throw error;
      pushed += payments.length;
    }
    if (purchases.length) {
      const cleanPurchases = purchases.map((p) => sanitizeRecordForSupabase('purchases', p as unknown as Record<string, unknown>, authUserId));
      const { error } = await supabase.from('purchases').upsert(cleanPurchases, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanPurchases.length;
    }
    if (purchaseItems.length) {
      const { error } = await supabase.from('purchase_items').upsert(purchaseItems, { onConflict: 'id' });
      if (error) throw error;
      pushed += purchaseItems.length;
    }
    if (stockMovements.length) {
      const cleanMovs = stockMovements.map((m) => sanitizeRecordForSupabase('stock_movements', m as unknown as Record<string, unknown>, authUserId));
      const { error } = await supabase.from('stock_movements').upsert(cleanMovs, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanMovs.length;
    }
    if (cashTransactions.length) {
      const cleanTx = cashTransactions.map((t) => sanitizeRecordForSupabase('cash_transactions', t as unknown as Record<string, unknown>, authUserId));
      const { error } = await supabase.from('cash_transactions').upsert(cleanTx, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanTx.length;
    }
    if (expenses.length) {
      const cleanExp = expenses.map((ex) => sanitizeRecordForSupabase('expenses', ex as unknown as Record<string, unknown>, authUserId));
      const { error } = await supabase.from('expenses').upsert(cleanExp, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanExp.length;
    }
    if (mobileMoneyTransactions.length) {
      const cleanMm = mobileMoneyTransactions.map((mm) =>
        sanitizeRecordForSupabase('mobile_money_transactions', mm as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('mobile_money_transactions').upsert(cleanMm, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanMm.length;
    }
    if (auditLogs.length) {
      const cleanAud = auditLogs.map((al) =>
        sanitizeRecordForSupabase('audit_logs', al as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase
        .from('audit_logs')
        .upsert(cleanAud, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
      pushed += cleanAud.length;
    }
    if (saleReturns.length) {
      const cleanReturns = saleReturns.map((sr) =>
        sanitizeRecordForSupabase('sale_returns', sr as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase
        .from('sale_returns')
        .upsert(cleanReturns, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
      pushed += cleanReturns.length;
    }
    if (promotions.length) {
      const cleanPromos = promotions.map((pr) =>
        sanitizeRecordForSupabase('promotions', pr as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase
        .from('promotions')
        .upsert(cleanPromos, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanPromos.length;
    }
    if (productBarcodes.length) {
      const { error } = await supabase.from('product_barcodes').upsert(productBarcodes, { onConflict: 'id' });
      if (error) throw error;
      pushed += productBarcodes.length;
    }
    if (stockBatches.length) {
      const cleanBatches = stockBatches.map((sb) =>
        sanitizeRecordForSupabase('stock_batches', sb as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('stock_batches').upsert(cleanBatches, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanBatches.length;
    }
    if (inventoryCounts.length) {
      const cleanCounts = inventoryCounts.map((ic) =>
        sanitizeRecordForSupabase('inventory_counts', ic as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('inventory_counts').upsert(cleanCounts, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanCounts.length;
    }
    if (inventoryCountLines.length) {
      const { error } = await supabase.from('inventory_count_lines').upsert(inventoryCountLines, { onConflict: 'id' });
      if (error) throw error;
      pushed += inventoryCountLines.length;
    }
    if (supplierPayments.length) {
      const cleanSupPays = supplierPayments.map((sp) =>
        sanitizeRecordForSupabase('supplier_payments', sp as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase
        .from('supplier_payments')
        .upsert(cleanSupPays, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
      pushed += cleanSupPays.length;
    }
    if (loyaltyTransactions.length) {
      const cleanLoyalty = loyaltyTransactions.map((lt) =>
        sanitizeRecordForSupabase('loyalty_transactions', lt as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase
        .from('loyalty_transactions')
        .upsert(cleanLoyalty, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
      pushed += cleanLoyalty.length;
    }
    if (storeStocks.length) {
      const { error } = await supabase.from('store_stocks').upsert(storeStocks, { onConflict: 'id' });
      if (error) throw error;
      pushed += storeStocks.length;
    }
    if (stockTransfers.length) {
      const cleanTransfers = stockTransfers.map((tr) =>
        sanitizeRecordForSupabase('stock_transfers', tr as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('stock_transfers').upsert(cleanTransfers, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanTransfers.length;
    }
    if (stockTransferItems.length) {
      const { error } = await supabase.from('stock_transfer_items').upsert(stockTransferItems, { onConflict: 'id' });
      if (error) throw error;
      pushed += stockTransferItems.length;
    }
    if (quotes.length) {
      const cleanQuotes = quotes.map((q) =>
        sanitizeRecordForSupabase('quotes', q as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('quotes').upsert(cleanQuotes, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanQuotes.length;
    }
    if (employees.length) {
      const cleanEmps = employees.map((emp) =>
        sanitizeRecordForSupabase('employees', emp as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('employees').upsert(cleanEmps, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanEmps.length;
    }
    if (employeeAttendances.length) {
      const cleanAtts = employeeAttendances.map((att) =>
        sanitizeRecordForSupabase('employee_attendances', att as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('employee_attendances').upsert(cleanAtts, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanAtts.length;
    }
    if (employeeLeaves.length) {
      const cleanLeaves = employeeLeaves.map((lv) =>
        sanitizeRecordForSupabase('employee_leaves', lv as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('employee_leaves').upsert(cleanLeaves, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanLeaves.length;
    }
    if (employeePayrolls.length) {
      const cleanPayrolls = employeePayrolls.map((pr) =>
        sanitizeRecordForSupabase('employee_payrolls', pr as unknown as Record<string, unknown>, authUserId)
      );
      const { error } = await supabase.from('employee_payrolls').upsert(cleanPayrolls, { onConflict: 'id' });
      if (error) throw error;
      pushed += cleanPayrolls.length;
    }

    const nowIso = new Date().toISOString();
    localStorage.setItem(LAST_SYNC_KEY, nowIso);
    await db.syncLogs.add({
      id: generateUuid(),
      tenant_id: tenantId,
      device_id: getDeviceId(),
      records_pushed: pushed,
      records_pulled: 0,
      status: 'success',
      duration_ms: 350,
      created_at: nowIso,
    });

    return { pushed };
  } catch (err) {
    return {
      pushed,
      error: err instanceof Error ? err.message : 'Erreur export Supabase',
    };
  }
}

export async function seedDemoCatalogIntoTenant(
  targetTenantId: string,
  sourceTenantId = '11111111-1111-4111-8111-111111111111'
): Promise<{ copied: number; error?: string }> {
  const supabase = getSupabaseClient();
  const now = new Date().toISOString();

  const [srcCategories, srcProducts, srcCustomers, srcSuppliers, targetCategories] = await Promise.all([
    db.categories.where('tenant_id').equals(sourceTenantId).toArray(),
    db.products.where('tenant_id').equals(sourceTenantId).toArray(),
    db.customers.where('tenant_id').equals(sourceTenantId).toArray(),
    db.suppliers.where('tenant_id').equals(sourceTenantId).toArray(),
    db.categories.where('tenant_id').equals(targetTenantId).toArray(),
  ]);

  const catNameMap = new Map<string, string>();
  for (const tc of targetCategories) {
    catNameMap.set(tc.name.toLowerCase(), tc.id);
  }

  const newCategories: Category[] = [];
  const srcCatIdToTargetCatId = new Map<string, string>();

  for (const sc of srcCategories) {
    const existingTargetId = catNameMap.get(sc.name.toLowerCase());
    if (existingTargetId) {
      srcCatIdToTargetCatId.set(sc.id, existingTargetId);
    } else {
      const newCatId = generateUuid();
      srcCatIdToTargetCatId.set(sc.id, newCatId);
      newCategories.push({
        ...sc,
        id: newCatId,
        tenant_id: targetTenantId,
        created_at: now,
        updated_at: now,
      });
    }
  }

  const existingTargetProducts = await db.products.where('tenant_id').equals(targetTenantId).toArray();
  const existingSkus = new Set(existingTargetProducts.map((p) => p.sku));

  const newProducts: Product[] = srcProducts
    .filter((p) => !existingSkus.has(p.sku))
    .map((p) => ({
      ...p,
      id: generateUuid(),
      tenant_id: targetTenantId,
      category_id: srcCatIdToTargetCatId.get(p.category_id) || targetCategories[0]?.id || '',
      created_at: now,
      updated_at: now,
    }));

  const newCustomers: Customer[] = srcCustomers.map((c) => ({
    ...c,
    id: generateUuid(),
    tenant_id: targetTenantId,
    balance_due: 0,
    total_spent: 0,
    visit_count: 0,
    created_at: now,
    updated_at: now,
  }));

  const newSuppliers: Supplier[] = srcSuppliers.map((s) => ({
    ...s,
    id: generateUuid(),
    tenant_id: targetTenantId,
    balance_owed: 0,
    created_at: now,
    updated_at: now,
  }));

  await db.transaction('rw', [db.categories, db.products, db.customers, db.suppliers], async () => {
    if (newCategories.length) await db.categories.bulkPut(newCategories);
    if (newProducts.length) await db.products.bulkPut(newProducts);
    if (newCustomers.length) await db.customers.bulkPut(newCustomers);
    if (newSuppliers.length) await db.suppliers.bulkPut(newSuppliers);
  });

  const copied = newCategories.length + newProducts.length + newCustomers.length + newSuppliers.length;

  if (supabase) {
    const pushRes = await pushTenantSnapshotToSupabase(targetTenantId);
    if (pushRes.error) {
      return { copied, error: pushRes.error };
    }
  }

  return { copied };
}

export async function runSyncCycle(
  tenantId: string,
  simulatedOffline = false,
  includePull = false
): Promise<{
  pushed: number;
  pulled: number;
  failed: number;
  mode: 'supabase' | 'local';
}> {
  if (simulatedOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return { pushed: 0, pulled: 0, failed: 0, mode: isSupabaseConfigured() ? 'supabase' : 'local' };
  }

  const startedAt = Date.now();
  const pendingItems = await db.syncQueue
    .where('tenant_id')
    .equals(tenantId)
    .filter((item) => item.status === 'pending' || item.status === 'failed')
    .sortBy('created_at');

  const supabase = getSupabaseClient();
  let authUserId: string | undefined;
  let tenantLinked = false;

  if (supabase) {
    const { data: sessionData } = await supabase.auth.getSession();
    authUserId = sessionData.session?.user?.id;
    if (authUserId) {
      tenantLinked = await checkTenantLinkedInSupabase(tenantId);
    }
  }

  // When Supabase is configured but user hasn't signed in or tenant is local demo-only,
  // don't burn retry counts against RLS — wait until a linked Supabase session is active.
  if (supabase && (!authUserId || !tenantLinked)) {
    return {
      pushed: 0,
      pulled: 0,
      failed: 0,
      mode: 'local',
    };
  }

  let pushed = 0;
  let pulled = 0;
  let failed = 0;
  let lastError: string | undefined;

  for (const item of pendingItems) {
    try {
      await db.syncQueue.update(item.id, { status: 'syncing', updated_at: new Date().toISOString() });

      if (supabase && authUserId) {
        const parsed = JSON.parse(item.payload);
        if (item.operation === 'checkout_sale') {
          const { sale, items, payments } = parsed;
          const saleDbPayload = sanitizeRecordForSupabase(
            'sales',
            { ...sale, tenant_id: tenantId },
            authUserId
          );
          const { error: saleErr } = await supabase
            .from('sales')
            .upsert(saleDbPayload, { onConflict: 'tenant_id,client_op_id' });
          if (saleErr) throw saleErr;

          if (Array.isArray(items) && items.length > 0) {
            const { error: itemsErr } = await supabase.from('sale_items').upsert(items, { onConflict: 'id' });
            if (itemsErr) throw itemsErr;
          }
          if (Array.isArray(payments) && payments.length > 0) {
            const { error: payErr } = await supabase.from('payments').upsert(payments, { onConflict: 'id' });
            if (payErr) throw payErr;
          }
          await db.sales.update(sale.id, { synced: true });
        } else if (item.operation === 'upsert') {
          const cleanPayload = sanitizeRecordForSupabase(item.table_name, parsed, authUserId);
          const conflictCol = item.table_name === 'tenant_settings' ? 'tenant_id' : 'id';
          const { error } = await supabase.from(item.table_name).upsert(cleanPayload, {
            onConflict: conflictCol,
            ignoreDuplicates:
              item.table_name === 'audit_logs' ||
              item.table_name === 'sale_returns' ||
              item.table_name === 'supplier_payments' ||
              item.table_name === 'loyalty_transactions',
          });
          if (error) {
            if (
              item.table_name === 'products' &&
              (error.message || '').includes('supplier_')
            ) {
              const fallbackPayload = { ...cleanPayload };
              delete fallbackPayload.supplier_id;
              delete fallbackPayload.supplier_name;
              const { error: fbErr } = await supabase
                .from('products')
                .upsert(fallbackPayload, { onConflict: 'id' });
              if (fbErr) throw fbErr;
            } else {
              const isLockedSession =
                item.table_name === 'cash_sessions' &&
                (error.message || '').toLowerCase().includes('verrouill');
              const isImmutableReturn =
                (item.table_name === 'sale_returns' || item.table_name === 'supplier_payments') &&
                (error.message || '').toLowerCase().includes('immuables');
              if (!isLockedSession && !isImmutableReturn) throw error;
            }
          }
        } else if (item.operation === 'delete') {
          const { error } = await supabase.from(item.table_name).delete().eq('id', item.record_id).eq('tenant_id', tenantId);
          if (error) throw error;
        }
      } else if (item.operation === 'checkout_sale') {
        const parsed = JSON.parse(item.payload);
        if (parsed?.sale?.id) {
          await db.sales.update(parsed.sale.id, { synced: true });
        }
      }

      await db.syncQueue.update(item.id, {
        status: 'synced',
        updated_at: new Date().toISOString(),
      });
      pushed++;
    } catch (err) {
      failed++;
      lastError = err instanceof Error ? err.message : 'Erreur de synchronisation';
      await db.syncQueue.update(item.id, {
        status: 'failed',
        retry_count: item.retry_count + 1,
        last_error: lastError,
        updated_at: new Date().toISOString(),
      });
    }
  }

  if (supabase && authUserId && tenantLinked && includePull) {
    const pullRes = await pullTenantFromSupabase(tenantId);
    pulled = pullRes.pulled;
    if (pullRes.error) {
      lastError = pullRes.error;
    }
  }

  const nowIso = new Date().toISOString();
  localStorage.setItem(LAST_SYNC_KEY, nowIso);

  if (pendingItems.length > 0 || pulled > 0) {
    await db.syncLogs.add({
      id: generateUuid(),
      tenant_id: tenantId,
      device_id: getDeviceId(),
      records_pushed: pushed,
      records_pulled: pulled,
      status: failed === 0 ? 'success' : pushed > 0 ? 'partial' : 'failed',
      error_message: lastError,
      duration_ms: Math.max(15, Date.now() - startedAt),
      created_at: nowIso,
    });
  }

  return {
    pushed,
    pulled,
    failed,
    mode: supabase && authUserId && tenantLinked ? 'supabase' : 'local',
  };
}

export async function testSupabaseConnection(): Promise<{ ok: boolean; message: string }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: false, message: 'URL ou clé Anon Supabase non configurée.' };
  }
  try {
    const { data: sess } = await supabase.auth.getSession();
    const hasSession = Boolean(sess.session?.user);
    const { data, error } = await supabase.from('roles').select('code');
    if (error) {
      if (!hasSession && (error.code === '42501' || error.message.toLowerCase().includes('permission'))) {
        return {
          ok: true,
          message: 'Serveur Supabase joignable et schéma RLS actif ! Connectez votre compte Supabase Auth ci-dessous pour accéder aux tables.',
        };
      }
      if (hasSession && (error.code === '42501' || error.message.toLowerCase().includes('permission'))) {
        return {
          ok: false,
          message: `Droits PostgreSQL manquants sur la table roles (${error.message}). Ré-exécutez supabase/migrations/004_seed_role_permissions_and_rpc.sql dans Supabase SQL Editor.`,
        };
      }
      throw error;
    }

    const { count: rpCount } = await supabase
      .from('role_permissions')
      .select('id', { count: 'exact', head: true });

    const authNote = sess.session?.user?.email
      ? `Session active : ${sess.session.user.email}.`
      : 'Aucune session Auth ouverte (connectez-vous ci-dessous pour synchroniser).';

    const rpNote =
      hasSession && (rpCount ?? 0) === 0
        ? ' Attention : exécutez la migration 004_seed_role_permissions_and_rpc.sql dans Supabase SQL Editor.'
        : '';

    return {
      ok: true,
      message: `Connexion établie ! ${data?.length || 0} rôle(s) RBAC détecté(s) dans PostgreSQL. ${authNote}${rpNote}`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Impossible de joindre Supabase.',
    };
  }
}

export async function purgeNonClavensRemoteAndLocal(): Promise<{
  removedLocalTenants: number;
  removedLocalProfiles: number;
  removedRemoteTenants: number;
  removedRemoteProfiles: number;
  remoteExecuted: boolean;
  error?: string;
}> {
  const localRes = await cleanupKeepOnlyClavens(true);
  const supabase = getSupabaseClient();
  if (!supabase) {
    return {
      removedLocalTenants: localRes.removedTenants,
      removedLocalProfiles: localRes.removedProfiles,
      removedRemoteTenants: 0,
      removedRemoteProfiles: 0,
      remoteExecuted: false,
    };
  }

  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session?.user) {
    return {
      removedLocalTenants: localRes.removedTenants,
      removedLocalProfiles: localRes.removedProfiles,
      removedRemoteTenants: 0,
      removedRemoteProfiles: 0,
      remoteExecuted: false,
      error: 'Session Supabase Auth requise pour exécuter la purge côté PostgreSQL.',
    };
  }

  const { data, error } = await supabase.rpc('admin_purge_demo_accounts');
  if (error) {
    return {
      removedLocalTenants: localRes.removedTenants,
      removedLocalProfiles: localRes.removedProfiles,
      removedRemoteTenants: 0,
      removedRemoteProfiles: 0,
      remoteExecuted: false,
      error: error.message,
    };
  }

  const payload = (data || {}) as {
    deleted_tenants?: number;
    deleted_profiles?: number;
  };
  await syncRemoteTenantsAndAuth();
  await cleanupKeepOnlyClavens(true);

  return {
    removedLocalTenants: localRes.removedTenants,
    removedLocalProfiles: localRes.removedProfiles,
    removedRemoteTenants: Number(payload.deleted_tenants || 0),
    removedRemoteProfiles: Number(payload.deleted_profiles || 0),
    remoteExecuted: true,
  };
}

export async function syncRemoteTenantsAndAuth(): Promise<{
  tenantsCount: number;
  firstTenantId?: string;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) return { tenantsCount: 0 };

  const { data: sessionData } = await supabase.auth.getSession();
  const authUser = sessionData.session?.user;
  if (!authUser) return { tenantsCount: 0 };

  const [rolesRes, permsRes, rpRes, tenantsRes, settingsRes, subsRes, tuRes, profRes] = await Promise.all([
    supabase.from('roles').select('*'),
    supabase.from('permissions').select('*'),
    supabase.from('role_permissions').select('*'),
    supabase.from('tenants').select('*'),
    supabase.from('tenant_settings').select('*'),
    supabase.from('subscriptions').select('*'),
    supabase.from('tenant_users').select('*'),
    supabase.from('profiles').select('*'),
  ]);

  const existingProfiles = await db.profiles.toArray();
  const existingPasswordHashMap = new Map<string, string>();
  const existingUsernameMap = new Map<string, string>();
  existingProfiles.forEach((p) => {
    if (p.local_password_hash) {
      existingPasswordHashMap.set(p.id, p.local_password_hash);
    }
    if (p.username) {
      existingUsernameMap.set(p.id, p.username);
    }
  });

  const cleanTenants = (tenantsRes.data || []).filter((t) => t.id !== REMOVED_DEMO_TENANT_ID);
  const cleanProfiles = (profRes.data || [])
    .filter((p) => !DEMO_ONLY_USER_IDS.has(p.id))
    .map((p) => {
      const preservedHash = existingPasswordHashMap.get(p.id);
      const preservedUsername = existingUsernameMap.get(p.id);
      return {
        ...p,
        username: p.username || preservedUsername,
        is_platform_super_admin: isPlatformSuperAdminEmail(p.email),
        ...(preservedHash ? { local_password_hash: preservedHash } : {}),
      };
    });
  const allowedTenantIds = new Set(cleanTenants.map((t) => t.id));
  const cleanSettings = (settingsRes.data || []).filter((s) => allowedTenantIds.has(s.tenant_id));
  const cleanSubs = (subsRes.data || []).filter((s) => allowedTenantIds.has(s.tenant_id));

  if (rolesRes.data?.length) await db.roles.bulkPut(rolesRes.data);
  if (permsRes.data?.length) await db.permissions.bulkPut(permsRes.data);
  if (rpRes.data?.length) await db.rolePermissions.bulkPut(rpRes.data);
  if (cleanTenants.length) await db.tenants.bulkPut(cleanTenants);
  if (cleanSettings.length) await db.tenantSettings.bulkPut(cleanSettings);
  if (cleanSubs.length) await db.subscriptions.bulkPut(cleanSubs);
  if (tuRes.data?.length) await db.tenantUsers.bulkPut(tuRes.data);
  if (cleanProfiles.length) await db.profiles.bulkPut(cleanProfiles);

  // If remote DB has been purged to only Clavens, ensure local IndexedDB doesn't keep deleted demo tenants/profiles
  if (cleanTenants.length === 1 && cleanProfiles.length <= 1) {
    const remoteTenantId = cleanTenants[0].id;
    const localTenants = await db.tenants.toArray();
    const staleDemoTenants = localTenants.filter(
      (lt) => lt.id !== remoteTenantId && DEMO_TENANT_IDS.has(lt.id)
    );
    if (staleDemoTenants.length > 0) {
      await db.tenants.bulkDelete(staleDemoTenants.map((t) => t.id));
    }
    await cleanupKeepOnlyClavens(false);
  }

  const ownMemberships = (tuRes.data || []).filter((tu) => tu.user_id === authUser.id);
  const memberTenantIds = new Set(ownMemberships.map((tu) => tu.tenant_id));
  const firstMemberTenant = cleanTenants.find((t) => memberTenantIds.has(t.id));
  const firstTenantId = firstMemberTenant?.id || (cleanTenants.length === 1 && ownMemberships.length ? cleanTenants[0].id : undefined);
  if (firstTenantId) {
    await pullTenantFromSupabase(firstTenantId);
  }
  localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());

  return {
    tenantsCount: cleanTenants.length,
    firstTenantId,
  };
}

export async function retryFailedSyncOperations(tenantId: string): Promise<number> {
  const failedItems = await db.syncQueue
    .where('tenant_id')
    .equals(tenantId)
    .filter((i) => i.status === 'failed')
    .toArray();
  if (failedItems.length === 0) return 0;
  const now = new Date().toISOString();
  await Promise.all(
    failedItems.map((item) =>
      db.syncQueue.update(item.id, {
        status: 'pending',
        last_error: undefined,
        updated_at: now,
      })
    )
  );
  return failedItems.length;
}

export async function removeSyncQueueItem(itemId: string): Promise<void> {
  await db.syncQueue.delete(itemId);
}

export async function purgeSyncedAndOldLogs(
  tenantId: string
): Promise<{ queueRemoved: number; logsRemoved: number }> {
  const [queueItems, logs] = await Promise.all([
    db.syncQueue.where('tenant_id').equals(tenantId).toArray(),
    db.syncLogs.where('tenant_id').equals(tenantId).reverse().sortBy('created_at'),
  ]);
  const syncedIds = queueItems.filter((q) => q.status === 'synced').map((q) => q.id);
  const oldLogIds = logs.slice(30).map((l) => l.id);

  if (syncedIds.length > 0) await db.syncQueue.bulkDelete(syncedIds);
  if (oldLogIds.length > 0) await db.syncLogs.bulkDelete(oldLogIds);

  return { queueRemoved: syncedIds.length, logsRemoved: oldLogIds.length };
}

export async function exportTenantBackupJson(
  tenantId: string,
  actor?: { userId: string; userName: string }
): Promise<{ filename: string; totalRecords: number }> {
  const [
    tenant,
    settings,
    subscription,
    stores,
    categories,
    products,
    storeStocks,
    customers,
    suppliers,
    purchases,
    purchaseItems,
    sales,
    saleItems,
    payments,
    saleReturns,
    promotions,
    stockBatches,
    inventoryCounts,
    stockMovements,
    cashRegisters,
    cashSessions,
    cashTransactions,
    expenses,
    mobileMoneyTransactions,
    quotes,
    stockTransfers,
    loyaltyTransactions,
    auditLogs,
    notifications,
  ] = await Promise.all([
    db.tenants.get(tenantId),
    db.tenantSettings.where('tenant_id').equals(tenantId).first(),
    db.subscriptions.where('tenant_id').equals(tenantId).first(),
    db.stores.where('tenant_id').equals(tenantId).toArray(),
    db.categories.where('tenant_id').equals(tenantId).toArray(),
    db.products.where('tenant_id').equals(tenantId).toArray(),
    db.storeStocks.where('tenant_id').equals(tenantId).toArray(),
    db.customers.where('tenant_id').equals(tenantId).toArray(),
    db.suppliers.where('tenant_id').equals(tenantId).toArray(),
    db.purchases.where('tenant_id').equals(tenantId).toArray(),
    db.purchaseItems.toArray(),
    db.sales.where('tenant_id').equals(tenantId).toArray(),
    db.saleItems.toArray(),
    db.payments.where('tenant_id').equals(tenantId).toArray(),
    db.saleReturns.where('tenant_id').equals(tenantId).toArray(),
    db.promotions.where('tenant_id').equals(tenantId).toArray(),
    db.stockBatches.where('tenant_id').equals(tenantId).toArray(),
    db.inventoryCounts.where('tenant_id').equals(tenantId).toArray(),
    db.stockMovements.where('tenant_id').equals(tenantId).toArray(),
    db.cashRegisters.where('tenant_id').equals(tenantId).toArray(),
    db.cashSessions.where('tenant_id').equals(tenantId).toArray(),
    db.cashTransactions.where('tenant_id').equals(tenantId).toArray(),
    db.expenses.where('tenant_id').equals(tenantId).toArray(),
    db.mobileMoneyTransactions.where('tenant_id').equals(tenantId).toArray(),
    db.quotes.where('tenant_id').equals(tenantId).toArray(),
    db.stockTransfers.where('tenant_id').equals(tenantId).toArray(),
    db.loyaltyTransactions.where('tenant_id').equals(tenantId).toArray(),
    db.auditLogs.where('tenant_id').equals(tenantId).toArray(),
    db.notifications.where('tenant_id').equals(tenantId).toArray(),
  ]);

  const tenantSaleIds = new Set(sales.map((s) => s.id));
  const tenantPurchaseIds = new Set(purchases.map((p) => p.id));
  const filteredSaleItems = saleItems.filter((si) => tenantSaleIds.has(si.sale_id));
  const filteredPurchaseItems = purchaseItems.filter((pi) => tenantPurchaseIds.has(pi.purchase_id));

  const payload = {
    schema: 'POS_TECH_BACKUP_V1',
    exported_at: new Date().toISOString(),
    tenant_id: tenantId,
    tenant_name: tenant?.name || tenantId,
    data: {
      tenant,
      settings,
      subscription,
      stores,
      categories,
      products,
      store_stocks: storeStocks,
      customers,
      suppliers,
      purchases,
      purchase_items: filteredPurchaseItems,
      sales,
      sale_items: filteredSaleItems,
      payments,
      sale_returns: saleReturns,
      promotions,
      stock_batches: stockBatches,
      inventory_counts: inventoryCounts,
      stock_movements: stockMovements,
      cash_registers: cashRegisters,
      cash_sessions: cashSessions,
      cash_transactions: cashTransactions,
      expenses,
      mobile_money_transactions: mobileMoneyTransactions,
      quotes,
      stock_transfers: stockTransfers,
      loyalty_transactions: loyaltyTransactions,
      audit_logs: auditLogs,
      notifications,
    },
  };

  const totalRecords =
    stores.length +
    categories.length +
    products.length +
    customers.length +
    suppliers.length +
    purchases.length +
    sales.length +
    payments.length +
    saleReturns.length +
    promotions.length +
    stockBatches.length +
    inventoryCounts.length +
    cashSessions.length +
    quotes.length +
    stockTransfers.length +
    auditLogs.length;

  const slug = (tenant?.slug || tenant?.name || 'entreprise')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .slice(0, 32);
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const filename = `pos-tech-backup-${slug}-${stamp}.json`;

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);

  if (actor) {
    await recordAuditEvent({
      tenantId,
      userId: actor.userId,
      userName: actor.userName,
      operationType: 'backup_export',
      action: `Export sauvegarde JSON complète (${filename})`,
      entityType: 'backup',
      entityLabel: filename,
      newValue: `${totalRecords} enregistrements`,
      severity: 'info',
    }).catch(() => {});
  }

  return { filename, totalRecords };
}
