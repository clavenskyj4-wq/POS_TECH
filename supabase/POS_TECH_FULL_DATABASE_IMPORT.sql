-- ============================================================================
-- POS_TECH — SCRIPT COMPLET D'IMPORTATION BASE DE DONNÉES SUPABASE (PostgreSQL)
-- Consolidation propre et idempotente des migrations 001 à 027
-- ============================================================================
-- Contenu :
--   • 46 tables métier multi-tenant (POS, Stocks, FEFO, Inventaires, Achats,
--     Fournisseurs, Clients, Fidélité, Multi-Magasins, Transferts, Devis,
--     Trésorerie, Caisses/Sessions, Retours, Promotions, MonCash/NatCash,
--     RH & Paie, Facturation SaaS, Notifications, E-mails, Audit immuable)
--   • Rôles & 19 permissions RBAC + matrice role_permissions
--   • Offres SaaS (Starter, Business, Premium) + espace Super Admin plateforme
--   • Row Level Security (RLS) stricte sur toutes les tables + Storage 'product-images'
--   • Triggers anti-manipulation (abonnements, audit, retours, règlements, caisses)
--   • Toutes les fonctions RPC à jour (sans conflits de surcharge) & index FK
--
-- IMPORTANT — COMPTE SUPER ADMIN :
--   Par défaut, le Super Admin plateforme est verrouillé sur :
--     manofthetech22@gmail.com
--   Si vous utilisez une autre adresse sur le nouveau projet Supabase,
--   remplacez 'manofthetech22@gmail.com' dans ce fichier ET dans
--   src/utils/superAdminAuth.ts (constante PLATFORM_SUPER_ADMIN_EMAIL).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. TABLES MULTI-TENANT, ABONNEMENTS & AUTHENTIFICATION (46 TABLES)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  business_type TEXT NOT NULL DEFAULT 'Commerce général',
  email TEXT,
  phone TEXT,
  address TEXT,
  city TEXT,
  country TEXT DEFAULT 'Haïti',
  logo_url TEXT,
  website TEXT,
  signature_url TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'pending_approval', 'suspended', 'trial', 'cancelled')),
  license_key TEXT UNIQUE NOT NULL,
  owner_user_id UUID,
  owner_name TEXT,
  requested_plan TEXT,
  approval_note TEXT,
  approved_at TIMESTAMPTZ,
  approved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tenant_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE CASCADE,
  currency TEXT NOT NULL DEFAULT 'HTG',
  currency_symbol TEXT NOT NULL DEFAULT 'G',
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 10.00 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  date_format TEXT NOT NULL DEFAULT 'DD/MM/YYYY',
  locale TEXT NOT NULL DEFAULT 'fr-FR',
  receipt_width TEXT NOT NULL DEFAULT '80mm' CHECK (receipt_width IN ('58mm', '80mm')),
  receipt_header TEXT NOT NULL DEFAULT 'Merci de votre visite',
  receipt_footer TEXT NOT NULL DEFAULT 'À bientôt ! Conservez votre ticket.',
  allow_partial_payments BOOLEAN NOT NULL DEFAULT TRUE,
  low_stock_default_threshold INTEGER NOT NULL DEFAULT 10,
  mobile_money_fees JSONB,
  refund_auth_threshold NUMERIC(12,2) NOT NULL DEFAULT 5000 CHECK (refund_auth_threshold >= 0),
  inventory_variance_auth_threshold NUMERIC(12,2) NOT NULL DEFAULT 5000 CHECK (inventory_variance_auth_threshold >= 0),
  loyalty_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  loyalty_earn_amount NUMERIC(12,2) NOT NULL DEFAULT 100 CHECK (loyalty_earn_amount > 0),
  loyalty_point_value NUMERIC(12,2) NOT NULL DEFAULT 1 CHECK (loyalty_point_value >= 0),
  exchange_rates JSONB NOT NULL DEFAULT '{}'::jsonb,
  pos_pin_lock_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  plan TEXT NOT NULL DEFAULT 'starter'
    CHECK (plan IN ('starter', 'business', 'pro', 'premium', 'enterprise')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'pending_approval', 'past_due', 'trialing', 'suspended', 'cancelled')),
  monthly_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  max_users INTEGER NOT NULL DEFAULT 25,
  max_products INTEGER NOT NULL DEFAULT 10000,
  max_stores INTEGER,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trial_ends_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '365 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  username TEXT,
  email TEXT NOT NULL,
  phone TEXT,
  avatar_url TEXT,
  is_platform_super_admin BOOLEAN NOT NULL DEFAULT FALSE,
  is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  suspended_at TIMESTAMPTZ,
  suspended_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tenants_owner_user_id_fkey'
  ) THEN
    ALTER TABLE public.tenants
      ADD CONSTRAINT tenants_owner_user_id_fkey
      FOREIGN KEY (owner_user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL CHECK (code IN ('super_admin', 'tenant_admin', 'manager', 'cashier', 'stock_keeper', 'accountant')),
  name TEXT NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS public.permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  module TEXT NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  UNIQUE(role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS public.tenant_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES public.roles(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  pin_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'Package',
  color TEXT NOT NULL DEFAULT '#0875F9',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, name)
);

CREATE TABLE IF NOT EXISTS public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  contact_name TEXT,
  email TEXT,
  phone TEXT,
  address TEXT,
  balance_owed NUMERIC(12,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT,
  sku TEXT NOT NULL,
  barcode TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  image_url TEXT,
  purchase_price NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  sale_price NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (sale_price >= 0),
  stock_qty INTEGER NOT NULL DEFAULT 0,
  min_stock_threshold INTEGER NOT NULL DEFAULT 10,
  unit TEXT NOT NULL DEFAULT 'unité',
  expiration_date DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, sku)
);

CREATE TABLE IF NOT EXISTS public.product_barcodes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  barcode TEXT NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, barcode)
);

CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  address TEXT,
  balance_due NUMERIC(12,2) NOT NULL DEFAULT 0,
  store_credit_balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (store_credit_balance >= 0),
  credit_authorized BOOLEAN NOT NULL DEFAULT FALSE,
  loyalty_points INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0),
  loyalty_lifetime_points INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_lifetime_points >= 0),
  loyalty_tier TEXT NOT NULL DEFAULT 'bronze' CHECK (loyalty_tier IN ('bronze', 'silver', 'gold', 'platinum')),
  total_spent NUMERIC(12,2) NOT NULL DEFAULT 0,
  visit_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  store_type TEXT NOT NULL DEFAULT 'retail' CHECK (store_type IN ('retail', 'warehouse')),
  phone TEXT,
  address TEXT,
  city TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, code)
);

CREATE TABLE IF NOT EXISTS public.store_stocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  min_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (min_stock_threshold >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, store_id, product_id)
);

CREATE TABLE IF NOT EXISTS public.sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_op_id UUID NOT NULL,
  sale_number TEXT NOT NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  cashier_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  cashier_name TEXT NOT NULL,
  store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  store_name TEXT,
  subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  promo_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  applied_promotions JSONB,
  loyalty_points_earned INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points_earned >= 0),
  loyalty_points_redeemed INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points_redeemed >= 0),
  loyalty_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (loyalty_discount_amount >= 0),
  total NUMERIC(12,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  change_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'credit', 'store_credit', 'mixed')),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'partial', 'cancelled', 'refunded')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, client_op_id),
  UNIQUE(tenant_id, sale_number)
);

CREATE TABLE IF NOT EXISTS public.sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(12,2) NOT NULL CHECK (line_total >= 0)
);

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'mobile_money', 'credit', 'store_credit')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  purchase_number TEXT NOT NULL,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT NOT NULL,
  total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'partial', 'received', 'cancelled')),
  received_at TIMESTAMPTZ,
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, purchase_number)
);

CREATE TABLE IF NOT EXISTS public.purchase_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  purchase_id UUID NOT NULL REFERENCES public.purchases(id) ON DELETE CASCADE,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  received_qty INTEGER NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  unit_cost NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0),
  sale_price NUMERIC(12,2),
  line_total NUMERIC(12,2) NOT NULL CHECK (line_total >= 0)
);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL,
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'in', 'out', 'adjustment', 'inventory', 'sale', 'purchase', 'return', 'exchange', 'transfer_in', 'transfer_out'
  )),
  quantity_delta INTEGER NOT NULL,
  previous_qty INTEGER NOT NULL,
  new_qty INTEGER NOT NULL,
  reference_id UUID,
  reason TEXT,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.cash_registers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Caisse Principale',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opening_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  current_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  opened_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  opened_by_name TEXT,
  store_name TEXT DEFAULT 'Magasin principal',
  active_session_id UUID,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.cash_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  register_id UUID NOT NULL REFERENCES public.cash_registers(id) ON DELETE CASCADE,
  session_number TEXT NOT NULL,
  store_name TEXT NOT NULL DEFAULT 'Magasin principal',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  opened_by_name TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opening_balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
  closed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  closed_by_name TEXT,
  closed_at TIMESTAMPTZ,
  expected_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  actual_balance NUMERIC(12,2),
  variance_amount NUMERIC(12,2),
  variance_status TEXT CHECK (variance_status IN ('exact', 'surplus', 'shortage')),
  sales_cash_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_card_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_mobile_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_credit_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_count INTEGER NOT NULL DEFAULT 0,
  cash_in_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  cash_out_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  expenses_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  refunds_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  denomination_counts JSONB,
  closing_notes TEXT,
  authorized_by TEXT,
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, session_number)
);

