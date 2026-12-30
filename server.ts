import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import nodemailer from 'nodemailer';
import {
  fetchSafeExternalImage,
  searchOnlineProductImagesServer,
} from './src/server/productImageSearch.ts';
import {
  computeTrialFingerprints,
  isPhoneOtpRecentlyVerified,
  issueTrialOtp,
  verifyServerTurnstile,
  verifyTrialOtp,
} from './src/server/trialSecurityServer.ts';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const LOGO_PUBLIC_PATH = path.resolve(
  __dirname,
  'public/assets/aistudio/POS_TECH_logo_preview_173c7bb6.png'
);

interface SendEmailPayload {
  to?: string;
  subject?: string;
  html?: string;
  text?: string;
  replyTo?: string;
}

function isSimpleValidEmail(value: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value.trim());
}

function sanitizeHeaderLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function getEmailProviderConfig(): {
  configured: boolean;
  provider: 'resend' | 'smtp' | 'none';
} {
  if (process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()) {
    return { configured: true, provider: 'resend' };
  }
  if (
    process.env.SMTP_HOST?.trim() &&
    process.env.SMTP_USER?.trim() &&
    process.env.SMTP_PASS?.trim()
  ) {
    return { configured: true, provider: 'smtp' };
  }
  return { configured: false, provider: 'none' };
}

interface LoginAttemptBucket {
  count: number;
  firstFailedAt: number;
  lockedUntil: number;
}

const SERVER_MAX_ATTEMPTS = 5;
const SERVER_WINDOW_MS = 15 * 60 * 1000;
const SERVER_LOCK_MS = 5 * 60 * 1000;
const SERVER_EXTENDED_LOCK_MS = 15 * 60 * 1000;
const loginGuardBuckets = new Map<string, LoginAttemptBucket>();

const RESET_OTP_TTL_MS = 15 * 60 * 1000;
const RESET_OTP_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const adminResetCodes = new Map<
  string,
  { codeHash: string; expiresAt: number; attempts: number }
>();

function hashResetOtp(email: string, code: string): string {
  return crypto
    .createHmac('sha256', RESET_OTP_SECRET)
    .update(`${email.toLowerCase()}:${code}`)
    .digest('hex');
}

async function sendServerEmail(payload: {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string;
}): Promise<{
  ok: boolean;
  delivered: boolean;
  configured: boolean;
  provider: 'resend' | 'smtp' | 'none';
  messageId?: string | null;
  error?: string;
  reason?: string;
}> {
  const { to, subject, html = '', text = '', replyTo } = payload;
  const cfg = getEmailProviderConfig();

  if (cfg.provider === 'resend' && process.env.RESEND_API_KEY) {
    try {
      const fromAddress =
        process.env.RESEND_FROM?.trim() || 'POS_TECH <onboarding@resend.dev>';
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [to],
          subject,
          html: html || undefined,
          text: text || undefined,
          reply_to: replyTo && isSimpleValidEmail(replyTo) ? replyTo : undefined,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        id?: string;
        message?: string;
      };
      if (!response.ok) {
        return {
          ok: false,
          delivered: false,
          configured: true,
          provider: 'resend',
          error: data.message || `Erreur Resend (${response.status})`,
        };
      }
      return {
        ok: true,
        delivered: true,
        configured: true,
        provider: 'resend',
        messageId: data.id || null,
      };
    } catch (err) {
      return {
        ok: false,
        delivered: false,
        configured: true,
        provider: 'resend',
        error: err instanceof Error ? err.message : 'Erreur réseau Resend.',
      };
    }
  }

  if (cfg.provider === 'smtp') {
    try {
      const port = Number(process.env.SMTP_PORT || 465);
      const secure =
        process.env.SMTP_SECURE !== undefined
          ? process.env.SMTP_SECURE === 'true'
          : port === 465;

      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST!.trim(),
        port,
        secure,
        auth: {
          user: process.env.SMTP_USER!.trim(),
          pass: process.env.SMTP_PASS!.trim(),
        },
      });

      const hasLocalLogo = fs.existsSync(LOGO_PUBLIC_PATH);
      let finalHtml = html;
      const attachments: Array<{
        filename: string;
        path: string;
        cid: string;
      }> = [];

      if (hasLocalLogo && finalHtml) {
        finalHtml = finalHtml.replace(
          /https?:\/\/[^"'\s]+\/assets\/aistudio\/POS_TECH_logo_preview_173c7bb6\.png/g,
          'cid:postech-logo@pos-tech'
        );
        finalHtml = finalHtml.replace(
          /\/assets\/aistudio\/POS_TECH_logo_preview_173c7bb6\.png/g,
          'cid:postech-logo@pos-tech'
        );
        if (finalHtml.includes('cid:postech-logo@pos-tech')) {
          attachments.push({
            filename: 'pos_tech_logo.png',
            path: LOGO_PUBLIC_PATH,
            cid: 'postech-logo@pos-tech',
          });
        }
      }

      const fromAddress =
        process.env.SMTP_FROM?.trim() ||
        `POS_TECH <${process.env.SMTP_USER!.trim()}>`;

      const info = await transporter.sendMail({
        from: fromAddress,
        to,
        subject,
        text: text || undefined,
        html: finalHtml || undefined,
        replyTo: replyTo && isSimpleValidEmail(replyTo) ? replyTo : undefined,
        attachments,
      });

      return {
        ok: true,
        delivered: true,
        configured: true,
        provider: 'smtp',
        messageId: info.messageId,
      };
    } catch (err) {
      return {
        ok: false,
        delivered: false,
        configured: true,
        provider: 'smtp',
        error: err instanceof Error ? err.message : 'Échec d’envoi SMTP.',
      };
    }
  }

  return {
    ok: true,
    delivered: false,
    configured: false,
    provider: 'none',
    reason: 'not_configured',
  };
}

function getClientIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function evaluateBucket(bucket: LoginAttemptBucket | undefined, threshold = SERVER_MAX_ATTEMPTS) {
  const now = Date.now();
  if (!bucket) {
    return {
      allowed: true,
      lockedUntil: 0,
      remainingSeconds: 0,
      failedAttempts: 0,
      attemptsRemaining: threshold,
      maxAttempts: threshold,
    };
  }
  if (bucket.lockedUntil > now) {
    const remainingSeconds = Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000));
    return {
      allowed: false,
      lockedUntil: bucket.lockedUntil,
      remainingSeconds,
      failedAttempts: bucket.count,
      attemptsRemaining: 0,
      maxAttempts: threshold,
    };
  }
  if (now - bucket.firstFailedAt > SERVER_WINDOW_MS || bucket.lockedUntil > 0) {
    return {
      allowed: true,
      lockedUntil: 0,
      remainingSeconds: 0,
      failedAttempts: 0,
      attemptsRemaining: threshold,
      maxAttempts: threshold,
    };
  }
  return {
    allowed: true,
    lockedUntil: 0,
    remainingSeconds: 0,
    failedAttempts: bucket.count,
    attemptsRemaining: Math.max(0, threshold - bucket.count),
    maxAttempts: threshold,
  };
}

function recordBucketFailure(key: string, threshold = SERVER_MAX_ATTEMPTS) {
  const now = Date.now();
  const cur = loginGuardBuckets.get(key);
  const expired =
    !cur ||
    (cur.lockedUntil === 0 && now - cur.firstFailedAt > SERVER_WINDOW_MS) ||
    (cur.lockedUntil > 0 && cur.lockedUntil <= now && now - cur.lockedUntil > SERVER_WINDOW_MS);
  const nextCount = expired ? 1 : cur.count + 1;
  let lockedUntil = cur && cur.lockedUntil > now ? cur.lockedUntil : 0;
  if (nextCount >= threshold) {
    const lockDuration =
      nextCount >= threshold + 3 ? SERVER_EXTENDED_LOCK_MS : SERVER_LOCK_MS;
    lockedUntil = now + lockDuration;
  }
  const updated: LoginAttemptBucket = {
    count: nextCount,
    firstFailedAt: expired ? now : cur.firstFailedAt,
    lockedUntil,
  };
  loginGuardBuckets.set(key, updated);
  return evaluateBucket(updated, threshold);
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/emails/status', (_req, res) => {
    const cfg = getEmailProviderConfig();
    res.json(cfg);
  });

  app.post('/api/emails/send', async (req, res) => {
    if (req.headers['x-requested-with'] !== 'POS_TECH') {
      res.status(403).json({ ok: false, delivered: false, error: 'En-tête de sécurité manquant.' });
      return;
    }

    const originHeader = String(req.headers.origin || req.headers.referer || '').trim();
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
    if (originHeader && hostHeader) {
      try {
        const parsedOrigin = new URL(originHeader);
        if (parsedOrigin.host && parsedOrigin.host !== hostHeader) {
          res.status(403).json({ ok: false, delivered: false, error: 'Origine non autorisée.' });
          return;
        }
      } catch {
        res.status(403).json({ ok: false, delivered: false, error: 'Origine invalide.' });
        return;
      }
    }

    const clientIp = getClientIp(req);
    const emailIpKey = `email_send:ip:${clientIp}`;
    const emailIpGuard = evaluateBucket(loginGuardBuckets.get(emailIpKey), 20);
    if (!emailIpGuard.allowed) {
      res.status(429).json({
        ok: false,
        delivered: false,
        error: `Trop d'e-mails envoyés depuis cette adresse. Réessayez dans ${emailIpGuard.remainingSeconds}s.`,
      });
      return;
    }
    recordBucketFailure(emailIpKey, 20);

    const body = (req.body || {}) as SendEmailPayload;
    const to = sanitizeHeaderLine(String(body.to || ''));
    const subject = sanitizeHeaderLine(String(body.subject || '')).slice(0, 200);
    const html = String(body.html || '');
    const text = String(body.text || '');
    const replyTo = body.replyTo ? sanitizeHeaderLine(String(body.replyTo)) : undefined;

    if (!isSimpleValidEmail(to)) {
      res.status(400).json({ ok: false, delivered: false, error: 'Adresse destinataire invalide.' });
      return;
    }
    if (!subject || (!html && !text)) {
      res.status(400).json({ ok: false, delivered: false, error: 'Objet et contenu requis.' });
      return;
    }
    if (html.length > 150_000 || text.length > 50_000) {
      res.status(413).json({ ok: false, delivered: false, error: 'Contenu e-mail trop volumineux.' });
      return;
    }

    const result = await sendServerEmail({ to, subject, html, text, replyTo });
    res.status(200).json(result);
  });

  app.post('/api/auth/admin-reset/request', async (req, res) => {
    const rawEmail = sanitizeHeaderLine(String(req.body?.email || '')).toLowerCase();
    if (!isSimpleValidEmail(rawEmail)) {
      res.status(400).json({ ok: false, error: 'Adresse e-mail administrateur invalide.' });
      return;
    }

    const clientIp = getClientIp(req);
    const ipKey = `admin_reset:ip:${clientIp}`;
    const emailKey = `admin_reset:email:${rawEmail}`;
    const ipGuard = evaluateBucket(loginGuardBuckets.get(ipKey), SERVER_MAX_ATTEMPTS + 3);
    const emailGuard = evaluateBucket(loginGuardBuckets.get(emailKey), 4);
    if (!ipGuard.allowed || !emailGuard.allowed) {
      const waitSec = Math.max(ipGuard.remainingSeconds, emailGuard.remainingSeconds, 60);
      res.status(429).json({
        ok: false,
        error: `Trop de demandes de réinitialisation. Réessayez dans ${waitSec} seconde(s).`,
      });
      return;
    }

    const cfg = getEmailProviderConfig();
    if (!cfg.configured) {
      res.json({
        ok: false,
        sent: false,
        configured: false,
        error: "Aucun service d'envoi d'e-mail (Resend ou SMTP) n'est configuré sur le serveur.",
      });
      return;
    }

    recordBucketFailure(ipKey, SERVER_MAX_ATTEMPTS + 3);
    recordBucketFailure(emailKey, 4);

    const otpCode = String(crypto.randomInt(100000, 1000000));
    adminResetCodes.set(rawEmail, {
      codeHash: hashResetOtp(rawEmail, otpCode),
      expiresAt: Date.now() + RESET_OTP_TTL_MS,
      attempts: 0,
    });

    const subject = 'POS_TECH — Code de réinitialisation Administrateur';
    const text = `Votre code de vérification POS_TECH pour réinitialiser le mot de passe administrateur est : ${otpCode}. Ce code expire dans 15 minutes.`;
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:16px;background:#ffffff;">
        <h2 style="margin:0 0 12px;color:#071F49;font-size:20px;">Réinitialisation mot de passe Administrateur</h2>
        <p style="margin:0 0 16px;color:#475569;font-size:14px;line-height:1.5;">
          Utilisez le code de sécurité ci-dessous pour définir un nouveau mot de passe sur votre compte administrateur POS_TECH :
        </p>
        <div style="margin:0 0 18px;padding:16px;border-radius:12px;background:#F3F6FB;text-align:center;font-size:28px;font-weight:700;letter-spacing:6px;color:#0866E9;font-family:monospace;">
          ${otpCode}
        </div>
        <p style="margin:0;color:#64748b;font-size:12px;line-height:1.5;">
          Ce code expire dans 15 minutes. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.
        </p>
      </div>
    `;

    const mailRes = await sendServerEmail({ to: rawEmail, subject, html, text });
    if (!mailRes.delivered) {
      adminResetCodes.delete(rawEmail);
      res.status(200).json({
        ok: false,
        sent: false,
        configured: true,
        error: mailRes.error || "Impossible d'envoyer l'e-mail de réinitialisation.",
      });
      return;
    }

    res.json({
      ok: true,
      sent: true,
      configured: true,
      provider: mailRes.provider,
    });
  });

  app.post('/api/auth/admin-reset/verify', (req, res) => {
    const rawEmail = sanitizeHeaderLine(String(req.body?.email || '')).toLowerCase();
    const code = String(req.body?.code || '').trim();
    const rawPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';

    if (!isSimpleValidEmail(rawEmail)) {
      res.status(400).json({ ok: false, error: 'Adresse e-mail invalide.' });
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({ ok: false, error: 'Le code de vérification doit contenir 6 chiffres.' });
      return;
    }
    if (rawPassword.length < 6 || rawPassword.length > 256) {
      res.status(400).json({ ok: false, error: 'Le nouveau mot de passe doit contenir au moins 6 caractères.' });
      return;
    }

    const clientIp = getClientIp(req);
    const verifyIpKey = `admin_reset_verify:ip:${clientIp}`;
    const ipGuard = evaluateBucket(loginGuardBuckets.get(verifyIpKey), SERVER_MAX_ATTEMPTS + 5);
    if (!ipGuard.allowed) {
      res.status(429).json({
        ok: false,
        error: `Trop de tentatives. Réessayez dans ${ipGuard.remainingSeconds} seconde(s).`,
      });
      return;
    }

    const entry = adminResetCodes.get(rawEmail);
    if (!entry || Date.now() > entry.expiresAt) {
      adminResetCodes.delete(rawEmail);
      recordBucketFailure(verifyIpKey, SERVER_MAX_ATTEMPTS + 5);
      res.status(400).json({ ok: false, error: 'Code expiré ou introuvable. Veuillez en demander un nouveau.' });
      return;
    }

    entry.attempts += 1;
    if (entry.attempts > SERVER_MAX_ATTEMPTS) {
      adminResetCodes.delete(rawEmail);
      recordBucketFailure(verifyIpKey, SERVER_MAX_ATTEMPTS + 5);
      res.status(429).json({ ok: false, error: 'Trop de codes incorrects. Veuillez demander un nouveau code.' });
      return;
    }

    const providedBuf = Buffer.from(hashResetOtp(rawEmail, code), 'hex');
    const expectedBuf = Buffer.from(entry.codeHash, 'hex');
    const isMatch =
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!isMatch) {
      recordBucketFailure(verifyIpKey, SERVER_MAX_ATTEMPTS + 5);
      res.status(400).json({ ok: false, error: 'Code de vérification incorrect.' });
      return;
    }

    adminResetCodes.delete(rawEmail);
    loginGuardBuckets.delete(verifyIpKey);
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(rawPassword, salt, 64).toString('hex');
    res.json({
      ok: true,
      passwordHash: `scrypt$${salt}$${derived}`,
    });
  });

  app.post('/api/auth/hash-password', (req, res) => {
    const rawPassword = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    if (rawPassword.length < 6 || rawPassword.length > 256) {
      res.status(400).json({ error: 'Le mot de passe doit contenir entre 6 et 256 caractères.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(rawPassword, salt, 64).toString('hex');
    res.json({ hash: `scrypt$${salt}$${derived}` });
  });

  app.post('/api/auth/login-guard', (req, res) => {
    const action = req.body?.action;
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const clientIp = getClientIp(req);
    const emailKey = rawEmail ? `login:email:${rawEmail}` : '';
    const ipKey = `login:ip:${clientIp}`;

    if (action === 'reset') {
      if (emailKey) loginGuardBuckets.delete(emailKey);
      loginGuardBuckets.delete(ipKey);
      res.json({
        allowed: true,
        lockedUntil: 0,
        remainingSeconds: 0,
        failedAttempts: 0,
        attemptsRemaining: SERVER_MAX_ATTEMPTS,
        maxAttempts: SERVER_MAX_ATTEMPTS,
      });
      return;
    }

    if (action === 'fail') {
      const ipRes = recordBucketFailure(ipKey, SERVER_MAX_ATTEMPTS + 5);
      const emailRes = emailKey ? recordBucketFailure(emailKey, SERVER_MAX_ATTEMPTS) : ipRes;
      if (!ipRes.allowed && (!emailRes.allowed ? ipRes.remainingSeconds > emailRes.remainingSeconds : true)) {
        res.json(ipRes);
        return;
      }
      res.json(emailRes);
      return;
    }

    const ipStatus = evaluateBucket(loginGuardBuckets.get(ipKey), SERVER_MAX_ATTEMPTS + 5);
    const emailStatus = emailKey
      ? evaluateBucket(loginGuardBuckets.get(emailKey), SERVER_MAX_ATTEMPTS)
      : ipStatus;
    if (!ipStatus.allowed && (emailStatus.allowed || ipStatus.remainingSeconds > emailStatus.remainingSeconds)) {
      res.json(ipStatus);
      return;
    }
    res.json(emailStatus);
  });

  app.post('/api/auth/verify-password', (req, res) => {
    const clientIp = getClientIp(req);
    const verifyIpKey = `verify:ip:${clientIp}`;
    const ipGuard = evaluateBucket(loginGuardBuckets.get(verifyIpKey), SERVER_MAX_ATTEMPTS + 5);
    if (!ipGuard.allowed) {
      res.status(429).json({
        valid: false,
        locked: true,
        remainingSeconds: ipGuard.remainingSeconds,
        error: `Trop de tentatives. Réessayez dans ${ipGuard.remainingSeconds} seconde(s).`,
      });
      return;
    }

    const rawPassword = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    const storedHash = typeof req.body?.hash === 'string' ? req.body.hash.trim() : '';
    if (!rawPassword || !storedHash.startsWith('scrypt$')) {
      recordBucketFailure(verifyIpKey, SERVER_MAX_ATTEMPTS + 5);
      res.json({ valid: false });
      return;
    }
    const parts = storedHash.split('$');
    if (parts.length !== 3) {
      recordBucketFailure(verifyIpKey, SERVER_MAX_ATTEMPTS + 5);
      res.json({ valid: false });
      return;
    }
    const [, salt, expectedHex] = parts;
    if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) {
      recordBucketFailure(verifyIpKey, SERVER_MAX_ATTEMPTS + 5);
      res.json({ valid: false });
      return;
    }
    try {
      const derivedBuf = crypto.scryptSync(rawPassword, salt, 64);
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (derivedBuf.length !== expectedBuf.length) {
        recordBucketFailure(verifyIpKey, SERVER_MAX_ATTEMPTS + 5);
        res.json({ valid: false });
        return;
      }
      const isMatch = crypto.timingSafeEqual(derivedBuf, expectedBuf);
      if (isMatch) {
        loginGuardBuckets.delete(verifyIpKey);
      } else {
        recordBucketFailure(verifyIpKey, SERVER_MAX_ATTEMPTS + 5);
      }
      res.json({ valid: isMatch });
    } catch {
      recordBucketFailure(verifyIpKey, SERVER_MAX_ATTEMPTS + 5);
      res.json({ valid: false });
    }
  });

  app.get('/api/products/image-search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2) {
      res.json({ hits: [] });
      return;
    }
    try {
      const hits = await searchOnlineProductImagesServer(q);
      res.json({ hits });
    } catch {
      res.json({ hits: [] });
    }
  });

  app.get('/api/products/image-proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'URL manquante.' });
      return;
    }
    try {
      const { buffer, contentType } = await fetchSafeExternalImage(rawUrl);
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(buffer);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Impossible de charger l'image externe.",
      });
    }
  });

  // Server-side Free Trial Security API (HMAC fingerprinting, OTP, Turnstile)
  app.post('/api/trial/fingerprint', async (req, res) => {
    const forwarded = req.headers['x-forwarded-for'];
    const clientIp = typeof forwarded === 'string'
      ? forwarded.split(',')[0].trim()
      : req.socket.remoteAddress || 'unknown';

    const captchaPassed = await verifyServerTurnstile(
      typeof req.body?.turnstileToken === 'string' ? req.body.turnstileToken : undefined,
      clientIp
    );
    if (!captchaPassed) {
      res.status(403).json({ error: 'Vérification anti-bot échouée.' });
      return;
    }

    const phone = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const fps = computeTrialFingerprints({
      email: typeof req.body?.email === 'string' ? req.body.email : '',
      phone,
      taxId: typeof req.body?.taxId === 'string' ? req.body.taxId : '',
      registrationNumber: typeof req.body?.registrationNumber === 'string' ? req.body.registrationNumber : '',
      name: typeof req.body?.name === 'string' ? req.body.name : '',
      city: typeof req.body?.city === 'string' ? req.body.city : '',
      ip: clientIp,
      deviceSignal: typeof req.body?.deviceSignal === 'string' ? req.body.deviceSignal : '',
    });

    res.json({
      ok: true,
      serverNow: new Date().toISOString(),
      emailHash: fps.emailHash,
      phoneHash: fps.phoneHash,
      taxIdHash: fps.taxIdHash,
      regNumberHash: fps.regNumberHash,
      nameCityHash: fps.nameCityHash,
      ipHash: fps.ipHash,
      deviceHash: fps.deviceHash,
      phoneVerified: isPhoneOtpRecentlyVerified(phone),
      captchaPassed,
    });
  });

  app.post('/api/trial/otp/send', async (req, res) => {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const issued = issueTrialOtp(phone);
    if (!issued.ok || !issued.code) {
      res.status(400).json({ ok: false, error: issued.error || 'Envoi OTP impossible.' });
      return;
    }

    let delivered = false;
    let channel: 'sms' | 'email' | 'none' = 'none';
    const smsWebhook = process.env.SMS_WEBHOOK_URL?.trim();
    const smsApiKey = process.env.SMS_API_KEY?.trim();

    if (smsWebhook) {
      try {
        const smsRes = await fetch(smsWebhook, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(smsApiKey ? { Authorization: `Bearer ${smsApiKey}` } : {}),
          },
          body: JSON.stringify({
            to: phone,
            message: `POS_TECH : votre code de vérification est ${issued.code} (valable 10 minutes).`,
          }),
        });
        if (smsRes.ok) {
          delivered = true;
          channel = 'sms';
        }
      } catch {
        delivered = false;
      }
    }

    if (!delivered && isSimpleValidEmail(email)) {
      const emailRes = await sendServerEmail({
        to: email,
        subject: 'POS_TECH — Code de vérification de votre essai gratuit',
        text: `Votre code de vérification POS_TECH est : ${issued.code}. Il est valable 10 minutes.`,
        html: `<p>Bonjour,</p><p>Votre code de vérification POS_TECH pour l’activation de votre essai gratuit est :</p><p style="font-size:24px;font-weight:700;letter-spacing:4px;color:#071B3B;">${issued.code}</p><p>Ce code expire dans 10 minutes. Ne le partagez avec personne.</p>`,
      });
      if (emailRes.delivered) {
        delivered = true;
        channel = 'email';
      }
    }

    res.json({
      ok: true,
      delivered,
      channel,
      expiresAt: issued.expiresAt,
      message: delivered
        ? channel === 'sms'
          ? 'Code envoyé par SMS à votre numéro.'
          : 'Passerelle SMS non configurée : code envoyé par e-mail à votre adresse.'
        : 'Aucune passerelle SMS ou SMTP n’est configurée. Vous pouvez poursuivre la demande (vérification complémentaire côté serveur).',
    });
  });

  app.post('/api/trial/otp/verify', (req, res) => {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const result = verifyTrialOtp(phone, code);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`POS_TECH server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start POS_TECH server:', err);
  process.exit(1);
});
