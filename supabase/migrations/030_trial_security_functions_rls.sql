-- ============================================================================
-- POS_TECH — Migration 030 : RLS stricte, Triggers immuables & RPC atomiques
-- du module de sécurité et gestion des essais gratuits
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ACTIVATION RLS SUR TOUTES LES NOUVELLES TABLES
-- ----------------------------------------------------------------------------
ALTER TABLE public.trial_identity_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_eligibility ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_alert_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_otp_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_disputes ENABLE ROW LEVEL SECURITY;

-- Registre central d'identités : invisible aux clients normaux, lecture Super Admin
DROP POLICY IF EXISTS "trial_registry_super_admin_select" ON public.trial_identity_registry;
CREATE POLICY "trial_registry_super_admin_select" ON public.trial_identity_registry
  FOR SELECT TO authenticated
  USING (public.is_super_admin());

-- Éligibilité : lecture Super Admin complète (les tenants passent par RPC filtrée)
DROP POLICY IF EXISTS "trial_eligibility_super_admin_select" ON public.trial_eligibility;
CREATE POLICY "trial_eligibility_super_admin_select" ON public.trial_eligibility
  FOR SELECT TO authenticated
  USING (public.is_super_admin());

-- Historique : Super Admin tout, tenant voit uniquement son historique propre
DROP POLICY IF EXISTS "trial_history_select" ON public.trial_history;
CREATE POLICY "trial_history_select" ON public.trial_history
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR (tenant_id IS NOT NULL AND tenant_id IN (SELECT public.get_user_tenant_ids()))
  );

-- Journal des événements de sécurité : Super Admin uniquement
DROP POLICY IF EXISTS "trial_security_events_super_admin_select" ON public.trial_security_events;
CREATE POLICY "trial_security_events_super_admin_select" ON public.trial_security_events
  FOR SELECT TO authenticated
  USING (public.is_super_admin());

-- Alertes envoyées : Super Admin et membres actifs du tenant concerné
DROP POLICY IF EXISTS "trial_alert_dispatches_select" ON public.trial_alert_dispatches;
CREATE POLICY "trial_alert_dispatches_select" ON public.trial_alert_dispatches
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR tenant_id IN (SELECT public.get_user_tenant_ids())
  );

-- Contestations : Super Admin tout, utilisateur voit ses propres demandes
DROP POLICY IF EXISTS "trial_disputes_select" ON public.trial_disputes;
CREATE POLICY "trial_disputes_select" ON public.trial_disputes
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR user_id = auth.uid()
    OR (tenant_id IS NOT NULL AND tenant_id IN (SELECT public.get_user_tenant_ids()))
  );

-- Rate limits & OTP : aucune lecture directe côté client (serveur / SECURITY DEFINER uniquement)
DROP POLICY IF EXISTS "trial_rate_limits_deny_all" ON public.trial_rate_limits;
CREATE POLICY "trial_rate_limits_deny_all" ON public.trial_rate_limits
  FOR ALL TO authenticated
  USING (FALSE) WITH CHECK (FALSE);

DROP POLICY IF EXISTS "trial_otp_deny_all" ON public.trial_otp_verifications;
CREATE POLICY "trial_otp_deny_all" ON public.trial_otp_verifications
  FOR ALL TO authenticated
  USING (FALSE) WITH CHECK (FALSE);

-- ----------------------------------------------------------------------------
-- 2. TRIGGER D'IMMUABILITÉ SUR TRIAL_SECURITY_EVENTS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_trial_security_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Le journal de sécurité des essais gratuits est immuable (UPDATE interdit).';
  END IF;
  IF TG_OP = 'DELETE' AND current_setting('app.trial_purge_mode', TRUE) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Suppression manuelle interdite dans le journal de sécurité des essais gratuits.';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_trial_security_events_immutable ON public.trial_security_events;
CREATE TRIGGER trg_trial_security_events_immutable
  BEFORE UPDATE OR DELETE ON public.trial_security_events
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_trial_security_event_mutation();

-- ----------------------------------------------------------------------------
-- 3. RENFORCEMENT DE LA PROTECTION DES ABONNEMENTS (ANTI-MODIFICATION COMPTEUR)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_subscription_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_setting('app.trial_server_rpc', TRUE) = 'on' THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
    -- Autorise uniquement le changement de formule souhaitée tant que pending_approval
    IF OLD.status = 'pending_approval'
       AND NEW.status = 'pending_approval'
       AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
       AND NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at
       AND NEW.trial_ends_at IS NOT DISTINCT FROM OLD.trial_ends_at
       AND NEW.initial_trial_seconds IS NOT DISTINCT FROM OLD.initial_trial_seconds THEN
      RETURN NEW;
    END IF;

    IF NEW.plan IS DISTINCT FROM OLD.plan
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
       OR NEW.initial_trial_seconds IS DISTINCT FROM OLD.initial_trial_seconds
       OR NEW.max_users IS DISTINCT FROM OLD.max_users
       OR NEW.max_products IS DISTINCT FROM OLD.max_products
       OR NEW.max_stores IS DISTINCT FROM OLD.max_stores
       OR NEW.monthly_price IS DISTINCT FROM OLD.monthly_price THEN
      RAISE EXCEPTION 'Modification directe des paramètres d’abonnement ou de période d’essai non autorisée.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. HELPER DE PERMISSION SUPER ADMIN + TRIAL.OVERRIDE
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_trial_override_permission()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_super_admin()
    AND (
      EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.is_platform_super_admin = TRUE
      )
      OR EXISTS (
        SELECT 1
        FROM public.tenant_users tu
        JOIN public.role_permissions rp ON rp.role_id = tu.role_id
        JOIN public.permissions perm ON perm.id = rp.permission_id
        WHERE tu.user_id = auth.uid()
          AND tu.is_active = TRUE
          AND perm.code = 'trial.override'
      )
    );
$$;

