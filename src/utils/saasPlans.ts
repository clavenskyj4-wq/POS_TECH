import { db } from '../offline/dexieDb';
import { getSupabaseClient } from '../database/supabaseClient';
import { formatCurrency } from './formatters';
import type { PublicPlanCode, SaasPlanConfig, SaasPlanDurationUnit } from '../types/database';

export function computePlanDurationDays(
  value?: number | null,
  unit: SaasPlanDurationUnit = 'months'
): number {
  const cleanVal = Math.max(1, Math.round(Number(value) || 1));
  if (unit === 'days') return cleanVal;
  if (unit === 'years') return cleanVal * 365;
  return cleanVal * 30;
}

export function formatPlanDurationPeriodLabel(
  value?: number | null,
  unit: SaasPlanDurationUnit = 'months'
): string {
  const cleanVal = Math.max(1, Math.round(Number(value) || 1));
  if (unit === 'days') return cleanVal === 1 ? 'jour' : `${cleanVal} jours`;
  if (unit === 'years') return cleanVal === 1 ? 'an' : `${cleanVal} ans`;
  return cleanVal === 1 ? 'mois' : `${cleanVal} mois`;
}

export function formatPlanDurationSummary(plan: SaasPlanConfig): string {
  const unit: SaasPlanDurationUnit = plan.duration_unit || 'months';
  const val = Math.max(1, Math.round(Number(plan.duration_value) || 1));
  const days = plan.duration_days || computePlanDurationDays(val, unit);
  const label = formatPlanDurationPeriodLabel(val, unit);
  const human = val === 1 ? `1 ${label}` : label;
  return `${human} (${days} j)`;
}

export function buildDefaultSaasPlans(now = new Date().toISOString()): SaasPlanConfig[] {
  return [
    {
      id: 'plan-starter',
      code: 'starter',
      name: 'Starter',
      description: 'Idéal pour les boutiques indépendantes et petits points de vente qui souhaitent structurer leur caisse.',
      monthly_price: null,
      currency: 'HTG',
      billing_period_label: 'mois',
      duration_value: 1,
      duration_unit: 'months',
      duration_days: 30,
      max_users: 3,
      max_products: 1000,
      max_stores: 1,
      features: [
        'Point de vente rapide & impression de tickets',
        'Gestion des produits, codes-barres et catégories',
        'Suivi de stock & alertes de seuil minimal',
        'Mode Offline-First pour les ventes prises en charge',
        'Gestion des clients & historique d’achats',
      ],
      is_popular: false,
      is_active: true,
      sort_order: 1,
      updated_at: now,
    },
    {
      id: 'plan-business',
      code: 'business',
      name: 'Business',
      description: 'Conçu pour les commerces en croissance, supermarchés et pharmacies avec plusieurs collaborateurs.',
      monthly_price: null,
      currency: 'HTG',
      billing_period_label: 'mois',
      duration_value: 1,
      duration_unit: 'months',
      duration_days: 30,
      max_users: 15,
      max_products: 10000,
      max_stores: 3,
      features: [
        'Tout le périmètre Starter inclus',
        'Fournisseurs, achats & réceptions de marchandises',
        'Trésorerie, dépenses & suivi des caisses',
        'Rôles et permissions personnalisés par utilisateur',
        'Rapports financiers et exports PDF / Excel',
        'Module MonCash / NatCash configurable',
      ],
      is_popular: true,
      is_active: true,
      sort_order: 2,
      updated_at: now,
    },
    {
      id: 'plan-premium',
      code: 'premium',
      name: 'Premium',
      description: 'Solution complète pour grossistes, distributeurs et entreprises multi-équipes exigeantes.',
      monthly_price: null,
      currency: 'HTG',
      billing_period_label: 'mois',
      duration_value: 1,
      duration_unit: 'months',
      duration_days: 30,
      max_users: null,
      max_products: null,
      max_stores: null,
      features: [
        'Tout le périmètre Business inclus',
        'Capacités étendues configurables selon votre volume',
        'Traçabilité avancée & journal d’audit complet',
        'Synchronisation cloud multi-postes prioritaire',
        'Accompagnement au déploiement de votre espace',
      ],
      is_popular: false,
      is_active: true,
      sort_order: 3,
      updated_at: now,
    },
  ];
}

