-- POS_TECH — Migration 010 : Paiement à crédit (clients autorisés), Grand Livre & Verrouillage Caisse par Code Admin

-- 1. Autorisation de crédit sur les fiches clients
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS credit_authorized BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Mettre à jour les contraintes CHECK pour accepter le mode 'credit'
ALTER TABLE public.sales
  DROP CONSTRAINT IF EXISTS sales_payment_method_check;
ALTER TABLE public.sales
  ADD CONSTRAINT sales_payment_method_check
  CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'credit', 'mixed'));

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_method_check
  CHECK (method IN ('cash', 'card', 'mobile_money', 'credit'));

ALTER TABLE public.cash_transactions
  DROP CONSTRAINT IF EXISTS cash_transactions_payment_method_check;
ALTER TABLE public.cash_transactions
  ADD CONSTRAINT cash_transactions_payment_method_check
  CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'credit'));

-- 3. Vérification côté base : seules les ventes associées à un client autorisé peuvent utiliser le mode 'credit'
CREATE OR REPLACE FUNCTION public.enforce_credit_customer_authorization()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_authorized BOOLEAN;
BEGIN
  IF NEW.payment_method = 'credit' THEN
    IF NEW.customer_id IS NULL THEN
      RAISE EXCEPTION 'Paiement à crédit refusé : un client enregistré est obligatoire.';
    END IF;
    SELECT credit_authorized INTO v_authorized
    FROM public.customers
    WHERE id = NEW.customer_id AND tenant_id = NEW.tenant_id;

    IF COALESCE(v_authorized, FALSE) = FALSE THEN
      RAISE EXCEPTION 'Paiement à crédit refusé : ce client n’est pas autorisé à acheter à crédit.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_credit_customer ON public.sales;
CREATE TRIGGER trg_enforce_credit_customer
  BEFORE INSERT OR UPDATE ON public.sales
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_credit_customer_authorization();

-- 4. RPC sécurisée pour vérifier le Code PIN Administrateur lors de la fermeture / ouverture de Trésorerie
CREATE OR REPLACE FUNCTION public.verify_tenant_admin_pin(
  p_tenant_id UUID,
  p_pin TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_valid BOOLEAN := FALSE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Vérifier que l'appelant appartient bien à cette entreprise
  IF NOT EXISTS (
    SELECT 1 FROM public.tenant_users
    WHERE tenant_id = p_tenant_id AND user_id = v_uid AND is_active = TRUE
  ) THEN
    RETURN FALSE;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_users tu
    JOIN public.roles r ON r.id = tu.role_id
    WHERE tu.tenant_id = p_tenant_id
      AND tu.is_active = TRUE
      AND r.code IN ('super_admin', 'tenant_admin')
      AND tu.pin_code IS NOT NULL
      AND TRIM(tu.pin_code) <> ''
      AND tu.pin_code = TRIM(COALESCE(p_pin, ''))
  ) INTO v_valid;

  RETURN v_valid;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_tenant_admin_pin(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_tenant_admin_pin(UUID, TEXT) TO authenticated;
