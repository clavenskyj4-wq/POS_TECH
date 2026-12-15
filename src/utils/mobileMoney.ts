import type {
  MobileMoneyFeeConfig,
  MobileMoneyFeeRule,
  MobileMoneyProvider,
  MobileMoneyTxType,
} from '../types/database';

export const MOBILE_MONEY_PROVIDER_LABELS: Record<MobileMoneyProvider, string> = {
  moncash: 'MonCash',
  natcash: 'NatCash',
};

export const MOBILE_MONEY_TX_LABELS: Record<MobileMoneyTxType, string> = {
  deposit: 'Dépôt',
  withdrawal: 'Retrait',
  transfer: 'Transfert',
};

export const DEFAULT_MOBILE_MONEY_FEES: MobileMoneyFeeConfig = {
  moncash: {
    deposit: {
      mode: 'fixed',
      fixedFee: 0,
      percentRate: 0,
      minFee: 0,
      tiers: [{ id: 'mc-dep-1', minAmount: 1, maxAmount: 100000, fee: 0 }],
    },
    withdrawal: {
      mode: 'tiers',
      fixedFee: 50,
      percentRate: 2.5,
      minFee: 15,
      tiers: [
        { id: 'mc-wd-1', minAmount: 1, maxAmount: 500, fee: 20 },
        { id: 'mc-wd-2', minAmount: 501, maxAmount: 2500, fee: 50 },
        { id: 'mc-wd-3', minAmount: 2501, maxAmount: 10000, fee: 125 },
        { id: 'mc-wd-4', minAmount: 10001, maxAmount: 50000, fee: 250 },
      ],
    },
    transfer: {
      mode: 'percent',
      fixedFee: 25,
      percentRate: 1.5,
      minFee: 15,
      tiers: [
        { id: 'mc-tr-1', minAmount: 1, maxAmount: 2500, fee: 25 },
        { id: 'mc-tr-2', minAmount: 2501, maxAmount: 25000, fee: 75 },
      ],
    },
  },
  natcash: {
    deposit: {
      mode: 'fixed',
      fixedFee: 0,
      percentRate: 0,
      minFee: 0,
      tiers: [{ id: 'nc-dep-1', minAmount: 1, maxAmount: 100000, fee: 0 }],
    },
    withdrawal: {
      mode: 'tiers',
      fixedFee: 45,
      percentRate: 2.0,
      minFee: 15,
      tiers: [
        { id: 'nc-wd-1', minAmount: 1, maxAmount: 500, fee: 15 },
        { id: 'nc-wd-2', minAmount: 501, maxAmount: 2500, fee: 45 },
        { id: 'nc-wd-3', minAmount: 2501, maxAmount: 10000, fee: 110 },
        { id: 'nc-wd-4', minAmount: 10001, maxAmount: 50000, fee: 225 },
      ],
    },
    transfer: {
      mode: 'percent',
      fixedFee: 20,
      percentRate: 1.25,
      minFee: 10,
      tiers: [
        { id: 'nc-tr-1', minAmount: 1, maxAmount: 2500, fee: 20 },
        { id: 'nc-tr-2', minAmount: 2501, maxAmount: 25000, fee: 65 },
      ],
    },
  },
};

function cloneRule(rule: MobileMoneyFeeRule): MobileMoneyFeeRule {
  return {
    mode: rule.mode,
    fixedFee: Number(rule.fixedFee) || 0,
    percentRate: Number(rule.percentRate) || 0,
    minFee: Number(rule.minFee) || 0,
    tiers: Array.isArray(rule.tiers)
      ? rule.tiers.map((t) => ({
          id: t.id,
          minAmount: Number(t.minAmount) || 0,
          maxAmount: Number(t.maxAmount) || 0,
          fee: Number(t.fee) || 0,
        }))
      : [],
  };
}

export function mergeMobileMoneyFees(
  cfg?: Partial<MobileMoneyFeeConfig> | null
): MobileMoneyFeeConfig {
  return {
    moncash: {
      deposit: cloneRule(cfg?.moncash?.deposit || DEFAULT_MOBILE_MONEY_FEES.moncash.deposit),
      withdrawal: cloneRule(cfg?.moncash?.withdrawal || DEFAULT_MOBILE_MONEY_FEES.moncash.withdrawal),
      transfer: cloneRule(cfg?.moncash?.transfer || DEFAULT_MOBILE_MONEY_FEES.moncash.transfer),
    },
    natcash: {
      deposit: cloneRule(cfg?.natcash?.deposit || DEFAULT_MOBILE_MONEY_FEES.natcash.deposit),
      withdrawal: cloneRule(cfg?.natcash?.withdrawal || DEFAULT_MOBILE_MONEY_FEES.natcash.withdrawal),
      transfer: cloneRule(cfg?.natcash?.transfer || DEFAULT_MOBILE_MONEY_FEES.natcash.transfer),
    },
  };
}

export function computeMobileMoneyFee(
  config: MobileMoneyFeeConfig | undefined | null,
  provider: MobileMoneyProvider,
  txType: MobileMoneyTxType,
  amount: number
): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const merged = mergeMobileMoneyFees(config);
  const rule = merged[provider]?.[txType];
  if (!rule) return 0;

  if (rule.mode === 'fixed') {
    return Math.max(0, Math.round((rule.fixedFee || 0) * 100) / 100);
  }

  if (rule.mode === 'percent') {
    const raw = (amount * (rule.percentRate || 0)) / 100;
    const minVal = rule.minFee || 0;
    const result = raw > 0 ? Math.max(minVal, raw) : 0;
    return Math.round(result * 100) / 100;
  }

  // mode === 'tiers'
  const sortedTiers = [...(rule.tiers || [])].sort((a, b) => a.minAmount - b.minAmount);
  if (sortedTiers.length === 0) return 0;

  const exactMatch = sortedTiers.find(
    (t) => amount >= t.minAmount && (t.maxAmount <= 0 || amount <= t.maxAmount)
  );
  if (exactMatch) {
    return Math.max(0, Math.round(exactMatch.fee * 100) / 100);
  }

  const lastTier = sortedTiers[sortedTiers.length - 1];
  if (amount > lastTier.maxAmount && lastTier.maxAmount > 0) {
    return Math.max(0, Math.round(lastTier.fee * 100) / 100);
  }

  return 0;
}

export function describeMobileMoneyRule(rule: MobileMoneyFeeRule, currencySymbol = 'G'): string {
  if (rule.mode === 'fixed') {
    return rule.fixedFee <= 0 ? 'Sans frais (0)' : `Fixe : ${rule.fixedFee} ${currencySymbol}`;
  }
  if (rule.mode === 'percent') {
    const minNote = rule.minFee && rule.minFee > 0 ? ` (min ${rule.minFee} ${currencySymbol})` : '';
    return `${rule.percentRate}%${minNote}`;
  }
  return `${rule.tiers.length} palier(s) configuré(s)`;
}
