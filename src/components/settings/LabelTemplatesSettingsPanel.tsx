import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  ImagePlus,
  Printer,
  RotateCcw,
  Save,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../offline/dexieDb';
import { useTenant } from '../../contexts/TenantContext';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { enqueueSyncOperation } from '../../sync/syncEngine';
import { recordAuditEvent } from '../../services/auditService';
import {
  exportBarcodeLabelsPdf,
  printBarcodeLabels,
} from '../../services/barcodeLabelService';
import { ProductLabelPreview, type PreviewProductData } from '../products/ProductLabelPreview';
import { compressImageFileToDataUrl } from '../../utils/imageHelper';
import { generateUuid } from '../../utils/formatters';
import {
  BARCODE_POSITION_OPTIONS,
  BUILT_IN_LABEL_TEMPLATES,
  DEFAULT_PRODUCT_LABEL_CONFIG,
  LABEL_LAYOUT_OPTIONS,
  mergeProductLabelConfig,
  type BarcodeLabelLayout,
  type CustomBarcodePosition,
  type CustomLabelTemplate,
  type ProductLabelConfig,
} from '../../utils/labelTemplates';
import type { Product } from '../../types/database';

const FALLBACK_SAMPLE_PRODUCT: PreviewProductData = {
  name: 'Huile d’Olive Extra Vierge 750ml',
  sku: 'HUI-750-PRO',
  barcode: '2001234567893',
  sale_price: 850,
  expiration_date: '2027-06-30',
};

