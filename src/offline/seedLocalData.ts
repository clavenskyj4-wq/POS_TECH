import { db } from './dexieDb';
import { DEFAULT_MOBILE_MONEY_FEES } from '../utils/mobileMoney';
import { buildDefaultSaasPlans } from '../utils/saasPlans';
import { isDesktopEdition } from '../desktop/desktopMode';
import { initDesktopDiskBridge } from '../desktop/desktopDiskBridge';
import type {
  CashRegister,
  CashSession,
  Permission,
  PermissionCode,
  Profile,
  Role,
  RoleCode,
  RolePermission,
  StockBatch,
  Store,
  StoreStock,
  Subscription,
  Tenant,
  TenantSettings,
  TenantUser,
} from '../types/database';

const TENANT_1_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_2_ID = '22222222-2222-4222-8222-222222222222';

const USER_ADMIN_ID = 'aaaa1111-1111-4111-8111-111111111111';
const CLAVENS_EMAIL = 'manofthetech22@gmail.com';

const ROLE_IDS: Record<RoleCode, string> = {
  super_admin: 'r001-0001-4000-8000-000000000001',
  tenant_admin: 'r002-0002-4000-8000-000000000002',
  manager: 'r003-0003-4000-8000-000000000003',
  cashier: 'r004-0004-4000-8000-000000000004',
  stock_keeper: 'r005-0005-4000-8000-000000000005',
  accountant: 'r006-0006-4000-8000-000000000006',
};

const ALL_PERMISSIONS: { code: PermissionCode; module: string; description: string }[] = [
  { code: 'pos.sell', module: 'Point de vente', description: 'Effectuer des ventes et encaisser' },
  { code: 'pos.discount', module: 'Point de vente', description: 'Appliquer des remises en caisse' },
  { code: 'sales.view', module: 'Ventes', description: "Consulter l'historique des ventes" },
  { code: 'sales.void', module: 'Ventes', description: 'Annuler une vente' },
  { code: 'sales.refund', module: 'Ventes', description: 'Effectuer des retours marchandises' },
  { code: 'products.view', module: 'Produits', description: 'Consulter le catalogue produits' },
  { code: 'products.write', module: 'Produits', description: 'Créer, modifier ou supprimer des produits' },
  { code: 'stock.adjust', module: 'Stock', description: 'Effectuer des mouvements et inventaires' },
  { code: 'purchases.write', module: 'Achats', description: 'Créer et réceptionner des commandes fournisseurs' },
  { code: 'customers.write', module: 'Clients', description: 'Gérer les fiches et soldes clients' },
  { code: 'suppliers.write', module: 'Fournisseurs', description: 'Gérer les fournisseurs et dettes' },
  { code: 'treasury.write', module: 'Trésorerie', description: 'Gérer les caisses, entrées, sorties et dépenses' },
  { code: 'reports.export', module: 'Rapports', description: 'Consulter et exporter les rapports PDF/Excel' },
  { code: 'users.manage', module: 'Utilisateurs', description: 'Gérer les utilisateurs et permissions' },
  { code: 'settings.manage', module: 'Paramètres', description: "Configurer les paramètres de l'entreprise" },
  { code: 'audit.view', module: 'Audit & Sécurité', description: "Consulter et filtrer le journal d'audit et de traçabilité" },
  { code: 'promotions.manage', module: 'Promotions & Tarifs', description: 'Créer, activer et configurer les promotions et tarifs spéciaux' },
  { code: 'hr.manage', module: 'Ressources Humaines', description: 'Gérer les employés, présences, congés et fiches de paie' },
  { code: 'accounting.view', module: 'Comptabilité', description: 'Consulter le plan comptable, journaux, grand livre et états financiers' },
  { code: 'accounting.write', module: 'Comptabilité', description: 'Créer, valider et corriger des écritures comptables' },
  { code: 'saas.admin', module: 'Plateforme SaaS', description: 'Gérer les entreprises, licences et abonnements' },
];

export const ROLE_DEFAULT_PERMS: Record<RoleCode, PermissionCode[]> = {
  super_admin: ALL_PERMISSIONS.map((p) => p.code),
  tenant_admin: ALL_PERMISSIONS.filter((p) => p.code !== 'saas.admin').map((p) => p.code),
  manager: [
    'pos.sell',
    'pos.discount',
    'sales.view',
    'sales.void',
    'sales.refund',
    'products.view',
    'products.write',
    'stock.adjust',
    'purchases.write',
    'customers.write',
    'suppliers.write',
    'reports.export',
    'audit.view',
    'promotions.manage',
    'hr.manage',
    'accounting.view',
  ],
  cashier: ['pos.sell', 'sales.view', 'products.view', 'customers.write'],
  stock_keeper: ['products.view', 'products.write', 'stock.adjust', 'purchases.write', 'suppliers.write'],
  accountant: [
    'sales.view',
    'products.view',
    'treasury.write',
    'reports.export',
    'suppliers.write',
    'customers.write',
    'audit.view',
    'accounting.view',
    'accounting.write',
  ],
};

