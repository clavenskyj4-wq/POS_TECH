import React, { useEffect, useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../offline/dexieDb';
import { useTenant } from '../../contexts/TenantContext';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Modal } from './Modal';
import { PhoneInput } from './PhoneInput';
import { RequiredMark } from '../../utils/formValidation';
import { generateUuid } from '../../utils/formatters';
import { generateEAN13, generateSKU } from '../../utils/barcode';
import { sanitizePhoneForStorage } from '../../utils/countryCodes';
import { isValidEmail, isValidPhoneNumber } from '../../utils/validators';
import { enqueueSyncOperation } from '../../sync/syncEngine';
import { recordAuditEvent } from '../../services/auditService';
import type {
  Category,
  Customer,
  Employee,
  EmployeeContractType,
  EmployeePayFrequency,
  Product,
  Store,
  StoreType,
  Supplier,
} from '../../types/database';

interface QuickAddFkButtonProps {
  onClick: () => void;
  title: string;
  label?: string;
}

export const QuickAddFkButton: React.FC<QuickAddFkButtonProps> = ({
  onClick,
  title,
  label = 'Ajouter',
}) => (
  <button
    type="button"
    onClick={onClick}
    title={title}
    className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-blue-50 dark:bg-[#1D2D49] hover:bg-[#0875F9] text-[#0875F9] dark:text-[#38BDF8] hover:text-white border border-blue-200 dark:border-slate-600 text-xs font-bold whitespace-nowrap shrink-0 transition-colors"
  >
    <Plus className="w-3.5 h-3.5 shrink-0" />
    <span>{label}</span>
  </button>
);

const CATEGORY_COLORS = ['#0875F9', '#10B981', '#7042DB', '#F59E0B', '#EF4444', '#0EA5E9'];

/* ------------------------------------------------------------------ */
/* 1. QuickCategoryModal                                               */
/* ------------------------------------------------------------------ */
export const QuickCategoryModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onCreated: (cat: Category) => void;
  zIndexClass?: string;
}> = ({ isOpen, onClose, onCreated, zIndexClass = 'z-[70]' }) => {
  const { activeTenantId } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();

  const [name, setName] = useState('');
  const [color, setColor] = useState(CATEGORY_COLORS[0]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setName('');
      setColor(CATEGORY_COLORS[0]);
      setError(null);
    }
  }, [isOpen]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const clean = name.trim();
    if (clean.length < 2) {
      setError('Veuillez saisir un nom de catégorie (au moins 2 caractères).');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const existingCats = await db.categories.where('tenant_id').equals(activeTenantId).toArray();
      const duplicate = existingCats.find((c) => c.name.trim().toLowerCase() === clean.toLowerCase());
      if (duplicate) {
        onCreated(duplicate);
        onClose();
        showToast('Catégorie sélectionnée', `La catégorie « ${duplicate.name} » existe déjà.`, 'info');
        return;
      }
      const now = new Date().toISOString();
      const cat: Category = {
        id: generateUuid(),
        tenant_id: activeTenantId,
        name: clean,
        icon: 'Tag',
        color,
        sort_order: existingCats.length + 1,
        created_at: now,
        updated_at: now,
      };
      await db.categories.add(cat);
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'categories',
        operation: 'upsert',
        recordId: cat.id,
        payload: cat,
      });
      await recordAuditEvent({
        tenantId: activeTenantId,
        userId: user?.id || 'system',
        userName: user?.full_name || 'Utilisateur',
        operationType: 'system_event',
        action: 'category.quick_create',
        entityType: 'product',
        entityId: cat.id,
        entityLabel: cat.name,
        details: `Ajout rapide catégorie : ${cat.name}`,
      });
      showToast('Catégorie ajoutée', `« ${cat.name} » a été créée et sélectionnée.`, 'success');
      onCreated(cat);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      zIndexClass={zIndexClass}
      title="Ajout rapide — Catégorie"
      subtitle="Créez la catégorie sans quitter votre formulaire en cours"
      size="sm"
    >
      <form noValidate onSubmit={handleCreate} className="space-y-4">
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">
            Nom de la catégorie <RequiredMark />
          </label>
          <input
            type="text"
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex : Boissons, Électronique..."
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1.5">Couleur</label>
          <div className="flex items-center gap-2">
            {CATEGORY_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                style={{ backgroundColor: c }}
                className={`w-7 h-7 rounded-full border-2 transition-transform ${
                  color === c ? 'border-[#071F49] scale-110' : 'border-transparent'
                }`}
                aria-label={`Couleur ${c}`}
              />
            ))}
          </div>
        </div>
        {error && (
          <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60"
          >
            {saving ? 'Ajout...' : 'Ajouter la catégorie'}
          </button>
        </div>
      </form>
    </Modal>
  );
};