CREATE TABLE IF NOT EXISTS public.cash_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  register_id UUID NOT NULL REFERENCES public.cash_registers(id) ON DELETE CASCADE,
  session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('in', 'out', 'sale', 'expense', 'refund')),
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'credit', 'store_credit')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  description TEXT NOT NULL,
  reference_id UUID,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'card', 'mobile_money')),
  description TEXT NOT NULL,
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical', 'success')),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  category TEXT NOT NULL DEFAULT 'general',
  target_tenant_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.email_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL CHECK (notification_type IN ('approval_request', 'approval_active')),
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  html_body TEXT NOT NULL,
  text_body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('sent', 'queued', 'failed')),
  provider TEXT,
  error_message TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  action TEXT NOT NULL,
  operation_type TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  entity_label TEXT,
  old_value TEXT,
  new_value TEXT,
  store_name TEXT DEFAULT 'Magasin principal',
  details TEXT,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.sync_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  records_pushed INTEGER NOT NULL DEFAULT 0,
  records_pulled INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('success', 'partial', 'failed')),
  error_message TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.mobile_money_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  reference TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('moncash', 'natcash')),
  tx_type TEXT NOT NULL CHECK (tx_type IN ('deposit', 'withdrawal', 'transfer')),
  phone_number TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  fee NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (fee >= 0),
  total_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  cashier_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  cashier_name TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, reference)
);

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

CREATE TABLE IF NOT EXISTS public.saas_trial_config (
  id TEXT PRIMARY KEY DEFAULT 'default',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  trial_days INTEGER NOT NULL DEFAULT 7 CHECK (trial_days >= 1 AND trial_days <= 90),
  max_users INTEGER DEFAULT 5 CHECK (max_users IS NULL OR max_users >= 1),
  max_products INTEGER DEFAULT 2000 CHECK (max_products IS NULL OR max_products >= 1),
  max_stores INTEGER DEFAULT 1 CHECK (max_stores IS NULL OR max_stores >= 1),
  title TEXT NOT NULL DEFAULT 'Essai gratuit indépendant',
  description TEXT NOT NULL DEFAULT 'Testez POS_TECH gratuitement dans un espace complet et isolé, indépendamment des formules tarifaires.',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.sale_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  return_number TEXT NOT NULL,
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE RESTRICT,
  sale_number TEXT NOT NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name TEXT,
  return_type TEXT NOT NULL CHECK (return_type IN ('partial_refund', 'full_refund', 'exchange')),
  refund_method TEXT NOT NULL CHECK (refund_method IN ('cash', 'card', 'mobile_money', 'store_credit', 'exchange_even', 'mixed')),
  return_condition TEXT NOT NULL DEFAULT 'restock' CHECK (return_condition IN ('restock', 'damaged', 'mixed')),
  reason TEXT NOT NULL,
  returned_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  exchange_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  net_refund_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  net_additional_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
  store_credit_code TEXT,
  store_credit_issued NUMERIC(12,2) NOT NULL DEFAULT 0,
  returned_items JSONB NOT NULL,
  exchange_items JSONB,
  session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
  store_name TEXT NOT NULL DEFAULT 'Magasin principal',
  processed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  processed_by_name TEXT NOT NULL,
  authorized_by TEXT,
  reference_code TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, return_number)
);

CREATE TABLE IF NOT EXISTS public.promotions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  description TEXT,
  promo_type TEXT NOT NULL CHECK (promo_type IN ('percentage', 'fixed_amount', 'buy_x_get_y', 'promo_price', 'wholesale_price', 'retail_price')),
  scope_type TEXT NOT NULL DEFAULT 'all' CHECK (scope_type IN ('all', 'products', 'categories')),
  product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  category_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  customer_scope TEXT NOT NULL DEFAULT 'all' CHECK (customer_scope IN ('all', 'specific_customers', 'registered')),
  customer_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  discount_value NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  buy_qty INTEGER NOT NULL DEFAULT 2 CHECK (buy_qty >= 1),
  get_qty INTEGER NOT NULL DEFAULT 1 CHECK (get_qty >= 0),
  min_qty INTEGER NOT NULL DEFAULT 1 CHECK (min_qty >= 1),
  min_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (min_amount >= 0),
  max_uses INTEGER,
  uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count >= 0),
  stackable BOOLEAN NOT NULL DEFAULT FALSE,
  priority INTEGER NOT NULL DEFAULT 10,
  season_label TEXT,
  start_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  end_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stock_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL,
  batch_number TEXT NOT NULL,
  expiration_date DATE,
  initial_qty INTEGER NOT NULL DEFAULT 0 CHECK (initial_qty >= 0),
  remaining_qty INTEGER NOT NULL DEFAULT 0 CHECK (remaining_qty >= 0),
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  purchase_id UUID REFERENCES public.purchases(id) ON DELETE SET NULL,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT,
  notes TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, product_id, batch_number)
);

CREATE TABLE IF NOT EXISTS public.inventory_counts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  count_number TEXT NOT NULL,
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  category_name TEXT NOT NULL DEFAULT 'Tout le catalogue',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated', 'cancelled')),
  total_items INTEGER NOT NULL DEFAULT 0,
  discrepancy_items INTEGER NOT NULL DEFAULT 0,
  variance_qty INTEGER NOT NULL DEFAULT 0,
  variance_cost_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  notes TEXT,
  counted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  counted_by_name TEXT NOT NULL,
  validated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  validated_by_name TEXT,
  authorized_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  validated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, count_number)
);

CREATE TABLE IF NOT EXISTS public.inventory_count_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  count_id UUID NOT NULL REFERENCES public.inventory_counts(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
  barcode TEXT NOT NULL DEFAULT '',
  expected_qty INTEGER NOT NULL DEFAULT 0,
  counted_qty INTEGER NOT NULL DEFAULT 0,
  variance_qty INTEGER NOT NULL DEFAULT 0,
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  variance_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS public.supplier_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  payment_number TEXT NOT NULL,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE CASCADE,
  supplier_name TEXT NOT NULL,
  purchase_id UUID REFERENCES public.purchases(id) ON DELETE SET NULL,
  purchase_number TEXT,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer')),
  reference TEXT,
  notes TEXT,
  session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
  paid_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  paid_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, payment_number)
);

CREATE TABLE IF NOT EXISTS public.loyalty_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  customer_name TEXT NOT NULL,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('earn', 'redeem', 'convert_credit', 'adjust', 'bonus')),
  points_delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  monetary_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  sale_id UUID REFERENCES public.sales(id) ON DELETE SET NULL,
  sale_number TEXT,
  reference_code TEXT NOT NULL,
  notes TEXT,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, reference_code)
);

CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  transfer_number TEXT NOT NULL,
  from_store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  from_store_name TEXT NOT NULL,
  to_store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  to_store_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_transit' CHECK (status IN ('in_transit', 'received', 'cancelled')),
  total_items INTEGER NOT NULL DEFAULT 0,
  total_qty INTEGER NOT NULL DEFAULT 0,
  total_cost_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  received_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  received_by_name TEXT,
  received_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, transfer_number)
);

CREATE TABLE IF NOT EXISTS public.stock_transfer_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  transfer_id UUID NOT NULL REFERENCES public.stock_transfers(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  line_cost NUMERIC(12,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.quotes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  quote_number TEXT NOT NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name TEXT,
  store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  store_name TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'accepted', 'converted', 'expired', 'cancelled')),
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  total NUMERIC(12,2) NOT NULL DEFAULT 0,
  valid_until DATE NOT NULL,
  notes TEXT,
  converted_sale_id UUID REFERENCES public.sales(id) ON DELETE SET NULL,
  converted_sale_number TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, quote_number)
);

CREATE TABLE IF NOT EXISTS public.saas_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL UNIQUE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  tenant_name TEXT NOT NULL,
  plan TEXT NOT NULL,
  billing_cycle TEXT NOT NULL DEFAULT 'annual'
    CHECK (billing_cycle IN ('monthly', 'annual', 'setup')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'paid'
    CHECK (status IN ('paid', 'pending', 'overdue', 'cancelled')),
  payment_method TEXT NOT NULL DEFAULT 'mobile_money',
  payment_reference TEXT,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  paid_at TIMESTAMPTZ,
  notes TEXT,
  issued_by TEXT NOT NULL DEFAULT 'Super Admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_code TEXT NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  avatar_url TEXT,
  job_title TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT 'Vente & Caisse',
  contract_type TEXT NOT NULL DEFAULT 'cdi'
    CHECK (contract_type IN ('cdi', 'cdd', 'part_time', 'daily', 'intern')),
  hire_date DATE NOT NULL DEFAULT CURRENT_DATE,
  base_salary NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  pay_frequency TEXT NOT NULL DEFAULT 'monthly'
    CHECK (pay_frequency IN ('monthly', 'biweekly', 'weekly', 'daily')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'on_leave', 'suspended', 'terminated')),
  store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  store_name TEXT,
  linked_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  emergency_contact_name TEXT,
  emergency_contact_phone TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, employee_code)
);

CREATE TABLE IF NOT EXISTS public.employee_attendances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  employee_name TEXT NOT NULL,
  attendance_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'present'
    CHECK (status IN ('present', 'late', 'absent', 'leave')),
  check_in TEXT,
  check_out TEXT,
  hours_worked NUMERIC(6,2),
  notes TEXT,
  recorded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, employee_id, attendance_date)
);

