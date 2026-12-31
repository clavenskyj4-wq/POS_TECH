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
  document_watermark_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  document_show_qr BOOLEAN NOT NULL DEFAULT FALSE,
  document_font_family TEXT NOT NULL DEFAULT 'Georgia',
  allow_partial_payments BOOLEAN NOT NULL DEFAULT TRUE,
  low_stock_default_threshold INTEGER NOT NULL DEFAULT 10,
  mobile_money_fees JSONB,
  mobile_money_opening_balances JSONB NOT NULL DEFAULT '{}'::jsonb,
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

-- ============================================================================
-- MODULE COMPTABILITÉ PROFESSIONNELLE (socle tenant-isolé)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.accounting_fiscal_years (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id,name),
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
  UNIQUE (tenant_id,code)
);

CREATE TABLE IF NOT EXISTS public.accounting_journals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  journal_type TEXT NOT NULL CHECK (journal_type IN ('sales','purchases','cash','bank','mobile_money','general')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id,code)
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
  UNIQUE (tenant_id,entry_number),
  UNIQUE (tenant_id,source_module,source_id)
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
  customer_debt_settlement_amount NUMERIC(12,2) CHECK (customer_debt_settlement_amount IS NULL OR customer_debt_settlement_amount >= 0),
  customer_store_credit_issued NUMERIC(12,2) CHECK (customer_store_credit_issued IS NULL OR customer_store_credit_issued >= 0),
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
  balance_direction TEXT CHECK (balance_direction IS NULL OR balance_direction IN ('in', 'out')),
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

CREATE OR REPLACE FUNCTION public.post_sale_accounting()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_year UUID; v_journal UUID; v_entry UUID; v_debit UUID; v_client UUID; v_revenue UUID; v_tax UUID;
DECLARE v_paid NUMERIC(18,2); v_remaining NUMERIC(18,2); v_net NUMERIC(18,2);
BEGIN
  IF NEW.status IN ('cancelled','refunded') THEN RETURN NEW; END IF;
  SELECT id INTO v_year FROM public.accounting_fiscal_years WHERE tenant_id=NEW.tenant_id AND status='open' ORDER BY start_date DESC LIMIT 1;
  SELECT id INTO v_journal FROM public.accounting_journals WHERE tenant_id=NEW.tenant_id AND code='VT' LIMIT 1;
  IF v_year IS NULL OR v_journal IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_debit FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code=CASE NEW.payment_method WHEN 'card' THEN '512' WHEN 'credit' THEN '411' WHEN 'mobile_money' THEN '532' ELSE '531' END LIMIT 1;
  SELECT id INTO v_client FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='411' LIMIT 1;
  SELECT id INTO v_revenue FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='701' LIMIT 1;
  SELECT id INTO v_tax FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='4457' LIMIT 1;
  IF v_debit IS NULL OR v_client IS NULL OR v_revenue IS NULL THEN RETURN NEW; END IF;
  v_paid:=LEAST(GREATEST(NEW.paid_amount,0),NEW.total);
  v_remaining:=GREATEST(NEW.total-v_paid,0);
  v_net:=GREATEST(NEW.total-NEW.tax_amount,0);
  v_entry:=gen_random_uuid();
  INSERT INTO public.accounting_entries(id,tenant_id,fiscal_year_id,journal_id,entry_number,entry_date,description,status,source_module,source_id,source_reference,currency)
  VALUES(v_entry,NEW.tenant_id,v_year,v_journal,NEW.sale_number,NEW.created_at::DATE,'Vente '||NEW.sale_number,'validated','sales',NEW.id::TEXT,NEW.sale_number,'HTG')
  ON CONFLICT(tenant_id,source_module,source_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF v_paid>0 THEN INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry,v_debit,v_paid,0,v_paid,0); END IF;
  IF v_remaining>0 THEN INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry,v_client,v_remaining,0,v_remaining,0); END IF;
  INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
  VALUES(NEW.tenant_id,v_entry,v_revenue,0,v_net,0,v_net);
  IF NEW.tax_amount>0 AND v_tax IS NOT NULL THEN INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry,v_tax,0,NEW.tax_amount,0,NEW.tax_amount); END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sales_post_accounting ON public.sales;
CREATE TRIGGER sales_post_accounting AFTER INSERT ON public.sales
FOR EACH ROW EXECUTE FUNCTION public.post_sale_accounting();

