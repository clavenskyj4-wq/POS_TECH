import { useEffect, useState } from 'react';

export type AppRoutePath =
  | '/'
  | '/fonctionnalites'
  | '/tarifs'
  | '/a-propos'
  | '/connexion'
  | '/inscription'
  | '/app'
  | '/super-admin';

const ROUTE_EVENT = 'pos-tech-route-change';

export function normalizeAppPath(pathname: string): AppRoutePath {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/fonctionnalites') return '/fonctionnalites';
  if (clean === '/tarifs') return '/tarifs';
  if (clean === '/a-propos') return '/a-propos';
  if (clean === '/connexion') return '/connexion';
  if (clean === '/inscription') return '/inscription';
  if (clean === '/super-admin') return '/super-admin';
  if (clean === '/app' || clean.startsWith('/app/')) return '/app';
  return '/';
}

export function isPublicLandingPath(path: AppRoutePath): boolean {
  return (
    path === '/' ||
    path === '/fonctionnalites' ||
    path === '/tarifs' ||
    path === '/a-propos'
  );
}

export function getQueryParam(name: string): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  return params.get(name);
}

export function navigateTo(to: string, options?: { replace?: boolean }): void {
  if (typeof window === 'undefined') return;
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === to) {
    window.dispatchEvent(new Event(ROUTE_EVENT));
    return;
  }
  if (options?.replace) {
    window.history.replaceState({}, '', to);
  } else {
    window.history.pushState({}, '', to);
  }
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

export function useAppRoute(): {
  path: AppRoutePath;
  search: string;
} {
  const [routeState, setRouteState] = useState<{ path: AppRoutePath; search: string }>(() => ({
    path: typeof window !== 'undefined' ? normalizeAppPath(window.location.pathname) : '/',
    search: typeof window !== 'undefined' ? window.location.search : '',
  }));

  useEffect(() => {
    const sync = () => {
      setRouteState({
        path: normalizeAppPath(window.location.pathname),
        search: window.location.search,
      });
    };
    window.addEventListener('popstate', sync);
    window.addEventListener(ROUTE_EVENT, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener(ROUTE_EVENT, sync);
    };
  }, []);

  return routeState;
}
