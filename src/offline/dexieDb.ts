import Dexie, { type Table } from 'dexie';
import type {
  AuditLog,
  CashRegister,
  CashSession,
  CashTransaction,
  Category,
  Customer,
  EmailNotification,
  Employee,
  EmployeeAttendance,
  EmployeeLeave,
  EmployeePayroll,
  Expense,
  InventoryCount,
  InventoryCountLine,
  LoyaltyTransaction,
  MobileMoneyTransaction,
  NotificationItem,
  Payment,
  Permission,
  Product,
  ProductBarcode,
  Profile,
  Promotion,
  Purchase,
  PurchaseItem,
  Quote,
  Role,
  RolePermission,
  SaasInvoice,
  SaasPlanConfig,
  Sale,
  SaleItem,
  SaleReturn,
  StockBatch,
  StockMovement,
  StockTransfer,
  StockTransferItem,
  Store,
  StoreStock,
  Subscription,
  Supplier,
  SupplierPayment,
  SuspendedCart,
  SyncLog,
  SyncQueueItem,
  Tenant,
  TenantSettings,
  TenantUser,
} from '../types/database';

export class PosTechDatabase extends Dexie {
  tenants!: Table<Tenant, string>;
  tenantSettings!: Table<TenantSettings, string>;
  subscriptions!: Table<Subscription, string>;
  profiles!: Table<Profile, string>;
  tenantUsers!: Table<TenantUser, string>;
  roles!: Table<Role, string>;
  permissions!: Table<Permission, string>;
  rolePermissions!: Table<RolePermission, string>;
  saasPlans!: Table<SaasPlanConfig, string>;
  saasInvoices!: Table<SaasInvoice, string>;
  emailNotifications!: Table<EmailNotification, string>;
  employees!: Table<Employee, string>;
  employeeAttendances!: Table<EmployeeAttendance, string>;
  employeeLeaves!: Table<EmployeeLeave, string>;
  employeePayrolls!: Table<EmployeePayroll, string>;
  categories!: Table<Category, string>;
  products!: Table<Product, string>;
  productBarcodes!: Table<ProductBarcode, string>;
  customers!: Table<Customer, string>;
  suppliers!: Table<Supplier, string>;
  sales!: Table<Sale, string>;
  saleItems!: Table<SaleItem, string>;
  saleReturns!: Table<SaleReturn, string>;
  payments!: Table<Payment, string>;
  promotions!: Table<Promotion, string>;
  purchases!: Table<Purchase, string>;
  purchaseItems!: Table<PurchaseItem, string>;
  stockBatches!: Table<StockBatch, string>;
  inventoryCounts!: Table<InventoryCount, string>;
  inventoryCountLines!: Table<InventoryCountLine, string>;
  stockMovements!: Table<StockMovement, string>;
  supplierPayments!: Table<SupplierPayment, string>;
  loyaltyTransactions!: Table<LoyaltyTransaction, string>;
  stores!: Table<Store, string>;
  storeStocks!: Table<StoreStock, string>;
  stockTransfers!: Table<StockTransfer, string>;
  stockTransferItems!: Table<StockTransferItem, string>;
  quotes!: Table<Quote, string>;
  cashRegisters!: Table<CashRegister, string>;
  cashSessions!: Table<CashSession, string>;
  cashTransactions!: Table<CashTransaction, string>;
  expenses!: Table<Expense, string>;
  mobileMoneyTransactions!: Table<MobileMoneyTransaction, string>;
  notifications!: Table<NotificationItem, string>;
  auditLogs!: Table<AuditLog, string>;
  syncLogs!: Table<SyncLog, string>;
  syncQueue!: Table<SyncQueueItem, string>;
  suspendedCarts!: Table<SuspendedCart, string>;