CREATE OR REPLACE FUNCTION public.post_expense_accounting()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_year UUID; v_journal UUID; v_entry UUID; v_expense UUID; v_payment UUID;
BEGIN
  SELECT id INTO v_year FROM public.accounting_fiscal_years WHERE tenant_id=NEW.tenant_id AND status='open' ORDER BY start_date DESC LIMIT 1;
  SELECT id INTO v_journal FROM public.accounting_journals WHERE tenant_id=NEW.tenant_id AND code='OD' LIMIT 1;
  IF v_year IS NULL OR v_journal IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_expense FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='661' LIMIT 1;
  SELECT id INTO v_payment FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code=CASE NEW.payment_method WHEN 'card' THEN '512' WHEN 'mobile_money' THEN '532' ELSE '531' END LIMIT 1;
  IF v_expense IS NULL OR v_payment IS NULL THEN RETURN NEW; END IF;
  v_entry:=gen_random_uuid();
  INSERT INTO public.accounting_entries(id,tenant_id,fiscal_year_id,journal_id,entry_number,entry_date,description,status,source_module,source_id,currency)
  VALUES(v_entry,NEW.tenant_id,v_year,v_journal,'DEP-'||substr(NEW.id::TEXT,1,8),NEW.expense_date,NEW.description,'validated','expenses',NEW.id::TEXT,'HTG')
  ON CONFLICT(tenant_id,source_module,source_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;
  INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
  VALUES(NEW.tenant_id,v_entry,v_expense,NEW.amount,0,NEW.amount,0),
        (NEW.tenant_id,v_entry,v_payment,0,NEW.amount,0,NEW.amount);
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
DECLARE v_year UUID; v_journal UUID; v_entry UUID; v_provider UUID; v_cash UUID; v_direction TEXT;
BEGIN
  IF NEW.status <> 'completed' THEN RETURN NEW; END IF;
  SELECT id INTO v_year FROM public.accounting_fiscal_years WHERE tenant_id=NEW.tenant_id AND status='open' ORDER BY start_date DESC LIMIT 1;
  SELECT id INTO v_journal FROM public.accounting_journals WHERE tenant_id=NEW.tenant_id AND code='MM' LIMIT 1;
  IF v_year IS NULL OR v_journal IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_provider FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code=CASE NEW.provider WHEN 'moncash' THEN '532' ELSE '533' END LIMIT 1;
  SELECT id INTO v_cash FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='531' LIMIT 1;
  IF v_provider IS NULL OR v_cash IS NULL THEN RETURN NEW; END IF;
  v_direction:=CASE NEW.tx_type WHEN 'deposit' THEN 'in' WHEN 'withdrawal' THEN 'out' ELSE NEW.balance_direction END;
  IF v_direction IS NULL THEN RETURN NEW; END IF;
  v_entry:=gen_random_uuid();
  INSERT INTO public.accounting_entries(id,tenant_id,fiscal_year_id,journal_id,entry_number,entry_date,description,status,source_module,source_id,source_reference,currency)
  VALUES(v_entry,NEW.tenant_id,v_year,v_journal,NEW.reference,NEW.created_at::DATE,upper(NEW.provider)||' '||NEW.tx_type,'validated','mobile_money',NEW.id::TEXT,NEW.reference,'HTG')
  ON CONFLICT(tenant_id,source_module,source_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF v_direction='in' THEN
    INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry,v_provider,NEW.total_amount,0,NEW.total_amount,0),
          (NEW.tenant_id,v_entry,v_cash,0,NEW.total_amount,0,NEW.total_amount);
  ELSE
    INSERT INTO public.accounting_entry_lines(tenant_id,entry_id,account_id,debit,credit,debit_base,credit_base)
    VALUES(NEW.tenant_id,v_entry,v_cash,NEW.total_amount,0,NEW.total_amount,0),
          (NEW.tenant_id,v_entry,v_provider,0,NEW.total_amount,0,NEW.total_amount);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mobile_money_post_accounting ON public.mobile_money_transactions;
CREATE TRIGGER mobile_money_post_accounting AFTER INSERT ON public.mobile_money_transactions
FOR EACH ROW EXECUTE FUNCTION public.post_mobile_money_accounting();

CREATE OR REPLACE FUNCTION public.prevent_accounting_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status='validated' THEN RAISE EXCEPTION 'Une écriture validée ne peut pas être modifiée ou supprimée directement'; END IF;
  RETURN COALESCE(NEW,OLD);
END;
$$;

DROP TRIGGER IF EXISTS accounting_entries_immutable_validated ON public.accounting_entries;
CREATE TRIGGER accounting_entries_immutable_validated BEFORE UPDATE OR DELETE ON public.accounting_entries
FOR EACH ROW EXECUTE FUNCTION public.prevent_accounting_mutation();

CREATE OR REPLACE FUNCTION public.prevent_accounting_line_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
  SELECT status INTO v_status FROM public.accounting_entries WHERE id=COALESCE(NEW.entry_id,OLD.entry_id);
  IF v_status='validated' THEN RAISE EXCEPTION 'Les lignes d’une écriture validée ne peuvent pas être modifiées'; END IF;
  RETURN COALESCE(NEW,OLD);
END;
$$;

DROP TRIGGER IF EXISTS accounting_entry_lines_immutable_validated ON public.accounting_entry_lines;
CREATE TRIGGER accounting_entry_lines_immutable_validated BEFORE UPDATE OR DELETE ON public.accounting_entry_lines
FOR EACH ROW EXECUTE FUNCTION public.prevent_accounting_line_mutation();

CREATE OR REPLACE FUNCTION public.post_cash_movement_accounting()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_year UUID; v_journal UUID; v_entry UUID; v_cash UUID; v_counterpart UUID; v_debit UUID; v_credit UUID;
BEGIN
  IF NEW.type IN ('sale','expense') THEN RETURN NEW; END IF;
  SELECT id INTO v_year FROM public.accounting_fiscal_years WHERE tenant_id=NEW.tenant_id AND status='open' ORDER BY start_date DESC LIMIT 1;
  SELECT id INTO v_journal FROM public.accounting_journals WHERE tenant_id=NEW.tenant_id AND code='CAI' LIMIT 1;
  IF v_year IS NULL OR v_journal IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_cash FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code='531' LIMIT 1;
  SELECT id INTO v_counterpart FROM public.accounting_accounts WHERE tenant_id=NEW.tenant_id AND code=CASE NEW.type WHEN 'in' THEN '101' ELSE '661' END LIMIT 1;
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
  IF NOT public.has_tenant_permission(v_tenant,'accounting.write') AND NOT public.is_super_admin() THEN RAISE EXCEPTION 'Permission insuffisante'; END IF;
  SELECT COUNT(*) INTO v_open_count FROM public.accounting_entries WHERE fiscal_year_id=p_year_id AND status='draft';
  IF v_open_count>0 THEN RAISE EXCEPTION 'Clôture refusée : écriture(s) brouillon'; END IF;
  UPDATE public.accounting_fiscal_years SET status='closed',closed_at=NOW(),closed_by=auth.uid(),updated_at=NOW() WHERE id=p_year_id;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_closed_year_entry()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
  SELECT status INTO v_status FROM public.accounting_fiscal_years WHERE id=NEW.fiscal_year_id;
  IF v_status='closed' THEN RAISE EXCEPTION 'Exercice clôturé'; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS accounting_entries_closed_year_guard ON public.accounting_entries;
CREATE TRIGGER accounting_entries_closed_year_guard BEFORE INSERT OR UPDATE ON public.accounting_entries
FOR EACH ROW EXECUTE FUNCTION public.prevent_closed_year_entry();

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
  ('hr.manage', 'Ressources Humaines', 'Gérer les employés, présences, congés et fiches de paie'),
  ('accounting.view', 'Comptabilité', 'Consulter le plan comptable, journaux, grand livre et états financiers'),
  ('accounting.write', 'Comptabilité', 'Créer, valider et corriger des écritures comptables')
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
  'audit.view', 'promotions.manage', 'hr.manage', 'accounting.view'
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
JOIN public.permissions p ON p.code IN ('sales.view', 'products.view', 'treasury.write', 'reports.export', 'suppliers.write', 'customers.write', 'audit.view', 'accounting.view', 'accounting.write')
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


-- ============================================================================
-- APPENDED MIGRATION 029 & 030
-- ============================================================================
-- ============================================================================
-- POS_TECH — Migration 029 : Cœur du module de sécurité & anti-abus des essais
-- - Adaptation non destructive de tenants, subscriptions et email_notifications
-- - Tables centrales persistantes (sans ON DELETE CASCADE destructif) :
--     * trial_identity_registry
--     * trial_eligibility
--     * trial_history
--     * trial_security_events
--     * trial_alert_dispatches
--     * trial_rate_limits
--     * trial_disputes
--     * trial_otp_verifications
-- - Permission RBAC dédiée : trial.override (Super Admin uniquement)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. ADAPTATION DES TABLES EXISTANTES
-- ----------------------------------------------------------------------------
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS registration_number TEXT,
  ADD COLUMN IF NOT EXISTS tax_id TEXT,
  ADD COLUMN IF NOT EXISTS normalized_name TEXT,
  ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_tenants_deleted_at
  ON public.tenants (deleted_at)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_tenants_normalized_name
  ON public.tenants (normalized_name)
  WHERE normalized_name IS NOT NULL;

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS initial_trial_seconds INTEGER
    CHECK (initial_trial_seconds IS NULL OR initial_trial_seconds > 0);

ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_status_check;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_status_check
  CHECK (status IN (
    'active',
    'pending_approval',
    'pending_verification',
    'under_review',
    'past_due',
    'trialing',
    'trial_expired',
    'converted_to_paid',
    'rejected',
    'suspended',
    'cancelled'
  ));

ALTER TABLE public.tenants
  DROP CONSTRAINT IF EXISTS tenants_status_check;

ALTER TABLE public.tenants
  ADD CONSTRAINT tenants_status_check
  CHECK (status IN (
    'active',
    'pending_approval',
    'pending_verification',
    'under_review',
    'rejected',
    'suspended',
    'trial',
    'trial_expired',
    'cancelled'
  ));

-- Étendre email_notifications pour accepter les alertes d'essai gratuit
DO $$
BEGIN
  IF to_regclass('public.email_notifications') IS NOT NULL THEN
    ALTER TABLE public.email_notifications
      DROP CONSTRAINT IF EXISTS email_notifications_notification_type_check;
    ALTER TABLE public.email_notifications
      ADD CONSTRAINT email_notifications_notification_type_check
      CHECK (notification_type IN (
        'approval_request',
        'approval_active',
        'trial_reminder',
        'trial_expired',
        'trial_under_review',
        'trial_decision'
      ));
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. PERMISSION RBAC SPÉCIFIQUE POUR LES EXCEPTIONS D'ESSAI (SUPER ADMIN)
-- ----------------------------------------------------------------------------
INSERT INTO public.permissions (code, module, description)
VALUES (
  'trial.override',
  'saas',
  'Autorise le Super Admin à accorder une exception, prolonger ou révoquer un essai gratuit avec justification.'
)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code = 'trial.override'
WHERE r.code = 'super_admin'
ON CONFLICT DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. REGISTRE CENTRAL DES IDENTITÉS D'ESSAI (PERSISTANT, SANS CASCADE)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_identity_registry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_type TEXT NOT NULL CHECK (identity_type IN (
    'email_hmac',
    'phone_hmac',
    'tax_id_hmac',
    'reg_number_hmac',
    'owner_user_id',
    'ip_hmac',
    'device_hmac',
    'business_name_city_hmac'
  )),
  identity_hash TEXT NOT NULL CHECK (length(btrim(identity_hash)) >= 16),
  source_tenant_id UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  source_user_id UUID,
  trial_consumed BOOLEAN NOT NULL DEFAULT FALSE,
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 months'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Un identifiant commercial fort consommé ne peut bénéficier que d'UN seul essai
CREATE UNIQUE INDEX IF NOT EXISTS uq_trial_registry_strong_consumed
  ON public.trial_identity_registry (identity_type, identity_hash)
  WHERE trial_consumed = TRUE
    AND identity_type IN ('email_hmac', 'phone_hmac', 'tax_id_hmac', 'reg_number_hmac');

-- Un compte utilisateur unique ne consomme qu'un essai propriétaire direct
CREATE UNIQUE INDEX IF NOT EXISTS uq_trial_registry_owner_consumed
  ON public.trial_identity_registry (identity_type, identity_hash)
  WHERE trial_consumed = TRUE
    AND identity_type = 'owner_user_id';

CREATE INDEX IF NOT EXISTS idx_trial_registry_lookup
  ON public.trial_identity_registry (identity_type, identity_hash);

CREATE INDEX IF NOT EXISTS idx_trial_registry_tenant
  ON public.trial_identity_registry (source_tenant_id)
  WHERE source_tenant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_trial_registry_retention
  ON public.trial_identity_registry (expires_at)
  WHERE trial_consumed = FALSE;

-- ----------------------------------------------------------------------------
-- 4. ÉLIGIBILITÉ ET SCORE DE RISQUE PAR ENTREPRISE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_eligibility (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID UNIQUE REFERENCES public.tenants(id) ON DELETE SET NULL,
  user_id UUID,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'eligible' CHECK (status IN (
    'eligible',
    'pending_verification',
    'under_review',
    'approved',
    'rejected',
    'trial_active',
    'trial_expired',
    'converted_to_paid',
    'suspended'
  )),
  risk_level TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high')),
  risk_score INTEGER NOT NULL DEFAULT 0 CHECK (risk_score >= 0 AND risk_score <= 100),
  reason_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  requires_captcha BOOLEAN NOT NULL DEFAULT FALSE,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  reviewed_by UUID,
  reviewed_by_email TEXT,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_eligibility_status
  ON public.trial_eligibility (status, risk_level, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trial_eligibility_user
  ON public.trial_eligibility (user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. HISTORIQUE PERMANENT DES ESSAIS ACCORDÉS (SURVIT AUX SUPPRESSIONS)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  tenant_name_snapshot TEXT NOT NULL,
  owner_name_snapshot TEXT,
  owner_email_hash TEXT,
  owner_phone_hash TEXT,
  tax_id_hash TEXT,
  plan_code TEXT NOT NULL DEFAULT 'trial',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  initial_ends_at TIMESTAMPTZ NOT NULL,
  effective_ends_at TIMESTAMPTZ NOT NULL,
  initial_duration_seconds INTEGER NOT NULL CHECK (initial_duration_seconds > 0),
  outcome TEXT NOT NULL DEFAULT 'active' CHECK (outcome IN (
    'active',
    'expired',
    'converted_to_paid',
    'suspended',
    'revoked'
  )),
  is_exception BOOLEAN NOT NULL DEFAULT FALSE,
  exception_reason TEXT,
  granted_by UUID,
  granted_by_email TEXT,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_history_tenant
  ON public.trial_history (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trial_history_outcome
  ON public.trial_history (outcome, effective_ends_at);

CREATE INDEX IF NOT EXISTS idx_trial_history_hashes
  ON public.trial_history (owner_email_hash, owner_phone_hash, tax_id_hash);

-- ----------------------------------------------------------------------------
-- 6. JOURNAL IMMUABLE DES ÉVÉNEMENTS DE SÉCURITÉ D'ESSAI
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  user_id UUID,
  actor_user_id UUID,
  actor_email TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'trial_evaluated',
    'trial_activated',
    'trial_blocked_duplicate',
    'trial_flagged_medium',
    'trial_flagged_high',
    'trial_rate_limited',
    'trial_otp_requested',
    'trial_otp_verified',
    'trial_otp_failed',
    'trial_expired',
    'trial_converted_to_paid',
    'trial_alert_queued',
    'trial_dispute_submitted',
    'trial_admin_approved',
    'trial_admin_rejected',
    'trial_admin_suspended',
    'trial_admin_extended',
    'trial_admin_exception_granted',
    'trial_retention_purge'
  )),
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'high', 'critical')),
  risk_score INTEGER CHECK (risk_score IS NULL OR (risk_score >= 0 AND risk_score <= 100)),
  ip_hash TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_security_events_created
  ON public.trial_security_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trial_security_events_tenant
  ON public.trial_security_events (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trial_security_events_type
  ON public.trial_security_events (event_type, severity, created_at DESC);

-- ----------------------------------------------------------------------------
-- 7. DÉDUPLICATION DES ALERTES, RATE-LIMITING, OTP & CONTESTATIONS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_alert_dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  threshold_key TEXT NOT NULL CHECK (threshold_key IN ('7d', '3d', '24h', '6h', '1h', 'expired')),
  channel TEXT NOT NULL DEFAULT 'both' CHECK (channel IN ('in_app', 'email', 'both')),
  notification_id UUID,
  email_notification_id UUID,
  dispatched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, threshold_key)
);

