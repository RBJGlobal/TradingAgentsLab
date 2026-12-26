import { spawn, ChildProcess } from 'node:child_process';
import { engineSpawnEnv } from './engine-env';
import { readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { SIGNATURE_FAILED, verifiedEngine } from './engine-integrity';
import { isPackagedApp } from './release-build';
import type { EngineSecrets } from './engine-secrets';
import {
  legacyBundleSessionsDbPath,
  migrateLegacySessionsDb,
  packagedSessionsDbPath,
} from './sessions-db';

export interface EngineHandshake {
  port: number;
  token: string;
}

/** Hard cap on how long we wait for the Python sidecar to emit its handshake
 * JSON. A healthy cold start (venv python import + uvicorn bind) is 1-3s; this
 * only exists so a hung engine (bad venv, import deadlock) rejects and surfaces
 * an error instead of leaving the app waiting forever on `getEngineHandshake`. */
const HANDSHAKE_TIMEOUT_MS = 30_000;

let child: ChildProcess | null = null;
let handshakePromise: Promise<EngineHandshake> | null = null;

// ---- credential pushes (stdin) -------------------------------------------
//
// The engine gets the app's saved credentials from main over its stdin, one
// JSON line per push: {"seq": n, "type": "secrets", "secrets": {...}}. Each
// push replaces the engine's whole store and is acknowledged on stdout with
// {"ack": n}. startEngine() resolves only after the first push is
// acknowledged, so a run started the moment the engine is reported ready
// already has its credentials. See engine/secret_store.py.

/** Matches engine/secret_store.py MAX_LINE_BYTES. */
export const MAX_PUSH_BYTES = 1024 * 1024;
/** How long main waits for the engine to acknowledge a push. */
export const ACK_TIMEOUT_MS = 10_000;

type SecretsSource = () => EngineSecrets | Promise<EngineSecrets>;
let secretsSource: SecretsSource | null = null;
let pushSeq = 0;
// Pending acks per engine process, so one engine's exit can only fail the
// pushes sent to it (an old engine still shutting down must not fail the
// first push to its replacement).
const ackWaiters = new Map<ChildProcess, Map<number, (ok: boolean) => void>>();
let pushChain: Promise<void> = Promise.resolve();

/** main.ts registers how to build the snapshot (engine-secrets.ts). */
export function setEngineSecretsSource(source: SecretsSource | null): void {
  secretsSource = source;
}

/** One push line. Throws when it would exceed the engine's line cap. */
export function encodePush(seq: number, secrets: EngineSecrets): string {
  const line = JSON.stringify({ seq, type: 'secrets', secrets }) + '\n';
  if (Buffer.byteLength(line, 'utf8') > MAX_PUSH_BYTES) {
    throw new Error('engine: saved settings are too large to send to the engine');
  }
  return line;
}

function onAck(target: ChildProcess, seq: number): void {
  const waiters = ackWaiters.get(target);
  const done = waiters?.get(seq);
  if (done) {
    waiters!.delete(seq);
    done(true);
  }
}

function failPendingAcks(target: ChildProcess): void {
  const waiters = ackWaiters.get(target);
  if (!waiters) return;
  ackWaiters.delete(target);
  for (const done of waiters.values()) done(false);
}

/** Write one snapshot to `target` and wait for its ack. Never logs values. */
async function pushTo(target: ChildProcess): Promise<void> {
  if (!secretsSource) return;
  const stdin = target.stdin;
  if (!stdin || stdin.destroyed) throw new Error('engine: not running');
  const secrets = await secretsSource();
  const seq = ++pushSeq;
  const line = encodePush(seq, secrets);
  let waiters = ackWaiters.get(target);
  if (!waiters) {
    waiters = new Map();
    ackWaiters.set(target, waiters);
  }
  const mine = waiters;
  const acked = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      mine.delete(seq);
      resolve(false);
    }, ACK_TIMEOUT_MS);
    mine.set(seq, (ok) => {
      clearTimeout(timer);
      resolve(ok);
    });
  });
  stdin.write(line);
  if (!(await acked)) {
    throw new Error('engine: did not confirm it received the saved settings');
  }
}

/**
 * Send the current snapshot to the running engine (after a key is saved or
 * deleted, or before a ChatGPT run). Pushes are serialized. Resolves at once
 * when no engine is running: the next start pushes a fresh snapshot.
 */
export function pushEngineSecrets(): Promise<void> {
  const run = pushChain.then(async () => {
    const target = child;
    if (!target || !handshakePromise) return;
    await handshakePromise; // the start push goes first
    if (child !== target) return;
    await pushTo(target);
  });
  pushChain = run.catch(() => {});
  return run;
}

