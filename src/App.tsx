import React, { useEffect, useState } from 'react';
import { Ban, LogOut, Receipt, X } from 'lucide-react';
import { ensureSeeded } from './offline/seedLocalData';
import { ThemeProvider } from './contexts/ThemeContext';
import { ToastProvider } from './contexts/ToastContext';
import { TenantProvider, getInitialTenantId, useTenant } from './contexts/TenantContext';
import { AuthProvider, getInitialUserId, ROLE_BADGE_LABELS, useAuth } from './contexts/AuthContext';
import { DraftProvider, useDrafts } from './contexts/DraftContext';
import { MainLayout } from './layouts/MainLayout';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { WelcomeSplashPage } from './pages/WelcomeSplashPage';
import { OnboardingWorkspacePage } from './pages/OnboardingWorkspacePage';
import { SuperAdminPage } from './pages/SuperAdminPage';
import { DashboardPage } from './pages/DashboardPage';
import { POSPage } from './pages/POSPage';
import { SalesPage } from './pages/SalesPage';
import { ReturnsPage } from './pages/ReturnsPage';
import { ProductsPage } from './pages/ProductsPage';
import { CategoriesPage } from './pages/CategoriesPage';
import { StockPage } from './pages/StockPage';
import { PromotionsPage } from './pages/PromotionsPage';
import { CustomersPage } from './pages/CustomersPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { PurchasesPage } from './pages/PurchasesPage';
import { TreasuryPage } from './pages/TreasuryPage';
import { MobileMoneyPage } from './pages/MobileMoneyPage';
import { ReportsPage } from './pages/ReportsPage';
import { AccountingPage } from './pages/AccountingPage';
import { HRPage } from './pages/HRPage';
import { UsersPage } from './pages/UsersPage';
import { AuditLogPage } from './pages/AuditLogPage';
import { SettingsPage, type SettingsTab } from './pages/SettingsPage';
import { ThermalReceiptModal } from './components/pos/ThermalReceiptModal';
import { ReceiptVerifierModal } from './components/pos/ReceiptVerifierModal';
import { BrandLoader } from './components/common/BrandLoader';
import { TableExplorer } from './components/common/TableExplorer';
import { updateDocumentPrintPreferences } from './utils/receiptSecurity';
import { getQueryParam, isPublicLandingPath, navigateTo, useAppRoute } from './utils/router';
import { isDesktopEdition } from './desktop/desktopMode';
import { hasCompletedDesktopSetup } from './desktop/desktopDiskBridge';
import { DesktopSetupPage } from './desktop/DesktopSetupPage';
import type { AppModuleId } from './types/database';

interface AppContentProps {
  desktopSetupDone: boolean;
  onDesktopSetupComplete: () => void;
}

