import * as XLSX from 'xlsx';
import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { recordAuditEvent } from './auditService';
import { generateEAN13, generateSKU } from '../utils/barcode';
import { generateUuid } from '../utils/formatters';
import type {
  Category,
  Product,
  StockBatch,
  StockMovement,
  Supplier,
} from '../types/database';

export interface ParsedImportRow {
  rowNumber: number;
  name: string;
  categoryName: string;
  sku: string;
  barcode: string;
  purchasePrice: number;
  salePrice: number;
  stockQty: number;
  minStockThreshold: number;
  unit: string;
  expirationDate: string;
  supplierName: string;
  description: string;
  existingProductId?: string;
  status: 'new' | 'update' | 'error';
  errors: string[];
}

export interface ProductImportParseResult {
  rows: ParsedImportRow[];
  totalRows: number;
  validCount: number;
  updateCount: number;
  errorCount: number;
}

export interface ProductImportExecuteResult {
  createdProducts: number;
  updatedProducts: number;
  skippedDuplicates: number;
  createdCategories: number;
  createdSuppliers: number;
  createdBatches: number;
}

function normalizeHeader(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[*()]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const HEADER_ALIASES: Record<keyof Omit<ParsedImportRow, 'rowNumber' | 'existingProductId' | 'status' | 'errors'>, string[]> = {
  name: ['nom du produit', 'nom produit', 'produit', 'nom', 'name', 'product name', 'designation', 'article'],
  categoryName: ['categorie', 'category', 'famille', 'rayon'],
  sku: ['sku', 'reference', 'reference sku', 'ref', 'code sku'],
  barcode: ['code barres', 'code barre', 'barcode', 'ean', 'ean 13', 'ean13', 'upc', 'gtin'],
  purchasePrice: ['prix d achat', 'prix achat', 'cout', 'cout achat', 'purchase price', 'cost price', 'cost'],
  salePrice: ['prix de vente', 'prix vente', 'prix', 'pv', 'sale price', 'selling price', 'price'],
  stockQty: ['stock initial', 'stock', 'quantite', 'qte', 'qty', 'stock qty'],
  minStockThreshold: ['seuil minimum', 'seuil alerte', 'seuil', 'min stock', 'min stock threshold', 'stock min'],
  unit: ['unite', 'unit', 'conditionnement'],
  expirationDate: ['date d expiration', 'date expiration', 'expiration', 'date peremption', 'peremption', 'dlc', 'expiration date', 'expiry'],
  supplierName: ['fournisseur', 'supplier', 'supplier name', 'nom fournisseur', 'vendor'],
  description: ['description', 'details', 'notes', 'remarque'],
};

function resolveFieldKey(header: string): keyof typeof HEADER_ALIASES | null {
  const norm = normalizeHeader(header);
  if (!norm) return null;
  for (const [key, aliases] of Object.entries(HEADER_ALIASES) as Array<
    [keyof typeof HEADER_ALIASES, string[]]
  >) {
    if (aliases.includes(norm)) return key;
  }
  return null;
}

function parseNumberValue(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  const str = String(raw)
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!str) return null;
  const num = Number(str);
  return Number.isFinite(num) ? num : null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function normalizeImportDate(raw: unknown): { iso: string; error?: string } {
  if (raw === null || raw === undefined || raw === '') {
    return { iso: '' };
  }

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return {
      iso: `${raw.getFullYear()}-${pad2(raw.getMonth() + 1)}-${pad2(raw.getDate())}`,
    };
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1000) {
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return { iso: `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)}` };
    }
  }

  const text = String(raw).trim();
  if (!text) return { iso: '' };

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return { iso: `${y}-${pad2(m)}-${pad2(d)}` };
    }
    return { iso: '', error: `Date d'expiration invalide (« ${text} »)` };
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const frMatch = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (frMatch) {
    const d = Number(frMatch[1]);
    const m = Number(frMatch[2]);
    const y = Number(frMatch[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return { iso: `${y}-${pad2(m)}-${pad2(d)}` };
    }
    return { iso: '', error: `Date d'expiration invalide (« ${text} »)` };
  }

  return {
    iso: '',
    error: `Format de date non reconnu (« ${text} »). Utilisez AAAA-MM-JJ ou JJ/MM/AAAA.`,
  };
}

