import React, { useState } from 'react';
import { Plus, Edit2, Trash2, LayoutGrid } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts, type CategoryDraft } from '../contexts/DraftContext';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { categorySchema } from '../utils/validators';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { generateUuid } from '../utils/formatters';
import type { Category } from '../types/database';

const EMPTY_FORM = { name: '', icon: 'LayoutGrid', color: '#0875F9' };

export const CategoriesPage: React.FC = () => {
  const { activeTenantId } = useTenant();
  const { showToast } = useToast();
  const { drafts, setDraft, clearDraft } = useDrafts();

  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Category | null>(null);

  const categories = useLiveQuery(
    () => db.categories.where('tenant_id').equals(activeTenantId).sortBy('sort_order'),
    [activeTenantId]
  ) || [];
  const products = useLiveQuery(
    () => db.products.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];

  const emptyDraft: CategoryDraft = { modalOpen: false, editingId: null, form: EMPTY_FORM };
  const draft = drafts.category || emptyDraft;
  const editing = draft.editingId ? categories.find((c) => c.id === draft.editingId) || null : null;

  const updateForm = (patch: Partial<CategoryDraft['form']>) => {
    setDraft('category', (prev) => ({
      modalOpen: true,
      editingId: prev?.editingId ?? null,
      form: { ...(prev?.form || EMPTY_FORM), ...patch },
    }));
  };

  const openNew = () => {
    setError(null);
    if (drafts.category && !drafts.category.editingId && drafts.category.form.name) {
      setDraft('category', (prev) => ({ ...(prev || emptyDraft), modalOpen: true }));
      return;
    }
    setDraft('category', { modalOpen: true, editingId: null, form: EMPTY_FORM });
  };

  const openEdit = (cat: Category) => {
    setError(null);
    setDraft('category', {
      modalOpen: true,
      editingId: cat.id,
      form: { name: cat.name || '', icon: cat.icon || 'Package', color: cat.color || '#0875F9' },
    });
  };

  const handleCloseModal = () => {
    setError(null);
    clearDraft('category');
  };

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setError(reqErr);
      return;
    }
    const parsed = categorySchema.safeParse(draft.form);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Données invalides');
      return;
    }
    const now = new Date().toISOString();
    const record: Category = {
      id: editing ? editing.id : generateUuid(),
      tenant_id: activeTenantId,
      name: parsed.data.name,
      icon: parsed.data.icon,
      color: parsed.data.color,
      sort_order: editing ? editing.sort_order : categories.length + 1,
      created_at: editing ? editing.created_at : now,
      updated_at: now,
    };
    await db.categories.put(record);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'categories',
      operation: 'upsert',
      recordId: record.id,
      payload: record,
    });
    clearDraft('category');
    showToast(editing ? 'Catégorie modifiée' : 'Catégorie ajoutée', record.name, 'success');
  };

  const requestDelete = (cat: Category) => {
    const count = products.filter((p) => p.category_id === cat.id).length;
    if (count > 0) {
      showToast('Suppression bloquée', `${count} produit(s) utilisent cette catégorie.`, 'warning');
      return;
    }
    setDeleteTarget(cat);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    await db.categories.delete(deleteTarget.id);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'categories',
      operation: 'delete',
      recordId: deleteTarget.id,
      payload: { id: deleteTarget.id },
    });
    showToast('Catégorie supprimée', deleteTarget.name, 'info');
    setDeleteTarget(null);
  };

  return (
    <div className="space-y-5 max-w-[1400px] mx-auto">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Catégories</h1>
          <p className="text-sm text-slate-500">Organisez les rayons et catégories affichées sur la caisse POS.</p>
        </div>
        <button
          onClick={openNew}
          title="Créer une nouvelle catégorie de produits"
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
        >
          <Plus className="w-4 h-4" />
          Nouvelle catégorie
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {categories.map((cat) => {
          const count = products.filter((p) => p.category_id === cat.id).length;
          return (
            <div
              key={cat.id}
              className="bg-white rounded-2xl border border-slate-200/80 p-5 flex items-center justify-between shadow-xs"
            >
              <div className="flex items-center gap-3.5">
                <div
                  className="w-11 h-11 rounded-xl flex items-center justify-center text-white"
                  style={{ backgroundColor: cat.color }}
                >
                  <LayoutGrid className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#071F49]">{cat.name}</h3>
                  <p className="text-xs text-slate-500 tabular-nums">{count} produit(s)</p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => openEdit(cat)}
                  title="Modifier cette catégorie"
                  className="p-2 rounded-lg text-slate-500 hover:bg-blue-50 hover:text-[#0875F9]"
                >
                  <Edit2 className="w-4 h-4" />
                </button>
                <button
                  onClick={() => requestDelete(cat)}
                  title="Supprimer cette catégorie"
                  className="p-2 rounded-lg text-slate-500 hover:bg-red-50 hover:text-[#EF4444]"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <Modal
        isOpen={draft.modalOpen}
        onClose={handleCloseModal}
        title={editing ? 'Modifier la catégorie' : 'Nouvelle catégorie'}
        size="sm"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Nom <RequiredMark />
            </label>
            <input
              type="text"
              required
              placeholder="Ex : Boissons fraîches"
              value={draft.form.name}
              onChange={(e) => updateForm({ name: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Icône <RequiredMark />
              </label>
              <select
                required
                value={draft.form.icon}
                onChange={(e) => updateForm({ icon: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="CupSoda">Boissons</option>
                <option value="Utensils">Alimentation</option>
                <option value="Sparkles">Hygiène</option>
                <option value="Monitor">Électronique</option>
                <option value="LayoutGrid">Divers</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Couleur <RequiredMark />
              </label>
              <input
                type="color"
                required
                value={draft.form.color}
                onChange={(e) => updateForm({ color: e.target.value })}
                className="w-full h-10 rounded-xl border border-slate-300 p-1 cursor-pointer"
              />
            </div>
          </div>
          {error && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleCloseModal}
              title="Fermer sans enregistrer"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Fermer
            </button>
            <button
              type="submit"
              title="Enregistrer la catégorie"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              Enregistrer
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        severity="danger"
        title="Supprimer la catégorie"
        message={`Confirmez-vous la suppression de la catégorie « ${deleteTarget?.name || ''} » ?`}
        confirmLabel="Supprimer"
      />
    </div>
  );
};
