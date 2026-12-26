import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import { getFirestore, initializeFirestore, type Firestore } from 'firebase/firestore';
import firebaseConfigJson from '../../firebase-applet-config.json';

// Auto-provisioned from Google Cloud / Firebase project `plated-vault-c3zd3`
// and extracted from `android/app/google-services.json` (`oauth_client` client_type: 3).
export const GOOGLE_WEB_CLIENT_ID =
  '21157464770-grtl7jsap3ids9j15pd77beliv4hrtth.apps.googleusercontent.com';

export const FIREBASE_PROJECT_ID = firebaseConfigJson.projectId;
export const FIRESTORE_DATABASE_ID = firebaseConfigJson.firestoreDatabaseId || 'auralis-db';

export const app: FirebaseApp = initializeApp(firebaseConfigJson);

function createPersistentAuth(firebaseApp: FirebaseApp): Auth {
  try {
    return initializeAuth(firebaseApp, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    });
  } catch {
    // Already initialized (HMR / OTA reload)
    const existing = getAuth(firebaseApp);
    void setPersistence(existing, indexedDBLocalPersistence).catch(() =>
      setPersistence(existing, browserLocalPersistence).catch(() => {}),
    );
    return existing;
  }
}

function createWebViewSafeFirestore(firebaseApp: FirebaseApp): Firestore {
  try {
    return initializeFirestore(
      firebaseApp,
      {
        experimentalAutoDetectLongPolling: true,
      },
      FIRESTORE_DATABASE_ID,
    );
  } catch {
    // Already initialized (HMR / OTA reload)
    return getFirestore(firebaseApp, FIRESTORE_DATABASE_ID);
  }
}

export const auth: Auth = createPersistentAuth(app);
export const db: Firestore = createWebViewSafeFirestore(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const u = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