CREATE INDEX IF NOT EXISTS idx_trial_alert_dispatches_tenant
  ON public.trial_alert_dispatches (tenant_id, dispatched_at DESC);

CREATE TABLE IF NOT EXISTS public.trial_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  action_type TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  blocked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.trial_otp_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  user_id UUID,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  verified_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_otp_phone_hash
  ON public.trial_otp_verifications (phone_hash, created_at DESC);

CREATE TABLE IF NOT EXISTS public.trial_disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  user_id UUID,
  contact_email TEXT NOT NULL,
  company_name TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved_approved', 'resolved_rejected')),
  resolution_note TEXT,
  resolved_by UUID,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_disputes_status
  ON public.trial_disputes (status, created_at DESC);


-- ============================================================================
-- POS_TECH — Migration 030 : RLS stricte, Triggers immuables & RPC atomiques
-- du module de sécurité et gestion des essais gratuits
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ACTIVATION RLS SUR TOUTES LES NOUVELLES TABLES
-- ----------------------------------------------------------------------------
ALTER TABLE public.trial_identity_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_eligibility ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_alert_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_otp_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_disputes ENABLE ROW LEVEL SECURITY;

-- Registre central d'identités : invisible aux clients normaux, lecture Super Admin
DROP POLICY IF EXISTS "trial_registry_super_admin_select" ON public.trial_identity_registry;
CREATE POLICY "trial_registry_super_admin_select" ON public.trial_identity_registry
  FOR SELECT TO authenticated
  USING (public.is_super_admin());

-- Éligibilité : lecture Super Admin complète (les tenants passent par RPC filtrée)
DROP POLICY IF EXISTS "trial_eligibility_super_admin_select" ON public.trial_eligibility;
CREATE POLICY "trial_eligibility_super_admin_select" ON public.trial_eligibility
  FOR SELECT TO authenticated
  USING (public.is_super_admin());

-- Historique : Super Admin tout, tenant voit uniquement son historique propre
DROP POLICY IF EXISTS "trial_history_select" ON public.trial_history;
CREATE POLICY "trial_history_select" ON public.trial_history
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR (tenant_id IS NOT NULL AND tenant_id IN (SELECT public.get_user_tenant_ids()))
  );

-- Journal des événements de sécurité : Super Admin uniquement
DROP POLICY IF EXISTS "trial_security_events_super_admin_select" ON public.trial_security_events;
CREATE POLICY "trial_security_events_super_admin_select" ON public.trial_security_events
  FOR SELECT TO authenticated
  USING (public.is_super_admin());

-- Alertes envoyées : Super Admin et membres actifs du tenant concerné
DROP POLICY IF EXISTS "trial_alert_dispatches_select" ON public.trial_alert_dispatches;
CREATE POLICY "trial_alert_dispatches_select" ON public.trial_alert_dispatches
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR tenant_id IN (SELECT public.get_user_tenant_ids())
  );

-- Contestations : Super Admin tout, utilisateur voit ses propres demandes
DROP POLICY IF EXISTS "trial_disputes_select" ON public.trial_disputes;
CREATE POLICY "trial_disputes_select" ON public.trial_disputes
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR user_id = auth.uid()
    OR (tenant_id IS NOT NULL AND tenant_id IN (SELECT public.get_user_tenant_ids()))
  );

-- Rate limits & OTP : aucune lecture directe côté client (serveur / SECURITY DEFINER uniquement)
DROP POLICY IF EXISTS "trial_rate_limits_deny_all" ON public.trial_rate_limits;
CREATE POLICY "trial_rate_limits_deny_all" ON public.trial_rate_limits
  FOR ALL TO authenticated
  USING (FALSE) WITH CHECK (FALSE);

DROP POLICY IF EXISTS "trial_otp_deny_all" ON public.trial_otp_verifications;
CREATE POLICY "trial_otp_deny_all" ON public.trial_otp_verifications
  FOR ALL TO authenticated
  USING (FALSE) WITH CHECK (FALSE);

-- ----------------------------------------------------------------------------
-- 2. TRIGGER D'IMMUABILITÉ SUR TRIAL_SECURITY_EVENTS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_trial_security_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Le journal de sécurité des essais gratuits est immuable (UPDATE interdit).';
  END IF;
  IF TG_OP = 'DELETE' AND current_setting('app.trial_purge_mode', TRUE) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Suppression manuelle interdite dans le journal de sécurité des essais gratuits.';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_trial_security_events_immutable ON public.trial_security_events;
CREATE TRIGGER trg_trial_security_events_immutable
  BEFORE UPDATE OR DELETE ON public.trial_security_events
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_trial_security_event_mutation();

-- ----------------------------------------------------------------------------
-- 3. RENFORCEMENT DE LA PROTECTION DES ABONNEMENTS (ANTI-MODIFICATION COMPTEUR)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_subscription_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_setting('app.trial_server_rpc', TRUE) = 'on' THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
    -- Autorise uniquement le changement de formule souhaitée tant que pending_approval
    IF OLD.status = 'pending_approval'
       AND NEW.status = 'pending_approval'
       AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
       AND NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at
       AND NEW.trial_ends_at IS NOT DISTINCT FROM OLD.trial_ends_at
       AND NEW.initial_trial_seconds IS NOT DISTINCT FROM OLD.initial_trial_seconds THEN
      RETURN NEW;
    END IF;

    IF NEW.plan IS DISTINCT FROM OLD.plan
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
       OR NEW.initial_trial_seconds IS DISTINCT FROM OLD.initial_trial_seconds
       OR NEW.max_users IS DISTINCT FROM OLD.max_users
       OR NEW.max_products IS DISTINCT FROM OLD.max_products
       OR NEW.max_stores IS DISTINCT FROM OLD.max_stores
       OR NEW.monthly_price IS DISTINCT FROM OLD.monthly_price THEN
      RAISE EXCEPTION 'Modification directe des paramètres d’abonnement ou de période d’essai non autorisée.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. HELPER DE PERMISSION SUPER ADMIN + TRIAL.OVERRIDE
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_trial_override_permission()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_super_admin()
    AND (
      EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.is_platform_super_admin = TRUE
      )
      OR EXISTS (
        SELECT 1
        FROM public.tenant_users tu
        JOIN public.role_permissions rp ON rp.role_id = tu.role_id
        JOIN public.permissions perm ON perm.id = rp.permission_id
        WHERE tu.user_id = auth.uid()
          AND tu.is_active = TRUE
          AND perm.code = 'trial.override'
      )
    );
$$;

