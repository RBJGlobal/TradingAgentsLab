import { app, BrowserWindow, dialog, session, shell, type MessageBoxOptions } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  onEngineExit,
  pushEngineSecrets,
  restartEngine,
  setEngineSecretsSource,
  startEngine,
  stopEngine,
  type EngineHandshake,
  onSignatureFailure,
} from './engine-runner';
import {
  affectsEngine,
  buildEngineSecrets,
  RENDERER_READABLE_SECRETS,
} from './engine-secrets';
import { listWebhooksForRenderer, mergeWebhooksFromRenderer } from './webhook-store';
import { withTranscriptCsp } from './transcript-csp';
import { getDevServerUrl } from './dev-mode';
import { registerAppMenu } from './menu';
import { OpenAIOAuthService } from './oauth-openai';
import {
  deleteSecret,
  getCorruptionRecovery,
  getSecret,
  isEncryptionAvailable,
  listSecrets,
  onSecretsRecovered,
  secretsFileLocation,
  setSecret,
} from './secrets';
import { checkUpstream, type UpstreamCheckResult } from './upstream-check';
import { loadWindowState, saveWindowState } from './window-state';
import { waitForPreload } from './preload-ready';
import { CONSENT_VERSION, getAcceptedVersion, recordConsent } from './consent';
import { registerUpdater } from './updater';
import { ipc, setTrustedUrlCheck } from './guarded-ipc';
import { guardNavigation, guardPermissions, makeTrustedUrlCheck } from './security';
import { debugSwitchIn, explainRefusal, switchLabel } from './debug-switches';
import { isPackagedApp } from './release-build';
import { closeUserData, PRIVATE_FILE } from './private-files';

// Before anything else: a packaged build never runs with a debugging switch
// (see debug-switches.ts).
{
  const refused = isPackagedApp() ? debugSwitchIn(process.argv, (n) => app.commandLine.hasSwitch(n)) : null;
  if (refused) {
    process.stderr.write(`[startup] refused command-line option ${switchLabel(refused)}\n`);
    explainRefusal('Trading Agents Lab', refused, spawn);
    app.exit(1);
    process.exit(1);
  }
}

