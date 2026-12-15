-- POS_TECH — Migration 016 (Phases 6 & 7) :
-- Phase 6 : Verrouillage PIN terminal, Paramètres sécurité multi-devises & Journalisation
-- Phase 7 : Taux de change multi-devises & Facturation SaaS Super Admin

-- ============================================================
-- 1. ENRICHISSEMENT DES PARAMÈTRES ENTREPRISE (DEVISES & PIN)
-- ============================================================
ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS exchange_rates JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS pos_pin_lock_enabled BOOLEAN NOT NULL DEFAULT true;

-- ============================================================
-- 2. FACTURATION SAAS SUPER ADMIN (ABONNEMENTS & LICENCES)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.saas_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL UNIQUE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  tenant_name TEXT NOT NULL,
  plan TEXT NOT NULL,
  billing_cycle TEXT NOT NULL DEFAULT 'annual'
    CHECK (billing_cycle IN ('monthly', 'annual', 'setup')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'paid'
    CHECK (status IN ('paid', 'pending', 'overdue', 'cancelled')),
  payment_method TEXT NOT NULL DEFAULT 'mobile_money',
  payment_reference TEXT,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  paid_at TIMESTAMPTZ,
  notes TEXT,
  issued_by TEXT NOT NULL DEFAULT 'Super Admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_saas_invoices_tenant ON public.saas_invoices(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_saas_invoices_status ON public.saas_invoices(status, created_at DESC);

ALTER TABLE public.saas_invoices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS saas_invoices_select ON public.saas_invoices;
CREATE POLICY saas_invoices_select ON public.saas_invoices
  FOR SELECT
  USING (
    public.is_super_admin() OR
    tenant_id IN (SELECT public.get_user_tenant_ids())
  );

DROP POLICY IF EXISTS saas_invoices_write ON public.saas_invoices;
CREATE POLICY saas_invoices_write ON public.saas_invoices
  FOR ALL
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());
