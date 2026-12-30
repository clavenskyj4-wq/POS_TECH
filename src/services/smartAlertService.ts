import { db } from '../offline/dexieDb';
import { formatCurrency, generateUuid } from '../utils/formatters';
import type { NotificationItem } from '../types/database';

const ALERT_THROTTLE_PREFIX = 'pos_tech_smart_alerts_at_';
const AUTO_INTERVAL_MS = 10 * 60 * 1000;

export async function generateSmartTenantAlerts(
  tenantId: string,
  options?: { force?: boolean }
): Promise<{ created: number }> {
  if (!tenantId) return { created: 0 };

  const force = Boolean(options?.force);
  const nowMs = Date.now();
  const throttleKey = `${ALERT_THROTTLE_PREFIX}${tenantId}`;

  if (!force) {
    const lastRun = Number(localStorage.getItem(throttleKey) || 0);
    if (lastRun > 0 && nowMs - lastRun < AUTO_INTERVAL_MS) {
      return { created: 0 };
    }
  }
  localStorage.setItem(throttleKey, String(nowMs));

  const todayIso = new Date(nowMs).toISOString();
  const todayDate = todayIso.slice(0, 10);
  const in15DaysDate = new Date(nowMs + 15 * 86400_000).toISOString().slice(0, 10);
  const in48HoursMs = nowMs + 48 * 3600_000;
  const twoDaysAgoMs = nowMs - 48 * 3600_000;

  const [
    settings,
    products,
    batches,
    quotes,
    transfers,
    customers,
    suppliers,
    existingNotifs,
  ] = await Promise.all([
    db.tenantSettings.where('tenant_id').equals(tenantId).first(),
    db.products.where('tenant_id').equals(tenantId).toArray(),
    db.stockBatches.where('tenant_id').equals(tenantId).toArray(),
    db.quotes.where('tenant_id').equals(tenantId).toArray(),
    db.stockTransfers.where('tenant_id').equals(tenantId).toArray(),
    db.customers.where('tenant_id').equals(tenantId).toArray(),
    db.suppliers.where('tenant_id').equals(tenantId).toArray(),
    db.notifications.where('tenant_id').equals(tenantId).toArray(),
  ]);

  const currency = settings?.currency || 'HTG';
  const todayTitles = new Set(
    existingNotifs
      .filter((n) => n.created_at.slice(0, 10) === todayDate)
      .map((n) => n.title)
  );

  const candidates: Array<{
    title: string;
    message: string;
    severity: NotificationItem['severity'];
  }> = [];

  // 1. Ruptures de stock & stock faible
  const activeProducts = products.filter((p) => p.is_active !== false);
  const outOfStock = activeProducts.filter((p) => (p.stock_qty || 0) <= 0);
  if (outOfStock.length > 0) {
    const names = outOfStock.slice(0, 3).map((p) => p.name).join(', ');
    candidates.push({
      title: 'Ruptures de stock critiques',
      message: `${outOfStock.length} produit(s) à 0 en stock : ${names}${outOfStock.length > 3 ? '...' : ''}.`,
      severity: 'critical',
    });
  }

  const lowStock = activeProducts.filter(
    (p) => (p.stock_qty || 0) > 0 && (p.stock_qty || 0) <= (p.min_stock_threshold ?? settings?.low_stock_default_threshold ?? 5)
  );
  if (lowStock.length > 0) {
    const names = lowStock.slice(0, 3).map((p) => `${p.name} (${p.stock_qty})`).join(', ');
    candidates.push({
      title: 'Stock faible détecté',
      message: `${lowStock.length} article(s) sous le seuil d'alerte : ${names}${lowStock.length > 3 ? '...' : ''}.`,
      severity: 'warning',
    });
  }

  // 2. Lots expirés ou expiration < 15 jours
  const activeBatches = batches.filter((b) => (b.remaining_qty || 0) > 0 && Boolean(b.expiration_date));
  const expiredBatches = activeBatches.filter((b) => (b.expiration_date || '') < todayDate);
  if (expiredBatches.length > 0) {
    const names = expiredBatches.slice(0, 2).map((b) => `${b.product_name} (${b.batch_number})`).join(', ');
    candidates.push({
      title: 'Lots expirés en stock',
      message: `${expiredBatches.length} lot(s) expiré(s) à retirer du rayon : ${names}${expiredBatches.length > 2 ? '...' : ''}.`,
      severity: 'critical',
    });
  }

  const expiringSoonBatches = activeBatches.filter(
    (b) => (b.expiration_date || '') >= todayDate && (b.expiration_date || '') <= in15DaysDate
  );
  if (expiringSoonBatches.length > 0) {
    candidates.push({
      title: 'Péremption proche (< 15 jours)',
      message: `${expiringSoonBatches.length} lot(s) arrivent à expiration sous 15 jours (priorité FEFO).`,
      severity: 'warning',
    });
  }

  // 3. Devis en attente expirant bientôt
  const urgentQuotes = quotes.filter((q) => {
    if (q.status !== 'draft' && q.status !== 'sent') return false;
    if (!q.valid_until) return false;
    const validMs = Date.parse(q.valid_until);
    return Number.isFinite(validMs) && validMs <= in48HoursMs;
  });
  if (urgentQuotes.length > 0) {
    candidates.push({
      title: 'Devis à relancer / échéance proche',
      message: `${urgentQuotes.length} devis en attente arrive(nt) à échéance sous 48h ou sont expirés.`,
      severity: 'warning',
    });
  }

  // 4. Transferts inter-magasins en transit > 48h
  const staleTransfers = transfers.filter((tr) => {
    if (tr.status !== 'in_transit') return false;
    const sentMs = Date.parse(tr.created_at);
    return Number.isFinite(sentMs) && sentMs <= twoDaysAgoMs;
  });
  if (staleTransfers.length > 0) {
    candidates.push({
      title: 'Transfert en transit (> 48h)',
      message: `${staleTransfers.length} transfert(s) inter-magasins attendent une confirmation de réception.`,
      severity: 'warning',
    });
  }

  // 5. Clients avec solde débiteur ouvert (créances clients)
  const debtors = customers.filter((c) => (c.balance_due || 0) > 0);
  if (debtors.length > 0) {
    const totalDue = debtors.reduce((s, c) => s + (c.balance_due || 0), 0);
    const unauthorizedDebtors = debtors.filter((c) => c.credit_authorized === false);
    if (unauthorizedDebtors.length > 0 || force) {
      candidates.push({
        title: 'Créances clients à suivre',
        message: `${debtors.length} client(s) ont un solde dû total de ${formatCurrency(totalDue, currency)}${
          unauthorizedDebtors.length > 0 ? ` (dont ${unauthorizedDebtors.length} sans crédit autorisé)` : ''
        }.`,
        severity: unauthorizedDebtors.length > 0 ? 'warning' : 'info',
      });
    }
  }

  // 6. Soldes fournisseurs à régler (lors d'une analyse manuelle)
  const supplierDebt = suppliers.reduce((s, sup) => s + Math.max(0, sup.balance_owed || 0), 0);
  if (force && supplierDebt > 0) {
    candidates.push({
      title: 'Dettes fournisseurs ouvertes',
      message: `Solde global dû aux fournisseurs : ${formatCurrency(supplierDebt, currency)}.`,
      severity: 'info',
    });
  }

  const toInsert: NotificationItem[] = [];
  for (const cand of candidates) {
    if (!force && todayTitles.has(cand.title)) continue;
    if (force && todayTitles.has(cand.title)) {
      const existingToday = existingNotifs.find(
        (n) => n.title === cand.title && n.created_at.slice(0, 10) === todayDate
      );
      if (existingToday) {
        await db.notifications.update(existingToday.id, {
          message: cand.message,
          severity: cand.severity,
          is_read: false,
          created_at: new Date().toISOString(),
        });
        continue;
      }
    }
    toInsert.push({
      id: generateUuid(),
      tenant_id: tenantId,
      title: cand.title,
      message: cand.message,
      severity: cand.severity,
      is_read: false,
      created_at: new Date().toISOString(),
    });
  }

  if (toInsert.length > 0) {
    await db.notifications.bulkAdd(toInsert);
  }

  return { created: toInsert.length };
}
