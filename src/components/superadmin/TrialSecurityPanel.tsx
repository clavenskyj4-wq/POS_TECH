import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../offline/dexieDb';
import { useToast } from '../../contexts/ToastContext';
import {
  executeAdminTrialDecision,
  fetchSuperAdminTrialOverview,
  TRIAL_REASON_LABELS,
  type SuperAdminTrialOverview,
  type SuperAdminTrialRow,
} from '../../services/trialSecurityService';
import { computeTrialConsumedPercent, decomposeSeconds, padTwo } from '../../utils/trialSecurity';
import { formatDateTime } from '../../utils/formatters';

type PanelSubTab = 'trials' | 'disputes' | 'events';
type AdminActionType =
  | 'approve_trial'
  | 'reject'
  | 'suspend'
  | 'extend_trial'
  | 'grant_exception_trial'
  | 'convert_to_paid';

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
  eligible: { label: 'Éligible', color: 'text-slate-600' },
  pending_verification: { label: 'Vérification requise', color: 'text-amber-700' },
  under_review: { label: 'En examen', color: 'text-amber-700' },
  approved: { label: 'Approuvé', color: 'text-emerald-700' },
  rejected: { label: 'Refusé', color: 'text-red-700' },
  trial_active: { label: 'Essai actif', color: 'text-emerald-700' },
  trial_expired: { label: 'Essai expiré', color: 'text-red-700' },
  converted_to_paid: { label: 'Converti payant', color: 'text-[#0866E9]' },
  suspended: { label: 'Suspendu', color: 'text-red-700' },
};

const RISK_LABELS: Record<string, { label: string; color: string }> = {
  low: { label: 'Faible', color: 'text-emerald-700' },
  medium: { label: 'Moyen', color: 'text-amber-700' },
  high: { label: 'Élevé', color: 'text-red-700' },
};

const ACTION_META: Record<AdminActionType, { label: string; btnClass: string; desc: string }> = {
  approve_trial: {
    label: 'Approuver l’essai',
    btnClass: 'bg-emerald-600 hover:bg-emerald-700 text-white',
    desc: 'Active l’essai gratuit pour la durée sélectionnée.',
  },
  extend_trial: {
    label: 'Prolonger l’essai',
    btnClass: 'bg-[#0866E9] hover:bg-[#0652BC] text-white',
    desc: 'Ajoute des jours supplémentaires à l’échéance actuelle (audit obligatoire).',
  },
  grant_exception_trial: {
    label: 'Accorder un essai exceptionnel',
    btnClass: 'bg-[#071B3B] hover:bg-[#0B2A63] text-white',
    desc: 'Permission trial.override requise. Réinitialise un nouvel essai exceptionnel.',
  },
  convert_to_paid: {
    label: 'Convertir en payant',
    btnClass: 'bg-emerald-700 hover:bg-emerald-800 text-white',
    desc: 'Arrête définitivement le compte à rebours et active le forfait payant.',
  },
  suspend: {
    label: 'Suspendre',
    btnClass: 'bg-amber-600 hover:bg-amber-700 text-white',
    desc: 'Suspend immédiatement l’activation de l’essai.',
  },
  reject: {
    label: 'Refuser',
    btnClass: 'bg-red-600 hover:bg-red-700 text-white',
    desc: 'Refuse définitivement cette demande d’essai gratuit.',
  },
};

