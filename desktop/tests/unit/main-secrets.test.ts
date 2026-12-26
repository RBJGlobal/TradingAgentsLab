// Main-process credential IPC (see electron/main.ts, engine-secrets.ts).
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type MenuItem = { label?: string; role?: string; submenu?: MenuItem[] };

const DEV_URL = 'http://localhost:5173/';

const h = vi.hoisted(() => ({
  isPackaged: false,
  pushFails: false,
  restarts: 0,
  switches: [] as string[],
  exitCode: null as number | null,
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  loadURL: vi.fn(),
  loadFile: vi.fn(),
  openDevTools: vi.fn(),
  relaunch: vi.fn(),
  quit: vi.fn(),
  spawn: vi.fn(() => ({ unref: vi.fn() })),
  template: [] as unknown[],
  winOpts: undefined as undefined | { webPreferences?: Record<string, unknown> },
  win: undefined as undefined | { webContents: { send: (...a: unknown[]) => void } },
  wcOn: new Map<string, (...a: unknown[]) => void>(),
  raw: new Map<string, (...a: unknown[]) => unknown>(),
  perm: { request: undefined as unknown, check: undefined as unknown },
  store: new Map<string, string>(),
  pushes: 0,
  source: null as null | (() => unknown),
  oauth: null as null | { access: string; refresh: string; expires: number; accountId?: string },
  refreshed: 0,
}));

vi.mock('electron', () => {
  class BrowserWindow {
    static getAllWindows() { return []; }
    constructor(opts: { webPreferences?: Record<string, unknown> }) { h.winOpts = opts; h.win = this; }
    webContents = { setWindowOpenHandler: vi.fn(), openDevTools: h.openDevTools, send: vi.fn(), on: (e: string, l: (...a: unknown[]) => void) => { h.wcOn.set(e, l); } };
    on = vi.fn();
    loadURL = h.loadURL;
    loadFile = h.loadFile;
    isDestroyed() { return false; }
  }
  return {
    app: {
      name: 'Trading Agents Lab',
      get isPackaged() { return h.isPackaged; },
      commandLine: { hasSwitch: (n: string) => h.switches.includes(n) },
      exit: vi.fn((code?: number) => { h.exitCode = code ?? 0; }),
      setName: vi.fn(),
      getAppPath: () => '/fake/repo/desktop',
      getPath: () => '/fake/userData',
      whenReady: () => Promise.resolve(),
      on: vi.fn(),
      quit: h.quit,
      relaunch: h.relaunch,
      dock: { setIcon: vi.fn() },
    },
    BrowserWindow,
    Menu: {
      buildFromTemplate: (t: unknown[]) => { h.template = t; return t; },
      setApplicationMenu: vi.fn(),
    },
    dialog: { showMessageBox: vi.fn(() => Promise.resolve({ response: 1 })) },
    ipcMain: {
      // Handlers are called as the page main loaded (the app's own UI).
      handle: (ch: string, fn: (...a: unknown[]) => unknown) =>
        h.raw.set(ch, fn) && h.handlers.set(ch, (...a: unknown[]) => fn({ senderFrame: loadedFrame() }, ...a)),
      on: vi.fn(),
    },
    shell: { openExternal: vi.fn(), openPath: vi.fn() },
    session: { defaultSession: {
      setPermissionRequestHandler: (f: unknown) => { h.perm.request = f; },
      setPermissionCheckHandler: (f: unknown) => { h.perm.check = f; },
    } },
  };
});

