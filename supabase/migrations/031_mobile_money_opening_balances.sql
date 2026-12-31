-- POS_TECH - Soldes initiaux et sens comptable des opérations mobile money

ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS mobile_money_opening_balances JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.mobile_money_transactions
  ADD COLUMN IF NOT EXISTS balance_direction TEXT
  CHECK (balance_direction IS NULL OR balance_direction IN ('in', 'out'));

