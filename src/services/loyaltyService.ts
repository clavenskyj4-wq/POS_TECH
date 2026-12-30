import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { generateUuid } from '../utils/formatters';
import { generateSecureReceiptNumber } from '../utils/receiptSecurity';
import { buildAuditEntry } from './auditService';
import type {
  Customer,
  LoyaltyTier,
  LoyaltyTransaction,
  TenantSettings,
} from '../types/database';

export const LOYALTY_TIER_META: Record<
  LoyaltyTier,
  { label: string; minLifetimePoints: number; badgeClass: string }
> = {
  bronze: {
    label: 'Bronze',
    minLifetimePoints: 0,
    badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
  },
  silver: {
    label: 'Argent',
    minLifetimePoints: 500,
    badgeClass: 'bg-slate-100 text-slate-700 border border-slate-300',
  },
  gold: {
    label: 'Or',
    minLifetimePoints: 2000,
    badgeClass: 'bg-yellow-50 text-yellow-800 border border-yellow-300',
  },
  platinum: {
    label: 'Platine',
    minLifetimePoints: 5000,
    badgeClass: 'bg-indigo-50 text-indigo-700 border border-indigo-200',
  },
};

export function getLoyaltyTier(lifetimePoints: number): LoyaltyTier {
  const pts = Math.max(0, Number(lifetimePoints) || 0);
  if (pts >= 5000) return 'platinum';
  if (pts >= 2000) return 'gold';
  if (pts >= 500) return 'silver';
  return 'bronze';
}

export function calculateEarnedPoints(
  netPaidOrTotal: number,
  settings?: Pick<TenantSettings, 'loyalty_enabled' | 'loyalty_earn_amount'> | null
): number {
  if (settings?.loyalty_enabled === false) return 0;
  const earnUnit = Math.max(1, Number(settings?.loyalty_earn_amount ?? 100));
  const cleanAmount = Math.max(0, Number(netPaidOrTotal) || 0);
  return Math.floor(cleanAmount / earnUnit);
}

export function calculateLoyaltyRedemption(params: {
  availablePoints: number;
  maxEligibleSubtotal: number;
  pointValue: number;
}): { pointsToRedeem: number; discountAmount: number } {
  const pts = Math.max(0, Math.floor(params.availablePoints || 0));
  const val = Math.max(0, Number(params.pointValue || 0));
  const cap = Math.max(0, Number(params.maxEligibleSubtotal || 0));
  if (pts <= 0 || val <= 0 || cap <= 0) {
    return { pointsToRedeem: 0, discountAmount: 0 };
  }
  const maxUsefulPoints = Math.min(pts, Math.floor(cap / val));
  if (maxUsefulPoints <= 0) {
    return { pointsToRedeem: 0, discountAmount: 0 };
  }
  const discountAmount = Math.round(maxUsefulPoints * val * 100) / 100;
  return {
    pointsToRedeem: maxUsefulPoints,
    discountAmount: Math.min(cap, discountAmount),
  };
}

export async function convertLoyaltyPointsToStoreCredit(params: {
  tenantId: string;
  customerId: string;
  pointsToConvert: number;
  pointValue: number;
  userId: string;
  userName: string;
}): Promise<{ customer: Customer; transaction: LoyaltyTransaction; creditAdded: number }> {
  const pts = Math.floor(params.pointsToConvert);
  if (!Number.isFinite(pts) || pts <= 0) {
    throw new Error('Veuillez saisir un nombre de points strictement positif.');
  }
  const pointValue = Math.max(0.01, Number(params.pointValue || 1));

  const customer = await db.customers.get(params.customerId);
  if (!customer || customer.tenant_id !== params.tenantId) {
    throw new Error('Client introuvable.');
  }
  const currentPts = Math.max(0, customer.loyalty_points || 0);
  if (pts > currentPts) {
    throw new Error(`Solde de points insuffisant (disponible : ${currentPts} pts).`);
  }

  const creditAdded = Math.round(pts * pointValue * 100) / 100;
  const nextPoints = currentPts - pts;
  const nextCredit = Math.round(((customer.store_credit_balance || 0) + creditAdded) * 100) / 100;
  const now = new Date().toISOString();

  const updatedCustomer: Customer = {
    ...customer,
    loyalty_points: nextPoints,
    store_credit_balance: nextCredit,
    updated_at: now,
  };

  const tx: LoyaltyTransaction = {
    id: generateUuid(),
    tenant_id: params.tenantId,
    customer_id: customer.id,
    customer_name: customer.full_name,
    tx_type: 'convert_credit',
    points_delta: -pts,
    balance_after: nextPoints,
    monetary_value: creditAdded,
    reference_code: generateSecureReceiptNumber('FID'),
    notes: `Conversion de ${pts} pts en Avoir Client (+${creditAdded.toFixed(2)})`,
    user_id: params.userId,
    user_name: params.userName,
    created_at: now,
  };

  const auditEntry = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: 'loyalty_redeem',
    action: `Conversion fidélité en Avoir : ${customer.full_name}`,
    entityType: 'loyalty',
    entityId: customer.id,
    entityLabel: tx.reference_code,
    oldValue: `${currentPts} pts · Avoir ${(customer.store_credit_balance || 0).toFixed(2)}`,
    newValue: `${nextPoints} pts · Avoir ${nextCredit.toFixed(2)}`,
    details: `${pts} pts convertis`,
    severity: 'info',
    createdAt: now,
  });

  await db.transaction('rw', [db.customers, db.loyaltyTransactions, db.auditLogs], async () => {
    await db.customers.put(updatedCustomer);
    await db.loyaltyTransactions.add(tx);
    await db.auditLogs.add(auditEntry);
  });

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'customers',
    operation: 'upsert',
    recordId: updatedCustomer.id,
    payload: updatedCustomer,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'loyalty_transactions',
    operation: 'upsert',
    recordId: tx.id,
    payload: tx,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return { customer: updatedCustomer, transaction: tx, creditAdded };
}

