# Module de Sécurité et de Gestion des Essais Gratuits — POS_TECH

Ce plan présente l'audit de l'existant POS_TECH et l'architecture complète pour empêcher les abus d'essais gratuits (un seul essai par identité commerciale), synchroniser un compte à rebours temps réel sur référence serveur et doter le Super Admin d'un centre de contrôle complet et audité.

## User Review & Critical Decisions

> [!IMPORTANT]
> Avant de lancer l'implémentation, merci de valider ou d'ajuster les choix d'intégration ci-dessous (des valeurs recommandées par défaut sont proposées).

- **Fournisseur OTP téléphone** : *(Recommandé)* **Supabase Auth Phone OTP (Twilio / Vonage)** ou **interface serveur générique configurable par variables d'environnement** (avec blocage d'activation d'essai tant que le numéro n'est pas vérifié côté serveur, sans code OTP stocké dans les journaux).
- **Protection anti-bot / CAPTCHA** : *(Recommandé)* **Cloudflare Turnstile** (léger, respectueux de la vie privée, natif avec Supabase Auth) activé dynamiquement lorsque le débit IP ou le score de risque augmente.
- **Durée de conservation anti-abus** : *(Recommandé)* **24 mois** après clôture/expiration pour les empreintes cryptographiques et signaux réseau, **5 ans** pour les journaux d'audit administratifs (conformément aux bonnes pratiques de minimisation des données).
- **Suppression d'entreprise** : *(Recommandé)* **Suppression logique uniquement** (`deleted_at`) sur les espaces clients ; le registre central d'essais et l'historique ne sont jamais liés en cascade destructive afin d'empêcher tout contournement par suppression/recréation.
- **Exécution serveur sécurisée** : *(Recommandé)* **Supabase Edge Functions + RPC PostgreSQL atomiques** comme source d'autorité (clé secrète HMAC stockée dans les secrets Supabase), réutilisant le relais e-mail SMTP/Resend déjà présent pour l'envoi des alertes.
- **Contrainte POS_TECH préservée** : Le bouton d'**essai gratuit indépendant** reste totalement séparé des **Tarifs (`Starter`, `Business`, `Premium`)** (toujours soumis à l'approbation du Super Admin), et aucun e-mail n'est pré-rempli par défaut.

---

## 1. Overview & Audit de l'Existant

### Ce qui existe déjà dans POS_TECH (réutilisé sans doublon)
- **Tables cœur** : entreprises (`tenants`), paramètres (`tenant_settings`), abonnements (`subscriptions` avec `trial_ends_at`, `max_users`, `max_products`, `max_stores`), configuration de l'essai indépendant (`saas_trial_config`), catalogue de plans (`saas_plans`), facturation (`saas_invoices`), profils & RBAC (`profiles`, `tenant_users`, `roles`, `permissions`, `role_permissions`), notifications (`notifications`, `email_notifications`) et audit (`audit_logs`).
- **Mécanismes serveur actuels** : création d'espace (`bootstrap_tenant_for_user`), lecture de durée restante serveur (`get_tenant_trial_status`), contrôle d'abonnement actif (`is_tenant_subscription_active`), déclencheur anti-falsification (`protect_subscription_fields`) et actions Super Admin (`admin_manage_tenant_license`).
- **Sécurité d'accès** : isolation multi-tenant par RLS sur les tables métier et gestion Super Admin centralisée.

### Failles & manques critiques identifiés
1. **Contournement par nouveau compte / e-mail / suppression** : la vérification actuelle ne contrôle que l'utilisateur connecté (`user_id`) et les abonnements en cours (`trialing`). Changer d'e-mail ou supprimer un espace (`ON DELETE CASCADE`) permet d'obtenir un nouvel essai gratuit.
2. **Identité commerciale incomplète** : aucun champ normalisé d'identifiant fiscal/numéro d'enregistrement (`tax_id`), aucune vérification OTP téléphone obligatoire ni registre central indépendant des suppressions.
3. **Absence de protection concurrente & d'idempotence** : la création d'essai ne pose ni verrou transactionnel ni clé d'idempotence, ce qui autorise des activations simultanées en double.
4. **Absence de moteur de risque & d'empreintes HMAC** : aucune notation `faible / moyen / élevé`, aucun suivi des signaux IP/appareil avec secret serveur, ni workflow de mise en revue manuelle.
5. **Compte à rebours et expiration incomplets** : l'interface actuelle n'affiche que les jours/heures (sans secondes ni barre de progression), `Paramètres` ne dispose pas d'un onglet *Abonnement et facturation → Essai gratuit*, l'expiration n'est pas persistée côté serveur (`trial_expired`), et aucun mécanisme anti-doublon d'alertes (7j, 3j, 24h, 6h, 1h, expiration) n'existe.
6. **Actions Super Admin insuffisamment tracées** : la prolongation de 7 jours (`extend_trial_7d`) ne demande ni justification obligatoire ni permission dédiée, et il n'existe pas d'onglet *Sécurité SaaS → Protection des essais gratuits*.

