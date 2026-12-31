import React, { useEffect, useMemo, useState } from 'react';
import {
  Wallet,
  ArrowUpRight,
  ArrowDownLeft,
  Plus,
  Lock,
  Unlock,
  KeyRound,
  AlertTriangle,
  History,
  Receipt,
  Printer,
  FileDown,
  Eye,
  Calculator,
  CheckCircle2,
  ShieldCheck,
  Store,
  Clock,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDrafts, type ExpenseDraft } from '../contexts/DraftContext';
import { Modal } from '../components/common/Modal';
import { expenseSchema } from '../utils/validators';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { getSupabaseClient } from '../database/supabaseClient';
import { DEFAULT_CURRENCY } from '../utils/currencies';
import { formatCurrency, formatDateTime, generateUuid } from '../utils/formatters';
import { buildAuditEntry } from '../services/auditService';
import {
  closeCashSession,
  computeSessionSnapshot,
  exportCashSessionReportPdf,
  getDenominationPresets,
  openCashSession,
  printCashSessionReport,
  type SessionSnapshotTotals,
} from '../services/cashSessionService';
import type {
  CashRegister,
  CashSession,
  CashSessionDenomination,
  CashTransaction,
  Expense,
  SinglePaymentMethod,
} from '../types/database';

const createEmptyExpenseForm = (): ExpenseDraft['form'] => ({
  category: 'Fournitures & Emballages',
  amount: '',
  payment_method: 'cash',
  description: '',
  expense_date: new Date().toISOString().slice(0, 10),
});