// True only while WE are deliberately killing the engine (stopEngine). Lets the
// exit handler tell an intentional shutdown apart from a crash, so we don't
// fire the "engine exited unexpectedly" listeners on a clean stop.
let stoppingIntentionally = false;

// Listeners notified when the engine exits *unexpectedly* after a successful
// handshake (i.e. a crash, not a stopEngine() call). main.ts registers one to
// push an `engine:exited` IPC event to the renderer so it can drop its cached
// (now-stale) port/token. The next getEngineHandshake() lazily respawns.
type ExitListener = () => void;
const exitListeners: ExitListener[] = [];

export function onEngineExit(listener: ExitListener): void {
  exitListeners.push(listener);
}

function notifyExit(): void {
  for (const listener of exitListeners) {
    try {
      listener();
    } catch {
      // A bad listener must not break engine teardown.
    }
  }
}

/** Absolute path to the pidfile the engine writes on startup. Lives under the
 * app's userData dir so it survives a crash, doesn't collide across installs,
 * and is reaped on the next launch. */
function pidfilePath(): string {
  return path.join(app.getPath('userData'), 'engine.pid');
}

/** Reap an orphaned engine left behind by a previously crashed session.
 *
 * On a clean exit the engine removes its own pidfile (atexit) and stopEngine()
 * kills the tracked child, so this normally finds nothing. But a SIGKILL or an
 * Electron crash leaves the Python sidecar running and the pidfile stale; on
 * the next launch we read that exact pid and SIGTERM it.
 *
 * This is the targeted replacement for the old broad `pkill -f 'engine/.venv/
 * bin/python -m engine'`, which also killed unrelated dev engines running in
 * other terminals. We kill only the pid we recorded — never a pattern match.
 */
function reapOrphanEngine(): void {
  const file = pidfilePath();
  let recorded: number | null = null;
  try {
    const raw = readFileSync(file, 'utf-8').trim();
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed) && parsed > 0) recorded = parsed;
  } catch {
    return; // no pidfile — nothing to reap
  }
  if (recorded !== null) {
    try {
      // signal 0 = liveness probe; throws ESRCH if the pid is gone. There's a
      // microsecond TOCTOU between the probe and the SIGTERM where the OS could
      // recycle the pid, but the window is theoretical and the recorded pid is
      // always one we spawned moments-to-minutes ago — acceptable for cleanup.
      process.kill(recorded, 0);
      process.kill(recorded, 'SIGTERM');
    } catch {
      // Already dead (the common case) — fall through to cleanup.
    }
  }
  try {
    unlinkSync(file);
  } catch {
    // Best effort — a stale file the engine will overwrite on next write.
  }
}

/** Bumped by stopEngine, so a start still in its signature check is dropped. */
let startGeneration = 0;
let signatureFailure: Error | null = null;
const signatureFailureListeners: Array<() => void> = [];

/** Called once, the first time the app's signature check fails. */
export function onSignatureFailure(listener: () => void): void {
  signatureFailureListeners.push(listener);
}
const RESTART_KILL_MS = 5_000;

export function startEngine(): Promise<EngineHandshake> {
  if (handshakePromise) return handshakePromise;
  if (!isPackagedApp()) return launchEngine(null);
  // A failed signature check holds for the life of this process: the bundle
  // does not repair itself, and checking again would only repeat the work.
  if (signatureFailure) return Promise.reject(signatureFailure);

  // Packaged: the engine starts only after the app's signature checks out,
  // and from the bundle that was checked (engine-integrity.ts).
  const gen = startGeneration;
  const begun = Date.now();
  const checked: Promise<EngineHandshake> = verifiedEngine(process.execPath).then(
    (engine) => {
      process.stderr.write(`[engine] signature check passed in ${Date.now() - begun} ms\n`);
      if (gen !== startGeneration || handshakePromise !== checked) {
        throw new Error('engine: start cancelled');
      }
      handshakePromise = null;
      return launchEngine(engine);
    },
    (err: Error) => {
      if (handshakePromise === checked) handshakePromise = null;
      if (err.message === SIGNATURE_FAILED && !signatureFailure) {
        signatureFailure = err;
        for (const l of signatureFailureListeners) {
          try {
            l();
          } catch {
            /* a listener must not break the start path */
          }
        }
      } else if (!/start cancelled/.test(err.message)) {
        signatureFailure = err;
      }
      process.stderr.write(`[engine] ${err.message}; not starting the engine\n`);
      throw err;
    },
  );
  handshakePromise = checked;
  return checked;
}

