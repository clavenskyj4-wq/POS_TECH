# POS_TECH Édition Bureau — Génération de l'Installateur Windows (`.exe`)

Ce dossier `desktop/` contient une édition **autonome et indépendante** de POS_TECH conçue pour être livrée à vos clients sous forme d'un véritable assistant d'installation Windows (`POS_TECH_Setup_1.0.0.exe`).

## Caractéristiques de cette édition `.exe`

1. **Installateur Windows NSIS standard (`x64` 64 bits & `ia32` 32 bits)** :
   - Assistant d'installation complet (choix du dossier d'installation, raccourci Bureau, menu Démarrer, désinstallateur Windows).
2. **Configuration administrateur au premier démarrage** :
   - Au tout premier lancement après l'installation, le logiciel demande uniquement les informations de l'entreprise, l'**adresse e-mail** et le **mot de passe administrateur**.
   - Aucun module de tarifs SaaS, aucun essai 7 jours, aucun espace Super Admin, aucune création ou bascule multi-entreprises.
3. **Données enregistrées localement sur le disque dur** :
   - Toutes les données (catalogue, ventes, caisse, clients, fournisseurs, employés, journaux) sont enregistrées de façon atomique sur le disque dur dans :
     `%APPDATA%\pos-tech-desktop\data\pos_tech_store.json`
   - Des sauvegardes automatiques quotidiennes (14 derniers jours) sont également conservées dans `%APPDATA%\pos-tech-desktop\data\backups\`, avec possibilité de sauvegarde manuelle depuis **Paramètres → Créer une sauvegarde sur le disque** ou **Fichier → Sauvegarder**.
4. **Désinstallation avec purge complète des données locales** :
   - Le désinstallateur demande si vous souhaitez exporter les données POS_TECH avant la suppression. Si vous acceptez, la base locale et les sauvegardes automatiques sont copiées dans un dossier horodaté `Documents\POS_TECH_Sauvegarde_...`.
   - Après ce choix, le dossier local sous `%APPDATA%\pos-tech-desktop` est purgé. Une nouvelle installation repart donc sur la configuration initiale et redemande la création du compte administrateur.
   - Une désinstallation silencieuse ne peut pas afficher ce choix : elle purge les données sans export.
   - Les sauvegardes exportées manuellement vers un autre emplacement, par exemple Documents ou une clé USB, ne sont pas supprimées.
5. **Sauvegarde Google facultative** :
   - POS_TECH ne crée pas de compte Google. Il faut configurer l’accès Google Cloud ci-dessous, puis connecter un compte Google existant dans **Paramètres → Google Drive / Sheets**.
   - La base locale reste la référence. Après consentement, POS_TECH synchronise les tables vers un classeur Sheets privé avec un onglet **Vue d’ensemble**, des onglets nommés en français, des titres et en-têtes mis en forme, des lignes alternées, des filtres et des volets figés. Drive conserve aussi une sauvegarde JSON quotidienne (rétention de 30 jours).
   - Les identifiants OAuth sont stockés sur l’ordinateur; le secret client et le jeton de renouvellement sont chiffrés via le stockage sécurisé de Windows. Déconnecter POS_TECH retire l’autorisation locale, mais ne supprime pas les fichiers déjà créés dans Drive.
   - Les champs dont le nom indique un mot de passe, PIN, jeton, secret ou clé API sont exclus des exports. Les autres données métier/personnelles peuvent être synchronisées; l’écran Paramètres demande un consentement explicite avant la connexion.

## Configurer la sauvegarde Google Drive et Google Sheets

Cette configuration est nécessaire une seule fois par projet OAuth. Elle requiert un compte Google, un accès à Google Cloud Console et une connexion Internet. Les noms des menus Google peuvent varier légèrement selon l’interface.

### A. Créer/configurer le projet Google Cloud

1. Connectez-vous à [Google Cloud Console](https://console.cloud.google.com/) avec le compte Google qui gérera le projet.
2. Dans le sélecteur de projet en haut de la page, cliquez sur **Nouveau projet**, donnez-lui un nom reconnaissable (par exemple `POS_TECH Cloud Backup`), créez-le puis sélectionnez-le. Aucune création de compte Gmail par POS_TECH n’est faite.
3. Ouvrez **API et services → Bibliothèque** (ou **APIs & Services → Library**), recherchez et activez les deux API suivantes :
   - **Google Drive API**
   - **Google Sheets API**
4. Ouvrez la configuration de l’écran de consentement OAuth. Selon la console, elle se trouve sous **Google Auth Platform** ou **API et services → Écran de consentement OAuth**.
5. Configurez la marque de l’application : nom (`POS_TECH` ou le nom de votre organisation), adresse e-mail d’assistance et coordonnées demandées par Google.
6. Configurez l’audience :
   - **Externe** pour un compte Google personnel (`@gmail.com`) ou des utilisateurs en dehors de votre organisation Google Workspace.
   - **Interne** uniquement si tous les utilisateurs appartiennent à la même organisation Google Workspace et que cette option est disponible.
7. Dans **Accès aux données** (ou **Data access**), ajoutez les autorisations demandées par POS_TECH si Google vous demande de les déclarer :
   - `openid`
   - `email`
   - `https://www.googleapis.com/auth/drive.file`
   - `https://www.googleapis.com/auth/spreadsheets`
