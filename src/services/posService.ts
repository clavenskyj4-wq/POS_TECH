import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { generateUuid } from '../utils/formatters';
import { generateSecureReceiptNumber } from '../utils/receiptSecurity';
import { buildAuditEntry } from './auditService';
import { calculateEarnedPoints, getLoyaltyTier } from './loyaltyService';
import type {
  AppliedPromotionSummary,
  CartItem,
  CashRegister,
  CashTransaction,
  Customer,
  LoyaltyTransaction,
  Payment,
  PaymentMethod,
  Product,
  Promotion,
  Sale,
  SaleItem,
  SinglePaymentMethod,
  StockBatch,
  StockMovement,
  StoreStock,
} from '../types/database';

export interface CheckoutPaymentLine {
  method: SinglePaymentMethod;
  amount: number;
  reference?: string;
}

export interface CheckoutInput {
  tenantId: string;
  cashierId: string;
  cashierName: string;
  customerId?: string;
  customerName?: string;
  storeId?: string;
  storeName?: string;
  items: CartItem[];
  taxRate: number;
  discountAmount: number;
  promoDiscountAmount?: number;
  appliedPromotions?: AppliedPromotionSummary[];
  loyaltyPointsRedeemed?: number;
  loyaltyDiscountAmount?: number;
  payments: CheckoutPaymentLine[];
  allowPartial: boolean;
  notes?: string;
  isOffline: boolean;
}

export interface CheckoutResult {
  sale: Sale;
  items: SaleItem[];
  payments: Payment[];
}

