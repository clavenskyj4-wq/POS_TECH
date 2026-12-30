import { jsPDF } from 'jspdf';
import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { formatCurrency, formatDate, formatDateTime, generateUuid } from '../utils/formatters';
import {
  buildReceiptSecurityBundle,
  escapeHtmlForPrint,
  generateReceiptQrDataUrl,
  generateSecureReceiptNumber,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';
import { buildAuditEntry } from './auditService';
import type {
  InventoryCount,
  InventoryCountLine,
  Product,
  Purchase,
  PurchaseItem,
  StockBatch,
  StockMovement,
  StockMovementType,
  Supplier,
  Tenant,
  TenantSettings,
} from '../types/database';

export type BatchExpiryStatusCode = 'expired' | 'urgent' | 'soon' | 'valid' | 'none';

export function getBatchExpiryStatus(expirationDate?: string): {
  code: BatchExpiryStatusCode;
  label: string;
  daysRemaining?: number;
} {
  if (!expirationDate) {
    return { code: 'none', label: 'Sans date' };
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(`${expirationDate.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(exp.getTime())) {
    return { code: 'none', label: 'Sans date' };
  }
  const diffDays = Math.ceil((exp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) {
    return { code: 'expired', label: `Expiré (${Math.abs(diffDays)} j)`, daysRemaining: diffDays };
  }
  if (diffDays <= 7) {
    return { code: 'urgent', label: diffDays === 0 ? "Expire aujourd'hui" : `Urgent (${diffDays} j)`, daysRemaining: diffDays };
  }
  if (diffDays <= 30) {
    return { code: 'soon', label: `Proche (${diffDays} j)`, daysRemaining: diffDays };
  }
  return { code: 'valid', label: `Valide (${diffDays} j)`, daysRemaining: diffDays };
}

export async function syncProductEarliestExpiry(tenantId: string, productId: string): Promise<Product | null> {
  const prod = await db.products.get(productId);
  if (!prod || prod.tenant_id !== tenantId) return null;

  const activeBatches = await db.stockBatches
    .where('[tenant_id+product_id]')
    .equals([tenantId, productId])
    .filter((b) => b.remaining_qty > 0 && Boolean(b.expiration_date))
    .toArray();

  if (activeBatches.length === 0) return prod;

  activeBatches.sort((a, b) => (a.expiration_date || '').localeCompare(b.expiration_date || ''));
  const earliest = activeBatches[0].expiration_date;
  if (earliest && earliest !== prod.expiration_date) {
    const updated: Product = { ...prod, expiration_date: earliest, updated_at: new Date().toISOString() };
    await db.products.put(updated);
    return updated;
  }
  return prod;
}

export async function adjustProductStock(params: {
  tenantId: string;
  productId: string;
  movementType: StockMovementType;
  quantityInput: number;
  reason: string;
  userId: string;
  userName: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const product = await db.products.get(params.productId);
  if (!product || product.tenant_id !== params.tenantId) {
    throw new Error('Produit introuvable.');
  }

  const prevQty = product.stock_qty;
  let newQty = prevQty;
  let delta = 0;

  if (params.movementType === 'in') {
    delta = Math.abs(params.quantityInput);
    newQty = prevQty + delta;
  } else if (params.movementType === 'out') {
    delta = -Math.abs(params.quantityInput);
    newQty = Math.max(0, prevQty + delta);
  } else if (params.movementType === 'inventory' || params.movementType === 'adjustment') {
    newQty = Math.max(0, params.quantityInput);
    delta = newQty - prevQty;
  }

  const movement: StockMovement = {
    id: generateUuid(),
    tenant_id: params.tenantId,
    product_id: product.id,
    product_name: product.name,
    movement_type: params.movementType,
    quantity_delta: delta,
    previous_qty: prevQty,
    new_qty: newQty,
    reason: params.reason,
    user_id: params.userId,
    user_name: params.userName,
    created_at: now,
  };

  const stockAudit = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: 'stock_adjust',
    action: `Ajustement stock (${params.movementType}) : ${product.name}`,
    entityType: 'stock',
    entityId: product.id,
    entityLabel: `${product.name} (${product.sku})`,
    oldValue: `${prevQty} ${product.unit}`,
    newValue: `${newQty} ${product.unit}`,
    details: `${delta >= 0 ? '+' : ''}${delta} · ${params.reason}`,
    severity: newQty <= product.min_stock_threshold ? 'warning' : 'info',
    createdAt: now,
  });

  await db.transaction('rw', [db.products, db.stockMovements, db.notifications, db.auditLogs], async () => {
    await db.products.update(product.id, { stock_qty: newQty, updated_at: now });
    await db.stockMovements.add(movement);

    if (newQty <= product.min_stock_threshold) {
      await db.notifications.add({
        id: generateUuid(),
        tenant_id: params.tenantId,
        title: `${newQty <= 5 ? 'Stock critique' : 'Stock faible'} : ${product.name}`,
        message: `Nouveau stock : ${newQty} ${product.unit} (seuil : ${product.min_stock_threshold}).`,
        severity: newQty <= 5 ? 'critical' : 'warning',
        is_read: false,
        created_at: now,
      });
    }

    await db.auditLogs.add(stockAudit);
  });

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'products',
    operation: 'upsert',
    recordId: product.id,
    payload: { ...product, stock_qty: newQty, updated_at: now },
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'stock_movements',
    operation: 'upsert',
    recordId: movement.id,
    payload: movement,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: stockAudit.id,
    payload: stockAudit,
  });
}

export async function createStockBatch(params: {
  tenantId: string;
  productId: string;
  batchNumber: string;
  quantity: number;
  expirationDate?: string;
  unitCost?: number;
  supplierId?: string;
  supplierName?: string;
  notes?: string;
  addToProductStock: boolean;
  userId: string;
  userName: string;
}): Promise<StockBatch> {
  const qty = Math.floor(params.quantity);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('La quantité du lot doit être supérieure à 0.');
  }
  const batchNum = params.batchNumber.trim().toUpperCase();
  if (!batchNum) {
    throw new Error('Le numéro de lot est obligatoire.');
  }

  const product = await db.products.get(params.productId);
  if (!product || product.tenant_id !== params.tenantId) {
    throw new Error('Produit introuvable.');
  }

  const duplicate = await db.stockBatches
    .where('[tenant_id+product_id]')
    .equals([params.tenantId, product.id])
    .filter((b) => b.batch_number.toUpperCase() === batchNum)
    .first();
  if (duplicate) {
    throw new Error(`Le lot ${batchNum} existe déjà pour ce produit.`);
  }

  const now = new Date().toISOString();
  const batch: StockBatch = {
    id: generateUuid(),
    tenant_id: params.tenantId,
    product_id: product.id,
    product_name: product.name,
    batch_number: batchNum,
    expiration_date: params.expirationDate?.trim() || undefined,
    initial_qty: qty,
    remaining_qty: qty,
    unit_cost: typeof params.unitCost === 'number' && params.unitCost >= 0 ? params.unitCost : product.purchase_price,
    supplier_id: params.supplierId || undefined,
    supplier_name: params.supplierName || undefined,
    notes: params.notes?.trim() || undefined,
    received_at: now,
    created_at: now,
    updated_at: now,
  };

  let updatedProduct: Product | null = null;
  let movement: StockMovement | null = null;

  const auditEntry = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: 'batch_create',
    action: `Nouveau lot ${batchNum} : ${product.name}`,
    entityType: 'stock_batch',
    entityId: batch.id,
    entityLabel: `${batchNum} · ${product.name}`,
    newValue: `${qty} ${product.unit}${batch.expiration_date ? ` · Exp: ${batch.expiration_date}` : ''}`,
    details: params.addToProductStock ? 'Ajouté au stock disponible' : 'Lot enregistré sans incrément de stock',
    severity: 'info',
    createdAt: now,
  });

  await db.transaction('rw', [db.stockBatches, db.products, db.stockMovements, db.auditLogs], async () => {
    await db.stockBatches.add(batch);

    const prevQty = product.stock_qty;
    const nextQty = params.addToProductStock ? prevQty + qty : prevQty;
    const earliestExp =
      batch.expiration_date && (!product.expiration_date || batch.expiration_date < product.expiration_date)
        ? batch.expiration_date
        : product.expiration_date;

    if (params.addToProductStock || earliestExp !== product.expiration_date) {
      updatedProduct = {
        ...product,
        stock_qty: nextQty,
        expiration_date: earliestExp,
        updated_at: now,
      };
      await db.products.put(updatedProduct);
    }

    if (params.addToProductStock) {
      movement = {
        id: generateUuid(),
        tenant_id: params.tenantId,
        product_id: product.id,
        product_name: product.name,
        movement_type: 'in',
        quantity_delta: qty,
        previous_qty: prevQty,
        new_qty: nextQty,
        reference_id: batch.id,
        reason: `Entrée lot ${batchNum}${batch.expiration_date ? ` (Exp ${batch.expiration_date})` : ''}`,
        user_id: params.userId,
        user_name: params.userName,
        created_at: now,
      };
      await db.stockMovements.add(movement);
    }

    await db.auditLogs.add(auditEntry);
  });

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'stock_batches',
    operation: 'upsert',
    recordId: batch.id,
    payload: batch,
  });
  if (updatedProduct) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'products',
      operation: 'upsert',
      recordId: (updatedProduct as Product).id,
      payload: updatedProduct,
    });
  }
  if (movement) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'stock_movements',
      operation: 'upsert',
      recordId: (movement as StockMovement).id,
      payload: movement,
    });
  }
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return batch;
}

export async function adjustBatchRemainingQty(params: {
  tenantId: string;
  batchId: string;
  newRemainingQty: number;
  reason: string;
  userId: string;
  userName: string;
}): Promise<void> {
  const batch = await db.stockBatches.get(params.batchId);
  if (!batch || batch.tenant_id !== params.tenantId) {
    throw new Error('Lot introuvable.');
  }
  const targetQty = Math.max(0, Math.floor(params.newRemainingQty));
  const delta = targetQty - batch.remaining_qty;
  if (delta === 0) return;

  const now = new Date().toISOString();
  const updatedBatch: StockBatch = {
    ...batch,
    remaining_qty: targetQty,
    updated_at: now,
  };

  const product = await db.products.get(batch.product_id);
  let updatedProduct: Product | null = null;
  let movement: StockMovement | null = null;

  const auditEntry = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: 'stock_adjust',
    action: `Ajustement lot ${batch.batch_number} : ${batch.product_name}`,
    entityType: 'stock_batch',
    entityId: batch.id,
    entityLabel: `${batch.batch_number} · ${batch.product_name}`,
    oldValue: `${batch.remaining_qty}`,
    newValue: `${targetQty}`,
    details: params.reason,
    severity: targetQty === 0 ? 'warning' : 'info',
    createdAt: now,
  });

  await db.transaction('rw', [db.stockBatches, db.products, db.stockMovements, db.auditLogs], async () => {
    await db.stockBatches.put(updatedBatch);
    if (product) {
      const prevQty = product.stock_qty;
      const newQty = Math.max(0, prevQty + delta);
      updatedProduct = { ...product, stock_qty: newQty, updated_at: now };
      await db.products.put(updatedProduct);
      movement = {
        id: generateUuid(),
        tenant_id: params.tenantId,
        product_id: product.id,
        product_name: product.name,
        movement_type: delta > 0 ? 'in' : 'out',
        quantity_delta: delta,
        previous_qty: prevQty,
        new_qty: newQty,
        reference_id: batch.id,
        reason: `Lot ${batch.batch_number} : ${params.reason}`,
        user_id: params.userId,
        user_name: params.userName,
        created_at: now,
      };
      await db.stockMovements.add(movement);
    }
    await db.auditLogs.add(auditEntry);
  });

  const syncedProd = await syncProductEarliestExpiry(params.tenantId, batch.product_id);
  const finalProdToSync = syncedProd || updatedProduct;

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'stock_batches',
    operation: 'upsert',
    recordId: updatedBatch.id,
    payload: updatedBatch,
  });
  if (finalProdToSync) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'products',
      operation: 'upsert',
      recordId: finalProdToSync.id,
      payload: finalProdToSync,
    });
  }
  if (movement) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'stock_movements',
      operation: 'upsert',
      recordId: (movement as StockMovement).id,
      payload: movement,
    });
  }
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });
}

export async function createInventoryCountSession(params: {
  tenantId: string;
  categoryId?: string;
  categoryName?: string;
  notes?: string;
  userId: string;
  userName: string;
}): Promise<{ count: InventoryCount; lines: InventoryCountLine[] }> {
  const allProducts = await db.products
    .where('tenant_id')
    .equals(params.tenantId)
    .filter((p) => p.is_active)
    .toArray();

  const scoped = params.categoryId
    ? allProducts.filter((p) => p.category_id === params.categoryId)
    : allProducts;

  if (scoped.length === 0) {
    throw new Error('Aucun produit actif dans ce périmètre pour démarrer un inventaire.');
  }

  scoped.sort((a, b) => a.name.localeCompare(b.name));

  const now = new Date().toISOString();
  const countId = generateUuid();
  const countNumber = generateSecureReceiptNumber('INV');

  const lines: InventoryCountLine[] = scoped.map((p) => ({
    id: generateUuid(),
    tenant_id: params.tenantId,
    count_id: countId,
    product_id: p.id,
    product_name: p.name,
    sku: p.sku,
    barcode: p.barcode,
    expected_qty: p.stock_qty,
    counted_qty: p.stock_qty,
    variance_qty: 0,
    unit_cost: p.purchase_price,
    variance_value: 0,
  }));

  const count: InventoryCount = {
    id: countId,
    tenant_id: params.tenantId,
    count_number: countNumber,
    category_id: params.categoryId || undefined,
    category_name: params.categoryName || 'Tout le catalogue',
    status: 'draft',
    total_items: lines.length,
    discrepancy_items: 0,
    variance_qty: 0,
    variance_cost_value: 0,
    notes: params.notes?.trim() || undefined,
    counted_by: params.userId,
    counted_by_name: params.userName,
    created_at: now,
    updated_at: now,
  };

  await db.transaction('rw', [db.inventoryCounts, db.inventoryCountLines], async () => {
    await db.inventoryCounts.add(count);
    await db.inventoryCountLines.bulkAdd(lines);
  });

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'inventory_counts',
    operation: 'upsert',
    recordId: count.id,
    payload: count,
  });
  for (const line of lines) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'inventory_count_lines',
      operation: 'upsert',
      recordId: line.id,
      payload: line,
    });
  }

  return { count, lines };
}

export async function saveInventoryCountLines(params: {
  tenantId: string;
  countId: string;
  lines: InventoryCountLine[];
  notes?: string;
}): Promise<InventoryCount> {
  const existing = await db.inventoryCounts.get(params.countId);
  if (!existing || existing.tenant_id !== params.tenantId) {
    throw new Error('Session d’inventaire introuvable.');
  }
  if (existing.status !== 'draft') {
    throw new Error('Cet inventaire est déjà clôturé et ne peut plus être modifié.');
  }

  const now = new Date().toISOString();
  const normalizedLines: InventoryCountLine[] = params.lines.map((l) => {
    const counted = Math.max(0, Math.floor(l.counted_qty));
    const vQty = counted - l.expected_qty;
    const vVal = Math.round(vQty * l.unit_cost * 100) / 100;
    return {
      ...l,
      counted_qty: counted,
      variance_qty: vQty,
      variance_value: vVal,
    };
  });

  const discrepancyItems = normalizedLines.filter((l) => l.variance_qty !== 0).length;
  const varianceQty = normalizedLines.reduce((s, l) => s + l.variance_qty, 0);
  const varianceCostValue = Math.round(normalizedLines.reduce((s, l) => s + l.variance_value, 0) * 100) / 100;

  const updatedCount: InventoryCount = {
    ...existing,
    total_items: normalizedLines.length,
    discrepancy_items: discrepancyItems,
    variance_qty: varianceQty,
    variance_cost_value: varianceCostValue,
    notes: params.notes !== undefined ? params.notes.trim() || undefined : existing.notes,
    updated_at: now,
  };

  await db.transaction('rw', [db.inventoryCounts, db.inventoryCountLines], async () => {
    await db.inventoryCounts.put(updatedCount);
    await db.inventoryCountLines.bulkPut(normalizedLines);
  });

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'inventory_counts',
    operation: 'upsert',
    recordId: updatedCount.id,
    payload: updatedCount,
  });
  for (const l of normalizedLines) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'inventory_count_lines',
      operation: 'upsert',
      recordId: l.id,
      payload: l,
    });
  }

  return updatedCount;
}

export async function validateInventoryCount(params: {
  tenantId: string;
  countId: string;
  lines: InventoryCountLine[];
  notes?: string;
  userId: string;
  userName: string;
  authorizedBy?: string;
}): Promise<InventoryCount> {
  const existing = await db.inventoryCounts.get(params.countId);
  if (!existing || existing.tenant_id !== params.tenantId) {
    throw new Error('Inventaire introuvable.');
  }
  if (existing.status !== 'draft') {
    throw new Error('Cet inventaire a déjà été validé ou annulé.');
  }

  const now = new Date().toISOString();
  const normalizedLines: InventoryCountLine[] = params.lines.map((l) => {
    const counted = Math.max(0, Math.floor(l.counted_qty));
    const vQty = counted - l.expected_qty;
    const vVal = Math.round(vQty * l.unit_cost * 100) / 100;
    return {
      ...l,
      counted_qty: counted,
      variance_qty: vQty,
      variance_value: vVal,
    };
  });

  const discrepancyLines = normalizedLines.filter((l) => l.variance_qty !== 0);
  const varianceQty = normalizedLines.reduce((s, l) => s + l.variance_qty, 0);
  const varianceCostValue = Math.round(normalizedLines.reduce((s, l) => s + l.variance_value, 0) * 100) / 100;

  const validatedCount: InventoryCount = {
    ...existing,
    status: 'validated',
    total_items: normalizedLines.length,
    discrepancy_items: discrepancyLines.length,
    variance_qty: varianceQty,
    variance_cost_value: varianceCostValue,
    notes: params.notes !== undefined ? params.notes.trim() || undefined : existing.notes,
    validated_by: params.userId,
    validated_by_name: params.userName,
    authorized_by: params.authorizedBy,
    validated_at: now,
    updated_at: now,
  };

  const updatedProducts: Product[] = [];
  const createdMovements: StockMovement[] = [];

  const auditEntry = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: 'inventory_count_validate',
    action: `Validation inventaire ${existing.count_number}`,
    entityType: 'inventory_count',
    entityId: existing.id,
    entityLabel: `${existing.count_number} · ${existing.category_name}`,
    oldValue: `${existing.total_items} articles`,
    newValue: `${discrepancyLines.length} écart(s) · Net ${varianceQty >= 0 ? '+' : ''}${varianceQty} (${varianceCostValue.toFixed(2)})`,
    details: params.authorizedBy ? `Autorisé par PIN : ${params.authorizedBy}` : 'Réconciliation physique appliquée',
    severity: discrepancyLines.length > 0 ? 'warning' : 'info',
    createdAt: now,
  });

  await db.transaction(
    'rw',
    [db.inventoryCounts, db.inventoryCountLines, db.products, db.stockMovements, db.auditLogs],
    async () => {
      await db.inventoryCounts.put(validatedCount);
      await db.inventoryCountLines.bulkPut(normalizedLines);

      for (const line of discrepancyLines) {
        const prod = await db.products.get(line.product_id);
        if (!prod) continue;
        const prevQty = prod.stock_qty;
        const newQty = line.counted_qty;
        const delta = newQty - prevQty;
        const updatedProd: Product = { ...prod, stock_qty: newQty, updated_at: now };
        const mov: StockMovement = {
          id: generateUuid(),
          tenant_id: params.tenantId,
          product_id: prod.id,
          product_name: prod.name,
          movement_type: 'inventory',
          quantity_delta: delta,
          previous_qty: prevQty,
          new_qty: newQty,
          reference_id: existing.id,
          reason: `Inventaire ${existing.count_number}${line.notes ? ` · ${line.notes}` : ''}`,
          user_id: params.userId,
          user_name: params.userName,
          created_at: now,
        };
        await db.products.put(updatedProd);
        await db.stockMovements.add(mov);
        updatedProducts.push(updatedProd);
        createdMovements.push(mov);
      }

      await db.auditLogs.add(auditEntry);
    }
  );

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'inventory_counts',
    operation: 'upsert',
    recordId: validatedCount.id,
    payload: validatedCount,
  });
  for (const l of normalizedLines) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'inventory_count_lines',
      operation: 'upsert',
      recordId: l.id,
      payload: l,
    });
  }
  for (const p of updatedProducts) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'products',
      operation: 'upsert',
      recordId: p.id,
      payload: p,
    });
  }
  for (const m of createdMovements) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'stock_movements',
      operation: 'upsert',
      recordId: m.id,
      payload: m,
    });
  }
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return validatedCount;
}

export async function cancelInventoryCount(params: {
  tenantId: string;
  countId: string;
}): Promise<void> {
  const existing = await db.inventoryCounts.get(params.countId);
  if (!existing || existing.tenant_id !== params.tenantId) return;
  if (existing.status !== 'draft') {
    throw new Error('Seul un brouillon d’inventaire peut être annulé.');
  }
  const updated: InventoryCount = {
    ...existing,
    status: 'cancelled',
    updated_at: new Date().toISOString(),
  };
  await db.inventoryCounts.put(updated);
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'inventory_counts',
    operation: 'upsert',
    recordId: updated.id,
    payload: updated,
  });
}

export async function exportInventoryCountPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  count: InventoryCount;
  lines: InventoryCountLine[];
}): Promise<void> {
  const { tenant, settings, count, lines } = params;
  const currency = settings.currency;
  const sec = buildReceiptSecurityBundle({
    docType: 'INVENTORY',
    ref: count.count_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: Math.abs(count.variance_cost_value),
    currency,
    createdAt: count.validated_at || count.created_at,
    actor: count.validated_by_name || count.counted_by_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(sec.verifyUrl);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 32, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(`${tenant.name.toUpperCase()} — PROCÈS-VERBAL D'INVENTAIRE`, 14, 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Session : ${count.count_number} · Périmètre : ${count.category_name}`, 14, 21);
  doc.text(`Statut : ${count.status === 'validated' ? 'VALIDÉ' : count.status.toUpperCase()}`, 196, 14, { align: 'right' });
  doc.text(`Sceau : ${sec.signatureCode}`, 196, 21, { align: 'right' });

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(9);
  doc.text(
    `Compté par : ${count.counted_by_name} · Validé par : ${count.validated_by_name || 'En attente'}${
      count.authorized_by ? ` · PIN Admin : ${count.authorized_by}` : ''
    }`,
    14,
    40
  );
  doc.setFont('helvetica', 'bold');
  doc.text(
    `Articles : ${count.total_items}   |   Lignes avec écart : ${count.discrepancy_items}   |   Écart net : ${
      count.variance_qty >= 0 ? '+' : ''
    }${count.variance_qty}   |   Impact valeur : ${formatCurrency(count.variance_cost_value, currency)}`,
    14,
    47
  );

  let y = 55;
  const drawInvHeader = (topY: number) => {
    doc.setFillColor(7, 31, 73);
    doc.rect(14, topY, 182, 7.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('Produit', 16, topY + 5);
    doc.text('SKU', 84, topY + 5);
    doc.text('Théorique', 124, topY + 5, { align: 'right' });
    doc.text('Compté', 144, topY + 5, { align: 'right' });
    doc.text('Écart', 164, topY + 5, { align: 'right' });
    doc.text('Valeur Écart', 194, topY + 5, { align: 'right' });
    return topY + 11.5;
  };

  y = drawInvHeader(y);
  doc.setFontSize(8);
  lines.forEach((l, idx) => {
    if (y > 266) {
      doc.addPage();
      y = drawInvHeader(18);
    }
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(14, y - 4, 182, 6.2, 'F');
    }
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(l.product_name.slice(0, 34), 16, y);
    doc.text(l.sku.slice(0, 14), 84, y);
    doc.text(String(l.expected_qty), 124, y, { align: 'right' });
    doc.text(String(l.counted_qty), 144, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(l.variance_qty === 0 ? 100 : l.variance_qty > 0 ? 16 : 220, l.variance_qty === 0 ? 116 : l.variance_qty > 0 ? 185 : 38, l.variance_qty === 0 ? 139 : l.variance_qty > 0 ? 129 : 38);
    doc.text(`${l.variance_qty >= 0 ? '+' : ''}${l.variance_qty}`, 164, y, { align: 'right' });
    doc.setTextColor(15, 23, 42);
    doc.text(formatCurrency(l.variance_value, currency), 194, y, { align: 'right' });
    y += 6.2;
  });

  if (y > 248) {
    doc.addPage();
    y = 20;
  }
  doc.addImage(qrDataUrl, 'PNG', 14, y + 6, 24, 24);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text('Authentification POS_TECH', 42, y + 13);
  doc.text(`Signature : ${sec.signatureCode} · ${formatDateTime(count.validated_at || count.created_at, settings.date_format)}`, 42, y + 19);

  doc.save(`inventaire_${count.count_number}.pdf`);
}

export async function printInventoryCountReport(params: {
  tenant: Tenant;
  settings: TenantSettings;
  count: InventoryCount;
  lines: InventoryCountLine[];
}): Promise<void> {
  const { tenant, settings, count, lines } = params;
  const currency = settings.currency;
  const sec = buildReceiptSecurityBundle({
    docType: 'INVENTORY',
    ref: count.count_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: Math.abs(count.variance_cost_value),
    currency,
    createdAt: count.validated_at || count.created_at,
    actor: count.validated_by_name || count.counted_by_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(sec.verifyUrl);

  const rowsHtml = lines
    .map(
      (l) => `<tr>
        <td><strong>${escapeHtmlForPrint(l.product_name)}</strong><div style="font-size:9px;color:#64748b;">${escapeHtmlForPrint(l.sku)}</div></td>
        <td style="text-align:right;">${l.expected_qty}</td>
        <td style="text-align:right;font-weight:700;">${l.counted_qty}</td>
        <td style="text-align:right;font-weight:800;color:${l.variance_qty === 0 ? '#64748b' : l.variance_qty > 0 ? '#047857' : '#dc2626'};">${l.variance_qty >= 0 ? '+' : ''}${l.variance_qty}</td>
        <td style="text-align:right;font-weight:700;">${escapeHtmlForPrint(formatCurrency(l.variance_value, currency))}</td>
      </tr>`
    )
    .join('');

  const html = `<!DOCTYPE html>
  <html lang="fr">
  <head>
    <meta charset="utf-8" />
    <title>Inventaire ${escapeHtmlForPrint(count.count_number)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <style>
      @page { size: A4; margin: 14mm; }
      body { font-family: 'Poppins', Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; font-size: 11px; }
      .hdr { background:#071F49; color:#fff; padding:14px 18px; border-radius:10px; display:flex; justify-content:space-between; align-items:center; }
      table { width:100%; border-collapse:collapse; margin-top:14px; }
      th { background:#071F49; color:#fff; padding:7px 8px; font-size:10px; text-align:left; }
      td { border-bottom:1px solid #e2e8f0; padding:7px 8px; }
      .ftr { margin-top:18px; padding-top:12px; border-top:1px solid #cbd5e1; display:flex; justify-content:space-between; align-items:center; }
    </style>
  </head>
  <body>
    <div class="hdr">
      <div>
        <div style="font-size:15px;font-weight:800;">${escapeHtmlForPrint(tenant.name)} — PV d'Inventaire</div>
        <div style="font-size:10px;opacity:0.85;">${escapeHtmlForPrint(count.count_number)} · ${escapeHtmlForPrint(count.category_name)}</div>
      </div>
      <div style="text-align:right;font-size:10px;">
        <div><strong>Écarts :</strong> ${count.discrepancy_items} / ${count.total_items}</div>
        <div>Sceau : <strong style="font-family:monospace;">${escapeHtmlForPrint(sec.signatureCode)}</strong></div>
      </div>
    </div>
    <table>
      <thead><tr><th>Article</th><th style="text-align:right;">Théorique</th><th style="text-align:right;">Compté</th><th style="text-align:right;">Écart</th><th style="text-align:right;">Impact coût</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="ftr">
      <div style="display:flex;align-items:center;gap:10px;">
        <img src="${qrDataUrl}" alt="QR" style="width:66px;height:66px;border:1px solid #cbd5e1;border-radius:6px;" />
        <div>
          <div style="font-weight:700;">Document certifié POS_TECH</div>
          <div style="font-size:9px;color:#64748b;">Impact financier net : ${escapeHtmlForPrint(formatCurrency(count.variance_cost_value, currency))}</div>
        </div>
      </div>
      <div style="font-size:9px;color:#64748b;">Validé par : ${escapeHtmlForPrint(count.validated_by_name || count.counted_by_name)}</div>
    </div>
  </body>
  </html>`;

  await printHtmlViaHiddenFrame(html);
}

export async function createPurchaseOrder(params: {
  tenantId: string;
  supplierId: string;
  supplierName: string;
  items: {
    productId: string;
    productName: string;
    quantity: number;
    unitCost: number;
    salePrice?: number;
    batchNumber?: string;
    expirationDate?: string;
  }[];
  paidAmount: number;
  receiveImmediately: boolean;
  notes?: string;
  userId: string;
  userName: string;
}): Promise<Purchase> {
  const now = new Date().toISOString();
  const purchaseId = generateUuid();
  const totalAmount =
    Math.round(params.items.reduce((acc, i) => acc + i.quantity * i.unitCost, 0) * 100) / 100;
  const purchaseNumber = generateSecureReceiptNumber('ACH');

  const purchase: Purchase = {
    id: purchaseId,
    tenant_id: params.tenantId,
    purchase_number: purchaseNumber,
    supplier_id: params.supplierId,
    supplier_name: params.supplierName,
    total_amount: totalAmount,
    paid_amount: params.paidAmount,
    status: params.receiveImmediately ? 'received' : 'ordered',
    received_at: params.receiveImmediately ? now : undefined,
    notes: params.notes,
    created_by: params.userId,
    created_at: now,
    updated_at: now,
  };

  const purchaseItems: PurchaseItem[] = params.items.map((item) => ({
    id: generateUuid(),
    tenant_id: params.tenantId,
    purchase_id: purchaseId,
    product_id: item.productId,
    product_name: item.productName,
    quantity: item.quantity,
    received_qty: params.receiveImmediately ? item.quantity : 0,
    unit_cost: item.unitCost,
    sale_price: item.salePrice,
    line_total: Math.round(item.quantity * item.unitCost * 100) / 100,
  }));

  let updatedSupplier: Supplier | null = null;
  const updatedProducts: Product[] = [];
  const createdMovements: StockMovement[] = [];
  const createdBatches: StockBatch[] = [];

  const purchaseAudit = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: params.receiveImmediately ? 'purchase_receive' : 'stock_adjust',
    action: `Commande fournisseur ${purchaseNumber}`,
    entityType: 'purchase',
    entityId: purchaseId,
    entityLabel: `${purchaseNumber} · ${params.supplierName}`,
    newValue: `${totalAmount.toFixed(2)} (${params.receiveImmediately ? 'Réceptionnée' : 'Commandée'})`,
    details: `${params.items.length} article(s)`,
    severity: 'info',
    createdAt: now,
  });

  await db.transaction(
    'rw',
    [db.purchases, db.purchaseItems, db.products, db.stockMovements, db.stockBatches, db.suppliers, db.auditLogs],
    async () => {
      await db.purchases.add(purchase);
      await db.purchaseItems.bulkAdd(purchaseItems);

      const unpaid = Math.max(0, Math.round((totalAmount - params.paidAmount) * 100) / 100);
      if (unpaid > 0) {
        const sup = await db.suppliers.get(params.supplierId);
        if (sup) {
          updatedSupplier = {
            ...sup,
            balance_owed: Math.round((sup.balance_owed + unpaid) * 100) / 100,
            updated_at: now,
          };
          await db.suppliers.put(updatedSupplier);
        }
      }

      if (params.receiveImmediately) {
        for (let idx = 0; idx < purchaseItems.length; idx++) {
          const item = purchaseItems[idx];
          const src = params.items[idx];
          const prod = await db.products.get(item.product_id);
          if (prod) {
            const prevQty = prod.stock_qty;
            const newQty = prevQty + item.quantity;
            const nextExp =
              src?.expirationDate && (!prod.expiration_date || src.expirationDate < prod.expiration_date)
                ? src.expirationDate
                : prod.expiration_date;
            const updatedProd: Product = {
              ...prod,
              stock_qty: newQty,
              purchase_price: item.unit_cost,
              sale_price: item.sale_price && item.sale_price > 0 ? item.sale_price : prod.sale_price,
              expiration_date: nextExp,
              updated_at: now,
            };
            const mov: StockMovement = {
              id: generateUuid(),
              tenant_id: params.tenantId,
              product_id: prod.id,
              product_name: prod.name,
              movement_type: 'purchase',
              quantity_delta: item.quantity,
              previous_qty: prevQty,
              new_qty: newQty,
              reference_id: purchaseId,
              reason: `Réception achat ${purchaseNumber}`,
              user_id: params.userId,
              user_name: params.userName,
              created_at: now,
            };
            await db.products.put(updatedProd);
            await db.stockMovements.add(mov);
            updatedProducts.push(updatedProd);
            createdMovements.push(mov);

            if (src?.batchNumber?.trim() || src?.expirationDate?.trim()) {
              const batch: StockBatch = {
                id: generateUuid(),
                tenant_id: params.tenantId,
                product_id: prod.id,
                product_name: prod.name,
                batch_number:
                  src.batchNumber?.trim().toUpperCase() ||
                  `LOT-${purchaseNumber.slice(-6)}-${idx + 1}`,
                expiration_date: src.expirationDate?.trim() || undefined,
                initial_qty: item.quantity,
                remaining_qty: item.quantity,
                unit_cost: item.unit_cost,
                purchase_id: purchaseId,
                supplier_id: params.supplierId,
                supplier_name: params.supplierName,
                received_at: now,
                created_at: now,
                updated_at: now,
              };
              await db.stockBatches.add(batch);
              createdBatches.push(batch);
            }
          }
        }
      }

      await db.auditLogs.add(purchaseAudit);
    }
  );

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'purchases',
    operation: 'upsert',
    recordId: purchaseId,
    payload: purchase,
  });
  for (const pi of purchaseItems) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'purchase_items',
      operation: 'upsert',
      recordId: pi.id,
      payload: pi,
    });
  }
  if (updatedSupplier) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'suppliers',
      operation: 'upsert',
      recordId: (updatedSupplier as Supplier).id,
      payload: updatedSupplier,
    });
  }
  for (const prod of updatedProducts) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'products',
      operation: 'upsert',
      recordId: prod.id,
      payload: prod,
    });
  }
  for (const b of createdBatches) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'stock_batches',
      operation: 'upsert',
      recordId: b.id,
      payload: b,
    });
  }
  for (const mov of createdMovements) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'stock_movements',
      operation: 'upsert',
      recordId: mov.id,
      payload: mov,
    });
  }
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: purchaseAudit.id,
    payload: purchaseAudit,
  });

  return purchase;
}