// The frame of whatever page main.ts loaded into the window.
function loadedFrame() {
  const file = h.loadFile.mock.calls.at(-1)?.[0] as string | undefined;
  const url = file ? pathToFileURL(file).href : (h.loadURL.mock.calls.at(-1)?.[0] as string | undefined);
  return { url, parent: null };
}
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, default: { ...actual, spawn: h.spawn }, spawn: h.spawn };
});
vi.mock('../../electron/engine-runner', () => ({
  onEngineExit: vi.fn(),
  onSignatureFailure: vi.fn(),
  pushEngineSecrets: vi.fn(() => {
    h.pushes += 1;
    return h.pushFails ? Promise.reject(new Error('engine: credential push not acknowledged')) : Promise.resolve();
  }),
  restartEngine: vi.fn(() => { h.restarts += 1; }),
  setEngineSecretsSource: vi.fn((f: () => unknown) => { h.source = f; }),
  startEngine: vi.fn(() => Promise.resolve({ port: 1, token: 't' })),
  stopEngine: vi.fn(),
}));
vi.mock('../../electron/oauth-openai', () => ({
  OpenAIOAuthService: class {
    async refreshIfNeeded() { h.refreshed += 1; return h.oauth; }
    engineCredentials() {
      return h.oauth ? { access: h.oauth.access, expires: h.oauth.expires, account_id: h.oauth.accountId ?? '' } : null;
    }
    getStatus() { return { connected: !!h.oauth }; }
    disconnect() { h.oauth = null; return true; }
    async startLogin() { return { success: true }; }
  },
}));
vi.mock('../../electron/secrets', () => ({
  deleteSecret: vi.fn((k: string) => h.store.delete(k)),
  getCorruptionRecovery: vi.fn(() => null),
  getSecret: vi.fn((k: string) => h.store.get(k) ?? null),
  isEncryptionAvailable: vi.fn(() => true),
  listSecrets: vi.fn(() => [...h.store.keys()].map((key) => ({ key, hint: '…', updatedAt: 't' }))),
  onSecretsRecovered: vi.fn(),
  secretsFileLocation: vi.fn(() => '/fake/userData/secrets.json'),
  setSecret: vi.fn((k: string, v: string) => { h.store.set(k, v); return { hint: '…' + v.slice(-4), updatedAt: 't', cipher: 'CIPHER' }; }),
}));
vi.mock('../../electron/upstream-check', () => ({ checkUpstream: vi.fn() }));
vi.mock('../../electron/window-state', () => ({
  loadWindowState: vi.fn(() => Promise.resolve(null)),
  saveWindowState: vi.fn(),
}));
vi.mock('../../electron/preload-ready', () => ({ waitForPreload: vi.fn(() => Promise.resolve()) }));
vi.mock('../../electron/consent', () => ({
  CONSENT_VERSION: 1,
  getAcceptedVersion: vi.fn(),
  recordConsent: vi.fn(),
}));
vi.mock('../../electron/updater', () => ({ registerUpdater: vi.fn() }));

async function startApp(opts: { packaged: boolean; url?: string }) {
  h.isPackaged = opts.packaged;
  vi.stubEnv('VITE_DEV_SERVER_URL', opts.url);
  vi.resetModules();
  await import('../../electron/main');
  await vi.waitFor(() => {
    expect(h.loadURL.mock.calls.length + h.loadFile.mock.calls.length).toBe(1);
  });
}


// Saved credentials are write-only from the renderer: secrets:get
// answers only for non-secret settings, the oauth: and webhook names are
// managed elsewhere, every change is pushed to the engine, and the ChatGPT
// sign-in is prepared without any token reaching the page.

const PROVIDER_KEYS = ['openai', 'anthropic', 'openrouter', 'gemini', 'xai', 'minimax'].map((p) => `llm:${p}`);
const SECRET_NAMES = [
  ...PROVIDER_KEYS,
  'data:alpaca-key-id', 'data:alpaca-secret', 'data:alpha-vantage',
  'telegram:bot-token', 'webhooks:configs', 'oauth:openai', 'oauth:anything',
];
const call = (ch: string, ...a: unknown[]) => h.handlers.get(ch)!(...a) as Promise<unknown>;

beforeEach(async () => {
  h.handlers.clear();
  h.raw.clear();
  h.store.clear();
  h.pushes = 0;
  h.oauth = null;
  h.refreshed = 0;
  vi.clearAllMocks();
  for (const k of SECRET_NAMES) h.store.set(k, `VALUE-${k}`);
  h.store.set('webhooks:configs', JSON.stringify([
    { id: 'w1', name: 'n', kind: 'generic', url: 'https://hooks.example/abcdSECRETPATH', secret: 'HMACSECRET', filter: { stances: [], min_conviction: 0 } },
  ]));
  h.store.set('local:base-url', 'http://localhost:11434/v1');
  h.store.set('local:model', 'llama3');
  await startApp({ packaged: true });
});

