import fs from 'node:fs';
import path from 'node:path';

/** Files the app writes in its own folder are for their owner only. */
export const PRIVATE_FILE = { encoding: 'utf8', mode: 0o600 } as const;

const OWN_FILES = [
  'consent.json',
  'preferences.json',
  'window-state.json',
  'secrets.json',
  // The history database, with the side files SQLite keeps next to it.
  'sessions.db',
  'sessions.db-wal',
  'sessions.db-shm',
  'sessions.db-journal',
];

/**
 * Close the app's folder, and the files older versions left open in it, to
 * other accounts on the Mac. Links are left alone. Best-effort: a failure
 * never stops the app from starting.
 */
export function closeUserData(dir: string): void {
  const close = (p: string, isKind: (s: fs.Stats) => boolean, mode: number): void => {
    try {
      const s = fs.lstatSync(p);
      if (isKind(s) && (s.mode & 0o077) !== 0) fs.chmodSync(p, mode);
    } catch {
      /* missing, or not ours to change */
    }
  };
  close(dir, (s) => s.isDirectory(), 0o700);
  for (const f of OWN_FILES) close(path.join(dir, f), (s) => s.isFile(), 0o600);
}
