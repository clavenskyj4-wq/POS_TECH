import React, { useMemo, useState } from 'react';
import {
  ShieldAlert,
  Search,
  Download,
  FileDown,
  Eye,
  RotateCcw,
  Lock,
  AlertTriangle,
  Info,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Modal } from '../components/common/Modal';
import { AUDIT_ENTITY_LABELS, AUDIT_OPERATION_LABELS } from '../services/auditService';
import { formatDateTime } from '../utils/formatters';
import { loadImageForPdf } from '../utils/imageHelper';
import {
  buildReceiptSecurityBundle,
  generateReceiptQrDataUrl,
  generateSecureReceiptNumber,
} from '../utils/receiptSecurity';
import type { AuditLog, AuditOperationType } from '../types/database';

const PAGE_SIZE = 40;

const SEVERITY_META: Record<
  AuditLog['severity'],
  { label: string; textClass: string; bgClass: string }
> = {
  info: {
    label: 'Info',
    textClass: 'text-slate-700',
    bgClass: 'bg-slate-100 border-slate-200',
  },
  warning: {
    label: 'Attention',
    textClass: 'text-amber-800',
    bgClass: 'bg-amber-50 border-amber-200',
  },
  critical: {
    label: 'Critique',
    textClass: 'text-red-800',
    bgClass: 'bg-red-50 border-red-200',
  },
};

function getOperationLabel(op?: string): string {
  if (!op) return 'Événement';
  return AUDIT_OPERATION_LABELS[op as AuditOperationType] || op;
}

function getEntityLabel(entityType?: string): string {
  if (!entityType) return 'Système';
  return AUDIT_ENTITY_LABELS[entityType] || entityType;
}

