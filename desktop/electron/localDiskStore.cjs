'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ALLOWED_TABLES = new Set([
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
]);

function hashPassword(password) {
  if (typeof password !== 'string' || password.trim().length < 6) {
    throw new Error('Le mot de passe doit contenir au moins 6 caractères.');
  }
  const clean = password.trim();
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(clean, salt, 64).toString('hex');
  return `scrypt$N16384$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const clean = password.trim();
  const parts = storedHash.split('$');
  let salt = '';
  let expectedHex = '';
  if (parts.length === 4 && parts[0] === 'scrypt') {
    salt = parts[2];
    expectedHex = parts[3];
  } else if (parts.length === 3 && parts[0] === 'scrypt') {
    salt = parts[1];
    expectedHex = parts[2];
  } else {
    return false;
  }
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(clean, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

class LocalDiskStore {
  constructor(baseUserDataDir) {
    if (!baseUserDataDir || typeof baseUserDataDir !== 'string') {
      throw new Error('baseUserDataDir is required');
    }
    this.baseDir = path.resolve(baseUserDataDir);
    this.dataDir = path.join(this.baseDir, 'data');
    this.backupDir = path.join(this.dataDir, 'backups');
    this.dbFilePath = path.join(this.dataDir, 'pos_tech_store.json');
    this.ensureDirectories();
  }

  ensureDirectories() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });
  }

  readStore() {
    this.ensureDirectories();
    if (!fs.existsSync(this.dbFilePath)) {
      return {
        schemaVersion: 1,
        setupCompleted: false,
        updatedAt: new Date().toISOString(),
        tables: {},
      };
    }

    try {
      const raw = fs.readFileSync(this.dbFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        schemaVersion: Number(parsed.schemaVersion || 1),
        setupCompleted: Boolean(parsed.setupCompleted),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        tables: parsed.tables && typeof parsed.tables === 'object' ? parsed.tables : {},
      };
    } catch {
      const latestBackup = this.getLatestBackupPath();
      if (latestBackup) {
        try {
          const backupRaw = fs.readFileSync(latestBackup, 'utf8');
          const parsedBackup = JSON.parse(backupRaw);
          return {
            schemaVersion: Number(parsedBackup.schemaVersion || 1),
            setupCompleted: Boolean(parsedBackup.setupCompleted),
            updatedAt:
              typeof parsedBackup.updatedAt === 'string'
                ? parsedBackup.updatedAt
                : new Date().toISOString(),
            tables:
              parsedBackup.tables && typeof parsedBackup.tables === 'object'
                ? parsedBackup.tables
                : {},
          };
        } catch {
          // Ignore corrupted backup
        }
      }
      return {
        schemaVersion: 1,
        setupCompleted: false,
        updatedAt: new Date().toISOString(),
        tables: {},
      };
    }
  }

  atomicWriteJson(targetPath, data) {
    const resolved = path.resolve(targetPath);
    const parent = path.dirname(resolved);
    fs.mkdirSync(parent, { recursive: true });
    const tempPath = path.join(
      parent,
      `.tmp-${path.basename(resolved)}-${process.pid}-${Date.now()}`
    );
    const payload = JSON.stringify(data, null, 2);
    fs.writeFileSync(tempPath, payload, { encoding: 'utf8' });
    fs.renameSync(tempPath, resolved);
  }

  saveTables({ setupCompleted, tables }) {
    this.ensureDirectories();
    const existing = this.readStore();
    const sanitizedTables = {};

    if (tables && typeof tables === 'object') {
      for (const [key, value] of Object.entries(tables)) {
        if (ALLOWED_TABLES.has(key) && Array.isArray(value)) {
          sanitizedTables[key] = value;
        }
      }
    }

    const savedAt = new Date().toISOString();
    const nextStore = {
      schemaVersion: 1,
      setupCompleted:
        typeof setupCompleted === 'boolean' ? setupCompleted : Boolean(existing.setupCompleted),
      updatedAt: savedAt,
      tables: sanitizedTables,
    };

    this.atomicWriteJson(this.dbFilePath, nextStore);
    this.maybeRotateDailyBackup(nextStore);

    return { ok: true, savedAt };
  }

  maybeRotateDailyBackup(storePayload) {
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const dailyPath = path.join(this.backupDir, `pos_tech_auto_${stamp}.json`);
      if (!fs.existsSync(dailyPath)) {
        this.atomicWriteJson(dailyPath, storePayload);
        const files = fs
          .readdirSync(this.backupDir)
          .filter((f) => f.startsWith('pos_tech_auto_') && f.endsWith('.json'))
          .sort();
        while (files.length > 14) {
          const oldest = files.shift();
          if (oldest) {
            fs.unlinkSync(path.join(this.backupDir, oldest));
          }
        }
      }
    } catch {
      // Non-fatal backup rotation error
    }
  }

  getLatestBackupPath() {
    try {
      const files = fs
        .readdirSync(this.backupDir)
        .filter((f) => f.endsWith('.json'))
        .sort();
      if (files.length === 0) return null;
      return path.join(this.backupDir, files[files.length - 1]);
    } catch {
      return null;
    }
  }

  writeManualBackupTo(resolvedPath) {
    const store = this.readStore();
    const backupPayload = {
      exportedAt: new Date().toISOString(),
      product: 'POS_TECH Desktop',
      ...store,
    };
    this.atomicWriteJson(resolvedPath, backupPayload);
    return resolvedPath;
  }

  createDefaultBackup() {
    this.ensureDirectories();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const dest = path.join(this.backupDir, `pos_tech_backup_${timestamp}.json`);
    return this.writeManualBackupTo(dest);
  }
}

module.exports = {
  LocalDiskStore,
  hashPassword,
  verifyPassword,
  ALLOWED_TABLES,
};
