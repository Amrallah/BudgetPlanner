import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore, setDoc, Timestamp, type Firestore } from 'firebase/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const firebase = vi.hoisted(() => ({ db: null as Firestore | null }));
vi.mock('@/lib/firebase', () => ({ get db() { return firebase.db; } }));
vi.mock('@/lib/finance', () => ({ getFinancialData: vi.fn().mockResolvedValue(null) }));
vi.mock('@/components/AuthProvider', () => ({
  useAuth: () => ({ user: { uid: 'owner' }, loading: false }),
}));

import { useFinancialState } from '@/lib/hooks/useFinancialState';

const describeEmulator = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;

describeEmulator('rolling financial state with Firestore', () => {
  let environment: RulesTestEnvironment;
  let app: FirebaseApp;
  let db: Firestore;
  let appIndex = 0;

  beforeAll(async () => {
    environment = await initializeTestEnvironment({
      projectId: 'demo-budgetplanner',
      firestore: { rules: readFileSync(resolve('firestore.rules'), 'utf8') },
    });
  });
  beforeEach(async () => {
    await environment.clearFirestore();
    const endpoint = process.env.FIRESTORE_EMULATOR_HOST;
    if (!endpoint) throw new Error('Firestore emulator is required');
    const url = new URL(`http://${endpoint}`);
    app = initializeApp({ projectId: 'demo-budgetplanner' }, `rolling-state-${appIndex++}`);
    db = getFirestore(app);
    connectFirestoreEmulator(db, url.hostname, Number(url.port), { mockUserToken: { sub: 'owner' } });
    firebase.db = db;
  });
  afterEach(async () => {
    cleanup();
    await deleteApp(app);
    firebase.db = null;
  });
  afterAll(async () => { await environment.cleanup(); });

  it('creates a new plan and reloads an atomic reset with the selected salary day', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
    await waitFor(() => expect(result.current.loadedPlanKind).toBe('new'));
    act(() => {
      result.current.setSalaryDay(31);
      result.current.setData(previous => previous.map(month => ({ ...month, inc: 1000, save: 1000, defSave: 1000 })));
    });
    expect(await act(async () => result.current.saveData())).toMatchObject({ success: true });
    expect((await getDocFromServer(ref)).data()).toMatchObject({ salaryDay: 31, schemaVersion: 1 });
    expect(await act(async () => result.current.resetRollingData(12, true))).toMatchObject({ success: true });
    await waitFor(() => expect(result.current.loadedPlanKind === 'rolling' && result.current.salaryDay === 12).toBe(true));
    expect(result.current.data).toHaveLength(61);
    expect(result.current.data.every(month => month.inc === 0)).toBe(true);
    expect((await getDocFromServer(ref)).data()).toMatchObject({ salaryDay: 12, schemaVersion: 1, fixed: [] });
  });

  it('rejects a stale reset without replacing newer financial data', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
    await waitFor(() => expect(result.current.loadedPlanKind).toBe('new'));
    expect(await act(async () => result.current.saveData())).toMatchObject({ success: true });
    await setDoc(ref, { updatedAt: Timestamp.fromMillis(Date.now() + 1000), autoRollover: true }, { merge: true });
    expect(await act(async () => result.current.resetRollingData(12, true))).toMatchObject({
      success: false, error: expect.stringMatching(/changed; reload/i),
    });
    expect(result.current.loadError).toMatch(/changed; reload/i);
    expect((await getDocFromServer(ref)).data()).toMatchObject({ salaryDay: 25, autoRollover: true });
  });
});
