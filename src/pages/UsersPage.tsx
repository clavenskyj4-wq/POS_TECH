import React, { useState } from 'react';
import { Plus, Shield, UserCheck, History, Pencil, ImagePlus, Trash2 } from 'lucide-react';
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
import { getSupabaseClient } from '../database/supabaseClient';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { buildAuditEntry, recordAuditEvent } from '../services/auditService';

const EMPTY_USER_FORM: UserDraft['form'] = {
  full_name: '',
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
    if (!canManage) return;
    setFormError(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setFormError(missingErr);
      showToast('Champs obligatoires', missingErr, 'error');
      return;
    }
    const now = new Date().toISOString();
    const form = userDraft.form;
    const roleId = form.role_id || roles.find((r) => r.code === 'cashier')?.id || roles[0]?.id;
    if (!roleId) {
      setFormError('Veuillez sélectionner un rôle obligatoire (*).');
      return;
    }

    if (userDraft.editingId) {
      const targetProfile = await db.profiles.get(userDraft.editingId);
      const targetTu = tenantUsers.find((t) => t.user_id === userDraft.editingId);
      const nextPin = form.pin_code?.trim();
      const oldRoleName = roles.find((r) => r.id === targetTu?.role_id)?.name || '—';
      const newRoleName = roles.find((r) => r.id === roleId)?.name || '—';
      const roleChanged = Boolean(targetTu && targetTu.role_id !== roleId);

      const editAudit = buildAuditEntry({
        tenantId: activeTenantId,
        userId: user?.id || '',
        userName: user?.full_name || 'Admin',
        operationType: roleChanged ? 'role_change' : 'user_update',
        action: roleChanged
          ? `Changement rôle & profil : ${form.full_name}`
          : `Profil utilisateur modifié : ${form.full_name}`,
        entityType: 'user',
        entityId: userDraft.editingId,
        entityLabel: `${form.full_name.trim()} (${form.email.trim().toLowerCase()})`,
        oldValue: `${targetProfile?.full_name || ''} · Rôle : ${oldRoleName}`,
        newValue: `${form.full_name.trim()} · Rôle : ${newRoleName}${nextPin ? ' · PIN mis à jour' : ''}`,
        severity: roleChanged || Boolean(nextPin) ? 'warning' : 'info',
        createdAt: now,
      });

      await db.transaction('rw', [db.profiles, db.tenantUsers, db.auditLogs], async () => {
        if (targetProfile) {
          await db.profiles.put({
            ...targetProfile,
            full_name: form.full_name.trim(),
            email: form.email.trim().toLowerCase(),
            phone: sanitizePhoneForStorage(form.phone),
            avatar_url: form.avatar_url?.trim() || undefined,
            updated_at: now,
          });
        }
        if (targetTu) {
          const tuUpdate: { role_id?: string; pin_code?: string } = {};
          if (targetTu.role_id !== roleId) tuUpdate.role_id = roleId;
          if (nextPin) tuUpdate.pin_code = nextPin;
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
      if (isOnline && targetTu && (nextPin || targetTu.role_id !== roleId)) {
        try {
          const supabase = getSupabaseClient();
          if (supabase) {
            const supaPatch: Record<string, string> = {};
            if (targetTu.role_id !== roleId) supaPatch.role_id = roleId;
            if (nextPin) supaPatch.pin_code = nextPin;
            await supabase.from('tenant_users').update(supaPatch).eq('id', targetTu.id);
          }
        } catch {
          // ignore offline or unprovisioned remote sync errors
        }
      }
      clearDraft('user');
      showToast('Profil mis à jour', 'Les informations et la photo utilisateur ont été enregistrées.', 'success');
      return;
    }

    const userId = generateUuid();
    const assignedRoleName = roles.find((r) => r.id === roleId)?.name || roleId;
    const createAudit = buildAuditEntry({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'user_create',
      action: `Nouvel utilisateur : ${form.full_name.trim()}`,
      entityType: 'user',
      entityId: userId,
      entityLabel: `${form.full_name.trim()} (${form.email.trim().toLowerCase()})`,
      newValue: `Rôle : ${assignedRoleName}`,
      severity: 'info',
      createdAt: now,
    });

    await db.transaction('rw', [db.profiles, db.tenantUsers, db.auditLogs], async () => {
      await db.profiles.add({
        id: userId,
        full_name: form.full_name.trim(),
        email: form.email.trim().toLowerCase(),
        phone: sanitizePhoneForStorage(form.phone),
        avatar_url: form.avatar_url?.trim() || undefined,
        is_platform_super_admin: false,
        created_at: now,
        updated_at: now,
      });
      await db.tenantUsers.add({
        id: generateUuid(),
        tenant_id: activeTenantId,
        user_id: userId,
        role_id: roleId,
        is_active: true,
        pin_code: form.pin_code?.trim() || undefined,
        created_at: now,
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

    clearDraft('user');
    showToast('Utilisateur ajouté', 'Le collaborateur a été rattaché à votre entreprise.', 'success');
  };

  const handleChangeUserRole = async (tuId: string, roleId: string) => {
    if (!canManage) return;
    const targetTu = tenantUsers.find((t) => t.id === tuId);
    const targetProf = targetTu ? profiles.find((p) => p.id === targetTu.user_id) : undefined;
    const oldRoleName = roles.find((r) => r.id === targetTu?.role_id)?.name || '—';
    const newRoleName = roles.find((r) => r.id === roleId)?.name || '—';
    await db.tenantUsers.update(tuId, { role_id: roleId });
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
    await db.tenantUsers.update(tuId, { is_active: !current });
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
                if (drafts.user && (drafts.user.form.full_name || drafts.user.form.email)) {
                  setDraft('user', (prev) => ({
                    modalOpen: true,
                    form: prev?.form || { ...EMPTY_USER_FORM, role_id: roles[3]?.id || '' },
                  }));
                  return;
                }
                setDraft('user', {
                  modalOpen: true,
                  form: { ...EMPTY_USER_FORM, role_id: roles[3]?.id || '' },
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
                            {prof?.phone && <p className="text-[11px] font-normal text-slate-400">{prof.phone}</p>}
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
                              setDraft('user', {
                                modalOpen: true,
                                editingId: prof.id,
                                avatarMode: prof.avatar_url && !prof.avatar_url.startsWith('data:') ? 'url' : 'file',
                                form: {
                                  full_name: prof.full_name,
                                  email: prof.email,
                                  phone: prof.phone || '',
                                  role_id: tu.role_id,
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
              Email <RequiredMark />
            </label>
            <input
              type="email"
              required
              value={userDraft.form.email}
              onChange={(e) => updateUserForm({ email: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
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
              maxLength={12}
              placeholder={
                userDraft.editingId
                  ? 'Laisser vide pour conserver le PIN actuel'
                  : 'Ex : 4 à 8 chiffres'
              }
              value={userDraft.form.pin_code || ''}
              onChange={(e) => updateUserForm({ pin_code: e.target.value.replace(/\s/g, '') })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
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
                clearDraft('user');
              }}
              title="Fermer sans enregistrer les modifications"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Fermer
            </button>
            <button
              type="submit"
              title={userDraft.editingId ? 'Enregistrer les modifications du collaborateur' : 'Créer et activer ce compte utilisateur'}
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              {userDraft.editingId ? 'Enregistrer' : "Créer l'utilisateur"}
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