-- Helper de normalisation texte/nom côté SQL (sans exposer les secrets HMAC)
CREATE OR REPLACE FUNCTION public.normalize_trial_text(p_value TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT lower(regexp_replace(btrim(COALESCE(p_value, '')), '\s+', ' ', 'g'));
$$;

-- Helper interne de hash de repli si appelé directement sans Edge Function
-- (Note : en production, les Edge Functions fournissent des empreintes HMAC-SHA256
--  calculées avec TRIAL_FINGERPRINT_SECRET.)
CREATE OR REPLACE FUNCTION public.internal_trial_sha256(p_value TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT encode(digest(COALESCE(p_value, ''), 'sha256'), 'hex');
$$;

-- ----------------------------------------------------------------------------
-- 5. MISE À JOUR DE IS_TENANT_SUBSCRIPTION_ACTIVE
-- ----------------------------------------------------------------------------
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
      WHERE t.id = p_tenant_id
        AND t.deleted_at IS NULL
        AND t.status IN ('active', 'trial')
        AND (
          s.status IN ('active', 'converted_to_paid')
          OR (
            s.status = 'trialing'
            AND COALESCE(s.trial_ends_at, s.expires_at) > NOW()
          )
        )
    );
$$;

-- ----------------------------------------------------------------------------
-- 6. RPC ATOMIQUE : ÉVALUATION, VERROUILLAGE CONCURRENT & ACTIVATION D'ESSAI
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.evaluate_and_activate_trial(
  p_idempotency_key TEXT,
  p_name TEXT,
  p_business_type TEXT DEFAULT 'Commerce général',
  p_email TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL,
  p_city TEXT DEFAULT 'Port-au-Prince',
  p_address TEXT DEFAULT NULL,
  p_currency TEXT DEFAULT 'HTG',
  p_currency_symbol TEXT DEFAULT 'G',
  p_tax_rate NUMERIC DEFAULT 10.00,
  p_tax_id TEXT DEFAULT NULL,
  p_registration_number TEXT DEFAULT NULL,
  p_email_hash TEXT DEFAULT NULL,
  p_phone_hash TEXT DEFAULT NULL,
  p_tax_id_hash TEXT DEFAULT NULL,
  p_reg_number_hash TEXT DEFAULT NULL,
  p_ip_hash TEXT DEFAULT NULL,
  p_device_hash TEXT DEFAULT NULL,
  p_name_city_hash TEXT DEFAULT NULL,
  p_phone_verified BOOLEAN DEFAULT FALSE,
  p_email_verified BOOLEAN DEFAULT FALSE,
  p_captcha_passed BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_is_super BOOLEAN := public.is_super_admin();
  v_clean_email TEXT := lower(btrim(COALESCE(p_email, '')));
  v_clean_name TEXT := btrim(COALESCE(p_name, ''));
  v_norm_name TEXT := public.normalize_trial_text(p_name);
  v_clean_phone TEXT := regexp_replace(COALESCE(p_phone, ''), '[^\d+]', '', 'g');
  v_clean_tax_id TEXT := upper(regexp_replace(COALESCE(p_tax_id, ''), '[^A-Za-z0-9]', '', 'g'));
  v_clean_reg_num TEXT := upper(regexp_replace(COALESCE(p_registration_number, ''), '[^A-Za-z0-9]', '', 'g'));
  v_idem TEXT := COALESCE(NULLIF(btrim(p_idempotency_key), ''), gen_random_uuid()::TEXT);

  -- Empreintes (fournies en HMAC-SHA256 par l'Edge Function ou repli SHA-256 interne)
  v_email_h TEXT;
  v_phone_h TEXT;
  v_tax_h TEXT;
  v_reg_h TEXT;
  v_ip_h TEXT := NULLIF(btrim(COALESCE(p_ip_hash, '')), '');
  v_device_h TEXT := NULLIF(btrim(COALESCE(p_device_hash, '')), '');
  v_name_city_h TEXT;

  v_existing_elig RECORD;
  v_trial_cfg RECORD;
  v_trial_days INTEGER := 7;
  v_initial_seconds INTEGER := 604800;
  v_max_users INTEGER := 5;
  v_max_products INTEGER := 2000;
  v_max_stores INTEGER := 1;
  v_trial_enabled BOOLEAN := TRUE;

  v_risk_score INTEGER := 0;
  v_risk_level TEXT := 'low';
  v_status TEXT := 'trial_active';
  v_tenant_status TEXT := 'trial';
  v_sub_status TEXT := 'trialing';
  v_requires_captcha BOOLEAN := FALSE;
  v_reasons JSONB := '[]'::jsonb;
  v_strong_duplicate BOOLEAN := FALSE;
  v_ip_recent_count INTEGER := 0;
  v_device_recent_count INTEGER := 0;
  v_name_city_match BOOLEAN := FALSE;
  v_owner_prior_trial BOOLEAN := FALSE;

  v_now TIMESTAMPTZ := NOW();
  v_trial_end TIMESTAMPTZ;
  v_tenant_id UUID;
  v_admin_role_id UUID;
  v_slug TEXT;
  v_license TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  IF v_clean_name = '' THEN
    RAISE EXCEPTION 'Le nom de l''entreprise est obligatoire.';
  END IF;

  IF v_clean_email = '' OR v_clean_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Une adresse e-mail valide est obligatoire pour demander un essai gratuit.';
  END IF;

  -- Idempotence : si cette clé a déjà été traitée, retourner le résultat existant
  SELECT tenant_id, status, risk_level, risk_score, requires_captcha
  INTO v_existing_elig
  FROM public.trial_eligibility
  WHERE idempotency_key = v_idem
  LIMIT 1;

  IF v_existing_elig.tenant_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', TRUE,
      'idempotent_replay', TRUE,
      'tenant_id', v_existing_elig.tenant_id,
      'status', v_existing_elig.status,
      'risk_level', v_existing_elig.risk_level,
      'requires_captcha', v_existing_elig.requires_captcha
    );
  END IF;

  -- Charger la configuration indépendante de l'essai gratuit
  SELECT
    COALESCE(enabled, TRUE) AS enabled,
    GREATEST(1, LEAST(90, COALESCE(trial_days, 7))) AS trial_days,
    COALESCE(max_users, 5) AS max_users,
    COALESCE(max_products, 2000) AS max_products,
    COALESCE(max_stores, 1) AS max_stores
  INTO v_trial_cfg
  FROM public.saas_trial_config
  WHERE id = 'default'
  LIMIT 1;

  v_trial_enabled := COALESCE(v_trial_cfg.enabled, TRUE);
  v_trial_days := COALESCE(v_trial_cfg.trial_days, 7);
  v_max_users := COALESCE(v_trial_cfg.max_users, 5);
  v_max_products := COALESCE(v_trial_cfg.max_products, 2000);
  v_max_stores := COALESCE(v_trial_cfg.max_stores, 1);
  v_initial_seconds := v_trial_days * 86400;

  IF NOT v_trial_enabled AND NOT v_is_super THEN
    RAISE EXCEPTION 'L''essai gratuit indépendant est actuellement désactivé par l''administrateur.';
  END IF;

  -- Calculer ou valider les empreintes normalisées
  v_email_h := COALESCE(NULLIF(btrim(p_email_hash), ''), public.internal_trial_sha256('email:' || v_clean_email));
  v_phone_h := CASE
    WHEN v_clean_phone <> '' THEN COALESCE(NULLIF(btrim(p_phone_hash), ''), public.internal_trial_sha256('phone:' || v_clean_phone))
    ELSE NULL
  END;
  v_tax_h := CASE
    WHEN v_clean_tax_id <> '' THEN COALESCE(NULLIF(btrim(p_tax_id_hash), ''), public.internal_trial_sha256('tax:' || v_clean_tax_id))
    ELSE NULL
  END;
  v_reg_h := CASE
    WHEN v_clean_reg_num <> '' THEN COALESCE(NULLIF(btrim(p_reg_number_hash), ''), public.internal_trial_sha256('reg:' || v_clean_reg_num))
    ELSE NULL
  END;
  v_name_city_h := COALESCE(
    NULLIF(btrim(p_name_city_hash), ''),
    public.internal_trial_sha256('nc:' || v_norm_name || '|' || public.normalize_trial_text(p_city))
  );

  -- Verrous transactionnels atomiques (protection contre les demandes simultanées)
  PERFORM pg_advisory_xact_lock(hashtext('trial_user:' || v_user_id::TEXT));
  PERFORM pg_advisory_xact_lock(hashtext('trial_email:' || v_email_h));
  IF v_phone_h IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('trial_phone:' || v_phone_h));
  END IF;
  IF v_tax_h IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('trial_tax:' || v_tax_h));
  END IF;
  IF v_reg_h IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('trial_reg:' || v_reg_h));
  END IF;

  -- Évaluation multicritère du risque (sauf Super Admin)
  IF NOT v_is_super THEN
    -- 1. Propriétaire ayant déjà consommé un essai (survit à la suppression logique)
    SELECT EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'owner_user_id'
        AND r.identity_hash = public.internal_trial_sha256('owner:' || v_user_id::TEXT)
        AND r.trial_consumed = TRUE
    ) OR EXISTS (
      SELECT 1 FROM public.trial_history h
      JOIN public.tenant_users tu ON tu.tenant_id = h.tenant_id
      WHERE tu.user_id = v_user_id AND h.is_exception = FALSE
    ) INTO v_owner_prior_trial;

    IF v_owner_prior_trial THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 65;
      v_reasons := v_reasons || jsonb_build_array('prior_trial_owner_account');
    END IF;

    -- 2. E-mail normalisé déjà utilisé pour un essai
    IF EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'email_hmac'
        AND r.identity_hash = v_email_h
        AND r.trial_consumed = TRUE
    ) THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 60;
      v_reasons := v_reasons || jsonb_build_array('duplicate_verified_email');
    END IF;

    -- 3. Téléphone vérifié déjà utilisé pour un essai
    IF v_phone_h IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'phone_hmac'
        AND r.identity_hash = v_phone_h
        AND r.trial_consumed = TRUE
    ) THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 55;
      v_reasons := v_reasons || jsonb_build_array('duplicate_phone_number');
    END IF;

    -- 4. Identifiant fiscal déjà enregistré
    IF v_tax_h IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'tax_id_hmac'
        AND r.identity_hash = v_tax_h
        AND r.trial_consumed = TRUE
    ) THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 70;
      v_reasons := v_reasons || jsonb_build_array('duplicate_tax_id');
    END IF;

    -- 5. Numéro d'enregistrement commercial déjà enregistré
    IF v_reg_h IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'reg_number_hmac'
        AND r.identity_hash = v_reg_h
        AND r.trial_consumed = TRUE
    ) THEN
      v_strong_duplicate := TRUE;
      v_risk_score := v_risk_score + 70;
      v_reasons := v_reasons || jsonb_build_array('duplicate_registration_number');
    END IF;

    -- 6. Signaux faibles (JAMAIS de blocage automatique seul sur IP, appareil ou nom similaire)
    IF v_ip_h IS NOT NULL THEN
      SELECT COUNT(*)::INTEGER INTO v_ip_recent_count
      FROM public.trial_identity_registry r
      WHERE r.identity_type = 'ip_hmac'
        AND r.identity_hash = v_ip_h
        AND r.last_seen_at >= v_now - INTERVAL '24 hours';

      IF v_ip_recent_count >= 3 THEN
        v_risk_score := v_risk_score + 20;
        v_requires_captcha := TRUE;
        v_reasons := v_reasons || jsonb_build_array('high_ip_velocity_24h');
      ELSIF v_ip_recent_count >= 1 THEN
        v_risk_score := v_risk_score + 8;
        v_reasons := v_reasons || jsonb_build_array('shared_ip_signal');
      END IF;
    END IF;

    IF v_device_h IS NOT NULL THEN
      SELECT COUNT(*)::INTEGER INTO v_device_recent_count
      FROM public.trial_identity_registry r
      WHERE r.identity_type = 'device_hmac'
        AND r.identity_hash = v_device_h
        AND r.trial_consumed = TRUE;

      IF v_device_recent_count >= 2 THEN
        v_risk_score := v_risk_score + 20;
        v_reasons := v_reasons || jsonb_build_array('shared_device_multiple_trials');
      ELSIF v_device_recent_count = 1 THEN
        v_risk_score := v_risk_score + 10;
        v_reasons := v_reasons || jsonb_build_array('shared_device_signal');
      END IF;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.trial_identity_registry r
      WHERE r.identity_type = 'business_name_city_hmac'
        AND r.identity_hash = v_name_city_h
        AND r.trial_consumed = TRUE
    ) INTO v_name_city_match;

    IF v_name_city_match THEN
      v_risk_score := v_risk_score + 18;
      v_reasons := v_reasons || jsonb_build_array('similar_business_name_city');
    END IF;

    -- Téléphone non vérifié par OTP → vérification supplémentaire requise (sans blocage fort)
    IF NOT COALESCE(p_phone_verified, FALSE) AND v_phone_h IS NOT NULL THEN
      v_risk_score := v_risk_score + 15;
      v_reasons := v_reasons || jsonb_build_array('phone_otp_unverified');
    END IF;

    v_risk_score := LEAST(100, GREATEST(0, v_risk_score));

    -- Détermination stricte du niveau de risque :
    -- Un seul signal faible (IP/appareil/nom) reste 'low' (<30) ou 'medium' (<60) si cumulé.
    IF v_strong_duplicate OR v_risk_score >= 60 THEN
      v_risk_level := 'high';
      v_status := 'under_review';
      v_tenant_status := 'under_review';
      v_sub_status := 'under_review';
    ELSIF v_risk_score >= 30 THEN
      v_risk_level := 'medium';
      v_status := 'pending_verification';
      v_tenant_status := 'pending_verification';
      v_sub_status := 'pending_verification';
      v_requires_captcha := TRUE;
    ELSE
      v_risk_level := 'low';
      v_status := 'trial_active';
      v_tenant_status := 'trial';
      v_sub_status := 'trialing';
    END IF;
  ELSE
    v_risk_level := 'low';
    v_risk_score := 0;
    v_status := 'trial_active';
    v_tenant_status := 'active';
    v_sub_status := 'active';
  END IF;

  -- Profil propriétaire garanti
  INSERT INTO public.profiles (id, full_name, email)
  SELECT
    u.id,
    COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
    COALESCE(u.email, v_clean_email)
  FROM auth.users u
  WHERE u.id = v_user_id
  ON CONFLICT (id) DO NOTHING;

  v_trial_end := v_now + make_interval(secs => v_initial_seconds);
  v_slug := regexp_replace(lower(v_clean_name), '[^a-z0-9]+', '-', 'g') || '-' || floor(100 + random() * 899)::TEXT;
  v_license := 'POSTECH-TRIAL-' || to_char(v_now, 'YYYY') || '-' || floor(1000 + random() * 8999)::TEXT;

  PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

  INSERT INTO public.tenants (
    name, slug, business_type, email, phone, city, address,
    tax_id, registration_number, normalized_name,
    phone_verified_at, email_verified_at,
    status, license_key, owner_user_id, requested_plan
  ) VALUES (
    v_clean_name, v_slug, p_business_type, v_clean_email, p_phone, p_city, p_address,
    NULLIF(v_clean_tax_id, ''), NULLIF(v_clean_reg_num, ''), v_norm_name,
    CASE WHEN p_phone_verified THEN v_now ELSE NULL END,
    CASE WHEN p_email_verified THEN v_now ELSE NULL END,
    v_tenant_status, v_license, v_user_id, 'trial'
  )
  RETURNING id INTO v_tenant_id;

  INSERT INTO public.tenant_settings (tenant_id, currency, currency_symbol, tax_rate, receipt_header)
  VALUES (v_tenant_id, p_currency, p_currency_symbol, p_tax_rate, upper(v_clean_name));

  INSERT INTO public.subscriptions (
    tenant_id, plan, status, monthly_price,
    max_users, max_products, max_stores,
    starts_at, trial_ends_at, expires_at, initial_trial_seconds
  ) VALUES (
    v_tenant_id, 'starter', v_sub_status, 0,
    v_max_users, v_max_products, v_max_stores,
    v_now,
    CASE WHEN v_status = 'trial_active' THEN v_trial_end ELSE NULL END,
    CASE WHEN v_status = 'trial_active' THEN v_trial_end ELSE v_now + INTERVAL '365 days' END,
    v_initial_seconds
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

  -- Enregistrer la décision d'éligibilité
  INSERT INTO public.trial_eligibility (
    tenant_id, user_id, idempotency_key, status, risk_level, risk_score,
    reason_codes, requires_captcha, phone_verified, email_verified
  ) VALUES (
    v_tenant_id, v_user_id, v_idem, v_status, v_risk_level, v_risk_score,
    v_reasons, v_requires_captcha, COALESCE(p_phone_verified, FALSE), COALESCE(p_email_verified, FALSE)
  );

  -- Si activé immédiatement (risque faible), inscrire au registre central et à l'historique permanent
  IF v_status = 'trial_active' AND NOT v_is_super THEN
    INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
    VALUES ('owner_user_id', public.internal_trial_sha256('owner:' || v_user_id::TEXT), v_tenant_id, v_user_id, TRUE)
    ON CONFLICT DO NOTHING;

    INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
    VALUES ('email_hmac', v_email_h, v_tenant_id, v_user_id, TRUE)
    ON CONFLICT DO NOTHING;

    IF v_phone_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('phone_hmac', v_phone_h, v_tenant_id, v_user_id, TRUE)
      ON CONFLICT DO NOTHING;
    END IF;

    IF v_tax_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('tax_id_hmac', v_tax_h, v_tenant_id, v_user_id, TRUE)
      ON CONFLICT DO NOTHING;
    END IF;

    IF v_reg_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('reg_number_hmac', v_reg_h, v_tenant_id, v_user_id, TRUE)
      ON CONFLICT DO NOTHING;
    END IF;

    INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
    VALUES ('business_name_city_hmac', v_name_city_h, v_tenant_id, v_user_id, TRUE);

    IF v_ip_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('ip_hmac', v_ip_h, v_tenant_id, v_user_id, FALSE);
    END IF;

    IF v_device_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('device_hmac', v_device_h, v_tenant_id, v_user_id, TRUE);
    END IF;

    INSERT INTO public.trial_history (
      tenant_id, tenant_name_snapshot, owner_email_hash, owner_phone_hash, tax_id_hash,
      plan_code, started_at, initial_ends_at, effective_ends_at, initial_duration_seconds, outcome
    ) VALUES (
      v_tenant_id, v_clean_name, v_email_h, v_phone_h, v_tax_h,
      'trial', v_now, v_trial_end, v_trial_end, v_initial_seconds, 'active'
    );
  ELSE
    -- Enregistrer uniquement le signal réseau pour le suivi de vélocité sans bloquer
    IF v_ip_h IS NOT NULL THEN
      INSERT INTO public.trial_identity_registry (identity_type, identity_hash, source_tenant_id, source_user_id, trial_consumed)
      VALUES ('ip_hmac', v_ip_h, v_tenant_id, v_user_id, FALSE);
    END IF;
  END IF;

  -- Journal de sécurité immuable (aucun mot de passe, PIN ou OTP stocké)
  INSERT INTO public.trial_security_events (
    tenant_id, user_id, actor_user_id, event_type, severity, risk_score, ip_hash, metadata
  ) VALUES (
    v_tenant_id, v_user_id, v_user_id,
    CASE
      WHEN v_status = 'trial_active' THEN 'trial_activated'
      WHEN v_status = 'pending_verification' THEN 'trial_flagged_medium'
      ELSE 'trial_flagged_high'
    END,
    CASE
      WHEN v_risk_level = 'high' THEN 'high'
      WHEN v_risk_level = 'medium' THEN 'warning'
      ELSE 'info'
    END,
    v_risk_score,
    v_ip_h,
    jsonb_build_object(
      'status', v_status,
      'risk_level', v_risk_level,
      'reasons', v_reasons,
      'captcha_passed', COALESCE(p_captcha_passed, FALSE)
    )
  );

  -- Réponse utilisateur sobre : ne jamais révéler les règles internes ni le score exact
  RETURN jsonb_build_object(
    'ok', TRUE,
    'tenant_id', v_tenant_id,
    'status', v_status,
    'risk_level', v_risk_level,
    'requires_captcha', v_requires_captcha,
    'trial_days', v_trial_days,
    'trial_ends_at', CASE WHEN v_status = 'trial_active' THEN v_trial_end ELSE NULL END,
    'message', CASE
      WHEN v_status = 'trial_active' THEN 'Votre essai gratuit est actif.'
      WHEN v_status = 'pending_verification' THEN 'Une vérification complémentaire est nécessaire avant l''activation.'
      ELSE 'Votre demande d''essai est en cours d''examen par notre équipe.'
    END
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. RPC SERVEUR : SYNCHRONISATION DU COMPTE À REBOURS & EXPIRATION ATOMIQUE
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_and_expire_tenant_trial(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant RECORD;
  v_sub RECORD;
  v_elig RECORD;
  v_trial_days INTEGER := 7;
  v_initial_seconds INTEGER := 604800;
  v_now TIMESTAMPTZ := NOW();
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ;
  v_seconds BIGINT := 0;
  v_consumed_pct NUMERIC(5,2) := 0;
  v_expired BOOLEAN := FALSE;
  v_plan_name TEXT := 'Essai gratuit POS_TECH';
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

  SELECT id, status, created_at, requested_plan INTO v_tenant
  FROM public.tenants WHERE id = p_tenant_id LIMIT 1;

  SELECT id, plan, status, starts_at, trial_ends_at, expires_at, initial_trial_seconds
  INTO v_sub
  FROM public.subscriptions WHERE tenant_id = p_tenant_id LIMIT 1;

  SELECT status, requires_captcha, phone_verified, email_verified
  INTO v_elig
  FROM public.trial_eligibility WHERE tenant_id = p_tenant_id LIMIT 1;

  SELECT GREATEST(1, LEAST(90, COALESCE(tc.trial_days, 7)))
  INTO v_trial_days
  FROM public.saas_trial_config tc WHERE tc.id = 'default' LIMIT 1;
  v_trial_days := GREATEST(1, LEAST(90, COALESCE(v_trial_days, 7)));

  v_start := COALESCE(v_sub.starts_at, v_tenant.created_at, v_now);
  v_initial_seconds := COALESCE(
    NULLIF(v_sub.initial_trial_seconds, 0),
    GREATEST(1, FLOOR(EXTRACT(EPOCH FROM (COALESCE(v_sub.trial_ends_at, v_start + make_interval(days => v_trial_days)) - v_start)))::INTEGER),
    v_trial_days * 86400
  );
  v_end := COALESCE(v_sub.trial_ends_at, v_sub.expires_at, v_start + make_interval(secs => v_initial_seconds));

  IF v_sub.plan IS NOT NULL AND v_tenant.requested_plan IS DISTINCT FROM 'trial' THEN
    SELECT COALESCE(name, initcap(v_sub.plan)) INTO v_plan_name
    FROM public.saas_plans WHERE code = v_sub.plan LIMIT 1;
  END IF;

  IF v_tenant.status IN ('pending_approval', 'pending_verification', 'under_review')
     OR v_sub.status IN ('pending_approval', 'pending_verification', 'under_review') THEN
    v_expired := FALSE;
    v_seconds := 0;
    v_consumed_pct := 0;
  ELSIF v_sub.status IN ('trialing', 'trial_expired') OR v_tenant.status IN ('trial', 'trial_expired') THEN
    v_seconds := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_end - v_now)))::BIGINT);
    v_consumed_pct := LEAST(100, GREATEST(0, ROUND(((v_initial_seconds - v_seconds)::NUMERIC / GREATEST(1, v_initial_seconds)) * 100, 2)));
    v_expired := (v_seconds <= 0) OR v_sub.status = 'trial_expired' OR v_tenant.status = 'trial_expired';

    -- Persister l'expiration côté serveur de manière atomique
    IF v_expired AND (v_sub.status = 'trialing' OR v_tenant.status = 'trial') THEN
      PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

      UPDATE public.tenants
      SET status = 'trial_expired', updated_at = v_now
      WHERE id = p_tenant_id AND status = 'trial';

      UPDATE public.subscriptions
      SET status = 'trial_expired', updated_at = v_now
      WHERE tenant_id = p_tenant_id AND status = 'trialing';

      UPDATE public.trial_eligibility
      SET status = 'trial_expired', updated_at = v_now
      WHERE tenant_id = p_tenant_id AND status IN ('trial_active', 'approved');

      UPDATE public.trial_history
      SET outcome = 'expired', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
      WHERE tenant_id = p_tenant_id AND outcome = 'active';

      INSERT INTO public.trial_security_events (tenant_id, event_type, severity, metadata)
      VALUES (p_tenant_id, 'trial_expired', 'warning', jsonb_build_object('ended_at', v_end));

      INSERT INTO public.trial_alert_dispatches (tenant_id, threshold_key, channel)
      VALUES (p_tenant_id, 'expired', 'both')
      ON CONFLICT (tenant_id, threshold_key) DO NOTHING;

      v_tenant.status := 'trial_expired';
      v_sub.status := 'trial_expired';
    END IF;
  ELSIF v_sub.status IN ('suspended', 'cancelled', 'rejected') OR v_tenant.status IN ('suspended', 'cancelled', 'rejected') THEN
    v_expired := TRUE;
    v_seconds := 0;
    v_consumed_pct := 100;
  ELSE
    v_seconds := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (COALESCE(v_sub.expires_at, v_now + INTERVAL '30 days') - v_now)))::BIGINT);
    v_expired := FALSE;
    v_consumed_pct := 0;
  END IF;

  RETURN jsonb_build_object(
    'server_now', v_now,
    'status', COALESCE(v_sub.status, 'active'),
    'tenant_status', COALESCE(v_tenant.status, 'active'),
    'eligibility_status', COALESCE(v_elig.status, CASE WHEN v_sub.status = 'trialing' THEN 'trial_active' WHEN v_sub.status = 'trial_expired' THEN 'trial_expired' ELSE 'approved' END),
    'plan_name', COALESCE(v_plan_name, 'Essai gratuit POS_TECH'),
    'starts_at', v_start,
    'trial_ends_at', v_end,
    'expires_at', v_sub.expires_at,
    'trial_days', v_trial_days,
    'initial_duration_seconds', v_initial_seconds,
    'seconds_remaining', v_seconds,
    'consumed_percent', v_consumed_pct,
    'is_expired', v_expired
  );
