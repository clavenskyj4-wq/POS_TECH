-- POS_TECH — Migration 020 :
-- Suppression des données de démonstration (ventes, utilisateurs, produits) du compte Super Admin
-- et verrouillage strict du privilège Super Admin sur manofthetech22@gmail.com uniquement

-- ============================================================
-- 1. VERROUILLAGE STRICT SUPER ADMIN (manofthetech22@gmail.com UNIQUEMENT)
-- ============================================================
UPDATE public.profiles
SET is_platform_super_admin = (lower(btrim(COALESCE(email, ''))) = 'manofthetech22@gmail.com'),
    updated_at = NOW()
WHERE is_platform_super_admin IS DISTINCT FROM (lower(btrim(COALESCE(email, ''))) = 'manofthetech22@gmail.com');

-- Garantir qu'aucun autre compte ne détienne le rôle super_admin dans tenant_users
UPDATE public.tenant_users tu
SET role_id = r_admin.id
FROM public.roles r_sa,
     public.roles r_admin,
     public.profiles p
WHERE tu.role_id = r_sa.id
  AND r_sa.code = 'super_admin'
  AND r_admin.code = 'tenant_admin'
  AND p.id = tu.user_id
  AND lower(btrim(COALESCE(p.email, ''))) <> 'manofthetech22@gmail.com';

-- Empêcher la création ou la promotion d'un autre profil en Super Admin
CREATE OR REPLACE FUNCTION public.enforce_strict_super_admin_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.is_platform_super_admin := (lower(btrim(COALESCE(NEW.email, ''))) = 'manofthetech22@gmail.com');
  IF NEW.is_platform_super_admin = TRUE THEN
    NEW.is_suspended := FALSE;
    NEW.suspended_at := NULL;
    NEW.suspended_reason := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_strict_super_admin_email ON public.profiles;
CREATE TRIGGER trg_enforce_strict_super_admin_email
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_strict_super_admin_email();

-- ============================================================
-- 2. SUPPRESSION DES DONNÉES DE DÉMO DU COMPTE SUPER ADMIN
--    (ventes, utilisateurs supplémentaires, produits, etc.)
-- ============================================================
DO $$
DECLARE
  v_sa_tenant_id CONSTANT UUID := '11111111-1111-4111-8111-111111111111';
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'sale_items',
    'payments',
    'sale_returns',
    'sales',
    'quotes',
    'stock_transfer_items',
    'stock_transfers',
    'inventory_count_lines',
    'inventory_counts',
    'stock_batches',
    'stock_movements',
    'store_stocks',
    'purchase_items',
    'purchases',
    'supplier_payments',
    'loyalty_transactions',
    'promotions',
    'product_barcodes',
    'products',
    'categories',
    'customers',
    'suppliers',
    'cash_transactions',
    'cash_sessions',
    'expenses',
    'mobile_money_transactions',
    'notifications',
    'audit_logs',
    'sync_logs'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format('DELETE FROM public.%I WHERE tenant_id = $1', v_tbl) USING v_sa_tenant_id;
    END IF;
  END LOOP;

  -- Supprimer tous les utilisateurs rattachés au tenant Super Admin sauf manofthetech22@gmail.com
  IF to_regclass('public.tenant_users') IS NOT NULL THEN
    DELETE FROM public.tenant_users tu
    WHERE tu.tenant_id = v_sa_tenant_id
      AND NOT EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = tu.user_id
          AND lower(btrim(COALESCE(p.email, ''))) = 'manofthetech22@gmail.com'
      );
  END IF;

  -- Réinitialiser les soldes de caisse du tenant Super Admin à 0
  IF to_regclass('public.cash_registers') IS NOT NULL THEN
    UPDATE public.cash_registers
    SET opening_balance = 0,
        current_balance = 0
    WHERE tenant_id = v_sa_tenant_id;
  END IF;
END $$;