const CLEANUP_FLAG_KEY = 'pos_tech_clavens_only_v2';
const SUPER_ADMIN_CLEAN_V1_KEY = 'pos_tech_super_admin_clean_v1';
const DEMO_ONLY_USER_IDS = new Set([
  'aaaa2222-2222-4222-8222-222222222222',
  'aaaa3333-3333-4333-8333-333333333333',
  'aaaa4444-4444-4444-8444-444444444444',
  'aaaa5555-5555-4555-8555-555555555555',
]);

function migrateLegacyStorageKey(newKey: string, legacyKey: string): string | null {
  if (typeof window === 'undefined') return null;
  const current = localStorage.getItem(newKey);
  if (current) return current;
  const legacy = localStorage.getItem(legacyKey);
  if (legacy) {
    localStorage.setItem(newKey, legacy);
    localStorage.removeItem(legacyKey);
    return legacy;
  }
  return null;
}

async function migrateLegacyPosProIndexedDbIfNeeded(): Promise<void> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return;
  try {
    const existingCount = await db.tenants.count();
    if (existingCount > 0) return;
    if (typeof indexedDB.databases !== 'function') return;
    const dbs = await indexedDB.databases();
    const hasLegacy = dbs.some((d) => d.name === 'pos_pro_offline_db');
    if (!hasLegacy) return;

    const DexieCtor = db.constructor as typeof import('dexie').default;
    const legacyDb = new DexieCtor('pos_pro_offline_db');
    legacyDb.version(3).stores({
      tenants: 'id',
      tenantSettings: 'id',
      subscriptions: 'id',
      profiles: 'id',
      tenantUsers: 'id',
      roles: 'id',
      permissions: 'id',
      rolePermissions: 'id',
      saasPlans: 'id',
      categories: 'id',
      products: 'id',
      productBarcodes: 'id',
      customers: 'id',
      suppliers: 'id',
      sales: 'id',
      saleItems: 'id',
      payments: 'id',
      purchases: 'id',
      purchaseItems: 'id',
      stockMovements: 'id',
      cashRegisters: 'id',
      cashTransactions: 'id',
      expenses: 'id',
      mobileMoneyTransactions: 'id',
      notifications: 'id',
      auditLogs: 'id',
      syncLogs: 'id',
      syncQueue: 'id',
      suspendedCarts: 'id',
    });
    await legacyDb.open();

    const tableNames = [
      'tenants',
      'tenantSettings',
      'subscriptions',
      'profiles',
      'tenantUsers',
      'roles',
      'permissions',
      'rolePermissions',
      'saasPlans',
      'categories',
      'products',
      'productBarcodes',
      'customers',
      'suppliers',
      'sales',
      'saleItems',
      'payments',
      'purchases',
      'purchaseItems',
      'stockMovements',
      'cashRegisters',
      'cashTransactions',
      'expenses',
      'mobileMoneyTransactions',
      'notifications',
      'auditLogs',
      'syncLogs',
      'syncQueue',
      'suspendedCarts',
    ] as const;

    for (const name of tableNames) {
      try {
        const rows = await legacyDb.table(name).toArray();
        if (rows.length > 0) {
          await (db[name] as unknown as { bulkPut: (items: unknown[]) => Promise<unknown> }).bulkPut(rows);
        }
      } catch {
        // Table may not exist in older version
      }
    }
    legacyDb.close();
    await DexieCtor.delete('pos_pro_offline_db');
  } catch {
    // Ignore IndexedDB migration failure and proceed cleanly
  }
}