END;
$$;

-- Maintenir get_tenant_trial_status compatible avec les appels existants
CREATE OR REPLACE FUNCTION public.get_tenant_trial_status(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE SQL
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.sync_and_expire_tenant_trial(p_tenant_id);
$$;

-- ----------------------------------------------------------------------------
-- 8. RPC PLANIFIÉE : EXPIRATION & ALERTES MULTI-PALIERS SANS DOUBLON
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_trial_lifecycle_batch()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_rec RECORD;
  v_expired_count INTEGER := 0;
  v_alerts_created INTEGER := 0;
  v_remaining_secs BIGINT;
  v_threshold TEXT;
  v_title TEXT;
  v_message TEXT;
  v_severity TEXT;
  v_notif_id UUID;
BEGIN
  PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

  FOR v_rec IN
    SELECT
      t.id AS tenant_id,
      t.name AS tenant_name,
      t.email AS tenant_email,
      s.trial_ends_at,
      s.expires_at,
      COALESCE(s.trial_ends_at, s.expires_at) AS end_at
    FROM public.tenants t
    JOIN public.subscriptions s ON s.tenant_id = t.id
    WHERE t.deleted_at IS NULL
      AND (s.status = 'trialing' OR t.status = 'trial')
      AND COALESCE(s.trial_ends_at, s.expires_at) IS NOT NULL
  LOOP
    v_remaining_secs := FLOOR(EXTRACT(EPOCH FROM (v_rec.end_at - v_now)))::BIGINT;

    IF v_remaining_secs <= 0 THEN
      v_threshold := 'expired';
      v_title := 'Essai gratuit POS_TECH expiré';
      v_message := format('La période d''essai gratuit de %s est expirée. Vos données sont conservées en sécurité : découvrez nos abonnements pour réactiver l''accès.', v_rec.tenant_name);
      v_severity := 'critical';

      UPDATE public.tenants SET status = 'trial_expired', updated_at = v_now WHERE id = v_rec.tenant_id;
      UPDATE public.subscriptions SET status = 'trial_expired', updated_at = v_now WHERE tenant_id = v_rec.tenant_id;
      UPDATE public.trial_eligibility SET status = 'trial_expired', updated_at = v_now WHERE tenant_id = v_rec.tenant_id;
      UPDATE public.trial_history SET outcome = 'expired', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
      WHERE tenant_id = v_rec.tenant_id AND outcome = 'active';
      v_expired_count := v_expired_count + 1;
    ELSIF v_remaining_secs <= 3600 THEN
      v_threshold := '1h';
      v_title := 'Plus que 1 heure d''essai gratuit';
      v_message := format('Votre essai gratuit pour %s expire dans moins d''une heure. Choisissez un abonnement pour continuer sans interruption.', v_rec.tenant_name);
      v_severity := 'critical';
    ELSIF v_remaining_secs <= 21600 THEN
      v_threshold := '6h';
      v_title := 'Plus que 6 heures d''essai gratuit';
      v_message := format('Il reste moins de 6 heures sur l''essai gratuit de %s. Découvrez nos abonnements dès maintenant.', v_rec.tenant_name);
      v_severity := 'warning';
    ELSIF v_remaining_secs <= 86400 THEN
      v_threshold := '24h';
      v_title := 'Plus que 24 heures d''essai gratuit';
      v_message := format('L''essai gratuit de %s se termine demain. Pensez à souscrire à un forfait payant.', v_rec.tenant_name);
      v_severity := 'warning';
    ELSIF v_remaining_secs <= 259200 THEN
      v_threshold := '3d';
      v_title := '3 jours restants sur votre essai gratuit';
      v_message := format('Il reste 3 jours pour profiter de l''essai gratuit de %s.', v_rec.tenant_name);
      v_severity := 'warning';
    ELSIF v_remaining_secs <= 604800 THEN
      v_threshold := '7d';
      v_title := '7 jours restants sur votre essai gratuit';
      v_message := format('Votre essai gratuit pour %s expire dans 7 jours.', v_rec.tenant_name);
      v_severity := 'info';
    ELSE
      v_threshold := NULL;
    END IF;

    IF v_threshold IS NOT NULL THEN
      INSERT INTO public.trial_alert_dispatches (tenant_id, threshold_key, channel)
      VALUES (v_rec.tenant_id, v_threshold, 'both')
      ON CONFLICT (tenant_id, threshold_key) DO NOTHING
      RETURNING id INTO v_notif_id;

      IF v_notif_id IS NOT NULL THEN
        INSERT INTO public.notifications (tenant_id, title, message, severity, is_read, category, target_tenant_id, metadata)
        VALUES (
          v_rec.tenant_id,
          v_title,
          v_message,
          v_severity,
          FALSE,
          CASE WHEN v_threshold = 'expired' THEN 'trial_expired' ELSE 'trial_reminder' END,
          v_rec.tenant_id,
          jsonb_build_object('threshold', v_threshold, 'ends_at', v_rec.end_at)
        );

        INSERT INTO public.trial_security_events (tenant_id, event_type, severity, metadata)
        VALUES (
          v_rec.tenant_id,
          CASE WHEN v_threshold = 'expired' THEN 'trial_expired' ELSE 'trial_alert_queued' END,
          CASE WHEN v_threshold IN ('expired', '1h') THEN 'warning' ELSE 'info' END,
          jsonb_build_object('threshold', v_threshold)
        );

        v_alerts_created := v_alerts_created + 1;
        v_notif_id := NULL;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'processed_at', v_now,
    'expired_count', v_expired_count,
    'alerts_created', v_alerts_created
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. RPC SUPER ADMIN : DÉCISIONS & EXCEPTIONS AUDITÉES (AVEC JUSTIFICATION)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_trial_decision(
  p_tenant_id UUID,
  p_action TEXT,
  p_reason TEXT,
  p_extend_days INTEGER DEFAULT 7,
  p_plan TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_admin_email TEXT := COALESCE(auth.jwt() ->> 'email', 'Super Admin');
  v_clean_reason TEXT := btrim(COALESCE(p_reason, ''));
  v_now TIMESTAMPTZ := NOW();
  v_days INTEGER := GREATEST(1, LEAST(90, COALESCE(p_extend_days, 7)));
  v_tenant RECORD;
  v_sub RECORD;
  v_new_end TIMESTAMPTZ;
  v_event_type TEXT;
BEGIN
  IF v_admin_id IS NULL OR NOT public.has_trial_override_permission() THEN
    RAISE EXCEPTION 'Accès refusé : permission trial.override Super Admin requise.';
  END IF;

  IF p_action NOT IN ('approve_trial', 'reject', 'suspend', 'extend_trial', 'grant_exception_trial', 'convert_to_paid') THEN
    RAISE EXCEPTION 'Action administrative invalide : %', p_action;
  END IF;

  IF length(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'Une justification explicite (5 caractères minimum) est obligatoire pour cette action.';
  END IF;

  SELECT * INTO v_tenant FROM public.tenants WHERE id = p_tenant_id LIMIT 1;
  IF v_tenant.id IS NULL THEN
    RAISE EXCEPTION 'Entreprise introuvable.';
  END IF;

  SELECT * INTO v_sub FROM public.subscriptions WHERE tenant_id = p_tenant_id LIMIT 1;

  PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

  IF p_action IN ('approve_trial', 'grant_exception_trial') THEN
    v_new_end := v_now + make_interval(days => v_days);
    UPDATE public.tenants SET status = 'trial', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions
    SET status = 'trialing',
        starts_at = v_now,
        trial_ends_at = v_new_end,
        expires_at = v_new_end,
        initial_trial_seconds = v_days * 86400,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;

    INSERT INTO public.trial_eligibility (tenant_id, user_id, status, reviewed_by, reviewed_by_email, reviewed_at, review_note)
    VALUES (p_tenant_id, v_tenant.owner_user_id, 'trial_active', v_admin_id, v_admin_email, v_now, v_clean_reason)
    ON CONFLICT (tenant_id) DO UPDATE SET
      status = 'trial_active',
      reviewed_by = v_admin_id,
      reviewed_by_email = v_admin_email,
      reviewed_at = v_now,
      review_note = v_clean_reason,
      updated_at = v_now;

    INSERT INTO public.trial_history (
      tenant_id, tenant_name_snapshot, plan_code, started_at, initial_ends_at,
      effective_ends_at, initial_duration_seconds, outcome, is_exception,
      exception_reason, granted_by, granted_by_email
    ) VALUES (
      p_tenant_id, v_tenant.name, 'trial', v_now, v_new_end, v_new_end,
      v_days * 86400, 'active', (p_action = 'grant_exception_trial'),
      v_clean_reason, v_admin_id, v_admin_email
    );

    -- Réinitialiser les paliers d'alerte pour le nouvel essai accordé
    DELETE FROM public.trial_alert_dispatches WHERE tenant_id = p_tenant_id;
    v_event_type := CASE WHEN p_action = 'grant_exception_trial' THEN 'trial_admin_exception_granted' ELSE 'trial_admin_approved' END;

  ELSIF p_action = 'extend_trial' THEN
    v_new_end := GREATEST(COALESCE(v_sub.trial_ends_at, v_now), v_now) + make_interval(days => v_days);
    UPDATE public.tenants SET status = 'trial', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions
    SET status = 'trialing',
        trial_ends_at = v_new_end,
        expires_at = v_new_end,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;

    UPDATE public.trial_eligibility
    SET status = 'trial_active',
        reviewed_by = v_admin_id,
        reviewed_by_email = v_admin_email,
        reviewed_at = v_now,
        review_note = v_clean_reason,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;

    UPDATE public.trial_history
    SET effective_ends_at = v_new_end,
        outcome = 'active',
        is_exception = TRUE,
        exception_reason = v_clean_reason,
        granted_by = v_admin_id,
        granted_by_email = v_admin_email,
        closed_at = NULL,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;

    DELETE FROM public.trial_alert_dispatches WHERE tenant_id = p_tenant_id AND threshold_key = 'expired';
    v_event_type := 'trial_admin_extended';

  ELSIF p_action = 'reject' THEN
    UPDATE public.tenants SET status = 'rejected', approval_note = v_clean_reason, updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions SET status = 'rejected', updated_at = v_now WHERE tenant_id = p_tenant_id;
    UPDATE public.trial_eligibility
    SET status = 'rejected', reviewed_by = v_admin_id, reviewed_by_email = v_admin_email, reviewed_at = v_now, review_note = v_clean_reason, updated_at = v_now
    WHERE tenant_id = p_tenant_id;
    UPDATE public.trial_history
    SET outcome = 'revoked', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
    WHERE tenant_id = p_tenant_id AND outcome = 'active';
    v_event_type := 'trial_admin_rejected';

  ELSIF p_action = 'suspend' THEN
    UPDATE public.tenants SET status = 'suspended', approval_note = v_clean_reason, updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions SET status = 'suspended', updated_at = v_now WHERE tenant_id = p_tenant_id;
    UPDATE public.trial_eligibility
    SET status = 'suspended', reviewed_by = v_admin_id, reviewed_by_email = v_admin_email, reviewed_at = v_now, review_note = v_clean_reason, updated_at = v_now
    WHERE tenant_id = p_tenant_id;
    UPDATE public.trial_history
    SET outcome = 'suspended', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
    WHERE tenant_id = p_tenant_id AND outcome = 'active';
    v_event_type := 'trial_admin_suspended';

  ELSIF p_action = 'convert_to_paid' THEN
    PERFORM public.convert_trial_to_paid(p_tenant_id, COALESCE(NULLIF(btrim(p_plan), ''), 'starter'));
    v_event_type := 'trial_converted_to_paid';
  END IF;

  INSERT INTO public.trial_security_events (
    tenant_id, user_id, actor_user_id, actor_email, event_type, severity, metadata
  ) VALUES (
    p_tenant_id, v_tenant.owner_user_id, v_admin_id, v_admin_email, v_event_type,
    CASE WHEN p_action IN ('reject', 'suspend', 'grant_exception_trial') THEN 'warning' ELSE 'info' END,
    jsonb_build_object('action', p_action, 'reason', v_clean_reason, 'extend_days', v_days, 'plan', p_plan)
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, details)
  VALUES (
    p_tenant_id,
    v_admin_id,
    'trial.' || p_action,
    'trial_eligibility',
    p_tenant_id::TEXT,
    jsonb_build_object('actor', v_admin_email, 'reason', v_clean_reason, 'extend_days', v_days, 'plan', p_plan)
  );

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tenant_id', p_tenant_id,
    'action', p_action,
    'processed_at', v_now,
    'new_trial_ends_at', v_new_end
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. RPC : CONVERSION VERS UN ABONNEMENT PAYANT (ARRÊT DÉFINITIF DU COMPTEUR)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.convert_trial_to_paid(
  p_tenant_id UUID,
  p_plan TEXT DEFAULT 'starter'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_plan RECORD;
  v_plan_days INTEGER := 30;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Seul le Super Admin peut activer la conversion vers un abonnement payant.';
  END IF;

  SELECT code, monthly_price, max_users, max_products, max_stores, COALESCE(duration_days, 30) AS duration_days
  INTO v_plan
  FROM public.saas_plans
  WHERE code = COALESCE(NULLIF(btrim(p_plan), ''), 'starter')
  LIMIT 1;

  v_plan_days := GREATEST(1, COALESCE(v_plan.duration_days, 30));

  PERFORM set_config('app.trial_server_rpc', 'on', TRUE);

  UPDATE public.tenants
  SET status = 'active',
      requested_plan = COALESCE(v_plan.code, p_plan),
      approved_at = v_now,
      approved_by = COALESCE(auth.jwt() ->> 'email', 'Super Admin'),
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
      initial_trial_seconds = NULL,
      expires_at = v_now + make_interval(days => v_plan_days),
      updated_at = v_now
  WHERE tenant_id = p_tenant_id;

  UPDATE public.trial_eligibility
  SET status = 'converted_to_paid', updated_at = v_now
  WHERE tenant_id = p_tenant_id;

  UPDATE public.trial_history
  SET outcome = 'converted_to_paid', closed_at = COALESCE(closed_at, v_now), updated_at = v_now
  WHERE tenant_id = p_tenant_id AND outcome IN ('active', 'expired');

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tenant_id', p_tenant_id,
    'status', 'converted_to_paid',
    'plan', COALESCE(v_plan.code, p_plan),
    'converted_at', v_now
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. RPC : CONTESTATION EN CAS DE FAUX POSITIF & VUE SUPER ADMIN
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_trial_dispute(
  p_tenant_id UUID,
  p_contact_email TEXT,
  p_company_name TEXT,
  p_message TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_dispute_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.';
  END IF;

  IF btrim(COALESCE(p_message, '')) = '' THEN
    RAISE EXCEPTION 'Veuillez expliquer votre situation pour que l''équipe puisse examiner votre demande.';
  END IF;

  INSERT INTO public.trial_disputes (tenant_id, user_id, contact_email, company_name, message)
  VALUES (p_tenant_id, v_user_id, btrim(p_contact_email), btrim(p_company_name), btrim(p_message))
  RETURNING id INTO v_dispute_id;

  INSERT INTO public.trial_security_events (tenant_id, user_id, actor_user_id, event_type, severity, metadata)
  VALUES (p_tenant_id, v_user_id, v_user_id, 'trial_dispute_submitted', 'info', jsonb_build_object('dispute_id', v_dispute_id));

  RETURN v_dispute_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_super_admin_trial_overview()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_kpis JSONB;
  v_rows JSONB;
  v_events JSONB;
  v_disputes JSONB;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin requis.';
  END IF;

  SELECT jsonb_build_object(
    'total_trials', COUNT(*) FILTER (WHERE s.status IN ('trialing', 'trial_expired', 'under_review', 'pending_verification', 'rejected', 'converted_to_paid') OR t.requested_plan = 'trial' OR te.id IS NOT NULL),
    'active_trials', COUNT(*) FILTER (WHERE s.status = 'trialing' AND COALESCE(s.trial_ends_at, s.expires_at) > v_now),
    'expired_trials', COUNT(*) FILTER (WHERE s.status = 'trial_expired' OR (s.status = 'trialing' AND COALESCE(s.trial_ends_at, s.expires_at) <= v_now)),
    'converted_paid', COUNT(*) FILTER (WHERE te.status = 'converted_to_paid' OR s.status = 'converted_to_paid'),
    'rejected_count', COUNT(*) FILTER (WHERE te.status = 'rejected' OR t.status = 'rejected'),
    'pending_count', COUNT(*) FILTER (WHERE te.status IN ('pending_verification', 'under_review') OR t.status IN ('pending_verification', 'under_review')),
    'abuse_attempts', (SELECT COUNT(*) FROM public.trial_security_events WHERE event_type IN ('trial_blocked_duplicate', 'trial_flagged_high', 'trial_rate_limited')),
    'expiring_soon', COUNT(*) FILTER (WHERE s.status = 'trialing' AND COALESCE(s.trial_ends_at, s.expires_at) > v_now AND COALESCE(s.trial_ends_at, s.expires_at) <= v_now + INTERVAL '72 hours')
  )
  INTO v_kpis
  FROM public.tenants t
  LEFT JOIN public.subscriptions s ON s.tenant_id = t.id
  LEFT JOIN public.trial_eligibility te ON te.tenant_id = t.id;

  SELECT COALESCE(jsonb_agg(row_obj ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      t.created_at,
      jsonb_build_object(
        'tenant_id', t.id,
        'name', t.name,
        'owner_name', COALESCE(t.owner_name, ''),
        'email', COALESCE(t.email, ''),
        'phone', COALESCE(t.phone, ''),
        'city', COALESCE(t.city, ''),
        'tax_id', COALESCE(t.tax_id, ''),
        'plan', COALESCE(s.plan, 'trial'),
        'tenant_status', t.status,
        'subscription_status', COALESCE(s.status, 'active'),
        'eligibility_status', COALESCE(te.status, CASE WHEN s.status = 'trialing' THEN 'trial_active' WHEN s.status = 'trial_expired' THEN 'trial_expired' ELSE 'eligible' END),
        'risk_level', COALESCE(te.risk_level, 'low'),
        'risk_score', COALESCE(te.risk_score, 0),
        'reason_codes', COALESCE(te.reason_codes, '[]'::jsonb),
        'phone_verified', COALESCE(te.phone_verified, t.phone_verified_at IS NOT NULL),
        'email_verified', COALESCE(te.email_verified, t.email_verified_at IS NOT NULL),
        'review_note', te.review_note,
        'starts_at', COALESCE(s.starts_at, t.created_at),
        'trial_ends_at', COALESCE(s.trial_ends_at, s.expires_at),
        'initial_duration_seconds', COALESCE(s.initial_trial_seconds, 604800),
        'seconds_remaining', CASE
          WHEN s.status = 'trialing' AND COALESCE(s.trial_ends_at, s.expires_at) > v_now
            THEN FLOOR(EXTRACT(EPOCH FROM (COALESCE(s.trial_ends_at, s.expires_at) - v_now)))::BIGINT
          ELSE 0
        END
      ) AS row_obj
    FROM public.tenants t
    LEFT JOIN public.subscriptions s ON s.tenant_id = t.id
    LEFT JOIN public.trial_eligibility te ON te.tenant_id = t.id
    WHERE t.requested_plan = 'trial' OR te.id IS NOT NULL OR s.status IN ('trialing', 'trial_expired', 'under_review', 'pending_verification', 'rejected', 'converted_to_paid')
    LIMIT 250
  ) sub;

  SELECT COALESCE(jsonb_agg(e ORDER BY e.created_at DESC), '[]'::jsonb)
  INTO v_events
  FROM (
    SELECT id, tenant_id, actor_email, event_type, severity, risk_score, metadata, created_at
    FROM public.trial_security_events
    ORDER BY created_at DESC
    LIMIT 100
  ) e;

  SELECT COALESCE(jsonb_agg(d ORDER BY d.created_at DESC), '[]'::jsonb)
  INTO v_disputes
  FROM (
    SELECT id, tenant_id, contact_email, company_name, message, status, resolution_note, created_at
    FROM public.trial_disputes
    ORDER BY created_at DESC
    LIMIT 50
  ) d;

  RETURN jsonb_build_object(
    'server_now', v_now,
    'kpis', v_kpis,
    'rows', v_rows,
    'events', v_events,
    'disputes', v_disputes
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. PURGE DE RÉTENTION (CONFIDENTIALITÉ)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purge_expired_trial_anti_abuse_data(
  p_signal_months INTEGER DEFAULT 24,
  p_audit_years INTEGER DEFAULT 5
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted_signals INTEGER := 0;
  v_deleted_otp INTEGER := 0;
  v_deleted_events INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé.';
  END IF;

  DELETE FROM public.trial_identity_registry
  WHERE trial_consumed = FALSE
    AND last_seen_at < NOW() - make_interval(months => GREATEST(6, p_signal_months));
  GET DIAGNOSTICS v_deleted_signals = ROW_COUNT;

  DELETE FROM public.trial_otp_verifications
  WHERE expires_at < NOW() - INTERVAL '24 hours';
  GET DIAGNOSTICS v_deleted_otp = ROW_COUNT;

  PERFORM set_config('app.trial_purge_mode', 'on', TRUE);
  DELETE FROM public.trial_security_events
  WHERE created_at < NOW() - make_interval(years => GREATEST(2, p_audit_years));
  GET DIAGNOSTICS v_deleted_events = ROW_COUNT;

  INSERT INTO public.trial_security_events (event_type, severity, metadata)
  VALUES ('trial_retention_purge', 'info', jsonb_build_object(
    'deleted_signals', v_deleted_signals,
    'deleted_otp', v_deleted_otp,
    'deleted_events', v_deleted_events
  ));

  RETURN jsonb_build_object(
    'deleted_signals', v_deleted_signals,
    'deleted_otp', v_deleted_otp,
    'deleted_events', v_deleted_events
  );
END;
$$;

-- Permissions d'exécution
GRANT EXECUTE ON FUNCTION public.has_trial_override_permission() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_tenant_subscription_active(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_and_activate_trial(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_and_expire_tenant_trial(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_tenant_trial_status(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_trial_decision(UUID, TEXT, TEXT, INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.convert_trial_to_paid(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_trial_dispute(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_super_admin_trial_overview() TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_trial_lifecycle_batch() TO service_role;
GRANT EXECUTE ON FUNCTION public.purge_expired_trial_anti_abuse_data(INTEGER, INTEGER) TO service_role;

-- Planification automatique pg_cron (si l'extension est activée dans Supabase)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'pos_tech_trial_lifecycle',
      '*/15 * * * *',
      'SELECT public.process_trial_lifecycle_batch();'
    );
    PERFORM cron.schedule(
      'pos_tech_trial_retention_purge',
      '0 3 * * 0',
      'SELECT public.purge_expired_trial_anti_abuse_data(24, 5);'
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron non disponible : appelez l''Edge Function trial-lifecycle-cron via planificateur externe.';
END $$;

-- RLS et fonctions du module comptable (créées après les fonctions RBAC)
ALTER TABLE public.accounting_fiscal_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_entry_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY "accounting_fiscal_years_tenant" ON public.accounting_fiscal_years
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id,'accounting.write') OR public.is_super_admin());
CREATE POLICY "accounting_accounts_tenant" ON public.accounting_accounts
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id,'accounting.write') OR public.is_super_admin());
CREATE POLICY "accounting_journals_tenant" ON public.accounting_journals
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id,'accounting.write') OR public.is_super_admin());
CREATE POLICY "accounting_entries_tenant" ON public.accounting_entries
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id,'accounting.write') OR public.is_super_admin());
CREATE POLICY "accounting_entry_lines_tenant" ON public.accounting_entry_lines
  FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id,'accounting.write') OR public.is_super_admin());

CREATE OR REPLACE FUNCTION public.validate_accounting_entry(p_entry_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_debit NUMERIC(18,2); v_credit NUMERIC(18,2); v_status TEXT; v_tenant UUID;
BEGIN
  SELECT status,tenant_id INTO v_status,v_tenant FROM public.accounting_entries WHERE id=p_entry_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Écriture comptable introuvable'; END IF;
  IF v_status='validated' THEN RAISE EXCEPTION 'Écriture déjà validée'; END IF;
  IF NOT public.has_tenant_permission(v_tenant,'accounting.write') AND NOT public.is_super_admin() THEN RAISE EXCEPTION 'Permission insuffisante'; END IF;
  SELECT COALESCE(SUM(debit_base),0),COALESCE(SUM(credit_base),0) INTO v_debit,v_credit
  FROM public.accounting_entry_lines WHERE entry_id=p_entry_id;
  IF v_debit<=0 OR v_debit<>v_credit THEN RAISE EXCEPTION 'Écriture non équilibrée'; END IF;
  UPDATE public.accounting_entries SET status='validated',validated_by=auth.uid(),validated_at=NOW(),updated_at=NOW() WHERE id=p_entry_id;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.initialize_accounting_for_tenant(p_tenant_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_year INTEGER:=EXTRACT(YEAR FROM NOW())::INTEGER;
BEGIN
  IF NOT public.has_tenant_permission(p_tenant_id,'accounting.write') AND NOT public.is_super_admin() THEN RAISE EXCEPTION 'Permission insuffisante'; END IF;
  INSERT INTO public.accounting_accounts(tenant_id,code,name,account_type,normal_balance) VALUES
    (p_tenant_id,'101','Capital','equity','credit'),(p_tenant_id,'110','Résultat reporté','equity','credit'),
    (p_tenant_id,'411','Clients','asset','debit'),(p_tenant_id,'401','Fournisseurs','liability','credit'),
    (p_tenant_id,'512','Banque','asset','debit'),(p_tenant_id,'531','Caisse espèces','asset','debit'),
    (p_tenant_id,'532','MonCash','asset','debit'),(p_tenant_id,'533','NatCash','asset','debit'),
    (p_tenant_id,'607','Achats de marchandises','expense','debit'),(p_tenant_id,'641','Salaires','expense','debit'),
    (p_tenant_id,'661','Charges financières','expense','debit'),(p_tenant_id,'701','Ventes de marchandises','income','credit'),
    (p_tenant_id,'4457','TVA collectée','liability','credit'),(p_tenant_id,'4456','TVA déductible','liability','debit')
  ON CONFLICT(tenant_id,code) DO NOTHING;
  INSERT INTO public.accounting_journals(tenant_id,code,name,journal_type) VALUES
    (p_tenant_id,'VT','Journal des ventes','sales'),(p_tenant_id,'ACH','Journal des achats','purchases'),
    (p_tenant_id,'CAI','Journal de caisse','cash'),(p_tenant_id,'BAN','Journal bancaire','bank'),
    (p_tenant_id,'MM','MonCash / NatCash','mobile_money'),(p_tenant_id,'OD','Opérations diverses','general')
  ON CONFLICT(tenant_id,code) DO NOTHING;
  INSERT INTO public.accounting_fiscal_years(tenant_id,name,start_date,end_date,status)
  VALUES(p_tenant_id,v_year::TEXT,make_date(v_year,1,1),make_date(v_year,12,31),'open')
  ON CONFLICT(tenant_id,name) DO NOTHING;
END;
$$;