/* ------------------------------------------------------------------ */
/* 2. QuickSupplierModal                                               */
/* ------------------------------------------------------------------ */
export const QuickSupplierModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onCreated: (sup: Supplier) => void;
  zIndexClass?: string;
}> = ({ isOpen, onClose, onCreated, zIndexClass = 'z-[70]' }) => {
  const { activeTenantId } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();

  const [name, setName] = useState('');
  const [contactName, setContactName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setName('');
      setContactName('');
      setPhone('');
      setEmail('');
      setAddress('');
      setError(null);
    }
  }, [isOpen]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setError('Le nom du fournisseur est obligatoire (au moins 2 caractères).');
      return;
    }
    if (email.trim() && !isValidEmail(email.trim())) {
      setError('Adresse e-mail invalide.');
      return;
    }
    const cleanPhone = sanitizePhoneForStorage(phone);
    if (cleanPhone && !isValidPhoneNumber(cleanPhone)) {
      setError('Numéro de téléphone invalide.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const existing = await db.suppliers.where('tenant_id').equals(activeTenantId).toArray();
      const dup = existing.find((s) => s.name.trim().toLowerCase() === cleanName.toLowerCase());
      if (dup) {
        onCreated(dup);
        onClose();
        showToast('Fournisseur sélectionné', `« ${dup.name} » existe déjà et a été sélectionné.`, 'info');
        return;
      }
      const now = new Date().toISOString();
      const supplier: Supplier = {
        id: generateUuid(),
        tenant_id: activeTenantId,
        name: cleanName,
        contact_name: contactName.trim() || undefined,
        phone: cleanPhone || undefined,
        email: email.trim() || undefined,
        address: address.trim() || undefined,
        balance_owed: 0,
        created_at: now,
        updated_at: now,
      };
      await db.suppliers.add(supplier);
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'suppliers',
        operation: 'upsert',
        recordId: supplier.id,
        payload: supplier,
      });
      await recordAuditEvent({
        tenantId: activeTenantId,
        userId: user?.id || 'system',
        userName: user?.full_name || 'Utilisateur',
        operationType: 'system_event',
        action: 'supplier.quick_create',
        entityType: 'supplier',
        entityId: supplier.id,
        entityLabel: supplier.name,
        details: `Ajout rapide fournisseur : ${supplier.name}`,
      });
      showToast('Fournisseur ajouté', `« ${supplier.name} » a été créé et sélectionné.`, 'success');
      onCreated(supplier);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      zIndexClass={zIndexClass}
      title="Ajout rapide — Fournisseur"
      subtitle="Ajoutez ce fournisseur directement sans fermer le formulaire parent"
      size="md"
    >
      <form noValidate onSubmit={handleCreate} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Nom du fournisseur / entreprise <RequiredMark />
            </label>
            <input
              type="text"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex : Distributeur Caraïbe SA"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Nom du contact</label>
            <input
              type="text"
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="Ex : Marc Antoine"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">E-mail</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="contact@fournisseur.com"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
            <PhoneInput value={phone} onChange={setPhone} />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1">Adresse</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Adresse ou ville"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>
        {error && (
          <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60"
          >
            {saving ? 'Ajout...' : 'Ajouter le fournisseur'}
          </button>
        </div>
      </form>
    </Modal>
  );
};