8. Si l’application est en mode **Test**, ouvrez **Google Auth Platform → Audience → Utilisateurs test** (*Test users*), cliquez sur **Ajouter des utilisateurs** (*Add users*), saisissez l’adresse Google exacte qui sera utilisée dans POS_TECH, puis enregistrez. Ajoutez chaque compte qui doit se connecter, y compris le vôtre. Vérifiez que vous êtes dans le même projet Google Cloud que celui où le client OAuth a été créé.

### B. Créer l’identifiant OAuth de type Bureau

1. Dans la console, ouvrez **Google Auth Platform → Clients** ou **API et services → Identifiants**.
2. Cliquez sur **Créer un client** / **Créer des identifiants → ID client OAuth**.
3. Choisissez impérativement le type **Application de bureau** (*Desktop app*), donnez-lui un nom (par exemple `POS_TECH Windows`) puis créez le client.
4. Copiez l’**ID client** affiché. Il se termine normalement par `apps.googleusercontent.com`.
5. Ouvrez le client créé dans la liste **Clients** et copiez aussi son **Secret client** (*Client secret*). Si Google propose de télécharger un fichier JSON du client, le champ correspondant s’appelle `client_secret`.
6. Dans POS_TECH, collez l’ID client et le secret dans leurs champs respectifs. Le secret est chiffré localement et n’est pas renvoyé à l’interface. Ne l’envoyez pas dans une capture ou un message, et ne le confondez pas avec une clé API ou un jeton OAuth.

> **Mode Test et publication :** un client OAuth externe laissé en mode Test peut demander une nouvelle autorisation après 7 jours avec les accès Drive/Sheets utilisés par POS_TECH. Pour un usage durable par d’autres utilisateurs, configurez l’audience et la publication conformément aux exigences de vérification OAuth de Google. Google peut afficher un avertissement ou demander une vérification pour les autorisations Sheets; ne cherchez pas à contourner cet avertissement.

### C. Connecter POS_TECH après l’installation

1. Installez puis ouvrez POS_TECH et terminez la configuration initiale de l’entreprise et du compte administrateur.
2. Allez dans **Paramètres → Google Drive / Sheets**.
3. Collez l’ID client et le secret client obtenus à l’étape B dans les deux champs de la page. Cliquez sur **Enregistrer**; un message confirme l’enregistrement chiffré du secret.
4. Lisez l’avertissement sur les données qui seront envoyées et cochez la confirmation de consentement. Les ventes, clients, employés et données de paie peuvent être transférés; seuls les champs reconnus par leur nom comme mots de passe, PIN, jetons, secrets ou clés API sont exclus.
5. Cliquez sur **Connecter un compte Google**. Le navigateur s’ouvre : connectez-vous au compte voulu, vérifiez l’adresse affichée et acceptez les autorisations Google demandées.
6. Revenez dans POS_TECH. La première synchronisation démarre après la connexion. L’état, l’adresse Google connectée, la dernière date de synchronisation et les éventuelles erreurs sont affichés dans cette page.
7. Cliquez sur **Ouvrir Sheets** pour consulter le classeur créé, ou sur **Synchroniser maintenant** pour relancer une copie à la demande. Les fichiers sont créés dans le compte Google autorisé : le classeur reste privé selon les permissions Google, sauf partage manuel.

### Fonctionnement, stockage et dépannage

