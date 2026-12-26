import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { restoreFinancialBackup } from '@/lib/restoreFinancialBackup';

const describeEmulator = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;

describeEmulator('individual backup recovery with Firestore', () => {
  let environment: RulesTestEnvironment;
  const endpoint = 'http://127.0.0.1:8089/v1/projects/demo-budgetplanner/databases/(default)/documents/users/owner/financial';
  const headers = { Authorization: 'Bearer owner' };

  beforeAll(async () => {
    if (process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8089') {
      throw new Error('Recovery tests require the local demo Firestore emulator');
    }
    environment = await initializeTestEnvironment({
      projectId: 'demo-budgetplanner',
      firestore: { rules: readFileSync(resolve('firestore.rules'), 'utf8') },
    });
  });
  beforeEach(async () => { await environment.clearFirestore(); });
  afterAll(async () => { await environment?.cleanup(); });

  async function seed() {
    let backup = '';
    let currentBackup = '';
    const original = {
      data: Array.from({ length: 60 }, (_, index) => ({ inc: index, save: 0 })),
      fixed: [],
      varExp: { grocBudg: Array(60).fill(0) },
      unknown: { detail: 'preserve this value' },
    };
    await environment.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      const legacy = doc(db, 'users', 'owner', 'financial', 'data');
      const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
      await setDoc(legacy, original);
      backup = await (await fetch(`${endpoint}/data`, { headers })).text();
      await setDoc(rolling, {
        schemaVersion: 1,
        data: Array.from({ length: 61 }, (_, index) => ({ inc: index })),
        fixed: [],
        varExp: {},
        notes: 'newer data',
      });
      await deleteDoc(legacy);
      currentBackup = await (await fetch(`${endpoint}/rolling`, { headers })).text();
    });
    return { backup, currentBackup, original };
  }

  it('restores the complete backup atomically and updates its conflict timestamp', async () => {
    const { backup, currentBackup, original } = await seed();
    await restoreFinancialBackup({
      projectId: 'demo-budgetplanner', uid: 'owner', legacyBackup: backup, currentBackup,
      baseUrl: 'http://127.0.0.1:8089', token: 'owner', confirmed: true, sessionsClosed: true,
    });
    await environment.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      const restored = await getDoc(doc(db, 'users', 'owner', 'financial', 'data'));
      expect(restored.data()).toMatchObject(original);
      expect(restored.data()?.updatedAt?.toDate()).toBeInstanceOf(Date);
      expect((await getDoc(doc(db, 'users', 'owner', 'financial', 'rolling'))).exists()).toBe(false);
    });
  });

  it('does not alter data if the current plan changed after its backup', async () => {
    const { backup, currentBackup } = await seed();
    await environment.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users', 'owner', 'financial', 'rolling'), { schemaVersion: 1, notes: 'newer edit' });
    });
    await expect(restoreFinancialBackup({
      projectId: 'demo-budgetplanner', uid: 'owner', legacyBackup: backup, currentBackup,
      baseUrl: 'http://127.0.0.1:8089', token: 'owner', confirmed: true, sessionsClosed: true,
    })).rejects.toThrow(/current.*changed/i);
    await environment.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      expect((await getDoc(doc(db, 'users', 'owner', 'financial', 'data'))).exists()).toBe(false);
      expect((await getDoc(doc(db, 'users', 'owner', 'financial', 'rolling'))).data()?.notes).toBe('newer edit');
    });
  });

  it('backs up the current plan and only restores after explicit operator confirmation', async () => {
    const { backup, currentBackup } = await seed();
    const directory = await mkdtemp(resolve(tmpdir(), 'budgetplanner-recovery-'));
    const oldFile = resolve(directory, 'legacy.json');
    const currentFile = resolve(directory, 'current.json');
    const run = (sourceFile: string, savedFile: string, answer: string, reinstate = false) => new Promise<{ code: number | null; output: string }>((resolveRun, reject) => {
      const child = spawn(process.execPath, [
        resolve('scripts', 'restore-financial-backup.mjs'),
        'demo-budgetplanner', 'owner', sourceFile, savedFile, '--demo-emulator',
        ...(reinstate ? ['--reinstate-rolling'] : []),
      ], { env: { ...process.env, FIRESTORE_ADMIN_TOKEN: 'owner' }, stdio: 'pipe' });
      let output = '';
      child.stdout.on('data', chunk => { output += String(chunk); });
      child.stderr.on('data', chunk => { output += String(chunk); });
      child.on('error', reject);
      child.on('close', code => resolveRun({ code, output }));
      child.stdin.end(`${answer}\n`);
    });
    try {
      await writeFile(oldFile, backup);
      const cancelled = await run(oldFile, currentFile, 'no');
      expect(cancelled.code).not.toBe(0);
      expect(JSON.parse(await readFile(currentFile, 'utf8'))).toEqual(JSON.parse(currentBackup));
      expect((await fetch(`${endpoint}/rolling`, { headers })).status).toBe(200);
      const duplicate = await run(oldFile, currentFile, 'RESTORE demo-budgetplanner/owner');
      expect(duplicate.code).not.toBe(0);
      expect(JSON.parse(await readFile(currentFile, 'utf8'))).toEqual(JSON.parse(currentBackup));
      expect((await fetch(`${endpoint}/rolling`, { headers })).status).toBe(200);
      const savedAgain = resolve(directory, 'current-confirmed.json');
      const restored = await run(oldFile, savedAgain, 'RESTORE demo-budgetplanner/owner');
      expect(restored.code, restored.output).toBe(0);
      expect(JSON.parse(await readFile(savedAgain, 'utf8'))).toEqual(JSON.parse(currentBackup));
      expect((await fetch(`${endpoint}/rolling`, { headers })).status).toBe(404);
      expect((await fetch(`${endpoint}/data`, { headers })).status).toBe(200);
      const savedLegacy = resolve(directory, 'restored-legacy.json');
      const reinstated = await run(currentFile, savedLegacy, 'RESTORE demo-budgetplanner/owner', true);
      expect(reinstated.code, reinstated.output).toBe(0);
      expect(JSON.parse(await readFile(savedLegacy, 'utf8')).fields.data).toEqual(JSON.parse(backup).fields.data);
      const rollingNow = await (await fetch(`${endpoint}/rolling`, { headers })).json();
      expect(rollingNow.fields.notes).toEqual(JSON.parse(currentBackup).fields.notes);
      expect((await fetch(`${endpoint}/data`, { headers })).status).toBe(404);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