export async function completeSale(input: CheckoutInput): Promise<CheckoutResult> {
  if (input.items.length === 0) {
    throw new Error('Le panier est vide.');
  }

  // Enforce Trésorerie / Caisse lock: no sale allowed while register is closed
  const openRegisterGuard = await db.cashRegisters
    .where('tenant_id')
    .equals(input.tenantId)
    .filter((r) => r.status === 'open')
    .first();

  if (!openRegisterGuard) {
    throw new Error(
      'Le module Trésorerie / Caisse est fermé. Aucune vente n’est possible tant qu’un administrateur ne l’a pas réouvert.'
    );
  }

  const now = new Date().toISOString();
  const saleId = generateUuid();
  const clientOpId = generateUuid();

  const subtotal =
    Math.round(
      input.items.reduce((acc, item) => acc + item.product.sale_price * item.quantity, 0) * 100
    ) / 100;
  const promoDiscount = Math.min(
    subtotal,
    Math.max(0, Math.round((input.promoDiscountAmount || 0) * 100) / 100)
  );
  const manualDiscount = Math.min(
    Math.max(0, subtotal - promoDiscount),
    Math.max(0, Math.round(input.discountAmount * 100) / 100)
  );
  const loyaltyDiscount = Math.min(
    Math.max(0, subtotal - promoDiscount - manualDiscount),
    Math.max(0, Math.round((input.loyaltyDiscountAmount || 0) * 100) / 100)
  );
  const requestedPointsRedeemed = Math.max(0, Math.floor(input.loyaltyPointsRedeemed || 0));
  const taxableBase = Math.max(
    0,
    Math.round((subtotal - promoDiscount - manualDiscount - loyaltyDiscount) * 100) / 100
  );
  const taxAmount = Math.round(taxableBase * (input.taxRate / 100) * 100) / 100;
  const total = Math.round((taxableBase + taxAmount) * 100) / 100;

  const activeMethods = input.payments.filter((p) => p.amount > 0);
  const creditAmount =
    Math.round(
      activeMethods
        .filter((p) => p.method === 'credit')
        .reduce((acc, p) => acc + p.amount, 0) * 100
    ) / 100;
  const storeCreditPaid =
    Math.round(
      activeMethods
        .filter((p) => p.method === 'store_credit')
        .reduce((acc, p) => acc + p.amount, 0) * 100
    ) / 100;
  const cashLikePaid =
    Math.round(
      activeMethods
        .filter((p) => p.method !== 'credit' && p.method !== 'store_credit')
        .reduce((acc, p) => acc + p.amount, 0) * 100
    ) / 100;
  const physicalCashPaid =
    Math.round(
        activeMethods
          .filter((p) => p.method === 'cash')
          .reduce((acc, p) => acc + p.amount, 0) * 100
    ) / 100;
  const paidAmount = Math.round((cashLikePaid + storeCreditPaid) * 100) / 100;
  const totalCovered = Math.round((paidAmount + creditAmount) * 100) / 100;

  // Enforce strict store credit balance check
  if (storeCreditPaid > 0) {
    if (!input.customerId) {
      throw new Error('Paiement par avoir refusé : sélectionnez un client disposant d’un avoir.');
    }
    const custCreditCheck = await db.customers.get(input.customerId);
    const availableAvoir = custCreditCheck?.store_credit_balance || 0;
    if (!custCreditCheck || custCreditCheck.tenant_id !== input.tenantId) {
      throw new Error('Client introuvable pour utiliser un avoir.');
    }
    if (availableAvoir + 0.001 < storeCreditPaid) {
      throw new Error(
        `Avoir client insuffisant (disponible : ${availableAvoir.toFixed(2)}).`
      );
    }
  }

  // Enforce strict client credit authorization
  if (creditAmount > 0) {
    if (!input.customerId) {
      throw new Error(
        'Paiement à crédit refusé : veuillez sélectionner un client enregistré autorisé au crédit.'
      );
    }
    const custCheck = await db.customers.get(input.customerId);
    if (!custCheck || custCheck.tenant_id !== input.tenantId || !custCheck.credit_authorized) {
      throw new Error(
        'Paiement à crédit refusé : ce client n’est pas autorisé à acheter à crédit.'
      );
    }
    if (totalCovered <= 0 && total > 0) {
      throw new Error('Veuillez saisir un montant de crédit valide.');
    }
    if (!input.allowPartial && totalCovered + 0.001 < total) {
      throw new Error('Le montant couvert (comptant + crédit) est inférieur au total à payer.');
    }
  } else {
    if (!input.allowPartial && paidAmount + 0.001 < total) {
      throw new Error('Le montant payé est insuffisant pour régler cette vente.');
    }
    if (paidAmount <= 0 && total > 0) {
      throw new Error('Veuillez saisir un montant de paiement valide.');
    }
  }

  const cashDueAfterAvoir = Math.max(0, Math.round((total - storeCreditPaid) * 100) / 100);
  const changeAmount = Math.max(0, Math.round((cashLikePaid - cashDueAfterAvoir) * 100) / 100);
  const isPartial = paidAmount + 0.01 < total;
  const paymentMethod: PaymentMethod =
    activeMethods.length > 1 ? 'mixed' : activeMethods[0]?.method || 'cash';

  const saleNumber = generateSecureReceiptNumber('FAC');
  const tenantSettings = await db.tenantSettings.where('tenant_id').equals(input.tenantId).first();
  const pointsEarned = input.customerId ? calculateEarnedPoints(total, tenantSettings) : 0;

  if (requestedPointsRedeemed > 0) {
    if (!input.customerId) {
      throw new Error('Utilisation des points refusée : sélectionnez un client enregistré.');
    }
    const custLoyaltyCheck = await db.customers.get(input.customerId);
    const availablePts = Math.max(0, custLoyaltyCheck?.loyalty_points || 0);
    if (!custLoyaltyCheck || custLoyaltyCheck.tenant_id !== input.tenantId) {
      throw new Error('Client introuvable pour utiliser les points de fidélité.');
    }
    if (availablePts < requestedPointsRedeemed) {
      throw new Error(`Points de fidélité insuffisants (disponible : ${availablePts} pts).`);
    }
  }

  const effectiveStoreName = input.storeName || openRegisterGuard.store_name || 'Magasin principal';

  const sale: Sale = {
    id: saleId,
    tenant_id: input.tenantId,
    client_op_id: clientOpId,
    sale_number: saleNumber,
    customer_id: input.customerId,
    customer_name: input.customerName,
    cashier_id: input.cashierId,
    cashier_name: input.cashierName,
    subtotal,
    tax_amount: taxAmount,
    discount_amount: manualDiscount,
    promo_discount_amount: promoDiscount,
    applied_promotions:
      input.appliedPromotions && input.appliedPromotions.length > 0
        ? input.appliedPromotions
        : undefined,
    loyalty_points_earned: pointsEarned,
    loyalty_points_redeemed: requestedPointsRedeemed,
    loyalty_discount_amount: loyaltyDiscount,
    store_id: input.storeId,
    store_name: effectiveStoreName,
    total,
    paid_amount: paidAmount,
    change_amount: changeAmount,
    payment_method: paymentMethod,
    status: isPartial ? 'partial' : 'completed',
    synced: false,
    notes: input.notes,
    created_at: now,
    updated_at: now,
  };

  const saleItems: SaleItem[] = input.items.map((item) => ({
    id: generateUuid(),
    tenant_id: input.tenantId,
    sale_id: saleId,
    product_id: item.product.id,
    product_name: item.product.name,
    quantity: item.quantity,
    unit_price: item.product.sale_price,
    unit_cost: item.product.purchase_price,
    line_total: Math.round(item.product.sale_price * item.quantity * 100) / 100,
  }));

  const paymentRecords: Payment[] = activeMethods.map((p) => ({
    id: generateUuid(),
    tenant_id: input.tenantId,
    sale_id: saleId,
    method: p.method,
    amount: Math.round(p.amount * 100) / 100,
    reference: p.reference,
    created_at: now,
  }));

  const updatedProducts: Product[] = [];
  const updatedStoreStocks: StoreStock[] = [];
  const updatedPromotions: Promotion[] = [];
  const updatedBatches: StockBatch[] = [];
  const createdMovements: StockMovement[] = [];
  const createdLoyaltyTxs: LoyaltyTransaction[] = [];
  let updatedCustomer: Customer | null = null;
  let updatedRegister: CashRegister | null = null;
  const createdCashTxs: CashTransaction[] = [];
  let saleAuditEntry: ReturnType<typeof buildAuditEntry> | null = null;

  await db.transaction(
    'rw',
    [
      db.sales,
      db.saleItems,
      db.payments,
      db.products,
      db.storeStocks,
      db.promotions,
      db.stockBatches,
      db.stockMovements,
      db.customers,
      db.loyaltyTransactions,
      db.cashRegisters,
      db.cashTransactions,
      db.notifications,
      db.auditLogs,
    ],
    async () => {
      // Re-verify inside atomic transaction that register is still open
      const openRegister = await db.cashRegisters
        .where('tenant_id')
        .equals(input.tenantId)
        .filter((r) => r.status === 'open')
        .first();

      if (!openRegister) {
        throw new Error(
          'La caisse vient d’être fermée. Impossible de finaliser la vente.'
        );
      }

      await db.sales.add(sale);
      await db.saleItems.bulkAdd(saleItems);
      if (paymentRecords.length > 0) {
        await db.payments.bulkAdd(paymentRecords);
      }

      // Update product stock & create stock movements
      for (const item of input.items) {
        const fresh = await db.products.get(item.product.id);
        if (fresh) {
          const prevQty = fresh.stock_qty;
          const newQty = Math.max(0, prevQty - item.quantity);
          const nextProd: Product = { ...fresh, stock_qty: newQty, updated_at: now };
          const mov: StockMovement = {
            id: generateUuid(),
            tenant_id: input.tenantId,
            product_id: fresh.id,
            product_name: fresh.name,
            movement_type: 'sale',
            quantity_delta: -item.quantity,
            previous_qty: prevQty,
            new_qty: newQty,
            reference_id: saleId,
            reason: `Vente ${saleNumber}`,
            user_id: input.cashierId,
            user_name: input.cashierName,
            created_at: now,
          };
          await db.products.put(nextProd);
          await db.stockMovements.add(mov);
          updatedProducts.push(nextProd);
          createdMovements.push(mov);

          if (input.storeId) {
            const existingStoreStock = await db.storeStocks
              .where('[store_id+product_id]')
              .equals([input.storeId, fresh.id])
              .first();
            if (existingStoreStock) {
              const nextStoreStock: StoreStock = {
                ...existingStoreStock,
                quantity: Math.max(0, existingStoreStock.quantity - item.quantity),
                updated_at: now,
              };
              await db.storeStocks.put(nextStoreStock);
              updatedStoreStocks.push(nextStoreStock);
            }
          }

          // Décrémentation FEFO (First Expired, First Out) sur les lots actifs du produit
          const activeBatches = await db.stockBatches
            .where('[tenant_id+product_id]')
            .equals([input.tenantId, fresh.id])
            .filter((b) => b.remaining_qty > 0)
            .toArray();
          if (activeBatches.length > 0) {
            activeBatches.sort((a, b) => {
              if (a.expiration_date && b.expiration_date) {
                return a.expiration_date.localeCompare(b.expiration_date);
              }
              if (a.expiration_date) return -1;
              if (b.expiration_date) return 1;
              return a.received_at.localeCompare(b.received_at);
            });
            let toDeduct = item.quantity;
            for (const batch of activeBatches) {
              if (toDeduct <= 0) break;
              const take = Math.min(batch.remaining_qty, toDeduct);
              const nextBatch: StockBatch = {
                ...batch,
                remaining_qty: Math.max(0, batch.remaining_qty - take),
                updated_at: now,
              };
              await db.stockBatches.put(nextBatch);
              updatedBatches.push(nextBatch);
              toDeduct -= take;
            }
          }

          if (newQty <= fresh.min_stock_threshold) {
            await db.notifications.add({
              id: generateUuid(),
              tenant_id: input.tenantId,
              title: `${newQty <= 5 ? 'Stock critique' : 'Stock faible'} : ${fresh.name}`,
              message: `Stock restant : ${newQty} ${fresh.unit} (seuil : ${fresh.min_stock_threshold}).`,
              severity: newQty <= 5 ? 'critical' : 'warning',
              is_read: false,
              created_at: now,
            });
          }
        }
      }

      // Update customer statistics, store credit balance, loyalty points, and remaining debt (credit or partial)
      if (input.customerId) {
        const cust = await db.customers.get(input.customerId);
        if (cust) {
          const netPaidToSale = Math.min(total, paidAmount);
          const unpaid = Math.max(0, Math.round((total - netPaidToSale) * 100) / 100);
          const currentAvoir = cust.store_credit_balance || 0;
          const nextAvoir = Math.max(0, Math.round((currentAvoir - storeCreditPaid) * 100) / 100);
          const prevPoints = Math.max(0, cust.loyalty_points || 0);
          const afterRedeemPoints = Math.max(0, prevPoints - requestedPointsRedeemed);
          const nextPoints = afterRedeemPoints + pointsEarned;
          const nextLifetime = Math.max(0, (cust.loyalty_lifetime_points || prevPoints) + pointsEarned);
          const nextTier = getLoyaltyTier(nextLifetime);

          updatedCustomer = {
            ...cust,
            total_spent: Math.round((cust.total_spent + netPaidToSale) * 100) / 100,
            balance_due: Math.round((cust.balance_due + unpaid) * 100) / 100,
            store_credit_balance: nextAvoir,
            loyalty_points: nextPoints,
            loyalty_lifetime_points: nextLifetime,
            loyalty_tier: nextTier,
            visit_count: cust.visit_count + 1,
            updated_at: now,
          };
          await db.customers.put(updatedCustomer);

          if (requestedPointsRedeemed > 0) {
            const redeemTx: LoyaltyTransaction = {
              id: generateUuid(),
              tenant_id: input.tenantId,
              customer_id: cust.id,
              customer_name: cust.full_name,
              tx_type: 'redeem',
              points_delta: -requestedPointsRedeemed,
              balance_after: afterRedeemPoints,
              monetary_value: loyaltyDiscount,
              sale_id: saleId,
              sale_number: saleNumber,
              reference_code: generateSecureReceiptNumber('FID'),
              notes: `Remise fidélité sur ${saleNumber}`,
              user_id: input.cashierId,
              user_name: input.cashierName,
              created_at: now,
            };
            await db.loyaltyTransactions.add(redeemTx);
            createdLoyaltyTxs.push(redeemTx);
          }

          if (pointsEarned > 0) {
            const earnTx: LoyaltyTransaction = {
              id: generateUuid(),
              tenant_id: input.tenantId,
              customer_id: cust.id,
              customer_name: cust.full_name,
              tx_type: 'earn',
              points_delta: pointsEarned,
              balance_after: nextPoints,
              monetary_value: total,
              sale_id: saleId,
              sale_number: saleNumber,
              reference_code: generateSecureReceiptNumber('FID'),
              notes: `Points gagnés sur ${saleNumber}`,
              user_id: input.cashierId,
              user_name: input.cashierName,
              created_at: now,
            };
            await db.loyaltyTransactions.add(earnTx);
            createdLoyaltyTxs.push(earnTx);
          }
        }
      }

      // Increment usage counts on applied promotions
      if (input.appliedPromotions && input.appliedPromotions.length > 0) {
        for (const ap of input.appliedPromotions) {
          const promo = await db.promotions.get(ap.promotion_id);
          if (promo) {
            const nextPromo: Promotion = {
              ...promo,
              uses_count: (promo.uses_count || 0) + 1,
              updated_at: now,
            };
            await db.promotions.put(nextPromo);
            updatedPromotions.push(nextPromo);
          }
        }
      }

      // Update the physical cash register only with cash collected. Card and mobile-money
      // payments are tracked separately in their payment methods.
      const netReceived = Math.min(cashDueAfterAvoir, physicalCashPaid);
      if (netReceived > 0) {
        updatedRegister = {
          ...openRegister,
          current_balance: Math.round((openRegister.current_balance + netReceived) * 100) / 100,
        };
        await db.cashRegisters.put(updatedRegister);

        let remainingCashCap = netReceived;
        for (const p of paymentRecords) {
          if (p.method !== 'cash') continue;
          const applied = Math.round(Math.min(p.amount, remainingCashCap) * 100) / 100;
          if (applied > 0) {
            remainingCashCap = Math.max(0, Math.round((remainingCashCap - applied) * 100) / 100);
            const tx: CashTransaction = {
              id: generateUuid(),
              tenant_id: input.tenantId,
              register_id: openRegister.id,
              session_id: openRegister.active_session_id,
              type: 'sale',
              payment_method: p.method,
              amount: applied,
              description: `Encaissement ${saleNumber}`,
              reference_id: saleId,
              user_id: input.cashierId,
              user_name: input.cashierName,
              created_at: now,
            };
            await db.cashTransactions.add(tx);
            createdCashTxs.push(tx);
          }
        }
      }

      saleAuditEntry = buildAuditEntry({
        tenantId: input.tenantId,
        userId: input.cashierId,
        userName: input.cashierName,
        operationType: 'sale_create',
        action: `Vente #${saleNumber}${creditAmount > 0 ? ' (Crédit)' : ''}`,
        entityType: 'sale',
        entityId: saleId,
        entityLabel: saleNumber,
        newValue: `Total ${total.toFixed(2)} · Encaissé ${paidAmount.toFixed(2)}`,
        storeName: effectiveStoreName,
        details: `${input.items.length} article(s) · ${input.isOffline ? 'Hors ligne' : 'En ligne'}`,
        severity: 'info',
        createdAt: now,
      });
      await db.auditLogs.add(saleAuditEntry);
    }
  );

  if (updatedCustomer) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'customers',
      operation: 'upsert',
      recordId: (updatedCustomer as Customer).id,
      payload: updatedCustomer,
    });
  }

  await enqueueSyncOperation({
    tenantId: input.tenantId,
    clientOpId,
    tableName: 'sales',
    operation: 'checkout_sale',
    recordId: saleId,
    payload: { sale, items: saleItems, payments: paymentRecords },
  });

  for (const prod of updatedProducts) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'products',
      operation: 'upsert',
      recordId: prod.id,
      payload: prod,
    });
  }
  for (const ss of updatedStoreStocks) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'store_stocks',
      operation: 'upsert',
      recordId: ss.id,
      payload: ss,
    });
  }
  for (const ltx of createdLoyaltyTxs) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'loyalty_transactions',
      operation: 'upsert',
      recordId: ltx.id,
      payload: ltx,
    });
  }
  for (const promo of updatedPromotions) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'promotions',
      operation: 'upsert',
      recordId: promo.id,
      payload: promo,
    });
  }
  for (const batch of updatedBatches) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'stock_batches',
      operation: 'upsert',
      recordId: batch.id,
      payload: batch,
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
  if (updatedRegister) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'cash_registers',
      operation: 'upsert',
      recordId: (updatedRegister as CashRegister).id,
      payload: updatedRegister,
    });
  }
  for (const tx of createdCashTxs) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'cash_transactions',
      operation: 'upsert',
      recordId: tx.id,
      payload: tx,
    });
  }
  if (saleAuditEntry) {
    await enqueueSyncOperation({
      tenantId: input.tenantId,
      tableName: 'audit_logs',
      operation: 'upsert',
      recordId: (saleAuditEntry as ReturnType<typeof buildAuditEntry>).id,
      payload: saleAuditEntry,
    });
  }

  return { sale, items: saleItems, payments: paymentRecords };
}