export async function cleanupKeepOnlyClavens(force = false): Promise<{
  removedTenants: number;
  removedProfiles: number;
}> {
  if (typeof window === 'undefined') return { removedTenants: 0, removedProfiles: 0 };

  migrateLegacyStorageKey('pos_tech_active_tenant_id', 'pos_pro_active_tenant_id');
  migrateLegacyStorageKey('pos_tech_active_user_id', 'pos_pro_active_user_id');

  const alreadyRan = localStorage.getItem(CLEANUP_FLAG_KEY) === '1';

  const allProfiles = await db.profiles.toArray();
  const allTenants = await db.tenants.toArray();

  // Always enforce strict Super Admin flag based strictly on CLAVENS_EMAIL
  for (const p of allProfiles) {
    const isStrictClavens = p.email.trim().toLowerCase() === CLAVENS_EMAIL;
    if (Boolean(p.is_platform_super_admin) !== isStrictClavens) {
      await db.profiles.update(p.id, {
        is_platform_super_admin: isStrictClavens,
        updated_at: new Date().toISOString(),
      });
    }
  }

  // Always purge leftover seed demo accounts / second demo tenant if they reappear
  const hasDemoLeftover =
    allTenants.some((t) => t.id === TENANT_2_ID) ||
    allProfiles.some((p) => DEMO_ONLY_USER_IDS.has(p.id));

  if (alreadyRan && !force && !hasDemoLeftover) {
    return { removedTenants: 0, removedProfiles: 0 };
  }

  const removeProfileIds = allProfiles
    .filter((p) => DEMO_ONLY_USER_IDS.has(p.id))
    .map((p) => p.id);

  const removeTenantIds = allTenants
    .filter((t) => t.id === TENANT_2_ID)
    .map((t) => t.id);

  if (removeProfileIds.length > 0) {
    await db.profiles.bulkDelete(removeProfileIds);
    await db.tenantUsers.filter((tu) => removeProfileIds.includes(tu.user_id)).delete();
  }

  if (removeTenantIds.length > 0) {
    await db.tenants.bulkDelete(removeTenantIds);
    const tenantScopedTables = [
      db.tenantSettings,
      db.subscriptions,
      db.tenantUsers,
      db.categories,
      db.products,
      db.productBarcodes,
      db.customers,
      db.suppliers,
      db.sales,
      db.saleItems,
      db.saleReturns,
      db.payments,
      db.promotions,
      db.purchases,
      db.purchaseItems,
      db.stockBatches,
      db.inventoryCounts,
      db.inventoryCountLines,
      db.stockMovements,
      db.supplierPayments,
      db.loyaltyTransactions,
      db.stores,
      db.storeStocks,
      db.stockTransfers,
      db.stockTransferItems,
      db.quotes,
      db.cashRegisters,
      db.cashSessions,
      db.cashTransactions,
      db.expenses,
      db.mobileMoneyTransactions,
      db.notifications,
      db.auditLogs,
      db.syncLogs,
      db.syncQueue,
      db.suspendedCarts,
      db.employees,
      db.employeeAttendances,
      db.employeeLeaves,
      db.employeePayrolls,
    ];
    for (const tbl of tenantScopedTables) {
      await tbl.where('tenant_id').anyOf(removeTenantIds).delete();
    }
  }

  localStorage.setItem(CLEANUP_FLAG_KEY, '1');
  return {
    removedTenants: removeTenantIds.length,
    removedProfiles: removeProfileIds.length,
  };
}

async function ensureSuperAdminCleanSlate(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (localStorage.getItem(SUPER_ADMIN_CLEAN_V1_KEY) === '1') return;

  const allProfiles = await db.profiles.toArray();
  const superAdminIds = new Set(
    allProfiles
      .filter((p) => p.email.trim().toLowerCase() === CLAVENS_EMAIL || p.id === USER_ADMIN_ID)
      .map((p) => p.id)
  );

  // Strip super_admin role from any non-Super-Admin membership
  const allMemberships = await db.tenantUsers.toArray();
  for (const tu of allMemberships) {
    if (tu.role_id === ROLE_IDS.super_admin && !superAdminIds.has(tu.user_id)) {
      await db.tenantUsers.update(tu.id, { role_id: ROLE_IDS.tenant_admin });
    }
  }

  // Delete ALL business/demo data (sales, products, users, etc.) on the Super Admin tenant TENANT_1_ID
  const clearTablesForSuperAdmin = [
    db.categories,
    db.products,
    db.productBarcodes,
    db.customers,
    db.suppliers,
    db.sales,
    db.saleItems,
    db.saleReturns,
    db.payments,
    db.promotions,
    db.purchases,
    db.purchaseItems,
    db.stockBatches,
    db.inventoryCounts,
    db.inventoryCountLines,
    db.stockMovements,
    db.supplierPayments,
    db.loyaltyTransactions,
    db.storeStocks,
    db.stockTransfers,
    db.stockTransferItems,
    db.quotes,
    db.cashSessions,
    db.cashTransactions,
    db.expenses,
    db.mobileMoneyTransactions,
    db.notifications,
    db.auditLogs,
    db.syncLogs,
    db.syncQueue,
    db.suspendedCarts,
    db.employees,
    db.employeeAttendances,
    db.employeeLeaves,
    db.employeePayrolls,
  ];
  for (const tbl of clearTablesForSuperAdmin) {
    await tbl.where('tenant_id').equals(TENANT_1_ID).delete();
  }

  // Keep only the Super Admin account in TENANT_1_ID tenantUsers
  await db.tenantUsers
    .where('tenant_id')
    .equals(TENANT_1_ID)
    .filter((tu) => !superAdminIds.has(tu.user_id))
    .delete();

  // Reset Super Admin cash registers balances to 0
  const saRegisters = await db.cashRegisters.where('tenant_id').equals(TENANT_1_ID).toArray();
  for (const reg of saRegisters) {
    await db.cashRegisters.update(reg.id, {
      opening_balance: 0,
      current_balance: 0,
      active_session_id: undefined,
    });
  }

  localStorage.setItem(SUPER_ADMIN_CLEAN_V1_KEY, '1');
}

