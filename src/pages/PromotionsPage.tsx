import React, { useMemo, useState } from 'react';
import {
  Plus,
  Search,
  Edit2,
  Trash2,
  Power,
  Calendar,
  Layers,
  Users,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import {
  QuickAddFkButton,
  QuickCategoryModal,
  QuickCustomerModal,
  QuickProductModal,
} from '../components/common/QuickEntityModals';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { recordAuditEvent } from '../services/auditService';
import { getPromotionStatus, PROMOTION_TYPE_LABELS } from '../services/promotionEngine';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { formatCurrency, formatDateTime, generateUuid } from '../utils/formatters';
import type {
  Promotion,
  PromotionCustomerScope,
  PromotionScopeType,
  PromotionType,
} from '../types/database';

function toLocalDatetimeInput(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

type PromoDurationUnit = 'hours' | 'days' | 'weeks' | 'months' | 'unlimited';

function computeEndFromDuration(
  startLocal: string,
  valStr: string,
  unit: PromoDurationUnit
): string {
  if (unit === 'unlimited') return '';
  const baseMs = startLocal ? new Date(startLocal).getTime() : Date.now();
  if (Number.isNaN(baseMs)) return '';
  const val = Math.max(1, parseFloat(valStr) || 1);
  let addMs = val * 86400_000;
  if (unit === 'hours') addMs = val * 3600_000;
  else if (unit === 'weeks') addMs = val * 7 * 86400_000;
  else if (unit === 'months') addMs = val * 30 * 86400_000;
  return toLocalDatetimeInput(new Date(baseMs + addMs).toISOString());
}

function formatDurationBetween(startIso?: string, endIso?: string): string {
  if (!endIso) return 'Illimitée';
  const startMs = startIso ? new Date(startIso).getTime() : Date.now();
  const endMs = new Date(endIso).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) return 'Expirée / invalide';
  const diffHours = Math.round((endMs - startMs) / 3600_000);
  if (diffHours < 24) return `${Math.max(1, diffHours)} heure(s)`;
  const days = Math.floor(diffHours / 24);
  const remHours = diffHours % 24;
  if (days >= 30 && days % 30 === 0) {
    const months = days / 30;
    return `${months} mois (${days} j)`;
  }
  return remHours > 0 ? `${days} j ${remHours} h` : `${days} jour(s)`;
}

function inferDurationFromRange(
  startIso?: string,
  endIso?: string
): { value: string; unit: PromoDurationUnit } {
  if (!endIso || !startIso) return { value: '30', unit: 'unlimited' };
  const diffMs = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (Number.isNaN(diffMs) || diffMs <= 0) return { value: '7', unit: 'days' };
  const hours = Math.round(diffMs / 3600_000);
  if (hours < 24) return { value: String(Math.max(1, hours)), unit: 'hours' };
  const days = Math.round(hours / 24);
  if (days % 30 === 0) return { value: String(days / 30), unit: 'months' };
  if (days % 7 === 0) return { value: String(days / 7), unit: 'weeks' };
  return { value: String(days), unit: 'days' };
}

interface PromoFormState {
  name: string;
  code: string;
  description: string;
  promo_type: PromotionType;
  scope_type: PromotionScopeType;
  product_ids: string[];
  category_ids: string[];
  customer_scope: PromotionCustomerScope;
  customer_ids: string[];
  discount_value: string;
  buy_qty: string;
  get_qty: string;
  min_qty: string;
  min_amount: string;
  max_uses: string;
  stackable: boolean;
  priority: string;
  season_label: string;
  start_at: string;
  end_at: string;
  is_active: boolean;
}

const buildEmptyForm = (): PromoFormState => ({
  name: '',
  code: '',
  description: '',
  promo_type: 'percentage',
  scope_type: 'all',
  product_ids: [],
  category_ids: [],
  customer_scope: 'all',
  customer_ids: [],
  discount_value: '10',
  buy_qty: '2',
  get_qty: '1',
  min_qty: '1',
  min_amount: '0',
  max_uses: '',
  stackable: false,
  priority: '10',
  season_label: '',
  start_at: toLocalDatetimeInput(new Date().toISOString()),
  end_at: '',
  is_active: true,
});

const STATUS_META: Record<
  ReturnType<typeof getPromotionStatus>,
  { label: string; badgeClass: string }
> = {
  active: { label: 'Active', badgeClass: 'bg-emerald-50 text-[#10B981]' },
  scheduled: { label: 'Planifiée', badgeClass: 'bg-blue-50 text-[#0875F9]' },
  expired: { label: 'Expirée', badgeClass: 'bg-slate-100 text-slate-600' },
  exhausted: { label: 'Quota atteint', badgeClass: 'bg-amber-50 text-[#D97706]' },
  inactive: { label: 'En pause', badgeClass: 'bg-red-50 text-[#EF4444]' },
};

export const PromotionsPage: React.FC = () => {
  const { activeTenantId, settings, isOnline, triggerSync } = useTenant();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ReturnType<typeof getPromotionStatus>>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Promotion | null>(null);
  const [form, setForm] = useState<PromoFormState>(() => buildEmptyForm());
  const [pickerSearch, setPickerSearch] = useState('');
  const [durationValStr, setDurationValStr] = useState('30');
  const [durationUnit, setDurationUnit] = useState<PromoDurationUnit>('unlimited');
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Promotion | null>(null);
  const [quickProductOpen, setQuickProductOpen] = useState(false);
  const [quickCategoryOpen, setQuickCategoryOpen] = useState(false);
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);

  const promotions =
    useLiveQuery(
      () => db.promotions.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];

  const products =
    useLiveQuery(() => db.products.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];

  const categories =
    useLiveQuery(() => db.categories.where('tenant_id').equals(activeTenantId).sortBy('sort_order'), [
      activeTenantId,
    ]) || [];

  const customers =
    useLiveQuery(() => db.customers.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const canManage = hasPermission('promotions.manage');

  const kpis = useMemo(() => {
    const now = new Date();
    let activeCount = 0;
    let scheduledCount = 0;
    let totalUses = 0;
    for (const p of promotions) {
      const st = getPromotionStatus(p, now);
      if (st === 'active') activeCount++;
      if (st === 'scheduled') scheduledCount++;
      totalUses += p.uses_count || 0;
    }
    return {
      total: promotions.length,
      activeCount,
      scheduledCount,
      totalUses,
    };
  }, [promotions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = new Date();
    return promotions.filter((p) => {
      const st = getPromotionStatus(p, now);
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !(p.code || '').toLowerCase().includes(q) &&
        !(p.season_label || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [promotions, search, statusFilter]);

  const openCreate = () => {
    setEditing(null);
    const nextForm = buildEmptyForm();
    setForm(nextForm);
    setDurationValStr('30');
    setDurationUnit('days');
    setForm({
      ...nextForm,
      end_at: computeEndFromDuration(nextForm.start_at, '30', 'days'),
    });
    setPickerSearch('');
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (p: Promotion) => {
    setEditing(p);
    const startLocal = toLocalDatetimeInput(p.start_at);
    const endLocal = toLocalDatetimeInput(p.end_at);
    const inferred = inferDurationFromRange(p.start_at, p.end_at);
    setDurationValStr(inferred.value);
    setDurationUnit(inferred.unit);
    setForm({
      name: p.name || '',
      code: p.code || '',
      description: p.description || '',
      promo_type: p.promo_type || 'percentage',
      scope_type: p.scope_type || 'all',
      product_ids: p.product_ids || [],
      category_ids: p.category_ids || [],
      customer_scope: p.customer_scope || 'all',
      customer_ids: p.customer_ids || [],
      discount_value: String(p.discount_value ?? 0),
      buy_qty: String(p.buy_qty ?? 0),
      get_qty: String(p.get_qty ?? 0),
      min_qty: String(p.min_qty ?? 0),
      min_amount: String(p.min_amount ?? 0),
      max_uses: p.max_uses != null ? String(p.max_uses) : '',
      stackable: Boolean(p.stackable),
      priority: String(p.priority ?? 0),
      season_label: p.season_label || '',
      start_at: startLocal || '',
      end_at: endLocal || '',
      is_active: Boolean(p.is_active),
    });
    setPickerSearch('');
    setFormError(null);
    setModalOpen(true);
  };

  const toggleSelection = (list: string[], id: string): string[] =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    if (!canManage) {
      setFormError('Accès refusé pour gérer les promotions.');
      return;
    }

    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setFormError(reqErr);
      return;
    }

    if (form.scope_type === 'products' && form.product_ids.length === 0) {
      setFormError('Sélectionnez au moins un produit cible.');
      return;
    }
    if (form.scope_type === 'categories' && form.category_ids.length === 0) {
      setFormError('Sélectionnez au moins une catégorie cible.');
      return;
    }
    if (form.customer_scope === 'specific_customers' && form.customer_ids.length === 0) {
      setFormError('Sélectionnez au moins un client ciblé.');
      return;
    }

    const startIso = form.start_at ? new Date(form.start_at).toISOString() : new Date().toISOString();
    const endIso = form.end_at ? new Date(form.end_at).toISOString() : undefined;
    if (endIso && new Date(endIso) <= new Date(startIso)) {
      setFormError('La date de fin doit être postérieure à la date de début.');
      return;
    }

    const discountVal = Math.max(0, parseFloat(form.discount_value) || 0);
    if (form.promo_type === 'percentage' && (discountVal <= 0 || discountVal > 100)) {
      setFormError('Le pourcentage de réduction doit être compris entre 1 et 100 %.');
      return;
    }
    if (form.promo_type !== 'buy_x_get_y' && discountVal <= 0) {
      setFormError('Veuillez saisir une valeur de réduction ou un tarif valide.');
      return;
    }

    const now = new Date().toISOString();
    const record: Promotion = {
      id: editing ? editing.id : generateUuid(),
      tenant_id: activeTenantId,
      name: form.name.trim(),
      code: form.code.trim() || undefined,
      description: form.description.trim() || undefined,
      promo_type: form.promo_type,
      scope_type: form.scope_type,
      product_ids: form.scope_type === 'products' ? form.product_ids : [],
      category_ids: form.scope_type === 'categories' ? form.category_ids : [],
      customer_scope: form.customer_scope,
      customer_ids: form.customer_scope === 'specific_customers' ? form.customer_ids : [],
      discount_value: discountVal,
      buy_qty: Math.max(1, Math.floor(parseFloat(form.buy_qty) || 2)),
      get_qty: Math.max(1, Math.floor(parseFloat(form.get_qty) || 1)),
      min_qty: Math.max(1, Math.floor(parseFloat(form.min_qty) || 1)),
      min_amount: Math.max(0, parseFloat(form.min_amount) || 0),
      max_uses: form.max_uses.trim() ? Math.max(1, Math.floor(parseFloat(form.max_uses) || 1)) : null,
      uses_count: editing ? editing.uses_count : 0,
      stackable: form.stackable,
      priority: Math.max(1, Math.floor(parseFloat(form.priority) || 10)),
      season_label: form.season_label.trim() || undefined,
      start_at: startIso,
      end_at: endIso,
      is_active: form.is_active,
      created_by: editing?.created_by || user?.id,
      created_at: editing ? editing.created_at : now,
      updated_at: now,
    };

    await db.promotions.put(record);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'promotions',
      operation: 'upsert',
      recordId: record.id,
      payload: record,
    });
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: editing ? 'promo_update' : 'promo_create',
      action: editing ? `Modification promotion : ${record.name}` : `Création promotion : ${record.name}`,
      entityType: 'promotion',
      entityId: record.id,
      entityLabel: record.name,
      oldValue: editing ? `${PROMOTION_TYPE_LABELS[editing.promo_type]} (${editing.discount_value})` : undefined,
      newValue: `${PROMOTION_TYPE_LABELS[record.promo_type]} · ${
        record.promo_type === 'buy_x_get_y'
          ? `${record.buy_qty}+${record.get_qty}`
          : record.promo_type === 'percentage'
            ? `${record.discount_value}%`
            : formatCurrency(record.discount_value, currency)
      }`,
      severity: 'info',
      createdAt: now,
    });

    setModalOpen(false);
    showToast(
      editing ? 'Promotion mise à jour' : 'Promotion créée',
      `${record.name} est appliquée automatiquement au Point de Vente selon ses règles.`,
      'success'
    );
    if (isOnline) triggerSync();
  };

  const handleToggleActive = async (promo: Promotion) => {
    if (!canManage) return;
    const now = new Date().toISOString();
    const next: Promotion = { ...promo, is_active: !promo.is_active, updated_at: now };
    await db.promotions.put(next);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'promotions',
      operation: 'upsert',
      recordId: next.id,
      payload: next,
    });
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'promo_toggle',
      action: `${next.is_active ? 'Activation' : 'Désactivation'} promotion : ${next.name}`,
      entityType: 'promotion',
      entityId: next.id,
      entityLabel: next.name,
      oldValue: promo.is_active ? 'Active' : 'En pause',
      newValue: next.is_active ? 'Active' : 'En pause',
      severity: 'info',
      createdAt: now,
    });
    showToast(
      next.is_active ? 'Promotion activée' : 'Promotion mise en pause',
      next.name,
      'info'
    );
    if (isOnline) triggerSync();
  };

  const handleDelete = async () => {
    if (!deleteTarget || !canManage) return;
    const now = new Date().toISOString();
    await db.promotions.delete(deleteTarget.id);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'promotions',
      operation: 'delete',
      recordId: deleteTarget.id,
      payload: { id: deleteTarget.id, tenant_id: activeTenantId },
    });
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'promo_delete',
      action: `Suppression promotion : ${deleteTarget.name}`,
      entityType: 'promotion',
      entityId: deleteTarget.id,
      entityLabel: deleteTarget.name,
      oldValue: PROMOTION_TYPE_LABELS[deleteTarget.promo_type],
      severity: 'warning',
      createdAt: now,
    });
    showToast('Promotion supprimée', deleteTarget.name, 'info');
    setDeleteTarget(null);
    if (isOnline) triggerSync();
  };

  const formatBenefit = (p: Promotion): string => {
    if (p.promo_type === 'percentage') return `-${p.discount_value}%`;
    if (p.promo_type === 'fixed_amount') return `-${formatCurrency(p.discount_value, currency)}`;
    if (p.promo_type === 'buy_x_get_y') return `${p.buy_qty} achetés = ${p.get_qty} offert(s)`;
    if (p.promo_type === 'promo_price') return `Prix promo : ${formatCurrency(p.discount_value, currency)}`;
    if (p.promo_type === 'wholesale_price') return `Grossiste : ${formatCurrency(p.discount_value, currency)}`;
    return `Détail : ${formatCurrency(p.discount_value, currency)}`;
  };

  const formatScope = (p: Promotion): string => {
    if (p.scope_type === 'all') return 'Tous les produits';
    if (p.scope_type === 'products') return `${p.product_ids.length} produit(s)`;
    return `${p.category_ids.length} catégorie(s)`;
  };

  const formatCustomers = (p: Promotion): string => {
    if (p.customer_scope === 'all') return 'Tous clients';
    if (p.customer_scope === 'registered') return 'Clients enregistrés';
    return `${p.customer_ids.length} client(s) ciblé(s)`;
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Promotions &amp; Tarification Intelligente</h1>
          <p className="text-sm text-slate-500">
            Configurez des remises automatiques, offres 2+1, tarifs grossistes ou saisonniers appliqués en temps réel au POS.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={openCreate}
            title="Créer une nouvelle règle promotionnelle ou grille tarifaire"
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold self-start"
          >
            <Plus className="w-4 h-4" />
            Nouvelle promotion
          </button>
        )}
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Règles configurées</p>
          <p className="text-2xl font-extrabold text-[#071F49] tabular-nums mt-1">{kpis.total}</p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Actives en caisse</p>
          <p className="text-2xl font-extrabold text-[#10B981] tabular-nums mt-1">{kpis.activeCount}</p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Campagnes planifiées</p>
          <p className="text-2xl font-extrabold text-[#0875F9] tabular-nums mt-1">{kpis.scheduledCount}</p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-xs font-semibold text-slate-500">Applications totales</p>
          <p className="text-2xl font-extrabold text-[#071F49] tabular-nums mt-1">{kpis.totalUses}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher par nom, code ou saison..."
            className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-[#071F49]"
        >
          <option value="all">Tous les statuts</option>
          <option value="active">Actives</option>
          <option value="scheduled">Planifiées</option>
          <option value="inactive">En pause</option>
          <option value="expired">Expirées</option>
          <option value="exhausted">Quota atteint</option>
        </select>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                <th className="py-3 px-4">Campagne / Règle</th>
                <th className="py-3 px-4">Type &amp; Avantage</th>
                <th className="py-3 px-4">Périmètre &amp; Cible</th>
                <th className="py-3 px-4">Conditions &amp; Cumul</th>
                <th className="py-3 px-4">Validité</th>
                <th className="py-3 px-4 text-center">Utilisations</th>
                <th className="py-3 px-4">Statut</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    Aucune promotion trouvée. Cliquez sur « Nouvelle promotion » pour créer une offre.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const st = getPromotionStatus(p);
                  const meta = STATUS_META[st];
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <p className="font-bold text-[#071F49]">{p.name}</p>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 mt-0.5">
                          {p.code && <span className="font-mono font-semibold">{p.code}</span>}
                          {p.season_label && <span>· {p.season_label}</span>}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-extrabold text-[#0875F9]">{formatBenefit(p)}</p>
                        <p className="text-[11px] text-slate-500">{PROMOTION_TYPE_LABELS[p.promo_type]}</p>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-[#071F49]">{formatScope(p)}</p>
                        <p className="text-[11px] text-slate-500">{formatCustomers(p)}</p>
                      </td>
                      <td className="py-3 px-4 text-[11px] text-slate-600">
                        <p>
                          Qté min : <strong className="tabular-nums">{p.min_qty}</strong>
                          {p.min_amount > 0 && (
                            <>
                              {' '}
                              · Montant min :{' '}
                              <strong className="tabular-nums">{formatCurrency(p.min_amount, currency)}</strong>
                            </>
                          )}
                        </p>
                        <p className="mt-0.5">
                          {p.stackable ? (
                            <span className="text-emerald-600 font-semibold">Cumulable (Priorité {p.priority})</span>
                          ) : (
                            <span className="text-slate-500 font-semibold">Non cumulable (Priorité {p.priority})</span>
                          )}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                        <p>Début : {formatDateTime(p.start_at, settings?.date_format)}</p>
                        <p>
                          Fin : {p.end_at ? formatDateTime(p.end_at, settings?.date_format) : 'Illimitée'}
                        </p>
                        <p className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 text-[#0875F9] font-bold">
                          <Clock className="w-3 h-3" />
                          Durée : {formatDurationBetween(p.start_at, p.end_at)}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-center tabular-nums font-bold text-[#071F49]">
                        {p.uses_count}
                        {p.max_uses ? ` / ${p.max_uses}` : ''}
                      </td>
                      <td className="py-3 px-4">
                        <span className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        {canManage && (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleToggleActive(p)}
                              title={p.is_active ? 'Mettre la promotion en pause' : 'Activer la promotion'}
                              className={`p-1.5 rounded-lg ${
                                p.is_active
                                  ? 'text-emerald-600 hover:bg-emerald-50'
                                  : 'text-slate-400 hover:bg-slate-100'
                              }`}
                            >
                              <Power className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEdit(p)}
                              title="Modifier cette promotion"
                              className="p-1.5 rounded-lg text-slate-500 hover:bg-blue-50 hover:text-[#0875F9]"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(p)}
                              title="Supprimer cette promotion"
                              className="p-1.5 rounded-lg text-slate-500 hover:bg-red-50 hover:text-[#EF4444]"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create / Edit Modal */}
      <Modal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Modifier la promotion / grille tarifaire' : 'Nouvelle promotion / tarif intelligent'}
        subtitle="Les promotions actives sont évaluées automatiquement au Point de Vente."
        size="lg"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom de la promotion <RequiredMark />
              </label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Ex : Pack Grossiste Boissons / 2 achetés = 1 offert"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Code / Référence</label>
              <input
                type="text"
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                placeholder="Ex : PROMO21"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Type de règle <RequiredMark />
              </label>
              <select
                required
                value={form.promo_type}
                onChange={(e) => setForm({ ...form, promo_type: e.target.value as PromotionType })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {Object.entries(PROMOTION_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            {form.promo_type === 'buy_x_get_y' ? (
              <>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Quantité achetée (X) <RequiredMark />
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    value={form.buy_qty}
                    onChange={(e) => setForm({ ...form, buy_qty: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Quantité offerte (Y) <RequiredMark />
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    value={form.get_qty}
                    onChange={(e) => setForm({ ...form, get_qty: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums font-bold"
                  />
                </div>
              </>
            ) : (
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  {form.promo_type === 'percentage'
                    ? 'Taux de remise (%)'
                    : form.promo_type === 'fixed_amount'
                      ? `Montant de réduction (${currency})`
                      : `Prix unitaire appliqué (${currency})`}{' '}
                  <RequiredMark />
                </label>
                <input
                  type="number"
                  required
                  min="0.01"
                  step="0.01"
                  value={form.discount_value}
                  onChange={(e) => setForm({ ...form, discount_value: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums font-bold"
                />
              </div>
            )}
          </div>

          {/* Scope Products / Categories */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 mb-1">
                  <Layers className="w-3.5 h-3.5 text-[#0875F9]" />
                  Produits concernés
                </label>
                <select
                  value={form.scope_type}
                  onChange={(e) =>
                    setForm({ ...form, scope_type: e.target.value as PromotionScopeType })
                  }
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
                >
                  <option value="all">Tous les produits du catalogue</option>
                  <option value="products">Produits spécifiques</option>
                  <option value="categories">Catégories spécifiques</option>
                </select>
              </div>
              <div>
                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 mb-1">
                  <Users className="w-3.5 h-3.5 text-[#0875F9]" />
                  Clients éligibles
                </label>
                <select
                  value={form.customer_scope}
                  onChange={(e) =>
                    setForm({ ...form, customer_scope: e.target.value as PromotionCustomerScope })
                  }
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
                >
                  <option value="all">Tous les clients (y compris comptoir)</option>
                  <option value="registered">Clients enregistrés uniquement</option>
                  <option value="specific_customers">Clients spécifiques sélectionnés</option>
                </select>
              </div>
            </div>

            {(form.scope_type !== 'all' || form.customer_scope === 'specific_customers') && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder="Filtrer les éléments à cocher..."
                  className="flex-1 min-w-[180px] rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs"
                />
                {form.scope_type === 'products' && (
                  <QuickAddFkButton
                    onClick={() => setQuickProductOpen(true)}
                    title="Ajouter un produit sans fermer la promotion"
                    label="Ajouter produit"
                  />
                )}
                {form.scope_type === 'categories' && (
                  <QuickAddFkButton
                    onClick={() => setQuickCategoryOpen(true)}
                    title="Ajouter une catégorie sans fermer la promotion"
                    label="Ajouter catégorie"
                  />
                )}
                {form.customer_scope === 'specific_customers' && (
                  <QuickAddFkButton
                    onClick={() => setQuickCustomerOpen(true)}
                    title="Ajouter un client sans fermer la promotion"
                    label="Ajouter client"
                  />
                )}
              </div>
            )}

            {form.scope_type === 'products' && (
              <div className="max-h-36 overflow-y-auto bg-white rounded-xl border border-slate-200 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {products
                  .filter(
                    (pr) =>
                      !pickerSearch.trim() ||
                      pr.name.toLowerCase().includes(pickerSearch.toLowerCase())
                  )
                  .map((pr) => (
                    <label
                      key={pr.id}
                      className="flex items-center gap-2 text-xs px-2 py-1 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={form.product_ids.includes(pr.id)}
                        onChange={() =>
                          setForm({ ...form, product_ids: toggleSelection(form.product_ids, pr.id) })
                        }
                        className="accent-[#0875F9]"
                      />
                      <span className="truncate font-medium text-[#071F49]">{pr.name}</span>
                      <span className="ml-auto text-[10.5px] text-slate-400 tabular-nums">
                        {formatCurrency(pr.sale_price, currency)}
                      </span>
                    </label>
                  ))}
              </div>
            )}

            {form.scope_type === 'categories' && (
              <div className="max-h-36 overflow-y-auto bg-white rounded-xl border border-slate-200 p-2 grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {categories
                  .filter(
                    (c) =>
                      !pickerSearch.trim() ||
                      c.name.toLowerCase().includes(pickerSearch.toLowerCase())
                  )
                  .map((c) => (
                    <label
                      key={c.id}
                      className="flex items-center gap-2 text-xs px-2 py-1 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={form.category_ids.includes(c.id)}
                        onChange={() =>
                          setForm({
                            ...form,
                            category_ids: toggleSelection(form.category_ids, c.id),
                          })
                        }
                        className="accent-[#0875F9]"
                      />
                      <span className="truncate font-medium text-[#071F49]">{c.name}</span>
                    </label>
                  ))}
              </div>
            )}

            {form.customer_scope === 'specific_customers' && (
              <div className="max-h-32 overflow-y-auto bg-white rounded-xl border border-slate-200 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {customers
                  .filter(
                    (cu) =>
                      !pickerSearch.trim() ||
                      cu.full_name.toLowerCase().includes(pickerSearch.toLowerCase())
                  )
                  .map((cu) => (
                    <label
                      key={cu.id}
                      className="flex items-center gap-2 text-xs px-2 py-1 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={form.customer_ids.includes(cu.id)}
                        onChange={() =>
                          setForm({
                            ...form,
                            customer_ids: toggleSelection(form.customer_ids, cu.id),
                          })
                        }
                        className="accent-[#0875F9]"
                      />
                      <span className="truncate font-medium text-[#071F49]">{cu.full_name}</span>
                    </label>
                  ))}
              </div>
            )}
          </div>

          {/* Conditions & Schedule */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Qté minimale</label>
              <input
                type="number"
                min="1"
                value={form.min_qty}
                onChange={(e) => setForm({ ...form, min_qty: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Montant min</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.min_amount}
                onChange={(e) => setForm({ ...form, min_amount: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Quota max usages</label>
              <input
                type="number"
                min="1"
                placeholder="Illimité"
                value={form.max_uses}
                onChange={(e) => setForm({ ...form, max_uses: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Priorité (1 = haute)</label>
              <input
                type="number"
                min="1"
                value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>

          {/* Calculateur Durée du Tarif + Dates */}
          <div className="rounded-2xl border border-blue-200/80 bg-blue-50/40 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#071F49]">
                <Clock className="w-4 h-4 text-[#0875F9]" />
                Durée du tarif / validité
              </span>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: '24 h', val: '24', unit: 'hours' as PromoDurationUnit },
                  { label: '7 jours', val: '7', unit: 'days' as PromoDurationUnit },
                  { label: '15 jours', val: '15', unit: 'days' as PromoDurationUnit },
                  { label: '1 mois', val: '1', unit: 'months' as PromoDurationUnit },
                  { label: '3 mois', val: '3', unit: 'months' as PromoDurationUnit },
                  { label: 'Illimitée', val: '30', unit: 'unlimited' as PromoDurationUnit },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setDurationValStr(preset.val);
                      setDurationUnit(preset.unit);
                      setForm((prev) => ({
                        ...prev,
                        end_at: computeEndFromDuration(prev.start_at, preset.val, preset.unit),
                      }));
                    }}
                    className={`px-2 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                      durationUnit === preset.unit && (preset.unit === 'unlimited' || durationValStr === preset.val)
                        ? 'bg-[#0875F9] text-white'
                        : 'bg-white border border-slate-200 text-[#071F49] hover:border-[#0875F9]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Durée</label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min="1"
                    disabled={durationUnit === 'unlimited'}
                    value={durationUnit === 'unlimited' ? '' : durationValStr}
                    placeholder={durationUnit === 'unlimited' ? '∞' : '30'}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setDurationValStr(nextVal);
                      setForm((prev) => ({
                        ...prev,
                        end_at: computeEndFromDuration(prev.start_at, nextVal, durationUnit),
                      }));
                    }}
                    className="w-20 rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs font-extrabold tabular-nums disabled:bg-slate-100"
                  />
                  <select
                    value={durationUnit}
                    onChange={(e) => {
                      const nextUnit = e.target.value as PromoDurationUnit;
                      setDurationUnit(nextUnit);
                      setForm((prev) => ({
                        ...prev,
                        end_at: computeEndFromDuration(prev.start_at, durationValStr, nextUnit),
                      }));
                    }}
                    className="flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold"
                  >
                    <option value="hours">Heure(s)</option>
                    <option value="days">Jour(s)</option>
                    <option value="weeks">Semaine(s)</option>
                    <option value="months">Mois</option>
                    <option value="unlimited">Illimitée</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="flex items-center gap-1 text-xs font-semibold text-slate-600 mb-1">
                  <Calendar className="w-3.5 h-3.5" /> Date de début <RequiredMark />
                </label>
                <input
                  type="datetime-local"
                  required
                  value={form.start_at}
                  onChange={(e) => {
                    const nextStart = e.target.value;
                    setForm((prev) => ({
                      ...prev,
                      start_at: nextStart,
                      end_at:
                        durationUnit === 'unlimited'
                          ? prev.end_at
                          : computeEndFromDuration(nextStart, durationValStr, durationUnit),
                    }));
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label className="flex items-center gap-1 text-xs font-semibold text-slate-600 mb-1">
                  <Calendar className="w-3.5 h-3.5" /> Date de fin
                </label>
                <input
                  type="datetime-local"
                  value={form.end_at}
                  onChange={(e) => {
                    const nextEnd = e.target.value;
                    setForm((prev) => ({ ...prev, end_at: nextEnd }));
                    const inferred = inferDurationFromRange(form.start_at, nextEnd);
                    setDurationValStr(inferred.value);
                    setDurationUnit(inferred.unit);
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <div className="rounded-xl bg-white border border-slate-200 px-3 py-2 text-xs font-semibold text-[#071F49] flex items-center justify-between">
                <span>Durée calculée :</span>
                <span className="font-extrabold text-[#0875F9] tabular-nums">
                  {formatDurationBetween(form.start_at, form.end_at)}
                </span>
              </div>
              <div>
                <input
                  type="text"
                  value={form.season_label}
                  onChange={(e) => setForm({ ...form, season_label: e.target.value })}
                  placeholder="Libellé saisonnier (Ex : Noël / Rentrée / Weekend)"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={form.stackable}
                onChange={(e) => setForm({ ...form, stackable: e.target.checked })}
                className="mt-0.5 accent-[#0875F9]"
              />
              <div>
                <p className="text-xs font-bold text-[#071F49]">Autoriser le cumul</p>
                <p className="text-[11px] text-slate-500">
                  Si décoché, bloque automatiquement tout cumul non autorisé avec d&apos;autres promos.
                </p>
              </div>
            </label>
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={form.is_active}
                onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                className="mt-0.5 accent-[#10B981]"
              />
              <div>
                <p className="text-xs font-bold text-[#071F49]">Promotion active</p>
                <p className="text-[11px] text-slate-500">
                  Active immédiatement la règle en caisse sur la plage horaire définie.
                </p>
              </div>
            </label>
          </div>

          {formError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              title="Annuler sans enregistrer"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              title="Enregistrer la promotion"
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
            >
              <CheckCircle2 className="w-4 h-4" />
              {editing ? 'Mettre à jour' : 'Enregistrer la promotion'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        severity="danger"
        title="Supprimer la promotion"
        message={`Confirmez-vous la suppression de « ${deleteTarget?.name || ''} » ?`}
        confirmLabel="Supprimer"
      />

      <QuickProductModal
        isOpen={quickProductOpen}
        onClose={() => setQuickProductOpen(false)}
        onCreated={(prod) =>
          setForm((prev) => ({
            ...prev,
            product_ids: prev.product_ids.includes(prod.id)
              ? prev.product_ids
              : [...prev.product_ids, prod.id],
          }))
        }
      />

      <QuickCategoryModal
        isOpen={quickCategoryOpen}
        onClose={() => setQuickCategoryOpen(false)}
        onCreated={(cat) =>
          setForm((prev) => ({
            ...prev,
            category_ids: prev.category_ids.includes(cat.id)
              ? prev.category_ids
              : [...prev.category_ids, cat.id],
          }))
        }
      />

      <QuickCustomerModal
        isOpen={quickCustomerOpen}
        onClose={() => setQuickCustomerOpen(false)}
        onCreated={(cust) =>
          setForm((prev) => ({
            ...prev,
            customer_ids: prev.customer_ids.includes(cust.id)
              ? prev.customer_ids
              : [...prev.customer_ids, cust.id],
          }))
        }
      />
    </div>
  );
};
