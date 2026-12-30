-- POS_TECH — Migration 019 :
-- Suspension et réactivation des comptes utilisateurs créés (sauf Super Admin)

-- ============================================================
-- 1. COLONNES DE SUSPENSION SUR PUBLIC.PROFILES
-- ============================================================
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS suspended_reason TEXT;

-- Garantir que le compte Super Admin central ne soit jamais suspendu
UPDATE public.profiles
SET is_suspended = FALSE,
    suspended_at = NULL,
    suspended_reason = NULL
WHERE lower(btrim(COALESCE(email, ''))) = 'manofthetech22@gmail.com'
  AND is_suspended = TRUE;

-- ============================================================
-- 2. PROTECTION CONTRE LA SUSPENSION DU SUPER ADMIN & AUTO-MODIFICATION
-- ============================================================
CREATE OR REPLACE FUNCTION public.protect_profile_suspension_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF lower(btrim(COALESCE(NEW.email, ''))) = 'manofthetech22@gmail.com'
     OR NEW.is_platform_super_admin = TRUE THEN
    IF NEW.is_suspended = TRUE THEN
      RAISE EXCEPTION 'Impossible de suspendre le compte Super Admin.';
    END IF;
  END IF;

  IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
    IF NEW.is_suspended IS DISTINCT FROM OLD.is_suspended
       OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at
       OR NEW.suspended_reason IS DISTINCT FROM OLD.suspended_reason
       OR NEW.is_platform_super_admin IS DISTINCT FROM OLD.is_platform_super_admin THEN
      RAISE EXCEPTION 'Privilèges Super Admin requis pour modifier le statut de suspension d’un compte.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_suspension_fields ON public.profiles;
CREATE TRIGGER trg_protect_profile_suspension_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_suspension_fields();

-- ============================================================
-- 3. RPC SUPER ADMIN : SUSPENDRE / RÉACTIVER UN COMPTE UTILISATEUR
-- ============================================================
CREATE OR REPLACE FUNCTION public.admin_toggle_user_suspension(
  p_user_id UUID,
  p_suspend BOOLEAN,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target RECORD;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin requis.';
  END IF;

  SELECT id, email, is_platform_super_admin
  INTO v_target
  FROM public.profiles
  WHERE id = p_user_id
  LIMIT 1;

  IF v_target.id IS NULL THEN
    RAISE EXCEPTION 'Compte utilisateur introuvable.';
  END IF;

  IF lower(btrim(COALESCE(v_target.email, ''))) = 'manofthetech22@gmail.com'
     OR v_target.is_platform_super_admin = TRUE
     OR v_target.id = auth.uid() THEN
    RAISE EXCEPTION 'Le compte Super Admin ne peut pas être suspendu.';
  END IF;

  UPDATE public.profiles
  SET is_suspended = p_suspend,
      suspended_at = CASE WHEN p_suspend THEN v_now ELSE NULL END,
      suspended_reason = CASE WHEN p_suspend THEN NULLIF(btrim(COALESCE(p_reason, '')), '') ELSE NULL END,
      updated_at = v_now
  WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'user_id', p_user_id,
    'is_suspended', p_suspend,
    'processed_at', v_now
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_toggle_user_suspension(UUID, BOOLEAN, TEXT) TO authenticated;
