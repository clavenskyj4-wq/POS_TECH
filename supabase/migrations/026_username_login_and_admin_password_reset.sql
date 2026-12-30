-- POS_TECH — Migration 026 :
-- Connexion par e-mail ou nom d'utilisateur (username)
-- et vérification d'éligibilité « Mot de passe oublié » réservée aux administrateurs

-- ============================================================
-- 1. COLONNE USERNAME UNIQUE SUR PUBLIC.PROFILES
-- ============================================================
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_unique
  ON public.profiles (lower(btrim(username)))
  WHERE username IS NOT NULL AND btrim(username) <> '';

-- ============================================================
-- 2. RPC : RÉSOUDRE L'E-MAIL DE CONNEXION À PARTIR D'UN E-MAIL OU NOM D'UTILISATEUR
-- ============================================================
CREATE OR REPLACE FUNCTION public.resolve_login_email(p_identifier TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean TEXT := lower(btrim(COALESCE(p_identifier, '')));
  v_email TEXT;
  v_match_count INTEGER := 0;
BEGIN
  IF v_clean = '' THEN
    RETURN NULL;
  END IF;

  -- Si l'identifiant est déjà une adresse e-mail
  IF position('@' IN v_clean) > 0 THEN
    SELECT email INTO v_email
    FROM public.profiles
    WHERE lower(btrim(email)) = v_clean
    LIMIT 1;

    RETURN COALESCE(v_email, v_clean);
  END IF;

  -- 1) Recherche prioritaire par nom d'utilisateur exact (insensible à la casse)
  SELECT email INTO v_email
  FROM public.profiles
  WHERE username IS NOT NULL
    AND btrim(username) <> ''
    AND lower(btrim(username)) = v_clean
  LIMIT 1;

  IF v_email IS NOT NULL THEN
    RETURN v_email;
  END IF;

  -- 2) Repli sécurisé : correspondance unique par nom complet si aucun username défini
  SELECT COUNT(*), MIN(email)
  INTO v_match_count, v_email
  FROM public.profiles
  WHERE lower(btrim(full_name)) = v_clean;

  IF v_match_count = 1 THEN
    RETURN v_email;
  END IF;

  RETURN NULL;
END;
$$;

GRANT EXECUTE ON FUNCTION public.resolve_login_email(TEXT) TO anon, authenticated;

