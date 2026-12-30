import { z } from 'zod';

export function isValidPhoneNumber(value?: string | null): boolean {
  const trimmed = (value || '').trim();
  if (!trimmed) return true;
  if (/[a-zA-ZÀ-ÿ]/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

const optionalPhoneSchema = z
  .string()
  .trim()
  .refine(
    (val) => !val || isValidPhoneNumber(val),
    'Numéro de téléphone invalide (7 à 15 chiffres, aucun texte autorisé)'
  )
  .optional()
  .or(z.literal(''));

export const productSchema = z.object({
  name: z.string().trim().min(2, 'Le nom du produit doit contenir au moins 2 caractères'),
  sku: z.string().trim().min(2, 'La référence SKU est requise'),
  barcode: z.string().trim().min(4, 'Le code-barres est requis'),
  category_id: z.string().min(1, 'Veuillez sélectionner une catégorie'),
  purchase_price: z.coerce.number().min(0, "Le prix d'achat doit être positif"),
  sale_price: z.coerce.number().min(0.01, 'Le prix de vente doit être supérieur à 0'),
  stock_qty: z.coerce.number().int('Le stock doit être un entier').min(0, 'Le stock ne peut pas être négatif'),
  min_stock_threshold: z.coerce.number().int().min(0, 'Le seuil minimum doit être positif'),
  unit: z.string().trim().min(1, "L'unité est requise"),
  expiration_date: z.string().trim().optional().or(z.literal('')),
  supplier_id: z.string().trim().optional().or(z.literal('')),
  image_url: z
    .string()
    .trim()
    .refine(
      (val) => !val || val.startsWith('http://') || val.startsWith('https://') || val.startsWith('data:image/') || val.startsWith('/'),
      "Le lien image doit être une URL valide (https://...) ou une image locale"
    )
    .optional()
    .or(z.literal('')),
  description: z.string().optional(),
});

export const categorySchema = z.object({
  name: z.string().trim().min(2, 'Le nom de la catégorie est requis'),
  icon: z.string().min(1, 'Icône requise'),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Couleur hexadécimale invalide'),
});

export const customerSchema = z.object({
  full_name: z.string().trim().min(2, 'Le nom complet est requis'),
  phone: optionalPhoneSchema,
  email: z.string().trim().email('Adresse e-mail invalide').optional().or(z.literal('')),
  address: z.string().trim().optional(),
  notes: z.string().trim().optional(),
  credit_authorized: z.boolean().optional(),
});

export const supplierSchema = z.object({
  name: z.string().trim().min(2, 'La raison sociale est requise'),
  contact_name: z.string().trim().optional(),
  phone: optionalPhoneSchema,
  email: z.string().trim().email('Adresse e-mail invalide').optional().or(z.literal('')),
  address: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

export const expenseSchema = z.object({
  category: z.string().trim().min(2, 'La catégorie est requise'),
  amount: z.coerce.number().positive('Le montant doit être supérieur à 0'),
  payment_method: z.enum(['cash', 'card', 'mobile_money']),
  description: z.string().trim().min(3, 'Une description est requise'),
  expense_date: z.string().min(1, 'La date est requise'),
});

export const tenantCreateSchema = z.object({
  name: z.string().trim().min(2, "Le nom de l'entreprise est requis"),
  business_type: z.string().trim().min(2, "Le secteur d'activité est requis"),
  email: z.string().trim().email('Adresse e-mail invalide'),
  phone: z
    .string()
    .trim()
    .refine(
      (val) => val.replace(/\D/g, '').length >= 7 && !/[a-zA-ZÀ-ÿ]/.test(val),
      'Téléphone requis (7 à 15 chiffres, aucun texte autorisé)'
    ),
  city: z.string().trim().min(2, 'Ville requise'),
  currency: z.string().min(3),
  tax_rate: z.coerce.number().min(0).max(50),
});

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value?: string | null): boolean {
  return Boolean(value && EMAIL_REGEX.test(value.trim()));
}