export function downloadProductImportTemplate(options: {
  format: 'xlsx' | 'csv';
  categories: Category[];
  suppliers: Supplier[];
  currency: string;
}): void {
  const defaultCat = options.categories[0]?.name || 'Alimentation';
  const secondCat = options.categories[1]?.name || 'Boissons';
  const defaultSup = options.suppliers[0]?.name || 'Distributeur Central';
  const secondSup = options.suppliers[1]?.name || 'Import Export Plus';

  const headers = [
    'Nom du produit *',
    'Catégorie',
    'SKU',
    'Code-barres',
    `Prix d'achat (${options.currency}) *`,
    `Prix de vente (${options.currency}) *`,
    'Stock initial',
    'Seuil minimum',
    'Unité',
    "Date d'expiration (AAAA-MM-JJ)",
    'Fournisseur',
    'Description',
  ];

  const sampleRows = [
    [
      'Riz Basmati Premium 5kg',
      defaultCat,
      'PROD-RIZ-5KG',
      '2001234567893',
      450,
      625,
      40,
      10,
      'sac',
      '2027-06-30',
      defaultSup,
      'Sac de riz parfumé 5 kg',
    ],
    [
      'Lait Évaporé 410g',
      secondCat,
      '',
      '',
      85,
      120,
      60,
      12,
      'boîte',
      '2026-12-15',
      secondSup,
      'Laisser SKU et Code-barres vides pour génération automatique',
    ],
  ];

  const wb = XLSX.utils.book_new();
  const wsData = [headers, ...sampleRows];
  const ws = XLSX.utils.aoa_to_sheet(wsData);
  ws['!cols'] = [
    { wch: 28 },
    { wch: 18 },
    { wch: 16 },
    { wch: 16 },
    { wch: 18 },
    { wch: 18 },
    { wch: 14 },
    { wch: 14 },
    { wch: 12 },
    { wch: 26 },
    { wch: 24 },
    { wch: 38 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Produits');

  if (options.format === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(ws, { FS: ';' });
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Modele_Import_Produits_POS_TECH.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return;
  }

  const guideRows = [
    ['Colonne', 'Obligatoire', 'Format / Règle', 'Exemple'],
    ['Nom du produit *', 'Oui', 'Texte (min 2 caractères)', 'Riz Basmati Premium 5kg'],
    ['Catégorie', 'Non', 'Nom de catégorie existante (créée automatiquement sinon)', defaultCat],
    ['SKU', 'Non', 'Référence interne (générée automatiquement si vide)', 'PROD-RIZ-5KG'],
    ['Code-barres', 'Non', 'EAN-13 ou code fournisseur (généré automatiquement si vide)', '2001234567893'],
    ["Prix d'achat *", 'Oui', 'Nombre >= 0', '450'],
    ['Prix de vente *', 'Oui', 'Nombre >= 0', '625'],
    ['Stock initial', 'Non', 'Entier >= 0 (défaut 0). Crée un lot de stock si > 0', '40'],
    ['Seuil minimum', 'Non', 'Entier >= 0 (défaut entreprise)', '10'],
    ['Unité', 'Non', 'unité, boîte, kg, litre, carton... (défaut : unité)', 'sac'],
    ["Date d'expiration", 'Non', 'AAAA-MM-JJ ou JJ/MM/AAAA', '2027-06-30'],
    ['Fournisseur', 'Non', 'Nom du fournisseur (créé automatiquement si nouveau)', defaultSup],
    ['Description', 'Non', 'Informations complémentaires', 'Format familial'],
    [],
    ['Catégories existantes dans votre boutique', options.categories.map((c) => c.name).join(', ') || 'Aucune'],
    ['Fournisseurs enregistrés dans votre boutique', options.suppliers.map((s) => s.name).join(', ') || 'Aucun'],
  ];
  const guideSheet = XLSX.utils.aoa_to_sheet(guideRows);
  guideSheet['!cols'] = [{ wch: 26 }, { wch: 14 }, { wch: 52 }, { wch: 28 }];
  XLSX.utils.book_append_sheet(wb, guideSheet, 'Guide & Colonnes');

  XLSX.writeFile(wb, 'Modele_Import_Produits_POS_TECH.xlsx');
}

export async function parseProductImportFile(params: {
  file: File;
  existingProducts: Product[];
  defaultMinThreshold: number;
}): Promise<ProductImportParseResult> {
  const buf = await params.file.arrayBuffer();
  const workbook = XLSX.read(buf, { type: 'array', cellDates: true });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('Le fichier ne contient aucune feuille exploitable.');
  }

  const sheet = workbook.Sheets[firstSheetName];
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
    blankrows: false,
  });

  if (matrix.length < 2) {
    throw new Error('Le fichier doit contenir une ligne d’en-têtes et au moins un produit.');
  }

  const rawHeaders = (matrix[0] || []).map((cell) => String(cell ?? ''));
  const colToField = rawHeaders.map((h) => resolveFieldKey(h));

  if (!colToField.includes('name')) {
    throw new Error(
      'Colonne « Nom du produit » introuvable. Téléchargez et utilisez le modèle officiel POS_TECH.'
    );
  }

  const bySku = new Map<string, Product>();
  const byBarcode = new Map<string, Product>();
  for (const p of params.existingProducts) {
    if (p.sku) bySku.set(p.sku.trim().toLowerCase(), p);
    if (p.barcode) byBarcode.set(p.barcode.trim().toLowerCase(), p);
  }

  const seenSkusInFile = new Set<string>();
  const seenBarcodesInFile = new Set<string>();
  const rows: ParsedImportRow[] = [];
  let autoSkuCounter = params.existingProducts.length + 1;

  for (let i = 1; i < matrix.length; i++) {
    const rawRow = matrix[i] || [];
    const hasAnyValue = rawRow.some((cell) => String(cell ?? '').trim() !== '');
    if (!hasAnyValue) continue;

    const record: Record<string, unknown> = {};
    colToField.forEach((field, idx) => {
      if (field && record[field] === undefined) {
        record[field] = rawRow[idx];
      }
    });

    const errors: string[] = [];
    const name = String(record.name ?? '').trim();
    if (name.length < 2) {
      errors.push('Nom du produit requis (min 2 car.)');
    }

    const categoryName = String(record.categoryName ?? '').trim();
    let sku = String(record.sku ?? '').trim();
    let barcode = String(record.barcode ?? '').trim();

    const parsedBuy = parseNumberValue(record.purchasePrice);
    const parsedSell = parseNumberValue(record.salePrice);
    if (parsedBuy === null || parsedBuy < 0) {
      errors.push("Prix d'achat invalide (>= 0)");
    }
    if (parsedSell === null || parsedSell < 0) {
      errors.push('Prix de vente invalide (>= 0)');
    }

    const rawStock = parseNumberValue(record.stockQty);
    const stockQty = rawStock === null ? 0 : Math.round(rawStock);
    if (stockQty < 0) {
      errors.push('Le stock ne peut pas être négatif');
    }

    const rawMin = parseNumberValue(record.minStockThreshold);
    const minStockThreshold =
      rawMin === null ? params.defaultMinThreshold : Math.max(0, Math.round(rawMin));

    const unit = String(record.unit ?? '').trim() || 'unité';
    const supplierName = String(record.supplierName ?? '').trim();
    const description = String(record.description ?? '').trim();

    const expParsed = normalizeImportDate(record.expirationDate);
    if (expParsed.error) {
      errors.push(expParsed.error);
    }

    if (!sku) {
      sku = generateSKU('PROD', autoSkuCounter++);
    }
    if (!barcode) {
      do {
        barcode = generateEAN13();
      } while (seenBarcodesInFile.has(barcode.toLowerCase()));
    }

    const skuLower = sku.toLowerCase();
    const barcodeLower = barcode.toLowerCase();
    if (seenSkusInFile.has(skuLower)) {
      errors.push(`SKU « ${sku} » en double dans ce fichier`);
    }
    if (seenBarcodesInFile.has(barcodeLower)) {
      errors.push(`Code-barres « ${barcode} » en double dans ce fichier`);
    }
    seenSkusInFile.add(skuLower);
    seenBarcodesInFile.add(barcodeLower);

    const existing = bySku.get(skuLower) || byBarcode.get(barcodeLower);

    rows.push({
      rowNumber: i + 1,
      name,
      categoryName,
      sku,
      barcode,
      purchasePrice: parsedBuy ?? 0,
      salePrice: parsedSell ?? 0,
      stockQty,
      minStockThreshold,
      unit,
      expirationDate: expParsed.iso,
      supplierName,
      description,
      existingProductId: existing?.id,
      status: errors.length > 0 ? 'error' : existing ? 'update' : 'new',
      errors,
    });
  }

  return {
    rows,
    totalRows: rows.length,
    validCount: rows.filter((r) => r.status === 'new').length,
    updateCount: rows.filter((r) => r.status === 'update').length,
    errorCount: rows.filter((r) => r.status === 'error').length,
  };
}