async function ensurePhase1Backfills(): Promise<void> {
  // 1. Ensure audit.view permission & default role bindings exist on already-seeded DBs
  let auditPerm = await db.permissions.where('code').equals('audit.view').first();
  if (!auditPerm) {
    auditPerm = {
      id: 'perm-17',
      code: 'audit.view',
      module: 'Audit & Sécurité',
      description: "Consulter et filtrer le journal d'audit et de traçabilité",
    };
    await db.permissions.put(auditPerm);
  }

  const targetRoles = await db.roles
    .where('code')
    .anyOf(['super_admin', 'tenant_admin', 'manager', 'accountant'])
    .toArray();
  const existingRps = await db.rolePermissions.where('permission_id').equals(auditPerm.id).toArray();
  const mappedRoleIds = new Set(existingRps.map((rp) => rp.role_id));
  for (const r of targetRoles) {
    if (!mappedRoleIds.has(r.id)) {
      await db.rolePermissions.put({
        id: `rp-${r.code}-${auditPerm.id}`,
        role_id: r.id,
        permission_id: auditPerm.id,
      });
    }
  }

  // 2. Backfill an initial open CashSession for any open register missing active_session_id
  const openRegisters = await db.cashRegisters.filter((r) => r.status === 'open').toArray();
  for (const reg of openRegisters) {
    const existingOpenSession = await db.cashSessions
      .where('register_id')
      .equals(reg.id)
      .filter((s) => s.status === 'open')
      .first();

    if (!existingOpenSession) {
      const opener = reg.opened_by ? await db.profiles.get(reg.opened_by) : undefined;
      const openerName = reg.opened_by_name || opener?.full_name || 'Administrateur';
      const nowIso = new Date().toISOString();
      const sesId = reg.active_session_id || `ses-${reg.id}`;
      const sesNum = `SES-${(reg.opened_at || nowIso).slice(2, 10).replace(/-/g, '')}-${reg.id.slice(-4).toUpperCase()}`;

      const txs = await db.cashTransactions
        .where('register_id')
        .equals(reg.id)
        .filter((t) => t.created_at >= reg.opened_at)
        .toArray();

      const salesCash = txs
        .filter((t) => t.type === 'sale' && t.payment_method === 'cash')
        .reduce((s, t) => s + t.amount, 0);
      const salesCard = txs
        .filter((t) => t.type === 'sale' && t.payment_method === 'card')
        .reduce((s, t) => s + t.amount, 0);
      const salesMobile = txs
        .filter((t) => t.type === 'sale' && t.payment_method === 'mobile_money')
        .reduce((s, t) => s + t.amount, 0);
      const cashIn = txs.filter((t) => t.type === 'in').reduce((s, t) => s + t.amount, 0);
      const cashOut = txs.filter((t) => t.type === 'out').reduce((s, t) => s + t.amount, 0);
      const expensesTotal = txs.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
      const refundsTotal = txs.filter((t) => t.type === 'refund').reduce((s, t) => s + t.amount, 0);

      const session: CashSession = {
        id: sesId,
        tenant_id: reg.tenant_id,
        register_id: reg.id,
        session_number: sesNum,
        store_name: reg.store_name || 'Magasin principal',
        status: 'open',
        opened_by: reg.opened_by,
        opened_by_name: openerName,
        opened_at: reg.opened_at,
        opening_balance: reg.opening_balance,
        expected_balance: reg.current_balance,
        sales_cash_total: Math.round(salesCash * 100) / 100,
        sales_card_total: Math.round(salesCard * 100) / 100,
        sales_mobile_total: Math.round(salesMobile * 100) / 100,
        sales_credit_total: 0,
        sales_count: txs.filter((t) => t.type === 'sale').length,
        cash_in_total: Math.round(cashIn * 100) / 100,
        cash_out_total: Math.round(cashOut * 100) / 100,
        expenses_total: Math.round(expensesTotal * 100) / 100,
        refunds_total: Math.round(refundsTotal * 100) / 100,
        is_locked: false,
        created_at: reg.opened_at,
        updated_at: nowIso,
      };
      await db.cashSessions.put(session);
      await db.cashRegisters.update(reg.id, {
        active_session_id: sesId,
        opened_by_name: openerName,
        store_name: reg.store_name || 'Magasin principal',
      });
      for (const tx of txs) {
        if (!tx.session_id) {
          await db.cashTransactions.update(tx.id, { session_id: sesId });
        }
      }
    }
  }
}

