import { jsPDF } from 'jspdf';
import { db } from '../offline/dexieDb';
import { getSupabaseClient } from '../database/supabaseClient';
import { recordAuditEvent } from './auditService';
import { formatCurrency, formatDate, generateUuid } from '../utils/formatters';
import {
  buildReceiptSecurityBundle,
  generateReceiptQrDataUrl,
  generateSecureReceiptNumber,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';
import type {
  SaasBillingCycle,
  SaasInvoice,
  SaasInvoiceStatus,
  SubscriptionPlan,
  Tenant,
} from '../types/database';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function syncSaasInvoicesFromSupabase(): Promise<number> {
  const supabase = getSupabaseClient();
  if (!supabase) return 0;
  try {
    const { data, error } = await supabase
      .from('saas_invoices')
      .select('*')
      .order('created_at', { ascending: false });
    if (error || !data) return 0;
    if (data.length > 0) {
      await db.saasInvoices.bulkPut(data as SaasInvoice[]);
    }
    return data.length;
  } catch {
    return 0;
  }
}

export async function createSaasInvoice(input: {
  tenantId: string;
  tenantName: string;
  plan: SubscriptionPlan;
  billingCycle: SaasBillingCycle;
  amount: number;
  currency: string;
  status: SaasInvoiceStatus;
  paymentMethod: string;
  paymentReference?: string;
  periodStart: string;
  periodEnd: string;
  notes?: string;
  issuedById: string;
  issuedByName: string;
  extendLicenseOnPay?: boolean;
}): Promise<SaasInvoice> {
  const now = new Date().toISOString();
  const invoice: SaasInvoice = {
    id: generateUuid(),
    invoice_number: generateSecureReceiptNumber('SAAS'),
    tenant_id: input.tenantId,
    tenant_name: input.tenantName,
    plan: input.plan,
    billing_cycle: input.billingCycle,
    amount: Math.max(0, Math.round(input.amount * 100) / 100),
    currency: input.currency || 'USD',
    status: input.status,
    payment_method: input.paymentMethod || 'Virement / MonCash',
    payment_reference: input.paymentReference?.trim() || undefined,
    period_start: input.periodStart,
    period_end: input.periodEnd,
    paid_at: input.status === 'paid' ? now : undefined,
    notes: input.notes?.trim() || undefined,
    issued_by: input.issuedByName,
    created_at: now,
    updated_at: now,
  };

  await db.saasInvoices.put(invoice);

  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      await supabase.from('saas_invoices').upsert(invoice, { onConflict: 'id' });
    } catch {
      // Offline fallback: stored locally in Dexie
    }
  }

  if (invoice.status === 'paid' && input.extendLicenseOnPay) {
    await extendTenantLicenseFromInvoice(invoice);
  }

  await recordAuditEvent({
    tenantId: input.tenantId,
    userId: input.issuedById,
    userName: input.issuedByName,
    operationType: 'saas_invoice',
    action: `Facture SaaS ${invoice.invoice_number} (${invoice.status === 'paid' ? 'Payée' : 'En attente'})`,
    entityType: 'saas_invoice',
    entityId: invoice.id,
    entityLabel: `${invoice.invoice_number} · ${invoice.tenant_name}`,
    newValue: `${formatCurrency(invoice.amount, invoice.currency)} · Plan ${invoice.plan.toUpperCase()}`,
    severity: 'info',
  }).catch(() => {});

  return invoice;
}