-- ============================================================
-- 3. RPC : VÉRIFIER SI UN COMPTE EST ADMINISTRATEUR POUR « MOT DE PASSE OUBLIÉ »
-- (Réservé uniquement aux administrateurs ; les autres rôles doivent contacter leur admin)
-- ============================================================
CREATE OR REPLACE FUNCTION public.check_admin_password_reset_eligibility(p_identifier TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean TEXT := lower(btrim(COALESCE(p_identifier, '')));
  v_prof RECORD;
  v_is_super BOOLEAN := FALSE;
  v_has_admin_role BOOLEAN := FALSE;
  v_is_tenant_owner BOOLEAN := FALSE;
  v_is_admin BOOLEAN := FALSE;
  v_is_suspended BOOLEAN := FALSE;
BEGIN
  IF v_clean = '' THEN
    RETURN jsonb_build_object(
      'found', FALSE,
      'is_admin', FALSE,
      'is_suspended', FALSE,
      'email', NULL
    );
  END IF;

  SELECT id, email, username, is_platform_super_admin, is_suspended
  INTO v_prof
  FROM public.profiles
  WHERE lower(btrim(email)) = v_clean
     OR (username IS NOT NULL AND btrim(username) <> '' AND lower(btrim(username)) = v_clean)
  LIMIT 1;

  IF v_prof.id IS NULL THEN
    RETURN jsonb_build_object(
      'found', FALSE,
      'is_admin', FALSE,
      'is_suspended', FALSE,
      'email', NULL
    );
  END IF;

  v_is_suspended := COALESCE(v_prof.is_suspended, FALSE);
  v_is_super := COALESCE(v_prof.is_platform_super_admin, FALSE)
                OR lower(btrim(COALESCE(v_prof.email, ''))) = 'manofthetech22@gmail.com';

  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_users tu
    JOIN public.roles r ON r.id = tu.role_id
    WHERE tu.user_id = v_prof.id
      AND tu.is_active = TRUE
      AND r.code IN ('tenant_admin', 'super_admin')
  ) INTO v_has_admin_role;

  SELECT EXISTS (
    SELECT 1
    FROM public.tenants t
    WHERE t.owner_user_id = v_prof.id
  ) INTO v_is_tenant_owner;

  v_is_admin := (v_is_super OR v_has_admin_role OR v_is_tenant_owner);

  RETURN jsonb_build_object(
    'found', TRUE,
    'is_admin', v_is_admin,
    'is_suspended', v_is_suspended,
    'email', CASE WHEN v_is_admin AND NOT v_is_suspended THEN v_prof.email ELSE NULL END
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_admin_password_reset_eligibility(TEXT) TO anon, authenticated;

-- ============================================================
-- 4. MISE À JOUR DES RPCS UTILISATEURS POUR SUPPORTER P_USERNAME
-- ============================================================
DROP FUNCTION IF EXISTS public.tenant_create_user_account(UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.tenant_create_user_account(UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.tenant_create_user_account(
  p_tenant_id UUID,
  p_full_name TEXT,
  p_email TEXT,
  p_password TEXT,
  p_phone TEXT DEFAULT NULL,
  p_role_id UUID DEFAULT NULL,
  p_pin_code TEXT DEFAULT NULL,
  p_avatar_url TEXT DEFAULT NULL,
  p_username TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_clean_email TEXT := lower(btrim(COALESCE(p_email, '')));
  v_clean_name TEXT := btrim(COALESCE(p_full_name, ''));
  v_clean_password TEXT := btrim(COALESCE(p_password, ''));
  v_clean_pin TEXT := NULLIF(btrim(COALESCE(p_pin_code, '')), '');
  v_clean_phone TEXT := NULLIF(btrim(COALESCE(p_phone, '')), '');
  v_clean_avatar TEXT := NULLIF(btrim(COALESCE(p_avatar_url, '')), '');
  v_clean_username TEXT := NULLIF(btrim(COALESCE(p_username, '')), '');
  v_role_id UUID;
  v_role_code TEXT;
  v_user_id UUID;
  v_tenant_user_id UUID;
  v_existing_account BOOLEAN := FALSE;
  v_already_member BOOLEAN := FALSE;
  v_max_users INTEGER;
  v_active_count INTEGER;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  IF NOT public.has_tenant_permission(p_tenant_id, 'users.manage') THEN
    RAISE EXCEPTION 'Accès refusé : permission de gestion des utilisateurs requise pour cette entreprise.';
  END IF;

  IF v_clean_name = '' THEN
    RAISE EXCEPTION 'Le nom complet est obligatoire.';
  END IF;

  IF v_clean_email = '' OR v_clean_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'Adresse e-mail invalide.';
  END IF;

  IF v_clean_username IS NOT NULL THEN
    IF v_clean_username ~ '@' OR length(v_clean_username) < 3 THEN
      RAISE EXCEPTION 'Le nom d’utilisateur doit contenir au moins 3 caractères et ne pas contenir @.';
    END IF;
  END IF;

  IF v_clean_email = 'manofthetech22@gmail.com' AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Ce compte protégé ne peut pas être modifié.';
  END IF;

  IF p_role_id IS NOT NULL THEN
    SELECT id, code INTO v_role_id, v_role_code
    FROM public.roles
    WHERE id = p_role_id
    LIMIT 1;
  END IF;

  IF v_role_id IS NULL OR (v_role_code = 'super_admin' AND NOT public.is_super_admin()) THEN
    SELECT id, code INTO v_role_id, v_role_code
    FROM public.roles
    WHERE code = 'cashier'
    LIMIT 1;
  END IF;

  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'Rôle utilisateur introuvable.';
  END IF;

  SELECT id INTO v_user_id
  FROM auth.users
  WHERE lower(btrim(email)) = v_clean_email
  LIMIT 1;

  IF v_clean_username IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.profiles
    WHERE username IS NOT NULL
      AND btrim(username) <> ''
      AND lower(btrim(username)) = lower(v_clean_username)
      AND (v_user_id IS NULL OR id <> v_user_id)
  ) THEN
    RAISE EXCEPTION 'Ce nom d’utilisateur est déjà utilisé par un autre compte.';
  END IF;

  IF v_user_id IS NOT NULL THEN
    v_existing_account := TRUE;
    SELECT EXISTS (
      SELECT 1 FROM public.tenant_users
      WHERE tenant_id = p_tenant_id AND user_id = v_user_id
    ) INTO v_already_member;
  ELSE
    IF length(v_clean_password) < 6 THEN
      RAISE EXCEPTION 'Le mot de passe doit contenir au moins 6 caractères.';
    END IF;
  END IF;

  IF NOT v_already_member AND NOT public.is_super_admin() THEN
    SELECT s.max_users INTO v_max_users
    FROM public.subscriptions s
    WHERE s.tenant_id = p_tenant_id
    ORDER BY s.created_at DESC
    LIMIT 1;

    IF v_max_users IS NOT NULL AND v_max_users > 0 AND v_max_users < 9000 THEN
      SELECT COUNT(*) INTO v_active_count
      FROM public.tenant_users
      WHERE tenant_id = p_tenant_id AND is_active = TRUE;

      IF v_active_count >= v_max_users THEN
        RAISE EXCEPTION 'Quota maximal d’utilisateurs (% max) atteint pour ce forfait.', v_max_users;
      END IF;
    END IF;
  END IF;

  IF v_user_id IS NULL THEN
    v_user_id := gen_random_uuid();

    INSERT INTO auth.users (
      instance_id,
      id,
      aud,
      role,
      email,
      encrypted_password,
      email_confirmed_at,
      raw_app_meta_data,
      raw_user_meta_data,
      created_at,
      updated_at,
      confirmation_token,
      email_change,
      email_change_token_new,
      recovery_token
    ) VALUES (
      '00000000-0000-0000-0000-000000000000',
      v_user_id,
      'authenticated',
      'authenticated',
      v_clean_email,
      crypt(v_clean_password, gen_salt('bf')),
      v_now,
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('full_name', v_clean_name, 'username', v_clean_username),
      v_now,
      v_now,
      '',
      '',
      '',
      ''
    );

    INSERT INTO auth.identities (
      id,
      user_id,
      identity_data,
      provider,
      provider_id,
      last_sign_in_at,
      created_at,
      updated_at
    ) VALUES (
      gen_random_uuid(),
      v_user_id,
      jsonb_build_object(
        'sub', v_user_id::text,
        'email', v_clean_email,
        'email_verified', true,
        'phone_verified', false
      ),
      'email',
      v_user_id::text,
      v_now,
      v_now,
      v_now
    )
    ON CONFLICT DO NOTHING;
  ELSIF v_already_member AND length(v_clean_password) >= 6 AND v_clean_email <> 'manofthetech22@gmail.com' THEN
    UPDATE auth.users
    SET encrypted_password = crypt(v_clean_password, gen_salt('bf')),
        email_confirmed_at = COALESCE(email_confirmed_at, v_now),
        updated_at = v_now
    WHERE id = v_user_id;
  END IF;

  INSERT INTO public.profiles (
    id,
    full_name,
    username,
    email,
    phone,
    avatar_url,
    is_platform_super_admin,
    created_at,
    updated_at
  ) VALUES (
    v_user_id,
    v_clean_name,
    v_clean_username,
    v_clean_email,
    v_clean_phone,
    v_clean_avatar,
    (v_clean_email = 'manofthetech22@gmail.com'),
    v_now,
    v_now
  )
  ON CONFLICT (id) DO UPDATE
  SET full_name = COALESCE(NULLIF(btrim(EXCLUDED.full_name), ''), public.profiles.full_name),
      username = COALESCE(EXCLUDED.username, public.profiles.username),
      phone = COALESCE(EXCLUDED.phone, public.profiles.phone),
      avatar_url = COALESCE(EXCLUDED.avatar_url, public.profiles.avatar_url),
      updated_at = v_now;

  INSERT INTO public.tenant_users (
    id,
    tenant_id,
    user_id,
    role_id,
    is_active,
    pin_code,
    created_at
  ) VALUES (
    gen_random_uuid(),
    p_tenant_id,
    v_user_id,
    v_role_id,
    TRUE,
    v_clean_pin,
    v_now
  )
  ON CONFLICT (tenant_id, user_id) DO UPDATE
  SET role_id = EXCLUDED.role_id,
      is_active = TRUE,
      pin_code = COALESCE(EXCLUDED.pin_code, public.tenant_users.pin_code)
  RETURNING id INTO v_tenant_user_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'user_id', v_user_id,
    'tenant_user_id', v_tenant_user_id,
    'existing_account', v_existing_account,
    'email', v_clean_email,
    'username', v_clean_username
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.tenant_create_user_account(UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, TEXT) TO authenticated;

DROP FUNCTION IF EXISTS public.tenant_update_user_account(UUID, UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.tenant_update_user_account(UUID, UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.tenant_update_user_account(
  p_tenant_id UUID,
  p_user_id UUID,
  p_full_name TEXT,
  p_phone TEXT DEFAULT NULL,
  p_role_id UUID DEFAULT NULL,
  p_pin_code TEXT DEFAULT NULL,
  p_avatar_url TEXT DEFAULT NULL,
  p_new_password TEXT DEFAULT NULL,
  p_username TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_target_email TEXT;
  v_clean_name TEXT := btrim(COALESCE(p_full_name, ''));
  v_clean_password TEXT := btrim(COALESCE(p_new_password, ''));
  v_clean_username TEXT := CASE
    WHEN p_username IS NULL THEN NULL
    ELSE NULLIF(btrim(p_username), '')
  END;
  v_role_id UUID;
  v_role_code TEXT;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  IF NOT public.has_tenant_permission(p_tenant_id, 'users.manage') THEN
    RAISE EXCEPTION 'Accès refusé : permission de gestion des utilisateurs requise.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.tenant_users
    WHERE tenant_id = p_tenant_id AND user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'Cet utilisateur n’appartient pas à cette entreprise.';
  END IF;

  SELECT lower(btrim(email)) INTO v_target_email
  FROM public.profiles
  WHERE id = p_user_id
  LIMIT 1;

  IF v_target_email = 'manofthetech22@gmail.com' AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Impossible de modifier le compte Super Admin.';
  END IF;

  IF v_clean_username IS NOT NULL THEN
    IF v_clean_username ~ '@' OR length(v_clean_username) < 3 THEN
      RAISE EXCEPTION 'Le nom d’utilisateur doit contenir au moins 3 caractères et ne pas contenir @.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.profiles
      WHERE username IS NOT NULL
        AND btrim(username) <> ''
        AND lower(btrim(username)) = lower(v_clean_username)
        AND id <> p_user_id
    ) THEN
      RAISE EXCEPTION 'Ce nom d’utilisateur est déjà utilisé par un autre compte.';
    END IF;
  END IF;

  IF p_role_id IS NOT NULL THEN
    SELECT id, code INTO v_role_id, v_role_code
    FROM public.roles
    WHERE id = p_role_id
    LIMIT 1;
    IF v_role_code = 'super_admin' AND NOT public.is_super_admin() THEN
      v_role_id := NULL;
    END IF;
  END IF;

  UPDATE public.profiles
  SET full_name = COALESCE(NULLIF(v_clean_name, ''), full_name),
      username = CASE
        WHEN p_username IS NULL THEN username
        ELSE v_clean_username
      END,
      phone = NULLIF(btrim(COALESCE(p_phone, '')), ''),
      avatar_url = CASE
        WHEN p_avatar_url IS NULL THEN avatar_url
        ELSE NULLIF(btrim(p_avatar_url), '')
      END,
      updated_at = v_now
  WHERE id = p_user_id;

  UPDATE public.tenant_users
  SET role_id = COALESCE(v_role_id, role_id),
      pin_code = COALESCE(NULLIF(btrim(COALESCE(p_pin_code, '')), ''), pin_code)
  WHERE tenant_id = p_tenant_id
    AND user_id = p_user_id;

  IF length(v_clean_password) > 0 THEN
    IF length(v_clean_password) < 6 THEN
      RAISE EXCEPTION 'Le nouveau mot de passe doit contenir au moins 6 caractères.';
    END IF;
    IF v_target_email <> 'manofthetech22@gmail.com' THEN
      UPDATE auth.users
      SET encrypted_password = crypt(v_clean_password, gen_salt('bf')),
          email_confirmed_at = COALESCE(email_confirmed_at, v_now),
          updated_at = v_now
      WHERE id = p_user_id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'user_id', p_user_id,
    'updated_at', v_now
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.tenant_update_user_account(UUID, UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;