CREATE TABLE IF NOT EXISTS public.employee_leaves (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  employee_name TEXT NOT NULL,
  leave_type TEXT NOT NULL DEFAULT 'annual'
    CHECK (leave_type IN ('annual', 'sick', 'personal', 'maternity', 'unpaid')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days_count INTEGER NOT NULL DEFAULT 1 CHECK (days_count >= 1),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  reason TEXT,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.employee_payrolls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  payroll_number TEXT NOT NULL,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  employee_name TEXT NOT NULL,
  job_title TEXT,
  period_month TEXT NOT NULL,
  base_salary NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  bonuses NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (bonuses >= 0),
  deductions NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (deductions >= 0),
  net_salary NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (net_salary >= 0),
  payment_method TEXT NOT NULL DEFAULT 'cash'
    CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'paid')),
  paid_at TIMESTAMPTZ,
  expense_id UUID,
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, payroll_number)
);

-- Colonnes additionnelles idempotentes (si exécuté sur une base existante)
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS supplier_name TEXT,
  ADD COLUMN IF NOT EXISTS expiration_date DATE;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username TEXT,
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS suspended_reason TEXT;

-- ============================================================================
-- 2. INDEXES DE PERFORMANCE MULTI-TENANT & CLÉS ÉTRANGÈRES
-- ============================================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_unique
  ON public.profiles (lower(btrim(username)))
  WHERE username IS NOT NULL AND btrim(username) <> '';

CREATE INDEX IF NOT EXISTS idx_products_tenant ON public.products(tenant_id);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON public.products(tenant_id, barcode);
CREATE INDEX IF NOT EXISTS idx_products_supplier_id ON public.products(supplier_id);
CREATE INDEX IF NOT EXISTS idx_products_tenant_category ON public.products(tenant_id, category_id);
CREATE INDEX IF NOT EXISTS idx_products_tenant_supplier ON public.products(tenant_id, supplier_id);