function escapeCsvCell(val: string | undefined): string {
  const clean = (val ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""');
  return `"${clean}"`;
}

export const AuditLogPage: React.FC = () => {
  const { activeTenant, activeTenantId, settings } = useTenant();
  const { hasPermission } = useAuth();
  const { showToast } = useToast();

  const canViewAudit =
    hasPermission('audit.view') ||
    hasPermission('users.manage') ||
    hasPermission('settings.manage');

  const [search, setSearch] = useState('');
  const [operationFilter, setOperationFilter] = useState<string>('all');
  const [entityFilter, setEntityFilter] = useState<string>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | 'info' | 'warning' | 'critical'>('all');
  const [userFilter, setUserFilter] = useState<string>('all');
  const [storeFilter, setStoreFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [inspectLog, setInspectLog] = useState<AuditLog | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);

  const logs =
    useLiveQuery(
      async () => {
        const list = await db.auditLogs.where('tenant_id').equals(activeTenantId).toArray();
        return list.sort((a, b) => b.created_at.localeCompare(a.created_at));
      },
      [activeTenantId]
    ) || [];

  const distinctUsers = useMemo(() => {
    const names = new Set<string>();
    logs.forEach((l) => {
      if (l.user_name) names.add(l.user_name);
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [logs]);

  const distinctStores = useMemo(() => {
    const stores = new Set<string>();
    logs.forEach((l) => {
      if (l.store_name) stores.add(l.store_name);
    });
    return Array.from(stores).sort((a, b) => a.localeCompare(b));
  }, [logs]);

  const distinctEntities = useMemo(() => {
    const set = new Set<string>(Object.keys(AUDIT_ENTITY_LABELS));
    logs.forEach((l) => {
      if (l.entity_type) set.add(l.entity_type);
    });
    return Array.from(set).sort((a, b) => getEntityLabel(a).localeCompare(getEntityLabel(b)));
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((log) => {
      if (operationFilter !== 'all') {
        const op = log.operation_type || 'system_event';
        if (op !== operationFilter) return false;
      }
      if (entityFilter !== 'all' && log.entity_type !== entityFilter) return false;
      if (severityFilter !== 'all' && log.severity !== severityFilter) return false;
      if (userFilter !== 'all' && log.user_name !== userFilter) return false;
      if (storeFilter !== 'all' && (log.store_name || 'Magasin principal') !== storeFilter) return false;

      const day = log.created_at.slice(0, 10);
      if (dateFrom && day < dateFrom) return false;
      if (dateTo && day > dateTo) return false;

      if (q) {
        const hay = [
          log.action,
          log.user_name,
          getOperationLabel(log.operation_type),
          getEntityLabel(log.entity_type),
          log.entity_label,
          log.entity_id,
          log.old_value,
          log.new_value,
          log.store_name,
          log.details,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, search, operationFilter, entityFilter, severityFilter, userFilter, storeFilter, dateFrom, dateTo]);

  const kpis = useMemo(() => {
    const total = filteredLogs.length;
    const criticalCount = filteredLogs.filter((l) => l.severity === 'critical').length;
    const priceStockCount = filteredLogs.filter((l) =>
      ['price_change', 'product_create', 'product_update', 'product_delete', 'stock_adjust'].includes(
        l.operation_type || ''
      )
    ).length;
    const cashSecurityCount = filteredLogs.filter((l) =>
      [
        'cash_session_open',
        'cash_session_close',
        'cash_movement',
        'expense_create',
        'user_create',
        'user_update',
        'permission_change',
        'role_change',
        'sale_void',
        'sale_refund',
      ].includes(l.operation_type || '')
    ).length;
    return { total, criticalCount, priceStockCount, cashSecurityCount };
  }, [filteredLogs]);

  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedLogs = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredLogs.slice(start, start + PAGE_SIZE);
  }, [filteredLogs, currentPage]);

  const hasActiveFilters =
    Boolean(search) ||
    operationFilter !== 'all' ||
    entityFilter !== 'all' ||
    severityFilter !== 'all' ||
    userFilter !== 'all' ||
    storeFilter !== 'all' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  const resetFilters = () => {
    setSearch('');
    setOperationFilter('all');
    setEntityFilter('all');
    setSeverityFilter('all');
    setUserFilter('all');
    setStoreFilter('all');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  };

  const handleExportCsv = () => {
    if (filteredLogs.length === 0) {
      showToast('Export impossible', 'Aucun événement à exporter avec les filtres actuels.', 'warning');
      return;
    }
    const headers = [
      'Horodatage',
      'Utilisateur',
      'Opération',
      'Action',
      'Type entité',
      'Cible / Référence',
      'Ancienne valeur',
      'Nouvelle valeur',
      'Point de vente',
      'Sévérité',
      'Détails',
    ];
    const rows = filteredLogs.map((l) => [
      escapeCsvCell(formatDateTime(l.created_at, settings?.date_format)),
      escapeCsvCell(l.user_name),
      escapeCsvCell(getOperationLabel(l.operation_type)),
      escapeCsvCell(l.action),
      escapeCsvCell(getEntityLabel(l.entity_type)),
      escapeCsvCell(l.entity_label || l.entity_id || ''),
      escapeCsvCell(l.old_value || ''),
      escapeCsvCell(l.new_value || ''),
      escapeCsvCell(l.store_name || 'Magasin principal'),
      escapeCsvCell(SEVERITY_META[l.severity]?.label || l.severity),
      escapeCsvCell(l.details || ''),
    ]);

    const csvContent = '\uFEFF' + [headers.map(escapeCsvCell).join(';'), ...rows.map((r) => r.join(';'))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `POS_TECH-Audit-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast('Export CSV généré', `${filteredLogs.length} événement(s) d'audit exporté(s).`, 'success');
  };

  const handleExportPdf = async () => {
    if (!activeTenant || filteredLogs.length === 0) {
      showToast('Export impossible', 'Aucun événement à exporter en PDF.', 'warning');
      return;
    }
    setExportingPdf(true);
    try {
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const logo = await loadImageForPdf(activeTenant.logo_url);
      const reportRef = generateSecureReceiptNumber('GLV');
      const secBundle = buildReceiptSecurityBundle({
        docType: 'LEDGER',
        ref: reportRef,
        tenantId: activeTenant.id,
        tenantName: activeTenant.name,
        total: filteredLogs.length,
        currency: settings?.currency || 'HTG',
        createdAt: new Date().toISOString().slice(0, 16),
        actor: activeTenant.name,
      });
      const qrDataUrl = await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => '');

      const drawHeader = () => {
        doc.setFillColor(7, 31, 73);
        doc.rect(0, 0, 297, 26, 'F');
        let textX = 12;
        if (logo) {
          try {
            doc.setFillColor(255, 255, 255);
            doc.roundedRect(12, 4, 18, 18, 2, 2, 'F');
            const ratio = Math.min(15 / logo.width, 15 / logo.height);
            const w = logo.width * ratio;
            const h = logo.height * ratio;
            doc.addImage(logo.dataUrl, logo.format, 12 + (18 - w) / 2, 4 + (18 - h) / 2, w, h);
            textX = 35;
          } catch {
            textX = 12;
          }
        }
        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(14);
        doc.text(`${activeTenant.name} — Journal d'Audit & Traçabilité`, textX, 12);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.text(
          `Réf. ${reportRef} · ${filteredLogs.length} événement(s) · Généré le ${formatDateTime(
            new Date().toISOString(),
            settings?.date_format
          )}`,
          textX,
          19
        );
      };

      const drawTableHeader = (yPos: number) => {
        doc.setFillColor(241, 245, 249);
        doc.rect(12, yPos, 273, 7, 'F');
        doc.setTextColor(7, 31, 73);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.text('Horodatage', 14, yPos + 4.8);
        doc.text('Utilisateur', 46, yPos + 4.8);
        doc.text('Opération / Action', 80, yPos + 4.8);
        doc.text('Entité / Cible', 135, yPos + 4.8);
        doc.text('Avant -> Après', 185, yPos + 4.8);
        doc.text('Site', 252, yPos + 4.8);
        doc.text('Niveau', 274, yPos + 4.8);
        return yPos + 8;
      };

      drawHeader();
      let y = 32;
      y = drawTableHeader(y);

      const rowsToPrint = filteredLogs.slice(0, 250);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);

      for (let i = 0; i < rowsToPrint.length; i++) {
        const log = rowsToPrint[i];
        if (y > 186) {
          doc.addPage();
          drawHeader();
          y = drawTableHeader(32);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7.2);
        }
        if (i % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(12, y - 3.5, 273, 6.5, 'F');
        }
        doc.setTextColor(15, 23, 42);
        doc.text(formatDateTime(log.created_at, settings?.date_format).slice(0, 19), 14, y + 0.8);
        doc.text((log.user_name || 'Système').slice(0, 18), 46, y + 0.8);
        doc.text(`${getOperationLabel(log.operation_type)} · ${log.action}`.slice(0, 32), 80, y + 0.8);
        doc.text(
          `${getEntityLabel(log.entity_type)}${log.entity_label ? ` : ${log.entity_label}` : ''}`.slice(0, 28),
          135,
          y + 0.8
        );
        const diffStr =
          log.old_value || log.new_value
            ? `${log.old_value || '—'} -> ${log.new_value || '—'}`
            : log.details || '—';
        doc.text(diffStr.slice(0, 38), 185, y + 0.8);
        doc.text((log.store_name || 'Principal').slice(0, 12), 252, y + 0.8);
        doc.text(SEVERITY_META[log.severity]?.label || log.severity, 274, y + 0.8);
        y += 6.5;
      }

      if (qrDataUrl) {
        try {
          const qrY = y > 168 ? 168 : y + 4;
          if (y > 168) {
            doc.addPage();
            drawHeader();
          }
          doc.addImage(qrDataUrl, 'PNG', 263, Math.min(qrY, 174), 22, 22);
          doc.setFontSize(7);
          doc.setTextColor(100, 116, 139);
          doc.text(
            `Journal certifié immuable POS_TECH · Signature ${secBundle.signatureCode}${
              filteredLogs.length > 250 ? ' (extrait des 250 entrées les plus récentes)' : ''
            }`,
            12,
            Math.min(qrY, 174) + 12
          );
        } catch {
          // ignore QR placement issues
        }
      }

      doc.save(`POS_TECH-Journal-Audit-${new Date().toISOString().slice(0, 10)}.pdf`);
      showToast('PDF généré', 'Le rapport d’audit certifié a été téléchargé.', 'success');
    } finally {
      setExportingPdf(false);
    }
  };

  if (!canViewAudit) {
    return (
      <div className="max-w-xl mx-auto my-12 bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3">
        <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
          <Lock className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-extrabold text-[#071F49]">Accès réservé à la direction</h2>
        <p className="text-sm text-slate-500">
          Le journal d’audit complet nécessite la permission « Consulter le journal d’audit ». Contactez votre administrateur.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Journal d&apos;Audit &amp; Traçabilité</h1>
          <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-2">
            <span>Journal immuable en ajout seul</span>
            <span aria-hidden="true">·</span>
            <span>Aucune modification ni suppression autorisée</span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-[#071F49]">{activeTenant?.name || 'Entreprise'}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            title="Télécharger les événements filtrés au format CSV (Excel)"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#071F49] transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4 text-[#0875F9]" />
            <span>Exporter CSV</span>
          </button>
          <button
            type="button"
            disabled={exportingPdf}
            onClick={handleExportPdf}
            title="Télécharger le rapport d'audit officiel au format PDF avec QR de vérification"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B285C] disabled:opacity-60 text-white text-xs font-bold transition-colors whitespace-nowrap"
          >
            <FileDown className="w-4 h-4" />
            <span>{exportingPdf ? 'Génération...' : 'Exporter PDF'}</span>
          </button>
        </div>
      </div>

      {/* Immutability Notice */}
      <div className="bg-white rounded-2xl border border-slate-200/80 px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 text-xs text-slate-600">
          <ShieldCheck className="w-4 h-4 text-[#16A34A] shrink-0" />
          <span>
            Chaque création de produit, modification de prix, mouvement de stock, vente, ouverture/clôture de caisse,
            dépense et changement de permission est horodaté automatiquement et verrouillé contre toute altération.
          </span>
        </div>
        <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0">
          <Lock className="w-3.5 h-3.5 text-slate-400" />
          Lecture seule
        </span>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="text-xs font-semibold text-slate-500">Événements affichés</div>
          <div className="text-2xl font-extrabold text-[#071F49] mt-1 tabular-nums">{kpis.total}</div>
          <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">Sur {logs.length} au total</div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="text-xs font-semibold text-slate-500">Alertes critiques</div>
          <div
            className={`text-2xl font-extrabold mt-1 tabular-nums ${
              kpis.criticalCount > 0 ? 'text-[#DC2626]' : 'text-[#071F49]'
            }`}
          >
            {kpis.criticalCount}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Suppressions, écarts, annulations</div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="text-xs font-semibold text-slate-500">Catalogue, Prix &amp; Stock</div>
          <div className="text-2xl font-extrabold text-[#071F49] mt-1 tabular-nums">{kpis.priceStockCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Tarifs et mouvements inventaire</div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="text-xs font-semibold text-slate-500">Caisse, Ventes &amp; Accès</div>
          <div className="text-2xl font-extrabold text-[#071F49] mt-1 tabular-nums">{kpis.cashSecurityCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Sessions, retraits et permissions</div>
        </div>
      </div>

      {/* Multi-Criteria Filter Bar */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Rechercher une action, un produit, un utilisateur, une valeur avant/après..."
              className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-xs focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
            />
          </div>

          <select
            value={operationFilter}
            onChange={(e) => {
              setOperationFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filtrer par type d'opération"
            className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-[#071F49] bg-white focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
          >
            <option value="all">Toutes les opérations</option>
            {(Object.keys(AUDIT_OPERATION_LABELS) as AuditOperationType[]).map((opKey) => (
              <option key={opKey} value={opKey}>
                {AUDIT_OPERATION_LABELS[opKey]}
              </option>
            ))}
          </select>

          <select
            value={severityFilter}
            onChange={(e) => {
              setSeverityFilter(e.target.value as 'all' | 'info' | 'warning' | 'critical');
              setPage(1);
            }}
            aria-label="Filtrer par niveau de criticité"
            className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-[#071F49] bg-white focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
          >
            <option value="all">Tous les niveaux</option>
            <option value="critical">Critique uniquement</option>
            <option value="warning">Attention uniquement</option>
            <option value="info">Information</option>
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-center">
          <select
            value={entityFilter}
            onChange={(e) => {
              setEntityFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filtrer par module ou entité"
            className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-[#071F49] bg-white focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
          >
            <option value="all">Toutes les entités</option>
            {distinctEntities.map((ent) => (
              <option key={ent} value={ent}>
                {getEntityLabel(ent)}
              </option>
            ))}
          </select>

          <select
            value={userFilter}
            onChange={(e) => {
              setUserFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filtrer par utilisateur"
            className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-[#071F49] bg-white focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
          >
            <option value="all">Tous les utilisateurs</option>
            {distinctUsers.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>

          <select
            value={storeFilter}
            onChange={(e) => {
              setStoreFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filtrer par point de vente"
            className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-[#071F49] bg-white focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
          >
            <option value="all">Tous les sites</option>
            {distinctStores.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              title="Date de début"
              className="w-full rounded-xl border border-slate-200 px-2.5 py-2 text-xs text-[#071F49] focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
            />
            <span className="text-xs text-slate-400">à</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              title="Date de fin"
              className="w-full rounded-xl border border-slate-200 px-2.5 py-2 text-xs text-[#071F49] focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={resetFilters}
              disabled={!hasActiveFilters}
              title="Réinitialiser tous les filtres de recherche"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Réinitialiser</span>
            </button>
          </div>
        </div>
      </div>

      {/* Audit Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        {pagedLogs.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <div className="w-12 h-12 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-bold text-[#071F49]">Aucun événement d&apos;audit trouvé</h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {hasActiveFilters
                ? 'Aucun enregistrement ne correspond aux critères sélectionnés. Modifiez ou réinitialisez vos filtres.'
                : 'Les actions sensibles réalisées sur la caisse, les stocks, les prix et les utilisateurs apparaîtront ici.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
              >
                Effacer les filtres
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto max-h-[560px]">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600">
                  <tr>
                    <th className="py-3 px-4 whitespace-nowrap">Horodatage</th>
                    <th className="py-3 px-4 whitespace-nowrap">Utilisateur</th>
                    <th className="py-3 px-4 whitespace-nowrap">Opération</th>
                    <th className="py-3 px-4 whitespace-nowrap">Entité &amp; Cible</th>
                    <th className="py-3 px-4 whitespace-nowrap">Avant → Après</th>
                    <th className="py-3 px-4 whitespace-nowrap">Site</th>
                    <th className="py-3 px-4 whitespace-nowrap">Niveau</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Inspecter</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {pagedLogs.map((log) => {
                    const sev = SEVERITY_META[log.severity] || SEVERITY_META.info;
                    return (
                      <tr key={log.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px] text-slate-600 tabular-nums">
                          {formatDateTime(log.created_at, settings?.date_format)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap font-semibold text-[#071F49]">
                          {log.user_name || 'Système'}
                        </td>
                        <td className="py-3 px-4 min-w-[200px]">
                          <div className="font-semibold text-[#071F49]">{log.action}</div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {getOperationLabel(log.operation_type)}
                          </div>
                        </td>
                        <td className="py-3 px-4 min-w-[160px]">
                          <div className="font-medium text-slate-700">{getEntityLabel(log.entity_type)}</div>
                          {log.entity_label && (
                            <div className="text-[11px] text-slate-500 truncate max-w-[210px]">{log.entity_label}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 min-w-[210px] max-w-[280px]">
                          {log.old_value || log.new_value ? (
                            <div className="space-y-0.5 text-[11px]">
                              {log.old_value && (
                                <div className="text-slate-500 truncate" title={log.old_value}>
                                  Avant : {log.old_value}
                                </div>
                              )}
                              {log.new_value && (
                                <div className="font-semibold text-[#071F49] truncate" title={log.new_value}>
                                  Après : {log.new_value}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-500 line-clamp-2">{log.details || '—'}</span>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-slate-600">
                          {log.store_name || 'Magasin principal'}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${sev.bgClass} ${sev.textClass}`}
                          >
                            {log.severity === 'critical' ? (
                              <ShieldAlert className="w-3 h-3" />
                            ) : log.severity === 'warning' ? (
                              <AlertTriangle className="w-3 h-3" />
                            ) : (
                              <Info className="w-3 h-3" />
                            )}
                            <span>{sev.label}</span>
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setInspectLog(log)}
                            title="Inspecter cet événement d'audit en détail"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-[11px] font-semibold text-[#071F49]"
                          >
                            <Eye className="w-3.5 h-3.5 text-[#0875F9]" />
                            <span>Détail</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="px-4 py-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
              <span className="tabular-nums">
                Affichage {(currentPage - 1) * PAGE_SIZE + 1}–
                {Math.min(currentPage * PAGE_SIZE, filteredLogs.length)} sur {filteredLogs.length} événement(s)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  title="Page précédente"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 font-semibold text-[#071F49] hover:bg-slate-50 disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Précédent</span>
                </button>
                <span className="font-semibold text-[#071F49] tabular-nums">
                  Page {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  title="Page suivante"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 font-semibold text-[#071F49] hover:bg-slate-50 disabled:opacity-40"
                >
                  <span>Suivant</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Read-Only Detail Inspection Modal */}
      <Modal
        isOpen={Boolean(inspectLog)}
        onClose={() => setInspectLog(null)}
        title="Détail de l'événement d'audit"
        subtitle="Enregistrement horodaté en lecture seule (immuable)."
        size="md"
      >
        {inspectLog && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
              <div>
                <div className="text-[11px] text-slate-500">Horodatage exact</div>
                <div className="font-mono font-semibold text-[#071F49] mt-0.5 tabular-nums">
                  {formatDateTime(inspectLog.created_at, settings?.date_format)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Utilisateur</div>
                <div className="font-bold text-[#071F49] mt-0.5">{inspectLog.user_name || 'Système'}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Type d&apos;opération</div>
                <div className="font-semibold text-[#071F49] mt-0.5">
                  {getOperationLabel(inspectLog.operation_type)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Point de vente</div>
                <div className="font-semibold text-[#071F49] mt-0.5">
                  {inspectLog.store_name || 'Magasin principal'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Entité concernée</div>
                <div className="font-semibold text-[#071F49] mt-0.5">
                  {getEntityLabel(inspectLog.entity_type)}
                  {inspectLog.entity_label ? ` · ${inspectLog.entity_label}` : ''}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Niveau</div>
                <div className="mt-0.5">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                      (SEVERITY_META[inspectLog.severity] || SEVERITY_META.info).bgClass
                    } ${(SEVERITY_META[inspectLog.severity] || SEVERITY_META.info).textClass}`}
                  >
                    {(SEVERITY_META[inspectLog.severity] || SEVERITY_META.info).label}
                  </span>
                </div>
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold text-slate-500 mb-1">Action enregistrée</div>
              <div className="p-3 rounded-xl border border-slate-200 font-bold text-[#071F49]">
                {inspectLog.action}
              </div>
            </div>

            {(inspectLog.old_value || inspectLog.new_value) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="text-[11px] font-semibold text-slate-500 mb-1">Ancienne valeur</div>
                  <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 min-h-[56px] break-words">
                    {inspectLog.old_value || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-slate-500 mb-1">Nouvelle valeur</div>
                  <div className="p-3 rounded-xl border border-blue-200 bg-blue-50/40 font-semibold text-[#071F49] min-h-[56px] break-words">
                    {inspectLog.new_value || '—'}
                  </div>
                </div>
              </div>
            )}

            {inspectLog.details && (
              <div>
                <div className="text-[11px] font-semibold text-slate-500 mb-1">Détails complémentaires</div>
                <div className="p-3 rounded-xl border border-slate-200 text-slate-700 break-words">
                  {inspectLog.details}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] text-slate-400">
              <span className="font-mono truncate">ID : {inspectLog.id}</span>
              <button
                type="button"
                onClick={() => setInspectLog(null)}
                className="px-4 py-2 rounded-xl bg-[#071F49] text-white text-xs font-bold hover:bg-[#0B285C]"
              >
                Fermer
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
