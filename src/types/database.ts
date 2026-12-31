export type TenantStatus =
  | 'active'
  | 'pending_approval'
  | 'pending_verification'
  | 'under_review'
  | 'rejected'
  | 'suspended'
  | 'trial'
  | 'trial_expired'
  | 'cancelled';
export type TrialEligibilityStatus =
  | 'eligible'
  | 'pending_verification'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'trial_active'
  | 'trial_expired'
  | 'converted_to_paid'
  | 'suspended';
export type TrialRiskLevel = 'low' | 'medium' | 'high';
export type TrialThresholdKey = '7d' | '3d' | '24h' | '6h' | '1h' | 'expired';
export type SubscriptionPlan = 'starter' | 'business' | 'pro' | 'premium' | 'enterprise';
export type PublicPlanCode = 'starter' | 'business' | 'premium';

export type SaasPlanDurationUnit = 'days' | 'months' | 'years';

export interface SaasPlanConfig {
  id: string;
  code: PublicPlanCode;
  name: string;
  description: string;
  monthly_price: number | null;
  currency: string;
  billing_period_label: string;
  duration_value?: number | null;
  duration_unit?: SaasPlanDurationUnit | null;
  duration_days?: number | null;
  max_users: number | null;
  max_products: number | null;
  max_stores: number | null;
  features: string[];
  is_popular: boolean;
  is_active: boolean;
  sort_order: number;
  updated_at: string;
}
export type RoleCode =
  | 'super_admin'
  | 'tenant_admin'
  | 'manager'
  | 'cashier'
  | 'stock_keeper'
  | 'accountant';

export type PermissionCode =
  | 'pos.sell'
  | 'pos.discount'
  | 'sales.view'
  | 'sales.void'
  | 'sales.refund'
  | 'products.view'
  | 'products.write'
  | 'stock.adjust'
  | 'purchases.write'
  | 'customers.write'
  | 'suppliers.write'
  | 'treasury.write'
  | 'reports.export'
  | 'accounting.view'
  | 'accounting.write'
  | 'users.manage'
  | 'settings.manage'
  | 'audit.view'
  | 'promotions.manage'
  | 'hr.manage'
  | 'trial.override'
  | 'saas.admin';

export type PaymentMethod = 'cash' | 'card' | 'mobile_money' | 'credit' | 'store_credit' | 'mixed';
export type SinglePaymentMethod = 'cash' | 'card' | 'mobile_money' | 'credit' | 'store_credit';
export type SaleStatus = 'completed' | 'partial' | 'cancelled' | 'refunded';
export type PurchaseStatus = 'ordered' | 'partial' | 'received' | 'cancelled';
export type StockMovementType =
  | 'in'
  | 'out'
  | 'adjustment'
  | 'inventory'
  | 'sale'
  | 'purchase'
  | 'return'
  | 'exchange'
  | 'transfer_in'
  | 'transfer_out';

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  business_type: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  country: string;
  website?: string;
  logo_url?: string;
  signature_url?: string;
  status: TenantStatus;
  license_key: string;
  owner_user_id?: string;
  owner_name?: string;
  requested_plan?: SubscriptionPlan | 'trial';
  approval_note?: string;
  approved_at?: string;
  approved_by?: string;
  tax_id?: string;
  registration_number?: string;
  phone_verified_at?: string;
  email_verified_at?: string;
  deleted_at?: string;
  created_at: string;
  updated_at: string;
}

export type MobileMoneyProvider = 'moncash' | 'natcash';
export type MobileMoneyTxType = 'deposit' | 'withdrawal' | 'transfer';
export type MobileMoneyFeeRuleMode = 'fixed' | 'percent' | 'tiers';

export interface MobileMoneyFeeTier {
  id: string;
  minAmount: number;
  maxAmount: number;
  fee: number;
}

export interface MobileMoneyFeeRule {
  mode: MobileMoneyFeeRuleMode;
  fixedFee: number;
  percentRate: number;
  minFee?: number;
  tiers: MobileMoneyFeeTier[];
}

