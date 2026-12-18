-- POS_TECH — Migration 027 :
-- 1. Index de performance sur les clés étrangères utilisées par les formulaires & ajouts rapides
-- 2. Durcissement de la résolution d'identifiant de connexion (e-mail / nom d'utilisateur + mot de passe obligatoire)

-- ============================================================
-- 1. INDEX SUR LES CLÉS ÉTRANGÈRES MULTI-TENANT
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_products_tenant_category
  ON public.products (tenant_id, category_id);

CREATE INDEX IF NOT EXISTS idx_products_tenant_supplier
  ON public.products (tenant_id, supplier_id);

CREATE INDEX IF NOT EXISTS idx_purchases_tenant_supplier
  ON public.purchases (tenant_id, supplier_id);

CREATE INDEX IF NOT EXISTS idx_purchase_items_tenant_purchase
  ON public.purchase_items (tenant_id, purchase_id);

CREATE INDEX IF NOT EXISTS idx_purchase_items_tenant_product
  ON public.purchase_items (tenant_id, product_id);

CREATE INDEX IF NOT EXISTS idx_sales_tenant_customer
  ON public.sales (tenant_id, customer_id);

CREATE INDEX IF NOT EXISTS idx_sale_items_tenant_sale
  ON public.sale_items (tenant_id, sale_id);

CREATE INDEX IF NOT EXISTS idx_sale_items_tenant_product
  ON public.sale_items (tenant_id, product_id);

CREATE INDEX IF NOT EXISTS idx_stock_batches_tenant_supplier
  ON public.stock_batches (tenant_id, supplier_id);

CREATE INDEX IF NOT EXISTS idx_quotes_tenant_customer
  ON public.quotes (tenant_id, customer_id);

CREATE INDEX IF NOT EXISTS idx_supplier_payments_tenant_purchase
  ON public.supplier_payments (tenant_id, purchase_id);

CREATE INDEX IF NOT EXISTS idx_employees_tenant_store
  ON public.employees (tenant_id, store_id);

CREATE INDEX IF NOT EXISTS idx_employees_tenant_linked_user
  ON public.employees (tenant_id, linked_user_id);

CREATE INDEX IF NOT EXISTS idx_employee_attendances_tenant_emp
  ON public.employee_attendances (tenant_id, employee_id);

CREATE INDEX IF NOT EXISTS idx_employee_leaves_tenant_emp
  ON public.employee_leaves (tenant_id, employee_id);

CREATE INDEX IF NOT EXISTS idx_employee_payrolls_tenant_emp
  ON public.employee_payrolls (tenant_id, employee_id);

-- ============================================================
-- 2. DURCISSEMENT DE LA RÉSOLUTION D'IDENTIFIANT (EMAIL / USERNAME)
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
      AND COALESCE(is_suspended, FALSE) = FALSE
    LIMIT 1;

    RETURN COALESCE(v_email, v_clean);
  END IF;

  -- 1) Recherche prioritaire par nom d'utilisateur exact (insensible à la casse, comptes actifs)
  SELECT email INTO v_email
  FROM public.profiles
  WHERE username IS NOT NULL
    AND btrim(username) <> ''
    AND lower(btrim(username)) = v_clean
    AND COALESCE(is_suspended, FALSE) = FALSE
  LIMIT 1;

  IF v_email IS NOT NULL THEN
    RETURN v_email;
  END IF;

  -- 2) Repli sécurisé : correspondance unique par nom complet si un seul compte actif correspond
  SELECT COUNT(*), MIN(email)
  INTO v_match_count, v_email
  FROM public.profiles
  WHERE lower(btrim(full_name)) = v_clean
    AND COALESCE(is_suspended, FALSE) = FALSE;

  IF v_match_count = 1 THEN
    RETURN v_email;
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.resolve_login_email(TEXT) IS
  'Résout l''e-mail de connexion à partir d''un e-mail ou nom d''utilisateur actif avant vérification obligatoire du mot de passe.';

GRANT EXECUTE ON FUNCTION public.resolve_login_email(TEXT) TO anon, authenticated;

-- ============================================================
-- 3. RPC DE CONTRÔLE PRÉ-CONNEXION (MOT DE PASSE OBLIGATOIRE)
-- ============================================================
CREATE OR REPLACE FUNCTION public.verify_login_identifier_status(p_identifier TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean TEXT := lower(btrim(COALESCE(p_identifier, '')));
  v_prof RECORD;
BEGIN
  IF v_clean = '' THEN
    RETURN jsonb_build_object(
      'found', FALSE,
      'is_suspended', FALSE,
      'requires_password', TRUE
    );
  END IF;

  SELECT id, COALESCE(is_suspended, FALSE) AS is_suspended
  INTO v_prof
  FROM public.profiles
  WHERE lower(btrim(email)) = v_clean
     OR (username IS NOT NULL AND btrim(username) <> '' AND lower(btrim(username)) = v_clean)
  LIMIT 1;

  IF v_prof.id IS NULL THEN
    RETURN jsonb_build_object(
      'found', FALSE,
      'is_suspended', FALSE,
      'requires_password', TRUE
    );
  END IF;

  RETURN jsonb_build_object(
    'found', TRUE,
    'is_suspended', v_prof.is_suspended,
    'requires_password', TRUE
  );
END;
$$;

COMMENT ON FUNCTION public.verify_login_identifier_status(TEXT) IS
  'Vérifie l''état de l''identifiant avant authentification et impose systématiquement le mot de passe.';

GRANT EXECUTE ON FUNCTION public.verify_login_identifier_status(TEXT) TO anon, authenticated;
