// Supabase Edge Function: trial-lifecycle-cron
// Scheduled batch worker that expires overdue trials and dispatches deduplicated alerts.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { CORS_HEADERS, timingSafeEqualStrings } from '../_shared/crypto.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const cronSecret = (Deno.env.get('CRON_SECRET') || '').trim();

    if (!cronSecret) {
      return new Response(
        JSON.stringify({ error: 'CRON_SECRET serveur non configuré.' }),
        { status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const provided = (req.headers.get('x-cron-secret') || '').trim();
    if (!timingSafeEqualStrings(provided, cronSecret)) {
      return new Response(JSON.stringify({ error: 'Non autorisé.' }), {
        status: 401,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const { data, error } = await admin.rpc('process_trial_lifecycle_batch');
    if (error) {
      return new Response(JSON.stringify({ error: error.message }), {
        status: 500,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Erreur cron essai.' }),
      { status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  }
});
