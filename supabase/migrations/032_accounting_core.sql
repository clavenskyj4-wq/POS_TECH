-- POS_TECH - Module comptable professionnel (socle tenant-isolé)

INSERT INTO public.permissions(code,module,description)
VALUES
  ('accounting.view','Comptabilité','Consulter le plan comptable, journaux, grand livre et états financiers'),
  ('accounting.write','Comptabilité','Créer, valider et corriger des écritures comptables')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM public.roles r JOIN public.permissions p
ON p.code IN ('accounting.view','accounting.write')
WHERE r.code IN ('super_admin','tenant_admin','accountant')
ON CONFLICT(role_id,permission_id) DO NOTHING;

INSERT INTO public.role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM public.roles r JOIN public.permissions p
ON p.code = 'accounting.view'
WHERE r.code = 'manager'
ON CONFLICT(role_id,permission_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.accounting_fiscal_years (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, name),
  CHECK (end_date > start_date)
);

CREATE TABLE IF NOT EXISTS public.accounting_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset','liability','equity','income','expense')),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit')),
  parent_id UUID REFERENCES public.accounting_accounts(id),
  currency TEXT NOT NULL DEFAULT 'HTG',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  allow_manual BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS public.accounting_journals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  journal_type TEXT NOT NULL CHECK (journal_type IN ('sales','purchases','cash','bank','mobile_money','general')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS public.accounting_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  fiscal_year_id UUID NOT NULL REFERENCES public.accounting_fiscal_years(id),
  journal_id UUID NOT NULL REFERENCES public.accounting_journals(id),
  entry_number TEXT NOT NULL,
  entry_date DATE NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validated','cancelled')),
  source_module TEXT NOT NULL,
  source_id TEXT,
  source_reference TEXT,
  correction_of UUID REFERENCES public.accounting_entries(id),
  currency TEXT NOT NULL DEFAULT 'HTG',
  exchange_rate NUMERIC(18,6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  created_by UUID REFERENCES public.profiles(id),
  validated_by UUID REFERENCES public.profiles(id),
  validated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, entry_number),
  UNIQUE (tenant_id, source_module, source_id)
);

CREATE TABLE IF NOT EXISTS public.accounting_entry_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  entry_id UUID NOT NULL REFERENCES public.accounting_entries(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.accounting_accounts(id),
  description TEXT,
  debit NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  debit_base NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (debit_base >= 0),
  credit_base NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (credit_base >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);

CREATE INDEX IF NOT EXISTS idx_accounting_accounts_tenant_code
  ON public.accounting_accounts(tenant_id, code);
CREATE INDEX IF NOT EXISTS idx_accounting_entries_tenant_date
  ON public.accounting_entries(tenant_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_entry_lines_entry
  ON public.accounting_entry_lines(entry_id);
CREATE INDEX IF NOT EXISTS idx_accounting_entry_lines_account
  ON public.accounting_entry_lines(account_id);

ALTER TABLE public.accounting_fiscal_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_entry_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY "accounting_fiscal_years_tenant" ON public.accounting_fiscal_years
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id, 'accounting.write') OR public.is_super_admin());

CREATE POLICY "accounting_accounts_tenant" ON public.accounting_accounts
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id, 'accounting.write') OR public.is_super_admin());

CREATE POLICY "accounting_journals_tenant" ON public.accounting_journals
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id, 'accounting.write') OR public.is_super_admin());

CREATE POLICY "accounting_entries_tenant" ON public.accounting_entries
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id, 'accounting.write') OR public.is_super_admin());

CREATE POLICY "accounting_entry_lines_tenant" ON public.accounting_entry_lines
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id, 'accounting.write') OR public.is_super_admin());