export interface PurchaseReceiptLineInput {
  purchaseItemId: string;
  receiveQty: number;
  batchNumber?: string;
  expirationDate?: string;
}

export async function receivePurchaseItems(params: {
  tenantId: string;
  purchaseId: string;
  lines: PurchaseReceiptLineInput[];
  userId: string;
  userName: string;
}): Promise<Purchase> {
  const now = new Date().toISOString();
  const purchase = await db.purchases.get(params.purchaseId);
  if (!purchase || purchase.tenant_id !== params.tenantId) {
    throw new Error('Commande introuvable.');
  }
  if (purchase.status === 'received' || purchase.status === 'cancelled') {
    throw new Error('Cette commande est déjà soldée ou annulée.');
  }

  const allItems = await db.purchaseItems.where('purchase_id').equals(purchase.id).toArray();
  const inputById = new Map(params.lines.map((l) => [l.purchaseItemId, l]));

  let totalNewlyReceived = 0;
  for (const item of allItems) {
    const req = inputById.get(item.id);
    if (!req || req.receiveQty <= 0) continue;
    const already = item.received_qty || 0;
    const remaining = Math.max(0, item.quantity - already);
    if (req.receiveQty > remaining) {
      throw new Error(
        `Quantité reçue (${req.receiveQty}) supérieure au reliquat (${remaining}) pour ${item.product_name}.`
      );
    }
    totalNewlyReceived += req.receiveQty;
  }

  if (totalNewlyReceived <= 0) {
    throw new Error('Saisissez au moins une quantité positive à réceptionner.');
  }

  const updatedPurchaseItems: PurchaseItem[] = [];
  const updatedProducts: Product[] = [];
  const createdMovements: StockMovement[] = [];
  const createdBatches: StockBatch[] = [];

  let allDone = true;
  for (const item of allItems) {
    const req = inputById.get(item.id);
    const addQty = req && req.receiveQty > 0 ? Math.floor(req.receiveQty) : 0;
    const nextReceived = (item.received_qty || 0) + addQty;
    if (nextReceived < item.quantity) {
      allDone = false;
    }
    if (addQty > 0) {
      updatedPurchaseItems.push({ ...item, received_qty: nextReceived });
    }
  }

  const nextStatus: Purchase['status'] = allDone ? 'received' : 'partial';
  const updatedPurchase: Purchase = {
    ...purchase,
    status: nextStatus,
    received_at: allDone ? now : purchase.received_at || now,
    updated_at: now,
  };

  const receiveAudit = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: 'purchase_receive',
    action: `${allDone ? 'Réception complète' : 'Réception partielle'} ${purchase.purchase_number}`,
    entityType: 'purchase',
    entityId: purchase.id,
    entityLabel: `${purchase.purchase_number} · ${purchase.supplier_name}`,
    oldValue: purchase.status,
    newValue: nextStatus,
    details: `${totalNewlyReceived} unité(s) réceptionnée(s) en stock`,
    severity: 'info',
    createdAt: now,
  });

  await db.transaction(
    'rw',
    [db.purchases, db.purchaseItems, db.products, db.stockMovements, db.stockBatches, db.auditLogs],
    async () => {
      await db.purchases.put(updatedPurchase);
      if (updatedPurchaseItems.length > 0) {
        await db.purchaseItems.bulkPut(updatedPurchaseItems);
      }

      for (const item of updatedPurchaseItems) {
        const req = inputById.get(item.id);
        const addQty = req ? Math.floor(req.receiveQty) : 0;
        if (addQty <= 0) continue;

        const prod = await db.products.get(item.product_id);
        if (!prod) continue;

        const prevQty = prod.stock_qty;
        const newQty = prevQty + addQty;
        const expDate = req?.expirationDate?.trim() || undefined;
        const nextExp =
          expDate && (!prod.expiration_date || expDate < prod.expiration_date)
            ? expDate
            : prod.expiration_date;

        const updatedProd: Product = {
          ...prod,
          stock_qty: newQty,
          purchase_price: item.unit_cost,
          sale_price: item.sale_price && item.sale_price > 0 ? item.sale_price : prod.sale_price,
          expiration_date: nextExp,
          updated_at: now,
        };
        const mov: StockMovement = {
          id: generateUuid(),
          tenant_id: params.tenantId,
          product_id: prod.id,
          product_name: prod.name,
          movement_type: 'purchase',
          quantity_delta: addQty,
          previous_qty: prevQty,
          new_qty: newQty,
          reference_id: purchase.id,
          reason: `Réception ${allDone ? 'complète' : 'partielle'} ${purchase.purchase_number}`,
          user_id: params.userId,
          user_name: params.userName,
          created_at: now,
        };
        await db.products.put(updatedProd);
        await db.stockMovements.add(mov);
        updatedProducts.push(updatedProd);
        createdMovements.push(mov);

        if (req?.batchNumber?.trim() || expDate) {
          const lotCode =
            req?.batchNumber?.trim().toUpperCase() ||
            `LOT-${purchase.purchase_number.slice(-5)}-${Math.floor(10 + Math.random() * 89)}`;
          const batch: StockBatch = {
            id: generateUuid(),
            tenant_id: params.tenantId,
            product_id: prod.id,
            product_name: prod.name,
            batch_number: lotCode,
            expiration_date: expDate,
            initial_qty: addQty,
            remaining_qty: addQty,
            unit_cost: item.unit_cost,
            purchase_id: purchase.id,
            supplier_id: purchase.supplier_id,
            supplier_name: purchase.supplier_name,
            received_at: now,
            created_at: now,
            updated_at: now,
          };
          await db.stockBatches.add(batch);
          createdBatches.push(batch);
        }
      }

      await db.auditLogs.add(receiveAudit);
    }
  );

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'purchases',
    operation: 'upsert',
    recordId: updatedPurchase.id,
    payload: updatedPurchase,
  });
  for (const pi of updatedPurchaseItems) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'purchase_items',
      operation: 'upsert',
      recordId: pi.id,
      payload: pi,
    });
  }
  for (const prod of updatedProducts) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'products',
      operation: 'upsert',
      recordId: prod.id,
      payload: prod,
    });
  }
  for (const b of createdBatches) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'stock_batches',
      operation: 'upsert',
      recordId: b.id,
      payload: b,
    });
  }
  for (const mov of createdMovements) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'stock_movements',
      operation: 'upsert',
      recordId: mov.id,
      payload: mov,
    });
  }
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: receiveAudit.id,
    payload: receiveAudit,
  });

  return updatedPurchase;
}