CREATE INDEX IF NOT EXISTS idx_sales_tenant_date ON public.sales(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_tenant_customer ON public.sales(tenant_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON public.sale_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_tenant_sale ON public.sale_items(tenant_id, sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_tenant_product ON public.sale_items(tenant_id, product_id);

CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant ON public.stock_movements(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customers_tenant ON public.customers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_tenant ON public.suppliers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_purchases_tenant ON public.purchases(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchases_tenant_supplier ON public.purchases(tenant_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_items_tenant_purchase ON public.purchase_items(tenant_id, purchase_id);
CREATE INDEX IF NOT EXISTS idx_purchase_items_tenant_product ON public.purchase_items(tenant_id, product_id);

CREATE INDEX IF NOT EXISTS idx_cash_tx_tenant ON public.cash_transactions(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cash_sessions_tenant ON public.cash_sessions(tenant_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_cash_sessions_register ON public.cash_sessions(register_id, status);
CREATE INDEX IF NOT EXISTS idx_cash_tx_session ON public.cash_transactions(session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant ON public.audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_op_type ON public.audit_logs(tenant_id, operation_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_logs_tenant ON public.sync_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mobile_money_tx_tenant_date ON public.mobile_money_transactions(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_notifications_tenant ON public.email_notifications(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_notifications_type ON public.email_notifications(notification_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sale_returns_tenant ON public.sale_returns(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_returns_sale ON public.sale_returns(sale_id);
CREATE INDEX IF NOT EXISTS idx_promotions_tenant ON public.promotions(tenant_id, is_active, priority);
CREATE INDEX IF NOT EXISTS idx_stock_batches_tenant_prod ON public.stock_batches(tenant_id, product_id, expiration_date);
CREATE INDEX IF NOT EXISTS idx_stock_batches_exp ON public.stock_batches(tenant_id, expiration_date) WHERE remaining_qty > 0;
CREATE INDEX IF NOT EXISTS idx_stock_batches_tenant_supplier ON public.stock_batches(tenant_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_inventory_counts_tenant ON public.inventory_counts(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_count_lines_count ON public.inventory_count_lines(count_id);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_tenant ON public.supplier_payments(tenant_id, supplier_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_tenant_purchase ON public.supplier_payments(tenant_id, purchase_id);

CREATE INDEX IF NOT EXISTS idx_stores_tenant ON public.stores(tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_store_stocks_store ON public.store_stocks(tenant_id, store_id);
CREATE INDEX IF NOT EXISTS idx_store_stocks_prod ON public.store_stocks(tenant_id, product_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_tx_customer ON public.loyalty_transactions(tenant_id, customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_transfers_tenant ON public.stock_transfers(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer ON public.stock_transfer_items(transfer_id);
CREATE INDEX IF NOT EXISTS idx_quotes_tenant ON public.quotes(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_quotes_tenant_customer ON public.quotes(tenant_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_saas_invoices_tenant ON public.saas_invoices(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_saas_invoices_status ON public.saas_invoices(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_employees_tenant_status ON public.employees(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_employees_tenant_dept ON public.employees(tenant_id, department);
CREATE INDEX IF NOT EXISTS idx_employees_tenant_store ON public.employees(tenant_id, store_id);
CREATE INDEX IF NOT EXISTS idx_employees_tenant_linked_user ON public.employees(tenant_id, linked_user_id);
CREATE INDEX IF NOT EXISTS idx_employee_attendances_tenant_date ON public.employee_attendances(tenant_id, attendance_date DESC);
CREATE INDEX IF NOT EXISTS idx_employee_attendances_tenant_emp ON public.employee_attendances(tenant_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_employee_leaves_tenant_status ON public.employee_leaves(tenant_id, status, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_employee_leaves_tenant_emp ON public.employee_leaves(tenant_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_employee_payrolls_tenant_period ON public.employee_payrolls(tenant_id, period_month DESC, status);
CREATE INDEX IF NOT EXISTS idx_employee_payrolls_tenant_emp ON public.employee_payrolls(tenant_id, employee_id);

-- ============================================================================
-- 3. FONCTIONS UTILITAIRES DE SÉCURITÉ MULTI-TENANT
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE SQL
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

CREATE OR REPLACE FUNCTION public.get_user_tenant_ids()
RETURNS SETOF UUID
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tenant_id
  FROM public.tenant_users
  WHERE user_id = auth.uid() AND is_active = TRUE;
$$;

CREATE OR REPLACE FUNCTION public.has_tenant_permission(p_tenant_id UUID, p_perm TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_users tu
    JOIN public.role_permissions rp ON rp.role_id = tu.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE tu.user_id = auth.uid()
      AND tu.tenant_id = p_tenant_id
      AND tu.is_active = TRUE
      AND p.code = p_perm
  ) OR public.is_super_admin();
$$;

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
      LEFT JOIN public.saas_trial_config tc ON tc.id = 'default'
      WHERE t.id = p_tenant_id
        AND t.status IN ('active', 'trial')
        AND (
          s.status = 'active'
          OR (
            s.status = 'trialing'
            AND LEAST(
              COALESCE(s.trial_ends_at, s.expires_at),
              COALESCE(s.starts_at, t.created_at)
                + make_interval(days => GREATEST(1, LEAST(90, COALESCE(tc.trial_days, 7))))
            ) > NOW()
          )
        )
    );
$$;

-- ============================================================================
-- 4. ROW LEVEL SECURITY (RLS) SUR TOUTES LES 46 TABLES
-- ============================================================================

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOR tbl IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
  END LOOP;
END $$;

-- Tenants, Settings, Subscriptions
DROP POLICY IF EXISTS "tenants_select" ON public.tenants;
CREATE POLICY "tenants_select" ON public.tenants FOR SELECT
  USING (id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS "tenants_admin_write" ON public.tenants;
CREATE POLICY "tenants_admin_write" ON public.tenants FOR ALL
  USING (public.is_super_admin() OR public.has_tenant_permission(id, 'settings.manage'))
  WITH CHECK (public.is_super_admin() OR public.has_tenant_permission(id, 'settings.manage'));

DROP POLICY IF EXISTS "tenant_settings_isolation" ON public.tenant_settings;
CREATE POLICY "tenant_settings_isolation" ON public.tenant_settings FOR ALL
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.is_super_admin() OR public.has_tenant_permission(tenant_id, 'settings.manage'));

DROP POLICY IF EXISTS "subscriptions_isolation" ON public.subscriptions;
CREATE POLICY "subscriptions_isolation" ON public.subscriptions FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS "subscriptions_super_admin" ON public.subscriptions;
CREATE POLICY "subscriptions_super_admin" ON public.subscriptions FOR ALL
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- Profiles & RBAC
DROP POLICY IF EXISTS "profiles_self_or_colleague" ON public.profiles;
CREATE POLICY "profiles_self_or_colleague" ON public.profiles FOR SELECT
  USING (
    id = auth.uid()
    OR public.is_super_admin()
    OR id IN (SELECT user_id FROM public.tenant_users WHERE tenant_id IN (SELECT public.get_user_tenant_ids()))
  );

DROP POLICY IF EXISTS "profiles_self_update" ON public.profiles;
CREATE POLICY "profiles_self_update" ON public.profiles FOR UPDATE
  USING (id = auth.uid() OR public.is_super_admin());

DROP POLICY IF EXISTS "roles_read_all" ON public.roles;
CREATE POLICY "roles_read_all" ON public.roles FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "permissions_read_all" ON public.permissions;
CREATE POLICY "permissions_read_all" ON public.permissions FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "role_permissions_read_all" ON public.role_permissions;
CREATE POLICY "role_permissions_read_all" ON public.role_permissions FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "tenant_users_isolation" ON public.tenant_users;
CREATE POLICY "tenant_users_isolation" ON public.tenant_users FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS "tenant_users_manage" ON public.tenant_users;
CREATE POLICY "tenant_users_manage" ON public.tenant_users FOR ALL
  USING (public.is_super_admin() OR public.has_tenant_permission(tenant_id, 'users.manage'))
  WITH CHECK (public.is_super_admin() OR public.has_tenant_permission(tenant_id, 'users.manage'));

-- Tables métier standard (isolation stricte par tenant_id)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOR tbl IN
    SELECT unnest(ARRAY[
      'categories', 'products', 'product_barcodes', 'customers', 'suppliers',
      'sales', 'sale_items', 'payments', 'purchases', 'purchase_items',
      'stock_movements', 'cash_registers', 'cash_transactions', 'expenses',
      'notifications', 'sync_logs', 'mobile_money_transactions'
    ])
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_tenant_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin()) WITH CHECK (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());',
      tbl || '_tenant_isolation',
      tbl
    );
  END LOOP;
END $$;

-- Notifications globales Super Admin & E-mails d'approbation
DROP POLICY IF EXISTS "notifications_super_admin_all" ON public.notifications;
CREATE POLICY "notifications_super_admin_all" ON public.notifications
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS "email_notifications_super_admin_all" ON public.email_notifications;
CREATE POLICY "email_notifications_super_admin_all" ON public.email_notifications
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS "email_notifications_tenant_select" ON public.email_notifications;
CREATE POLICY "email_notifications_tenant_select" ON public.email_notifications
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_users tu
      WHERE tu.tenant_id = email_notifications.tenant_id
        AND tu.user_id = auth.uid()
        AND tu.is_active = TRUE
    )
  );

DROP POLICY IF EXISTS "email_notifications_tenant_insert_request" ON public.email_notifications;
CREATE POLICY "email_notifications_tenant_insert_request" ON public.email_notifications
  FOR INSERT TO authenticated
  WITH CHECK (
    notification_type = 'approval_request'
    AND EXISTS (
      SELECT 1 FROM public.tenant_users tu
      WHERE tu.tenant_id = email_notifications.tenant_id
        AND tu.user_id = auth.uid()
        AND tu.is_active = TRUE
    )
  );

-- Audit Logs (lecture autorisée + insertion uniquement)
DROP POLICY IF EXISTS audit_logs_tenant_isolation ON public.audit_logs;
DROP POLICY IF EXISTS audit_logs_select_authorized ON public.audit_logs;
CREATE POLICY audit_logs_select_authorized ON public.audit_logs
  FOR SELECT
  USING (
    public.is_super_admin()
    OR (
      tenant_id IN (SELECT public.get_user_tenant_ids())
      AND (
        public.has_tenant_permission(tenant_id, 'audit.view')
        OR public.has_tenant_permission(tenant_id, 'users.manage')
        OR public.has_tenant_permission(tenant_id, 'settings.manage')
      )
    )
  );

DROP POLICY IF EXISTS audit_logs_insert_tenant ON public.audit_logs;
CREATE POLICY audit_logs_insert_tenant ON public.audit_logs
  FOR INSERT
  WITH CHECK (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

-- Cash Sessions
DROP POLICY IF EXISTS cash_sessions_select ON public.cash_sessions;
CREATE POLICY cash_sessions_select ON public.cash_sessions
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS cash_sessions_insert ON public.cash_sessions;
CREATE POLICY cash_sessions_insert ON public.cash_sessions
  FOR INSERT WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'treasury.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS cash_sessions_update_open ON public.cash_sessions;
CREATE POLICY cash_sessions_update_open ON public.cash_sessions
  FOR UPDATE
  USING ((tenant_id IN (SELECT public.get_user_tenant_ids()) AND status = 'open' AND is_locked = FALSE) OR public.is_super_admin())
  WITH CHECK (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

-- SaaS Plans & Invoices
DROP POLICY IF EXISTS saas_plans_public_read ON public.saas_plans;
CREATE POLICY saas_plans_public_read ON public.saas_plans
  FOR SELECT USING (is_active = TRUE OR public.is_super_admin());

DROP POLICY IF EXISTS saas_plans_super_admin_write ON public.saas_plans;
CREATE POLICY saas_plans_super_admin_write ON public.saas_plans
  FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS saas_trial_config_public_read ON public.saas_trial_config;
CREATE POLICY saas_trial_config_public_read ON public.saas_trial_config
  FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS saas_trial_config_super_admin_write ON public.saas_trial_config;
CREATE POLICY saas_trial_config_super_admin_write ON public.saas_trial_config
  FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS saas_invoices_select ON public.saas_invoices;
CREATE POLICY saas_invoices_select ON public.saas_invoices
  FOR SELECT USING (public.is_super_admin() OR tenant_id IN (SELECT public.get_user_tenant_ids()));

DROP POLICY IF EXISTS saas_invoices_write ON public.saas_invoices;
CREATE POLICY saas_invoices_write ON public.saas_invoices
  FOR ALL USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- Sale Returns & Promotions
DROP POLICY IF EXISTS sale_returns_select ON public.sale_returns;
CREATE POLICY sale_returns_select ON public.sale_returns
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS sale_returns_insert ON public.sale_returns;
CREATE POLICY sale_returns_insert ON public.sale_returns
  FOR INSERT WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'sales.refund') OR
      public.has_tenant_permission(tenant_id, 'pos.sell')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS promotions_select ON public.promotions;
CREATE POLICY promotions_select ON public.promotions
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS promotions_write ON public.promotions;
CREATE POLICY promotions_write ON public.promotions
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'promotions.manage') OR
      public.has_tenant_permission(tenant_id, 'products.write') OR
      public.has_tenant_permission(tenant_id, 'settings.manage')
    )) OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'promotions.manage') OR
      public.has_tenant_permission(tenant_id, 'products.write') OR
      public.has_tenant_permission(tenant_id, 'settings.manage')
    )) OR public.is_super_admin()
  );

-- Stock Batches, Inventory Counts, Supplier Payments
DROP POLICY IF EXISTS stock_batches_select ON public.stock_batches;
CREATE POLICY stock_batches_select ON public.stock_batches
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS stock_batches_write ON public.stock_batches;
CREATE POLICY stock_batches_write ON public.stock_batches
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS inventory_counts_select ON public.inventory_counts;
CREATE POLICY inventory_counts_select ON public.inventory_counts
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS inventory_counts_write ON public.inventory_counts;
CREATE POLICY inventory_counts_write ON public.inventory_counts
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS inventory_count_lines_select ON public.inventory_count_lines;
CREATE POLICY inventory_count_lines_select ON public.inventory_count_lines
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS inventory_count_lines_write ON public.inventory_count_lines;
CREATE POLICY inventory_count_lines_write ON public.inventory_count_lines
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS supplier_payments_select ON public.supplier_payments;
CREATE POLICY supplier_payments_select ON public.supplier_payments
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS supplier_payments_insert ON public.supplier_payments;
CREATE POLICY supplier_payments_insert ON public.supplier_payments
  FOR INSERT WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'suppliers.write') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'treasury.write')
    )) OR public.is_super_admin()
  );

-- Stores, Store Stocks, Loyalty, Transfers, Quotes
DROP POLICY IF EXISTS stores_select ON public.stores;
CREATE POLICY stores_select ON public.stores
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS stores_write ON public.stores;
CREATE POLICY stores_write ON public.stores
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'settings.manage') OR
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'settings.manage') OR
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS store_stocks_select ON public.store_stocks;
CREATE POLICY store_stocks_select ON public.store_stocks
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS store_stocks_write ON public.store_stocks;
CREATE POLICY store_stocks_write ON public.store_stocks
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell')
    )) OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS loyalty_transactions_select ON public.loyalty_transactions;
CREATE POLICY loyalty_transactions_select ON public.loyalty_transactions
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS loyalty_transactions_insert ON public.loyalty_transactions;
CREATE POLICY loyalty_transactions_insert ON public.loyalty_transactions
  FOR INSERT WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'customers.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'settings.manage')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS stock_transfers_select ON public.stock_transfers;
CREATE POLICY stock_transfers_select ON public.stock_transfers
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS stock_transfers_write ON public.stock_transfers;
CREATE POLICY stock_transfers_write ON public.stock_transfers
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS stock_transfer_items_select ON public.stock_transfer_items;
CREATE POLICY stock_transfer_items_select ON public.stock_transfer_items
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS stock_transfer_items_write ON public.stock_transfer_items;
CREATE POLICY stock_transfer_items_write ON public.stock_transfer_items
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    )) OR public.is_super_admin()
  );

DROP POLICY IF EXISTS quotes_select ON public.quotes;
CREATE POLICY quotes_select ON public.quotes
  FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS quotes_write ON public.quotes;
CREATE POLICY quotes_write ON public.quotes
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'sales.view')
    )) OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'sales.view')
    )) OR public.is_super_admin()
  );

-- Ressources Humaines (4 tables)
DO $$
DECLARE
  hr_tbl TEXT;
BEGIN
  FOR hr_tbl IN
    SELECT unnest(ARRAY['employees', 'employee_attendances', 'employee_leaves', 'employee_payrolls'])
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', hr_tbl || '_select', hr_tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());',
      hr_tbl || '_select', hr_tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', hr_tbl || '_write', hr_tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING ((tenant_id IN (SELECT public.get_user_tenant_ids()) AND (public.has_tenant_permission(tenant_id, ''hr.manage'') OR public.has_tenant_permission(tenant_id, ''users.manage''))) OR public.is_super_admin()) WITH CHECK ((tenant_id IN (SELECT public.get_user_tenant_ids()) AND (public.has_tenant_permission(tenant_id, ''hr.manage'') OR public.has_tenant_permission(tenant_id, ''users.manage''))) OR public.is_super_admin());',
      hr_tbl || '_write', hr_tbl
    );
  END LOOP;
END $$;