CREATE OR REPLACE FUNCTION public.validate_accounting_entry(p_entry_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_total_debit NUMERIC(18,2);
  v_total_credit NUMERIC(18,2);
  v_status TEXT;
  v_tenant_id UUID;
BEGIN
  SELECT status, tenant_id INTO v_status, v_tenant_id
  FROM public.accounting_entries WHERE id = p_entry_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Écriture comptable introuvable'; END IF;
  IF v_status = 'validated' THEN RAISE EXCEPTION 'Une écriture validée ne peut plus être recalculée'; END IF;
  IF NOT public.has_tenant_permission(v_tenant_id, 'accounting.write') AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Permission comptable insuffisante';
  END IF;
  SELECT COALESCE(SUM(debit_base),0), COALESCE(SUM(credit_base),0)
  INTO v_total_debit, v_total_credit
  FROM public.accounting_entry_lines WHERE entry_id = p_entry_id;
  IF v_total_debit <= 0 OR v_total_debit <> v_total_credit THEN
    RAISE EXCEPTION 'Écriture non équilibrée : débit %, crédit %', v_total_debit, v_total_credit;
  END IF;
  UPDATE public.accounting_entries
  SET status = 'validated',
      validated_by = auth.uid(),
      validated_at = NOW(),
      updated_at = NOW()
  WHERE id = p_entry_id;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.initialize_accounting_for_tenant(p_tenant_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_year INTEGER := EXTRACT(YEAR FROM NOW())::INTEGER;
BEGIN
  IF NOT public.has_tenant_permission(p_tenant_id, 'accounting.write') AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Permission comptable insuffisante';
  END IF;

  INSERT INTO public.accounting_accounts(tenant_id,code,name,account_type,normal_balance)
  VALUES
    (p_tenant_id,'101','Capital', 'equity','credit'),
    (p_tenant_id,'110','Résultat reporté', 'equity','credit'),
    (p_tenant_id,'411','Clients', 'asset','debit'),
    (p_tenant_id,'401','Fournisseurs', 'liability','credit'),
    (p_tenant_id,'512','Banque', 'asset','debit'),
    (p_tenant_id,'531','Caisse espèces', 'asset','debit'),
    (p_tenant_id,'532','MonCash', 'asset','debit'),
    (p_tenant_id,'533','NatCash', 'asset','debit'),
    (p_tenant_id,'607','Achats de marchandises', 'expense','debit'),
    (p_tenant_id,'641','Salaires', 'expense','debit'),
    (p_tenant_id,'661','Charges financières', 'expense','debit'),
    (p_tenant_id,'701','Ventes de marchandises', 'income','credit'),
    (p_tenant_id,'4457','TVA collectée', 'liability','credit'),
    (p_tenant_id,'4456','TVA déductible', 'liability','debit')
  ON CONFLICT (tenant_id, code) DO NOTHING;

  INSERT INTO public.accounting_journals(tenant_id,code,name,journal_type)
  VALUES
    (p_tenant_id,'VT','Journal des ventes','sales'),
    (p_tenant_id,'ACH','Journal des achats','purchases'),
    (p_tenant_id,'CAI','Journal de caisse','cash'),
    (p_tenant_id,'BAN','Journal bancaire','bank'),
    (p_tenant_id,'MM','MonCash / NatCash','mobile_money'),
    (p_tenant_id,'OD','Opérations diverses','general')
  ON CONFLICT (tenant_id, code) DO NOTHING;

  INSERT INTO public.accounting_fiscal_years(tenant_id,name,start_date,end_date,status)
  VALUES (p_tenant_id, v_year::TEXT, make_date(v_year,1,1), make_date(v_year,12,31), 'open')
  ON CONFLICT (tenant_id, name) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_accounting_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'validated' THEN
    RAISE EXCEPTION 'Une écriture validée ne peut pas être supprimée ou modifiée directement';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER accounting_entries_immutable_validated
BEFORE UPDATE OR DELETE ON public.accounting_entries
FOR EACH ROW EXECUTE FUNCTION public.prevent_accounting_mutation();

CREATE OR REPLACE FUNCTION public.prevent_accounting_line_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT status INTO v_status
  FROM public.accounting_entries
  WHERE id = COALESCE(NEW.entry_id, OLD.entry_id);
  IF v_status = 'validated' THEN
    RAISE EXCEPTION 'Les lignes d’une écriture validée ne peuvent pas être modifiées';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER accounting_entry_lines_immutable_validated
BEFORE UPDATE OR DELETE ON public.accounting_entry_lines
FOR EACH ROW EXECUTE FUNCTION public.prevent_accounting_line_mutation();

GRANT SELECT, INSERT, UPDATE ON public.accounting_fiscal_years TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.accounting_accounts TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.accounting_journals TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.accounting_entries TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.accounting_entry_lines TO authenticated;

CREATE OR REPLACE FUNCTION public.post_sale_accounting()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_year_id UUID; v_journal_id UUID; v_entry_id UUID;
  v_debit_account UUID; v_customer_account UUID; v_revenue_account UUID; v_tax_account UUID;
  v_paid NUMERIC(18,2); v_remaining NUMERIC(18,2); v_revenue NUMERIC(18,2);
BEGIN
  IF NEW.status IN ('cancelled','refunded') THEN RETURN NEW; END IF;
  SELECT id INTO v_year_id FROM public.accounting_fiscal_years WHERE tenant_id=NEW.tenant_id AND status='open' ORDER BY start_date DESC LIMIT 1;
  SELECT id INTO v_journal_id FROM public.accounting_journals WHERE tenant_id=NEW.tenant_id AND code='VT' LIMIT 1;
  IF v_year_id IS NULL OR v_journal_id IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_debit_account FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code=
    CASE NEW.payment_method WHEN 'card' THEN '512' WHEN 'credit' THEN '411' WHEN 'mobile_money' THEN '532' ELSE '531' END LIMIT 1;
  SELECT id INTO v_customer_account FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='411' LIMIT 1;
  SELECT id INTO v_revenue_account FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='701' LIMIT 1;
  SELECT id INTO v_tax_account FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='4457' LIMIT 1;
  IF v_debit_account IS NULL OR v_customer_account IS NULL OR v_revenue_account IS NULL THEN RETURN NEW; END IF;
  v_paid := LEAST(GREATEST(NEW.paid_amount,0),NEW.total);
  v_remaining := GREATEST(NEW.total-v_paid,0);
  v_revenue := GREATEST(NEW.total-NEW.tax_amount,0);
  v_entry_id := gen_random_uuid();
  INSERT INTO public.accounting_entries(id,tenant_id,fiscal_year_id,journal_id,entry_number,entry_date,description,status,source_module,source_id,source_reference,currency,created_at,updated_at)
  VALUES(v_entry_id,NEW.tenant_id,v_year_id,v_journal_id,NEW.sale_number,NEW.created_at::DATE,'Vente '||NEW.sale_number,'validated','sales',NEW.id::TEXT,NEW.sale_number,'HTG',NOW(),NOW())
  ON CONFLICT(tenant_id,source_module,source_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF v_paid>0 THEN
    INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,description,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry_id,v_debit_account,'Encaissement vente '||NEW.sale_number,v_paid,0,v_paid,0);
  END IF;
  IF v_remaining>0 THEN
    INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,description,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry_id,v_customer_account,'Créance client '||NEW.sale_number,v_remaining,0,v_remaining,0);
  END IF;
  INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,description,debit,credit,debit_base,credit_base)
  VALUES(NEW.tenant_id,v_entry_id,v_revenue_account,'Chiffre d''affaires '||NEW.sale_number,0,v_revenue,0,v_revenue);
  IF NEW.tax_amount>0 AND v_tax_account IS NOT NULL THEN
    INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,description,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry_id,v_tax_account,'TVA collectée '||NEW.sale_number,0,NEW.tax_amount,0,NEW.tax_amount);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sales_post_accounting ON public.sales;