export async function receivePurchaseOrder(params: {
  tenantId: string;
  purchaseId: string;
  userId: string;
  userName: string;
}): Promise<void> {
  const items = await db.purchaseItems.where('purchase_id').equals(params.purchaseId).toArray();
  const lines: PurchaseReceiptLineInput[] = items.map((i) => ({
    purchaseItemId: i.id,
    receiveQty: Math.max(0, i.quantity - (i.received_qty || 0)),
  }));
  await receivePurchaseItems({
    tenantId: params.tenantId,
    purchaseId: params.purchaseId,
    lines,
    userId: params.userId,
    userName: params.userName,
  });
}

export async function cancelPurchaseOrder(params: {
  tenantId: string;
  purchaseId: string;
  userId: string;
  userName: string;
}): Promise<void> {
  const purchase = await db.purchases.get(params.purchaseId);
  if (!purchase || purchase.tenant_id !== params.tenantId) {
    throw new Error('Commande introuvable.');
  }
  if (purchase.status !== 'ordered') {
    throw new Error('Seule une commande en attente (non réceptionnée) peut être annulée.');
  }
  const now = new Date().toISOString();
  const unpaid = Math.max(0, Math.round((purchase.total_amount - purchase.paid_amount) * 100) / 100);
  const updatedPurchase: Purchase = {
    ...purchase,
    status: 'cancelled',
    updated_at: now,
  };
  let updatedSupplier: Supplier | null = null;

  const auditEntry = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: 'stock_adjust',
    action: `Annulation commande ${purchase.purchase_number}`,
    entityType: 'purchase',
    entityId: purchase.id,
    entityLabel: `${purchase.purchase_number} · ${purchase.supplier_name}`,
    oldValue: 'ordered',
    newValue: 'cancelled',
    severity: 'warning',
    createdAt: now,
  });

  await db.transaction('rw', [db.purchases, db.suppliers, db.auditLogs], async () => {
    await db.purchases.put(updatedPurchase);
    if (unpaid > 0) {
      const sup = await db.suppliers.get(purchase.supplier_id);
      if (sup) {
        updatedSupplier = {
          ...sup,
          balance_owed: Math.max(0, Math.round((sup.balance_owed - unpaid) * 100) / 100),
          updated_at: now,
        };
        await db.suppliers.put(updatedSupplier);
      }
    }
    await db.auditLogs.add(auditEntry);
  });

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'purchases',
    operation: 'upsert',
    recordId: updatedPurchase.id,
    payload: updatedPurchase,
  });
  if (updatedSupplier) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'suppliers',
      operation: 'upsert',
      recordId: (updatedSupplier as Supplier).id,
      payload: updatedSupplier,
    });
  }
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });
}

