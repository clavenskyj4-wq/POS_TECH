# Module de Sécurité et de Gestion des Essais Gratuits — POS_TECH

## 1. Déploiement Supabase

1. Exécutez dans **Supabase SQL Editor** (dans cet ordre) :
   - `supabase/migrations/029_trial_security_core.sql`
   - `supabase/migrations/030_trial_security_functions_rls.sql`
   *(Les deux migrations sont déjà incluses à la fin de `supabase/POS_TECH_FULL_DATABASE_IMPORT.sql`.)*
2. Configurez les **secrets serveur** (jamais exposés côté React) dans **Supabase → Edge Functions → Secrets** et/ou dans l'environnement serveur Node (`server.ts`) :
   - `TRIAL_FINGERPRINT_SECRET` (clé aléatoire 32+ octets pour HMAC-SHA256)
   - `TRIAL_OTP_SECRET` (clé aléatoire 32+ octets pour le hachage des codes OTP)
   - `TURNSTILE_SECRET_KEY` (optionnel — protection anti-bot Cloudflare Turnstile)
   - `SMS_WEBHOOK_URL` / `SMS_API_KEY` (optionnel — passerelle SMS Twilio/Vonage)
   - `CRON_SECRET` (optionnel — protection de la fonction planifiée `trial-lifecycle-cron`)
3. Déployez les Edge Functions :
   - `supabase functions deploy trial-evaluate`
   - `supabase functions deploy trial-otp`
   - `supabase functions deploy trial-lifecycle-cron`
4. Si `pg_cron` n'est pas activé sur votre projet Supabase, appelez `trial-lifecycle-cron` toutes les 15 minutes depuis un planificateur externe avec l'en-tête `x-cron-secret`.

## 2. Vérification des 12 scénarios obligatoires

| # | Scénario | Résultat attendu |
|---|---|---|
| 1 | Nouvelle entreprise (coordonnées inédites, OTP validé) | `risk_level = low`, `status = trial_active`, essai activé atomiquement et inscrit dans `trial_identity_registry` + `trial_history`. |
| 2 | Entreprise déjà inscrite avec un autre e-mail (téléphone/NIF/propriétaire identique) | Détecté dans `trial_identity_registry`, `risk_level = high`, `status = under_review`, activation suspendue pour revue Super Admin. |
| 3 | Téléphone normalisé ou identifiant fiscal réutilisé | Contrainte UNIQUE partielle `uq_trial_registry_strong_consumed` + détection `duplicate_phone_number` / `duplicate_tax_id`. |
| 4 | Deux entreprises légitimes partageant le même réseau IP | Signal faible (`shared_ip_signal`, +8 pts) uniquement → **pas de blocage automatique**. |
| 5 | Plusieurs employés ajoutés à la même entreprise | Utilisent `tenant_users` rattaché au tenant existant ; `evaluate_and_activate_trial` n'est jamais déclenché. |
| 6 | Compte/espace supprimé logiquement (`deleted_at`) puis recréé | Les empreintes persistent dans `trial_identity_registry` et `trial_history` (aucune cascade `ON DELETE CASCADE`). |
| 7 | Deux requêtes simultanées pour activer un essai | Sérialisées via `pg_advisory_xact_lock` + dédupliquées via `idempotency_key` UNIQUE. |
| 8 | Utilisateur tentant de modifier `trial_ends_at` ou l'horloge locale | Trigger `trg_protect_subscription_fields` rejette tout UPDATE client ; `TrialCountdownCard` utilise un plancher monotone + `server_now`. |
| 9 | Actualisation / reconnexion / multi-appareils | Reprise exacte à partir de `trial_ends_at` et `server_now` renvoyés par `sync_and_expire_tenant_trial`. |
| 10 | Expiration de la période d'essai | Transition atomique vers `trial_expired`, écran **« ESSAI GRATUIT EXPIRÉ »**, données préservées, alerte unique enregistrée dans `trial_alert_dispatches`. |
| 11 | Exception ou prolongation par le Super Admin | Requiert `is_super_admin()` + permission `trial.override` + justification obligatoire (≥ 5 caractères) + trace immuable dans `trial_security_events` et `audit_logs`. |
| 12 | Conversion vers un abonnement payant | `convert_trial_to_paid` arrête le compte à rebours, passe `trial_eligibility.status = converted_to_paid` et affiche l'abonnement actif. |

## 3. Confidentialité & Rétention

- Aucun mot de passe, code PIN ou code OTP n'est enregistré en clair dans les journaux (`trial_security_events`, `trial_otp_verifications`).
- Les identifiants sensibles sont stockés sous forme d'empreintes HMAC-SHA256 calculées exclusivement côté serveur.
- La fonction `purge_expired_trial_anti_abuse_data(24, 5)` applique la rétention (24 mois signaux réseau / 5 ans audit).
- Les faux positifs peuvent être contestés directement depuis **Paramètres → Abonnement et facturation → Déposer une contestation**.