/* ------------------------------------------------------------------ */
/* 3. QuickCustomerModal                                               */
/* ------------------------------------------------------------------ */
export const QuickCustomerModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onCreated: (customer: Customer) => void;
  zIndexClass?: string;
}> = ({ isOpen, onClose, onCreated, zIndexClass = 'z-[70]' }) => {
  const { activeTenantId } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [creditAuthorized, setCreditAuthorized] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setFullName('');
      setPhone('');
      setEmail('');
      setAddress('');
      setCreditAuthorized(true);
      setError(null);
    }
  }, [isOpen]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleanName = fullName.trim();
    if (cleanName.length < 2) {
      setError('Le nom complet du client est obligatoire.');
      return;
    }
    if (email.trim() && !isValidEmail(email.trim())) {
      setError('Adresse e-mail invalide.');
      return;
    }
    const cleanPhone = sanitizePhoneForStorage(phone);
    if (cleanPhone && !isValidPhoneNumber(cleanPhone)) {
      setError('Numéro de téléphone invalide.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const now = new Date().toISOString();
      const customer: Customer = {
        id: generateUuid(),
        tenant_id: activeTenantId,
        full_name: cleanName,
        phone: cleanPhone || undefined,
        email: email.trim() || undefined,
        address: address.trim() || undefined,
        credit_authorized: creditAuthorized,
        balance_due: 0,
        store_credit_balance: 0,
        loyalty_points: 0,
        loyalty_lifetime_points: 0,
        loyalty_tier: 'bronze',
        total_spent: 0,
        visit_count: 0,
        created_at: now,
        updated_at: now,
      };
      await db.customers.add(customer);
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'customers',
        operation: 'upsert',
        recordId: customer.id,
        payload: customer,
      });
      await recordAuditEvent({
        tenantId: activeTenantId,
        userId: user?.id || 'system',
        userName: user?.full_name || 'Utilisateur',
        operationType: 'system_event',
        action: 'customer.quick_create',
        entityType: 'customer',
        entityId: customer.id,
        entityLabel: customer.full_name,
        details: `Ajout rapide client : ${customer.full_name}`,
      });
      showToast('Client ajouté', `« ${customer.full_name} » a été créé et sélectionné.`, 'success');
      onCreated(customer);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      zIndexClass={zIndexClass}
      title="Ajout rapide — Client"
      subtitle="Créez le client sans quitter le formulaire en cours"
      size="md"
    >
      <form noValidate onSubmit={handleCreate} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Nom complet <RequiredMark />
            </label>
            <input
              type="text"
              required
              autoFocus
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ex : Jean Baptiste"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
            <PhoneInput value={phone} onChange={setPhone} />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">E-mail</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="client@email.com"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Adresse</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Quartier, ville..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs font-semibold text-[#071F49] cursor-pointer">
          <input
            type="checkbox"
            checked={creditAuthorized}
            onChange={(e) => setCreditAuthorized(e.target.checked)}
            className="rounded border-slate-300 text-[#0875F9]"
          />
          Autoriser le paiement à crédit pour ce client
        </label>
        {error && (
          <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60"
          >
            {saving ? 'Ajout...' : 'Ajouter le client'}
          </button>
        </div>
      </form>
    </Modal>
  );
};

