import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc, writeBatch } from 'firebase/firestore';

const describeEmulator = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;

describeEmulator('Firestore rolling-plan protection', () => {
  let environment: RulesTestEnvironment;

  beforeAll(async () => {
    environment = await initializeTestEnvironment({
      projectId: 'demo-budgetplanner',
      firestore: { rules: readFileSync(resolve('firestore.rules'), 'utf8') },
    });
  });

  beforeEach(async () => {
    await environment.clearFirestore();
  });

  afterAll(async () => {
    await environment?.cleanup();
  });

  const financialDoc = (uid: string) =>
    doc(environment.authenticatedContext(uid).firestore(), 'users', uid, 'financial', 'data');

  it('preserves ordinary owner access and denies access by other users', async () => {
    const owner = financialDoc('owner');
    await assertSucceeds(setDoc(owner, { data: [1] }));
    await assertSucceeds(getDoc(owner));
    await assertFails(getDoc(doc(environment.authenticatedContext('other').firestore(), 'users', 'owner', 'financial', 'data')));
    await assertFails(setDoc(doc(environment.authenticatedContext('other').firestore(), 'users', 'owner', 'financial', 'rolling'), { data: [1] }));
    await assertFails(setDoc(doc(environment.unauthenticatedContext().firestore(), 'users', 'owner', 'financial', 'data'), { data: [2] }));
  });

  it('allows atomic migration, then blocks legacy writes while the rolling plan remains writable', async () => {
    const db = environment.authenticatedContext('owner').firestore();
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    await assertSucceeds(setDoc(legacy, { data: [1] }));
    const migration = writeBatch(db);
    migration.set(rolling, { data: [1, 2] });
    migration.delete(legacy);
    await assertSucceeds(migration.commit());

    await assertFails(setDoc(legacy, { data: [1] }));
    await assertFails(setDoc(legacy, { data: [1] }, { merge: true }));
    await assertSucceeds(setDoc(rolling, { data: [1, 2, 3] }));
    await assertFails(deleteDoc(rolling));
  });

  it('blocks legacy updates and merge writes even when an old document still exists', async () => {
    await environment.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users', 'owner', 'financial', 'data'), { data: [1] });
      await setDoc(doc(context.firestore(), 'users', 'owner', 'financial', 'rolling'), { data: [1, 2] });
    });
    const legacy = financialDoc('owner');
    await assertFails(setDoc(legacy, { data: [1] }));
    await assertFails(setDoc(legacy, { data: [1] }, { merge: true }));
  });

  it('blocks a batch that creates a rolling plan and writes legacy data at the same time', async () => {
    const db = environment.authenticatedContext('owner').firestore();
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', 'owner', 'financial', 'data'), { data: [1] });
    batch.set(doc(db, 'users', 'owner', 'financial', 'rolling'), { data: [1, 2] });
    await assertFails(batch.commit());
  });

  it('preserves access to other user documents and legacy document deletion', async () => {
    const db = environment.authenticatedContext('owner').firestore();
    for (const path of ['users/owner', 'users/owner/notes/one', 'users/owner/financial/other', 'users/owner/financial/data/nested/one']) {
      await assertSucceeds(setDoc(doc(db, path), { value: 1 }));
    }
    const plan = financialDoc('owner');
    await assertSucceeds(setDoc(plan, { data: [1] }));
    await assertSucceeds(deleteDoc(plan));
  });
});
