import { jsPDF } from 'jspdf';
import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { formatCurrency, formatDateTime, generateUuid } from '../utils/formatters';
import { loadImageForPdf } from '../utils/imageHelper';
import {
  buildReceiptSecurityBundle,
  escapeHtmlForPrint,
  generateReceiptQrDataUrl,
  generateSecureReceiptNumber,
  isSafePrintImageSrc,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';
import { buildAuditEntry } from './auditService';
import type {
  CashRegister,
  CashTransaction,
  Customer,
  Product,
  Sale,
  SaleExchangeItemLine,
  SaleItem,
  SaleReturn,
  SaleReturnItemLine,
  StockMovement,
  Tenant,
  TenantSettings,
} from '../types/database';

export const RETURN_REFUND_METHOD_LABELS: Record<SaleReturn['refund_method'], string> = {
  cash: 'Remboursement Espèces',
  card: 'Remboursement Carte',
  mobile_money: 'Remboursement Mobile Money',
  store_credit: 'Avoir client',
  exchange_even: 'Échange à parité',
  mixed: 'Échange avec ajustement',
};

export const RETURN_TYPE_LABELS: Record<SaleReturn['return_type'], string> = {
  partial_refund: 'Retour partiel',
  full_refund: 'Retour complet',
  exchange: 'Échange marchandise',
};

export interface SaleLineReturnQuota {
  saleItem: SaleItem;
  soldQty: number;
  alreadyReturnedQty: number;
  remainingQty: number;
  effectiveUnitValue: number;
}

export async function getSaleReturnableQuantities(
  tenantId: string,
  sale: Sale
): Promise<SaleLineReturnQuota[]> {
  const [saleItems, existingReturns] = await Promise.all([
    db.saleItems.where('sale_id').equals(sale.id).toArray(),
    db.saleReturns.where('sale_id').equals(sale.id).toArray(),
  ]);

  const returnedMap = new Map<string, number>();
  for (const ret of existingReturns) {
    if (ret.tenant_id !== tenantId) continue;
    for (const line of ret.returned_items || []) {
      const prev = returnedMap.get(line.sale_item_id) || 0;
      returnedMap.set(line.sale_item_id, prev + line.quantity);
    }
  }

  // Factor preserves exact net ratio if discount or tax applied on the original sale
  const grossSub = saleItems.reduce((s, i) => s + i.line_total, 0);
  const netRatio = grossSub > 0 ? sale.total / grossSub : 1;

  return saleItems.map((si) => {
    const alreadyReturnedQty = returnedMap.get(si.id) || 0;
    const remainingQty =
      sale.status === 'cancelled' ? 0 : Math.max(0, si.quantity - alreadyReturnedQty);
    const effectiveUnitValue = Math.round(si.unit_price * netRatio * 100) / 100;
    return {
      saleItem: si,
      soldQty: si.quantity,
      alreadyReturnedQty,
      remainingQty,
      effectiveUnitValue,
    };
  });
}

export interface ProcessReturnInput {
  tenantId: string;
  sale: Sale;
  selectedLines: {
    saleItemId: string;
    quantity: number;
    condition: 'restock' | 'damaged';
  }[];
  mode: 'refund' | 'exchange';
  resolutionMethod: 'cash' | 'card' | 'mobile_money' | 'store_credit';
  exchangeLines?: {
    product: Product;
    quantity: number;
  }[];
  reason: string;
  customerIdForCredit?: string;
  referenceCode?: string;
  notes?: string;
  userId: string;
  userName: string;
  authorizedBy?: string;
  currency: string;
}

/**
 * Enregistre un retour, un remboursement ou un échange en tant qu'opération corrective
 * traçable sans jamais modifier ni supprimer la vente historique ni ses lignes.
 */
export async function processSaleReturn(input: ProcessReturnInput): Promise<SaleReturn> {
  const cleanReason = input.reason.trim();
  if (cleanReason.length < 3) {
    throw new Error('Le motif du retour est obligatoire (au moins 3 caractères).');
  }
  if (input.sale.tenant_id !== input.tenantId) {
    throw new Error('Vente introuvable pour cette entreprise.');
  }
  if (input.sale.status === 'cancelled') {
    throw new Error("Cette vente a déjà été annulée. Aucun retour supplémentaire n'est possible.");
  }

  const quotas = await getSaleReturnableQuantities(input.tenantId, input.sale);
  const quotaMap = new Map(quotas.map((q) => [q.saleItem.id, q]));

  const activeLines = input.selectedLines.filter((l) => l.quantity > 0);
  if (activeLines.length === 0) {
    throw new Error('Veuillez sélectionner au moins un article à retourner.');
  }

  const returnedItemLines: SaleReturnItemLine[] = [];
  let returnedSubtotal = 0;

  for (const line of activeLines) {
    const quota = quotaMap.get(line.saleItemId);
    if (!quota) {
      throw new Error('Article de vente introuvable.');
    }
    if (line.quantity > quota.remainingQty) {
      throw new Error(
        `Quantité invalide pour ${quota.saleItem.product_name} : maximum retournable ${quota.remainingQty}.`
      );
    }
    const lineVal = Math.round(quota.effectiveUnitValue * line.quantity * 100) / 100;
    returnedSubtotal = Math.round((returnedSubtotal + lineVal) * 100) / 100;
    returnedItemLines.push({
      sale_item_id: quota.saleItem.id,
      product_id: quota.saleItem.product_id,
      product_name: quota.saleItem.product_name,
      quantity: line.quantity,
      unit_price: quota.effectiveUnitValue,
      line_total: lineVal,
      condition: line.condition,
    });
  }

  const totalRemainingAfter = quotas.reduce((sum, q) => {
    const sel = activeLines.find((l) => l.saleItemId === q.saleItem.id);
    return sum + Math.max(0, q.remainingQty - (sel?.quantity || 0));
  }, 0);

  const exchangeItemLines: SaleExchangeItemLine[] = [];
  let exchangeSubtotal = 0;

  if (input.mode === 'exchange') {
    const validExchange = (input.exchangeLines || []).filter((e) => e.quantity > 0);
    if (validExchange.length === 0) {
      throw new Error("Veuillez sélectionner au moins un article de remplacement pour l'échange.");
    }
    for (const ex of validExchange) {
      const freshProd = await db.products.get(ex.product.id);
      if (!freshProd || freshProd.tenant_id !== input.tenantId) {
        throw new Error(`Produit d'échange introuvable (${ex.product.name}).`);
      }
      if (freshProd.stock_qty < ex.quantity) {
        throw new Error(
          `Stock insuffisant pour l'article d'échange ${freshProd.name} (disponible : ${freshProd.stock_qty}).`
        );
      }
      const lineTotal = Math.round(freshProd.sale_price * ex.quantity * 100) / 100;
      exchangeSubtotal = Math.round((exchangeSubtotal + lineTotal) * 100) / 100;
      exchangeItemLines.push({
        product_id: freshProd.id,
        product_name: freshProd.name,
        quantity: ex.quantity,
        unit_price: freshProd.sale_price,
        unit_cost: freshProd.purchase_price,
        line_total: lineTotal,
      });
    }
  }

  const netDiff = Math.round((returnedSubtotal - exchangeSubtotal) * 100) / 100;
  const netRefundAmount = netDiff > 0 ? netDiff : 0;
  const netAdditionalPaid = netDiff < 0 ? Math.abs(netDiff) : 0;

  const returnType: SaleReturn['return_type'] =
    input.mode === 'exchange'
      ? 'exchange'
      : totalRemainingAfter === 0 && quotas.every((q) => q.alreadyReturnedQty === 0)
        ? 'full_refund'
        : totalRemainingAfter === 0
          ? 'full_refund'
          : 'partial_refund';

  const refundMethod: SaleReturn['refund_method'] =
    input.mode === 'exchange' && Math.abs(netDiff) < 0.01
      ? 'exchange_even'
      : input.mode === 'exchange' && netAdditionalPaid > 0
        ? 'mixed'
        : input.resolutionMethod;

  const hasRestock = returnedItemLines.some((l) => l.condition === 'restock');
  const hasDamaged = returnedItemLines.some((l) => l.condition === 'damaged');
  const returnCondition: SaleReturn['return_condition'] =
    hasRestock && hasDamaged ? 'mixed' : hasDamaged ? 'damaged' : 'restock';

  const targetCustomerId = input.customerIdForCredit || input.sale.customer_id;
  if (refundMethod === 'store_credit' && netRefundAmount > 0 && !targetCustomerId) {
    // Allow issuing nominal code or require customer selection
    // If no customer selected, still issue secure AVR code; if selected, credit customer balance!
  }

  const now = new Date().toISOString();
  const returnId = generateUuid();
  const returnNumber = generateSecureReceiptNumber('RET');
  const storeCreditIssued = refundMethod === 'store_credit' ? netRefundAmount : 0;
  const storeCreditCode = storeCreditIssued > 0 ? generateSecureReceiptNumber('AVR') : undefined;

  const openRegister = await db.cashRegisters
    .where('tenant_id')
    .equals(input.tenantId)
    .filter((r) => r.status === 'open')
    .first();

  if (refundMethod === 'cash' && netRefundAmount > 0) {
    if (!openRegister) {
      throw new Error(
        'La caisse est fermée. Ouvrez une session de caisse ou choisissez un remboursement par Avoir client / Carte / Mobile Money.'
      );
    }
    if (openRegister.current_balance + 0.001 < netRefundAmount) {
      throw new Error(
        `Solde insuffisant en caisse (${formatCurrency(
          openRegister.current_balance,
          input.currency
        )}) pour rembourser ${formatCurrency(
          netRefundAmount,
          input.currency
        )} en espèces. Choisissez un Avoir client, Carte ou Mobile Money.`
      );
    }
  }

  if (netAdditionalPaid > 0 && input.resolutionMethod !== 'store_credit' && !openRegister) {
    throw new Error(
      "La caisse est fermée. Ouvrez la caisse pour encaisser le complément de l'échange."
    );
  }

  const storeName = openRegister?.store_name || 'Magasin principal';
  const targetCustomer = targetCustomerId ? await db.customers.get(targetCustomerId) : undefined;

  const saleReturn: SaleReturn = {
    id: returnId,
    tenant_id: input.tenantId,
    return_number: returnNumber,
    sale_id: input.sale.id,
    sale_number: input.sale.sale_number,
    customer_id: targetCustomer?.id || input.sale.customer_id,
    customer_name: targetCustomer?.full_name || input.sale.customer_name || 'Client comptoir',
    return_type: returnType,
    refund_method: refundMethod,
    return_condition: returnCondition,
    reason: cleanReason,
    returned_subtotal: returnedSubtotal,
    exchange_subtotal: exchangeSubtotal,
    net_refund_amount: netRefundAmount,
    net_additional_paid: netAdditionalPaid,
    store_credit_code: storeCreditCode,
    store_credit_issued: storeCreditIssued,
    returned_items: returnedItemLines,
    exchange_items: exchangeItemLines.length > 0 ? exchangeItemLines : undefined,
    session_id: openRegister?.active_session_id,
    store_name: storeName,
    processed_by: input.userId,
    processed_by_name: input.userName,
    authorized_by: input.authorizedBy,
    reference_code: input.referenceCode?.trim() || undefined,
    notes: input.notes?.trim() || undefined,
    created_at: now,
  };

  const updatedProducts: Product[] = [];
  const createdMovements: StockMovement[] = [];
  let updatedCustomer: Customer | null = null;
  let updatedRegister: CashRegister | null = null;
  let cashTx: CashTransaction | null = null;
  let auditEntry: ReturnType<typeof buildAuditEntry> | null = null;

  await db.transaction(
    'rw',
    [
      db.saleReturns,
      db.products,
      db.stockMovements,
      db.customers,
      db.cashRegisters,
      db.cashTransactions,
      db.notifications,
      db.auditLogs,
    ],
    async () => {
      await db.saleReturns.add(saleReturn);

      // 1. Update stock for returned items according to condition
      for (const rLine of returnedItemLines) {
        const prod = await db.products.get(rLine.product_id);
        if (!prod) continue;
        const prevQty = prod.stock_qty;
        const delta = rLine.condition === 'restock' ? rLine.quantity : 0;
        const newQty = prevQty + delta;

        if (delta > 0) {
          const nextProd: Product = { ...prod, stock_qty: newQty, updated_at: now };
          await db.products.put(nextProd);
          updatedProducts.push(nextProd);
        }

        const mov: StockMovement = {
          id: generateUuid(),
          tenant_id: input.tenantId,
          product_id: prod.id,
          product_name: prod.name,
          movement_type: 'return',
          quantity_delta: delta,
          previous_qty: prevQty,
          new_qty: newQty,
          reference_id: returnId,
          reason:
            rLine.condition === 'restock'
              ? `Retour ${returnNumber} (${input.sale.sale_number}) — Remis en stock : ${cleanReason}`
              : `Retour ${returnNumber} (${input.sale.sale_number}) — Endommagé (hors stock vendable) : ${cleanReason}`,
          user_id: input.userId,
          user_name: input.userName,
          created_at: now,
        };
        await db.stockMovements.add(mov);
        createdMovements.push(mov);
      }

      // 2. Deduct stock for exchange replacement items
      for (const exLine of exchangeItemLines) {
        const prod = await db.products.get(exLine.product_id);
        if (!prod) continue;
        const prevQty = prod.stock_qty;
        const newQty = Math.max(0, prevQty - exLine.quantity);
        const nextProd: Product = { ...prod, stock_qty: newQty, updated_at: now };
        await db.products.put(nextProd);
        updatedProducts.push(nextProd);

        const mov: StockMovement = {
          id: generateUuid(),
          tenant_id: input.tenantId,
          product_id: prod.id,
          product_name: prod.name,
          movement_type: 'exchange',
          quantity_delta: -exLine.quantity,
          previous_qty: prevQty,
          new_qty: newQty,
          reference_id: returnId,
          reason: `Échange ${returnNumber} (${input.sale.sale_number})`,
          user_id: input.userId,
          user_name: input.userName,
          created_at: now,
        };
        await db.stockMovements.add(mov);
        createdMovements.push(mov);
      }

      // 3. Update Customer store credit balance (if store_credit issued or used in exchange)
      if (targetCustomer && storeCreditIssued > 0) {
        const currentAvoir = targetCustomer.store_credit_balance || 0;
        updatedCustomer = {
          ...targetCustomer,
          store_credit_balance: Math.round((currentAvoir + storeCreditIssued) * 100) / 100,
          updated_at: now,
        };
        await db.customers.put(updatedCustomer);
      } else if (
        targetCustomer &&
        netAdditionalPaid > 0 &&
        input.resolutionMethod === 'store_credit'
      ) {
        const currentAvoir = targetCustomer.store_credit_balance || 0;
        if (currentAvoir + 0.001 < netAdditionalPaid) {
          throw new Error(
            `Avoir client insuffisant (${formatCurrency(currentAvoir, input.currency)} disponible).`
          );
        }
        updatedCustomer = {
          ...targetCustomer,
          store_credit_balance: Math.round((currentAvoir - netAdditionalPaid) * 100) / 100,
          updated_at: now,
        };
        await db.customers.put(updatedCustomer);
      }

      // 4. Cash register corrective transaction (refund out or additional payment in)
      if (
        openRegister &&
        netRefundAmount > 0 &&
        (refundMethod === 'cash' || refundMethod === 'card' || refundMethod === 'mobile_money')
      ) {
        const nextBalance =
          refundMethod === 'cash'
            ? Math.max(0, Math.round((openRegister.current_balance - netRefundAmount) * 100) / 100)
            : Math.max(0, Math.round((openRegister.current_balance - netRefundAmount) * 100) / 100);
        updatedRegister = { ...openRegister, current_balance: nextBalance };
        cashTx = {
          id: generateUuid(),
          tenant_id: input.tenantId,
          register_id: openRegister.id,
          session_id: openRegister.active_session_id,
          type: 'refund',
          payment_method: refundMethod,
          amount: netRefundAmount,
          description: `Remboursement ${returnNumber} (Ticket ${input.sale.sale_number})`,
          reference_id: returnId,
          user_id: input.userId,
          user_name: input.userName,
          created_at: now,
        };
        await db.cashRegisters.put(updatedRegister);
        await db.cashTransactions.add(cashTx);
      } else if (
        openRegister &&
        netAdditionalPaid > 0 &&
        (input.resolutionMethod === 'cash' ||
          input.resolutionMethod === 'card' ||
          input.resolutionMethod === 'mobile_money')
      ) {
        updatedRegister = {
          ...openRegister,
          current_balance: Math.round((openRegister.current_balance + netAdditionalPaid) * 100) / 100,
        };
        cashTx = {
          id: generateUuid(),
          tenant_id: input.tenantId,
          register_id: openRegister.id,
          session_id: openRegister.active_session_id,
          type: 'sale',
          payment_method: input.resolutionMethod,
          amount: netAdditionalPaid,
          description: `Complément échange ${returnNumber} (Ticket ${input.sale.sale_number})`,
          reference_id: returnId,
          user_id: input.userId,
          user_name: input.userName,
          created_at: now,
        };
        await db.cashRegisters.put(updatedRegister);
        await db.cashTransactions.add(cashTx);
      }

      // 5. Immutable audit log & notification
      auditEntry = buildAuditEntry({
        tenantId: input.tenantId,
        userId: input.userId,
        userName: input.userName,
        operationType: 'sale_refund',
        action: `${RETURN_TYPE_LABELS[returnType]} ${returnNumber}`,
        entityType: 'sale_return',
        entityId: returnId,
        entityLabel: `${returnNumber} · Ticket ${input.sale.sale_number}`,
        oldValue: `Vente ${input.sale.sale_number} (${formatCurrency(input.sale.total, input.currency)})`,
        newValue:
          netRefundAmount > 0
            ? `${RETURN_REFUND_METHOD_LABELS[refundMethod]} : ${formatCurrency(netRefundAmount, input.currency)}${
                storeCreditCode ? ` (${storeCreditCode})` : ''
              }`
            : netAdditionalPaid > 0
              ? `Échange + complément ${formatCurrency(netAdditionalPaid, input.currency)}`
              : 'Échange à parité',
        storeName,
        details: `Motif : ${cleanReason}${input.authorizedBy ? ` · Autorisé par ${input.authorizedBy}` : ''}`,
        severity: input.authorizedBy ? 'critical' : 'warning',
        createdAt: now,
      });
      await db.auditLogs.add(auditEntry);

      await db.notifications.add({
        id: generateUuid(),
        tenant_id: input.tenantId,
        title: `${RETURN_TYPE_LABELS[returnType]} ${returnNumber}`,
        message: `Ticket ${input.sale.sale_number} · ${
          netRefundAmount > 0
            ? formatCurrency(netRefundAmount, input.currency)
            : netAdditionalPaid > 0
              ? `Complément +${formatCurrency(netAdditionalPaid, input.currency)}`
              : 'Échange parité'
        } (${cleanReason})`,
        severity: 'warning',
        is_read: false,
        created_at: now,
      });
    }
  );

  // Enqueue offline sync items
  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'sale_returns',
    operation: 'upsert',
    recordId: saleReturn.id,
    payload: saleReturn,
  });
  for (const p of updatedProducts) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'products',
      operation: 'upsert',
      recordId: p.id,
      payload: p,
    });
  }
  for (const m of createdMovements) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'stock_movements',
      operation: 'upsert',
      recordId: m.id,
      payload: m,
    });
  }
  if (updatedCustomer) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'customers',
      operation: 'upsert',
      recordId: (updatedCustomer as Customer).id,
      payload: updatedCustomer,
    });
  }
  if (updatedRegister) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'cash_registers',
      operation: 'upsert',
      recordId: (updatedRegister as CashRegister).id,
      payload: updatedRegister,
    });
  }
  if (cashTx) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'cash_transactions',
      operation: 'upsert',
      recordId: (cashTx as CashTransaction).id,
      payload: cashTx,
    });
  }
  if (auditEntry) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'audit_logs',
      operation: 'upsert',
      recordId: (auditEntry as ReturnType<typeof buildAuditEntry>).id,
      payload: auditEntry,
    });
  }

  return saleReturn;
}