CREATE TRIGGER sales_post_accounting AFTER INSERT ON public.sales
FOR EACH ROW EXECUTE FUNCTION public.post_sale_accounting();

CREATE OR REPLACE FUNCTION public.post_expense_accounting()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_year_id UUID; v_journal_id UUID; v_entry_id UUID; v_expense_account UUID; v_payment_account UUID;
BEGIN
  SELECT id INTO v_year_id FROM public.accounting_fiscal_years WHERE tenant_id=NEW.tenant_id AND status='open' ORDER BY start_date DESC LIMIT 1;
  SELECT id INTO v_journal_id FROM public.accounting_journals WHERE tenant_id=NEW.tenant_id AND code='OD' LIMIT 1;
  IF v_year_id IS NULL OR v_journal_id IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_expense_account FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='661' LIMIT 1;
  SELECT id INTO v_payment_account FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code=
    CASE NEW.payment_method WHEN 'card' THEN '512' WHEN 'mobile_money' THEN '532' ELSE '531' END LIMIT 1;
  IF v_expense_account IS NULL OR v_payment_account IS NULL THEN RETURN NEW; END IF;
  v_entry_id:=gen_random_uuid();
  INSERT INTO public.accounting_entries(id,tenant_id,fiscal_year_id,journal_id,entry_number,entry_date,description,status,source_module,source_id,currency)
  VALUES(v_entry_id,NEW.tenant_id,v_year_id,v_journal_id,'DEP-'||substr(NEW.id::TEXT,1,8),NEW.expense_date,NEW.description,'validated','expenses',NEW.id::TEXT,'HTG')
  ON CONFLICT(tenant_id,source_module,source_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;
  INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,description,debit,credit,debit_base,credit_base)
  VALUES(NEW.tenant_id,v_entry_id,v_expense_account,NEW.description,NEW.amount,0,NEW.amount,0),
        (NEW.tenant_id,v_entry_id,v_payment_account,NEW.description,0,NEW.amount,0,NEW.amount);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS expenses_post_accounting ON public.expenses;
