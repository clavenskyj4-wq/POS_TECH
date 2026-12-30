import { db } from '../offline/dexieDb';
import { getSupabaseClient } from '../database/supabaseClient';
import { formatDateTime, generateUuid } from '../utils/formatters';
import { formatPlanLimit, formatPlanPriceDisplay, buildDefaultSaasPlans } from '../utils/saasPlans';
import { PLATFORM_SUPER_ADMIN_EMAIL } from '../utils/superAdminAuth';
import type {
  EmailNotification,
  NotificationItem,
  SaasPlanConfig,
  Subscription,
  Tenant,
} from '../types/database';

export const SUPER_ADMIN_TENANT_ID = '11111111-1111-4111-8111-111111111111';
export const EMAIL_LOGO_RELATIVE_PATH = '/assets/aistudio/POS_TECH_logo_preview_173c7bb6.png';

function getAppOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'https://pos-tech.app';
}

function escapeHtml(value: string | undefined | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolvePlanSummary(planCode?: string | null, plans?: SaasPlanConfig[]): {
  planName: string;
  priceText: string;
  durationText: string;
  quotasText: string;
} {
  const catalog = plans && plans.length > 0 ? plans : buildDefaultSaasPlans();
  const code = (planCode || 'starter').toLowerCase();
  const found = catalog.find((p) => p.code === code) || catalog[0];
  if (!found) {
    return {
      planName: code.toUpperCase(),
      priceText: 'À confirmer',
      durationText: '30 jours',
      quotasText: 'Standard',
    };
  }
  const pv = formatPlanPriceDisplay(found);
  const priceText = pv.isConfigured
    ? `${pv.primary}${pv.period ? ` ${pv.period}` : ''}`
    : 'Sur devis';
  const quotasText = `${formatPlanLimit(found.max_users, 'utilisateur', 'utilisateurs')} · ${formatPlanLimit(found.max_products, 'produit', 'produits')} · ${formatPlanLimit(found.max_stores, 'point de vente', 'points de vente')}`;
  return {
    planName: found.name,
    priceText,
    durationText: pv.durationSummary,
    quotasText,
  };
}

function wrapCorporateEmailLayout(params: {
  logoUrl: string;
  badgeText: string;
  badgeBg: string;
  badgeColor: string;
  title: string;
  greeting: string;
  introHtml: string;
  rows: Array<{ label: string; value: string; highlight?: boolean }>;
  ctaLabel: string;
  ctaUrl: string;
  footerNote: string;
}): string {
  const rowsHtml = params.rows
    .map(
      (r, idx) => `
      <tr>
        <td style="padding:10px 14px;border-bottom:${idx === params.rows.length - 1 ? '0' : '1px solid #E2E8F0'};font-size:13px;color:#64748B;width:38%;vertical-align:top;">
          ${escapeHtml(r.label)}
        </td>
        <td style="padding:10px 14px;border-bottom:${idx === params.rows.length - 1 ? '0' : '1px solid #E2E8F0'};font-size:13px;font-weight:${r.highlight ? '700' : '600'};color:${r.highlight ? '#047857' : '#071F49'};vertical-align:top;">
          ${escapeHtml(r.value)}
        </td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>${escapeHtml(params.title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F3F6FB;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#071F49;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F3F6FB;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
          <!-- Header with POS_TECH Logo -->
          <tr>
            <td style="padding:24px 32px;border-bottom:1px solid #E2E8F0;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="left" style="vertical-align:middle;">
                    <img src="${escapeHtml(params.logoUrl)}" alt="POS_TECH" style="height:44px;width:auto;display:block;border:0;" />
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;padding:6px 12px;border-radius:6px;background-color:${params.badgeBg};color:${params.badgeColor};font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;">
                      ${escapeHtml(params.badgeText)}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding:30px 32px 24px 32px;">
              <h1 style="margin:0 0 14px 0;font-size:20px;line-height:1.35;font-weight:700;color:#071F49;">
                ${escapeHtml(params.title)}
              </h1>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;color:#334155;">
                ${escapeHtml(params.greeting)}
              </p>
              <div style="margin:0 0 22px 0;font-size:14px;line-height:1.65;color:#334155;">
                ${params.introHtml}
              </div>

              <!-- Structured Information Table -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;margin-bottom:24px;">
                ${rowsHtml}
              </table>

              <!-- Primary Action Button -->
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 22px 0;">
                <tr>
                  <td align="center" style="border-radius:10px;background-color:#0866E9;">
                    <a href="${escapeHtml(params.ctaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 24px;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:10px;">
                      ${escapeHtml(params.ctaLabel)}
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin:0;font-size:12px;line-height:1.6;color:#64748B;">
                ${escapeHtml(params.footerNote)}
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:18px 32px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;font-size:11px;line-height:1.6;color:#64748B;">
              <strong style="color:#071F49;">POS_TECH</strong> — Votre commerce. Votre gestion. Votre réussite.<br />
              Support plateforme : <a href="mailto:${PLATFORM_SUPER_ADMIN_EMAIL}" style="color:#0866E9;text-decoration:none;">${PLATFORM_SUPER_ADMIN_EMAIL}</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildApprovalRequestEmail(params: {
  tenant: Tenant;
  planCode?: string;
  note?: string;
  plans?: SaasPlanConfig[];
}): {
  to: string;
  subject: string;
  html: string;
  text: string;
} {
  const origin = getAppOrigin();
  const logoUrl = `${origin}${EMAIL_LOGO_RELATIVE_PATH}`;
  const planInfo = resolvePlanSummary(params.planCode || params.tenant.requested_plan, params.plans);
  const requestedAt = formatDateTime(params.tenant.created_at || new Date().toISOString());
  const ownerDisplay = params.tenant.owner_name || params.tenant.email.split('@')[0];

  const subject = `[POS_TECH] Nouvelle demande d'approbation — ${params.tenant.name} (${planInfo.planName})`;

  const rows = [
    { label: 'Entreprise', value: params.tenant.name },
    { label: 'Demandeur', value: `${ownerDisplay} (${params.tenant.email})` },
    { label: 'Téléphone / Ville', value: `${params.tenant.phone || 'Non renseigné'} · ${params.tenant.city || '—'}` },
    { label: "Secteur d'activité", value: params.tenant.business_type || 'Commerce général' },
    { label: 'Formule demandée', value: `${planInfo.planName} — ${planInfo.priceText}` },
    { label: 'Durée / Quotas', value: `${planInfo.durationText} · ${planInfo.quotasText}` },
    { label: 'Clé de licence', value: params.tenant.license_key },
    { label: 'Message / Référence', value: params.note || params.tenant.approval_note || 'Aucune note jointe' },
    { label: 'Date de la demande', value: requestedAt },
    { label: 'Statut actuel', value: "En attente d'approbation" },
  ];

  const html = wrapCorporateEmailLayout({
    logoUrl,
    badgeText: "Demande d'approbation",
    badgeBg: '#FEF3C7',
    badgeColor: '#B45309',
    title: `Nouvelle demande d'approbation : ${params.tenant.name}`,
    greeting: 'Bonjour Clavens (Super Admin POS_TECH),',
    introHtml: `Le compte <strong>${escapeHtml(ownerDisplay)}</strong> (${escapeHtml(params.tenant.email)}) vient de créer son espace vierge et a sélectionné le plan <strong>${escapeHtml(planInfo.planName)}</strong> dans les tarifs. Votre vérification et approbation sont requises pour activer son accès.`,
    rows,
    ctaLabel: 'Ouvrir la console Super Admin',
    ctaUrl: `${origin}/super-admin`,
    footerNote:
      "Cet e-mail automatique a été généré suite à la soumission d'un nouvel espace client sur POS_TECH.",
  });

  const text = [
    `POS_TECH — Nouvelle demande d'approbation`,
    ``,
    `Bonjour Clavens,`,
    `Le compte ${ownerDisplay} (${params.tenant.email}) demande l'activation de son espace POS_TECH.`,
    ``,
    `Entreprise : ${params.tenant.name}`,
    `Demandeur : ${ownerDisplay} (${params.tenant.email})`,
    `Téléphone / Ville : ${params.tenant.phone || 'Non renseigné'} · ${params.tenant.city || '—'}`,
    `Secteur : ${params.tenant.business_type}`,
    `Formule demandée : ${planInfo.planName} (${planInfo.priceText} · ${planInfo.durationText})`,
    `Clé de licence : ${params.tenant.license_key}`,
    `Note / Référence : ${params.note || params.tenant.approval_note || 'Aucune'}`,
    `Date : ${requestedAt}`,
    ``,
    `Vérifier et approuver : ${origin}/super-admin`,
  ].join('\n');

  return {
    to: PLATFORM_SUPER_ADMIN_EMAIL,
    subject,
    html,
    text,
  };
}

export function buildApprovalActiveEmail(params: {
  tenant: Tenant;
  subscription?: Subscription | null;
  planCode?: string;
  approvedBy?: string;
  plans?: SaasPlanConfig[];
}): {
  to: string;
  subject: string;
  html: string;
  text: string;
} {
  const origin = getAppOrigin();
  const logoUrl = `${origin}${EMAIL_LOGO_RELATIVE_PATH}`;
  const effectivePlan = params.planCode || params.subscription?.plan || params.tenant.requested_plan || 'starter';
  const planInfo = resolvePlanSummary(effectivePlan, params.plans);
  const ownerDisplay = params.tenant.owner_name || params.tenant.email.split('@')[0];
  const approvedAt = formatDateTime(params.tenant.approved_at || new Date().toISOString());
  const expiresDisplay = params.subscription?.expires_at
    ? formatDateTime(params.subscription.expires_at)
    : planInfo.durationText;
  const validator = params.approvedBy || params.tenant.approved_by || PLATFORM_SUPER_ADMIN_EMAIL;

  const subject = `[POS_TECH] Votre approbation est active — Accès ouvert pour ${params.tenant.name}`;

  const rows = [
    { label: 'Statut de l’approbation', value: 'Approbation active (Compte validé)', highlight: true },
    { label: 'Entreprise activée', value: params.tenant.name },
    { label: 'Compte titulaire', value: `${ownerDisplay} (${params.tenant.email})` },
    { label: 'Formule activée', value: `${planInfo.planName} — ${planInfo.priceText}` },
    { label: 'Validité / Échéance', value: `${planInfo.durationText} (jusqu'au ${expiresDisplay})` },
    { label: 'Quotas inclus', value: planInfo.quotasText },
    { label: 'Clé de licence', value: params.tenant.license_key },
    { label: 'Validée le / par', value: `${approvedAt} · ${validator}` },
  ];

  const html = wrapCorporateEmailLayout({
    logoUrl,
    badgeText: 'Approbation active',
    badgeBg: '#D1FAE5',
    badgeColor: '#047857',
    title: `Votre approbation POS_TECH est maintenant active`,
    greeting: `Bonjour ${ownerDisplay},`,
    introHtml: `Nous avons le plaisir de vous confirmer que votre espace <strong>${escapeHtml(params.tenant.name)}</strong> a été vérifié par notre équipe. <strong style="color:#047857;">Votre approbation est désormais active</strong> et vous pouvez accéder dès maintenant à votre caisse, vos stocks, vos produits et vos rapports.`,
    rows,
    ctaLabel: 'Accéder à mon espace POS_TECH',
    ctaUrl: `${origin}/app`,
    footerNote:
      `Si vous avez des questions sur votre licence ou votre mise en service, répondez simplement à cet e-mail ou écrivez à ${PLATFORM_SUPER_ADMIN_EMAIL}.`,
  });

  const text = [
    `POS_TECH — Votre approbation est active`,
    ``,
    `Bonjour ${ownerDisplay},`,
    `Votre demande pour l'entreprise "${params.tenant.name}" a été approuvée.`,
    `Statut : APPROBATION ACTIVE`,
    ``,
    `Entreprise : ${params.tenant.name}`,
    `Compte : ${params.tenant.email}`,
    `Formule activée : ${planInfo.planName} (${planInfo.priceText})`,
    `Validité : ${planInfo.durationText} (jusqu'au ${expiresDisplay})`,
    `Quotas : ${planInfo.quotasText}`,
    `Clé de licence : ${params.tenant.license_key}`,
    `Validée par : ${validator} le ${approvedAt}`,
    ``,
    `Accéder à votre espace POS_TECH : ${origin}/app`,
    `Support : ${PLATFORM_SUPER_ADMIN_EMAIL}`,
  ].join('\n');

  return {
    to: params.tenant.email,
    subject,
    html,
    text,
  };
}

async function sendViaServerApi(payload: {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}): Promise<{
  delivered: boolean;
  configured: boolean;
  provider?: string;
  error?: string;
}> {
  try {
    const res = await fetch('/api/emails/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'POS_TECH',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      return { delivered: false, configured: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      delivered?: boolean;
      configured?: boolean;
      provider?: string;
      error?: string;
    };
    return {
      delivered: Boolean(data.delivered),
      configured: Boolean(data.configured),
      provider: data.provider,
      error: data.error,
    };
  } catch (err) {
    return {
      delivered: false,
      configured: false,
      error: err instanceof Error ? err.message : 'Serveur e-mail indisponible',
    };
  }
}

export async function getServerEmailStatus(): Promise<{
  configured: boolean;
  provider: 'resend' | 'smtp' | 'none';
}> {
  try {
    const res = await fetch('/api/emails/status');
    if (!res.ok) return { configured: false, provider: 'none' };
    const data = (await res.json()) as { configured?: boolean; provider?: 'resend' | 'smtp' | 'none' };
    return {
      configured: Boolean(data.configured),
      provider: data.provider || 'none',
    };
  } catch {
    return { configured: false, provider: 'none' };
  }
}

async function persistEmailNotification(record: EmailNotification): Promise<void> {
  await db.emailNotifications.put(record);
  const supabase = getSupabaseClient();
  if (!supabase) return;
  try {
    const { data: sess } = await supabase.auth.getSession();
    if (!sess.session?.user) return;
    await supabase.from('email_notifications').upsert(
      {
        id: record.id,
        tenant_id: record.tenant_id,
        notification_type: record.notification_type,
        recipient_email: record.recipient_email,
        subject: record.subject,
        html_body: record.html_body,
        text_body: record.text_body,
        status: record.status,
        provider: record.provider || null,
        error_message: record.error_message || null,
        metadata: record.metadata || {},
        sent_at: record.sent_at || null,
        created_at: record.created_at,
      },
      { onConflict: 'id' }
    );
  } catch {
    // Offline or migration 021 not yet applied
  }
}

export async function dispatchApprovalRequestNotificationAndEmail(params: {
  tenant: Tenant;
  planCode?: string;
  note?: string;
  isOnline?: boolean;
}): Promise<{
  notification: NotificationItem;
  emailRecord: EmailNotification;
  delivered: boolean;
  serverConfigured: boolean;
}> {
  const nowIso = new Date().toISOString();
  const plans = await db.saasPlans.orderBy('sort_order').toArray();
  const planCode = (params.planCode || params.tenant.requested_plan || 'starter').toUpperCase();
  const ownerDisplay = params.tenant.owner_name || params.tenant.email;

  // 1. In-app notification for Super Admin bell icon
  const notification: NotificationItem = {
    id: generateUuid(),
    tenant_id: SUPER_ADMIN_TENANT_ID,
    title: `Demande d’approbation : ${params.tenant.name}`,
    message: `${ownerDisplay} (${params.tenant.email}) demande le plan ${planCode}. Clé : ${params.tenant.license_key}${
      params.note ? ` · Note : ${params.note}` : ''
    }`,
    severity: 'warning',
    category: 'approval_request',
    target_tenant_id: params.tenant.id,
    metadata: {
      tenant_id: params.tenant.id,
      tenant_name: params.tenant.name,
      requester_email: params.tenant.email,
      owner_name: ownerDisplay,
      plan: planCode.toLowerCase(),
      license_key: params.tenant.license_key,
    },
    is_read: false,
    created_at: nowIso,
  };
  await db.notifications.put(notification);

  // Remote notification via Supabase RPC
  const supabase = getSupabaseClient();
  if (supabase && params.isOnline !== false) {
    try {
      const { data: sess } = await supabase.auth.getSession();
      if (sess.session?.user) {
        await supabase.rpc('notify_super_admin_approval_request', {
          p_tenant_id: params.tenant.id,
          p_plan: planCode.toLowerCase(),
          p_note: params.note || null,
        });
      }
    } catch {
      // Fallback local notification already saved
    }
  }

  // 2. Professional HTML Email to manofthetech22@gmail.com
  const emailContent = buildApprovalRequestEmail({
    tenant: params.tenant,
    planCode: planCode.toLowerCase(),
    note: params.note,
    plans,
  });

  const dispatch = await sendViaServerApi({
    to: emailContent.to,
    subject: emailContent.subject,
    html: emailContent.html,
    text: emailContent.text,
    replyTo: params.tenant.email,
  });

  const emailRecord: EmailNotification = {
    id: generateUuid(),
    tenant_id: params.tenant.id,
    notification_type: 'approval_request',
    recipient_email: emailContent.to,
    subject: emailContent.subject,
    html_body: emailContent.html,
    text_body: emailContent.text,
    status: dispatch.delivered ? 'sent' : dispatch.configured ? 'failed' : 'queued',
    provider: dispatch.provider,
    error_message: dispatch.error,
    metadata: {
      tenant_name: params.tenant.name,
      requester_email: params.tenant.email,
      plan: planCode.toLowerCase(),
    },
    sent_at: dispatch.delivered ? nowIso : undefined,
    created_at: nowIso,
  };
  await persistEmailNotification(emailRecord);

  return {
    notification,
    emailRecord,
    delivered: dispatch.delivered,
    serverConfigured: dispatch.configured,
  };
}

export async function dispatchApprovalActiveNotificationAndEmail(params: {
  tenant: Tenant;
  subscription?: Subscription | null;
  planCode?: string;
  approvedBy?: string;
  isOnline?: boolean;
}): Promise<{
  emailRecord: EmailNotification;
  delivered: boolean;
  serverConfigured: boolean;
}> {
  const nowIso = new Date().toISOString();
  const plans = await db.saasPlans.orderBy('sort_order').toArray();
  const effectivePlan = (
    params.planCode ||
    params.subscription?.plan ||
    params.tenant.requested_plan ||
    'starter'
  ).toLowerCase();

  // 1. Mark pending request notifications for this tenant as read on Super Admin
  const saNotifs = await db.notifications
    .where('tenant_id')
    .equals(SUPER_ADMIN_TENANT_ID)
    .filter((n) => !n.is_read && n.target_tenant_id === params.tenant.id)
    .toArray();
  for (const n of saNotifs) {
    await db.notifications.update(n.id, { is_read: true });
  }

  // 2. Add Super Admin confirmation entry in bell feed
  await db.notifications.put({
    id: generateUuid(),
    tenant_id: SUPER_ADMIN_TENANT_ID,
    title: `Approbation activée : ${params.tenant.name}`,
    message: `L'espace ${params.tenant.name} (${params.tenant.email}) est désormais actif sur le plan ${effectivePlan.toUpperCase()}.`,
    severity: 'success',
    category: 'approval_active',
    target_tenant_id: params.tenant.id,
    is_read: true,
    created_at: nowIso,
  });

  // 3. Add user-facing notification so the approved user sees "Approbation active" inside their workspace
  await db.notifications.put({
    id: generateUuid(),
    tenant_id: params.tenant.id,
    title: 'Approbation active — Espace POS_TECH activé',
    message: `Votre approbation pour « ${params.tenant.name} » (Plan ${effectivePlan.toUpperCase()}) est active. Votre espace est prêt.`,
    severity: 'success',
    category: 'approval_active',
    target_tenant_id: params.tenant.id,
    metadata: {
      plan: effectivePlan,
      approved_by: params.approvedBy || PLATFORM_SUPER_ADMIN_EMAIL,
    },
    is_read: false,
    created_at: nowIso,
  });

  const supabase = getSupabaseClient();
  if (supabase && params.isOnline !== false) {
    try {
      const { data: sess } = await supabase.auth.getSession();
      if (sess.session?.user) {
        await supabase.rpc('notify_tenant_approval_active', {
          p_tenant_id: params.tenant.id,
          p_plan: effectivePlan,
        });
      }
    } catch {
      // Local notifications already stored
    }
  }

  // 4. Send professional branded HTML email to the approved user
  const emailContent = buildApprovalActiveEmail({
    tenant: params.tenant,
    subscription: params.subscription,
    planCode: effectivePlan,
    approvedBy: params.approvedBy,
    plans,
  });

  const dispatch = await sendViaServerApi({
    to: emailContent.to,
    subject: emailContent.subject,
    html: emailContent.html,
    text: emailContent.text,
    replyTo: PLATFORM_SUPER_ADMIN_EMAIL,
  });

  const emailRecord: EmailNotification = {
    id: generateUuid(),
    tenant_id: params.tenant.id,
    notification_type: 'approval_active',
    recipient_email: emailContent.to,
    subject: emailContent.subject,
    html_body: emailContent.html,
    text_body: emailContent.text,
    status: dispatch.delivered ? 'sent' : dispatch.configured ? 'failed' : 'queued',
    provider: dispatch.provider,
    error_message: dispatch.error,
    metadata: {
      tenant_name: params.tenant.name,
      plan: effectivePlan,
      approved_by: params.approvedBy || PLATFORM_SUPER_ADMIN_EMAIL,
    },
    sent_at: dispatch.delivered ? nowIso : undefined,
    created_at: nowIso,
  };
  await persistEmailNotification(emailRecord);

  return {
    emailRecord,
    delivered: dispatch.delivered,
    serverConfigured: dispatch.configured,
  };
}

export async function retrySendEmailNotification(emailRecord: EmailNotification): Promise<{
  updated: EmailNotification;
  delivered: boolean;
  serverConfigured: boolean;
}> {
  const dispatch = await sendViaServerApi({
    to: emailRecord.recipient_email,
    subject: emailRecord.subject,
    html: emailRecord.html_body,
    text: emailRecord.text_body,
    replyTo: PLATFORM_SUPER_ADMIN_EMAIL,
  });

  const nowIso = new Date().toISOString();
  const updated: EmailNotification = {
    ...emailRecord,
    status: dispatch.delivered ? 'sent' : dispatch.configured ? 'failed' : 'queued',
    provider: dispatch.provider,
    error_message: dispatch.error,
    sent_at: dispatch.delivered ? nowIso : emailRecord.sent_at,
  };
  await persistEmailNotification(updated);

  return {
    updated,
    delivered: dispatch.delivered,
    serverConfigured: dispatch.configured,
  };
}

export async function syncSuperAdminApprovalInbox(): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;
  try {
    const { data: sess } = await supabase.auth.getSession();
    if (!sess.session?.user) return;

    const [notifRes, emailRes] = await Promise.all([
      supabase
        .from('notifications')
        .select('*')
        .eq('tenant_id', SUPER_ADMIN_TENANT_ID)
        .order('created_at', { ascending: false })
        .limit(60),
      supabase
        .from('email_notifications')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(60),
    ]);

    if (notifRes.data?.length) {
      await db.notifications.bulkPut(notifRes.data as NotificationItem[]);
    }
    if (emailRes.data?.length) {
      await db.emailNotifications.bulkPut(emailRes.data as EmailNotification[]);
    }
  } catch {
    // Ignore when offline or migration 021 not yet run
  }
}

export async function syncTenantApprovalInbox(tenantId: string): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase || !tenantId) return;
  try {
    const { data: sess } = await supabase.auth.getSession();
    if (!sess.session?.user) return;
    const { data } = await supabase
      .from('notifications')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(30);
    if (data?.length) {
      await db.notifications.bulkPut(data as NotificationItem[]);
    }
  } catch {
    // Ignore when offline
  }
}

export function buildGmailComposeUrl(to: string, subject: string, bodyText: string): string {
  const params = new URLSearchParams({
    view: 'cm',
    fs: '1',
    to,
    su: subject,
    body: bodyText,
  });
  return `https://mail.google.com/mail/?${params.toString()}`;
}

export function buildMailtoUrl(to: string, subject: string, bodyText: string): string {
  const params = new URLSearchParams({
    subject,
    body: bodyText,
  });
  return `mailto:${encodeURIComponent(to)}?${params.toString()}`;
}