export interface MobileMoneyFeeConfig {
  moncash: Record<MobileMoneyTxType, MobileMoneyFeeRule>;
  natcash: Record<MobileMoneyTxType, MobileMoneyFeeRule>;
}

export interface MobileMoneyTransaction {
  id: string;
  tenant_id: string;
  reference: string;
  provider: MobileMoneyProvider;
  tx_type: MobileMoneyTxType;
  balance_direction?: 'in' | 'out';
  phone_number: string;
  amount: number;
  fee: number;
  total_amount: number;
  cashier_id: string;
  cashier_name: string;
  notes?: string;
  status: 'completed' | 'cancelled';
  created_at: string;
  updated_at: string;
}

export interface TenantSettings {
  id: string;
  tenant_id: string;
  currency: string;
  currency_symbol: string;
  tax_rate: number;
  date_format: string;
  locale: string;
  receipt_width: '58mm' | '80mm';
  receipt_header: string;
  receipt_footer: string;
  document_watermark_enabled?: boolean;
  document_show_qr?: boolean;
  document_font_family?:
    | 'Arial'
    | 'Georgia'
    | 'Verdana'
    | 'Tahoma'
    | 'Trebuchet MS'
    | 'Times New Roman'
    | 'Courier New'
    | 'Calibri'
    | 'Garamond'
    | 'Lucida Sans';
  allow_partial_payments: boolean;
  low_stock_default_threshold: number;
  refund_auth_threshold?: number;
  inventory_variance_auth_threshold?: number;
  loyalty_enabled?: boolean;
  loyalty_earn_amount?: number;
  loyalty_point_value?: number;
  exchange_rates?: Record<string, number>;
  pos_pin_lock_enabled?: boolean;
  mobile_money_fees?: MobileMoneyFeeConfig;
  mobile_money_opening_balances?: Partial<Record<MobileMoneyProvider, number>>;
  module_visibility?: ModuleVisibilitySettings;
  keyboard_shortcuts?: Record<AppModuleId, string>;
  product_label_config?: import('../utils/labelTemplates').ProductLabelConfig;
  updated_at: string;
}

export type AccountingAccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
export type AccountingEntryStatus = 'draft' | 'validated' | 'cancelled';

export interface AccountingAccount {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  account_type: AccountingAccountType;
  normal_balance: 'debit' | 'credit';
  parent_id?: string;
  currency: string;
  is_active: boolean;
  allow_manual: boolean;
  created_at: string;
  updated_at: string;
}

export interface AccountingFiscalYear {
  id: string;
  tenant_id: string;
  name: string;
  start_date: string;
  end_date: string;
  status: 'open' | 'closed';
}

export interface AccountingJournal {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  journal_type: 'sales' | 'purchases' | 'cash' | 'bank' | 'mobile_money' | 'general';
  is_active: boolean;
}

export interface AccountingEntry {
  id: string;
  tenant_id: string;
  fiscal_year_id: string;
  journal_id: string;
  entry_number: string;
  entry_date: string;
  description: string;
  status: AccountingEntryStatus;
  source_module: string;
  source_id?: string;
  source_reference?: string;
  correction_of?: string;
  currency: string;
  exchange_rate: number;
  created_at: string;
  updated_at: string;
}

export interface AccountingEntryLine {
  id: string;
  tenant_id: string;
  entry_id: string;
  account_id: string;
  description?: string;
  debit: number;
  credit: number;
  debit_base: number;
  credit_base: number;
}

