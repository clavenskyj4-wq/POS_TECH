-- POS_TECH — Migration 012 (Phase 1) : Sessions de caisse avancées & Journal d'audit immuable

-- ============================================================
-- 1. ENRICHISSEMENT DES CAISSES & TABLE DES SESSIONS DE CAISSE
-- ============================================================
ALTER TABLE public.cash_registers
  ADD COLUMN IF NOT EXISTS active_session_id UUID,
  ADD COLUMN IF NOT EXISTS opened_by_name TEXT,
  ADD COLUMN IF NOT EXISTS store_name TEXT DEFAULT 'Magasin principal';

CREATE TABLE IF NOT EXISTS public.cash_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  register_id UUID NOT NULL REFERENCES public.cash_registers(id) ON DELETE CASCADE,
  session_number TEXT NOT NULL,
  store_name TEXT NOT NULL DEFAULT 'Magasin principal',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  opened_by_name TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opening_balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
  closed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  closed_by_name TEXT,
  closed_at TIMESTAMPTZ,
  expected_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  actual_balance NUMERIC(12,2),
  variance_amount NUMERIC(12,2),
  variance_status TEXT CHECK (variance_status IN ('exact', 'surplus', 'shortage')),
  sales_cash_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_card_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_mobile_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_credit_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_count INTEGER NOT NULL DEFAULT 0,
  cash_in_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  cash_out_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  expenses_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  refunds_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  denomination_counts JSONB,
  closing_notes TEXT,
  authorized_by TEXT,
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, session_number)
);

ALTER TABLE public.cash_transactions
  ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_cash_sessions_tenant ON public.cash_sessions(tenant_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_cash_sessions_register ON public.cash_sessions(register_id, status);
CREATE INDEX IF NOT EXISTS idx_cash_tx_session ON public.cash_transactions(session_id, created_at DESC);

-- RLS Multi-Tenant sur cash_sessions
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cash_sessions_select ON public.cash_sessions;
CREATE POLICY cash_sessions_select ON public.cash_sessions
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS cash_sessions_insert ON public.cash_sessions;
CREATE POLICY cash_sessions_insert ON public.cash_sessions
  FOR INSERT
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'treasury.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell')
    ))
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS cash_sessions_update_open ON public.cash_sessions;
CREATE POLICY cash_sessions_update_open ON public.cash_sessions
  FOR UPDATE
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND status = 'open' AND is_locked = FALSE)
    OR public.is_super_admin()
  )
  WITH CHECK (
    tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin()
  );

-- Protection SQL : une session déjà clôturée / verrouillée ne peut jamais être modifiée ou supprimée
CREATE OR REPLACE FUNCTION public.prevent_closed_cash_session_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Suppression interdite : les sessions de caisse doivent être conservées pour l''audit.';
  END IF;
  IF OLD.status = 'closed' AND OLD.is_locked = TRUE THEN
    RAISE EXCEPTION 'Session clôturée verrouillée : aucune modification n''est autorisée.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lock_closed_cash_sessions ON public.cash_sessions;
CREATE TRIGGER trg_lock_closed_cash_sessions
  BEFORE UPDATE OR DELETE ON public.cash_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_closed_cash_session_mutation();

-- ============================================================
-- 2. JOURNAL D'AUDIT STRUCTURÉ & PROTECTION IMMUABLE
-- ============================================================
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS operation_type TEXT,
  ADD COLUMN IF NOT EXISTS entity_label TEXT,
  ADD COLUMN IF NOT EXISTS old_value TEXT,
  ADD COLUMN IF NOT EXISTS new_value TEXT,
  ADD COLUMN IF NOT EXISTS store_name TEXT DEFAULT 'Magasin principal';

CREATE INDEX IF NOT EXISTS idx_audit_logs_op_type ON public.audit_logs(tenant_id, operation_type, created_at DESC);

-- Ajouter la permission dédiée audit.view et l'attribuer aux rôles autorisés
INSERT INTO public.permissions (code, module, description)
VALUES (
  'audit.view',
  'Audit & Sécurité',
  'Consulter et filtrer le journal d''audit et de traçabilité'
)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE p.code = 'audit.view'
  AND r.code IN ('super_admin', 'tenant_admin', 'manager', 'accountant')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Durcissement RLS sur audit_logs : lecture autorisée, ajout uniquement (aucun UPDATE/DELETE)
DROP POLICY IF EXISTS audit_logs_tenant_isolation ON public.audit_logs;
DROP POLICY IF EXISTS audit_logs_select_authorized ON public.audit_logs;
DROP POLICY IF EXISTS audit_logs_insert_tenant ON public.audit_logs;

CREATE POLICY audit_logs_select_authorized ON public.audit_logs
  FOR SELECT
  USING (
    public.is_super_admin()
    OR (
      tenant_id IN (SELECT public.get_user_tenant_ids())
      AND (
        public.has_tenant_permission(tenant_id, 'audit.view')
        OR public.has_tenant_permission(tenant_id, 'users.manage')
        OR public.has_tenant_permission(tenant_id, 'settings.manage')
      )
    )
  );

CREATE POLICY audit_logs_insert_tenant ON public.audit_logs
  FOR INSERT
  WITH CHECK (
    tenant_id IN (SELECT public.get_user_tenant_ids())
    OR public.is_super_admin()
  );

-- Trigger PostgreSQL : interdit toute modification ou suppression sur audit_logs
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Journal d''audit protégé : aucune modification ni suppression n''est autorisée.';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_audit_logs ON public.audit_logs;
CREATE TRIGGER trg_immutable_audit_logs
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();