-- ============================================================================
-- 5. TRIGGERS D'INTÉGRITÉ MÉTIER & SÉCURITÉ
-- ============================================================================

CREATE OR REPLACE FUNCTION public.protect_subscription_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
    IF OLD.status = 'pending_approval'
       AND NEW.status = 'pending_approval'
       AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
       AND NEW.trial_ends_at IS NOT DISTINCT FROM OLD.trial_ends_at THEN
      RETURN NEW;
    END IF;

    IF NEW.plan IS DISTINCT FROM OLD.plan
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
       OR NEW.max_users IS DISTINCT FROM OLD.max_users
       OR NEW.max_products IS DISTINCT FROM OLD.max_products
       OR NEW.monthly_price IS DISTINCT FROM OLD.monthly_price THEN
      RAISE EXCEPTION 'Modification directe des paramètres d’abonnement ou d’essai non autorisée.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_subscription_fields ON public.subscriptions;
CREATE TRIGGER trg_protect_subscription_fields
  BEFORE UPDATE ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.protect_subscription_fields();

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
  FOR EACH ROW EXECUTE FUNCTION public.enforce_credit_customer_authorization();

CREATE OR REPLACE FUNCTION public.prevent_closed_cash_session_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Suppression interdite : les sessions de caisse doivent être conservées pour l''audit.';
  END IF;
  IF OLD.status = 'closed' AND OLD.is_locked = TRUE THEN
    RAISE EXCEPTION 'Session clôturée verrouillée : aucune modification n''est autorisée.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lock_closed_cash_sessions ON public.cash_sessions;
CREATE TRIGGER trg_lock_closed_cash_sessions
  BEFORE UPDATE OR DELETE ON public.cash_sessions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_closed_cash_session_mutation();

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Journal d''audit protégé : aucune modification ni suppression n''est autorisée.';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_audit_logs ON public.audit_logs;
CREATE TRIGGER trg_immutable_audit_logs
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

CREATE OR REPLACE FUNCTION public.prevent_sale_return_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Les retours et justificatifs de remboursement sont immuables et ne peuvent pas être modifiés ou supprimés.';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_sale_returns ON public.sale_returns;
CREATE TRIGGER trg_immutable_sale_returns
  BEFORE UPDATE OR DELETE ON public.sale_returns
  FOR EACH ROW EXECUTE FUNCTION public.prevent_sale_return_mutation();

CREATE OR REPLACE FUNCTION public.prevent_supplier_payment_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Les règlements fournisseurs validés sont immuables et ne peuvent pas être modifiés ou supprimés.';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_supplier_payments ON public.supplier_payments;
CREATE TRIGGER trg_immutable_supplier_payments
  BEFORE UPDATE OR DELETE ON public.supplier_payments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_supplier_payment_mutation();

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
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_suspension_fields();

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
  FOR EACH ROW EXECUTE FUNCTION public.enforce_strict_super_admin_email();

-- Synchronisation automatique auth.users -> public.profiles (avec username et liaison Super Admin)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_raw_username TEXT := NULLIF(btrim(COALESCE(NEW.raw_user_meta_data->>'username', '')), '');
  v_safe_username TEXT := NULL;
  v_sa_tenant_id CONSTANT UUID := '11111111-1111-4111-8111-111111111111';
  v_sa_role_id UUID;
BEGIN
  IF v_raw_username IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE username IS NOT NULL AND lower(btrim(username)) = lower(v_raw_username)
  ) THEN
    v_safe_username := v_raw_username;
  END IF;

  INSERT INTO public.profiles (id, full_name, username, email)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(btrim(NEW.raw_user_meta_data->>'full_name'), ''), split_part(COALESCE(NEW.email, ''), '@', 1)),
    v_safe_username,
    COALESCE(NEW.email, '')
  )
  ON CONFLICT (id) DO NOTHING;

  IF lower(btrim(COALESCE(NEW.email, ''))) = 'manofthetech22@gmail.com' THEN
    SELECT id INTO v_sa_role_id FROM public.roles WHERE code = 'super_admin' LIMIT 1;
    IF v_sa_role_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.tenants WHERE id = v_sa_tenant_id) THEN
      INSERT INTO public.tenant_users (tenant_id, user_id, role_id, is_active)
      VALUES (v_sa_tenant_id, NEW.id, v_sa_role_id, TRUE)
      ON CONFLICT (tenant_id, user_id) DO NOTHING;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================================
-- 6. DONNÉES INITIALES : RÔLES, 19 PERMISSIONS, OFFRES SAAS & ESPACE SUPER ADMIN
-- ============================================================================

INSERT INTO public.roles (code, name, description) VALUES
  ('super_admin', 'Super Administrateur', 'Administration complète de la plateforme SaaS et de toutes les entreprises'),
  ('tenant_admin', 'Administrateur d''entreprise', 'Gestion complète de l''entreprise, utilisateurs, paramètres et finances'),
  ('manager', 'Gestionnaire', 'Gestion des produits, stocks, achats, ventes et rapports'),
  ('cashier', 'Caissier', 'Point de vente, encaissements, impression de tickets et clients'),
  ('stock_keeper', 'Magasinier', 'Entrées/sorties de stock, inventaires et réception des achats'),
  ('accountant', 'Comptable', 'Trésorerie, dépenses, rapports financiers et exports')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.permissions (code, module, description) VALUES
  ('pos.sell', 'Point de vente', 'Effectuer des ventes et encaisser'),
  ('pos.discount', 'Point de vente', 'Appliquer des remises en caisse'),
  ('sales.view', 'Ventes', 'Consulter l''historique des ventes'),
  ('sales.void', 'Ventes', 'Annuler une vente'),
  ('sales.refund', 'Ventes', 'Effectuer des retours marchandises'),
  ('products.view', 'Produits', 'Consulter le catalogue produits'),
  ('products.write', 'Produits', 'Créer, modifier ou supprimer des produits'),
  ('stock.adjust', 'Stock', 'Effectuer des mouvements et inventaires'),
  ('purchases.write', 'Achats', 'Créer et réceptionner des commandes fournisseurs'),
  ('customers.write', 'Clients', 'Gérer les fiches et soldes clients'),
  ('suppliers.write', 'Fournisseurs', 'Gérer les fournisseurs et dettes'),
  ('treasury.write', 'Trésorerie', 'Gérer les caisses, entrées, sorties et dépenses'),
  ('reports.export', 'Rapports', 'Consulter et exporter les rapports PDF/Excel'),
  ('users.manage', 'Utilisateurs', 'Gérer les utilisateurs et permissions'),
  ('settings.manage', 'Paramètres', 'Configurer les paramètres de l''entreprise'),
  ('saas.admin', 'Plateforme SaaS', 'Gérer les entreprises, licences et abonnements'),
  ('audit.view', 'Audit & Sécurité', 'Consulter et filtrer le journal d''audit et de traçabilité'),
  ('promotions.manage', 'Promotions & Tarifs', 'Créer, activer et configurer les promotions et tarifs spéciaux'),
  ('hr.manage', 'Ressources Humaines', 'Gérer les employés, présences, congés et fiches de paie')
ON CONFLICT (code) DO NOTHING;

-- Matrice Rôles-Permissions
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r CROSS JOIN public.permissions p
WHERE r.code = 'super_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.code <> 'saas.admin'
WHERE r.code = 'tenant_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.code IN (
  'pos.sell', 'pos.discount', 'sales.view', 'sales.void', 'sales.refund',
  'products.view', 'products.write', 'stock.adjust', 'purchases.write',
  'customers.write', 'suppliers.write', 'reports.export',
  'audit.view', 'promotions.manage', 'hr.manage'
)
WHERE r.code = 'manager'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.code IN ('pos.sell', 'sales.view', 'products.view', 'customers.write')
WHERE r.code = 'cashier'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.code IN ('products.view', 'products.write', 'stock.adjust', 'purchases.write', 'suppliers.write')
WHERE r.code = 'stock_keeper'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.code IN ('sales.view', 'products.view', 'treasury.write', 'reports.export', 'suppliers.write', 'customers.write', 'audit.view')
WHERE r.code = 'accountant'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Offres publiques SaaS
INSERT INTO public.saas_plans (
  id, code, name, description, monthly_price, currency, billing_period_label,
  duration_value, duration_unit, duration_days,
  max_users, max_products, max_stores, features, is_popular, is_active, sort_order
) VALUES
  (
    'plan-starter', 'starter', 'Starter',
    'Idéal pour les boutiques indépendantes et petits points de vente qui souhaitent structurer leur caisse.',
    NULL, 'HTG', 'mois', 1, 'months', 30, 3, 1000, 1,
    '["Point de vente rapide & impression de tickets","Gestion des produits, codes-barres et catégories","Suivi de stock & alertes de seuil minimal","Mode Offline-First pour les ventes prises en charge","Gestion des clients & historique d’achats"]'::jsonb,
    FALSE, TRUE, 1
  ),
  (
    'plan-business', 'business', 'Business',
    'Conçu pour les commerces en croissance, supermarchés et pharmacies avec plusieurs collaborateurs.',
    NULL, 'HTG', 'mois', 1, 'months', 30, 15, 10000, 3,
    '["Tout le périmètre Starter inclus","Fournisseurs, achats & réceptions de marchandises","Trésorerie, dépenses & suivi des caisses","Rôles et permissions personnalisés par utilisateur","Rapports financiers et exports PDF / Excel","Module MonCash / NatCash configurable"]'::jsonb,
    TRUE, TRUE, 2
  ),
  (
    'plan-premium', 'premium', 'Premium',
    'Solution complète pour grossistes, distributeurs et entreprises multi-équipes exigeantes.',
    NULL, 'HTG', 'mois', 1, 'months', 30, NULL, NULL, NULL,
    '["Tout le périmètre Business inclus","Capacités étendues configurables selon votre volume","Traçabilité avancée & journal d’audit complet","Synchronisation cloud multi-postes prioritaire","Accompagnement au déploiement de votre espace"]'::jsonb,
    FALSE, TRUE, 3
  )
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.saas_trial_config (
  id, enabled, trial_days, max_users, max_products, max_stores, title, description
) VALUES (
  'default',
  TRUE,
  7,
  5,
  2000,
  1,
  'Essai gratuit indépendant',
  'Testez POS_TECH gratuitement dans un espace complet et isolé, indépendamment des formules tarifaires.'
)
ON CONFLICT (id) DO NOTHING;

