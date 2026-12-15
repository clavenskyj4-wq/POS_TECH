import { jsPDF } from 'jspdf';
import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { formatDateTime, generateUuid } from '../utils/formatters';
import { loadImageForPdf } from '../utils/imageHelper';
import {
  buildReceiptSecurityBundle,
  generateReceiptQrDataUrl,
  generateSecureReceiptNumber,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';
import { buildAuditEntry } from './auditService';
import type {
  StockMovement,
  StockTransfer,
  StockTransferItem,
  Store,
  StoreStock,
  StoreType,
  Tenant,
  TenantSettings,
} from '../types/database';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function ensureStoreStocksForStore(
  tenantId: string,
  storeId: string,
  syncFromCatalog: boolean
): Promise<void> {
  const now = new Date().toISOString();
  const [products, existingStocks] = await Promise.all([
    db.products.where('tenant_id').equals(tenantId).toArray(),
    db.storeStocks.where('store_id').equals(storeId).toArray(),
  ]);
  const existingProdIds = new Set(existingStocks.map((ss) => ss.product_id));
  const toAdd: StoreStock[] = [];

  for (const p of products) {
    if (!existingProdIds.has(p.id)) {
      toAdd.push({
        id: generateUuid(),
        tenant_id: tenantId,
        store_id: storeId,
        product_id: p.id,
        quantity: syncFromCatalog ? p.stock_qty : 0,
        min_stock_threshold: p.min_stock_threshold ?? 5,
        updated_at: now,
      });
    }
  }

  if (toAdd.length > 0) {
    await db.storeStocks.bulkPut(toAdd);
    for (const ss of toAdd) {
      await enqueueSyncOperation({
        tenantId,
        tableName: 'store_stocks',
        operation: 'upsert',
        recordId: ss.id,
        payload: ss,
      });
    }
  }
}

export async function createStoreLocation(input: {
  tenantId: string;
  name: string;
  code?: string;
  storeType: StoreType;
  address?: string;
  city?: string;
  phone?: string;
  userId: string;
  userName: string;
}): Promise<Store> {
  const cleanName = input.name.trim();
  if (!cleanName) {
    throw new Error('Le nom du magasin ou entrepôt est obligatoire.');
  }

  const [existingStores, subscription, plans] = await Promise.all([
    db.stores.where('tenant_id').equals(input.tenantId).toArray(),
    db.subscriptions.where('tenant_id').equals(input.tenantId).first(),
    db.saasPlans.toArray(),
  ]);

  const planDef = subscription ? plans.find((p) => p.code === subscription.plan) : undefined;
  const maxStores = subscription?.max_stores ?? planDef?.max_stores ?? 9999;

  if (maxStores !== null && maxStores !== undefined && existingStores.length >= maxStores) {
    throw new Error(
      `Quota atteint : votre formule actuelle autorise au maximum ${maxStores} magasin(s) / point(s) de vente.`
    );
  }

  const normalizedCode = (
    input.code?.trim() ||
    cleanName
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 8) ||
    `MAG-${existingStores.length + 1}`
  ).toUpperCase();

  const duplicateCode = existingStores.some((s) => s.code.toUpperCase() === normalizedCode);
  const finalCode = duplicateCode ? `${normalizedCode}-${existingStores.length + 1}` : normalizedCode;
  const isDefault = existingStores.length === 0;
  const now = new Date().toISOString();

  const newStore: Store = {
    id: generateUuid(),
    tenant_id: input.tenantId,
    name: cleanName,
    code: finalCode,
    store_type: input.storeType,
    address: input.address?.trim() || undefined,
    city: input.city?.trim() || undefined,
    phone: input.phone?.trim() || undefined,
    is_default: isDefault,
    is_active: true,
    created_at: now,
    updated_at: now,
  };

  const products = await db.products.where('tenant_id').equals(input.tenantId).toArray();
  const stockRows: StoreStock[] = products.map((p) => ({
    id: generateUuid(),
    tenant_id: input.tenantId,
    store_id: newStore.id,
    product_id: p.id,
    quantity: isDefault ? p.stock_qty : 0,
    min_stock_threshold: p.min_stock_threshold ?? 5,
    updated_at: now,
  }));

  const auditEntry = buildAuditEntry({
    tenantId: input.tenantId,
    userId: input.userId,
    userName: input.userName,
    operationType: 'store_create',
    action: `Création du magasin ${newStore.name} (${newStore.code})`,
    entityType: 'store',
    entityId: newStore.id,
    entityLabel: newStore.code,
    details: JSON.stringify({
      name: newStore.name,
      store_type: newStore.store_type,
      city: newStore.city,
    }),
  });

  await db.transaction('rw', [db.stores, db.storeStocks, db.auditLogs], async () => {
    await db.stores.add(newStore);
    if (stockRows.length > 0) {
      await db.storeStocks.bulkPut(stockRows);
    }
    await db.auditLogs.add(auditEntry);
  });

  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'stores',
    operation: 'upsert',
    recordId: newStore.id,
    payload: newStore,
  });
  for (const ss of stockRows) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'store_stocks',
      operation: 'upsert',
      recordId: ss.id,
      payload: ss,
    });
  }
  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return newStore;
}