CREATE TRIGGER expenses_post_accounting AFTER INSERT ON public.expenses
FOR EACH ROW EXECUTE FUNCTION public.post_expense_accounting();

CREATE OR REPLACE FUNCTION public.post_purchase_accounting()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_year UUID; v_journal UUID; v_entry UUID; v_purchase UUID; v_cash UUID; v_supplier UUID;
DECLARE v_paid NUMERIC(18,2); v_remaining NUMERIC(18,2);
BEGIN
  IF NEW.status NOT IN ('partial','received') THEN RETURN NEW; END IF;
  SELECT id INTO v_year FROM public.accounting_fiscal_years WHERE tenant_id=NEW.tenant_id AND status='open' ORDER BY start_date DESC LIMIT 1;
  SELECT id INTO v_journal FROM public.accounting_journals WHERE tenant_id=NEW.tenant_id AND code='ACH' LIMIT 1;
  IF v_year IS NULL OR v_journal IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_purchase FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='607' LIMIT 1;
  SELECT id INTO v_cash FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='531' LIMIT 1;
  SELECT id INTO v_supplier FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='401' LIMIT 1;
  IF v_purchase IS NULL OR v_cash IS NULL OR v_supplier IS NULL THEN RETURN NEW; END IF;
  v_paid:=LEAST(GREATEST(NEW.paid_amount,0),NEW.total_amount);
  v_remaining:=GREATEST(NEW.total_amount-v_paid,0);
  v_entry:=gen_random_uuid();
  INSERT INTO public.accounting_entries(id,tenant_id,fiscal_year_id,journal_id,entry_number,entry_date,description,status,source_module,source_id,source_reference,currency)
  VALUES(v_entry,NEW.tenant_id,v_year,v_journal,NEW.purchase_number,COALESCE(NEW.received_at::DATE,CURRENT_DATE),'Achat '||NEW.purchase_number,'validated','purchases',NEW.id::TEXT,NEW.purchase_number,'HTG')
  ON CONFLICT(tenant_id,source_module,source_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;
  INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
  VALUES(NEW.tenant_id,v_entry,v_purchase,NEW.total_amount,0,NEW.total_amount,0);
  IF v_paid>0 THEN INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry,v_cash,0,v_paid,0,v_paid); END IF;
  IF v_remaining>0 THEN INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry,v_supplier,0,v_remaining,0,v_remaining); END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS purchases_post_accounting ON public.purchases;
CREATE TRIGGER purchases_post_accounting AFTER INSERT OR UPDATE OF status ON public.purchases
FOR EACH ROW EXECUTE FUNCTION public.post_purchase_accounting();

