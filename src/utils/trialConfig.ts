import { getSupabaseClient } from '../database/supabaseClient';

export interface IndependentTrialConfig {
  id: string;
  enabled: boolean;
  trial_days: number;
  max_users: number | null;
  max_products: number | null;
  max_stores: number | null;
  title: string;
  description: string;
  updated_at: string;
}

const TRIAL_CONFIG_STORAGE_KEY = 'pos_tech_independent_trial_config_v1';

export function buildDefaultTrialConfig(now = new Date().toISOString()): IndependentTrialConfig {
  return {
    id: 'default',
    enabled: true,
    trial_days: 7,
    max_users: 5,
    max_products: 2000,
    max_stores: 1,
    title: 'Essai gratuit indépendant',
    description:
      'Testez POS_TECH gratuitement dans un espace complet et isolé, indépendamment des formules tarifaires.',
    updated_at: now,
  };
}

export function normalizeTrialConfig(raw?: Partial<IndependentTrialConfig> | null): IndependentTrialConfig {
  const base = buildDefaultTrialConfig();
  if (!raw) return base;
  const daysNum = Number(raw.trial_days);
  return {
    id: 'default',
    enabled: raw.enabled !== false,
    trial_days: Number.isFinite(daysNum) && daysNum > 0 ? Math.max(1, Math.min(90, Math.round(daysNum))) : 7,
    max_users:
      raw.max_users === null ? null : raw.max_users === undefined ? base.max_users : Math.max(1, Math.round(Number(raw.max_users) || 1)),
    max_products:
      raw.max_products === null ? null : raw.max_products === undefined ? base.max_products : Math.max(1, Math.round(Number(raw.max_products) || 1)),
    max_stores:
      raw.max_stores === null ? null : raw.max_stores === undefined ? base.max_stores : Math.max(1, Math.round(Number(raw.max_stores) || 1)),
    title: String(raw.title || base.title),
    description: String(raw.description || base.description),
    updated_at: String(raw.updated_at || base.updated_at),
  };
}

export function getSavedIndependentTrialConfig(): IndependentTrialConfig {
  if (typeof window === 'undefined') return buildDefaultTrialConfig();
  try {
    const raw = localStorage.getItem(TRIAL_CONFIG_STORAGE_KEY);
    if (!raw) return buildDefaultTrialConfig();
    return normalizeTrialConfig(JSON.parse(raw));
  } catch {
    return buildDefaultTrialConfig();
  }
}

function saveLocalTrialConfig(cfg: IndependentTrialConfig): void {
  if (typeof window !== 'undefined') {
    localStorage.setItem(TRIAL_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
    window.dispatchEvent(new CustomEvent('pos-tech-trial-config-changed', { detail: cfg }));
  }
}

export async function syncIndependentTrialConfigFromSupabase(): Promise<IndependentTrialConfig> {
  const local = getSavedIndependentTrialConfig();
  const supabase = getSupabaseClient();
  if (!supabase) return local;
  try {
    const { data, error } = await supabase
      .from('saas_trial_config')
      .select('*')
      .eq('id', 'default')
      .maybeSingle();
    if (error || !data) return local;
    const normalized = normalizeTrialConfig(data as Partial<IndependentTrialConfig>);
    saveLocalTrialConfig(normalized);
    return normalized;
  } catch {
    return local;
  }
}

export async function upsertIndependentTrialConfig(
  cfg: Partial<IndependentTrialConfig>
): Promise<{ config: IndependentTrialConfig; remoteError?: string }> {
  const normalized = normalizeTrialConfig({
    ...getSavedIndependentTrialConfig(),
    ...cfg,
    updated_at: new Date().toISOString(),
  });
  saveLocalTrialConfig(normalized);

  const supabase = getSupabaseClient();
  if (!supabase) return { config: normalized };
  try {
    const { data: sess } = await supabase.auth.getSession();
    if (!sess.session?.user) return { config: normalized };
    const { error } = await supabase.from('saas_trial_config').upsert(normalized, { onConflict: 'id' });
    if (error) {
      if (error.message.includes('saas_trial_config')) {
        return {
          config: normalized,
          remoteError:
            "Enregistré en local. Exécutez la migration 028 dans Supabase SQL Editor pour activer la table saas_trial_config.",
        };
      }
      return { config: normalized, remoteError: error.message };
    }
  } catch (err) {
    return {
      config: normalized,
      remoteError: err instanceof Error ? err.message : 'Erreur Supabase',
    };
  }
  return { config: normalized };
}
