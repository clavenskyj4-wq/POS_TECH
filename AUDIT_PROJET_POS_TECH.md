# Audit Technique & Sécurité — POS_TECH

**Date** : 18 décembre 2026  
**Périmètre analysé** : `server.ts`, `src/server/*`, `supabase/functions/*`, `supabase/migrations/029–030`, `src/services/*`, `src/contexts/AuthContext.tsx`, `src/database/supabaseClient.ts`, `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `metadata.json`, `.env.example`  
**Statut compilation & typage** : `vite build` réussi · `tsc --noEmit` sans erreur

---

## 1. Corrections déjà appliquées et vérifiées

| Priorité | Domaine | Fichier (ligne) | Problème constaté | Correctif appliqué | Statut |
|---|---|---|---|---|---|
| Haute | Protection anti-bot | `supabase/functions/trial-evaluate/index.ts` (57) | Quand `TURNSTILE_SECRET_KEY` était configuré, omettre `turnstile_token` permettait de contourner le blocage. | Rejet HTTP `403` pour tout jeton manquant ou invalide dès que `TURNSTILE_SECRET_KEY` est défini. | Corrigé |
| Haute | Sécurité tâche planifiée | `supabase/functions/trial-lifecycle-cron/index.ts` (16) | Si `CRON_SECRET` n'était pas renseigné, la fonction s'exécutait sans authentification avec les privilèges administrateur ; comparaison sensible au timing (`!==`). | Refus par défaut (HTTP `500`) si `CRON_SECRET` est absent et vérification en temps constant via `timingSafeEqualStrings`. | Corrigé |
| Moyenne | Vérification OTP | `supabase/functions/trial-otp/index.ts` (143) & `supabase/functions/_shared/crypto.ts` | La comparaison des empreintes HMAC des codes OTP utilisait `!==`. | Ajout de `timingSafeEqualStrings` et passage de la vérification OTP en comparaison à temps constant. | Corrigé |
| Moyenne | Relais e-mail serveur | `server.ts` (327) & `src/services/approvalEmailService.ts` (334) | `/api/emails/send` ignorait la vérification d'origine lorsque les en-têtes `Origin`/`Referer` étaient absents et n'avait pas de limite de taille sur le corps du message. | Exigence de l'en-tête `X-Requested-With: POS_TECH` (ajouté côté client), maintien du contrôle d'origine, et plafonnement (`subject` 200 car., `html` 150 Ko, `text` 50 Ko). | Corrigé |
| Moyenne | Étiquettes imprimables | `src/services/barcodeLabelService.ts` (180) | L'URL `image_data_url` d'un modèle importé était injectée dans l'attribut `src` HTML sans validation regex stricte ni échappement. | Validation stricte `^data:image/(png|jpeg|jpg|webp);base64,...` et échappement HTML avant insertion. | Corrigé |

---

## 2. Protections déjà vérifiées et saines

| Domaine | Fichier | Protection en place |
|---|---|---|
| Proxy d'images externes | `src/server/productImageSearch.ts` | Schémas `http:`/`https:` uniquement, résolution DNS, blocage des IP privées/locales/métadonnées, max 3 redirections, filtrage MIME image et limite de 6 Mo. |
| Mots de passe | `server.ts` | Hachage `scrypt` avec sel aléatoire par utilisateur, comparaison `crypto.timingSafeEqual`, et limitation du nombre de tentatives par IP sur `/api/auth/verify-password` et `/api/auth/admin-reset/verify`. |
| Connexion Google | `src/services/googleAuthService.ts` | Jeton OAuth conservé uniquement en mémoire (jamais persisté dans `localStorage` ni `sessionStorage`). |
| Base Supabase (RLS) | `supabase/migrations/030_trial_security_functions_rls.sql` | RLS activée sur les 8 tables de sécurité des essais, registre et journaux réservés au Super Admin, `pg_cron` corrigé avec chaînes SQL à guillemets simples. |
| En-têtes e-mail | `server.ts` | Suppression des retours à la ligne (`CR`/`LF`) et validation des adresses destinataire et `replyTo`. |
| Frontière des secrets | `src/` | Aucune clé privée (`service_role`, SMTP, Resend) exposée côté navigateur ; seules `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` et `VITE_APP_MODE` sont lues côté client. |
| Syntaxe serveur | `server.ts` | `node --check server.ts` validé sous Node `v22.24.0`. |

---

## 3. Ce qu'il faut configurer avant la mise en production

### A. Variables d'environnement serveur (`.env` / plateforme d'hébergement)
| Variable | Obligatoire | Rôle |
|---|---|---|
| `VITE_SUPABASE_URL` | Oui | URL du projet Supabase. |
| `VITE_SUPABASE_ANON_KEY` | Oui | Clé publique anonyme Supabase. |
| `SESSION_SECRET` | Oui (prod) | Clé stable pour signer les codes OTP de réinitialisation admin. |
| `TRIAL_FINGERPRINT_SECRET` | Oui (prod) | Clé stable (32+ octets) pour les empreintes anti-abus HMAC-SHA256. **Sans elle, les empreintes changent à chaque redémarrage.** |
| `TRIAL_OTP_SECRET` | Oui (prod) | Clé stable (32+ octets) pour hacher les codes OTP téléphone. |
| `RESEND_API_KEY` & `RESEND_FROM` | Recommandé (ou SMTP) | Envoi des e-mails transactionnels via Resend. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Alternative à Resend | Envoi des e-mails transactionnels via serveur SMTP. |
| `SMS_WEBHOOK_URL` & `SMS_API_KEY` | Optionnel | Passerelle SMS pour la vérification OTP du téléphone lors des essais gratuits. |
| `TURNSTILE_SECRET_KEY` & `VITE_TURNSTILE_SITE_KEY` | Optionnel* | Protection anti-bot Cloudflare Turnstile (*voir point B ci-dessous avant d'activer*). |

### B. Base de données Supabase & Edge Functions
1. Exécuter dans **Supabase SQL Editor** (dans l'ordre) :
   - `supabase/migrations/029_trial_security_core.sql`
   - `supabase/migrations/030_trial_security_functions_rls.sql`  
   *(Ou importer le script complet `supabase/POS_TECH_FULL_DATABASE_IMPORT.sql`.)*
2. Ajouter les secrets dans **Supabase → Edge Functions → Secrets** :
   - `TRIAL_FINGERPRINT_SECRET` (même valeur que côté `server.ts`)
   - `TRIAL_OTP_SECRET` (même valeur que côté `server.ts`)
   - `CRON_SECRET` (**désormais obligatoire** pour autoriser `trial-lifecycle-cron`)
   - Optionnels : `SMS_WEBHOOK_URL`, `SMS_API_KEY`, `TURNSTILE_SECRET_KEY`
3. Déployer les 3 Edge Functions :
   ```bash
   supabase functions deploy trial-evaluate
   supabase functions deploy trial-otp
   supabase functions deploy trial-lifecycle-cron
   ```
4. Si l'extension `pg_cron` n'est pas activée dans Supabase, configurer un planificateur externe qui appelle `trial-lifecycle-cron` toutes les **15 minutes** avec l'en-tête `x-cron-secret`.

### C. Domaines & CORS
- **CORS Edge Functions** (`supabase/functions/_shared/crypto.ts`) : remplacer `Access-Control-Allow-Origin: '*'` par votre domaine de production exact une fois déployé.
- **Firebase Auth (connexion Google)** : ajouter votre domaine de production dans les **domaines autorisés** de la console Firebase.

---

## 4. Points restants à corriger / décisions à prendre

| Priorité | Élément | Emplacement | Constat & recommandation |
|---|---|---|---|
| **Haute** | Dépendance `xlsx@0.18.5` | `package.json`, `src/services/productImportService.ts`, `src/services/reportService.ts` | `bun audit` remonte **2 alertes élevées** (pollution de prototype `<0.19.3` et déni de service par regex `<0.20.2`). Remplacer par `exceljs` ou la version officielle corrigée de SheetJS. |
| **Moyenne** | Widget Cloudflare Turnstile absent | `src/pages/RegisterPage.tsx`, `.env.example` | `VITE_TURNSTILE_SITE_KEY` est déclaré mais aucun widget Turnstile n'est encore rendu dans le formulaire d'inscription. **Ne pas activer `TURNSTILE_SECRET_KEY`** avant d'avoir intégré le widget, sinon les inscriptions seront bloquées (HTTP `403`). |
| **Modérée** | Dépendances de build (`glob`, `minimatch`) | `vite-plugin-pwa > workbox-build` | `bun audit` remonte **4 alertes modérées** uniquement côté outil de build (non livrées dans le bundle client). Mettre à jour lorsque `vite-plugin-pwa` publiera une version corrigée. |
| **À confirmer** | E-mail Super Admin / support codé en dur | `src/utils/superAdminAuth.ts`, `src/pages/LandingPage.tsx`, `src/layouts/MainLayout.tsx`, `src/utils/landingI18n.ts`, migrations SQL `008`, `017`, `019`, `020`, `022`, `026` | L'adresse `manofthetech22@gmail.com` est codée en dur comme Super Admin et contact support. Vérifier que c'est bien le compte souhaité en production (sinon le remplacer dans le code **et** les migrations SQL). |
| **Mineure** | Cohérence de nommage | `metadata.json` vs `index.html` / UI | `metadata.json` porte le nom `"POS PRO"` alors que l'interface et le manifeste PWA utilisent `POS_TECH`. |

---

## 5. Résumé `bun audit`

- **2 vulnérabilités élevées** : `xlsx@0.18.5` (dépendance directe — import/export Excel)
- **4 vulnérabilités modérées** : `glob@11.1.0` et `minimatch@10.2.6 / 5.1.9` (dépendances transitives de build via `vite-plugin-pwa > workbox-build`)

---

## 6. Checklist rapide de mise en production

- [ ] Secrets `.env` stables renseignés (`SESSION_SECRET`, `TRIAL_FINGERPRINT_SECRET`, `TRIAL_OTP_SECRET`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`)
- [ ] Service e-mail configuré (Resend ou SMTP) et testé
- [ ] Passerelle SMS configurée (optionnel mais recommandé pour OTP téléphone)
- [ ] Migrations SQL `029` et `030` exécutées sur Supabase
- [ ] Secrets Edge Functions définis (incluant `CRON_SECRET`)
- [ ] Edge Functions `trial-evaluate`, `trial-otp`, `trial-lifecycle-cron` déployées
- [ ] `pg_cron` vérifié ou appel planifié toutes les 15 min configuré
- [ ] CORS des Edge Functions restreint au domaine final
- [ ] Domaine final autorisé dans Firebase Auth (connexion Google)
- [ ] `xlsx` remplacé par `exceljs` ou version corrigée de SheetJS
- [ ] Widget Turnstile intégré côté inscription (si `TURNSTILE_SECRET_KEY` est activé)
- [ ] Confirmation de l'e-mail Super Admin (`manofthetech22@gmail.com`)