async function ensurePhase2Backfills(): Promise<void> {
  let promoPerm = await db.permissions.where('code').equals('promotions.manage').first();
  if (!promoPerm) {
    promoPerm = {
      id: 'perm-18',
      code: 'promotions.manage',
      module: 'Promotions & Tarifs',
      description: 'Créer, activer et configurer les promotions et tarifs spéciaux',
    };
    await db.permissions.put(promoPerm);
  }

  const targetRoles = await db.roles
    .where('code')
    .anyOf(['super_admin', 'tenant_admin', 'manager'])
    .toArray();
  const existingRps = await db.rolePermissions.where('permission_id').equals(promoPerm.id).toArray();
  const mappedRoleIds = new Set(existingRps.map((rp) => rp.role_id));
  for (const r of targetRoles) {
    if (!mappedRoleIds.has(r.id)) {
      await db.rolePermissions.put({
        id: `rp-${r.code}-${promoPerm.id}`,
        role_id: r.id,
        permission_id: promoPerm.id,
      });
    }
  }

  const allSettings = await db.tenantSettings.toArray();
  for (const s of allSettings) {
    if (typeof s.refund_auth_threshold !== 'number') {
      await db.tenantSettings.update(s.id, { refund_auth_threshold: 5000 });
    }
  }
}

async function ensurePhase3Backfills(): Promise<void> {
  const allSettings = await db.tenantSettings.toArray();
  for (const s of allSettings) {
    if (typeof s.inventory_variance_auth_threshold !== 'number') {
      await db.tenantSettings.update(s.id, { inventory_variance_auth_threshold: 5000 });
    }
  }

  const batchCount = await db.stockBatches.count();
  if (batchCount === 0) {
    const prodsWithExp = await db.products.filter((p) => Boolean(p.expiration_date) && p.stock_qty > 0).toArray();
    const nowIso = new Date().toISOString();
    const initialBatches: StockBatch[] = prodsWithExp.map((p, idx) => ({
      id: `batch-init-${p.id}`,
      tenant_id: p.tenant_id,
      product_id: p.id,
      product_name: p.name,
      batch_number: `LOT-${p.sku}-${String(idx + 1).padStart(2, '0')}`,
      expiration_date: p.expiration_date,
      initial_qty: p.stock_qty,
      remaining_qty: p.stock_qty,
      unit_cost: p.purchase_price,
      notes: 'Lot initial synchronisé',
      received_at: p.created_at || nowIso,
      created_at: nowIso,
      updated_at: nowIso,
    }));
    if (initialBatches.length > 0) {
      await db.stockBatches.bulkPut(initialBatches);
    }
  }
}