// A packaged app always verifies TLS certificates in its own requests
// (updates, ChatGPT sign-in), whatever the environment says.
if (isPackagedApp()) {
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

process.env.APP_ROOT = path.join(__dirname, '..');

// Display name for the macOS menu bar, dock tooltip, and the first menu
// item next to the Apple logo. Must be called before `app.whenReady()`
// resolves and before the menu template references `app.name`.
// Repo / package names stay one word ("TradingAgentsLab") — only the
// user-facing display surface is three words.
app.setName('Trading Agents Lab');

// A failed signature check means this copy of the app was changed after it
// was built; say so plainly instead of showing only a generic engine error.
onSignatureFailure(() => {
  showOnWindow({
    type: 'error',
    message: 'Trading Agents Lab cannot run analyses',
    detail: 'This copy of the app is damaged or modified. Please reinstall it from tradingagentslab.ai.',
  });
});

const VITE_DEV_SERVER_URL = getDevServerUrl();
const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist');

// The app's own page: the only URL the window may show and the only sender
// main answers over IPC (security.ts).
const isTrustedUrl = makeTrustedUrlCheck({
  devServerUrl: VITE_DEV_SERVER_URL,
  rendererIndexPath: path.join(RENDERER_DIST, 'index.html'),
});
setTrustedUrlCheck(isTrustedUrl);

// App icon resolution.
// - macOS dock + production .app bundle prefer `build/icon.icns` (multi-
//   resolution; OS picks the right size per surface).
// - Linux + Windows + the BrowserWindow `icon` option use `build/icon.png`.
// In dev mode `process.env.APP_ROOT` resolves to `desktop/`, where the
// generated assets live at `build/icon.{icns,png}`. Production builds
// (electron-builder, Phase 7) will read the same paths.
const ICON_PNG_PATH = path.join(process.env.APP_ROOT, 'build', 'icon.png');
// build/icon.icns is generated alongside (sips + iconutil) for the
// production .app bundle. Not referenced from TypeScript today —
// electron-builder reads it at package time — but kept beside the PNG
// so the two stay in sync if regenerated.

let win: BrowserWindow | null = null;

/** Show a message as a sheet on the app's window. A message without a window
 * holds up the main process until it is answered; a sheet does not. */
function showOnWindow(options: MessageBoxOptions): void {
  if (win && !win.isDestroyed()) void dialog.showMessageBox(win, options);
  else app.once('browser-window-created', (_event, created) => void dialog.showMessageBox(created, options));
}

async function createWindow() {
  const saved = await loadWindowState();
  const preloadPath = path.join(__dirname, 'preload.mjs');
  win = new BrowserWindow({
    width: saved?.width ?? 1280,
    height: saved?.height ?? 800,
    x: saved?.x,
    y: saved?.y,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0d1117',
    titleBarStyle: 'hiddenInset',
    title: 'Trading Agents Lab',
    // BrowserWindow takes a single icon for cross-platform use. macOS reads
    // it but defers to the app bundle's icon at runtime — `app.dock.setIcon`
    // below is what actually swaps the dock icon in dev mode.
    icon: ICON_PNG_PATH,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      navigateOnDragDrop: false,
      webviewTag: false,
    },
  });

  // The window never leaves the app's page (links, dropped URLs or files,
  // redirects, sub-frames); see security.ts.
  guardNavigation(win.webContents, isTrustedUrl);

  // Persist bounds on close so the next launch restores them. Pulling the
  // bounds inside the event handler (not from a stale snapshot) avoids
  // saving an intermediate value if the user resized just before quitting.
  win.on('close', () => {
    if (!win || win.isDestroyed()) return;
    const bounds = win.getBounds();
    void saveWindowState({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    // Only hand http(s) links off to the OS browser. A file:, javascript:,
    // or other-scheme URL from a renderer bug must never reach the OS via
    // shell.openExternal. The window itself is never opened either way.
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (VITE_DEV_SERVER_URL) {
    // Cold-boot race guard: vite-plugin-electron can spawn Electron before the
    // preload bundle is written, leaving the window with no contextBridge that
    // never self-heals on reload. Wait for the preload file before loading so
    // the bridge is always present on first paint. See waitForPreload.
    await waitForPreload(preloadPath);
    win.loadURL(VITE_DEV_SERVER_URL);
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'));
  }
}

ipc.handle('engine:get-handshake', async (): Promise<EngineHandshake> => {
  return startEngine();
});

// First-launch consent gate (Phase 7c.3). The renderer asks for the accepted
// vs required version on mount and blocks the UI until they match.
ipc.handle('consent:get', () => ({
  acceptedVersion: getAcceptedVersion(),
  requiredVersion: CONSENT_VERSION,
}));
ipc.handle('consent:accept', () => {
  recordConsent();
  return true;
});
// Decline = the user does not agree to the educational-use terms, so we quit.
ipc.handle('consent:decline', () => {
  app.quit();
});

ipc.handle('secrets:availability', () => ({
  available: isEncryptionAvailable(),
  filePath: secretsFileLocation(),
  // null in the common case; populated if a corrupt secrets.json was
  // backed-up-and-replaced during this process lifetime. Lets the
  // Settings page show a recovery banner even if it mounted after the
  // recovery happened (the push IPC below covers the live case).
  corruptionRecovery: getCorruptionRecovery(),
}));

// ---- Saved credentials ----------------------------------------------------
//
// The renderer can save and delete credentials but cannot read them back:
// secrets:get answers only for the few non-secret settings in
// RENDERER_READABLE_SECRETS. The engine gets the values from main over its
// stdin (engine-runner.ts), and renderer requests name a saved credential
// instead of carrying it. The `oauth:` names are managed only by the
// sign-in service below. `webhooks:configs` is edited through webhooks:*.

/** No credential or setting comes close; the cap keeps the engine push
 * (engine-runner.ts MAX_PUSH_BYTES) far below its limit. */
const MAX_SECRET_CHARS = 16 * 1024;

function isWritableSecretName(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= 128 &&
    !key.startsWith('oauth:') &&
    key !== 'webhooks:configs'
  );
}

// Read when a push is built (engine start, respawn, and after any change),
// so ensureOAuthService() below is initialized by then.
setEngineSecretsSource(() => buildEngineSecrets(ensureOAuthService().engineCredentials()));

/** Push to the engine after a change. The value is already saved, so a
 * failed push is not an error for the caller; instead the engine is
 * restarted, and the new one starts from the saved values, so a deleted
 * credential never stays in a running engine. */
async function syncEngine(key: string): Promise<void> {
  if (!affectsEngine(key)) return;
  try {
    await pushEngineSecrets();
  } catch (err) {
    console.error('[engine] could not send saved settings; restarting the engine:', (err as Error).message);
    restartEngine();
  }
}

ipc.handle('secrets:set', async (_evt, key: unknown, value: unknown) => {
  if (!isWritableSecretName(key)) throw new Error('This setting cannot be saved here.');
  if (typeof value !== 'string' || !value) throw new Error('secret value required');
  if (value.length > MAX_SECRET_CHARS) throw new Error('This value is too long to save.');
  const entry = setSecret(key, value);
  await syncEngine(key);
  return { hint: entry.hint, updatedAt: entry.updatedAt };
});

ipc.handle('secrets:get', (_evt, key: unknown) => {
  if (typeof key !== 'string' || !RENDERER_READABLE_SECRETS.has(key)) return null;
  return getSecret(key);
});

ipc.handle('secrets:list', () => listSecrets());

ipc.handle('secrets:delete', async (_evt, key: unknown) => {
  if (!isWritableSecretName(key)) return false;
  const removed = deleteSecret(key);
  if (removed) await syncEngine(key);
  return removed;
});

// Webhooks: the renderer edits names, kinds, filters and chat ids, and sees
// only a short hint of each URL. A blank URL or secret on an existing
// receiver keeps the saved one (see webhook-store.ts).
ipc.handle('webhooks:list', () => listWebhooksForRenderer(getSecret('webhooks:configs')));

ipc.handle('webhooks:save', async (_evt, configs: unknown) => {
  const merged = mergeWebhooksFromRenderer(getSecret('webhooks:configs'), configs);
  if (merged.length === 0) deleteSecret('webhooks:configs');
  else setSecret('webhooks:configs', JSON.stringify(merged));
  await syncEngine('webhooks:configs');
  return listWebhooksForRenderer(getSecret('webhooks:configs'));
});

// ---- OAuth (OpenAI Codex / ChatGPT subscription) -------------------------
//
// The renderer never sees the access or refresh token. Main keeps both and
// pushes only the access token to the engine (engine-secrets.ts); the
// renderer sees status (connected, email, expiry).

let openaiOAuth: OpenAIOAuthService | null = null;

function ensureOAuthService(): OpenAIOAuthService {
  if (!openaiOAuth) {
    openaiOAuth = new OpenAIOAuthService(
      (event) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('oauth:openai:progress', event);
        }
      },
      (event) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('oauth:openai:prompt', event);
        }
      },
    );
  }
  return openaiOAuth;
}