-- Helper de normalisation texte/nom côté SQL (sans exposer les secrets HMAC)
CREATE OR REPLACE FUNCTION public.normalize_trial_text(p_value TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT lower(regexp_replace(btrim(COALESCE(p_value, '')), '\s+', ' ', 'g'));
$$;

-- Helper interne de hash de repli si appelé directement sans Edge Function
-- (Note : en production, les Edge Functions fournissent des empreintes HMAC-SHA256
--  calculées avec TRIAL_FINGERPRINT_SECRET.)
CREATE OR REPLACE FUNCTION public.internal_trial_sha256(p_value TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT encode(digest(COALESCE(p_value, ''), 'sha256'), 'hex');
$$;

-- ----------------------------------------------------------------------------
-- 5. MISE À JOUR DE IS_TENANT_SUBSCRIPTION_ACTIVE
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_tenant_subscription_active(p_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_super_admin()
    OR EXISTS (
      SELECT 1
      FROM public.tenants t
      JOIN public.subscriptions s ON s.tenant_id = t.id
      WHERE t.id = p_tenant_id
        AND t.deleted_at IS NULL
        AND t.status IN ('active', 'trial')
        AND (
          s.status IN ('active', 'converted_to_paid')
          OR (
            s.status = 'trialing'
            AND COALESCE(s.trial_ends_at, s.expires_at) > NOW()
          )
        )
    );
$$;

-- ----------------------------------------------------------------------------
-- 6. RPC ATOMIQUE : ÉVALUATION, VERROUILLAGE CONCURRENT & ACTIVATION D'ESSAI
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.evaluate_and_activate_trial(
  p_idempotency_key TEXT,
  p_name TEXT,
  p_business_type TEXT DEFAULT 'Commerce général',
  p_email TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL,
  p_city TEXT DEFAULT 'Port-au-Prince',
  p_address TEXT DEFAULT NULL,
  p_currency TEXT DEFAULT 'HTG',
  p_currency_symbol TEXT DEFAULT 'G',
  p_tax_rate NUMERIC DEFAULT 10.00,
  p_tax_id TEXT DEFAULT NULL,
  p_registration_number TEXT DEFAULT NULL,
  p_email_hash TEXT DEFAULT NULL,
  p_phone_hash TEXT DEFAULT NULL,
  p_tax_id_hash TEXT DEFAULT NULL,
  p_reg_number_hash TEXT DEFAULT NULL,
  p_ip_hash TEXT DEFAULT NULL,
  p_device_hash TEXT DEFAULT NULL,
  p_name_city_hash TEXT DEFAULT NULL,
  p_phone_verified BOOLEAN DEFAULT FALSE,
  p_email_verified BOOLEAN DEFAULT FALSE,
  p_captcha_passed BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_is_super BOOLEAN := public.is_super_admin();
  v_clean_email TEXT := lower(btrim(COALESCE(p_email, '')));
  v_clean_name TEXT := btrim(COALESCE(p_name, ''));
  v_norm_name TEXT := public.normalize_trial_text(p_name);
  v_clean_phone TEXT := regexp_replace(COALESCE(p_phone, ''), '[^\d+]', '', 'g');
  v_clean_tax_id TEXT := upper(regexp_replace(COALESCE(p_tax_id, ''), '[^A-Za-z0-9]', '', 'g'));
  v_clean_reg_num TEXT := upper(regexp_replace(COALESCE(p_registration_number, ''), '[^A-Za-z0-9]', '', 'g'));
  v_idem TEXT := COALESCE(NULLIF(btrim(p_idempotency_key), ''), gen_random_uuid()::TEXT);

  -- Empreintes (fournies en HMAC-SHA256 par l'Edge Function ou repli SHA-256 interne)
  v_email_h TEXT;
  v_phone_h TEXT;
  v_tax_h TEXT;
  v_reg_h TEXT;
  v_ip_h TEXT := NULLIF(btrim(COALESCE(p_ip_hash, '')), '');
  v_device_h TEXT := NULLIF(btrim(COALESCE(p_device_hash, '')), '');
  v_name_city_h TEXT;

  v_existing_elig RECORD;
  v_trial_cfg RECORD;
  v_trial_days INTEGER := 7;
  v_initial_seconds INTEGER := 604800;
  v_max_users INTEGER := 5;
  v_max_products INTEGER := 2000;
  v_max_stores INTEGER := 1;
  v_trial_enabled BOOLEAN := TRUE;

  v_risk_score INTEGER := 0;
  v_risk_level TEXT := 'low';
  v_status TEXT := 'trial_active';
  v_tenant_status TEXT := 'trial';
  v_sub_status TEXT := 'trialing';
  v_requires_captcha BOOLEAN := FALSE;
  v_reasons JSONB := '[]'::jsonb;
  v_strong_duplicate BOOLEAN := FALSE;
  v_ip_recent_count INTEGER := 0;
  v_device_recent_count INTEGER := 0;
  v_name_city_match BOOLEAN := FALSE;
  v_owner_prior_trial BOOLEAN := FALSE;

  v_now TIMESTAMPTZ := NOW();
  v_trial_end TIMESTAMPTZ;
  v_tenant_id UUID;
  v_admin_role_id UUID;
  v_slug TEXT;
  v_license TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  IF v_clean_name = '' THEN
    RAISE EXCEPTION 'Le nom de l''entreprise est obligatoire.';
  END IF;

  IF v_clean_email = '' OR v_clean_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Une adresse e-mail valide est obligatoire pour demander un essai gratuit.';
  END IF;

  -- Idempotence : si cette clé a déjà été traitée, retourner le résultat existant
  SELECT tenant_id, status, risk_level, risk_score, requires_captcha
  INTO v_existing_elig
  FROM public.trial_eligibility
  WHERE idempotency_key = v_idem
  LIMIT 1;

  IF v_existing_elig.tenant_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', TRUE,
      'idempotent_replay', TRUE,
      'tenant_id', v_existing_elig.tenant_id,
      'status', v_existing_elig.status,
      'risk_level', v_existing_elig.risk_level,
      'requires_captcha', v_existing_elig.requires_captcha
    );
  END IF;

  -- Charger la configuration indépendante de l'essai gratuit
  SELECT
    COALESCE(enabled, TRUE) AS enabled,
    GREATEST(1, LEAST(90, COALESCE(trial_days, 7))) AS trial_days,
    COALESCE(max_users, 5) AS max_users,
    COALESCE(max_products, 2000) AS max_products,
    COALESCE(max_stores, 1) AS max_stores
  INTO v_trial_cfg
  FROM public.saas_trial_config
  WHERE id = 'default'
  LIMIT 1;

  v_trial_enabled := COALESCE(v_trial_cfg.enabled, TRUE);
  v_trial_days := COALESCE(v_trial_cfg.trial_days, 7);
  v_max_users := COALESCE(v_trial_cfg.max_users, 5);
  v_max_products := COALESCE(v_trial_cfg.max_products, 2000);
  v_max_stores := COALESCE(v_trial_cfg.max_stores, 1);
  v_initial_seconds := v_trial_days * 86400;

  IF NOT v_trial_enabled AND NOT v_is_super THEN
    RAISE EXCEPTION 'L''essai gratuit indépendant est actuellement désactivé par l''administrateur.';
  END IF;

  -- Calculer ou valider les empreintes normalisées
  v_email_h := COALESCE(NULLIF(btrim(p_email_hash), ''), public.internal_trial_sha256('email:' || v_clean_email));
  v_phone_h := CASE
    WHEN v_clean_phone <> '' THEN COALESCE(NULLIF(btrim(p_phone_hash), ''), public.internal_trial_sha256('phone:' || v_clean_phone))
    ELSE NULL
  END;
  v_tax_h := CASE
    WHEN v_clean_tax_id <> '' THEN COALESCE(NULLIF(btrim(p_tax_id_hash), ''), public.internal_trial_sha256('tax:' || v_clean_tax_id))
    ELSE NULL
  END;
  v_reg_h := CASE
    WHEN v_clean_reg_num <> '' THEN COALESCE(NULLIF(btrim(p_reg_number_hash), ''), public.internal_trial_sha256('reg:' || v_clean_reg_num))
    ELSE NULL
  END;
  v_name_city_h := COALESCE(
    NULLIF(btrim(p_name_city_hash), ''),
    public.internal_trial_sha256('nc:' || v_norm_name || '|' || public.normalize_trial_text(p_city))
  );

  -- Verrous transactionnels atomiques (protection contre les demandes simultanées)
  PERFORM pg_advisory_xact_lock(hashtext('trial_user:' || v_user_id::TEXT));
  PERFORM pg_advisory_xact_lock(hashtext('trial_email:' || v_email_h));
  IF v_phone_h IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('trial_phone:' || v_phone_h));
  END IF;
  IF v_tax_h IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('trial_tax:' || v_tax_h));
  END IF;
  IF v_reg_h IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('trial_reg:' || v_reg_h));
  END IF;

  -- Évaluation multicritère du risque (sauf Super Admin)
  IF NOT v_is_super THEN
    -- 1. Propriétaire ayant déjà consommé un essai (survit à la suppression logique)
    SELECT EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'owner_user_id'
        AND r.identity_hash = public.internal_trial_sha256('owner:' || v_user_id::TEXT)
        AND r.trial_consumed = TRUE
    ) OR EXISTS (
      SELECT 1 FROM public.trial_history h
      JOIN public.tenant_users tu ON tu.tenant_id = h.tenant_id
      WHERE tu.user_id = v_user_id AND h.is_exception = FALSE
    ) INTO v_owner_prior_trial;

    IF v_owner_prior_trial THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 65;
      v_reasons := v_reasons || jsonb_build_array('prior_trial_owner_account');
    END IF;

    -- 2. E-mail normalisé déjà utilisé pour un essai
    IF EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'email_hmac'
        AND r.identity_hash = v_email_h
        AND r.trial_consumed = TRUE
    ) THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 60;
      v_reasons := v_reasons || jsonb_build_array('duplicate_verified_email');
    END IF;

    -- 3. Téléphone vérifié déjà utilisé pour un essai
    IF v_phone_h IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'phone_hmac'
        AND r.identity_hash = v_phone_h
        AND r.trial_consumed = TRUE
    ) THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 55;
      v_reasons := v_reasons || jsonb_build_array('duplicate_phone_number');
    END IF;

    -- 4. Identifiant fiscal déjà enregistré
    IF v_tax_h IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'tax_id_hmac'
        AND r.identity_hash = v_tax_h
        AND r.trial_consumed = TRUE
    ) THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 70;
      v_reasons := v_reasons || jsonb_build_array('duplicate_tax_id');
    END IF;

    -- 5. Numéro d'enregistrement commercial déjà enregistré
    IF v_reg_h IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'reg_number_hmac'
        AND r.identity_hash = v_reg_h
        AND r.trial_consumed = TRUE
    ) THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 70;
      v_reasons := v_reasons || jsonb_build_array('duplicate_registration_number');
    END IF;

    -- 6. Signaux faibles (JAMAIS de blocage automatique seul sur IP, appareil ou nom similaire)
    IF v_ip_h IS NOT NULL THEN
      SELECT COUNT(*)::INTEGER INTO v_ip_recent_count
      FROM public.trial_identity_registry r
      WHERE r.identity_type = 'ip_hmac'
        AND r.identity_hash = v_ip_h
        AND r.last_seen_at >= v_now - INTERVAL '24 hours';

      IF v_ip_recent_count >= 3 THEN
        v_risk_score := v_risk_score + 20;
        v_requires_captcha := TRUE;
        v_reasons := v_reasons || jsonb_build_array('high_ip_velocity_24h');
      ELSIF v_ip_recent_count >= 1 THEN
        v_risk_score := v_risk_score + 8;
        v_reasons := v_reasons || jsonb_build_array('shared_ip_signal');
      END IF;
    END IF;

    IF v_device_h IS NOT NULL THEN
      SELECT COUNT(*)::INTEGER INTO v_device_recent_count
      FROM public.trial_identity_registry r
      WHERE r.identity_type = 'device_hmac'
        AND r.identity_hash = v_device_h
        AND r.trial_consumed = TRUE;

      IF v_device_recent_count >= 2 THEN
        v_risk_score := v_risk_score + 20;
        v_reasons := v_reasons || jsonb_build_array('shared_device_multiple_trials');
      ELSIF v_device_recent_count = 1 THEN
        v_risk_score := v_risk_score + 10;
        v_reasons := v_reasons || jsonb_build_array('shared_device_signal');
      END IF;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'business_name_city_hmac'
        AND r.identity_hash = v_name_city_h
        AND r.trial_consumed = TRUE
    ) INTO v_name_city_match;

    IF v_name_city_match THEN
      v_risk_score := v_risk_score + 18;
      v_reasons := v_reasons || jsonb_build_array('similar_business_name_city');
    END IF;

    -- Téléphone non vérifié par OTP → vérification supplémentaire requise (sans blocage fort)
    IF NOT COALESCE(p_phone_verified, FALSE) AND v_phone_h IS NOT NULL THEN
      v_risk_score := v_risk_score + 15;
      v_reasons := v_reasons || jsonb_build_array('phone_otp_unverified');
    END IF;

    v_risk_score := LEAST(100, GREATEST(0, v_risk_score));

    -- Détermination stricte du niveau de risque :
    -- Un seul signal faible (IP/appareil/nom) reste 'low' (<30) ou 'medium' (<60) si cumulé.
    IF v_strong_duplicate OR v_risk_score >= 60 THEN
      v_risk_level := 'high';
      v_status := 'under_review';
      v_tenant_status := 'under_review';
      v_sub_status := 'under_review';
    ELSIF v_risk_score >= 30 THEN
      v_risk_level := 'medium';
      v_status := 'pending_verification';
      v_tenant_status := 'pending_verification';
      v_sub_status := 'pending_verification';
      v_requires_captcha := TRUE;
    ELSE
      v_risk_level := 'low';
      v_status := 'trial_active';
      v_tenant_status := 'trial';
      v_sub_status := 'trialing';
    END IF;
  ELSE
    v_risk_level := 'low';
    v_risk_score := 0;
    v_status := 'trial_active';
    v_tenant_status := 'active';
    v_sub_status := 'active';
  END IF;

  -- Profil propriétaire garanti
  INSERT INTO public.profiles (id, full_name, email)
  SELECT
    u.id,
    COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
    COALESCE(u.email, v_clean_email)
  FROM auth.users u
  WHERE u.id = v_user_id
  ON CONFLICT (id) DO NOTHING;

  v_trial_end := v_now + make_interval(secs => v_initial_seconds);
  v_slug := regexp_replace(lower(v_clean_name), '[^a-z0-9]+', '-', 'g') || '-' || floor(100 + random() * 899)::TEXT;
  v_license := 'POSTECH-TRIAL-' || to_char(v_now, 'YYYY') || '-' || floor(1000 + random() * 8999)::TEXT;

  PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

  INSERT INTO public.tenants (
    name, slug, business_type, email, phone, city, address,
    tax_id, registration_number, normalized_name,
    phone_verified_at, email_verified_at,
    status, license_key, owner_user_id, requested_plan
  ) VALUES (
    v_clean_name, v_slug, p_business_type, v_clean_email, p_phone, p_city, p_address,
    NULLIF(v_clean_tax_id, ''), NULLIF(v_clean_reg_num, ''), v_norm_name,
    CASE WHEN p_phone_verified THEN v_now ELSE NULL END,
    CASE WHEN p_email_verified THEN v_now ELSE NULL END,
    v_tenant_status, v_license, v_user_id, 'trial'
  )
  RETURNING id INTO v_tenant_id;

  INSERT INTO public.tenant_settings (tenant_id, currency, currency_symbol, tax_rate, receipt_header)
  VALUES (v_tenant_id, p_currency, p_currency_symbol, p_tax_rate, upper(v_clean_name));

  INSERT INTO public.subscriptions (
    tenant_id, plan, status, monthly_price,
    max_users, max_products, max_stores,
    starts_at, trial_ends_at, expires_at, initial_trial_seconds
  ) VALUES (
    v_tenant_id, 'starter', v_sub_status, 0,
    v_max_users, v_max_products, v_max_stores,
    v_now,
    CASE WHEN v_status = 'trial_active' THEN v_trial_end ELSE NULL END,
    CASE WHEN v_status = 'trial_active' THEN v_trial_end ELSE v_now + INTERVAL '365 days' END,
    v_initial_seconds
  );

  SELECT id INTO v_admin_role_id FROM public.roles WHERE code = 'tenant_admin' LIMIT 1;
  IF v_admin_role_id IS NOT NULL THEN
    INSERT INTO public.tenant_users (tenant_id, user_id, role_id, is_active)
    VALUES (v_tenant_id, v_user_id, v_admin_role_id, TRUE);
  END IF;

  INSERT INTO public.stores (tenant_id, name, code, store_type, phone, city, is_default, is_active)
  VALUES (v_tenant_id, 'Magasin principal', 'MAG-01', 'retail', p_phone, p_city, TRUE, TRUE)
  ON CONFLICT (tenant_id, code) DO NOTHING;

  INSERT INTO public.categories (tenant_id, name, icon, color, sort_order) VALUES
    (v_tenant_id, 'Boissons', 'CupSoda', '#0875F9', 1),
    (v_tenant_id, 'Alimentation', 'Utensils', '#10B981', 2),
    (v_tenant_id, 'Hygiène', 'Sparkles', '#7042DB', 3),
    (v_tenant_id, 'Électronique', 'Monitor', '#F59E0B', 4),
    (v_tenant_id, 'Divers', 'LayoutGrid', '#64748B', 5);

  INSERT INTO public.cash_registers (tenant_id, name, status, opening_balance, current_balance, opened_by)
  VALUES (v_tenant_id, 'Caisse Principale #01', 'open', 0, 0, v_user_id);

  -- Enregistrer la décision d'éligibilité
  INSERT INTO public.trial_eligibility (
    tenant_id, user_id, idempotency_key, status, risk_level, risk_score,
    reason_codes, requires_captcha, phone_verified, email_verified
  ) VALUES (
    v_tenant_id, v_user_id, v_idem, v_status, v_risk_level, v_risk_score,
    v_reasons, v_requires_captcha, COALESCE(p_phone_verified, FALSE), COALESCE(p_email_verified, FALSE)
  );

  -- Si activé immédiatement (risque faible), inscrire au registre central et à l'historique permanent
  IF v_status = 'trial_active' AND NOT v_is_super THEN
    INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
    VALUES ('owner_user_id', public.internal_trial_sha256('owner:' || v_user_id::TEXT), v_tenant_id, v_user_id, TRUE)
    ON CONFLICT DO NOTHING;

    INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
    VALUES ('email_hmac', v_email_h, v_tenant_id, v_user_id, TRUE)
    ON CONFLICT DO NOTHING;

    IF v_phone_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('phone_hmac', v_phone_h, v_tenant_id, v_user_id, TRUE)
      ON CONFLICT DO NOTHING;
    END IF;

    IF v_tax_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('tax_id_hmac', v_tax_h, v_tenant_id, v_user_id, TRUE)
      ON CONFLICT DO NOTHING;
    END IF;

    IF v_reg_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('reg_number_hmac', v_reg_h, v_tenant_id, v_user_id, TRUE)
      ON CONFLICT DO NOTHING;
    END IF;

    INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
    VALUES ('business_name_city_hmac', v_name_city_h, v_tenant_id, v_user_id, TRUE);

    IF v_ip_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('ip_hmac', v_ip_h, v_tenant_id, v_user_id, FALSE);
    END IF;

    IF v_device_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('device_hmac', v_device_h, v_tenant_id, v_user_id, TRUE);
    END IF;

    INSERT INTO public.trial_history (
      tenant_id, tenant_name_snapshot, owner_email_hash, owner_phone_hash, tax_id_hash,
      plan_code, started_at, initial_ends_at, effective_ends_at, initial_duration_seconds, outcome
    ) VALUES (
      v_tenant_id, v_clean_name, v_email_h, v_phone_h, v_tax_h,
      'trial', v_now, v_trial_end, v_trial_end, v_initial_seconds, 'active'
    );
  ELSE
    -- Enregistrer uniquement le signal réseau pour le suivi de vélocité sans bloquer
    IF v_ip_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('ip_hmac', v_ip_h, v_tenant_id, v_user_id, FALSE);
    END IF;
  END IF;

  -- Journal de sécurité immuable (aucun mot de passe, PIN ou OTP stocké)
  INSERT INTO public.trial_security_events (
    tenant_id, user_id, actor_user_id, event_type, severity, risk_score, ip_hash, metadata
  ) VALUES (
    v_tenant_id, v_user_id, v_user_id,
    CASE
      WHEN v_status = 'trial_active' THEN 'trial_activated'
      WHEN v_status = 'pending_verification' THEN 'trial_flagged_medium'
      ELSE 'trial_flagged_high'
    END,
    CASE
      WHEN v_risk_level = 'high' THEN 'high'
      WHEN v_risk_level = 'medium' THEN 'warning'
      ELSE 'info'
    END,
    v_risk_score,
    v_ip_h,
    jsonb_build_object(
      'status', v_status,
      'risk_level', v_risk_level,
      'reasons', v_reasons,
      'captcha_passed', COALESCE(p_captcha_passed, FALSE)
    )
  );

  -- Réponse utilisateur sobre : ne jamais révéler les règles internes ni le score exact
  RETURN jsonb_build_object(
    'ok', TRUE,
    'tenant_id', v_tenant_id,
    'status', v_status,
    'risk_level', v_risk_level,
    'requires_captcha', v_requires_captcha,
    'trial_days', v_trial_days,
    'trial_ends_at', CASE WHEN v_status = 'trial_active' THEN v_trial_end ELSE NULL END,
    'message', CASE
      WHEN v_status = 'trial_active' THEN 'Votre essai gratuit est actif.'
      WHEN v_status = 'pending_verification' THEN 'Une vérification complémentaire est nécessaire avant l''activation.'
      ELSE 'Votre demande d''essai est en cours d''examen par notre équipe.'
    END
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. RPC SERVEUR : SYNCHRONISATION DU COMPTE À REBOURS & EXPIRATION ATOMIQUE
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_and_expire_tenant_trial(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant RECORD;
  v_sub RECORD;
  v_elig RECORD;
  v_trial_days INTEGER := 7;
  v_initial_seconds INTEGER := 604800;
  v_now TIMESTAMPTZ := NOW();
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ;
  v_seconds BIGINT := 0;
  v_consumed_pct NUMERIC(5,2) := 0;
  v_expired BOOLEAN := FALSE;
  v_plan_name TEXT := 'Essai gratuit POS_TECH';
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  IF NOT public.is_super_admin() AND NOT EXISTS (
    SELECT 1 FROM public.tenant_users tu
    WHERE tu.tenant_id = p_tenant_id AND tu.user_id = auth.uid() AND tu.is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'Accès refusé à cette entreprise.';
  END IF;

  SELECT id, status, created_at, requested_plan INTO v_tenant
  FROM public.tenants WHERE id = p_tenant_id LIMIT 1;

  SELECT id, plan, status, starts_at, trial_ends_at, expires_at, initial_trial_seconds
  INTO v_sub
  FROM public.subscriptions WHERE tenant_id = p_tenant_id LIMIT 1;

  SELECT status, requires_captcha, phone_verified, email_verified
  INTO v_elig
  FROM public.trial_eligibility WHERE tenant_id = p_tenant_id LIMIT 1;

  SELECT GREATEST(1, LEAST(90, COALESCE(tc.trial_days, 7)))
  INTO v_trial_days
  FROM public.saas_trial_config tc WHERE tc.id = 'default' LIMIT 1;
  v_trial_days := GREATEST(1, LEAST(90, COALESCE(v_trial_days, 7)));

  v_start := COALESCE(v_sub.starts_at, v_tenant.created_at, v_now);
  v_initial_seconds := COALESCE(
    NULLIF(v_sub.initial_trial_seconds, 0),
    GREATEST(1, FLOOR(EXTRACT(EPOCH FROM (COALESCE(v_sub.trial_ends_at, v_start + make_interval(days => v_trial_days)) - v_start)))::INTEGER),
    v_trial_days * 86400
  );
  v_end := COALESCE(v_sub.trial_ends_at, v_sub.expires_at, v_start + make_interval(secs => v_initial_seconds));

  IF v_sub.plan IS NOT NULL AND v_tenant.requested_plan IS DISTINCT FROM 'trial' THEN
    SELECT COALESCE(name, initcap(v_sub.plan)) INTO v_plan_name
    FROM public.saas_plans WHERE code = v_sub.plan LIMIT 1;
  END IF;

  IF v_tenant.status IN ('pending_approval', 'pending_verification', 'under_review')
     OR v_sub.status IN ('pending_approval', 'pending_verification', 'under_review') THEN
    v_expired := FALSE;
    v_seconds := 0;
    v_consumed_pct := 0;
  ELSIF v_sub.status IN ('trialing', 'trial_expired') OR v_tenant.status IN ('trial', 'trial_expired') THEN
    v_seconds := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_end - v_now)))::BIGINT);
    v_consumed_pct := LEAST(100, GREATEST(0, ROUND(((v_initial_seconds - v_seconds)::NUMERIC / GREATEST(1, v_initial_seconds)) * 100, 2)));
    v_expired := (v_seconds <= 0) OR v_sub.status = 'trial_expired' OR v_tenant.status = 'trial_expired';

    -- Persister l'expiration côté serveur de manière atomique
    IF v_expired AND (v_sub.status = 'trialing' OR v_tenant.status = 'trial') THEN
      PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

      UPDATE public.tenants
      SET status = 'trial_expired', updated_at = v_now
      WHERE id = p_tenant_id AND status = 'trial';

      UPDATE public.subscriptions
      SET status = 'trial_expired', updated_at = v_now
      WHERE tenant_id = p_tenant_id AND status = 'trialing';

      UPDATE public.trial_eligibility
      SET status = 'trial_expired', updated_at = v_now
      WHERE tenant_id = p_tenant_id AND status IN ('trial_active', 'approved');

      UPDATE public.trial_history
      SET outcome = 'expired', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
      WHERE tenant_id = p_tenant_id AND outcome = 'active';

      INSERT INTO public.trial_security_events (tenant_id, event_type, severity, metadata)
      VALUES (p_tenant_id, 'trial_expired', 'warning', jsonb_build_object('ended_at', v_end));

      INSERT INTO public.trial_alert_dispatches (tenant_id, threshold_key, channel)
      VALUES (p_tenant_id, 'expired', 'both')
      ON CONFLICT (tenant_id, threshold_key) DO NOTHING;

      v_tenant.status := 'trial_expired';
      v_sub.status := 'trial_expired';
    END IF;
  ELSIF v_sub.status IN ('suspended', 'cancelled', 'rejected') OR v_tenant.status IN ('suspended', 'cancelled', 'rejected') THEN
    v_expired := TRUE;
    v_seconds := 0;
    v_consumed_pct := 100;
  ELSE
    v_seconds := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (COALESCE(v_sub.expires_at, v_now + INTERVAL '30 days') - v_now)))::BIGINT);
    v_expired := FALSE;
    v_consumed_pct := 0;
  END IF;

  RETURN jsonb_build_object(
    'server_now', v_now,
    'status', COALESCE(v_sub.status, 'active'),
    'tenant_status', COALESCE(v_tenant.status, 'active'),
    'eligibility_status', COALESCE(v_elig.status, CASE WHEN v_sub.status = 'trialing' THEN 'trial_active' WHEN v_sub.status = 'trial_expired' THEN 'trial_expired' ELSE 'approved' END),
    'plan_name', COALESCE(v_plan_name, 'Essai gratuit POS_TECH'),
    'starts_at', v_start,
    'trial_ends_at', v_end,
    'expires_at', v_sub.expires_at,
    'trial_days', v_trial_days,
    'initial_duration_seconds', v_initial_seconds,
    'seconds_remaining', v_seconds,
    'consumed_percent', v_consumed_pct,
    'is_expired', v_expired
  );
