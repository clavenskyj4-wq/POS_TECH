import React, { useEffect, useState } from 'react';
import { Receipt, X } from 'lucide-react';
import { ensureSeeded } from './offline/seedLocalData';
import { ToastProvider } from './contexts/ToastContext';
import { TenantProvider, getInitialTenantId, useTenant } from './contexts/TenantContext';
import { AuthProvider, ROLE_BADGE_LABELS, useAuth } from './contexts/AuthContext';
import { DraftProvider, useDrafts } from './contexts/DraftContext';
import { MainLayout } from './layouts/MainLayout';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { WelcomeSplashPage } from './pages/WelcomeSplashPage';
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
import { UsersPage } from './pages/UsersPage';
import { AuditLogPage } from './pages/AuditLogPage';
import { SettingsPage, type SettingsTab } from './pages/SettingsPage';
import { ThermalReceiptModal } from './components/pos/ThermalReceiptModal';
import { ReceiptVerifierModal } from './components/pos/ReceiptVerifierModal';
import { getQueryParam, isPublicLandingPath, navigateTo, useAppRoute } from './utils/router';
import type { AppModuleId } from './types/database';

const AppContent: React.FC = () => {
  const { path } = useAppRoute();
  const { isAuthenticated, user, activeRole, welcomeVisible, dismissWelcome } = useAuth();
  const { activeTenant, settings } = useTenant();
  const { activeSaleReceipt, setReceiptMinimized, closeSaleReceipt } = useDrafts();

  const [activeModule, setActiveModule] = useState<AppModuleId>('dashboard');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('company');
  const [preselectedReturnTicket, setPreselectedReturnTicket] = useState<string | undefined>(undefined);

  // QR Verification modal from ?verify=... URL query param
  const verifyParam = getQueryParam('verify');
  const [verifyModalToken, setVerifyModalToken] = useState<string | null>(() => verifyParam);

  useEffect(() => {
    if (verifyParam) {
      setVerifyModalToken(verifyParam);
    }
  }, [verifyParam]);

  // Protect private routes (/app, /super-admin)
  useEffect(() => {
    if ((path === '/app' || path === '/super-admin') && !isAuthenticated) {
      navigateTo('/connexion', { replace: true });
    } else if (path === '/connexion' && isAuthenticated) {
      navigateTo('/app', { replace: true });
    }
  }, [path, isAuthenticated]);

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
    // 1. Public Landing Pages (/, /fonctionnalites, /tarifs, /a-propos)
    if (isPublicLandingPath(path)) {
      return <LandingPage currentPath={path} />;
    }

    // 2. Public Authentication Pages (/connexion, /inscription)
    if (path === '/inscription') {
      return <RegisterPage />;
    }

    if (path === '/connexion' || !isAuthenticated) {
      return <LoginPage redirectTo={path === '/super-admin' ? '/super-admin' : '/app'} />;
    }

    // 3. Post-login Welcome Splash Screen before entering workspace (only after explicit login)
    if (welcomeVisible && user) {
      return (
        <WelcomeSplashPage
          tenant={activeTenant}
          user={user}
          roleName={activeRole ? ROLE_BADGE_LABELS[activeRole.code] : undefined}
          onComplete={dismissWelcome}
        />
      );
    }

    // 4. Dedicated 3rd Space: Standalone Super Admin Console (/super-admin)
    if (path === '/super-admin') {
      return <SuperAdminPage />;
    }

    // 5. Protected Private Tenant Workspace (/app)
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
        onOpenSaasAdmin={() => navigateTo('/super-admin')}
      >
        {renderModule()}
      </MainLayout>
    );
  };

  return (
    <>
      {renderPageView()}

      {canRenderGlobalReceipt && activeSaleReceipt && activeTenant && settings && (
        <>
          <ThermalReceiptModal
            isOpen={!activeSaleReceipt.minimized}
            onClose={closeSaleReceipt}
            onMinimize={() => setReceiptMinimized(true)}
            tenant={activeTenant}
            settings={settings}
            sale={activeSaleReceipt.sale}
            items={activeSaleReceipt.items}
            payments={activeSaleReceipt.payments}
          />

          {activeSaleReceipt.minimized && (
            <div className="fixed bottom-4 right-4 z-50 flex items-center gap-2 bg-[#071F49] text-white pl-3.5 pr-2 py-2 rounded-2xl shadow-2xl border border-white/15">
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
  const [activeTenantId, setActiveTenantId] = useState<string>(() => getInitialTenantId());

  useEffect(() => {
    ensureSeeded().then(() => setReady(true));
  }, []);

  if (!ready) {
    return (
      <div className="min-h-screen bg-[#071B3B] flex flex-col items-center justify-center text-white gap-3">
        <div className="w-10 h-10 border-4 border-white/20 border-t-[#0866E9] rounded-full animate-spin" />
        <p className="text-sm font-semibold text-blue-100">Initialisation de POS_TECH...</p>
      </div>
    );
  }

  return (
    <ToastProvider>
      <TenantProvider activeTenantId={activeTenantId} setActiveTenantId={setActiveTenantId}>
        <AuthProvider activeTenantId={activeTenantId}>
          <DraftProvider activeTenantId={activeTenantId}>
            <AppContent />
          </DraftProvider>
        </AuthProvider>
      </TenantProvider>
    </ToastProvider>
  );
}