export interface AccountingFixedAsset {
  id: string;
  tenant_id: string;
  asset_code: string;
  name: string;
  category: string;
  acquisition_date: string;
  acquisition_cost: number;
  residual_value: number;
  useful_life_months: number;
  accumulated_depreciation: number;
  status: 'active' | 'disposed' | 'fully_depreciated';
  store_id?: string;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface AccountingDimension {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  dimension_type: 'store' | 'agency' | 'activity';
  store_id?: string;
  is_active: boolean;
}

export interface AccountingExchangeRate {
  id: string;
  tenant_id: string;
  currency_from: string;
  currency_to: string;
  rate: number;
  effective_date: string;
}

export interface Subscription {
  id: string;
  tenant_id: string;
  plan: SubscriptionPlan;
  status:
    | 'active'
    | 'pending_approval'
    | 'pending_verification'
    | 'under_review'
    | 'past_due'
    | 'trialing'
    | 'trial_expired'
    | 'converted_to_paid'
    | 'rejected'
    | 'suspended'
    | 'cancelled';
  monthly_price: number;
  max_users: number;
  max_products: number;
  max_stores?: number | null;
  starts_at: string;
  trial_ends_at?: string;
  initial_trial_seconds?: number | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface Profile {
  id: string;
  full_name: string;
  username?: string;
  email: string;
  phone?: string;
  avatar_url?: string;
  local_password_hash?: string;
  is_platform_super_admin: boolean;
  is_suspended?: boolean;
  suspended_at?: string;
  suspended_reason?: string;
  created_at: string;
  updated_at: string;
}

export interface Role {
  id: string;
  code: RoleCode;
  name: string;
  description: string;
}

export interface Permission {
  id: string;
  code: PermissionCode;
  module: string;
  description: string;
}

export interface RolePermission {
  id: string;
  role_id: string;
  permission_id: string;
}

export interface TenantUser {
  id: string;
  tenant_id: string;
  user_id: string;
  role_id: string;
  is_active: boolean;
  pin_code?: string;
  created_at: string;
}

export interface Category {
  id: string;
  tenant_id: string;
  name: string;
  icon: string;
  color: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: string;
  tenant_id: string;
  category_id: string;
  sku: string;
  barcode: string;
  name: string;
  description?: string;
  image_url?: string;
  visual_key?: string;
  purchase_price: number;
  sale_price: number;
  stock_qty: number;
  min_stock_threshold: number;
  unit: string;
  expiration_date?: string;
  supplier_id?: string;
  supplier_name?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductBarcode {
  id: string;
  tenant_id: string;
  product_id: string;
  barcode: string;
  is_primary: boolean;
  created_at: string;
}

export type LoyaltyTier = 'bronze' | 'silver' | 'gold' | 'platinum';

export interface Customer {
  id: string;
  tenant_id: string;
  full_name: string;
  email?: string;
  phone?: string;
  address?: string;
  credit_authorized?: boolean;
  balance_due: number;
  store_credit_balance?: number;
  loyalty_points?: number;
  loyalty_lifetime_points?: number;
  loyalty_tier?: LoyaltyTier;
  total_spent: number;
  visit_count: number;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface Supplier {
  id: string;
  tenant_id: string;
  name: string;
  contact_name?: string;
  email?: string;
  phone?: string;
  address?: string;
  balance_owed: number;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface Sale {
  id: string;
  tenant_id: string;
  client_op_id: string;
  sale_number: string;
  customer_id?: string;
  customer_name?: string;
  cashier_id: string;
  cashier_name: string;
  subtotal: number;
  tax_amount: number;
  discount_amount: number;
  total: number;
  paid_amount: number;
  change_amount: number;
  promo_discount_amount?: number;
  applied_promotions?: AppliedPromotionSummary[];
  loyalty_points_earned?: number;
  loyalty_points_redeemed?: number;
  loyalty_discount_amount?: number;
  store_id?: string;
  store_name?: string;
  payment_method: PaymentMethod;
  status: SaleStatus;
  synced: boolean;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface SaleItem {
  id: string;
  tenant_id: string;
  sale_id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  unit_cost: number;
  line_total: number;
}

export interface Payment {
  id: string;
  tenant_id: string;
  sale_id: string;
  method: SinglePaymentMethod;
  amount: number;
  reference?: string;
  created_at: string;
}

export interface Purchase {
  id: string;
  tenant_id: string;
  purchase_number: string;
  supplier_id: string;
  supplier_name: string;
  total_amount: number;
  paid_amount: number;
  status: PurchaseStatus;
  received_at?: string;
  notes?: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface PurchaseItem {
  id: string;
  tenant_id: string;
  purchase_id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  received_qty?: number;
  unit_cost: number;
  sale_price?: number;
  line_total: number;
}

export interface StockMovement {
  id: string;
  tenant_id: string;
  product_id: string;
  product_name: string;
  movement_type: StockMovementType;
  quantity_delta: number;
  previous_qty: number;
  new_qty: number;
  reference_id?: string;
  reason?: string;
  user_id: string;
  user_name: string;
  created_at: string;
}

export interface CashRegister {
  id: string;
  tenant_id: string;
  name: string;
  status: 'open' | 'closed';
  opening_balance: number;
  current_balance: number;
  opened_by: string;
  opened_by_name?: string;
  opened_at: string;
  closed_at?: string;
  active_session_id?: string;
  store_name?: string;
}

export interface CashSessionDenomination {
  label: string;
  unitValue: number;
  count: number;
}

export interface CashSession {
  id: string;
  tenant_id: string;
  register_id: string;
  session_number: string;
  store_name: string;
  status: 'open' | 'closed';
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  opening_balance: number;
  closed_by?: string;
  closed_by_name?: string;
  closed_at?: string;
  expected_balance: number;
  actual_balance?: number;
  variance_amount?: number;
  variance_status?: 'exact' | 'surplus' | 'shortage';
  sales_cash_total: number;
  sales_card_total: number;
  sales_mobile_total: number;
  sales_credit_total: number;
  sales_count: number;
  cash_in_total: number;
  cash_out_total: number;
  expenses_total: number;
  refunds_total: number;
  denomination_counts?: CashSessionDenomination[];
  closing_notes?: string;
  authorized_by?: string;
  is_locked: boolean;
  created_at: string;
  updated_at: string;
}

export interface CashTransaction {
  id: string;
  tenant_id: string;
  register_id: string;
  session_id?: string;
  type: 'in' | 'out' | 'sale' | 'expense' | 'refund';
  payment_method: SinglePaymentMethod;
  amount: number;
  description: string;
  reference_id?: string;
  customer_debt_settlement_amount?: number | null;
  customer_store_credit_issued?: number | null;
  user_id: string;
  user_name: string;
  created_at: string;
}

export interface Expense {
  id: string;
  tenant_id: string;
  category: string;
  amount: number;
  payment_method: SinglePaymentMethod;
  description: string;
  expense_date: string;
  user_id: string;
  user_name: string;
  created_at: string;
}

export interface NotificationItem {
  id: string;
  tenant_id: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  category?: 'general' | 'approval_request' | 'approval_active' | 'trial_reminder' | 'trial_expired';
  target_tenant_id?: string;
  metadata?: Record<string, unknown>;
  is_read: boolean;
  created_at: string;
}

export type AuditOperationType =
  | 'product_create'
  | 'price_change'
  | 'product_update'
  | 'product_delete'
  | 'stock_adjust'
  | 'sale_create'
  | 'sale_void'
  | 'sale_refund'
  | 'transaction_update'
  | 'user_create'
  | 'user_update'
  | 'permission_change'
  | 'role_change'
  | 'settings_update'
  | 'cash_session_open'
  | 'cash_session_close'
  | 'cash_movement'
  | 'expense_create'
  | 'promo_create'
  | 'promo_update'
  | 'promo_toggle'
  | 'promo_delete'
  | 'batch_create'
  | 'inventory_count_validate'
  | 'purchase_receive'
  | 'supplier_payment'
  | 'loyalty_earn'
  | 'loyalty_redeem'
  | 'store_create'
  | 'transfer_create'
  | 'transfer_receive'
  | 'transfer_cancel'
  | 'quote_create'
  | 'quote_convert'
  | 'terminal_lock'
  | 'cashier_switch'
  | 'backup_export'
  | 'saas_invoice'
  | 'sale_balance_payment'
  | 'employee_create'
  | 'employee_update'
  | 'hr_attendance'
  | 'hr_leave'
  | 'hr_payroll'
  | 'system_event';

export interface AuditLog {
  id: string;
  tenant_id: string;
  user_id: string;
  user_name: string;
  operation_type?: AuditOperationType | string;
  action: string;
  entity_type: string;
  entity_id?: string;
  entity_label?: string;
  old_value?: string;
  new_value?: string;
  store_name?: string;
  details?: string;
  severity: 'info' | 'warning' | 'critical';
  created_at: string;
}

export interface SyncLog {
  id: string;
  tenant_id: string;
  device_id: string;
  records_pushed: number;
  records_pulled: number;
  status: 'success' | 'partial' | 'failed';
  error_message?: string;
  duration_ms: number;
  created_at: string;
}

export interface SyncQueueItem {
  id: string;
  tenant_id: string;
  client_op_id: string;
  table_name: string;
  operation: 'upsert' | 'delete' | 'checkout_sale';
  record_id: string;
  payload: string;
  status: 'pending' | 'syncing' | 'synced' | 'failed';
  retry_count: number;
  last_error?: string;
  created_at: string;
  updated_at: string;
}

export interface CartItem {
  product: Product;
  quantity: number;
}

export interface SuspendedCart {
  id: string;
  tenant_id: string;
  label: string;
  customer_id?: string;
  items: { product_id: string; product_name: string; unit_price: number; quantity: number }[];
  created_at: string;
}

export type ReturnCondition = 'restock' | 'damaged' | 'mixed';
export type ReturnType = 'partial_refund' | 'full_refund' | 'exchange';
export type ReturnRefundMethod = 'cash' | 'card' | 'mobile_money' | 'store_credit' | 'exchange_even' | 'mixed';

export interface SaleReturnItemLine {
  sale_item_id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  condition: 'restock' | 'damaged';
}

export interface SaleExchangeItemLine {
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  unit_cost: number;
  line_total: number;
}

export interface SaleReturn {
  id: string;
  tenant_id: string;
  return_number: string;
  sale_id: string;
  sale_number: string;
  customer_id?: string;
  customer_name?: string;
  return_type: ReturnType;
  refund_method: ReturnRefundMethod;
  return_condition: ReturnCondition;
  reason: string;
  returned_subtotal: number;
  exchange_subtotal: number;
  net_refund_amount: number;
  net_additional_paid: number;
  store_credit_code?: string;
  store_credit_issued: number;
  returned_items: SaleReturnItemLine[];
  exchange_items?: SaleExchangeItemLine[];
  session_id?: string;
  store_name: string;
  processed_by: string;
  processed_by_name: string;
  authorized_by?: string;
  reference_code?: string;
  notes?: string;
  created_at: string;
}

export type PromotionType =
  | 'percentage'
  | 'fixed_amount'
  | 'buy_x_get_y'
  | 'promo_price'
  | 'wholesale_price'
  | 'retail_price';

export type PromotionScopeType = 'all' | 'products' | 'categories';
export type PromotionCustomerScope = 'all' | 'specific_customers' | 'registered';

export interface Promotion {
  id: string;
  tenant_id: string;
  name: string;
  code?: string;
  description?: string;
  promo_type: PromotionType;
  scope_type: PromotionScopeType;
  product_ids: string[];
  category_ids: string[];
  customer_scope: PromotionCustomerScope;
  customer_ids: string[];
  discount_value: number;
  buy_qty: number;
  get_qty: number;
  min_qty: number;
  min_amount: number;
  max_uses?: number | null;
  uses_count: number;
  stackable: boolean;
  priority: number;
  season_label?: string;
  start_at: string;
  end_at?: string;
  is_active: boolean;
  created_by?: string;
  created_at: string;
  updated_at: string;
}

export interface AppliedPromotionSummary {
  promotion_id: string;
  name: string;
  promo_type: PromotionType;
  discount_amount: number;
  affected_product_ids: string[];
}

export interface StockBatch {
  id: string;
  tenant_id: string;
  product_id: string;
  product_name: string;
  batch_number: string;
  expiration_date?: string;
  initial_qty: number;
  remaining_qty: number;
  unit_cost: number;
  purchase_id?: string;
  supplier_id?: string;
  supplier_name?: string;
  notes?: string;
  received_at: string;
  created_at: string;
  updated_at: string;
}

export type InventoryCountStatus = 'draft' | 'validated' | 'cancelled';

export interface InventoryCount {
  id: string;
  tenant_id: string;
  count_number: string;
  category_id?: string;
  category_name: string;
  status: InventoryCountStatus;
  total_items: number;
  discrepancy_items: number;
  variance_qty: number;
  variance_cost_value: number;
  notes?: string;
  counted_by: string;
  counted_by_name: string;
  validated_by?: string;
  validated_by_name?: string;
  authorized_by?: string;
  created_at: string;
  validated_at?: string;
  updated_at: string;
}

export interface InventoryCountLine {
  id: string;
  tenant_id: string;
  count_id: string;
  product_id: string;
  product_name: string;
  sku: string;
  barcode: string;
  expected_qty: number;
  counted_qty: number;
  variance_qty: number;
  unit_cost: number;
  variance_value: number;
  notes?: string;
}

export type SupplierPaymentMethod = 'cash' | 'card' | 'mobile_money' | 'bank_transfer';

export interface SupplierPayment {
  id: string;
  tenant_id: string;
  payment_number: string;
  supplier_id: string;
  supplier_name: string;
  purchase_id?: string;
  purchase_number?: string;
  amount: number;
  payment_method: SupplierPaymentMethod;
  reference?: string;
  notes?: string;
  session_id?: string;
  paid_by: string;
  paid_by_name: string;
  created_at: string;
}

export type LoyaltyTransactionType = 'earn' | 'redeem' | 'convert_credit' | 'adjust' | 'bonus';

export interface LoyaltyTransaction {
  id: string;
  tenant_id: string;
  customer_id: string;
  customer_name: string;
  tx_type: LoyaltyTransactionType;
  points_delta: number;
  balance_after: number;
  monetary_value: number;
  sale_id?: string;
  sale_number?: string;
  reference_code: string;
  notes?: string;
  user_id: string;
  user_name: string;
  created_at: string;
}

export type StoreType = 'retail' | 'warehouse';

export interface Store {
  id: string;
  tenant_id: string;
  name: string;
  code: string;
  store_type: StoreType;
  phone?: string;
  address?: string;
  city?: string;
  is_default: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface StoreStock {
  id: string;
  tenant_id: string;
  store_id: string;
  product_id: string;
  quantity: number;
  min_stock_threshold: number;
  updated_at: string;
}

export type StockTransferStatus = 'in_transit' | 'received' | 'cancelled';

export interface StockTransfer {
  id: string;
  tenant_id: string;
  transfer_number: string;
  from_store_id: string;
  from_store_name: string;
  to_store_id: string;
  to_store_name: string;
  status: StockTransferStatus;
  total_items: number;
  total_qty: number;
  total_cost_value: number;
  notes?: string;
  created_by: string;
  created_by_name: string;
  received_by?: string;
  received_by_name?: string;
  received_at?: string;
  created_at: string;
  updated_at: string;
}

export interface StockTransferItem {
  id: string;
  tenant_id: string;
  transfer_id: string;
  product_id: string;
  product_name: string;
  sku: string;
  quantity: number;
  unit_cost: number;
  line_cost: number;
}

export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'converted' | 'expired' | 'cancelled';

export interface QuoteItemLine {
  product_id: string;
  product_name: string;
  sku?: string;
  quantity: number;
  unit_price: number;
  unit_cost: number;
  line_total: number;
}

export interface Quote {
  id: string;
  tenant_id: string;
  quote_number: string;
  customer_id?: string;
  customer_name?: string;
  store_id?: string;
  store_name?: string;
  status: QuoteStatus;
  items: QuoteItemLine[];
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  total: number;
  valid_until: string;
  notes?: string;
  converted_sale_id?: string;
  converted_sale_number?: string;
  created_by: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export type SaasInvoiceStatus = 'paid' | 'pending' | 'overdue' | 'cancelled';
export type SaasBillingCycle = 'monthly' | 'annual' | 'setup';

export interface SaasInvoice {
  id: string;
  invoice_number: string;
  tenant_id: string;
  tenant_name: string;
  plan: SubscriptionPlan;
  billing_cycle: SaasBillingCycle;
  amount: number;
  currency: string;
  status: SaasInvoiceStatus;
  payment_method: string;
  payment_reference?: string;
  period_start: string;
  period_end: string;
  paid_at?: string;
  notes?: string;
  issued_by: string;
  created_at: string;
  updated_at: string;
}

export type ApprovalEmailType =
  | 'approval_request'
  | 'approval_active'
  | 'trial_reminder'
  | 'trial_expired'
  | 'trial_under_review'
  | 'trial_decision';
export type EmailDispatchStatus = 'sent' | 'queued' | 'failed';

export interface EmailNotification {
  id: string;
  tenant_id: string;
  notification_type: ApprovalEmailType;
  recipient_email: string;
  subject: string;
  html_body: string;
  text_body: string;
  status: EmailDispatchStatus;
  provider?: string;
  error_message?: string;
  metadata?: Record<string, unknown>;
  sent_at?: string;
  created_at: string;
}

export type EmployeeContractType = 'cdi' | 'cdd' | 'part_time' | 'daily' | 'intern';
export type EmployeePayFrequency = 'monthly' | 'biweekly' | 'weekly' | 'daily';
export type EmployeeStatus = 'active' | 'on_leave' | 'suspended' | 'terminated';

export interface Employee {
  id: string;
  tenant_id: string;
  employee_code: string;
  full_name: string;
  email?: string;
  phone?: string;
  avatar_url?: string;
  job_title: string;
  department: string;
  contract_type: EmployeeContractType;
  hire_date: string;
  base_salary: number;
  pay_frequency: EmployeePayFrequency;
  status: EmployeeStatus;
  store_id?: string;
  store_name?: string;
  linked_user_id?: string;
  emergency_contact_name?: string;
  emergency_contact_phone?: string;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export type AttendanceStatus = 'present' | 'late' | 'absent' | 'leave';

export interface EmployeeAttendance {
  id: string;
  tenant_id: string;
  employee_id: string;
  employee_name: string;
  attendance_date: string;
  status: AttendanceStatus;
  check_in?: string;
  check_out?: string;
  hours_worked?: number;
  notes?: string;
  recorded_by?: string;
  created_at: string;
  updated_at: string;
}

export type LeaveType = 'annual' | 'sick' | 'personal' | 'maternity' | 'unpaid';
export type LeaveStatus = 'pending' | 'approved' | 'rejected';

export interface EmployeeLeave {
  id: string;
  tenant_id: string;
  employee_id: string;
  employee_name: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  days_count: number;
  status: LeaveStatus;
  reason?: string;
  approved_by?: string;
  approved_at?: string;
  created_at: string;
  updated_at: string;
}

export type PayrollStatus = 'draft' | 'paid';
export type PayrollPaymentMethod = 'cash' | 'card' | 'mobile_money' | 'bank_transfer';

export interface EmployeePayroll {
  id: string;
  tenant_id: string;
  payroll_number: string;
  employee_id: string;
  employee_name: string;
  job_title?: string;
  period_month: string;
  base_salary: number;
  bonuses: number;
  deductions: number;
  net_salary: number;
  payment_method: PayrollPaymentMethod;
  status: PayrollStatus;
  paid_at?: string;
  expense_id?: string;
  notes?: string;
  created_by?: string;
  created_at: string;
  updated_at: string;
}

export type AppModuleId =
  | 'dashboard'
  | 'pos'
  | 'sales'
  | 'returns'
  | 'products'
  | 'categories'
  | 'stock'
  | 'promotions'
  | 'customers'
  | 'suppliers'
  | 'purchases'
  | 'treasury'
  | 'mobile_money'
  | 'reports'
  | 'accounting'
  | 'hr'
  | 'users'
  | 'audit'
  | 'settings';

export type ModuleVisibilitySettings = Partial<Record<AppModuleId, boolean>>;

export interface KeyboardShortcutConfig {
  key: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  module: AppModuleId;
  label: string;
}
