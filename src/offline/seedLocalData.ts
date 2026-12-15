import { db } from './dexieDb';
import { DEFAULT_MOBILE_MONEY_FEES } from '../utils/mobileMoney';
import { buildDefaultSaasPlans } from '../utils/saasPlans';
import type {
  AuditLog,
  CashRegister,
  CashSession,
  CashTransaction,
  Category,
  Customer,
  Expense,
  MobileMoneyTransaction,
  NotificationItem,
  Payment,
  Permission,
  PermissionCode,
  Product,
  Profile,
  Purchase,
  PurchaseItem,
  Role,
  RoleCode,
  RolePermission,
  Sale,
  SaleItem,
  StockBatch,
  StockMovement,
  Store,
  StoreStock,
  Subscription,
  Supplier,
  SyncLog,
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
  ],
};

const CLEANUP_FLAG_KEY = 'pos_tech_clavens_only_v2';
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

  // Always purge leftover seed demo accounts / second demo tenant if they reappear
  const hasDemoLeftover =
    allTenants.some((t) => t.id === TENANT_2_ID) ||
    allProfiles.some((p) => DEMO_ONLY_USER_IDS.has(p.id));

  if (alreadyRan && !force && !hasDemoLeftover) {
    return { removedTenants: 0, removedProfiles: 0 };
  }

  if (allProfiles.length === 0 && allTenants.length === 0) {
    localStorage.setItem(CLEANUP_FLAG_KEY, '1');
    return { removedTenants: 0, removedProfiles: 0 };
  }

  // Identify Clavens account(s)
  const clavensProfiles = allProfiles.filter(
    (p) =>
      p.email.toLowerCase() === CLAVENS_EMAIL ||
      p.full_name.toLowerCase().includes('clavens')
  );

  let keptUserIds = new Set(clavensProfiles.map((p) => p.id));
  if (keptUserIds.size === 0 && allProfiles.length > 0) {
    const fallback = allProfiles.find((p) => p.id === USER_ADMIN_ID) || allProfiles[0];
    await db.profiles.put({
      ...fallback,
      full_name: 'Clavens',
      email: CLAVENS_EMAIL,
      avatar_url:
        fallback.avatar_url && fallback.avatar_url.includes('jean_dupont')
          ? undefined
          : fallback.avatar_url,
      is_platform_super_admin: true,
      updated_at: new Date().toISOString(),
    });
    keptUserIds = new Set([fallback.id]);
  }

  const removeProfileIds = allProfiles
    .filter((p) => !keptUserIds.has(p.id))
    .map((p) => p.id);

  // Identify the single kept company
  const storedTenantId = localStorage.getItem('pos_tech_active_tenant_id');
  const keptTenant =
    (storedTenantId && allTenants.find((t) => t.id === storedTenantId && t.id !== TENANT_2_ID)) ||
    allTenants.find((t) => t.id === TENANT_1_ID) ||
    allTenants.find((t) => t.id !== TENANT_2_ID) ||
    allTenants[0];
  const keptTenantId = keptTenant?.id;
  const removeTenantIds = keptTenantId
    ? allTenants.filter((t) => t.id !== keptTenantId).map((t) => t.id)
    : [];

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
    ];
    for (const tbl of tenantScopedTables) {
      await tbl.where('tenant_id').anyOf(removeTenantIds).delete();
    }
  }

  if (keptTenantId) {
    localStorage.setItem('pos_tech_active_tenant_id', keptTenantId);
  }
  const activeUser = localStorage.getItem('pos_tech_active_user_id');
  if (activeUser && activeUser !== 'signed_out' && !keptUserIds.has(activeUser)) {
    const primaryClavensId = Array.from(keptUserIds)[0];
    if (primaryClavensId) {
      localStorage.setItem('pos_tech_active_user_id', primaryClavensId);
    } else {
      localStorage.setItem('pos_tech_active_user_id', 'signed_out');
    }
  }

  localStorage.setItem(CLEANUP_FLAG_KEY, '1');
  return {
    removedTenants: removeTenantIds.length,
    removedProfiles: removeProfileIds.length,
  };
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