describe('saved credentials (main)', () => {
  it('secrets:get refuses every credential name, the webhook list and oauth names', async () => {
    for (const k of SECRET_NAMES) expect(await call('secrets:get', k), k).toBeNull();
    expect(await call('secrets:get', 42)).toBeNull();
  });

  it('secrets:get answers the non-secret local model settings', async () => {
    expect(await call('secrets:get', 'local:base-url')).toBe('http://localhost:11434/v1');
    expect(await call('secrets:get', 'local:model')).toBe('llama3');
  });

  it('secrets:set and secrets:delete refuse oauth: and the webhook list', async () => {
    for (const k of ['oauth:openai', 'oauth:anything', 'webhooks:configs']) {
      await expect(call('secrets:set', k, 'x')).rejects.toThrow();
      expect(await call('secrets:delete', k)).toBe(false);
      expect(h.store.has(k)).toBe(true);
    }
  });

  it('saving or deleting a key pushes to the engine, and set returns no cipher', async () => {
    const entry = await call('secrets:set', 'llm:openai', 'sk-new-value-1234');
    expect(entry).toEqual({ hint: '…1234', updatedAt: 't' });
    expect(h.pushes).toBe(1);
    await call('secrets:delete', 'llm:openai');
    expect(h.pushes).toBe(2);
    await call('secrets:set', 'local:model', 'qwen');
    expect(h.pushes).toBe(2); // not a credential the engine holds
  });

  it('a failed push after a delete restarts the engine, so the old value is gone', async () => {
    h.pushFails = true;
    h.restarts = 0;
    try {
      await expect(call('secrets:delete', 'llm:openai')).resolves.toBe(true);
      expect(h.restarts).toBe(1);
      await call('secrets:set', 'llm:openai', 'sk-new-value-1234');
      expect(h.restarts).toBe(2);
    } finally {
      h.pushFails = false;
    }
  });

  it('refuses a value too long to save', async () => {
    await expect(call('secrets:set', 'llm:openai', 'x'.repeat(16 * 1024 + 1))).rejects.toThrow(/too long/);
    expect(h.store.get('llm:openai')).toBe('VALUE-llm:openai');
  });

  it('writes the transcript with main\'s own CSP first, whatever the page sent', async () => {
    const fsMod = await import('node:fs');
    const spy = vi.spyOn(fsMod.default.promises, 'writeFile').mockResolvedValue();
    vi.spyOn(fsMod.default.promises, 'mkdir').mockResolvedValue(undefined);
    await call('transcript:open-html', '<!doctype html><html><head><script>x()</script></head><body>t</body></html>', 'nvda').catch(() => {});
    const written = String(spy.mock.calls[0]?.[1]);
    expect(written.indexOf('Content-Security-Policy')).toBeGreaterThan(-1);
    expect(written.indexOf('Content-Security-Policy')).toBeLessThan(written.indexOf('<script'));
    expect(written).toContain("default-src 'none'");
  });

  it('the engine snapshot carries keys and the access token, never the refresh token', async () => {
    h.oauth = { access: 'ACCESS-TOKEN', refresh: 'REFRESH-TOKEN', expires: 5, accountId: 'acct' };
    const snap = JSON.stringify(await h.source!());
    expect(snap).toContain('VALUE-llm:openai');
    expect(snap).toContain('ACCESS-TOKEN');
    expect(snap).not.toContain('REFRESH-TOKEN');
  });

  it('oauth:openai:prepare refreshes, pushes, and returns no token', async () => {
    h.oauth = { access: 'ACCESS-TOKEN', refresh: 'REFRESH-TOKEN', expires: 5 };
    const out = await call('oauth:openai:prepare');
    expect(out).toEqual({ connected: true });
    expect(h.refreshed).toBe(1);
    expect(h.pushes).toBe(1);
    h.oauth = null;
    expect(await call('oauth:openai:prepare')).toEqual({ connected: false });
    expect(h.raw.has('oauth:openai:credentials')).toBe(false);
  });

  it('webhooks:list hides URLs and secrets; webhooks:save keeps them when left blank', async () => {
    const list = (await call('webhooks:list')) as Array<Record<string, unknown>>;
    const text = JSON.stringify(list);
    expect(text).not.toContain('SECRETPATH');
    expect(text).not.toContain('HMACSECRET');
    expect(list[0]).toMatchObject({ id: 'w1', url: '', has_secret: true, url_hint: 'hooks.example …PATH' });
    const saved = await call('webhooks:save', [{ ...list[0], name: 'renamed', url: '' }]);
    expect(JSON.stringify(saved)).not.toContain('SECRETPATH');
    const stored = JSON.parse(h.store.get('webhooks:configs')!);
    expect(stored[0]).toMatchObject({ name: 'renamed', url: 'https://hooks.example/abcdSECRETPATH', secret: 'HMACSECRET' });
    expect(h.pushes).toBe(1);
  });
});
