import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Mail,
  Send,
  AlertTriangle,
} from 'lucide-react';
import { Modal } from '../common/Modal';
import {
  buildGmailComposeUrl,
  buildMailtoUrl,
  getServerEmailStatus,
  retrySendEmailNotification,
} from '../../services/approvalEmailService';
import { formatDateTime } from '../../utils/formatters';
import type { EmailNotification } from '../../types/database';

interface EmailPreviewModalProps {
  emailRecord: EmailNotification | null;
  onClose: () => void;
  onUpdated?: (updated: EmailNotification) => void;
}

export const EmailPreviewModal: React.FC<EmailPreviewModalProps> = ({
  emailRecord,
  onClose,
  onUpdated,
}) => {
  const [sending, setSending] = useState(false);
  const [copiedMode, setCopiedMode] = useState<'text' | 'html' | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [serverStatus, setServerStatus] = useState<{
    configured: boolean;
    provider: string;
  } | null>(null);

  useEffect(() => {
    if (!emailRecord) return;
    setFeedback(null);
    getServerEmailStatus().then(setServerStatus);
  }, [emailRecord?.id]);

  if (!emailRecord) return null;

  const handleResend = async () => {
    setSending(true);
    setFeedback(null);
    try {
      const res = await retrySendEmailNotification(emailRecord);
      onUpdated?.(res.updated);
      if (res.delivered) {
        setFeedback(`E-mail envoyé avec succès à ${emailRecord.recipient_email}.`);
      } else if (!res.serverConfigured) {
        setFeedback(
          'Aucun relais SMTP / Resend configuré sur le serveur (.env). Utilisez le bouton « Ouvrir dans Gmail » ou configurez SMTP_HOST / SMTP_USER / SMTP_PASS ou RESEND_API_KEY.'
        );
      } else {
        setFeedback(res.updated.error_message || "Échec lors de l'envoi serveur.");
      }
    } finally {
      setSending(false);
    }
  };

  const handleCopy = async (mode: 'text' | 'html') => {
    try {
      await navigator.clipboard.writeText(
        mode === 'html' ? emailRecord.html_body : emailRecord.text_body
      );
      setCopiedMode(mode);
      setTimeout(() => setCopiedMode(null), 2200);
    } catch {
      // ignore clipboard errors
    }
  };

  const gmailUrl = buildGmailComposeUrl(
    emailRecord.recipient_email,
    emailRecord.subject,
    emailRecord.text_body
  );
  const mailtoUrl = buildMailtoUrl(
    emailRecord.recipient_email,
    emailRecord.subject,
    emailRecord.text_body
  );

  return (
    <Modal
      isOpen={Boolean(emailRecord)}
      onClose={onClose}
      title="Aperçu & Envoi de l'e-mail professionnel"
      size="lg"
    >
      <div className="space-y-4">
        {/* Email Header Metadata */}
        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4 text-[#0866E9]" />
              <span className="font-bold text-[#071F49]">Destinataire :</span>
              <span className="font-semibold text-slate-700">{emailRecord.recipient_email}</span>
            </div>

            {emailRecord.status === 'sent' ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-[#047857] border border-emerald-200 font-bold text-[11px]">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Envoyé{emailRecord.provider ? ` (${emailRecord.provider.toUpperCase()})` : ''}
              </span>
            ) : emailRecord.status === 'failed' ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 text-[#EF4444] border border-red-200 font-bold text-[11px]">
                <AlertTriangle className="w-3.5 h-3.5" />
                Erreur d&apos;envoi
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 text-[#B45309] border border-amber-200 font-bold text-[11px]">
                <Clock className="w-3.5 h-3.5" />
                Prêt / En file d&apos;envoi
              </span>
            )}
          </div>

          <p>
            <span className="font-bold text-[#071F49]">Objet :</span>{' '}
            <span className="text-slate-700 font-semibold">{emailRecord.subject}</span>
          </p>
          <p className="text-[11px] text-slate-500">
            Généré le {formatDateTime(emailRecord.created_at)}
            {emailRecord.sent_at ? ` · Expédié le ${formatDateTime(emailRecord.sent_at)}` : ''}
          </p>

          {emailRecord.error_message && (
            <p className="text-[11px] text-red-600 bg-red-50 border border-red-100 rounded-lg px-2.5 py-1.5">
              Détail serveur : {emailRecord.error_message}
            </p>
          )}
        </div>

        {serverStatus && !serverStatus.configured && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900">
            <strong>Envoi automatique par serveur :</strong> configurez{' '}
            <code className="font-mono bg-white px-1 py-0.5 rounded">SMTP_HOST</code>,{' '}
            <code className="font-mono bg-white px-1 py-0.5 rounded">SMTP_USER</code> et{' '}
            <code className="font-mono bg-white px-1 py-0.5 rounded">SMTP_PASS</code> (ou{' '}
            <code className="font-mono bg-white px-1 py-0.5 rounded">RESEND_API_KEY</code>) dans votre{' '}
            <code className="font-mono bg-white px-1 py-0.5 rounded">.env</code>. En attendant, envoyez-le en 1 clic via Gmail ci-dessous.
          </div>
        )}

        {feedback && (
          <div className="rounded-xl bg-blue-50 border border-blue-200 px-3.5 py-2.5 text-xs font-semibold text-[#071F49]">
            {feedback}
          </div>
        )}

        {/* Sandboxed Live HTML Email Preview */}
        <div className="rounded-2xl border border-slate-200 overflow-hidden bg-[#F3F6FB]">
          <iframe
            title="Aperçu e-mail POS_TECH"
            srcDoc={emailRecord.html_body}
            sandbox=""
            className="w-full h-[430px] border-0 bg-[#F3F6FB]"
          />
        </div>

        {/* Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleCopy('text')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
            >
              {copiedMode === 'text' ? <Check className="w-3.5 h-3.5 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedMode === 'text' ? 'Copié' : 'Copier le texte'}
            </button>
            <button
              type="button"
              onClick={() => handleCopy('html')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
            >
              {copiedMode === 'html' ? <Check className="w-3.5 h-3.5 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedMode === 'html' ? 'HTML copié' : 'Copier le HTML'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={mailtoUrl}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
            >
              <Mail className="w-3.5 h-3.5 text-[#0866E9]" />
              Messagerie locale
            </a>
            <a
              href={gmailUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Ouvrir dans Gmail
            </a>
            <button
              type="button"
              disabled={sending}
              onClick={handleResend}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0866E9] hover:bg-[#0754C4] disabled:opacity-60 text-white text-xs font-bold"
            >
              <Send className="w-3.5 h-3.5" />
              {sending ? 'Envoi...' : 'Envoyer par serveur'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};
