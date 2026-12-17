import { db } from '../offline/dexieDb';
import { getDesktopBridge, isDesktopEdition, type DesktopStorageInfo } from './desktopMode';

const PERSISTED_TABLES = [
  'tenants',
  'tenantSettings',
  'subscriptions',
  'profiles',
  'tenantUsers',
  'roles',
  'permissions',
  'rolePermissions',
  'categories',
  'products',
  'productBarcodes',
  'customers',
  'suppliers',
  'sales',
  'saleItems',
  'saleReturns',
  'payments',
  'promotions',
  'purchases',
  'purchaseItems',
  'stockBatches',
  'inventoryCounts',
  'inventoryCountLines',
  'stockMovements',
  'supplierPayments',
  'loyaltyTransactions',
  'stores',
  'storeStocks',
  'stockTransfers',
  'stockTransferItems',
  'quotes',
  'cashRegisters',
  'cashSessions',
  'cashTransactions',
  'expenses',
  'mobileMoneyTransactions',
  'notifications',
  'auditLogs',
  'employees',
  'employeeAttendances',
  'employeeLeaves',
  'employeePayrolls',
  'suspendedCarts',
] as const;

let bridgeInitialized = false;
let isHydratingFromDisk = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let cachedInfo: DesktopStorageInfo | null = null;
let cachedSetupCompleted = false;

async function collectAllTablesSnapshot(): Promise<Record<string, unknown[]>> {
  const snapshot: Record<string, unknown[]> = {};
  for (const name of PERSISTED_TABLES) {
    try {
      const table = db.table(name);
      snapshot[name] = await table.toArray();
    } catch {
      snapshot[name] = [];
    }
  }
  return snapshot;
}

export async function flushDesktopDiskNow(explicitSetupCompleted?: boolean): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (explicitSetupCompleted !== undefined) {
    cachedSetupCompleted = explicitSetupCompleted;
  }
  const tables = await collectAllTablesSnapshot();
  const hasTenant = (tables.tenants?.length || 0) > 0;
  const hasUsers = (tables.tenantUsers?.length || 0) > 0;
  const setupCompleted = explicitSetupCompleted ?? (cachedSetupCompleted || (hasTenant && hasUsers));
  await bridge.saveTables({ setupCompleted, tables });
}

function scheduleDiskFlush(): void {
  if (isHydratingFromDisk || !getDesktopBridge()) return;
  if (flushTimer) {
    clearTimeout(flushTimer);
  }
  flushTimer = setTimeout(() => {
    flushDesktopDiskNow().catch(() => {});
  }, 250);
}

export async function initDesktopDiskBridge(): Promise<void> {
  if (!isDesktopEdition() || bridgeInitialized) return;
  bridgeInitialized = true;

  const bridge = getDesktopBridge();
  if (!bridge) return;

  try {
    const [info, loaded] = await Promise.all([bridge.getInfo(), bridge.loadAll()]);
    cachedInfo = info;
    cachedSetupCompleted = Boolean(loaded.setupCompleted);

    const diskTables = loaded.tables || {};
    const hasAnyDiskRows = PERSISTED_TABLES.some(
      (name) => Array.isArray(diskTables[name]) && diskTables[name].length > 0
    );

    if (!loaded.setupCompleted && !hasAnyDiskRows) {
      isHydratingFromDisk = true;
      try {
        for (const name of PERSISTED_TABLES) {
          try {
            const table = db.table(name);
            await table.clear();
          } catch {
            // Ignore missing table
          }
        }
        if (typeof window !== 'undefined') {
          localStorage.removeItem('pos_tech_active_user_id');
          localStorage.removeItem('pos_tech_active_tenant_id');
          localStorage.removeItem('pos_pro_active_user_id');
          localStorage.removeItem('pos_pro_active_tenant_id');
          localStorage.removeItem('pos_tech_terminal_locked');
        }
      } finally {
        isHydratingFromDisk = false;
      }
    } else if (hasAnyDiskRows) {
      isHydratingFromDisk = true;
      try {
        for (const name of PERSISTED_TABLES) {
          const rows = diskTables[name];
          const table = db.table(name);
          await table.clear();
          if (Array.isArray(rows) && rows.length > 0) {
            await table.bulkPut(rows);
          }
        }
      } finally {
        isHydratingFromDisk = false;
      }
    }
  } catch {
    isHydratingFromDisk = false;
  }

  // Register Dexie mutation hooks on all business tables so every write persists to disk automatically
  for (const name of PERSISTED_TABLES) {
    try {
      const table = db.table(name);
      table.hook('creating', () => {
        scheduleDiskFlush();
      });
      table.hook('updating', () => {
        scheduleDiskFlush();
      });
      table.hook('deleting', () => {
        scheduleDiskFlush();
      });
    } catch {
      // Ignore hook errors
    }
  }

  window.addEventListener('beforeunload', () => {
    flushDesktopDiskNow().catch(() => {});
  });
}

export async function fetchDesktopStorageInfo(): Promise<DesktopStorageInfo | null> {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  try {
    cachedInfo = await bridge.getInfo();
    return cachedInfo;
  } catch {
    return cachedInfo;
  }
}

export async function hasCompletedDesktopSetup(): Promise<boolean> {
  if (!isDesktopEdition()) return true;
  const [tenantCount, userCount] = await Promise.all([db.tenants.count(), db.tenantUsers.count()]);
  return tenantCount > 0 && userCount > 0;
}