- POS_TECH garde les données de caisse sur l’ordinateur comme référence. Une connexion Internet et l’application ouverte sont nécessaires pour les transferts; les changements sont synchronisés automatiquement lorsque cette option est activée, et une vérification est aussi planifiée au démarrage.
- Le classeur contient les tables POS_TECH sous forme d’onglets. Drive conserve une sauvegarde JSON quotidienne et POS_TECH supprime les sauvegardes de plus de 30 jours. Les sauvegardes locales quotidiennes restent séparées.
- **Déconnecter** efface l’autorisation enregistrée sur cet ordinateur et arrête les transferts. Cela ne supprime pas le classeur ni les sauvegardes déjà présents dans Google Drive. L’option d’export/purge à la désinstallation ne supprime pas non plus les fichiers cloud.
- Si POS_TECH affiche **`client_secret is missing`**, ouvrez le client **Application de bureau** dans Google Cloud Console, copiez son **Secret client**, collez-le dans le champ **Secret client OAuth**, cliquez sur **Enregistrer**, puis relancez la connexion Google.
- Si l’écran Google affiche **« Access blocked »**, **« app is currently being tested »** ou **`403: access_denied`**, ouvrez **Google Auth Platform → Audience → Utilisateurs test**, ajoutez l’adresse Google affichée sur l’écran de connexion, enregistrez, attendez quelques minutes puis réessayez avec ce même compte. Si l’ID client est refusé, vérifiez qu’il vient du client **Application de bureau** du projet sélectionné et qu’il se termine par `apps.googleusercontent.com`.
- Si l’accès reste refusé, confirmez que les deux API sont activées, que le compte connecté correspond exactement à un utilisateur test et que les autorisations OAuth sont configurées dans le même projet que le client.
- Si la synchronisation échoue, vérifiez la connexion Internet, revenez à cette page pour lire l’erreur, puis relancez **Synchroniser maintenant**. Si Google a révoqué/expiré l’autorisation, déconnectez puis reconnectez le compte.

## Manipuler les tableaux

- Cliquez sur une ligne pour la sélectionner.
- **Ctrl + clic** (ou **Cmd + clic** sur Mac) ajoute ou retire une ligne de la sélection; **Maj + clic** sélectionne une plage de lignes.
- Cliquez droit sur une ligne pour ouvrir le menu contextuel. Vous pouvez copier les lignes sélectionnées, sélectionner tout le tableau ou effacer la sélection.
- Le bouton **Copier** et le raccourci **Ctrl/Cmd + A** s’appliquent au tableau actif. Les lignes copiées sont séparées par des tabulations pour pouvoir les coller dans un tableur.

## Panier du point de vente

- Dans le POS, saisissez directement une quantité entière dans le champ de quantité d’un article; les boutons **+** et **−** restent disponibles. La quantité est limitée au stock disponible.
- Le panier est conservé lorsque vous quittez le POS pour ouvrir un autre module et revient si vous revenez au POS pendant la même session du navigateur. Les paniers sont isolés par entreprise. 
- Vous pouvez vider le panier avec l’action dédiée du POS. Une vente finalisée, un panier suspendu ou sa conversion en devis vide également le panier actif.

## Mise à jour du schéma Supabase

Si votre déploiement utilise aussi la synchronisation Supabase, appliquez les migrations [028_customer_payment_overpayment_credit.sql](../supabase/migrations/028_customer_payment_overpayment_credit.sql) et [029_document_print_preferences.sql](../supabase/migrations/029_document_print_preferences.sql) à la base avant de synchroniser cette version. Elles ajoutent respectivement les champs du trop-perçu client et les réglages d’impression des documents. L’import complet est également mis à jour dans `supabase/POS_TECH_FULL_DATABASE_IMPORT.sql`.

Dans **Paramètres → Entreprise & Caisse → Personnalisation des documents imprimés**, choisissez une police parmi dix, activez ou désactivez le logo en filigrane, et cochez **Afficher les codes QR** si vous souhaitez imprimer les codes de vérification. Dans **Rapports**, le bouton **Ticket simple** imprime un récapitulatif lisible des produits vendus, des quantités, des caissiers et du total pour la période et les filtres sélectionnés.

---

## Comment générer `POS_TECH_Setup_1.0.0.exe` sous Windows

### Méthode rapide (1 clic)
Double-cliquez simplement sur **`desktop\BUILD_EXE_WINDOWS.bat`** sous Windows (avec Node.js LTS installé).

### Méthode en ligne de commande (PowerShell / CMD)
À la racine du projet :

```bash
npm install
npm run build:desktop
cd desktop
npm install
npm run dist:win
```

Le fichier final prêt à distribuer sera créé ici :
`desktop\dist-exe\POS_TECH_Setup_1.0.0.exe`
