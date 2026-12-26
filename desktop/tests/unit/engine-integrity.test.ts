// The packaged engine starts only from a bundle whose signature checks out.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  APP_BUNDLE_ID,
  CODESIGN,
  expectedTeam,
  appBundleOf,
  signatureRequirement,
  verifiedEngine,
} from '../../electron/engine-integrity';

const EXE = '/Applications/Trading Agents Lab.app/Contents/MacOS/Trading Agents Lab';
const same = (p: string) => p;
const TEAM = '6KR5F3225N';

describe('engine signature check', () => {
  it('requires our bundle identifier and our team', () => {
    const yml = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8');
    expect(yml).toMatch(new RegExp(`^appId: ${APP_BUNDLE_ID.replace(/\./g, '\\.')}$`, 'm'));
    const req = signatureRequirement(APP_BUNDLE_ID, TEAM);
    expect(req).toContain(`identifier "${APP_BUNDLE_ID}"`);
    expect(req).toContain('anchor apple generic');
    expect(req).toContain('certificate leaf[field.1.2.840.113635.100.6.1.13] exists');
    expect(req).toContain(`certificate leaf[subject.OU] = "${TEAM}"`);
  });

  it('finds the bundle from the resolved executable path only', () => {
    expect(appBundleOf(EXE, same)).toBe('/Applications/Trading Agents Lab.app');
    expect(appBundleOf('/tmp/link', () => EXE)).toBe('/Applications/Trading Agents Lab.app');
    expect(appBundleOf('/usr/local/bin/electron', same)).toBeNull();
    expect(appBundleOf('/x/Contents/MacOS/app', same)).toBeNull();
    expect(appBundleOf(EXE, () => { throw new Error('ENOENT'); })).toBeNull();
  });

  it('runs /usr/bin/codesign on the bundle and starts the engine inside it', async () => {
    const run = vi.fn((_f: string, _a: string[], _o: { timeout: number }, cb: (e: Error | null) => void) => cb(null));
    const r = await verifiedEngine(EXE, { run, realpath: same, team: TEAM });
    expect(run).toHaveBeenCalledTimes(1);
    const [file, args, opts] = run.mock.calls[0];
    expect(file).toBe(CODESIGN);
    expect(CODESIGN).toBe('/usr/bin/codesign');
    expect(args).toEqual(['--verify', '--strict', `-R=${signatureRequirement(APP_BUNDLE_ID, TEAM)}`, '/Applications/Trading Agents Lab.app']);
    expect(opts.timeout).toBeGreaterThan(0);
    expect(r.engineCmd).toBe('/Applications/Trading Agents Lab.app/Contents/Resources/engine/tal-engine');
  });

  it('fails closed on a failed check, a codesign error or a missing bundle', async () => {
    const fails = (_f: string, _a: string[], _o: unknown, cb: (e: Error | null) => void) => cb(new Error('exit 1'));
    await expect(verifiedEngine(EXE, { run: fails, realpath: same, team: TEAM })).rejects.toThrow(/signature check failed/);
    const throws = () => { throw new Error('ENOENT /usr/bin/codesign'); };
    await expect(verifiedEngine(EXE, { run: throws, realpath: same, team: TEAM })).rejects.toThrow(/signature check failed/);
    const never = vi.fn();
    await expect(verifiedEngine('/usr/local/bin/electron', { run: never, realpath: same, team: TEAM })).rejects.toThrow(/bundle not found/);
    expect(never).not.toHaveBeenCalled();
  });

  it('a build from source (no signing team) skips the check and still starts', async () => {
    const run = vi.fn();
    const r = await verifiedEngine(EXE, { run, realpath: same, team: '' });
    expect(run).not.toHaveBeenCalled();
    expect(r.engineCmd).toBe('/Applications/Trading Agents Lab.app/Contents/Resources/engine/tal-engine');
  });

  it('reads the baked team and accepts only a team identifier', () => {
    const g = globalThis as { __TAL_SIGNING_TEAM__?: string };
    try {
      delete g.__TAL_SIGNING_TEAM__;
      expect(expectedTeam()).toBe('');
      g.__TAL_SIGNING_TEAM__ = TEAM;
      expect(expectedTeam()).toBe(TEAM);
      g.__TAL_SIGNING_TEAM__ = 'x" or true';
      expect(expectedTeam()).toBe('');
    } finally {
      delete g.__TAL_SIGNING_TEAM__;
    }
  });
});