export async function voidOrRefundSale(params: {
  tenantId: string;
  saleId: string;
  action: 'cancelled' | 'refunded';
  reason: string;
  userId: string;
  userName: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const sale = await db.sales.get(params.saleId);
  if (!sale || sale.tenant_id !== params.tenantId) {
    throw new Error('Vente introuvable.');
  }
  if (sale.status === 'cancelled' || sale.status === 'refunded') {
    throw new Error('Cette transaction a déjà été annulée ou remboursée.');
  }

  const items = await db.saleItems.where('sale_id').equals(sale.id).toArray();
  const updatedSale: Sale = {
    ...sale,
    status: params.action,
    notes: `${sale.notes ? sale.notes + ' | ' : ''}${
      params.action === 'cancelled' ? 'Annulée' : 'Remboursée'
    } : ${params.reason}`,
    updated_at: now,
  };

  const updatedProducts: Product[] = [];
  const updatedStoreStocks: StoreStock[] = [];
  const createdMovements: StockMovement[] = [];
  let updatedCustomer: Customer | null = null;
  let updatedRegister: CashRegister | null = null;
  let refundTx: CashTransaction | null = null;
  let voidAuditEntry: ReturnType<typeof buildAuditEntry> | null = null;

  await db.transaction(
    'rw',
    [
      db.sales,
      db.products,
      db.storeStocks,
      db.stockMovements,
      db.customers,
      db.cashRegisters,
      db.cashTransactions,
      db.auditLogs,
    ],
    async () => {
      await db.sales.put(updatedSale);

      for (const item of items) {
        const prod = await db.products.get(item.product_id);
        if (prod) {
          const prevQty = prod.stock_qty;
          const newQty = prevQty + item.quantity;
          const nextProd: Product = { ...prod, stock_qty: newQty, updated_at: now };
          const mov: StockMovement = {
            id: generateUuid(),
            tenant_id: params.tenantId,
            product_id: prod.id,
            product_name: prod.name,
            movement_type: 'return',
            quantity_delta: item.quantity,
            previous_qty: prevQty,
            new_qty: newQty,
            reference_id: sale.id,
            reason: `${params.action === 'cancelled' ? 'Annulation' : 'Retour'} ${sale.sale_number} : ${params.reason}`,
            user_id: params.userId,
            user_name: params.userName,
            created_at: now,
          };
          await db.products.put(nextProd);
          await db.stockMovements.add(mov);
          updatedProducts.push(nextProd);
          createdMovements.push(mov);

          if (sale.store_id) {
            const ss = await db.storeStocks
              .where('[store_id+product_id]')
              .equals([sale.store_id, prod.id])
              .first();
            if (ss) {
              const nextSs: StoreStock = { ...ss, quantity: ss.quantity + item.quantity, updated_at: now };
              await db.storeStocks.put(nextSs);
              updatedStoreStocks.push(nextSs);
            }
          }
        }
      }

      const refundAmt = Math.min(sale.total, sale.paid_amount);
      const unpaidOnSale = Math.max(0, Math.round((sale.total - refundAmt) * 100) / 100);

      if (sale.customer_id) {
        const cust = await db.customers.get(sale.customer_id);
        if (cust) {
          updatedCustomer = {
            ...cust,
            balance_due: Math.max(0, Math.round((cust.balance_due - unpaidOnSale) * 100) / 100),
            total_spent: Math.max(0, Math.round((cust.total_spent - refundAmt) * 100) / 100),
            updated_at: now,
          };
          await db.customers.put(updatedCustomer);
        }
      }

      const openRegister = await db.cashRegisters
        .where('tenant_id')
        .equals(params.tenantId)
        .filter((r) => r.status === 'open')
        .first();

      if (openRegister && refundAmt > 0) {
        updatedRegister = {
          ...openRegister,
          current_balance: Math.max(0, Math.round((openRegister.current_balance - refundAmt) * 100) / 100),
        };
        refundTx = {
          id: generateUuid(),
          tenant_id: params.tenantId,
          register_id: openRegister.id,
          session_id: openRegister.active_session_id,
          type: 'refund',
          payment_method: sale.payment_method === 'mixed' || sale.payment_method === 'credit' ? 'cash' : sale.payment_method,
          amount: refundAmt,
          description: `${params.action === 'cancelled' ? 'Annulation' : 'Remboursement'} ${sale.sale_number}`,
          reference_id: sale.id,
          user_id: params.userId,
          user_name: params.userName,
          created_at: now,
        };
        await db.cashRegisters.put(updatedRegister);
        await db.cashTransactions.add(refundTx);
      }

      voidAuditEntry = buildAuditEntry({
        tenantId: params.tenantId,
        userId: params.userId,
        userName: params.userName,
        operationType: params.action === 'cancelled' ? 'sale_void' : 'sale_refund',
        action: `${params.action === 'cancelled' ? 'Annulation' : 'Retour / Remboursement'} #${sale.sale_number}`,
        entityType: 'sale',
        entityId: sale.id,
        entityLabel: sale.sale_number,
        oldValue: `${sale.status} (${sale.total.toFixed(2)})`,
        newValue: params.action,
        storeName: openRegister?.store_name || 'Magasin principal',
        details: params.reason,
        severity: 'warning',
        createdAt: now,
      });
      await db.auditLogs.add(voidAuditEntry);
    }
  );

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'sales',
    operation: 'upsert',
    recordId: sale.id,
    payload: updatedSale,
  });
  if (updatedCustomer) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'customers',
      operation: 'upsert',
      recordId: (updatedCustomer as Customer).id,
      payload: updatedCustomer,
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
  for (const ss of updatedStoreStocks) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'store_stocks',
      operation: 'upsert',
      recordId: ss.id,
      payload: ss,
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
  if (updatedRegister) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'cash_registers',
      operation: 'upsert',
      recordId: (updatedRegister as CashRegister).id,
      payload: updatedRegister,
    });
  }
  if (refundTx) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'cash_transactions',
      operation: 'upsert',
      recordId: (refundTx as CashTransaction).id,
      payload: refundTx,
    });
  }
  if (voidAuditEntry) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'audit_logs',
      operation: 'upsert',
      recordId: (voidAuditEntry as ReturnType<typeof buildAuditEntry>).id,
      payload: voidAuditEntry,
    });
  }
}