export async function createStockTransfer(input: {
  tenantId: string;
  fromStoreId: string;
  toStoreId: string;
  items: Array<{ productId: string; quantity: number }>;
  notes?: string;
  userId: string;
  userName: string;
}): Promise<{ transfer: StockTransfer; items: StockTransferItem[] }> {
  if (!input.fromStoreId || !input.toStoreId) {
    throw new Error('Sélectionnez le magasin source et le magasin destinataire.');
  }
  if (input.fromStoreId === input.toStoreId) {
    throw new Error('Le magasin source et le magasin destinataire doivent être différents.');
  }
  const cleanLines = input.items.filter((i) => i.productId && i.quantity > 0);
  if (cleanLines.length === 0) {
    throw new Error('Ajoutez au moins un produit avec une quantité valide.');
  }

  const [fromStore, toStore] = await Promise.all([
    db.stores.get(input.fromStoreId),
    db.stores.get(input.toStoreId),
  ]);
  if (!fromStore || !toStore || fromStore.tenant_id !== input.tenantId || toStore.tenant_id !== input.tenantId) {
    throw new Error('Magasin source ou destinataire introuvable.');
  }

  // Ensure store stock rows exist before transferring
  await Promise.all([
    ensureStoreStocksForStore(input.tenantId, fromStore.id, fromStore.is_default),
    ensureStoreStocksForStore(input.tenantId, toStore.id, toStore.is_default),
  ]);

  const now = new Date().toISOString();
  const transferId = generateUuid();
  const transferNumber = generateSecureReceiptNumber('TRF');

  const transferItems: StockTransferItem[] = [];
  const updatedSourceStocks: StoreStock[] = [];
  const createdMovements: StockMovement[] = [];
  let totalItemsQty = 0;
  let totalCostValue = 0;

  for (const line of cleanLines) {
    const qty = Math.floor(line.quantity);
    const prod = await db.products.get(line.productId);
    if (!prod || prod.tenant_id !== input.tenantId) {
      throw new Error('Produit introuvable dans le catalogue.');
    }

    const srcStock = await db.storeStocks
      .where('[store_id+product_id]')
      .equals([fromStore.id, prod.id])
      .first();
    const available = srcStock?.quantity ?? 0;

    if (available < qty) {
      throw new Error(
        `Stock insuffisant dans ${fromStore.name} pour « ${prod.name} » (disponible : ${available}, demandé : ${qty}).`
      );
    }

    const unitCost = prod.purchase_price ?? 0;
    const lineCost = Math.round(unitCost * qty * 100) / 100;
    totalItemsQty += qty;
    totalCostValue += lineCost;

    transferItems.push({
      id: generateUuid(),
      tenant_id: input.tenantId,
      transfer_id: transferId,
      product_id: prod.id,
      product_name: prod.name,
      sku: prod.sku,
      quantity: qty,
      unit_cost: unitCost,
      line_cost: lineCost,
    });

    if (srcStock) {
      updatedSourceStocks.push({
        ...srcStock,
        quantity: available - qty,
        updated_at: now,
      });
    }

    createdMovements.push({
      id: generateUuid(),
      tenant_id: input.tenantId,
      product_id: prod.id,
      product_name: prod.name,
      movement_type: 'transfer_out',
      quantity_delta: -qty,
      previous_qty: available,
      new_qty: available - qty,
      reason: `Transfert ${transferNumber} : ${fromStore.name} → ${toStore.name}`,
      reference_id: transferId,
      user_id: input.userId,
      user_name: input.userName,
      created_at: now,
    });
  }

  const transfer: StockTransfer = {
    id: transferId,
    tenant_id: input.tenantId,
    transfer_number: transferNumber,
    from_store_id: fromStore.id,
    from_store_name: fromStore.name,
    to_store_id: toStore.id,
    to_store_name: toStore.name,
    status: 'in_transit',
    total_items: transferItems.length,
    total_qty: totalItemsQty,
    total_cost_value: Math.round(totalCostValue * 100) / 100,
    notes: input.notes?.trim() || undefined,
    created_by: input.userId,
    created_by_name: input.userName,
    created_at: now,
    updated_at: now,
  };

  const auditEntry = buildAuditEntry({
    tenantId: input.tenantId,
    userId: input.userId,
    userName: input.userName,
    operationType: 'transfer_create',
    action: `Expédition transfert ${transfer.transfer_number} (${fromStore.name} → ${toStore.name})`,
    entityType: 'stock_transfer',
    entityId: transfer.id,
    entityLabel: transfer.transfer_number,
    details: JSON.stringify({
      from: fromStore.name,
      to: toStore.name,
      lines: transferItems.length,
      total_units: totalItemsQty,
    }),
  });

  await db.transaction(
    'rw',
    [db.stockTransfers, db.stockTransferItems, db.storeStocks, db.stockMovements, db.auditLogs],
    async () => {
      await db.stockTransfers.add(transfer);
      await db.stockTransferItems.bulkAdd(transferItems);
      await db.storeStocks.bulkPut(updatedSourceStocks);
      await db.stockMovements.bulkAdd(createdMovements);
      await db.auditLogs.add(auditEntry);
    }
  );

  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'stock_transfers',
    operation: 'upsert',
    recordId: transfer.id,
    payload: transfer,
  });
  for (const ti of transferItems) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'stock_transfer_items',
      operation: 'upsert',
      recordId: ti.id,
      payload: ti,
    });
  }
  for (const ss of updatedSourceStocks) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'store_stocks',
      operation: 'upsert',
      recordId: ss.id,
      payload: ss,
    });
  }
  for (const mov of createdMovements) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'stock_movements',
      operation: 'upsert',
      recordId: mov.id,
      payload: mov,
    });
  }
  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return { transfer, items: transferItems };
}