CREATE OR REPLACE FUNCTION public.post_mobile_money_accounting()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_year UUID; v_journal UUID; v_entry UUID; v_provider UUID; v_cash UUID;
DECLARE v_direction TEXT; v_in UUID; v_out UUID;
BEGIN
  IF NEW.status <> 'completed' THEN RETURN NEW; END IF;
  SELECT id INTO v_year FROM public.accounting_fiscal_years WHERE tenant_id=NEW.tenant_id AND status='open' ORDER BY start_date DESC LIMIT 1;
  SELECT id INTO v_journal FROM public.accounting_journals WHERE tenant_id=NEW.tenant_id AND code='MM' LIMIT 1;
  IF v_year IS NULL OR v_journal IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_provider FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code=CASE NEW.provider WHEN 'moncash' THEN '532' ELSE '533' END LIMIT 1;
  SELECT id INTO v_cash FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='531' LIMIT 1;
  IF v_provider IS NULL OR v_cash IS NULL THEN RETURN NEW; END IF;
  v_direction := CASE NEW.tx_type WHEN 'deposit' THEN 'in' WHEN 'withdrawal' THEN 'out' ELSE NEW.balance_direction END;
  IF v_direction IS NULL THEN RETURN NEW; END IF;
  v_entry:=gen_random_uuid();
  INSERT INTO public.accounting_entries(id,tenant_id,fiscal_year_id,journal_id,entry_number,entry_date,description,status,source_module,source_id,source_reference,currency)
  VALUES(v_entry,NEW.tenant_id,v_year,v_journal,NEW.reference,NEW.created_at::DATE,upper(NEW.provider)||' '||NEW.tx_type,'validated','mobile_money',NEW.id::TEXT,NEW.reference,'HTG')
  ON CONFLICT(tenant_id,source_module,source_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF v_direction='in' THEN v_in:=v_provider; v_out:=v_cash; ELSE v_in:=v_cash; v_out:=v_provider; END IF;
  INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
  VALUES(NEW.tenant_id,v_entry,v_in,NEW.total_amount,0,NEW.total_amount,0),
        (NEW.tenant_id,v_entry,v_out,0,NEW.total_amount,0,NEW.total_amount);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mobile_money_post_accounting ON public.mobile_money_transactions;
CREATE TRIGGER mobile_money_post_accounting AFTER INSERT ON public.mobile_money_transactions
FOR EACH ROW EXECUTE FUNCTION public.post_mobile_money_accounting();

CREATE OR REPLACE FUNCTION public.post_cash_movement_accounting()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_year UUID; v_journal UUID; v_entry UUID; v_cash UUID; v_counterpart UUID;
DECLARE v_debit UUID; v_credit UUID;
BEGIN
  IF NEW.type IN ('sale','expense') THEN RETURN NEW; END IF;
  SELECT id INTO v_year FROM public.accounting_fiscal_years WHERE tenant_id=NEW.tenant_id AND status='open' ORDER BY start_date DESC LIMIT 1;
  SELECT id INTO v_journal FROM public.accounting_journals WHERE tenant_id=NEW.tenant_id AND code='CAI' LIMIT 1;
  IF v_year IS NULL OR v_journal IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_cash FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='531' LIMIT 1;
  SELECT id INTO v_counterpart FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code=
    CASE NEW.type WHEN 'in' THEN '101' ELSE '661' END LIMIT 1;
  IF v_cash IS NULL OR v_counterpart IS NULL THEN RETURN NEW; END IF;
  IF NEW.type='out' OR NEW.type='refund' THEN v_debit:=v_counterpart; v_credit:=v_cash;
  ELSE v_debit:=v_cash; v_credit:=v_counterpart; END IF;
  v_entry:=gen_random_uuid();
  INSERT INTO public.accounting_entries(id,tenant_id,fiscal_year_id,journal_id,entry_number,entry_date,description,status,source_module,source_id,currency)
  VALUES(v_entry,NEW.tenant_id,v_year,v_journal,'CAI-'||substr(NEW.id::TEXT,1,8),NEW.created_at::DATE,COALESCE(NEW.description,'Mouvement de caisse'),'validated','cash_transactions',NEW.id::TEXT,'HTG')
  ON CONFLICT(tenant_id,source_module,source_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;
  INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
  VALUES(NEW.tenant_id,v_entry,v_debit,NEW.amount,0,NEW.amount,0),
        (NEW.tenant_id,v_entry,v_credit,0,NEW.amount,0,NEW.amount);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cash_transactions_post_accounting ON public.cash_transactions;
CREATE TRIGGER cash_transactions_post_accounting AFTER INSERT ON public.cash_transactions
FOR EACH ROW EXECUTE FUNCTION public.post_cash_movement_accounting();