ipc.handle('oauth:openai:start', async () => {
  const result = await ensureOAuthService().startLogin();
  await syncEngine('oauth:openai');
  return result;
});
ipc.handle('oauth:openai:status', () => ensureOAuthService().getStatus());
ipc.handle('oauth:openai:disconnect', async () => {
  const removed = ensureOAuthService().disconnect();
  await syncEngine('oauth:openai');
  return removed;
});
ipc.handle('oauth:openai:mark-expired', () =>
  ensureOAuthService().markReauthRequired(),
);
ipc.on('oauth:openai:prompt-response', (_evt, value: string) => {
  ensureOAuthService().handlePromptResponse(value);
});
// Developer tool: compare the source checkout with the upstream project.
// A packaged app has no checkout, so it answers without running git.
ipc.handle('app:check-upstream', async (): Promise<UpstreamCheckResult> => {
  if (isPackagedApp()) {
    return {
      status: 'error',
      latestTag: '',
      upstreamHead: '',
      ourHead: '',
      behindCount: 0,
      aheadCount: 0,
      behindCommits: [],
      checkedAt: new Date().toISOString(),
      error: 'Available in development builds only.',
      compareUrl: '',
    };
  }
  return checkUpstream();
});

// ---- Transcript HTML export ----------------------------------------------
//
// The renderer builds the complete standalone document (src/lib/
// transcript-html.tsx — inline CSS, no scripts, model output escaped by
// react-markdown); main only persists it under userData/transcripts and
// opens it in the default browser. Files are kept, not temp: users can
// bookmark, print, or share a past analysis without re-running it.
ipc.handle(
  'transcript:open-html',
  async (_evt, html: string, baseName: string): Promise<string> => {
    if (typeof html !== 'string' || html.trim().length === 0) {
      throw new Error('transcript document is empty');
    }
    // A full transcript renders well under 1 MB; 8 MB is a generous
    // ceiling that still stops a runaway renderer payload.
    if (html.length > 8 * 1024 * 1024) {
      throw new Error('transcript document too large');
    }
    const safe =
      String(baseName || '')
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64) || 'transcript';
    const dir = path.join(app.getPath('userData'), 'transcripts');
    await fs.promises.mkdir(dir, { recursive: true });
    // Second-precision stamp keeps repeated exports of the same session
    // distinct while sorting chronologically in the folder.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(dir, `${safe}-${stamp}.html`);
    await fs.promises.writeFile(file, withTranscriptCsp(html), PRIVATE_FILE);
    const openError = await shell.openPath(file);
    if (openError) throw new Error(openError);
    return file;
  },
);