const AppContent: React.FC<AppContentProps> = ({ desktopSetupDone, onDesktopSetupComplete }) => {
  const desktopMode = isDesktopEdition();
  const { path } = useAppRoute();
  const { isAuthenticated, isPlatformOwner, user, activeRole, hasPermission, welcomeVisible, passwordRecoveryMode, dismissWelcome, signOut } = useAuth();
  const { activeTenant, settings, trialStatus, isTenantLoading } = useTenant();
  const { activeSaleReceipt, setReceiptMinimized, closeSaleReceipt } = useDrafts();

  const [activeModule, setActiveModule] = useState<AppModuleId>('dashboard');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('company');
  const [preselectedReturnTicket, setPreselectedReturnTicket] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (activeTenant && settings) updateDocumentPrintPreferences(activeTenant, settings);
  }, [activeTenant, settings]);

  const canAccessModule = (mod: AppModuleId): boolean => {
    switch (mod) {
      case 'dashboard':
        return true;
      case 'pos':
        return hasPermission('pos.sell');
      case 'sales':
        return hasPermission('sales.view');
      case 'returns':
        return hasPermission('sales.refund');
      case 'products':
      case 'categories':
      case 'stock':
        return hasPermission('products.view');
      case 'promotions':
        return hasPermission('promotions.manage');
      case 'customers':
        return hasPermission('customers.write');
      case 'suppliers':
        return hasPermission('suppliers.write');
      case 'purchases':
        return hasPermission('purchases.write');
      case 'treasury':
      case 'mobile_money':
        return hasPermission('treasury.write') || hasPermission('pos.sell');
      case 'reports':
        return hasPermission('reports.export');
      case 'accounting':
        return hasPermission('accounting.view');
      case 'hr':
        return hasPermission('hr.manage');
      case 'users':
        return hasPermission('users.manage');
      case 'audit':
        return hasPermission('audit.view');
      case 'settings':
        return hasPermission('settings.manage');
    }
  };

  useEffect(() => {
    if (isAuthenticated && activeModule !== 'dashboard' && !canAccessModule(activeModule)) {
      setActiveModule('dashboard');
    }
  }, [isAuthenticated, activeModule, activeRole?.id, isPlatformOwner]);

  // QR Verification modal from ?verify=... URL query param
  const verifyParam = getQueryParam('verify');
  const [verifyModalToken, setVerifyModalToken] = useState<string | null>(() => verifyParam);

  useEffect(() => {
    if (verifyParam) {
      setVerifyModalToken(verifyParam);
    }
  }, [verifyParam]);

  // Protect private & desktop routes
  useEffect(() => {
    if (desktopMode) {
      if (!desktopSetupDone) return;
      if (
        isPublicLandingPath(path) ||
        path === '/inscription' ||
        path === '/super-admin'
      ) {
        navigateTo(isAuthenticated ? '/app' : '/connexion', { replace: true });
        return;
      }
      if (path === '/app' && !isAuthenticated) {
        navigateTo('/connexion', { replace: true });
      } else if (path === '/connexion' && isAuthenticated) {
        navigateTo('/app', { replace: true });
      }
      return;
    }

    if (passwordRecoveryMode) {
      if (path !== '/connexion') {
        navigateTo('/connexion', { replace: true });
      }
      return;
    }

    if ((path === '/app' || path === '/super-admin') && !isAuthenticated) {
      navigateTo('/connexion', { replace: true });
    } else if (path === '/super-admin' && isAuthenticated && user && !isPlatformOwner) {
      navigateTo('/app', { replace: true });
    } else if (path === '/connexion' && isAuthenticated) {
      navigateTo('/app', { replace: true });
    }
  }, [desktopMode, desktopSetupDone, path, isAuthenticated, user, isPlatformOwner, passwordRecoveryMode]);

  const handleCloseVerifyModal = () => {
    setVerifyModalToken(null);
    if (verifyParam) {
      navigateTo(path || '/', { replace: true });
    }
  };

  // Global persistent sale receipt overlay (persists across modules AND even when trial/register locked)
  const canRenderGlobalReceipt = Boolean(
    isAuthenticated &&
      !welcomeVisible &&
      activeTenant &&
      settings &&
      activeSaleReceipt &&
      activeSaleReceipt.tenantId === activeTenant.id
  );

  const renderPageView = () => {
    // 0. Standalone Desktop Edition First-Run Admin Configuration
    if (desktopMode && !desktopSetupDone) {
      return <DesktopSetupPage onSetupComplete={onDesktopSetupComplete} />;
    }

    if (desktopMode) {
      if (!isAuthenticated || path === '/connexion') {
        return <LoginPage redirectTo="/app" />;
      }
    } else {
      // 1. Public Landing Pages (/, /fonctionnalites, /tarifs, /a-propos)
      if (isPublicLandingPath(path)) {
        return <LandingPage currentPath={path} />;
      }

      // 2. Public Authentication Pages (/connexion, /inscription)
      if (path === '/inscription') {
        return <RegisterPage />;
      }

      if (path === '/connexion' || !isAuthenticated || passwordRecoveryMode) {
        return <LoginPage redirectTo={path === '/super-admin' ? '/super-admin' : '/app'} />;
      }
    }

    if (user?.is_suspended && !isPlatformOwner) {
      return (
        <div className="app-theme-scope min-h-screen bg-[#F3F6FB] dark:bg-[#0B1220] flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-white dark:bg-[#111B2E] rounded-3xl border border-red-200 dark:border-red-900/50 p-8 text-center shadow-sm space-y-5">
            <div className="w-14 h-14 rounded-2xl bg-red-50 text-[#EF4444] flex items-center justify-center mx-auto">
              <Ban className="w-7 h-7" />
            </div>
            <div className="space-y-2">
              <h1 className="text-xl font-extrabold text-[#071F49]">Compte utilisateur suspendu</h1>
              <p className="text-sm text-slate-600">
                Votre compte (<span className="font-bold text-[#071F49]">{user.email}</span>) a été suspendu par le Super Admin.
              </p>
              {user.suspended_reason && (
                <p className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-xl px-3 py-2">
                  Motif : {user.suspended_reason}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={async () => {
                await signOut('manual');
                navigateTo(desktopMode ? '/connexion' : '/');
              }}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#071F49] text-white text-xs font-bold hover:bg-[#0B2A63]"
            >
              <LogOut className="w-4 h-4" />
              Se déconnecter
            </button>
          </div>
        </div>
      );
    }

    // 3. Post-login Welcome Splash Screen before entering workspace (only once workspace is active)
    if (
      welcomeVisible &&
      user &&
      (isPlatformOwner ||
        (activeTenant && (desktopMode || (!trialStatus.isPendingApproval && !trialStatus.isSuspended))))
    ) {
      return (
        <WelcomeSplashPage
          tenant={activeTenant}
          user={user}
          roleName={activeRole ? ROLE_BADGE_LABELS[activeRole.code] : undefined}
          onComplete={dismissWelcome}
        />
      );
    }

    // 4. Dedicated 3rd Space: Standalone Super Admin Console (/super-admin) — strictly manofthetech22@gmail.com (disabled in Desktop)
    if (!desktopMode && path === '/super-admin' && isPlatformOwner) {
      return <SuperAdminPage />;
    }

    // 5. Strict Isolation Gate for new accounts: Blank onboarding + Plan selection + Super Admin approval
    if (isTenantLoading) {
      return (
        <div className="app-theme-scope min-h-screen bg-[#F3F6FB] dark:bg-[#0B1220] flex flex-col items-center justify-center text-[#071F49] dark:text-slate-100 p-4">
          <BrandLoader size="md" label="Chargement de votre espace sécurisé..." />
        </div>
      );
    }

    if (!desktopMode && !isPlatformOwner && (!activeTenant || trialStatus.isPendingApproval)) {
      return <OnboardingWorkspacePage />;
    }

    // 6. Protected Private Tenant Workspace (/app)
    const renderModule = () => {
      switch (activeModule) {
        case 'dashboard':
          return <DashboardPage onNavigate={setActiveModule} />;
        case 'pos':
          return <POSPage />;
        case 'sales':
          return (
            <SalesPage
              onOpenReturn={(saleNumber) => {
                setPreselectedReturnTicket(saleNumber);
                setActiveModule('returns');
              }}
              onOpenPos={() => setActiveModule('pos')}
            />
          );
        case 'returns':
          return (
            <ReturnsPage
              initialTicketSearch={preselectedReturnTicket}
              onConsumeInitialTicket={() => setPreselectedReturnTicket(undefined)}
            />
          );
        case 'products':
          return <ProductsPage />;
        case 'categories':
          return <CategoriesPage />;
        case 'stock':
          return <StockPage onNavigatePurchases={() => setActiveModule('purchases')} />;
        case 'promotions':
          return <PromotionsPage />;
        case 'customers':
          return <CustomersPage />;
        case 'suppliers':
          return <SuppliersPage />;
        case 'purchases':
          return <PurchasesPage />;
        case 'treasury':
          return <TreasuryPage />;
        case 'mobile_money':
          return (
            <MobileMoneyPage
              onOpenFeeSettings={() => {
                setSettingsTab('mobile_money');
                setActiveModule('settings');
              }}
            />
          );
        case 'reports':
          return <ReportsPage />;
        case 'accounting':
          return <AccountingPage />;
        case 'hr':
          return <HRPage />;
        case 'users':
          return <UsersPage />;
        case 'audit':
          return <AuditLogPage />;
        case 'settings':
          return <SettingsPage initialTab={settingsTab} />;
      }
    };

    return (
      <MainLayout
        activeModule={activeModule}
        onNavigate={(mod) => {
          if (mod === 'settings') setSettingsTab('company');
          setActiveModule(mod);
        }}
        onOpenSaasAdmin={() => {
          if (isPlatformOwner) {
            navigateTo('/super-admin');
          }
        }}
      >
        {renderModule()}
      </MainLayout>
    );
  };

  return (
    <>
      {renderPageView()}
      <TableExplorer />

      {canRenderGlobalReceipt && activeSaleReceipt && activeTenant && settings && (
        <>
          <ThermalReceiptModal
            isOpen={!activeSaleReceipt.minimized}
            onClose={closeSaleReceipt}
            onNewSale={
              hasPermission('pos.sell')
                ? () => {
                    closeSaleReceipt();
                    setActiveModule('pos');
                  }
                : undefined
            }
            onMinimize={() => setReceiptMinimized(true)}
            tenant={activeTenant}
            settings={settings}
            sale={activeSaleReceipt.sale}
            items={activeSaleReceipt.items}
            payments={activeSaleReceipt.payments}
          />

          {activeSaleReceipt.minimized && (
            <div className="fixed bottom-20 lg:bottom-4 right-4 z-50 flex items-center gap-2 bg-[#071F49] text-white pl-3.5 pr-2 py-2 rounded-2xl shadow-2xl border border-white/15">
              <button
                type="button"
                onClick={() => setReceiptMinimized(false)}
                title="Réafficher le reçu de vente en cours"
                className="flex items-center gap-2 text-xs font-bold hover:text-[#38BDF8]"
              >
                <Receipt className="w-4 h-4 text-[#38BDF8]" />
                <span>Reçu {activeSaleReceipt.sale.sale_number}</span>
              </button>
              <button
                type="button"
                onClick={closeSaleReceipt}
                title="Fermer définitivement ce reçu"
                className="p-1.5 rounded-xl hover:bg-white/15 text-blue-200 hover:text-white"
                aria-label="Fermer le reçu"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </>
      )}

      <ReceiptVerifierModal
        isOpen={Boolean(verifyModalToken)}
        onClose={handleCloseVerifyModal}
        initialInput={verifyModalToken || ''}
      />
    </>
  );
};

export default function App() {
  const [ready, setReady] = useState(false);
  const [desktopSetupDone, setDesktopSetupDone] = useState(true);
  const [activeTenantId, setActiveTenantId] = useState<string>(() => getInitialTenantId());
  const [activeUserId, setActiveUserId] = useState<string | null>(() => getInitialUserId());

  useEffect(() => {
    ensureSeeded().then(async () => {
      const setupOk = await hasCompletedDesktopSetup();
      setDesktopSetupDone(setupOk);
      setReady(true);
    });
  }, []);

  if (!ready) {
    return (
      <div className="min-h-screen bg-[#071B3B] flex flex-col items-center justify-center text-white p-4">
        <BrandLoader size="lg" label="Initialisation de POS_TECH..." tone="dark" />
      </div>
    );
  }

  return (
    <ThemeProvider>
      <ToastProvider>
        <TenantProvider
          activeUserId={activeUserId}
          activeTenantId={activeTenantId}
          setActiveTenantId={setActiveTenantId}
        >
          <AuthProvider
            activeTenantId={activeTenantId}
            activeUserId={activeUserId}
            setActiveUserId={setActiveUserId}
          >
            <DraftProvider activeTenantId={activeTenantId}>
              <AppContent
                desktopSetupDone={desktopSetupDone}
                onDesktopSetupComplete={() => setDesktopSetupDone(true)}
              />
            </DraftProvider>
          </AuthProvider>
        </TenantProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