export interface RecordSaleBalancePaymentInput {
  tenantId: string;
  saleId: string;
  amount: number;
  method: Exclude<SinglePaymentMethod, 'credit' | 'store_credit'>;
  reference?: string;
  userId: string;
  userName: string;
}

export async function recordSaleBalancePayment(
  params: RecordSaleBalancePaymentInput
): Promise<Sale> {
  const now = new Date().toISOString();
  const sale = await db.sales.get(params.saleId);
  if (!sale || sale.tenant_id !== params.tenantId) {
    throw new Error('Vente introuvable.');
  }
  if (sale.status === 'cancelled' || sale.status === 'refunded') {
    throw new Error('Impossible d’encaisser un solde sur une vente annulée ou remboursée.');
  }

  const remainingDue = Math.max(0, Math.round((sale.total - sale.paid_amount) * 100) / 100);
  if (remainingDue <= 0.01) {
    throw new Error('Cette vente est déjà entièrement soldée.');
  }

  const requested = Math.round(params.amount * 100) / 100;
  if (!Number.isFinite(requested) || requested <= 0) {
    throw new Error('Veuillez saisir un montant strictement positif.');
  }
  if (requested > remainingDue + 0.01) {
    throw new Error(`Le montant saisi dépasse le solde restant (${remainingDue.toFixed(2)}).`);
  }

  const appliedAmount = Math.min(remainingDue, requested);
  const newPaidAmount = Math.min(
    sale.total,
    Math.round((sale.paid_amount + appliedAmount) * 100) / 100
  );
  const isSettled = newPaidAmount + 0.01 >= sale.total;
  const nextStatus: Sale['status'] = isSettled ? 'completed' : 'partial';
  const nextPaymentMethod: PaymentMethod =
    sale.payment_method === params.method ? sale.payment_method : 'mixed';

  const updatedSale: Sale = {
    ...sale,
    paid_amount: newPaidAmount,
    status: nextStatus,
    payment_method: nextPaymentMethod,
    updated_at: now,
  };

  const paymentRecord: Payment = {
    id: generateUuid(),
    tenant_id: params.tenantId,
    sale_id: sale.id,
    method: params.method,
    amount: appliedAmount,
    reference: params.reference?.trim() || undefined,
    created_at: now,
  };

  let updatedCustomer: Customer | null = null;
  let updatedRegister: CashRegister | null = null;
  let cashTx: CashTransaction | null = null;
  let auditEntry: ReturnType<typeof buildAuditEntry> | null = null;

  await db.transaction(
    'rw',
    [db.sales, db.payments, db.customers, db.cashRegisters, db.cashTransactions, db.auditLogs],
    async () => {
      const openRegister = await db.cashRegisters
        .where('tenant_id')
        .equals(params.tenantId)
        .filter((r) => r.status === 'open')
        .first();

      if (!openRegister) {
        throw new Error(
          'Aucune caisse ouverte. Ouvrez une session de caisse avant d’encaisser un solde.'
        );
      }

      await db.sales.put(updatedSale);
      await db.payments.add(paymentRecord);

      if (params.method === 'cash') {
        updatedRegister = {
          ...openRegister,
          current_balance: Math.round((openRegister.current_balance + appliedAmount) * 100) / 100,
        };
        await db.cashRegisters.put(updatedRegister);
      }

      cashTx = {
        id: generateUuid(),
        tenant_id: params.tenantId,
        register_id: openRegister.id,
        session_id: openRegister.active_session_id,
        type: 'sale',
        payment_method: params.method,
        amount: appliedAmount,
        description: `Encaissement solde ${sale.sale_number}`,
        reference_id: sale.id,
        user_id: params.userId,
        user_name: params.userName,
        created_at: now,
      };
      await db.cashTransactions.add(cashTx);

      if (sale.customer_id) {
        const cust = await db.customers.get(sale.customer_id);
        if (cust) {
          updatedCustomer = {
            ...cust,
            balance_due: Math.max(0, Math.round((cust.balance_due - appliedAmount) * 100) / 100),
            total_spent: Math.round((cust.total_spent + appliedAmount) * 100) / 100,
            updated_at: now,
          };
          await db.customers.put(updatedCustomer);
        }
      }

      auditEntry = buildAuditEntry({
        tenantId: params.tenantId,
        userId: params.userId,
        userName: params.userName,
        operationType: 'sale_balance_payment',
        action: `Encaissement solde #${sale.sale_number}`,
        entityType: 'sale',
        entityId: sale.id,
        entityLabel: sale.sale_number,
        oldValue: `Payé ${sale.paid_amount.toFixed(2)} / ${sale.total.toFixed(2)}`,
        newValue: `Payé ${newPaidAmount.toFixed(2)} / ${sale.total.toFixed(2)} (${nextStatus})`,
        storeName: openRegister.store_name || sale.store_name || 'Magasin principal',
        details: `Règlement ${appliedAmount.toFixed(2)} (${params.method})`,
        severity: 'info',
        createdAt: now,
      });
      await db.auditLogs.add(auditEntry);
    }
  );

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'sales',
    operation: 'upsert',
    recordId: sale.id,
    payload: updatedSale,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'payments',
    operation: 'upsert',
    recordId: paymentRecord.id,
    payload: paymentRecord,
  });
  if (updatedCustomer) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'customers',
      operation: 'upsert',
      recordId: (updatedCustomer as Customer).id,
      payload: updatedCustomer,
    });
  }
  if (updatedRegister) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'cash_registers',
      operation: 'upsert',
      recordId: (updatedRegister as CashRegister).id,
      payload: updatedRegister,
    });
  }
  if (cashTx) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'cash_transactions',
      operation: 'upsert',
      recordId: (cashTx as CashTransaction).id,
      payload: cashTx,
    });
  }
  if (auditEntry) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'audit_logs',
      operation: 'upsert',
      recordId: (auditEntry as ReturnType<typeof buildAuditEntry>).id,
      payload: auditEntry,
    });
  }

  return updatedSale;
}
