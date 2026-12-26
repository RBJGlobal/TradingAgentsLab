/**
 * Unit tests for the engine spawn lifecycle (Tier 1, 2026-05-23).
 *
 * Covers the three behaviors the Tier 1 hardening added:
 *   1. Handshake resolves on a valid JSON line.
 *   2. Handshake REJECTS (and SIGKILLs the child) if no handshake arrives
 *      within the timeout — a hung sidecar must not freeze the app forever.
 *   3. A post-handshake crash clears cached state and notifies exit listeners
 *      (so the renderer drops its stale handshake); a deliberate stopEngine()
 *      does NOT notify. Either way the next startEngine() spawns fresh (lazy
 *      respawn).
 *
 * `electron`, `node:child_process`, and `node:fs` are mocked so no real
 * process is spawned and no real pidfile is touched. The integration path
 * (real spawn + real kill -9 recovery) is verified by the manual smoke test.
 */

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Hoisted holder so the (hoisted) vi.mock factory can reach a per-test spawn
// implementation set in beforeEach.
const h = vi.hoisted(() => ({
  spawnImpl: (() => {}) as (...a: unknown[]) => unknown,
  isPackaged: false,
  verify: (() => Promise.resolve({
    bundle: '/Applications/TAL.app',
    engineDir: '/Applications/TAL.app/Contents/Resources/engine',
    engineCmd: '/Applications/TAL.app/Contents/Resources/engine/tal-engine',
  })) as () => Promise<{ bundle: string; engineDir: string; engineCmd: string }>,
}));

// The signature check itself is tested in engine-integrity.test.ts.
vi.mock('../../electron/engine-integrity', () => ({
  SIGNATURE_FAILED: 'engine: the app signature check failed',
  verifiedEngine: () => h.verify(),
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return h.isPackaged;
    },
    getAppPath: () => '/repo/desktop',
    getPath: () => '/tmp/tal-userdata',
  },
}));

vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => h.spawnImpl(...args),
}));

// No pidfile on disk in tests: readFileSync throws so reapOrphanEngine() is a
// no-op and never calls the real process.kill.
vi.mock('node:fs', () => ({
  readFileSync: () => {
    throw new Error('ENOENT');
  },
  unlinkSync: () => {},
  // sessions-db.ts migration: no bundle database exists in tests.
  existsSync: () => false,
  copyFileSync: () => {},
  mkdirSync: () => {},
}));

interface FakeChild extends EventEmitter {
  stdin: EventEmitter & { write: ReturnType<typeof vi.fn>; destroyed: boolean };
  stdout: EventEmitter;
  stderr: EventEmitter;
  killed: boolean;
  kill: ReturnType<typeof vi.fn>;
}

function makeFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdin = Object.assign(new EventEmitter(), { write: vi.fn(), destroyed: false });
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = vi.fn((_signal?: string) => {
    child.killed = true;
    return true;
  });
  return child;
}

let fakeChild: FakeChild;

beforeEach(() => {
  vi.resetModules(); // fresh module-level state (child, handshakePromise, listeners)
  fakeChild = makeFakeChild();
  h.spawnImpl = () => fakeChild;
  h.isPackaged = false;
});

afterEach(() => {
  vi.useRealTimers();
});

const HANDSHAKE = '{"port":54321,"token":"tok-abc"}\n';