export async function exportPurchaseOrderPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  purchase: Purchase;
  items: PurchaseItem[];
}): Promise<void> {
  const { tenant, settings, purchase, items } = params;
  const currency = settings.currency;
  const sec = buildReceiptSecurityBundle({
    docType: 'PURCHASE',
    ref: purchase.purchase_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: purchase.total_amount,
    currency,
    createdAt: purchase.created_at,
    actor: purchase.supplier_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(sec.verifyUrl);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 32, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(`${tenant.name.toUpperCase()} — BON DE COMMANDE / RÉCEPTION`, 14, 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`N° ${purchase.purchase_number} · Fournisseur : ${purchase.supplier_name}`, 14, 21);
  doc.text(`Date : ${formatDateTime(purchase.created_at, settings.date_format)}`, 196, 14, { align: 'right' });
  doc.text(`Sceau : ${sec.signatureCode}`, 196, 21, { align: 'right' });

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(9);
  const statusLabel =
    purchase.status === 'received'
      ? 'Réceptionnée'
      : purchase.status === 'partial'
        ? 'Réception partielle'
        : purchase.status === 'cancelled'
          ? 'Annulée'
          : 'En attente';
  doc.text(`Statut : ${statusLabel}   |   Total : ${formatCurrency(purchase.total_amount, currency)}   |   Réglé : ${formatCurrency(purchase.paid_amount, currency)}`, 14, 42);

  let y = 48;
  const drawPurHeader = (topY: number) => {
    doc.setFillColor(7, 31, 73);
    doc.rect(14, topY, 182, 7.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('Produit', 16, topY + 5);
    doc.text('Commandé', 118, topY + 5, { align: 'right' });
    doc.text('Reçu', 138, topY + 5, { align: 'right' });
    doc.text('Coût Unit.', 166, topY + 5, { align: 'right' });
    doc.text('Total Ligne', 194, topY + 5, { align: 'right' });
    return topY + 11.5;
  };

  y = drawPurHeader(y);
  doc.setFontSize(8.5);
  items.forEach((i, idx) => {
    if (y > 266) {
      doc.addPage();
      y = drawPurHeader(18);
    }
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(14, y - 4, 182, 6.5, 'F');
    }
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(i.product_name.slice(0, 40), 16, y);
    doc.text(String(i.quantity), 118, y, { align: 'right' });
    doc.text(String(i.received_qty ?? (purchase.status === 'received' ? i.quantity : 0)), 138, y, { align: 'right' });
    doc.text(formatCurrency(i.unit_cost, currency), 166, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.text(formatCurrency(i.line_total, currency), 194, y, { align: 'right' });
    y += 6.5;
  });

  if (y > 248) {
    doc.addPage();
    y = 20;
  }
  doc.addImage(qrDataUrl, 'PNG', 14, y + 6, 24, 24);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text('Authentification POS_TECH', 42, y + 13);
  doc.text(`Signature : ${sec.signatureCode} · Édité le ${formatDate(purchase.created_at)}`, 42, y + 19);

  doc.save(`bon_achat_${purchase.purchase_number}.pdf`);
}

export async function printPurchaseOrder(params: {
  tenant: Tenant;
  settings: TenantSettings;
  purchase: Purchase;
  items: PurchaseItem[];
}): Promise<void> {
  const { tenant, settings, purchase, items } = params;
  const currency = settings.currency;
  const sec = buildReceiptSecurityBundle({
    docType: 'PURCHASE',
    ref: purchase.purchase_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: purchase.total_amount,
    currency,
    createdAt: purchase.created_at,
    actor: purchase.supplier_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(sec.verifyUrl);

  const rowsHtml = items
    .map(
      (i) => `<tr>
        <td><strong>${escapeHtmlForPrint(i.product_name)}</strong></td>
        <td style="text-align:right;">${i.quantity}</td>
        <td style="text-align:right;">${i.received_qty ?? (purchase.status === 'received' ? i.quantity : 0)}</td>
        <td style="text-align:right;">${escapeHtmlForPrint(formatCurrency(i.unit_cost, currency))}</td>
        <td style="text-align:right;font-weight:700;">${escapeHtmlForPrint(formatCurrency(i.line_total, currency))}</td>
      </tr>`
    )
    .join('');

  const html = `<!DOCTYPE html>
  <html lang="fr">
  <head>
    <meta charset="utf-8" />
    <title>Bon ${escapeHtmlForPrint(purchase.purchase_number)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <style>
      @page { size: A4; margin: 14mm; }
      body { font-family: 'Poppins', Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; font-size: 11px; }
      .hdr { background:#071F49; color:#fff; padding:14px 18px; border-radius:10px; display:flex; justify-content:space-between; align-items:center; }
      table { width:100%; border-collapse:collapse; margin-top:14px; }
      th { background:#071F49; color:#fff; padding:7px 8px; font-size:10px; text-align:left; }
      td { border-bottom:1px solid #e2e8f0; padding:7px 8px; }
      .ftr { margin-top:18px; padding-top:12px; border-top:1px solid #cbd5e1; display:flex; justify-content:space-between; align-items:center; }
    </style>
  </head>
  <body>
    <div class="hdr">
      <div>
        <div style="font-size:15px;font-weight:800;">${escapeHtmlForPrint(tenant.name)} — Bon d'Achat</div>
        <div style="font-size:10px;opacity:0.85;">${escapeHtmlForPrint(purchase.purchase_number)} · ${escapeHtmlForPrint(purchase.supplier_name)}</div>
      </div>
      <div style="text-align:right;font-size:10px;">
        <div><strong>Total :</strong> ${escapeHtmlForPrint(formatCurrency(purchase.total_amount, currency))}</div>
        <div>Sceau : <strong style="font-family:monospace;">${escapeHtmlForPrint(sec.signatureCode)}</strong></div>
      </div>
    </div>
    <table>
      <thead><tr><th>Article</th><th style="text-align:right;">Commandé</th><th style="text-align:right;">Reçu</th><th style="text-align:right;">Coût Unit.</th><th style="text-align:right;">Total</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="ftr">
      <div style="display:flex;align-items:center;gap:10px;">
        <img src="${qrDataUrl}" alt="QR" style="width:66px;height:66px;border:1px solid #cbd5e1;border-radius:6px;" />
        <div>
          <div style="font-weight:700;">Document certifié POS_TECH</div>
          <div style="font-size:9px;color:#64748b;">Réglé : ${escapeHtmlForPrint(formatCurrency(purchase.paid_amount, currency))} · Reste dû : ${escapeHtmlForPrint(formatCurrency(Math.max(0, purchase.total_amount - purchase.paid_amount), currency))}</div>
        </div>
      </div>
      <div style="font-size:9px;color:#64748b;">Signature : <strong>${escapeHtmlForPrint(sec.signatureCode)}</strong></div>
    </div>
  </body>
  </html>`;

  await printHtmlViaHiddenFrame(html);
}
