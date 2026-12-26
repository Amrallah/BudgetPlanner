// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, getDocFromServer, terminate } from 'firebase/firestore';
import { auth, db } from '@/lib/firebase';
import { getFinancialData } from '@/lib/finance';
import { validateFinancialDoc } from '@/lib/validators';

const email = process.env.FIREBASE_TEST_EMAIL;
const password = process.env.FIREBASE_TEST_PASSWORD;

describe.skipIf(!email && !password)('live Firebase test account (read-only)', () => {
  beforeAll(async () => {
    if (!email || !password) {
      throw new Error('Set both FIREBASE_TEST_EMAIL and FIREBASE_TEST_PASSWORD to run live Firebase tests.');
    }
    await signInWithEmailAndPassword(auth, email, password);
  }, 30000);

  afterAll(async () => {
    await signOut(auth);
    await terminate(db);
  });

  it('authenticates the test account', () => {
    expect(auth.currentUser?.email?.toLowerCase()).toBe(email?.toLowerCase());
  });

  it('loads the account financial document from Firestore', async () => {
    const user = auth.currentUser;
    if (!user) throw new Error('Test account is not signed in.');

    const snapshot = await getDocFromServer(doc(db, 'users', user.uid, 'financial', 'data'));
    const loaded = await getFinancialData(user.uid);

    if (!snapshot.exists()) {
      expect(loaded).toBeNull();
      return;
    }

    const validation = validateFinancialDoc(snapshot.data());
    expect(validation.errors).toEqual([]);
    expect(loaded).toEqual(validation.value);
  }, 30000);
});
