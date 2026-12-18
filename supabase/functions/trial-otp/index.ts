// Supabase Edge Function: trial-otp
// Sends and verifies 6-digit phone OTPs with HMAC-SHA256 code hashing and rate-limiting.
// Never logs plaintext OTP codes.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  CORS_HEADERS,
  hmacSha256Hex,
  normalizePhoneForTrial,
  timingSafeEqualStrings,
} from '../_shared/crypto.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Méthode non autorisée.' }), {
      status: 405,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const otpSecret = Deno.env.get('TRIAL_OTP_SECRET') || Deno.env.get('TRIAL_FINGERPRINT_SECRET') || '';
    const smsWebhook = Deno.env.get('SMS_WEBHOOK_URL') || '';
    const smsApiKey = Deno.env.get('SMS_API_KEY') || '';

    if (!otpSecret || otpSecret.length < 16) {
      return new Response(JSON.stringify({ error: 'Secret OTP serveur manquant.' }), {
        status: 500,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const body = await req.json();
    const action = String(body.action || 'send');
    const phone = normalizePhoneForTrial(body.phone || '');

    if (!phone || phone.replace(/\D/g, '').length < 7) {
      return new Response(JSON.stringify({ error: 'Numéro de téléphone invalide.' }), {
        status: 400,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    const phoneHash = await hmacSha256Hex(otpSecret, `otp_phone:${phone}`);

    if (action === 'send') {
      // Rate limit: max 4 OTP requests per 15 minutes per phone hash
      const bucketKey = `otp_send:${phoneHash}`;
      const { data: rl } = await admin
        .from('trial_rate_limits')
        .select('*')
        .eq('bucket_key', bucketKey)
        .maybeSingle();

      const now = Date.now();
      if (rl && rl.blocked_until && new Date(rl.blocked_until).getTime() > now) {
        return new Response(
          JSON.stringify({ error: 'Trop de demandes de code. Réessayez dans quelques minutes.' }),
          { status: 429, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
        );
      }

      const inWindow = rl && now - new Date(rl.window_started_at).getTime() < 15 * 60_000;
      const nextCount = inWindow ? rl.attempt_count + 1 : 1;
      await admin.from('trial_rate_limits').upsert({
        bucket_key: bucketKey,
        action_type: 'otp_send',
        attempt_count: nextCount,
        window_started_at: inWindow ? rl.window_started_at : new Date().toISOString(),
        blocked_until: nextCount >= 4 ? new Date(now + 15 * 60_000).toISOString() : null,
        updated_at: new Date().toISOString(),
      });

      const codeBytes = new Uint32Array(1);
      crypto.getRandomValues(codeBytes);
      const code = String(100000 + (codeBytes[0] % 900000));
      const codeHash = await hmacSha256Hex(otpSecret, `otp:${phoneHash}:${code}`);
      const expiresAt = new Date(now + 10 * 60_000).toISOString();

      await admin.from('trial_otp_verifications').insert({
        phone_hash: phoneHash,
        code_hash: codeHash,
        expires_at: expiresAt,
      });

      // Deliver via configured SMS webhook (Twilio/Vonage/custom gateway)
      if (smsWebhook) {
        await fetch(smsWebhook, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(smsApiKey ? { Authorization: `Bearer ${smsApiKey}` } : {}),
          },
          body: JSON.stringify({
            to: phone,
            message: `POS_TECH : votre code de vérification est ${code} (valable 10 minutes).`,
          }),
        });
      }

      await admin.from('trial_security_events').insert({
        event_type: 'trial_otp_requested',
        severity: 'info',
        metadata: { channel: smsWebhook ? 'sms_webhook' : 'unconfigured' },
      });

      return new Response(
        JSON.stringify({
          ok: true,
          delivered: Boolean(smsWebhook),
          expires_at: expiresAt,
        }),
        { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    if (action === 'verify') {
      const code = String(body.code || '').replace(/\D/g, '');
      if (code.length !== 6) {
        return new Response(JSON.stringify({ error: 'Code à 6 chiffres requis.' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const { data: rec } = await admin
        .from('trial_otp_verifications')
        .select('*')
        .eq('phone_hash', phoneHash)
        .is('verified_at', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!rec || new Date(rec.expires_at).getTime() < Date.now() || rec.attempts >= rec.max_attempts) {
        return new Response(JSON.stringify({ ok: false, error: 'Code expiré ou invalide.' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const expectedHash = await hmacSha256Hex(otpSecret, `otp:${phoneHash}:${code}`);
      if (!timingSafeEqualStrings(expectedHash, String(rec.code_hash || ''))) {
        await admin
          .from('trial_otp_verifications')
          .update({ attempts: rec.attempts + 1 })
          .eq('id', rec.id);
        await admin.from('trial_security_events').insert({
          event_type: 'trial_otp_failed',
          severity: 'warning',
          metadata: { attempts: rec.attempts + 1 },
        });
        return new Response(JSON.stringify({ ok: false, error: 'Code de vérification incorrect.' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      await admin
        .from('trial_otp_verifications')
        .update({ verified_at: new Date().toISOString() })
        .eq('id', rec.id);
      await admin.from('trial_security_events').insert({
        event_type: 'trial_otp_verified',
        severity: 'info',
        metadata: {},
      });

      return new Response(JSON.stringify({ ok: true, verified: true, phone_hash: phoneHash }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ error: 'Action inconnue.' }), {
      status: 400,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur OTP serveur.' }),
      { status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  }
});
