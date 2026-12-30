import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  buildThemeCssVariables,
  DEFAULT_PALETTE_ID,
  DEFAULT_THEME_PREFERENCES,
  getReadableForeground,
  normalizeHexColor,
  sanitizeThemePreferences,
  THEME_PALETTE_PRESETS,
  type AppThemePreferences,
  type ButtonFinishStyle,
  type ButtonRadiusStyle,
  type CustomThemeColors,
  type SidebarSurfaceStyle,
  type ThemeMode,
  type ThemePalettePreset,
} from '../utils/colorTheme';

export type { ThemeMode };

const THEME_STORAGE_KEY = 'pos_tech_theme';
const THEME_PREFS_STORAGE_KEY = 'pos_tech_theme_prefs';

export const getStoredTheme = (): ThemeMode => {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') {
      return saved;
    }
  } catch {
    // ignore storage access issues
  }
  return 'light';
};

export const getStoredThemePreferences = (): AppThemePreferences => {
  try {
    const raw = localStorage.getItem(THEME_PREFS_STORAGE_KEY);
    if (raw) {
      return sanitizeThemePreferences(JSON.parse(raw));
    }
  } catch {
    // ignore invalid stored payload
  }
  return {
    ...DEFAULT_THEME_PREFERENCES,
    colors: { ...DEFAULT_THEME_PREFERENCES.colors },
  };
};

export const applyDocumentTheme = (
  theme: ThemeMode,
  prefs: AppThemePreferences = DEFAULT_THEME_PREFERENCES
): void => {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const isDark = theme === 'dark';

  root.classList.toggle('dark', isDark);
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-palette', prefs.paletteId);
  root.setAttribute('data-sidebar-style', prefs.sidebarStyle);
  root.setAttribute('data-button-radius', prefs.buttonRadius);
  root.setAttribute('data-button-style', prefs.buttonStyle);

  const vars = buildThemeCssVariables(prefs, theme);
  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value);
  }

  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', isDark ? prefs.colors.canvasDark : prefs.colors.secondary);
  }
};

interface ThemeContextValue {
  theme: ThemeMode;
  isDark: boolean;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  themePrefs: AppThemePreferences;
  presets: ThemePalettePreset[];
  onPrimaryColor: string;
  onSecondaryColor: string;
  isDefaultPalette: boolean;
  selectPalette: (paletteId: string, applyRecommended?: boolean) => void;
  updateCustomColor: (key: keyof CustomThemeColors, hex: string) => void;
  setSidebarStyle: (style: SidebarSurfaceStyle) => void;
  setButtonRadius: (radius: ButtonRadiusStyle) => void;
  setButtonStyle: (style: ButtonFinishStyle) => void;
  resetThemePreferences: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const initialTheme = getStoredTheme();
    const initialPrefs = getStoredThemePreferences();
    applyDocumentTheme(initialTheme, initialPrefs);
    return initialTheme;
  });

  const [themePrefs, setThemePrefs] = useState<AppThemePreferences>(() => getStoredThemePreferences());

  useEffect(() => {
    applyDocumentTheme(theme, themePrefs);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
      localStorage.setItem(THEME_PREFS_STORAGE_KEY, JSON.stringify(themePrefs));
    } catch {
      // ignore storage quota errors
    }
  }, [theme, themePrefs]);

  const setTheme = useCallback((nextTheme: ThemeMode) => {
    setThemeState(nextTheme);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const selectPalette = useCallback((paletteId: string, applyRecommended = false) => {
    const found = THEME_PALETTE_PRESETS.find((p) => p.id === paletteId);
    if (!found) return;
    setThemePrefs((prev) => ({
      ...prev,
      paletteId: found.id,
      colors: { ...found.colors },
      ...(applyRecommended && found.recommendedSidebar ? { sidebarStyle: found.recommendedSidebar } : {}),
      ...(applyRecommended && found.recommendedButtonStyle ? { buttonStyle: found.recommendedButtonStyle } : {}),
    }));
  }, []);

  const updateCustomColor = useCallback((key: keyof CustomThemeColors, hex: string) => {
    setThemePrefs((prev) => {
      const normalized = normalizeHexColor(hex, prev.colors[key]);
      return {
        ...prev,
        paletteId: 'custom',
        colors: {
          ...prev.colors,
          [key]: normalized,
        },
      };
    });
  }, []);

  const setSidebarStyle = useCallback((sidebarStyle: SidebarSurfaceStyle) => {
    setThemePrefs((prev) => ({ ...prev, sidebarStyle }));
  }, []);

  const setButtonRadius = useCallback((buttonRadius: ButtonRadiusStyle) => {
    setThemePrefs((prev) => ({ ...prev, buttonRadius }));
  }, []);

  const setButtonStyle = useCallback((buttonStyle: ButtonFinishStyle) => {
    setThemePrefs((prev) => ({ ...prev, buttonStyle }));
  }, []);

  const resetThemePreferences = useCallback(() => {
    setThemePrefs({
      ...DEFAULT_THEME_PREFERENCES,
      colors: { ...DEFAULT_THEME_PREFERENCES.colors },
    });
  }, []);

  const onPrimaryColor = useMemo(
    () => getReadableForeground(themePrefs.colors.primary),
    [themePrefs.colors.primary]
  );

  const onSecondaryColor = useMemo(
    () => getReadableForeground(themePrefs.colors.secondary),
    [themePrefs.colors.secondary]
  );

  const isDefaultPalette = useMemo(
    () =>
      themePrefs.paletteId === DEFAULT_PALETTE_ID &&
      themePrefs.sidebarStyle === DEFAULT_THEME_PREFERENCES.sidebarStyle &&
      themePrefs.buttonRadius === DEFAULT_THEME_PREFERENCES.buttonRadius &&
      themePrefs.buttonStyle === DEFAULT_THEME_PREFERENCES.buttonStyle,
    [themePrefs]
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      isDark: theme === 'dark',
      setTheme,
      toggleTheme,
      themePrefs,
      presets: THEME_PALETTE_PRESETS,
      onPrimaryColor,
      onSecondaryColor,
      isDefaultPalette,
      selectPalette,
      updateCustomColor,
      setSidebarStyle,
      setButtonRadius,
      setButtonStyle,
      resetThemePreferences,
    }),
    [
      theme,
      setTheme,
      toggleTheme,
      themePrefs,
      onPrimaryColor,
      onSecondaryColor,
      isDefaultPalette,
      selectPalette,
      updateCustomColor,
      setSidebarStyle,
      setButtonRadius,
      setButtonStyle,
      resetThemePreferences,
    ]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export const useTheme = (): ThemeContextValue => {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme doit être utilisé à l’intérieur de ThemeProvider');
  }
  return ctx;
};
