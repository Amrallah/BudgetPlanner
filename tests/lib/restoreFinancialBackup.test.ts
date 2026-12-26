import { describe, expect, it, vi } from 'vitest';
import { exportCurrentFinancialBackup, restoreFinancialBackup, restoreRollingFinancialBackup } from '@/lib/restoreFinancialBackup';

const root = 'projects/demo-budgetplanner/databases/(default)/documents/users/test-user/financial';
const legacy = {
  name: `${root}/data`,
  fields: {
    data: { arrayValue: { values: Array.from({ length: 60 }, () => ({ mapValue: { fields: {} } })) } },
    fixed: { arrayValue: {} },
    varExp: { mapValue: { fields: {} } },
    updatedAt: { timestampValue: '2025-01-01T00:00:00Z' },
    unknown: { integerValue: '9007199254740993' },
  },
};
const rolling = {
  name: `${root}/rolling`,
  fields: {
    schemaVersion: { integerValue: '1' },
    data: { arrayValue: { values: Array.from({ length: 61 }, () => ({ mapValue: { fields: {} } })) } },
    fixed: { arrayValue: {} },
    varExp: { mapValue: { fields: {} } },
  },
  updateTime: '2026-01-01T00:00:00.123456Z',
};
const options = () => ({
  projectId: 'demo-budgetplanner',
  uid: 'test-user',
  legacyBackup: JSON.stringify(legacy),
  currentBackup: JSON.stringify(rolling),
  token: 'emulator-only',
  baseUrl: 'http://127.0.0.1:8089',
  confirmed: true,
  sessionsClosed: true,
});
const response = (status: number, data?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
} as Response);

describe('individual financial backup recovery', () => {
  it('exports the current rolling document without stripping Firestore values', async () => {
    const raw = JSON.stringify(rolling, null, 2);
    const fetcher = vi.fn().mockResolvedValue({ ok: true, text: async () => raw });
    const { projectId, uid, token, baseUrl } = options();
    await expect(exportCurrentFinancialBackup({ projectId, uid, token, baseUrl, fetcher }, 'rolling')).resolves.toBe(raw);
  });

  it('restores typed backup values atomically against the verified current plan', async () => {
    const restored = { ...legacy, fields: { ...legacy.fields, updatedAt: { timestampValue: '2026-02-01T00:00:00Z' } } };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response(200, rolling))
      .mockResolvedValueOnce(response(404))
      .mockResolvedValueOnce(response(200, {}))
      .mockResolvedValueOnce(response(200, restored))
      .mockResolvedValueOnce(response(404));
    await expect(restoreFinancialBackup({ ...options(), fetcher })).resolves.toBeUndefined();
    const [url, request] = fetcher.mock.calls[2] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:8089/v1/projects/demo-budgetplanner/databases/(default)/documents:commit');
    const body = JSON.parse(String(request.body));
    expect(body.writes).toEqual([
      {
        update: { name: legacy.name, fields: legacy.fields },
        currentDocument: { exists: false },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      },
      { delete: rolling.name, currentDocument: { updateTime: rolling.updateTime } },
    ]);
  });

  it('refuses missing confirmation, wrong-owner backups, and non-demo emulator targets', async () => {
    const fetcher = vi.fn();
    await expect(restoreFinancialBackup({ ...options(), confirmed: false, fetcher })).rejects.toThrow(/confirm/i);
    await expect(restoreFinancialBackup({ ...options(), sessionsClosed: false, fetcher })).rejects.toThrow(/sessions/i);
    await expect(restoreFinancialBackup({ ...options(), uid: 'other-user', fetcher })).rejects.toThrow(/backup.*document/i);
    await expect(restoreFinancialBackup({ ...options(), projectId: 'production', fetcher })).rejects.toThrow(/emulator/i);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses structurally damaged legacy backups before contacting Firestore', async () => {
    const fetcher = vi.fn();
    for (const fields of [
      { ...legacy.fields, fixed: { stringValue: 'not an array' } },
      { ...legacy.fields, varExp: { stringValue: 'not a map' } },
      { ...legacy.fields, data: { arrayValue: { values: Array(60).fill({ nullValue: null }) } } },
    ]) {
      await expect(restoreFinancialBackup({
        ...options(), legacyBackup: JSON.stringify({ ...legacy, fields }), fetcher,
      })).rejects.toThrow(/complete 60-month/i);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not expose malformed backup contents in error messages', async () => {
    const fetcher = vi.fn();
    await expect(restoreFinancialBackup({
      ...options(), legacyBackup: 'private-financial-data', fetcher,
    })).rejects.toThrow(/^Invalid backup JSON$/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('never restores if the current backup is stale or legacy data already exists', async () => {
    const stale = vi.fn().mockResolvedValueOnce(response(200, { ...rolling, updateTime: '2026-01-02T00:00:00Z' }));
    await expect(restoreFinancialBackup({ ...options(), fetcher: stale })).rejects.toThrow(/current.*changed/i);
    expect(stale).toHaveBeenCalledTimes(1);
    const occupied = vi.fn().mockResolvedValueOnce(response(200, rolling)).mockResolvedValueOnce(response(200, legacy));
    await expect(restoreFinancialBackup({ ...options(), fetcher: occupied })).rejects.toThrow(/legacy.*already exists/i);
    expect(occupied).toHaveBeenCalledTimes(2);
  });

  it('reports an uncertain outcome if the commit response is lost', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response(200, rolling))
      .mockResolvedValueOnce(response(404))
      .mockRejectedValueOnce(new Error('connection lost'));
    await expect(restoreFinancialBackup({ ...options(), fetcher })).rejects.toThrow(/may have committed/i);
  });

  it('reinstates a rolling backup only when the separately backed-up legacy plan is unchanged', async () => {
    const savedLegacy = { ...legacy, updateTime: '2026-03-01T00:00:00Z' };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response(200, savedLegacy))
      .mockResolvedValueOnce(response(404))
      .mockResolvedValueOnce(response(200, {}))
      .mockResolvedValueOnce(response(200, rolling))
      .mockResolvedValueOnce(response(404));
    await expect(restoreRollingFinancialBackup({
      ...options(), rollingBackup: JSON.stringify(rolling), currentBackup: JSON.stringify(savedLegacy), fetcher,
    })).resolves.toBeUndefined();
    const request = fetcher.mock.calls[2][1] as RequestInit;
    expect(JSON.parse(String(request.body)).writes[1]).toEqual({
      delete: savedLegacy.name, currentDocument: { updateTime: savedLegacy.updateTime },
    });
  });

  it('refuses to reinstate when the legacy plan changed or a rolling document exists', async () => {
    const savedLegacy = { ...legacy, updateTime: '2026-03-01T00:00:00Z' };
    const reverse = { ...options(), rollingBackup: JSON.stringify(rolling), currentBackup: JSON.stringify(savedLegacy) };
    const stale = vi.fn().mockResolvedValueOnce(response(200, { ...savedLegacy, updateTime: '2026-03-02T00:00:00Z' }));
    await expect(restoreRollingFinancialBackup({ ...reverse, fetcher: stale })).rejects.toThrow(/current.*changed/i);
    expect(stale).toHaveBeenCalledTimes(1);
    const occupied = vi.fn().mockResolvedValueOnce(response(200, savedLegacy)).mockResolvedValueOnce(response(200, rolling));
    await expect(restoreRollingFinancialBackup({ ...reverse, fetcher: occupied })).rejects.toThrow(/rolling.*already exists/i);
    expect(occupied).toHaveBeenCalledTimes(2);
  });
});