  constructor() {
    super('pos_tech_offline_db');
    const v1Stores = {
      tenants: 'id, slug, status, license_key',
      tenantSettings: 'id, tenant_id',
      subscriptions: 'id, tenant_id, status, plan',
      profiles: 'id, email',
      tenantUsers: 'id, tenant_id, user_id, [tenant_id+user_id]',
      roles: 'id, code',
      permissions: 'id, code, module',
      rolePermissions: 'id, role_id, permission_id, [role_id+permission_id]',
      categories: 'id, tenant_id, [tenant_id+sort_order]',
      products: 'id, tenant_id, category_id, barcode, sku, [tenant_id+barcode], [tenant_id+category_id]',
      productBarcodes: 'id, tenant_id, product_id, barcode, [tenant_id+barcode]',
      customers: 'id, tenant_id, full_name, phone',
      suppliers: 'id, tenant_id, name',
      sales: 'id, tenant_id, client_op_id, sale_number, customer_id, created_at, synced, [tenant_id+created_at], [tenant_id+client_op_id]',
      saleItems: 'id, tenant_id, sale_id, product_id',
      payments: 'id, tenant_id, sale_id, method',
      purchases: 'id, tenant_id, purchase_number, supplier_id, status, created_at',
      purchaseItems: 'id, tenant_id, purchase_id, product_id',
      stockMovements: 'id, tenant_id, product_id, movement_type, created_at, [tenant_id+created_at]',
      cashRegisters: 'id, tenant_id, status',
      cashTransactions: 'id, tenant_id, register_id, session_id, type, created_at, [tenant_id+created_at]',
      expenses: 'id, tenant_id, category, expense_date, created_at',
      notifications: 'id, tenant_id, is_read, created_at, [tenant_id+created_at]',
      auditLogs: 'id, tenant_id, entity_type, operation_type, created_at, [tenant_id+created_at]',
      syncLogs: 'id, tenant_id, status, created_at, [tenant_id+created_at]',
      syncQueue: 'id, tenant_id, client_op_id, table_name, status, created_at',
      suspendedCarts: 'id, tenant_id, created_at',
    };

    this.version(1).stores(v1Stores);
    this.version(2).stores({
      ...v1Stores,
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
    });
    this.version(3).stores({
      ...v1Stores,
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
      saasPlans: 'id, code, sort_order, is_active',
    });
    this.version(4).stores({
      ...v1Stores,
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
      saasPlans: 'id, code, sort_order, is_active',
      cashSessions: 'id, tenant_id, register_id, session_number, status, opened_at, [tenant_id+opened_at]',
    });
    this.version(5).stores({
      ...v1Stores,
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
      saasPlans: 'id, code, sort_order, is_active',
      cashSessions: 'id, tenant_id, register_id, session_number, status, opened_at, [tenant_id+opened_at]',
      saleReturns: 'id, tenant_id, return_number, sale_id, customer_id, created_at, [tenant_id+created_at]',
      promotions: 'id, tenant_id, promo_type, is_active, start_at, [tenant_id+is_active]',
    });
    this.version(6).stores({
      ...v1Stores,
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
      saasPlans: 'id, code, sort_order, is_active',
      cashSessions: 'id, tenant_id, register_id, session_number, status, opened_at, [tenant_id+opened_at]',
      saleReturns: 'id, tenant_id, return_number, sale_id, customer_id, created_at, [tenant_id+created_at]',
      promotions: 'id, tenant_id, promo_type, is_active, start_at, [tenant_id+is_active]',
      stockBatches: 'id, tenant_id, product_id, batch_number, expiration_date, [tenant_id+product_id]',
      inventoryCounts: 'id, tenant_id, count_number, status, created_at, [tenant_id+created_at]',
      inventoryCountLines: 'id, tenant_id, count_id, product_id',
      supplierPayments: 'id, tenant_id, payment_number, supplier_id, purchase_id, created_at, [tenant_id+supplier_id]',
    });
    this.version(7).stores({
      ...v1Stores,
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
      saasPlans: 'id, code, sort_order, is_active',
      cashSessions: 'id, tenant_id, register_id, session_number, status, opened_at, [tenant_id+opened_at]',
      saleReturns: 'id, tenant_id, return_number, sale_id, customer_id, created_at, [tenant_id+created_at]',
      promotions: 'id, tenant_id, promo_type, is_active, start_at, [tenant_id+is_active]',
      stockBatches: 'id, tenant_id, product_id, batch_number, expiration_date, [tenant_id+product_id]',
      inventoryCounts: 'id, tenant_id, count_number, status, created_at, [tenant_id+created_at]',
      inventoryCountLines: 'id, tenant_id, count_id, product_id',
      supplierPayments: 'id, tenant_id, payment_number, supplier_id, purchase_id, created_at, [tenant_id+supplier_id]',
      loyaltyTransactions: 'id, tenant_id, customer_id, tx_type, created_at, [tenant_id+customer_id]',
      stores: 'id, tenant_id, code, is_default, is_active, [tenant_id+is_active]',
      storeStocks: 'id, tenant_id, store_id, product_id, [tenant_id+store_id], [store_id+product_id]',
      stockTransfers: 'id, tenant_id, transfer_number, from_store_id, to_store_id, status, created_at, [tenant_id+created_at]',
      stockTransferItems: 'id, tenant_id, transfer_id, product_id',
      quotes: 'id, tenant_id, quote_number, customer_id, status, valid_until, created_at, [tenant_id+created_at]',
    });
    this.version(8).stores({
      ...v1Stores,
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
      saasPlans: 'id, code, sort_order, is_active',
      saasInvoices: 'id, invoice_number, tenant_id, status, created_at',
      cashSessions: 'id, tenant_id, register_id, session_number, status, opened_at, [tenant_id+opened_at]',
      saleReturns: 'id, tenant_id, return_number, sale_id, customer_id, created_at, [tenant_id+created_at]',
      promotions: 'id, tenant_id, promo_type, is_active, start_at, [tenant_id+is_active]',
      stockBatches: 'id, tenant_id, product_id, batch_number, expiration_date, [tenant_id+product_id]',
      inventoryCounts: 'id, tenant_id, count_number, status, created_at, [tenant_id+created_at]',
      inventoryCountLines: 'id, tenant_id, count_id, product_id',
      supplierPayments: 'id, tenant_id, payment_number, supplier_id, purchase_id, created_at, [tenant_id+supplier_id]',
      loyaltyTransactions: 'id, tenant_id, customer_id, tx_type, created_at, [tenant_id+customer_id]',
      stores: 'id, tenant_id, code, is_default, is_active, [tenant_id+is_active]',
      storeStocks: 'id, tenant_id, store_id, product_id, [tenant_id+store_id], [store_id+product_id]',
      stockTransfers: 'id, tenant_id, transfer_number, from_store_id, to_store_id, status, created_at, [tenant_id+created_at]',
      stockTransferItems: 'id, tenant_id, transfer_id, product_id',
      quotes: 'id, tenant_id, quote_number, customer_id, status, valid_until, created_at, [tenant_id+created_at]',
    });
    this.version(9).stores({
      ...v1Stores,
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
      saasPlans: 'id, code, sort_order, is_active',
      saasInvoices: 'id, invoice_number, tenant_id, status, created_at',
      emailNotifications: 'id, tenant_id, notification_type, status, created_at',
      cashSessions: 'id, tenant_id, register_id, session_number, status, opened_at, [tenant_id+opened_at]',
      saleReturns: 'id, tenant_id, return_number, sale_id, customer_id, created_at, [tenant_id+created_at]',
      promotions: 'id, tenant_id, promo_type, is_active, start_at, [tenant_id+is_active]',
      stockBatches: 'id, tenant_id, product_id, batch_number, expiration_date, [tenant_id+product_id]',
      inventoryCounts: 'id, tenant_id, count_number, status, created_at, [tenant_id+created_at]',
      inventoryCountLines: 'id, tenant_id, count_id, product_id',
      supplierPayments: 'id, tenant_id, payment_number, supplier_id, purchase_id, created_at, [tenant_id+supplier_id]',
      loyaltyTransactions: 'id, tenant_id, customer_id, tx_type, created_at, [tenant_id+customer_id]',
      stores: 'id, tenant_id, code, is_default, is_active, [tenant_id+is_active]',
      storeStocks: 'id, tenant_id, store_id, product_id, [tenant_id+store_id], [store_id+product_id]',
      stockTransfers: 'id, tenant_id, transfer_number, from_store_id, to_store_id, status, created_at, [tenant_id+created_at]',
      stockTransferItems: 'id, tenant_id, transfer_id, product_id',
      quotes: 'id, tenant_id, quote_number, customer_id, status, valid_until, created_at, [tenant_id+created_at]',
    });
    this.version(10).stores({
      ...v1Stores,
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
      saasPlans: 'id, code, sort_order, is_active',
      saasInvoices: 'id, invoice_number, tenant_id, status, created_at',
      emailNotifications: 'id, tenant_id, notification_type, status, created_at',
      cashSessions: 'id, tenant_id, register_id, session_number, status, opened_at, [tenant_id+opened_at]',
      saleReturns: 'id, tenant_id, return_number, sale_id, customer_id, created_at, [tenant_id+created_at]',
      promotions: 'id, tenant_id, promo_type, is_active, start_at, [tenant_id+is_active]',
      stockBatches: 'id, tenant_id, product_id, batch_number, expiration_date, [tenant_id+product_id]',
      inventoryCounts: 'id, tenant_id, count_number, status, created_at, [tenant_id+created_at]',
      inventoryCountLines: 'id, tenant_id, count_id, product_id',
      supplierPayments: 'id, tenant_id, payment_number, supplier_id, purchase_id, created_at, [tenant_id+supplier_id]',
      loyaltyTransactions: 'id, tenant_id, customer_id, tx_type, created_at, [tenant_id+customer_id]',
      stores: 'id, tenant_id, code, is_default, is_active, [tenant_id+is_active]',
      storeStocks: 'id, tenant_id, store_id, product_id, [tenant_id+store_id], [store_id+product_id]',
      stockTransfers: 'id, tenant_id, transfer_number, from_store_id, to_store_id, status, created_at, [tenant_id+created_at]',
      stockTransferItems: 'id, tenant_id, transfer_id, product_id',
      quotes: 'id, tenant_id, quote_number, customer_id, status, valid_until, created_at, [tenant_id+created_at]',
      employees: 'id, tenant_id, employee_code, status, department, store_id, [tenant_id+status]',
      employeeAttendances: 'id, tenant_id, employee_id, attendance_date, status, [tenant_id+attendance_date], [employee_id+attendance_date]',
      employeeLeaves: 'id, tenant_id, employee_id, status, start_date, [tenant_id+status]',
      employeePayrolls: 'id, tenant_id, employee_id, period_month, status, [tenant_id+period_month]',
    });
    this.version(11).stores({
      ...v1Stores,
      profiles: 'id, email, username',
      mobileMoneyTransactions: 'id, tenant_id, provider, tx_type, created_at, [tenant_id+created_at]',
      saasPlans: 'id, code, sort_order, is_active',
      saasInvoices: 'id, invoice_number, tenant_id, status, created_at',
      emailNotifications: 'id, tenant_id, notification_type, status, created_at',
      cashSessions: 'id, tenant_id, register_id, session_number, status, opened_at, [tenant_id+opened_at]',
      saleReturns: 'id, tenant_id, return_number, sale_id, customer_id, created_at, [tenant_id+created_at]',
      promotions: 'id, tenant_id, promo_type, is_active, start_at, [tenant_id+is_active]',
      stockBatches: 'id, tenant_id, product_id, batch_number, expiration_date, [tenant_id+product_id]',
      inventoryCounts: 'id, tenant_id, count_number, status, created_at, [tenant_id+created_at]',
      inventoryCountLines: 'id, tenant_id, count_id, product_id',
      supplierPayments: 'id, tenant_id, payment_number, supplier_id, purchase_id, created_at, [tenant_id+supplier_id]',
      loyaltyTransactions: 'id, tenant_id, customer_id, tx_type, created_at, [tenant_id+customer_id]',
      stores: 'id, tenant_id, code, is_default, is_active, [tenant_id+is_active]',
      storeStocks: 'id, tenant_id, store_id, product_id, [tenant_id+store_id], [store_id+product_id]',
      stockTransfers: 'id, tenant_id, transfer_number, from_store_id, to_store_id, status, created_at, [tenant_id+created_at]',
      stockTransferItems: 'id, tenant_id, transfer_id, product_id',
      quotes: 'id, tenant_id, quote_number, customer_id, status, valid_until, created_at, [tenant_id+created_at]',
      employees: 'id, tenant_id, employee_code, status, department, store_id, [tenant_id+status]',
      employeeAttendances: 'id, tenant_id, employee_id, attendance_date, status, [tenant_id+attendance_date], [employee_id+attendance_date]',
      employeeLeaves: 'id, tenant_id, employee_id, status, start_date, [tenant_id+status]',
      employeePayrolls: 'id, tenant_id, employee_id, period_month, status, [tenant_id+period_month]',
    });
  }
}

export const db = new PosTechDatabase();
