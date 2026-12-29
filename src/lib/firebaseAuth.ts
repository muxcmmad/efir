import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/gmail.send',
];

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

let activeSignInPromise: Promise<{ user: User; accessToken: string }> | null = null;
// Strictly in-memory token cache — never persisted to localStorage or sessionStorage.
let cachedAccessToken: string | null = null;

export class GoogleAuthFriendlyError extends Error {
  code: string;
  needsNewTabHint: boolean;

  constructor(message: string, code: string, needsNewTabHint = false) {
    super(message);
    this.name = 'GoogleAuthFriendlyError';
    this.code = code;
    this.needsNewTabHint = needsNewTabHint;
  }
}

function mapFirebaseAuthError(err: unknown): GoogleAuthFriendlyError {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return new GoogleAuthFriendlyError(
      'Google kirish oynasi tugallanmasdan yopildi. Qaytadan kirib ko‘ring yoki ilovani alohida oynada ochib ulaning.',
      code,
      true
    );
  }
  if (code === 'auth/popup-blocked') {
    return new GoogleAuthFriendlyError(
      'Brauzer Google kirish oynasini blokladi. Pop-up oynalarga ruxsat bering yoki ilovani alohida oynada oching.',
      code,
      true
    );
  }
  if (code === 'auth/unauthorized-domain') {
    return new GoogleAuthFriendlyError(
      'Ushbu sayt manzili Google kirish tizimida ruxsat etilmagan.',
      code,
      false
    );
  }
  if (code === 'auth/network-request-failed') {
    return new GoogleAuthFriendlyError(
      'Internet aloqasida xatolik yuz berdi. Qayta urinib ko‘ring.',
      code,
      false
    );
  }
  if (err instanceof GoogleAuthFriendlyError) {
    return err;
  }
  return new GoogleAuthFriendlyError(
    'Google akkauntga ulanib bo‘lmadi. Qaytadan urinib ko‘ring.',
    code || 'unknown',
    true
  );
}

function buildProvider(loginHint?: string): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of GOOGLE_WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  const params: Record<string, string> = {
    prompt: 'select_account',
  };
  if (loginHint) {
    params.login_hint = loginHint;
  }
  provider.setCustomParameters(params);
  return provider;
}

export const initGoogleAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!activeSignInPromise) {
        cachedAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
};

export const googleDriveSignIn = async (
  loginHint?: string
): Promise<{
  user: User;
  accessToken: string;
}> => {
  // Reuse active popup promise to avoid double-clicks closing the first popup
  if (activeSignInPromise) {
    return activeSignInPromise;
  }

  activeSignInPromise = (async () => {
    try {
      const provider = buildProvider(loginHint);
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (!credential?.accessToken) {
        throw new GoogleAuthFriendlyError(
          'Google ruxsat kaliti olinmadi. Qaytadan urinib ko‘ring.',
          'missing-token',
          true
        );
      }
      cachedAccessToken = credential.accessToken;
      return { user: result.user, accessToken: cachedAccessToken };
    } catch (err) {
      throw mapFirebaseAuthError(err);
    } finally {
      activeSignInPromise = null;
    }
  })();

  return activeSignInPromise;
};

export const getDriveAccessToken = (): string | null => cachedAccessToken;

export const googleDriveSignOut = async (): Promise<void> => {
  cachedAccessToken = null;
  await auth.signOut();
};
