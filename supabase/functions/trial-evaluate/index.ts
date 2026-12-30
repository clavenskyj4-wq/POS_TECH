// Supabase Edge Function: trial-evaluate
// Computes server-side HMAC-SHA256 fingerprints with TRIAL_FINGERPRINT_SECRET,
// checks optional Cloudflare Turnstile CAPTCHA, and invokes atomic PostgreSQL RPC.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  CORS_HEADERS,
  extractClientIp,
  hmacSha256Hex,
  normalizeEmailForTrial,
  normalizePhoneForTrial,
  normalizeTaxIdForTrial,
  normalizeTextForTrial,
  verifyTurnstileToken,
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
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Authentification requise.' }), {
        status: 401,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const fingerprintSecret = Deno.env.get('TRIAL_FINGERPRINT_SECRET') || '';
    const turnstileSecret = Deno.env.get('TURNSTILE_SECRET_KEY') || '';

    if (!fingerprintSecret || fingerprintSecret.length < 16) {
      return new Response(
        JSON.stringify({ error: 'Configuration serveur de sécurité incomplète (TRIAL_FINGERPRINT_SECRET).' }),
        { status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const body = await req.json();
    const clientIp = extractClientIp(req);

    // Mandatory Turnstile verification when configured on server
    const captchaPassed = await verifyTurnstileToken(turnstileSecret || undefined, body.turnstile_token, clientIp);
    if (turnstileSecret && !captchaPassed) {
      return new Response(JSON.stringify({ error: 'Vérification anti-bot requise ou échouée.' }), {
        status: 403,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    const normEmail = normalizeEmailForTrial(body.email || '');
    const normPhone = normalizePhoneForTrial(body.phone || '');
    const normTax = normalizeTaxIdForTrial(body.tax_id || '');
    const normReg = normalizeTaxIdForTrial(body.registration_number || '');
    const normNameCity = `${normalizeTextForTrial(body.name || '')}|${normalizeTextForTrial(body.city || '')}`;
    const rawDevice = String(body.device_signal || '').trim();

    const [emailHash, phoneHash, taxHash, regHash, ipHash, deviceHash, nameCityHash] =
      await Promise.all([
        normEmail ? hmacSha256Hex(fingerprintSecret, `email:${normEmail}`) : Promise.resolve(null),
        normPhone ? hmacSha256Hex(fingerprintSecret, `phone:${normPhone}`) : Promise.resolve(null),
        normTax ? hmacSha256Hex(fingerprintSecret, `tax:${normTax}`) : Promise.resolve(null),
        normReg ? hmacSha256Hex(fingerprintSecret, `reg:${normReg}`) : Promise.resolve(null),
        clientIp && clientIp !== 'unknown'
          ? hmacSha256Hex(fingerprintSecret, `ip:${clientIp}`)
          : Promise.resolve(null),
        rawDevice ? hmacSha256Hex(fingerprintSecret, `dev:${rawDevice}`) : Promise.resolve(null),
        hmacSha256Hex(fingerprintSecret, `nc:${normNameCity}`),
      ]);

    const idempotencyKey =
      req.headers.get('idempotency-key') || body.idempotency_key || crypto.randomUUID();

    const { data, error } = await userClient.rpc('evaluate_and_activate_trial', {
      p_idempotency_key: idempotencyKey,
      p_name: body.name,
      p_business_type: body.business_type || 'Commerce général',
      p_email: body.email,
      p_phone: body.phone || null,
      p_city: body.city || 'Port-au-Prince',
      p_address: body.address || null,
      p_currency: body.currency || 'HTG',
      p_currency_symbol: body.currency_symbol || 'G',
      p_tax_rate: Number(body.tax_rate ?? 10),
      p_tax_id: body.tax_id || null,
      p_registration_number: body.registration_number || null,
      p_email_hash: emailHash,
      p_phone_hash: phoneHash,
      p_tax_id_hash: taxHash,
      p_reg_number_hash: regHash,
      p_ip_hash: ipHash,
      p_device_hash: deviceHash,
      p_name_city_hash: nameCityHash,
      p_phone_verified: Boolean(body.phone_verified),
      p_email_verified: Boolean(body.email_verified),
      p_captcha_passed: captchaPassed,
    });

    if (error) {
      return new Response(JSON.stringify({ error: error.message }), {
        status: 400,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur serveur.' }),
      { status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  }
});
