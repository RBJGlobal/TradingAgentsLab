import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ app: { getPath: () => h.dir }, screen: {} }));

import { recordConsent } from '../../electron/consent';
import { setAutoUpdate } from '../../electron/prefs';
import { closeUserData } from '../../electron/private-files';
import { saveWindowState } from '../../electron/window-state';

const mode = (p: string) => fs.statSync(p).mode & 0o777;
let old = 0;
beforeEach(() => {
  old = process.umask(0o022);
  h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tal-private-'));
  fs.chmodSync(h.dir, 0o755);
});
afterEach(() => {
  process.umask(old);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

describe('files in the app folder', () => {
  it('are created owner-only', async () => {
    recordConsent();
    setAutoUpdate(false);
    await saveWindowState({ width: 900, height: 700 });
    const names = fs.readdirSync(h.dir).sort();
    expect(names).toEqual(['consent.json', 'preferences.json', 'window-state.json']);
    for (const n of names) expect(mode(path.join(h.dir, n))).toBe(0o600);
  });

  it('left open by an older version are closed, with the folder', () => {
    for (const n of ['consent.json', 'preferences.json', 'window-state.json', 'sessions.db', 'sessions.db-wal'])
      fs.writeFileSync(path.join(h.dir, n), '{}');
    expect(mode(path.join(h.dir, 'preferences.json'))).toBe(0o644);
    closeUserData(h.dir);
    expect(mode(h.dir)).toBe(0o700);
    for (const n of fs.readdirSync(h.dir)) expect(mode(path.join(h.dir, n))).toBe(0o600);
  });

  it('a link is not followed, and a missing folder is not an error', () => {
    const target = path.join(h.dir, 'target');
    fs.writeFileSync(target, 'x');
    fs.symlinkSync(target, path.join(h.dir, 'preferences.json'));
    closeUserData(h.dir);
    expect(mode(target)).toBe(0o644);
    expect(() => closeUserData(path.join(h.dir, 'none'))).not.toThrow();
  });
});