-- Espace technique Super Admin plateforme (nécessaire pour la boîte de notifications globales)
INSERT INTO public.tenants (
  id, name, slug, business_type, email, city, country, status, license_key
) VALUES (
  '11111111-1111-4111-8111-111111111111',
  'POS_TECH Plateforme Centrale',
  'pos-tech-platform',
  'Administration SaaS',
  'manofthetech22@gmail.com',
  'Port-au-Prince',
  'Haïti',
  'active',
  'POSTECH-PLATFORM-SAAS-ADMIN'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.tenant_settings (tenant_id, currency, currency_symbol, tax_rate, receipt_header)
VALUES ('11111111-1111-4111-8111-111111111111', 'HTG', 'G', 0.00, 'POS_TECH PLATEFORME')
ON CONFLICT (tenant_id) DO NOTHING;

INSERT INTO public.subscriptions (id, tenant_id, plan, status, monthly_price, max_users, max_products, expires_at)
SELECT
  '11111111-1111-4111-8111-111111111112',
  '11111111-1111-4111-8111-111111111111',
  'premium',
  'active',
  0,
  9999,
  999999,
  NOW() + INTERVAL '3650 days'
WHERE NOT EXISTS (
  SELECT 1 FROM public.subscriptions WHERE tenant_id = '11111111-1111-4111-8111-111111111111'
);

-- Backfill éventuel si des comptes auth.users existent déjà avant l'import
INSERT INTO public.profiles (id, full_name, email)
SELECT
  u.id,
  COALESCE(NULLIF(btrim(u.raw_user_meta_data->>'full_name'), ''), split_part(u.email, '@', 1)),
  u.email
FROM auth.users u
WHERE u.email IS NOT NULL
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 7. SUPABASE STORAGE : BUCKET 'product-images' & POLITIQUES D'ACCÈS
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'product-images',
  'product-images',
  TRUE,
  5242880,
  ARRAY['image/webp', 'image/png', 'image/jpeg']
)
ON CONFLICT (id) DO UPDATE SET
  public = TRUE,
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/webp', 'image/png', 'image/jpeg'];

DROP POLICY IF EXISTS "Public read product-images" ON storage.objects;
CREATE POLICY "Public read product-images"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'product-images');

DROP POLICY IF EXISTS "Authenticated upload product-images" ON storage.objects;
CREATE POLICY "Authenticated upload product-images"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'product-images'
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1 FROM public.tenant_users tu
        WHERE tu.tenant_id::text = (storage.foldername(name))[1]
          AND tu.user_id = auth.uid()
          AND tu.is_active = TRUE
      )
    )
  );

DROP POLICY IF EXISTS "Authenticated update product-images" ON storage.objects;
CREATE POLICY "Authenticated update product-images"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'product-images'
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1 FROM public.tenant_users tu
        WHERE tu.tenant_id::text = (storage.foldername(name))[1]
          AND tu.user_id = auth.uid()
          AND tu.is_active = TRUE
      )
    )
  );

DROP POLICY IF EXISTS "Authenticated delete product-images" ON storage.objects;
CREATE POLICY "Authenticated delete product-images"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'product-images'
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1 FROM public.tenant_users tu
        WHERE tu.tenant_id::text = (storage.foldername(name))[1]
          AND tu.user_id = auth.uid()
          AND tu.is_active = TRUE
      )
    )
  );

-- ============================================================================
-- 8. FONCTIONS RPC MÉTIER, AUTHENTIFICATION & SUPER ADMIN
-- ============================================================================

-- Supprimer l'ancienne surcharge 8 paramètres si elle existe pour éviter toute ambiguïté
DROP FUNCTION IF EXISTS public.bootstrap_tenant_for_user(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC);
DROP FUNCTION IF EXISTS public.bootstrap_tenant_for_user(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT);