async function extendTenantLicenseFromInvoice(invoice: SaasInvoice): Promise<void> {
  const now = new Date().toISOString();
  const planDef = await db.saasPlans.where('code').equals(invoice.plan).first();
  const days =
    invoice.billing_cycle === 'annual'
      ? 365
      : Math.max(1, planDef?.duration_days || 30);
  const sub = await db.subscriptions.where('tenant_id').equals(invoice.tenant_id).first();
  const baseMs =
    sub?.expires_at && Date.parse(sub.expires_at) > Date.now()
      ? Date.parse(sub.expires_at)
      : Date.now();
  const newExpiresIso = new Date(baseMs + days * 86400_000).toISOString();

  await db.tenants.update(invoice.tenant_id, { status: 'active', updated_at: now });
  if (sub) {
    await db.subscriptions.update(sub.id, {
      status: 'active',
      plan: invoice.plan,
      trial_ends_at: undefined,
      expires_at: newExpiresIso,
      updated_at: now,
    });
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      await supabase
        .from('tenants')
        .update({ status: 'active', updated_at: now })
        .eq('id', invoice.tenant_id);
      if (sub) {
        await supabase
          .from('subscriptions')
          .update({
            status: 'active',
            plan: invoice.plan,
            trial_ends_at: null,
            expires_at: newExpiresIso,
            updated_at: now,
          })
          .eq('id', sub.id);
      }
    } catch {
      // Offline fallback
    }
  }
}

export async function markSaasInvoicePaid(params: {
  invoice: SaasInvoice;
  paymentReference?: string;
  extendLicense?: boolean;
  actorId: string;
  actorName: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const updated: SaasInvoice = {
    ...params.invoice,
    status: 'paid',
    paid_at: now,
    payment_reference: params.paymentReference?.trim() || params.invoice.payment_reference,
    updated_at: now,
  };
  await db.saasInvoices.put(updated);

  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      await supabase
        .from('saas_invoices')
        .update({
          status: 'paid',
          paid_at: now,
          payment_reference: updated.payment_reference || null,
          updated_at: now,
        })
        .eq('id', updated.id);
    } catch {
      // Offline fallback
    }
  }

  if (params.extendLicense) {
    await extendTenantLicenseFromInvoice(updated);
  }

  await recordAuditEvent({
    tenantId: updated.tenant_id,
    userId: params.actorId,
    userName: params.actorName,
    operationType: 'saas_invoice',
    action: `Encaissement facture SaaS ${updated.invoice_number}`,
    entityType: 'saas_invoice',
    entityId: updated.id,
    entityLabel: `${updated.invoice_number} · ${updated.tenant_name}`,
    oldValue: params.invoice.status,
    newValue: `Payée (${formatCurrency(updated.amount, updated.currency)})`,
    severity: 'info',
  }).catch(() => {});
}

export async function cancelSaasInvoice(invoice: SaasInvoice): Promise<void> {
  const now = new Date().toISOString();
  await db.saasInvoices.update(invoice.id, { status: 'cancelled', updated_at: now });
  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      await supabase
        .from('saas_invoices')
        .update({ status: 'cancelled', updated_at: now })
        .eq('id', invoice.id);
    } catch {
      // Offline fallback
    }
  }
}

