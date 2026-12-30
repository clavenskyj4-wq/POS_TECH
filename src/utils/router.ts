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

function isFileProtocol(): boolean {
  return typeof window !== 'undefined' && window.location.protocol === 'file:';
}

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

function readCurrentRoute(): { path: AppRoutePath; search: string } {
  if (typeof window === 'undefined') return { path: '/', search: '' };
  if (isFileProtocol()) {
    const rawHash = window.location.hash.replace(/^#/, '') || '/';
    const [hashPath, hashSearch = ''] = rawHash.split('?');
    return {
      path: normalizeAppPath(hashPath || '/'),
      search: hashSearch ? `?${hashSearch}` : window.location.search,
    };
  }
  return {
    path: normalizeAppPath(window.location.pathname),
    search: window.location.search,
  };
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
  const search = readCurrentRoute().search;
  const params = new URLSearchParams(search);
  return params.get(name);
}

export function navigateTo(to: string, options?: { replace?: boolean }): void {
  if (typeof window === 'undefined') return;
  if (isFileProtocol()) {
    const normalized = to.startsWith('/') ? to : `/${to}`;
    const targetHash = `#${normalized}`;
    if (window.location.hash === targetHash) {
      window.dispatchEvent(new Event(ROUTE_EVENT));
      return;
    }
    if (options?.replace) {
      window.location.replace(targetHash);
    } else {
      window.location.hash = targetHash;
    }
    window.dispatchEvent(new Event(ROUTE_EVENT));
    return;
  }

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
  const [routeState, setRouteState] = useState<{ path: AppRoutePath; search: string }>(() =>
    readCurrentRoute()
  );

  useEffect(() => {
    const sync = () => {
      setRouteState(readCurrentRoute());
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    window.addEventListener(ROUTE_EVENT, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
      window.removeEventListener(ROUTE_EVENT, sync);
    };
  }, []);

  return routeState;
}