const CATEGORY_COLORS = ['#0875F9', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#06B6D4'];

export async function executeProductImport(params: {
  tenantId: string;
  userId: string;
  userName: string;
  rows: ParsedImportRow[];
  duplicateStrategy: 'skip' | 'update';
  existingCategories: Category[];
  existingSuppliers: Supplier[];
  existingProducts: Product[];
}): Promise<ProductImportExecuteResult> {
  const now = new Date().toISOString();
  const catByName = new Map<string, Category>();
  params.existingCategories.forEach((c) => {
    catByName.set(c.name.trim().toLowerCase(), c);
  });

  const supByName = new Map<string, Supplier>();
  params.existingSuppliers.forEach((s) => {
    supByName.set(s.name.trim().toLowerCase(), s);
  });

  const existingById = new Map<string, Product>();
  params.existingProducts.forEach((p) => {
    existingById.set(p.id, p);
  });

  let createdProducts = 0;
  let updatedProducts = 0;
  let skippedDuplicates = 0;
  let createdCategories = 0;
  let createdSuppliers = 0;
  let createdBatches = 0;

  const categoriesToPut: Category[] = [];
  const suppliersToPut: Supplier[] = [];
  const productsToPut: Product[] = [];
  const batchesToPut: StockBatch[] = [];
  const movementsToPut: StockMovement[] = [];
  const syncItemsToAdd: Array<{
    id: string;
    tenant_id: string;
    client_op_id: string;
    table_name: string;
    operation: 'upsert';
    record_id: string;
    payload: string;
    status: 'pending';
    retry_count: number;
    created_at: string;
    updated_at: string;
  }> = [];

  const queueUpsert = (tableName: string, recordId: string, payload: unknown) => {
    syncItemsToAdd.push({
      id: generateUuid(),
      tenant_id: params.tenantId,
      client_op_id: generateUuid(),
      table_name: tableName,
      operation: 'upsert',
      record_id: recordId,
      payload: JSON.stringify(payload),
      status: 'pending',
      retry_count: 0,
      created_at: now,
      updated_at: now,
    });
  };

  let fallbackCategory = params.existingCategories[0];
  const ensureCategory = (rawCatName: string): Category => {
    const cleanName = rawCatName.trim();
    if (!cleanName) {
      if (fallbackCategory) return fallbackCategory;
      const defCat: Category = {
        id: generateUuid(),
        tenant_id: params.tenantId,
        name: 'Général',
        icon: 'Package',
        color: '#0875F9',
        sort_order: 1,
        created_at: now,
        updated_at: now,
      };
      categoriesToPut.push(defCat);
      queueUpsert('categories', defCat.id, defCat);
      catByName.set('général', defCat);
      fallbackCategory = defCat;
      createdCategories += 1;
      return defCat;
    }

    const key = cleanName.toLowerCase();
    const existing = catByName.get(key);
    if (existing) return existing;

    const newCat: Category = {
      id: generateUuid(),
      tenant_id: params.tenantId,
      name: cleanName,
      icon: 'Package',
      color: CATEGORY_COLORS[catByName.size % CATEGORY_COLORS.length],
      sort_order: catByName.size + 1,
      created_at: now,
      updated_at: now,
    };
    categoriesToPut.push(newCat);
    queueUpsert('categories', newCat.id, newCat);
    catByName.set(key, newCat);
    if (!fallbackCategory) fallbackCategory = newCat;
    createdCategories += 1;
    return newCat;
  };

  const ensureSupplier = (rawSupName: string): Supplier | undefined => {
    const cleanName = rawSupName.trim();
    if (!cleanName) return undefined;
    const key = cleanName.toLowerCase();
    const existing = supByName.get(key);
    if (existing) return existing;

    const newSup: Supplier = {
      id: generateUuid(),
      tenant_id: params.tenantId,
      name: cleanName,
      balance_owed: 0,
      created_at: now,
      updated_at: now,
    };
    suppliersToPut.push(newSup);
    queueUpsert('suppliers', newSup.id, newSup);
    supByName.set(key, newSup);
    createdSuppliers += 1;
    return newSup;
  };

  const validRows = params.rows.filter((r) => r.status !== 'error');

  for (const row of validRows) {
    if (row.existingProductId && params.duplicateStrategy === 'skip') {
      skippedDuplicates += 1;
      continue;
    }

    const cat = ensureCategory(row.categoryName);
    const sup = ensureSupplier(row.supplierName);
    const existing = row.existingProductId ? existingById.get(row.existingProductId) : undefined;
    const productId = existing ? existing.id : generateUuid();

    const record: Product = {
      id: productId,
      tenant_id: params.tenantId,
      category_id: cat.id,
      sku: row.sku,
      barcode: row.barcode,
      name: row.name,
      description: row.description || existing?.description,
      image_url: existing?.image_url,
      visual_key: existing?.visual_key,
      purchase_price: row.purchasePrice,
      sale_price: row.salePrice,
      stock_qty: existing ? existing.stock_qty + row.stockQty : row.stockQty,
      min_stock_threshold: row.minStockThreshold,
      unit: row.unit,
      expiration_date: row.expirationDate || existing?.expiration_date || undefined,
      supplier_id: sup?.id || existing?.supplier_id,
      supplier_name: sup?.name || existing?.supplier_name,
      is_active: true,
      created_at: existing ? existing.created_at : now,
      updated_at: now,
    };

    productsToPut.push(record);
    queueUpsert('products', record.id, record);

    if (existing) {
      updatedProducts += 1;
    } else {
      createdProducts += 1;
    }

    if (row.stockQty > 0 || row.expirationDate || sup) {
      if (row.stockQty > 0 || row.expirationDate) {
        const batch: StockBatch = {
          id: generateUuid(),
          tenant_id: params.tenantId,
          product_id: record.id,
          product_name: record.name,
          batch_number: `IMP-${now.slice(2, 10).replace(/-/g, '')}-${String(row.rowNumber).padStart(3, '0')}`,
          expiration_date: row.expirationDate || undefined,
          initial_qty: row.stockQty,
          remaining_qty: row.stockQty,
          unit_cost: row.purchasePrice,
          supplier_id: sup?.id,
          supplier_name: sup?.name,
          notes: 'Import catalogue Excel/CSV',
          received_at: now,
          created_at: now,
          updated_at: now,
        };
        batchesToPut.push(batch);
        queueUpsert('stock_batches', batch.id, batch);
        createdBatches += 1;
      }

      if (row.stockQty > 0) {
        const prevQty = existing ? existing.stock_qty : 0;
        const mov: StockMovement = {
          id: generateUuid(),
          tenant_id: params.tenantId,
          product_id: record.id,
          product_name: record.name,
          movement_type: 'in',
          quantity_delta: row.stockQty,
          previous_qty: prevQty,
          new_qty: record.stock_qty,
          reason: sup
            ? `Import Excel/CSV · Fournisseur : ${sup.name}`
            : 'Import Excel/CSV',
          user_id: params.userId,
          user_name: params.userName,
          created_at: now,
        };
        movementsToPut.push(mov);
        queueUpsert('stock_movements', mov.id, mov);
      }
    }
  }

  await db.transaction(
    'rw',
    [db.categories, db.suppliers, db.products, db.stockBatches, db.stockMovements, db.syncQueue],
    async () => {
      if (categoriesToPut.length > 0) await db.categories.bulkPut(categoriesToPut);
      if (suppliersToPut.length > 0) await db.suppliers.bulkPut(suppliersToPut);
      if (productsToPut.length > 0) await db.products.bulkPut(productsToPut);
      if (batchesToPut.length > 0) await db.stockBatches.bulkPut(batchesToPut);
      if (movementsToPut.length > 0) await db.stockMovements.bulkPut(movementsToPut);
      if (syncItemsToAdd.length > 0) await db.syncQueue.bulkAdd(syncItemsToAdd);
    }
  );

  if (createdProducts > 0 || updatedProducts > 0) {
    await recordAuditEvent({
      tenantId: params.tenantId,
      userId: params.userId,
      userName: params.userName,
      operationType: 'product_create',
      action: `Import catalogue : ${createdProducts} créé(s), ${updatedProducts} mis à jour`,
      entityType: 'product',
      entityLabel: `${createdProducts + updatedProducts} produit(s) Excel/CSV`,
      newValue: `${createdCategories} catégorie(s) et ${createdSuppliers} fournisseur(s) créés`,
      severity: 'info',
      createdAt: now,
    });
  }

  return {
    createdProducts,
    updatedProducts,
    skippedDuplicates,
    createdCategories,
    createdSuppliers,
    createdBatches,
  };
}
