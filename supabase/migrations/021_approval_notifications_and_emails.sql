-- POS_TECH — Migration 021 :
-- Notifications d'approbation Super Admin, notifications utilisateur d'approbation active
-- et journal des e-mails professionnels POS_TECH

-- ============================================================
-- 1. COLONNES SUPPLÉMENTAIRES SUR PUBLIC.NOTIFICATIONS
-- ============================================================
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS target_tenant_id UUID,
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Permettre au Super Admin de consulter et marquer ses notifications globales
DROP POLICY IF EXISTS "notifications_super_admin_all" ON public.notifications;
CREATE POLICY "notifications_super_admin_all"
  ON public.notifications
  FOR ALL
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- ============================================================
-- 2. TABLE DES E-MAILS D'APPROBATION (BOÎTE D'ENVOI & HISTORIQUE)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.email_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL CHECK (notification_type IN ('approval_request', 'approval_active')),
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  html_body TEXT NOT NULL,
  text_body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('sent', 'queued', 'failed')),
  provider TEXT,
  error_message TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_notifications_tenant
  ON public.email_notifications (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_notifications_type
  ON public.email_notifications (notification_type, created_at DESC);

ALTER TABLE public.email_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "email_notifications_super_admin_all" ON public.email_notifications;
CREATE POLICY "email_notifications_super_admin_all"
  ON public.email_notifications
  FOR ALL
  TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS "email_notifications_tenant_select" ON public.email_notifications;
CREATE POLICY "email_notifications_tenant_select"
  ON public.email_notifications
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_users tu
      WHERE tu.tenant_id = email_notifications.tenant_id
        AND tu.user_id = auth.uid()
        AND tu.is_active = TRUE
    )
  );

DROP POLICY IF EXISTS "email_notifications_tenant_insert_request" ON public.email_notifications;
CREATE POLICY "email_notifications_tenant_insert_request"
  ON public.email_notifications
  FOR INSERT
  TO authenticated
  WITH CHECK (
    notification_type = 'approval_request'
    AND EXISTS (
      SELECT 1 FROM public.tenant_users tu
      WHERE tu.tenant_id = email_notifications.tenant_id
        AND tu.user_id = auth.uid()
        AND tu.is_active = TRUE
    )
  );

-- ============================================================
-- 3. RPC : CRÉER UNE NOTIFICATION D'APPROBATION POUR LE SUPER ADMIN
-- ============================================================
CREATE OR REPLACE FUNCTION public.notify_super_admin_approval_request(
  p_tenant_id UUID,
  p_plan TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sa_tenant_id CONSTANT UUID := '11111111-1111-4111-8111-111111111111';
  v_tenant RECORD;
  v_notif_id UUID := gen_random_uuid();
  v_plan_label TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  IF NOT public.is_super_admin() AND NOT EXISTS (
    SELECT 1 FROM public.tenant_users tu
    WHERE tu.tenant_id = p_tenant_id AND tu.user_id = auth.uid() AND tu.is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'Accès refusé à cette entreprise.';
  END IF;

  SELECT id, name, email, owner_name, requested_plan, license_key, city
  INTO v_tenant
  FROM public.tenants
  WHERE id = p_tenant_id
  LIMIT 1;

  IF v_tenant.id IS NULL THEN
    RAISE EXCEPTION 'Entreprise introuvable.';
  END IF;

  v_plan_label := upper(COALESCE(NULLIF(btrim(p_plan), ''), v_tenant.requested_plan, 'starter'));

  INSERT INTO public.notifications (
    id,
    tenant_id,
    title,
    message,
    severity,
    is_read,
    category,
    target_tenant_id,
    metadata,
    created_at
  ) VALUES (
    v_notif_id,
    v_sa_tenant_id,
    format('Demande d’approbation : %s', v_tenant.name),
    format(
      '%s (%s) demande l’activation du plan %s. Clé : %s.%s',
      COALESCE(v_tenant.owner_name, v_tenant.email),
      v_tenant.email,
      v_plan_label,
      v_tenant.license_key,
      CASE
        WHEN NULLIF(btrim(COALESCE(p_note, '')), '') IS NOT NULL
          THEN format(' Note : %s', btrim(p_note))
        ELSE ''
      END
    ),
    'warning',
    FALSE,
    'approval_request',
    v_tenant.id,
    jsonb_build_object(
      'target_tenant_id', v_tenant.id,
      'tenant_name', v_tenant.name,
      'requester_email', v_tenant.email,
      'owner_name', v_tenant.owner_name,
      'plan', lower(v_plan_label),
      'license_key', v_tenant.license_key,
      'city', v_tenant.city
    ),
    NOW()
  );

  RETURN v_notif_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.notify_super_admin_approval_request(UUID, TEXT, TEXT) TO authenticated;

-- ============================================================
-- 4. RPC : NOTIFIER L'UTILISATEUR QUE SON APPROBATION EST ACTIVE
-- ============================================================
CREATE OR REPLACE FUNCTION public.notify_tenant_approval_active(
  p_tenant_id UUID,
  p_plan TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sa_tenant_id CONSTANT UUID := '11111111-1111-4111-8111-111111111111';
  v_tenant RECORD;
  v_notif_id UUID := gen_random_uuid();
  v_plan_label TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin requis.';
  END IF;

  SELECT id, name, email, requested_plan, license_key
  INTO v_tenant
  FROM public.tenants
  WHERE id = p_tenant_id
  LIMIT 1;

  IF v_tenant.id IS NULL THEN
    RAISE EXCEPTION 'Entreprise introuvable.';
  END IF;

  v_plan_label := upper(COALESCE(NULLIF(btrim(p_plan), ''), v_tenant.requested_plan, 'starter'));

  -- Notification visible par le client dans son espace
  INSERT INTO public.notifications (
    id,
    tenant_id,
    title,
    message,
    severity,
    is_read,
    category,
    target_tenant_id,
    metadata,
    created_at
  ) VALUES (
    v_notif_id,
    v_tenant.id,
    'Approbation active — Espace POS_TECH activé',
    format(
      'Félicitations ! Votre approbation pour « %s » (Plan %s) est maintenant active. Vous avez accès à toutes vos fonctionnalités.',
      v_tenant.name,
      v_plan_label
    ),
    'success',
    FALSE,
    'approval_active',
    v_tenant.id,
    jsonb_build_object(
      'target_tenant_id', v_tenant.id,
      'tenant_name', v_tenant.name,
      'plan', lower(v_plan_label),
      'license_key', v_tenant.license_key
    ),
    NOW()
  );

  -- Marquer comme lues les anciennes notifications de demande pour ce tenant
  UPDATE public.notifications
  SET is_read = TRUE
  WHERE tenant_id = v_sa_tenant_id
    AND category = 'approval_request'
    AND target_tenant_id = v_tenant.id
    AND is_read = FALSE;

  RETURN v_notif_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.notify_tenant_approval_active(UUID, TEXT) TO authenticated;
