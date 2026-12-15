import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type Auth,
  type Unsubscribe,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const GOOGLE_AUTH_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
] as const;

let firebaseAppInstance: FirebaseApp | null = null;
let firebaseAuthInstance: Auth | null = null;

// In-memory only OAuth access token cache (never stored in localStorage/sessionStorage)
let cachedAccessToken: string | null = null;
let isSigningIn = false;

function getFirebaseAuth(): Auth {
  if (!firebaseAppInstance) {
    firebaseAppInstance = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  }
  if (!firebaseAuthInstance) {
    firebaseAuthInstance = getAuth(firebaseAppInstance);
  }
  return firebaseAuthInstance;
}

function createGoogleProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  GOOGLE_AUTH_SCOPES.forEach((scope) => {
    provider.addScope(scope);
  });
  provider.setCustomParameters({
    prompt: 'select_account',
  });
  return provider;
}

export interface GoogleSignInProfile {
  uid: string;
  email: string;
  fullName: string;
  avatarUrl?: string;
  accessToken: string | null;
}

export function initGoogleAuthListener(
  onTokenReady?: (user: User, token: string) => void,
  onSignedOut?: () => void
): Unsubscribe {
  const auth = getFirebaseAuth();
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      if (cachedAccessToken) {
        onTokenReady?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
      }
    } else {
      cachedAccessToken = null;
      onSignedOut?.();
    }
  });
}

function mapFirebaseAuthError(error: unknown): Error {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';

  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return new Error('La fenêtre de connexion Google a été fermée avant la fin.');
    case 'auth/popup-blocked':
      return new Error(
        'Le navigateur a bloqué la fenêtre Google. Autorisez les fenêtres pop-up et réessayez.'
      );
    case 'auth/network-request-failed':
      return new Error('Connexion réseau impossible pour joindre le service Google.');
    case 'auth/unauthorized-domain':
      return new Error('Ce domaine n’est pas encore autorisé pour la connexion Google.');
    default:
      return error instanceof Error
        ? error
        : new Error('Échec de l’authentification avec Google.');
  }
}

export async function signInWithGooglePopup(): Promise<GoogleSignInProfile> {
  const auth = getFirebaseAuth();
  const provider = createGoogleProvider();

  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedAccessToken = credential?.accessToken ?? null;

    const fbUser = result.user;
    const resolvedEmail = (fbUser.email || fbUser.providerData?.[0]?.email || '').trim();
    if (!resolvedEmail) {
      throw new Error('Impossible de récupérer votre adresse e-mail depuis ce compte Google.');
    }

    const fullName =
      (fbUser.displayName || fbUser.providerData?.[0]?.displayName || '').trim() ||
      resolvedEmail.split('@')[0];

    const avatarUrl =
      fbUser.photoURL || fbUser.providerData?.[0]?.photoURL || undefined;

    return {
      uid: fbUser.uid,
      email: resolvedEmail,
      fullName,
      avatarUrl,
      accessToken: cachedAccessToken,
    };
  } catch (error) {
    throw mapFirebaseAuthError(error);
  } finally {
    isSigningIn = false;
  }
}

export function getGoogleAccessToken(): string | null {
  return cachedAccessToken;
}

export async function signOutGoogle(): Promise<void> {
  cachedAccessToken = null;
  const auth = getFirebaseAuth();
  await firebaseSignOut(auth);
}