describe('startEngine handshake', () => {
  it('resolves with port/token on a valid handshake line', async () => {
    const { startEngine } = await import('../../electron/engine-runner');
    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await expect(p).resolves.toEqual({ port: 54321, token: 'tok-abc' });
  });

  it('rejects and SIGKILLs the child if no handshake arrives before the timeout', async () => {
    vi.useFakeTimers();
    const { startEngine } = await import('../../electron/engine-runner');
    const p = startEngine();
    const assertion = expect(p).rejects.toThrow(/handshake not received/i);
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    expect(fakeChild.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('rejects on a malformed handshake line', async () => {
    const { startEngine } = await import('../../electron/engine-runner');
    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from('not json\n'));
    await expect(p).rejects.toThrow(/invalid handshake/i);
  });
});

describe('post-handshake lifecycle', () => {
  it('notifies exit listeners and clears state on an unexpected crash, then respawns lazily', async () => {
    const { startEngine, onEngineExit } = await import('../../electron/engine-runner');
    const onExit = vi.fn();
    onEngineExit(onExit);

    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await p;

    // Simulate a crash.
    fakeChild.emit('exit', 1);
    expect(onExit).toHaveBeenCalledTimes(1);

    // Cached promise was cleared, so the next call spawns a fresh engine.
    const next = makeFakeChild();
    h.spawnImpl = () => next;
    const p2 = startEngine();
    next.stdout.emit('data', Buffer.from(HANDSHAKE));
    await expect(p2).resolves.toEqual({ port: 54321, token: 'tok-abc' });
  });

  it('does NOT notify exit listeners when stopEngine() drives the exit', async () => {
    const { startEngine, stopEngine, onEngineExit } = await import(
      '../../electron/engine-runner'
    );
    const onExit = vi.fn();
    onEngineExit(onExit);

    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await p;

    stopEngine();
    expect(fakeChild.kill).toHaveBeenCalledWith('SIGTERM');
    // The child's exit event still fires after the kill; it must be silent.
    fakeChild.emit('exit', null);
    expect(onExit).not.toHaveBeenCalled();
  });

  it('caches the handshake across calls while the engine is alive', async () => {
    const { startEngine } = await import('../../electron/engine-runner');
    let spawnCount = 0;
    h.spawnImpl = () => {
      spawnCount += 1;
      return fakeChild;
    };
    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await p;
    // Second call returns the cached promise without spawning again.
    await startEngine();
    expect(spawnCount).toBe(1);
  });
});

describe('database location (history must survive updates)', () => {
  function spawnEnv(): Record<string, string | undefined> {
    let env: Record<string, string | undefined> = {};
    h.spawnImpl = (...args: unknown[]) => {
      env = (args[2] as { env: Record<string, string | undefined> }).env;
      return fakeChild;
    };
    return new Proxy({}, { get: (_t, k: string) => env[k] }) as Record<string, string | undefined>;
  }

  it('packaged builds point the engine database at userData, not the app bundle', async () => {
    h.isPackaged = true;
    const env = spawnEnv();
    const { startEngine } = await import('../../electron/engine-runner');
    void startEngine().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    expect(env.TAL_SESSIONS_DB).toBe('/tmp/tal-userdata/sessions.db');
    expect(env.TAL_SESSIONS_DB).not.toContain('.app/');
  });

  it('dev builds leave the database at the repo default (no override)', async () => {
    const before = process.env.TAL_SESSIONS_DB;
    delete process.env.TAL_SESSIONS_DB;
    const env = spawnEnv();
    const { startEngine } = await import('../../electron/engine-runner');
    void startEngine().catch(() => undefined);
    expect(env.TAL_SESSIONS_DB).toBeUndefined();
    if (before !== undefined) process.env.TAL_SESSIONS_DB = before;
  });
});


// ---- credential pushes over stdin -----------------------------------------

const lastPush = (c: FakeChild) =>
  JSON.parse((c.stdin.write.mock.calls.at(-1)?.[0] as string).trim()) as {
    seq: number; type: string; secrets: Record<string, unknown>;
  };

describe('credential push before ready', () => {
  it('resolves only after the engine acknowledges the first push', async () => {
    const { startEngine, setEngineSecretsSource } = await import('../../electron/engine-runner');
    setEngineSecretsSource(() => ({ llm: { openai: 'CANARY-KEY' }, webhooks: [] }));
    let ready = false;
    const p = startEngine().then((hs) => { ready = true; return hs; });
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await vi.waitFor(() => expect(fakeChild.stdin.write).toHaveBeenCalledOnce());
    const push = lastPush(fakeChild);
    expect(push.type).toBe('secrets');
    expect(push.secrets).toEqual({ llm: { openai: 'CANARY-KEY' }, webhooks: [] });
    await new Promise((r) => setTimeout(r, 5));
    expect(ready).toBe(false); // a run started now would have no key
    fakeChild.stdout.emit('data', Buffer.from(`{"ack":${push.seq}}\n`));
    await expect(p).resolves.toEqual({ port: 54321, token: 'tok-abc' });
  });

  it('handles the handshake and the ack in one chunk or split across chunks', async () => {
    const { startEngine, setEngineSecretsSource } = await import('../../electron/engine-runner');
    setEngineSecretsSource(() => ({ llm: {}, webhooks: [] }));
    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from('{"port":54321,'));
    fakeChild.stdout.emit('data', Buffer.from('"token":"tok-abc"}\n'));
    await vi.waitFor(() => expect(fakeChild.stdin.write).toHaveBeenCalledOnce());
    const seq = lastPush(fakeChild).seq;
    fakeChild.stdout.emit('data', Buffer.from(`{"ack":`));
    fakeChild.stdout.emit('data', Buffer.from(`${seq}}\n`));
    await expect(p).resolves.toEqual({ port: 54321, token: 'tok-abc' });
  });

  it('rejects, kills the engine and never logs values when no ack arrives', async () => {
    vi.useFakeTimers();
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const { startEngine, setEngineSecretsSource, ACK_TIMEOUT_MS } = await import('../../electron/engine-runner');
    setEngineSecretsSource(() => ({ llm: { openai: 'CANARY-KEY' }, webhooks: [] }));
    const p = startEngine();
    const assertion = expect(p).rejects.toThrow(/did not confirm/);
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS + 10);
    await assertion;
    expect(fakeChild.kill).toHaveBeenCalledWith('SIGKILL');
    expect(JSON.stringify(errSpy.mock.calls)).not.toContain('CANARY-KEY');
    errSpy.mockRestore();
  });

  it('pushes again to a respawned engine before reporting it ready', async () => {
    const { startEngine, setEngineSecretsSource } = await import('../../electron/engine-runner');
    let n = 0;
    setEngineSecretsSource(() => ({ llm: { openai: `KEY-${++n}` }, webhooks: [] }));
    const first = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await vi.waitFor(() => expect(fakeChild.stdin.write).toHaveBeenCalledOnce());
    fakeChild.stdout.emit('data', Buffer.from(`{"ack":${lastPush(fakeChild).seq}}\n`));
    await first;

    const crashed = fakeChild;
    fakeChild = makeFakeChild();
    crashed.emit('exit', 1); // crash: next startEngine respawns
    let ready = false;
    const second = startEngine().then(() => { ready = true; });
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await vi.waitFor(() => expect(fakeChild.stdin.write).toHaveBeenCalledOnce());
    expect(lastPush(fakeChild).secrets).toEqual({ llm: { openai: 'KEY-2' }, webhooks: [] });
    expect(ready).toBe(false);
    fakeChild.stdout.emit('data', Buffer.from(`{"ack":${lastPush(fakeChild).seq}}\n`));
    await second;
  });

  it('pushEngineSecrets sends a new snapshot to the running engine and waits for its ack', async () => {
    const { startEngine, setEngineSecretsSource, pushEngineSecrets } = await import('../../electron/engine-runner');
    let key = 'OLD';
    setEngineSecretsSource(() => ({ llm: { openai: key }, webhooks: [] }));
    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await vi.waitFor(() => expect(fakeChild.stdin.write).toHaveBeenCalledOnce());
    fakeChild.stdout.emit('data', Buffer.from(`{"ack":${lastPush(fakeChild).seq}}\n`));
    await p;
    key = 'NEW';
    let done = false;
    const push = pushEngineSecrets().then(() => { done = true; });
    await vi.waitFor(() => expect(fakeChild.stdin.write).toHaveBeenCalledTimes(2));
    const second = lastPush(fakeChild);
    expect(second.secrets).toEqual({ llm: { openai: 'NEW' }, webhooks: [] });
    await new Promise((r) => setTimeout(r, 5));
    expect(done).toBe(false);
    fakeChild.stdout.emit('data', Buffer.from(`{"ack":${second.seq}}\n`));
    await push;
  });

  it('pushEngineSecrets is a no-op when no engine is running', async () => {
    const { setEngineSecretsSource, pushEngineSecrets } = await import('../../electron/engine-runner');
    const source = vi.fn(() => ({ llm: {}, webhooks: [] }));
    setEngineSecretsSource(source);
    await pushEngineSecrets();
    expect(source).not.toHaveBeenCalled();
  });

  it('refuses a push larger than the engine accepts', async () => {
    const { encodePush, MAX_PUSH_BYTES } = await import('../../electron/engine-runner');
    expect(() => encodePush(1, { llm: { openai: 'x'.repeat(MAX_PUSH_BYTES) }, webhooks: [] })).toThrow(/too large/);
    expect(encodePush(3, { llm: {}, webhooks: [] })).toBe('{"seq":3,"type":"secrets","secrets":{"llm":{},"webhooks":[]}}\n');
  });
});

