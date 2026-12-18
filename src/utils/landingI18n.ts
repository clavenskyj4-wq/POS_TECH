export type LandingLang = 'fr' | 'ht';

const LANDING_LANG_KEY = 'pos_tech_lang';

export function getSavedLandingLang(): LandingLang {
  if (typeof window === 'undefined') return 'fr';
  const saved = localStorage.getItem(LANDING_LANG_KEY);
  return saved === 'ht' ? 'ht' : 'fr';
}

export function saveLandingLang(lang: LandingLang): void {
  if (typeof window !== 'undefined') {
    localStorage.setItem(LANDING_LANG_KEY, lang);
  }
}

export const LANDING_TRANSLATIONS = {
  fr: {
    nav: {
      home: 'Accueil',
      features: 'Fonctionnalités',
      mobileMoney: 'MonCash / NatCash',
      solutions: 'Solutions',
      howItWorks: 'Comment ça marche ?',
      pricing: 'Tarifs',
      about: 'À propos',
      login: 'Connexion',
      createCompany: 'Créer mon entreprise',
      mySpace: 'Accéder à mon espace',
      langSwitchFrTitle: 'Afficher la page en Français (FR)',
      langSwitchHtTitle: 'Afiche paj la an Kreyòl Ayisyen (HT)',
    },
    hero: {
      eyebrow: 'POS_TECH · Votre commerce. Votre gestion. Votre réussite.',
      title: 'Gérez votre commerce intelligemment. Développez votre entreprise sereinement.',
      subtitle:
        'POS_TECH réunit tous les outils dont vous avez besoin pour piloter votre activité : ventes, caisse, MonCash / NatCash, produits, stocks, clients, fournisseurs et finances. Profitez d’un essai gratuit de 7 jours complets et sécurisés.',
      quote: '« La technologie au service de votre croissance. »',
      ctaStart: 'Essai gratuit 7 jours',
      ctaDiscover: 'Découvrir la plateforme',
      trust1: 'Gestion centralisée',
      trust2: 'Sécurité des données',
      trust3: 'Accès partout, même hors ligne pour les opérations prises en charge',
      mockTabTitle: '/ Tableau de bord',
      mockSynced: 'Espace synchronisé',
      mockNav: ['Tableau de Bord', 'Point de Vente', 'MonCash / NatCash', 'Produits', 'Stock', 'Trésorerie'],
      kpiSalesLabel: 'Ventes du jour',
      kpiSalesValue: '48 250 G',
      kpiTxLabel: 'Transactions',
      kpiProdLabel: 'Produits suivis',
      kpiStockSub: 'Stock contrôlé',
      chartTitle: 'Évolution des ventes',
      chartRange: '7 derniers jours',
      days: ['Lun', 'Mer', 'Ven', 'Dim'],
      quickPosTitle: 'Caisse rapide',
      quickPosItems: [
        { name: 'Riz Parfumé 5kg', price: '1 450 G' },
        { name: 'Huile Végétale 1L', price: '620 G' },
        { name: 'Eau Minérale x6', price: '380 G' },
      ],
      quickPosTotal: 'Total : 2 450 G',
      quickPosBtn: 'Encaisser',
    },
    presentation: {
      eyebrow: 'Plateforme tout-en-un',
      title: 'Une seule plateforme. Toutes vos activités commerciales.',
      subtitle:
        'Fini les outils dispersés et les opérations compliquées. POS_TECH centralise vos activités dans un espace de gestion intuitif qui vous permet de garder le contrôle de votre entreprise.',
      pillars: [
        {
          title: 'Gestion des ventes',
          text: 'Encaissements rapides, tickets 58/80mm, remises encadrées et suivi multi-paiements.',
        },
        {
          title: 'Gestion des stocks',
          text: 'Mouvements tracés, seuils de réapprovisionnement, inventaires et dates d’expiration.',
        },
        {
          title: 'Gestion des clients',
          text: 'Répertoire client centralisé, soldes suivis et historique détaillé des visites.',
        },
        {
          title: 'Gestion des achats',
          text: 'Commandes fournisseurs, prix d’achat et de vente, réceptions et mise à jour du stock.',
        },
        {
          title: 'Gestion financière',
          text: 'Ouverture et clôture de caisses, recettes, dépenses et suivi de trésorerie.',
        },
        {
          title: 'Analyse et rapports',
          text: 'Courbes d’activité, marges bénéficiaires, exports structurés et indicateurs clés.',
        },
      ],
    },
    about: {
      eyebrow: 'Architecture SaaS Multi-Tenant',
      title: 'Chaque entreprise possède son propre espace.',
      subtitle:
        'POS_TECH repose sur une architecture SaaS Multi-Tenant permettant à plusieurs entreprises de travailler sur une même plateforme, sans jamais partager leurs données commerciales.',
      hubBadge: 'Infrastructure SaaS Isolée',
      hubTitle: 'POS_TECH — PLATEFORME CENTRALE',
      hubSub: 'Moteur applicatif commun · Séparation logique stricte par entreprise (RLS)',
      cards: [
        { name: 'Entreprise A', sector: 'Supermarché & Distribution', badge: 'Espace cloisonné #A' },
        { name: 'Entreprise B', sector: 'Pharmacie Centrale', badge: 'Espace cloisonné #B' },
        { name: 'Entreprise C', sector: 'Boutique & Prêt-à-porter', badge: 'Espace cloisonné #C' },
      ],
      cardBullets: [
        'Son administrateur dédié',
        'Ses utilisateurs et permissions',
        'Ses ventes et encaissements propres',
        'Son stock et ses paramètres isolés',
      ],
      steps: [
        'Chaque entreprise crée son propre compte.',
        'Chaque entreprise possède son espace de gestion.',
        'Elle invite ses collaborateurs.',
        'Elle configure ses produits et ses paramètres.',
        'Ses données restent isolées des autres entreprises.',
        'Elle gère ses opérations de manière autonome.',
      ],
      sovereigntyQuote:
        '« Vos données vous appartiennent. Votre espace est indépendant. Votre gestion reste sous votre contrôle. »',
    },
    features: {
      eyebrow: 'Fonctionnalités Principales',
      title: 'Des modules métiers complets pour piloter chaque opération',
      items: [
        {
          title: 'POINT DE VENTE',
          description:
            'Une caisse rapide et intuitive pour enregistrer les ventes, gérer les paiements et imprimer des tickets professionnels.',
        },
        {
          title: 'MONCASH / NATCASH',
          description:
            'Enregistrez vos Dépôts, Retraits et Transferts avec caissier automatique et changement libre du mode de frais.',
        },
        {
          title: 'GESTION DES PRODUITS',
          description:
            'Centralisez vos produits, catégories, marges (MBB), dates d’expiration et codes-barres.',
        },
        {
          title: 'GESTION DU STOCK',
          description:
            'Suivez les entrées, sorties, inventaires et alertes de stock en temps réel lorsque connecté.',
        },
        {
          title: 'GESTION DES CLIENTS',
          description: "Centralisez vos clients, leurs indicatifs téléphoniques et leur historique d'achat.",
        },
        {
          title: 'FOURNISSEURS ET ACHATS',
          description: 'Gérez les fournisseurs, les commandes, les prix d’achat/vente et les réceptions.',
        },
        {
          title: 'TRÉSORERIE',
          description: 'Suivez les recettes, dépenses, mouvements financiers et soldes de caisse.',
        },
        {
          title: 'RAPPORTS ET UTILISATEURS',
          description: 'Visualisez vos marges, exportez en PDF/Excel et attribuez des rôles sécurisés.',
        },
      ],
    },
    mobileMoneySection: {
      eyebrow: 'Module MonCash & NatCash Intégré',
      title: 'Gérez vos Dépôts, Retraits et Transferts et changez le mode de transaction à volonté',
      subtitle:
        'Un guichet complet conçu pour les commerces et agents en Haïti : choisissez l’opérateur (MonCash ou NatCash), sélectionnez l’opération (Dépôt, Retrait, Transfert), le caissier est enregistré automatiquement et le reçu s’imprime avec le logo de votre entreprise.',
      guideTitle: 'Comment changer le mode de transaction et le calcul des frais ?',
      guideSteps: [
        {
          title: '1. Choisissez le type d’opération',
          text: 'Dans le module MonCash / NatCash, sélectionnez Dépôt, Retrait ou Transfert selon la demande du client.',
        },
        {
          title: '2. Changez le mode de calcul des frais',
          text: 'Allez dans Paramètres → MonCash / NatCash pour basculer chaque opération entre Montant fixe, Pourcentage (%) ou Par tranches (paliers), ou ajustez le frais directement au guichet.',
        },
        {
          title: '3. Validation & Reçu automatique',
          text: 'Le nom du caissier connecté est enregistré automatiquement. Imprimez instantanément un ticket 58/80mm ou PDF A4.',
        },
      ],
      simTitle: 'Aperçu interactif du calculateur de frais',
      simSubtitle: 'Testez comment vos clients changent de type de transaction et de mode de frais.',
      providerLabel: 'Opérateur',
      txTypeLabel: 'Type de transaction',
      txTypes: { deposit: 'Dépôt', withdrawal: 'Retrait', transfer: 'Transfert' },
      modeLabel: 'Mode de calcul des frais',
      modes: {
        fixed: 'Montant fixe (ex: 50 G)',
        percent: 'Pourcentage (ex: 2.5 %)',
        tiers: 'Par tranches / paliers',
      },
      amountLabel: 'Montant (HTG)',
      feeLabel: 'Frais calculés',
      totalLabel: 'Total client',
      cashierLabel: 'Caissier automatique',
    },
    offline: {
      eyebrow: 'Architecture Offline-First',
      title: 'Votre commerce continue, même sans Internet.',
      subtitle:
        'Grâce à son architecture Offline-First, POS_TECH permet de continuer certaines opérations essentielles même lorsque la connexion Internet est indisponible.',
      badges: [
        'Mode ONLINE',
        'Mode OFFLINE',
        'Enregistrement local sécurisé',
        'File d’attente de synchronisation',
        'Synchronisation automatique au retour d’Internet',
        'Gestion des erreurs et conflits',
      ],
      cycleLabel: 'Cycle de continuité réseau',
      cycleHint: 'Cliquez sur une étape pour inspecter',
      stages: [
        { id: 'offline', label: '1. OFFLINE', sub: 'Caisse locale' },
        { id: 'syncing', label: '2. SYNCHRO', sub: 'File d’attente' },
        { id: 'online', label: '3. ONLINE', sub: 'Cloud à jour' },
      ],
      details: {
        offline: {
          title: 'Coupure réseau détectée — Opérations prises en charge maintenues',
          text: 'Les ventes au Point de Vente prises en charge et la consultation du catalogue déjà en cache continuent sans interruption. Chaque ticket est enregistré localement de manière sécurisée avec un identifiant unique d’opération.',
        },
        syncing: {
          title: 'Retour d’Internet — File d’attente en cours de traitement',
          text: 'Dès que la connexion redevient disponible, la file d’attente envoie automatiquement les opérations en attente vers PostgreSQL avec contrôle d’idempotence et gestion des erreurs et conflits.',
        },
        online: {
          title: 'Mode ONLINE actif — Base de données synchronisée',
          text: 'Toutes les opérations locales validées sont consolidées sur votre espace cloud. Les rapports, les niveaux de stock et l’administration multi-postes reflètent les données à jour.',
        },
      },
    },
    solutions: {
      eyebrow: 'Solutions par secteur',
      title: 'Pour qui est POS_TECH ?',
      subtitle:
        'Quelle que soit la taille de votre activité, POS_TECH vous accompagne dans votre organisation et votre développement.',
      sectors: [
        { title: 'Boutiques et magasins', description: 'Passage en caisse fluide, codes-barres et maîtrise quotidienne des stocks.' },
        { title: 'Supermarchés', description: 'Multi-rayons, volumes élevés, caissiers multiples et suivi des réapprovisionnements.' },
        { title: 'Pharmacies', description: 'Contrôle des dates d’expiration, alertes de rupture et traçabilité des lots.' },
        { title: 'Restaurants', description: 'Prise de commande rapide, tickets clairs et suivi des recettes par service.' },
        { title: 'Entreprises commerciales', description: 'Pilotage consolidé des équipes, achats, ventes et trésorerie.' },
        { title: 'Grossistes et distributeurs', description: 'Gestion des achats fournisseurs, marges, facturation et gros volumes.' },
        { title: 'Magasins de vêtements', description: 'Organisation par catégories, étiquetage rapide et fidélisation clientèle.' },
        { title: 'Autres activités commerciales', description: 'Devises configurables (Gourdes HTG par défaut), taxes adaptables et paramètres sur mesure.' },
      ],
    },
    how: {
      eyebrow: 'Démarrage rapide',
      title: 'Comment ça marche ?',
      steps: [
        { step: '01', title: 'INSCRIVEZ-VOUS', description: 'Créez votre compte administrateur sur POS_TECH.' },
        { step: '02', title: 'ESSAI GRATUIT 7 JOURS', description: 'Démarrez immédiatement votre espace commercial sécurisé pendant 7 jours.' },
        { step: '03', title: 'ORGANISEZ VOTRE ACTIVITÉ', description: 'Ajoutez vos produits, tarifs MonCash/NatCash, collaborateurs et logo.' },
        { step: '04', title: 'GÉREZ ET DÉVELOPPEZ', description: 'Vendez, suivez votre stock, encaissez et analysez vos bénéfices.' },
      ],
    },
    security: {
      eyebrow: 'Sécurité et Fiabilité',
      title: 'La sécurité de votre entreprise est une priorité.',
      pillars: [
        {
          title: 'Isolation des données entre entreprises',
          description:
            'Chaque entreprise opère dans un cloisonnement strict : aucune donnée commerciale n’est exposée aux autres comptes.',
        },
        {
          title: 'Authentification sécurisée',
          description:
            'Connexion protégée par mot de passe obligatoire, contrôle de session et déconnexion automatique après 45 min d’inactivité.',
        },
        {
          title: 'Permissions par utilisateur',
          description:
            'Attribution fine des droits par rôle (administrateur, gestionnaire, caissier, magasinier, comptable).',
        },
        {
          title: 'Protection des opérations & Essai 7j',
          description:
            'Validation des saisies, modales de confirmation et contrôle horaire serveur sur l’essai gratuit de 7 jours.',
        },
        {
          title: 'Sauvegarde et synchronisation',
          description:
            'Persistance locale sécurisée et synchronisation cloud idempotente vers votre base PostgreSQL.',
        },
        {
          title: 'Traçabilité des activités',
          description:
            'Historique horodaté des ventes, mouvements de stock, opérations MonCash/NatCash et événements critiques.',
        },
      ],
    },
    pricing: {
      eyebrow: 'Tarifs et Abonnements',
      title: 'Des formules adaptées à chaque étape de votre croissance',
      subtitle:
        'Choisissez la formule adaptée à votre commerce. Chaque demande de tarif est vérifiée et activée par le Super Admin POS_TECH.',
      trialBannerTitle: 'Bouton Essai Gratuit indépendant',
      trialBannerSub: 'Vous souhaitez tester la plateforme avant de choisir un tarif ? Démarrez votre essai gratuit direct et indépendant.',
      trialBannerBtn: 'Démarrer l’essai gratuit',
      recommended: 'Recommandé',
      limitsLabel: 'Limites configurées :',
      durationLabel: 'Durée :',
      approvalBadgeLabel: 'Approbation Super Admin',
      subscribeLabel: 'Choisir ce tarif',
      choosePrefix: 'Choisir ·',
      userWord: ['utilisateur', 'utilisateurs'] as [string, string],
      productWord: ['produit', 'produits'] as [string, string],
      storeWord: ['point de vente', 'points de vente'] as [string, string],
    },
    cta: {
      title: 'Prêt à faire passer votre commerce au niveau supérieur ?',
      subtitle: 'Rejoignez POS_TECH et démarrez votre essai gratuit de 7 jours dès aujourd’hui.',
      primary: 'Créer mon entreprise (7j gratuits)',
      secondary: 'Se connecter',
    },
    footer: {
      summary:
        'POS_TECH est une plateforme SaaS multi-entreprises qui centralise vos ventes, MonCash / NatCash, stocks, clients, achats et trésorerie.',
      navTitle: 'Navigation',
      featTitle: 'Fonctionnalités & Solutions',
      featLinks: [
        'Point de Vente & Caisse',
        'MonCash / NatCash & Frais dynamiques',
        'Commerces, Pharmacies & Supermarchés',
        'Mode Offline-First & Synchro',
      ],
      supportTitle: 'Assistance & Contact',
      supportClient: 'Assistance & Accès client',
      terms: "Conditions d'utilisation",
      privacy: 'Politique de confidentialité',
      copyright: '© manofthetech22@gmail.com — Tous droits réservés.',
      tagline: 'POS_TECH · Plateforme SaaS Multi-Tenant de Gestion Commerciale',
    },
    legal: {
      termsTitle: "Conditions d'utilisation — POS_TECH",
      privacyTitle: 'Politique de confidentialité — POS_TECH',
      termsParagraphs: [
        'POS_TECH met à disposition une plateforme SaaS multi-entreprises permettant à chaque organisation de gérer ses ventes, opérations MonCash/NatCash, produits, stocks, clients, achats et trésorerie dans un espace isolé.',
        'Chaque nouvelle entreprise bénéficie d’une période d’essai gratuit sécurisée de 7 jours calendaires. À l’issue des 7 jours, l’activation d’un abonnement est requise pour poursuivre l’exploitation.',
        'Chaque entreprise demeure seule propriétaire et responsable de l’exactitude des données saisies, de la gestion de ses utilisateurs et du respect de ses obligations fiscales locales.',
      ],
      privacyParagraphs: [
        'Dans l’architecture Multi-Tenant de POS_TECH, les données de chaque entreprise sont strictement cloisonnées par identifiant d’entreprise et protégées par des politiques d’accès dédiées.',
        'Les informations de compte et de gestion ne sont jamais vendues ni partagées entre entreprises clientes. Les données enregistrées hors ligne restent stockées localement sur votre terminal jusqu’à leur synchronisation sécurisée.',
      ],
      contactPrefix: 'Contact :',
    },
  },
  ht: {
    nav: {
      home: 'Akèy',
      features: 'Fonksyonalite',
      mobileMoney: 'MonCash / NatCash',
      solutions: 'Solisyon',
      howItWorks: 'Kòman li mache ?',
      pricing: 'Pri yo',
      about: 'Apropo',
      login: 'Konekte',
      createCompany: 'Kreye antrepriz mwen',
      mySpace: 'Ale nan espas mwen',
      langSwitchFrTitle: 'Afficher la page en Français (FR)',
      langSwitchHtTitle: 'Afiche paj la an Kreyòl Ayisyen (HT)',
    },
    hero: {
      eyebrow: 'POS_TECH · Komès ou. Jesyon ou. Reyisit ou.',
      title: 'Jere komès ou avèk entèlijans. Devlope antrepriz ou ak tèt poze.',
      subtitle:
        'POS_TECH rasanble tout zouti ou bezwen pou dirije biznis ou : lavant, kès, MonCash / NatCash, pwodwi, stòk, kliyan, founisè ak finans. Pwofite yon esè gratis 7 jou konplè epi byen pwoteje.',
      quote: '« Teknoloji nan sèvis kwasans ou. »',
      ctaStart: 'Esè gratis 7 jou',
      ctaDiscover: 'Dekouvri platfòm nan',
      trust1: 'Jesyon santralize',
      trust2: 'Sekirite done yo',
      trust3: 'Aksè tout kote, menm san entènèt pou operasyon ki sipòte yo',
      mockTabTitle: '/ Tablo Bò',
      mockSynced: 'Espas senkronize',
      mockNav: ['Tablo Bò', 'Pwen Lavant', 'MonCash / NatCash', 'Pwodwi yo', 'Stòk', 'Trezòri'],
      kpiSalesLabel: 'Lavant jodi a',
      kpiSalesValue: '48 250 G',
      kpiTxLabel: 'Tranzaksyon',
      kpiProdLabel: 'Pwodwi siveye',
      kpiStockSub: 'Stòk kontwole',
      chartTitle: 'Evolisyon lavant yo',
      chartRange: '7 dènye jou yo',
      days: ['Len', 'Mèk', 'Van', 'Dim'],
      quickPosTitle: 'Kès rapid',
      quickPosItems: [
        { name: 'Diri Pafime 5kg', price: '1 450 G' },
        { name: 'Lwil Vejetal 1L', price: '620 G' },
        { name: 'Dlo Mineral x6', price: '380 G' },
      ],
      quickPosTotal: 'Total : 2 450 G',
      quickPosBtn: 'Ankese',
    },
    presentation: {
      eyebrow: 'Platfòm tout-an-yonn',
      title: 'Yon sèl platfòm. Tout aktivite komèsyal ou yo.',
      subtitle:
        'Fini ak zouti ki gaye ak operasyon ki konplike. POS_TECH santralize tout aktivite ou nan yon sèl espas jesyon ki klè pou kenbe kontwòl antrepriz ou.',
      pillars: [
        {
          title: 'Jesyon lavant',
          text: 'Ankèsman rapid, tikè 58/80mm, rabè kontwole ak siveyans plizyè mwayen peman.',
        },
        {
          title: 'Jesyon stòk',
          text: 'Mouvman ki trase, alèt lè stòk ba, envantè ak siveyans dat ekspirasyon.',
        },
        {
          title: 'Jesyon kliyan',
          text: 'Dosye kliyan santralize, kòd peyi telefòn, balans ak istorik acha detaye.',
        },
        {
          title: 'Jesyon acha',
          text: 'Kòmand founisè, pri acha ak pri vant, resepsyon ak mizajou stòk otomatik.',
        },
        {
          title: 'Jesyon finansye',
          text: 'Ouvèti ak fèmti kès, resèt, depans ak siveyans trezòri chak jou.',
        },
        {
          title: 'Analiz ak rapò',
          text: 'Koub aktivite, benefis (MBB), ekspòtasyon PDF/Excel ak endikatè kle.',
        },
      ],
    },
    about: {
      eyebrow: 'Achitekti SaaS Multi-Tenant',
      title: 'Chak antrepriz gen pwòp espas pa li.',
      subtitle:
        'POS_TECH bati sou yon achitekti SaaS Multi-Tenant ki pèmèt plizyè antrepriz travay sou menm platfòm nan, san yo pa janm pataje done komèsyal yo.',
      hubBadge: 'Enfrastrikti SaaS Izole',
      hubTitle: 'POS_TECH — PLATFÒM SANTRAL',
      hubSub: 'Motè aplikasyon komen · Separasyon strik pou chak antrepriz (RLS)',
      cards: [
        { name: 'Antrepriz A', sector: 'Sipèmache ak Distribisyon', badge: 'Espas separe #A' },
        { name: 'Antrepriz B', sector: 'Famasi Santral', badge: 'Espas separe #B' },
        { name: 'Antrepriz C', sector: 'Boutik ak Rad', badge: 'Espas separe #C' },
      ],
      cardBullets: [
        'Pwòp administratè pa li',
        'Itilizatè ak pèmisyon pa li',
        'Lavant ak ankèsman pa li',
        'Stòk ak paramèt izole',
      ],
      steps: [
        'Chak antrepriz kreye pwòp kont pa li.',
        'Chak antrepriz gen pwòp espas jesyon pa li.',
        'Li envite kolaboratè ak kesye li yo.',
        'Li konfigire pwodwi ak paramèt pa li.',
        'Done li yo rete izole parapò ak lòt antrepriz.',
        'Li jere operasyon li yo an tout otonomi.',
      ],
      sovereigntyQuote:
        '« Done ou yo se pou ou. Espas ou a endepandan. Jesyon ou rete sou kontwòl ou. »',
    },
    features: {
      eyebrow: 'Fonksyonalite Prensipal',
      title: 'Modil konplè pou dirije chak operasyon nan biznis ou',
      items: [
        {
          title: 'PWEN LAVANT (KÈS)',
          description:
            'Yon kès rapid epi fasil pou anrejistre lavant, jere peman ak enprime tikè pwofesyonèl.',
        },
        {
          title: 'MONCASH / NATCASH',
          description:
            'Anrejistre Depo, Retrè ak Transfè ak non kesye otomatik epi posiblite pou chanje mòd kalkil frè a.',
        },
        {
          title: 'JESYON PWODWI',
          description:
            'Santralize pwodwi ou yo, kategori, pri, benefis (MBB), dat ekspirasyon ak kòd-ba.',
        },
        {
          title: 'JESYON STÒK',
          description:
            'Swiv sa ki antre, sa ki sòti, envantè ak alèt stòk ba an tan reyèl lè ou konekte.',
        },
        {
          title: 'JESYON KLIYAN',
          description: 'Santralize kliyan ou yo, kòd peyi telefòn yo ak tout istorik acha yo.',
        },
        {
          title: 'FOUNISÈ AK ACHA',
          description: 'Jere founisè yo, kòmand, pri acha ak pri vant, epi resepsyon machandiz.',
        },
        {
          title: 'TREZÒRI',
          description: 'Swiv resèt, depans, mouvman lajan ak balans chak kès.',
        },
        {
          title: 'RAPÒ AK ITILIZATÈ',
          description: 'Gade pèfòmans ou, ekspòte PDF/Excel epi bay chak anplwaye wòl ak pèmisyon sekirize.',
        },
      ],
    },
    mobileMoneySection: {
      eyebrow: 'Modil MonCash ak NatCash Entegre',
      title: 'Fè Depo, Retrè ak Transfè epi chanje mòd tranzaksyon an nenpòt lè',
      subtitle:
        'Yon gichè konplè ki fèt pou komès ak ajan an Ayiti : chwazi operatè a (MonCash oswa NatCash), chwazi tip operasyon an (Depo, Retrè, Transfè), non kesye a antre otomatikman epi resi a enprime avèk logo antrepriz ou.',
      guideTitle: 'Kòman pou chanje mòd tranzaksyon ak kalkil frè yo ?',
      guideSteps: [
        {
          title: '1. Chwazi tip operasyon an',
          text: 'Nan modil MonCash / NatCash la, chwazi Depo, Retrè oswa Transfè selon demann kliyan an.',
        },
        {
          title: '2. Chanje mòd kalkil frè a',
          text: 'Ale nan Paramèt → MonCash / NatCash pou chanje chak operasyon ant Montan fiks, Pousantaj (%) oswa Pa tranch, osinon ajiste frè a dirèkteman nan kès la.',
        },
        {
          title: '3. Validasyon ak Resi otomatik',
          text: 'Non kesye ki konekte a anrejistre otomatikman. Enprime tikè 58/80mm oswa PDF A4 touswit.',
        },
      ],
      simTitle: 'Similatè entèaktif kalkil frè yo',
      simSubtitle: 'Teste kòman ou ka chanje tip tranzaksyon ak mòd frè yo nan yon klik.',
      providerLabel: 'Operatè',
      txTypeLabel: 'Tip tranzaksyon',
      txTypes: { deposit: 'Depo', withdrawal: 'Retrè', transfer: 'Transfè' },
      modeLabel: 'Mòd kalkil frè',
      modes: {
        fixed: 'Montan fiks (egz: 50 G)',
        percent: 'Pousantaj (egz: 2.5 %)',
        tiers: 'Pa tranch / palye',
      },
      amountLabel: 'Montan (HTG)',
      feeLabel: 'Frè kalkile',
      totalLabel: 'Total kliyan',
      cashierLabel: 'Kesye otomatik',
    },
    offline: {
      eyebrow: 'Achitekti Offline-First',
      title: 'Komès ou kontinye mache, menm san Entènèt.',
      subtitle:
        'Gras ak achitekti Offline-First li a, POS_TECH pèmèt ou kontinye operasyon esansyèl yo menm lè entènèt la koupe.',
      badges: [
        'Mòd ONLINE',
        'Mòd OFFLINE',
        'Anrejistreman lokal sekirize',
        'Fil datant senkronizasyon',
        'Senkronizasyon otomatik lè entènèt retounen',
        'Jesyon erè ak konfli',
      ],
      cycleLabel: 'Sik kontinwite rezo',
      cycleHint: 'Klike sou yon etap pou enspekte',
      stages: [
        { id: 'offline', label: '1. OFFLINE', sub: 'Kès lokal' },
        { id: 'syncing', label: '2. SENKRO', sub: 'Fil datant' },
        { id: 'online', label: '3. ONLINE', sub: 'Cloud ajou' },
      ],
      details: {
        offline: {
          title: 'Koupi rezo detekte — Operasyon yo kontinye nòmalman',
          text: 'Lavant nan Pwen Lavant ak konsiltasyon katalòg ki deja anrejistre a kontinye san kanpe. Chak tikè sove lokalman ak yon idantifyan inik.',
        },
        syncing: {
          title: 'Entènèt retounen — Fil datant ap voye done yo',
          text: 'Kou koneksyon an tounen, sistèm nan voye tout operasyon ki t ap tann yo nan baz done PostgreSQL otomatikman san doublon.',
        },
        online: {
          title: 'Mòd ONLINE aktif — Baz done senkronize',
          text: 'Tout operasyon lokal yo konsolide nan Cloud la. Rapò yo, stòk la ak tout pòs yo ajou an menm tan.',
        },
      },
    },
    solutions: {
      eyebrow: 'Solisyon pa sektè',
      title: 'Pou kiyès POS_TECH fèt ?',
      subtitle:
        'Kèlkeswa gwosè biznis ou, POS_TECH akonpaye ou nan òganizasyon ak devlopman aktivite ou.',
      sectors: [
        { title: 'Boutik ak magazen', description: 'Pasaj an kès rapid, kòd-ba ak kontwòl stòk chak jou.' },
        { title: 'Sipèmache', description: 'Plizyè reyon, gwo volim, plizyè kesye ak siveyans apwovizyonman.' },
        { title: 'Famasi', description: 'Kontwòl dat ekspirasyon, alèt lè pwodwi fini ak trasabilite.' },
        { title: 'Restoran', description: 'Pran kòmand rapid, tikè klè ak siveyans resèt pa sèvis.' },
        { title: 'Antrepriz komèsyal', description: 'Pilotaj ekip, acha, lavant ak trezòri nan yon sèl kote.' },
        { title: 'Grosist ak distribitè', description: 'Jesyon acha founisè, benefis, fakti ak gwo kantite machandiz.' },
        { title: 'Magazen rad', description: 'Òganizasyon pa kategori, etikèt rapid ak fidelite kliyan.' },
        { title: 'Lòt aktivite komèsyal', description: 'Deviz konfigirab (Goud HTG pa defo), taks adaptab ak paramèt sou mezi.' },
      ],
    },
    how: {
      eyebrow: 'Demaraj rapid',
      title: 'Kòman li mache ?',
      steps: [
        { step: '01', title: 'ENSKRI', description: 'Kreye kont administratè ou sou POS_TECH.' },
        { step: '02', title: 'ESÈ GRATIS 7 JOU', description: 'Kòmanse touswit espas komèsyal sekirize ou a gratis pandan 7 jou.' },
        { step: '03', title: 'ÒGANIZE BIZNIS OU', description: 'Ajoute pwodwi, tarif MonCash/NatCash, anplwaye ak logo antrepriz ou.' },
        { step: '04', title: 'JERE AK DEVLOPE', description: 'Kòmanse vann, siveye stòk ou epi analize benefis ou yo.' },
      ],
    },
    security: {
      eyebrow: 'Sekirite ak Fyab',
      title: 'Sekirite antrepriz ou se yon priyorite.',
      pillars: [
        {
          title: 'Izolasyon done ant antrepriz yo',
          description:
            'Chak antrepriz fonksyone nan yon espas separe nèt : okenn lòt kont pa ka wè done komèsyal ou yo.',
        },
        {
          title: 'Otantifikasyon sekirize',
          description:
            'Aksè pwoteje ak modpas obligatwa, kontwòl sesyon epi dekoneksyon otomatik apre 45 minit inaktivite.',
        },
        {
          title: 'Pèmisyon pa itilizatè',
          description:
            'Bay dwa presi selon wòl chak moun (administratè, jesyonè, kesye, magazinye, kontab).',
        },
        {
          title: 'Pwoteksyon operasyon ak Esè 7 jou',
          description:
            'Validasyon fòmilè, fenèt konfimasyon ak kontwòl lè sèvè sou esè gratis 7 jou a.',
        },
        {
          title: 'Sovgad ak senkronizasyon',
          description: 'Sovgad lokal sekirize ak senkronizasyon Cloud san erè nan PostgreSQL.',
        },
        {
          title: 'Trasabilite aktivite yo',
          description:
            'Istorik konplè avèk dat ak lè pou lavant, stòk, tranzaksyon MonCash/NatCash ak aksyon kritik.',
        },
      ],
    },
    pricing: {
      eyebrow: 'Pri ak Abònman',
      title: 'Fòmil ki adapte pou chak etap kwasans biznis ou',
      subtitle:
        'Chwazi fòmil ki adapte pou biznis ou. Chak demann tarif verifye epi aktive pa Super Admin POS_TECH la.',
      trialBannerTitle: 'Bouton Esè Gratis endepandan',
      trialBannerSub: 'Ou vle teste platfòm nan anvan ou chwazi yon tarif ? Kòmanse esè gratis endepandan ou a dirèkteman.',
      trialBannerBtn: 'Kòmanse esè gratis la',
      recommended: 'Rekòmande',
      limitsLabel: 'Limit ki konfigire :',
      durationLabel: 'Dire :',
      approvalBadgeLabel: 'Apwobasyon Super Admin',
      subscribeLabel: 'Chwazi tarif sa a',
      choosePrefix: 'Chwazi ·',
      userWord: ['itilizatè', 'itilizatè'] as [string, string],
      productWord: ['pwodwi', 'pwodwi'] as [string, string],
      storeWord: ['pwen lavant', 'pwen lavant'] as [string, string],
    },
    cta: {
      title: 'Èske ou pare pou fè komès ou pase nan yon nivo siperyè ?',
      subtitle: 'Rejwenn POS_TECH epi kòmanse esè gratis 7 jou ou a jodi a menm.',
      primary: 'Kreye antrepriz mwen (7j gratis)',
      secondary: 'Konekte',
    },
    footer: {
      summary:
        'POS_TECH se yon platfòm SaaS multi-antrepriz ki santralize lavant ou, MonCash / NatCash, stòk, kliyan, acha ak trezòri.',
      navTitle: 'Navigasyon',
      featTitle: 'Fonksyonalite ak Solisyon',
      featLinks: [
        'Pwen Lavant ak Kès',
        'MonCash / NatCash ak Frè dinamik',
        'Boutik, Famasi ak Sipèmache',
        'Mòd Offline-First ak Senkro',
      ],
      supportTitle: 'Asistans ak Kontak',
      supportClient: 'Asistans ak Aksè kliyan',
      terms: 'Kondisyon itilizasyon',
      privacy: 'Politik konfidansyalite',
      copyright: '© manofthetech22@gmail.com — Tout dwa rezève.',
      tagline: 'POS_TECH · Platfòm SaaS Multi-Tenant pou Jesyon Komèsyal',
    },
    legal: {
      termsTitle: 'Kondisyon itilizasyon — POS_TECH',
      privacyTitle: 'Politik konfidansyalite — POS_TECH',
      termsParagraphs: [
        'POS_TECH mete disponib yon platfòm SaaS multi-antrepriz ki pèmèt chak òganizasyon jere lavant, operasyon MonCash/NatCash, pwodwi, stòk, kliyan, acha ak trezòri nan yon espas izole.',
        'Chak nouvo antrepriz benefisye yon esè gratis sekirize ki dire 7 jou. Apre 7 jou yo, fòk ou aktive yon abònman pou kontinye itilize espas la.',
        'Chak antrepriz rete sèl pwopriyetè epi sèl responsab done li antre yo, jesyon itilizatè li yo ak obligasyon fiskal lokal li yo.',
      ],
      privacyParagraphs: [
        'Nan achitekti Multi-Tenant POS_TECH la, done chak antrepriz separe nèt epi pwoteje pa règleman aksè dedye.',
        'Enfòmasyon kont ou ak biznis ou pa janm vann ni pataje ak okenn lòt antrepriz. Done ki anrejistre san entènèt rete sove sou aparèy ou jiskaske yo senkronize.',
      ],
      contactPrefix: 'Kontak :',
    },
  },
} as const;