export async function receiveStockTransfer(input: {
  tenantId: string;
  transferId: string;
  userId: string;
  userName: string;
}): Promise<StockTransfer> {
  const transfer = await db.stockTransfers.get(input.transferId);
  if (!transfer || transfer.tenant_id !== input.tenantId) {
    throw new Error('Bon de transfert introuvable.');
  }
  if (transfer.status !== 'in_transit') {
    throw new Error('Seul un transfert en transit peut être réceptionné.');
  }

  const items = await db.stockTransferItems.where('transfer_id').equals(transfer.id).toArray();
  const now = new Date().toISOString();
  const updatedDestStocks: StoreStock[] = [];
  const createdMovements: StockMovement[] = [];

  for (const item of items) {
    const existing = await db.storeStocks
      .where('[store_id+product_id]')
      .equals([transfer.to_store_id, item.product_id])
      .first();
    const prevQty = existing?.quantity ?? 0;
    const newQty = prevQty + item.quantity;

    const prod = existing ? undefined : await db.products.get(item.product_id);
    const nextStock: StoreStock = existing
      ? { ...existing, quantity: newQty, updated_at: now }
      : {
          id: generateUuid(),
          tenant_id: input.tenantId,
          store_id: transfer.to_store_id,
          product_id: item.product_id,
          quantity: newQty,
          min_stock_threshold: prod?.min_stock_threshold ?? 5,
          updated_at: now,
        };
    updatedDestStocks.push(nextStock);

    createdMovements.push({
      id: generateUuid(),
      tenant_id: input.tenantId,
      product_id: item.product_id,
      product_name: item.product_name,
      movement_type: 'transfer_in',
      quantity_delta: item.quantity,
      previous_qty: prevQty,
      new_qty: newQty,
      reason: `Réception transfert ${transfer.transfer_number} depuis ${transfer.from_store_name}`,
      reference_id: transfer.id,
      user_id: input.userId,
      user_name: input.userName,
      created_at: now,
    });
  }

  const updatedTransfer: StockTransfer = {
    ...transfer,
    status: 'received',
    received_by: input.userId,
    received_by_name: input.userName,
    received_at: now,
    updated_at: now,
  };

  const auditEntry = buildAuditEntry({
    tenantId: input.tenantId,
    userId: input.userId,
    userName: input.userName,
    operationType: 'transfer_receive',
    action: `Réception transfert ${transfer.transfer_number} dans ${transfer.to_store_name}`,
    entityType: 'stock_transfer',
    entityId: transfer.id,
    entityLabel: transfer.transfer_number,
    details: JSON.stringify({
      from: transfer.from_store_name,
      to: transfer.to_store_name,
      total_units: transfer.total_qty ?? transfer.total_items,
    }),
  });

  await db.transaction(
    'rw',
    [db.stockTransfers, db.storeStocks, db.stockMovements, db.auditLogs],
    async () => {
      await db.stockTransfers.put(updatedTransfer);
      if (updatedDestStocks.length > 0) {
        await db.storeStocks.bulkPut(updatedDestStocks);
      }
      if (createdMovements.length > 0) {
        await db.stockMovements.bulkAdd(createdMovements);
      }
      await db.auditLogs.add(auditEntry);
    }
  );

  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'stock_transfers',
    operation: 'upsert',
    recordId: updatedTransfer.id,
    payload: updatedTransfer,
  });
  for (const ss of updatedDestStocks) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'store_stocks',
      operation: 'upsert',
      recordId: ss.id,
      payload: ss,
    });
  }
  for (const mov of createdMovements) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'stock_movements',
      operation: 'upsert',
      recordId: mov.id,
      payload: mov,
    });
  }
  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return updatedTransfer;
}