export const TreasuryPage: React.FC = () => {
  const { activeTenant, activeTenantId, settings, isOnline, triggerSync } = useTenant();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();
  const { drafts, setDraft, clearDraft } = useDrafts();

  const [tab, setTab] = useState<'active' | 'sessions' | 'expenses'>('active');

  // Cash movement & Expense modals
  const [cashModal, setCashModal] = useState<'in' | 'out' | null>(null);
  const [cashAmount, setCashAmount] = useState('');
  const [cashMethod, setCashMethod] = useState<SinglePaymentMethod>('cash');
  const [cashDesc, setCashDesc] = useState('');
  const [cashError, setCashError] = useState<string | null>(null);
  const [expError, setExpError] = useState<string | null>(null);

  // Open Cash Session Modal
  const [openSessionModal, setOpenSessionModal] = useState(false);
  const [openStoreName, setOpenStoreName] = useState('Magasin principal');
  const [openFloatInput, setOpenFloatInput] = useState('0');
  const [openNotes, setOpenNotes] = useState('');
  const [openPinInput, setOpenPinInput] = useState('');
  const [openConfirmPinInput, setOpenConfirmPinInput] = useState('');
  const [openError, setOpenError] = useState<string | null>(null);
  const [openBusy, setOpenBusy] = useState(false);

  // Close Cash Session Modal
  const [closeSessionModal, setCloseSessionModal] = useState(false);
  const [closeSnapshot, setCloseSnapshot] = useState<SessionSnapshotTotals | null>(null);
  const [actualCountInput, setActualCountInput] = useState('');
  const [showDenomHelper, setShowDenomHelper] = useState(false);
  const [denomCounts, setDenomCounts] = useState<Record<string, number>>({});
  const [closeNotes, setCloseNotes] = useState('');
  const [closePinInput, setClosePinInput] = useState('');
  const [closeConfirmPinInput, setCloseConfirmPinInput] = useState('');
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);

  // History / Report Inspection Modal
  const [sessionFilter, setSessionFilter] = useState<'all' | 'open' | 'closed'>('all');
  const [inspectedSession, setInspectedSession] = useState<CashSession | null>(null);
  const [inspectedTxs, setInspectedTxs] = useState<CashTransaction[]>([]);
  const [reportBusy, setReportBusy] = useState(false);

  const emptyExpDraft: ExpenseDraft = { modalOpen: false, form: createEmptyExpenseForm() };
  const expDraft = drafts.expense || emptyExpDraft;

  const updateExpForm = (patch: Partial<ExpenseDraft['form']>) => {
    setDraft('expense', (prev) => ({
      modalOpen: true,
      form: { ...(prev?.form || createEmptyExpenseForm()), ...patch },
    }));
  };

  const registers =
    useLiveQuery(() => db.cashRegisters.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const sessions =
    useLiveQuery(
      () => db.cashSessions.where('tenant_id').equals(activeTenantId).reverse().sortBy('opened_at'),
      [activeTenantId]
    ) || [];
  const transactions =
    useLiveQuery(
      () => db.cashTransactions.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];
  const expenses =
    useLiveQuery(
      () => db.expenses.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
      [activeTenantId]
    ) || [];
  const tenantUsers =
    useLiveQuery(() => db.tenantUsers.where('tenant_id').equals(activeTenantId).toArray(), [activeTenantId]) || [];
  const roles = useLiveQuery(() => db.roles.toArray(), []) || [];

  const currency = settings?.currency || DEFAULT_CURRENCY;
  const activeRegister = registers.find((r) => r.status === 'open') || registers[0];
  const activeSession = useMemo(
    () =>
      sessions.find((s) => s.status === 'open' && (!activeRegister?.active_session_id || s.id === activeRegister.active_session_id)) ||
      sessions.find((s) => s.status === 'open'),
    [sessions, activeRegister?.active_session_id]
  );

  const canWrite = hasPermission('treasury.write');
  const canOperateSession = hasPermission('treasury.write') || hasPermission('pos.sell');

  const adminRoleIds = useMemo(
    () => new Set(roles.filter((r) => r.code === 'super_admin' || r.code === 'tenant_admin').map((r) => r.id)),
    [roles]
  );
  const activeAdminMembers = useMemo(
    () => tenantUsers.filter((tu) => tu.is_active && adminRoleIds.has(tu.role_id)),
    [tenantUsers, adminRoleIds]
  );
  const hasConfiguredAdminPin = activeAdminMembers.some(
    (tu) => Boolean(tu.pin_code && tu.pin_code.trim().length > 0)
  );
  const currentTenantMember = useMemo(
    () => tenantUsers.find((tu) => tu.user_id === user?.id),
    [tenantUsers, user?.id]
  );
  const isCurrentUserAdmin =
    Boolean(user?.is_platform_super_admin) ||
    Boolean(currentTenantMember && adminRoleIds.has(currentTenantMember.role_id)) ||
    hasPermission('settings.manage');

  // Live metrics for the currently open session
  const [liveActiveSnapshot, setLiveActiveSnapshot] = useState<SessionSnapshotTotals | null>(null);
  useEffect(() => {
    let active = true;
    if (!activeSession) {
      setLiveActiveSnapshot(null);
      return;
    }
    computeSessionSnapshot(activeSession).then((snap) => {
      if (active) setLiveActiveSnapshot(snap);
    });
    return () => {
      active = false;
    };
  }, [activeSession, transactions, activeRegister?.current_balance]);

  const summary = useMemo(() => {
    const totalIn = transactions
      .filter((t) => t.type === 'in' || t.type === 'sale')
      .reduce((a, t) => a + t.amount, 0);
    const totalOut = transactions
      .filter((t) => t.type === 'out' || t.type === 'expense' || t.type === 'refund')
      .reduce((a, t) => a + t.amount, 0);
    const totalExpenses = expenses.reduce((a, e) => a + e.amount, 0);
    return { totalIn, totalOut, totalExpenses };
  }, [transactions, expenses]);

  const filteredSessions = useMemo(() => {
    if (sessionFilter === 'all') return sessions;
    return sessions.filter((s) => s.status === sessionFilter);
  }, [sessions, sessionFilter]);

  const denomPresets = useMemo(() => getDenominationPresets(currency), [currency]);

  // Verify or configure admin PIN helper
  const verifyOrConfigureAdminPin = async (enteredPin: string, confirmPin: string): Promise<string | null> => {
    const entered = enteredPin.trim();
    if (!hasConfiguredAdminPin) {
      if (!isCurrentUserAdmin) {
        return "Aucun code PIN administrateur n'est configuré. Demandez à un administrateur d'en définir un dans Utilisateurs.";
      }
      if (entered.length < 4) {
        return 'Le code PIN administrateur doit contenir au moins 4 caractères.';
      }
      if (entered !== confirmPin.trim()) {
        return 'Les deux codes PIN saisis ne correspondent pas.';
      }
      const targetAdmin = currentTenantMember || activeAdminMembers[0];
      if (targetAdmin) {
        await db.tenantUsers.update(targetAdmin.id, { pin_code: entered });
        if (isOnline) {
          try {
            const supabase = getSupabaseClient();
            if (supabase) {
              await supabase.from('tenant_users').update({ pin_code: entered }).eq('id', targetAdmin.id);
            }
          } catch {
            // ignore offline error
          }
        }
      }
      return null;
    }

    let verified = activeAdminMembers.some((tu) => (tu.pin_code || '').trim() === entered);
    if (!verified && isOnline) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          const { data } = await supabase.rpc('verify_tenant_admin_pin', {
            p_tenant_id: activeTenantId,
            p_pin: entered,
          });
          if (data === true) verified = true;
        }
      } catch {
        // ignore RPC failure offline
      }
    }
    if (!verified) {
      return 'Code administrateur incorrect. Seul un administrateur peut autoriser cette opération.';
    }
    return null;
  };

  // Open Cash Session Handler
  const handleTriggerOpenSession = () => {
    const lastClosed = sessions.find((s) => s.status === 'closed');
    const suggestedFloat = lastClosed?.actual_balance ?? activeRegister?.current_balance ?? 0;
    setOpenStoreName(activeRegister?.store_name || 'Magasin principal');
    setOpenFloatInput(String(suggestedFloat > 0 ? suggestedFloat : 0));
    setOpenNotes('');
    setOpenPinInput('');
    setOpenConfirmPinInput('');
    setOpenError(null);
    setOpenSessionModal(true);
  };

  const handleOpenSessionSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setOpenError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setOpenError(reqErr);
      return;
    }
    if (!user) return;
    const floatVal = parseFloat(openFloatInput);
    if (Number.isNaN(floatVal) || floatVal < 0) {
      setOpenError('Le fond de caisse initial doit être supérieur ou égal à 0.');
      return;
    }

    setOpenBusy(true);
    try {
      const pinErr = await verifyOrConfigureAdminPin(openPinInput, openConfirmPinInput);
      if (pinErr) {
        setOpenError(pinErr);
        return;
      }

      const { session } = await openCashSession({
        tenantId: activeTenantId,
        register: activeRegister,
        storeName: openStoreName,
        openingBalance: floatVal,
        userId: user.id,
        userName: user.full_name,
        currency,
        notes: openNotes,
      });

      if (isOnline) triggerSync();
      setOpenSessionModal(false);
      showToast(
        'Session de caisse ouverte',
        `${session.session_number} ouverte avec un fond initial de ${formatCurrency(session.opening_balance, currency)}.`,
        'success'
      );
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : "Erreur lors de l'ouverture de la session.");
    } finally {
      setOpenBusy(false);
    }
  };

  // Close Cash Session Handler
  const handleTriggerCloseSession = async () => {
    if (!activeSession || !activeRegister) return;
    setCloseError(null);
    setCloseNotes('');
    setClosePinInput('');
    setCloseConfirmPinInput('');
    setShowDenomHelper(false);
    const initialDenoms: Record<string, number> = {};
    denomPresets.forEach((d) => {
      initialDenoms[d.label] = 0;
    });
    setDenomCounts(initialDenoms);

    const snap = await computeSessionSnapshot(activeSession);
    setCloseSnapshot(snap);
    setActualCountInput(String(snap.expected_balance.toFixed(2)));
    setCloseSessionModal(true);
  };

  const handleDenomChange = (label: string, qtyRaw: string) => {
    const qty = Math.max(0, parseInt(qtyRaw, 10) || 0);
    const next = { ...denomCounts, [label]: qty };
    setDenomCounts(next);
    const sum = denomPresets.reduce((acc, d) => acc + d.unitValue * (next[d.label] || 0), 0);
    setActualCountInput((Math.round(sum * 100) / 100).toFixed(2));
  };

  const closeVariancePreview = useMemo(() => {
    if (!closeSnapshot) return { actual: 0, variance: 0, status: 'exact' as const };
    const actual = Math.max(0, parseFloat(actualCountInput) || 0);
    const variance = Math.round((actual - closeSnapshot.expected_balance) * 100) / 100;
    const status = Math.abs(variance) < 0.01 ? ('exact' as const) : variance > 0 ? ('surplus' as const) : ('shortage' as const);
    return { actual, variance, status };
  }, [actualCountInput, closeSnapshot]);

  const handleCloseSessionSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setCloseError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setCloseError(reqErr);
      return;
    }
    if (!activeSession || !activeRegister || !user) return;
    const actualVal = parseFloat(actualCountInput);
    if (Number.isNaN(actualVal) || actualVal < 0) {
      setCloseError('Veuillez saisir un montant physique compté valide.');
      return;
    }
    if (closeVariancePreview.status !== 'exact' && !closeNotes.trim()) {
      setCloseError('Un écart de caisse a été détecté : veuillez saisir une observation explicative.');
      return;
    }

    setCloseBusy(true);
    try {
      const pinErr = await verifyOrConfigureAdminPin(closePinInput, closeConfirmPinInput);
      if (pinErr) {
        setCloseError(pinErr);
        return;
      }

      const denomPayload: CashSessionDenomination[] = denomPresets.map((d) => ({
        label: d.label,
        unitValue: d.unitValue,
        count: denomCounts[d.label] || 0,
      }));

      const { closedSession } = await closeCashSession({
        tenantId: activeTenantId,
        session: activeSession,
        register: activeRegister,
        actualBalance: actualVal,
        denominationCounts: showDenomHelper ? denomPayload : undefined,
        closingNotes: closeNotes,
        closedById: user.id,
        closedByName: user.full_name,
        authorizedBy: isCurrentUserAdmin ? user.full_name : 'Administrateur (Code PIN)',
        currency,
      });

      if (isOnline) triggerSync();
      setCloseSessionModal(false);
      await handleInspectSession(closedSession);
      showToast(
        'Session clôturée et verrouillée',
        `${closedSession.session_number} verrouillée. Les ventes sont bloquées jusqu'à la prochaine ouverture.`,
        closedSession.variance_status === 'shortage' ? 'warning' : 'success'
      );
    } catch (err) {
      setCloseError(err instanceof Error ? err.message : 'Erreur lors de la clôture de session.');
    } finally {
      setCloseBusy(false);
    }
  };

  const handleInspectSession = async (session: CashSession) => {
    const snap = await computeSessionSnapshot(session);
    setInspectedTxs(snap.transactions);
    setInspectedSession(
      session.status === 'open'
        ? {
            ...session,
            expected_balance: snap.expected_balance,
            sales_cash_total: snap.sales_cash_total,
            sales_card_total: snap.sales_card_total,
            sales_mobile_total: snap.sales_mobile_total,
            sales_credit_total: snap.sales_credit_total,
            sales_count: snap.sales_count,
            cash_in_total: snap.cash_in_total,
            cash_out_total: snap.cash_out_total,
            expenses_total: snap.expenses_total,
            refunds_total: snap.refunds_total,
          }
        : session
    );
  };

  // Cash In / Out Handler
  const handleCashMovement = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setCashError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setCashError(reqErr);
      return;
    }
    if (!activeRegister || !user || !cashModal) return;
    if (activeRegister.status !== 'open') {
      const msg = 'La caisse est fermée. Ouvrez une session de caisse avant d’effectuer ce mouvement.';
      setCashError(msg);
      showToast('Caisse fermée', msg, 'error');
      return;
    }
    const amt = parseFloat(cashAmount) || 0;
    if (amt <= 0) {
      setCashError('Veuillez saisir un montant strictement positif.');
      return;
    }

    if (cashModal === 'out' && amt > activeRegister.current_balance + 0.0001) {
      const msg = `Solde insuffisant en caisse : disponible ${formatCurrency(
        activeRegister.current_balance,
        currency
      )}, retrait demandé ${formatCurrency(amt, currency)}.`;
      setCashError(msg);
      showToast('Retrait refusé', msg, 'error');
      return;
    }

    const now = new Date().toISOString();
    const newBal =
      cashModal === 'in'
        ? Math.round((activeRegister.current_balance + amt) * 100) / 100
        : Math.round((activeRegister.current_balance - amt) * 100) / 100;

    const updatedReg: CashRegister = { ...activeRegister, current_balance: newBal };
    const tx: CashTransaction = {
      id: generateUuid(),
      tenant_id: activeTenantId,
      register_id: activeRegister.id,
      session_id: activeSession?.id || activeRegister.active_session_id,
      type: cashModal,
      payment_method: cashMethod,
      amount: amt,
      description: cashDesc.trim() || (cashModal === 'in' ? 'Entrée de caisse' : 'Sortie de caisse'),
      user_id: user.id,
      user_name: user.full_name,
      created_at: now,
    };

    const moveAudit = buildAuditEntry({
      tenantId: activeTenantId,
      userId: user.id,
      userName: user.full_name,
      operationType: 'cash_movement',
      action: `${cashModal === 'in' ? 'Entrée' : 'Sortie'} caisse : ${formatCurrency(amt, currency)}`,
      entityType: 'treasury',
      entityId: tx.id,
      entityLabel: activeSession?.session_number || activeRegister.name,
      oldValue: formatCurrency(activeRegister.current_balance, currency),
      newValue: formatCurrency(newBal, currency),
      storeName: activeSession?.store_name || activeRegister.store_name || 'Magasin principal',
      details: `${cashDesc.trim()} (${cashMethod})`,
      severity: cashModal === 'out' ? 'warning' : 'info',
      createdAt: now,
    });

    await db.transaction('rw', [db.cashRegisters, db.cashTransactions, db.auditLogs], async () => {
      await db.cashRegisters.put(updatedReg);
      await db.cashTransactions.add(tx);
      await db.auditLogs.add(moveAudit);
    });

    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'cash_registers',
      operation: 'upsert',
      recordId: updatedReg.id,
      payload: updatedReg,
    });
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'cash_transactions',
      operation: 'upsert',
      recordId: tx.id,
      payload: tx,
    });
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'audit_logs',
      operation: 'upsert',
      recordId: moveAudit.id,
      payload: moveAudit,
    });

    setCashModal(null);
    setCashAmount('');
    setCashDesc('');
    showToast('Mouvement enregistré', 'Le solde de caisse a été actualisé.', 'success');
  };

  // Add Expense Handler
  const handleAddExpense = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setExpError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setExpError(reqErr);
      return;
    }
    const parsed = expenseSchema.safeParse(expDraft.form);
    if (!parsed.success) {
      setExpError(parsed.error.issues[0]?.message || 'Champs invalides');
      return;
    }
    if (!user) return;
    if (parsed.data.payment_method === 'cash' && (!activeRegister || activeRegister.status !== 'open')) {
      const msg = 'La caisse est fermée. Impossible d’enregistrer une dépense en espèces tant que la caisse est fermée.';
      setExpError(msg);
      showToast('Caisse fermée', msg, 'error');
      return;
    }
    if (activeRegister && activeRegister.status === 'open' && parsed.data.amount > activeRegister.current_balance + 0.0001) {
      const msg = `Solde insuffisant en caisse pour cette dépense (disponible : ${formatCurrency(
        activeRegister.current_balance,
        currency
      )}).`;
      setExpError(msg);
      showToast('Dépense refusée', msg, 'error');
      return;
    }

    const now = new Date().toISOString();
    const expId = generateUuid();
    const expenseRecord: Expense = {
      id: expId,
      tenant_id: activeTenantId,
      category: parsed.data.category,
      amount: parsed.data.amount,
      payment_method: parsed.data.payment_method,
      description: parsed.data.description,
      expense_date: parsed.data.expense_date,
      user_id: user.id,
      user_name: user.full_name,
      created_at: now,
    };

    const expAudit = buildAuditEntry({
      tenantId: activeTenantId,
      userId: user.id,
      userName: user.full_name,
      operationType: 'expense_create',
      action: `Dépense : ${parsed.data.description}`,
      entityType: 'expense',
      entityId: expId,
      entityLabel: parsed.data.category,
      oldValue: activeRegister ? formatCurrency(activeRegister.current_balance, currency) : undefined,
      newValue: `-${formatCurrency(parsed.data.amount, currency)}`,
      storeName: activeSession?.store_name || activeRegister?.store_name || 'Magasin principal',
      details: `${parsed.data.category} · ${parsed.data.expense_date}`,
      severity: 'info',
      createdAt: now,
    });

    let updatedReg: CashRegister | null = null;
    let cashTx: CashTransaction | null = null;

    await db.transaction('rw', [db.expenses, db.cashRegisters, db.cashTransactions, db.auditLogs], async () => {
      await db.expenses.add(expenseRecord);
      await db.auditLogs.add(expAudit);

      if (activeRegister && activeRegister.status === 'open') {
        updatedReg = {
          ...activeRegister,
          current_balance: Math.round((activeRegister.current_balance - parsed.data.amount) * 100) / 100,
        };
        cashTx = {
          id: generateUuid(),
          tenant_id: activeTenantId,
          register_id: activeRegister.id,
          session_id: activeSession?.id || activeRegister.active_session_id,
          type: 'expense',
          payment_method: parsed.data.payment_method,
          amount: parsed.data.amount,
          description: `Dépense : ${parsed.data.description}`,
          reference_id: expId,
          user_id: user.id,
          user_name: user.full_name,
          created_at: now,
        };
        await db.cashRegisters.put(updatedReg);
        await db.cashTransactions.add(cashTx);
      }
    });

    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'expenses',
      operation: 'upsert',
      recordId: expenseRecord.id,
      payload: expenseRecord,
    });
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'audit_logs',
      operation: 'upsert',
      recordId: expAudit.id,
      payload: expAudit,
    });
    if (updatedReg && cashTx) {
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'cash_registers',
        operation: 'upsert',
        recordId: (updatedReg as CashRegister).id,
        payload: updatedReg,
      });
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'cash_transactions',
        operation: 'upsert',
        recordId: (cashTx as CashTransaction).id,
        payload: cashTx,
      });
    }

    clearDraft('expense');
    showToast('Dépense enregistrée', 'La dépense a été déduite de la trésorerie.', 'success');
  };

  const renderVarianceBadge = (s: CashSession) => {
    if (s.status === 'open') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-[#0875F9] text-[11px] font-bold">
          En cours
        </span>
      );
    }
    const v = s.variance_amount ?? 0;
    if (s.variance_status === 'exact' || Math.abs(v) < 0.01) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] text-[11px] font-bold">
          Exact
        </span>
      );
    }
    if (s.variance_status === 'surplus') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 text-[11px] font-bold tabular-nums">
          +{formatCurrency(v, currency)}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] text-[11px] font-bold tabular-nums">
        {formatCurrency(v, currency)}
      </span>
    );
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Trésorerie &amp; Sessions de Caisse</h1>
          <p className="text-sm text-slate-500">
            Ouverture et clôture de caisse, comptage physique, contrôle des écarts et dépenses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex bg-white p-1 rounded-xl border border-slate-200">
            {[
              { id: 'active', label: 'Session active & Flux', icon: Wallet },
              { id: 'sessions', label: `Historique sessions (${sessions.length})`, icon: History },
              { id: 'expenses', label: `Dépenses (${expenses.length})`, icon: Receipt },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id as typeof tab)}
                  title={`Afficher l'onglet ${item.label}`}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    tab === item.id ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>

          {canWrite && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setCashError(null);
                  setCashModal('in');
                }}
                title="Enregistrer une entrée d'argent en caisse"
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#10B981] text-white text-xs font-bold hover:bg-emerald-600"
              >
                <ArrowDownLeft className="w-4 h-4" /> Entrée
              </button>
              <button
                type="button"
                onClick={() => {
                  setCashError(null);
                  setCashModal('out');
                }}
                title="Enregistrer une sortie d'argent de la caisse"
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#F59E0B] text-white text-xs font-bold hover:bg-amber-600"
              >
                <ArrowUpRight className="w-4 h-4" /> Sortie
              </button>
              <button
                type="button"
                onClick={() => {
                  setExpError(null);
                  setDraft('expense', (prev) => ({
                    modalOpen: true,
                    form: prev?.form || createEmptyExpenseForm(),
                  }));
                }}
                title="Saisir une nouvelle dépense d'exploitation"
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
              >
                <Plus className="w-4 h-4" /> Dépense
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Closed Register Lock Banner */}
      {activeRegister?.status === 'closed' && (
        <div className="rounded-2xl bg-red-50 border border-red-200 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-red-900">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-red-100 text-[#EF4444] flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="text-xs">
              <p className="font-extrabold">Caisse fermée et verrouillée — Aucune vente possible</p>
              <p className="text-red-700 mt-0.5">
                Toutes les ventes dans le Point de Vente sont bloquées tant qu’une nouvelle session de caisse n’a pas été ouverte avec le code administrateur.
              </p>
            </div>
          </div>
          {canOperateSession && (
            <button
              type="button"
              onClick={handleTriggerOpenSession}
              title="Ouvrir une nouvelle session de caisse avec le fond initial et le code PIN administrateur"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold shrink-0"
            >
              <Unlock className="w-3.5 h-3.5" /> Ouvrir une session de caisse
            </button>
          )}
        </div>
      )}

      {/* KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#071F49] text-white rounded-2xl p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-blue-200 truncate">
              {activeSession ? `${activeSession.session_number}` : activeRegister?.name || 'Caisse Principale'}
            </p>
            <p className="text-2xl font-extrabold tabular-nums mt-1">
              {formatCurrency(activeRegister?.current_balance || 0, currency)}
            </p>
            <p
              className={`text-[11px] mt-1 font-semibold ${
                activeRegister?.status === 'open' ? 'text-emerald-300' : 'text-red-300'
              }`}
            >
              {activeRegister?.status === 'open'
                ? `Session ouverte · ${activeSession?.opened_by_name || 'Active'}`
                : 'Caisse fermée (ventes bloquées)'}
            </p>
          </div>

          {liveActiveSnapshot && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4">
                <p className="text-xs font-semibold text-blue-700">MonCash / NatCash — entrées</p>
                <p className="mt-2 text-xl font-extrabold tabular-nums text-[#071F49]">
                  {formatCurrency(liveActiveSnapshot.mobile_money_in_total, currency)}
                </p>
              </div>
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                <p className="text-xs font-semibold text-amber-700">MonCash / NatCash — sorties</p>
                <p className="mt-2 text-xl font-extrabold tabular-nums text-[#071F49]">
                  {formatCurrency(liveActiveSnapshot.mobile_money_out_total, currency)}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-semibold text-slate-500">Flux mobile dans la période de caisse</p>
                <p className="mt-2 text-xl font-extrabold tabular-nums text-[#071F49]">
                  {formatCurrency(liveActiveSnapshot.mobile_money_net_total, currency)}
                </p>
                <p className="mt-1 text-[11px] text-slate-400">{liveActiveSnapshot.mobile_money_transaction_count} opération(s)</p>
              </div>
            </div>
          )}
          {canOperateSession && activeRegister && (
            <button
              type="button"
              onClick={activeRegister.status === 'open' ? handleTriggerCloseSession : handleTriggerOpenSession}
              className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 ${
                activeRegister.status === 'open'
                  ? 'bg-red-500/20 hover:bg-red-500/35 text-red-100 border border-red-400/30'
                  : 'bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-100 border border-emerald-400/30'
              }`}
              title={
                activeRegister.status === 'open'
                  ? 'Clôturer la session active avec comptage physique et code PIN admin'
                  : 'Ouvrir une nouvelle session de caisse'
              }
            >
              {activeRegister.status === 'open' ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
              <span>{activeRegister.status === 'open' ? 'Clôturer' : 'Ouvrir'}</span>
            </button>
          )}
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-5">
          <p className="text-xs text-slate-500">Total Recettes &amp; Entrées</p>
          <p className="text-2xl font-extrabold text-[#10B981] tabular-nums mt-1">
            {formatCurrency(summary.totalIn, currency)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-5">
          <p className="text-xs text-slate-500">Sorties &amp; Remboursements</p>
          <p className="text-2xl font-extrabold text-[#F59E0B] tabular-nums mt-1">
            {formatCurrency(summary.totalOut, currency)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-5">
          <p className="text-xs text-slate-500">Total Dépenses</p>
          <p className="text-2xl font-extrabold text-[#EF4444] tabular-nums mt-1">
            {formatCurrency(summary.totalExpenses, currency)}
          </p>
        </div>
      </div>

      {/* TAB 1: Active Session & Live Cash Flow */}
      {tab === 'active' && (
        <div className="space-y-4">
          {activeSession && liveActiveSnapshot && (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-5 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 text-[#0875F9] flex items-center justify-center shrink-0">
                    <Store className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-extrabold text-[#071F49]">
                        Session en cours · {activeSession.session_number}
                      </h2>
                      <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] text-[11px] font-bold">
                        Ouverte
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>Caissier : <strong className="text-[#071F49]">{activeSession.opened_by_name}</strong></span>
                      <span>Point de vente : <strong className="text-[#071F49]">{activeSession.store_name}</strong></span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        Ouverte le {formatDateTime(activeSession.opened_at, settings?.date_format)}
                      </span>
                    </p>
                  </div>
                </div>

                {canOperateSession && (
                  <button
                    type="button"
                    onClick={handleTriggerCloseSession}
                    title="Compter la caisse physique et clôturer cette session"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold shrink-0"
                  >
                    <Lock className="w-3.5 h-3.5 text-[#38BDF8]" />
                    Clôturer &amp; Compter la caisse
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
                <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3">
                  <p className="text-[11px] text-slate-500">Fond initial</p>
                  <p className="font-extrabold text-[#071F49] tabular-nums mt-0.5">
                    {formatCurrency(activeSession.opening_balance, currency)}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3">
                  <p className="text-[11px] text-slate-500">Ventes Espèces ({liveActiveSnapshot.sales_count})</p>
                  <p className="font-extrabold text-[#10B981] tabular-nums mt-0.5">
                    {formatCurrency(liveActiveSnapshot.sales_cash_total, currency)}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3">
                  <p className="text-[11px] text-slate-500">Ventes Carte</p>
                  <p className="font-extrabold text-[#071F49] tabular-nums mt-0.5">
                    {formatCurrency(liveActiveSnapshot.sales_card_total, currency)}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3">
                  <p className="text-[11px] text-slate-500">Mobile Money</p>
                  <p className="font-extrabold text-[#0875F9] tabular-nums mt-0.5">
                    {formatCurrency(liveActiveSnapshot.sales_mobile_total, currency)}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3">
                  <p className="text-[11px] text-slate-500">Crédit (hors caisse)</p>
                  <p className="font-extrabold text-amber-600 tabular-nums mt-0.5">
                    {formatCurrency(liveActiveSnapshot.sales_credit_total, currency)}
                  </p>
                </div>
                <div className="rounded-xl bg-blue-50 border border-blue-200 p-3">
                  <p className="text-[11px] text-[#0875F9] font-semibold">Solde théorique</p>
                  <p className="font-extrabold text-[#071F49] tabular-nums mt-0.5">
                    {formatCurrency(liveActiveSnapshot.expected_balance, currency)}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-[#0875F9]" />
                  <h2 className="text-sm font-bold text-[#071F49]">Mouvements de Caisse</h2>
                </div>
                <span className="text-[11px] text-slate-400 font-semibold">
                  {transactions.length} opération(s)
                </span>
              </div>
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold sticky top-0">
                    <tr>
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4">Description</th>
                      <th className="py-2.5 px-4">Caissier</th>
                      <th className="py-2.5 px-4">Mode</th>
                      <th className="py-2.5 px-4 text-right">Montant</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {transactions.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-10 text-center text-slate-400">
                          Aucun mouvement de caisse enregistré.
                        </td>
                      </tr>
                    ) : (
                      transactions.map((t) => {
                        const isPositive = t.type === 'in' || t.type === 'sale';
                        return (
                          <tr key={t.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-4 text-slate-500 tabular-nums whitespace-nowrap">
                              {formatDateTime(t.created_at, settings?.date_format)}
                            </td>
                            <td className="py-2.5 px-4 font-semibold text-[#071F49]">{t.description}</td>
                            <td className="py-2.5 px-4 text-slate-500">{t.user_name}</td>
                            <td className="py-2.5 px-4 text-slate-500 uppercase text-[10px] font-bold">
                              {t.payment_method}
                            </td>
                            <td
                              className={`py-2.5 px-4 text-right font-extrabold tabular-nums whitespace-nowrap ${
                                isPositive ? 'text-[#10B981]' : 'text-[#EF4444]'
                              }`}
                            >
                              {isPositive ? '+' : '-'}
                              {formatCurrency(t.amount, currency)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#071F49]">Dépenses Récentes</h2>
                <button
                  type="button"
                  onClick={() => setTab('expenses')}
                  className="text-xs font-semibold text-[#0875F9] hover:underline"
                >
                  Tout voir
                </button>
              </div>
              <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
                {expenses.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">Aucune dépense enregistrée.</div>
                ) : (
                  expenses.map((e) => (
                    <div key={e.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <p className="font-bold text-[#071F49]">{e.description}</p>
                        <p className="text-slate-400">
                          {e.category} · {e.expense_date} · {e.user_name}
                        </p>
                      </div>
                      <span className="font-extrabold text-[#EF4444] tabular-nums shrink-0">
                        -{formatCurrency(e.amount, currency)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Sessions History */}
      {tab === 'sessions' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#0875F9]" />
              <h2 className="text-sm font-bold text-[#071F49]">
                Historique complet des sessions de caisse (Archive verrouillée)
              </h2>
            </div>
            <div className="flex bg-slate-100 p-0.5 rounded-lg text-xs font-bold">
              {[
                { id: 'all', label: 'Toutes' },
                { id: 'open', label: 'Ouvertes' },
                { id: 'closed', label: 'Clôturées' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSessionFilter(f.id as typeof sessionFilter)}
                  className={`px-3 py-1 rounded-md transition-colors ${
                    sessionFilter === f.id ? 'bg-white text-[#071F49] shadow-xs' : 'text-slate-500'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                <tr>
                  <th className="py-3 px-4">Session</th>
                  <th className="py-3 px-4">Point de vente &amp; Caissier</th>
                  <th className="py-3 px-4">Ouverture / Clôture</th>
                  <th className="py-3 px-4 text-right">Fond initial</th>
                  <th className="py-3 px-4 text-right">Théorique</th>
                  <th className="py-3 px-4 text-right">Compté</th>
                  <th className="py-3 px-4">Écart</th>
                  <th className="py-3 px-4 text-right">Rapport</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSessions.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-slate-400">
                      Aucune session trouvée pour ce filtre.
                    </td>
                  </tr>
                ) : (
                  filteredSessions.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-extrabold text-[#071F49]">{s.session_number}</div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px]">
                          {s.is_locked ? (
                            <span className="inline-flex items-center gap-1 text-slate-500 font-semibold">
                              <Lock className="w-3 h-3 text-slate-400" /> Clôturée · Verrouillée
                            </span>
                          ) : (
                            <span className="text-[#10B981] font-bold">Session active</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-[#071F49]">{s.store_name}</p>
                        <p className="text-[11px] text-slate-500">
                          Ouverte : {s.opened_by_name}
                          {s.closed_by_name ? ` · Clôturée : ${s.closed_by_name}` : ''}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-slate-500 tabular-nums">
                        <div>{formatDateTime(s.opened_at, settings?.date_format)}</div>
                        <div className="text-[11px] text-slate-400">
                          {s.closed_at ? formatDateTime(s.closed_at, settings?.date_format) : 'En cours'}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-semibold tabular-nums text-slate-600">
                        {formatCurrency(s.opening_balance, currency)}
                      </td>
                      <td className="py-3 px-4 text-right font-bold tabular-nums text-[#071F49]">
                        {formatCurrency(s.expected_balance, currency)}
                      </td>
                      <td className="py-3 px-4 text-right font-extrabold tabular-nums text-[#0875F9]">
                        {s.actual_balance !== undefined ? formatCurrency(s.actual_balance, currency) : '—'}
                      </td>
                      <td className="py-3 px-4">{renderVarianceBadge(s)}</td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => handleInspectSession(s)}
                          title="Consulter le détail complet et imprimer le rapport de cette session"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-blue-50 text-[#071F49] hover:text-[#0875F9] font-bold transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5" /> Détails
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Expenses List */}
      {tab === 'expenses' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#071F49]">Registre des Dépenses</h2>
            {canWrite && (
              <button
                type="button"
                onClick={() => {
                  setExpError(null);
                  setDraft('expense', (prev) => ({
                    modalOpen: true,
                    form: prev?.form || createEmptyExpenseForm(),
                  }));
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
              >
                <Plus className="w-3.5 h-3.5" /> Nouvelle dépense
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                <tr>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Catégorie</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4">Mode</th>
                  <th className="py-3 px-4">Responsable</th>
                  <th className="py-3 px-4 text-right">Montant</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {expenses.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      Aucune dépense enregistrée.
                    </td>
                  </tr>
                ) : (
                  expenses.map((e) => (
                    <tr key={e.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 tabular-nums text-slate-500">{e.expense_date}</td>
                      <td className="py-3 px-4 font-semibold text-[#071F49]">{e.category}</td>
                      <td className="py-3 px-4 text-slate-700">{e.description}</td>
                      <td className="py-3 px-4 uppercase text-[10px] font-bold text-slate-500">{e.payment_method}</td>
                      <td className="py-3 px-4 text-slate-600">{e.user_name}</td>
                      <td className="py-3 px-4 text-right font-extrabold text-[#EF4444] tabular-nums">
                        -{formatCurrency(e.amount, currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* OPEN CASH SESSION MODAL */}
      <Modal
        isOpen={openSessionModal}
        onClose={() => setOpenSessionModal(false)}
        title="Ouvrir une session de caisse"
        subtitle={`Caissier identifié : ${user?.full_name || 'Utilisateur'}`}
        size="sm"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleOpenSessionSubmit} className="space-y-4">
          <div className="rounded-xl bg-blue-50 border border-blue-200 p-3 text-xs text-[#071F49]">
            L’ouverture d’une session enregistre votre fond de caisse initial et active les encaissements dans le Point de Vente.
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Point de vente / Magasin <RequiredMark />
            </label>
            <input
              type="text"
              required
              value={openStoreName}
              onChange={(e) => setOpenStoreName(e.target.value)}
              placeholder="Ex : Magasin principal"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Fond de caisse initial ({currency}) <RequiredMark />
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              required
              value={openFloatInput}
              onChange={(e) => setOpenFloatInput(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-extrabold tabular-nums"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Notes d&apos;ouverture (optionnel)
            </label>
            <input
              type="text"
              value={openNotes}
              onChange={(e) => setOpenNotes(e.target.value)}
              placeholder="Ex : Fond vérifié en caisse #01"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          {!hasConfiguredAdminPin ? (
            isCurrentUserAdmin ? (
              <div className="space-y-2.5 rounded-xl bg-slate-50 border border-slate-200 p-3">
                <p className="text-[11px] font-semibold text-[#071F49]">
                  Définissez votre Code PIN Administrateur (min. 4 chiffres) pour sécuriser l’ouverture/clôture :
                </p>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={12}
                  required
                  value={openPinInput}
                  onChange={(e) => setOpenPinInput(e.target.value.replace(/\D/g, ''))}
                  placeholder="Nouveau Code PIN Admin (chiffres)"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold tracking-widest"
                />
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={12}
                  required
                  value={openConfirmPinInput}
                  onChange={(e) => setOpenConfirmPinInput(e.target.value.replace(/\D/g, ''))}
                  placeholder="Confirmer le Code PIN"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold tracking-widest"
                />
              </div>
            ) : (
              <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                Aucun code administrateur configuré. Demandez à un administrateur de définir un code PIN.
              </p>
            )
          ) : (
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Code PIN Administrateur <RequiredMark />
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={12}
                required
                value={openPinInput}
                onChange={(e) => setOpenPinInput(e.target.value.replace(/\D/g, ''))}
                placeholder="Saisissez le code administrateur"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tracking-widest"
              />
            </div>
          )}

          {openError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {openError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setOpenSessionModal(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            {(hasConfiguredAdminPin || isCurrentUserAdmin) && (
              <button
                type="submit"
                disabled={openBusy}
                className="px-4 py-2 rounded-xl bg-[#10B981] hover:bg-emerald-600 text-white text-xs font-bold disabled:opacity-50"
              >
                {openBusy ? 'Ouverture...' : 'Ouvrir la session'}
              </button>
            )}
          </div>
        </form>
      </Modal>

      {/* CLOSE CASH SESSION & PHYSICAL COUNT MODAL */}
      <Modal
        isOpen={closeSessionModal}
        onClose={() => setCloseSessionModal(false)}
        title={`Clôturer la session ${activeSession?.session_number || ''}`}
        subtitle="Comptage physique de la caisse, calcul automatique des écarts et verrouillage définitif."
        size="lg"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleCloseSessionSubmit} className="space-y-4">
          {closeSnapshot && activeSession && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <p className="text-[11px] text-slate-500">Fond initial</p>
                  <p className="font-extrabold text-[#071F49] tabular-nums mt-0.5">
                    {formatCurrency(activeSession.opening_balance, currency)}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <p className="text-[11px] text-slate-500">Ventes ({closeSnapshot.sales_count})</p>
                  <p className="font-extrabold text-[#10B981] tabular-nums mt-0.5">
                    {formatCurrency(
                      closeSnapshot.sales_cash_total +
                        closeSnapshot.sales_card_total +
                        closeSnapshot.sales_mobile_total,
                      currency
                    )}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <p className="text-[11px] text-slate-500">Sorties + Dépenses</p>
                  <p className="font-extrabold text-[#EF4444] tabular-nums mt-0.5">
                    -{formatCurrency(closeSnapshot.cash_out_total + closeSnapshot.expenses_total + closeSnapshot.refunds_total, currency)}
                  </p>
                </div>
                <div className="rounded-xl bg-[#071F49] text-white p-3">
                  <p className="text-[11px] text-blue-200">Solde théorique attendu</p>
                  <p className="font-extrabold tabular-nums mt-0.5">
                    {formatCurrency(closeSnapshot.expected_balance, currency)}
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                <span>Espèces : <strong>{formatCurrency(closeSnapshot.sales_cash_total, currency)}</strong></span>
                <span>Carte : <strong>{formatCurrency(closeSnapshot.sales_card_total, currency)}</strong></span>
                <span>Mobile Money : <strong>{formatCurrency(closeSnapshot.sales_mobile_total, currency)}</strong></span>
                <span>Crédit : <strong>{formatCurrency(closeSnapshot.sales_credit_total, currency)}</strong></span>
                <span>Entrées : <strong>{formatCurrency(closeSnapshot.cash_in_total, currency)}</strong></span>
              </div>
            </>
          )}

          {/* Physical Count + Denomination Assistant */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-700">
                Montant physique compté en caisse ({currency}) <RequiredMark />
              </label>
              <button
                type="button"
                onClick={() => setShowDenomHelper((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0875F9] hover:underline"
              >
                <Calculator className="w-3.5 h-3.5" />
                {showDenomHelper ? 'Masquer le billetage' : 'Assistant billetage (coupures)'}
              </button>
            </div>

            <input
              type="number"
              step="0.01"
              min="0"
              required
              value={actualCountInput}
              onChange={(e) => setActualCountInput(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-lg font-extrabold text-[#071F49] tabular-nums"
            />

            {showDenomHelper && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <p className="text-[11px] font-bold text-slate-600 mb-2">
                  Saisissez le nombre de billets et pièces comptés :
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {denomPresets.map((d) => (
                    <div
                      key={d.label}
                      className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
                    >
                      <span className="font-semibold text-[#071F49] truncate">{d.label}</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={denomCounts[d.label] || 0}
                        onChange={(e) => handleDenomChange(d.label, e.target.value)}
                        className="w-16 rounded border border-slate-300 px-2 py-1 text-right font-bold tabular-nums"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Live Variance Box */}
          <div
            className={`rounded-xl px-4 py-3 border flex items-center justify-between text-xs ${
              closeVariancePreview.status === 'exact'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : closeVariancePreview.status === 'surplus'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <div className="flex items-center gap-2 font-bold">
              {closeVariancePreview.status === 'exact' ? (
                <CheckCircle2 className="w-4 h-4 text-[#10B981]" />
              ) : (
                <AlertTriangle className="w-4 h-4" />
              )}
              <span>
                {closeVariancePreview.status === 'exact'
                  ? 'Caisse exacte — Aucun écart détecté'
                  : closeVariancePreview.status === 'surplus'
                    ? 'Écart détecté : Surplus en caisse'
                    : 'Écart détecté : Manquant en caisse'}
              </span>
            </div>
            <span className="text-sm font-extrabold tabular-nums">
              {closeVariancePreview.variance > 0 ? '+' : ''}
              {formatCurrency(closeVariancePreview.variance, currency)}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Observations de clôture {closeVariancePreview.status !== 'exact' && <RequiredMark />}
              </label>
              <input
                type="text"
                required={closeVariancePreview.status !== 'exact'}
                value={closeNotes}
                onChange={(e) => setCloseNotes(e.target.value)}
                placeholder={
                  closeVariancePreview.status !== 'exact'
                    ? 'Justification obligatoire de l’écart...'
                    : 'Remarques éventuelles sur la session...'
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            {!hasConfiguredAdminPin ? (
              isCurrentUserAdmin ? (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Créer PIN Admin <RequiredMark />
                    </label>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={12}
                      required
                      value={closePinInput}
                      onChange={(e) => setClosePinInput(e.target.value.replace(/\D/g, ''))}
                      placeholder="Min. 4 chiffres"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Confirmer PIN <RequiredMark />
                    </label>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={12}
                      required
                      value={closeConfirmPinInput}
                      onChange={(e) => setCloseConfirmPinInput(e.target.value.replace(/\D/g, ''))}
                      placeholder="Ressaisir PIN"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
                    />
                  </div>
                </div>
              ) : (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
                  Demandez à un administrateur de définir un code PIN pour autoriser la clôture.
                </p>
              )
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Code PIN Administrateur / Superviseur <RequiredMark />
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={12}
                    required
                    value={closePinInput}
                    onChange={(e) => setClosePinInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="Autorisation clôture"
                    className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-sm font-bold tracking-widest"
                  />
                </div>
              </div>
            )}
          </div>

          <p className="text-[11px] text-slate-500">
            Une fois clôturée, cette session devient définitivement verrouillée pour préserver l’intégrité de l’audit, et les ventes seront suspendues jusqu’à la prochaine ouverture.
          </p>

          {closeError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {closeError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setCloseSessionModal(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            {(hasConfiguredAdminPin || isCurrentUserAdmin) && (
              <button
                type="submit"
                disabled={closeBusy}
                className="px-5 py-2 rounded-xl bg-[#EF4444] hover:bg-red-600 text-white text-xs font-bold disabled:opacity-50"
              >
                {closeBusy ? 'Clôture en cours...' : 'Valider et verrouiller la session'}
              </button>
            )}
          </div>
        </form>
      </Modal>

      {/* SESSION INSPECTION & CLOSING REPORT MODAL (READ-ONLY) */}
      <Modal
        isOpen={Boolean(inspectedSession)}
        onClose={() => setInspectedSession(null)}
        title={
          inspectedSession
            ? `Rapport de Session ${inspectedSession.session_number}`
            : 'Détail de session'
        }
        subtitle={
          inspectedSession
            ? `${inspectedSession.store_name} · ${
                inspectedSession.is_locked ? 'Session clôturée & verrouillée' : 'Session active'
              }`
            : undefined
        }
        size="lg"
      >
        {inspectedSession && activeTenant && settings && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500">Fond initial</p>
                <p className="font-extrabold text-[#071F49] tabular-nums mt-0.5">
                  {formatCurrency(inspectedSession.opening_balance, currency)}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500">Solde théorique</p>
                <p className="font-extrabold text-[#071F49] tabular-nums mt-0.5">
                  {formatCurrency(inspectedSession.expected_balance, currency)}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500">Montant compté</p>
                <p className="font-extrabold text-[#0875F9] tabular-nums mt-0.5">
                  {inspectedSession.actual_balance !== undefined
                    ? formatCurrency(inspectedSession.actual_balance, currency)
                    : 'En cours'}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500">Écart constaté</p>
                <div className="mt-1">{renderVarianceBadge(inspectedSession)}</div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl p-3">
              <div>
                <span className="text-slate-500">Ventes Espèces :</span>{' '}
                <strong className="tabular-nums">{formatCurrency(inspectedSession.sales_cash_total, currency)}</strong>
              </div>
              <div>
                <span className="text-slate-500">Ventes Carte :</span>{' '}
                <strong className="tabular-nums">{formatCurrency(inspectedSession.sales_card_total, currency)}</strong>
              </div>
              <div>
                <span className="text-slate-500">Mobile Money :</span>{' '}
                <strong className="tabular-nums">{formatCurrency(inspectedSession.sales_mobile_total, currency)}</strong>
              </div>
              <div>
                <span className="text-slate-500">Crédit :</span>{' '}
                <strong className="tabular-nums">{formatCurrency(inspectedSession.sales_credit_total, currency)}</strong>
              </div>
              <div>
                <span className="text-slate-500">Entrées :</span>{' '}
                <strong className="text-[#10B981] tabular-nums">
                  +{formatCurrency(inspectedSession.cash_in_total, currency)}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">Sorties :</span>{' '}
                <strong className="text-[#EF4444] tabular-nums">
                  -{formatCurrency(inspectedSession.cash_out_total, currency)}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">Dépenses :</span>{' '}
                <strong className="text-[#EF4444] tabular-nums">
                  -{formatCurrency(inspectedSession.expenses_total, currency)}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">Remboursements :</span>{' '}
                <strong className="text-[#EF4444] tabular-nums">
                  -{formatCurrency(inspectedSession.refunds_total, currency)}
                </strong>
              </div>
            </div>

            {inspectedSession.closing_notes && (
              <div className="rounded-xl bg-amber-50/70 border border-amber-200 px-3.5 py-2.5 text-xs text-[#071F49]">
                <strong>Observations :</strong> {inspectedSession.closing_notes}
                {inspectedSession.authorized_by && (
                  <span className="block text-[11px] text-slate-600 mt-0.5">
                    Autorisée par : {inspectedSession.authorized_by}
                  </span>
                )}
              </div>
            )}

            <div>
              <h3 className="text-xs font-bold text-[#071F49] mb-2">
                Opérations liées à cette session ({inspectedTxs.length})
              </h3>
              <div className="border border-slate-200 rounded-xl overflow-hidden max-h-56 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold sticky top-0">
                    <tr>
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-3">Description</th>
                      <th className="py-2 px-3">Mode</th>
                      <th className="py-2 px-3 text-right">Montant</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inspectedTxs.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-slate-400">
                          Aucune transaction enregistrée pendant cette session.
                        </td>
                      </tr>
                    ) : (
                      inspectedTxs.map((tx) => {
                        const pos = tx.type === 'in' || tx.type === 'sale';
                        return (
                          <tr key={tx.id}>
                            <td className="py-2 px-3 text-slate-500 tabular-nums">
                              {formatDateTime(tx.created_at, settings.date_format)}
                            </td>
                            <td className="py-2 px-3 font-semibold text-[#071F49]">{tx.description}</td>
                            <td className="py-2 px-3 uppercase text-[10px] font-bold text-slate-500">
                              {tx.payment_method}
                            </td>
                            <td
                              className={`py-2 px-3 text-right font-extrabold tabular-nums ${
                                pos ? 'text-[#10B981]' : 'text-[#EF4444]'
                              }`}
                            >
                              {pos ? '+' : '-'}
                              {formatCurrency(tx.amount, currency)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={reportBusy}
                  onClick={async () => {
                    setReportBusy(true);
                    try {
                      await printCashSessionReport({ session: inspectedSession, tenant: activeTenant, settings });
                    } finally {
                      setReportBusy(false);
                    }
                  }}
                  title="Imprimer le rapport officiel de session de caisse"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold"
                >
                  <Printer className="w-3.5 h-3.5" /> Imprimer (A4)
                </button>
                <button
                  type="button"
                  disabled={reportBusy}
                  onClick={async () => {
                    setReportBusy(true);
                    try {
                      await exportCashSessionReportPdf({
                        session: inspectedSession,
                        tenant: activeTenant,
                        settings,
                        format: 'a4',
                      });
                    } finally {
                      setReportBusy(false);
                    }
                  }}
                  title="Télécharger le rapport de clôture en PDF A4 avec code QR"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
                >
                  <FileDown className="w-3.5 h-3.5" /> PDF A4
                </button>
                <button
                  type="button"
                  disabled={reportBusy}
                  onClick={async () => {
                    setReportBusy(true);
                    try {
                      await exportCashSessionReportPdf({
                        session: inspectedSession,
                        tenant: activeTenant,
                        settings,
                        format: '80mm',
                      });
                    } finally {
                      setReportBusy(false);
                    }
                  }}
                  title="Télécharger le ticket récapitulatif thermique 80mm avec code QR"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 text-[#071F49] hover:bg-slate-50 text-xs font-bold"
                >
                  <FileDown className="w-3.5 h-3.5" /> Ticket 80mm
                </button>
              </div>
              <button
                type="button"
                onClick={() => setInspectedSession(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600"
              >
                Fermer
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Cash In/Out Modal */}
      <Modal
        isOpen={Boolean(cashModal)}
        onClose={() => setCashModal(null)}
        title={cashModal === 'in' ? "Entrée d'argent en caisse" : "Sortie d'argent de caisse"}
        size="sm"
      >
        <form noValidate onSubmit={handleCashMovement} className="space-y-4">
          {cashModal === 'out' && activeRegister && (
            <div className="rounded-xl bg-blue-50 border border-blue-200 px-3 py-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-[#071F49]">Solde disponible en caisse :</span>
              <span className="font-extrabold text-[#0875F9] tabular-nums">
                {formatCurrency(activeRegister.current_balance, currency)}
              </span>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Montant <RequiredMark />
            </label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              value={cashAmount}
              onChange={(e) => setCashAmount(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Mode <RequiredMark />
            </label>
            <select
              required
              value={cashMethod}
              onChange={(e) => setCashMethod(e.target.value as SinglePaymentMethod)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="cash">Espèces</option>
              <option value="card">Carte Bancaire</option>
              <option value="mobile_money">Mobile Money</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Motif <RequiredMark />
            </label>
            <input
              type="text"
              required
              value={cashDesc}
              onChange={(e) => setCashDesc(e.target.value)}
              placeholder="Ex : Apport fond de caisse / Dépôt banque..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          {cashError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {cashError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCashModal(null)}
              title="Annuler le mouvement de caisse"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              title="Valider et enregistrer le mouvement en caisse"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              Valider
            </button>
          </div>
        </form>
      </Modal>

      {/* Expense Modal */}
      <Modal
        isOpen={expDraft.modalOpen}
        onClose={() => {
          setExpError(null);
          clearDraft('expense');
        }}
        title="Nouvelle dépense"
        size="sm"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleAddExpense} className="space-y-3.5">
          {activeRegister && (
            <div className="rounded-xl bg-blue-50 border border-blue-200 px-3 py-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-[#071F49]">Solde actuel en caisse :</span>
              <span className="font-extrabold text-[#0875F9] tabular-nums">
                {formatCurrency(activeRegister.current_balance, currency)}
              </span>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Catégorie <RequiredMark />
            </label>
            <select
              required
              value={expDraft.form.category}
              onChange={(e) => updateExpForm({ category: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="Loyer & Charges">Loyer &amp; Charges</option>
              <option value="Énergie & Internet">Énergie &amp; Internet</option>
              <option value="Fournitures & Emballages">Fournitures &amp; Emballages</option>
              <option value="Salaires & Primes">Salaires &amp; Primes</option>
              <option value="Transport & Livraison">Transport &amp; Livraison</option>
              <option value="Autres dépenses">Autres dépenses</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Montant ({currency}) <RequiredMark />
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={expDraft.form.amount}
                onChange={(e) => updateExpForm({ amount: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Date <RequiredMark />
              </label>
              <input
                type="date"
                required
                value={expDraft.form.expense_date}
                onChange={(e) => updateExpForm({ expense_date: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Description <RequiredMark />
            </label>
            <input
              type="text"
              required
              placeholder="Ex : Facture électricité ou emballages"
              value={expDraft.form.description}
              onChange={(e) => updateExpForm({ description: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          {expError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {expError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setExpError(null);
                clearDraft('expense');
              }}
              title="Fermer sans enregistrer la dépense"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Fermer
            </button>
            <button
              type="submit"
              title="Enregistrer la dépense dans la trésorerie"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              Enregistrer
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
