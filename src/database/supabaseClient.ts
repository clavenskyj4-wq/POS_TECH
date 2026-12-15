import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const RUNTIME_CONFIG_KEY = 'pos_tech_supabase_runtime';
const LEGACY_RUNTIME_CONFIG_KEY = 'pos_pro_supabase_runtime';

export interface SupabaseRuntimeConfig {
  url: string;
  anonKey: string;
}

export function getSupabaseConfig(): SupabaseRuntimeConfig | null {
  const envUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const envKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

  if (envUrl && envKey && envUrl.startsWith('http')) {
    return { url: envUrl.trim(), anonKey: envKey.trim() };
  }

  try {
    const raw =
      localStorage.getItem(RUNTIME_CONFIG_KEY) || localStorage.getItem(LEGACY_RUNTIME_CONFIG_KEY);
    if (raw) {
      if (!localStorage.getItem(RUNTIME_CONFIG_KEY)) {
        localStorage.setItem(RUNTIME_CONFIG_KEY, raw);
        localStorage.removeItem(LEGACY_RUNTIME_CONFIG_KEY);
      }
      const parsed = JSON.parse(raw) as SupabaseRuntimeConfig;
      if (parsed.url && parsed.anonKey && parsed.url.startsWith('http')) {
        return parsed;
      }
    }
  } catch {
    // ignore invalid local config
  }

  return null;
}

let cachedClient: SupabaseClient | null = null;
let cachedConfigKey = '';

export function getSupabaseClient(): SupabaseClient | null {
  const cfg = getSupabaseConfig();
  if (!cfg) return null;
  const key = `${cfg.url}|${cfg.anonKey}`;
  if (!cachedClient || cachedConfigKey !== key) {
    cachedClient = createClient(cfg.url, cfg.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
    });
    cachedConfigKey = key;
  }
  return cachedClient;
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig() !== null;
}

export function saveSupabaseRuntimeConfig(url: string, anonKey: string): void {
  localStorage.setItem(RUNTIME_CONFIG_KEY, JSON.stringify({ url: url.trim(), anonKey: anonKey.trim() }));
  cachedClient = null;
  cachedConfigKey = '';
}

export function clearSupabaseRuntimeConfig(): void {
  localStorage.removeItem(RUNTIME_CONFIG_KEY);
  localStorage.removeItem(LEGACY_RUNTIME_CONFIG_KEY);
  cachedClient = null;
  cachedConfigKey = '';
}