---

## 2. User Experience & Visual Design

### Parcours Utilisateur Clés
- **Inscription en essai gratuit indépendant** :
  1. Saisie du nom de l'entreprise, responsable, e-mail, téléphone, adresse/localisation et identifiant fiscal/commercial (optionnel mais recommandé).
  2. Vérification e-mail + vérification OTP téléphone (avec protection anti-bot si déclenchée).
  3. Évaluation serveur silencieuse (sans jamais révéler les règles internes) :
     - **Risque faible** → activation atomique de l'essai (`trial_active`) et accès immédiat.
     - **Risque moyen** → statut `pending_verification` avec demande de confirmation complémentaire (sans bloquer définitivement).
     - **Risque élevé** → statut `under_review`, activation suspendue et file d'examen Super Admin avec voie de contestation claire.
  4. **Employés supplémentaires** : ajoutés par invitation/création dans l'espace existant de l'entreprise sans jamais déclencher d'évaluation d'essai ni d'erreur anti-abus.
- **Compte à rebours dynamique (Tableau de bord + Paramètres)** :
  - Bandeau premium sur le **Tableau de bord** et vue détaillée dans **Paramètres → Abonnement et facturation → Essai gratuit** affichant :
    - Titre **« VOTRE ESSAI GRATUIT POS_TECH »** et nom du forfait testé.
    - Compteur temps réel synchronisé serveur : `JJ JOURS : HH HEURES : MM MINUTES : SS SECONDES` (chiffres tabulaires alignés).
    - Date de début, date d'expiration, barre de progression du temps consommé bornée entre `0 %` et `100 %`.
    - Bouton d'action **« Découvrir les abonnements »**.
  - Résistant au changement d'horloge locale et de fuseau horaire (offset serveur recalibré périodiquement + plancher monotone), synchronisé entre appareils.
- **Expiration & Conversion** :
  - Passage automatique en `trial_expired` côté serveur à échéance.
  - Écran **« ESSAI GRATUIT EXPIRÉ »** avec préservation intégrale des données commerciales, application des restrictions du forfait et présentation directe des abonnements payants (toujours via approbation Super Admin).
  - Dès passage à un abonnement payant (`converted_to_paid`), le compte à rebours s'arrête immédiatement et laisse place au résumé d'abonnement actif.
- **Panneau Super Admin — *Sécurité SaaS → Protection des essais gratuits*** :
  - Indicateurs temps réel : total essais, actifs, expirés, convertis en payants, refusés, en attente, tentatives d'abus détectées, proches de l'expiration.
  - Tableau filtrable : entreprise, responsable, coordonnées, dates, durée restante, barre de progression, statut et score de risque.
  - Tiroir de décision sécurisé : motifs détaillés de détection (visibles uniquement par le Super Admin), boutons *Approuver*, *Refuser*, *Suspendre*, *Prolonger*, *Accorder une exception*, avec **justification obligatoire** et **journal d'audit immuable**.

### Direction Visuelle
- Continuité directe avec l'identité **POS_TECH** : bleu profond (`#071B3B`) pour le bloc compteur serveur, bleu d'action (`#0866E9`) pour les CTA de conversion, émeraude (`#10B981`) pour l'état sain, ambre (`#F59E0B`) pour les alertes ≤ 3j et le risque moyen, rouge (`#EF4444`) pour les expirations et le risque élevé, surface neutre (`#F4F7FC`) en mode clair avec support complet du mode sombre existant.
- Chiffres tabulaires (`tabular-nums`) sur tous les compteurs, métriques et barres de progression pour éviter tout saut visuel chaque seconde.

---

## 3. Key Product Decisions & Trade-Offs

- **Empreintes cryptographiques HMAC-SHA256 côté serveur uniquement**
  - *Choix* : Normaliser les identifiants (e-mail minuscule/sans alias `+` Gmail/sans points Gmail, téléphone format E.164, identifiant fiscal alphanumérique majuscule, nom/ville normalisés) puis calculer des empreintes HMAC-SHA256 avec un secret serveur (`TRIAL_FINGERPRINT_SECRET`) avant stockage et recherche.
  - *Pourquoi* : Permet la déduplication exacte sans exposer ni stocker en clair les signaux sensibles dans le registre anti-abus. Les secrets ne quittent jamais le serveur.
