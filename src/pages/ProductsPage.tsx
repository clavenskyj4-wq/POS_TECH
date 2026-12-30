import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Search,
  ScanBarcode,
  Edit2,
  Trash2,
  Sparkles,
  Printer,
  Upload,
  Link2,
  TrendingUp,
  CheckCircle2,
  CalendarClock,
  X,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  RotateCcw,
  Globe,
  Check,
  FileDown,
  FileSpreadsheet,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts, type ProductDraft } from '../contexts/DraftContext';
import { BrandLoader } from '../components/common/BrandLoader';
import { ProductImage } from '../components/common/ProductImage';
import { BarcodeSvg } from '../components/common/BarcodeSvg';
import { ProductLabelPreview } from '../components/products/ProductLabelPreview';
import {
  BUILT_IN_LABEL_TEMPLATES,
  LABEL_LAYOUT_OPTIONS,
  mergeProductLabelConfig,
} from '../utils/labelTemplates';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import {
  QuickAddFkButton,
  QuickCategoryModal,
  QuickSupplierModal,
} from '../components/common/QuickEntityModals';
import { ProductImportModal } from '../components/products/ProductImportModal';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { recordAuditEvent } from '../services/auditService';
import {
  exportProductsCatalogExcel,
  exportProductsCatalogPdf,
} from '../services/reportService';
import { productSchema } from '../utils/validators';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { generateEAN13, generateSKU } from '../utils/barcode';
import { formatCurrency, formatDate, generateUuid } from '../utils/formatters';
import {
  STANDARD_PRODUCT_IMG_SIZE,
  standardizeProductImageToWebP,
  standardizeOnlineProductHitToWebP,
  searchOnlineProductImages,
  uploadProductImageToSupabaseStorage,
  type OnlineProductImageHit,
} from '../utils/imageHelper';
import {
  printBarcodeLabels,
  exportBarcodeLabelsPdf,
  type BarcodeLabelLayout,
} from '../services/barcodeLabelService';
import type { Product, ProductBarcode } from '../types/database';

type ProductSortKey =
  | 'name'
  | 'category'
  | 'barcode'
  | 'purchase_price'
  | 'sale_price'
  | 'mbb'
  | 'expiration_date'
  | 'stock_qty';

type ExpFilter = 'all' | 'expired' | 'soon_30' | 'valid' | 'none';

const EMPTY_PRODUCT_FORM: ProductDraft['form'] = {
  name: '',
  sku: '',
  barcode: '',
  category_id: '',
  purchase_price: '',
  sale_price: '',
  stock_qty: '0',
  min_stock_threshold: '10',
  unit: 'unité',
  expiration_date: '',
  supplier_id: '',
  image_url: '',
  description: '',
};

