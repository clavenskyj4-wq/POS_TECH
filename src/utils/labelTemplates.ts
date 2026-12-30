export type BuiltInLabelTemplateId =
  | 'classic_retail'
  | 'promo_flash'
  | 'modern_header'
  | 'minimal_shelf'
  | 'fresh_organic'
  | 'luxury_frame'
  | 'price_badge';

export type BarcodeLabelLayout = 'a4_3x8' | 'a4_2x4_flyer' | 'thermal_58x40';

export type CustomBarcodePosition = 'bottom_center' | 'bottom_right' | 'bottom_left' | 'top_center';

export interface CustomLabelTemplate {
  id: string;
  name: string;
  image_data_url: string;
  barcode_position: CustomBarcodePosition;
  show_product_overlay: boolean;
  show_price_overlay: boolean;
  created_at: string;
}

export interface ProductLabelConfig {
  default_template_id: string; // BuiltInLabelTemplateId or custom template id
  default_layout: BarcodeLabelLayout;
  accent_color: string;
  promo_badge_text: string;
  show_company_name: boolean;
  show_price: boolean;
  show_sku: boolean;
  show_expiration: boolean;
  custom_templates: CustomLabelTemplate[];
}

export interface BuiltInLabelTemplateMeta {
  id: BuiltInLabelTemplateId;
  name: string;
  subtitle: string;
  recommendedFor: string;
  defaultAccent: string;
  badgeText?: string;
}

export const BUILT_IN_LABEL_TEMPLATES: BuiltInLabelTemplateMeta[] = [
  {
    id: 'classic_retail',
    name: 'Classique Boutique',
    subtitle: 'Blanc épuré, cadre discret et prix centré',
    recommendedFor: 'Usage quotidien, épiceries et supérettes',
    defaultAccent: '#0875F9',
  },
  {
    id: 'modern_header',
    name: 'Bandeau Moderne',
    subtitle: 'En-tête coloré enseigne et code-barres net',
    recommendedFor: 'Commerce général et réseaux multi-magasins',
    defaultAccent: '#071F49',
  },
  {
    id: 'promo_flash',
    name: 'Flyer Promo',
    subtitle: 'Bandeau spécial attractif avec prix en grand',
    recommendedFor: 'Soldes, déstockages et offres vedettes',
    defaultAccent: '#DC2626',
    badgeText: 'PROMO',
  },
  {
    id: 'minimal_shelf',
    name: 'Rayon Minimaliste',
    subtitle: 'Prix XL tabulaire et alignement net à gauche',
    recommendedFor: 'Étiquettes de gondole et rayonnages',
    defaultAccent: '#0F172A',
  },
  {
    id: 'fresh_organic',
    name: 'Nature & Frais',
    subtitle: 'Accent vert forêt avec mise en avant expiration',
    recommendedFor: 'Pharmacies, produits frais et alimentation',
    defaultAccent: '#059669',
    badgeText: 'FRAIS',
  },
  {
    id: 'luxury_frame',
    name: 'Luxe & Prestige',
    subtitle: 'Double encadrement sobre anthracite et doré',
    recommendedFor: 'Mode, cosmétiques, parfumerie et cadeaux',
    defaultAccent: '#B45309',
  },
  {
    id: 'price_badge',
    name: 'Badge Prix Choc',
    subtitle: 'Bloc prix contrasté sur fond coloré',
    recommendedFor: 'Bazar, quincaillerie et vente rapide',
    defaultAccent: '#4F46E5',
    badgeText: 'OFFRE',
  },
];

export const LABEL_LAYOUT_OPTIONS: Array<{
  id: BarcodeLabelLayout;
  label: string;
  shortLabel: string;
  desc: string;
}> = [
  {
    id: 'a4_3x8',
    label: 'Planche A4 — 24 étiquettes / page (3 × 8)',
    shortLabel: 'A4 (3×8)',
    desc: 'Format standard pour rayon et produits individuels',
  },
  {
    id: 'a4_2x4_flyer',
    label: 'Flyers A4 — 8 grandes fiches / page (2 × 4)',
    shortLabel: 'Flyers A4 (2×4)',
    desc: 'Grand format idéal pour promos, vitrines et modèles importés',
  },
  {
    id: 'thermal_58x40',
    label: 'Rouleau Thermique — 58 × 40 mm',
    shortLabel: 'Thermique 58×40',
    desc: 'Imprimante d’étiquettes autocollantes continue',
  },
];

export const BARCODE_POSITION_OPTIONS: Array<{
  id: CustomBarcodePosition;
  label: string;
}> = [
  { id: 'bottom_center', label: 'Bas centre' },
  { id: 'bottom_right', label: 'Bas droite' },
  { id: 'bottom_left', label: 'Bas gauche' },
  { id: 'top_center', label: 'Haut centre' },
];

export const DEFAULT_PRODUCT_LABEL_CONFIG: ProductLabelConfig = {
  default_template_id: 'classic_retail',
  default_layout: 'a4_3x8',
  accent_color: '#0875F9',
  promo_badge_text: 'PROMO',
  show_company_name: true,
  show_price: true,
  show_sku: true,
  show_expiration: true,
  custom_templates: [],
};

export function mergeProductLabelConfig(raw?: Partial<ProductLabelConfig> | null): ProductLabelConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_PRODUCT_LABEL_CONFIG,
      custom_templates: [],
    };
  }
  const customTemplates = Array.isArray(raw.custom_templates)
    ? raw.custom_templates.filter(
        (t): t is CustomLabelTemplate =>
          Boolean(t && typeof t.id === 'string' && typeof t.image_data_url === 'string' && t.image_data_url.startsWith('data:image/'))
      )
    : [];

  const validLayout: BarcodeLabelLayout =
    raw.default_layout === 'a4_2x4_flyer' ||
    raw.default_layout === 'thermal_58x40' ||
    raw.default_layout === 'a4_3x8'
      ? raw.default_layout
      : 'a4_3x8';

  const requestedId = typeof raw.default_template_id === 'string' ? raw.default_template_id : 'classic_retail';
  const builtInExists = BUILT_IN_LABEL_TEMPLATES.some((t) => t.id === requestedId);
  const customExists = customTemplates.some((t) => t.id === requestedId);

  return {
    default_template_id: builtInExists || customExists ? requestedId : 'classic_retail',
    default_layout: validLayout,
    accent_color:
      typeof raw.accent_color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accent_color.trim())
        ? raw.accent_color.trim().toUpperCase()
        : DEFAULT_PRODUCT_LABEL_CONFIG.accent_color,
    promo_badge_text:
      typeof raw.promo_badge_text === 'string' && raw.promo_badge_text.trim()
        ? raw.promo_badge_text.trim().slice(0, 18)
        : 'PROMO',
    show_company_name: raw.show_company_name ?? true,
    show_price: raw.show_price ?? true,
    show_sku: raw.show_sku ?? true,
    show_expiration: raw.show_expiration ?? true,
    custom_templates: customTemplates,
  };
}

export function resolveLabelTemplate(
  templateId: string | undefined,
  config: ProductLabelConfig
):
  | { kind: 'builtin'; meta: BuiltInLabelTemplateMeta }
  | { kind: 'custom'; custom: CustomLabelTemplate } {
  const id = templateId || config.default_template_id;
  const custom = config.custom_templates.find((t) => t.id === id);
  if (custom) {
    return { kind: 'custom', custom };
  }
  const builtIn = BUILT_IN_LABEL_TEMPLATES.find((t) => t.id === id) || BUILT_IN_LABEL_TEMPLATES[0];
  return { kind: 'builtin', meta: builtIn };
}