// ---- Graceful shutdown / restart ---------------------------------------
//
// Founder ask 2026-05-09: surface a way to cleanly stop + relaunch the app
// without going to the terminal. The macOS red traffic-light just hides
// the window; closing all windows fires `window-all-closed` which calls
// stopEngine() — but only on non-darwin platforms does it `app.quit()`.
// Result: on macOS the app sits in the dock with no window AND the engine
// is killed, leaving the user in a weird state.
//
// These IPC handlers make Shutdown + Restart explicit. Both SIGTERM the
// tracked engine via stopEngine() and then quit / relaunch.
//
// Orphan engines from a *previously crashed* session are reaped by the
// pidfile-targeted reapOrphanEngine() inside launchEngine() on the next launch
// (Tier 1, 2026-05-23). That replaced the old broad `pkill -f 'engine/.venv/
// bin/python -m engine'` here, which also killed unrelated dev engines running
// in other terminals.

const IS_DEV = Boolean(VITE_DEV_SERVER_URL);

async function confirmAction(action: 'shutdown' | 'restart'): Promise<boolean> {
  const w = win;
  const messages = {
    shutdown: {
      title: 'Shut down Trading Agents Lab?',
      detail: 'The engine sidecar will stop and the app will quit. Any in-flight debate is aborted.',
      confirmLabel: 'Shut down',
    },
    restart: {
      title: 'Restart Trading Agents Lab?',
      detail: 'The engine sidecar will stop and the app will relaunch. Any in-flight debate is aborted.',
      confirmLabel: 'Restart',
    },
  };
  const cfg = messages[action];
  const result = await dialog.showMessageBox(w ?? undefined!, {
    type: 'question',
    buttons: ['Cancel', cfg.confirmLabel],
    defaultId: 0,
    cancelId: 0,
    title: cfg.title,
    message: cfg.title,
    detail: cfg.detail,
  });
  return result.response === 1;
}

ipc.handle('app:shutdown', async (): Promise<void> => {
  const ok = await confirmAction('shutdown');
  if (!ok) return;
  stopEngine();
  app.quit();
});