export async function ensureSeeded(): Promise<void> {
  await migrateLegacyPosProIndexedDbIfNeeded();

  const existingPlans = await db.saasPlans.count();
  if (existingPlans === 0) {
    await db.saasPlans.bulkPut(buildDefaultSaasPlans());
  }

  const existingTenants = await db.tenants.count();
  if (existingTenants > 0) {
    await cleanupKeepOnlyClavens();
    await ensurePhase1Backfills();
    await ensurePhase2Backfills();
    await ensurePhase3Backfills();
    await ensurePhase4And5Backfills();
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
  const minsAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();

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
      allow_partial_payments: true,
      low_stock_default_threshold: 10,
      refund_auth_threshold: 5000,
      inventory_variance_auth_threshold: 5000,
      loyalty_enabled: true,
      loyalty_earn_amount: 100,
      loyalty_point_value: 1,
      mobile_money_fees: DEFAULT_MOBILE_MONEY_FEES,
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

  // Categories for Tenant 1
  const catBev = 'cat-t1-bev';
  const catFood = 'cat-t1-food';
  const catHyg = 'cat-t1-hyg';
  const catElec = 'cat-t1-elec';
  const catDiv = 'cat-t1-div';

  const categories: Category[] = [
    { id: catBev, tenant_id: TENANT_1_ID, name: 'Boissons', icon: 'CupSoda', color: '#0875F9', sort_order: 1, created_at: daysAgo(100), updated_at: isoNow },
    { id: catFood, tenant_id: TENANT_1_ID, name: 'Alimentation', icon: 'Utensils', color: '#10B981', sort_order: 2, created_at: daysAgo(100), updated_at: isoNow },
    { id: catHyg, tenant_id: TENANT_1_ID, name: 'Hygiène', icon: 'Sparkles', color: '#7042DB', sort_order: 3, created_at: daysAgo(100), updated_at: isoNow },
    { id: catElec, tenant_id: TENANT_1_ID, name: 'Électronique', icon: 'Monitor', color: '#F59E0B', sort_order: 4, created_at: daysAgo(100), updated_at: isoNow },
    { id: catDiv, tenant_id: TENANT_1_ID, name: 'Divers', icon: 'LayoutGrid', color: '#64748B', sort_order: 5, created_at: daysAgo(100), updated_at: isoNow },
  ];

  const products: Product[] = [
    // Boissons (Tenant 1)
    {
      id: 'prod-coca',
      tenant_id: TENANT_1_ID,
      category_id: catBev,
      sku: 'BOIS-001',
      barcode: '5449000000996',
      name: 'Coca-Cola 50cl',
      image_url: '/src/assets/images/product_soda_can_1797137495236.jpg',
      purchase_price: 0.55,
      sale_price: 1.00,
      stock_qty: 145,
      min_stock_threshold: 25,
      unit: 'canette',
      is_active: true,
      created_at: daysAgo(90),
      updated_at: isoNow,
    },
    {
      id: 'prod-sprite',
      tenant_id: TENANT_1_ID,
      category_id: catBev,
      sku: 'BOIS-002',
      barcode: '5449000011527',
      name: 'Sprite 50cl',
      visual_key: 'sprite',
      purchase_price: 0.52,
      sale_price: 1.00,
      stock_qty: 112,
      min_stock_threshold: 20,
      unit: 'canette',
      is_active: true,
      created_at: daysAgo(90),
      updated_at: isoNow,
    },
    {
      id: 'prod-fanta',
      tenant_id: TENANT_1_ID,
      category_id: catBev,
      sku: 'BOIS-003',
      barcode: '5449000017888',
      name: 'Fanta Orange',
      visual_key: 'fanta',
      purchase_price: 0.52,
      sale_price: 1.00,
      stock_qty: 96,
      min_stock_threshold: 20,
      unit: 'canette',
      is_active: true,
      created_at: daysAgo(90),
      updated_at: isoNow,
    },
    {
      id: 'prod-eau',
      tenant_id: TENANT_1_ID,
      category_id: catBev,
      sku: 'BOIS-004',
      barcode: '3274080005003',
      name: 'Eau Minérale 1.5L',
      image_url: '/src/assets/images/product_water_bottle_1797137496161.jpg',
      purchase_price: 0.35,
      sale_price: 0.75,
      stock_qty: 210,
      min_stock_threshold: 30,
      unit: 'bouteille',
      is_active: true,
      created_at: daysAgo(90),
      updated_at: isoNow,
    },
    {
      id: 'prod-jus',
      tenant_id: TENANT_1_ID,
      category_id: catBev,
      sku: 'BOIS-005',
      barcode: '3502110009449',
      name: 'Jus Naturel 1L',
      image_url: '/src/assets/images/product_juice_carton_1797137496257.jpg',
      purchase_price: 0.90,
      sale_price: 1.50,
      stock_qty: 68,
      min_stock_threshold: 15,
      unit: 'brique',
      is_active: true,
      created_at: daysAgo(90),
      updated_at: isoNow,
    },
    {
      id: 'prod-the',
      tenant_id: TENANT_1_ID,
      category_id: catBev,
      sku: 'BOIS-006',
      barcode: '3124480184122',
      name: 'Thé Glacé Pêche',
      visual_key: 'iced_tea',
      purchase_price: 0.68,
      sale_price: 1.25,
      stock_qty: 84,
      min_stock_threshold: 15,
      unit: 'bouteille',
      is_active: true,
      created_at: daysAgo(80),
      updated_at: isoNow,
    },
    // Alimentation (including low-stock items matching the reference image!)
    {
      id: 'prod-pain',
      tenant_id: TENANT_1_ID,
      category_id: catFood,
      sku: 'ALIM-001',
      barcode: '3228857000166',
      name: 'Pain de Mie',
      visual_key: 'bread',
      purchase_price: 1.10,
      sale_price: 2.20,
      stock_qty: 42,
      min_stock_threshold: 12,
      unit: 'paquet',
      expiration_date: daysAgo(-18).slice(0, 10),
      is_active: true,
      created_at: daysAgo(80),
      updated_at: isoNow,
    },
    {
      id: 'prod-lait',
      tenant_id: TENANT_1_ID,
      category_id: catFood,
      sku: 'ALIM-002',
      barcode: '3033710065066',
      name: 'Lait en Poudre',
      visual_key: 'milk',
      purchase_price: 4.50,
      sale_price: 6.90,
      stock_qty: 34,
      min_stock_threshold: 10,
      unit: 'boîte',
      expiration_date: daysAgo(-95).slice(0, 10),
      is_active: true,
      created_at: daysAgo(80),
      updated_at: isoNow,
    },
    {
      id: 'prod-riz',
      tenant_id: TENANT_1_ID,
      category_id: catFood,
      sku: 'ALIM-003',
      barcode: '3017620422003',
      name: 'Riz Parfumé 5kg',
      image_url: '/src/assets/images/product_rice_bag_1797137496211.jpg',
      purchase_price: 7.20,
      sale_price: 11.50,
      stock_qty: 5,
      min_stock_threshold: 15,
      unit: 'sac',
      is_active: true,
      created_at: daysAgo(80),
      updated_at: isoNow,
    },
    {
      id: 'prod-huile',
      tenant_id: TENANT_1_ID,
      category_id: catFood,
      sku: 'ALIM-004',
      barcode: '3165440001234',
      name: 'Huile Végétale 1L',
      image_url: '/src/assets/images/product_cooking_oil_1797137497011.jpg',
      purchase_price: 2.10,
      sale_price: 3.40,
      stock_qty: 8,
      min_stock_threshold: 12,
      unit: 'bouteille',
      is_active: true,
      created_at: daysAgo(80),
      updated_at: isoNow,
    },
    {
      id: 'prod-sucre',
      tenant_id: TENANT_1_ID,
      category_id: catFood,
      sku: 'ALIM-005',
      barcode: '3174660000124',
      name: 'Sucre Blanc 1kg',
      visual_key: 'sugar',
      purchase_price: 1.05,
      sale_price: 1.85,
      stock_qty: 10,
      min_stock_threshold: 14,
      unit: 'paquet',
      is_active: true,
      created_at: daysAgo(80),
      updated_at: isoNow,
    },
    {
      id: 'prod-farine',
      tenant_id: TENANT_1_ID,
      category_id: catFood,
      sku: 'ALIM-006',
      barcode: '3174660000995',
      name: 'Farine de Blé 1kg',
      visual_key: 'flour',
      purchase_price: 0.85,
      sale_price: 1.60,
      stock_qty: 12,
      min_stock_threshold: 12,
      unit: 'paquet',
      is_active: true,
      created_at: daysAgo(80),
      updated_at: isoNow,
    },
    // Hygiène
    {
      id: 'prod-savon',
      tenant_id: TENANT_1_ID,
      category_id: catHyg,
      sku: 'HYG-001',
      barcode: '3574661234567',
      name: 'Gel Douche Douceur',
      visual_key: 'soap',
      purchase_price: 1.80,
      sale_price: 3.50,
      stock_qty: 52,
      min_stock_threshold: 10,
      unit: 'flacon',
      is_active: true,
      created_at: daysAgo(70),
      updated_at: isoNow,
    },
    {
      id: 'prod-dentifrice',
      tenant_id: TENANT_1_ID,
      category_id: catHyg,
      sku: 'HYG-002',
      barcode: '8714789987654',
      name: 'Dentifrice Fraîcheur',
      visual_key: 'hygiene',
      purchase_price: 1.30,
      sale_price: 2.80,
      stock_qty: 39,
      min_stock_threshold: 10,
      unit: 'tube',
      is_active: true,
      created_at: daysAgo(70),
      updated_at: isoNow,
    },
    // Électronique
    {
      id: 'prod-usbc',
      tenant_id: TENANT_1_ID,
      category_id: catElec,
      sku: 'ELEC-001',
      barcode: '4895180712345',
      name: 'Câble USB-C Rapide',
      visual_key: 'electronics',
      purchase_price: 4.00,
      sale_price: 9.90,
      stock_qty: 28,
      min_stock_threshold: 8,
      unit: 'pièce',
      is_active: true,
      created_at: daysAgo(60),
      updated_at: isoNow,
    },
    {
      id: 'prod-earbuds',
      tenant_id: TENANT_1_ID,
      category_id: catElec,
      sku: 'ELEC-002',
      barcode: '6934177712345',
      name: 'Écouteurs Sans Fil',
      visual_key: 'headphones',
      purchase_price: 14.50,
      sale_price: 29.00,
      stock_qty: 19,
      min_stock_threshold: 5,
      unit: 'boîte',
      is_active: true,
      created_at: daysAgo(60),
      updated_at: isoNow,
    },
    // Divers
    {
      id: 'prod-sac',
      tenant_id: TENANT_1_ID,
      category_id: catDiv,
      sku: 'DIV-001',
      barcode: '3700123456789',
      name: 'Sac Cabas Réutilisable',
      visual_key: 'bag',
      purchase_price: 0.45,
      sale_price: 1.50,
      stock_qty: 160,
      min_stock_threshold: 25,
      unit: 'pièce',
      is_active: true,
      created_at: daysAgo(60),
      updated_at: isoNow,
    },
  ];

  const customers: Customer[] = [
    {
      id: 'cust-1',
      tenant_id: TENANT_1_ID,
      full_name: 'Claire Moreau',
      email: 'claire.moreau@email.fr',
      phone: '+33 6 11 22 33 44',
      address: '14 Rue Pasteur, Lyon',
      balance_due: 0,
      total_spent: 842.50,
      visit_count: 19,
      created_at: daysAgo(85),
      updated_at: isoNow,
    },
    {
      id: 'cust-2',
      tenant_id: TENANT_1_ID,
      full_name: 'Thomas Lefèvre',
      email: 'thomas.lefevre@entreprise.fr',
      phone: '+33 6 22 33 44 55',
      address: '89 Cours Lafayette, Lyon',
      balance_due: 45.00,
      total_spent: 1520.00,
      visit_count: 27,
      notes: 'Client pro — règlement fin de mois autorisé',
      created_at: daysAgo(70),
      updated_at: isoNow,
    },
    {
      id: 'cust-3',
      tenant_id: TENANT_1_ID,
      full_name: 'Nadia Haddad',
      email: 'nadia.haddad@email.fr',
      phone: '+33 6 33 44 55 66',
      address: '3 Place Bellecour, Lyon',
      balance_due: 0,
      total_spent: 418.90,
      visit_count: 11,
      created_at: daysAgo(50),
      updated_at: isoNow,
    },
    {
      id: 'cust-4',
      tenant_id: TENANT_1_ID,
      full_name: 'Julien Mercier',
      phone: '+33 6 44 55 66 77',
      address: '21 Rue Garibaldi, Lyon',
      balance_due: 18.50,
      total_spent: 294.00,
      visit_count: 8,
      created_at: daysAgo(30),
      updated_at: isoNow,
    },
  ];

  const suppliers: Supplier[] = [
    {
      id: 'sup-1',
      tenant_id: TENANT_1_ID,
      name: 'Boissons & Distribution France',
      contact_name: 'Marc Delacroix',
      email: 'commandes@bdf-distribution.fr',
      phone: '+33 4 72 10 20 30',
      address: 'ZI Nord, 69140 Rillieux-la-Pape',
      balance_owed: 420.00,
      created_at: daysAgo(110),
      updated_at: isoNow,
    },
    {
      id: 'sup-2',
      tenant_id: TENANT_1_ID,
      name: 'AgroAlimentaire Central',
      contact_name: 'Hélène Vidal',
      email: 'ventes@agrocentral.fr',
      phone: '+33 4 78 44 55 66',
      address: '24 Rue du Marché, 69007 Lyon',
      balance_owed: 0,
      created_at: daysAgo(95),
      updated_at: isoNow,
    },
    {
      id: 'sup-3',
      tenant_id: TENANT_1_ID,
      name: 'Tech & Accessoires Pro',
      contact_name: 'Antoine Girard',
      email: 'b2b@techpro.fr',
      phone: '+33 1 55 66 77 88',
      address: '5 Avenue Jean Jaurès, Paris',
      balance_owed: 195.00,
      created_at: daysAgo(65),
      updated_at: isoNow,
    },
  ];

  const sales: Sale[] = [];
  const saleItems: SaleItem[] = [];
  const payments: Payment[] = [];
  const cashTransactions: CashTransaction[] = [];

  const registerT1Id = 'reg-t1-main';

  const sampleBaskets: {
    daysBack: number;
    hour: number;
    method: 'cash' | 'card' | 'mobile_money';
    customerIdx: number;
    lines: { prod: Product; qty: number }[];
  }[] = [
    {
      daysBack: 0,
      hour: 9,
      method: 'cash',
      customerIdx: 0,
      lines: [
        { prod: products[0], qty: 24 },
        { prod: products[3], qty: 18 },
        { prod: products[6], qty: 8 },
      ],
    },
    {
      daysBack: 0,
      hour: 11,
      method: 'card',
      customerIdx: 1,
      lines: [
        { prod: products[8], qty: 12 },
        { prod: products[9], qty: 15 },
        { prod: products[15], qty: 4 },
      ],
    },
    {
      daysBack: 0,
      hour: 14,
      method: 'mobile_money',
      customerIdx: 2,
      lines: [
        { prod: products[4], qty: 16 },
        { prod: products[7], qty: 10 },
        { prod: products[12], qty: 6 },
      ],
    },
    {
      daysBack: 1,
      hour: 10,
      method: 'cash',
      customerIdx: 0,
      lines: [
        { prod: products[0], qty: 48 },
        { prod: products[1], qty: 30 },
        { prod: products[2], qty: 24 },
      ],
    },
    {
      daysBack: 1,
      hour: 16,
      method: 'card',
      customerIdx: 1,
      lines: [
        { prod: products[3], qty: 45 },
        { prod: products[6], qty: 22 },
        { prod: products[15], qty: 6 },
      ],
    },
    {
      daysBack: 2,
      hour: 11,
      method: 'cash',
      customerIdx: 2,
      lines: [
        { prod: products[0], qty: 60 },
        { prod: products[3], qty: 50 },
        { prod: products[4], qty: 35 },
      ],
    },
    {
      daysBack: 2,
      hour: 17,
      method: 'mobile_money',
      customerIdx: 3,
      lines: [
        { prod: products[7], qty: 20 },
        { prod: products[8], qty: 10 },
        { prod: products[14], qty: 8 },
      ],
    },
    {
      daysBack: 3,
      hour: 12,
      method: 'card',
      customerIdx: 1,
      lines: [
        { prod: products[0], qty: 75 },
        { prod: products[3], qty: 64 },
        { prod: products[6], qty: 34 },
      ],
    },
    {
      daysBack: 4,
      hour: 13,
      method: 'cash',
      customerIdx: 0,
      lines: [
        { prod: products[0], qty: 52 },
        { prod: products[4], qty: 40 },
        { prod: products[7], qty: 25 },
      ],
    },
    {
      daysBack: 5,
      hour: 15,
      method: 'card',
      customerIdx: 1,
      lines: [
        { prod: products[3], qty: 70 },
        { prod: products[6], qty: 40 },
        { prod: products[15], qty: 5 },
      ],
    },
    {
      daysBack: 6,
      hour: 10,
      method: 'cash',
      customerIdx: 2,
      lines: [
        { prod: products[0], qty: 40 },
        { prod: products[3], qty: 32 },
        { prod: products[5], qty: 25 },
      ],
    },
    {
      daysBack: 12,
      hour: 14,
      method: 'mobile_money',
      customerIdx: 3,
      lines: [
        { prod: products[0], qty: 90 },
        { prod: products[3], qty: 80 },
        { prod: products[6], qty: 55 },
      ],
    },
    {
      daysBack: 20,
      hour: 11,
      method: 'card',
      customerIdx: 1,
      lines: [
        { prod: products[7], qty: 45 },
        { prod: products[15], qty: 10 },
        { prod: products[0], qty: 65 },
      ],
    },
    {
      daysBack: 35,
      hour: 16,
      method: 'cash',
      customerIdx: 0,
      lines: [
        { prod: products[0], qty: 66 },
        { prod: products[3], qty: 128 },
        { prod: products[6], qty: 163 },
      ],
    },
  ];

  sampleBaskets.forEach((b, idx) => {
    const saleId = `sale-seed-${idx + 1}`;
    const createdAt = idx === 0 ? minsAgo(2) : daysAgo(b.daysBack, b.hour, 15);
    const subtotal = b.lines.reduce((acc, l) => acc + l.prod.sale_price * l.qty, 0);
    const taxAmount = Math.round(subtotal * 0.1 * 100) / 100;
    const total = Math.round((subtotal + taxAmount) * 100) / 100;
    const cust = customers[b.customerIdx];
    const saleNumber = `FAC-261214-SEED0${idx + 1}-9A${idx + 1}F`;

    sales.push({
      id: saleId,
      tenant_id: TENANT_1_ID,
      client_op_id: `op-seed-${idx + 1}`,
      sale_number: saleNumber,
      customer_id: cust?.id,
      customer_name: cust?.full_name,
      cashier_id: USER_ADMIN_ID,
      cashier_name: 'Clavens',
      subtotal: Math.round(subtotal * 100) / 100,
      tax_amount: taxAmount,
      discount_amount: 0,
      total,
      paid_amount: total,
      change_amount: 0,
      payment_method: b.method,
      status: 'completed',
      synced: true,
      created_at: createdAt,
      updated_at: createdAt,
    });

    b.lines.forEach((l, li) => {
      saleItems.push({
        id: `si-seed-${idx + 1}-${li + 1}`,
        tenant_id: TENANT_1_ID,
        sale_id: saleId,
        product_id: l.prod.id,
        product_name: l.prod.name,
        quantity: l.qty,
        unit_price: l.prod.sale_price,
        unit_cost: l.prod.purchase_price,
        line_total: Math.round(l.prod.sale_price * l.qty * 100) / 100,
      });
    });

    payments.push({
      id: `pay-seed-${idx + 1}`,
      tenant_id: TENANT_1_ID,
      sale_id: saleId,
      method: b.method,
      amount: total,
      created_at: createdAt,
    });

    cashTransactions.push({
      id: `ctx-seed-${idx + 1}`,
      tenant_id: TENANT_1_ID,
      register_id: registerT1Id,
      session_id: 'ses-t1-init',
      type: 'sale',
      payment_method: b.method,
      amount: total,
      description: `Encaissement ${saleNumber}`,
      reference_id: saleId,
      user_id: USER_ADMIN_ID,
      user_name: 'Clavens',
      created_at: createdAt,
    });
  });

  const cashRegisters: CashRegister[] = [
    {
      id: registerT1Id,
      tenant_id: TENANT_1_ID,
      name: 'Caisse Principale #01',
      status: 'open',
      opening_balance: 500,
      current_balance: 4820.50,
      opened_by: USER_ADMIN_ID,
      opened_by_name: 'Clavens',
      opened_at: daysAgo(0, 8, 0),
      active_session_id: 'ses-t1-init',
      store_name: 'Magasin principal',
    },
  ];

  const cashSessions: CashSession[] = [
    {
      id: 'ses-t1-init',
      tenant_id: TENANT_1_ID,
      register_id: registerT1Id,
      session_number: 'SES-261214-INIT01-88A1',
      store_name: 'Magasin principal',
      status: 'open',
      opened_by: USER_ADMIN_ID,
      opened_by_name: 'Clavens',
      opened_at: daysAgo(0, 8, 0),
      opening_balance: 500,
      expected_balance: 4820.50,
      sales_cash_total: cashTransactions
        .filter((t) => t.type === 'sale' && t.payment_method === 'cash')
        .reduce((s, t) => s + t.amount, 0),
      sales_card_total: cashTransactions
        .filter((t) => t.type === 'sale' && t.payment_method === 'card')
        .reduce((s, t) => s + t.amount, 0),
      sales_mobile_total: cashTransactions
        .filter((t) => t.type === 'sale' && t.payment_method === 'mobile_money')
        .reduce((s, t) => s + t.amount, 0),
      sales_credit_total: 0,
      sales_count: sales.length,
      cash_in_total: 0,
      cash_out_total: 0,
      expenses_total: 0,
      refunds_total: 0,
      is_locked: false,
      created_at: daysAgo(0, 8, 0),
      updated_at: isoNow,
    },
  ];

  const purchases: Purchase[] = [
    {
      id: 'pur-1',
      tenant_id: TENANT_1_ID,
      purchase_number: 'ACH-2026-0112',
      supplier_id: 'sup-1',
      supplier_name: 'Boissons & Distribution France',
      total_amount: 420.00,
      paid_amount: 0,
      status: 'received',
      received_at: daysAgo(2, 9, 30),
      notes: 'Réapprovisionnement hebdomadaire boissons fraîches',
      created_by: USER_ADMIN_ID,
      created_at: daysAgo(3, 14, 0),
      updated_at: daysAgo(2, 9, 30),
    },
    {
      id: 'pur-2',
      tenant_id: TENANT_1_ID,
      purchase_number: 'ACH-2026-0113',
      supplier_id: 'sup-2',
      supplier_name: 'AgroAlimentaire Central',
      total_amount: 318.00,
      paid_amount: 318.00,
      status: 'ordered',
      notes: 'Commande urgente Riz Parfumé, Huile Végétale et Sucre Blanc',
      created_by: USER_ADMIN_ID,
      created_at: daysAgo(0, 9, 15),
      updated_at: daysAgo(0, 9, 15),
    },
  ];

  const purchaseItems: PurchaseItem[] = [
    {
      id: 'pi-1',
      tenant_id: TENANT_1_ID,
      purchase_id: 'pur-1',
      product_id: 'prod-coca',
      product_name: 'Coca-Cola 50cl',
      quantity: 400,
      unit_cost: 0.55,
      line_total: 220.00,
    },
    {
      id: 'pi-2',
      tenant_id: TENANT_1_ID,
      purchase_id: 'pur-1',
      product_id: 'prod-eau',
      product_name: 'Eau Minérale 1.5L',
      quantity: 571,
      unit_cost: 0.35,
      line_total: 200.00,
    },
    {
      id: 'pi-3',
      tenant_id: TENANT_1_ID,
      purchase_id: 'pur-2',
      product_id: 'prod-riz',
      product_name: 'Riz Parfumé 5kg',
      quantity: 30,
      unit_cost: 7.20,
      line_total: 216.00,
    },
    {
      id: 'pi-4',
      tenant_id: TENANT_1_ID,
      purchase_id: 'pur-2',
      product_id: 'prod-huile',
      product_name: 'Huile Végétale 1L',
      quantity: 48,
      unit_cost: 2.10,
      line_total: 102.00,
    },
  ];

  const stockMovements: StockMovement[] = [
    {
      id: 'sm-1',
      tenant_id: TENANT_1_ID,
      product_id: 'prod-coca',
      product_name: 'Coca-Cola 50cl',
      movement_type: 'purchase',
      quantity_delta: 400,
      previous_qty: 120,
      new_qty: 520,
      reference_id: 'pur-1',
      reason: 'Réception commande ACH-2026-0112',
      user_id: USER_ADMIN_ID,
      user_name: 'Clavens',
      created_at: daysAgo(2, 9, 30),
    },
    {
      id: 'sm-2',
      tenant_id: TENANT_1_ID,
      product_id: 'prod-riz',
      product_name: 'Riz Parfumé 5kg',
      movement_type: 'sale',
      quantity_delta: -12,
      previous_qty: 17,
      new_qty: 5,
      reason: 'Ventes caisse — Seuil critique atteint',
      user_id: USER_ADMIN_ID,
      user_name: 'Clavens',
      created_at: minsAgo(5),
    },
  ];

  const expenses: Expense[] = [
    {
      id: 'exp-1',
      tenant_id: TENANT_1_ID,
      category: 'Loyer & Charges',
      amount: 1250.00,
      payment_method: 'card',
      description: 'Loyer mensuel local commercial',
      expense_date: daysAgo(5).slice(0, 10),
      user_id: USER_ADMIN_ID,
      user_name: 'Clavens',
      created_at: daysAgo(5, 11, 0),
    },
    {
      id: 'exp-2',
      tenant_id: TENANT_1_ID,
      category: 'Énergie & Internet',
      amount: 185.50,
      payment_method: 'card',
      description: 'Facture électricité & fibre magasin',
      expense_date: daysAgo(2).slice(0, 10),
      user_id: USER_ADMIN_ID,
      user_name: 'Clavens',
      created_at: daysAgo(2, 15, 0),
    },
  ];

  const notifications: NotificationItem[] = [
    {
      id: 'notif-1',
      tenant_id: TENANT_1_ID,
      title: 'Stock critique : Riz Parfumé 5kg',
      message: 'Il reste seulement 5 unités en stock (seuil minimum : 15).',
      severity: 'critical',
      is_read: false,
      created_at: minsAgo(5),
    },
    {
      id: 'notif-2',
      tenant_id: TENANT_1_ID,
      title: 'Stock faible : Huile Végétale 1L',
      message: 'Stock descendu à 8 unités. Réapprovisionnement recommandé.',
      severity: 'warning',
      is_read: false,
      created_at: minsAgo(24),
    },
    {
      id: 'notif-3',
      tenant_id: TENANT_1_ID,
      title: 'Synchronisation hors ligne réussie',
      message: '342 enregistrements vérifiés et synchronisés sans conflit.',
      severity: 'success',
      is_read: false,
      created_at: minsAgo(3),
    },
  ];

  const auditLogs: AuditLog[] = [
    {
      id: 'aud-1',
      tenant_id: TENANT_1_ID,
      user_id: USER_ADMIN_ID,
      user_name: 'Clavens',
      operation_type: 'sale_create',
      action: 'Vente #FAC-261214-SEED01-9A1F',
      entity_type: 'sale',
      entity_label: 'FAC-261214-SEED01-9A1F',
      store_name: 'Magasin principal',
      details: 'Montant 85.25 · En ligne',
      severity: 'info',
      created_at: minsAgo(2),
    },
    {
      id: 'aud-2',
      tenant_id: TENANT_1_ID,
      user_id: USER_ADMIN_ID,
      user_name: 'Système',
      operation_type: 'system_event',
      action: 'Synchronisation des données',
      entity_type: 'sync',
      entity_label: 'CAISSE-WEB-01',
      store_name: 'Magasin principal',
      details: '342 enregistrements · Terminée',
      severity: 'info',
      created_at: minsAgo(3),
    },
    {
      id: 'aud-3',
      tenant_id: TENANT_1_ID,
      user_id: USER_ADMIN_ID,
      user_name: 'Clavens',
      operation_type: 'stock_adjust',
      action: 'Alerte stock : Riz Parfumé (5 unités)',
      entity_type: 'stock',
      entity_label: 'Riz Parfumé 5kg',
      store_name: 'Magasin principal',
      details: 'Seuil critique atteint',
      severity: 'warning',
      created_at: minsAgo(5),
    },
  ];

  const syncLogs: SyncLog[] = [
    {
      id: 'slog-1',
      tenant_id: TENANT_1_ID,
      device_id: 'CAISSE-WEB-01',
      records_pushed: 14,
      records_pulled: 328,
      status: 'success',
      duration_ms: 412,
      created_at: minsAgo(2),
    },
  ];

  const mobileMoneyTransactions: MobileMoneyTransaction[] = [
    {
      id: 'mm-1',
      tenant_id: TENANT_1_ID,
      reference: 'MC-202612-001',
      provider: 'moncash',
      tx_type: 'deposit',
      phone_number: '+509 37 12 45 80',
      amount: 2500,
      fee: 0,
      total_amount: 2500,
      cashier_id: USER_ADMIN_ID,
      cashier_name: 'Clavens',
      notes: 'Dépôt client comptoir',
      status: 'completed',
      created_at: minsAgo(45),
      updated_at: minsAgo(45),
    },
    {
      id: 'mm-2',
      tenant_id: TENANT_1_ID,
      reference: 'MC-202612-002',
      provider: 'moncash',
      tx_type: 'withdrawal',
      phone_number: '+509 38 44 19 02',
      amount: 5000,
      fee: 125,
      total_amount: 5125,
      cashier_id: USER_ADMIN_ID,
      cashier_name: 'Clavens',
      notes: 'Retrait guichet #1',
      status: 'completed',
      created_at: daysAgo(1, 14, 20),
      updated_at: daysAgo(1, 14, 20),
    },
    {
      id: 'mm-3',
      tenant_id: TENANT_1_ID,
      reference: 'NC-202612-003',
      provider: 'natcash',
      tx_type: 'transfer',
      phone_number: '+509 41 90 33 11',
      amount: 3200,
      fee: 40,
      total_amount: 3240,
      cashier_id: USER_ADMIN_ID,
      cashier_name: 'Clavens',
      notes: 'Transfert NatCash vers fournisseur',
      status: 'completed',
      created_at: daysAgo(2, 11, 15),
      updated_at: daysAgo(2, 11, 15),
    },
  ];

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
      db.categories,
      db.products,
      db.customers,
      db.suppliers,
      db.sales,
      db.saleItems,
      db.payments,
      db.purchases,
      db.purchaseItems,
      db.stockBatches,
      db.stockMovements,
      db.stores,
      db.storeStocks,
      db.cashRegisters,
      db.cashSessions,
      db.cashTransactions,
      db.expenses,
      db.mobileMoneyTransactions,
      db.notifications,
      db.auditLogs,
      db.syncLogs,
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
      await db.categories.bulkAdd(categories);
      await db.products.bulkAdd(products);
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
      await db.stores.bulkAdd([defaultStore]);
      await db.storeStocks.bulkAdd(
        products.map((p) => ({
          id: `ss-${defaultStore.id}-${p.id}`,
          tenant_id: TENANT_1_ID,
          store_id: defaultStore.id,
          product_id: p.id,
          quantity: p.stock_qty,
          min_stock_threshold: p.min_stock_threshold,
          updated_at: isoNow,
        }))
      );
      await db.customers.bulkAdd(
        customers.map((c) => {
          const pts = Math.max(0, Math.floor((c.total_spent || 0) / 10));
          return {
            ...c,
            loyalty_points: pts,
            loyalty_lifetime_points: pts,
            loyalty_tier: pts >= 5000 ? 'platinum' : pts >= 2000 ? 'gold' : pts >= 500 ? 'silver' : 'bronze',
          };
        })
      );
      await db.suppliers.bulkAdd(suppliers);
      await db.sales.bulkAdd(
        sales.map((s) => ({
          ...s,
          store_id: defaultStore.id,
          store_name: defaultStore.name,
        }))
      );
      await db.saleItems.bulkAdd(saleItems);
      await db.payments.bulkAdd(payments);
      await db.purchases.bulkAdd(purchases);
      await db.purchaseItems.bulkAdd(purchaseItems);
      const seedBatches: StockBatch[] = products
        .filter((p) => Boolean(p.expiration_date) && p.stock_qty > 0)
        .map((p, idx) => ({
          id: `batch-seed-${idx + 1}`,
          tenant_id: TENANT_1_ID,
          product_id: p.id,
          product_name: p.name,
          batch_number: `LOT-${p.sku}-01`,
          expiration_date: p.expiration_date,
          initial_qty: p.stock_qty,
          remaining_qty: p.stock_qty,
          unit_cost: p.purchase_price,
          notes: 'Lot initial magasin',
          received_at: p.created_at,
          created_at: isoNow,
          updated_at: isoNow,
        }));
      if (seedBatches.length > 0) {
        await db.stockBatches.bulkAdd(seedBatches);
      }
      await db.stockMovements.bulkAdd(stockMovements);
      await db.cashRegisters.bulkAdd(cashRegisters);
      await db.cashSessions.bulkAdd(cashSessions);
      await db.cashTransactions.bulkAdd(cashTransactions);
      await db.expenses.bulkAdd(expenses);
      await db.mobileMoneyTransactions.bulkAdd(mobileMoneyTransactions);
      await db.notifications.bulkAdd(notifications);
      await db.auditLogs.bulkAdd(auditLogs);
      await db.syncLogs.bulkAdd(syncLogs);
    }
  );
}
