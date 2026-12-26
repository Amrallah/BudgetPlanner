import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  doc: vi.fn(),
  getIdToken: vi.fn(),
  auth: { currentUser: null as null | { uid: string; getIdToken: () => Promise<string> } },
  emulators: false,
}));

vi.mock('firebase/firestore', () => ({
  doc: mocks.doc,
}));
vi.mock('@/lib/firebase', () => ({
  db: { app: { options: { projectId: 'test-project' } } },
  auth: mocks.auth,
  get usingFirebaseEmulators() { return mocks.emulators; },
}));

import { getFinancialBackupJson } from '@/lib/finance';

describe('getFinancialBackupJson', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.doc.mockReturnValue({ path: 'users/test-user/financial/data' });
    mocks.getIdToken.mockResolvedValue('test-token');
    mocks.auth.currentUser = { uid: 'test-user', getIdToken: mocks.getIdToken };
    mocks.emulators = false;
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('exports the raw server document, preserving unknown fields and Firestore values', async () => {
    const document = {
      name: 'projects/test-project/databases/(default)/documents/users/test-user/financial/data',
      fields: {
        unknownField: { integerValue: '9007199254740993' },
        updatedAt: { timestampValue: '2026-01-01T00:00:00.123456789Z' },
      },
    };
    const rawJson = JSON.stringify(document, null, 2).replace('"9007199254740993"', '"9007199254740993" ');
    vi.mocked(fetch).mockResolvedValue({ ok: true, text: async () => rawJson } as Response);

    const result = await getFinancialBackupJson('test-user');

    expect(mocks.doc).toHaveBeenCalledWith(expect.anything(), 'users', 'test-user', 'financial', 'data');
    expect(fetch).toHaveBeenCalledWith(
      'https://firestore.googleapis.com/v1/projects/test-project/databases/(default)/documents/users/test-user/financial/data',
      expect.objectContaining({ headers: { Authorization: 'Bearer test-token' }, cache: 'no-store' }),
    );
    expect(result).toBe(rawJson);
    expect(JSON.parse(result)).toEqual(document);
  });

  it('does not export a nonexistent plan', async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 404 } as Response);

    await expect(getFinancialBackupJson('test-user')).rejects.toThrow('No saved financial data');
  });

  it('fetches backups from the local Firestore emulator when enabled', async () => {
    mocks.emulators = true;
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ name: 'projects/test-project/databases/(default)/documents/users/test-user/financial/data' }),
    } as Response);
    await getFinancialBackupJson('test-user');
    expect(fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:8089/v1/projects/test-project/databases/(default)/documents/users/test-user/financial/data',
      expect.anything(),
    );
  });

  it('exports the rolling document when explicitly requested', async () => {
    mocks.doc.mockReturnValue({ path: 'users/test-user/financial/rolling' });
    const raw = JSON.stringify({
      name: 'projects/test-project/databases/(default)/documents/users/test-user/financial/rolling',
      fields: { schemaVersion: { integerValue: '1' } },
    });
    vi.mocked(fetch).mockResolvedValue({ ok: true, text: async () => raw } as Response);
    expect(await getFinancialBackupJson('test-user', 'rolling')).toBe(raw);
    expect(mocks.doc).toHaveBeenCalledWith(expect.anything(), 'users', 'test-user', 'financial', 'rolling');
    expect(fetch).toHaveBeenCalledWith(
      expect.stringMatching(/financial\/rolling$/), expect.anything(),
    );
  });

  it('rejects unauthorized users and failed or mismatched server responses', async () => {
    mocks.auth.currentUser = null;
    await expect(getFinancialBackupJson('test-user')).rejects.toThrow('authenticated');
    expect(fetch).not.toHaveBeenCalled();

    mocks.auth.currentUser = { uid: 'different-user', getIdToken: mocks.getIdToken };
    await expect(getFinancialBackupJson('test-user')).rejects.toThrow('authenticated');
    expect(fetch).not.toHaveBeenCalled();

    mocks.auth.currentUser = { uid: 'test-user', getIdToken: mocks.getIdToken };
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
    await expect(getFinancialBackupJson('test-user')).rejects.toThrow('offline');

    vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 403 } as Response);
    await expect(getFinancialBackupJson('test-user')).rejects.toThrow('403');
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ name: 'unexpected' }) } as Response);
    await expect(getFinancialBackupJson('test-user')).rejects.toThrow('unexpected document');
  });
});
