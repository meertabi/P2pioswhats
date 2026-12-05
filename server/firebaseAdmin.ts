import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

let adminApp: App | null = null;

function getFirebaseAdminApp(): App | null {
  if (adminApp) return adminApp;
  const projectId = firebaseConfig?.projectId;
  if (!projectId || projectId === 'remixed-project-id') {
    return null;
  }
  adminApp = getApps().length ? getApp() : initializeApp({ projectId });
  return adminApp;
}

export function isFirebaseConfigured(): boolean {
  return Boolean(firebaseConfig?.projectId && firebaseConfig.projectId !== 'remixed-project-id');
}

export async function verifyFirebaseIdToken(idToken: string): Promise<DecodedIdToken | null> {
  const app = getFirebaseAdminApp();
  if (!app || !idToken) return null;
  try {
    return await getAuth(app).verifyIdToken(idToken);
  } catch {
    return null;
  }
}
