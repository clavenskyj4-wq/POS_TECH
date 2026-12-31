import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type {
  MobileMoneyProvider,
  MobileMoneyTxType,
  Payment,
  Quote,
  Sale,
  SaleItem,
  SinglePaymentMethod,
  CartItem,
} from '../types/database';

export interface ProductDraft {
  modalOpen: boolean;
  editingId: string | null;
  imageMode: 'file' | 'url' | 'search';
  form: {
    name: string;
    sku: string;
    barcode: string;
    category_id: string;
    purchase_price: string;
    sale_price: string;
    stock_qty: string;
    min_stock_threshold: string;
    unit: string;
    expiration_date: string;
    supplier_id: string;
    image_url: string;
    description: string;
  };
}

export interface PurchaseLineDraft {
  productId: string;
  quantity: number;
  unitCost: number;
  salePrice: number;
  batchNumber?: string;
  expirationDate?: string;
}

export interface PurchaseDraft {
  modalOpen: boolean;
  supplierId: string;
  lines: PurchaseLineDraft[];
  paidAmount: string;
  receiveNow: boolean;
  notes: string;
}

export interface CustomerDraft {
  modalOpen: boolean;
  editingId: string | null;
  form: {
    full_name: string;
    phone: string;
    email: string;
    address: string;
    notes: string;
    credit_authorized: boolean;
  };
}

export interface SupplierDraft {
  modalOpen: boolean;
  editingId: string | null;
  form: {
    name: string;
    contact_name: string;
    phone: string;
    email: string;
    address: string;
    notes: string;
  };
}

export interface CategoryDraft {
  modalOpen: boolean;
  editingId: string | null;
  form: {
    name: string;
    icon: string;
    color: string;
  };
}

export interface ExpenseDraft {
  modalOpen: boolean;
  form: {
    category: string;
    amount: string;
    payment_method: SinglePaymentMethod;
    description: string;
    expense_date: string;
  };
}

export interface UserDraft {
  modalOpen: boolean;
  editingId?: string | null;
  avatarMode?: 'file' | 'url';
  form: {
    full_name: string;
    username?: string;
    email: string;
    phone: string;
    role_id: string;
    avatar_url?: string;
    pin_code?: string;
  };
}

export interface MobileMoneyDraft {
  modalOpen: boolean;
  provider: MobileMoneyProvider;
  tx_type: MobileMoneyTxType;
  transfer_direction?: 'in' | 'out';
  phone_number: string;
  amount: string;
  useCustomFee: boolean;
  customFee: string;
  txDateTime: string;
  notes: string;
}

export interface TenantDraftStore {
  product?: ProductDraft;
  purchase?: PurchaseDraft;
  customer?: CustomerDraft;
  supplier?: SupplierDraft;
  category?: CategoryDraft;
  expense?: ExpenseDraft;
  user?: UserDraft;
  mobileMoney?: MobileMoneyDraft;
}

export interface ActiveSaleReceiptDraft {
  tenantId: string;
  sale: Sale;
  items: SaleItem[];
  payments: Payment[];
  minimized?: boolean;
}

interface DraftContextValue {
  drafts: TenantDraftStore;
  setDraft: <K extends keyof TenantDraftStore>(
    key: K,
    updater:
      | TenantDraftStore[K]
      | ((prev: TenantDraftStore[K] | undefined) => TenantDraftStore[K] | undefined)
  ) => void;
  clearDraft: (key: keyof TenantDraftStore) => void;
  activeSaleReceipt: ActiveSaleReceiptDraft | null;
  openSaleReceipt: (receipt: Omit<ActiveSaleReceiptDraft, 'minimized'>) => void;
  setReceiptMinimized: (minimized: boolean) => void;
  closeSaleReceipt: () => void;
  pendingPosQuote: Quote | null;
  setPendingPosQuote: (quote: Quote | null) => void;
  posCart: CartItem[];
  setPosCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
}

const DraftContext = createContext<DraftContextValue | null>(null);
const STORAGE_PREFIX = 'pos_tech_drafts_v1_';
const LEGACY_STORAGE_PREFIX = 'pos_pro_drafts_v1_';
const ACTIVE_RECEIPT_KEY = 'pos_tech_active_receipt_v1';
const POS_CART_STORAGE_PREFIX = 'pos_tech_pos_cart_v1_';

function loadDrafts(tenantId: string): TenantDraftStore {
  try {
    const raw =
      sessionStorage.getItem(`${STORAGE_PREFIX}${tenantId}`) ||
      sessionStorage.getItem(`${LEGACY_STORAGE_PREFIX}${tenantId}`);
    if (!raw) return {};
    return JSON.parse(raw) as TenantDraftStore;
  } catch {
    return {};
  }
}

