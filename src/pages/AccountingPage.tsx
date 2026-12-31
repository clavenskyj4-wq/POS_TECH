import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import {
  BadgeEuro,
  Landmark,
  Plus,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Modal } from '../components/common/Modal';
import { getSupabaseClient } from '../database/supabaseClient';
import { formatCurrency, formatDate, generateUuid } from '../utils/formatters';
import { validateAccountingBalance } from '../utils/accounting';
import { accountBalance } from '../utils/accounting';
import type {
  AccountingAccount,
  AccountingEntry,
  AccountingFiscalYear,
  AccountingJournal,
  AccountingEntryLine,
  AccountingFixedAsset,
} from '../types/database';

const ACCOUNT_TYPE_LABELS: Record<AccountingAccount['account_type'], string> = {
  asset: 'Actif',
  liability: 'Passif',
  equity: 'Capitaux propres',
  income: 'Produits',
  expense: 'Charges',
};

interface ManualLine {
  accountId: string;
  debit: string;
  credit: string;
  description: string;
}

export const AccountingPage: React.FC = () => {
  const { activeTenant, activeTenantId, settings } = useTenant();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();
  const currency = settings?.currency || 'HTG';
  const [accounts, setAccounts] = useState<AccountingAccount[]>([]);
  const [entries, setEntries] = useState<AccountingEntry[]>([]);
  const [lines, setLines] = useState<AccountingEntryLine[]>([]);
  const [journals, setJournals] = useState<AccountingJournal[]>([]);
  const [fiscalYears, setFiscalYears] = useState<AccountingFiscalYear[]>([]);
  const [fixedAssets, setFixedAssets] = useState<AccountingFixedAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [assetOpen, setAssetOpen] = useState(false);
  const [assetForm, setAssetForm] = useState({
    code: '',
    name: '',
    category: 'Équipement',
    acquisitionDate: new Date().toISOString().slice(0, 10),
    cost: '',
    residualValue: '0',
    lifeMonths: '60',
  });
  const [entryDate, setEntryDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [entryDescription, setEntryDescription] = useState('');
  const [selectedJournalId, setSelectedJournalId] = useState('');
  const [manualLines, setManualLines] = useState<ManualLine[]>([
    { accountId: '', debit: '', credit: '', description: '' },
    { accountId: '', debit: '', credit: '', description: '' },
  ]);
  const [saving, setSaving] = useState(false);

  const supabase = getSupabaseClient();

  const loadAccounting = async () => {
    if (!supabase || !activeTenantId) return;
    setLoading(true);
    try {
      const [accountsRes, entriesRes, journalsRes, yearsRes, assetsRes] = await Promise.all([
        supabase.from('accounting_accounts').select('*').eq('tenant_id', activeTenantId).order('code'),
        supabase.from('accounting_entries').select('*').eq('tenant_id', activeTenantId).order('entry_date', { ascending: false }).limit(100),
        supabase.from('accounting_journals').select('*').eq('tenant_id', activeTenantId).order('code'),
        supabase.from('accounting_fiscal_years').select('*').eq('tenant_id', activeTenantId).order('start_date', { ascending: false }),
        supabase.from('accounting_fixed_assets').select('*').eq('tenant_id', activeTenantId).order('acquisition_date', { ascending: false }),
      ]);
      if (accountsRes.error) throw accountsRes.error;
      if (entriesRes.error) throw entriesRes.error;
      if (journalsRes.error) throw journalsRes.error;
      if (yearsRes.error) throw yearsRes.error;
      if (assetsRes.error) throw assetsRes.error;
      setAccounts((accountsRes.data || []) as AccountingAccount[]);
      setEntries((entriesRes.data || []) as AccountingEntry[]);
      setJournals((journalsRes.data || []) as AccountingJournal[]);
      setFiscalYears((yearsRes.data || []) as AccountingFiscalYear[]);
      setFixedAssets((assetsRes.data || []) as AccountingFixedAsset[]);
      const entryIds = ((entriesRes.data || []) as AccountingEntry[]).map((entry) => entry.id);
      if (entryIds.length > 0) {
        const linesRes = await supabase
          .from('accounting_entry_lines')
          .select('*')
          .in('entry_id', entryIds);
        if (linesRes.error) throw linesRes.error;
        setLines((linesRes.data || []) as AccountingEntryLine[]);
      } else {
        setLines([]);
      }
    } catch (error) {
      showToast('Comptabilité indisponible', error instanceof Error ? error.message : 'Chargement impossible.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAccounting();
  }, [activeTenantId, supabase]);

  const initializeAccounting = async () => {
    if (!supabase || !activeTenantId) return;
    setLoading(true);
    try {
      const { error } = await supabase.rpc('initialize_accounting_for_tenant', {
        p_tenant_id: activeTenantId,
      });
      if (error) throw error;
      await loadAccounting();
      showToast('Comptabilité initialisée', 'Plan comptable et journaux créés pour cette entreprise.', 'success');
    } catch (error) {
      showToast('Initialisation impossible', error instanceof Error ? error.message : 'Erreur Supabase.', 'error');
      setLoading(false);
    }
  };

  const closeFiscalYear = async () => {
    const year = fiscalYears.find((item) => item.status === 'open');
    if (!supabase || !year) return;
    setLoading(true);
    try {
      const { error } = await supabase.rpc('close_accounting_fiscal_year', { p_year_id: year.id });
      if (error) throw error;
      await loadAccounting();
      showToast('Exercice clôturé', `${year.name} est désormais fermé aux nouvelles écritures.`, 'success');
    } catch (error) {
      showToast('Clôture refusée', error instanceof Error ? error.message : 'Vérifiez les écritures brouillon.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const totals = useMemo(() => {
    const validated = entries.filter((entry) => entry.status === 'validated');
    const debit = lines
      .filter((line) => validated.some((entry) => entry.id === line.entry_id))
      .reduce((sum, line) => sum + line.debit_base, 0);
    const credit = lines
      .filter((line) => validated.some((entry) => entry.id === line.entry_id))
      .reduce((sum, line) => sum + line.credit_base, 0);
    return {
      validatedCount: validated.length,
      draftCount: entries.filter((entry) => entry.status === 'draft').length,
      debit,
      credit,
    };
  }, [entries, lines]);

  const accountBalances = useMemo(
    () =>
      accounts.map((account) => {
        const related = lines.filter((line) => line.account_id === account.id);
        const debit = related.reduce((sum, line) => sum + line.debit_base, 0);
        const credit = related.reduce((sum, line) => sum + line.credit_base, 0);
        return {
          account,
          debit,
          credit,
          balance: accountBalance(account.normal_balance, debit, credit),
        };
      }),
    [accounts, lines]
  );

  const financialTotals = useMemo(() => {
    const forType = (type: AccountingAccount['account_type']) =>
      accountBalances
        .filter(({ account }) => account.account_type === type)
        .reduce((sum, item) => sum + item.balance, 0);
    const income = forType('income');
    const expenses = forType('expense');
    return {
      assets: forType('asset'),
      liabilities: forType('liability'),
      equity: forType('equity'),
      income,
      expenses,
      netResult: income - expenses,
    };
  }, [accountBalances]);

  const updateManualLine = (index: number, patch: Partial<ManualLine>) => {
    setManualLines((current) =>
      current.map((line, lineIndex) => (lineIndex === index ? { ...line, ...patch } : line))
    );
  };

  const exportLedgerCsv = () => {
    const accountById = new Map(accounts.map((account) => [account.id, account]));
    const entryById = new Map(entries.map((entry) => [entry.id, entry]));
    const rows = lines.map((line) => {
      const account = accountById.get(line.account_id);
      const entry = entryById.get(line.entry_id);
      return [
        entry?.entry_date || '',
        entry?.entry_number || '',
        entry?.description || '',
        account?.code || '',
        account?.name || '',
        line.debit_base,
        line.credit_base,
        entry?.status || '',
      ];
    });
    const escapeCsv = (value: string | number) =>
      `"${String(value).replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
    const csv = [
      ['Date', 'Pièce', 'Libellé', 'Compte', 'Intitulé', 'Débit', 'Crédit', 'Statut'],
      ...rows,
    ].map((row) => row.map(escapeCsv).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `grand-livre-${activeTenant?.slug || 'tenant'}-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const exportFinancialStatements = (format: 'excel' | 'pdf') => {
    const statementRows = [
      ['État', 'Montant'],
      ['Actif net', financialTotals.assets],
      ['Passif', financialTotals.liabilities],
      ['Capitaux propres', financialTotals.equity],
      ['Produits', financialTotals.income],
      ['Charges', financialTotals.expenses],
      ['Résultat comptable', financialTotals.netResult],
    ];
    const balanceRows = [
      ['Compte', 'Intitulé', 'Débit', 'Crédit', 'Solde'],
      ...accountBalances.map(({ account, debit, credit, balance }) => [
        account.code,
        account.name,
        debit,
        credit,
        balance,
      ]),
    ];

    if (format === 'excel') {
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(statementRows), 'États financiers');
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(balanceRows), 'Balance générale');
      XLSX.writeFile(workbook, `comptabilite-${activeTenant?.slug || 'tenant'}-${new Date().toISOString().slice(0, 10)}.xlsx`);
      return;
    }

    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    doc.setFillColor(7,31,73);
    doc.rect(0,0,210,28,'F');
    doc.setTextColor(255,255,255);
    doc.setFont('helvetica','bold');
    doc.setFontSize(16);
    doc.text('État financier comptable',14,18);
    doc.setTextColor(7,31,73);
    doc.setFontSize(11);
    let y = 40;
    statementRows.slice(1).forEach(([label, value]) => {
      doc.setFont('helvetica','normal');
      doc.text(String(label),14,y);
      doc.setFont('helvetica','bold');
      doc.text(formatCurrency(Number(value), currency),196,y,{align:'right'});
      y += 9;
    });
    doc.save(`comptabilite-${activeTenant?.slug || 'tenant'}-${new Date().toISOString().slice(0, 10)}.pdf`);
  };

  const saveManualEntry = async (validate: boolean) => {
    if (!supabase || !activeTenant || !user) return;
    const fiscalYear = fiscalYears.find((year) => year.status === 'open');
    const journalId = selectedJournalId || journals[0]?.id;
    if (!fiscalYear || !journalId) {
      showToast('Configuration requise', 'Initialisez la comptabilité et choisissez un journal.', 'warning');
      return;
    }
    const prepared = manualLines
      .filter((line) => line.accountId)
      .map((line) => ({
        accountId: line.accountId,
        debit: Math.max(0, parseFloat(line.debit) || 0),
        credit: Math.max(0, parseFloat(line.credit) || 0),
        description: line.description.trim(),
      }));
    if (prepared.length < 2 || prepared.some((line) => line.debit > 0 === (line.credit > 0))) {
      showToast('Écriture invalide', 'Chaque ligne doit avoir un débit ou un crédit, avec au moins deux lignes.', 'warning');
      return;
    }
    const balance = validateAccountingBalance(prepared);
    if (!balance.ok) {
      showToast('Écriture déséquilibrée', 'Le total débit doit être égal au total crédit.', 'error');
      return;
    }
    setSaving(true);
    try {
      const entryId = generateUuid();
      const entryNumber = `OD-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;
      const entryPayload = {
        id: entryId,
        tenant_id: activeTenantId,
        fiscal_year_id: fiscalYear.id,
        journal_id: journalId,
        entry_number: entryNumber,
        entry_date: entryDate,
        description: entryDescription.trim(),
        status: 'draft',
        source_module: 'manual',
        source_id: entryId,
        currency,
        exchange_rate: 1,
        created_by: user.id,
      };

      const { error: entryError } = await supabase.from('accounting_entries').insert(entryPayload);
      if (entryError) throw entryError;
      const linePayload = prepared.map((line) => ({
        id: generateUuid(),
        tenant_id: activeTenantId,
        entry_id: entryId,
        account_id: line.accountId,
        description: line.description || entryDescription.trim(),
        debit: line.debit,
        credit: line.credit,
        debit_base: line.debit,
        credit_base: line.credit,
      }));
      const { error: linesError } = await supabase.from('accounting_entry_lines').insert(linePayload);
      if (linesError) throw linesError;
      if (validate) {
        const { error: validateError } = await supabase.rpc('validate_accounting_entry', {
          p_entry_id: entryId,
        });
        if (validateError) throw validateError;
      }
      setCreateOpen(false);
      setEntryDescription('');
      setManualLines([
        { accountId: '', debit: '', credit: '', description: '' },
        { accountId: '', debit: '', credit: '', description: '' },
      ]);
      await loadAccounting();
      showToast(validate ? 'Écriture validée' : 'Écriture enregistrée', 'Les lignes comptables ont été enregistrées.', 'success');
    } catch (error) {
      showToast('Enregistrement impossible', error instanceof Error ? error.message : 'Erreur Supabase.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const saveFixedAsset = async () => {
    if (!supabase || !activeTenantId) return;
    const cost = parseFloat(assetForm.cost);
    const lifeMonths = parseInt(assetForm.lifeMonths, 10);
    if (!assetForm.code.trim() || !assetForm.name.trim() || !Number.isFinite(cost) || cost < 0 || !Number.isInteger(lifeMonths) || lifeMonths <= 0) {
      showToast('Immobilisation invalide', 'Vérifiez le code, le nom, le coût et la durée utile.', 'warning');
      return;
    }
    setSaving(true);
    try {
      const { error } = await supabase.from('accounting_fixed_assets').insert({
        tenant_id: activeTenantId,
        asset_code: assetForm.code.trim(),
        name: assetForm.name.trim(),
        category: assetForm.category.trim(),
        acquisition_date: assetForm.acquisitionDate,
        acquisition_cost: cost,
        residual_value: Math.max(0, parseFloat(assetForm.residualValue) || 0),
        useful_life_months: lifeMonths,
        accumulated_depreciation: 0,
        status: 'active',
      });
      if (error) throw error;
      setAssetOpen(false);
      setAssetForm({
        code: '',
        name: '',
        category: 'Équipement',
        acquisitionDate: new Date().toISOString().slice(0, 10),
        cost: '',
        residualValue: '0',
        lifeMonths: '60',
      });
      await loadAccounting();
      showToast('Immobilisation enregistrée', 'Le bien est maintenant suivi dans le module comptable.', 'success');
    } catch (error) {
      showToast('Enregistrement impossible', error instanceof Error ? error.message : 'Erreur Supabase.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Comptabilité professionnelle</h1>
          <p className="text-sm text-slate-500">Plan comptable, journaux, écritures équilibrées et états financiers.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {fiscalYears.some((year) => year.status === 'open') && hasPermission('accounting.write') && (
            <button
              type="button"
              onClick={() => void closeFiscalYear()}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-800"
            >
              <ShieldCheck className="h-4 w-4" /> Clôturer l’exercice
            </button>
          )}
          <button
            type="button"
            onClick={exportLedgerCsv}
            disabled={lines.length === 0}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-[#071F49] disabled:opacity-50"
          >
            <BadgeEuro className="h-4 w-4" /> Export grand livre
          </button>
          <button
            type="button"
            onClick={() => exportFinancialStatements('excel')}
            className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-800"
          >
            <BadgeEuro className="h-4 w-4" /> États Excel
          </button>
          <button
            type="button"
            onClick={() => exportFinancialStatements('pdf')}
            className="inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-800"
          >
            <BadgeEuro className="h-4 w-4" /> États PDF
          </button>
          <button
            type="button"
            onClick={() => void loadAccounting()}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-[#071F49]"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Actualiser
          </button>
          {accounts.length === 0 && hasPermission('accounting.write') && (
            <button
              type="button"
              onClick={() => void initializeAccounting()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#0875F9] px-3.5 py-2 text-xs font-bold text-white"
            >
              <Landmark className="h-4 w-4" /> Initialiser
            </button>
          )}
          {accounts.length > 0 && hasPermission('accounting.write') && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl bg-[#071F49] px-3.5 py-2 text-xs font-bold text-white"
            >
              <Plus className="h-4 w-4" /> Nouvelle écriture
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Écritures validées', value: totals.validatedCount, icon: ShieldCheck, color: 'text-emerald-600' },
          { label: 'Écritures brouillon', value: totals.draftCount, icon: Wallet, color: 'text-amber-600' },
          { label: 'Débit validé', value: formatCurrency(totals.debit, currency), icon: TrendingUp, color: 'text-[#0875F9]' },
          { label: 'Crédit validé', value: formatCurrency(totals.credit, currency), icon: TrendingDown, color: 'text-[#7042DB]' },
        ].map((card) => (
          <div key={card.label} className="rounded-2xl border border-slate-200/80 bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-500">{card.label}</span>
              <card.icon className={`h-4 w-4 ${card.color}`} />
            </div>
            <p className="mt-2 text-xl font-extrabold tabular-nums text-[#071F49]">{card.value}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {[
          { label: 'Actif net', value: financialTotals.assets, color: 'text-[#0875F9]' },
          { label: 'Passif', value: financialTotals.liabilities, color: 'text-amber-600' },
          { label: 'Capitaux propres', value: financialTotals.equity, color: 'text-[#7042DB]' },
          { label: 'Produits', value: financialTotals.income, color: 'text-emerald-600' },
          { label: 'Charges', value: financialTotals.expenses, color: 'text-red-600' },
          { label: 'Résultat comptable', value: financialTotals.netResult, color: financialTotals.netResult >= 0 ? 'text-emerald-600' : 'text-red-600' },
        ].map((card) => (
          <div key={card.label} className="rounded-2xl border border-slate-200/80 bg-white p-4">
            <p className="text-xs text-slate-500">{card.label}</p>
            <p className={`mt-2 text-xl font-extrabold tabular-nums ${card.color}`}>
              {formatCurrency(card.value, currency)}
            </p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <section className="rounded-2xl border border-slate-200/80 bg-white overflow-hidden">
          <header className="border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-extrabold text-[#071F49]">Plan comptable</h2>
          </header>
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 text-slate-500">
                <tr><th className="px-4 py-3 text-left">Compte</th><th className="px-4 py-3 text-left">Type</th><th className="px-4 py-3 text-right">Devise</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {accounts.map((account) => (
                  <tr key={account.id}>
                    <td className="px-4 py-3"><span className="font-mono font-bold text-[#071F49]">{account.code}</span> · {account.name}</td>
                    <td className="px-4 py-3">{ACCOUNT_TYPE_LABELS[account.account_type]}</td>
                    <td className="px-4 py-3 text-right">{account.currency}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <Modal isOpen={assetOpen} onClose={() => setAssetOpen(false)} title="Nouvelle immobilisation" size="md">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-slate-600">Code
              <input value={assetForm.code} onChange={(e) => setAssetForm((prev) => ({ ...prev, code: e.target.value }))} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
            </label>
            <label className="text-xs font-semibold text-slate-600">Nom
              <input value={assetForm.name} onChange={(e) => setAssetForm((prev) => ({ ...prev, name: e.target.value }))} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
            </label>
            <label className="text-xs font-semibold text-slate-600">Catégorie
              <input value={assetForm.category} onChange={(e) => setAssetForm((prev) => ({ ...prev, category: e.target.value }))} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
            </label>
            <label className="text-xs font-semibold text-slate-600">Date d’acquisition
              <input type="date" value={assetForm.acquisitionDate} onChange={(e) => setAssetForm((prev) => ({ ...prev, acquisitionDate: e.target.value }))} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
            </label>
            <label className="text-xs font-semibold text-slate-600">Coût ({currency})
              <input type="number" min="0" step="0.01" value={assetForm.cost} onChange={(e) => setAssetForm((prev) => ({ ...prev, cost: e.target.value }))} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
            </label>
            <label className="text-xs font-semibold text-slate-600">Valeur résiduelle
              <input type="number" min="0" step="0.01" value={assetForm.residualValue} onChange={(e) => setAssetForm((prev) => ({ ...prev, residualValue: e.target.value }))} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
            </label>
            <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Durée utile (mois)
              <input type="number" min="1" step="1" value={assetForm.lifeMonths} onChange={(e) => setAssetForm((prev) => ({ ...prev, lifeMonths: e.target.value }))} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
            </label>
            <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAssetOpen(false)} className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold">Annuler</button>
              <button type="button" onClick={() => void saveFixedAsset()} disabled={saving} className="rounded-xl bg-[#0875F9] px-4 py-2 text-xs font-bold text-white">Enregistrer</button>
            </div>
          </div>
        </Modal>

        <section className="rounded-2xl border border-slate-200/80 bg-white overflow-hidden">
          <header className="border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-extrabold text-[#071F49]">Dernières écritures</h2>
          </header>
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 text-slate-500">
                <tr><th className="px-4 py-3 text-left">Date</th><th className="px-4 py-3 text-left">Référence</th><th className="px-4 py-3 text-left">Libellé</th><th className="px-4 py-3 text-right">Statut</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <td className="px-4 py-3">{formatDate(entry.entry_date)}</td>
                    <td className="px-4 py-3 font-mono font-bold">{entry.entry_number}</td>
                    <td className="px-4 py-3">{entry.description}</td>
                    <td className="px-4 py-3 text-right">{entry.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="rounded-2xl border border-slate-200/80 bg-white overflow-hidden">
        <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-extrabold text-[#071F49]">Immobilisations et amortissements</h2>
            <p className="text-[11px] text-slate-500">Suivi du coût d’acquisition, des durées et de l’amortissement cumulé.</p>
          </div>
          <div className="flex items-center gap-2">
            {hasPermission('accounting.write') && (
              <button type="button" onClick={() => setAssetOpen(true)} className="rounded-lg bg-[#0875F9] px-3 py-1.5 text-[11px] font-bold text-white">
                Ajouter
              </button>
            )}
            <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-600">
              {fixedAssets.length} actif(s)
            </span>
          </div>
        </header>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-3 text-left">Code</th>
                <th className="px-4 py-3 text-left">Immobilisation</th>
                <th className="px-4 py-3 text-left">Acquisition</th>
                <th className="px-4 py-3 text-right">Coût</th>
                <th className="px-4 py-3 text-right">Durée</th>
                <th className="px-4 py-3 text-right">Amorti</th>
                <th className="px-4 py-3 text-right">Statut</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {fixedAssets.length === 0 ? (
                <tr><td colSpan={7} className="px-4 py-10 text-center text-slate-400">Aucune immobilisation enregistrée.</td></tr>
              ) : fixedAssets.map((asset) => (
                <tr key={asset.id}>
                  <td className="px-4 py-3 font-mono font-bold text-[#071F49]">{asset.asset_code}</td>
                  <td className="px-4 py-3"><span className="font-semibold">{asset.name}</span><span className="block text-[10px] text-slate-400">{asset.category}</span></td>
                  <td className="px-4 py-3">{formatDate(asset.acquisition_date)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatCurrency(asset.acquisition_cost, currency)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{asset.useful_life_months} mois</td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatCurrency(asset.accumulated_depreciation, currency)}</td>
                  <td className="px-4 py-3 text-right">{asset.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200/80 bg-white overflow-hidden">
        <header className="border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-extrabold text-[#071F49]">Balance générale par compte</h2>
        </header>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-3 text-left">Compte</th>
                <th className="px-4 py-3 text-right">Débit</th>
                <th className="px-4 py-3 text-right">Crédit</th>
                <th className="px-4 py-3 text-right">Solde</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accountBalances.map(({ account, debit, credit, balance }) => (
                <tr key={account.id}>
                  <td className="px-4 py-3 font-semibold text-[#071F49]">{account.code} · {account.name}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatCurrency(debit, currency)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatCurrency(credit, currency)}</td>
                  <td className="px-4 py-3 text-right font-bold tabular-nums">{formatCurrency(balance, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Modal isOpen={createOpen} onClose={() => setCreateOpen(false)} title="Nouvelle écriture comptable" size="lg">
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-slate-600">
              Date
              <input type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
            </label>
            <label className="text-xs font-semibold text-slate-600">
              Journal
              <select value={selectedJournalId} onChange={(e) => setSelectedJournalId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2">
                {journals.map((journal) => <option key={journal.id} value={journal.id}>{journal.code} · {journal.name}</option>)}
              </select>
            </label>
          </div>
          <label className="block text-xs font-semibold text-slate-600">
            Libellé
            <input value={entryDescription} onChange={(e) => setEntryDescription(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2" />
          </label>
          <div className="space-y-2">
            {manualLines.map((line, index) => (
              <div key={index} className="grid grid-cols-1 sm:grid-cols-[1.6fr_1fr_1fr_1fr] gap-2">
                <select value={line.accountId} onChange={(e) => updateManualLine(index, { accountId: e.target.value })} className="rounded-xl border border-slate-300 px-2 py-2 text-xs">
                  <option value="">Compte</option>
                  {accounts.map((account) => <option key={account.id} value={account.id}>{account.code} · {account.name}</option>)}
                </select>
                <input type="number" min="0" step="0.01" placeholder="Débit" value={line.debit} onChange={(e) => updateManualLine(index, { debit: e.target.value })} className="rounded-xl border border-slate-300 px-2 py-2 text-xs" />
                <input type="number" min="0" step="0.01" placeholder="Crédit" value={line.credit} onChange={(e) => updateManualLine(index, { credit: e.target.value })} className="rounded-xl border border-slate-300 px-2 py-2 text-xs" />
                <input placeholder="Description" value={line.description} onChange={(e) => updateManualLine(index, { description: e.target.value })} className="rounded-xl border border-slate-300 px-2 py-2 text-xs" />
              </div>
            ))}
            <button type="button" onClick={() => setManualLines((current) => [...current, { accountId: '', debit: '', credit: '', description: '' }])} className="text-xs font-bold text-[#0875F9]">+ Ajouter une ligne</button>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => void saveManualEntry(false)} disabled={saving} className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold">Brouillon</button>
            <button type="button" onClick={() => void saveManualEntry(true)} disabled={saving} className="rounded-xl bg-[#0875F9] px-4 py-2 text-xs font-bold text-white">Valider</button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
