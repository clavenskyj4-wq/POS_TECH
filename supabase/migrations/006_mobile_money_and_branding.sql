-- POS_TECH — Migration 006 : Module MonCash / NatCash, Frais dynamiques & Branding (Logo / Avatars)

-- 1. S'assurer que logo_url et avatar_url existent bien
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS logo_url TEXT;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS avatar_url TEXT;

-- 2. Configuration dynamique des frais MonCash / NatCash par entreprise
ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS mobile_money_fees JSONB;

-- 3. Table des transactions MonCash / NatCash
CREATE TABLE IF NOT EXISTS public.mobile_money_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  reference TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('moncash', 'natcash')),
  tx_type TEXT NOT NULL CHECK (tx_type IN ('deposit', 'withdrawal', 'transfer')),
  phone_number TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  fee NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (fee >= 0),
  total_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  cashier_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  cashier_name TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, reference)
);

CREATE INDEX IF NOT EXISTS idx_mobile_money_tx_tenant_date
  ON public.mobile_money_transactions(tenant_id, created_at DESC);

ALTER TABLE public.mobile_money_transactions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'mobile_money_transactions'
      AND policyname = 'mobile_money_transactions_tenant_isolation'
  ) THEN
    CREATE POLICY "mobile_money_transactions_tenant_isolation"
      ON public.mobile_money_transactions
      FOR ALL
      USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
      WITH CHECK (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.mobile_money_transactions TO authenticated;
