import type {
  AppliedPromotionSummary,
  CartItem,
  Product,
  Promotion,
  PromotionType,
} from '../types/database';

export const PROMOTION_TYPE_LABELS: Record<PromotionType, string> = {
  percentage: 'Pourcentage (%)',
  fixed_amount: 'Montant fixe',
  buy_x_get_y: 'X achetés, Y offert(s)',
  promo_price: 'Prix promotionnel',
  wholesale_price: 'Prix grossiste',
  retail_price: 'Prix de détail',
};

export interface LinePromotionResult {
  productId: string;
  originalUnitPrice: number;
  effectiveUnitPrice: number;
  quantity: number;
  originalLineTotal: number;
  lineDiscount: number;
  finalLineTotal: number;
  appliedPromoNames: string[];
  freeUnits: number;
}

export interface CartPromotionEvaluation {
  lineResults: Record<string, LinePromotionResult>;
  originalSubtotal: number;
  totalPromoDiscount: number;
  discountedSubtotal: number;
  appliedPromotions: AppliedPromotionSummary[];
  blockedByStackingCount: number;
}

export function getPromotionStatus(
  promo: Promotion,
  now = new Date()
): 'active' | 'scheduled' | 'expired' | 'exhausted' | 'inactive' {
  if (!promo.is_active) return 'inactive';
  if (promo.max_uses != null && promo.max_uses > 0 && promo.uses_count >= promo.max_uses) {
    return 'exhausted';
  }
  const start = new Date(promo.start_at);
  if (!Number.isNaN(start.getTime()) && now < start) return 'scheduled';
  if (promo.end_at) {
    const end = new Date(promo.end_at);
    if (!Number.isNaN(end.getTime()) && now > end) return 'expired';
  }
  return 'active';
}

export function isPromotionCurrentlyValid(promo: Promotion, now = new Date()): boolean {
  return getPromotionStatus(promo, now) === 'active';
}

export function doesPromotionMatchCustomer(promo: Promotion, customerId?: string): boolean {
  if (promo.customer_scope === 'all') return true;
  if (promo.customer_scope === 'registered') return Boolean(customerId);
  if (promo.customer_scope === 'specific_customers') {
    return Boolean(customerId && Array.isArray(promo.customer_ids) && promo.customer_ids.includes(customerId));
  }
  return true;
}

