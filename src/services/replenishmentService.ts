import { db } from '../offline/dexieDb';

export type ReplenishmentUrgency = 'critical' | 'low' | 'watch';

export interface ReplenishmentSuggestion {
  productId: string;
  productName: string;
  sku: string;
  currentStock: number;
  minThreshold: number;
  soldLastLookback: number;
  avgDailySales: number;
  daysOfCoverage: number | null;
  targetStock: number;
  suggestedQty: number;
  unitCost: number;
  salePrice: number;
  estimatedOrderCost: number;
  lastSupplierId?: string;
  lastSupplierName?: string;
  urgency: ReplenishmentUrgency;
}

export async function computeReplenishmentForecast(
  tenantId: string,
  targetCoverageDays = 21,
  lookbackDays = 30
): Promise<ReplenishmentSuggestion[]> {
  const cleanTargetDays = Math.max(7, Math.min(90, Math.round(targetCoverageDays)));
  const cleanLookback = Math.max(7, Math.min(90, Math.round(lookbackDays)));
  const cutoffIso = new Date(Date.now() - cleanLookback * 86400_000).toISOString();

  const [products, sales, saleItems, purchases, purchaseItems] = await Promise.all([
    db.products.where('tenant_id').equals(tenantId).toArray(),
    db.sales.where('tenant_id').equals(tenantId).toArray(),
    db.saleItems.where('tenant_id').equals(tenantId).toArray(),
    db.purchases.where('tenant_id').equals(tenantId).toArray(),
    db.purchaseItems.where('tenant_id').equals(tenantId).toArray(),
  ]);

  const validSaleIds = new Set(
    sales
      .filter((s) => s.status !== 'cancelled' && s.created_at >= cutoffIso)
      .map((s) => s.id)
  );

  const soldQtyByProduct = new Map<string, number>();
  for (const item of saleItems) {
    if (!validSaleIds.has(item.sale_id)) continue;
    soldQtyByProduct.set(
      item.product_id,
      (soldQtyByProduct.get(item.product_id) || 0) + Math.max(0, Number(item.quantity || 0))
    );
  }

  const purchaseById = new Map(
    purchases
      .filter((p) => p.status !== 'cancelled')
      .map((p) => [p.id, p])
  );
  const lastSupplierByProduct = new Map<
    string,
    { supplierId: string; supplierName: string; createdAt: string }
  >();

  for (const pItem of purchaseItems) {
    const pur = purchaseById.get(pItem.purchase_id);
    if (!pur) continue;
    const prev = lastSupplierByProduct.get(pItem.product_id);
    if (!prev || pur.created_at > prev.createdAt) {
      lastSupplierByProduct.set(pItem.product_id, {
        supplierId: pur.supplier_id,
        supplierName: pur.supplier_name,
        createdAt: pur.created_at,
      });
    }
  }

  const suggestions: ReplenishmentSuggestion[] = [];

  for (const product of products) {
    if (!product.is_active) continue;
    const currentStock = Math.max(0, Number(product.stock_qty || 0));
    const minThreshold = Math.max(0, Number(product.min_stock_threshold || 0));
    const soldLastLookback = soldQtyByProduct.get(product.id) || 0;
    const avgDailySales = Math.round((soldLastLookback / cleanLookback) * 100) / 100;
    const daysOfCoverage =
      avgDailySales > 0 ? Math.round((currentStock / avgDailySales) * 10) / 10 : null;

    const velocityTarget = Math.ceil(avgDailySales * cleanTargetDays);
    const thresholdTarget = Math.max(minThreshold * 2, minThreshold > 0 ? minThreshold + 5 : 10);
    const targetStock = Math.max(velocityTarget, thresholdTarget);
    const need = Math.max(0, targetStock - currentStock);

    const needsReorder =
      currentStock <= minThreshold ||
      (avgDailySales > 0 && daysOfCoverage !== null && daysOfCoverage <= cleanTargetDays && need > 0);

    if (!needsReorder || need <= 0) continue;

    let urgency: ReplenishmentUrgency = 'watch';
    if (
      currentStock <= 0 ||
      currentStock <= minThreshold ||
      (daysOfCoverage !== null && daysOfCoverage <= 3)
    ) {
      urgency = 'critical';
    } else if (
      (daysOfCoverage !== null && daysOfCoverage <= 10) ||
      currentStock <= Math.ceil(minThreshold * 1.5)
    ) {
      urgency = 'low';
    }

    const lastSup = lastSupplierByProduct.get(product.id);
    const unitCost = Math.max(0, Number(product.purchase_price || 0));

    suggestions.push({
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      currentStock,
      minThreshold,
      soldLastLookback,
      avgDailySales,
      daysOfCoverage,
      targetStock,
      suggestedQty: need,
      unitCost,
      salePrice: Math.max(0, Number(product.sale_price || 0)),
      estimatedOrderCost: Math.round(need * unitCost * 100) / 100,
      lastSupplierId: lastSup?.supplierId,
      lastSupplierName: lastSup?.supplierName,
      urgency,
    });
  }

  const urgencyRank: Record<ReplenishmentUrgency, number> = {
    critical: 0,
    low: 1,
    watch: 2,
  };

  suggestions.sort((a, b) => {
    const rankDiff = urgencyRank[a.urgency] - urgencyRank[b.urgency];
    if (rankDiff !== 0) return rankDiff;
    const covA = a.daysOfCoverage ?? 9999;
    const covB = b.daysOfCoverage ?? 9999;
    if (covA !== covB) return covA - covB;
    return b.soldLastLookback - a.soldLastLookback;
  });

  return suggestions;
}