- **Règle anti-faux-positif (IP, appareil, nom similaire)**
  - *Choix* : Aucun blocage automatique sur la seule base d'une IP partagée (Wi-Fi commercial, cybercafé, opérateur mobile), d'un appareil partagé ou d'une similitude de nom. Seuls des signaux forts confirmés (ex. e-mail normalisé vérifié, téléphone OTP ou identifiant fiscal déjà consommé) ou un cumul de signaux élèvent le score vers `under_review`.
  - *Pourquoi* : Protège les entreprises légitimes (ex. deux commerces voisins sur le même FAI haïtien) tout en bloquant la fraude structurée.
- **Source de vérité temporelle 100 % serveur**
  - *Choix* : Le serveur renvoie `server_now`, `starts_at`, `trial_ends_at`, `initial_duration_seconds` et `status`. Le frontend affiche une interpolation locale par seconde basée uniquement sur `(server_now + elapsed_monotonic)` et appelle une RPC serveur à l'atteinte de `0` pour confirmer et persister l'expiration.
  - *Pourquoi* : Empêche tout contournement en changeant l'heure, la date ou le fuseau horaire de l'appareil.
- **Concurrence, atomicité et idempotence**
  - *Choix* : Verrou transactionnel PostgreSQL (`pg_advisory_xact_lock`) sur les empreintes principales + table de clés d'idempotence (`idempotency_key` UNIQUE) lors de toute activation d'essai.
  - *Pourquoi* : Deux clics ou deux appels API simultanés ne peuvent jamais créer deux essais.

---

## 4. Technical Architecture & Data Strategy

### Diagramme d'architecture cible

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                         CLIENT REACT (POS_TECH)                              │
│  ┌────────────────┐  ┌─────────────────────┐  ┌───────────────────────────┐  │
│  │ Inscription    │  │ Compteur Temps Réel │  │ Super Admin               │  │
│  │ Essai & OTP    │  │ (Dashboard +        │  │ Sécurité SaaS →           │  │
│  │ (+ Turnstile)  │  │  Paramètres → Abo.) │  │ Protection des essais     │  │
│  └───────┬────────┘  └──────────┬──────────┘  └─────────────┬─────────────┘  │
└──────────┼──────────────────────┼───────────────────────────┼────────────────┘
           │ HTTPS / JWT          │ RPC Lecture / Sync        │ RPC Admin Auditée
           ▼                      ▼                           ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│              COUCHE SERVEUR AUTORITAIRE (SUPABASE EDGE FUNCTIONS)            │
│  • trial-otp (envoi/vérif OTP + rate-limit)                                  │
│  • trial-evaluate (normalisation + HMAC secret + score de risque)            │
│  • trial-activate (idempotence + verrou atomique + écriture registre)        │
│  • trial-lifecycle-cron (expiration auto + alertes 7j/3j/24h/6h/1h/0)        │
│  • trial-admin-action (permission spécifique + justification + audit)        │
└────────────────────────────────────┬─────────────────────────────────────────┘
                                     │ Service Role (exclusivement serveur)
                                     ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                    SUPABASE POSTGRESQL + RLS + PG_CRON                       │
│  ┌──────────────────────┐  ┌─────────────────────────┐  ┌─────────────────┐  │
│  │ tenants (+ tax_id,   │  │ trial_identity_registry │  │ trial_history   │  │
│  │  deleted_at)         │  │ (empreintes HMAC,       │  │ (permanente,    │  │
│  │ subscriptions        │  │  UNIQUE actifs, sans    │  │  sans cascade   │  │
│  │ (statuts étendus)    │  │  cascade destructive)   │  │  destructive)   │  │
│  └──────────────────────┘  └─────────────────────────┘  └─────────────────┘  │
│  ┌──────────────────────┐  ┌─────────────────────────┐  ┌─────────────────┐  │
│  │ trial_eligibility    │  │ trial_security_events   │  │ trial_alert_    │  │
│  │ (statut, score,      │  │ (journal immuable       │  │ dispatches      │  │
│  │  idempotency_key)    │  │  + rétention 24 mois)   │  │ (anti-doublon)  │  │
│  └──────────────────────┘  └─────────────────────────┘  └─────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Schéma de base de données & Migrations proposées (à la suite de `028`)

