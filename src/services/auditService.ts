import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { generateUuid } from '../utils/formatters';
import type { AuditLog, AuditOperationType } from '../types/database';

export const AUDIT_OPERATION_LABELS: Record<AuditOperationType, string> = {
  product_create: 'Création produit',
  price_change: 'Modification de prix',
  product_update: 'Modification produit',
  product_delete: 'Suppression produit',
  stock_adjust: 'Mouvement de stock',
  sale_create: 'Vente enregistrée',
  sale_void: 'Annulation de vente',
  sale_refund: 'Remboursement / Retour',
  sale_balance_payment: 'Encaissement solde vente',
  transaction_update: 'Modification transaction',
  user_create: 'Création utilisateur',
  user_update: 'Modification utilisateur',
  employee_create: 'Création dossier employé',
  employee_update: 'Modification dossier employé',
  hr_attendance: 'Pointage / présence RH',
  hr_leave: 'Gestion congé employé',
  hr_payroll: 'Paiement salaire / paie RH',
  permission_change: 'Changement de permission',
  role_change: 'Changement de rôle',
  settings_update: 'Modification paramètres',
  cash_session_open: 'Ouverture session caisse',
  cash_session_close: 'Clôture session caisse',
  cash_movement: 'Mouvement de caisse',
  expense_create: 'Dépense enregistrée',
  promo_create: 'Création promotion',
  promo_update: 'Modification promotion',
  promo_toggle: 'Activation / Pause promotion',
  promo_delete: 'Suppression promotion',
  batch_create: 'Entrée de lot / péremption',
  inventory_count_validate: 'Validation inventaire physique',
  purchase_receive: 'Réception commande fournisseur',
  supplier_payment: 'Règlement fournisseur',
  loyalty_earn: 'Attribution points fidélité',
  loyalty_redeem: 'Utilisation / conversion points fidélité',
  store_create: 'Création magasin / entrepôt',
  transfer_create: 'Création transfert inter-magasins',
  transfer_receive: 'Réception transfert inter-magasins',
  transfer_cancel: 'Annulation transfert inter-magasins',
  quote_create: 'Création devis / proforma',
  quote_convert: 'Conversion devis en vente',
  terminal_lock: 'Verrouillage poste POS',
  cashier_switch: 'Changement de caissier (PIN)',
  backup_export: 'Export sauvegarde JSON',
  saas_invoice: 'Facturation SaaS',
  system_event: 'Événement système',
};

export const AUDIT_ENTITY_LABELS: Record<string, string> = {
  product: 'Produit',
  sale: 'Vente',
  sale_return: 'Retour / Échange',
  promotion: 'Promotion & Tarif',
  stock: 'Stock',
  stock_batch: 'Lot & Péremption',
  inventory_count: 'Inventaire physique',
  purchase: 'Achat',
  supplier: 'Fournisseur',
  user: 'Utilisateur',
  employee: 'Employé (RH)',
  employee_leave: 'Congé employé',
  employee_payroll: 'Bulletin de paie',
  permission: 'Permission RBAC',
  settings: 'Paramètres',
  treasury: 'Trésorerie',
  cash_session: 'Session de caisse',
  expense: 'Dépense',
  customer: 'Client',
  loyalty: 'Fidélité client',
  store: 'Magasin / Entrepôt',
  stock_transfer: 'Transfert inter-magasins',
  quote: 'Devis / Proforma',
  mobile_money: 'MonCash / NatCash',
  saas_invoice: 'Facture SaaS',
  backup: 'Sauvegarde locale',
  sync: 'Synchronisation',
};

export interface BuildAuditParams {
  tenantId: string;
  userId: string;
  userName: string;
  operationType: AuditOperationType;
  action: string;
  entityType: string;
  entityId?: string;
  entityLabel?: string;
  oldValue?: string;
  newValue?: string;
  storeName?: string;
  details?: string;
  severity?: 'info' | 'warning' | 'critical';
  createdAt?: string;
}

export function buildAuditEntry(params: BuildAuditParams): AuditLog {
  return {
    id: generateUuid(),
    tenant_id: params.tenantId,
    user_id: params.userId,
    user_name: params.userName || 'Système',
    operation_type: params.operationType,
    action: params.action,
    entity_type: params.entityType,
    entity_id: params.entityId,
    entity_label: params.entityLabel,
    old_value: params.oldValue,
    new_value: params.newValue,
    store_name: params.storeName || 'Magasin principal',
    details: params.details,
    severity: params.severity || 'info',
    created_at: params.createdAt || new Date().toISOString(),
  };
}

/**
 * Enregistre un événement d'audit immuable (ajout seul) dans IndexedDB
 * et le place en file d'attente de synchronisation Supabase.
 */
export async function recordAuditEvent(params: BuildAuditParams): Promise<AuditLog> {
  const entry = buildAuditEntry(params);
  await db.auditLogs.add(entry);
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: entry.id,
    payload: entry,
  });
  return entry;
}
