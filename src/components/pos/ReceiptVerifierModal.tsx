import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, QrCode, Search, ShieldCheck, XCircle } from 'lucide-react';
import { Modal } from '../common/Modal';
import { db } from '../../offline/dexieDb';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { verifyReceiptToken, type ReceiptVerificationResult } from '../../utils/receiptSecurity';

interface ReceiptVerifierModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialInput?: string;
}

export const ReceiptVerifierModal: React.FC<ReceiptVerifierModalProps> = ({
  isOpen,
  onClose,
  initialInput = '',
}) => {
  const [inputValue, setInputValue] = useState(initialInput);
  const [result, setResult] = useState<ReceiptVerificationResult | null>(null);
  const [dbMatch, setDbMatch] = useState<{
    found: boolean;
    kind?: string;
    ref?: string;
    amount?: string;
    date?: string;
    actor?: string;
  } | null>(null);
  const [checking, setChecking] = useState(false);

  const runVerification = async (raw: string) => {
    setChecking(true);
    try {
      const res = verifyReceiptToken(raw);
      setResult(res);

      const lookupRef = res.payload?.r || res.referenceQuery;
      if (lookupRef) {
        const cleanRef = lookupRef.trim().toUpperCase();
        const saleMatch = await db.sales
          .filter((s) => s.sale_number.toUpperCase() === cleanRef || s.id === res.payload?.t)
          .first();
        if (saleMatch) {
          setDbMatch({
            found: true,
            kind: 'Vente / Facture',
            ref: saleMatch.sale_number,
            amount: formatCurrency(saleMatch.total),
            date: formatDateTime(saleMatch.created_at),
            actor: saleMatch.cashier_name,
          });
          return;
        }
        const mmMatch = await db.mobileMoneyTransactions
          .filter((m) => m.reference.toUpperCase() === cleanRef)
          .first();
        if (mmMatch) {
          setDbMatch({
            found: true,
            kind: `Mobile Money (${mmMatch.provider.toUpperCase()})`,
            ref: mmMatch.reference,
            amount: formatCurrency(mmMatch.total_amount),
            date: formatDateTime(mmMatch.created_at),
            actor: mmMatch.cashier_name,
          });
          return;
        }
      }
      setDbMatch({ found: false });
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (isOpen && initialInput) {
      setInputValue(initialInput);
      runVerification(initialInput);
    } else if (isOpen && !initialInput) {
      setResult(null);
      setDbMatch(null);
    }
  }, [isOpen, initialInput]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runVerification(inputValue);
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Vérification d'Authenticité (QR Anti-Falsification)"
      subtitle="Contrôlez la signature cryptographique d'un reçu Ticket, A4, MonCash/NatCash ou Grand Livre."
      size="md"
    >
      <div className="space-y-4">
        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <QrCode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder="Collez le lien QR (?verify=...) ou saisissez FAC-..."
              className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
            />
          </div>
          <button
            type="submit"
            disabled={checking}
            title="Vérifier la signature et l'authenticité du document"
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold shrink-0"
          >
            <Search className="w-4 h-4" />
            {checking ? 'Contrôle...' : 'Vérifier'}
          </button>
        </form>

        {result && (
          <div
            className={`rounded-2xl border p-4 space-y-3 ${
              result.status === 'valid'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : result.status === 'tampered'
                  ? 'bg-red-50 border-red-300 text-red-950'
                  : result.status === 'manual_lookup' && dbMatch?.found
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-amber-50 border-amber-200 text-amber-950'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {result.status === 'valid' || (result.status === 'manual_lookup' && dbMatch?.found) ? (
                <CheckCircle2 className="w-5 h-5 text-[#10B981] shrink-0 mt-0.5" />
              ) : result.status === 'tampered' ? (
                <XCircle className="w-5 h-5 text-[#EF4444] shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
              )}
              <div className="space-y-1 text-xs">
                <p className="font-extrabold">
                  {result.status === 'valid'
                    ? 'DOCUMENT CERTIFIÉ AUTHENTIQUE'
                    : result.status === 'tampered'
                      ? 'ALERTE FALSIFICATION — SIGNATURE INVALIDE'
                      : result.status === 'manual_lookup' && dbMatch?.found
                        ? 'DOCUMENT RETROUVÉ EN BASE'
                        : 'VÉRIFICATION NON CONFIRMÉE'}
                </p>
                <p className="leading-relaxed">{result.message}</p>
              </div>
            </div>

            {result.payload && (
              <div className="rounded-xl bg-white border border-slate-300 p-3.5 grid grid-cols-2 gap-2.5 text-[13px]">
                <div>
                  <span className="text-xs font-semibold text-slate-700">N° Document :</span>
                  <p className="font-mono font-bold text-[#071F49]">{result.payload.r}</p>
                </div>
                <div>
                  <span className="text-xs font-semibold text-slate-700">Sceau Sécurité :</span>
                  <p className="font-mono font-bold text-[#044FC1]">{result.payload.s}</p>
                </div>
                <div>
                  <span className="text-xs font-semibold text-slate-700">Entreprise :</span>
                  <p className="font-bold text-[#071F49]">{result.payload.n}</p>
                </div>
                <div>
                  <span className="text-xs font-semibold text-slate-700">Montant certifié :</span>
                  <p className="font-extrabold text-[#071F49] tabular-nums">
                    {result.payload.m} {result.payload.c}
                  </p>
                </div>
                <div>
                  <span className="text-xs font-semibold text-slate-700">Date d&apos;émission :</span>
                  <p className="font-semibold text-slate-900">{formatDateTime(result.payload.dt)}</p>
                </div>
                <div>
                  <span className="text-xs font-semibold text-slate-700">Émis par :</span>
                  <p className="font-semibold text-slate-900">{result.payload.a}</p>
                </div>
              </div>
            )}

            {dbMatch && (
              <div className="pt-2 border-t border-black/10 text-[11px] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#0875F9] shrink-0" />
                {dbMatch.found ? (
                  <span>
                    Correspondance locale confirmée : <strong>{dbMatch.kind}</strong> ({dbMatch.ref} · {dbMatch.amount})
                  </span>
                ) : (
                  <span>
                    Aucune trace sur cet appareil (vérification effectuée par signature cryptographique du code QR).
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
