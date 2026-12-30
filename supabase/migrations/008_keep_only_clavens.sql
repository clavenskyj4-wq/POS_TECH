-- POS_TECH — Migration 008 : Conserver uniquement le compte Clavens (manofthetech22@gmail.com) et son entreprise principale
-- Exécuter dans Supabase SQL Editor pour purger immédiatement tous les comptes/entreprises de test dans PostgreSQL et Auth.

DO $$
DECLARE
  v_clavens_id UUID;
  v_keep_tenant_id UUID;
BEGIN
  SELECT id INTO v_clavens_id
  FROM public.profiles
  WHERE lower(email) = 'manofthetech22@gmail.com'
     OR lower(full_name) LIKE '%clavens%'
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_clavens_id IS NOT NULL THEN
    -- Promouvoir Clavens en Super Administrateur de la plateforme
    UPDATE public.profiles
    SET is_platform_super_admin = TRUE,
        updated_at = NOW()
    WHERE id = v_clavens_id;

    -- Conserver son entreprise principale (la plus ancienne / active)
    SELECT tu.tenant_id INTO v_keep_tenant_id
    FROM public.tenant_users tu
    WHERE tu.user_id = v_clavens_id
    ORDER BY tu.created_at ASC
    LIMIT 1;

    -- Supprimer toutes les autres entreprises (ON DELETE CASCADE nettoie produits, ventes, clients, etc.)
    IF v_keep_tenant_id IS NOT NULL THEN
      DELETE FROM public.tenants WHERE id <> v_keep_tenant_id;
    END IF;

    -- Supprimer les liaisons d'autres utilisateurs et les autres profils publics
    DELETE FROM public.tenant_users WHERE user_id <> v_clavens_id;
    DELETE FROM public.profiles WHERE id <> v_clavens_id;

    -- Supprimer également les autres comptes dans Supabase Auth (auth.users)
    DELETE FROM auth.users WHERE id <> v_clavens_id;
  END IF;
END $$;

-- RPC sécurisée réservée au Super Admin pour exécuter la purge depuis l'interface SaaS
CREATE OR REPLACE FUNCTION public.admin_purge_demo_accounts()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_clavens_id UUID;
  v_keep_tenant_id UUID;
  v_deleted_tenants INTEGER := 0;
  v_deleted_profiles INTEGER := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Administrateur requis.';
  END IF;

  SELECT id INTO v_clavens_id
  FROM public.profiles
  WHERE lower(email) = 'manofthetech22@gmail.com'
     OR id = auth.uid()
  ORDER BY CASE WHEN lower(email) = 'manofthetech22@gmail.com' THEN 0 ELSE 1 END, created_at ASC
  LIMIT 1;

  IF v_clavens_id IS NULL THEN
    RAISE EXCEPTION 'Compte principal Clavens introuvable.';
  END IF;

  SELECT tu.tenant_id INTO v_keep_tenant_id
  FROM public.tenant_users tu
  WHERE tu.user_id = v_clavens_id
  ORDER BY tu.created_at ASC
  LIMIT 1;

  IF v_keep_tenant_id IS NOT NULL THEN
    DELETE FROM public.tenants WHERE id <> v_keep_tenant_id;
    GET DIAGNOSTICS v_deleted_tenants = ROW_COUNT;
  END IF;

  DELETE FROM public.tenant_users WHERE user_id <> v_clavens_id;
  DELETE FROM public.profiles WHERE id <> v_clavens_id;
  GET DIAGNOSTICS v_deleted_profiles = ROW_COUNT;

  DELETE FROM auth.users WHERE id <> v_clavens_id;

  RETURN jsonb_build_object(
    'kept_user_id', v_clavens_id,
    'kept_tenant_id', v_keep_tenant_id,
    'deleted_tenants', v_deleted_tenants,
    'deleted_profiles', v_deleted_profiles
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_purge_demo_accounts() TO authenticated;