ipc.handle('app:restart', async (): Promise<void> => {
  const ok = await confirmAction('restart');
  if (!ok) return;
  stopEngine();
  if (IS_DEV) {
    // Dev mode quirk: app.relaunch() respawns Electron but the npm
    // script that owns Vite dies with the old Electron, leaving the new
    // Electron loading from a dead localhost:5173. Delegate to a
    // detached helper script that waits for our quit, kills any
    // leftovers, then spawns a fresh `npm run dev`. See tools/dev-restart.sh
    // for the full dance. Production builds use the simple relaunch.
    const repoRoot = path.resolve(app.getAppPath(), '..');
    const restartScript = path.join(repoRoot, 'tools', 'dev-restart.sh');
    const devProcess = spawn(restartScript, [], {
      cwd: repoRoot,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env },
    });
    devProcess.unref();
  } else {
    app.relaunch();
  }
  app.quit();
});

// Called before every run, model list or Telegram refresh that uses the
// ChatGPT sign-in: refresh the access token if it is near expiry, push it to
// the engine, and answer only whether a sign-in exists. No token reaches the
// renderer, and the refresh token never leaves this process.
ipc.handle('oauth:openai:prepare', async (): Promise<{ connected: boolean }> => {
  const creds = await ensureOAuthService().refreshIfNeeded();
  if (!creds) return { connected: false };
  await pushEngineSecrets();
  return { connected: true };
});

app.whenReady().then(() => {
  closeUserData(app.getPath('userData'));
  // Refuse every web permission except clipboard writes from the app's page.
  guardPermissions(session.defaultSession, isTrustedUrl);
  // macOS: replace Electron's default dock icon with the Trading Agents
  // Lab mark. Only needed in dev mode (`npm run dev` runs vanilla
  // Electron via vite-plugin-electron, which doesn't carry the bundled
  // .app icon). Production builds bake the icon into the .app bundle
  // and ignore this call. `app.dock` is undefined on non-darwin
  // platforms, so the optional chain keeps this cross-platform.
  // NOTE: `setIcon` accepts PNG-based NativeImage paths only — .icns is
  // for the bundled .app, not for the dynamic dock-icon API. Production
  // electron-builder will still read build/icon.icns for the bundle.
  //
  // Gated to dev only: in a packaged app ICON_PNG_PATH points inside the
  // asar and the bundle already carries its own icon, so calling setIcon
  // there is both unnecessary and a hard failure (a missing-image rejection
  // here previously broke the whenReady chain before startEngine ran).
  if (!app.isPackaged) {
    app.dock?.setIcon(ICON_PNG_PATH);
  }

  // When the engine crashes after a good handshake, the renderer is holding a
  // now-dead port/token. Push an event so it drops its cached handshake; its
  // next health poll re-fetches via getEngineHandshake(), which lazily respawns
  // a fresh engine. Registered before startEngine() so an early crash is caught.
  onEngineExit(() => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('engine:exited');
    }
  });

  // If the encrypted secrets file is unreadable at session start, the
  // secrets module quietly backs it up and starts fresh. Forward that to
  // the renderer so Settings shows a banner ("your keys couldn't be read,
  // backup saved to <path>, re-enter them"). The push covers a recovery
  // that happens AFTER the renderer mounts; first-mount state is read
  // via `secrets:availability` so the banner appears either way.
  onSecretsRecovered((info) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('secrets:recovered', info);
    }
  });

  // Start the sidecar eagerly so the handshake is ready by the time the
  // renderer asks for it. The IPC handler awaits the same promise.
  startEngine().catch((err) => {
    console.error('[engine] failed to start:', err);
  });

  registerAppMenu(() => win);

  void createWindow();

  // Auto-update (packaged only). Registered after the window exists so its
  // status events reach the renderer. No-op in dev / until a release feed exists.
  registerUpdater(() => win);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on('window-all-closed', () => {
  stopEngine();
  if (process.platform !== 'darwin') {
    app.quit();
    win = null;
  }
});

app.on('before-quit', () => {
  stopEngine();
});
