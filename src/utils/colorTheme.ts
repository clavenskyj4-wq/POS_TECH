export type ThemeMode = 'light' | 'dark';

export type SidebarSurfaceStyle = 'transparent' | 'surface' | 'tinted' | 'dark';

export type ButtonRadiusStyle = 'sharp' | 'rounded' | 'pill';

export type ButtonFinishStyle = 'solid' | 'gradient' | 'soft';

export interface CustomThemeColors {
  primary: string;
  secondary: string;
  accent: string;
  canvasLight: string;
  canvasDark: string;
}

export interface AppThemePreferences {
  paletteId: string;
  colors: CustomThemeColors;
  sidebarStyle: SidebarSurfaceStyle;
  buttonRadius: ButtonRadiusStyle;
  buttonStyle: ButtonFinishStyle;
}

export interface ThemePalettePreset {
  id: string;
  name: string;
  description: string;
  colors: CustomThemeColors;
  recommendedSidebar?: SidebarSurfaceStyle;
  recommendedButtonStyle?: ButtonFinishStyle;
}

export const DEFAULT_PALETTE_ID = 'ocean_tech';

export const THEME_PALETTE_PRESETS: ThemePalettePreset[] = [
  {
    id: 'ocean_tech',
    name: 'Bleu POS_TECH',
    description: 'Palette historique claire et professionnelle',
    colors: {
      primary: '#0875F9',
      secondary: '#071F49',
      accent: '#38BDF8',
      canvasLight: '#F3F6FB',
      canvasDark: '#0B1220',
    },
    recommendedSidebar: 'transparent',
    recommendedButtonStyle: 'solid',
  },
  {
    id: 'emerald_pro',
    name: 'Émeraude Retail',
    description: 'Commerce moderne, pharmacie et alimentation',
    colors: {
      primary: '#059669',
      secondary: '#064E3B',
      accent: '#34D399',
      canvasLight: '#F2F8F6',
      canvasDark: '#071612',
    },
    recommendedSidebar: 'tinted',
    recommendedButtonStyle: 'solid',
  },
  {
    id: 'indigo_corp',
    name: 'Indigo Corporate',
    description: 'Gestion SaaS sobre et haut de gamme',
    colors: {
      primary: '#4F46E5',
      secondary: '#1E1B4B',
      accent: '#818CF8',
      canvasLight: '#F4F5FB',
      canvasDark: '#0E0F21',
    },
    recommendedSidebar: 'surface',
    recommendedButtonStyle: 'gradient',
  },
  {
    id: 'slate_graphite',
    name: 'Graphite Exécutif',
    description: 'Minimaliste monochrome à fort contraste',
    colors: {
      primary: '#1E293B',
      secondary: '#0F172A',
      accent: '#64748B',
      canvasLight: '#F4F5F7',
      canvasDark: '#0B0F17',
    },
    recommendedSidebar: 'dark',
    recommendedButtonStyle: 'solid',
  },
  {
    id: 'amber_gold',
    name: 'Ambre & Espresso',
    description: 'Boutique, restauration et café chaleureux',
    colors: {
      primary: '#D97706',
      secondary: '#292524',
      accent: '#F59E0B',
      canvasLight: '#F9F7F3',
      canvasDark: '#161311',
    },
    recommendedSidebar: 'tinted',
    recommendedButtonStyle: 'solid',
  },
  {
    id: 'crimson_express',
    name: 'Carmin Express',
    description: 'Vente rapide et grande visibilité des actions',
    colors: {
      primary: '#DC2626',
      secondary: '#3B0A0A',
      accent: '#F87171',
      canvasLight: '#FAF5F5',
      canvasDark: '#180B0C',
    },
    recommendedSidebar: 'surface',
    recommendedButtonStyle: 'solid',
  },
  {
    id: 'teal_clinic',
    name: 'Sarcelle Santé',
    description: 'Cliniques, optiques et bien-être',
    colors: {
      primary: '#0D9488',
      secondary: '#134E4A',
      accent: '#2DD4BF',
      canvasLight: '#F1F8F7',
      canvasDark: '#071716',
    },
    recommendedSidebar: 'transparent',
    recommendedButtonStyle: 'gradient',
  },
  {
    id: 'royal_violet',
    name: 'Violet Prestige',
    description: 'Beauté, mode et services premium',
    colors: {
      primary: '#7C3AED',
      secondary: '#2E1065',
      accent: '#A78BFA',
      canvasLight: '#F6F4FB',
      canvasDark: '#130B24',
    },
    recommendedSidebar: 'tinted',
    recommendedButtonStyle: 'gradient',
  },
];