export function formatPlanPriceDisplay(plan: SaasPlanConfig): {
  primary: string;
  period: string | null;
  durationSummary: string;
  dailyRateText: string | null;
  isConfigured: boolean;
} {
  const durationSummary = formatPlanDurationSummary(plan);
  const days = plan.duration_days || computePlanDurationDays(plan.duration_value, plan.duration_unit || 'months');

  if (plan.monthly_price === null || plan.monthly_price === undefined || Number.isNaN(plan.monthly_price)) {
    return {
      primary: 'Tarif configurable',
      period: 'Administrable dans le portail SaaS',
      durationSummary,
      dailyRateText: null,
      isConfigured: false,
    };
  }
  if (plan.monthly_price === 0) {
    return {
      primary: 'Gratuit / Essai',
      period: plan.billing_period_label ? `par ${plan.billing_period_label}` : null,
      durationSummary,
      dailyRateText: null,
      isConfigured: true,
    };
  }
  const perDay = days > 0 ? plan.monthly_price / days : plan.monthly_price;
  return {
    primary: formatCurrency(plan.monthly_price, plan.currency || 'HTG'),
    period: plan.billing_period_label ? `/ ${plan.billing_period_label}` : null,
    durationSummary,
    dailyRateText: `soit ~${formatCurrency(perDay, plan.currency || 'HTG')} / jour`,
    isConfigured: true,
  };
}

export function formatPlanLimit(value: number | null | undefined, singular: string, plural: string): string {
  if (value === null || value === undefined) return `${plural} configurables (illimités)`;
  if (value <= 1) return `${value} ${singular}`;
  return `${value.toLocaleString('fr-FR')} ${plural}`;
}

export async function syncPublicSaasPlansFromSupabase(): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;
  try {
    const { data, error } = await supabase
      .from('saas_plans')
      .select('*')
      .order('sort_order', { ascending: true });
    if (error || !data || data.length === 0) return;

    const normalized: SaasPlanConfig[] = data.map((row: Record<string, unknown>) => {
      const unit = (row.duration_unit === 'days' || row.duration_unit === 'years' ? row.duration_unit : 'months') as SaasPlanDurationUnit;
      const val = row.duration_value === null || row.duration_value === undefined ? 1 : Number(row.duration_value);
      const days =
        row.duration_days === null || row.duration_days === undefined
          ? computePlanDurationDays(val, unit)
          : Number(row.duration_days);
      return {
        id: String(row.id || `plan-${row.code}`),
        code: String(row.code) as PublicPlanCode,
        name: String(row.name || ''),
        description: String(row.description || ''),
        monthly_price:
          row.monthly_price === null || row.monthly_price === undefined ? null : Number(row.monthly_price),
        currency: String(row.currency || 'HTG'),
        billing_period_label: String(row.billing_period_label || formatPlanDurationPeriodLabel(val, unit)),
        duration_value: val,
        duration_unit: unit,
        duration_days: days,
        max_users: row.max_users === null || row.max_users === undefined ? null : Number(row.max_users),
        max_products:
          row.max_products === null || row.max_products === undefined ? null : Number(row.max_products),
        max_stores: row.max_stores === null || row.max_stores === undefined ? null : Number(row.max_stores),
        features: Array.isArray(row.features) ? row.features.map(String) : [],
        is_popular: Boolean(row.is_popular),
        is_active: row.is_active !== false,
        sort_order: Number(row.sort_order || 1),
        updated_at: String(row.updated_at || new Date().toISOString()),
      };
    });

    await db.saasPlans.bulkPut(normalized);
  } catch {
    // Offline or table not migrated yet: keep local Dexie catalog intact
  }
}

export async function upsertSaasPlan(plan: SaasPlanConfig): Promise<{ remoteError?: string }> {
  const unit: SaasPlanDurationUnit = plan.duration_unit || 'months';
  const durationVal = Math.max(1, Math.round(Number(plan.duration_value) || 1));
  const durationDays = computePlanDurationDays(durationVal, unit);

  const updated: SaasPlanConfig = {
    ...plan,
    duration_value: durationVal,
    duration_unit: unit,
    duration_days: durationDays,
    updated_at: new Date().toISOString(),
  };
  await db.saasPlans.put(updated);

  const supabase = getSupabaseClient();
  if (!supabase) return {};
  try {
    const { data: sess } = await supabase.auth.getSession();
    if (!sess.session?.user) return {};
    const { error } = await supabase.from('saas_plans').upsert(
      {
        id: updated.id,
        code: updated.code,
        name: updated.name,
        description: updated.description,
        monthly_price: updated.monthly_price,
        currency: updated.currency,
        billing_period_label: updated.billing_period_label,
        duration_value: updated.duration_value,
        duration_unit: updated.duration_unit,
        duration_days: updated.duration_days,
        max_users: updated.max_users,
        max_products: updated.max_products,
        max_stores: updated.max_stores,
        features: updated.features,
        is_popular: updated.is_popular,
        is_active: updated.is_active,
        sort_order: updated.sort_order,
        updated_at: updated.updated_at,
      },
      { onConflict: 'code' }
    );
    if (error) {
      return { remoteError: error.message };
    }
  } catch (err) {
    return { remoteError: err instanceof Error ? err.message : 'Erreur Supabase' };
  }
  return {};
}
