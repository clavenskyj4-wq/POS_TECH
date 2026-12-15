import { db } from '../offline/dexieDb';
import { getSupabaseClient } from '../database/supabaseClient';

/**
 * Vérifie localement (IndexedDB) puis via la RPC Supabase `verify_tenant_admin_pin`
 * qu'un code PIN administrateur valide est fourni pour autoriser une opération sensible
 * (clôture/ouverture caisse, remboursement important, etc.).
 */
export async function verifyTenantAdminPin(params: {
  tenantId: string;
  enteredPin: string;
  isOnline: boolean;
}): Promise<{ valid: boolean; authorName?: string; error?: string }> {
  const entered = params.enteredPin.trim();
  if (!entered) {
    return { valid: false, error: 'Veuillez saisir le code PIN administrateur.' };
  }

  const [roles, tenantUsers] = await Promise.all([
    db.roles.toArray(),
    db.tenantUsers.where('tenant_id').equals(params.tenantId).toArray(),
  ]);

  const adminRoleIds = new Set(
    roles.filter((r) => r.code === 'super_admin' || r.code === 'tenant_admin').map((r) => r.id)
  );
  const activeAdmins = tenantUsers.filter((tu) => tu.is_active && adminRoleIds.has(tu.role_id));

  const matchedAdmin = activeAdmins.find((tu) => (tu.pin_code || '').trim() === entered);
  if (matchedAdmin) {
    const profile = await db.profiles.get(matchedAdmin.user_id);
    return { valid: true, authorName: profile?.full_name || 'Administrateur' };
  }

  if (params.isOnline) {
    try {
      const supabase = getSupabaseClient();
      if (supabase) {
        const { data } = await supabase.rpc('verify_tenant_admin_pin', {
          p_tenant_id: params.tenantId,
          p_pin: entered,
        });
        if (data === true) {
          return { valid: true, authorName: 'Administrateur (Vérifié serveur)' };
        }
      }
    } catch {
      // ignore offline RPC errors
    }
  }

  const hasConfiguredPin = activeAdmins.some((tu) => Boolean(tu.pin_code && tu.pin_code.trim().length > 0));
  if (!hasConfiguredPin) {
    return {
      valid: false,
      error: "Aucun code PIN administrateur configuré. Définissez-le dans le module Utilisateurs ou Trésorerie.",
    };
  }

  return {
    valid: false,
    error: 'Code PIN administrateur incorrect. Autorisation refusée.',
  };
}
