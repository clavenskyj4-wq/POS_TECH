import React, { useMemo, useState } from 'react';
import {
  Plus,
  Edit2,
  Wallet,
  Truck,
  BookOpen,
  FileDown,
  Printer,
  Search,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts, type SupplierDraft } from '../contexts/DraftContext';
import { Modal } from '../components/common/Modal';
import { PhoneInput } from '../components/common/PhoneInput';
import { supplierSchema } from '../utils/validators';
import { enqueueSyncOperation } from '../sync/syncEngine';
import {
  SUPPLIER_PAYMENT_METHOD_LABELS,
  buildSupplierLedger,
  exportSupplierLedgerPdf,
  printSupplierLedger,
  recordSupplierPayment,
} from '../services/supplierLedgerService';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { formatCurrency, formatDateTime, generateUuid } from '../utils/formatters';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import type { Supplier, SupplierPaymentMethod } from '../types/database';

const EMPTY_FORM = { name: '', contact_name: '', phone: '', email: '', address: '', notes: '' };

export const SuppliersPage: React.FC = () => {
  const { activeTenantId, activeTenant, settings } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();
  const { drafts, setDraft, clearDraft } = useDrafts();

  const [search, setSearch] = useState('');
  const [ledgerSupplier, setLedgerSupplier] = useState<Supplier | null>(null);
  const [payTarget, setPayTarget] = useState<Supplier | null>(null);
  const [payAmt, setPayAmt] = useState('');
  const [payMethod, setPayMethod] = useState<SupplierPaymentMethod>('cash');
  const [payPurchaseId, setPayPurchaseId] = useState('');
  const [payReference, setPayReference] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [deductCashRegister, setDeductCashRegister] = useState(true);
  const [payBusy, setPayBusy] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);

  const suppliers =
    useLiveQuery(() => db.suppliers.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const purchases =
    useLiveQuery(() => db.purchases.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const supplierPayments =
    useLiveQuery(
      () => db.supplierPayments.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];

  const currency = settings?.currency || DEFAULT_CURRENCY;

  const filteredSuppliers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.contact_name || '').toLowerCase().includes(q) ||
        (s.phone || '').toLowerCase().includes(q) ||
        (s.email || '').toLowerCase().includes(q)
    );
  }, [suppliers, search]);

  const totalDebt = useMemo(
    () => Math.round(suppliers.reduce((sum, s) => sum + (s.balance_owed || 0), 0) * 100) / 100,
    [suppliers]
  );

  const activeLedger = useMemo(() => {
    if (!ledgerSupplier) return null;
    const latestSupplier = suppliers.find((s) => s.id === ledgerSupplier.id) || ledgerSupplier;
    return buildSupplierLedger({
      supplier: latestSupplier,
      purchases,
      payments: supplierPayments,
    });
  }, [ledgerSupplier, suppliers, purchases, supplierPayments]);

  const payTargetUnpaidPurchases = useMemo(() => {
    if (!payTarget) return [];
    return purchases.filter(
      (p) =>
        p.supplier_id === payTarget.id &&
        p.status !== 'cancelled' &&
        p.total_amount - p.paid_amount > 0.01
    );
  }, [payTarget, purchases]);

  const emptyDraft: SupplierDraft = { modalOpen: false, editingId: null, form: EMPTY_FORM };
  const draft = drafts.supplier || emptyDraft;
  const editing = draft.editingId ? suppliers.find((s) => s.id === draft.editingId) || null : null;

  const updateForm = (patch: Partial<SupplierDraft['form']>) => {
    setDraft('supplier', (prev) => ({
      modalOpen: true,
      editingId: prev?.editingId ?? null,
      form: { ...(prev?.form || EMPTY_FORM), ...patch },
    }));
  };

  const openNew = () => {
    setError(null);
    if (drafts.supplier && !drafts.supplier.editingId && (drafts.supplier.form.name || drafts.supplier.form.phone)) {
      setDraft('supplier', (prev) => ({ ...(prev || emptyDraft), modalOpen: true }));
      return;
    }
    setDraft('supplier', { modalOpen: true, editingId: null, form: EMPTY_FORM });
  };

  const openEdit = (s: Supplier) => {
    setError(null);
    setDraft('supplier', {
      modalOpen: true,
      editingId: s.id,
      form: {
        name: s.name || '',
        contact_name: s.contact_name || '',
        phone: s.phone || '',
        email: s.email || '',
        address: s.address || '',
        notes: s.notes || '',
      },
    });
  };

  const openPaymentModal = (s: Supplier) => {
    setPayError(null);
    setPayTarget(s);
    setPayAmt(s.balance_owed.toFixed(2));
    setPayMethod('cash');
    setPayPurchaseId('');
    setPayReference('');
    setPayNotes('');
    setDeductCashRegister(true);
  };

  const handleCloseModal = () => {
    setError(null);
    clearDraft('supplier');
  };

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setError(reqErr);
      return;
    }
    const parsed = supplierSchema.safeParse(draft.form);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Données invalides');
      return;
    }
    const now = new Date().toISOString();
    const record: Supplier = {
      id: editing ? editing.id : generateUuid(),
      tenant_id: activeTenantId,
      name: parsed.data.name,
      contact_name: parsed.data.contact_name || undefined,
      phone: sanitizePhoneForStorage(parsed.data.phone),
      email: parsed.data.email || undefined,
      address: parsed.data.address || undefined,
      notes: parsed.data.notes || undefined,
      balance_owed: editing ? editing.balance_owed : 0,
      created_at: editing ? editing.created_at : now,
      updated_at: now,
    };
    await db.suppliers.put(record);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'suppliers',
      operation: 'upsert',
      recordId: record.id,
      payload: record,
    });
    clearDraft('supplier');
    showToast(editing ? 'Fournisseur mis à jour' : 'Fournisseur ajouté', record.name, 'success');
  };

  const handleSettleDebt = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPayError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setPayError(reqErr);
      return;
    }
    if (!payTarget || !user) return;

    const amt = parseFloat(payAmt) || 0;
    if (amt <= 0) {
      setPayError('Veuillez saisir un montant réglé strictement positif.');
      return;
    }

    setPayBusy(true);
    try {
      const payment = await recordSupplierPayment({
        tenantId: activeTenantId,
        supplierId: payTarget.id,
        purchaseId: payPurchaseId || undefined,
        amount: amt,
        paymentMethod: payMethod,
        reference: payReference.trim() || undefined,
        notes: payNotes.trim() || undefined,
        deductCashRegister: payMethod === 'cash' ? deductCashRegister : false,
        userId: user.id,
        userName: user.full_name,
      });
      showToast(
        'Règlement fournisseur enregistré',
        `${payment.payment_number} · ${formatCurrency(payment.amount, currency)}`,
        'success'
      );
      setPayTarget(null);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'Erreur lors du règlement');
    } finally {
      setPayBusy(false);
    }
  };

  const handleExportLedgerPdf = async () => {
    if (!activeTenant || !settings || !activeLedger) return;
    await exportSupplierLedgerPdf({ tenant: activeTenant, settings, ledger: activeLedger });
    showToast('Grand Livre PDF généré', activeLedger.supplier.name, 'success');
  };

  const handlePrintLedger = async () => {
    if (!activeTenant || !settings || !activeLedger) return;
    await printSupplierLedger({ tenant: activeTenant, settings, ledger: activeLedger });
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Fournisseurs & Grand Livre</h1>
          <p className="text-sm text-slate-500">
            Centralisez vos partenaires, commandes, règlements multi-modes et grands livres comptables.
          </p>
        </div>
        <button
          onClick={openNew}
          title="Créer une nouvelle fiche fournisseur"
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0875F9] text-white text-xs font-bold self-start hover:bg-[#0662D4]"
        >
          <Plus className="w-4 h-4" />
          Ajouter un fournisseur
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <span className="text-[11px] font-bold uppercase text-slate-400">Fournisseurs actifs</span>
          <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-1">{suppliers.length}</p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <span className="text-[11px] font-bold uppercase text-slate-400">Règlements enregistrés</span>
          <p className="text-xl font-extrabold text-[#0875F9] tabular-nums mt-1">{supplierPayments.length}</p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <span className="text-[11px] font-bold uppercase text-slate-400">Encours total dû</span>
          <p className={`text-xl font-extrabold tabular-nums mt-1 ${totalDebt > 0 ? 'text-[#EF4444]' : 'text-[#10B981]'}`}>
            {formatCurrency(totalDebt, currency)}
          </p>
        </div>
      </div>

      <div className="relative max-w-md">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher un fournisseur, contact, téléphone..."
          className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-4 py-2.5 text-xs"
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredSuppliers.map((s) => {
          const orderCount = purchases.filter((p) => p.supplier_id === s.id && p.status !== 'cancelled').length;
          return (
            <div key={s.id} className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 text-[#0875F9] flex items-center justify-center">
                    <Truck className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[#071F49]">{s.name}</h3>
                    <p className="text-xs text-slate-500">{s.contact_name || 'Contact principal'}</p>
                  </div>
                </div>
                <button
                  onClick={() => openEdit(s)}
                  title="Modifier ce fournisseur"
                  className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-[#0875F9]"
                >
                  <Edit2 className="w-4 h-4" />
                </button>
              </div>

              <div className="text-xs text-slate-600 space-y-1">
                <p>Tél : {s.phone || '—'}</p>
                <p>Email : {s.email || '—'}</p>
                <p>
                  Commandes : <strong className="tabular-nums">{orderCount}</strong>
                </p>
              </div>

              <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] text-slate-400">Dette fournisseur</span>
                  <p
                    className={`text-sm font-extrabold tabular-nums ${
                      s.balance_owed > 0 ? 'text-[#EF4444]' : 'text-[#10B981]'
                    }`}
                  >
                    {formatCurrency(s.balance_owed, currency)}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setLedgerSupplier(s)}
                    title="Consulter et imprimer le Grand Livre fournisseur"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 text-[#0875F9] text-xs font-bold hover:bg-blue-100"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    Grand Livre
                  </button>
                  {s.balance_owed > 0 && (
                    <button
                      onClick={() => openPaymentModal(s)}
                      title="Enregistrer un règlement de dette fournisseur"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 text-[#10B981] text-xs font-bold hover:bg-emerald-100"
                    >
                      <Wallet className="w-3.5 h-3.5" />
                      Régler
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Modal Fiche Fournisseur */}
      <Modal
        isOpen={draft.modalOpen}
        onClose={handleCloseModal}
        title={editing ? 'Modifier fournisseur' : 'Nouveau fournisseur'}
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleSave} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Raison sociale <RequiredMark />
            </label>
            <input
              type="text"
              required
              placeholder="Ex : Caraïbe Distribution S.A."
              value={draft.form.name}
              onChange={(e) => updateForm({ name: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Interlocuteur</label>
            <input
              type="text"
              value={draft.form.contact_name}
              onChange={(e) => updateForm({ contact_name: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
            <PhoneInput value={draft.form.phone} onChange={(phone) => updateForm({ phone })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Email</label>
              <input
                type="email"
                value={draft.form.email}
                onChange={(e) => updateForm({ email: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Adresse</label>
              <input
                type="text"
                value={draft.form.address}
                onChange={(e) => updateForm({ address: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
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
              title="Enregistrer la fiche fournisseur"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              Enregistrer
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Règlement Fournisseur */}
      <Modal
        isOpen={Boolean(payTarget)}
        onClose={() => setPayTarget(null)}
        title={`Règlement fournisseur : ${payTarget?.name || ''}`}
        subtitle={`Solde actuel dû : ${payTarget ? formatCurrency(payTarget.balance_owed, currency) : ''}`}
        size="md"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleSettleDebt} className="space-y-3.5">
          {payTargetUnpaidPurchases.length > 0 && (
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Imputer à une commande spécifique (optionnel)
              </label>
              <select
                value={payPurchaseId}
                onChange={(e) => {
                  const id = e.target.value;
                  setPayPurchaseId(id);
                  const found = payTargetUnpaidPurchases.find((p) => p.id === id);
                  if (found && payTarget) {
                    const remainingOnPurchase = Math.max(0, found.total_amount - found.paid_amount);
                    setPayAmt(Math.min(payTarget.balance_owed, remainingOnPurchase).toFixed(2));
                  }
                }}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                <option value="">Règlement global sur le compte fournisseur</option>
                {payTargetUnpaidPurchases.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.purchase_number} — Reste dû : {formatCurrency(p.total_amount - p.paid_amount, currency)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Montant réglé ({currency}) <RequiredMark />
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={payTarget?.balance_owed}
                required
                value={payAmt}
                onChange={(e) => setPayAmt(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Mode de paiement <RequiredMark />
              </label>
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as SupplierPaymentMethod)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white font-semibold"
              >
                {(Object.keys(SUPPLIER_PAYMENT_METHOD_LABELS) as SupplierPaymentMethod[]).map((method) => (
                  <option key={method} value={method}>
                    {SUPPLIER_PAYMENT_METHOD_LABELS[method]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Référence / Bordereau (optionnel)
              </label>
              <input
                type="text"
                value={payReference}
                onChange={(e) => setPayReference(e.target.value)}
                placeholder="Ex: CHQ-4092, TX-MonCash..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Note interne (optionnel)</label>
              <input
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                placeholder="Observation..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          </div>

          {payMethod === 'cash' && (
            <label className="flex items-center gap-2 text-xs font-semibold text-[#071F49] bg-slate-50 p-3 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={deductCashRegister}
                onChange={(e) => setDeductCashRegister(e.target.checked)}
                className="rounded border-slate-300"
              />
              Déduire ce décaissement de la caisse ouverte (mouvement de sortie automatique)
            </label>
          )}

          {payError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {payError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setPayTarget(null)}
              title="Annuler le règlement"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={payBusy}
              title="Confirmer le règlement fournisseur"
              className="px-4 py-2 rounded-xl bg-[#10B981] text-white text-xs font-bold hover:bg-[#059669] disabled:opacity-50"
            >
              {payBusy ? 'Enregistrement...' : 'Confirmer le règlement'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Grand Livre Fournisseur */}
      <Modal
        isOpen={Boolean(activeLedger)}
        onClose={() => setLedgerSupplier(null)}
        title={`Grand Livre Fournisseur : ${activeLedger?.supplier.name || ''}`}
        subtitle={`Historique complet des commandes et règlements · ${activeLedger?.purchasesCount || 0} commande(s), ${
          activeLedger?.paymentsCount || 0
        } règlement(s)`}
        size="xl"
      >
        {activeLedger && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200">
                <span className="text-[11px] font-bold uppercase text-slate-400">Total Commandes</span>
                <p className="text-lg font-extrabold text-[#071F49] tabular-nums mt-0.5">
                  {formatCurrency(activeLedger.totalPurchases, currency)}
                </p>
              </div>
              <div className="bg-emerald-50/60 rounded-xl p-3.5 border border-emerald-200">
                <span className="text-[11px] font-bold uppercase text-[#10B981]">Total Réglé</span>
                <p className="text-lg font-extrabold text-[#10B981] tabular-nums mt-0.5">
                  {formatCurrency(activeLedger.totalPaid, currency)}
                </p>
              </div>
              <div className="bg-red-50/60 rounded-xl p-3.5 border border-red-200">
                <span className="text-[11px] font-bold uppercase text-[#EF4444]">Solde Dû Actuel</span>
                <p className="text-lg font-extrabold text-[#EF4444] tabular-nums mt-0.5">
                  {formatCurrency(activeLedger.balanceOwed, currency)}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 overflow-hidden max-h-[50vh] overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 sticky top-0">
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Référence</th>
                    <th className="py-2.5 px-3">Libellé / Mode</th>
                    <th className="py-2.5 px-3 text-right">Débit (Achat)</th>
                    <th className="py-2.5 px-3 text-right">Crédit (Payé)</th>
                    <th className="py-2.5 px-3 text-right">Solde Dû</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeLedger.entries.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        Aucune opération enregistrée pour ce fournisseur.
                      </td>
                    </tr>
                  ) : (
                    activeLedger.entries.map((entry) => (
                      <tr key={entry.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3 text-slate-500 tabular-nums whitespace-nowrap">
                          {formatDateTime(entry.date, settings?.date_format)}
                        </td>
                        <td className="py-2.5 px-3 font-mono font-bold text-[#071F49]">{entry.reference}</td>
                        <td className="py-2.5 px-3">
                          <p className="font-semibold text-[#071F49]">{entry.label}</p>
                          {entry.methodLabel && (
                            <p className="text-[10.5px] text-slate-500">{entry.methodLabel}</p>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-[#071F49]">
                          {entry.debit > 0 ? formatCurrency(entry.debit, currency) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-[#10B981]">
                          {entry.credit > 0 ? formatCurrency(entry.credit, currency) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-extrabold text-[#071F49]">
                          {formatCurrency(entry.runningBalance, currency)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handlePrintLedger}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
                >
                  <Printer className="w-3.5 h-3.5" /> Imprimer A4
                </button>
                <button
                  type="button"
                  onClick={handleExportLedgerPdf}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
                >
                  <FileDown className="w-3.5 h-3.5" /> Exporter PDF A4
                </button>
              </div>
              {activeLedger.balanceOwed > 0 && (
                <button
                  type="button"
                  onClick={() => openPaymentModal(activeLedger.supplier)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#10B981] text-white text-xs font-bold hover:bg-[#059669]"
                >
                  <Wallet className="w-3.5 h-3.5" /> Enregistrer un règlement
                </button>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