CREATE OR REPLACE FUNCTION public.bootstrap_tenant_for_user(
  p_name TEXT,
  p_business_type TEXT DEFAULT 'Commerce général',
  p_email TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL,
  p_city TEXT DEFAULT 'Port-au-Prince',
  p_currency TEXT DEFAULT 'HTG',
  p_currency_symbol TEXT DEFAULT 'G',
  p_tax_rate NUMERIC DEFAULT 10.00,
  p_plan TEXT DEFAULT 'starter'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_tenant_id UUID;
  v_admin_role_id UUID;
  v_slug TEXT;
  v_license TEXT;
  v_is_trial_mode BOOLEAN := (lower(COALESCE(p_plan, '')) = 'trial');
  v_plan_code TEXT;
  v_requested_plan TEXT;
  v_plan_price NUMERIC := 0;
  v_max_users INTEGER := 5;
  v_max_products INTEGER := 2000;
  v_max_stores INTEGER := 1;
  v_trial_enabled BOOLEAN := TRUE;
  v_trial_days INTEGER := 7;
  v_is_super BOOLEAN := FALSE;
  v_trial_end TIMESTAMPTZ;
  v_clean_email TEXT := btrim(COALESCE(p_email, ''));
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  IF v_clean_email = '' OR v_clean_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Une adresse e-mail valide est obligatoire pour créer un espace.';
  END IF;

  v_is_super := public.is_super_admin();

  SELECT
    COALESCE(enabled, TRUE),
    GREATEST(1, LEAST(90, COALESCE(trial_days, 7))),
    COALESCE(max_users, 5),
    COALESCE(max_products, 2000),
    COALESCE(max_stores, 1)
  INTO v_trial_enabled, v_trial_days, v_max_users, v_max_products, v_max_stores
  FROM public.saas_trial_config
  WHERE id = 'default'
  LIMIT 1;

  v_trial_days := GREATEST(1, LEAST(90, COALESCE(v_trial_days, 7)));

  IF v_is_trial_mode AND NOT v_is_super THEN
    IF NOT COALESCE(v_trial_enabled, TRUE) THEN
      RAISE EXCEPTION 'L’essai gratuit indépendant est actuellement désactivé par l’administrateur.';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.tenant_users tu
      JOIN public.subscriptions s ON s.tenant_id = tu.tenant_id
      WHERE tu.user_id = v_user_id
        AND s.status = 'trialing'
        AND COALESCE(s.trial_ends_at, s.expires_at) <= NOW()
    ) THEN
      RAISE EXCEPTION 'Votre période d’essai gratuit a déjà été utilisée et est expirée. Contactez l’administrateur ou choisissez un tarif.';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.tenant_users tu
      JOIN public.subscriptions s ON s.tenant_id = tu.tenant_id
      WHERE tu.user_id = v_user_id
        AND s.status = 'trialing'
    ) THEN
      RAISE EXCEPTION 'Vous bénéficiez déjà d’un espace en essai gratuit actif.';
    END IF;
  END IF;

  IF v_is_trial_mode THEN
    v_plan_code := 'starter';
    v_requested_plan := 'trial';
    v_plan_price := 0;
  ELSE
    v_plan_code := CASE
      WHEN p_plan IN ('starter', 'business', 'pro', 'premium', 'enterprise') THEN p_plan
      ELSE 'starter'
    END;
    v_requested_plan := v_plan_code;

    SELECT
      COALESCE(monthly_price, 0),
      COALESCE(max_users, 9999),
      COALESCE(max_products, 999999),
      COALESCE(max_stores, 9999)
    INTO v_plan_price, v_max_users, v_max_products, v_max_stores
    FROM public.saas_plans
    WHERE code = v_plan_code
    LIMIT 1;
  END IF;

  v_trial_end := NOW() + make_interval(days => v_trial_days);

  INSERT INTO public.profiles (id, full_name, email)
  SELECT
    u.id,
    COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
    COALESCE(u.email, v_clean_email)
  FROM auth.users u
  WHERE u.id = v_user_id
  ON CONFLICT (id) DO NOTHING;

  v_slug := regexp_replace(lower(p_name), '[^a-z0-9]+', '-', 'g') || '-' || floor(100 + random() * 899)::TEXT;
  v_license := 'POSTECH-' || upper(v_requested_plan) || '-' || to_char(NOW(), 'YYYY') || '-' || floor(1000 + random() * 8999)::TEXT;

  INSERT INTO public.tenants (name, slug, business_type, email, phone, city, status, license_key, owner_user_id, requested_plan)
  VALUES (
    p_name,
    v_slug,
    p_business_type,
    v_clean_email,
    p_phone,
    p_city,
    CASE WHEN v_is_super THEN 'active' ELSE 'trial' END,
    v_license,
    v_user_id,
    v_requested_plan
  )
  RETURNING id INTO v_tenant_id;

  INSERT INTO public.tenant_settings (tenant_id, currency, currency_symbol, tax_rate, receipt_header)
  VALUES (v_tenant_id, p_currency, p_currency_symbol, p_tax_rate, upper(p_name));

  INSERT INTO public.subscriptions (
    tenant_id, plan, status, monthly_price, max_users, max_products, max_stores, starts_at, trial_ends_at, expires_at
  ) VALUES (
    v_tenant_id,
    v_plan_code,
    CASE WHEN v_is_super THEN 'active' ELSE 'trialing' END,
    v_plan_price,
    v_max_users,
    v_max_products,
    v_max_stores,
    NOW(),
    CASE WHEN v_is_super THEN NULL ELSE v_trial_end END,
    CASE WHEN v_is_super THEN NOW() + INTERVAL '365 days' ELSE v_trial_end END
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

  RETURN v_tenant_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_tenant_trial_status(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub RECORD;
  v_tenant RECORD;
  v_trial_days INTEGER := 7;
  v_end TIMESTAMPTZ;
  v_seconds BIGINT := 0;
  v_expired BOOLEAN := FALSE;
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

  SELECT id, status, created_at INTO v_tenant FROM public.tenants WHERE id = p_tenant_id LIMIT 1;
  SELECT id, plan, status, starts_at, trial_ends_at, expires_at
  INTO v_sub
  FROM public.subscriptions
  WHERE tenant_id = p_tenant_id
  LIMIT 1;

  SELECT GREATEST(1, LEAST(90, COALESCE(tc.trial_days, 7)))
  INTO v_trial_days
  FROM public.saas_trial_config tc
  WHERE tc.id = 'default'
  LIMIT 1;

  v_trial_days := GREATEST(1, LEAST(90, COALESCE(v_trial_days, 7)));
  v_end := COALESCE(
    v_sub.trial_ends_at,
    v_sub.expires_at,
    v_tenant.created_at + make_interval(days => v_trial_days)
  );

  IF v_tenant.status = 'pending_approval' OR v_sub.status = 'pending_approval' THEN
    v_expired := FALSE;
    v_seconds := 0;
  ELSIF v_sub.status = 'trialing' OR v_tenant.status = 'trial' THEN
    v_end := LEAST(
      v_end,
      COALESCE(v_sub.starts_at, v_tenant.created_at) + make_interval(days => v_trial_days)
    );
    v_seconds := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_end - NOW())))::BIGINT);
    v_expired := (v_seconds <= 0);
  ELSIF v_sub.status IN ('suspended', 'cancelled') OR v_tenant.status IN ('suspended', 'cancelled') THEN
    v_expired := TRUE;
    v_seconds := 0;
  ELSE
    v_seconds := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (COALESCE(v_sub.expires_at, NOW() + INTERVAL '30 days') - NOW())))::BIGINT);
    v_expired := FALSE;
  END IF;

  RETURN jsonb_build_object(
    'server_now', NOW(),
    'status', COALESCE(v_sub.status, 'active'),
    'tenant_status', COALESCE(v_tenant.status, 'active'),
    'starts_at', v_sub.starts_at,
    'trial_ends_at', v_end,
    'expires_at', v_sub.expires_at,
    'trial_days', v_trial_days,
    'seconds_remaining', v_seconds,
    'is_expired', v_expired
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_tenant_admin_pin(p_tenant_id UUID, p_pin TEXT)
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

CREATE OR REPLACE FUNCTION public.admin_manage_tenant_license(
  p_tenant_id UUID,
  p_action TEXT,
  p_plan TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan_code TEXT := COALESCE(NULLIF(btrim(p_plan), ''), 'starter');
  v_plan RECORD;
  v_now TIMESTAMPTZ := NOW();
  v_plan_days INTEGER := 30;
  v_admin_email TEXT := COALESCE(auth.jwt() ->> 'email', 'Super Admin');
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin requis.';
  END IF;

  IF p_action NOT IN ('approve_plan', 'activate_year', 'extend_trial_7d', 'suspend', 'reactivate', 'change_plan') THEN
    RAISE EXCEPTION 'Action Super Admin invalide : %', p_action;
  END IF;

  IF p_action IN ('approve_plan', 'activate_year', 'change_plan') THEN
    SELECT code, monthly_price, max_users, max_products, max_stores, COALESCE(duration_days, 30) AS duration_days
    INTO v_plan
    FROM public.saas_plans
    WHERE code = v_plan_code
    LIMIT 1;

    IF v_plan.code IS NULL THEN
      SELECT code, monthly_price, max_users, max_products, max_stores, COALESCE(duration_days, 30) AS duration_days
      INTO v_plan
      FROM public.saas_plans
      ORDER BY sort_order ASC
      LIMIT 1;
    END IF;

    v_plan_days := GREATEST(1, COALESCE(v_plan.duration_days, 30));
  END IF;

  IF p_action = 'approve_plan' THEN
    UPDATE public.tenants
    SET status = 'active',
        requested_plan = COALESCE(v_plan.code, v_plan_code),
        approved_at = v_now,
        approved_by = v_admin_email,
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
        expires_at = v_now + make_interval(days => v_plan_days),
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'activate_year' THEN
    UPDATE public.tenants
    SET status = 'active',
        approved_at = COALESCE(approved_at, v_now),
        approved_by = COALESCE(approved_by, v_admin_email),
        updated_at = v_now
    WHERE id = p_tenant_id;

    UPDATE public.subscriptions
    SET status = 'active',
        plan = COALESCE(v_plan.code, plan),
        monthly_price = COALESCE(v_plan.monthly_price, monthly_price),
        max_users = COALESCE(v_plan.max_users, max_users),
        max_products = COALESCE(v_plan.max_products, max_products),
        max_stores = COALESCE(v_plan.max_stores, max_stores),
        trial_ends_at = NULL,
        expires_at = v_now + INTERVAL '365 days',
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'extend_trial_7d' THEN
    UPDATE public.tenants SET status = 'trial', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions
    SET status = 'trialing',
        starts_at = v_now,
        trial_ends_at = v_now + INTERVAL '7 days',
        expires_at = v_now + INTERVAL '7 days',
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'suspend' THEN
    UPDATE public.tenants SET status = 'suspended', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions SET status = 'suspended', updated_at = v_now WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'reactivate' THEN
    UPDATE public.tenants SET status = 'active', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions
    SET status = 'active',
        expires_at = GREATEST(COALESCE(expires_at, v_now), v_now + INTERVAL '30 days'),
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'change_plan' THEN
    UPDATE public.subscriptions
    SET plan = COALESCE(v_plan.code, plan),
        monthly_price = COALESCE(v_plan.monthly_price, monthly_price),
        max_users = COALESCE(v_plan.max_users, max_users),
        max_products = COALESCE(v_plan.max_products, max_products),
        max_stores = COALESCE(v_plan.max_stores, max_stores),
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tenant_id', p_tenant_id,
    'action', p_action,
    'plan', COALESCE(v_plan.code, p_plan),
    'processed_at', v_now
  );
END;
$$;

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

  SELECT id, email, is_platform_super_admin INTO v_target
  FROM public.profiles WHERE id = p_user_id LIMIT 1;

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
  WHERE lower(email) = 'manofthetech22@gmail.com' OR id = auth.uid()
  ORDER BY CASE WHEN lower(email) = 'manofthetech22@gmail.com' THEN 0 ELSE 1 END, created_at ASC
  LIMIT 1;

  IF v_clavens_id IS NULL THEN
    RAISE EXCEPTION 'Compte principal Super Admin introuvable.';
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

CREATE OR REPLACE FUNCTION public.notify_super_admin_approval_request(
  p_tenant_id UUID,
  p_plan TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sa_tenant_id CONSTANT UUID := '11111111-1111-4111-8111-111111111111';
  v_tenant RECORD;
  v_notif_id UUID := gen_random_uuid();
  v_plan_label TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  IF NOT public.is_super_admin() AND NOT EXISTS (
    SELECT 1 FROM public.tenant_users tu
    WHERE tu.tenant_id = p_tenant_id AND tu.user_id = auth.uid() AND tu.is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'Accès refusé à cette entreprise.';
  END IF;

  -- S'assurer que l'espace plateforme existe avant d'y rattacher la notification
  INSERT INTO public.tenants (id, name, slug, business_type, email, status, license_key)
  VALUES (
    v_sa_tenant_id,
    'POS_TECH Plateforme Centrale',
    'pos-tech-platform',
    'Administration SaaS',
    'manofthetech22@gmail.com',
    'active',
    'POSTECH-PLATFORM-SAAS-ADMIN'
  ) ON CONFLICT (id) DO NOTHING;

  SELECT id, name, email, owner_name, requested_plan, license_key, city
  INTO v_tenant FROM public.tenants WHERE id = p_tenant_id LIMIT 1;

  IF v_tenant.id IS NULL THEN
    RAISE EXCEPTION 'Entreprise introuvable.';
  END IF;

  v_plan_label := upper(COALESCE(NULLIF(btrim(p_plan), ''), v_tenant.requested_plan, 'starter'));

  INSERT INTO public.notifications (
    id, tenant_id, title, message, severity, is_read, category, target_tenant_id, metadata, created_at
  ) VALUES (
    v_notif_id,
    v_sa_tenant_id,
    format('Demande d’approbation : %s', v_tenant.name),
    format(
      '%s (%s) demande l’activation du plan %s. Clé : %s.%s',
      COALESCE(v_tenant.owner_name, v_tenant.email),
      v_tenant.email,
      v_plan_label,
      v_tenant.license_key,
      CASE
        WHEN NULLIF(btrim(COALESCE(p_note, '')), '') IS NOT NULL
          THEN format(' Note : %s', btrim(p_note))
        ELSE ''
      END
    ),
    'warning',
    FALSE,
    'approval_request',
    v_tenant.id,
    jsonb_build_object(
      'target_tenant_id', v_tenant.id,
      'tenant_name', v_tenant.name,
      'requester_email', v_tenant.email,
      'owner_name', v_tenant.owner_name,
      'plan', lower(v_plan_label),
      'license_key', v_tenant.license_key,
      'city', v_tenant.city
    ),
    NOW()
  );

  RETURN v_notif_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_tenant_approval_active(
  p_tenant_id UUID,
  p_plan TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sa_tenant_id CONSTANT UUID := '11111111-1111-4111-8111-111111111111';
  v_tenant RECORD;
  v_notif_id UUID := gen_random_uuid();
  v_plan_label TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin requis.';
  END IF;

  SELECT id, name, email, requested_plan, license_key
  INTO v_tenant FROM public.tenants WHERE id = p_tenant_id LIMIT 1;

  IF v_tenant.id IS NULL THEN
    RAISE EXCEPTION 'Entreprise introuvable.';
  END IF;

  v_plan_label := upper(COALESCE(NULLIF(btrim(p_plan), ''), v_tenant.requested_plan, 'starter'));

  INSERT INTO public.notifications (
    id, tenant_id, title, message, severity, is_read, category, target_tenant_id, metadata, created_at
  ) VALUES (
    v_notif_id,
    v_tenant.id,
    'Approbation active — Espace POS_TECH activé',
    format(
      'Félicitations ! Votre approbation pour « %s » (Plan %s) est maintenant active. Vous avez accès à toutes vos fonctionnalités.',
      v_tenant.name,
      v_plan_label
    ),
    'success',
    FALSE,
    'approval_active',
    v_tenant.id,
    jsonb_build_object(
      'target_tenant_id', v_tenant.id,
      'tenant_name', v_tenant.name,
      'plan', lower(v_plan_label),
      'license_key', v_tenant.license_key
    ),
    NOW()
  );

  UPDATE public.notifications
  SET is_read = TRUE
  WHERE tenant_id = v_sa_tenant_id
    AND category = 'approval_request'
    AND target_tenant_id = v_tenant.id
    AND is_read = FALSE;

  RETURN v_notif_id;
END;
$$;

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

  IF position('@' IN v_clean) > 0 THEN
    SELECT email INTO v_email
    FROM public.profiles
    WHERE lower(btrim(email)) = v_clean
      AND COALESCE(is_suspended, FALSE) = FALSE
    LIMIT 1;

    RETURN COALESCE(v_email, v_clean);
  END IF;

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
    RETURN jsonb_build_object('found', FALSE, 'is_suspended', FALSE, 'requires_password', TRUE);
  END IF;

  SELECT id, COALESCE(is_suspended, FALSE) AS is_suspended
  INTO v_prof
  FROM public.profiles
  WHERE lower(btrim(email)) = v_clean
     OR (username IS NOT NULL AND btrim(username) <> '' AND lower(btrim(username)) = v_clean)
  LIMIT 1;

  IF v_prof.id IS NULL THEN
    RETURN jsonb_build_object('found', FALSE, 'is_suspended', FALSE, 'requires_password', TRUE);
  END IF;

  RETURN jsonb_build_object('found', TRUE, 'is_suspended', v_prof.is_suspended, 'requires_password', TRUE);
END;
$$;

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
    RETURN jsonb_build_object('found', FALSE, 'is_admin', FALSE, 'is_suspended', FALSE, 'email', NULL);
  END IF;

  SELECT id, email, username, is_platform_super_admin, is_suspended
  INTO v_prof
  FROM public.profiles
  WHERE lower(btrim(email)) = v_clean
     OR (username IS NOT NULL AND btrim(username) <> '' AND lower(btrim(username)) = v_clean)
  LIMIT 1;

  IF v_prof.id IS NULL THEN
    RETURN jsonb_build_object('found', FALSE, 'is_admin', FALSE, 'is_suspended', FALSE, 'email', NULL);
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
    SELECT 1 FROM public.tenants t WHERE t.owner_user_id = v_prof.id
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
    SELECT id, code INTO v_role_id, v_role_code FROM public.roles WHERE id = p_role_id LIMIT 1;
  END IF;

  IF v_role_id IS NULL OR (v_role_code = 'super_admin' AND NOT public.is_super_admin()) THEN
    SELECT id, code INTO v_role_id, v_role_code FROM public.roles WHERE code = 'cashier' LIMIT 1;
  END IF;

  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'Rôle utilisateur introuvable.';
  END IF;

  SELECT id INTO v_user_id FROM auth.users WHERE lower(btrim(email)) = v_clean_email LIMIT 1;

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
      SELECT 1 FROM public.tenant_users WHERE tenant_id = p_tenant_id AND user_id = v_user_id
    ) INTO v_already_member;
  ELSE
    IF length(v_clean_password) < 6 THEN
      RAISE EXCEPTION 'Le mot de passe doit contenir au moins 6 caractères.';
    END IF;
  END IF;

  IF NOT v_already_member AND NOT public.is_super_admin() THEN
    SELECT s.max_users INTO v_max_users
    FROM public.subscriptions s WHERE s.tenant_id = p_tenant_id ORDER BY s.created_at DESC LIMIT 1;

    IF v_max_users IS NOT NULL AND v_max_users > 0 AND v_max_users < 9000 THEN
      SELECT COUNT(*) INTO v_active_count
      FROM public.tenant_users WHERE tenant_id = p_tenant_id AND is_active = TRUE;

      IF v_active_count >= v_max_users THEN
        RAISE EXCEPTION 'Quota maximal d’utilisateurs (% max) atteint pour ce forfait.', v_max_users;
      END IF;
    END IF;
  END IF;

  IF v_user_id IS NULL THEN
    v_user_id := gen_random_uuid();

    INSERT INTO auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, email_change, email_change_token_new, recovery_token
    ) VALUES (
      '00000000-0000-0000-0000-000000000000',
      v_user_id, 'authenticated', 'authenticated', v_clean_email,
      crypt(v_clean_password, gen_salt('bf')), v_now,
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('full_name', v_clean_name, 'username', v_clean_username),
      v_now, v_now, '', '', '', ''
    );

    INSERT INTO auth.identities (
      id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
    ) VALUES (
      gen_random_uuid(), v_user_id,
      jsonb_build_object('sub', v_user_id::text, 'email', v_clean_email, 'email_verified', true, 'phone_verified', false),
      'email', v_user_id::text, v_now, v_now, v_now
    ) ON CONFLICT DO NOTHING;
  ELSIF v_already_member AND length(v_clean_password) >= 6 AND v_clean_email <> 'manofthetech22@gmail.com' THEN
    UPDATE auth.users
    SET encrypted_password = crypt(v_clean_password, gen_salt('bf')),
        email_confirmed_at = COALESCE(email_confirmed_at, v_now),
        updated_at = v_now
    WHERE id = v_user_id;
  END IF;

  INSERT INTO public.profiles (
    id, full_name, username, email, phone, avatar_url, is_platform_super_admin, created_at, updated_at
  ) VALUES (
    v_user_id, v_clean_name, v_clean_username, v_clean_email, v_clean_phone, v_clean_avatar,
    (v_clean_email = 'manofthetech22@gmail.com'), v_now, v_now
  )
  ON CONFLICT (id) DO UPDATE
  SET full_name = COALESCE(NULLIF(btrim(EXCLUDED.full_name), ''), public.profiles.full_name),
      username = COALESCE(EXCLUDED.username, public.profiles.username),
      phone = COALESCE(EXCLUDED.phone, public.profiles.phone),
      avatar_url = COALESCE(EXCLUDED.avatar_url, public.profiles.avatar_url),
      updated_at = v_now;

  INSERT INTO public.tenant_users (
    id, tenant_id, user_id, role_id, is_active, pin_code, created_at
  ) VALUES (
    gen_random_uuid(), p_tenant_id, v_user_id, v_role_id, TRUE, v_clean_pin, v_now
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
    SELECT 1 FROM public.tenant_users WHERE tenant_id = p_tenant_id AND user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'Cet utilisateur n’appartient pas à cette entreprise.';
  END IF;

  SELECT lower(btrim(email)) INTO v_target_email FROM public.profiles WHERE id = p_user_id LIMIT 1;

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
    SELECT id, code INTO v_role_id, v_role_code FROM public.roles WHERE id = p_role_id LIMIT 1;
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
  WHERE tenant_id = p_tenant_id AND user_id = p_user_id;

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

  RETURN jsonb_build_object('ok', TRUE, 'user_id', p_user_id, 'updated_at', v_now);
END;
$$;

-- ============================================================================
-- 9. DROITS D'ACCÈS POSTGRESQL (PROTÉGÉS PAR RLS)
-- ============================================================================

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT SELECT ON public.saas_plans TO anon;
GRANT SELECT ON public.saas_trial_config TO anon, authenticated;

GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_tenant_ids() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_tenant_permission(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_tenant_subscription_active(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_tenant_for_user(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_tenant_trial_status(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.verify_tenant_admin_pin(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_tenant_admin_pin(UUID, TEXT) TO authenticated;

GRANT EXECUTE ON FUNCTION public.admin_manage_tenant_license(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_user_suspension(UUID, BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_purge_demo_accounts() TO authenticated;
GRANT EXECUTE ON FUNCTION public.notify_super_admin_approval_request(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.notify_tenant_approval_active(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.tenant_create_user_account(UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.tenant_update_user_account(UUID, UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;

GRANT EXECUTE ON FUNCTION public.resolve_login_email(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_login_identifier_status(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_admin_password_reset_eligibility(TEXT) TO anon, authenticated;