export const LabelTemplatesSettingsPanel: React.FC = () => {
  const { activeTenant, activeTenantId, settings } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();

  const products = useLiveQuery(
    () => db.products.where('tenant_id').equals(activeTenantId).limit(30).toArray(),
    [activeTenantId]
  ) || [];

  const [config, setConfig] = useState<ProductLabelConfig>(() =>
    mergeProductLabelConfig(settings?.product_label_config)
  );
  const [selectedPreviewProdId, setSelectedPreviewProdId] = useState<string>('sample');
  const [saving, setSaving] = useState(false);

  // Importer state
  const [importName, setImportName] = useState('');
  const [importImageUrl, setImportImageUrl] = useState('');
  const [importPos, setImportPos] = useState<CustomBarcodePosition>('bottom_center');
  const [importShowName, setImportShowName] = useState(true);
  const [importShowPrice, setImportShowPrice] = useState(true);
  const [importSetDefault, setImportSetDefault] = useState(true);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    setConfig(mergeProductLabelConfig(settings?.product_label_config));
  }, [settings?.product_label_config]);

  const previewProduct: PreviewProductData = useMemo(() => {
    if (selectedPreviewProdId === 'sample') {
      return FALLBACK_SAMPLE_PRODUCT;
    }
    const found = products.find((p) => p.id === selectedPreviewProdId);
    if (!found) return FALLBACK_SAMPLE_PRODUCT;
    return {
      name: found.name,
      sku: found.sku,
      barcode: found.barcode,
      sale_price: found.sale_price,
      expiration_date: found.expiration_date,
    };
  }, [selectedPreviewProdId, products]);

  const printableProduct: Product = useMemo(() => {
    const found = products.find((p) => p.id === selectedPreviewProdId);
    if (found) return found;
    const now = new Date().toISOString();
    return {
      id: 'sample-preview',
      tenant_id: activeTenantId,
      category_id: '',
      name: previewProduct.name,
      sku: previewProduct.sku,
      barcode: previewProduct.barcode,
      unit: 'unité',
      purchase_price: 500,
      sale_price: previewProduct.sale_price,
      tax_rate: settings?.tax_rate ?? 0,
      stock_qty: 12,
      min_stock_threshold: 5,
      expiration_date: previewProduct.expiration_date,
      is_active: true,
      created_at: now,
      updated_at: now,
    };
  }, [activeTenantId, previewProduct, products, selectedPreviewProdId, settings?.tax_rate]);

  const currency = settings?.currency || 'HTG';
  const companyName = activeTenant?.name || 'POS_TECH';

  const persistConfig = async (next: ProductLabelConfig, toastTitle = 'Modèles enregistrés') => {
    if (!activeTenant || !settings) return;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const updatedSettings = {
        ...settings,
        product_label_config: next,
        updated_at: now,
      };
      await db.tenantSettings.put(updatedSettings);
      await recordAuditEvent({
        tenantId: activeTenant.id,
        userId: user?.id || '',
        userName: user?.full_name || 'Admin',
        operationType: 'settings_update',
        action: `Configuration étiquettes/flyers produits mise à jour (modèle : ${next.default_template_id})`,
        entityType: 'settings',
        entityId: settings.id,
        entityLabel: 'Étiquettes & Flyers produits',
        newValue: `Format ${next.default_layout} · ${next.custom_templates.length} modèle(s) importé(s)`,
        severity: 'info',
        createdAt: now,
      });
      await enqueueSyncOperation({
        tenantId: activeTenant.id,
        tableName: 'tenant_settings',
        operation: 'upsert',
        recordId: settings.id,
        payload: updatedSettings,
      });
      showToast(
        toastTitle,
        'Ce modèle sera proposé automatiquement avec le code-barres sur vos produits.',
        'success'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('Fichier invalide', 'Veuillez importer une image PNG, JPG ou WebP.', 'error');
      return;
    }
    setImporting(true);
    try {
      const dataUrl = await compressImageFileToDataUrl(file, {
        maxDim: 900,
        preferPng: file.type === 'image/png',
        quality: 0.84,
      });
      setImportImageUrl(dataUrl);
      if (!importName.trim()) {
        setImportName(file.name.replace(/\.[^.]+$/, '').slice(0, 32));
      }
      showToast(
        'Visuel chargé',
        'Vérifiez la position du code-barres dans l’aperçu puis cliquez sur Ajouter ce modèle.',
        'info'
      );
    } catch (err) {
      showToast(
        'Erreur importation',
        err instanceof Error ? err.message : 'Impossible de traiter cette image.',
        'error'
      );
    } finally {
      setImporting(false);
    }
  };

  const handleAddCustomTemplate = async () => {
    if (!importImageUrl) {
      showToast('Image manquante', 'Importez d’abord le fichier visuel de votre étiquette ou flyer.', 'warning');
      return;
    }
    const cleanName = importName.trim() || `Modèle importé #${config.custom_templates.length + 1}`;
    const entry: CustomLabelTemplate = {
      id: `custom_${generateUuid().slice(0, 8)}`,
      name: cleanName,
      image_data_url: importImageUrl,
      barcode_position: importPos,
      show_product_overlay: importShowName,
      show_price_overlay: importShowPrice,
      created_at: new Date().toISOString(),
    };
    const nextConfig: ProductLabelConfig = {
      ...config,
      custom_templates: [entry, ...config.custom_templates],
      default_template_id: importSetDefault ? entry.id : config.default_template_id,
    };
    setConfig(nextConfig);
    setImportName('');
    setImportImageUrl('');
    await persistConfig(nextConfig, `Modèle « ${cleanName} » ajouté`);
  };

  const handleUpdateCustomTemplate = (id: string, patch: Partial<CustomLabelTemplate>) => {
    setConfig((prev) => ({
      ...prev,
      custom_templates: prev.custom_templates.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  };

  const handleDeleteCustomTemplate = async (tpl: CustomLabelTemplate) => {
    const remaining = config.custom_templates.filter((t) => t.id !== tpl.id);
    const nextConfig: ProductLabelConfig = {
      ...config,
      custom_templates: remaining,
      default_template_id:
        config.default_template_id === tpl.id ? 'classic_retail' : config.default_template_id,
    };
    setConfig(nextConfig);
    await persistConfig(nextConfig, `Modèle « ${tpl.name} » retiré`);
  };

  const tempImportPreviewConfig: ProductLabelConfig = useMemo(() => {
    if (!importImageUrl) return config;
    const tempEntry: CustomLabelTemplate = {
      id: '__temp_import__',
      name: importName || 'Nouveau modèle importé',
      image_data_url: importImageUrl,
      barcode_position: importPos,
      show_product_overlay: importShowName,
      show_price_overlay: importShowPrice,
      created_at: '',
    };
    return {
      ...config,
      custom_templates: [tempEntry, ...config.custom_templates],
    };
  }, [config, importImageUrl, importName, importPos, importShowName, importShowPrice]);

  return (
    <div className="space-y-5">
      {/* Header & actions */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Tag className="w-5 h-5 text-[#0875F9]" />
            <h2 className="text-lg font-extrabold text-[#071F49]">
              Flyers &amp; Étiquettes Produits
            </h2>
          </div>
          <p className="text-xs text-slate-500 max-w-2xl">
            Choisissez un modèle professionnel ou importez votre propre visuel (PNG, JPG, WebP). Le{' '}
            <strong className="text-[#071F49]">code-barres EAN-13 / Code-128</strong> du produit est
            ajouté automatiquement sur un fond blanc pur pour garantir un scan immédiat en caisse.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={selectedPreviewProdId}
            onChange={(e) => setSelectedPreviewProdId(e.target.value)}
            aria-label="Produit d'aperçu"
            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#071F49] max-w-[200px]"
          >
            <option value="sample">Produit exemple</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() =>
              persistConfig(config)
            }
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60 whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Enregistrement...' : 'Enregistrer'}
          </button>
        </div>
      </div>

      {/* Live Preview + Default Options */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Options panel */}
        <div className="xl:col-span-7 bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-extrabold text-[#071F49]">
              Options par défaut des étiquettes
            </h3>
            <button
              type="button"
              onClick={() =>
                setConfig((prev) => ({
                  ...DEFAULT_PRODUCT_LABEL_CONFIG,
                  custom_templates: prev.custom_templates,
                }))
              }
              className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-[#0875F9]"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Valeurs par défaut
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">
                Format d&apos;impression par défaut
              </label>
              <select
                value={config.default_layout}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    default_layout: e.target.value as BarcodeLabelLayout,
                  }))
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#071F49]"
              >
                {LABEL_LAYOUT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                {LABEL_LAYOUT_OPTIONS.find((o) => o.id === config.default_layout)?.desc}
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">
                Texte du badge promotionnel
              </label>
              <input
                type="text"
                maxLength={18}
                value={config.promo_badge_text}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, promo_badge_text: e.target.value }))
                }
                placeholder="Ex : PROMO, -20%, NOUVEAU"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-[#071F49]"
              />
              <p className="text-[11px] text-slate-500 mt-1">
                Affiché sur les modèles Promo, Nature &amp; Frais et Badge Prix Choc.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-100">
            <div className="flex items-center gap-2.5">
              <label
                className="relative w-9 h-9 rounded-lg border border-slate-300 overflow-hidden cursor-pointer shrink-0"
                style={{ backgroundColor: config.accent_color }}
                title="Couleur principale de l'étiquette"
              >
                <input
                  type="color"
                  value={config.accent_color}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      accent_color: e.target.value.toUpperCase(),
                    }))
                  }
                  className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
                />
              </label>
              <div>
                <div className="text-xs font-bold text-[#071F49]">Couleur d&apos;accentuation</div>
                <div className="text-[11px] font-mono text-slate-500">{config.accent_color}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-semibold text-[#071F49]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.show_company_name}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, show_company_name: e.target.checked }))
                  }
                  className="accent-[#0875F9]"
                />
                Enseigne
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.show_price}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, show_price: e.target.checked }))
                  }
                  className="accent-[#0875F9]"
                />
                Prix
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.show_sku}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, show_sku: e.target.checked }))
                  }
                  className="accent-[#0875F9]"
                />
                SKU
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.show_expiration}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, show_expiration: e.target.checked }))
                  }
                  className="accent-[#0875F9]"
                />
                Expiration
              </label>
            </div>
          </div>
        </div>

        {/* Active Template Live Preview */}
        <div className="xl:col-span-5 bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-[#071F49]">Aperçu du modèle actif</h3>
              <p className="text-[11px] text-slate-500">
                Code-barres scannable ajouté automatiquement.
              </p>
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  await exportBarcodeLabelsPdf({
                    companyName,
                    currency,
                    dateFormat: settings?.date_format,
                    layout: config.default_layout === 'thermal_58x40' ? 'a4_3x8' : config.default_layout,
                    showPrice: config.show_price,
                    showSku: config.show_sku,
                    showExpiration: config.show_expiration,
                    showCompanyName: config.show_company_name,
                    labelConfig: config,
                    items: [{ product: printableProduct, quantity: 1 }],
                  });
                  showToast('PDF généré', 'Aperçu PDF téléchargé avec le code-barres.', 'success');
                }}
                title="Exporter un exemple PDF"
                className="p-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-[#071F49]"
              >
                <Download className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  printBarcodeLabels({
                    companyName,
                    currency,
                    dateFormat: settings?.date_format,
                    layout: config.default_layout,
                    showPrice: config.show_price,
                    showSku: config.show_sku,
                    showExpiration: config.show_expiration,
                    showCompanyName: config.show_company_name,
                    labelConfig: config,
                    items: [{ product: printableProduct, quantity: 1 }],
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold"
              >
                <Printer className="w-3.5 h-3.5" />
                Tester
              </button>
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 flex items-center justify-center">
            <div className="w-full max-w-[320px]">
              <ProductLabelPreview
                product={previewProduct}
                config={config}
                companyName={companyName}
                currency={currency}
                dateFormat={settings?.date_format}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Built-in Templates Gallery */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-4">
        <div>
          <h3 className="text-sm font-extrabold text-[#071F49]">
            Modèles intégrés ({BUILT_IN_LABEL_TEMPLATES.length})
          </h3>
          <p className="text-xs text-slate-500">
            Cliquez sur un modèle pour l’appliquer comme design par défaut de vos étiquettes et flyers produits.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {BUILT_IN_LABEL_TEMPLATES.map((tpl) => {
            const isSelected = config.default_template_id === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  setConfig((prev) => ({
                    ...prev,
                    default_template_id: tpl.id,
                    accent_color: tpl.defaultAccent,
                    ...(tpl.badgeText ? { promo_badge_text: tpl.badgeText } : {}),
                  }));
                }}
                className={`no-theme-override text-left rounded-2xl border p-3 transition-all bg-white hover:bg-slate-50 flex flex-col gap-2.5 ${
                  isSelected
                    ? 'border-[#0875F9] ring-2 ring-[#0875F9]/20'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <ProductLabelPreview
                  product={previewProduct}
                  config={config}
                  templateId={tpl.id}
                  accentColor={tpl.defaultAccent}
                  promoBadgeText={tpl.badgeText || config.promo_badge_text}
                  companyName={companyName}
                  currency={currency}
                  dateFormat={settings?.date_format}
                  compact
                />

                <div className="flex items-start justify-between gap-2 px-0.5">
                  <div className="min-w-0">
                    <div className="text-xs font-extrabold text-[#071F49] truncate">
                      {tpl.name}
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      {tpl.recommendedFor}
                    </div>
                  </div>
                  {isSelected && (
                    <span className="w-5 h-5 rounded-full bg-[#0875F9] text-white flex items-center justify-center shrink-0 mt-0.5">
                      <Check className="w-3 h-3" />
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom Label / Flyer Importer */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold text-[#071F49] flex items-center gap-2">
              <ImagePlus className="w-4 h-4 text-[#0875F9]" />
              Importer votre propre étiquette ou flyer
            </h3>
            <p className="text-xs text-slate-500">
              Importez un modèle créé dans Canva, Photoshop ou autre (PNG, JPG, WebP). POS_TECH place
              automatiquement le code-barres scannable du produit par-dessus.
            </p>
          </div>
          <label className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold cursor-pointer shrink-0">
            <Upload className="w-4 h-4" />
            {importing ? 'Chargement...' : 'Choisir une image'}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleImportFile}
              className="hidden"
            />
          </label>
        </div>

        {importImageUrl && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 rounded-2xl border border-blue-200 bg-blue-50/40 p-4 items-center">
            <div className="lg:col-span-5">
              <ProductLabelPreview
                product={previewProduct}
                config={tempImportPreviewConfig}
                templateId="__temp_import__"
                companyName={companyName}
                currency={currency}
                dateFormat={settings?.date_format}
              />
            </div>

            <div className="lg:col-span-7 space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Nom du modèle importé
                </label>
                <input
                  type="text"
                  value={importName}
                  onChange={(e) => setImportName(e.target.value)}
                  placeholder="Ex : Flyer Promo Noël, Étiquette Boutique..."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#071F49]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Position automatique du code-barres
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {BARCODE_POSITION_OPTIONS.map((pos) => (
                    <button
                      key={pos.id}
                      type="button"
                      onClick={() => setImportPos(pos.id)}
                      className={`px-2.5 py-2 rounded-xl text-[11px] font-bold border transition-colors ${
                        importPos === pos.id
                          ? 'bg-[#0875F9] text-white border-[#0875F9]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {pos.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap gap-4 text-xs font-semibold text-[#071F49] pt-1">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={importShowName}
                    onChange={(e) => setImportShowName(e.target.checked)}
                    className="accent-[#0875F9]"
                  />
                  Afficher le nom du produit
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={importShowPrice}
                    onChange={(e) => setImportShowPrice(e.target.checked)}
                    className="accent-[#0875F9]"
                  />
                  Afficher le prix
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={importSetDefault}
                    onChange={(e) => setImportSetDefault(e.target.checked)}
                    className="accent-[#0875F9]"
                  />
                  Définir par défaut
                </label>
              </div>

              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleAddCustomTemplate}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
                >
                  <Check className="w-4 h-4" />
                  Ajouter ce modèle
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportImageUrl('');
                    setImportName('');
                  }}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-600 hover:bg-slate-50"
                >
                  Annuler
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Saved Custom Templates Library */}
        {config.custom_templates.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-2">
            {config.custom_templates.map((tpl) => {
              const isSelected = config.default_template_id === tpl.id;
              return (
                <div
                  key={tpl.id}
                  className={`rounded-2xl border p-3 space-y-2.5 bg-white ${
                    isSelected ? 'border-[#0875F9] ring-2 ring-[#0875F9]/20' : 'border-slate-200'
                  }`}
                >
                  <ProductLabelPreview
                    product={previewProduct}
                    config={config}
                    templateId={tpl.id}
                    companyName={companyName}
                    currency={currency}
                    dateFormat={settings?.date_format}
                    compact
                  />

                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-[#071F49] truncate">{tpl.name}</p>
                      <p className="text-[10.5px] text-slate-500">Modèle importé</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setConfig((prev) => ({ ...prev, default_template_id: tpl.id }))
                        }
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                          isSelected
                            ? 'bg-[#0875F9] text-white'
                            : 'bg-slate-100 text-[#071F49] hover:bg-slate-200'
                        }`}
                      >
                        {isSelected ? 'Actif' : 'Utiliser'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCustomTemplate(tpl)}
                        title="Supprimer ce modèle importé"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-[#EF4444] hover:bg-red-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 text-[10.5px]">
                    <select
                      value={tpl.barcode_position}
                      onChange={(e) =>
                        handleUpdateCustomTemplate(tpl.id, {
                          barcode_position: e.target.value as CustomBarcodePosition,
                        })
                      }
                      aria-label={`Position code-barres pour ${tpl.name}`}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 font-semibold text-[#071F49]"
                    >
                      {BARCODE_POSITION_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>

                    <div className="flex items-center gap-2.5 font-semibold text-slate-600">
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={tpl.show_product_overlay}
                          onChange={(e) =>
                            handleUpdateCustomTemplate(tpl.id, {
                              show_product_overlay: e.target.checked,
                            })
                          }
                          className="accent-[#0875F9]"
                        />
                        Nom
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={tpl.show_price_overlay}
                          onChange={(e) =>
                            handleUpdateCustomTemplate(tpl.id, {
                              show_price_overlay: e.target.checked,
                            })
                          }
                          className="accent-[#0875F9]"
                        />
                        Prix
                      </label>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          !importImageUrl && (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-5 text-center text-xs text-slate-500">
              Aucun modèle personnalisé importé pour l’instant. Cliquez sur « Choisir une image » pour importer un flyer ou une étiquette (PNG, JPG ou WebP).
            </div>
          )
        )}
      </div>
    </div>
  );
};
