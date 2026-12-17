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
    const body = (req.body || {}) as SendEmailPayload;
    const to = sanitizeHeaderLine(String(body.to || ''));
    const subject = sanitizeHeaderLine(String(body.subject || ''));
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

    const cfg = getEmailProviderConfig();

    // 1. Resend HTTP API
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
          res.status(200).json({
            ok: false,
            delivered: false,
            configured: true,
            provider: 'resend',
            error: data.message || `Erreur Resend (${response.status})`,
          });
          return;
        }
        res.json({
          ok: true,
          delivered: true,
          configured: true,
          provider: 'resend',
          messageId: data.id || null,
        });
        return;
      } catch (err) {
        res.status(200).json({
          ok: false,
          delivered: false,
          configured: true,
          provider: 'resend',
          error: err instanceof Error ? err.message : 'Erreur réseau Resend.',
        });
        return;
      }
    }

    // 2. Nodemailer SMTP (Gmail App Password / Custom SMTP)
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

        res.json({
          ok: true,
          delivered: true,
          configured: true,
          provider: 'smtp',
          messageId: info.messageId,
        });
        return;
      } catch (err) {
        res.status(200).json({
          ok: false,
          delivered: false,
          configured: true,
          provider: 'smtp',
          error: err instanceof Error ? err.message : 'Échec d’envoi SMTP.',
        });
        return;
      }
    }

    // 3. No server mail provider configured yet — keep clean non-blocking response
    res.json({
      ok: true,
      delivered: false,
      configured: false,
      provider: 'none',
      reason: 'not_configured',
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
