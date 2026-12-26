import { isDeepStrictEqual } from 'node:util';

type RestDocument = {
  name: string;
  fields: Record<string, unknown>;
  updateTime?: string;
};

type AccessOptions = {
  projectId: string;
  uid: string;
  token: string;
  baseUrl?: string;
  fetcher?: typeof fetch;
};

type RestoreOptions = AccessOptions & {
  currentBackup: string;
  confirmed: boolean;
  sessionsClosed: boolean;
};

type RestoreLegacyOptions = RestoreOptions & { legacyBackup: string };
type RestoreRollingOptions = RestoreOptions & { rollingBackup: string };

function parseBackup(json: string, expectedName: string): RestDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid backup JSON');
    throw error;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid backup document');
  const document = parsed as Record<string, unknown>;
  if (document.name !== expectedName || !document.fields || typeof document.fields !== 'object' || Array.isArray(document.fields)) {
    throw new Error('Backup document does not belong to the requested account and project');
  }
  return document as RestDocument;
}

function validatePlan(document: RestDocument, target: 'data' | 'rolling') {
  const data = document.fields.data as { arrayValue?: { values?: unknown[] } } | undefined;
  const isContainer = (value: unknown, key: 'mapValue' | 'arrayValue') => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const container = (value as Record<string, unknown>)[key];
    return !!container && typeof container === 'object' && !Array.isArray(container);
  };
  const count = data?.arrayValue?.values?.length;
  const schema = document.fields.schemaVersion as { integerValue?: unknown } | undefined;
  if (!Array.isArray(data?.arrayValue?.values) ||
      (target === 'data' ? count !== 60 : !count || count < 61 || count > 66 || schema?.integerValue !== '1') ||
      !data.arrayValue.values.every(value => isContainer(value, 'mapValue')) ||
      !isContainer(document.fields.fixed, 'arrayValue') ||
      !isContainer(document.fields.varExp, 'mapValue')) {
    throw new Error(target === 'data'
      ? 'The legacy backup is not a complete 60-month financial plan'
      : 'The rolling backup is not a complete rolling financial plan');
  }
}

function withoutUpdatedAt(fields: Record<string, unknown>) {
  const result = { ...fields };
  delete result.updatedAt;
  return result;
}

function access(options: AccessOptions) {
  const { projectId, uid, token } = options;
  if (!/^[a-z][a-z0-9-]{4,29}$/.test(projectId) || !uid || uid.length > 128 || /[/]/.test(uid) || uid === '.' || uid === '..') {
    throw new Error('Invalid project or user identifier');
  }
  const baseUrl = options.baseUrl ?? 'https://firestore.googleapis.com';
  if (baseUrl !== 'https://firestore.googleapis.com' &&
      !(baseUrl === 'http://127.0.0.1:8089' && projectId === 'demo-budgetplanner')) {
    throw new Error('Only the demo project may use the local Firestore emulator');
  }
  if (!token.trim()) throw new Error('An administrator access token is required');

  const root = `projects/${projectId}/databases/(default)/documents/users/${uid}/financial`;
  const endpoint = `${baseUrl}/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
  return {
    root, endpoint,
    docPath: `users/${encodeURIComponent(uid)}/financial`,
    headers: { Authorization: `Bearer ${token}` },
    fetcher: options.fetcher ?? fetch,
  };
}

export async function exportCurrentFinancialBackup(options: AccessOptions, documentId: 'data' | 'rolling'): Promise<string> {
  const { root, endpoint, docPath, headers, fetcher } = access(options);
  const response = await fetcher(`${endpoint}/${docPath}/${documentId}`, { headers, cache: 'no-store' });
  if (!response.ok) throw new Error(`Could not export the current financial plan (${response.status})`);
  const json = await response.text();
  const current = parseBackup(json, `${root}/${documentId}`);
  if (typeof current.updateTime !== 'string' || !current.updateTime) {
    throw new Error('The current backup must include its server update time');
  }
  return json;
}

async function restoreBackup(options: RestoreOptions, backup: string, target: 'data' | 'rolling'): Promise<void> {
  if (!options.confirmed) throw new Error('Confirm the full backup restore before continuing');
  if (!options.sessionsClosed) throw new Error('Close all user sessions before restoring the backup');
  const { root, endpoint, docPath, headers, fetcher } = access(options);
  const currentId = target === 'data' ? 'rolling' : 'data';
  const restoredBackup = parseBackup(backup, `${root}/${target}`);
  const currentBackup = parseBackup(options.currentBackup, `${root}/${currentId}`);
  validatePlan(restoredBackup, target);
  if (typeof currentBackup.updateTime !== 'string' || !currentBackup.updateTime) {
    throw new Error('The current backup must include its server update time');
  }

  const currentResponse = await fetcher(`${endpoint}/${docPath}/${currentId}`, { headers, cache: 'no-store' });
  if (!currentResponse.ok) throw new Error(`Could not read the current financial plan (${currentResponse.status})`);
  const current = parseBackup(JSON.stringify(await currentResponse.json()), `${root}/${currentId}`);
  if (current.updateTime !== currentBackup.updateTime || !isDeepStrictEqual(current.fields, currentBackup.fields)) {
    throw new Error('The current financial plan changed; download a new current backup before restoring');
  }
  const targetResponse = await fetcher(`${endpoint}/${docPath}/${target}`, { headers, cache: 'no-store' });
  if (targetResponse.ok) throw new Error(`A ${target === 'data' ? 'legacy' : 'rolling'} plan already exists; restore stopped without overwriting it`);
  if (targetResponse.status !== 404) throw new Error(`Could not check the destination plan (${targetResponse.status})`);

  try {
    const result = await fetcher(`${endpoint}:commit`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        writes: [
          {
            update: { name: restoredBackup.name, fields: restoredBackup.fields },
            currentDocument: { exists: false },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          },
          { delete: current.name, currentDocument: { updateTime: currentBackup.updateTime } },
        ],
      }),
    });
    if (!result.ok) throw new Error(`Restore commit returned HTTP ${result.status}`);
    const restoredResponse = await fetcher(`${endpoint}/${docPath}/${target}`, { headers, cache: 'no-store' });
    const removedResponse = await fetcher(`${endpoint}/${docPath}/${currentId}`, { headers, cache: 'no-store' });
    if (!restoredResponse.ok || removedResponse.status !== 404) throw new Error('Could not verify the restored plan');
    const restored = parseBackup(JSON.stringify(await restoredResponse.json()), `${root}/${target}`);
    if (!isDeepStrictEqual(withoutUpdatedAt(restored.fields), withoutUpdatedAt(restoredBackup.fields))) {
      throw new Error('The restored plan does not match the backup');
    }

  } catch (error) {
    throw new Error('Restore may have committed; check the server before retrying.', { cause: error });
  }
}

export async function restoreFinancialBackup(options: RestoreLegacyOptions): Promise<void> {
  return restoreBackup(options, options.legacyBackup, 'data');
}

export async function restoreRollingFinancialBackup(options: RestoreRollingOptions): Promise<void> {
  return restoreBackup(options, options.rollingBackup, 'rolling');
}