END;
$$;

-- Maintenir get_tenant_trial_status compatible avec les appels existants
CREATE OR REPLACE FUNCTION public.get_tenant_trial_status(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE SQL
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.sync_and_expire_tenant_trial(p_tenant_id);
$$;

-- ----------------------------------------------------------------------------
-- 8. RPC PLANIFIÉE : EXPIRATION & ALERTES MULTI-PALIERS SANS DOUBLON
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_trial_lifecycle_batch()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_rec RECORD;
  v_expired_count INTEGER := 0;
  v_alerts_created INTEGER := 0;
  v_remaining_secs BIGINT;
  v_threshold TEXT;
  v_title TEXT;
  v_message TEXT;
  v_severity TEXT;
  v_notif_id UUID;
BEGIN
  PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

  FOR v_rec IN
    SELECT
      t.id AS tenant_id,
      t.name AS tenant_name,
      t.email AS tenant_email,
      s.trial_ends_at,
      s.expires_at,
      COALESCE(s.trial_ends_at, s.expires_at) AS end_at
    FROM public.tenants t
    JOIN public.subscriptions s ON s.tenant_id = t.id
    WHERE t.deleted_at IS NULL
      AND (s.status = 'trialing' OR t.status = 'trial')
      AND COALESCE(s.trial_ends_at, s.expires_at) IS NOT NULL
  LOOP
    v_remaining_secs := FLOOR(EXTRACT(EPOCH FROM (v_rec.end_at - v_now)))::BIGINT;

    IF v_remaining_secs <= 0 THEN
      v_threshold := 'expired';
      v_title := 'Essai gratuit POS_TECH expiré';
      v_message := format('La période d''essai gratuit de %s est expirée. Vos données sont conservées en sécurité : découvrez nos abonnements pour réactiver l''accès.', v_rec.tenant_name);
      v_severity := 'critical';

      UPDATE public.tenants SET status = 'trial_expired', updated_at = v_now WHERE id = v_rec.tenant_id;
      UPDATE public.subscriptions SET status = 'trial_expired', updated_at = v_now WHERE tenant_id = v_rec.tenant_id;
      UPDATE public.trial_eligibility SET status = 'trial_expired', updated_at = v_now WHERE tenant_id = v_rec.tenant_id;
      UPDATE public.trial_history SET outcome = 'expired', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
      WHERE tenant_id = v_rec.tenant_id AND outcome = 'active';
      v_expired_count := v_expired_count + 1;
    ELSIF v_remaining_secs <= 3600 THEN
      v_threshold := '1h';
      v_title := 'Plus que 1 heure d''essai gratuit';
      v_message := format('Votre essai gratuit pour %s expire dans moins d''une heure. Choisissez un abonnement pour continuer sans interruption.', v_rec.tenant_name);
      v_severity := 'critical';
    ELSIF v_remaining_secs <= 21600 THEN
      v_threshold := '6h';
      v_title := 'Plus que 6 heures d''essai gratuit';
      v_message := format('Il reste moins de 6 heures sur l''essai gratuit de %s. Découvrez nos abonnements dès maintenant.', v_rec.tenant_name);
      v_severity := 'warning';
    ELSIF v_remaining_secs <= 86400 THEN
      v_threshold := '24h';
      v_title := 'Plus que 24 heures d''essai gratuit';
      v_message := format('L''essai gratuit de %s se termine demain. Pensez à souscrire à un forfait payant.', v_rec.tenant_name);
      v_severity := 'warning';
    ELSIF v_remaining_secs <= 259200 THEN
      v_threshold := '3d';
      v_title := '3 jours restants sur votre essai gratuit';
      v_message := format('Il reste 3 jours pour profiter de l''essai gratuit de %s.', v_rec.tenant_name);
      v_severity := 'warning';
    ELSIF v_remaining_secs <= 604800 THEN
      v_threshold := '7d';
      v_title := '7 jours restants sur votre essai gratuit';
      v_message := format('Votre essai gratuit pour %s expire dans 7 jours.', v_rec.tenant_name);
      v_severity := 'info';
    ELSE
      v_threshold := NULL;
    END IF;

    IF v_threshold IS NOT NULL THEN
      INSERT INTO public.trial_alert_dispatches (tenant_id, threshold_key, channel)
      VALUES (v_rec.tenant_id, v_threshold, 'both')
      ON CONFLICT (tenant_id, threshold_key) DO NOTHING
      RETURNING id INTO v_notif_id;

      IF v_notif_id IS NOT NULL THEN
        INSERT INTO public.notifications (tenant_id, title, message, severity, is_read, category, target_tenant_id, metadata)
        VALUES (
          v_rec.tenant_id,
          v_title,
          v_message,
          v_severity,
          FALSE,
          CASE WHEN v_threshold = 'expired' THEN 'trial_expired' ELSE 'trial_reminder' END,
          v_rec.tenant_id,
          jsonb_build_object('threshold', v_threshold, 'ends_at', v_rec.end_at)
        );

        INSERT INTO public.trial_security_events (tenant_id, event_type, severity, metadata)
        VALUES (
          v_rec.tenant_id,
          CASE WHEN v_threshold = 'expired' THEN 'trial_expired' ELSE 'trial_alert_queued' END,
          CASE WHEN v_threshold IN ('expired', '1h') THEN 'warning' ELSE 'info' END,
          jsonb_build_object('threshold', v_threshold)
        );

        v_alerts_created := v_alerts_created + 1;
        v_notif_id := NULL;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'processed_at', v_now,
    'expired_count', v_expired_count,
    'alerts_created', v_alerts_created
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. RPC SUPER ADMIN : DÉCISIONS & EXCEPTIONS AUDITÉES (AVEC JUSTIFICATION)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_trial_decision(
  p_tenant_id UUID,
  p_action TEXT,
  p_reason TEXT,
  p_extend_days INTEGER DEFAULT 7,
  p_plan TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_admin_email TEXT := COALESCE(auth.jwt() ->> 'email', 'Super Admin');
  v_clean_reason TEXT := btrim(COALESCE(p_reason, ''));
  v_now TIMESTAMPTZ := NOW();
  v_days INTEGER := GREATEST(1, LEAST(90, COALESCE(p_extend_days, 7)));
  v_tenant RECORD;
  v_sub RECORD;
  v_new_end TIMESTAMPTZ;
  v_event_type TEXT;
BEGIN
  IF v_admin_id IS NULL OR NOT public.has_trial_override_permission() THEN
    RAISE EXCEPTION 'Accès refusé : permission trial.override Super Admin requise.';
  END IF;

  IF p_action NOT IN ('approve_trial', 'reject', 'suspend', 'extend_trial', 'grant_exception_trial', 'convert_to_paid') THEN
    RAISE EXCEPTION 'Action administrative invalide : %', p_action;
  END IF;

  IF length(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'Une justification explicite (5 caractères minimum) est obligatoire pour cette action.';
  END IF;

  SELECT * INTO v_tenant FROM public.tenants WHERE id = p_tenant_id LIMIT 1;
  IF v_tenant.id IS NULL THEN
    RAISE EXCEPTION 'Entreprise introuvable.';
  END IF;

  SELECT * INTO v_sub FROM public.subscriptions WHERE tenant_id = p_tenant_id LIMIT 1;

  PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

  IF p_action IN ('approve_trial', 'grant_exception_trial') THEN
    v_new_end := v_now + make_interval(days => v_days);
    UPDATE public.tenants SET status = 'trial', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions
    SET status = 'trialing',
        starts_at = v_now,
        trial_ends_at = v_new_end,
        expires_at = v_new_end,
        initial_trial_seconds = v_days * 86400,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;

    INSERT INTO public.trial_eligibility (tenant_id, user_id, status, reviewed_by, reviewed_by_email, reviewed_at, review_note)
    VALUES (p_tenant_id, v_tenant.owner_user_id, 'trial_active', v_admin_id, v_admin_email, v_now, v_clean_reason)
    ON CONFLICT (tenant_id) DO UPDATE SET
      status = 'trial_active',
      reviewed_by = v_admin_id,
      reviewed_by_email = v_admin_email,
      reviewed_at = v_now,
      review_note = v_clean_reason,
      updated_at = v_now;

    INSERT INTO public.trial_history (
      tenant_id, tenant_name_snapshot, plan_code, started_at, initial_ends_at,
      effective_ends_at, initial_duration_seconds, outcome, is_exception,
      exception_reason, granted_by, granted_by_email
    ) VALUES (
      p_tenant_id, v_tenant.name, 'trial', v_now, v_new_end, v_new_end,
      v_days * 86400, 'active', (p_action = 'grant_exception_trial'),
      v_clean_reason, v_admin_id, v_admin_email
    );

    -- Réinitialiser les paliers d'alerte pour le nouvel essai accordé
    DELETE FROM public.trial_alert_dispatches WHERE tenant_id = p_tenant_id;
    v_event_type := CASE WHEN p_action = 'grant_exception_trial' THEN 'trial_admin_exception_granted' ELSE 'trial_admin_approved' END;

  ELSIF p_action = 'extend_trial' THEN
    v_new_end := GREATEST(COALESCE(v_sub.trial_ends_at, v_now), v_now) + make_interval(days => v_days);
    UPDATE public.tenants SET status = 'trial', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions
    SET status = 'trialing',
        trial_ends_at = v_new_end,
        expires_at = v_new_end,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;

    UPDATE public.trial_eligibility
    SET status = 'trial_active',
        reviewed_by = v_admin_id,
        reviewed_by_email = v_admin_email,
        reviewed_at = v_now,
        review_note = v_clean_reason,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;

    UPDATE public.trial_history
    SET effective_ends_at = v_new_end,
        outcome = 'active',
        is_exception = TRUE,
        exception_reason = v_clean_reason,
        granted_by = v_admin_id,
        granted_by_email = v_admin_email,
        closed_at = NULL,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;

    DELETE FROM public.trial_alert_dispatches WHERE tenant_id = p_tenant_id AND threshold_key = 'expired';
    v_event_type := 'trial_admin_extended';

  ELSIF p_action = 'reject' THEN
    UPDATE public.tenants SET status = 'rejected', approval_note = v_clean_reason, updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions SET status = 'rejected', updated_at = v_now WHERE tenant_id = p_tenant_id;
    UPDATE public.trial_eligibility
    SET status = 'rejected', reviewed_by = v_admin_id, reviewed_by_email = v_admin_email, reviewed_at = v_now, review_note = v_clean_reason, updated_at = v_now
    WHERE tenant_id = p_tenant_id;
    UPDATE public.trial_history
    SET outcome = 'revoked', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
    WHERE tenant_id = p_tenant_id AND outcome = 'active';
    v_event_type := 'trial_admin_rejected';

  ELSIF p_action = 'suspend' THEN
    UPDATE public.tenants SET status = 'suspended', approval_note = v_clean_reason, updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions SET status = 'suspended', updated_at = v_now WHERE tenant_id = p_tenant_id;
    UPDATE public.trial_eligibility
    SET status = 'suspended', reviewed_by = v_admin_id, reviewed_by_email = v_admin_email, reviewed_at = v_now, review_note = v_clean_reason, updated_at = v_now
    WHERE tenant_id = p_tenant_id;
    UPDATE public.trial_history
    SET outcome = 'suspended', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
    WHERE tenant_id = p_tenant_id AND outcome = 'active';
    v_event_type := 'trial_admin_suspended';

  ELSIF p_action = 'convert_to_paid' THEN
    PERFORM public.convert_trial_to_paid(p_tenant_id, COALESCE(NULLIF(btrim(p_plan), ''), 'starter'));
    v_event_type := 'trial_converted_to_paid';
  END IF;

  INSERT INTO public.trial_security_events (
    tenant_id, user_id, actor_user_id, actor_email, event_type, severity, metadata
  ) VALUES (
    p_tenant_id, v_tenant.owner_user_id, v_admin_id, v_admin_email, v_event_type,
    CASE WHEN p_action IN ('reject', 'suspend', 'grant_exception_trial') THEN 'warning' ELSE 'info' END,
    jsonb_build_object('action', p_action, 'reason', v_clean_reason, 'extend_days', v_days, 'plan', p_plan)
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, details)
  VALUES (
    p_tenant_id,
    v_admin_id,
    'trial.' || p_action,
    'trial_eligibility',
    p_tenant_id::TEXT,
    jsonb_build_object('actor', v_admin_email, 'reason', v_clean_reason, 'extend_days', v_days, 'plan', p_plan)
  );

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tenant_id', p_tenant_id,
    'action', p_action,
    'processed_at', v_now,
    'new_trial_ends_at', v_new_end
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. RPC : CONVERSION VERS UN ABONNEMENT PAYANT (ARRÊT DÉFINITIF DU COMPTEUR)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.convert_trial_to_paid(
  p_tenant_id UUID,
  p_plan TEXT DEFAULT 'starter'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_plan RECORD;
  v_plan_days INTEGER := 30;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Seul le Super Admin peut activer la conversion vers un abonnement payant.';
  END IF;

  SELECT code, monthly_price, max_users, max_products, max_stores, COALESCE(duration_days, 30) AS duration_days
  INTO v_plan
  FROM public.saas_plans
  WHERE code = COALESCE(NULLIF(btrim(p_plan), ''), 'starter')
  LIMIT 1;

  v_plan_days := GREATEST(1, COALESCE(v_plan.duration_days, 30));

  PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

  UPDATE public.tenants
  SET status = 'active',
      requested_plan = COALESCE(v_plan.code, p_plan),
      approved_at = v_now,
      approved_by = COALESCE(auth.jwt() ->> 'email', 'Super Admin'),
      updated_at = v_now
  WHERE id = p_tenant_id;

  UPDATE public.subscriptions
  SET status = 'active',
      plan = COALESCE(v_plan.code, plan),
      monthly_price = COALESCE(v_plan.monthly_price, monthly_price),
      max_users = COALESCE(v_plan.max_users, max_users),
      max_products = COALESCE(v_plan.max_products, max_products),
      max_stores = COALESCE(v_plan.max_stores, max_stores),
      starts_at = v_now,
      trial_ends_at = NULL,
      initial_trial_seconds = NULL,
      expires_at = v_now + make_interval(days => v_plan_days),
      updated_at = v_now
  WHERE tenant_id = p_tenant_id;

  UPDATE public.trial_eligibility
  SET status = 'converted_to_paid', updated_at = v_now
  WHERE tenant_id = p_tenant_id;

  UPDATE public.trial_history
  SET outcome = 'converted_to_paid', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
  WHERE tenant_id = p_tenant_id AND outcome IN ('active', 'expired');

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tenant_id', p_tenant_id,
    'status', 'converted_to_paid',
    'plan', COALESCE(v_plan.code, p_plan),
    'converted_at', v_now
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. RPC : CONTESTATION EN CAS DE FAUX POSITIF & VUE SUPER ADMIN
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_trial_dispute(
  p_tenant_id UUID,
  p_contact_email TEXT,
  p_company_name TEXT,
  p_message TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_dispute_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  IF btrim(COALESCE(p_message, '')) = '' THEN
    RAISE EXCEPTION 'Veuillez expliquer votre situation pour que l''équipe puisse examiner votre demande.';
  END IF;

  INSERT INTO public.trial_disputes (tenant_id, user_id, contact_email, company_name, message)
  VALUES (p_tenant_id, v_user_id, btrim(p_contact_email), btrim(p_company_name), btrim(p_message))
  RETURNING id INTO v_dispute_id;

  INSERT INTO public.trial_security_events (tenant_id, user_id, actor_user_id, event_type, severity, metadata)
  VALUES (p_tenant_id, v_user_id, v_user_id, 'trial_dispute_submitted', 'info', jsonb_build_object('dispute_id', v_dispute_id));

  RETURN v_dispute_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_super_admin_trial_overview()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_kpis JSONB;
  v_rows JSONB;
  v_events JSONB;
  v_disputes JSONB;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin requis.';
  END IF;

  SELECT jsonb_build_object(
    'total_trials', COUNT(*) FILTER (WHERE s.status IN ('trialing', 'trial_expired', 'under_review', 'pending_verification', 'rejected', 'converted_to_paid') OR t.requested_plan = 'trial' OR te.id IS NOT NULL),
    'active_trials', COUNT(*) FILTER (WHERE s.status = 'trialing' AND COALESCE(s.trial_ends_at, s.expires_at) > v_now),
    'expired_trials', COUNT(*) FILTER (WHERE s.status = 'trial_expired' OR (s.status = 'trialing' AND COALESCE(s.trial_ends_at, s.expires_at) <= v_now)),
    'converted_paid', COUNT(*) FILTER (WHERE te.status = 'converted_to_paid' OR s.status = 'converted_to_paid'),
    'rejected_count', COUNT(*) FILTER (WHERE te.status = 'rejected' OR t.status = 'rejected'),
    'pending_count', COUNT(*) FILTER (WHERE te.status IN ('pending_verification', 'under_review') OR t.status IN ('pending_verification', 'under_review')),
    'abuse_attempts', (SELECT COUNT(*) FROM public.trial_security_events WHERE event_type IN ('trial_blocked_duplicate', 'trial_flagged_high', 'trial_rate_limited')),
    'expiring_soon', COUNT(*) FILTER (WHERE s.status = 'trialing' AND COALESCE(s.trial_ends_at, s.expires_at) > v_now AND COALESCE(s.trial_ends_at, s.expires_at) <= v_now + INTERVAL '72 hours')
  )
  INTO v_kpis
  FROM public.tenants t
  LEFT JOIN public.subscriptions s ON s.tenant_id = t.id
  LEFT JOIN public.trial_eligibility te ON te.tenant_id = t.id;

  SELECT COALESCE(jsonb_agg(row_obj ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      t.created_at,
      jsonb_build_object(
        'tenant_id', t.id,
        'name', t.name,
        'owner_name', COALESCE(t.owner_name, ''),
        'email', COALESCE(t.email, ''),
        'phone', COALESCE(t.phone, ''),
        'city', COALESCE(t.city, ''),
        'tax_id', COALESCE(t.tax_id, ''),
        'plan', COALESCE(s.plan, 'trial'),
        'tenant_status', t.status,
        'subscription_status', COALESCE(s.status, 'active'),
        'eligibility_status', COALESCE(te.status, CASE WHEN s.status = 'trialing' THEN 'trial_active' WHEN s.status = 'trial_expired' THEN 'trial_expired' ELSE 'eligible' END),
        'risk_level', COALESCE(te.risk_level, 'low'),
        'risk_score', COALESCE(te.risk_score, 0),
        'reason_codes', COALESCE(te.reason_codes, '[]'::jsonb),
        'phone_verified', COALESCE(te.phone_verified, t.phone_verified_at IS NOT NULL),
        'email_verified', COALESCE(te.email_verified, t.email_verified_at IS NOT NULL),
        'review_note', te.review_note,
        'starts_at', COALESCE(s.starts_at, t.created_at),
        'trial_ends_at', COALESCE(s.trial_ends_at, s.expires_at),
        'initial_duration_seconds', COALESCE(s.initial_trial_seconds, 604800),
        'seconds_remaining', CASE
          WHEN s.status = 'trialing' AND COALESCE(s.trial_ends_at, s.expires_at) > v_now
            THEN FLOOR(EXTRACT(EPOCH FROM (COALESCE(s.trial_ends_at, s.expires_at) - v_now)))::BIGINT
          ELSE 0
        END
      ) AS row_obj
    FROM public.tenants t
    LEFT JOIN public.subscriptions s ON s.tenant_id = t.id
    LEFT JOIN public.trial_eligibility te ON te.tenant_id = t.id
    WHERE t.requested_plan = 'trial' OR te.id IS NOT NULL OR s.status IN ('trialing', 'trial_expired', 'under_review', 'pending_verification', 'rejected', 'converted_to_paid')
    LIMIT 250
  ) sub;

  SELECT COALESCE(jsonb_agg(e ORDER BY e.created_at DESC), '[]'::jsonb)
  INTO v_events
  FROM (
    SELECT id, tenant_id, actor_email, event_type, severity, risk_score, metadata, created_at
    FROM public.trial_security_events
    ORDER BY created_at DESC
    LIMIT 100
  ) e;

  SELECT COALESCE(jsonb_agg(d ORDER BY d.created_at DESC), '[]'::jsonb)
  INTO v_disputes
  FROM (
    SELECT id, tenant_id, contact_email, company_name, message, status, resolution_note, created_at
    FROM public.trial_disputes
    ORDER BY created_at DESC
    LIMIT 50
  ) d;

  RETURN jsonb_build_object(
    'server_now', v_now,
    'kpis', v_kpis,
    'rows', v_rows,
    'events', v_events,
    'disputes', v_disputes
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. PURGE DE RÉTENTION (CONFIDENTIALITÉ)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purge_expired_trial_anti_abuse_data(
  p_signal_months INTEGER DEFAULT 24,
  p_audit_years INTEGER DEFAULT 5
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted_signals INTEGER := 0;
  v_deleted_otp INTEGER := 0;
  v_deleted_events INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé.';
  END IF;

  DELETE FROM public.trial_identity_registry
  WHERE trial_consumed = FALSE
    AND last_seen_at < NOW() - make_interval(months => GREATEST(6, p_signal_months));
  GET DIAGNOSTICS v_deleted_signals = ROW_COUNT;

  DELETE FROM public.trial_otp_verifications
  WHERE expires_at < NOW() - INTERVAL '24 hours';
  GET DIAGNOSTICS v_deleted_otp = ROW_COUNT;

  PERFORM set_config('app.trial_purge_mode', 'on', TRUE);
  DELETE FROM public.trial_security_events
  WHERE created_at < NOW() - make_interval(years => GREATEST(2, p_audit_years));
  GET DIAGNOSTICS v_deleted_events = ROW_COUNT;

  INSERT INTO public.trial_security_events (event_type, severity, metadata)
  VALUES ('trial_retention_purge', 'info', jsonb_build_object(
    'deleted_signals', v_deleted_signals,
    'deleted_otp', v_deleted_otp,
    'deleted_events', v_deleted_events
  ));

  RETURN jsonb_build_object(
    'deleted_signals', v_deleted_signals,
    'deleted_otp', v_deleted_otp,
    'deleted_events', v_deleted_events
  );
END;
$$;

-- Permissions d'exécution
GRANT EXECUTE ON FUNCTION public.has_trial_override_permission() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_tenant_subscription_active(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_and_activate_trial(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_and_expire_tenant_trial(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_tenant_trial_status(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_trial_decision(UUID, TEXT, TEXT, INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.convert_trial_to_paid(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_trial_dispute(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_super_admin_trial_overview() TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_trial_lifecycle_batch() TO service_role;
GRANT EXECUTE ON FUNCTION public.purge_expired_trial_anti_abuse_data(INTEGER, INTEGER) TO service_role;

-- Planification automatique pg_cron (si l'extension est activée dans Supabase)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'pos_tech_trial_lifecycle',
      '*/15 * * * *',
      'SELECT public.process_trial_lifecycle_batch();'
    );
    PERFORM cron.schedule(
      'pos_tech_trial_retention_purge',
      '0 3 * * 0',
      'SELECT public.purge_expired_trial_anti_abuse_data(24, 5);'
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron non disponible : appelez l''Edge Function trial-lifecycle-cron via planificateur externe.';
END $$;
