import React, { useRef, useState } from 'react';
import {
  Upload,
  FileSpreadsheet,
  Download,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Truck,
  CalendarClock,
  FileText,
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { BrandLoader } from '../common/BrandLoader';
import {
  downloadProductImportTemplate,
  executeProductImport,
  parseProductImportFile,
  type ProductImportParseResult,
} from '../../services/productImportService';
import { formatCurrency, formatDate } from '../../utils/formatters';
import type { Category, Product, Supplier } from '../../types/database';

interface ProductImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  userId: string;
  userName: string;
  currency: string;
  dateFormat?: string;
  defaultMinThreshold: number;
  categories: Category[];
  suppliers: Supplier[];
  existingProducts: Product[];
  onCompleted: (summary: {
    createdProducts: number;
    updatedProducts: number;
    skippedDuplicates: number;
    createdCategories: number;
    createdSuppliers: number;
  }) => void;
}

export const ProductImportModal: React.FC<ProductImportModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  userId,
  userName,
  currency,
  dateFormat,
  defaultMinThreshold,
  categories,
  suppliers,
  existingProducts,
  onCompleted,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFileName, setSelectedFileName] = useState<string>('');
  const [parseResult, setParseResult] = useState<ProductImportParseResult | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [duplicateStrategy, setDuplicateStrategy] = useState<'skip' | 'update'>('skip');
  const [dragActive, setDragActive] = useState(false);

  const resetState = () => {
    setSelectedFileName('');
    setParseResult(null);
    setParseError(null);
    setParsing(false);
    setImporting(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleClose = () => {
    if (importing) return;
    resetState();
    onClose();
  };

  const processFile = async (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (!['xlsx', 'xls', 'csv'].includes(ext)) {
      setParseError('Format non supporté. Sélectionnez un fichier Excel (.xlsx, .xls) ou CSV (.csv).');
      return;
    }

    setParsing(true);
    setParseError(null);
    setSelectedFileName(file.name);
    try {
      const result = await parseProductImportFile({
        file,
        existingProducts,
        defaultMinThreshold,
      });
      setParseResult(result);
    } catch (err) {
      setParseResult(null);
      setParseError(err instanceof Error ? err.message : 'Impossible de lire ce fichier.');
    } finally {
      setParsing(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      processFile(file);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      processFile(file);
    }
  };

  const readyToImportCount = parseResult
    ? duplicateStrategy === 'update'
      ? parseResult.validCount + parseResult.updateCount
      : parseResult.validCount
    : 0;

  const handleExecuteImport = async () => {
    if (!parseResult || readyToImportCount === 0) return;
    setImporting(true);
    setParseError(null);
    try {
      const summary = await executeProductImport({
        tenantId,
        userId,
        userName,
        rows: parseResult.rows,
        duplicateStrategy,
        existingCategories: categories,
        existingSuppliers: suppliers,
        existingProducts,
      });
      resetState();
      onCompleted(summary);
      onClose();
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "Erreur lors de l'importation des produits.");
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Importer des Produits en Masse (Excel / CSV)"
      subtitle="Téléchargez le modèle officiel incluant Catégorie, Prix, Stock, Date d'expiration et Fournisseur, puis importez vos produits directement."
      size="xl"
      closeOnBackdrop={false}
    >
      <div className="space-y-4">
        {/* Step 1: Download Template */}
        <div className="rounded-2xl border border-blue-200 bg-blue-50/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-[#0875F9]" />
              <h3 className="text-xs font-extrabold text-[#071F49]">
                1. Modèle d&apos;importation officiel POS_TECH
              </h3>
            </div>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              Contient tous les champs requis et recommandés : <strong>Nom</strong>, <strong>Catégorie</strong>,{' '}
              <strong>SKU</strong>, <strong>Code-barres</strong>, <strong>Prix d&apos;achat / vente</strong>,{' '}
              <strong>Stock &amp; Seuil</strong>, <strong>Unité</strong>,{' '}
              <strong>Date d&apos;expiration</strong> et <strong>Fournisseur</strong>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                downloadProductImportTemplate({
                  format: 'xlsx',
                  categories,
                  suppliers,
                  currency,
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold shadow-xs"
            >
              <Download className="w-3.5 h-3.5 text-[#38BDF8]" />
              Modèle Excel (.xlsx)
            </button>
            <button
              type="button"
              onClick={() =>
                downloadProductImportTemplate({
                  format: 'csv',
                  categories,
                  suppliers,
                  currency,
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-300 hover:border-[#0875F9] text-[#071F49] text-xs font-bold"
            >
              <FileText className="w-3.5 h-3.5 text-[#0875F9]" />
              Modèle CSV
            </button>
          </div>
        </div>

        {/* Step 2: Dropzone / File Picker */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          className={`rounded-2xl border-2 border-dashed p-5 text-center transition-colors ${
            dragActive
              ? 'border-[#0875F9] bg-blue-50/70'
              : 'border-slate-300 bg-slate-50/60 hover:border-[#0875F9]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleFileChange}
            className="hidden"
          />
          {parsing ? (
            <div className="py-4 flex flex-col items-center gap-2">
              <BrandLoader size="sm" label="Analyse du fichier en cours..." />
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="w-11 h-11 rounded-2xl bg-[#0875F9]/10 text-[#0875F9] flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-bold text-[#071F49]">
                  {selectedFileName
                    ? `Fichier sélectionné : ${selectedFileName}`
                    : '2. Glissez-déposez votre fichier rempli ici ou parcourez votre ordinateur'}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Formats acceptés : Excel (.xlsx, .xls) et CSV (.csv). Les catégories et fournisseurs nouveaux sont créés automatiquement.
                </p>
              </div>
              <div className="flex justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
                >
                  {selectedFileName ? 'Changer de fichier' : 'Choisir un fichier Excel / CSV'}
                </button>
                {selectedFileName && (
                  <button
                    type="button"
                    onClick={resetState}
                    className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50"
                  >
                    Réinitialiser
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {parseError && (
          <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-[#EF4444]">
            <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{parseError}</span>
          </div>
        )}

        {/* Step 3: Preview & Validation Summary */}
        {parseResult && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="font-bold text-[#071F49]">
                  {parseResult.totalRows} ligne(s) lue(s)
                </span>
                <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                  {parseResult.validCount} nouveau(x)
                </span>
                {parseResult.updateCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-amber-700 font-bold">
                    <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B]" />
                    {parseResult.updateCount} existant(s)
                  </span>
                )}
                {parseResult.errorCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-[#EF4444] font-bold">
                    <XCircle className="w-3.5 h-3.5" />
                    {parseResult.errorCount} erreur(s)
                  </span>
                )}
              </div>

              {parseResult.updateCount > 0 && (
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-600">Si SKU/Code-barres existe :</span>
                  <select
                    value={duplicateStrategy}
                    onChange={(e) => setDuplicateStrategy(e.target.value as 'skip' | 'update')}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-[#071F49]"
                  >
                    <option value="skip">Ignorer les doublons</option>
                    <option value="update">Mettre à jour &amp; ajouter le stock</option>
                  </select>
                </div>
              )}
            </div>

            {parseResult.rows.length > 150 && (
              <p className="text-[11px] font-medium text-slate-500">
                Aperçu limité aux 150 premières lignes (erreurs affichées en priorité) sur {parseResult.rows.length} — toutes les lignes valides seront importées.
              </p>
            )}

            <div className="max-h-72 overflow-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                  <tr>
                    <th className="py-2 px-3">Ligne</th>
                    <th className="py-2 px-3">Produit</th>
                    <th className="py-2 px-3">Catégorie</th>
                    <th className="py-2 px-3">Fournisseur</th>
                    <th className="py-2 px-3">Expiration</th>
                    <th className="py-2 px-3 text-right">Achat / Vente</th>
                    <th className="py-2 px-3 text-right">Stock</th>
                    <th className="py-2 px-3">Statut</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {[
                    ...parseResult.rows.filter((r) => r.status === 'error'),
                    ...parseResult.rows.filter((r) => r.status !== 'error'),
                  ]
                    .slice(0, 150)
                    .map((row) => (
                    <tr
                      key={row.rowNumber}
                      className={row.status === 'error' ? 'bg-red-50/50' : 'hover:bg-slate-50'}
                    >
                      <td className="py-2 px-3 font-mono text-slate-400">#{row.rowNumber}</td>
                      <td className="py-2 px-3">
                        <p className="font-bold text-[#071F49]">{row.name || '—'}</p>
                        <p className="text-[10px] font-mono text-slate-400">
                          {row.sku} · {row.barcode}
                        </p>
                      </td>
                      <td className="py-2 px-3 text-slate-600">{row.categoryName || 'Général'}</td>
                      <td className="py-2 px-3 text-slate-600">
                        {row.supplierName ? (
                          <span className="inline-flex items-center gap-1 font-medium text-[#071F49]">
                            <Truck className="w-3 h-3 text-[#0875F9]" />
                            {row.supplierName}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        {row.expirationDate ? (
                          <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                            <CalendarClock className="w-3 h-3 text-[#0875F9]" />
                            {formatDate(row.expirationDate, dateFormat)}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">
                        <span className="text-slate-500">
                          {formatCurrency(row.purchasePrice, currency)}
                        </span>{' '}
                        /{' '}
                        <span className="font-bold text-[#071F49]">
                          {formatCurrency(row.salePrice, currency)}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums font-bold text-[#071F49]">
                        {row.stockQty} {row.unit}
                      </td>
                      <td className="py-2 px-3">
                        {row.status === 'error' ? (
                          <span className="text-[11px] font-bold text-[#EF4444]">
                            {row.errors.join(' · ')}
                          </span>
                        ) : row.status === 'update' ? (
                          <span className="text-[11px] font-bold text-amber-700">
                            {duplicateStrategy === 'update' ? 'Mise à jour' : 'Ignoré (doublon)'}
                          </span>
                        ) : (
                          <span className="text-[11px] font-bold text-[#10B981]">Prêt</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <p className="text-[11px] text-slate-500">
            Les lots avec stock initial, date d&apos;expiration ou fournisseur sont aussi enregistrés dans Stock &amp; Traçabilité.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={importing}
              onClick={handleClose}
              className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-[#071F49] hover:bg-slate-50 disabled:opacity-50"
            >
              Annuler
            </button>
            <button
              type="button"
              disabled={importing || parsing || readyToImportCount === 0}
              onClick={handleExecuteImport}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-50"
            >
              {importing && <BrandLoader size="xs" />}
              {importing
                ? 'Importation en cours...'
                : `Importer ${readyToImportCount} produit(s)`}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};