async function ensurePhase4And5Backfills(): Promise<void> {
  const nowIso = new Date().toISOString();
  const allSettings = await db.tenantSettings.toArray();
  for (const s of allSettings) {
    if (
      typeof s.loyalty_enabled !== 'boolean' ||
      typeof s.loyalty_earn_amount !== 'number' ||
      typeof s.loyalty_point_value !== 'number'
    ) {
      await db.tenantSettings.update(s.id, {
        loyalty_enabled: s.loyalty_enabled ?? true,
        loyalty_earn_amount: s.loyalty_earn_amount || 100,
        loyalty_point_value: s.loyalty_point_value ?? 1,
      });
    }
  }

  const allTenants = await db.tenants.toArray();
  const allProducts = await db.products.toArray();
  const allStores = await db.stores.toArray();
  const existingStoreStocks = await db.storeStocks.toArray();

  for (const tenant of allTenants) {
    let defaultStore = allStores.find((st) => st.tenant_id === tenant.id && st.is_default) ||
      allStores.find((st) => st.tenant_id === tenant.id);

    if (!defaultStore) {
      defaultStore = {
        id: `store-main-${tenant.id}`,
        tenant_id: tenant.id,
        name: 'Magasin principal',
        code: 'MAG-01',
        store_type: 'retail',
        phone: tenant.phone,
        address: tenant.address,
        city: tenant.city,
        is_default: true,
        is_active: true,
        created_at: tenant.created_at || nowIso,
        updated_at: nowIso,
      };
      await db.stores.put(defaultStore);
    }

    const tenantProds = allProducts.filter((p) => p.tenant_id === tenant.id);
    const trackedProdIds = new Set(
      existingStoreStocks
        .filter((ss) => ss.tenant_id === tenant.id && ss.store_id === defaultStore!.id)
        .map((ss) => ss.product_id)
    );

    const missingStocks: StoreStock[] = tenantProds
      .filter((p) => !trackedProdIds.has(p.id))
      .map((p) => ({
        id: `ss-${defaultStore!.id}-${p.id}`,
        tenant_id: tenant.id,
        store_id: defaultStore!.id,
        product_id: p.id,
        quantity: Math.max(0, p.stock_qty),
        min_stock_threshold: Math.max(0, p.min_stock_threshold),
        updated_at: nowIso,
      }));

    if (missingStocks.length > 0) {
      await db.storeStocks.bulkPut(missingStocks);
    }
  }

  const allCustomers = await db.customers.toArray();
  for (const c of allCustomers) {
    if (typeof c.loyalty_points !== 'number') {
      const pts = Math.max(0, Math.floor((c.total_spent || 0) / 10));
      const tier = pts >= 5000 ? 'platinum' : pts >= 2000 ? 'gold' : pts >= 500 ? 'silver' : 'bronze';
      await db.customers.update(c.id, {
        loyalty_points: pts,
        loyalty_lifetime_points: pts,
        loyalty_tier: tier,
      });
    }
  }
}

async function ensureHrBackfill(): Promise<void> {
  let hrPerm = await db.permissions.where('code').equals('hr.manage').first();
  if (!hrPerm) {
    hrPerm = {
      id: 'perm-19',
      code: 'hr.manage',
      module: 'Ressources Humaines',
      description: 'Gérer les employés, présences, congés et fiches de paie',
    };
    await db.permissions.put(hrPerm);
  }

  const targetRoles = await db.roles
    .where('code')
    .anyOf(['super_admin', 'tenant_admin', 'manager'])
    .toArray();
  const existingRps = await db.rolePermissions.where('permission_id').equals(hrPerm.id).toArray();
  const mappedRoleIds = new Set(existingRps.map((rp) => rp.role_id));
  for (const r of targetRoles) {
    if (!mappedRoleIds.has(r.id)) {
      await db.rolePermissions.put({
        id: `rp-${r.code}-${hrPerm.id}`,
        role_id: r.id,
        permission_id: hrPerm.id,
      });
    }
  }
}

export async function ensureDesktopBaseRoles(): Promise<void> {
  const roles: Role[] = [
    { id: ROLE_IDS.tenant_admin, code: 'tenant_admin', name: 'Administrateur', description: "Gestion complète de l'entreprise" },
    { id: ROLE_IDS.manager, code: 'manager', name: 'Gestionnaire', description: 'Catalogue, stock, achats et ventes' },
    { id: ROLE_IDS.cashier, code: 'cashier', name: 'Caissier', description: 'Encaissements POS et clients' },
    { id: ROLE_IDS.stock_keeper, code: 'stock_keeper', name: 'Magasinier', description: 'Inventaires et réceptions' },
    { id: ROLE_IDS.accountant, code: 'accountant', name: 'Comptable', description: 'Trésorerie et rapports' },
  ];

  const desktopPerms = ALL_PERMISSIONS.filter((p) => p.code !== 'saas.admin');
  const permissions: Permission[] = desktopPerms.map((p, idx) => ({
    id: `perm-${idx + 1}`,
    code: p.code,
    module: p.module,
    description: p.description,
  }));

  const rolePermissions: RolePermission[] = [];
  for (const [roleCode, perms] of Object.entries(ROLE_DEFAULT_PERMS) as [RoleCode, PermissionCode[]][]) {
    if (roleCode === 'super_admin') continue;
    for (const permCode of perms) {
      if (permCode === 'saas.admin') continue;
      const perm = permissions.find((p) => p.code === permCode);
      if (perm) {
        rolePermissions.push({
          id: `rp-${roleCode}-${perm.id}`,
          role_id: ROLE_IDS[roleCode],
          permission_id: perm.id,
        });
      }
    }
  }

  await db.transaction('rw', [db.roles, db.permissions, db.rolePermissions], async () => {
    await db.roles.bulkPut(roles);
    await db.permissions.bulkPut(permissions);
    await db.rolePermissions.bulkPut(rolePermissions);
  });
}