export async function exportReturnReceiptPdf(params: {
  saleReturn: SaleReturn;
  tenant: Tenant;
  settings: TenantSettings;
  format?: 'a4' | '80mm';
}): Promise<void> {
  const { saleReturn, tenant, settings } = params;
  const currency = settings.currency;
  const refAmount =
    saleReturn.net_refund_amount > 0
      ? saleReturn.net_refund_amount
      : saleReturn.net_additional_paid > 0
        ? saleReturn.net_additional_paid
        : saleReturn.returned_subtotal;

  const secBundle = buildReceiptSecurityBundle({
    docType: 'RETURN',
    ref: saleReturn.return_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: refAmount,
    currency,
    createdAt: saleReturn.created_at.slice(0, 16),
    actor: saleReturn.processed_by_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => '');
  const logo = await loadImageForPdf(tenant.logo_url);

  if (params.format === '80mm') {
    const lineCount = saleReturn.returned_items.length + (saleReturn.exchange_items?.length || 0);
    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: [80, Math.max(175, 130 + lineCount * 9)],
    });
    let y = 7;
    if (logo) {
      try {
        const ratio = Math.min(20 / logo.width, 12 / logo.height);
        const w = logo.width * ratio;
        const h = logo.height * ratio;
        doc.addImage(logo.dataUrl, logo.format, (80 - w) / 2, y, w, h);
        y += h + 3;
      } catch {
        // skip logo
      }
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text(tenant.name.toUpperCase(), 40, y, { align: 'center' });
    y += 4.5;
    doc.setFontSize(8.5);
    doc.text('JUSTIFICATIF RETOUR / ÉCHANGE', 40, y, { align: 'center' });
    y += 4.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.3);
    doc.text(`N° Retour : ${saleReturn.return_number}`, 5, y);
    y += 3.8;
    doc.text(`Ticket original : ${saleReturn.sale_number}`, 5, y);
    y += 3.8;
    doc.text(`Date : ${formatDateTime(saleReturn.created_at, settings.date_format)}`, 5, y);
    y += 3.8;
    doc.text(`Opérateur : ${saleReturn.processed_by_name}`, 5, y);
    y += 3.8;
    if (saleReturn.customer_name) {
      doc.text(`Client : ${saleReturn.customer_name}`, 5, y);
      y += 3.8;
    }
    doc.line(5, y, 75, y);
    y += 4;

    doc.setFont('helvetica', 'bold');
    doc.text('Articles retournés :', 5, y);
    y += 3.8;
    doc.setFont('helvetica', 'normal');
    for (const item of saleReturn.returned_items) {
      doc.text(
        `${item.quantity}x ${item.product_name.slice(0, 24)} (${item.condition === 'restock' ? 'Stock' : 'Endom.'})`,
        5,
        y
      );
      doc.text(formatCurrency(item.line_total, currency), 75, y, { align: 'right' });
      y += 3.8;
    }

    if (saleReturn.exchange_items && saleReturn.exchange_items.length > 0) {
      y += 1.5;
      doc.setFont('helvetica', 'bold');
      doc.text('Articles remis en échange :', 5, y);
      y += 3.8;
      doc.setFont('helvetica', 'normal');
      for (const ex of saleReturn.exchange_items) {
        doc.text(`${ex.quantity}x ${ex.product_name.slice(0, 26)}`, 5, y);
        doc.text(formatCurrency(ex.line_total, currency), 75, y, { align: 'right' });
        y += 3.8;
      }
    }

    doc.line(5, y, 75, y);
    y += 4;
    doc.setFont('helvetica', 'bold');
    doc.text(RETURN_REFUND_METHOD_LABELS[saleReturn.refund_method], 5, y);
    doc.text(
      saleReturn.net_refund_amount > 0
        ? formatCurrency(saleReturn.net_refund_amount, currency)
        : saleReturn.net_additional_paid > 0
          ? `+${formatCurrency(saleReturn.net_additional_paid, currency)}`
          : '0.00',
      75,
      y,
      { align: 'right' }
    );
    y += 4;
    if (saleReturn.store_credit_code) {
      doc.text(`Code Avoir : ${saleReturn.store_credit_code}`, 5, y);
      y += 4;
    }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text(`Motif : ${saleReturn.reason}`, 5, y, { maxWidth: 70 });
    y += 7;
    if (saleReturn.authorized_by) {
      doc.text(`Autorisé par : ${saleReturn.authorized_by}`, 5, y);
      y += 4;
    }

    if (qrDataUrl) {
      try {
        doc.addImage(qrDataUrl, 'PNG', 26, y, 28, 28);
        y += 30;
      } catch {
        // skip QR
      }
    }
    doc.setFontSize(6.5);
    doc.text(`Signature : ${secBundle.signatureCode}`, 40, y, { align: 'center' });
    doc.save(`POS_TECH-Retour-${saleReturn.return_number}-80mm.pdf`);
    return;
  }

  // A4 PDF
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 32, 'F');

  let textX = 14;
  if (logo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(14, 4, 24, 24, 3, 3, 'F');
      const ratio = Math.min(20 / logo.width, 20 / logo.height);
      const w = logo.width * ratio;
      const h = logo.height * ratio;
      doc.addImage(logo.dataUrl, logo.format, 14 + (24 - w) / 2, 4 + (24 - h) / 2, w, h);
      textX = 44;
    } catch {
      textX = 14;
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(`${tenant.name} — Justificatif de Retour & Remboursement`, textX, 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Document ${saleReturn.return_number} · Ticket d'origine ${saleReturn.sale_number}`, textX, 22);

  let y = 42;
  doc.setTextColor(7, 31, 73);
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, y, 182, 26, 3, 3, 'FD');
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.text(`Type : ${RETURN_TYPE_LABELS[saleReturn.return_type]}`, 18, y + 7);
  doc.text(`Client : ${saleReturn.customer_name || 'Client comptoir'}`, 110, y + 7);
  doc.setFont('helvetica', 'normal');
  doc.text(`Date : ${formatDateTime(saleReturn.created_at, settings.date_format)}`, 18, y + 14);
  doc.text(`Opérateur : ${saleReturn.processed_by_name}`, 110, y + 14);
  doc.text(`Mode : ${RETURN_REFUND_METHOD_LABELS[saleReturn.refund_method]}`, 18, y + 21);
  doc.text(`Autorisation : ${saleReturn.authorized_by || 'Standard'}`, 110, y + 21);

  y += 34;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('Articles retournés', 14, y);
  y += 5;

  doc.setFillColor(241, 245, 249);
  doc.rect(14, y, 182, 7, 'F');
  doc.setFontSize(8.5);
  doc.text('Produit', 17, y + 4.8);
  doc.text('État / Stock', 110, y + 4.8);
  doc.text('Qté', 148, y + 4.8, { align: 'right' });
  doc.text('Montant', 193, y + 4.8, { align: 'right' });
  y += 8.5;

  doc.setFont('helvetica', 'normal');
  for (const item of saleReturn.returned_items) {
    doc.text(item.product_name, 17, y);
    doc.text(item.condition === 'restock' ? 'Remis en stock' : 'Endommagé (hors stock)', 110, y);
    doc.text(String(item.quantity), 148, y, { align: 'right' });
    doc.text(formatCurrency(item.line_total, currency), 193, y, { align: 'right' });
    y += 6.5;
  }

  if (saleReturn.exchange_items && saleReturn.exchange_items.length > 0) {
    y += 4;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text('Articles remis en échange', 14, y);
    y += 5;
    doc.setFillColor(241, 245, 249);
    doc.rect(14, y, 182, 7, 'F');
    doc.setFontSize(8.5);
    doc.text('Produit', 17, y + 4.8);
    doc.text('Qté', 148, y + 4.8, { align: 'right' });
    doc.text('Montant', 193, y + 4.8, { align: 'right' });
    y += 8.5;
    doc.setFont('helvetica', 'normal');
    for (const ex of saleReturn.exchange_items) {
      doc.text(ex.product_name, 17, y);
      doc.text(String(ex.quantity), 148, y, { align: 'right' });
      doc.text(formatCurrency(ex.line_total, currency), 193, y, { align: 'right' });
      y += 6.5;
    }
  }

  y += 6;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, y, 182, 26, 2.5, 2.5, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(`Total retourné : ${formatCurrency(saleReturn.returned_subtotal, currency)}`, 18, y + 7);
  if (saleReturn.exchange_subtotal > 0) {
    doc.text(`Total échange : ${formatCurrency(saleReturn.exchange_subtotal, currency)}`, 105, y + 7);
  }
  doc.text(
    saleReturn.net_refund_amount > 0
      ? `Net remboursé / crédité : ${formatCurrency(saleReturn.net_refund_amount, currency)}`
      : saleReturn.net_additional_paid > 0
        ? `Complément encaissé : ${formatCurrency(saleReturn.net_additional_paid, currency)}`
        : 'Échange soldé à parité (0.00)',
    18,
    y + 14
  );
  if (saleReturn.store_credit_code) {
    doc.text(`Bon d'avoir émis : ${saleReturn.store_credit_code}`, 105, y + 14);
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Motif obligatoire : ${saleReturn.reason}`, 18, y + 21, { maxWidth: 172 });

  const footerY = Math.max(y + 40, 240);
  if (qrDataUrl) {
    try {
      doc.addImage(qrDataUrl, 'PNG', 166, footerY, 28, 28);
    } catch {
      // skip QR
    }
  }
  doc.line(14, footerY, 160, footerY);
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(`Document certifié POS_TECH · Signature : ${secBundle.signatureCode}`, 14, footerY + 6);
  doc.text('Visa Caissier : _____________________   Signature Client : _____________________', 14, footerY + 18);

  doc.save(`POS_TECH-Retour-${saleReturn.return_number}-A4.pdf`);
}

export async function printReturnReceipt(params: {
  saleReturn: SaleReturn;
  tenant: Tenant;
  settings: TenantSettings;
}): Promise<void> {
  const { saleReturn, tenant, settings } = params;
  const currency = settings.currency;
  const refAmount =
    saleReturn.net_refund_amount > 0
      ? saleReturn.net_refund_amount
      : saleReturn.net_additional_paid > 0
        ? saleReturn.net_additional_paid
        : saleReturn.returned_subtotal;

  const secBundle = buildReceiptSecurityBundle({
    docType: 'RETURN',
    ref: saleReturn.return_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: refAmount,
    currency,
    createdAt: saleReturn.created_at.slice(0, 16),
    actor: saleReturn.processed_by_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => '');

  const logoTag = isSafePrintImageSrc(tenant.logo_url)
    ? `<img src="${escapeHtmlForPrint(tenant.logo_url)}" alt="${escapeHtmlForPrint(
        tenant.name
      )}" style="max-height:46px;max-width:110px;object-fit:contain;background:#fff;padding:4px;border-radius:8px;" />`
    : '';
  const qrTag = isSafePrintImageSrc(qrDataUrl)
    ? `<img src="${escapeHtmlForPrint(qrDataUrl)}" alt="QR Sécurité" style="width:74px;height:74px;border:1px solid #cbd5e1;border-radius:6px;padding:3px;background:#fff;" />`
    : '';

  const exchangeSection =
    saleReturn.exchange_items && saleReturn.exchange_items.length > 0
      ? `<h3 style="margin-top:16px;font-size:12px;color:#071F49;">Articles remis en échange</h3>
        <table>
          <thead><tr><th>Article</th><th style="text-align:center;">Qté</th><th style="text-align:right;">Total</th></tr></thead>
          <tbody>
            ${saleReturn.exchange_items
              .map(
                (ex) =>
                  `<tr><td>${escapeHtmlForPrint(ex.product_name)}</td><td style="text-align:center;">${
                    ex.quantity
                  }</td><td style="text-align:right;font-weight:700;">${escapeHtmlForPrint(
                    formatCurrency(ex.line_total, currency)
                  )}</td></tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '';

  const html = `<!DOCTYPE html>
  <html lang="fr">
  <head>
    <meta charset="utf-8" />
    <title>Justificatif ${escapeHtmlForPrint(saleReturn.return_number)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <style>
      @page { size: A4; margin: 14mm; }
      body { font-family: 'Poppins', Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; font-size: 11px; }
      .hdr { background:#071F49; color:#fff; padding:14px 18px; border-radius:10px; display:flex; justify-content:space-between; align-items:center; }
      .meta { margin-top:14px; border:1px solid #cbd5e1; border-radius:8px; padding:10px 14px; background:#f8fafc; display:grid; grid-template-columns:1fr 1fr; gap:6px; }
      table { width:100%; border-collapse:collapse; margin-top:8px; }
      th { background:#071F49; color:#fff; padding:7px 8px; font-size:10px; text-align:left; }
      td { border-bottom:1px solid #e2e8f0; padding:7px 8px; }
      .sum { margin-top:14px; border:1px solid #cbd5e1; border-radius:8px; padding:12px 14px; background:#f8fafc; }
      .ftr { margin-top:18px; padding-top:12px; border-top:1px solid #cbd5e1; display:flex; justify-content:space-between; align-items:flex-end; }
    </style>
  </head>
  <body>
    <div class="hdr">
      <div style="display:flex;align-items:center;gap:12px;">
        ${logoTag}
        <div>
          <div style="font-size:16px;font-weight:800;">${escapeHtmlForPrint(tenant.name.toUpperCase())}</div>
          <div style="font-size:11px;color:#bfdbfe;margin-top:2px;">JUSTIFICATIF OFFICIEL DE RETOUR / ÉCHANGE</div>
          <div style="font-size:10px;color:#cbd5e1;margin-top:2px;">${escapeHtmlForPrint(
            saleReturn.return_number
          )} · Ticket original : ${escapeHtmlForPrint(saleReturn.sale_number)}</div>
        </div>
      </div>
      <div style="text-align:right;font-size:10px;">
        <div style="font-weight:700;">${escapeHtmlForPrint(RETURN_TYPE_LABELS[saleReturn.return_type])}</div>
        <div style="color:#cbd5e1;margin-top:2px;">${escapeHtmlForPrint(
          formatDateTime(saleReturn.created_at, settings.date_format)
        )}</div>
      </div>
    </div>

    <div class="meta">
      <div><strong>Client :</strong> ${escapeHtmlForPrint(saleReturn.customer_name || 'Client comptoir')}</div>
      <div><strong>Opérateur :</strong> ${escapeHtmlForPrint(saleReturn.processed_by_name)}</div>
      <div><strong>Mode :</strong> ${escapeHtmlForPrint(RETURN_REFUND_METHOD_LABELS[saleReturn.refund_method])}</div>
      <div><strong>Autorisation :</strong> ${escapeHtmlForPrint(saleReturn.authorized_by || 'Standard')}</div>
    </div>

    <h3 style="margin-top:16px;font-size:12px;color:#071F49;">Articles retournés</h3>
    <table>
      <thead><tr><th>Produit</th><th>Condition stock</th><th style="text-align:center;">Qté</th><th style="text-align:right;">Montant</th></tr></thead>
      <tbody>
        ${saleReturn.returned_items
          .map(
            (i) =>
              `<tr><td>${escapeHtmlForPrint(i.product_name)}</td><td>${
                i.condition === 'restock' ? 'Remis en stock' : 'Endommagé (hors stock)'
              }</td><td style="text-align:center;">${i.quantity}</td><td style="text-align:right;font-weight:700;">${escapeHtmlForPrint(
                formatCurrency(i.line_total, currency)
              )}</td></tr>`
          )
          .join('')}
      </tbody>
    </table>

    ${exchangeSection}

    <div class="sum">
      <div><strong>Motif :</strong> ${escapeHtmlForPrint(saleReturn.reason)}</div>
      <div style="margin-top:6px;"><strong>Total retourné :</strong> ${escapeHtmlForPrint(
        formatCurrency(saleReturn.returned_subtotal, currency)
      )} ${
        saleReturn.exchange_subtotal > 0
          ? `· <strong>Total échange :</strong> ${escapeHtmlForPrint(
              formatCurrency(saleReturn.exchange_subtotal, currency)
            )}`
          : ''
      }</div>
      <div style="margin-top:6px;font-size:13px;font-weight:800;color:#071F49;">${
        saleReturn.net_refund_amount > 0
          ? `Net remboursé / avoir : ${escapeHtmlForPrint(formatCurrency(saleReturn.net_refund_amount, currency))}`
          : saleReturn.net_additional_paid > 0
            ? `Complément encaissé : ${escapeHtmlForPrint(formatCurrency(saleReturn.net_additional_paid, currency))}`
            : 'Échange à parité (0.00)'
      }</div>
      ${
        saleReturn.store_credit_code
          ? `<div style="margin-top:4px;color:#0875F9;font-weight:700;">Bon d'avoir généré : ${escapeHtmlForPrint(
              saleReturn.store_credit_code
            )}</div>`
          : ''
      }
    </div>

    <div class="ftr">
      <div style="font-size:10px;color:#475569;line-height:1.6;">
        <div><strong>Signature numérique :</strong> ${escapeHtmlForPrint(secBundle.signatureCode)}</div>
        <div style="margin-top:14px;">Visa Opérateur : ______________________ &nbsp;&nbsp;&nbsp; Signature Client : ______________________</div>
      </div>
      ${qrTag}
    </div>
  </body>
  </html>`;

  await printHtmlViaHiddenFrame(html);
}