function loadActiveReceipt(): ActiveSaleReceiptDraft | null {
  try {
    const raw = localStorage.getItem(ACTIVE_RECEIPT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveSaleReceiptDraft;
    if (!parsed?.sale?.id || !parsed?.tenantId) return null;
    return parsed;
  } catch {
    return null;
  }
}

function loadPosCart(tenantId: string): CartItem[] {
  try {
    const raw = sessionStorage.getItem(`${POS_CART_STORAGE_PREFIX}${tenantId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as CartItem[];
    return Array.isArray(parsed)
      ? parsed.filter(
          (item) =>
            item?.product?.id &&
            typeof item.product.name === 'string' &&
            Number.isSafeInteger(item.quantity) &&
            item.quantity > 0
        )
      : [];
  } catch {
    return [];
  }
}

export const DraftProvider: React.FC<{
  activeTenantId: string;
  children: React.ReactNode;
}> = ({ activeTenantId, children }) => {
  const [drafts, setDrafts] = useState<TenantDraftStore>(() => loadDrafts(activeTenantId));
  const [activeSaleReceipt, setActiveSaleReceipt] = useState<ActiveSaleReceiptDraft | null>(() =>
    loadActiveReceipt()
  );
  const [pendingPosQuote, setPendingPosQuote] = useState<Quote | null>(null);
  const [posCarts, setPosCarts] = useState<Record<string, CartItem[]>>(() => ({
    [activeTenantId]: loadPosCart(activeTenantId),
  }));
  const posCart = posCarts[activeTenantId] || [];

  useEffect(() => {
    if (!Object.prototype.hasOwnProperty.call(posCarts, activeTenantId)) {
      setPosCarts((prev) => ({
        ...prev,
        [activeTenantId]: loadPosCart(activeTenantId),
      }));
      return;
    }

    try {
      sessionStorage.setItem(`${POS_CART_STORAGE_PREFIX}${activeTenantId}`, JSON.stringify(posCart));
    } catch {
      // Ignore session storage quota errors.
    }
  }, [activeTenantId, posCart, posCarts]);

  const setPosCart = useCallback<React.Dispatch<React.SetStateAction<CartItem[]>>>(
    (updater) => {
      setPosCarts((prev) => {
        const currentCart = prev[activeTenantId] || [];
        const nextCart = typeof updater === 'function' ? updater(currentCart) : updater;
        return { ...prev, [activeTenantId]: nextCart };
      });
    },
    [activeTenantId]
  );

  useEffect(() => {
    setDrafts(loadDrafts(activeTenantId));
    setPendingPosQuote(null);
  }, [activeTenantId]);

  const persist = useCallback(
    (next: TenantDraftStore) => {
      try {
        sessionStorage.setItem(`${STORAGE_PREFIX}${activeTenantId}`, JSON.stringify(next));
      } catch {
        // Ignore quota errors (e.g., very large base64 images)
      }
    },
    [activeTenantId]
  );

  const setDraft = useCallback<DraftContextValue['setDraft']>(
    (key, updater) => {
      setDrafts((prev) => {
        const nextVal =
          typeof updater === 'function'
            ? (updater as (p: TenantDraftStore[typeof key] | undefined) => TenantDraftStore[typeof key] | undefined)(
                prev[key]
              )
            : updater;
        const nextStore: TenantDraftStore = { ...prev };
        if (nextVal === undefined) {
          delete nextStore[key];
        } else {
          nextStore[key] = nextVal;
        }
        persist(nextStore);
        return nextStore;
      });
    },
    [persist]
  );

  const clearDraft = useCallback(
    (key: keyof TenantDraftStore) => {
      setDrafts((prev) => {
        const nextStore = { ...prev };
        delete nextStore[key];
        persist(nextStore);
        return nextStore;
      });
    },
    [persist]
  );

  const openSaleReceipt = useCallback((receipt: Omit<ActiveSaleReceiptDraft, 'minimized'>) => {
    const next: ActiveSaleReceiptDraft = { ...receipt, minimized: false };
    setActiveSaleReceipt(next);
    try {
      localStorage.setItem(ACTIVE_RECEIPT_KEY, JSON.stringify(next));
    } catch {
      // Ignorer erreurs quota
    }
  }, []);

  const setReceiptMinimized = useCallback((minimized: boolean) => {
    setActiveSaleReceipt((prev) => {
      if (!prev) return null;
      const next: ActiveSaleReceiptDraft = { ...prev, minimized };
      try {
        localStorage.setItem(ACTIVE_RECEIPT_KEY, JSON.stringify(next));
      } catch {
        // Ignorer erreurs quota
      }
      return next;
    });
  }, []);

  const closeSaleReceipt = useCallback(() => {
    setActiveSaleReceipt(null);
    localStorage.removeItem(ACTIVE_RECEIPT_KEY);
  }, []);

  return (
    <DraftContext.Provider
      value={{
        drafts,
        setDraft,
        clearDraft,
        activeSaleReceipt,
        openSaleReceipt,
        setReceiptMinimized,
        closeSaleReceipt,
        pendingPosQuote,
        setPendingPosQuote,
        posCart,
        setPosCart,
      }}
    >
      {children}
    </DraftContext.Provider>
  );
};

export function useDrafts() {
  const ctx = useContext(DraftContext);
  if (!ctx) throw new Error('useDrafts must be used within DraftProvider');
  return ctx;
}