export async function ensureSeeded(): Promise<void> {
  if (isDesktopEdition()) {
    await initDesktopDiskBridge();
    await ensureDesktopBaseRoles();
    const existingTenants = await db.tenants.count();
    if (existingTenants > 0) {
      await ensurePhase1Backfills();
      await ensurePhase2Backfills();
      await ensurePhase3Backfills();
      await ensurePhase4And5Backfills();
      await ensureHrBackfill();
    }
    return;
  }

  await migrateLegacyPosProIndexedDbIfNeeded();

  const existingPlans = await db.saasPlans.count();
  if (existingPlans === 0) {
    await db.saasPlans.bulkPut(buildDefaultSaasPlans());
  }

  const existingTenants = await db.tenants.count();
  if (existingTenants > 0) {
    await cleanupKeepOnlyClavens();
    await ensureSuperAdminCleanSlate();
    await ensurePhase1Backfills();
    await ensurePhase2Backfills();
    await ensurePhase3Backfills();
    await ensurePhase4And5Backfills();
    await ensureHrBackfill();
    return;
  }

  const now = new Date();
  const isoNow = now.toISOString();
  const daysAgo = (d: number, hour = 10, min = 0) => {
    const dt = new Date(now);
    dt.setDate(dt.getDate() - d);
    dt.setHours(hour, min, 0, 0);
    return dt.toISOString();
  };

  const tenants: Tenant[] = [
    {
      id: TENANT_1_ID,
      name: 'Mon Commerce Plus',
      slug: 'mon-commerce-plus',
      business_type: 'Commerce général',
      email: CLAVENS_EMAIL,
      phone: '+509 3700-0000',
      address: 'Adresse principale',
      city: 'Port-au-Prince',
      country: 'Haïti',
      status: 'active',
      license_key: 'POSTECH-PREM-2026-CLV01',
      created_at: daysAgo(120),
      updated_at: isoNow,
    },
  ];

  const tenantSettings: TenantSettings[] = [
    {
      id: 'set-t1',
      tenant_id: TENANT_1_ID,
      currency: 'HTG',
      currency_symbol: 'G',
      tax_rate: 10,
      date_format: 'DD/MM/YYYY',
      locale: 'fr-FR',
      receipt_width: '80mm',
      receipt_header: 'MON COMMERCE PLUS',
      receipt_footer: 'Merci pour votre achat ! À très bientôt.',
      document_watermark_enabled: true,
      document_show_qr: false,
      document_font_family: 'Georgia',
      allow_partial_payments: true,
      low_stock_default_threshold: 10,
      refund_auth_threshold: 5000,
      inventory_variance_auth_threshold: 5000,
      loyalty_enabled: true,
      loyalty_earn_amount: 100,
      loyalty_point_value: 1,
      mobile_money_fees: DEFAULT_MOBILE_MONEY_FEES,
      mobile_money_opening_balances: { moncash: 0, natcash: 0 },
      updated_at: isoNow,
    },
  ];

  const subscriptions: Subscription[] = [
    {
      id: 'sub-t1',
      tenant_id: TENANT_1_ID,
      plan: 'premium',
      status: 'active',
      monthly_price: 0,
      max_users: 9999,
      max_products: 999999,
      max_stores: 999,
      starts_at: daysAgo(120),
      expires_at: daysAgo(-245),
      created_at: daysAgo(120),
      updated_at: isoNow,
    },
  ];

  const roles: Role[] = [
    { id: ROLE_IDS.super_admin, code: 'super_admin', name: 'Super Administrateur', description: 'Administration plateforme SaaS' },
    { id: ROLE_IDS.tenant_admin, code: 'tenant_admin', name: 'Administrateur', description: "Gestion complète de l'entreprise" },
    { id: ROLE_IDS.manager, code: 'manager', name: 'Gestionnaire', description: 'Catalogue, stock, achats et ventes' },
    { id: ROLE_IDS.cashier, code: 'cashier', name: 'Caissier', description: 'Encaissements POS et clients' },
    { id: ROLE_IDS.stock_keeper, code: 'stock_keeper', name: 'Magasinier', description: 'Inventaires et réceptions' },
    { id: ROLE_IDS.accountant, code: 'accountant', name: 'Comptable', description: 'Trésorerie et rapports' },
  ];

  const permissions: Permission[] = ALL_PERMISSIONS.map((p, idx) => ({
    id: `perm-${idx + 1}`,
    code: p.code,
    module: p.module,
    description: p.description,
  }));

  const rolePermissions: RolePermission[] = [];
  for (const [roleCode, perms] of Object.entries(ROLE_DEFAULT_PERMS) as [RoleCode, PermissionCode[]][]) {
    for (const permCode of perms) {
      const perm = permissions.find((p) => p.code === permCode);
      if (perm) {
        rolePermissions.push({
          id: `rp-${roleCode}-${perm.id}`,
          role_id: ROLE_IDS[roleCode],
          permission_id: perm.id,
        });
      }
    }
  }

  const profiles: Profile[] = [
    {
      id: USER_ADMIN_ID,
      full_name: 'Clavens',
      email: CLAVENS_EMAIL,
      phone: '+509 3700-0000',
      is_platform_super_admin: true,
      created_at: daysAgo(120),
      updated_at: isoNow,
    },
  ];

  const tenantUsers: TenantUser[] = [
    {
      id: 'tu-1',
      tenant_id: TENANT_1_ID,
      user_id: USER_ADMIN_ID,
      role_id: ROLE_IDS.super_admin,
      is_active: true,
      pin_code: '1234',
      created_at: daysAgo(120),
    },
  ];


  const registerT1Id = 'reg-t1-main';

  const cashRegisters: CashRegister[] = [
    {
      id: registerT1Id,
      tenant_id: TENANT_1_ID,
      name: 'Caisse Principale #01',
      status: 'open',
      opening_balance: 0,
      current_balance: 0,
      opened_by: USER_ADMIN_ID,
      opened_by_name: 'Clavens',
      opened_at: isoNow,
      active_session_id: 'ses-t1-init',
      store_name: 'Magasin principal',
    },
  ];

  const cashSessions: CashSession[] = [
    {
      id: 'ses-t1-init',
      tenant_id: TENANT_1_ID,
      register_id: registerT1Id,
      session_number: 'SES-INIT-01',
      store_name: 'Magasin principal',
      status: 'open',
      opened_by: USER_ADMIN_ID,
      opened_by_name: 'Clavens',
      opened_at: isoNow,
      opening_balance: 0,
      expected_balance: 0,
      sales_cash_total: 0,
      sales_card_total: 0,
      sales_mobile_total: 0,
      sales_credit_total: 0,
      sales_count: 0,
      cash_in_total: 0,
      cash_out_total: 0,
      expenses_total: 0,
      refunds_total: 0,
      is_locked: false,
      created_at: isoNow,
      updated_at: isoNow,
    },
  ];

  const defaultStore: Store = {
    id: `store-main-${TENANT_1_ID}`,
    tenant_id: TENANT_1_ID,
    name: 'Magasin principal',
    code: 'MAG-01',
    store_type: 'retail',
    phone: '+509 3700-0000',
    address: 'Adresse principale',
    city: 'Port-au-Prince',
    is_default: true,
    is_active: true,
    created_at: daysAgo(120),
    updated_at: isoNow,
  };

  await db.transaction(
    'rw',
    [
      db.tenants,
      db.tenantSettings,
      db.subscriptions,
      db.roles,
      db.permissions,
      db.rolePermissions,
      db.profiles,
      db.tenantUsers,
      db.stores,
      db.cashRegisters,
      db.cashSessions,
    ],
    async () => {
      await db.tenants.bulkAdd(tenants);
      await db.tenantSettings.bulkAdd(tenantSettings);
      await db.subscriptions.bulkAdd(subscriptions);
      await db.roles.bulkAdd(roles);
      await db.permissions.bulkAdd(permissions);
      await db.rolePermissions.bulkAdd(rolePermissions);
      await db.profiles.bulkAdd(profiles);
      await db.tenantUsers.bulkAdd(tenantUsers);
      await db.stores.bulkAdd([defaultStore]);
      await db.cashRegisters.bulkAdd(cashRegisters);
      await db.cashSessions.bulkAdd(cashSessions);
    }
  );

  if (typeof window !== 'undefined') {
    localStorage.setItem(SUPER_ADMIN_CLEAN_V1_KEY, '1');
  }
}
