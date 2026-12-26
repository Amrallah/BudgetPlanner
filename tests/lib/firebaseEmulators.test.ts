import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  initializeApp: vi.fn((config: object) => ({ options: config })),
  getApps: vi.fn<() => object[]>(() => []),
  getApp: vi.fn(),
  connectAuth: vi.fn(),
  connectFirestore: vi.fn(),
}));
vi.mock('firebase/app', () => ({
  initializeApp: mocks.initializeApp,
  getApps: mocks.getApps,
  getApp: mocks.getApp,
}));
vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({})),
  connectAuthEmulator: mocks.connectAuth,
}));
vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({})),
  connectFirestoreEmulator: mocks.connectFirestore,
}));

describe('Firebase emulator isolation', () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it('uses the demo project and local emulators only when explicitly enabled in development', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('NEXT_PUBLIC_FIREBASE_EMULATORS', 'true');
    await import('@/lib/firebase');
    expect(mocks.initializeApp).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'demo-budgetplanner' }));
    expect(mocks.connectAuth).toHaveBeenCalledWith(expect.anything(), 'http://127.0.0.1:9099', expect.anything());
    expect(mocks.connectFirestore).toHaveBeenCalledWith(expect.anything(), '127.0.0.1', 8089);
  });

  it('never switches a production build to emulators', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_FIREBASE_EMULATORS', 'true');
    await import('@/lib/firebase');
    expect(mocks.initializeApp).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'financialbudgetplanner' }));
    expect(mocks.connectAuth).not.toHaveBeenCalled();
    expect(mocks.connectFirestore).not.toHaveBeenCalled();
  });

  it('refuses emulator mode if an existing Firebase app points at a real project', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('NEXT_PUBLIC_FIREBASE_EMULATORS', 'true');
    mocks.getApps.mockReturnValueOnce([{}]);
    mocks.getApp.mockReturnValueOnce({ options: { projectId: 'financialbudgetplanner' } });
    await expect(import('@/lib/firebase')).rejects.toThrow(/emulator.*project/i);
    expect(mocks.connectFirestore).not.toHaveBeenCalled();
  });
});
