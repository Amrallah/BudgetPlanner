import { doc, getDoc, setDoc, serverTimestamp } from "firebase/firestore";
import { auth, db, usingFirebaseEmulators } from "@/lib/firebase";
import { validateFinancialDoc } from './validators';
import type { FinancialDoc } from './types';

export async function getFinancialData(uid: string): Promise<FinancialDoc | null> {
  const ref = doc(db, "users", uid, "financial", "data");
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  const raw = snap.data();
  const validation = validateFinancialDoc(raw);
  if (!validation.valid) {
    console.warn('Financial document failed validation', { uid, errors: validation.errors });
  }
  return validation.value;
}

export async function getFinancialBackupJson(uid: string, documentId: 'data' | 'rolling' = 'data'): Promise<string> {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) throw new Error('An authenticated user is required');
  const projectId = db.app.options.projectId;
  if (!projectId) throw new Error('Firebase project ID is missing');
  const ref = doc(db, "users", uid, "financial", documentId);
  const documentName = `projects/${projectId}/databases/(default)/documents/${ref.path}`;
  const encodedPath = ref.path.split('/').map(encodeURIComponent).join('/');
  const token = await user.getIdToken();
  const response = await fetch(
    `${usingFirebaseEmulators ? 'http://127.0.0.1:8089' : 'https://firestore.googleapis.com'}/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodedPath}`,
    { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' },
  );
  if (response.status === 404) throw new Error('No saved financial data to export');
  if (!response.ok) throw new Error(`Financial backup request failed (${response.status})`);
  const json = await response.text();
  const document: unknown = JSON.parse(json);
  if (!document || typeof document !== 'object' || !('name' in document) || document.name !== documentName) {
    throw new Error('Financial backup returned an unexpected document');
  }
  return json;
}

export async function saveFinancialData(uid: string, data: Record<string, unknown>) {
  const ref = doc(db, "users", uid, "financial", "data");
  await setDoc(ref, {
    ...data,
    updatedAt: serverTimestamp()
  });
}