export const TrialSecurityPanel: React.FC = () => {
  const { showToast } = useToast();
  const [subTab, setSubTab] = useState<PanelSubTab>('trials');
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<SuperAdminTrialOverview | null>(null);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const [selectedRow, setSelectedRow] = useState<SuperAdminTrialRow | null>(null);
  const [actionType, setActionType] = useState<AdminActionType>('approve_trial');
  const [actionReason, setActionReason] = useState('');
  const [extendDays, setExtendDays] = useState(7);
  const [paidPlan, setPaidPlan] = useState('starter');
  const [actionBusy, setActionBusy] = useState(false);

  // Local fallback snapshot if migrations 029/030 are not yet applied in Supabase
  const localTenants = useLiveQuery(() => db.tenants.toArray(), []) || [];
  const localSubs = useLiveQuery(() => db.subscriptions.toArray(), []) || [];

  const loadData = useCallback(async () => {
    setLoading(true);
    setRemoteError(null);
    const res = await fetchSuperAdminTrialOverview();
    if (res.data) {
      setOverview(res.data);
    } else {
      setOverview(null);
      setRemoteError(res.error || null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const fallbackRows = useMemo<SuperAdminTrialRow[]>(() => {
    const nowMs = Date.now();
    return localTenants
      .filter((t) => {
        const sub = localSubs.find((s) => s.tenant_id === t.id);
        return (
          t.requested_plan === 'trial' ||
          t.status === 'trial' ||
          t.status === 'trial_expired' ||
          t.status === 'under_review' ||
          t.status === 'pending_verification' ||
          sub?.status === 'trialing' ||
          sub?.status === 'trial_expired'
        );
      })
      .map((t) => {
        const sub = localSubs.find((s) => s.tenant_id === t.id);
        const startIso = sub?.starts_at || t.created_at;
        const endIso = sub?.trial_ends_at || sub?.expires_at || null;
        const endMs = endIso ? Date.parse(endIso) : nowMs;
        const remSecs = Math.max(0, Math.floor((endMs - nowMs) / 1000));
        const initSecs =
          sub?.initial_trial_seconds && sub.initial_trial_seconds > 0
            ? sub.initial_trial_seconds
            : 7 * 86_400;
        const isExp = remSecs <= 0 || sub?.status === 'trial_expired' || t.status === 'trial_expired';
        return {
          tenant_id: t.id,
          name: t.name,
          owner_name: t.owner_name || '',
          email: t.email || '',
          phone: t.phone || '',
          city: t.city || '',
          tax_id: t.tax_id || '',
          plan: sub?.plan || 'trial',
          tenant_status: t.status,
          subscription_status: sub?.status || 'trialing',
          eligibility_status:
            t.status === 'under_review'
              ? 'under_review'
              : t.status === 'pending_verification'
                ? 'pending_verification'
                : t.status === 'rejected'
                  ? 'rejected'
                  : t.status === 'suspended'
                    ? 'suspended'
                    : isExp
                      ? 'trial_expired'
                      : 'trial_active',
          risk_level: t.status === 'under_review' ? 'high' : 'low',
          risk_score: t.status === 'under_review' ? 70 : 0,
          reason_codes: [],
          phone_verified: Boolean(t.phone_verified_at),
          email_verified: Boolean(t.email_verified_at),
          review_note: t.approval_note,
          starts_at: startIso,
          trial_ends_at: endIso,
          initial_duration_seconds: initSecs,
          seconds_remaining: remSecs,
        };
      });
  }, [localTenants, localSubs]);

  const effectiveRows = overview ? overview.rows : fallbackRows;

  const kpis = useMemo(() => {
    if (overview) return overview.kpis;
    return {
      total_trials: fallbackRows.length,
      active_trials: fallbackRows.filter((r) => r.eligibility_status === 'trial_active').length,
      expired_trials: fallbackRows.filter((r) => r.eligibility_status === 'trial_expired').length,
      converted_paid: localSubs.filter((s) => s.status === 'converted_to_paid' || (s.status === 'active' && !s.trial_ends_at)).length,
      rejected_count: fallbackRows.filter((r) => r.eligibility_status === 'rejected').length,
      pending_count: fallbackRows.filter((r) => r.eligibility_status === 'under_review' || r.eligibility_status === 'pending_verification').length,
      abuse_attempts: fallbackRows.filter((r) => r.risk_level === 'high').length,
      expiring_soon: fallbackRows.filter((r) => r.eligibility_status === 'trial_active' && r.seconds_remaining <= 72 * 3600).length,
    };
  }, [overview, fallbackRows, localSubs]);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return effectiveRows.filter((r) => {
      if (statusFilter !== 'all' && r.eligibility_status !== statusFilter) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        r.owner_name.toLowerCase().includes(q) ||
        r.phone.toLowerCase().includes(q) ||
        r.tax_id.toLowerCase().includes(q)
      );
    });
  }, [effectiveRows, query, statusFilter]);

  const handleSubmitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRow) return;
    if (actionReason.trim().length < 5) {
      showToast(
        'Justification requise',
        'Saisissez au moins 5 caractères pour documenter cette décision dans le journal d’audit.',
        'warning'
      );
      return;
    }
    setActionBusy(true);
    try {
      const res = await executeAdminTrialDecision({
        tenantId: selectedRow.tenant_id,
        action: actionType,
        reason: actionReason.trim(),
        extendDays,
        plan: paidPlan,
      });
      if (!res.ok) {
        showToast('Action refusée', res.error || 'Vérifiez que les migrations 029/030 sont exécutées.', 'error');
        return;
      }
      showToast('Décision enregistrée', 'Mise à jour effectuée et tracée dans le journal d’audit.', 'success');
      setSelectedRow(null);
      setActionReason('');
      await loadData();
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="text-xs font-semibold text-[#0866E9]">Sécurité SaaS</div>
          <h2 className="text-xl font-bold text-[#071B3B] dark:text-white">
            Protection des essais gratuits
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Surveillance anti-abus, scores de risque, décisions auditées et suivi des expirations serveur.
          </p>
        </div>
        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-[#071B3B] dark:text-slate-100 hover:bg-slate-50 whitespace-nowrap self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Actualiser</span>
        </button>
      </div>

      {remoteError && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <strong>Mode aperçu local :</strong> {remoteError}. Exécutez les migrations SQL{' '}
            <code className="font-mono">029_trial_security_core.sql</code> et{' '}
            <code className="font-mono">030_trial_security_functions_rls.sql</code> dans Supabase pour activer le registre central persistant et l’audit serveur.
          </div>
        </div>
      )}

      {/* 8 KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: 'Total essais', value: kpis.total_trials, accent: 'text-[#071B3B] dark:text-white' },
          { label: 'Essais actifs', value: kpis.active_trials, accent: 'text-emerald-700 dark:text-emerald-400' },
          { label: 'Essais expirés', value: kpis.expired_trials, accent: 'text-red-600 dark:text-red-400' },
          { label: 'Convertis en payants', value: kpis.converted_paid, accent: 'text-[#0866E9]' },
          { label: 'Inscriptions refusées', value: kpis.rejected_count, accent: 'text-red-700 dark:text-red-400' },
          { label: 'Demandes en attente', value: kpis.pending_count, accent: 'text-amber-700 dark:text-amber-400' },
          { label: 'Tentatives d’abus', value: kpis.abuse_attempts, accent: 'text-red-600 dark:text-red-400' },
          { label: 'Expiration ≤ 72 h', value: kpis.expiring_soon, accent: 'text-amber-600 dark:text-amber-400' },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4"
          >
            <div className="text-xs text-slate-500 dark:text-slate-400">{kpi.label}</div>
            <div className={`text-2xl font-bold font-mono tabular-nums mt-1 ${kpi.accent}`}>
              {kpi.value}
            </div>
          </div>
        ))}
      </div>

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
          {[
            { id: 'trials', label: `Essais (${effectiveRows.length})` },
            { id: 'disputes', label: `Contestations (${overview?.disputes.length ?? 0})` },
            { id: 'events', label: `Journal d’audit (${overview?.events.length ?? 0})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as PanelSubTab)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                subTab === t.id
                  ? 'bg-white dark:bg-slate-900 text-[#071B3B] dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-[#071B3B]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {subTab === 'trials' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Entreprise, e-mail, téléphone, NIF..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium"
            >
              <option value="all">Tous les statuts</option>
              <option value="trial_active">Essai actif</option>
              <option value="pending_verification">Vérification requise</option>
              <option value="under_review">En examen</option>
              <option value="trial_expired">Essai expiré</option>
              <option value="converted_to_paid">Converti payant</option>
              <option value="rejected">Refusé</option>
              <option value="suspended">Suspendu</option>
            </select>
          </div>
        )}
      </div>

      {/* Trials Table */}
      {subTab === 'trials' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-3 px-4 font-semibold">Entreprise</th>
                  <th className="py-3 px-4 font-semibold">Responsable & contact</th>
                  <th className="py-3 px-4 font-semibold">Dates</th>
                  <th className="py-3 px-4 font-semibold">Restant & progression</th>
                  <th className="py-3 px-4 font-semibold">Statut</th>
                  <th className="py-3 px-4 font-semibold">Risque</th>
                  <th className="py-3 px-4 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-500">
                      Aucun essai gratuit ne correspond à vos filtres.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => {
                    const st = STATUS_LABELS[row.eligibility_status] || STATUS_LABELS.eligible;
                    const rk = RISK_LABELS[row.risk_level] || RISK_LABELS.low;
                    const pct = computeTrialConsumedPercent(
                      row.initial_duration_seconds,
                      row.seconds_remaining
                    );
                    const t = decomposeSeconds(row.seconds_remaining);
                    return (
                      <tr
                        key={row.tenant_id}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#071B3B] dark:text-white">{row.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {row.city || '—'}
                            {row.tax_id ? ` · NIF ${row.tax_id}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-slate-700 dark:text-slate-200">{row.owner_name || '—'}</div>
                          <div className="text-[11px] text-slate-500">
                            {row.email}
                            {row.phone ? ` · ${row.phone}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-4 tabular-nums text-slate-600 dark:text-slate-300">
                          <div>Début : {formatDateTime(row.starts_at)}</div>
                          <div>Fin : {row.trial_ends_at ? formatDateTime(row.trial_ends_at) : '—'}</div>
                        </td>
                        <td className="py-3 px-4 min-w-[155px]">
                          <div className="font-mono font-semibold tabular-nums text-[#071B3B] dark:text-white">
                            {row.seconds_remaining > 0
                              ? `${padTwo(t.days)}j ${padTwo(t.hours)}h ${padTwo(t.minutes)}m`
                              : '00j 00h 00m'}
                          </div>
                          <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                pct >= 100
                                  ? 'bg-red-500'
                                  : pct >= 75
                                    ? 'bg-amber-500'
                                    : 'bg-emerald-500'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <span className={`font-semibold whitespace-nowrap ${st.color}`}>
                            {st.label}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <span className={`font-semibold tabular-nums whitespace-nowrap ${rk.color}`}>
                            {rk.label} · {row.risk_score}/100
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedRow(row);
                              setActionType(
                                row.eligibility_status === 'under_review' ||
                                  row.eligibility_status === 'pending_verification'
                                  ? 'approve_trial'
                                  : 'extend_trial'
                              );
                              setActionReason('');
                            }}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-[#071B3B] dark:text-white whitespace-nowrap"
                          >
                            Examiner
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Disputes Tab */}
      {subTab === 'disputes' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {!overview || overview.disputes.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Aucune contestation de faux positif en attente.
            </div>
          ) : (
            overview.disputes.map((d) => (
              <div key={d.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-[#071B3B] dark:text-white">
                    {d.company_name} · <span className="text-slate-500 font-normal">{d.contact_email}</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{d.message}</p>
                  <div className="text-[11px] text-slate-400 tabular-nums">{formatDateTime(d.created_at)}</div>
                </div>
                <span className="text-xs font-semibold text-amber-700 whitespace-nowrap">{d.status}</span>
              </div>
            ))
          )}
        </div>
      )}

      {/* Security Audit Log Tab */}
      {subTab === 'events' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-3 px-4 font-semibold">Date</th>
                  <th className="py-3 px-4 font-semibold">Événement</th>
                  <th className="py-3 px-4 font-semibold">Acteur</th>
                  <th className="py-3 px-4 font-semibold">Gravité</th>
                  <th className="py-3 px-4 font-semibold">Détails</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {!overview || overview.events.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500">
                      Aucun événement enregistré pour le moment.
                    </td>
                  </tr>
                ) : (
                  overview.events.map((ev) => (
                    <tr key={ev.id}>
                      <td className="py-2.5 px-4 tabular-nums text-slate-500 whitespace-nowrap">
                        {formatDateTime(ev.created_at)}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-[#071B3B] dark:text-white">
                        {ev.event_type}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                        {ev.actor_email || 'Système'}
                      </td>
                      <td className="py-2.5 px-4 font-semibold capitalize text-slate-700 dark:text-slate-200">
                        {ev.severity}
                      </td>
                      <td className="py-2.5 px-4 text-[11px] text-slate-500 max-w-xs truncate">
                        {ev.metadata && 'reason' in ev.metadata
                          ? String(ev.metadata.reason)
                          : ev.risk_score !== null && ev.risk_score !== undefined
                            ? `Score : ${ev.risk_score}/100`
                            : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Examination & Justified Decision Modal */}
      {selectedRow && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-[#0866E9]" />
                <h3 className="text-sm font-bold text-[#071B3B] dark:text-white">
                  Examen · {selectedRow.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRow(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitDecision} className="p-5 space-y-4">
              <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
                <div>
                  Responsable : <strong>{selectedRow.owner_name || '—'}</strong> · {selectedRow.email}
                </div>
                <div>
                  Téléphone : {selectedRow.phone || '—'} ({selectedRow.phone_verified ? 'vérifié OTP' : 'non vérifié'})
                </div>
                <div>
                  Score de risque : <strong className="tabular-nums">{selectedRow.risk_score}/100</strong> ({RISK_LABELS[selectedRow.risk_level]?.label || selectedRow.risk_level})
                </div>
              </div>

              {selectedRow.reason_codes.length > 0 ? (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-3 space-y-1.5">
                  <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                    Motifs de détection (usage Super Admin uniquement)
                  </div>
                  <ul className="text-xs text-amber-900 dark:text-amber-200 list-disc pl-4 space-y-1">
                    {selectedRow.reason_codes.map((code) => (
                      <li key={code}>{TRIAL_REASON_LABELS[code] || code}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Aucun signal suspect détecté sur cette inscription.</span>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Action administrative
                </label>
                <select
                  value={actionType}
                  onChange={(e) => setActionType(e.target.value as AdminActionType)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-semibold"
                >
                  {(Object.keys(ACTION_META) as AdminActionType[]).map((k) => (
                    <option key={k} value={k}>
                      {ACTION_META[k].label}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500">{ACTION_META[actionType].desc}</p>
              </div>

              {(actionType === 'approve_trial' ||
                actionType === 'extend_trial' ||
                actionType === 'grant_exception_trial') && (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Durée (jours)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={extendDays}
                    onChange={(e) => setExtendDays(Math.max(1, Math.min(90, Number(e.target.value) || 7)))}
                    className="w-28 rounded-xl border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-mono tabular-nums"
                  />
                </div>
              )}

              {actionType === 'convert_to_paid' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Forfait payant à activer
                  </label>
                  <select
                    value={paidPlan}
                    onChange={(e) => setPaidPlan(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs"
                  >
                    <option value="starter">Starter</option>
                    <option value="business">Business</option>
                    <option value="premium">Premium</option>
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Justification obligatoire (enregistrée dans le journal d’audit)
                </label>
                <textarea
                  required
                  minLength={5}
                  rows={3}
                  value={actionReason}
                  onChange={(e) => setActionReason(e.target.value)}
                  placeholder="Précisez la raison de cette décision administrative..."
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSelectedRow(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={actionBusy}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap disabled:opacity-60 ${ACTION_META[actionType].btnClass}`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{actionBusy ? 'Traitement...' : ACTION_META[actionType].label}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
