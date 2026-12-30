import React, { useState } from 'react';
import { Plus, Shield, UserCheck, History, Pencil, ImagePlus, Trash2, Eye, EyeOff, KeyRound } from 'lucide-react';
import { createClient } from '@supabase/supabase-js';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts, type UserDraft } from '../contexts/DraftContext';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { PhoneInput } from '../components/common/PhoneInput';
import { formatDateTime, generateUuid } from '../utils/formatters';
import { compressImageFileToDataUrl } from '../utils/imageHelper';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import { isValidEmail, isValidPhoneNumber } from '../utils/validators';
import { hashPasswordSecure } from '../utils/passwordHash';
import { isPlatformSuperAdminEmail } from '../utils/superAdminAuth';
import { getSupabaseClient, getSupabaseConfig } from '../database/supabaseClient';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { buildAuditEntry, recordAuditEvent } from '../services/auditService';

const EMPTY_USER_FORM: UserDraft['form'] = {
  full_name: '',
  username: '',
  email: '',
  phone: '',
  role_id: '',
  avatar_url: '',
  pin_code: '',
};

export const UsersPage: React.FC = () => {
  const { activeTenantId, isOnline } = useTenant();
  const { user, hasPermission, isPlatformOwner } = useAuth();
  const { showToast } = useToast();
  const { drafts, setDraft, clearDraft } = useDrafts();

  const [tab, setTab] = useState<'users' | 'permissions' | 'audit'>('users');
  const [formError, setFormError] = useState<string | null>(null);
  const [accountPassword, setAccountPassword] = useState('');
  const [showAccountPassword, setShowAccountPassword] = useState(false);
  const [savingUser, setSavingUser] = useState(false);
  const [toggleTarget, setToggleTarget] = useState<{
    tuId: string;
    name: string;
    current: boolean;
  } | null>(null);

  const userDraft: UserDraft = drafts.user || {
    modalOpen: false,
    editingId: null,
    avatarMode: 'file',
    form: EMPTY_USER_FORM,
  };
  const updateUserForm = (patch: Partial<UserDraft['form']>) => {
    setDraft('user', (prev) => ({
      modalOpen: true,
      editingId: prev?.editingId ?? null,
      avatarMode: prev?.avatarMode ?? 'file',
      form: { ...(prev?.form || EMPTY_USER_FORM), ...patch },
    }));
  };
  const setAvatarMode = (mode: 'file' | 'url') => {
    setDraft('user', (prev) => ({
      modalOpen: prev?.modalOpen ?? true,
      editingId: prev?.editingId ?? null,
      avatarMode: mode,
      form: prev?.form || EMPTY_USER_FORM,
    }));
  };

  const tenantUsers = useLiveQuery(
    () => db.tenantUsers.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const profiles = useLiveQuery(() => db.profiles.toArray(), []) || [];
  const roles = useLiveQuery(() => db.roles.toArray(), []) || [];
  const permissions = useLiveQuery(() => db.permissions.toArray(), []) || [];
  const rolePermissions = useLiveQuery(() => db.rolePermissions.toArray(), []) || [];
  const auditLogs = useLiveQuery(
    () => db.auditLogs.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
    [activeTenantId]
  ) || [];

  const canManage = hasPermission('users.manage');

  const toggleRolePermission = async (roleId: string, permissionId: string) => {
    if (!canManage) {
      showToast('Accès refusé', 'Vous ne pouvez pas modifier les permissions.', 'warning');
      return;
    }
    const existing = rolePermissions.find((rp) => rp.role_id === roleId && rp.permission_id === permissionId);
    const roleObj = roles.find((r) => r.id === roleId);
    const permObj = permissions.find((p) => p.id === permissionId);
    if (existing) {
      await db.rolePermissions.delete(existing.id);
    } else {
      await db.rolePermissions.add({
        id: generateUuid(),
        role_id: roleId,
        permission_id: permissionId,
      });
    }
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'permission_change',
      action: `Permission ${existing ? 'retirée' : 'accordée'} : ${permObj?.code || permissionId} (${roleObj?.name || roleId})`,
      entityType: 'permission',
      entityId: permissionId,
      entityLabel: `${roleObj?.name || roleId} · ${permObj?.code || permissionId}`,
      oldValue: existing ? 'Autorisée' : 'Refusée',
      newValue: existing ? 'Refusée' : 'Autorisée',
      details: permObj?.description,
      severity: 'warning',
    });
    showToast('Permissions mises à jour', 'La matrice RBAC a été actualisée.', 'success');
  };

  const handleSaveUser = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canManage || savingUser) return;
    setFormError(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setFormError(missingErr);
      showToast('Champs obligatoires', missingErr, 'error');
      return;
    }

    const now = new Date().toISOString();
    const form = userDraft.form;
    const cleanName = form.full_name.trim();
    const cleanUsername = (form.username || '').trim();
    const cleanEmail = form.email.trim().toLowerCase();
    const cleanPhone = sanitizePhoneForStorage(form.phone);
    const cleanAvatar = form.avatar_url?.trim() || undefined;
    const cleanPin = form.pin_code?.trim() || undefined;
    const cleanPassword = accountPassword.trim();

    if (cleanUsername) {
      if (cleanUsername.includes('@') || /\s/.test(cleanUsername) || cleanUsername.length < 3) {
        const msg =
          "Le nom d'utilisateur doit contenir au moins 3 caractères, sans espace et sans @.";
        setFormError(msg);
        showToast("Nom d'utilisateur invalide", msg, 'error');
        return;
      }
      const duplicateUsername = profiles.find(
        (p) =>
          p.id !== userDraft.editingId &&
          p.username &&
          p.username.trim().toLowerCase() === cleanUsername.toLowerCase()
      );
      if (duplicateUsername) {
        const msg = "Ce nom d'utilisateur est déjà utilisé par un autre compte.";
        setFormError(msg);
        showToast("Nom d'utilisateur indisponible", msg, 'error');
        return;
      }
    }

    if (!isValidEmail(cleanEmail)) {
      const msg = 'Veuillez saisir une adresse e-mail valide.';
      setFormError(msg);
      showToast('Email invalide', msg, 'error');
      return;
    }

    if (cleanPhone && !isValidPhoneNumber(cleanPhone)) {
      const msg = 'Numéro de téléphone invalide (7 à 15 chiffres uniquement, aucun texte).';
      setFormError(msg);
      showToast('Téléphone invalide', msg, 'error');
      return;
    }

    if (cleanPin && (!/^\d{4,12}$/.test(cleanPin))) {
      const msg = 'Le code PIN doit contenir uniquement entre 4 et 12 chiffres.';
      setFormError(msg);
      showToast('Code PIN invalide', msg, 'error');
      return;
    }

    if (isPlatformSuperAdminEmail(cleanEmail) && !isPlatformOwner) {
      const msg = 'Cette adresse e-mail réservée ne peut pas être modifiée.';
      setFormError(msg);
      return;
    }

    const roleId = form.role_id || roles.find((r) => r.code === 'cashier')?.id || roles[0]?.id;
    const selectedRole = roles.find((r) => r.id === roleId);
    if (!roleId || (selectedRole?.code === 'super_admin' && !isPlatformOwner)) {
      setFormError('Veuillez sélectionner un rôle autorisé (*).');
      return;
    }

    setSavingUser(true);
    try {
      if (userDraft.editingId) {
        if (cleanPassword.length > 0 && cleanPassword.length < 6) {
          const msg = 'Le nouveau mot de passe doit contenir au moins 6 caractères.';
          setFormError(msg);
          showToast('Mot de passe trop court', msg, 'error');
          return;
        }

        const targetProfile = await db.profiles.get(userDraft.editingId);
        const targetTu = tenantUsers.find((t) => t.user_id === userDraft.editingId);
        const nextPasswordHash = cleanPassword ? await hashPasswordSecure(cleanPassword) : undefined;
        const oldRoleName = roles.find((r) => r.id === targetTu?.role_id)?.name || '—';
        const newRoleName = selectedRole?.name || '—';
        const roleChanged = Boolean(targetTu && targetTu.role_id !== roleId);

        let remoteSyncNote: string | null = null;
        if (isOnline) {
          const supabase = getSupabaseClient();
          const { data: sess } = supabase ? await supabase.auth.getSession() : { data: { session: null } };
          if (supabase && sess.session?.user) {
            let rpcRes = await supabase.rpc('tenant_update_user_account', {
              p_tenant_id: activeTenantId,
              p_user_id: userDraft.editingId,
              p_full_name: cleanName,
              p_phone: cleanPhone || null,
              p_role_id: roleId,
              p_pin_code: cleanPin || null,
              p_avatar_url: cleanAvatar ?? '',
              p_new_password: cleanPassword || null,
              p_username: cleanUsername,
            });
            if (
              rpcRes.error &&
              (rpcRes.error.message?.includes('does not exist') ||
                rpcRes.error.message?.includes('Could not find the function') ||
                rpcRes.error.code === 'PGRST202' ||
                rpcRes.error.code === '42883')
            ) {
              // Fallback vers l'ancienne signature à 8 paramètres (migration 022) si la 026 n'est pas encore appliquée
              rpcRes = await supabase.rpc('tenant_update_user_account', {
                p_tenant_id: activeTenantId,
                p_user_id: userDraft.editingId,
                p_full_name: cleanName,
                p_phone: cleanPhone || null,
                p_role_id: roleId,
                p_pin_code: cleanPin || null,
                p_avatar_url: cleanAvatar ?? '',
                p_new_password: cleanPassword || null,
              });
              if (!rpcRes.error && cleanUsername) {
                remoteSyncNote =
                  "Profil mis à jour. Exécutez la migration 026 dans Supabase pour synchroniser le nom d'utilisateur.";
              }
            }
            if (rpcRes.error) {
              const errMsg = rpcRes.error.message || '';
              if (
                errMsg.includes('does not exist') ||
                errMsg.includes('Could not find the function') ||
                rpcRes.error.code === 'PGRST202'
              ) {
                if (targetTu && (cleanPin || targetTu.role_id !== roleId)) {
                  const supaPatch: Record<string, string> = {};
                  if (targetTu.role_id !== roleId) supaPatch.role_id = roleId;
                  if (cleanPin) supaPatch.pin_code = cleanPin;
                  await supabase.from('tenant_users').update(supaPatch).eq('id', targetTu.id);
                }
                if (cleanPassword) {
                  remoteSyncNote =
                    'Mot de passe enregistré localement. Exécutez les migrations 022 et 026 dans Supabase pour synchroniser le changement de mot de passe.';
                }
              } else {
                throw new Error(errMsg);
              }
            }
          }
        }

        const editAudit = buildAuditEntry({
          tenantId: activeTenantId,
          userId: user?.id || '',
          userName: user?.full_name || 'Admin',
          operationType: roleChanged ? 'role_change' : 'user_update',
          action: roleChanged
            ? `Changement rôle & profil : ${cleanName}`
            : `Profil utilisateur modifié : ${cleanName}`,
          entityType: 'user',
          entityId: userDraft.editingId,
          entityLabel: `${cleanName} (${cleanEmail})`,
          oldValue: `${targetProfile?.full_name || ''} · Rôle : ${oldRoleName}`,
          newValue: `${cleanName}${cleanUsername ? ` (@${cleanUsername})` : ''} · Rôle : ${newRoleName}${cleanPin ? ' · PIN mis à jour' : ''}${cleanPassword ? ' · Mot de passe mis à jour' : ''}`,
          severity: roleChanged || Boolean(cleanPin) || Boolean(cleanPassword) ? 'warning' : 'info',
          createdAt: now,
        });

        await db.transaction('rw', [db.profiles, db.tenantUsers, db.auditLogs], async () => {
          if (targetProfile) {
            await db.profiles.put({
              ...targetProfile,
              full_name: cleanName,
              username: cleanUsername || undefined,
              email: cleanEmail,
              phone: cleanPhone,
              avatar_url: cleanAvatar,
              local_password_hash: nextPasswordHash || targetProfile.local_password_hash,
              updated_at: now,
            });
          }
          if (targetTu) {
            const tuUpdate: { role_id?: string; pin_code?: string } = {};
            if (targetTu.role_id !== roleId) tuUpdate.role_id = roleId;
            if (cleanPin) tuUpdate.pin_code = cleanPin;
            if (Object.keys(tuUpdate).length > 0) {
              await db.tenantUsers.update(targetTu.id, tuUpdate);
            }
          }
          await db.auditLogs.add(editAudit);
        });

        await enqueueSyncOperation({
          tenantId: activeTenantId,
          tableName: 'audit_logs',
          operation: 'upsert',
          recordId: editAudit.id,
          payload: editAudit,
        });

        setAccountPassword('');
        setShowAccountPassword(false);
        clearDraft('user');
        showToast(
          'Profil mis à jour',
          remoteSyncNote || 'Les informations et accès du collaborateur ont été enregistrés.',
          remoteSyncNote ? 'warning' : 'success'
        );
        return;
      }

      // Création d'un nouveau compte utilisateur d'entreprise (mot de passe requis)
      if (cleanPassword.length < 6) {
        const msg = 'Veuillez définir un mot de passe d’au moins 6 caractères pour ce compte.';
        setFormError(msg);
        showToast('Mot de passe requis', msg, 'error');
        return;
      }

      const passwordHash = await hashPasswordSecure(cleanPassword);
      let userId = generateUuid();
      let tenantUserId = generateUuid();
      let remoteProvisioned = false;
      let remoteWarning: string | null = null;

      if (isOnline) {
        const supabase = getSupabaseClient();
        const supaCfg = getSupabaseConfig();
        const { data: sess } = supabase ? await supabase.auth.getSession() : { data: { session: null } };

        if (supabase && sess.session?.user) {
          let rpcRes = await supabase.rpc('tenant_create_user_account', {
            p_tenant_id: activeTenantId,
            p_full_name: cleanName,
            p_email: cleanEmail,
            p_password: cleanPassword,
            p_phone: cleanPhone || null,
            p_role_id: roleId,
            p_pin_code: cleanPin || null,
            p_avatar_url: cleanAvatar || null,
            p_username: cleanUsername || null,
          });

          if (
            rpcRes.error &&
            (rpcRes.error.message?.includes('does not exist') ||
              rpcRes.error.message?.includes('Could not find the function') ||
              rpcRes.error.code === 'PGRST202' ||
              rpcRes.error.code === '42883')
          ) {
            // Fallback vers la signature à 8 paramètres (migration 022) si la 026 n'est pas encore appliquée
            rpcRes = await supabase.rpc('tenant_create_user_account', {
              p_tenant_id: activeTenantId,
              p_full_name: cleanName,
              p_email: cleanEmail,
              p_password: cleanPassword,
              p_phone: cleanPhone || null,
              p_role_id: roleId,
              p_pin_code: cleanPin || null,
              p_avatar_url: cleanAvatar || null,
            });
            if (!rpcRes.error && cleanUsername) {
              remoteWarning =
                "Compte créé sur Supabase. Exécutez la migration 026 dans Supabase pour activer la connexion par nom d'utilisateur.";
            }
          }

          if (!rpcRes.error && rpcRes.data) {
            const payload = rpcRes.data as { user_id?: string; tenant_user_id?: string };
            if (payload.user_id) userId = payload.user_id;
            if (payload.tenant_user_id) tenantUserId = payload.tenant_user_id;
            remoteProvisioned = true;
          } else if (rpcRes.error) {
            const errMsg = rpcRes.error.message || '';
            const isMissingRpc =
              errMsg.includes('does not exist') ||
              errMsg.includes('Could not find the function') ||
              rpcRes.error.code === 'PGRST202' ||
              rpcRes.error.code === '42883';

            if (!isMissingRpc) {
              throw new Error(errMsg);
            }

            // Fallback si la migration 022 n'a pas encore été exécutée dans Supabase
            if (supaCfg) {
              const ephemeralClient = createClient(supaCfg.url, supaCfg.anonKey, {
                auth: {
                  persistSession: false,
                  autoRefreshToken: false,
                  detectSessionInUrl: false,
                },
              });
              const { data: signUpData, error: signUpErr } = await ephemeralClient.auth.signUp({
                email: cleanEmail,
                password: cleanPassword,
                options: { data: { full_name: cleanName } },
              });
              if (signUpErr) {
                throw new Error(signUpErr.message);
              }
              if (signUpData.user?.id) {
                userId = signUpData.user.id;
                const { data: tuUpsert, error: tuErr } = await supabase
                  .from('tenant_users')
                  .upsert(
                    {
                      id: tenantUserId,
                      tenant_id: activeTenantId,
                      user_id: userId,
                      role_id: roleId,
                      is_active: true,
                      pin_code: cleanPin || null,
                    },
                    { onConflict: 'tenant_id,user_id' }
                  )
                  .select('id')
                  .maybeSingle();
                if (tuErr) {
                  throw new Error(tuErr.message);
                }
                if (tuUpsert?.id) tenantUserId = tuUpsert.id;
                remoteProvisioned = true;
                if (!signUpData.session) {
                  remoteWarning =
                    'Compte créé sur Supabase. Si la confirmation par e-mail est activée, exécutez la migration 022 dans Supabase pour activer les comptes instantanément.';
                }
              }
            }
          }
        }
      }

      if (!remoteProvisioned) {
        const existingLocal = profiles.find((p) => p.email.trim().toLowerCase() === cleanEmail);
        if (existingLocal) {
          const alreadyInTenant = tenantUsers.some((tu) => tu.user_id === existingLocal.id);
          if (alreadyInTenant) {
            throw new Error('Un utilisateur avec cette adresse e-mail existe déjà dans cette entreprise.');
          }
          userId = existingLocal.id;
        }
      }

      const assignedRoleName = selectedRole?.name || roleId;
      const createAudit = buildAuditEntry({
        tenantId: activeTenantId,
        userId: user?.id || '',
        userName: user?.full_name || 'Admin',
        operationType: 'user_create',
        action: `Nouvel utilisateur : ${cleanName}`,
        entityType: 'user',
        entityId: userId,
        entityLabel: `${cleanName} (${cleanEmail})`,
        newValue: `Rôle : ${assignedRoleName}`,
        severity: 'info',
        createdAt: now,
      });

      const existingProfileRecord = await db.profiles.get(userId);
      const existingTuRecord = await db.tenantUsers
        .where('[tenant_id+user_id]')
        .equals([activeTenantId, userId])
        .first();

      await db.transaction('rw', [db.profiles, db.tenantUsers, db.auditLogs], async () => {
        await db.profiles.put({
          id: userId,
          full_name: cleanName,
          username: cleanUsername || existingProfileRecord?.username,
          email: cleanEmail,
          phone: cleanPhone,
          avatar_url: cleanAvatar,
          local_password_hash: passwordHash,
          is_platform_super_admin: isPlatformSuperAdminEmail(cleanEmail),
          created_at: existingProfileRecord?.created_at || now,
          updated_at: now,
        });
        await db.tenantUsers.put({
          id: existingTuRecord?.id || tenantUserId,
          tenant_id: activeTenantId,
          user_id: userId,
          role_id: roleId,
          is_active: true,
          pin_code: cleanPin,
          created_at: existingTuRecord?.created_at || now,
        });
        await db.auditLogs.add(createAudit);
      });

      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'audit_logs',
        operation: 'upsert',
        recordId: createAudit.id,
        payload: createAudit,
      });

      setAccountPassword('');
      setShowAccountPassword(false);
      clearDraft('user');
      showToast(
        'Compte utilisateur créé',
        remoteWarning ||
          (remoteProvisioned
            ? `${cleanName} peut maintenant se connecter à votre entreprise avec son e-mail${cleanUsername ? ` ou son identifiant « ${cleanUsername} »` : ''} et son mot de passe.`
            : `${cleanName} a été ajouté localement avec son mot de passe pour cette entreprise.`),
        remoteWarning ? 'warning' : 'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Impossible d'enregistrer l'utilisateur.";
      setFormError(msg);
      showToast('Erreur utilisateur', msg, 'error');
    } finally {
      setSavingUser(false);
    }
  };

  const handleChangeUserRole = async (tuId: string, roleId: string) => {
    if (!canManage) return;
    const targetTu = tenantUsers.find((t) => t.id === tuId);
    const targetProf = targetTu ? profiles.find((p) => p.id === targetTu.user_id) : undefined;
    if (isPlatformSuperAdminEmail(targetProf?.email) && !isPlatformOwner) {
      showToast('Accès refusé', 'Le rôle du Super Admin est protégé.', 'error');
      return;
    }
    const nextRole = roles.find((r) => r.id === roleId);
    if (nextRole?.code === 'super_admin' && !isPlatformOwner) {
      showToast('Accès refusé', 'Rôle Super Admin réservé.', 'error');
      return;
    }
    const oldRoleName = roles.find((r) => r.id === targetTu?.role_id)?.name || '—';
    const newRoleName = nextRole?.name || '—';
    await db.tenantUsers.update(tuId, { role_id: roleId });
    if (isOnline) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          await supabase.from('tenant_users').update({ role_id: roleId }).eq('id', tuId);
        }
      } catch {
        // ignore offline/remote errors
      }
    }
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'role_change',
      action: `Rôle modifié : ${targetProf?.full_name || 'Utilisateur'}`,
      entityType: 'user',
      entityId: targetTu?.user_id || tuId,
      entityLabel: targetProf?.full_name || targetProf?.email || tuId,
      oldValue: oldRoleName,
      newValue: newRoleName,
      severity: 'warning',
    });
    showToast('Rôle modifié', 'Les droits d’accès ont été mis à jour.', 'success');
  };

  const handleToggleUserStatus = async (tuId: string, current: boolean) => {
    if (!canManage) return;
    const targetTu = tenantUsers.find((t) => t.id === tuId);
    const targetProf = targetTu ? profiles.find((p) => p.id === targetTu.user_id) : undefined;
    if (isPlatformSuperAdminEmail(targetProf?.email) && current) {
      showToast('Accès refusé', 'Impossible de désactiver le compte Super Admin.', 'error');
      return;
    }
    await db.tenantUsers.update(tuId, { is_active: !current });
    if (isOnline) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          await supabase.from('tenant_users').update({ is_active: !current }).eq('id', tuId);
        }
      } catch {
        // ignore offline/remote errors
      }
    }
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'user_update',
      action: `${!current ? 'Activation' : 'Suspension'} utilisateur : ${targetProf?.full_name || 'Utilisateur'}`,
      entityType: 'user',
      entityId: targetTu?.user_id || tuId,
      entityLabel: targetProf?.full_name || tuId,
      oldValue: current ? 'Actif' : 'Suspendu',
      newValue: !current ? 'Actif' : 'Suspendu',
      severity: 'warning',
    });
    showToast(!current ? 'Compte activé' : 'Compte suspendu', 'Statut utilisateur mis à jour.', 'info');
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Utilisateurs & Contrôle d'Accès (RBAC)</h1>
          <p className="text-sm text-slate-500">
            Gérez les membres de l'entreprise, les 6 rôles et la matrice de permissions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex bg-white p-1 rounded-xl border border-slate-200">
            {[
              { id: 'users', label: 'Équipe', icon: UserCheck, title: 'Afficher la liste des utilisateurs et rôles' },
              { id: 'permissions', label: 'Permissions RBAC', icon: Shield, title: 'Configurer la matrice des droits par rôle' },
              { id: 'audit', label: 'Journal Audit', icon: History, title: "Consulter l'historique des actions utilisateurs" },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id as typeof tab)}
                  title={t.title}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    tab === t.id ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          {canManage && tab === 'users' && (
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setAccountPassword('');
                setShowAccountPassword(false);
                const defaultCashierRoleId =
                  roles.find((r) => r.code === 'cashier')?.id || roles[0]?.id || '';
                if (drafts.user && (drafts.user.form.full_name || drafts.user.form.email)) {
                  setDraft('user', (prev) => ({
                    modalOpen: true,
                    form: prev?.form || { ...EMPTY_USER_FORM, role_id: defaultCashierRoleId },
                  }));
                  return;
                }
                setDraft('user', {
                  modalOpen: true,
                  form: { ...EMPTY_USER_FORM, role_id: defaultCashierRoleId },
                });
              }}
              title="Créer et rattacher un nouveau collaborateur à l'entreprise"
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              <Plus className="w-4 h-4" /> Ajouter un utilisateur
            </button>
          )}
        </div>
      </div>

      {tab === 'users' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                <tr>
                  <th className="py-3 px-4">Collaborateur</th>
                  <th className="py-3 px-4">Email</th>
                  <th className="py-3 px-4">Rôle attribué</th>
                  <th className="py-3 px-4">Statut</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tenantUsers.map((tu) => {
                  const prof = profiles.find((p) => p.id === tu.user_id);
                  return (
                    <tr key={tu.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-bold text-[#071F49]">
                        <div className="flex items-center gap-3">
                          {prof?.avatar_url ? (
                            <img
                              src={prof.avatar_url}
                              alt={prof.full_name}
                              className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-full bg-[#0875F9]/15 text-[#0875F9] font-bold text-xs flex items-center justify-center shrink-0">
                              {(prof?.full_name || 'U').slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="truncate">{prof?.full_name || 'Utilisateur'}</p>
                            <div className="flex items-center gap-2 flex-wrap">
                              {prof?.username && (
                                <span className="text-[11px] font-semibold text-[#0875F9]">
                                  @{prof.username}
                                </span>
                              )}
                              {prof?.phone && (
                                <span className="text-[11px] font-normal text-slate-400">
                                  {prof.phone}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-600">{prof?.email}</td>
                      <td className="py-3 px-4">
                        <select
                          disabled={!canManage}
                          value={tu.role_id}
                          onChange={(e) => handleChangeUserRole(tu.id, e.target.value)}
                          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold bg-white"
                        >
                          {roles
                            .filter((r) => r.code !== 'super_admin' || (isPlatformOwner && r.id === tu.role_id))
                            .map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                        </select>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`px-2 py-0.5 rounded-md font-bold ${
                              tu.is_active ? 'bg-emerald-50 text-[#10B981]' : 'bg-red-50 text-[#EF4444]'
                            }`}
                          >
                            {tu.is_active ? 'Actif' : 'Suspendu'}
                          </span>
                          {tu.pin_code && (
                            <span className="px-1.5 py-0.5 rounded-md bg-blue-50 text-[#0875F9] text-[10px] font-bold">
                              PIN actif
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right space-x-3">
                        {canManage && prof && (
                          <button
                            type="button"
                            onClick={() => {
                              setFormError(null);
                              setAccountPassword('');
                              setShowAccountPassword(false);
                              setDraft('user', {
                                modalOpen: true,
                                editingId: prof.id,
                                avatarMode: prof.avatar_url && !prof.avatar_url.startsWith('data:') ? 'url' : 'file',
                                form: {
                                  full_name: prof.full_name || '',
                                  username: prof.username || '',
                                  email: prof.email || '',
                                  phone: prof.phone || '',
                                  role_id: tu.role_id || '',
                                  avatar_url: prof.avatar_url || '',
                                  pin_code: '',
                                },
                              });
                            }}
                            title={`Modifier le profil et les droits de ${prof.full_name}`}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[#0875F9] hover:underline"
                          >
                            <Pencil className="w-3.5 h-3.5" /> Modifier
                          </button>
                        )}
                        {canManage && (
                          <button
                            type="button"
                            onClick={() =>
                              setToggleTarget({
                                tuId: tu.id,
                                name: prof?.full_name || 'cet utilisateur',
                                current: tu.is_active,
                              })
                            }
                            title={
                              tu.is_active
                                ? `Suspendre l'accès de ${prof?.full_name || 'cet utilisateur'}`
                                : `Réactiver l'accès de ${prof?.full_name || 'cet utilisateur'}`
                            }
                            className={`text-xs font-semibold hover:underline ${
                              tu.is_active ? 'text-[#EF4444]' : 'text-[#10B981]'
                            }`}
                          >
                            {tu.is_active ? 'Désactiver' : 'Activer'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'permissions' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                <tr>
                  <th className="py-3 px-4">Permission</th>
                  {roles
                    .filter((r) => r.code !== 'super_admin' || isPlatformOwner)
                    .map((r) => (
                      <th key={r.id} className="py-3 px-3 text-center whitespace-nowrap">
                        {r.name}
                      </th>
                    ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {permissions.map((perm) => (
                  <tr key={perm.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4">
                      <p className="font-bold text-[#071F49]">{perm.description}</p>
                      <p className="text-[10px] font-mono text-slate-400">
                        {perm.module} · {perm.code}
                      </p>
                    </td>
                    {roles
                      .filter((r) => r.code !== 'super_admin' || isPlatformOwner)
                      .map((role) => {
                        const has = rolePermissions.some(
                          (rp) => rp.role_id === role.id && rp.permission_id === perm.id
                        );
                        return (
                          <td key={role.id} className="py-2.5 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={has}
                              disabled={!canManage || role.code === 'super_admin'}
                              onChange={() => toggleRolePermission(role.id, perm.id)}
                              className="w-4 h-4 accent-[#0875F9] cursor-pointer"
                            />
                          </td>
                        );
                      })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                <tr>
                  <th className="py-3 px-4">Horodatage</th>
                  <th className="py-3 px-4">Utilisateur</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Détails</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2.5 px-4 text-slate-500 tabular-nums">{formatDateTime(log.created_at)}</td>
                    <td className="py-2.5 px-4 font-semibold text-[#071F49]">{log.user_name}</td>
                    <td className="py-2.5 px-4 font-bold text-[#071F49]">{log.action}</td>
                    <td className="py-2.5 px-4 text-slate-500">{log.details || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal
        isOpen={userDraft.modalOpen}
        onClose={() => {
          setFormError(null);
          setAccountPassword('');
          setShowAccountPassword(false);
          clearDraft('user');
        }}
        title={userDraft.editingId ? 'Modifier le profil utilisateur' : 'Nouvel utilisateur'}
        size="sm"
        closeOnBackdrop={false}
      >
        <form onSubmit={handleSaveUser} noValidate className="space-y-3.5">
          <p className="text-[11px] text-slate-500">
            Les champs marqués d&apos;un <RequiredMark /> sont obligatoires.
          </p>
          {/* Avatar Uploader */}
          <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
            <div className="w-14 h-14 rounded-full bg-white border border-slate-200 overflow-hidden flex items-center justify-center shrink-0">
              {userDraft.form.avatar_url ? (
                <img
                  src={userDraft.form.avatar_url}
                  alt={userDraft.form.full_name || 'Avatar'}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-sm font-bold text-[#0875F9]">
                  {(userDraft.form.full_name || 'U').slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-[#071F49]">Photo de profil</span>
                <div className="flex bg-white p-0.5 rounded-md border border-slate-200 text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setAvatarMode('file')}
                    title="Importer une photo depuis votre appareil"
                    className={`px-2 py-0.5 rounded ${
                      (userDraft.avatarMode || 'file') === 'file' ? 'bg-[#0875F9] text-white' : 'text-slate-500'
                    }`}
                  >
                    Fichier
                  </button>
                  <button
                    type="button"
                    onClick={() => setAvatarMode('url')}
                    title="Indiquer un lien URL vers une image en ligne"
                    className={`px-2 py-0.5 rounded ${
                      userDraft.avatarMode === 'url' ? 'bg-[#0875F9] text-white' : 'text-slate-500'
                    }`}
                  >
                    URL
                  </button>
                </div>
              </div>
              {(userDraft.avatarMode || 'file') === 'file' ? (
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-[11px] font-semibold text-[#071F49] cursor-pointer hover:border-[#0875F9]">
                    <ImagePlus className="w-3.5 h-3.5 text-[#0875F9]" />
                    Importer
                    <input
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          const dataUrl = await compressImageFileToDataUrl(file, {
                            maxDim: 256,
                            preferPng: false,
                          });
                          updateUserForm({ avatar_url: dataUrl });
                        } catch (err) {
                          showToast('Erreur image', err instanceof Error ? err.message : 'Image invalide', 'error');
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                  {userDraft.form.avatar_url && (
                    <button
                      type="button"
                      onClick={() => updateUserForm({ avatar_url: '' })}
                      className="p-1.5 rounded-lg border border-red-200 text-[#EF4444] hover:bg-red-50"
                      title="Retirer la photo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ) : (
                <input
                  type="url"
                  placeholder="https://.../avatar.jpg"
                  value={userDraft.form.avatar_url?.startsWith('data:') ? '' : userDraft.form.avatar_url || ''}
                  onChange={(e) => updateUserForm({ avatar_url: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                />
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Nom complet <RequiredMark />
            </label>
            <input
              type="text"
              required
              value={userDraft.form.full_name}
              onChange={(e) => updateUserForm({ full_name: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Nom d&apos;utilisateur (connexion)
            </label>
            <input
              type="text"
              autoComplete="username"
              placeholder="Ex : caissier.marc (optionnel)"
              value={userDraft.form.username || ''}
              onChange={(e) =>
                updateUserForm({ username: e.target.value.replace(/\s+/g, '') })
              }
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <p className="text-[11px] text-slate-400 mt-1">
              Permet à l&apos;utilisateur de se connecter avec ce pseudo à la place de son e-mail.
            </p>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Email <RequiredMark />
            </label>
            <input
              type="email"
              required
              readOnly={Boolean(userDraft.editingId)}
              value={userDraft.form.email}
              onChange={(e) => updateUserForm({ email: e.target.value })}
              className={`w-full rounded-xl border border-slate-300 px-3 py-2 text-sm ${
                userDraft.editingId ? 'bg-slate-50 text-slate-500 cursor-not-allowed' : ''
              }`}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              {userDraft.editingId ? (
                'Nouveau mot de passe de connexion (optionnel)'
              ) : (
                <>
                  Mot de passe de connexion <RequiredMark />
                </>
              )}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type={showAccountPassword ? 'text' : 'password'}
                required={!userDraft.editingId}
                minLength={6}
                autoComplete="new-password"
                placeholder={
                  userDraft.editingId
                    ? 'Laisser vide pour conserver le mot de passe actuel'
                    : 'Minimum 6 caractères'
                }
                value={accountPassword}
                onChange={(e) => setAccountPassword(e.target.value)}
                className="w-full rounded-xl border border-slate-300 pl-9 pr-10 py-2 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowAccountPassword((v) => !v)}
                aria-label={showAccountPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-[#071F49]"
              >
                {showAccountPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Permet à ce collaborateur de se connecter sur <span className="font-semibold">/connexion</span> avec son compte entreprise.
            </p>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
            <PhoneInput
              value={userDraft.form.phone}
              onChange={(phone) => updateUserForm({ phone })}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Rôle <RequiredMark />
            </label>
            <select
              required
              value={userDraft.form.role_id}
              onChange={(e) => updateUserForm({ role_id: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            >
              {roles
                .filter((r) => r.code !== 'super_admin' || r.id === userDraft.form.role_id)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Code PIN personnel (Verrouillage POS, Caissier, Clôture Admin)
            </label>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]{4,12}"
              maxLength={12}
              placeholder={
                userDraft.editingId
                  ? 'Laisser vide pour conserver le PIN actuel'
                  : 'Ex : 4 à 8 chiffres'
              }
              value={userDraft.form.pin_code || ''}
              onChange={(e) => updateUserForm({ pin_code: e.target.value.replace(/\D/g, '') })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
            />
          </div>
          {formError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {formError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setAccountPassword('');
                setShowAccountPassword(false);
                clearDraft('user');
              }}
              title="Fermer sans enregistrer les modifications"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Fermer
            </button>
            <button
              type="submit"
              disabled={savingUser}
              title={userDraft.editingId ? 'Enregistrer les modifications du collaborateur' : 'Créer et activer ce compte utilisateur'}
              className="px-4 py-2 rounded-xl bg-[#0875F9] disabled:opacity-60 text-white text-xs font-bold"
            >
              {savingUser
                ? 'Enregistrement...'
                : userDraft.editingId
                  ? 'Enregistrer'
                  : "Créer l'utilisateur"}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        isOpen={Boolean(toggleTarget)}
        onClose={() => setToggleTarget(null)}
        onConfirm={async () => {
          if (!toggleTarget) return;
          await handleToggleUserStatus(toggleTarget.tuId, toggleTarget.current);
          setToggleTarget(null);
        }}
        severity={toggleTarget?.current ? 'danger' : 'info'}
        title={toggleTarget?.current ? "Désactiver l'utilisateur" : "Activer l'utilisateur"}
        message={
          toggleTarget?.current
            ? `Voulez-vous suspendre l'accès de « ${toggleTarget?.name} » ?`
            : `Voulez-vous réactiver l'accès de « ${toggleTarget?.name} » ?`
        }
        confirmLabel={toggleTarget?.current ? 'Désactiver' : 'Activer'}
      />
    </div>
  );
};
