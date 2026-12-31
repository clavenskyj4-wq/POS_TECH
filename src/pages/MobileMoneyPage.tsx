import React, { useEffect, useMemo, useState } from 'react';
import {
  Smartphone,
  Plus,
  Search,
  ArrowDownToLine,
  ArrowUpFromLine,
  ArrowLeftRight,
  Coins,
  Settings,
  Printer,
  FileDown,
  Ban,
  UserCheck,
  Receipt,
  Wallet,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts, type MobileMoneyDraft } from '../contexts/DraftContext';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { buildAuditEntry } from '../services/auditService';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { PhoneInput } from '../components/common/PhoneInput';
import { exportMobileMoneyReceiptPdf } from '../services/receiptService';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { formatCurrency, formatDateTime, generateUuid } from '../utils/formatters';
import {
  buildReceiptSecurityBundle,
  escapeHtmlForPrint,
  generateReceiptQrDataUrl,
  isSafePrintImageSrc,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';
import {
  computeMobileMoneyFee,
  describeMobileMoneyRule,
  mergeMobileMoneyFees,
  MOBILE_MONEY_PROVIDER_LABELS,
  MOBILE_MONEY_TX_LABELS,
} from '../utils/mobileMoney';
import type {
  MobileMoneyProvider,
  MobileMoneyTransaction,
  MobileMoneyTxType,
} from '../types/database';

function currentLocalDateTimeInput(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function createEmptyMobileMoneyDraft(): MobileMoneyDraft {
  return {
    modalOpen: true,
    provider: 'moncash',
    tx_type: 'deposit',
    transfer_direction: 'out',
    phone_number: '+509 ',
    amount: '',
    useCustomFee: false,
    customFee: '0',
    txDateTime: currentLocalDateTimeInput(),
    notes: '',
  };
}

interface MobileMoneyPageProps {
  onOpenFeeSettings: () => void;
}

export const MobileMoneyPage: React.FC<MobileMoneyPageProps> = ({ onOpenFeeSettings }) => {
  const { activeTenant, activeTenantId, settings } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();
  const { drafts, setDraft, clearDraft } = useDrafts();

  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState<'all' | MobileMoneyProvider>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | MobileMoneyTxType>('all');
  const [periodFilter, setPeriodFilter] = useState<'all' | 'today' | '7d' | '30d'>('all');

  const [receiptTx, setReceiptTx] = useState<MobileMoneyTransaction | null>(null);
  const [cancelTarget, setCancelTarget] = useState<MobileMoneyTransaction | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const currencySymbol = settings?.currency_symbol || 'G';
  const feeConfig = useMemo(
    () => mergeMobileMoneyFees(settings?.mobile_money_fees),
    [settings?.mobile_money_fees]
  );

  const transactions =
    useLiveQuery(
      () =>
        db.mobileMoneyTransactions
          .where('tenant_id')
          .equals(activeTenantId)
          .reverse()
          .sortBy('created_at'),
      [activeTenantId]
    ) || [];

  const mmDraft: MobileMoneyDraft = drafts.mobileMoney || {
    ...createEmptyMobileMoneyDraft(),
    modalOpen: false,
  };

  const updateDraft = (patch: Partial<MobileMoneyDraft>) => {
    setDraft('mobileMoney', (prev) => ({
      ...(prev || createEmptyMobileMoneyDraft()),
      modalOpen: true,
      ...patch,
    }));
  };

  const parsedAmount = Math.max(0, parseFloat(mmDraft.amount) || 0);
  const dynamicFee = useMemo(
    () => computeMobileMoneyFee(feeConfig, mmDraft.provider, mmDraft.tx_type, parsedAmount),
    [feeConfig, mmDraft.provider, mmDraft.tx_type, parsedAmount]
  );
  const effectiveFee = mmDraft.useCustomFee
    ? Math.max(0, parseFloat(mmDraft.customFee) || 0)
    : dynamicFee;
  const effectiveTotal = Math.round((parsedAmount + effectiveFee) * 100) / 100;
  const activeRule = feeConfig[mmDraft.provider][mmDraft.tx_type];

  const stats = useMemo(() => {
    const completed = transactions.filter((t) => t.status === 'completed');
    const deposits = completed.filter((t) => t.tx_type === 'deposit');
    const withdrawals = completed.filter((t) => t.tx_type === 'withdrawal');
    const transfers = completed.filter((t) => t.tx_type === 'transfer');
    const openingBalances = settings?.mobile_money_opening_balances || {};
    const getBalance = (provider: MobileMoneyProvider) =>
      (openingBalances[provider] || 0) +
      completed
        .filter((t) => t.provider === provider)
        .reduce((balance, t) => {
          if (t.tx_type === 'deposit') return balance + t.total_amount;
          if (t.tx_type === 'withdrawal') return balance - t.total_amount;
          if (t.balance_direction === 'in') return balance + t.total_amount;
          if (t.balance_direction === 'out') return balance - t.total_amount;
          return balance;
        }, 0);

    return {
      depositSum: deposits.reduce((s, t) => s + t.amount, 0),
      depositCount: deposits.length,
      withdrawalSum: withdrawals.reduce((s, t) => s + t.amount, 0),
      withdrawalCount: withdrawals.length,
      transferSum: transfers.reduce((s, t) => s + t.amount, 0),
      transferCount: transfers.length,
      feeSum: completed.reduce((s, t) => s + t.fee, 0),
      moncashCount: completed.filter((t) => t.provider === 'moncash').length,
      natcashCount: completed.filter((t) => t.provider === 'natcash').length,
      moncashBalance: getBalance('moncash'),
      natcashBalance: getBalance('natcash'),
    };
  }, [transactions, settings?.mobile_money_opening_balances]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    return transactions.filter((t) => {
      if (providerFilter !== 'all' && t.provider !== providerFilter) return false;
      if (typeFilter !== 'all' && t.tx_type !== typeFilter) return false;
      if (periodFilter !== 'all') {
        const ts = new Date(t.created_at).getTime();
        if (periodFilter === 'today' && ts < startOfToday) return false;
        if (periodFilter === '7d' && ts < now.getTime() - 7 * 86400_000) return false;
        if (periodFilter === '30d' && ts < now.getTime() - 30 * 86400_000) return false;
      }
      if (!q) return true;
      return (
        t.reference.toLowerCase().includes(q) ||
        t.phone_number.toLowerCase().includes(q) ||
        t.cashier_name.toLowerCase().includes(q) ||
        (t.notes || '').toLowerCase().includes(q)
      );
    });
  }, [transactions, search, providerFilter, typeFilter, periodFilter]);

  const handleOpenCreateModal = () => {
    setFormError(null);
    if (
      drafts.mobileMoney &&
      (drafts.mobileMoney.amount || drafts.mobileMoney.notes || drafts.mobileMoney.phone_number.trim().length > 5)
    ) {
      setDraft('mobileMoney', (prev) => ({
        ...(prev || createEmptyMobileMoneyDraft()),
        modalOpen: true,
      }));
      return;
    }
    setDraft('mobileMoney', createEmptyMobileMoneyDraft());
  };

  const handleSubmitTransaction = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setFormError(reqErr);
      showToast('Champs obligatoires', reqErr, 'warning');
      return;
    }
    if (!user) return;
    if (parsedAmount <= 0) {
      const msg = 'Veuillez saisir un montant obligatoire (*) strictement positif.';
      setFormError(msg);
      showToast('Montant invalide', msg, 'warning');
      return;
    }
    const cleanPhone = mmDraft.phone_number.trim();
    if (cleanPhone.replace(/\D/g, '').length < 7) {
      const msg = 'Veuillez saisir un numéro MonCash / NatCash obligatoire (*) valide.';
      setFormError(msg);
      showToast('Numéro requis', msg, 'warning');
      return;
    }

    const now = new Date().toISOString();
    const createdIso = mmDraft.txDateTime ? new Date(mmDraft.txDateTime).toISOString() : now;
    const prefix = mmDraft.provider === 'moncash' ? 'MC' : 'NC';
    const refNumber = `${prefix}-${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}-${Math.floor(1000 + Math.random() * 9000)}`;

    const txRecord: MobileMoneyTransaction = {
      id: generateUuid(),
      tenant_id: activeTenantId,
      reference: refNumber,
      provider: mmDraft.provider,
      tx_type: mmDraft.tx_type,
      balance_direction:
        mmDraft.tx_type === 'deposit'
          ? 'in'
          : mmDraft.tx_type === 'withdrawal'
            ? 'out'
            : mmDraft.transfer_direction,
      phone_number: cleanPhone,
      amount: Math.round(parsedAmount * 100) / 100,
      fee: Math.round(effectiveFee * 100) / 100,
      total_amount: effectiveTotal,
      cashier_id: user.id,
      cashier_name: user.full_name,
      notes: mmDraft.notes.trim() || undefined,
      status: 'completed',
      created_at: createdIso,
      updated_at: now,
    };

    const mmAudit = buildAuditEntry({
      tenantId: activeTenantId,
      userId: user.id,
      userName: user.full_name,
      operationType: 'transaction_update',
      action: `${MOBILE_MONEY_PROVIDER_LABELS[txRecord.provider]} ${MOBILE_MONEY_TX_LABELS[txRecord.tx_type]} (${txRecord.reference})`,
      entityType: 'mobile_money',
      entityId: txRecord.id,
      entityLabel: `${txRecord.reference} · ${txRecord.phone_number}`,
      newValue: `${formatCurrency(txRecord.amount, currency)} (Frais ${formatCurrency(txRecord.fee, currency)})`,
      details: txRecord.notes || 'Opération validée',
      severity: 'info',
      createdAt: now,
    });

    await db.transaction('rw', [db.mobileMoneyTransactions, db.auditLogs], async () => {
      await db.mobileMoneyTransactions.add(txRecord);
      await db.auditLogs.add(mmAudit);
    });

    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'mobile_money_transactions',
      operation: 'upsert',
      recordId: txRecord.id,
      payload: txRecord,
    });
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'audit_logs',
      operation: 'upsert',
      recordId: mmAudit.id,
      payload: mmAudit,
    });

    clearDraft('mobileMoney');
    setReceiptTx(txRecord);
    showToast(
      'Opération enregistrée',
      `${MOBILE_MONEY_PROVIDER_LABELS[txRecord.provider]} · ${MOBILE_MONEY_TX_LABELS[txRecord.tx_type]} (${txRecord.reference})`,
      'success'
    );
  };

  const handleCancelTx = async (tx: MobileMoneyTransaction) => {
    const now = new Date().toISOString();
    const updated: MobileMoneyTransaction = {
      ...tx,
      status: 'cancelled',
      updated_at: now,
    };
    const cancelAudit = buildAuditEntry({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Système',
      operationType: 'transaction_update',
      action: `Opération Mobile Money annulée : ${tx.reference}`,
      entityType: 'mobile_money',
      entityId: tx.id,
      entityLabel: `${tx.reference} · ${tx.phone_number}`,
      oldValue: `completed (${formatCurrency(tx.amount, currency)})`,
      newValue: 'cancelled',
      details: `${MOBILE_MONEY_PROVIDER_LABELS[tx.provider]} · ${tx.phone_number}`,
      severity: 'warning',
      createdAt: now,
    });
    await db.transaction('rw', [db.mobileMoneyTransactions, db.auditLogs], async () => {
      await db.mobileMoneyTransactions.put(updated);
      await db.auditLogs.add(cancelAudit);
    });
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'mobile_money_transactions',
      operation: 'upsert',
      recordId: tx.id,
      payload: updated,
    });
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'audit_logs',
      operation: 'upsert',
      recordId: cancelAudit.id,
      payload: cancelAudit,
    });
    showToast('Transaction annulée', `La référence ${tx.reference} a été marquée comme annulée.`, 'info');
  };

  const [mmQrDataUrl, setMmQrDataUrl] = useState<string>('');
  const mmSecurityBundle = useMemo(() => {
    if (!receiptTx || !activeTenant) return null;
    return buildReceiptSecurityBundle({
      docType: 'MOBILE_MONEY',
      ref: receiptTx.reference,
      tenantId: activeTenant.id,
      tenantName: activeTenant.name,
      total: receiptTx.total_amount,
      currency,
      createdAt: receiptTx.created_at,
      actor: receiptTx.cashier_name,
    });
  }, [receiptTx, activeTenant, currency]);

  useEffect(() => {
    let active = true;
    if (!mmSecurityBundle) {
      setMmQrDataUrl('');
      return;
    }
    generateReceiptQrDataUrl(mmSecurityBundle.verifyUrl)
      .then((u) => {
        if (active) setMmQrDataUrl(u);
      })
      .catch(() => {
        if (active) setMmQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [mmSecurityBundle]);

  const handlePrintMmReceipt = async () => {
    if (!receiptTx || !activeTenant || !settings || !mmSecurityBundle) return;
    const e = escapeHtmlForPrint;
    const logoHtml = isSafePrintImageSrc(activeTenant.logo_url)
      ? `<img src="${e(activeTenant.logo_url!.trim())}" alt="${e(activeTenant.name)}" style="max-height:50px;max-width:130px;object-fit:contain;margin:0 auto 6px;display:block;" />`
      : '';
    const qrHtml = isSafePrintImageSrc(mmQrDataUrl)
      ? `<img src="${e(mmQrDataUrl)}" alt="QR Sécurité" style="width:90px;height:90px;margin:4px auto;display:block;" />`
      : '';

    const html = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Reçu ${e(receiptTx.reference)}</title>
<style>
  @page { size: 80mm auto; margin: 2mm; }
  body { font-family: 'Courier New', Courier, monospace; color: #000; width: 80mm; margin: 0 auto; padding: 6px; font-size: 11px; }
  .sep { border-top: 1px dashed #444; margin: 7px 0; }
  .row { display:flex; justify-content:space-between; gap:6px; margin-bottom:2px; }
</style>
</head>
<body>
  <div style="text-align:center;">
    ${logoHtml}
    <div style="font-weight:800;font-size:13px;">${e(activeTenant.name.toUpperCase())}</div>
    ${activeTenant.phone ? `<div style="font-size:9.5px;">Tél : ${e(activeTenant.phone)}</div>` : ''}
    <div style="font-weight:800;font-size:11px;margin-top:3px;">REÇU ${e(
      MOBILE_MONEY_PROVIDER_LABELS[receiptTx.provider].toUpperCase()
    )} · ${e(MOBILE_MONEY_TX_LABELS[receiptTx.tx_type].toUpperCase())}</div>
  </div>
  <div class="sep"></div>
  <div class="row"><span>Référence :</span><strong>${e(receiptTx.reference)}</strong></div>
  <div class="row"><span>Date :</span><span>${e(formatDateTime(receiptTx.created_at, settings.date_format))}</span></div>
  <div class="row"><span>Service :</span><strong>${e(MOBILE_MONEY_PROVIDER_LABELS[receiptTx.provider])}</strong></div>
  <div class="row"><span>Type :</span><strong>${e(MOBILE_MONEY_TX_LABELS[receiptTx.tx_type])}</strong></div>
  <div class="row"><span>Numéro :</span><strong>${e(receiptTx.phone_number)}</strong></div>
  <div class="row"><span>Caissier :</span><span>${e(receiptTx.cashier_name)}</span></div>
  <div class="sep"></div>
  <div class="row"><span>Montant :</span><strong>${e(formatCurrency(receiptTx.amount, currency))}</strong></div>
  <div class="row"><span>Frais :</span><strong>${e(formatCurrency(receiptTx.fee, currency))}</strong></div>
  <div class="row" style="font-size:13px;font-weight:800;border-top:1px solid #000;padding-top:3px;"><span>TOTAL :</span><span>${e(
    formatCurrency(receiptTx.total_amount, currency)
  )}</span></div>
  <div class="sep"></div>
  <div style="text-align:center;">
    ${qrHtml}
    <div style="font-size:9px;font-weight:700;">Sceau : ${e(mmSecurityBundle.signatureCode)}</div>
    <div style="font-size:8.5px;color:#333;">Scannez le QR pour vérifier l'authenticité</div>
    <div style="font-size:9.5px;font-weight:700;margin-top:4px;">${e(
      settings.receipt_footer || 'Merci de votre confiance !'
    )}</div>
  </div>
</body>
</html>`;
    await printHtmlViaHiddenFrame(html);
  };

  const handleDownloadReceipt = async (format: '58mm' | '80mm' | 'a4') => {
    if (!receiptTx || !activeTenant || !settings) return;
    setPdfBusy(true);
    try {
      await exportMobileMoneyReceiptPdf({
        tenant: activeTenant,
        settings,
        transaction: receiptTx,
        format,
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49] flex items-center gap-2.5">
            <Smartphone className="w-6 h-6 text-[#0875F9]" />
            MonCash / NatCash
          </h1>
          <p className="text-sm text-slate-500">
            Enregistrez vos Dépôts, Retraits et Transferts avec calcul dynamique des frais et caissier automatique.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenFeeSettings}
            title="Paramétrer les frais dynamiques MonCash et NatCash"
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-xs font-bold text-[#071F49]"
          >
            <Settings className="w-4 h-4 text-[#0875F9]" />
            Configurer les frais
          </button>
          <button
            type="button"
            onClick={handleOpenCreateModal}
            title="Enregistrer un nouveau dépôt, retrait ou transfert MonCash / NatCash"
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold shadow-xs"
          >
            <Plus className="w-4 h-4" />
            Nouvelle opération
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Volume Dépôts</span>
            <span className="w-8 h-8 rounded-xl bg-emerald-50 text-[#10B981] flex items-center justify-center">
              <ArrowDownToLine className="w-4 h-4" />
            </span>
          </div>
          <p className="text-2xl font-extrabold text-[#071F49] tabular-nums mt-2">
            {formatCurrency(stats.depositSum, currency)}
          </p>
          <p className="text-xs text-slate-400 mt-1">{stats.depositCount} dépôt(s)</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Volume Retraits</span>
            <span className="w-8 h-8 rounded-xl bg-amber-50 text-[#F59E0B] flex items-center justify-center">
              <ArrowUpFromLine className="w-4 h-4" />
            </span>
          </div>
          <p className="text-2xl font-extrabold text-[#071F49] tabular-nums mt-2">
            {formatCurrency(stats.withdrawalSum, currency)}
          </p>
          <p className="text-xs text-slate-400 mt-1">{stats.withdrawalCount} retrait(s)</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Volume Transferts</span>
            <span className="w-8 h-8 rounded-xl bg-purple-50 text-[#7042DB] flex items-center justify-center">
              <ArrowLeftRight className="w-4 h-4" />
            </span>
          </div>
          <p className="text-2xl font-extrabold text-[#071F49] tabular-nums mt-2">
            {formatCurrency(stats.transferSum, currency)}
          </p>
          <p className="text-xs text-slate-400 mt-1">{stats.transferCount} transfert(s)</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Frais encaissés</span>
            <span className="w-8 h-8 rounded-xl bg-blue-50 text-[#0875F9] flex items-center justify-center">
              <Coins className="w-4 h-4" />
            </span>
          </div>
          <p className="text-2xl font-extrabold text-[#0875F9] tabular-nums mt-2">
            {formatCurrency(stats.feeSum, currency)}
          </p>
          <p className="text-xs text-slate-400 mt-1">
            {stats.moncashCount} MonCash · {stats.natcashCount} NatCash
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {([
          ['moncash', 'MonCash', stats.moncashBalance],
          ['natcash', 'NatCash', stats.natcashBalance],
        ] as const).map(([provider, label, balance]) => (
          <div
            key={provider}
            className="rounded-2xl border border-slate-200/80 bg-gradient-to-r from-[#071F49] to-[#0B2A63] p-5 text-white"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-blue-100">Solde comptable {label}</span>
              <Wallet className="h-4 w-4 text-blue-200" />
            </div>
            <p className="mt-2 text-2xl font-extrabold tabular-nums">{formatCurrency(balance, currency)}</p>
            <p className="mt-1 text-[11px] text-blue-100">
              Solde initial + dépôts/entrées − retraits/sorties
            </p>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Rechercher par numéro, référence, caissier ou note..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value as typeof providerFilter)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-[#071F49]"
          >
            <option value="all">Tous services</option>
            <option value="moncash">MonCash</option>
            <option value="natcash">NatCash</option>
          </select>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-[#071F49]"
          >
            <option value="all">Tous types</option>
            <option value="deposit">Dépôt</option>
            <option value="withdrawal">Retrait</option>
            <option value="transfer">Transfert</option>
          </select>

          <select
            value={periodFilter}
            onChange={(e) => setPeriodFilter(e.target.value as typeof periodFilter)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-[#071F49]"
          >
            <option value="all">Toutes périodes</option>
            <option value="today">Aujourd&apos;hui</option>
            <option value="7d">7 derniers jours</option>
            <option value="30d">30 derniers jours</option>
          </select>
        </div>
      </div>

      {/* Transactions Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
              <tr>
                <th className="py-3.5 px-4">Date</th>
                <th className="py-3.5 px-4">Service</th>
                <th className="py-3.5 px-4">Type</th>
                <th className="py-3.5 px-4">Numéro</th>
                <th className="py-3.5 px-4 text-right">Montant</th>
                <th className="py-3.5 px-4 text-right">Frais</th>
                <th className="py-3.5 px-4 text-right">Total</th>
                <th className="py-3.5 px-4">Caissier</th>
                <th className="py-3.5 px-4">Statut</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-400">
                    Aucune transaction MonCash / NatCash enregistrée pour ces critères.
                  </td>
                </tr>
              ) : (
                filtered.map((tx) => (
                  <tr
                    key={tx.id}
                    className={`hover:bg-slate-50/70 ${tx.status === 'cancelled' ? 'opacity-60' : ''}`}
                  >
                    <td className="py-3 px-4 whitespace-nowrap">
                      <p className="font-semibold text-[#071F49] tabular-nums">
                        {formatDateTime(tx.created_at, settings?.date_format)}
                      </p>
                      <p className="text-[10px] font-mono text-slate-400">{tx.reference}</p>
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-md font-bold ${
                          tx.provider === 'moncash'
                            ? 'bg-red-50 text-[#EF4444]'
                            : 'bg-blue-50 text-[#0875F9]'
                        }`}
                      >
                        {MOBILE_MONEY_PROVIDER_LABELS[tx.provider]}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md font-bold ${
                          tx.tx_type === 'deposit'
                            ? 'bg-emerald-50 text-[#10B981]'
                            : tx.tx_type === 'withdrawal'
                              ? 'bg-amber-50 text-[#D97706]'
                              : 'bg-purple-50 text-[#7042DB]'
                        }`}
                      >
                        {MOBILE_MONEY_TX_LABELS[tx.tx_type]}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold text-[#071F49] whitespace-nowrap">
                      {tx.phone_number}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums font-bold text-[#071F49]">
                      {formatCurrency(tx.amount, currency)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums font-semibold text-[#0875F9]">
                      {formatCurrency(tx.fee, currency)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums font-extrabold text-[#071F49]">
                      {formatCurrency(tx.total_amount, currency)}
                    </td>
                    <td className="py-3 px-4">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-[#071F49] font-semibold whitespace-nowrap">
                        <UserCheck className="w-3 h-3 text-[#0875F9]" />
                        {tx.cashier_name}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`px-2 py-0.5 rounded-md font-bold ${
                          tx.status === 'completed'
                            ? 'bg-emerald-50 text-[#10B981]'
                            : 'bg-red-50 text-[#EF4444]'
                        }`}
                      >
                        {tx.status === 'completed' ? 'Confirmée' : 'Annulée'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => setReceiptTx(tx)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 text-[#071F49] hover:text-[#0875F9] font-semibold"
                        title="Voir et imprimer le reçu"
                      >
                        <Receipt className="w-3.5 h-3.5" /> Reçu
                      </button>
                      {tx.status === 'completed' && (
                        <button
                          type="button"
                          onClick={() => setCancelTarget(tx)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[#EF4444] hover:bg-red-50 font-semibold"
                          title="Annuler l'opération"
                        >
                          <Ban className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Nouvelle Opération Modal (persisted in DraftContext) */}
      <Modal
        isOpen={mmDraft.modalOpen}
        onClose={() => {
          setFormError(null);
          clearDraft('mobileMoney');
        }}
        title="Nouvelle opération MonCash / NatCash"
        subtitle="Les frais sont calculés automatiquement selon vos règles configurées dans Paramètres."
        size="md"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleSubmitTransaction} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Opérateur <RequiredMark />
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['moncash', 'natcash'] as MobileMoneyProvider[]).map((prov) => (
                  <button
                    key={prov}
                    type="button"
                    title={`Sélectionner l'opérateur ${MOBILE_MONEY_PROVIDER_LABELS[prov]}`}
                    onClick={() => updateDraft({ provider: prov })}
                    className={`py-2.5 rounded-xl text-xs font-extrabold border transition-all ${
                      mmDraft.provider === prov
                        ? prov === 'moncash'
                          ? 'bg-[#EF4444] text-white border-[#EF4444] shadow-xs'
                          : 'bg-[#0875F9] text-white border-[#0875F9] shadow-xs'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {MOBILE_MONEY_PROVIDER_LABELS[prov]}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Type d&apos;opération <RequiredMark />
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                {(['deposit', 'withdrawal', 'transfer'] as MobileMoneyTxType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    title={`Opération de type ${MOBILE_MONEY_TX_LABELS[t]}`}
                    onClick={() => updateDraft({ tx_type: t })}
                    className={`py-2.5 rounded-xl text-xs font-bold border transition-all ${
                      mmDraft.tx_type === t
                        ? 'bg-[#071F49] text-white border-[#071F49]'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {MOBILE_MONEY_TX_LABELS[t]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {mmDraft.tx_type === 'transfer' && (
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Sens du transfert <RequiredMark />
              </label>
              <select
                value={mmDraft.transfer_direction || 'out'}
                onChange={(e) =>
                  updateDraft({ transfer_direction: e.target.value as 'in' | 'out' })
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-[#071F49]"
              >
                <option value="in">Entrée dans la caisse mobile</option>
                <option value="out">Sortie de la caisse mobile</option>
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Numéro client ({MOBILE_MONEY_PROVIDER_LABELS[mmDraft.provider]}) <RequiredMark />
              </label>
              <PhoneInput
                required
                value={mmDraft.phone_number}
                onChange={(phone_number) => updateDraft({ phone_number })}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Date &amp; Heure <RequiredMark />
              </label>
              <input
                type="datetime-local"
                required
                value={mmDraft.txDateTime}
                onChange={(e) => updateDraft({ txDateTime: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Montant ({currencySymbol}) <RequiredMark />
              </label>
              <input
                type="number"
                required
                min="1"
                step="0.01"
                placeholder="Ex : 2500"
                value={mmDraft.amount}
                onChange={(e) => updateDraft({ amount: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Caissier (automatique)
              </label>
              <div className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold text-[#071F49] flex items-center justify-between">
                <span className="truncate">{user?.full_name || 'Caissier'}</span>
                <span className="text-[10px] font-bold text-[#10B981] bg-emerald-50 px-2 py-0.5 rounded">
                  Auto
                </span>
              </div>
            </div>
          </div>

          {/* Dynamic Fee Box */}
          <div className="rounded-2xl bg-blue-50/70 border border-blue-200 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-extrabold text-[#071F49]">
                  Frais dynamiques appliqués
                </p>
                <p className="text-[11px] text-slate-600">
                  Règle active ({MOBILE_MONEY_PROVIDER_LABELS[mmDraft.provider]} · {MOBILE_MONEY_TX_LABELS[mmDraft.tx_type]}) :{' '}
                  <span className="font-bold text-[#0875F9]">
                    {describeMobileMoneyRule(activeRule, currencySymbol)}
                  </span>
                </p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-slate-500">Frais calculés</p>
                <p className="text-lg font-extrabold text-[#0875F9] tabular-nums">
                  {formatCurrency(effectiveFee, currency)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-blue-200/70">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#071F49] cursor-pointer">
                <input
                  type="checkbox"
                  checked={mmDraft.useCustomFee}
                  onChange={(e) =>
                    updateDraft({
                      useCustomFee: e.target.checked,
                      customFee: e.target.checked ? String(dynamicFee) : '0',
                    })
                  }
                />
                Saisir des frais manuels pour cette opération
              </label>

              {mmDraft.useCustomFee && (
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={mmDraft.customFee}
                  onChange={(e) => updateDraft({ customFee: e.target.value })}
                  className="w-32 rounded-lg border border-blue-300 bg-white px-2.5 py-1 text-xs font-bold tabular-nums text-right"
                />
              )}
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-blue-200/70 text-sm font-extrabold text-[#071F49]">
              <span>Total opération (Montant + Frais)</span>
              <span className="tabular-nums text-base">{formatCurrency(effectiveTotal, currency)}</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Note / Commentaire (optionnel)</label>
            <input
              type="text"
              placeholder="Ex : Client comptoir, numéro de confirmation..."
              value={mmDraft.notes}
              onChange={(e) => updateDraft({ notes: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          {formError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                clearDraft('mobileMoney');
              }}
              title="Fermer sans enregistrer l'opération"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600"
            >
              Fermer
            </button>
            <button
              type="submit"
              title="Enregistrer l'opération et afficher le reçu"
              className="px-5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
            >
              Enregistrer l&apos;opération
            </button>
          </div>
        </form>
      </Modal>

      {/* Receipt Preview & Print Modal with Company Logo */}
      <Modal
        isOpen={Boolean(receiptTx)}
        onClose={() => setReceiptTx(null)}
        title="Reçu MonCash / NatCash"
        subtitle={receiptTx ? `Référence ${receiptTx.reference}` : ''}
        size="md"
      >
        {receiptTx && activeTenant && settings && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={pdfBusy}
                  onClick={() => handleDownloadReceipt('58mm')}
                  title="Télécharger le reçu au format thermique 58mm PDF"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-[#071F49] hover:bg-slate-50"
                >
                  <FileDown className="w-3.5 h-3.5" /> PDF 58mm
                </button>
                <button
                  type="button"
                  disabled={pdfBusy}
                  onClick={() => handleDownloadReceipt('80mm')}
                  title="Télécharger le reçu au format thermique 80mm PDF"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-[#071F49] hover:bg-slate-50"
                >
                  <FileDown className="w-3.5 h-3.5" /> PDF 80mm
                </button>
                <button
                  type="button"
                  disabled={pdfBusy}
                  onClick={() => handleDownloadReceipt('a4')}
                  title="Télécharger la fiche complète au format A4 PDF"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-[#071F49] hover:bg-slate-50"
                >
                  <FileDown className="w-3.5 h-3.5" /> Fiche A4 PDF
                </button>
              </div>
              <button
                type="button"
                onClick={handlePrintMmReceipt}
                title="Imprimer le reçu certifié"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
              >
                <Printer className="w-3.5 h-3.5" /> Imprimer
              </button>
            </div>

            <div className="flex justify-center bg-slate-100 p-4 rounded-xl border border-slate-200">
              <div
                id="thermal-receipt-print"
                className="bg-white text-black shadow-md border border-slate-300 p-4 font-mono text-[11px] leading-snug w-[302px] receipt-80mm"
              >
                <div className="text-center border-b border-dashed border-black/40 pb-2.5 mb-2.5">
                  {activeTenant.logo_url && (
                    <img
                      src={activeTenant.logo_url}
                      alt={activeTenant.name}
                      className="max-h-12 max-w-[130px] object-contain mx-auto mb-1.5"
                    />
                  )}
                  <p className="font-bold text-sm uppercase">{activeTenant.name}</p>
                  {activeTenant.phone && (
                    <p className="text-[10px] text-neutral-800">Tél : {activeTenant.phone}</p>
                  )}
                  <p className="text-[10.5px] font-bold mt-1">
                    REÇU {MOBILE_MONEY_PROVIDER_LABELS[receiptTx.provider].toUpperCase()} ·{' '}
                    {MOBILE_MONEY_TX_LABELS[receiptTx.tx_type].toUpperCase()}
                  </p>
                </div>

                <div className="space-y-1 text-[10.5px] border-b border-dashed border-black/40 pb-2 mb-2">
                  <div className="flex justify-between">
                    <span>Référence :</span>
                    <span className="font-bold">{receiptTx.reference}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Date :</span>
                    <span>{formatDateTime(receiptTx.created_at, settings.date_format)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Service :</span>
                    <span className="font-bold">{MOBILE_MONEY_PROVIDER_LABELS[receiptTx.provider]}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Type :</span>
                    <span className="font-bold">{MOBILE_MONEY_TX_LABELS[receiptTx.tx_type]}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Numéro :</span>
                    <span className="font-bold">{receiptTx.phone_number}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Caissier :</span>
                    <span>{receiptTx.cashier_name}</span>
                  </div>
                </div>

                <div className="space-y-1 text-[11px] border-b border-dashed border-black/40 pb-2 mb-2">
                  <div className="flex justify-between">
                    <span>Montant :</span>
                    <span className="tabular-nums font-semibold">
                      {formatCurrency(receiptTx.amount, currency)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Frais :</span>
                    <span className="tabular-nums font-semibold">
                      {formatCurrency(receiptTx.fee, currency)}
                    </span>
                  </div>
                  <div className="flex justify-between font-bold text-xs pt-1 border-t border-black/30">
                    <span>TOTAL :</span>
                    <span className="tabular-nums">{formatCurrency(receiptTx.total_amount, currency)}</span>
                  </div>
                </div>

                {receiptTx.notes && (
                  <p className="text-[10px] text-neutral-700 mb-2">Note : {receiptTx.notes}</p>
                )}

                {mmSecurityBundle && (
                  <div className="text-center border-b border-dashed border-black/40 pb-2 mb-2">
                    {mmQrDataUrl && (
                      <img
                        src={mmQrDataUrl}
                        alt="QR Sécurité"
                        className="w-20 h-20 mx-auto my-1 border border-black/15 p-0.5 bg-white"
                      />
                    )}
                    <p className="text-[9px] font-bold">Sceau : {mmSecurityBundle.signatureCode}</p>
                    <p className="text-[8.5px] text-neutral-600">Scannez le QR pour authentifier</p>
                  </div>
                )}

                <div className="text-center text-[10px] text-neutral-800">
                  <p className="font-semibold">{settings.receipt_footer}</p>
                  <p className="text-[9px] text-neutral-500 mt-0.5">POS_TECH · Mobile Money</p>
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmModal
        isOpen={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        onConfirm={async () => {
          if (!cancelTarget) return;
          await handleCancelTx(cancelTarget);
          setCancelTarget(null);
        }}
        severity="danger"
        title="Annuler cette transaction"
        message={`Voulez-vous vraiment annuler l'opération ${cancelTarget?.reference} (${cancelTarget ? formatCurrency(cancelTarget.amount, currency) : ''}) ?`}
        confirmLabel="Annuler l'opération"
      />
    </div>
  );
};
