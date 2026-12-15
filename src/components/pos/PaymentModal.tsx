import React, { useEffect, useState } from 'react';
import {
  Banknote,
  CreditCard,
  Smartphone,
  Split,
  CheckCircle2,
  AlertCircle,
  BookOpenCheck,
  Lock,
  Coins,
  ArrowLeftRight,
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { RequiredMark, validateFormRequiredFields } from '../../utils/formValidation';
import { formatCurrency } from '../../utils/formatters';
import type { SinglePaymentMethod } from '../../types/database';
import type { CheckoutPaymentLine } from '../../services/posService';

interface PaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  total: number;
  currency: string;
  exchangeRates?: Record<string, number>;
  allowPartial: boolean;
  customerId?: string;
  customerName?: string;
  creditAuthorized?: boolean;
  storeCreditAvailable?: number;
  onConfirm: (payments: CheckoutPaymentLine[], notes?: string) => Promise<void>;
}

export const PaymentModal: React.FC<PaymentModalProps> = ({
  isOpen,
  onClose,
  total,
  currency,
  exchangeRates,
  allowPartial,
  customerId,
  customerName,
  creditAuthorized = false,
  storeCreditAvailable = 0,
  onConfirm,
}) => {
  const [mode, setMode] = useState<'cash' | 'card' | 'mobile_money' | 'credit' | 'store_credit' | 'mixed'>('cash');
  const [cashCurrency, setCashCurrency] = useState<string>(currency);
  const [cashAmount, setCashAmount] = useState<string>(total.toFixed(2));
  const [cardAmount, setCardAmount] = useState<string>('0');
  const [mobileAmount, setMobileAmount] = useState<string>('0');
  const [creditAmount, setCreditAmount] = useState<string>('0');
  const [storeCreditAmount, setStoreCreditAmount] = useState<string>('0');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const foreignRates = Object.entries(exchangeRates || {}).filter(
    ([code, rate]) => code !== currency && Number.isFinite(rate) && rate > 0
  );
  const activeCashRate =
    cashCurrency !== currency && exchangeRates?.[cashCurrency]
      ? Number(exchangeRates[cashCurrency])
      : 1;

  const canUseCredit = Boolean(customerId && creditAuthorized);
  const canUseStoreCredit = Boolean(customerId && storeCreditAvailable > 0);

  useEffect(() => {
    if (isOpen) {
      setMode('cash');
      setCashCurrency(currency);
      setCashAmount(total.toFixed(2));
      setCardAmount('0');
      setMobileAmount('0');
      setCreditAmount('0');
      setStoreCreditAmount('0');
      setReference('');
      setNotes('');
      setError(null);
    }
  }, [isOpen, total, currency]);

  const selectSingleMode = (m: SinglePaymentMethod) => {
    setError(null);
    if (m === 'credit' && !canUseCredit) {
      setError(
        !customerId
          ? 'Le paiement à crédit est réservé aux clients enregistrés et autorisés. Sélectionnez d’abord un client autorisé.'
          : `Le client « ${customerName || ''} » n’est pas autorisé à acheter à crédit. Activez son autorisation dans le module Clients.`
      );
      return;
    }
    if (m === 'store_credit' && !canUseStoreCredit) {
      setError(
        !customerId
          ? 'Sélectionnez un client enregistré disposant d’un avoir pour utiliser ce mode.'
          : 'Ce client ne dispose d’aucun avoir disponible.'
      );
      return;
    }
    setMode(m);
    setCashAmount(m === 'cash' ? total.toFixed(2) : '0');
    setCardAmount(m === 'card' ? total.toFixed(2) : '0');
    setMobileAmount(m === 'mobile_money' ? total.toFixed(2) : '0');
    setCreditAmount(m === 'credit' ? total.toFixed(2) : '0');
    setStoreCreditAmount(
      m === 'store_credit' ? Math.min(total, storeCreditAvailable).toFixed(2) : '0'
    );
  };

  const parsedCash = parseFloat(cashAmount) || 0;
  const parsedCashPrimary =
    mode === 'cash' && cashCurrency !== currency
      ? Math.round(parsedCash * activeCashRate * 100) / 100
      : parsedCash;
  const parsedCard = parseFloat(cardAmount) || 0;
  const parsedMobile = parseFloat(mobileAmount) || 0;
  const parsedCredit = parseFloat(creditAmount) || 0;
  const parsedStoreCredit = parseFloat(storeCreditAmount) || 0;

  const cashLikeEntered =
    mode === 'cash'
      ? parsedCashPrimary
      : mode === 'card'
        ? parsedCard
        : mode === 'mobile_money'
          ? parsedMobile
          : mode === 'credit' || mode === 'store_credit'
            ? 0
            : parsedCash + parsedCard + parsedMobile;

  const storeCreditEntered =
    mode === 'store_credit' ? parsedStoreCredit : mode === 'mixed' ? parsedStoreCredit : 0;

  const creditEntered =
    mode === 'credit' ? parsedCredit : mode === 'mixed' ? parsedCredit : 0;

  const paidOrAvoir = cashLikeEntered + storeCreditEntered;
  const totalCovered = paidOrAvoir + creditEntered;
  const cashDueAfterAvoir = Math.max(0, Math.round((total - storeCreditEntered) * 100) / 100);
  const changeDue = Math.max(0, Math.round((cashLikeEntered - cashDueAfterAvoir) * 100) / 100);
  const remainingDue = Math.max(0, Math.round((total - paidOrAvoir) * 100) / 100);

  const quickBills = [
    Math.ceil(total),
    Math.ceil(total / 5) * 5,
    Math.ceil(total / 10) * 10,
    Math.ceil(total / 20) * 20,
    50,
    100,
  ]
    .filter((v, idx, arr) => v >= total && arr.indexOf(v) === idx)
    .slice(0, 4);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setError(reqErr);
      return;
    }

    if ((mode === 'credit' || (mode === 'mixed' && parsedCredit > 0)) && !canUseCredit) {
      setError(
        !customerId
          ? 'Sélectionnez un client autorisé au crédit pour enregistrer un achat à crédit.'
          : 'Ce client n’est pas autorisé à acheter à crédit.'
      );
      return;
    }

    if ((mode === 'store_credit' || (mode === 'mixed' && parsedStoreCredit > 0)) && !canUseStoreCredit) {
      setError('Ce client ne dispose d’aucun avoir disponible.');
      return;
    }
    if (storeCreditEntered > storeCreditAvailable + 0.001) {
      setError(
        `Le montant d’avoir saisi dépasse le solde disponible (${formatCurrency(storeCreditAvailable, currency)}).`
      );
      return;
    }

    if (!allowPartial && totalCovered + 0.001 < total) {
      setError('Le montant reçu / couvert est inférieur au total à payer.');
      return;
    }
    if (totalCovered <= 0 && total > 0) {
      setError('Veuillez saisir un montant valide supérieur à 0.');
      return;
    }

    const lines: CheckoutPaymentLine[] = [];
    if (mode === 'cash') {
      const fxRef =
        cashCurrency !== currency
          ? `${parsedCash.toFixed(2)} ${cashCurrency} @ ${activeCashRate}`
          : undefined;
      lines.push({ method: 'cash', amount: parsedCashPrimary, reference: fxRef });
    } else if (mode === 'card') {
      lines.push({ method: 'card', amount: parsedCard, reference: reference || undefined });
    } else if (mode === 'mobile_money') {
      lines.push({ method: 'mobile_money', amount: parsedMobile, reference: reference || undefined });
    } else if (mode === 'credit') {
      lines.push({ method: 'credit', amount: parsedCredit, reference: reference || undefined });
    } else if (mode === 'store_credit') {
      lines.push({ method: 'store_credit', amount: parsedStoreCredit, reference: reference || undefined });
    } else {
      if (parsedCash > 0) lines.push({ method: 'cash', amount: parsedCash });
      if (parsedCard > 0) lines.push({ method: 'card', amount: parsedCard, reference: reference || undefined });
      if (parsedMobile > 0) lines.push({ method: 'mobile_money', amount: parsedMobile, reference: reference || undefined });
      if (parsedStoreCredit > 0) lines.push({ method: 'store_credit', amount: parsedStoreCredit, reference: reference || undefined });
      if (parsedCredit > 0) lines.push({ method: 'credit', amount: parsedCredit, reference: reference || undefined });
    }

    setSubmitting(true);
    try {
      await onConfirm(lines, notes || undefined);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors du règlement');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Encaissement & Paiement"
      subtitle={
        customerName
          ? `Client : ${customerName}${canUseCredit ? ' · Crédit autorisé' : ' · Comptant uniquement'}`
          : 'Client comptoir'
      }
      size="md"
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-5">
        <div className="rounded-xl bg-[#071F49] text-white p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-blue-200">Total à encaisser</p>
            <p className="text-2xl font-extrabold tabular-nums mt-0.5">{formatCurrency(total, currency)}</p>
          </div>
          <div className="text-right">
            {mode === 'credit' ? (
              <>
                <p className="text-xs text-sky-300">Porté au crédit client</p>
                <p className="text-xl font-bold text-[#38BDF8] tabular-nums">
                  {formatCurrency(creditEntered, currency)}
                </p>
              </>
            ) : changeDue > 0 ? (
              <>
                <p className="text-xs text-emerald-300">Monnaie à rendre</p>
                <p className="text-xl font-bold text-[#10B981] tabular-nums">{formatCurrency(changeDue, currency)}</p>
              </>
            ) : remainingDue > 0 ? (
              <>
                <p className="text-xs text-amber-300">
                  {creditEntered > 0 ? 'Part à crédit client' : 'Reste dû (partiel)'}
                </p>
                <p className="text-xl font-bold text-[#F59E0B] tabular-nums">{formatCurrency(remainingDue, currency)}</p>
              </>
            ) : (
              <>
                <p className="text-xs text-blue-200">Solde</p>
                <p className="text-sm font-semibold text-emerald-300">Compte exact</p>
              </>
            )}
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-2">Mode de paiement</label>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {[
              { id: 'cash', label: 'Espèces', icon: Banknote },
              { id: 'card', label: 'Carte', icon: CreditCard },
              { id: 'mobile_money', label: 'Mobile', icon: Smartphone },
              { id: 'store_credit', label: 'Avoir', icon: Coins },
              { id: 'credit', label: 'Crédit', icon: BookOpenCheck },
              { id: 'mixed', label: 'Mixte', icon: Split },
            ].map((item) => {
              const Icon = item.icon;
              const active = mode === item.id;
              const isCreditLocked = item.id === 'credit' && !canUseCredit;
              const isAvoirLocked = item.id === 'store_credit' && !canUseStoreCredit;
              const isLocked = isCreditLocked || isAvoirLocked;
              return (
                <button
                  type="button"
                  key={item.id}
                  title={
                    isCreditLocked
                      ? !customerId
                        ? 'Sélectionnez d’abord un client autorisé au crédit'
                        : 'Ce client n’est pas autorisé à acheter à crédit'
                      : isAvoirLocked
                        ? 'Ce client ne dispose d’aucun avoir actif'
                        : `Régler par ${item.label}`
                  }
                  onClick={() =>
                    item.id === 'mixed'
                      ? (setError(null), setMode('mixed'))
                      : selectSingleMode(item.id as SinglePaymentMethod)
                  }
                  className={`relative flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl border text-xs font-semibold transition-all ${
                    active
                      ? 'bg-[#0875F9] text-white border-[#0875F9] shadow-sm'
                      : isLocked
                        ? 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100'
                        : 'bg-white text-[#071F49] border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {isLocked && <Lock className="w-3 h-3 absolute top-1.5 right-1.5 text-slate-400" />}
                  <Icon className="w-4 h-4" />
                  <span className="whitespace-nowrap">{item.label}</span>
                </button>
              );
            })}
          </div>
          {canUseStoreCredit && (
            <p className="mt-2 text-[11px] font-semibold text-[#0875F9]">
              Avoir disponible pour {customerName} : {formatCurrency(storeCreditAvailable, currency)}
            </p>
          )}
          {!canUseCredit && (
            <p className="mt-1.5 text-[11px] text-slate-500">
              {!customerId
                ? 'Info : Le mode Crédit est activé uniquement lorsqu’un client autorisé au crédit est sélectionné.'
                : `Info : ${customerName} n’est pas autorisé à acheter à crédit (modifiable dans Clients).`}
            </p>
          )}
        </div>

        {mode === 'cash' && (
          <div className="space-y-3">
            {foreignRates.length > 0 && (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1 font-bold text-[#071F49]">
                    <ArrowLeftRight className="w-3.5 h-3.5 text-[#0875F9]" />
                    Devise d&apos;encaissement espèces
                  </span>
                  {cashCurrency !== currency && (
                    <span className="font-semibold text-[#0875F9] tabular-nums">
                      1 {cashCurrency} = {activeCashRate} {currency}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCashCurrency(currency);
                      setCashAmount(total.toFixed(2));
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                      cashCurrency === currency
                        ? 'bg-[#0875F9] text-white border-[#0875F9]'
                        : 'bg-white text-[#071F49] border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {currency} (Principal)
                  </button>
                  {foreignRates.map(([fxCode, fxRate]) => (
                    <button
                      type="button"
                      key={fxCode}
                      onClick={() => {
                        setCashCurrency(fxCode);
                        const eq = Math.ceil((total / fxRate) * 100) / 100;
                        setCashAmount(eq.toFixed(2));
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors tabular-nums ${
                        cashCurrency === fxCode
                          ? 'bg-[#0875F9] text-white border-[#0875F9]'
                          : 'bg-white text-[#071F49] border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {fxCode} ({fxRate})
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Montant reçu en espèces ({cashCurrency}) <RequiredMark />
              </label>
              <input
                type="number"
                required
                step="0.01"
                min="0"
                value={cashAmount}
                onChange={(e) => setCashAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-base font-bold text-[#071F49] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                autoFocus
              />
              {cashCurrency !== currency && (
                <p className="mt-1.5 text-xs font-bold text-[#0875F9] tabular-nums">
                  Équivalent converti : {formatCurrency(parsedCashPrimary, currency)} (Monnaie rendue en {currency})
                </p>
              )}
            </div>
            {cashCurrency === currency && quickBills.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {quickBills.map((val) => (
                  <button
                    type="button"
                    key={val}
                    title={`Définir le montant reçu à ${formatCurrency(val, currency)}`}
                    onClick={() => setCashAmount(val.toFixed(2))}
                    className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-blue-50 text-xs font-semibold text-[#071F49] border border-slate-200 tabular-nums"
                  >
                    {formatCurrency(val, currency)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {mode === 'card' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Montant Carte Bancaire <RequiredMark />
              </label>
              <input
                type="number"
                required
                step="0.01"
                min="0"
                value={cardAmount}
                onChange={(e) => setCardAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">Référence TPE (optionnel)</label>
              <input
                type="text"
                placeholder="Ex : CB-49281"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
          </div>
        )}

        {mode === 'mobile_money' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Montant Mobile Money <RequiredMark />
              </label>
              <input
                type="number"
                required
                step="0.01"
                min="0"
                value={mobileAmount}
                onChange={(e) => setMobileAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">ID Transaction Mobile</label>
              <input
                type="text"
                placeholder="Ex : MM-88412"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
          </div>
        )}

        {mode === 'credit' && (
          <div className="space-y-3 rounded-xl bg-blue-50/70 border border-blue-200 p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[#071F49]">Client autorisé :</span>
              <span className="font-extrabold text-[#0875F9]">{customerName}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Montant porté à crédit <RequiredMark />
                </label>
                <input
                  type="number"
                  required
                  step="0.01"
                  min="0.01"
                  value={creditAmount}
                  onChange={(e) => setCreditAmount(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Référence / Bon (optionnel)</label>
                <input
                  type="text"
                  placeholder="Ex : BON-CRED-001"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
              </div>
            </div>
            <p className="text-[11px] text-slate-600">
              Ce montant sera ajouté au solde dû et tracé dans le Grand Livre du client. Aucun espèces n’entre en caisse immédiatement.
            </p>
          </div>
        )}

        {mode === 'store_credit' && (
          <div className="space-y-3 rounded-xl bg-blue-50/70 border border-blue-200 p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[#071F49]">Avoir client disponible :</span>
              <span className="font-extrabold text-[#0875F9] tabular-nums">
                {formatCurrency(storeCreditAvailable, currency)}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Montant déduit de l&apos;avoir <RequiredMark />
                </label>
                <input
                  type="number"
                  required
                  step="0.01"
                  min="0.01"
                  max={storeCreditAvailable}
                  value={storeCreditAmount}
                  onChange={(e) => setStoreCreditAmount(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Code Bon d&apos;avoir (optionnel)</label>
                <input
                  type="text"
                  placeholder="Ex : AVR-..."
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
              </div>
            </div>
          </div>
        )}

        {mode === 'mixed' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Espèces</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={cashAmount}
                onChange={(e) => setCashAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Carte Bancaire</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={cardAmount}
                onChange={(e) => setCardAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Mobile Money</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={mobileAmount}
                onChange={(e) => setMobileAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Avoir client {canUseStoreCredit ? `(max ${formatCurrency(storeCreditAvailable, currency)})` : '(indisponible)'}
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                max={storeCreditAvailable}
                disabled={!canUseStoreCredit}
                value={storeCreditAmount}
                onChange={(e) => setStoreCreditAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9] disabled:bg-slate-100 disabled:text-slate-400"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Crédit client {!canUseCredit && '(non autorisé)'}
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                disabled={!canUseCredit}
                value={creditAmount}
                onChange={(e) => setCreditAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0875F9] disabled:bg-slate-100 disabled:text-slate-400"
              />
            </div>
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Note de caisse (optionnel)</label>
          <input
            type="text"
            placeholder="Commentaire sur la transaction..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
          />
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-[#EF4444]">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            title="Annuler l'encaissement et revenir au panier"
            className="px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={submitting}
            title="Finaliser la vente et imprimer le ticket de caisse"
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-sm font-bold shadow-sm transition-colors disabled:opacity-50"
          >
            <CheckCircle2 className="w-4 h-4" />
            {submitting ? 'Validation...' : 'Valider et générer le ticket'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
