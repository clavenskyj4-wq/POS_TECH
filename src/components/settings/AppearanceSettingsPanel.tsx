import React from 'react';
import {
  Check,
  Moon,
  Palette,
  RotateCcw,
  Sun,
  Sliders,
  PanelLeft,
  Square,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { useTheme } from '../../contexts/ThemeContext';
import { useToast } from '../../contexts/ToastContext';
import {
  getContrastRatio,
  getReadableForeground,
  isValidHexColor,
  type ButtonFinishStyle,
  type ButtonRadiusStyle,
  type CustomThemeColors,
  type SidebarSurfaceStyle,
} from '../../utils/colorTheme';

interface ColorFieldConfig {
  key: keyof CustomThemeColors;
  label: string;
  hint: string;
}

const COLOR_FIELDS: ColorFieldConfig[] = [
  {
    key: 'primary',
    label: 'Couleur principale',
    hint: 'Boutons principaux, onglets actifs, icônes actives et focus.',
  },
  {
    key: 'secondary',
    label: 'Couleur secondaire (profonde)',
    hint: 'Titres, boutons secondaires, barre latérale sombre et panneaux.',
  },
  {
    key: 'accent',
    label: "Couleur d'accentuation",
    hint: 'Dégradés de boutons, barres de progression et reflets.',
  },
  {
    key: 'canvasLight',
    label: 'Fond de page (mode clair)',
    hint: 'Arrière-plan général de l’interface en mode clair.',
  },
  {
    key: 'canvasDark',
    label: 'Fond de page (mode sombre)',
    hint: 'Arrière-plan général de l’interface en mode sombre.',
  },
];

const SIDEBAR_OPTIONS: Array<{ id: SidebarSurfaceStyle; label: string; desc: string }> = [
  { id: 'transparent', label: 'Transparente', desc: 'Fond uni avec le canevas' },
  { id: 'surface', label: 'Surface', desc: 'Carte blanche / sombre distincte' },
  { id: 'tinted', label: 'Teintée', desc: 'Légère teinte de la couleur principale' },
  { id: 'dark', label: 'Profonde', desc: 'Barre latérale couleur secondaire' },
];

const RADIUS_OPTIONS: Array<{ id: ButtonRadiusStyle; label: string; previewClass: string }> = [
  { id: 'sharp', label: 'Structuré (6 px)', previewClass: 'rounded-[6px]' },
  { id: 'rounded', label: 'Arrondi (12 px)', previewClass: 'rounded-xl' },
  { id: 'pill', label: 'Pilule', previewClass: 'rounded-full' },
];

const FINISH_OPTIONS: Array<{ id: ButtonFinishStyle; label: string; desc: string }> = [
  { id: 'solid', label: 'Solide', desc: 'Couleur franche unie' },
  { id: 'gradient', label: 'Dégradé', desc: 'Transition principale vers accent' },
  { id: 'soft', label: 'Doux', desc: 'Fond teinté et bordure fine' },
];

export const AppearanceSettingsPanel: React.FC = () => {
  const {
    theme,
    isDark,
    setTheme,
    themePrefs,
    presets,
    onPrimaryColor,
    isDefaultPalette,
    selectPalette,
    updateCustomColor,
    setSidebarStyle,
    setButtonRadius,
    setButtonStyle,
    resetThemePreferences,
  } = useTheme();
  const { showToast } = useToast();

  const primaryContrast = getContrastRatio(themePrefs.colors.primary, onPrimaryColor);
  const contrastOk = primaryContrast >= 4.5;
  const secondaryContrast = getContrastRatio(
    themePrefs.colors.secondary,
    getReadableForeground(themePrefs.colors.secondary)
  );

  const handleHexInput = (key: keyof CustomThemeColors, raw: string) => {
    const cleaned = raw.startsWith('#') ? raw : `#${raw}`;
    if (isValidHexColor(cleaned)) {
      updateCustomColor(key, cleaned);
    }
  };

  const previewRadiusClass =
    themePrefs.buttonRadius === 'sharp'
      ? 'rounded-[6px]'
      : themePrefs.buttonRadius === 'pill'
        ? 'rounded-full'
        : 'rounded-xl';

  const previewPrimaryStyle: React.CSSProperties =
    themePrefs.buttonStyle === 'gradient'
      ? {
          backgroundImage: `linear-gradient(135deg, ${themePrefs.colors.primary} 0%, ${themePrefs.colors.accent} 160%)`,
          color: onPrimaryColor,
        }
      : themePrefs.buttonStyle === 'soft'
        ? {
            backgroundColor: `${themePrefs.colors.primary}1F`,
            color: themePrefs.colors.primary,
            border: `1px solid ${themePrefs.colors.primary}55`,
          }
        : {
            backgroundColor: themePrefs.colors.primary,
            color: onPrimaryColor,
          };

  return (
    <div className="space-y-5">
      {/* Header bar */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Palette className="w-5 h-5 text-[#0875F9]" />
            <h2 className="text-lg font-extrabold text-[#071F49]">
              Apparence, Palettes &amp; Boutons
            </h2>
          </div>
          <p className="text-xs text-slate-500 max-w-2xl">
            Personnalisez les couleurs globales, la barre latérale et le style des boutons pour tout le système. Les modifications s’appliquent instantanément et sont enregistrées sur cet appareil. Les tickets thermiques imprimés restent toujours en noir sur blanc.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {/* Light / Dark segmented switch */}
          <div className="inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200">
            <button
              type="button"
              onClick={() => setTheme('light')}
              className={`no-theme-override inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                theme === 'light'
                  ? 'bg-white text-[#071F49] shadow-xs'
                  : 'text-slate-600 hover:text-[#071F49]'
              }`}
            >
              <Sun className="w-3.5 h-3.5 text-amber-500" />
              Clair
            </button>
            <button
              type="button"
              onClick={() => setTheme('dark')}
              className={`no-theme-override inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                theme === 'dark'
                  ? 'bg-[#071F49] text-white shadow-xs'
                  : 'text-slate-600 hover:text-[#071F49]'
              }`}
            >
              <Moon className="w-3.5 h-3.5 text-[#38BDF8]" />
              Sombre
            </button>
          </div>

          <button
            type="button"
            disabled={isDefaultPalette}
            onClick={() => {
              resetThemePreferences();
              showToast(
                'Thème réinitialisé',
                'La palette par défaut Bleu POS_TECH a été restaurée.',
                'info'
              );
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Réinitialiser
          </button>
        </div>
      </div>

      {/* Curated color palettes */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold text-[#071F49]">
              Palettes de couleurs prêtes à l&apos;emploi
            </h3>
            <p className="text-xs text-slate-500">
              Choisissez une harmonie en un clic, puis ajustez librement les couleurs ci-dessous si vous le souhaitez.
            </p>
          </div>
          <span className="text-xs font-semibold text-slate-500 tabular-nums">
            {themePrefs.paletteId === 'custom'
              ? 'Palette personnalisée active'
              : `${presets.find((p) => p.id === themePrefs.paletteId)?.name || 'Bleu POS_TECH'} active`}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {presets.map((preset) => {
            const selected = themePrefs.paletteId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  selectPalette(preset.id, true);
                  showToast(
                    `Palette « ${preset.name} » appliquée`,
                    'Toutes les pages et boutons ont été mis à jour.',
                    'success'
                  );
                }}
                className={`no-theme-override group text-left rounded-xl border p-3.5 transition-all bg-white hover:bg-slate-50 ${
                  selected
                    ? 'border-[#0875F9] ring-2 ring-[#0875F9]/20'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                {/* Swatch strip */}
                <div className="flex items-center gap-1.5 mb-3">
                  <span
                    className="h-7 flex-[2] rounded-md border border-black/5"
                    style={{ backgroundColor: preset.colors.primary }}
                    title={`Principale : ${preset.colors.primary}`}
                  />
                  <span
                    className="h-7 flex-1 rounded-md border border-black/5"
                    style={{ backgroundColor: preset.colors.secondary }}
                    title={`Secondaire : ${preset.colors.secondary}`}
                  />
                  <span
                    className="h-7 flex-1 rounded-md border border-black/5"
                    style={{ backgroundColor: preset.colors.accent }}
                    title={`Accent : ${preset.colors.accent}`}
                  />
                  <span
                    className="h-7 w-7 rounded-md border border-slate-200"
                    style={{ backgroundColor: isDark ? preset.colors.canvasDark : preset.colors.canvasLight }}
                    title="Fond"
                  />
                </div>

                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-extrabold text-[#071F49] truncate">
                      {preset.name}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-1">
                      {preset.description}
                    </div>
                  </div>
                  {selected && (
                    <span
                      className="w-5 h-5 rounded-full flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: preset.colors.primary,
                        color: getReadableForeground(preset.colors.primary),
                      }}
                    >
                      <Check className="w-3 h-3" />
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom Color Pickers + Live Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-7 bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-[#0875F9]" />
              <h3 className="text-sm font-extrabold text-[#071F49]">
                Couleurs personnalisées
              </h3>
            </div>
            <div className="flex items-center gap-1.5 text-[11px] font-semibold">
              {contrastOk ? (
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Contraste boutons {primaryContrast.toFixed(1)}:1 (AA)
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-amber-700">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Contraste faible ({primaryContrast.toFixed(1)}:1)
                </span>
              )}
              <span className="text-slate-400">·</span>
              <span className="text-slate-500 tabular-nums">
                Secondaire {secondaryContrast.toFixed(1)}:1
              </span>
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            {COLOR_FIELDS.map((field) => {
              const currentHex = themePrefs.colors[field.key];
              return (
                <div
                  key={field.key}
                  className="py-3.5 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[#071F49]">{field.label}</div>
                    <div className="text-[11px] text-slate-500">{field.hint}</div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <label
                      className="relative w-10 h-10 rounded-lg border border-slate-300 overflow-hidden cursor-pointer shrink-0 shadow-xs"
                      style={{ backgroundColor: currentHex }}
                      title={`Choisir ${field.label.toLowerCase()}`}
                    >
                      <input
                        type="color"
                        value={currentHex}
                        onChange={(e) => updateCustomColor(field.key, e.target.value)}
                        className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
                        aria-label={field.label}
                      />
                    </label>
                    <input
                      type="text"
                      key={`${field.key}-${currentHex}`}
                      defaultValue={currentHex}
                      maxLength={7}
                      onBlur={(e) => handleHexInput(field.key, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleHexInput(field.key, (e.target as HTMLInputElement).value);
                        }
                      }}
                      className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-mono font-bold uppercase text-[#071F49] focus:outline-none focus:border-[#0875F9]"
                      aria-label={`Code hexadécimal ${field.label}`}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Live Preview */}
        <div className="xl:col-span-5 bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-4">
          <div>
            <h3 className="text-sm font-extrabold text-[#071F49]">Aperçu en direct</h3>
            <p className="text-xs text-slate-500">
              Visualisez immédiatement vos boutons, menus et barres de progression.
            </p>
          </div>

          <div
            className="rounded-xl border border-slate-200 p-4 space-y-4 transition-colors"
            style={{
              backgroundColor: isDark ? themePrefs.colors.canvasDark : themePrefs.colors.canvasLight,
            }}
          >
            {/* Mini header strip */}
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200/60">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-[11px] font-extrabold shrink-0"
                  style={{
                    backgroundColor: themePrefs.colors.primary,
                    color: onPrimaryColor,
                  }}
                >
                  PT
                </span>
                <span
                  className="text-xs font-extrabold truncate"
                  style={{ color: isDark ? '#F1F5F9' : themePrefs.colors.secondary }}
                >
                  POS_TECH Interface
                </span>
              </div>
              <span
                className="text-[11px] font-semibold"
                style={{ color: themePrefs.colors.accent }}
              >
                Aperçu actif
              </span>
            </div>

            {/* Button styles showcase */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-slate-500">Boutons d&apos;action</div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    showToast('Bouton principal', 'Aperçu du rendu actif dans tout le système.', 'info')
                  }
                  className={`no-theme-override px-4 py-2 text-xs font-bold transition-transform active:scale-[0.98] ${previewRadiusClass}`}
                  style={previewPrimaryStyle}
                >
                  Enregistrer
                </button>
                <button
                  type="button"
                  onClick={() =>
                    showToast('Bouton secondaire', 'Couleur secondaire appliquée aux actions neutres.', 'info')
                  }
                  className={`no-theme-override px-4 py-2 text-xs font-bold transition-transform active:scale-[0.98] ${previewRadiusClass}`}
                  style={{
                    backgroundColor: themePrefs.colors.secondary,
                    color: getReadableForeground(themePrefs.colors.secondary),
                  }}
                >
                  Actions
                </button>
                <button
                  type="button"
                  onClick={() =>
                    showToast('Bouton contour', 'Bordure fine assortie à la couleur principale.', 'info')
                  }
                  className={`no-theme-override px-4 py-2 text-xs font-bold border ${previewRadiusClass}`}
                  style={{
                    borderColor: themePrefs.colors.primary,
                    color: isDark ? '#F1F5F9' : themePrefs.colors.secondary,
                    backgroundColor: isDark ? 'rgba(255,255,255,0.04)' : '#FFFFFF',
                  }}
                >
                  Aperçu
                </button>
              </div>
            </div>

            {/* Progress bar + KPI band */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                <span>Barre d&apos;accentuation</span>
                <span className="tabular-nums">72%</span>
              </div>
              <div className="h-2 rounded-full bg-slate-200/70 overflow-hidden">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: '72%',
                    backgroundImage: `linear-gradient(90deg, ${themePrefs.colors.primary} 0%, ${themePrefs.colors.accent} 100%)`,
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Button & Sidebar customization */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Button shape & finish */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-5">
          <div className="flex items-center gap-2">
            <Square className="w-4 h-4 text-[#0875F9]" />
            <div>
              <h3 className="text-sm font-extrabold text-[#071F49]">
                Style des boutons
              </h3>
              <p className="text-xs text-slate-500">
                Ajustez l’arrondi et la finition de tous les boutons principaux.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-bold text-[#071F49]">Forme des coins</div>
            <div className="grid grid-cols-3 gap-2">
              {RADIUS_OPTIONS.map((opt) => {
                const active = themePrefs.buttonRadius === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setButtonRadius(opt.id)}
                    className={`no-theme-override py-2.5 px-2 text-xs font-bold border transition-colors ${opt.previewClass} ${
                      active
                        ? 'bg-[#0875F9] text-white border-[#0875F9]'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-bold text-[#071F49]">Finition des boutons principaux</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {FINISH_OPTIONS.map((opt) => {
                const active = themePrefs.buttonStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setButtonStyle(opt.id)}
                    className={`no-theme-override text-left rounded-xl border p-3 transition-colors ${
                      active
                        ? 'border-[#0875F9] bg-blue-50/70'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-extrabold text-[#071F49]">{opt.label}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Sidebar surface style */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <PanelLeft className="w-4 h-4 text-[#0875F9]" />
            <div>
              <h3 className="text-sm font-extrabold text-[#071F49]">
                Style de la barre latérale
              </h3>
              <p className="text-xs text-slate-500">
                Changez l’apparence du menu de navigation principal sur ordinateur.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {SIDEBAR_OPTIONS.map((opt) => {
              const active = themePrefs.sidebarStyle === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSidebarStyle(opt.id)}
                  className={`no-theme-override flex items-center justify-between gap-2 text-left rounded-xl border p-3.5 transition-colors ${
                    active
                      ? 'border-[#0875F9] bg-blue-50/70'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-7 h-7 rounded-md border border-slate-300/70 shrink-0"
                      style={{
                        backgroundColor:
                          opt.id === 'dark'
                            ? themePrefs.colors.secondary
                            : opt.id === 'tinted'
                              ? `${themePrefs.colors.primary}26`
                              : opt.id === 'surface'
                                ? isDark
                                  ? '#111B2E'
                                  : '#FFFFFF'
                                : isDark
                                  ? themePrefs.colors.canvasDark
                                  : themePrefs.colors.canvasLight,
                      }}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold text-[#071F49] truncate">
                        {opt.label}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">{opt.desc}</div>
                    </div>
                  </div>
                  {active && <Check className="w-4 h-4 text-[#0875F9] shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