function launchEngine(
  packaged: { engineDir: string; engineCmd: string } | null,
): Promise<EngineHandshake> {
  // Clear any orphan from a prior crashed session before we bind a new port.
  reapOrphanEngine();

  // Resolve how to launch the engine.
  //   Packaged: the PyInstaller-frozen onedir engine, staged by electron-builder
  //     at Contents/Resources/engine/tal-engine (extraResources), at the path
  //     the signature check resolved. Self-contained; no venv, no `-m engine`.
  //   Dev: the venv python running `python -m engine` from the repo root (cwd
  //     lets `-m engine` resolve the package via sys.path[0]).
  let engineCmd: string;
  let engineArgs: string[];
  let engineCwd: string;
  // Extra env for the engine. Packaged builds point the database at userData
  // so history and the spend ledger survive updates (see sessions-db.ts).
  const engineEnv: Record<string, string> = {};
  if (packaged) {
    const engineDir = packaged.engineDir;
    engineCmd = packaged.engineCmd;
    engineArgs = [];
    engineCwd = engineDir;
    const dbPath = packagedSessionsDbPath(app.getPath('userData'));
    try {
      const result = migrateLegacySessionsDb(legacyBundleSessionsDbPath(engineDir), dbPath);
      if (result === 'migrated') process.stderr.write('[engine] copied sessions.db out of the app bundle\n');
    } catch (err) {
      // A failed copy must not stop the app: the engine starts with a fresh
      // database in userData, and the bundle copy is left untouched.
      process.stderr.write(`[engine] sessions.db migration failed: ${(err as Error).message}\n`);
    }
    engineEnv.TAL_SESSIONS_DB = dbPath;
  } else {
    const repoRoot = path.resolve(app.getAppPath(), '..');
    engineCmd = path.join(repoRoot, 'engine', '.venv', 'bin', 'python');
    engineArgs = ['-m', 'engine'];
    engineCwd = repoRoot;
  }

  stoppingIntentionally = false;
  child = spawn(engineCmd, engineArgs, {
    cwd: engineCwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    // Hand the engine the pidfile path so it records its own pid for reaping.
    // Packaged: only ordinary system variables pass through (engine-env.ts).
    env: engineSpawnEnv(process.env, {
      packaged: packaged !== null,
      set: { ...engineEnv, TAL_ENGINE_PIDFILE: pidfilePath() },
    }),
  });

  // Capture the spawned child in a local so the exit/timeout closures below
  // act on *this* engine instance even after `child` is reassigned by a respawn.
  const thisChild = child;
  let handshakeSettled = false;

  handshakePromise = new Promise<EngineHandshake>((resolve, reject) => {
    if (!thisChild || !thisChild.stdout || !thisChild.stderr) {
      reject(new Error('engine: failed to spawn child process'));
      return;
    }

    // Reject (and tear down) if the engine never hands us a handshake. Without
    // this a hung sidecar would leave getEngineHandshake() pending forever.
    const timeoutTimer = setTimeout(() => {
      if (handshakeSettled) return;
      handshakeSettled = true;
      // Only this engine's own handshake; a newer one is left alone.
      if (child === thisChild) handshakePromise = null;
      try {
        thisChild.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      if (child === thisChild) child = null;
      reject(
        new Error(
          `engine: handshake not received within ${HANDSHAKE_TIMEOUT_MS / 1000}s`,
        ),
      );
    }, HANDSHAKE_TIMEOUT_MS);

    // A write to an engine that has just exited raises EPIPE on stdin; the
    // exit handler deals with the exit, so the stream error is dropped.
    thisChild.stdin?.on('error', () => {});

    // stdout carries the handshake line, then one {"ack": n} line per push.
    // Nothing else on it is logged: a malformed handshake is reported with
    // its token stripped.
    let pending = '';
    let gotHandshake = false;

    const fail = (err: Error) => {
      if (handshakeSettled) return;
      handshakeSettled = true;
      clearTimeout(timeoutTimer);
      // Only this engine's own handshake; a newer one is left alone.
      if (child === thisChild) handshakePromise = null;
      try {
        thisChild.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      if (child === thisChild) child = null;
      reject(err);
    };

    const onHandshakeLine = (firstLine: string) => {
      let parsed: EngineHandshake;
      try {
        parsed = JSON.parse(firstLine) as EngineHandshake;
        if (typeof parsed.port !== 'number' || typeof parsed.token !== 'string') {
          throw new Error('handshake missing port/token');
        }
      } catch {
        // Redact the bearer token before it reaches an error/log surface. A
        // handshake line split across stdout buffers can arrive truncated
        // mid-token; strip the token value (closing quote optional) so a
        // partial token is never echoed.
        const safeLine = firstLine.replace(
          /("token"\s*:\s*")[^"]*("?)/,
          '$1<redacted>$2',
        );
        fail(new Error(`engine: invalid handshake line: ${safeLine}`));
        return;
      }
      // The engine is alive. Reading the saved credentials can wait on a
      // macOS keychain prompt, so it is not held to the handshake timeout;
      // the push itself has its own ack timeout (ACK_TIMEOUT_MS).
      clearTimeout(timeoutTimer);
      // Push the credentials before reporting ready (see pushTo).
      pushTo(thisChild).then(
        () => {
          if (handshakeSettled) return;
          handshakeSettled = true;
          clearTimeout(timeoutTimer);
          resolve({ port: parsed.port, token: parsed.token });
        },
        (err: Error) => fail(err),
      );
    };

    const onLine = (line: string) => {
      if (!gotHandshake) {
        gotHandshake = true;
        if (!line) {
          fail(new Error('engine: empty handshake'));
          return;
        }
        onHandshakeLine(line);
        return;
      }
      if (!line.startsWith('{"ack"')) return;
      try {
        const msg = JSON.parse(line) as { ack?: unknown };
        if (typeof msg.ack === 'number') onAck(thisChild, msg.ack);
      } catch {
        /* not an ack */
      }
    };

    thisChild.stdout.on('data', (buf: Buffer) => {
      pending += buf.toString();
      if (pending.length > 2 * MAX_PUSH_BYTES) pending = ''; // runaway output
      let nl: number;
      while ((nl = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, nl).trim();
        pending = pending.slice(nl + 1);
        onLine(line);
      }
    });

    thisChild.on('error', (err) => {
      if (handshakeSettled) return;
      handshakeSettled = true;
      clearTimeout(timeoutTimer);
      // Only this engine's own handshake; a newer one is left alone.
      if (child === thisChild) handshakePromise = null;
      reject(err);
    });

    thisChild.on('exit', (code) => {
      clearTimeout(timeoutTimer);
      failPendingAcks(thisChild);
      // Pre-handshake exit: surface the failure to the awaiting caller.
      if (!handshakeSettled) {
        handshakeSettled = true;
        // Only this engine's own handshake; a newer one is left alone.
        if (child === thisChild) handshakePromise = null;
        if (child === thisChild) child = null;
        reject(new Error(`engine exited early with code ${code}`));
        return;
      }
      // Post-handshake exit. Clear cached state so the next getEngineHandshake()
      // spawns a fresh engine (lazy respawn). If the exit was unexpected (a
      // crash, not stopEngine), notify listeners so the renderer drops its
      // stale handshake and re-fetches.
      if (child === thisChild) {
        child = null;
        handshakePromise = null;
        if (!stoppingIntentionally) notifyExit();
      }
    });

    // Tee uvicorn logs to main-process console for dev visibility.
    thisChild.stderr.on('data', (buf: Buffer) => {
      process.stderr.write(`[engine] ${buf.toString()}`);
    });
  });

  return handshakePromise;
}

/** Stop the running engine as if it had exited on its own: listeners are
 * told, and the next request starts a fresh engine with the saved values. */
export function restartEngine(): void {
  const old = child;
  if (!old) return;
  // Forget it at once, so no new request reaches the old engine.
  child = null;
  handshakePromise = null;
  failPendingAcks(old);
  // Closing its stdin makes the engine drop its credentials and exit
  // (engine/secret_store.py); SIGTERM and then SIGKILL make sure it does.
  try {
    old.stdin?.end();
  } catch {
    /* already closed */
  }
  try {
    old.kill('SIGTERM');
  } catch {
    /* already gone */
  }
  const killTimer = setTimeout(() => {
    if (old.exitCode === null && old.signalCode === null) {
      try {
        old.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }, RESTART_KILL_MS);
  killTimer.unref?.();
  old.once('exit', () => clearTimeout(killTimer));
  // The renderer drops its handshake; its next request starts a new engine.
  notifyExit();
}

export function stopEngine(): void {
  startGeneration++;
  if (!child && handshakePromise) handshakePromise = null;
  if (child && !child.killed) {
    stoppingIntentionally = true;
    // Closing stdin makes the engine drop its credentials at once, even if
    // it is slow to act on SIGTERM.
    try {
      child.stdin?.end();
    } catch {
      /* already closed */
    }
    child.kill('SIGTERM');
    child = null;
    handshakePromise = null;
  }
}