export async function printSaasInvoice(invoice: SaasInvoice, tenant?: Tenant): Promise<void> {
  const bundle = buildReceiptSecurityBundle({
    docType: 'SAAS_INVOICE',
    ref: invoice.invoice_number,
    tenantId: invoice.tenant_id,
    tenantName: invoice.tenant_name,
    total: invoice.amount,
    currency: invoice.currency,
    createdAt: invoice.created_at,
    actor: invoice.issued_by,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(bundle.verifyUrl);

  const cycleLabel =
    invoice.billing_cycle === 'annual'
      ? 'Abonnement Annuel'
      : invoice.billing_cycle === 'monthly'
        ? 'Abonnement Mensuel'
        : 'Mise en service / Setup';

  const statusLabel =
    invoice.status === 'paid'
      ? 'PAYÉE'
      : invoice.status === 'overdue'
        ? 'EN RETARD'
        : invoice.status === 'cancelled'
          ? 'ANNULÉE'
          : 'EN ATTENTE';

  const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>Facture SaaS ${escapeHtml(invoice.invoice_number)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <style>
    @page { size: A4 portrait; margin: 16mm; }
    * { box-sizing: border-box; font-family: 'Poppins', sans-serif; }
    body { margin: 0; color: #071F49; font-size: 12px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #071F49; padding-bottom: 14px; }
    .brand { font-size: 20px; font-weight: 800; color: #071F49; }
    .sub { font-size: 11px; color: #64748b; margin-top: 2px; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 6px; font-weight: 800; font-size: 11px; background: ${invoice.status === 'paid' ? '#ecfdf5' : '#fef3c7'}; color: ${invoice.status === 'paid' ? '#10B981' : '#d97706'}; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin: 18px 0; }
    .box { border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; background: #f8fafc; }
    .box h4 { margin: 0 0 6px; font-size: 10px; text-transform: uppercase; color: #64748b; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; }
    th { background: #071F49; color: #fff; text-align: left; padding: 9px 12px; font-size: 11px; }
    td { padding: 10px 12px; border-bottom: 1px solid #e2e8f0; }
    .total-box { margin-top: 16px; display: flex; justify-content: flex-end; }
    .total-card { min-width: 240px; border: 2px solid #0875F9; border-radius: 10px; padding: 12px 16px; text-align: right; }
    .footer { margin-top: 28px; padding-top: 14px; border-top: 1px dashed #cbd5e1; display: flex; justify-content: space-between; align-items: center; gap: 16px; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">POS_TECH SaaS Platform</div>
      <div class="sub">Facturation Licence &amp; Abonnement Multi-Tenant</div>
      <div class="sub">Support : manofthetech22@gmail.com</div>
    </div>
    <div style="text-align:right">
      <div style="font-size:16px;font-weight:800;">${escapeHtml(invoice.invoice_number)}</div>
      <div class="sub">Émise le ${escapeHtml(formatDate(invoice.created_at))}</div>
      <div style="margin-top:6px"><span class="badge">${statusLabel}</span></div>
    </div>
  </div>

  <div class="grid">
    <div class="box">
      <h4>Client / Entreprise Facturée</h4>
      <div style="font-weight:800;font-size:13px;">${escapeHtml(invoice.tenant_name)}</div>
      ${tenant?.email ? `<div class="sub">${escapeHtml(tenant.email)}</div>` : ''}
      ${tenant?.city ? `<div class="sub">${escapeHtml(tenant.city)}</div>` : ''}
      ${tenant?.license_key ? `<div class="sub">Licence : ${escapeHtml(tenant.license_key)}</div>` : ''}
    </div>
    <div class="box">
      <h4>Période &amp; Règlement</h4>
      <div>Période : <strong>${escapeHtml(formatDate(invoice.period_start))}</strong> → <strong>${escapeHtml(formatDate(invoice.period_end))}</strong></div>
      <div style="margin-top:4px;">Mode : <strong>${escapeHtml(invoice.payment_method)}</strong></div>
      ${invoice.payment_reference ? `<div style="margin-top:4px;">Réf. : <strong>${escapeHtml(invoice.payment_reference)}</strong></div>` : ''}
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Désignation</th>
        <th>Formule SaaS</th>
        <th>Cycle</th>
        <th style="text-align:right;">Montant</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>Licence d'exploitation plateforme POS_TECH</td>
        <td style="font-weight:700;text-transform:uppercase;">${escapeHtml(invoice.plan)}</td>
        <td>${escapeHtml(cycleLabel)}</td>
        <td style="text-align:right;font-weight:800;">${escapeHtml(formatCurrency(invoice.amount, invoice.currency))}</td>
      </tr>
    </tbody>
  </table>

  <div class="total-box">
    <div class="total-card">
      <div style="font-size:11px;color:#64748b;">TOTAL FACTURÉ</div>
      <div style="font-size:20px;font-weight:800;color:#0875F9;">${escapeHtml(formatCurrency(invoice.amount, invoice.currency))}</div>
    </div>
  </div>

  ${invoice.notes ? `<p style="margin-top:14px;font-size:11px;color:#475569;"><strong>Notes :</strong> ${escapeHtml(invoice.notes)}</p>` : ''}

  <div class="footer">
    <div style="font-size:10px;color:#64748b;">
      <div>Émise par : <strong>${escapeHtml(invoice.issued_by)}</strong></div>
      <div>Signature cryptographique : <strong style="font-family:monospace;">${escapeHtml(bundle.signatureCode)}</strong></div>
      <div>Vérification d'authenticité disponible par scan du QR code ci-contre.</div>
    </div>
    <img src="${qrDataUrl}" alt="QR Vérification" style="width:84px;height:84px;" />
  </div>
</body>
</html>`;

  await printHtmlViaHiddenFrame(html);
}

export async function exportSaasInvoicePdf(invoice: SaasInvoice, tenant?: Tenant): Promise<void> {
  const bundle = buildReceiptSecurityBundle({
    docType: 'SAAS_INVOICE',
    ref: invoice.invoice_number,
    tenantId: invoice.tenant_id,
    tenantName: invoice.tenant_name,
    total: invoice.amount,
    currency: invoice.currency,
    createdAt: invoice.created_at,
    actor: invoice.issued_by,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(bundle.verifyUrl);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 32, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.text('POS_TECH SaaS Platform', 14, 15);
  doc.setFontSize(9);
  doc.text('Facture Licence & Abonnement Multi-Tenant', 14, 22);
  doc.setFontSize(12);
  doc.text(invoice.invoice_number, 196, 15, { align: 'right' });
  doc.setFontSize(9);
  doc.text(`Date : ${formatDate(invoice.created_at)}`, 196, 22, { align: 'right' });

  doc.setTextColor(7, 31, 73);
  doc.setFontSize(10);
  doc.text('Entreprise facturée :', 14, 44);
  doc.setFontSize(12);
  doc.text(invoice.tenant_name, 14, 51);
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  if (tenant?.email) doc.text(tenant.email, 14, 57);
  if (tenant?.license_key) doc.text(`Licence : ${tenant.license_key}`, 14, 63);

  doc.setTextColor(7, 31, 73);
  doc.text(`Statut : ${invoice.status.toUpperCase()}`, 140, 44);
  doc.text(`Formule : ${invoice.plan.toUpperCase()} (${invoice.billing_cycle})`, 140, 51);
  doc.text(`Période : ${formatDate(invoice.period_start)} - ${formatDate(invoice.period_end)}`, 140, 57);
  doc.text(`Mode : ${invoice.payment_method}`, 140, 63);

  doc.setDrawColor(226, 232, 240);
  doc.line(14, 74, 196, 74);

  doc.setFillColor(248, 250, 252);
  doc.rect(14, 80, 182, 10, 'F');
  doc.setFontSize(9);
  doc.setTextColor(7, 31, 73);
  doc.text('Description', 18, 86.5);
  doc.text('Montant', 192, 86.5, { align: 'right' });

  doc.text(
    `Abonnement POS_TECH Plan ${invoice.plan.toUpperCase()} (${invoice.billing_cycle})`,
    18,
    98
  );
  doc.text(formatCurrency(invoice.amount, invoice.currency), 192, 98, { align: 'right' });

  doc.setDrawColor(8, 117, 249);
  doc.roundedRect(130, 112, 66, 18, 2, 2, 'S');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('TOTAL FACTURE SAAS', 192, 118, { align: 'right' });
  doc.setFontSize(13);
  doc.setTextColor(8, 117, 249);
  doc.text(formatCurrency(invoice.amount, invoice.currency), 192, 126, { align: 'right' });

  doc.addImage(qrDataUrl, 'PNG', 166, 248, 28, 28);
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(`Émise par : ${invoice.issued_by}`, 14, 258);
  doc.text(`Signature : ${bundle.signatureCode}`, 14, 264);
  doc.text('Scannez le QR code pour vérifier l’authenticité de cette facture SaaS.', 14, 270);

  doc.save(`${invoice.invoice_number}.pdf`);
}