export const ProductsPage: React.FC = () => {
  const { activeTenant, activeTenantId, settings } = useTenant();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();
  const { drafts, setDraft, clearDraft } = useDrafts();

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [expFilter, setExpFilter] = useState<ExpFilter>('all');
  const [expBefore, setExpBefore] = useState('');
  const [sortKey, setSortKey] = useState<ProductSortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const [barcodeModalProduct, setBarcodeModalProduct] = useState<Product | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);
  const [imageSearchQuery, setImageSearchQuery] = useState('');
  const [imageSearchBusy, setImageSearchBusy] = useState(false);
  const [imageSearchResults, setImageSearchResults] = useState<OnlineProductImageHit[]>([]);
  const [imageSearchDone, setImageSearchDone] = useState(false);
  const [selectingHitId, setSelectingHitId] = useState<string | null>(null);
  const searchReqRef = useRef(0);
  const [imageProcessing, setImageProcessing] = useState(false);
  const [storageStatusNotice, setStorageStatusNotice] = useState<string | null>(null);
  const [pendingWebpBlob, setPendingWebpBlob] = useState<Blob | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);
  const [extraBarcodeInput, setExtraBarcodeInput] = useState('');
  const [bulkLabelsOpen, setBulkLabelsOpen] = useState(false);
  const [labelQuantities, setLabelQuantities] = useState<Record<string, number>>({});
  const [labelSearch, setLabelSearch] = useState('');
  const labelConfig = useMemo(
    () => mergeProductLabelConfig(settings?.product_label_config),
    [settings?.product_label_config]
  );
  const [labelTemplateId, setLabelTemplateId] = useState<string>(() => labelConfig.default_template_id);
  const [labelLayout, setLabelLayout] = useState<BarcodeLabelLayout>(() => labelConfig.default_layout);
  const [labelShowPrice, setLabelShowPrice] = useState(() => labelConfig.show_price);
  const [labelShowSku, setLabelShowSku] = useState(() => labelConfig.show_sku);
  const [labelShowExp, setLabelShowExp] = useState(() => labelConfig.show_expiration);
  const [labelShowCompany, setLabelShowCompany] = useState(() => labelConfig.show_company_name);
  const [labelBusy, setLabelBusy] = useState(false);

  useEffect(() => {
    setLabelTemplateId(labelConfig.default_template_id);
    setLabelLayout(labelConfig.default_layout);
    setLabelShowPrice(labelConfig.show_price);
    setLabelShowSku(labelConfig.show_sku);
    setLabelShowExp(labelConfig.show_expiration);
    setLabelShowCompany(labelConfig.show_company_name);
  }, [
    labelConfig.default_template_id,
    labelConfig.default_layout,
    labelConfig.show_price,
    labelConfig.show_sku,
    labelConfig.show_expiration,
    labelConfig.show_company_name,
  ]);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [quickCatOpen, setQuickCatOpen] = useState(false);
  const [quickSupOpen, setQuickSupOpen] = useState(false);

  const products = useLiveQuery(
    () => db.products.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const productBarcodes = useLiveQuery(
    () => db.productBarcodes.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];
  const categories = useLiveQuery(
    () => db.categories.where('tenant_id').equals(activeTenantId).sortBy('sort_order'),
    [activeTenantId]
  ) || [];
  const suppliers = useLiveQuery(
    () => db.suppliers.where('tenant_id').equals(activeTenantId).toArray(),
    [activeTenantId]
  ) || [];

  const productDraft = drafts.product;
  const modalOpen = Boolean(productDraft?.modalOpen);
  const form = productDraft?.form || EMPTY_PRODUCT_FORM;
  const imageMode = productDraft?.imageMode || 'file';
  const editing = useMemo(
    () => (productDraft?.editingId ? products.find((p) => p.id === productDraft.editingId) || null : null),
    [productDraft?.editingId, products]
  );

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const canWrite = hasPermission('products.write');

  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const toggleSort = (key: ProductSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const barcodesByProduct = useMemo(() => {
    const map = new Map<string, ProductBarcode[]>();
    for (const pb of productBarcodes) {
      const list = map.get(pb.product_id) || [];
      list.push(pb);
      map.set(pb.product_id, list);
    }
    return map;
  }, [productBarcodes]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayMs = today.getTime();

    const list = products.filter((p) => {
      if (catFilter !== 'all' && p.category_id !== catFilter) return false;
      const altBarcodes = barcodesByProduct.get(p.id) || [];
      const matchesAlt = altBarcodes.some((b) => b.barcode.toLowerCase().includes(q));
      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !p.barcode.toLowerCase().includes(q) &&
        !p.sku.toLowerCase().includes(q) &&
        !matchesAlt
      ) {
        return false;
      }

      if (expFilter !== 'all') {
        if (expFilter === 'none') {
          if (p.expiration_date) return false;
        } else {
          if (!p.expiration_date) return false;
          const targetMs = new Date(`${p.expiration_date}T00:00:00`).getTime();
          const diffDays = Math.ceil((targetMs - todayMs) / 86400_000);
          if (expFilter === 'expired' && diffDays >= 0) return false;
          if (expFilter === 'soon_30' && (diffDays < 0 || diffDays > 30)) return false;
          if (expFilter === 'valid' && diffDays <= 30) return false;
        }
      }

      if (expBefore) {
        if (!p.expiration_date || p.expiration_date > expBefore) return false;
      }

      return true;
    });

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sortKey) {
        case 'name':
          return a.name.localeCompare(b.name, 'fr') * dir;
        case 'category': {
          const ca = categoryMap.get(a.category_id)?.name || '';
          const cb = categoryMap.get(b.category_id)?.name || '';
          return ca.localeCompare(cb, 'fr') * dir;
        }
        case 'barcode':
          return a.barcode.localeCompare(b.barcode) * dir;
        case 'purchase_price':
          return (a.purchase_price - b.purchase_price) * dir;
        case 'sale_price':
          return (a.sale_price - b.sale_price) * dir;
        case 'mbb': {
          const ma = a.sale_price - a.purchase_price;
          const mb = b.sale_price - b.purchase_price;
          return (ma - mb) * dir;
        }
        case 'expiration_date': {
          if (!a.expiration_date && !b.expiration_date) return 0;
          if (!a.expiration_date) return 1;
          if (!b.expiration_date) return -1;
          return a.expiration_date.localeCompare(b.expiration_date) * dir;
        }
        case 'stock_qty':
          return (a.stock_qty - b.stock_qty) * dir;
      }
    });
  }, [products, barcodesByProduct, catFilter, search, expFilter, expBefore, sortKey, sortDir, categoryMap]);

  const handleAddExtraBarcode = async () => {
    if (!barcodeModalProduct) return;
    const code = extraBarcodeInput.trim();
    if (code.length < 3) {
      showToast('Code-barres invalide', 'Saisissez au moins 3 caractères.', 'warning');
      return;
    }
    const existsPrimary = products.some((p) => p.barcode.toLowerCase() === code.toLowerCase());
    const existsAlt = productBarcodes.some((b) => b.barcode.toLowerCase() === code.toLowerCase());
    if (existsPrimary || existsAlt) {
      showToast('Doublon détecté', 'Ce code-barres est déjà attribué à un produit.', 'warning');
      return;
    }
    const entry: ProductBarcode = {
      id: generateUuid(),
      tenant_id: activeTenantId,
      product_id: barcodeModalProduct.id,
      barcode: code,
      is_primary: false,
      created_at: new Date().toISOString(),
    };
    await db.productBarcodes.add(entry);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'product_barcodes',
      operation: 'upsert',
      recordId: entry.id,
      payload: entry,
    });
    setExtraBarcodeInput('');
    showToast('Code-barres ajouté', `${code} lié à ${barcodeModalProduct.name}.`, 'success');
  };

  const handleRemoveExtraBarcode = async (pb: ProductBarcode) => {
    await db.productBarcodes.delete(pb.id);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'product_barcodes',
      operation: 'delete',
      recordId: pb.id,
      payload: { id: pb.id, tenant_id: activeTenantId },
    });
    showToast('Code-barres retiré', `${pb.barcode} supprimé.`, 'info');
  };

  const updateForm = (patch: Partial<ProductDraft['form']>) => {
    setDraft('product', (prev) => ({
      modalOpen: prev?.modalOpen ?? true,
      editingId: prev?.editingId ?? null,
      imageMode: prev?.imageMode ?? 'file',
      form: { ...(prev?.form || EMPTY_PRODUCT_FORM), ...patch },
    }));
  };

  const setImageMode = (mode: 'file' | 'url' | 'search') => {
    setDraft('product', (prev) => ({
      modalOpen: prev?.modalOpen ?? true,
      editingId: prev?.editingId ?? null,
      imageMode: mode,
      form: prev?.form || EMPTY_PRODUCT_FORM,
    }));
    if (mode === 'search') {
      const candidate = (imageSearchQuery || form.name || form.barcode).trim();
      if (candidate.length >= 2) {
        setImageSearchQuery(candidate);
        if (!imageSearchDone && !imageSearchBusy) {
          void runOnlineImageSearch(candidate);
        }
      }
    }
  };

  const resetImageHelpers = (initialQuery = '') => {
    setPendingWebpBlob(null);
    setStorageStatusNotice(null);
    setImageSearchResults([]);
    setImageSearchDone(false);
    setImageSearchQuery(initialQuery);
  };

  const openCreate = () => {
    setFormError(null);
    setSavedBanner(null);
    resetImageHelpers('');
    // If an unfinished create draft already exists with content, re-open it instead of wiping!
    if (productDraft && !productDraft.editingId && productDraft.form.name.trim()) {
      setDraft('product', { ...productDraft, modalOpen: true });
      setImageSearchQuery(productDraft.form.name.trim());
      return;
    }
    setDraft('product', {
      modalOpen: true,
      editingId: null,
      imageMode: 'file',
      form: {
        ...EMPTY_PRODUCT_FORM,
        sku: generateSKU('PROD', products.length + 1),
        barcode: generateEAN13(),
        category_id: categories[0]?.id || '',
        min_stock_threshold: String(settings?.low_stock_default_threshold ?? 10),
      },
    });
  };

  const openEdit = (p: Product) => {
    setFormError(null);
    setSavedBanner(null);
    resetImageHelpers(p.name);
    const isRemoteUrl = Boolean(p.image_url && (p.image_url.startsWith('http://') || p.image_url.startsWith('https://')));
    setDraft('product', {
      modalOpen: true,
      editingId: p.id,
      imageMode: isRemoteUrl ? 'url' : 'file',
      form: {
        name: p.name || '',
        sku: p.sku || '',
        barcode: p.barcode || '',
        category_id: p.category_id || '',
        purchase_price: String(p.purchase_price ?? 0),
        sale_price: String(p.sale_price ?? 0),
        stock_qty: String(p.stock_qty ?? 0),
        min_stock_threshold: String(p.min_stock_threshold ?? 0),
        unit: p.unit || 'unité',
        expiration_date: p.expiration_date || '',
        supplier_id: p.supplier_id || '',
        image_url: p.image_url || '',
        description: p.description || '',
      },
    });
  };

  const closeModal = () => {
    setFormError(null);
    setSavedBanner(null);
    resetImageHelpers('');
    clearDraft('product');
  };

  const handleImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImageProcessing(true);
    setStorageStatusNotice(null);
    try {
      const std = await standardizeProductImageToWebP(file, STANDARD_PRODUCT_IMG_SIZE);
      setPendingWebpBlob(std.blob);
      updateForm({ image_url: std.dataUrl });
      setStorageStatusNotice(
        `Image standardisée (${std.width}×${std.height} px WebP · fond blanc #FFFFFF). Prête pour Supabase Storage.`
      );
    } catch (err) {
      showToast('Image invalide', err instanceof Error ? err.message : 'Impossible de charger cette image.', 'warning');
    } finally {
      setImageProcessing(false);
    }
  };

  const handleStandardizeUrl = async () => {
    const cleanUrl = form.image_url.trim();
    if (!cleanUrl || cleanUrl.startsWith('data:')) {
      showToast('URL requise', 'Entrez un lien https:// ou http:// valide avant de standardiser.', 'warning');
      return;
    }
    setImageProcessing(true);
    setStorageStatusNotice(null);
    try {
      const std = await standardizeProductImageToWebP(cleanUrl, STANDARD_PRODUCT_IMG_SIZE);
      setPendingWebpBlob(std.blob);
      updateForm({ image_url: std.dataUrl });
      setStorageStatusNotice(
        `Image importée et standardisée (${std.width}×${std.height} px WebP · fond #FFFFFF). Prête pour Supabase Storage.`
      );
    } catch {
      setStorageStatusNotice(
        'Le serveur distant bloque la conversion CORS directe : le lien HTTPS direct est conservé, ou utilisez « Rechercher en ligne ».'
      );
    } finally {
      setImageProcessing(false);
    }
  };

  const runOnlineImageSearch = async (rawQuery: string) => {
    const q = rawQuery.trim();
    if (q.length < 2) {
      showToast('Mot-clé requis', 'Saisissez au moins 2 caractères pour rechercher une image produit.', 'warning');
      return;
    }
    const reqId = ++searchReqRef.current;
    setImageSearchQuery(q);
    setImageSearchBusy(true);
    setImageSearchDone(false);
    try {
      const hits = await searchOnlineProductImages(q);
      if (reqId !== searchReqRef.current) return;
      setImageSearchResults(hits);
      setImageSearchDone(true);
    } catch {
      if (reqId !== searchReqRef.current) return;
      showToast('Recherche indisponible', 'Impossible de joindre les sources d’images en ligne.', 'warning');
    } finally {
      if (reqId === searchReqRef.current) {
        setImageSearchBusy(false);
      }
    }
  };

  const handleSearchOnlineImages = async () => {
    const q = (imageSearchQuery || form.name || form.barcode).trim();
    await runOnlineImageSearch(q);
  };

  const handleSelectOnlineHit = async (hit: OnlineProductImageHit) => {
    setSelectingHitId(hit.id);
    setImageProcessing(true);
    setStorageStatusNotice(null);
    try {
      const std = await standardizeOnlineProductHitToWebP(hit, STANDARD_PRODUCT_IMG_SIZE);
      setPendingWebpBlob(std.blob);
      updateForm({ image_url: std.dataUrl });
      setStorageStatusNotice(
        `Image « ${hit.title} » convertie en ${std.width}×${std.height} px WebP (#FFFFFF).`
      );
      showToast('Image importée', `${hit.sourceLabel} · 600×600 WebP prêt`, 'success');
    } catch (err) {
      showToast(
        'Import impossible',
        err instanceof Error ? err.message : 'Cette image externe n’a pas pu être importée.',
        'warning'
      );
    } finally {
      setSelectingHitId(null);
      setImageProcessing(false);
    }
  };

  // Live MBB (Marge Brute Bénéficiaire) computation
  const mbbStats = useMemo(() => {
    const buy = parseFloat(form.purchase_price) || 0;
    const sell = parseFloat(form.sale_price) || 0;
    const qty = parseInt(form.stock_qty, 10) || 0;
    const unitProfit = sell - buy;
    const marginOnSale = sell > 0 ? (unitProfit / sell) * 100 : 0;
    const markupOnCost = buy > 0 ? (unitProfit / buy) * 100 : 0;
    const stockProfit = unitProfit * Math.max(0, qty);
    return { buy, sell, unitProfit, marginOnSale, markupOnCost, stockProfit };
  }, [form.purchase_price, form.sale_price, form.stock_qty]);

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    setSavedBanner(null);

    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setFormError(reqErr);
      return;
    }

    const parsed = productSchema.safeParse(form);
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message || 'Champs invalides');
      return;
    }

    setSavingProduct(true);
    try {
      const now = new Date().toISOString();
      const id = editing ? editing.id : generateUuid();

      let finalImageUrl = parsed.data.image_url || undefined;
      let storageNote = '';

      if (pendingWebpBlob) {
        const uploaded = await uploadProductImageToSupabaseStorage(activeTenantId, id, pendingWebpBlob);
        if (uploaded.publicUrl) {
          finalImageUrl = uploaded.publicUrl;
          storageNote = ' Image sauvegardée sur Supabase Storage (600×600 WebP).';
        } else if (uploaded.error) {
          storageNote = ` Image WebP 600×600 enregistrée localement (${uploaded.error}).`;
        }
      }

      const selectedSupplier = parsed.data.supplier_id
        ? suppliers.find((s) => s.id === parsed.data.supplier_id)
        : undefined;

      const record: Product = {
        id,
        tenant_id: activeTenantId,
        category_id: parsed.data.category_id,
        sku: parsed.data.sku,
        barcode: parsed.data.barcode,
        name: parsed.data.name,
        description: parsed.data.description,
        image_url: finalImageUrl,
        visual_key: editing?.visual_key,
        purchase_price: parsed.data.purchase_price,
        sale_price: parsed.data.sale_price,
        stock_qty: parsed.data.stock_qty,
        min_stock_threshold: parsed.data.min_stock_threshold,
        unit: parsed.data.unit,
        expiration_date: parsed.data.expiration_date || undefined,
        supplier_id: selectedSupplier?.id || undefined,
        supplier_name: selectedSupplier?.name || undefined,
        is_active: true,
        created_at: editing ? editing.created_at : now,
        updated_at: now,
      };

      await db.products.put(record);

      const priceChanged =
        Boolean(editing) &&
        (editing!.sale_price !== record.sale_price || editing!.purchase_price !== record.purchase_price);

      await recordAuditEvent({
        tenantId: activeTenantId,
        userId: user?.id || '',
        userName: user?.full_name || 'Système',
        operationType: !editing ? 'product_create' : priceChanged ? 'price_change' : 'product_update',
        action: !editing
          ? `Création produit : ${record.name}`
          : priceChanged
            ? `Changement de prix : ${record.name}`
            : `Produit modifié : ${record.name}`,
        entityType: 'product',
        entityId: record.id,
        entityLabel: `${record.name} (${record.sku})`,
        oldValue: editing
          ? `Achat ${formatCurrency(editing.purchase_price, currency)} · Vente ${formatCurrency(
              editing.sale_price,
              currency
            )} · Stock ${editing.stock_qty}`
          : undefined,
        newValue: `Achat ${formatCurrency(record.purchase_price, currency)} · Vente ${formatCurrency(
          record.sale_price,
          currency
        )} · Stock ${record.stock_qty}`,
        severity: priceChanged ? 'warning' : 'info',
        createdAt: now,
      });

      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'products',
        operation: 'upsert',
        recordId: record.id,
        payload: record,
      });

      showToast(editing ? 'Produit mis à jour' : 'Produit ajouté', record.name, 'success');
      setPendingWebpBlob(null);
      setStorageStatusNotice(null);

      // Keep the form open until user explicitly clicks Fermer!
      if (editing) {
        if (finalImageUrl && finalImageUrl !== form.image_url) {
          updateForm({ image_url: finalImageUrl });
        }
        setSavedBanner(
          `Modifications enregistrées pour « ${record.name} ».${storageNote} Cliquez sur Fermer lorsque vous avez terminé.`
        );
      } else {
        setSavedBanner(
          `« ${record.name} » enregistré !${storageNote} Saisissez le produit suivant ou cliquez sur Fermer.`
        );
        setImageSearchResults([]);
        setImageSearchDone(false);
        setImageSearchQuery('');
        setDraft('product', {
          modalOpen: true,
          editingId: null,
          imageMode: 'file',
          form: {
            ...EMPTY_PRODUCT_FORM,
            sku: generateSKU('PROD', products.length + 2),
            barcode: generateEAN13(),
            category_id: parsed.data.category_id,
            min_stock_threshold: String(settings?.low_stock_default_threshold ?? 10),
            unit: parsed.data.unit,
          },
        });
      }
    } finally {
      setSavingProduct(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const deleted = deleteTarget;
    await db.products.delete(deleted.id);
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Système',
      operationType: 'product_delete',
      action: `Produit supprimé : ${deleted.name}`,
      entityType: 'product',
      entityId: deleted.id,
      entityLabel: `${deleted.name} (${deleted.sku})`,
      oldValue: `Prix vente ${formatCurrency(deleted.sale_price, currency)} · Stock ${deleted.stock_qty}`,
      newValue: 'Supprimé',
      severity: 'critical',
    });
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'products',
      operation: 'delete',
      recordId: deleted.id,
      payload: { id: deleted.id },
    });
    showToast('Produit supprimé', deleted.name, 'info');
    setDeleteTarget(null);
  };

  const getExpirationBadge = (exp?: string) => {
    if (!exp) return <span className="text-slate-400">—</span>;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(`${exp}T00:00:00`);
    const diffDays = Math.ceil((target.getTime() - today.getTime()) / 86400_000);
    const label = formatDate(exp, settings?.date_format);
    if (diffDays < 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] font-bold">
          Expiré ({label})
        </span>
      );
    }
    if (diffDays <= 30) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706] font-bold">
          {label} ({diffDays}j)
        </span>
      );
    }
    return <span className="text-slate-600 tabular-nums">{label}</span>;
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Catalogue Produits</h1>
          <p className="text-sm text-slate-500">
            Gérez vos articles, codes-barres EAN-13, MBB (bénéfice), dates d&apos;expiration et seuils d&apos;alerte.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          <button
            type="button"
            onClick={() => {
              if (!activeTenant || !settings) return;
              exportProductsCatalogExcel({
                tenant: activeTenant,
                settings,
                products: filtered,
                categories,
                suppliers,
                filterLabel: catFilter !== 'all' ? categoryMap.get(catFilter)?.name : 'Catalogue filtré',
              });
              showToast('Export Excel réussi', `${filtered.length} produit(s) exporté(s) en Excel.`, 'success');
            }}
            title="Exporter les produits affichés au format Excel (.xlsx)"
            className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/40 text-[#071F49] text-xs font-bold shadow-xs"
          >
            <FileSpreadsheet className="w-4 h-4 text-[#10B981]" />
            Excel
          </button>
          <button
            type="button"
            disabled={exportBusy}
            onClick={async () => {
              if (!activeTenant || !settings) return;
              setExportBusy(true);
              try {
                await exportProductsCatalogPdf({
                  tenant: activeTenant,
                  settings,
                  products: filtered,
                  categories,
                  suppliers,
                  filterLabel: catFilter !== 'all' ? categoryMap.get(catFilter)?.name : 'Catalogue filtré',
                });
                showToast('Export PDF réussi', `${filtered.length} produit(s) exporté(s) en PDF.`, 'success');
              } finally {
                setExportBusy(false);
              }
            }}
            title="Exporter les produits affichés au format PDF"
            className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 hover:border-[#EF4444] hover:bg-red-50/40 text-[#071F49] text-xs font-bold shadow-xs disabled:opacity-60"
          >
            <FileDown className="w-4 h-4 text-[#EF4444]" />
            {exportBusy ? 'PDF...' : 'PDF'}
          </button>
          <button
            type="button"
            onClick={() => {
              const initial: Record<string, number> = {};
              products.slice(0, 6).forEach((p) => {
                initial[p.id] = 1;
              });
              setLabelQuantities(initial);
              setLabelSearch('');
              setBulkLabelsOpen(true);
            }}
            title="Sélectionner plusieurs produits et imprimer ou exporter une planche d'étiquettes codes-barres"
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-[#071F49] text-xs font-bold shadow-xs"
          >
            <Printer className="w-4 h-4 text-[#0875F9]" />
            Étiquettes en masse
          </button>
          {canWrite && (
            <button
              type="button"
              onClick={() => setImportModalOpen(true)}
              title="Télécharger le modèle Excel/CSV et importer des produits en masse (avec expiration & fournisseur)"
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-200 hover:border-[#0875F9] hover:bg-blue-50/40 text-[#071F49] text-xs font-bold shadow-xs"
            >
              <Upload className="w-4 h-4 text-[#10B981]" />
              Importer (Excel / CSV)
            </button>
          )}
          {canWrite && (
            <button
              onClick={openCreate}
              title="Ouvrir le formulaire de création de produit"
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold shadow-xs"
            >
              <Plus className="w-4 h-4" />
              {productDraft && !productDraft.editingId && productDraft.form.name.trim()
                ? 'Reprendre la fiche produit en cours'
                : 'Ajouter un produit'}
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Rechercher par nom, SKU ou scanner un code-barres..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
          />
        </div>
        <select
          value={catFilter}
          onChange={(e) => setCatFilter(e.target.value)}
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-[#071F49]"
        >
          <option value="all">Toutes les catégories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          value={expFilter}
          onChange={(e) => setExpFilter(e.target.value as ExpFilter)}
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-[#071F49]"
          title="Filtrer par état d'expiration"
        >
          <option value="all">Expiration : Toutes</option>
          <option value="expired">Produits expirés</option>
          <option value="soon_30">Expire sous 30 jours</option>
          <option value="valid">Valides (&gt; 30 jours)</option>
          <option value="none">Sans date d&apos;expiration</option>
        </select>

        <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5">
          <CalendarClock className="w-3.5 h-3.5 text-[#0875F9] shrink-0" />
          <span className="text-[11px] font-semibold text-slate-500 whitespace-nowrap">Avant le :</span>
          <input
            type="date"
            value={expBefore}
            onChange={(e) => setExpBefore(e.target.value)}
            className="bg-transparent text-xs font-bold text-[#071F49] focus:outline-none"
          />
        </div>

        {(search || catFilter !== 'all' || expFilter !== 'all' || expBefore) && (
          <button
            type="button"
            title="Effacer tous les filtres du catalogue"
            onClick={() => {
              setSearch('');
              setCatFilter('all');
              setExpFilter('all');
              setExpBefore('');
            }}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-[#071F49]"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Réinitialiser ({filtered.length})
          </button>
        )}
      </div>

      {/* Products Table with Sticky Headers & Frozen First Column */}
      <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
        <div className="overflow-auto max-h-[70dvh] pb-2 relative">
          <table className="w-full min-w-[1120px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                {(
                  [
                    { key: 'name', label: 'Produit', align: 'left', stickyLeft: true },
                    { key: 'category', label: 'Catégorie', align: 'left' },
                    { key: 'barcode', label: 'Code-barres / SKU', align: 'left' },
                    { key: 'purchase_price', label: "Prix d'achat", align: 'right' },
                    { key: 'sale_price', label: 'Prix de vente', align: 'right' },
                    { key: 'mbb', label: 'MBB (Bénéfice)', align: 'right' },
                    { key: 'expiration_date', label: 'Expiration', align: 'left' },
                    { key: 'stock_qty', label: 'Stock', align: 'right' },
                  ] as { key: ProductSortKey; label: string; align: 'left' | 'right'; stickyLeft?: boolean }[]
                ).map((col) => {
                  const isActive = sortKey === col.key;
                  const SortIcon = !isActive ? ArrowUpDown : sortDir === 'asc' ? ArrowUp : ArrowDown;
                  return (
                    <th
                      key={col.key}
                      onClick={() => toggleSort(col.key)}
                      title={`Trier par ${col.label}`}
                      className={`py-3 px-4 select-none cursor-pointer transition-colors hover:bg-slate-100 bg-slate-50 border-b border-slate-200 whitespace-nowrap ${
                        col.stickyLeft
                          ? 'sticky left-0 top-0 z-30 border-r border-slate-200/80 shadow-[2px_0_6px_-2px_rgba(7,31,73,0.08)] min-w-[230px]'
                          : 'sticky top-0 z-20'
                      } ${col.align === 'right' ? 'text-right' : 'text-left'}`}
                    >
                      <span
                        className={`inline-flex items-center gap-1.5 ${
                          col.align === 'right' ? 'justify-end' : 'justify-start'
                        } ${isActive ? 'text-[#0875F9]' : ''}`}
                      >
                        <span>{col.label}</span>
                        <SortIcon className={`w-3.5 h-3.5 ${isActive ? 'text-[#0875F9]' : 'text-slate-400'}`} />
                      </span>
                    </th>
                  );
                })}
                <th className="py-3 px-4 text-right sticky top-0 z-20 bg-slate-50 border-b border-slate-200 whitespace-nowrap">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    Aucun produit ne correspond aux filtres sélectionnés.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const cat = categoryMap.get(p.category_id);
                  const margin = p.sale_price - p.purchase_price;
                  const marginPct = p.sale_price > 0 ? Math.round((margin / p.sale_price) * 100) : 0;
                  const isLow = p.stock_qty <= p.min_stock_threshold;
                  return (
                    <tr key={p.id} className="group hover:bg-slate-50">
                      <td className="py-2.5 px-4 sticky left-0 z-10 bg-white group-hover:bg-slate-50 border-r border-slate-100 shadow-[2px_0_6px_-2px_rgba(7,31,73,0.08)]">
                        <div className="flex items-center gap-3">
                          <ProductImage src={p.image_url} visualKey={p.visual_key} alt={p.name} className="w-12 h-12 shrink-0" />
                          <div className="min-w-0">
                            <p className="font-bold text-[#071F49] truncate max-w-[180px]">{p.name}</p>
                            <p className="text-[11px] text-slate-400 truncate max-w-[180px]">
                              Unité : {p.unit}
                              {p.supplier_name ? ` · ${p.supplier_name}` : ''}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-4 font-medium text-slate-600 whitespace-nowrap">{cat?.name || '—'}</td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <p className="font-mono font-semibold text-[#071F49]">{p.barcode}</p>
                        <p className="font-mono text-[10px] text-slate-400">{p.sku}</p>
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-slate-600 whitespace-nowrap">
                        {formatCurrency(p.purchase_price, currency)}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums font-bold text-[#071F49] whitespace-nowrap">
                        {formatCurrency(p.sale_price, currency)}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums whitespace-nowrap">
                        <p className={`font-bold ${margin >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
                          {margin >= 0 ? '+' : ''}
                          {formatCurrency(margin, currency)}
                        </p>
                        <p className="text-[10px] text-slate-400">{marginPct}%</p>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">{getExpirationBadge(p.expiration_date)}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-md font-bold ${
                            p.stock_qty <= 5
                              ? 'bg-red-50 text-[#EF4444]'
                              : isLow
                                ? 'bg-amber-50 text-[#D97706]'
                                : 'bg-emerald-50 text-[#10B981]'
                          }`}
                        >
                          {p.stock_qty} / min {p.min_stock_threshold}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            onClick={() => {
                              setExtraBarcodeInput('');
                              setBarcodeModalProduct(p);
                            }}
                            className="px-1.5 py-1 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#071F49] inline-flex items-center gap-1"
                            title="Voir, imprimer et gérer les multi-codes-barres"
                          >
                            <ScanBarcode className="w-4 h-4" />
                            {(barcodesByProduct.get(p.id)?.length || 0) > 0 && (
                              <span className="text-[10px] font-bold text-[#0875F9] tabular-nums">
                                +{barcodesByProduct.get(p.id)!.length}
                              </span>
                            )}
                          </button>
                          {canWrite && (
                            <>
                              <button
                                onClick={() => openEdit(p)}
                                className="p-1.5 rounded-lg text-slate-500 hover:bg-blue-50 hover:text-[#0875F9]"
                                title="Modifier"
                              >
                                <Edit2 className="w-4 h-4" />
                              </button>
                              <button
                                onClick={() => setDeleteTarget(p)}
                                className="p-1.5 rounded-lg text-slate-500 hover:bg-red-50 hover:text-[#EF4444]"
                                title="Supprimer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create / Edit Modal (kept active until Fermer is clicked) */}
      <Modal
        isOpen={modalOpen}
        onClose={closeModal}
        title={editing ? `Modifier ${editing.name}` : 'Nouveau produit (Saisie continue)'}
        subtitle="Le formulaire reste actif pour enchaîner vos saisies jusqu'à ce que vous cliquiez sur Fermer."
        size="lg"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleSave} className="space-y-4">
          {savedBanner && (
            <div className="flex items-center gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-bold text-[#047857]">
              <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
              <span>{savedBanner}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom du produit <RequiredMark />
              </label>
              <input
                type="text"
                required
                placeholder="Ex : Riz Basmati 5kg"
                value={form.name}
                onChange={(e) => updateForm({ name: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Catégorie <RequiredMark />
              </label>
              <div className="flex items-center gap-2">
                <select
                  required
                  value={form.category_id}
                  onChange={(e) => updateForm({ category_id: e.target.value })}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                >
                  <option value="">Sélectionner une catégorie...</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickCatOpen(true)}
                  title="Ajouter une nouvelle catégorie sans fermer la fiche produit"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Référence SKU <RequiredMark />
              </label>
              <input
                type="text"
                required
                value={form.sku}
                onChange={(e) => updateForm({ sku: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Code-barres (EAN-13) <RequiredMark />
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={form.barcode}
                  onChange={(e) => updateForm({ barcode: e.target.value })}
                  className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
                <button
                  type="button"
                  title="Générer un nouveau code-barres EAN-13 aléatoire"
                  onClick={() => updateForm({ barcode: generateEAN13() })}
                  className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-[#071F49] flex items-center gap-1"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#0875F9]" />
                  Générer
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Unité <RequiredMark />
              </label>
              <input
                type="text"
                required
                value={form.unit}
                onChange={(e) => updateForm({ unit: e.target.value })}
                placeholder="unité, bouteille, kg..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Prix d&apos;achat ({currency}) <RequiredMark />
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={form.purchase_price}
                onChange={(e) => updateForm({ purchase_price: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Prix de vente ({currency}) <RequiredMark />
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={form.sale_price}
                onChange={(e) => updateForm({ sale_price: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums font-bold focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            {/* Live MBB (Marge Brute Bénéficiaire) Panel */}
            <div
              className={`sm:col-span-2 rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                mbbStats.unitProfit > 0
                  ? 'bg-emerald-50/70 border-emerald-200'
                  : mbbStats.sell > 0 && mbbStats.unitProfit <= 0
                    ? 'bg-red-50/70 border-red-200'
                    : 'bg-slate-50 border-slate-200'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                    mbbStats.unitProfit > 0
                      ? 'bg-emerald-100 text-[#10B981]'
                      : mbbStats.sell > 0 && mbbStats.unitProfit <= 0
                        ? 'bg-red-100 text-[#EF4444]'
                        : 'bg-slate-200 text-slate-500'
                  }`}
                >
                  <TrendingUp className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    MBB — Marge Brute Bénéficiaire
                  </p>
                  <p className="text-xs text-slate-600">
                    Bénéfice estimé par {form.unit || 'unité'} vendue
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-5 text-right tabular-nums">
                <div>
                  <p className="text-[10px] font-semibold text-slate-500">Bénéfice unitaire</p>
                  <p
                    className={`text-sm font-extrabold ${
                      mbbStats.unitProfit >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                    }`}
                  >
                    {mbbStats.unitProfit >= 0 ? '+' : ''}
                    {formatCurrency(mbbStats.unitProfit, currency)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-500">Taux MBB</p>
                  <p
                    className={`text-sm font-extrabold ${
                      mbbStats.marginOnSale >= 0 ? 'text-[#071F49]' : 'text-[#EF4444]'
                    }`}
                  >
                    {mbbStats.marginOnSale.toFixed(1)}%
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold text-slate-500">Bénéfice sur stock</p>
                  <p className="text-sm font-extrabold text-[#0875F9]">
                    {formatCurrency(mbbStats.stockProfit, currency)}
                  </p>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Stock actuel <RequiredMark />
              </label>
              <input
                type="number"
                min="0"
                required
                value={form.stock_qty}
                onChange={(e) => updateForm({ stock_qty: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Seuil d&apos;alerte minimum <RequiredMark />
              </label>
              <input
                type="number"
                min="0"
                required
                value={form.min_stock_threshold}
                onChange={(e) => updateForm({ min_stock_threshold: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 mb-1">
                <CalendarClock className="w-3.5 h-3.5 text-[#0875F9]" />
                Date d&apos;expiration (optionnel)
              </label>
              <input
                type="date"
                value={form.expiration_date}
                onChange={(e) => updateForm({ expiration_date: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Fournisseur principal (optionnel)
              </label>
              <div className="flex items-center gap-2">
                <select
                  value={form.supplier_id}
                  onChange={(e) => updateForm({ supplier_id: e.target.value })}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                >
                  <option value="">Aucun fournisseur sélectionné</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickSupOpen(true)}
                  title="Ajouter un nouveau fournisseur sans fermer la fiche produit"
                />
              </div>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">Description (optionnel)</label>
              <input
                type="text"
                placeholder="Format, marque, emplacement..."
                value={form.description}
                onChange={(e) => updateForm({ description: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            {/* Triple Image Input: Local File, Web URL, or Online Search + 600x600 WebP #FFFFFF Standardization */}
            <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <label className="text-xs font-bold text-[#071F49] block">
                    Image du produit (Standardisée 600×600 px · WebP · Fond #FFFFFF)
                  </label>
                  <p className="text-[10px] text-slate-500">
                    Centrage automatique, luminosité optimisée et sauvegarde dans Supabase Storage.
                  </p>
                </div>
                <div className="inline-flex flex-wrap bg-white p-0.5 rounded-lg border border-slate-200 gap-0.5">
                  <button
                    type="button"
                    onClick={() => setImageMode('file')}
                    title="Importer une image depuis votre ordinateur ou téléphone"
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                      imageMode === 'file' ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
                    }`}
                  >
                    <Upload className="w-3 h-3" />
                    Fichier local
                  </button>
                  <button
                    type="button"
                    onClick={() => setImageMode('url')}
                    title="Utiliser un lien image provenant du Web"
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                      imageMode === 'url' ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
                    }`}
                  >
                    <Link2 className="w-3 h-3" />
                    Lien Web (URL)
                  </button>
                  <button
                    type="button"
                    onClick={() => setImageMode('search')}
                    title="Rechercher et importer une image produit depuis Internet"
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                      imageMode === 'search' ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
                    }`}
                  >
                    <Globe className="w-3 h-3" />
                    Rechercher en ligne
                  </button>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="relative shrink-0">
                  <ProductImage
                    src={form.image_url}
                    visualKey={editing?.visual_key}
                    alt={form.name || 'Aperçu'}
                    className="w-20 h-20 border border-slate-200 shadow-2xs"
                  />
                  {imageProcessing && (
                    <div className="absolute inset-0 bg-white/85 rounded-xl flex items-center justify-center">
                      <BrandLoader size="sm" />
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0 space-y-2">
                  {imageMode === 'file' && (
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleImageFile}
                      className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-[#071F49] file:text-white hover:file:bg-[#0B2A63] cursor-pointer"
                    />
                  )}

                  {imageMode === 'url' && (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="url"
                        placeholder="https://exemple.com/image-produit.jpg"
                        value={form.image_url.startsWith('data:') ? '' : form.image_url}
                        onChange={(e) => {
                          setPendingWebpBlob(null);
                          updateForm({ image_url: e.target.value });
                        }}
                        className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                      />
                      <button
                        type="button"
                        disabled={imageProcessing}
                        onClick={handleStandardizeUrl}
                        title="Importer et convertir ce lien en 600×600 WebP sur fond blanc pour Supabase Storage"
                        className="px-3 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-[11px] font-bold whitespace-nowrap disabled:opacity-60"
                      >
                        Importer &amp; Standardiser
                      </button>
                    </div>
                  )}

                  {imageMode === 'search' && (
                    <div className="space-y-2">
                      <div className="flex gap-2">
                        <input
                          type="text"
                          placeholder="Nom, marque ou code-barres (ex : Doliprane, Nursie, CeraVe...)"
                          value={imageSearchQuery}
                          onChange={(e) => setImageSearchQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSearchOnlineImages();
                            }
                          }}
                          className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                        />
                        <button
                          type="button"
                          disabled={imageSearchBusy}
                          onClick={handleSearchOnlineImages}
                          title="Rechercher des images produits sur plusieurs sites en ligne"
                          className="px-3 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                        >
                          {imageSearchBusy ? <BrandLoader size="xs" /> : <Search className="w-3.5 h-3.5" />}
                          Rechercher
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
                        <span>Sources : Web &amp; Pharmacies, Open Food / Beauty / Products Facts, Wikipédia</span>
                        <div className="flex items-center gap-1.5">
                          {form.name.trim().length >= 2 && form.name.trim() !== imageSearchQuery.trim() && (
                            <button
                              type="button"
                              onClick={() => void runOnlineImageSearch(form.name.trim())}
                              className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-[#071F49] font-semibold transition-colors"
                            >
                              Nom du produit
                            </button>
                          )}
                          {form.barcode.trim().length >= 8 && form.barcode.trim() !== imageSearchQuery.trim() && (
                            <button
                              type="button"
                              onClick={() => void runOnlineImageSearch(form.barcode.trim())}
                              className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-[#071F49] font-semibold transition-colors"
                            >
                              Code-barres
                            </button>
                          )}
                        </div>
                      </div>

                      {imageSearchBusy && (
                        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 p-1.5 bg-white rounded-xl border border-slate-200">
                          {Array.from({ length: 8 }).map((_, idx) => (
                            <div
                              key={idx}
                              className="rounded-lg border border-slate-100 p-1.5 space-y-1.5 animate-pulse"
                            >
                              <div className="w-full aspect-square rounded-md bg-slate-100" />
                              <div className="h-2.5 w-4/5 rounded bg-slate-100" />
                              <div className="h-2 w-1/2 rounded bg-slate-100" />
                            </div>
                          ))}
                        </div>
                      )}

                      {!imageSearchBusy && imageSearchResults.length > 0 && (
                        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-60 overflow-y-auto p-1.5 bg-white rounded-xl border border-slate-200">
                          {imageSearchResults.map((hit) => {
                            const isSelecting = selectingHitId === hit.id;
                            return (
                              <button
                                key={hit.id}
                                type="button"
                                disabled={imageProcessing}
                                onClick={() => handleSelectOnlineHit(hit)}
                                title={`Importer « ${hit.title} » (${hit.sourceLabel})`}
                                className="group relative rounded-lg border border-slate-200 hover:border-[#0875F9] bg-white p-1.5 flex flex-col items-center text-left transition-all"
                              >
                                <div className="relative w-full aspect-square bg-white rounded-md overflow-hidden flex items-center justify-center">
                                  <img
                                    src={hit.thumbnailUrl}
                                    alt={hit.title}
                                    loading="lazy"
                                    referrerPolicy="no-referrer"
                                    onError={(e) => {
                                      const img = e.currentTarget;
                                      if (img.dataset.fb !== '1' && hit.imageUrl && hit.imageUrl !== hit.thumbnailUrl) {
                                        img.dataset.fb = '1';
                                        img.src = hit.imageUrl;
                                      }
                                    }}
                                    className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                                  />
                                  {isSelecting && (
                                    <div className="absolute inset-0 bg-white/85 flex items-center justify-center">
                                      <BrandLoader size="xs" />
                                    </div>
                                  )}
                                </div>
                                <p className="w-full truncate text-[10px] font-semibold text-[#071F49] mt-1">
                                  {hit.title}
                                </p>
                                <span className="w-full truncate text-[9px] text-slate-400">
                                  {hit.sourceLabel}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {!imageSearchBusy && imageSearchDone && imageSearchResults.length === 0 && (
                        <p className="text-[11px] text-slate-500 bg-white border border-slate-200 rounded-lg px-3 py-2">
                          Aucun résultat trouvé pour « {imageSearchQuery} ». Essayez un terme plus court ou la marque.
                        </p>
                      )}
                    </div>
                  )}

                  {storageStatusNotice && (
                    <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1">
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>{storageStatusNotice}</span>
                    </p>
                  )}

                  {form.image_url && (
                    <div className="flex items-center gap-3">
                      <span className="text-[10px] font-semibold text-slate-500">
                        Format catalogue : carré net fond blanc #FFFFFF
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setPendingWebpBlob(null);
                          setStorageStatusNotice(null);
                          updateForm({ image_url: '' });
                        }}
                        title="Supprimer l'image associée à ce produit"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#EF4444] hover:underline"
                      >
                        <X className="w-3 h-3" /> Retirer l&apos;image
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {form.barcode && (
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600">Aperçu Code-barres :</span>
              <BarcodeSvg value={form.barcode} height={34} />
            </div>
          )}

          {formError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={closeModal}
              title="Fermer le formulaire de produit"
              className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-[#071F49] hover:bg-slate-50"
            >
              Fermer
            </button>
            <button
              type="submit"
              disabled={savingProduct || imageProcessing}
              title="Enregistrer le produit dans le catalogue"
              className="px-5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60 inline-flex items-center gap-1.5"
            >
              {savingProduct && <BrandLoader size="xs" />}
              {editing ? 'Enregistrer les modifications' : 'Enregistrer le produit'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Barcode Étiquette & Multi-codes-barres Modal */}
      <Modal
        isOpen={Boolean(barcodeModalProduct)}
        onClose={() => setBarcodeModalProduct(null)}
        title="Étiquette & Multi-Codes-Barres"
        size="md"
      >
        {barcodeModalProduct && (
          <div className="space-y-4">
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Modèle d&apos;étiquette / flyer
                  </label>
                  <select
                    value={labelTemplateId}
                    onChange={(e) => setLabelTemplateId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-[#071F49]"
                  >
                    <optgroup label="Modèles intégrés">
                      {BUILT_IN_LABEL_TEMPLATES.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name}
                        </option>
                      ))}
                    </optgroup>
                    {labelConfig.custom_templates.length > 0 && (
                      <optgroup label="Vos modèles importés">
                        {labelConfig.custom_templates.map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>
                            {tpl.name} (importé)
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Format d&apos;impression
                  </label>
                  <select
                    value={labelLayout}
                    onChange={(e) => setLabelLayout(e.target.value as BarcodeLabelLayout)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-[#071F49]"
                  >
                    {LABEL_LAYOUT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.shortLabel}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex justify-center">
                <div className="w-full max-w-[320px]">
                  <ProductLabelPreview
                    product={barcodeModalProduct}
                    config={labelConfig}
                    templateId={labelTemplateId}
                    companyName={activeTenant?.name || 'POS_TECH'}
                    currency={currency}
                    dateFormat={settings?.date_format}
                    showCompanyName={labelShowCompany}
                    showPrice={labelShowPrice}
                    showSku={labelShowSku}
                    showExpiration={labelShowExp}
                  />
                </div>
              </div>

              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await exportBarcodeLabelsPdf({
                      companyName: activeTenant?.name || 'POS_TECH',
                      currency,
                      dateFormat: settings?.date_format,
                      layout: labelLayout === 'thermal_58x40' ? 'a4_3x8' : labelLayout,
                      showPrice: labelShowPrice,
                      showSku: labelShowSku,
                      showExpiration: labelShowExp,
                      showCompanyName: labelShowCompany,
                      labelConfig,
                      templateId: labelTemplateId,
                      items: [{ product: barcodeModalProduct, quantity: 1 }],
                    });
                    showToast('PDF généré', 'Étiquette téléchargée avec le code-barres.', 'success');
                  }}
                  title="Exporter cette étiquette ou ce flyer en PDF"
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#071F49] text-xs font-bold"
                >
                  Exporter PDF
                </button>
                <button
                  type="button"
                  onClick={() =>
                    printBarcodeLabels({
                      companyName: activeTenant?.name || 'POS_TECH',
                      currency,
                      dateFormat: settings?.date_format,
                      layout: labelLayout,
                      showPrice: labelShowPrice,
                      showSku: labelShowSku,
                      showExpiration: labelShowExp,
                      showCompanyName: labelShowCompany,
                      labelConfig,
                      templateId: labelTemplateId,
                      items: [{ product: barcodeModalProduct, quantity: 1 }],
                    })
                  }
                  title="Imprimer l'étiquette code-barres"
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#071F49] text-white text-xs font-bold"
                >
                  <Printer className="w-4 h-4" />
                  Imprimer l&apos;étiquette
                </button>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-[#071F49]">
                  Codes-barres alternatifs / conditionnements (carton, pack, fournisseur)
                </p>
                <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                  {(barcodesByProduct.get(barcodeModalProduct.id) || []).length} lié(s)
                </span>
              </div>

              {canWrite && (
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={extraBarcodeInput}
                    onChange={(e) => setExtraBarcodeInput(e.target.value)}
                    placeholder="Scanner ou saisir un code secondaire..."
                    className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                  />
                  <button
                    type="button"
                    onClick={() => setExtraBarcodeInput(generateEAN13())}
                    className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-[#071F49]"
                    title="Générer un code EAN-13 secondaire"
                  >
                    Générer
                  </button>
                  <button
                    type="button"
                    onClick={handleAddExtraBarcode}
                    className="px-3.5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Lier
                  </button>
                </div>
              )}

              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50/70 max-h-40 overflow-y-auto">
                {(barcodesByProduct.get(barcodeModalProduct.id) || []).length === 0 ? (
                  <p className="text-xs text-slate-400 p-3 text-center">
                    Aucun code-barres secondaire enregistré. Le scanner POS reconnaît tous les codes liés ici.
                  </p>
                ) : (
                  (barcodesByProduct.get(barcodeModalProduct.id) || []).map((pb) => (
                    <div key={pb.id} className="flex items-center justify-between px-3 py-2 text-xs">
                      <span className="font-mono font-bold text-[#071F49]">{pb.barcode}</span>
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => handleRemoveExtraBarcode(pb)}
                          className="p-1 rounded-lg text-slate-400 hover:text-[#EF4444] hover:bg-red-50"
                          title="Retirer ce code-barres"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Bulk Barcode Labels Modal */}
      <Modal
        isOpen={bulkLabelsOpen}
        onClose={() => setBulkLabelsOpen(false)}
        title="Impression en Masse d'Étiquettes Codes-Barres"
        subtitle="Sélectionnez les produits, le nombre d'étiquettes et le format A4 (3×8) ou Thermique 58×40 mm."
        size="lg"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 rounded-2xl bg-slate-50 border border-slate-200 p-3.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Modèle de flyer / étiquette</label>
              <select
                value={labelTemplateId}
                onChange={(e) => setLabelTemplateId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-[#071F49]"
              >
                <optgroup label="Modèles intégrés">
                  {BUILT_IN_LABEL_TEMPLATES.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))}
                </optgroup>
                {labelConfig.custom_templates.length > 0 && (
                  <optgroup label="Vos modèles importés">
                    {labelConfig.custom_templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name} (importé)
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Format d&apos;impression</label>
              <select
                value={labelLayout}
                onChange={(e) => setLabelLayout(e.target.value as BarcodeLabelLayout)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-[#071F49]"
              >
                {LABEL_LAYOUT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-1 md:pt-5 text-xs font-semibold text-[#071F49]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={labelShowPrice} onChange={(e) => setLabelShowPrice(e.target.checked)} className="accent-[#0875F9]" />
                Prix
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={labelShowSku} onChange={(e) => setLabelShowSku(e.target.checked)} className="accent-[#0875F9]" />
                SKU
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={labelShowExp} onChange={(e) => setLabelShowExp(e.target.checked)} className="accent-[#0875F9]" />
                Péremption
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={labelShowCompany} onChange={(e) => setLabelShowCompany(e.target.checked)} className="accent-[#0875F9]" />
                Enseigne
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={labelSearch}
              onChange={(e) => setLabelSearch(e.target.value)}
              placeholder="Filtrer les produits..."
              className="flex-1 min-w-[200px] rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const next: Record<string, number> = {};
                  products.forEach((p) => {
                    next[p.id] = 1;
                  });
                  setLabelQuantities(next);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold text-[#071F49]"
              >
                1 par produit
              </button>
              <button
                type="button"
                onClick={() => {
                  const next: Record<string, number> = {};
                  products.forEach((p) => {
                    if (p.stock_qty > 0) next[p.id] = Math.min(50, p.stock_qty);
                  });
                  setLabelQuantities(next);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-[11px] font-bold text-[#0875F9]"
              >
                Selon stock (max 50/art.)
              </button>
              <button
                type="button"
                onClick={() => setLabelQuantities({})}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-[11px] font-bold text-slate-500 hover:bg-slate-50"
              >
                Tout décocher
              </button>
            </div>
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200">
            {products
              .filter((p) => {
                const q = labelSearch.trim().toLowerCase();
                if (!q) return true;
                return (
                  p.name.toLowerCase().includes(q) ||
                  p.sku.toLowerCase().includes(q) ||
                  p.barcode.toLowerCase().includes(q)
                );
              })
              .map((p) => {
                const qty = labelQuantities[p.id] || 0;
                return (
                  <div key={p.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-[#071F49] truncate">{p.name}</p>
                      <p className="text-[11px] text-slate-500 font-mono">
                        {p.barcode} · {formatCurrency(p.sale_price, currency)} · Stock {p.stock_qty}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] text-slate-500">Qté :</span>
                      <input
                        type="number"
                        min="0"
                        max="200"
                        value={qty}
                        onChange={(e) =>
                          setLabelQuantities((prev) => ({
                            ...prev,
                            [p.id]: Math.max(0, Math.min(200, parseInt(e.target.value, 10) || 0)),
                          }))
                        }
                        className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-center font-bold tabular-nums"
                      />
                    </div>
                  </div>
                );
              })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <span className="text-xs font-bold text-[#071F49] tabular-nums">
              Total à générer : {Object.values(labelQuantities).reduce((s, v) => s + (v || 0), 0)} étiquette(s)
            </span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={labelBusy}
                onClick={async () => {
                  const items = products
                    .map((p) => ({ product: p, quantity: labelQuantities[p.id] || 0 }))
                    .filter((x) => x.quantity > 0);
                  if (items.length === 0) {
                    showToast('Aucune étiquette', 'Indiquez au moins 1 quantité à imprimer.', 'warning');
                    return;
                  }
                  setLabelBusy(true);
                  try {
                    const count = await exportBarcodeLabelsPdf({
                      companyName: activeTenant?.name || 'POS_TECH',
                      currency,
                      dateFormat: settings?.date_format,
                      layout: labelLayout === 'thermal_58x40' ? 'a4_3x8' : labelLayout,
                      showPrice: labelShowPrice,
                      showSku: labelShowSku,
                      showExpiration: labelShowExp,
                      showCompanyName: labelShowCompany,
                      labelConfig,
                      templateId: labelTemplateId,
                      items,
                    });
                    showToast('PDF A4 exporté', `${count} étiquette(s) générée(s) en PDF.`, 'success');
                  } finally {
                    setLabelBusy(false);
                  }
                }}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#071F49] text-xs font-bold disabled:opacity-50"
              >
                Exporter PDF A4
              </button>
              <button
                type="button"
                disabled={labelBusy}
                onClick={async () => {
                  const items = products
                    .map((p) => ({ product: p, quantity: labelQuantities[p.id] || 0 }))
                    .filter((x) => x.quantity > 0);
                  if (items.length === 0) {
                    showToast('Aucune étiquette', 'Indiquez au moins 1 quantité à imprimer.', 'warning');
                    return;
                  }
                  setLabelBusy(true);
                  try {
                    const count = await printBarcodeLabels({
                      companyName: activeTenant?.name || 'POS_TECH',
                      currency,
                      dateFormat: settings?.date_format,
                      layout: labelLayout,
                      showPrice: labelShowPrice,
                      showSku: labelShowSku,
                      showExpiration: labelShowExp,
                      showCompanyName: labelShowCompany,
                      labelConfig,
                      templateId: labelTemplateId,
                      items,
                    });
                    showToast('Impression lancée', `${count} étiquette(s) préparée(s).`, 'success');
                  } finally {
                    setLabelBusy(false);
                  }
                }}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-50"
              >
                <Printer className="w-4 h-4" />
                Imprimer la planche
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* Bulk Product Import Modal (Excel / CSV + Template) */}
      <ProductImportModal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        tenantId={activeTenantId}
        userId={user?.id || ''}
        userName={user?.full_name || 'Système'}
        currency={currency}
        dateFormat={settings?.date_format}
        defaultMinThreshold={settings?.low_stock_default_threshold ?? 10}
        categories={categories}
        suppliers={suppliers}
        existingProducts={products}
        onCompleted={(summary) => {
          const parts = [
            `${summary.createdProducts} ajouté(s)`,
            summary.updatedProducts > 0 ? `${summary.updatedProducts} mis à jour` : null,
            summary.createdSuppliers > 0 ? `${summary.createdSuppliers} fournisseur(s) créé(s)` : null,
            summary.createdCategories > 0 ? `${summary.createdCategories} catégorie(s) créée(s)` : null,
          ].filter(Boolean);
          showToast('Importation terminée', parts.join(' · '), 'success');
        }}
      />

      {/* Delete Confirmation */}
      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Confirmer la suppression"
        message={`Voulez-vous vraiment supprimer « ${deleteTarget?.name || ''} » ?`}
        detail="Cette action supprimera définitivement la fiche produit du catalogue."
        confirmLabel="Supprimer le produit"
        severity="danger"
      />

      <QuickCategoryModal
        isOpen={quickCatOpen}
        onClose={() => setQuickCatOpen(false)}
        onCreated={(cat) => updateForm({ category_id: cat.id })}
      />
      <QuickSupplierModal
        isOpen={quickSupOpen}
        onClose={() => setQuickSupOpen(false)}
        onCreated={(sup) => updateForm({ supplier_id: sup.id })}
      />
    </div>
  );
};