describe('engine lifecycle', () => {
  it('an old engine exiting does not fail the first push to its replacement', async () => {
    const { startEngine, stopEngine, setEngineSecretsSource } = await import('../../electron/engine-runner');
    setEngineSecretsSource(() => ({ llm: {}, webhooks: [] }));
    const first = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await vi.waitFor(() => expect(fakeChild.stdin.write).toHaveBeenCalledOnce());
    fakeChild.stdout.emit('data', Buffer.from(`{"ack":${lastPush(fakeChild).seq}}\n`));
    await first;

    const old = fakeChild;
    stopEngine(); // SIGTERM; the old engine is still shutting down
    fakeChild = makeFakeChild();
    const second = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await vi.waitFor(() => expect(fakeChild.stdin.write).toHaveBeenCalledOnce());
    old.emit('exit', 0); // the old engine finally exits mid-push
    fakeChild.stdout.emit('data', Buffer.from(`{"ack":${lastPush(fakeChild).seq}}\n`));
    await expect(second).resolves.toEqual({ port: 54321, token: 'tok-abc' });
    expect(fakeChild.kill).not.toHaveBeenCalled();
  });

  it('a slow credential read (keychain prompt) is not cut off by the handshake timeout', async () => {
    vi.useFakeTimers();
    const { startEngine, setEngineSecretsSource } = await import('../../electron/engine-runner');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    setEngineSecretsSource(async () => { await gate; return { llm: {}, webhooks: [] }; });
    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fakeChild.kill).not.toHaveBeenCalled();
    release();
    await vi.advanceTimersByTimeAsync(1);
    fakeChild.stdout.emit('data', Buffer.from(`{"ack":${lastPush(fakeChild).seq}}\n`));
    await expect(p).resolves.toEqual({ port: 54321, token: 'tok-abc' });
  });
});

