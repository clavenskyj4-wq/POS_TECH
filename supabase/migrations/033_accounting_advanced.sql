-- POS_TECH - Comptabilité avancée : exercices, actifs, analyses et devises

ALTER TABLE public.accounting_entries
  ADD COLUMN IF NOT EXISTS store_id UUID,
  ADD COLUMN IF NOT EXISTS activity_code TEXT,
  ADD COLUMN IF NOT EXISTS fiscal_period TEXT;

CREATE TABLE IF NOT EXISTS public.accounting_exchange_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  currency_from TEXT NOT NULL,
  currency_to TEXT NOT NULL,
  rate NUMERIC(18,6) NOT NULL CHECK (rate > 0),
  effective_date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id,currency_from,currency_to,effective_date)
);

CREATE TABLE IF NOT EXISTS public.accounting_fixed_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  asset_code TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  acquisition_date DATE NOT NULL,
  acquisition_cost NUMERIC(18,2) NOT NULL CHECK (acquisition_cost >= 0),
  residual_value NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (residual_value >= 0),
  useful_life_months INTEGER NOT NULL CHECK (useful_life_months > 0),
  accumulated_depreciation NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (accumulated_depreciation >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disposed','fully_depreciated')),
  store_id UUID,
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id,asset_code)
);

CREATE TABLE IF NOT EXISTS public.accounting_dimensions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  dimension_type TEXT NOT NULL CHECK (dimension_type IN ('store','agency','activity')),
  store_id UUID,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id,dimension_type,code)
);

ALTER TABLE public.accounting_exchange_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_fixed_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_dimensions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "accounting_exchange_rates_tenant" ON public.accounting_exchange_rates
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id,'accounting.write') OR public.is_super_admin());
CREATE POLICY "accounting_fixed_assets_tenant" ON public.accounting_fixed_assets
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id,'accounting.write') OR public.is_super_admin());
CREATE POLICY "accounting_dimensions_tenant" ON public.accounting_dimensions
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id,'accounting.write') OR public.is_super_admin());

CREATE OR REPLACE FUNCTION public.close_accounting_fiscal_year(p_year_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_tenant UUID; v_open_count INTEGER;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.accounting_fiscal_years WHERE id=p_year_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exercice introuvable'; END IF;
  IF NOT public.has_tenant_permission(v_tenant,'accounting.write') AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Permission comptable insuffisante';
  END IF;
  SELECT COUNT(*) INTO v_open_count FROM public.accounting_entries e
  WHERE e.fiscal_year_id=p_year_id AND e.status='draft';
  IF v_open_count>0 THEN RAISE EXCEPTION 'Clôture refusée : % écriture(s) brouillon',v_open_count; END IF;
  UPDATE public.accounting_fiscal_years
  SET status='closed',closed_at=NOW(),closed_by=auth.uid(),updated_at=NOW()
  WHERE id=p_year_id;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_closed_year_entry()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
  SELECT status INTO v_status FROM public.accounting_fiscal_years WHERE id=NEW.fiscal_year_id;
  IF v_status='closed' THEN RAISE EXCEPTION 'Les écritures ne peuvent pas être créées dans un exercice clôturé'; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS accounting_entries_closed_year_guard ON public.accounting_entries;
CREATE TRIGGER accounting_entries_closed_year_guard BEFORE INSERT OR UPDATE ON public.accounting_entries
FOR EACH ROW EXECUTE FUNCTION public.prevent_closed_year_entry();

CREATE OR REPLACE FUNCTION public.compute_depreciation(p_asset_id UUID)
RETURNS NUMERIC LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_asset public.accounting_fixed_assets%ROWTYPE;
DECLARE v_months INTEGER;
BEGIN
  SELECT * INTO v_asset FROM public.accounting_fixed_assets WHERE id=p_asset_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Immobilisation introuvable'; END IF;
  v_months := GREATEST(0,(
    (EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER-EXTRACT(YEAR FROM v_asset.acquisition_date)::INTEGER)*12+
    EXTRACT(MONTH FROM CURRENT_DATE)::INTEGER-EXTRACT(MONTH FROM v_asset.acquisition_date)::INTEGER
  ));
  RETURN ROUND(GREATEST(0,LEAST(
    GREATEST(v_asset.acquisition_cost-v_asset.residual_value,0),
    GREATEST(v_asset.acquisition_cost-v_asset.residual_value,0)*(v_months::NUMERIC/v_asset.useful_life_months)
  ))::NUMERIC,2);
END;
$$;
