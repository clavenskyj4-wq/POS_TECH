import React, { useMemo, useRef, useState } from 'react';
import {
  Plus,
  Search,
  Edit2,
  Wallet,
  BookOpen,
  Printer,
  FileDown,
  ShieldCheck,
  Banknote,
  Award,
  Sparkles,
  ArrowRightLeft,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts, type CustomerDraft } from '../contexts/DraftContext';
import { Modal } from '../components/common/Modal';
import { PhoneInput } from '../components/common/PhoneInput';
import { customerSchema } from '../utils/validators';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { buildAuditEntry } from '../services/auditService';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import { buildCustomerLedger } from '../utils/customerLedger';
import { exportCustomerLedgerPdf } from '../services/reportService';
import { buildReceiptSecurityBundle, generateReceiptQrDataUrl } from '../utils/receiptSecurity';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { formatCurrency, formatDateTime, generateUuid } from '../utils/formatters';
import {
  adjustCustomerLoyaltyPoints,
  convertLoyaltyPointsToStoreCredit,
  getLoyaltyTier,
  LOYALTY_TIER_META,
} from '../services/loyaltyService';
import type { CashRegister, CashTransaction, Customer, SinglePaymentMethod } from '../types/database';

const EMPTY_FORM: CustomerDraft['form'] = {
  full_name: '',
  phone: '',
  email: '',
  address: '',
  notes: '',
  credit_authorized: false,
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeImageSrc(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('/')
  );
}