export async function adjustCustomerLoyaltyPoints(params: {
  tenantId: string;
  customerId: string;
  pointsDelta: number;
  reason: string;
  userId: string;
  userName: string;
}): Promise<{ customer: Customer; transaction: LoyaltyTransaction }> {
  const delta = Math.trunc(params.pointsDelta);
  if (!Number.isFinite(delta) || delta === 0) {
    throw new Error('Veuillez saisir un ajustement de points non nul.');
  }
  if (!params.reason.trim()) {
    throw new Error('Veuillez indiquer un motif pour cet ajustement.');
  }

  const customer = await db.customers.get(params.customerId);
  if (!customer || customer.tenant_id !== params.tenantId) {
    throw new Error('Client introuvable.');
  }

  const currentPts = Math.max(0, customer.loyalty_points || 0);
  const nextPoints = Math.max(0, currentPts + delta);
  const actualDelta = nextPoints - currentPts;
  const nextLifetime = Math.max(
    0,
    (customer.loyalty_lifetime_points || currentPts) + (actualDelta > 0 ? actualDelta : 0)
  );
  const nextTier = getLoyaltyTier(nextLifetime);
  const now = new Date().toISOString();

  const updatedCustomer: Customer = {
    ...customer,
    loyalty_points: nextPoints,
    loyalty_lifetime_points: nextLifetime,
    loyalty_tier: nextTier,
    updated_at: now,
  };

  const tx: LoyaltyTransaction = {
    id: generateUuid(),
    tenant_id: params.tenantId,
    customer_id: customer.id,
    customer_name: customer.full_name,
    tx_type: actualDelta > 0 ? 'bonus' : 'adjust',
    points_delta: actualDelta,
    balance_after: nextPoints,
    monetary_value: 0,
    reference_code: generateSecureReceiptNumber('FID'),
    notes: params.reason.trim(),
    user_id: params.userId,
    user_name: params.userName,
    created_at: now,
  };

  const auditEntry = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: actualDelta > 0 ? 'loyalty_earn' : 'loyalty_redeem',
    action: `Ajustement points fidélité (${actualDelta > 0 ? `+${actualDelta}` : actualDelta} pts) : ${customer.full_name}`,
    entityType: 'loyalty',
    entityId: customer.id,
    entityLabel: tx.reference_code,
    oldValue: `${currentPts} pts`,
    newValue: `${nextPoints} pts (${LOYALTY_TIER_META[nextTier].label})`,
    details: params.reason.trim(),
    severity: 'warning',
    createdAt: now,
  });

  await db.transaction('rw', [db.customers, db.loyaltyTransactions, db.auditLogs], async () => {
    await db.customers.put(updatedCustomer);
    await db.loyaltyTransactions.add(tx);
    await db.auditLogs.add(auditEntry);
  });

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'customers',
    operation: 'upsert',
    recordId: updatedCustomer.id,
    payload: updatedCustomer,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'loyalty_transactions',
    operation: 'upsert',
    recordId: tx.id,
    payload: tx,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return { customer: updatedCustomer, transaction: tx };
}
