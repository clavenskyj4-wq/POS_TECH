-- POS_TECH — Migration 017 (Phases 8 & 9 + Durée des Tarifs & Durcissement Super Admin)

-- ============================================================
-- 1. DURCISSEMENT SUPER ADMIN : STRICTEMENT RÉSERVÉ À manofthetech22@gmail.com
-- ============================================================
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND lower(btrim(COALESCE(p.email, ''))) = 'manofthetech22@gmail.com'
  )
  OR lower(btrim(COALESCE(auth.jwt() ->> 'email', ''))) = 'manofthetech22@gmail.com';
$$;

-- S'assurer qu'aucun autre profil en base n'a le drapeau is_platform_super_admin
UPDATE public.profiles
SET is_platform_super_admin = (lower(btrim(COALESCE(email, ''))) = 'manofthetech22@gmail.com')
WHERE is_platform_super_admin IS DISTINCT FROM (lower(btrim(COALESCE(email, ''))) = 'manofthetech22@gmail.com');

-- ============================================================
-- 2. TABLE PLANS / TARIFS SAAS + CHAMP DURÉE & CALCUL DE DURÉE
--    (Auto-suffisant si la migration 007 n'avait pas encore été exécutée)
-- ============================================================
ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_plan_check;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_plan_check
  CHECK (plan IN ('starter', 'business', 'pro', 'premium', 'enterprise'));

CREATE TABLE IF NOT EXISTS public.saas_plans (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL CHECK (code IN ('starter', 'business', 'premium')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  monthly_price NUMERIC(12,2),
  currency TEXT NOT NULL DEFAULT 'HTG',
  billing_period_label TEXT NOT NULL DEFAULT 'mois',
  duration_value INTEGER DEFAULT 1 CHECK (duration_value IS NULL OR duration_value >= 1),
  duration_unit TEXT DEFAULT 'months' CHECK (duration_unit IN ('days', 'months', 'years')),
  duration_days INTEGER DEFAULT 30 CHECK (duration_days IS NULL OR duration_days >= 1),
  max_users INTEGER,
  max_products INTEGER,
  max_stores INTEGER,
  features JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_popular BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.saas_plans
  ADD COLUMN IF NOT EXISTS duration_value INTEGER DEFAULT 1 CHECK (duration_value IS NULL OR duration_value >= 1),
  ADD COLUMN IF NOT EXISTS duration_unit TEXT DEFAULT 'months' CHECK (duration_unit IN ('days', 'months', 'years')),
  ADD COLUMN IF NOT EXISTS duration_days INTEGER DEFAULT 30 CHECK (duration_days IS NULL OR duration_days >= 1);

ALTER TABLE public.saas_plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS saas_plans_public_read ON public.saas_plans;
CREATE POLICY saas_plans_public_read
  ON public.saas_plans
  FOR SELECT
  USING (is_active = TRUE OR public.is_super_admin());

DROP POLICY IF EXISTS saas_plans_super_admin_write ON public.saas_plans;
CREATE POLICY saas_plans_super_admin_write
  ON public.saas_plans
  FOR ALL
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

INSERT INTO public.saas_plans (
  id, code, name, description, monthly_price, currency, billing_period_label,
  duration_value, duration_unit, duration_days,
  max_users, max_products, max_stores, features, is_popular, is_active, sort_order
) VALUES
  (
    'plan-starter',
    'starter',
    'Starter',
    'Idéal pour les boutiques indépendantes et petits points de vente qui souhaitent structurer leur caisse.',
    NULL,
    'HTG',
    'mois',
    1,
    'months',
    30,
    3,
    1000,
    1,
    '["Point de vente rapide & impression de tickets","Gestion des produits, codes-barres et catégories","Suivi de stock & alertes de seuil minimal","Mode Offline-First pour les ventes prises en charge","Gestion des clients & historique d’achats"]'::jsonb,
    FALSE,
    TRUE,
    1
  ),
  (
    'plan-business',
    'business',
    'Business',
    'Conçu pour les commerces en croissance, supermarchés et pharmacies avec plusieurs collaborateurs.',
    NULL,
    'HTG',
    'mois',
    1,
    'months',
    30,
    15,
    10000,
    3,
    '["Tout le périmètre Starter inclus","Fournisseurs, achats & réceptions de marchandises","Trésorerie, dépenses & suivi des caisses","Rôles et permissions personnalisés par utilisateur","Rapports financiers et exports PDF / Excel","Module MonCash / NatCash configurable"]'::jsonb,
    TRUE,
    TRUE,
    2
  ),
  (
    'plan-premium',
    'premium',
    'Premium',
    'Solution complète pour grossistes, distributeurs et entreprises multi-équipes exigeantes.',
    NULL,
    'HTG',
    'mois',
    1,
    'months',
    30,
    NULL,
    NULL,
    NULL,
    '["Tout le périmètre Business inclus","Capacités étendues configurables selon votre volume","Traçabilité avancée & journal d’audit complet","Synchronisation cloud multi-postes prioritaire","Accompagnement au déploiement de votre espace"]'::jsonb,
    FALSE,
    TRUE,
    3
  )
ON CONFLICT (code) DO NOTHING;

UPDATE public.saas_plans
SET
  duration_value = COALESCE(duration_value, 1),
  duration_unit = COALESCE(duration_unit, 'months'),
  duration_days = COALESCE(duration_days, 30);