export async function cancelStockTransfer(input: {
  tenantId: string;
  transferId: string;
  reason?: string;
  userId: string;
  userName: string;
}): Promise<StockTransfer> {
  const transfer = await db.stockTransfers.get(input.transferId);
  if (!transfer || transfer.tenant_id !== input.tenantId) {
    throw new Error('Bon de transfert introuvable.');
  }
  if (transfer.status !== 'in_transit') {
    throw new Error('Seul un transfert en transit peut être annulé.');
  }

  const items = await db.stockTransferItems.where('transfer_id').equals(transfer.id).toArray();
  const now = new Date().toISOString();
  const restoredStocks: StoreStock[] = [];
  const createdMovements: StockMovement[] = [];

  for (const item of items) {
    const existing = await db.storeStocks
      .where('[store_id+product_id]')
      .equals([transfer.from_store_id, item.product_id])
      .first();
    const prevQty = existing?.quantity ?? 0;
    const newQty = prevQty + item.quantity;

    const prod = existing ? undefined : await db.products.get(item.product_id);
    restoredStocks.push(
      existing
        ? { ...existing, quantity: newQty, updated_at: now }
        : {
            id: generateUuid(),
            tenant_id: input.tenantId,
            store_id: transfer.from_store_id,
            product_id: item.product_id,
            quantity: newQty,
            min_stock_threshold: prod?.min_stock_threshold ?? 5,
            updated_at: now,
          }
    );

    createdMovements.push({
      id: generateUuid(),
      tenant_id: input.tenantId,
      product_id: item.product_id,
      product_name: item.product_name,
      movement_type: 'in',
      quantity_delta: item.quantity,
      previous_qty: prevQty,
      new_qty: newQty,
      reason: `Annulation transfert ${transfer.transfer_number}${input.reason ? ` (${input.reason})` : ''}`,
      reference_id: transfer.id,
      user_id: input.userId,
      user_name: input.userName,
      created_at: now,
    });
  }

  const updatedTransfer: StockTransfer = {
    ...transfer,
    status: 'cancelled',
    updated_at: now,
  };

  const auditEntry = buildAuditEntry({
    tenantId: input.tenantId,
    userId: input.userId,
    userName: input.userName,
    operationType: 'transfer_cancel',
    action: `Annulation transfert ${transfer.transfer_number}`,
    entityType: 'stock_transfer',
    entityId: transfer.id,
    entityLabel: transfer.transfer_number,
    details: JSON.stringify({
      reason: input.reason || 'Annulation manuelle',
      from: transfer.from_store_name,
      to: transfer.to_store_name,
    }),
  });

  await db.transaction(
    'rw',
    [db.stockTransfers, db.storeStocks, db.stockMovements, db.auditLogs],
    async () => {
      await db.stockTransfers.put(updatedTransfer);
      if (restoredStocks.length > 0) {
        await db.storeStocks.bulkPut(restoredStocks);
      }
      if (createdMovements.length > 0) {
        await db.stockMovements.bulkAdd(createdMovements);
      }
      await db.auditLogs.add(auditEntry);
    }
  );

  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'stock_transfers',
    operation: 'upsert',
    recordId: updatedTransfer.id,
    payload: updatedTransfer,
  });
  for (const ss of restoredStocks) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'store_stocks',
      operation: 'upsert',
      recordId: ss.id,
      payload: ss,
    });
  }
  for (const mov of createdMovements) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'stock_movements',
      operation: 'upsert',
      recordId: mov.id,
      payload: mov,
    });
  }
  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return updatedTransfer;
}