export function doesPromotionMatchProduct(promo: Promotion, product: Product): boolean {
  if (promo.scope_type === 'all') return true;
  if (promo.scope_type === 'products') {
    return Array.isArray(promo.product_ids) && promo.product_ids.includes(product.id);
  }
  if (promo.scope_type === 'categories') {
    return Array.isArray(promo.category_ids) && promo.category_ids.includes(product.category_id);
  }
  return false;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

interface CandidateLineDiscount {
  promo: Promotion;
  lineDiscounts: Map<string, { discount: number; freeUnits: number }>;
  totalDiscount: number;
  affectedProductIds: string[];
}

function computeCandidateForPromotion(
  promo: Promotion,
  items: CartItem[]
): CandidateLineDiscount | null {
  const eligible = items.filter((item) => doesPromotionMatchProduct(promo, item.product));
  if (eligible.length === 0) return null;

  const totalEligibleQty = eligible.reduce((sum, i) => sum + i.quantity, 0);
  const totalEligibleSubtotal = roundMoney(
    eligible.reduce((sum, i) => sum + i.product.sale_price * i.quantity, 0)
  );

  if (totalEligibleQty < Math.max(1, promo.min_qty || 1)) return null;
  if (promo.min_amount > 0 && totalEligibleSubtotal + 0.001 < promo.min_amount) return null;

  const lineDiscounts = new Map<string, { discount: number; freeUnits: number }>();
  let totalDiscount = 0;

  if (promo.promo_type === 'percentage') {
    const rate = Math.min(100, Math.max(0, promo.discount_value || 0)) / 100;
    for (const item of eligible) {
      const lineTotal = item.product.sale_price * item.quantity;
      const disc = roundMoney(lineTotal * rate);
      if (disc > 0) {
        lineDiscounts.set(item.product.id, { discount: disc, freeUnits: 0 });
        totalDiscount = roundMoney(totalDiscount + disc);
      }
    }
  } else if (
    promo.promo_type === 'promo_price' ||
    promo.promo_type === 'wholesale_price' ||
    promo.promo_type === 'retail_price'
  ) {
    const targetPrice = Math.max(0, promo.discount_value || 0);
    for (const item of eligible) {
      if (targetPrice < item.product.sale_price) {
        const disc = roundMoney((item.product.sale_price - targetPrice) * item.quantity);
        if (disc > 0) {
          lineDiscounts.set(item.product.id, { discount: disc, freeUnits: 0 });
          totalDiscount = roundMoney(totalDiscount + disc);
        }
      }
    }
  } else if (promo.promo_type === 'buy_x_get_y') {
    const buyQty = Math.max(1, Math.floor(promo.buy_qty || 2));
    const getQty = Math.max(1, Math.floor(promo.get_qty || 1));
    const bundleSize = buyQty + getQty;
    for (const item of eligible) {
      const freeUnits = Math.floor(item.quantity / bundleSize) * getQty;
      if (freeUnits > 0) {
        const disc = roundMoney(freeUnits * item.product.sale_price);
        lineDiscounts.set(item.product.id, { discount: disc, freeUnits });
        totalDiscount = roundMoney(totalDiscount + disc);
      }
    }
  } else if (promo.promo_type === 'fixed_amount') {
    const cap = Math.min(totalEligibleSubtotal, Math.max(0, promo.discount_value || 0));
    if (cap > 0 && totalEligibleSubtotal > 0) {
      let distributed = 0;
      eligible.forEach((item, idx) => {
        const lineTotal = item.product.sale_price * item.quantity;
        const share =
          idx === eligible.length - 1
            ? roundMoney(cap - distributed)
            : roundMoney((lineTotal / totalEligibleSubtotal) * cap);
        const safeShare = Math.min(lineTotal, Math.max(0, share));
        distributed = roundMoney(distributed + safeShare);
        if (safeShare > 0) {
          lineDiscounts.set(item.product.id, { discount: safeShare, freeUnits: 0 });
        }
      });
      totalDiscount = roundMoney(distributed);
    }
  }

  if (totalDiscount <= 0) return null;

  return {
    promo,
    lineDiscounts,
    totalDiscount,
    affectedProductIds: Array.from(lineDiscounts.keys()),
  };
}

/**
 * Évalue automatiquement toutes les promotions valides sur un panier donné
 * tout en empêchant les cumuls non autorisés (`stackable === false`).
 */
export function evaluateCartPromotions(params: {
  items: CartItem[];
  promotions: Promotion[];
  customerId?: string;
  now?: Date;
}): CartPromotionEvaluation {
  const { items, promotions, customerId, now = new Date() } = params;
  const lineResults: Record<string, LinePromotionResult> = {};

  for (const item of items) {
    const origLine = roundMoney(item.product.sale_price * item.quantity);
    lineResults[item.product.id] = {
      productId: item.product.id,
      originalUnitPrice: item.product.sale_price,
      effectiveUnitPrice: item.product.sale_price,
      quantity: item.quantity,
      originalLineTotal: origLine,
      lineDiscount: 0,
      finalLineTotal: origLine,
      appliedPromoNames: [],
      freeUnits: 0,
    };
  }

  const originalSubtotal = roundMoney(
    items.reduce((sum, i) => sum + i.product.sale_price * i.quantity, 0)
  );

  if (items.length === 0 || promotions.length === 0) {
    return {
      lineResults,
      originalSubtotal,
      totalPromoDiscount: 0,
      discountedSubtotal: originalSubtotal,
      appliedPromotions: [],
      blockedByStackingCount: 0,
    };
  }

  const candidates = promotions
    .filter((p) => isPromotionCurrentlyValid(p, now) && doesPromotionMatchCustomer(p, customerId))
    .map((p) => computeCandidateForPromotion(p, items))
    .filter((c): c is CandidateLineDiscount => c !== null)
    .sort((a, b) => {
      // Highest discount first; tie-break by priority (smaller number = higher priority)
      if (Math.abs(b.totalDiscount - a.totalDiscount) > 0.005) {
        return b.totalDiscount - a.totalDiscount;
      }
      return (a.promo.priority ?? 10) - (b.promo.priority ?? 10);
    });

  const nonStackableUsedProducts = new Set<string>();
  let globalExclusiveUsed = false;
  let blockedByStackingCount = 0;
  const appliedPromotions: AppliedPromotionSummary[] = [];

  for (const cand of candidates) {
    if (!cand.promo.stackable) {
      // If a global exclusive promotion was already applied, or every affected product already received a non-stackable promo
      if (globalExclusiveUsed) {
        blockedByStackingCount++;
        continue;
      }
      const availableProducts = cand.affectedProductIds.filter(
        (pid) => !nonStackableUsedProducts.has(pid) && lineResults[pid].finalLineTotal > 0
      );
      if (availableProducts.length === 0) {
        blockedByStackingCount++;
        continue;
      }
      if (cand.promo.scope_type === 'all') {
        globalExclusiveUsed = true;
      }
      let actualPromoDiscount = 0;
      const usedProductIds: string[] = [];
      for (const pid of availableProducts) {
        const entry = cand.lineDiscounts.get(pid);
        if (!entry) continue;
        const lr = lineResults[pid];
        const applied = roundMoney(Math.min(lr.finalLineTotal, entry.discount));
        if (applied > 0) {
          lr.lineDiscount = roundMoney(lr.lineDiscount + applied);
          lr.finalLineTotal = roundMoney(lr.originalLineTotal - lr.lineDiscount);
          lr.effectiveUnitPrice = roundMoney(lr.finalLineTotal / lr.quantity);
          lr.appliedPromoNames.push(cand.promo.name);
          lr.freeUnits += entry.freeUnits;
          nonStackableUsedProducts.add(pid);
          actualPromoDiscount = roundMoney(actualPromoDiscount + applied);
          usedProductIds.push(pid);
        }
      }
      if (actualPromoDiscount > 0) {
        appliedPromotions.push({
          promotion_id: cand.promo.id,
          name: cand.promo.name,
          promo_type: cand.promo.promo_type,
          discount_amount: actualPromoDiscount,
          affected_product_ids: usedProductIds,
        });
      }
    } else {
      // Stackable promotions can combine on remaining balance unless already applied on same product via identical promo
      let actualPromoDiscount = 0;
      const usedProductIds: string[] = [];
      for (const pid of cand.affectedProductIds) {
        const entry = cand.lineDiscounts.get(pid);
        if (!entry) continue;
        const lr = lineResults[pid];
        const applied = roundMoney(Math.min(lr.finalLineTotal, entry.discount));
        if (applied > 0) {
          lr.lineDiscount = roundMoney(lr.lineDiscount + applied);
          lr.finalLineTotal = roundMoney(lr.originalLineTotal - lr.lineDiscount);
          lr.effectiveUnitPrice = roundMoney(lr.finalLineTotal / lr.quantity);
          lr.appliedPromoNames.push(cand.promo.name);
          lr.freeUnits += entry.freeUnits;
          actualPromoDiscount = roundMoney(actualPromoDiscount + applied);
          usedProductIds.push(pid);
        }
      }
      if (actualPromoDiscount > 0) {
        appliedPromotions.push({
          promotion_id: cand.promo.id,
          name: cand.promo.name,
          promo_type: cand.promo.promo_type,
          discount_amount: actualPromoDiscount,
          affected_product_ids: usedProductIds,
        });
      }
    }
  }

  const totalPromoDiscount = roundMoney(
    Object.values(lineResults).reduce((sum, l) => sum + l.lineDiscount, 0)
  );
  const discountedSubtotal = roundMoney(Math.max(0, originalSubtotal - totalPromoDiscount));

  return {
    lineResults,
    originalSubtotal,
    totalPromoDiscount,
    discountedSubtotal,
    appliedPromotions,
    blockedByStackingCount,
  };
}