export const DEFAULT_THEME_PREFERENCES: AppThemePreferences = {
  paletteId: DEFAULT_PALETTE_ID,
  colors: { ...THEME_PALETTE_PRESETS[0].colors },
  sidebarStyle: 'transparent',
  buttonRadius: 'rounded',
  buttonStyle: 'solid',
};

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6})$/;

export const isValidHexColor = (value: string): boolean => HEX_COLOR_RE.test(value.trim());

export const normalizeHexColor = (value: string, fallback: string): string => {
  const cleaned = value.trim();
  if (HEX_COLOR_RE.test(cleaned)) {
    return cleaned.toUpperCase();
  }
  const three = /^#([0-9a-fA-F]{3})$/.exec(cleaned);
  if (three) {
    const [r, g, b] = three[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback.toUpperCase();
};

export interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

export const hexToRgb = (hex: string): RgbTuple => {
  const normalized = normalizeHexColor(hex, '#0875F9').slice(1);
  return {
    r: parseInt(normalized.slice(0, 2), 16),
    g: parseInt(normalized.slice(2, 4), 16),
    b: parseInt(normalized.slice(4, 6), 16),
  };
};

export const rgbToHex = (r: number, g: number, b: number): string => {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
};

export const mixHexColors = (hexA: string, hexB: string, weightB: number): string => {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(
    a.r + (b.r - a.r) * w,
    a.g + (b.g - a.g) * w,
    a.b + (b.b - a.b) * w
  );
};

export const hexToRgba = (hex: string, alpha: number): string => {
  const { r, g, b } = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
};

export const getRelativeLuminance = (hex: string): number => {
  const { r, g, b } = hexToRgb(hex);
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

export const getContrastRatio = (hexA: string, hexB: string): number => {
  const l1 = getRelativeLuminance(hexA);
  const l2 = getRelativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
};

export const getReadableForeground = (bgHex: string): '#FFFFFF' | '#0F172A' => {
  const whiteRatio = getContrastRatio(bgHex, '#FFFFFF');
  const darkRatio = getContrastRatio(bgHex, '#0F172A');
  return whiteRatio >= darkRatio ? '#FFFFFF' : '#0F172A';
};

export const getButtonRadiusPx = (style: ButtonRadiusStyle): string => {
  switch (style) {
    case 'sharp':
      return '6px';
    case 'pill':
      return '9999px';
    case 'rounded':
    default:
      return '12px';
  }
};

export const sanitizeThemePreferences = (raw: unknown): AppThemePreferences => {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_THEME_PREFERENCES,
      colors: { ...DEFAULT_THEME_PREFERENCES.colors },
    };
  }
  const obj = raw as Partial<AppThemePreferences> & { colors?: Partial<CustomThemeColors> };
  const defaults = DEFAULT_THEME_PREFERENCES.colors;
  const sidebarStyle: SidebarSurfaceStyle =
    obj.sidebarStyle === 'surface' ||
    obj.sidebarStyle === 'tinted' ||
    obj.sidebarStyle === 'dark' ||
    obj.sidebarStyle === 'transparent'
      ? obj.sidebarStyle
      : 'transparent';
  const buttonRadius: ButtonRadiusStyle =
    obj.buttonRadius === 'sharp' || obj.buttonRadius === 'pill' || obj.buttonRadius === 'rounded'
      ? obj.buttonRadius
      : 'rounded';
  const buttonStyle: ButtonFinishStyle =
    obj.buttonStyle === 'gradient' || obj.buttonStyle === 'soft' || obj.buttonStyle === 'solid'
      ? obj.buttonStyle
      : 'solid';

  return {
    paletteId: typeof obj.paletteId === 'string' && obj.paletteId.trim() ? obj.paletteId : 'custom',
    colors: {
      primary: normalizeHexColor(obj.colors?.primary || defaults.primary, defaults.primary),
      secondary: normalizeHexColor(obj.colors?.secondary || defaults.secondary, defaults.secondary),
      accent: normalizeHexColor(obj.colors?.accent || defaults.accent, defaults.accent),
      canvasLight: normalizeHexColor(obj.colors?.canvasLight || defaults.canvasLight, defaults.canvasLight),
      canvasDark: normalizeHexColor(obj.colors?.canvasDark || defaults.canvasDark, defaults.canvasDark),
    },
    sidebarStyle,
    buttonRadius,
    buttonStyle,
  };
};

export const buildThemeCssVariables = (
  prefs: AppThemePreferences,
  mode: ThemeMode
): Record<string, string> => {
  const { primary, secondary, accent, canvasLight, canvasDark } = prefs.colors;
  const isDark = mode === 'dark';

  const primaryHover = mixHexColors(primary, isDark ? '#FFFFFF' : '#000000', isDark ? 0.12 : 0.14);
  const primaryActive = mixHexColors(primary, '#000000', 0.22);
  const primaryDark = mixHexColors(primary, '#000000', 0.30);
  const primaryLight = mixHexColors(primary, '#FFFFFF', 0.24);
  const secondaryHover = mixHexColors(secondary, '#FFFFFF', 0.14);
  const secondaryLight = mixHexColors(secondary, '#FFFFFF', 0.26);

  const onPrimary = getReadableForeground(primary);
  const onSecondary = getReadableForeground(secondary);

  const primaryTextOnDark =
    getContrastRatio(primary, '#111B2E') >= 4.5
      ? primary
      : mixHexColors(primary, '#FFFFFF', 0.36);

  const primaryTextOnLight =
    getContrastRatio(primary, '#FFFFFF') >= 4.2
      ? primary
      : mixHexColors(primary, '#000000', 0.32);

  const darkSurface = mixHexColors(canvasDark, '#FFFFFF', 0.06);
  const darkSurface2 = mixHexColors(canvasDark, '#FFFFFF', 0.10);
  const darkSurface3 = mixHexColors(canvasDark, '#FFFFFF', 0.15);
  const darkSurfaceHover = mixHexColors(canvasDark, '#FFFFFF', 0.20);
  const darkBorder = mixHexColors(canvasDark, '#FFFFFF', 0.14);
  const darkBorderStrong = mixHexColors(canvasDark, '#FFFFFF', 0.22);

  const lightCanvas = canvasLight;
  const lightSurface2 = mixHexColors(lightCanvas, '#FFFFFF', 0.6);
  const lightSurface3 = mixHexColors(lightCanvas, '#0F172A', 0.045);

  const primaryRgb = hexToRgb(primary);
  const secondaryRgb = hexToRgb(secondary);

  return {
    '--brand-primary': primary,
    '--brand-primary-rgb': `${primaryRgb.r}, ${primaryRgb.g}, ${primaryRgb.b}`,
    '--brand-primary-hover': primaryHover,
    '--brand-primary-active': primaryActive,
    '--brand-primary-dark': primaryDark,
    '--brand-primary-light': primaryLight,
    '--brand-primary-text': isDark ? primaryTextOnDark : primaryTextOnLight,
    '--brand-primary-soft': hexToRgba(primary, isDark ? 0.18 : 0.10),
    '--brand-primary-soft-hover': hexToRgba(primary, isDark ? 0.26 : 0.16),
    '--brand-primary-border': hexToRgba(primary, isDark ? 0.42 : 0.26),
    '--brand-on-primary': onPrimary,

    '--brand-secondary': secondary,
    '--brand-secondary-rgb': `${secondaryRgb.r}, ${secondaryRgb.g}, ${secondaryRgb.b}`,
    '--brand-secondary-hover': secondaryHover,
    '--brand-secondary-light': secondaryLight,
    '--brand-on-secondary': onSecondary,

    '--brand-accent': accent,
    '--brand-btn-radius': getButtonRadiusPx(prefs.buttonRadius),

    '--app-canvas': isDark ? canvasDark : lightCanvas,
    '--app-surface': isDark ? darkSurface : '#FFFFFF',
    '--app-surface-2': isDark ? darkSurface2 : lightSurface2,
    '--app-surface-3': isDark ? darkSurface3 : lightSurface3,
    '--app-surface-hover': isDark ? darkSurfaceHover : '#E2E8F0',
    '--app-border': isDark ? darkBorder : '#E2E8F0',
    '--app-border-strong': isDark ? darkBorderStrong : '#CBD5E1',
    '--app-text-primary': isDark ? '#F1F5F9' : secondary,
    '--app-text-secondary': isDark ? '#CBD5E1' : '#334155',
    '--app-text-muted': isDark ? '#94A3B8' : '#64748B',
  };
};