export async function printTransferOrder(params: {
  tenant: Tenant;
  settings: TenantSettings;
  transfer: StockTransfer;
  items: StockTransferItem[];
}): Promise<void> {
  const { tenant, settings, transfer, items } = params;
  const sec = buildReceiptSecurityBundle({
    docType: 'TRANSFER',
    ref: transfer.transfer_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: transfer.total_qty ?? transfer.total_items,
    currency: 'UNITS',
    createdAt: transfer.created_at,
    actor: transfer.created_by_name,
  });
  const qrUrl = await generateReceiptQrDataUrl(sec.verifyUrl).catch(() => null);
  const statusLabel =
    transfer.status === 'received'
      ? 'RÉCEPTIONNÉ'
      : transfer.status === 'cancelled'
        ? 'ANNULÉ'
        : 'EN TRANSIT';

  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Bon de Transfert ${escapeHtml(transfer.transfer_number)}</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: 'Poppins', Arial, Helvetica, sans-serif; color: #071F49; margin: 0; font-size: 12px; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #071F49; padding-bottom: 12px; margin-bottom: 16px; }
  .title { font-size: 20px; font-weight: 800; color: #0875F9; margin: 0; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; }
  .box { background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 10px; padding: 10px 12px; }
  .label { font-size: 10px; font-weight: 700; color: #64748B; text-transform: uppercase; }
  .val { font-size: 13px; font-weight: 700; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th { background: #071F49; color: #FFF; font-size: 11px; padding: 8px 10px; text-align: left; }
  td { border-bottom: 1px solid #E2E8F0; padding: 8px 10px; font-size: 12px; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .sec { margin-top: 20px; display: flex; align-items: center; gap: 12px; background: #F8FAFC; border: 1px solid #CBD5E1; border-radius: 10px; padding: 10px; }
</style>
</head>
<body>
  <div class="head">
    <div>
      <h1 class="title">BON DE TRANSFERT INTER-MAGASINS</h1>
      <div style="font-weight:700;margin-top:4px;">${escapeHtml(tenant.name)}</div>
      <div style="color:#64748B;font-size:11px;">${escapeHtml(tenant.address || '')} ${escapeHtml(tenant.phone || '')}</div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:15px;font-weight:800;">${escapeHtml(transfer.transfer_number)}</div>
      <div style="font-size:11px;color:#475569;">Date : ${escapeHtml(formatDateTime(transfer.created_at, settings.date_format))}</div>
      <div style="margin-top:4px;font-weight:800;color:#0875F9;">${statusLabel}</div>
    </div>
  </div>

  <div class="grid">
    <div class="box">
      <div class="label">Magasin Source (Expéditeur)</div>
      <div class="val">${escapeHtml(transfer.from_store_name)}</div>
      <div style="font-size:11px;color:#64748B;margin-top:3px;">Préparé par : ${escapeHtml(transfer.created_by_name)}</div>
    </div>
    <div class="box">
      <div class="label">Magasin Destinataire</div>
      <div class="val">${escapeHtml(transfer.to_store_name)}</div>
      <div style="font-size:11px;color:#64748B;margin-top:3px;">${transfer.received_by_name ? `Réceptionné par : ${escapeHtml(transfer.received_by_name)}` : 'En attente de réception'}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>SKU</th>
        <th>Désignation du Produit</th>
        <th class="num">Quantité Transférée</th>
      </tr>
    </thead>
    <tbody>
      ${items
        .map(
          (i) => `<tr>
            <td style="font-family:monospace;">${escapeHtml(i.sku)}</td>
            <td style="font-weight:600;">${escapeHtml(i.product_name)}</td>
            <td class="num" style="font-weight:700;">${i.quantity}</td>
          </tr>`
        )
        .join('')}
    </tbody>
  </table>

  <div style="margin-top:12px;text-align:right;font-weight:800;font-size:13px;">
    Total unités transférées : ${transfer.total_qty ?? transfer.total_items}
  </div>
  ${transfer.notes ? `<div style="margin-top:10px;font-size:11px;color:#475569;"><strong>Notes :</strong> ${escapeHtml(transfer.notes)}</div>` : ''}

  <div class="sec">
    ${qrUrl ? `<img src="${qrUrl}" width="72" height="72" alt="QR" />` : ''}
    <div>
      <div style="font-weight:800;font-size:11px;">SCEAU ANTI-FALSIFICATION · ${escapeHtml(sec.signatureCode)}</div>
      <div style="font-size:10px;color:#64748B;">Document vérifiable via QR Code POS_TECH (${escapeHtml(transfer.transfer_number)}).</div>
    </div>
  </div>
</body>
</html>`;

  await printHtmlViaHiddenFrame(html);
}

export async function exportTransferPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  transfer: StockTransfer;
  items: StockTransferItem[];
}): Promise<void> {
  const { tenant, settings, transfer, items } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logo = await loadImageForPdf(tenant.logo_url);

  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 32, 'F');
  let tx = 14;
  if (logo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(14, 4, 24, 24, 3, 3, 'F');
      const r = Math.min(20 / logo.width, 20 / logo.height);
      doc.addImage(logo.dataUrl, logo.format, 14 + (24 - logo.width * r) / 2, 4 + (24 - logo.height * r) / 2, logo.width * r, logo.height * r);
      tx = 44;
    } catch {
      tx = 14;
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text('BON DE TRANSFERT INTER-MAGASINS', tx, 13);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`${tenant.name} · Réf : ${transfer.transfer_number}`, tx, 20);
  doc.text(`Date : ${formatDateTime(transfer.created_at, settings.date_format)}`, tx, 26);

  let y = 42;
  doc.setFillColor(244, 247, 252);
  doc.roundedRect(14, y, 182, 20, 2, 2, 'F');
  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(`Source : ${transfer.from_store_name}`, 18, y + 7);
  doc.text(`Destination : ${transfer.to_store_name}`, 110, y + 7);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Expédié par : ${transfer.created_by_name}`, 18, y + 14);
  doc.text(`Statut : ${transfer.status.toUpperCase()} · ${transfer.total_qty ?? transfer.total_items} unité(s)`, 110, y + 14);
  y += 28;

  doc.setFillColor(7, 31, 73);
  doc.rect(14, y, 182, 7, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('SKU', 16, y + 4.8);
  doc.text('Produit', 54, y + 4.8);
  doc.text('Qté Transférée', 194, y + 4.8, { align: 'right' });
  y += 10;

  doc.setFont('helvetica', 'normal');
  for (const item of items) {
    if (y > 265) {
      doc.addPage();
      y = 18;
    }
    doc.setTextColor(7, 31, 73);
    doc.text(item.sku, 16, y);
    doc.text(item.product_name.slice(0, 52), 54, y);
    doc.setFont('helvetica', 'bold');
    doc.text(String(item.quantity), 194, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setDrawColor(230, 236, 245);
    doc.line(14, y + 2, 196, y + 2);
    y += 7;
  }

  const sec = buildReceiptSecurityBundle({
    docType: 'TRANSFER',
    ref: transfer.transfer_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: transfer.total_qty ?? transfer.total_items,
    currency: 'UNITS',
    createdAt: transfer.created_at,
    actor: transfer.created_by_name,
  });
  const qrUrl = await generateReceiptQrDataUrl(sec.verifyUrl).catch(() => null);
  if (y + 34 > 280) {
    doc.addPage();
    y = 18;
  } else {
    y += 6;
  }

  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, y, 182, 26, 2.5, 2.5, 'FD');
  if (qrUrl) {
    try {
      doc.addImage(qrUrl, 'PNG', 18, y + 2, 22, 22);
    } catch {
      // ignore
    }
  }
  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('CERTIFICAT ANTI-FALSIFICATION · BON DE TRANSFERT', 45, y + 9);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Réf : ${transfer.transfer_number} · Sceau : ${sec.signatureCode}`, 45, y + 15);

  doc.save(`${transfer.transfer_number}.pdf`);
}