export const CustomersPage: React.FC = () => {
  const { activeTenant, activeTenantId, settings } = useTenant();
  const { user } = useAuth();
  const { showToast } = useToast();
  const { drafts, setDraft, clearDraft } = useDrafts();

  const [search, setSearch] = useState('');
  const [ledgerCustomer, setLedgerCustomer] = useState<Customer | null>(null);
  const [payCustomer, setPayCustomer] = useState<Customer | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<Exclude<SinglePaymentMethod, 'credit'>>('cash');
  const [payNote, setPayNote] = useState('');
  const [payStoreCreditSurplus, setPayStoreCreditSurplus] = useState(false);
  const [payBusy, setPayBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [loyaltyCustomer, setLoyaltyCustomer] = useState<Customer | null>(null);
  const [convertPointsInput, setConvertPointsInput] = useState('');
  const [adjustPointsInput, setAdjustPointsInput] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [loyaltyBusy, setLoyaltyBusy] = useState(false);
  const printFrameRef = useRef<HTMLIFrameElement | null>(null);
  const debtPaymentInProgressRef = useRef(false);

  const customers =
    useLiveQuery(() => db.customers.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const sales =
    useLiveQuery(() => db.sales.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const saleItems =
    useLiveQuery(() => db.saleItems.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const payments =
    useLiveQuery(() => db.payments.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const cashTransactions =
    useLiveQuery(() => db.cashTransactions.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const saleReturns =
    useLiveQuery(() => db.saleReturns.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const loyaltyTransactions =
    useLiveQuery(
      () => db.loyaltyTransactions.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const pointValue = Math.max(0.01, settings?.loyalty_point_value ?? 1);

  const emptyDraft: CustomerDraft = { modalOpen: false, editingId: null, form: EMPTY_FORM };
  const draft = drafts.customer || emptyDraft;
  const editing = draft.editingId ? customers.find((c) => c.id === draft.editingId) || null : null;

  const updateForm = (patch: Partial<CustomerDraft['form']>) => {
    setDraft('customer', (prev) => ({
      modalOpen: true,
      editingId: prev?.editingId ?? null,
      form: { ...(prev?.form || EMPTY_FORM), ...patch },
    }));
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.full_name.toLowerCase().includes(q) ||
        (c.phone || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q)
    );
  }, [customers, search]);

  const rfmStats = useMemo(() => {
    const totalPoints = customers.reduce((sum, c) => sum + (c.loyalty_points || 0), 0);
    const totalSpent = customers.reduce((sum, c) => sum + (c.total_spent || 0), 0);
    const totalVisits = customers.reduce((sum, c) => sum + (c.visit_count || 0), 0);
    const vipCount = customers.filter((c) => {
      const tier = c.loyalty_tier || getLoyaltyTier(c.loyalty_lifetime_points || c.loyalty_points || 0);
      return tier === 'gold' || tier === 'platinum';
    }).length;
    const totalDebt = customers.reduce((sum, c) => sum + (c.balance_due || 0), 0);
    return {
      totalCustomers: customers.length,
      totalPoints,
      avgBasket: totalVisits > 0 ? totalSpent / totalVisits : 0,
      vipCount,
      totalDebt,
    };
  }, [customers]);

  const activeLoyaltyCustomer = useMemo(() => {
    if (!loyaltyCustomer) return null;
    return customers.find((c) => c.id === loyaltyCustomer.id) || loyaltyCustomer;
  }, [loyaltyCustomer, customers]);

  const customerLoyaltyHistory = useMemo(() => {
    if (!activeLoyaltyCustomer) return [];
    return loyaltyTransactions.filter((t) => t.customer_id === activeLoyaltyCustomer.id);
  }, [loyaltyTransactions, activeLoyaltyCustomer]);

  const activeLedger = useMemo(() => {
    if (!ledgerCustomer) return null;
    const latestCustomer = customers.find((c) => c.id === ledgerCustomer.id) || ledgerCustomer;
    return {
      customer: latestCustomer,
      summary: buildCustomerLedger({
        customer: latestCustomer,
        sales,
        saleItems,
        payments,
        cashTransactions,
        saleReturns,
        currency,
      }),
    };
  }, [ledgerCustomer, customers, sales, saleItems, payments, cashTransactions, saleReturns, currency]);

  const openCreate = () => {
    setError(null);
    if (
      drafts.customer &&
      !drafts.customer.editingId &&
      (drafts.customer.form.full_name || drafts.customer.form.phone)
    ) {
      setDraft('customer', (prev) => ({ ...(prev || emptyDraft), modalOpen: true }));
      return;
    }
    setDraft('customer', { modalOpen: true, editingId: null, form: EMPTY_FORM });
  };

  const openEdit = (c: Customer) => {
    setError(null);
    setDraft('customer', {
      modalOpen: true,
      editingId: c.id,
      form: {
        full_name: c.full_name || '',
        phone: c.phone || '',
        email: c.email || '',
        address: c.address || '',
        notes: c.notes || '',
        credit_authorized: Boolean(c.credit_authorized),
      },
    });
  };

  const handleCloseModal = () => {
    setError(null);
    clearDraft('customer');
  };

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setError(reqErr);
      return;
    }
    const parsed = customerSchema.safeParse(draft.form);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Données invalides');
      return;
    }
    const now = new Date().toISOString();
    const record: Customer = {
      id: editing ? editing.id : generateUuid(),
      tenant_id: activeTenantId,
      full_name: parsed.data.full_name,
      phone: sanitizePhoneForStorage(parsed.data.phone),
      email: parsed.data.email || undefined,
      address: parsed.data.address || undefined,
      notes: parsed.data.notes || undefined,
      credit_authorized: Boolean(parsed.data.credit_authorized),
      balance_due: editing ? editing.balance_due : 0,
      store_credit_balance: editing ? editing.store_credit_balance || 0 : 0,
      loyalty_points: editing ? editing.loyalty_points || 0 : 0,
      loyalty_lifetime_points: editing ? editing.loyalty_lifetime_points || 0 : 0,
      loyalty_tier: editing ? editing.loyalty_tier || 'bronze' : 'bronze',
      total_spent: editing ? editing.total_spent : 0,
      visit_count: editing ? editing.visit_count : 0,
      created_at: editing ? editing.created_at : now,
      updated_at: now,
    };
    await db.customers.put(record);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'customers',
      operation: 'upsert',
      recordId: record.id,
      payload: record,
    });
    clearDraft('customer');
    showToast(editing ? 'Client modifié' : 'Client ajouté', record.full_name, 'success');
  };

  const handleConvertLoyalty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLoyaltyCustomer || !user) return;
    setLoyaltyBusy(true);
    try {
      const res = await convertLoyaltyPointsToStoreCredit({
        tenantId: activeTenantId,
        customerId: activeLoyaltyCustomer.id,
        pointsToConvert: parseInt(convertPointsInput, 10) || 0,
        pointValue,
        userId: user.id,
        userName: user.full_name,
      });
      setConvertPointsInput('');
      showToast(
        'Points convertis en Avoir',
        `${formatCurrency(res.creditAdded, currency)} ajoutés à l'avoir de ${res.customer.full_name}.`,
        'success'
      );
    } catch (err) {
      showToast('Conversion refusée', err instanceof Error ? err.message : 'Erreur', 'error');
    } finally {
      setLoyaltyBusy(false);
    }
  };

  const handleAdjustLoyalty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLoyaltyCustomer || !user) return;
    setLoyaltyBusy(true);
    try {
      const res = await adjustCustomerLoyaltyPoints({
        tenantId: activeTenantId,
        customerId: activeLoyaltyCustomer.id,
        pointsDelta: parseInt(adjustPointsInput, 10) || 0,
        reason: adjustReason,
        userId: user.id,
        userName: user.full_name,
      });
      setAdjustPointsInput('');
      setAdjustReason('');
      showToast(
        'Solde fidélité mis à jour',
        `Nouveau solde : ${res.customer.loyalty_points || 0} pts (${LOYALTY_TIER_META[res.customer.loyalty_tier || 'bronze'].label}).`,
        'success'
      );
    } catch (err) {
      showToast('Ajustement impossible', err instanceof Error ? err.message : 'Erreur', 'error');
    } finally {
      setLoyaltyBusy(false);
    }
  };

  const handleCollectDebt = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPayError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setPayError(reqErr);
      return;
    }
    if (!payCustomer || debtPaymentInProgressRef.current) return;

    const received = Math.round(Number(payAmount) * 100) / 100;
    if (!Number.isFinite(received) || received <= 0) {
      setPayError('Veuillez saisir un montant versé strictement positif.');
      return;
    }

    debtPaymentInProgressRef.current = true;
    setPayBusy(true);
    try {
      const result = await db.transaction(
        'rw',
        [db.customers, db.cashRegisters, db.cashTransactions, db.auditLogs, db.syncQueue],
        async () => {
          const currentCustomer = await db.customers.get(payCustomer.id);
          if (!currentCustomer || currentCustomer.tenant_id !== activeTenantId) {
            throw new Error('Ce client est introuvable ou ne correspond plus au compte actif.');
          }

          const openRegister = await db.cashRegisters
            .where('tenant_id')
            .equals(activeTenantId)
            .filter((register) => register.status === 'open')
            .first();
          if (!openRegister) {
            throw new Error(
              'Le module Trésorerie / Caisse est fermé. Un administrateur doit ouvrir la caisse avant d’encaisser un règlement.'
            );
          }

          const debtBefore = Math.max(0, currentCustomer.balance_due || 0);
          if (debtBefore <= 0) throw new Error('Ce client n’a plus de solde dû à encaisser.');

          const debtSettlement = Math.round(Math.min(debtBefore, received) * 100) / 100;
          const storeCreditIssued = Math.round(Math.max(0, received - debtSettlement) * 100) / 100;
          if (storeCreditIssued > 0 && !payStoreCreditSurplus) {
            throw new Error(
              'Le montant dépasse la dette. Cochez l’option pour enregistrer l’excédent comme avoir client.'
            );
          }

          const now = new Date().toISOString();
          const updatedCustomer: Customer = {
            ...currentCustomer,
            balance_due: Math.max(0, Math.round((debtBefore - debtSettlement) * 100) / 100),
            store_credit_balance:
              Math.round(((currentCustomer.store_credit_balance || 0) + storeCreditIssued) * 100) / 100,
            total_spent: Math.round((currentCustomer.total_spent + debtSettlement) * 100) / 100,
            updated_at: now,
          };
          const updatedRegister: CashRegister = {
            ...openRegister,
            current_balance: Math.round((openRegister.current_balance + received) * 100) / 100,
          };
          const settlementTx: CashTransaction = {
            id: generateUuid(),
            tenant_id: activeTenantId,
            register_id: openRegister.id,
            session_id: openRegister.active_session_id,
            type: 'in',
            payment_method: payMethod,
            amount: received,
            description: `Règlement crédit : ${currentCustomer.full_name} — dette réglée ${formatCurrency(
              debtSettlement,
              currency
            )}${storeCreditIssued > 0 ? ` — avoir créé ${formatCurrency(storeCreditIssued, currency)}` : ''}${
              payNote.trim() ? ` (${payNote.trim()})` : ''
            }`,
            reference_id: currentCustomer.id,
            customer_debt_settlement_amount: debtSettlement,
            customer_store_credit_issued: storeCreditIssued,
            user_id: user?.id || '',
            user_name: user?.full_name || 'Caissier',
            created_at: now,
          };

          const settleAudit = buildAuditEntry({
            tenantId: activeTenantId,
            userId: user?.id || '',
            userName: user?.full_name || 'Caissier',
            operationType: 'transaction_update',
            action: `Règlement crédit client : ${currentCustomer.full_name}`,
            entityType: 'customer',
            entityId: currentCustomer.id,
            entityLabel: currentCustomer.full_name,
            oldValue: `Dette : ${formatCurrency(debtBefore, currency)} · Avoir : ${formatCurrency(
              currentCustomer.store_credit_balance || 0,
              currency
            )}`,
            newValue: `Dette : ${formatCurrency(updatedCustomer.balance_due, currency)} · Avoir : ${formatCurrency(
              updatedCustomer.store_credit_balance || 0,
              currency
            )}`,
            storeName: openRegister.store_name || 'Magasin principal',
            details: `${formatCurrency(received, currency)} encaissé (${payMethod}), dont ${formatCurrency(
              debtSettlement,
              currency
            )} affecté à la dette${storeCreditIssued > 0 ? ` et ${formatCurrency(storeCreditIssued, currency)} crédité en avoir` : ''}`,
            severity: 'info',
            createdAt: now,
          });

          await db.customers.put(updatedCustomer);
          await db.cashRegisters.put(updatedRegister);
          await db.cashTransactions.add(settlementTx);
          await db.auditLogs.add(settleAudit);
          await Promise.all([
            enqueueSyncOperation({
              tenantId: activeTenantId,
              tableName: 'customers',
              operation: 'upsert',
              recordId: updatedCustomer.id,
              payload: updatedCustomer,
            }),
            enqueueSyncOperation({
              tenantId: activeTenantId,
              tableName: 'cash_registers',
              operation: 'upsert',
              recordId: updatedRegister.id,
              payload: updatedRegister,
            }),
            enqueueSyncOperation({
              tenantId: activeTenantId,
              tableName: 'cash_transactions',
              operation: 'upsert',
              recordId: settlementTx.id,
              payload: settlementTx,
            }),
            enqueueSyncOperation({
              tenantId: activeTenantId,
              tableName: 'audit_logs',
              operation: 'upsert',
              recordId: settleAudit.id,
              payload: settleAudit,
            }),
          ]);

          return { updatedCustomer, debtSettlement, storeCreditIssued };
        }
      );

      showToast(
        'Règlement enregistré',
        `${formatCurrency(received, currency)} encaissé pour ${result.updatedCustomer.full_name} : ${formatCurrency(
          result.debtSettlement,
          currency
        )} affecté à la dette${result.storeCreditIssued > 0 ? ` et ${formatCurrency(result.storeCreditIssued, currency)} ajouté à l’avoir client` : ''}.`,
        'success'
      );
      setPayCustomer(null);
      setPayAmount('');
      setPayNote('');
      setPayStoreCreditSurplus(false);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'Impossible d’enregistrer ce règlement.');
    } finally {
      debtPaymentInProgressRef.current = false;
      setPayBusy(false);
    }
  };

  const handlePrintLedger = async () => {
    if (!activeLedger || !activeTenant || !settings) return;
    const { customer, summary } = activeLedger;
    const ledgerRef = `GLV-${customer.full_name.slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'X')}-${new Date()
      .toISOString()
      .slice(2, 10)
      .replace(/-/g, '')}`;
    const secBundle = buildReceiptSecurityBundle({
      docType: 'LEDGER',
      ref: ledgerRef,
      tenantId: activeTenant.id,
      tenantName: activeTenant.name,
      total: customer.balance_due,
      currency,
      createdAt: new Date().toISOString().slice(0, 16),
      actor: customer.full_name,
    });
    const qrDataUrl = await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => '');
    const qrTag = isSafeImageSrc(qrDataUrl)
      ? `<img src="${escapeHtml(qrDataUrl)}" alt="QR Sécurité" style="width:72px;height:72px;border:1px solid #cbd5e1;border-radius:6px;padding:3px;background:#fff;" />`
      : '';
    const logoTag = isSafeImageSrc(activeTenant.logo_url)
      ? `<img src="${escapeHtml(activeTenant.logo_url!.trim())}" alt="${escapeHtml(activeTenant.name)}" style="max-height:52px;max-width:120px;object-fit:contain;background:#fff;padding:4px;border-radius:8px;" />`
      : '';

    const rowsHtml =
      summary.entries.length === 0
        ? `<tr><td colspan="6" style="text-align:center;padding:24px;color:#64748b;">Aucune transaction enregistrée pour ce client.</td></tr>`
        : summary.entries
            .map(
              (entry) => `
          <tr>
            <td style="white-space:nowrap;">
              <div style="font-weight:700;color:#071F49;">${escapeHtml(entry.reference)}</div>
              <div style="font-size:10px;color:#64748b;">${escapeHtml(
                formatDateTime(entry.date, settings.date_format)
              )}</div>
            </td>
            <td>
              <div style="font-weight:700;color:#071F49;">${escapeHtml(entry.kindLabel)}</div>
              <div style="font-size:10px;color:#64748b;">${escapeHtml(entry.paymentLabel)} · ${escapeHtml(
                entry.statusLabel
              )}</div>
            </td>
            <td>
              ${entry.itemLines
                .map((l) => `<div style="font-size:10.5px;line-height:1.4;">• ${escapeHtml(l)}</div>`)
                .join('')}
              ${
                entry.notes
                  ? `<div style="font-size:10px;color:#64748b;margin-top:2px;">Note : ${escapeHtml(entry.notes)}</div>`
                  : ''
              }
              <div style="font-size:10px;color:#64748b;margin-top:2px;">Caissier : ${escapeHtml(
                entry.cashierName
              )}</div>
            </td>
            <td style="text-align:right;font-weight:700;white-space:nowrap;">${
              entry.debit > 0 ? escapeHtml(formatCurrency(entry.debit, currency)) : '—'
            }</td>
            <td style="text-align:right;font-weight:700;color:#10B981;white-space:nowrap;">${
              entry.credit > 0 ? escapeHtml(formatCurrency(entry.credit, currency)) : '—'
            }</td>
            <td style="text-align:right;font-weight:800;color:${
              entry.runningBalance > 0 ? '#D97706' : '#071F49'
            };white-space:nowrap;">${escapeHtml(formatCurrency(entry.runningBalance, currency))}</td>
          </tr>
        `
            )
            .join('');

    const html = `<!DOCTYPE html>
      <html lang="fr">
      <head>
        <meta charset="utf-8" />
        <title>Grand Livre - ${escapeHtml(customer.full_name)}</title>
        <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
        <style>
          @page { size: A4; margin: 14mm; }
          body { font-family: 'Poppins', Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; padding: 0; font-size: 11px; }
          .header { background: #071F49; color: #fff; padding: 16px 20px; border-radius: 10px; display: flex; justify-content: space-between; align-items: center; gap: 16px; }
          .brand { display: flex; align-items: center; gap: 12px; }
          .client-box { margin-top: 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 16px; display: flex; justify-content: space-between; gap: 16px; }
          .kpis { margin-top: 12px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
          .kpi { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; }
          .kpi-label { font-size: 10px; color: #64748b; text-transform: uppercase; }
          .kpi-val { font-size: 15px; font-weight: 800; margin-top: 3px; color: #071F49; }
          table { width: 100%; border-collapse: collapse; margin-top: 14px; }
          th { background: #071F49; color: #fff; font-size: 10px; text-transform: uppercase; padding: 8px 8px; text-align: left; }
          td { border-bottom: 1px solid #e2e8f0; padding: 8px 8px; vertical-align: top; }
          .footer { margin-top: 18px; display: flex; justify-content: space-between; font-size: 10px; color: #64748b; border-top: 1px solid #cbd5e1; padding-top: 10px; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="brand">
            ${logoTag}
            <div>
              <div style="font-size:17px;font-weight:800;">${escapeHtml(activeTenant.name.toUpperCase())}</div>
              <div style="font-size:11px;color:#bfdbfe;margin-top:2px;">GRAND LIVRE CLIENT · RELEVÉ DÉTAILLÉ DES OPÉRATIONS</div>
              <div style="font-size:10px;color:#cbd5e1;margin-top:2px;">${escapeHtml(
                [activeTenant.address, activeTenant.city, activeTenant.phone].filter(Boolean).join(' · ')
              )}</div>
            </div>
          </div>
          <div style="text-align:right;font-size:10px;color:#cbd5e1;">
            <div>Édité le ${escapeHtml(formatDateTime(new Date().toISOString(), settings.date_format))}</div>
            <div style="font-weight:700;color:#fff;margin-top:3px;">POS_TECH</div>
          </div>
        </div>

        <div class="client-box">
          <div>
            <div style="font-size:14px;font-weight:800;color:#071F49;">${escapeHtml(customer.full_name)}</div>
            <div style="margin-top:4px;color:#475569;">Tél : ${escapeHtml(customer.phone || '—')} · Email : ${escapeHtml(customer.email || '—')}</div>
            <div style="margin-top:2px;color:#475569;">Adresse : ${escapeHtml(customer.address || '—')}</div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:10px;color:#64748b;">Régime client</div>
            <div style="font-weight:800;color:${customer.credit_authorized ? '#0875F9' : '#475569'};margin-top:2px;">
              ${customer.credit_authorized ? 'CRÉDIT AUTORISÉ' : 'COMPTANT UNIQUEMENT'}
            </div>
          </div>
        </div>

        <div class="kpis">
          <div class="kpi">
            <div class="kpi-label">Total Achats (Débit)</div>
            <div class="kpi-val">${escapeHtml(formatCurrency(summary.totalPurchased, currency))}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Total Versé (Crédit)</div>
            <div class="kpi-val" style="color:#10B981;">${escapeHtml(formatCurrency(summary.totalPaid, currency))}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Solde Dû Actuel</div>
            <div class="kpi-val" style="color:${customer.balance_due > 0 ? '#D97706' : '#071F49'};">${escapeHtml(
      formatCurrency(customer.balance_due, currency)
    )}</div>
          </div>
        </div>

        <table>
          <thead>
            <tr>
              <th>Pièce / Date</th>
              <th>Type / Statut</th>
              <th>Détails des articles &amp; règlements</th>
              <th style="text-align:right;">Débit</th>
              <th style="text-align:right;">Crédit</th>
              <th style="text-align:right;">Solde cumulé</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <div class="footer" style="align-items:center;">
          <div style="display:flex;align-items:center;gap:10px;">
            ${qrTag}
            <div>
              <div style="font-weight:700;color:#071F49;">Certificat Anti-Falsification · Réf ${escapeHtml(ledgerRef)}</div>
              <div>Sceau : <strong style="font-family:monospace;color:#0875F9;">${escapeHtml(secBundle.signatureCode)}</strong></div>
              <div>Document généré par POS_TECH · ${escapeHtml(activeTenant.name)}</div>
            </div>
          </div>
          <span>Signature client / Cachet entreprise : ________________________</span>
        </div>
      </body>
      </html>`;

    const iframe = printFrameRef.current;
    if (!iframe) return;
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) return;
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    }, 250);
  };

  const handleDownloadLedgerPdf = async () => {
    if (!activeLedger || !activeTenant || !settings) return;
    setPdfExporting(true);
    try {
      await exportCustomerLedgerPdf({
        tenant: activeTenant,
        settings,
        customer: activeLedger.customer,
        ledger: activeLedger.summary,
      });
    } finally {
      setPdfExporting(false);
    }
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      <iframe ref={printFrameRef} title="Impression Grand Livre" className="hidden" />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Clients, Crédit &amp; Grand Livre</h1>
          <p className="text-sm text-slate-500">
            Autorisez vos clients fiables au crédit, encaissez les règlements et imprimez leur Grand Livre détaillé.
          </p>
        </div>
        <button
          onClick={openCreate}
          title="Ajouter un nouveau client"
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0875F9] text-white text-xs font-bold self-start"
        >
          <Plus className="w-4 h-4" />
          Nouveau client
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-[11px] font-semibold text-slate-500">Portefeuille Clients</p>
          <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-0.5">
            {rfmStats.totalCustomers}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Panier moyen : {formatCurrency(rfmStats.avgBasket, currency)}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-indigo-200/80 p-4">
          <p className="text-[11px] font-semibold text-indigo-600">Points Fidélité Actifs</p>
          <p className="text-xl font-extrabold text-indigo-700 tabular-nums mt-0.5">
            {rfmStats.totalPoints.toLocaleString('fr-FR')} pts
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Valeur : {formatCurrency(rfmStats.totalPoints * pointValue, currency)}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-amber-200/80 p-4">
          <p className="text-[11px] font-semibold text-amber-700">Clients VIP (Or / Platine)</p>
          <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-0.5">
            {rfmStats.vipCount}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Paliers ≥ 2 000 pts cumulés</p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <p className="text-[11px] font-semibold text-slate-500">Encours Crédit Total</p>
          <p className="text-xl font-extrabold text-[#D97706] tabular-nums mt-0.5">
            {formatCurrency(rfmStats.totalDebt, currency)}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Créances clients ouvertes</p>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Rechercher par nom, téléphone ou email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
          />
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                <th className="py-3 px-4">Client</th>
                <th className="py-3 px-4">Coordonnées</th>
                <th className="py-3 px-4">Fidélité &amp; Palier</th>
                <th className="py-3 px-4">Autorisation Crédit</th>
                <th className="py-3 px-4 text-center">Visites</th>
                <th className="py-3 px-4 text-right">Total payé</th>
                <th className="py-3 px-4 text-right">Solde crédit dû</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.map((c) => {
                const tier = c.loyalty_tier || getLoyaltyTier(c.loyalty_lifetime_points || c.loyalty_points || 0);
                const tierMeta = LOYALTY_TIER_META[tier];
                const pts = c.loyalty_points || 0;
                return (
                <tr key={c.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4">
                    <p className="font-bold text-[#071F49]">{c.full_name}</p>
                    {c.address && <p className="text-[11px] text-slate-400">{c.address}</p>}
                  </td>
                  <td className="py-3 px-4 text-slate-600">
                    <p>{c.phone || '—'}</p>
                    <p className="text-[11px] text-slate-400">{c.email || ''}</p>
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex flex-col items-start gap-1">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold text-[10.5px] ${tierMeta.badgeClass}`}>
                        <Award className="w-3 h-3" /> {tierMeta.label}
                      </span>
                      <span className="text-[11px] font-extrabold text-[#071F49] tabular-nums">
                        {pts.toLocaleString('fr-FR')} pts
                      </span>
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    {c.credit_authorized ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-[#0875F9] font-bold text-[11px]">
                        <ShieldCheck className="w-3.5 h-3.5" /> Crédit autorisé
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 font-semibold text-[11px]">
                        <Banknote className="w-3.5 h-3.5" /> Comptant
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-center tabular-nums font-bold">{c.visit_count}</td>
                  <td className="py-3 px-4 text-right font-extrabold tabular-nums text-[#071F49]">
                    {formatCurrency(c.total_spent, currency)}
                  </td>
                  <td className="py-3 px-4 text-right tabular-nums">
                    <div className="flex flex-col items-end gap-1">
                      {c.balance_due > 0 ? (
                        <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706] font-bold">
                          {formatCurrency(c.balance_due, currency)}
                        </span>
                      ) : (
                        <span className="text-slate-400">0</span>
                      )}
                      {(c.store_credit_balance || 0) > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-blue-50 text-[#0875F9] font-bold text-[10.5px]">
                          Avoir : {formatCurrency(c.store_credit_balance || 0, currency)}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {c.balance_due > 0 && (
                        <button
                          onClick={() => {
                            setPayError(null);
                            setPayCustomer(c);
                            setPayAmount(c.balance_due.toFixed(2));
                            setPayMethod('cash');
                            setPayNote('');
                            setPayStoreCreditSurplus(false);
                          }}
                          title="Encaisser tout ou partie du solde dû par ce client"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-[#10B981] font-bold hover:bg-emerald-100"
                        >
                          <Wallet className="w-3.5 h-3.5" /> Encaisser
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setLoyaltyCustomer(c);
                          setConvertPointsInput('');
                          setAdjustPointsInput('');
                          setAdjustReason('');
                        }}
                        title="Gérer les points de fidélité et convertir en avoir"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 font-bold hover:bg-indigo-100"
                      >
                        <Award className="w-3.5 h-3.5" /> Fidélité
                      </button>
                      <button
                        onClick={() => setLedgerCustomer(c)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#071F49]/8 text-[#071F49] font-bold hover:bg-[#0875F9] hover:text-white transition-colors"
                        title="Ouvrir le Grand Livre complet et imprimable du client"
                      >
                        <BookOpen className="w-3.5 h-3.5" /> Grand Livre
                      </button>
                      <button
                        onClick={() => openEdit(c)}
                        className="p-1.5 rounded-lg text-slate-500 hover:bg-blue-50 hover:text-[#0875F9]"
                        title="Modifier la fiche et les autorisations de ce client"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create / Edit Modal */}
      <Modal
        isOpen={draft.modalOpen}
        onClose={handleCloseModal}
        title={editing ? 'Modifier le client' : 'Nouveau client'}
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleSave} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Nom complet <RequiredMark />
            </label>
            <input
              type="text"
              required
              placeholder="Ex : Jean Baptiste"
              value={draft.form.full_name}
              onChange={(e) => updateForm({ full_name: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
            <PhoneInput value={draft.form.phone} onChange={(phone) => updateForm({ phone })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Email</label>
              <input
                type="email"
                value={draft.form.email}
                onChange={(e) => updateForm({ email: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Adresse</label>
              <input
                type="text"
                value={draft.form.address}
                onChange={(e) => updateForm({ address: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-blue-50/70 border border-blue-200 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(draft.form.credit_authorized)}
              onChange={(e) => updateForm({ credit_authorized: e.target.checked })}
              className="mt-0.5 w-4 h-4 accent-[#0875F9]"
            />
            <div>
              <p className="text-xs font-bold text-[#071F49]">Autoriser les achats à crédit</p>
              <p className="text-[11px] text-slate-600">
                Permet au caissier de sélectionner le mode de paiement « Crédit » pour ce client au Point de Vente.
              </p>
            </div>
          </label>

          {error && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleCloseModal}
              title="Fermer sans enregistrer"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Fermer
            </button>
            <button
              type="submit"
              title="Enregistrer la fiche client"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              Enregistrer
            </button>
          </div>
        </form>
      </Modal>

      {/* Complete Customer General Ledger ("Grand Livre") */}
      <Modal
        isOpen={Boolean(activeLedger)}
        onClose={() => setLedgerCustomer(null)}
        title={`Grand Livre Client : ${activeLedger?.customer.full_name || ''}`}
        subtitle="Relevé chronologique détaillé des achats, crédits et règlements"
        size="xl"
      >
        {activeLedger && (
          <div className="space-y-4">
            {/* Client & Print Controls */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-2xl p-4">
              <div className="space-y-1 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-extrabold text-[#071F49]">
                    {activeLedger.customer.full_name}
                  </span>
                  {activeLedger.customer.credit_authorized ? (
                    <span className="px-2 py-0.5 rounded-md bg-blue-50 text-[#0875F9] font-bold text-[11px]">
                      Crédit autorisé
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md bg-slate-200 text-slate-600 font-semibold text-[11px]">
                      Comptant uniquement
                    </span>
                  )}
                </div>
                <p className="text-slate-600">
                  Tél : {activeLedger.customer.phone || '—'} · Email : {activeLedger.customer.email || '—'}
                  {activeLedger.customer.address ? ` · ${activeLedger.customer.address}` : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={pdfExporting}
                  onClick={handleDownloadLedgerPdf}
                  title="Télécharger le Grand Livre au format PDF A4 avec logo entreprise"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-[#071F49] hover:bg-slate-100 disabled:opacity-60"
                >
                  <FileDown className="w-4 h-4 text-[#0875F9]" />
                  {pdfExporting ? 'Génération PDF...' : 'Exporter PDF (A4)'}
                </button>
                <button
                  type="button"
                  onClick={handlePrintLedger}
                  title="Imprimer le Grand Livre complet du client"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
                >
                  <Printer className="w-4 h-4" />
                  Imprimer le Grand Livre
                </button>
              </div>
            </div>

            {/* Summary KPIs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-slate-200 p-3.5 bg-white">
                <p className="text-[11px] font-semibold text-slate-500">Total Achats (Débit)</p>
                <p className="text-lg font-extrabold text-[#071F49] tabular-nums mt-0.5">
                  {formatCurrency(activeLedger.summary.totalPurchased, currency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-3.5 bg-white">
                <p className="text-[11px] font-semibold text-slate-500">Total Versé (Crédit)</p>
                <p className="text-lg font-extrabold text-[#10B981] tabular-nums mt-0.5">
                  {formatCurrency(activeLedger.summary.totalPaid, currency)}
                </p>
              </div>
              <div className="rounded-xl border border-amber-200 p-3.5 bg-amber-50/50">
                <p className="text-[11px] font-semibold text-slate-600">Solde Dû Actuel</p>
                <p
                  className={`text-lg font-extrabold tabular-nums mt-0.5 ${
                    activeLedger.customer.balance_due > 0 ? 'text-[#D97706]' : 'text-[#071F49]'
                  }`}
                >
                  {formatCurrency(activeLedger.customer.balance_due, currency)}
                </p>
              </div>
              <div className="rounded-xl border border-blue-200 p-3.5 bg-blue-50/50">
                <p className="text-[11px] font-semibold text-slate-600">Avoir Disponible</p>
                <p className="text-lg font-extrabold text-[#0875F9] tabular-nums mt-0.5">
                  {formatCurrency(activeLedger.customer.store_credit_balance || 0, currency)}
                </p>
              </div>
            </div>

            {/* Detailed Ledger Table */}
            <div className="border border-slate-200 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-[#071F49] text-white sticky top-0 z-10">
                    <tr>
                      <th className="py-2.5 px-3.5">Pièce / Date</th>
                      <th className="py-2.5 px-3.5">Type / Mode</th>
                      <th className="py-2.5 px-3.5">Détails des transactions</th>
                      <th className="py-2.5 px-3.5 text-right">Débit</th>
                      <th className="py-2.5 px-3.5 text-right">Crédit</th>
                      <th className="py-2.5 px-3.5 text-right">Solde cumulé</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {activeLedger.summary.entries.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-slate-400">
                          Aucune transaction enregistrée dans le Grand Livre de ce client.
                        </td>
                      </tr>
                    ) : (
                      activeLedger.summary.entries.map((entry) => (
                        <tr
                          key={entry.id}
                          className={entry.isCancelled ? 'bg-slate-50/70 opacity-65' : 'hover:bg-slate-50/70'}
                        >
                          <td className="py-3 px-3.5 align-top whitespace-nowrap">
                            <p className="font-mono font-bold text-[#071F49]">{entry.reference}</p>
                            <p className="text-[11px] text-slate-500 tabular-nums">
                              {formatDateTime(entry.date, settings?.date_format)}
                            </p>
                          </td>
                          <td className="py-3 px-3.5 align-top whitespace-nowrap">
                            <p className="font-bold text-[#071F49]">{entry.kindLabel}</p>
                            <p className="text-[11px] text-slate-500">
                              {entry.paymentLabel} · {entry.statusLabel}
                            </p>
                          </td>
                          <td className="py-3 px-3.5 align-top min-w-[260px]">
                            <ul className="space-y-0.5 text-[11px] text-slate-700">
                              {entry.itemLines.map((line, idx) => (
                                <li key={idx}>• {line}</li>
                              ))}
                            </ul>
                            {entry.notes && (
                              <p className="text-[10.5px] text-slate-500 mt-1">Note : {entry.notes}</p>
                            )}
                            <p className="text-[10.5px] text-slate-400 mt-1">Caissier : {entry.cashierName}</p>
                          </td>
                          <td className="py-3 px-3.5 align-top text-right font-bold tabular-nums text-[#071F49] whitespace-nowrap">
                            {entry.debit > 0 ? formatCurrency(entry.debit, currency) : '—'}
                          </td>
                          <td className="py-3 px-3.5 align-top text-right font-bold tabular-nums text-[#10B981] whitespace-nowrap">
                            {entry.credit > 0 ? formatCurrency(entry.credit, currency) : '—'}
                          </td>
                          <td
                            className={`py-3 px-3.5 align-top text-right font-extrabold tabular-nums whitespace-nowrap ${
                              entry.runningBalance > 0 ? 'text-[#D97706]' : 'text-[#071F49]'
                            }`}
                          >
                            {formatCurrency(entry.runningBalance, currency)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Debt Collection */}
      <Modal
        isOpen={Boolean(payCustomer)}
        onClose={() => {
          setPayCustomer(null);
          setPayStoreCreditSurplus(false);
        }}
        title={`Encaisser solde : ${payCustomer?.full_name || ''}`}
        size="sm"
      >
        <form noValidate onSubmit={handleCollectDebt} className="space-y-4">
          <div className="bg-amber-50 p-3 rounded-xl border border-amber-200 flex justify-between text-xs">
            <span>Solde dû actuel :</span>
            <span className="font-extrabold text-[#D97706] tabular-nums">
              {formatCurrency(payCustomer?.balance_due || 0, currency)}
            </span>
          </div>
          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-blue-50/70 border border-blue-200 cursor-pointer">
            <input
              type="checkbox"
              checked={payStoreCreditSurplus}
              onChange={(e) => setPayStoreCreditSurplus(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#0875F9]"
            />
            <span>
              <span className="block text-xs font-bold text-[#071F49]">
                Affecter tout excédent à l’avoir client
              </span>
              <span className="block mt-0.5 text-[11px] text-slate-600">
                Si le versement dépasse la dette, l’excédent sera conservé comme crédit utilisable sur un prochain achat.
              </span>
            </span>
          </label>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Montant versé <RequiredMark />
            </label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              max={payStoreCreditSurplus ? undefined : payCustomer?.balance_due}
              required
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
            />
          </div>
          {payCustomer && Number.isFinite(Number(payAmount)) && Number(payAmount) > payCustomer.balance_due && (
            <div
              className={`rounded-xl border p-3 text-xs ${
                payStoreCreditSurplus
                  ? 'border-blue-200 bg-blue-50 text-[#071F49]'
                  : 'border-amber-200 bg-amber-50 text-[#92400E]'
              }`}
            >
              {payStoreCreditSurplus ? (
                <>
                  Dette réglée :{' '}
                  <strong>{formatCurrency(payCustomer.balance_due, currency)}</strong> · Avoir créé :{' '}
                  <strong>
                    {formatCurrency(Number(payAmount) - payCustomer.balance_due, currency)}
                  </strong>
                </>
              ) : (
                'Le montant dépasse la dette. Cochez l’option ci-dessus pour enregistrer l’excédent en avoir client.'
              )}
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Mode d&apos;encaissement <RequiredMark />
            </label>
            <select
              required
              value={payMethod}
              onChange={(e) => setPayMethod(e.target.value as Exclude<SinglePaymentMethod, 'credit'>)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="cash">Espèces</option>
              <option value="card">Carte Bancaire</option>
              <option value="mobile_money">Mobile Money</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Note / Référence (optionnel)</label>
            <input
              type="text"
              value={payNote}
              onChange={(e) => setPayNote(e.target.value)}
              placeholder="Ex : Reçu n° 14 ou MonCash..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          {payError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {payError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setPayCustomer(null);
                setPayStoreCreditSurplus(false);
              }}
              title="Annuler l'encaissement"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={payBusy}
              title="Enregistrer le paiement client dans la caisse et le Grand Livre"
              className="px-4 py-2 rounded-xl bg-[#10B981] text-white text-xs font-bold disabled:opacity-60"
            >
              {payBusy ? 'Enregistrement...' : 'Confirmer l’encaissement'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Loyalty Points & Tier Modal */}
      <Modal
        isOpen={Boolean(activeLoyaltyCustomer)}
        onClose={() => setLoyaltyCustomer(null)}
        title={`Programme Fidélité : ${activeLoyaltyCustomer?.full_name || ''}`}
        subtitle="Suivi des points, conversion en Avoir Client et historique détaillé"
        size="lg"
      >
        {activeLoyaltyCustomer && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5">
                <p className="text-[11px] font-semibold text-indigo-700">Points Disponibles</p>
                <p className="text-xl font-extrabold text-indigo-900 tabular-nums mt-0.5">
                  {(activeLoyaltyCustomer.loyalty_points || 0).toLocaleString('fr-FR')} pts
                </p>
                <p className="text-[11px] text-indigo-600">
                  Valeur : {formatCurrency((activeLoyaltyCustomer.loyalty_points || 0) * pointValue, currency)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <p className="text-[11px] font-semibold text-slate-500">Palier Actuel</p>
                <p className="text-lg font-extrabold text-[#071F49] mt-0.5">
                  {LOYALTY_TIER_META[activeLoyaltyCustomer.loyalty_tier || getLoyaltyTier(activeLoyaltyCustomer.loyalty_lifetime_points || 0)].label}
                </p>
                <p className="text-[11px] text-slate-400">
                  Cumul total : {(activeLoyaltyCustomer.loyalty_lifetime_points || activeLoyaltyCustomer.loyalty_points || 0).toLocaleString('fr-FR')} pts
                </p>
              </div>
              <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3.5">
                <p className="text-[11px] font-semibold text-[#0875F9]">Avoir Client Actuel</p>
                <p className="text-xl font-extrabold text-[#071F49] tabular-nums mt-0.5">
                  {formatCurrency(activeLoyaltyCustomer.store_credit_balance || 0, currency)}
                </p>
                <p className="text-[11px] text-slate-500">Utilisable en caisse POS</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <form onSubmit={handleConvertLoyalty} className="rounded-2xl border border-slate-200 p-4 space-y-3 bg-slate-50/50">
                <div className="flex items-center gap-2 text-xs font-extrabold text-[#071F49]">
                  <ArrowRightLeft className="w-4 h-4 text-[#0875F9]" />
                  Convertir des points en Avoir Client
                </div>
                <p className="text-[11px] text-slate-500">
                  Taux configuré : 1 pt = {formatCurrency(pointValue, currency)}
                </p>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min="1"
                    max={activeLoyaltyCustomer.loyalty_points || 0}
                    placeholder="Nb de points"
                    value={convertPointsInput}
                    onChange={(e) => setConvertPointsInput(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold tabular-nums"
                  />
                  <button
                    type="submit"
                    disabled={loyaltyBusy || (activeLoyaltyCustomer.loyalty_points || 0) <= 0}
                    title="Convertir les points saisis en avoir utilisable en caisse"
                    className="px-3.5 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold disabled:opacity-50"
                  >
                    Convertir
                  </button>
                </div>
              </form>

              <form onSubmit={handleAdjustLoyalty} className="rounded-2xl border border-slate-200 p-4 space-y-2.5 bg-slate-50/50">
                <div className="flex items-center gap-2 text-xs font-extrabold text-[#071F49]">
                  <Sparkles className="w-4 h-4 text-[#F59E0B]" />
                  Bonus / Ajustement manuel
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    placeholder="+100 ou -50"
                    value={adjustPointsInput}
                    onChange={(e) => setAdjustPointsInput(e.target.value)}
                    className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold tabular-nums"
                  />
                  <input
                    type="text"
                    placeholder="Motif (ex : Bonus VIP)"
                    value={adjustReason}
                    onChange={(e) => setAdjustReason(e.target.value)}
                    className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loyaltyBusy}
                  title="Appliquer l'ajustement de points avec traçabilité dans le journal d'audit"
                  className="w-full py-2 rounded-xl bg-[#071F49] text-white text-xs font-bold disabled:opacity-50"
                >
                  Appliquer l&apos;ajustement
                </button>
              </form>
            </div>

            <div className="border border-slate-200 rounded-2xl overflow-hidden">
              <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 text-xs font-extrabold text-[#071F49]">
                Historique des mouvements de points ({customerLoyaltyHistory.length})
              </div>
              <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 text-xs">
                {customerLoyaltyHistory.length === 0 ? (
                  <p className="py-8 text-center text-slate-400">
                    Aucun mouvement de points enregistré pour ce client.
                  </p>
                ) : (
                  customerLoyaltyHistory.map((lt) => (
                    <div key={lt.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                      <div>
                        <p className="font-bold text-[#071F49]">
                          {lt.notes || lt.reference_code}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {formatDateTime(lt.created_at, settings?.date_format)} · Par {lt.user_name}
                        </p>
                      </div>
                      <div className="text-right tabular-nums shrink-0">
                        <p className={`font-extrabold ${lt.points_delta >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
                          {lt.points_delta >= 0 ? `+${lt.points_delta}` : lt.points_delta} pts
                        </p>
                        <p className="text-[10.5px] text-slate-400">Solde : {lt.balance_after} pts</p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