1. **Migration `029_trial_security_core.sql`** — Adaptation de l'existant & 4 tables principales :
   - **Extension `tenants`** : `registration_number TEXT`, `tax_id TEXT`, `normalized_name TEXT`, `phone_verified_at TIMESTAMPTZ`, `email_verified_at TIMESTAMPTZ`, `deleted_at TIMESTAMPTZ` (remplace la suppression physique).
   - **Extension `subscriptions`** : ajout des statuts `trial_expired`, `under_review`, `pending_verification`, `rejected`, `converted_to_paid`, colonne `initial_trial_seconds INTEGER`.
   - **Nouvelle permission RBAC** : `trial.override` (accordée exclusivement au rôle `super_admin` pour les exceptions/prolongations).
   - **`public.trial_identity_registry`** : registre central persistant (aucune FK `ON DELETE CASCADE`) :
     - `id UUID PK`, `identity_type TEXT` (`email_hmac`, `phone_hmac`, `tax_id_hmac`, `reg_number_hmac`, `owner_user_id`, `ip_hmac`, `device_hmac`, `business_name_city_hmac`), `identity_hash TEXT NOT NULL`, `source_tenant_id UUID` (`ON DELETE SET NULL`), `trial_consumed BOOLEAN`, `first_seen_at`, `last_seen_at`, `expires_at` (rétention).
     - **Contraintes UNIQUE partielles** sur `(identity_type, identity_hash)` lorsque `trial_consumed = TRUE` pour les identifiants forts (`email_hmac`, `phone_hmac`, `tax_id_hmac`, `reg_number_hmac`).
   - **`public.trial_eligibility`** : décision & score de risque :
     - `id UUID PK`, `tenant_id UUID UNIQUE` (`ON DELETE SET NULL`), `user_id UUID`, `idempotency_key TEXT UNIQUE`, `status TEXT CHECK (status IN ('eligible','pending_verification','under_review','approved','rejected','trial_active','trial_expired','converted_to_paid','suspended'))`, `risk_level TEXT CHECK (risk_level IN ('low','medium','high'))`, `risk_score INTEGER (0-100)`, `reason_codes JSONB` (privé Super Admin), `requires_captcha BOOLEAN`, `reviewed_by UUID`, `review_note TEXT`, `created_at`, `updated_at`.
   - **`public.trial_history`** : historique permanent des essais accordés (survit à la suppression logique) :
     - `id UUID PK`, `tenant_id UUID` (`ON DELETE SET NULL`), `tenant_name_snapshot TEXT`, `owner_email_hash TEXT`, `plan_code TEXT`, `started_at`, `initial_ends_at`, `effective_ends_at`, `initial_duration_seconds INTEGER`, `outcome TEXT` (`active`, `expired`, `converted_to_paid`, `suspended`, `revoked`), `is_exception BOOLEAN`, `exception_reason TEXT`, `granted_by UUID`, `created_at`, `closed_at`.
   - **`public.trial_security_events`** : journal append-only des événements et décisions :
     - `id UUID PK`, `tenant_id UUID`, `user_id UUID`, `actor_user_id UUID`, `event_type TEXT`, `severity TEXT`, `risk_score INTEGER`, `metadata JSONB` (sanitisé — jamais de mot de passe, PIN ou OTP), `ip_hash TEXT`, `created_at`.
   - **Tables d'appui minimales** : `trial_alert_dispatches` (UNIQUE `(tenant_id, threshold_key)` pour les paliers `7d`, `3d`, `24h`, `6h`, `1h`, `expired`), `trial_rate_limits` (limitation par IP/utilisateur/action) et `trial_disputes` (demandes de contestation de faux positif).

