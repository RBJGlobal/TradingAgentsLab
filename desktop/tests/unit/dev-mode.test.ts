// Development-only behavior (dev server URL, DevTools, dev restart) applies
// only to development builds (electron/release-build.ts). Runs the real main.ts and menu.ts against a fake
// Electron, in both the packaged and the unpackaged case.
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type MenuItem = { label?: string; role?: string; submenu?: MenuItem[] };

const DEV_URL = 'http://localhost:5173/';

const h = vi.hoisted(() => ({
  isPackaged: false,
  switches: [] as string[],
  windowOpen: null as null | ((d: { url: string }) => unknown),
  openExternal: vi.fn(),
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
}));

vi.mock('electron', () => {
  class BrowserWindow {
    static getAllWindows() { return []; }
    constructor(opts: { webPreferences?: Record<string, unknown> }) { h.winOpts = opts; h.win = this; }
    webContents = { setWindowOpenHandler: (fn: (d: { url: string }) => unknown) => { h.windowOpen = fn; }, openDevTools: h.openDevTools, send: vi.fn(), on: (e: string, l: (...a: unknown[]) => void) => { h.wcOn.set(e, l); } };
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
    shell: { openExternal: h.openExternal, openPath: vi.fn() },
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
  pushEngineSecrets: vi.fn(() => Promise.resolve()),
  restartEngine: vi.fn(),
  setEngineSecretsSource: vi.fn(),
  startEngine: vi.fn(() => Promise.resolve({ port: 1, token: 't' })),
  stopEngine: vi.fn(),
}));
vi.mock('../../electron/oauth-openai', () => ({ OpenAIOAuthService: class {} }));
vi.mock('../../electron/secrets', () => ({
  deleteSecret: vi.fn(),
  getCorruptionRecovery: vi.fn(() => null),
  getSecret: vi.fn(),
  isEncryptionAvailable: vi.fn(() => true),
  listSecrets: vi.fn(() => []),
  onSecretsRecovered: vi.fn(),
  secretsFileLocation: vi.fn(() => '/fake/userData/secrets.json'),
  setSecret: vi.fn(),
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

function viewMenuRoles(): Array<string | undefined> {
  const view = (h.template as MenuItem[]).find((m) => m.label === 'View');
  return (view?.submenu ?? []).map((i) => i.role).filter(Boolean);
}

function allRoles(items: MenuItem[]): Array<string | undefined> {
  return items.flatMap((i) => [i.role, ...(Array.isArray(i.submenu) ? allRoles(i.submenu) : [])]);
}

const appRoot = process.env.APP_ROOT;

beforeEach(() => {
  h.handlers.clear();
  h.raw.clear();
  h.wcOn.clear();
  h.perm.request = h.perm.check = undefined;
  h.template = [];
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
  if (appRoot === undefined) delete process.env.APP_ROOT;
  else process.env.APP_ROOT = appRoot;
});

describe('release build', () => {
  const g = globalThis as { __TAL_RELEASE_BUILD__?: boolean };
  afterEach(() => {
    delete g.__TAL_RELEASE_BUILD__;
    h.switches = [];
    h.exitCode = null;
    vi.restoreAllMocks();
  });

  it('a release build ignores VITE_DEV_SERVER_URL even when Electron says unpackaged', async () => {
    g.__TAL_RELEASE_BUILD__ = true;
    await startApp({ packaged: false, url: DEV_URL });
    expect(h.loadFile).toHaveBeenCalledWith(expect.stringMatching(/dist[\\/]index\.html$/));
    expect(h.loadURL).not.toHaveBeenCalled();    expect(allRoles(h.template as MenuItem[])).not.toContain('toggleDevTools');
  });

  it.each([
    ['packaged', true, false],
    ['release build, unpackaged name', false, true],
  ])('%s: exits on a debugging switch before doing anything', async (_n, packaged, release) => {
    if (release) g.__TAL_RELEASE_BUILD__ = true;
    h.isPackaged = packaged;
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    const argv = process.argv;
    process.argv = [...argv, ' --remote-debugging-port=9222'];
    vi.resetModules();
    try {
      await expect(import('../../electron/main')).rejects.toThrow('process.exit(1)');
    } finally {
      process.argv = argv;
    }
    expect(h.exitCode).toBe(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(h.loadFile).not.toHaveBeenCalled();
  });

  it("exits on a switch only Chromium's own parser sees", async () => {
    h.isPackaged = true;
    h.switches = ['remote-debugging-port'];
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    vi.resetModules();
    await expect(import('../../electron/main')).rejects.toThrow('process.exit(1)');
  });

  it('tells the user which option was refused, from a separate process', async () => {
    h.isPackaged = true;
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    const argv = process.argv;
    process.argv = [argv[0], '--inspect=9229'];
    try {
      vi.resetModules();
      await expect(import('../../electron/main')).rejects.toThrow('process.exit(1)');
    } finally {
      process.argv = argv;
    }
    const call = h.spawn.mock.calls.find((c: unknown[]) => c[0] === '/usr/bin/osascript');
    expect(call).toBeTruthy();
    expect((call as unknown[])[1]).toEqual(expect.arrayContaining([expect.stringContaining('--inspect,')]));
  });

  it('starts with the arguments macOS itself may add', async () => {
    const argv = process.argv;
    process.argv = [argv[0], '-psn_0_12345', '-AppleLanguages', '(en)', '-NSDocumentRevisionsDebugMode', 'YES'];
    try {
      await startApp({ packaged: true });
    } finally {
      process.argv = argv;
    }
    expect(h.spawn.mock.calls.find((c: unknown[]) => c[0] === '/usr/bin/osascript')).toBeUndefined();
  });
});

describe('packaged app', () => {
  it('does not run git for the upstream check', async () => {
    await startApp({ packaged: true });
    const { checkUpstream } = await import('../../electron/upstream-check');
    (checkUpstream as unknown as { mockClear: () => void }).mockClear();
    const r = (await h.handlers.get('app:check-upstream')!()) as { status: string };
    expect(r.status).toBe('error');
    expect(checkUpstream).not.toHaveBeenCalled();
  });

  it('turns certificate checks back on if the environment turned them off', async () => {
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    await startApp({ packaged: true });
    expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
  });

  it('loads the bundled UI when VITE_DEV_SERVER_URL is set', async () => {
    await startApp({ packaged: true, url: DEV_URL });
    expect(h.loadFile).toHaveBeenCalledWith(expect.stringMatching(/dist[\\/]index\.html$/));
    expect(h.loadURL).not.toHaveBeenCalled();
    expect(h.openDevTools).not.toHaveBeenCalled();
  });

  it('restarts with a plain relaunch when VITE_DEV_SERVER_URL is set', async () => {
    await startApp({ packaged: true, url: DEV_URL });
    await h.handlers.get('app:restart')!();
    expect(h.relaunch).toHaveBeenCalledTimes(1);
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it('has no DevTools item in any menu and keeps the other View items', async () => {
    await startApp({ packaged: true });
    expect(allRoles(h.template as MenuItem[])).not.toContain('toggleDevTools');
    expect(viewMenuRoles()).toEqual([
      'reload', 'forceReload', 'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen',
    ]);
  });
});

describe('unpackaged app', () => {
  it('loads the dev server and opens DevTools when VITE_DEV_SERVER_URL is set', async () => {
    await startApp({ packaged: false, url: DEV_URL });
    expect(h.loadURL).toHaveBeenCalledWith(DEV_URL);
    expect(h.loadFile).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(h.openDevTools).toHaveBeenCalledWith({ mode: 'detach' }));
  });

  it('restarts through the dev restart script', async () => {
    await startApp({ packaged: false, url: DEV_URL });
    await h.handlers.get('app:restart')!();
    expect(h.spawn).toHaveBeenCalledWith(
      expect.stringMatching(/dev-restart\.sh$/), [], expect.objectContaining({ detached: true }),
    );
    expect(h.relaunch).not.toHaveBeenCalled();
  });

  it.each([undefined, ''])('loads the bundled UI when VITE_DEV_SERVER_URL is %j', async (url) => {
    await startApp({ packaged: false, url });
    expect(h.loadFile).toHaveBeenCalledTimes(1);
    expect(h.loadURL).not.toHaveBeenCalled();
  });

  it('keeps the DevTools item in the View menu', async () => {
    await startApp({ packaged: false, url: DEV_URL });
    expect(viewMenuRoles()).toContain('toggleDevTools');
  });
});

describe('window guards (packaged)', () => {
  it('denies every new window and hands only http(s) links to the browser', async () => {
    await startApp({ packaged: true });
    h.openExternal.mockClear();
    for (const url of [
      'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'smb://host/share',
      'x-apple.systempreferences:', 'HTTPS://evil.example', ' https://lead.example',
    ]) {
      expect(h.windowOpen!({ url })).toEqual({ action: 'deny' });
    }
    expect(h.openExternal).not.toHaveBeenCalled();
    expect(h.windowOpen!({ url: 'https://example.com/a' })).toEqual({ action: 'deny' });
    expect(h.openExternal).toHaveBeenCalledWith('https://example.com/a');
  });

  it('runs the renderer sandboxed and isolated', async () => {
    await startApp({ packaged: true });
    expect(h.winOpts?.webPreferences).toMatchObject({
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
    });
  });

  it('blocks navigation away from the bundled page, including a dropped URL', async () => {
    await startApp({ packaged: true });
    const nav = h.wcOn.get('will-navigate')!;
    const own = loadedFrame().url!;
    for (const url of ['https://attacker.example/', 'file:///tmp/dropped.html', 'http://localhost:5173/']) {
      const ev = { preventDefault: vi.fn() };
      nav(ev, url);
      expect(ev.preventDefault).toHaveBeenCalled();
    }
    const ok = { preventDefault: vi.fn() };
    nav(ok, `${own}#/settings`);
    expect(ok.preventDefault).not.toHaveBeenCalled();
    expect(h.wcOn.has('will-frame-navigate')).toBe(true);
    expect(h.wcOn.has('will-redirect')).toBe(true);
    const wv = { preventDefault: vi.fn() };
    h.wcOn.get('will-attach-webview')!(wv);
    expect(wv.preventDefault).toHaveBeenCalled();
  });

  it('refuses IPC from any page other than the app, and from sub-frames', async () => {
    await startApp({ packaged: true });
    const fn = h.raw.get('secrets:list')!;
    await expect(async () => fn({ senderFrame: { url: 'https://attacker.example/', parent: null } }))
      .rejects.toThrow(/untrusted sender/);
    await expect(async () => fn({ senderFrame: { url: loadedFrame().url, parent: {} } }))
      .rejects.toThrow(/untrusted sender/);
    await expect(async () => fn({})).rejects.toThrow(/untrusted sender/);
  });

  it('refuses web permissions except clipboard writes from the app', async () => {
    await startApp({ packaged: true });
    const req = h.perm.request as (wc: unknown, p: string, cb: (ok: boolean) => void, d: unknown) => void;
    const own = loadedFrame().url;
    const answer = (p: string, url: string | undefined) => {
      let got: boolean | undefined;
      req(null, p, (ok) => { got = ok; }, { requestingUrl: url });
      return got;
    };
    expect(answer('media', own)).toBe(false);
    expect(answer('notifications', own)).toBe(false);
    expect(answer('clipboard-sanitized-write', own)).toBe(true);
    expect(answer('clipboard-sanitized-write', 'https://attacker.example/')).toBe(false);
    const check = h.perm.check as (wc: unknown, p: string, o: string, d: unknown) => boolean;
    expect(check(null, 'geolocation', 'file://', { requestingUrl: own })).toBe(false);
  });
});

describe('Help menu', () => {
  it('Check for Updates opens Settings (the app updater), not a source-repo check', async () => {
    await startApp({ packaged: true });
    const help = (h.template as Array<MenuItem & { submenu?: Array<MenuItem & { click?: () => void }> }>)
      .find((m) => m.label === 'Help');
    const item = help?.submenu?.find((i) => i.label === 'Check for Updates…');
    expect(item?.click).toBeTypeOf('function');
    item!.click!();
    expect(h.win!.webContents.send).toHaveBeenCalledWith('menu:navigate', 'settings');
    expect(h.win!.webContents.send).not.toHaveBeenCalledWith('menu:check-upstream');
  });
});