/* ------------------------------------------------------------------ */
/* 4. QuickProductModal (includes QuickCategory & QuickSupplier)       */
/* ------------------------------------------------------------------ */
export const QuickProductModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onCreated: (product: Product) => void;
  zIndexClass?: string;
}> = ({ isOpen, onClose, onCreated, zIndexClass = 'z-[70]' }) => {
  const { activeTenantId, settings, activeStoreId } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();

  const categories =
    useLiveQuery(() => db.categories.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const suppliers =
    useLiveQuery(() => db.suppliers.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];

  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [purchasePrice, setPurchasePrice] = useState('0');
  const [salePrice, setSalePrice] = useState('');
  const [stockQty, setStockQty] = useState('0');
  const [unit, setUnit] = useState('unité');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [quickCatOpen, setQuickCatOpen] = useState(false);
  const [quickSupOpen, setQuickSupOpen] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setName('');
      setCategoryId(categories[0]?.id || '');
      setSupplierId('');
      setSku(generateSKU('PROD', Math.floor(Math.random() * 900) + 100));
      setBarcode(generateEAN13());
      setPurchasePrice('0');
      setSalePrice('');
      setStockQty('0');
      setUnit('unité');
      setError(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && !categoryId && categories.length > 0) {
      setCategoryId(categories[0].id);
    }
  }, [isOpen, categoryId, categories]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setError('Le nom du produit est obligatoire.');
      return;
    }
    if (!categoryId) {
      setError('Veuillez sélectionner ou créer une catégorie.');
      return;
    }
    const buy = Number(purchasePrice) || 0;
    const sell = Number(salePrice);
    if (!Number.isFinite(sell) || sell <= 0) {
      setError('Le prix de vente doit être supérieur à 0.');
      return;
    }
    const qty = Math.max(0, Math.floor(Number(stockQty) || 0));
    setSaving(true);
    setError(null);
    try {
      const now = new Date().toISOString();
      const supObj = supplierId ? suppliers.find((s) => s.id === supplierId) : undefined;
      const product: Product = {
        id: generateUuid(),
        tenant_id: activeTenantId,
        category_id: categoryId,
        sku: sku.trim() || generateSKU('PROD', Math.floor(Math.random() * 900) + 100),
        barcode: barcode.trim() || generateEAN13(),
        name: cleanName,
        purchase_price: buy,
        sale_price: sell,
        stock_qty: qty,
        min_stock_threshold: settings?.low_stock_default_threshold ?? 10,
        unit: unit.trim() || 'unité',
        supplier_id: supObj?.id,
        supplier_name: supObj?.name,
        is_active: true,
        created_at: now,
        updated_at: now,
      };
      await db.products.add(product);
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'products',
        operation: 'upsert',
        recordId: product.id,
        payload: product,
      });

      const stores = await db.stores.where('tenant_id').equals(activeTenantId).toArray();
      const targetStoreId = activeStoreId || stores[0]?.id;
      if (targetStoreId) {
        const ss = {
          id: generateUuid(),
          tenant_id: activeTenantId,
          store_id: targetStoreId,
          product_id: product.id,
          quantity: qty,
          min_stock_threshold: product.min_stock_threshold,
          updated_at: now,
        };
        await db.storeStocks.add(ss);
        await enqueueSyncOperation({
          tenantId: activeTenantId,
          tableName: 'store_stocks',
          operation: 'upsert',
          recordId: ss.id,
          payload: ss,
        });
      }

      await recordAuditEvent({
        tenantId: activeTenantId,
        userId: user?.id || 'system',
        userName: user?.full_name || 'Utilisateur',
        operationType: 'product_create',
        action: 'product.quick_create',
        entityType: 'product',
        entityId: product.id,
        entityLabel: product.name,
        details: `Ajout rapide produit : ${product.name}`,
      });
      showToast('Produit ajouté', `« ${product.name} » a été créé et sélectionné.`, 'success');
      onCreated(product);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        zIndexClass={zIndexClass}
        title="Ajout rapide — Produit"
        subtitle="Créez le produit et sélectionnez-le immédiatement dans votre formulaire"
        size="md"
      >
        <form noValidate onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom du produit <RequiredMark />
              </label>
              <input
                type="text"
                required
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex : Huile Végétale 1L"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Catégorie <RequiredMark />
              </label>
              <div className="flex items-center gap-1.5">
                <select
                  required
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">Sélectionner...</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickCatOpen(true)}
                  title="Créer une nouvelle catégorie sans fermer"
                  label="+"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Fournisseur</label>
              <div className="flex items-center gap-1.5">
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">Aucun</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickSupOpen(true)}
                  title="Créer un nouveau fournisseur sans fermer"
                  label="+"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Prix d&apos;achat ({settings?.currency || 'HTG'})
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={purchasePrice}
                onChange={(e) => setPurchasePrice(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Prix de vente ({settings?.currency || 'HTG'}) <RequiredMark />
              </label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                required
                value={salePrice}
                onChange={(e) => setSalePrice(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Stock initial</label>
              <input
                type="number"
                min="0"
                value={stockQty}
                onChange={(e) => setStockQty(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Unité</label>
              <input
                type="text"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">SKU</label>
              <input
                type="text"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Code-barres</label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={() => setBarcode(generateEAN13())}
                  title="Générer un nouveau code-barres EAN-13"
                  className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#0875F9]" />
                </button>
              </div>
            </div>
          </div>

          {error && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60"
            >
              {saving ? 'Ajout...' : 'Ajouter le produit'}
            </button>
          </div>
        </form>
      </Modal>

      <QuickCategoryModal
        isOpen={quickCatOpen}
        onClose={() => setQuickCatOpen(false)}
        zIndexClass="z-[80]"
        onCreated={(cat) => setCategoryId(cat.id)}
      />
      <QuickSupplierModal
        isOpen={quickSupOpen}
        onClose={() => setQuickSupOpen(false)}
        zIndexClass="z-[80]"
        onCreated={(sup) => setSupplierId(sup.id)}
      />
    </>
  );
};

/* ------------------------------------------------------------------ */
/* 5. QuickStoreModal                                                  */
/* ------------------------------------------------------------------ */
export const QuickStoreModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onCreated: (store: Store) => void;
  zIndexClass?: string;
}> = ({ isOpen, onClose, onCreated, zIndexClass = 'z-[70]' }) => {
  const { activeTenantId } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [storeType, setStoreType] = useState<StoreType>('retail');
  const [city, setCity] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setName('');
      setCode(`MAG-${Math.floor(Math.random() * 900) + 100}`);
      setStoreType('retail');
      setCity('');
      setError(null);
    }
  }, [isOpen]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setError('Le nom du magasin ou dépôt est obligatoire.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const existingStores = await db.stores.where('tenant_id').equals(activeTenantId).toArray();
      const now = new Date().toISOString();
      const store: Store = {
        id: generateUuid(),
        tenant_id: activeTenantId,
        name: cleanName,
        code: code.trim() || `MAG-${existingStores.length + 1}`,
        store_type: storeType,
        city: city.trim() || undefined,
        is_default: existingStores.length === 0,
        is_active: true,
        created_at: now,
        updated_at: now,
      };
      await db.stores.add(store);
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'stores',
        operation: 'upsert',
        recordId: store.id,
        payload: store,
      });
      await recordAuditEvent({
        tenantId: activeTenantId,
        userId: user?.id || 'system',
        userName: user?.full_name || 'Utilisateur',
        operationType: 'store_create',
        action: 'store.quick_create',
        entityType: 'store',
        entityId: store.id,
        entityLabel: store.name,
        details: `Ajout rapide magasin : ${store.name}`,
      });
      showToast('Magasin ajouté', `« ${store.name} » a été créé et sélectionné.`, 'success');
      onCreated(store);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      zIndexClass={zIndexClass}
      title="Ajout rapide — Magasin / Dépôt"
      subtitle="Créez un point de vente ou entrepôt sans fermer votre formulaire"
      size="sm"
    >
      <form noValidate onSubmit={handleCreate} className="space-y-4">
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">
            Nom du magasin / dépôt <RequiredMark />
          </label>
          <input
            type="text"
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex : Succursale Delmas 33"
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Code</label>
            <input
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Type</label>
            <select
              value={storeType}
              onChange={(e) => setStoreType(e.target.value as StoreType)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="retail">Point de vente</option>
              <option value="warehouse">Dépôt / Entrepôt</option>
            </select>
          </div>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Ville / Zone</label>
          <input
            type="text"
            value={city}
            onChange={(e) => setCity(e.target.value)}
            placeholder="Ex : Port-au-Prince"
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        {error && (
          <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60"
          >
            {saving ? 'Ajout...' : 'Ajouter le magasin'}
          </button>
        </div>
      </form>
    </Modal>
  );
};

/* ------------------------------------------------------------------ */
/* 6. QuickEmployeeModal                                               */
/* ------------------------------------------------------------------ */
export const QuickEmployeeModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onCreated: (emp: Employee) => void;
  zIndexClass?: string;
}> = ({ isOpen, onClose, onCreated, zIndexClass = 'z-[70]' }) => {
  const { activeTenantId, settings } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();

  const stores =
    useLiveQuery(() => db.stores.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];

  const [fullName, setFullName] = useState('');
  const [jobTitle, setJobTitle] = useState('Caissier / Vendeur');
  const [department, setDepartment] = useState('Vente & Caisse');
  const [phone, setPhone] = useState('');
  const [baseSalary, setBaseSalary] = useState('0');
  const [contractType, setContractType] = useState<EmployeeContractType>('cdi');
  const [payFrequency, setPayFrequency] = useState<EmployeePayFrequency>('monthly');
  const [storeId, setStoreId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [quickStoreOpen, setQuickStoreOpen] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setFullName('');
      setJobTitle('Caissier / Vendeur');
      setDepartment('Vente & Caisse');
      setPhone('');
      setBaseSalary('0');
      setContractType('cdi');
      setPayFrequency('monthly');
      setStoreId(stores[0]?.id || '');
      setError(null);
    }
  }, [isOpen]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleanName = fullName.trim();
    if (cleanName.length < 2) {
      setError("Le nom complet de l'employé est obligatoire.");
      return;
    }
    const cleanPhone = sanitizePhoneForStorage(phone);
    if (cleanPhone && !isValidPhoneNumber(cleanPhone)) {
      setError('Numéro de téléphone invalide.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const existingEmps = await db.employees.where('tenant_id').equals(activeTenantId).toArray();
      const now = new Date().toISOString();
      const selectedStore = storeId ? stores.find((s) => s.id === storeId) : undefined;
      const emp: Employee = {
        id: generateUuid(),
        tenant_id: activeTenantId,
        employee_code: `EMP-${String(existingEmps.length + 1).padStart(4, '0')}`,
        full_name: cleanName,
        phone: cleanPhone || undefined,
        job_title: jobTitle.trim() || 'Employé',
        department,
        contract_type: contractType,
        hire_date: now.slice(0, 10),
        base_salary: Math.max(0, Number(baseSalary) || 0),
        pay_frequency: payFrequency,
        status: 'active',
        store_id: selectedStore?.id,
        store_name: selectedStore?.name,
        created_at: now,
        updated_at: now,
      };
      await db.employees.add(emp);
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'employees',
        operation: 'upsert',
        recordId: emp.id,
        payload: emp,
      });
      await recordAuditEvent({
        tenantId: activeTenantId,
        userId: user?.id || 'system',
        userName: user?.full_name || 'Utilisateur',
        operationType: 'employee_create',
        action: 'employee.quick_create',
        entityType: 'employee',
        entityId: emp.id,
        entityLabel: emp.full_name,
        details: `Ajout rapide employé : ${emp.full_name}`,
      });
      showToast('Employé ajouté', `« ${emp.full_name} » a été créé et sélectionné.`, 'success');
      onCreated(emp);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        zIndexClass={zIndexClass}
        title="Ajout rapide — Employé"
        subtitle="Créez un employé sans fermer votre formulaire RH en cours"
        size="md"
      >
        <form noValidate onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom complet <RequiredMark />
              </label>
              <input
                type="text"
                required
                autoFocus
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Ex : Nadège Pierre"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Poste</label>
              <input
                type="text"
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Département</label>
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="Vente & Caisse">Vente &amp; Caisse</option>
                <option value="Logistique & Stock">Logistique &amp; Stock</option>
                <option value="Administration">Administration</option>
                <option value="Finance & Comptabilité">Finance &amp; Comptabilité</option>
                <option value="Service Client">Service Client</option>
                <option value="Livraison">Livraison</option>
                <option value="Autre">Autre</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Salaire de base ({settings?.currency || 'HTG'})
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={baseSalary}
                onChange={(e) => setBaseSalary(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Magasin affecté</label>
              <div className="flex items-center gap-1.5">
                <select
                  value={storeId}
                  onChange={(e) => setStoreId(e.target.value)}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">Tous / Siège</option>
                  {stores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickStoreOpen(true)}
                  title="Créer un nouveau magasin sans fermer"
                  label="+"
                />
              </div>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
              <PhoneInput value={phone} onChange={setPhone} />
            </div>
          </div>
          {error && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60"
            >
              {saving ? 'Ajout...' : "Ajouter l'employé"}
            </button>
          </div>
        </form>
      </Modal>

      <QuickStoreModal
        isOpen={quickStoreOpen}
        onClose={() => setQuickStoreOpen(false)}
        zIndexClass="z-[80]"
        onCreated={(st) => setStoreId(st.id)}
      />
    </>
  );
};