2. **Migration `030_trial_security_functions_rls.sql`** — Logique serveur atomique & RLS :
   - **RLS stricte** :
     - `trial_identity_registry` et `trial_security_events` : **aucun accès direct client** (lecture Super Admin uniquement pour l'audit via RLS/RPC).
     - `trial_eligibility` et `trial_history` : le tenant voit uniquement son propre statut public (`status`, dates, possibilité de contester) — **jamais** `risk_score` interne ni `reason_codes` ni règles de détection.
     - Trigger d'immuabilité sur `trial_security_events` (interdit `UPDATE` et `DELETE` hors purge légale planifiée).
     - Trigger renforcé sur `subscriptions` empêchant toute altération de `trial_ends_at`, `starts_at`, `initial_trial_seconds` ou `status` hors contexte serveur / Super Admin.
   - **Fonctions PostgreSQL atomiques (`SECURITY DEFINER`, `search_path = public`)** :
     - `evaluate_and_activate_trial(...)` : vérifie `idempotency_key`, pose `pg_advisory_xact_lock`, contrôle `trial_identity_registry`, enregistre `trial_eligibility` + `trial_history`, active l'essai uniquement si `low` (ou met en `pending_verification` / `under_review`).
     - `sync_and_expire_tenant_trial(p_tenant_id)` : renvoie l'horloge serveur exacte (`server_now`), la durée initiale, le pourcentage consommé et bascule atomiquement les essais dépassés vers `trial_expired`.
     - `process_trial_lifecycle_batch()` : tâche planifiée (`pg_cron` toutes les 15 min) pour expirer les essais échus et préparer les alertes uniques par palier (`7d`, `3d`, `24h`, `6h`, `1h`, `expired`).
     - `admin_trial_decision(p_tenant_id, p_action, p_reason, p_extend_days)` : contrôle `is_super_admin()` **et** la permission `trial.override`, exige une justification non vide pour toute exception/prolongation, met à jour `trial_history` et inscrit l'événement dans `trial_security_events` et `audit_logs`.
     - `convert_trial_to_paid(p_tenant_id, p_plan)` : arrête définitivement le compteur, marque `trial_history.outcome = 'converted_to_paid'`, met `trial_eligibility.status = 'converted_to_paid'` et active le forfait payant.
     - `purge_expired_trial_anti_abuse_data()` : purge planifiée respectant la durée de conservation configurée (24 mois signaux réseau / 5 ans audit).

3. **Edge Functions Supabase (couche secrète)** :
   - Gestion de la clé `TRIAL_FINGERPRINT_SECRET` (HMAC-SHA256) jamais exposée au navigateur.
   - Normalisation serveur stricte des e-mails, téléphones (E.164), identifiants fiscaux et adresses.
   - Vérification OTP téléphone et Turnstile CAPTCHA, limitation de débit (rate-limiting), et dispatch d'alertes e-mail (réutilisant le transport SMTP/Resend configuré).
   - **Réutilisation dans l'application** : mise à jour de `email_notifications.notification_type` pour accepter `'trial_reminder'` et `'trial_expired'`, et ajout d'un onglet **Abonnement et facturation → Essai gratuit** dans `Paramètres` ainsi que **Sécurité SaaS → Protection des essais gratuits** dans le panneau Super Admin.

### Garanties de sécurité clés (intégrées dès la conception)
- **Secrets strictement côté serveur** : les clés HMAC, clés OTP, clés CAPTCHA secrètes et clés de service résident exclusivement dans l'environnement serveur (Edge Functions / variables d'environnement non préfixées `VITE_`).
- **Isolation multi-tenant & moindre privilège** : chaque requête est filtrée par `tenant_id` via RLS, les administrateurs d'entreprise ne peuvent jamais modifier/prolonger un essai ni consulter les signaux internes anti-abus, et aucun mot de passe, code PIN ou code OTP n'est jamais journalisé.
- **Protection anti-falsification & anti-concurrence** : toutes les décisions d'éligibilité, dates d'expiration et transitions d'état sont atomiques côté PostgreSQL avec clés d'idempotence et verrous transactionnels.

### Plan d'exécution par étapes (après votre validation)
1. **Base de données & migrations (`029`, `030`)** + mise à jour du fichier SQL maître `POS_TECH_FULL_DATABASE_IMPORT.sql`.
2. **Registre central & moteur de normalisation / score de risque** (fonctions serveur + Edge Functions Supabase).
3. **Contrôles d'inscription, OTP & contestation** (intégration fluide au formulaire d'essai indépendant sans toucher aux Tarifs).
4. **Compte à rebours temps réel synchronisé serveur** (bandeau Tableau de bord + onglet *Paramètres → Abonnement et facturation → Essai gratuit*).
5. **Alertes automatiques multi-paliers & conversion** (`7j`, `3j`, `24h`, `6h`, `1h`, `expiration`, déduplication serveur).
6. **Panneau Super Admin** (*Sécurité SaaS → Protection des essais gratuits* avec KPI, tableau, examen des motifs, actions justifiées et journaux d'audit).
7. **Suite de tests de sécurité & documentation** couvrant les 12 scénarios obligatoires (nouveau compte, changement d'e-mail, réutilisation téléphone/NIF, même réseau IP, multi-employés, suppression/recréation, requêtes simultanées, falsification horloge, reconnexion, expiration, exception Super Admin, conversion payante).