describe('signature check before a packaged engine starts', () => {
  const resetVerify = h.verify;
  afterEach(() => {
    h.verify = resetVerify;
  });

  it('a failed check starts no engine and pushes nothing', async () => {
    h.isPackaged = true;
    h.verify = () => Promise.reject(new Error('engine: the app signature check failed'));
    const spawn = vi.fn(() => fakeChild);
    h.spawnImpl = spawn;
    const { startEngine, setEngineSecretsSource } = await import('../../electron/engine-runner');
    const source = vi.fn(() => ({ anthropic: 'canary-key' }));
    setEngineSecretsSource(source as never);
    await expect(startEngine()).rejects.toThrow(/signature/);
    expect(spawn).not.toHaveBeenCalled();
    expect(source).not.toHaveBeenCalled();
    expect(fakeChild.stdin.write).not.toHaveBeenCalled();
  });

  it('starts the engine from the bundle that was checked', async () => {
    h.isPackaged = true;
    const spawn = vi.fn((..._a: unknown[]) => fakeChild);
    h.spawnImpl = spawn;
    const { startEngine } = await import('../../electron/engine-runner');
    void startEngine().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][0]).toBe('/Applications/TAL.app/Contents/Resources/engine/tal-engine');
  });

  it('checks again on every start, including a restart after a crash', async () => {
    h.isPackaged = true;
    const verify = vi.fn(resetVerify);
    h.verify = verify;
    const { startEngine } = await import('../../electron/engine-runner');
    const first = startEngine();
    await new Promise((r) => setTimeout(r, 0));
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await first.catch(() => undefined);
    fakeChild.emit('exit', 1);
    fakeChild = makeFakeChild();
    void startEngine().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('a stop during the check starts no engine', async () => {
    h.isPackaged = true;
    let release!: () => void;
    h.verify = () => new Promise((r) => { release = () => r({ bundle: '/A.app', engineDir: '/A.app/e', engineCmd: '/A.app/e/tal-engine' }); });
    const spawn = vi.fn(() => fakeChild);
    h.spawnImpl = spawn;
    const { startEngine, stopEngine } = await import('../../electron/engine-runner');
    const p = startEngine();
    stopEngine();
    release();
    await expect(p).rejects.toThrow(/cancelled/);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('restart after a failed push', () => {
  it('ends the old engine, forgets it at once and tells listeners', async () => {
    const { startEngine, restartEngine, onEngineExit } = await import('../../electron/engine-runner');
    const exits = vi.fn();
    onEngineExit(exits);
    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await p;
    const old = fakeChild;
    (old.stdin as unknown as { end: ReturnType<typeof vi.fn> }).end = vi.fn();
    restartEngine();
    expect((old.stdin as unknown as { end: ReturnType<typeof vi.fn> }).end).toHaveBeenCalled();
    expect(old.kill).toHaveBeenCalledWith('SIGTERM');
    expect(exits).toHaveBeenCalledTimes(1);
    // The next request starts a new engine instead of reusing the old one.
    fakeChild = makeFakeChild();
    const spawnCount = vi.fn(() => fakeChild);
    h.spawnImpl = spawnCount;
    void startEngine().catch(() => undefined);
    expect(spawnCount).toHaveBeenCalledTimes(1);
  });

  it('kills an engine that does not stop on SIGTERM', async () => {
    vi.useFakeTimers();
    const { startEngine, restartEngine } = await import('../../electron/engine-runner');
    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await p;
    const old = fakeChild as unknown as { kill: ReturnType<typeof vi.fn>; exitCode: number | null; signalCode: string | null; stdin: { end: () => void } };
    old.exitCode = null;
    old.signalCode = null;
    old.stdin.end = () => {};
    old.kill = vi.fn(() => true);
    restartEngine();
    vi.advanceTimersByTime(6_000);
    expect(old.kill).toHaveBeenCalledWith('SIGKILL');
  });
});

describe('a failed signature check is remembered', () => {
  it('does not run the check again in the same process', async () => {
    h.isPackaged = true;
    const verify = vi.fn(() => Promise.reject(new Error('engine: the app signature check failed')));
    const keep = h.verify;
    h.verify = verify;
    try {
      const { startEngine } = await import('../../electron/engine-runner');
      await expect(startEngine()).rejects.toThrow(/signature/);
      await expect(startEngine()).rejects.toThrow(/signature/);
      expect(verify).toHaveBeenCalledTimes(1);
    } finally {
      h.verify = keep;
    }
  });
});

describe('an old engine exiting after its replacement started', () => {
  it('does not drop the new engine, so a push still reaches it', async () => {
    const { startEngine, restartEngine, setEngineSecretsSource, pushEngineSecrets } = await import('../../electron/engine-runner');
    let key = 'OLD';
    setEngineSecretsSource(() => ({ llm: { openai: key }, webhooks: [] }));
    const oldChild = fakeChild;
    (oldChild.stdin as unknown as { end: () => void }).end = () => {};
    void startEngine().catch(() => undefined); // never hands over a handshake
    restartEngine();
    const newChild = makeFakeChild();
    fakeChild = newChild;
    h.spawnImpl = () => newChild;
    const p = startEngine();
    oldChild.emit('exit', 1); // the old one goes away only now
    newChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await vi.waitFor(() => expect(newChild.stdin.write).toHaveBeenCalledOnce());
    newChild.stdout.emit('data', Buffer.from(`{"ack":${lastPush(newChild).seq}}\n`));
    await p;
    key = 'DELETED';
    const push = pushEngineSecrets();
    await vi.waitFor(() => expect(newChild.stdin.write).toHaveBeenCalledTimes(2));
    expect(lastPush(newChild).secrets).toEqual({ llm: { openai: 'DELETED' }, webhooks: [] });
    newChild.stdout.emit('data', Buffer.from(`{"ack":${lastPush(newChild).seq}}\n`));
    await push;
  });
});

describe('stopEngine', () => {
  it('closes the engine stdin as well as sending SIGTERM', async () => {
    const { startEngine, stopEngine } = await import('../../electron/engine-runner');
    const end = vi.fn();
    (fakeChild.stdin as unknown as { end: () => void }).end = end;
    const p = startEngine();
    fakeChild.stdout.emit('data', Buffer.from(HANDSHAKE));
    await p;
    stopEngine();
    expect(end).toHaveBeenCalled();
    expect(fakeChild.kill).toHaveBeenCalledWith('SIGTERM');
  });
});

describe('signature failure notice', () => {
  it('tells listeners once, the first time the check fails', async () => {
    h.isPackaged = true;
    const keep = h.verify;
    h.verify = vi.fn(() => Promise.reject(new Error('engine: the app signature check failed')));
    try {
      const { startEngine, onSignatureFailure } = await import('../../electron/engine-runner');
      const seen = vi.fn();
      onSignatureFailure(seen);
      await expect(startEngine()).rejects.toThrow(/signature/);
      await expect(startEngine()).rejects.toThrow(/signature/);
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      h.verify = keep;
    }
  });
});
