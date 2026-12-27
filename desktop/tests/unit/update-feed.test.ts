import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import semver from 'semver';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { kernelFor } = require('../../build/require-release-build.cjs') as { kernelFor: (v: string) => string };
const { credentials } = require('../../build/notarize-dmg.cjs') as { credentials: (e: Record<string, string>) => unknown };
const yml = readFileSync(path.resolve(__dirname, '../../electron-builder.yml'), 'utf8');

describe('update feed', () => {
  it('holds the update back on a macOS the app does not run on', () => {
    const min = kernelFor(/minimumSystemVersion: "([\d.]+)"/.exec(yml)![1]);
    // The updater's own comparison: older than the minimum means no update.
    expect(semver.lt('21.6.0', min)).toBe(true); // macOS 12
    expect(semver.lt('22.0.0', min)).toBe(false); // macOS 13
    expect(semver.lt('27.3.0', min)).toBe(false);
  });

  it('stops the build for a macOS version it has no kernel version for', () => {
    expect(() => kernelFor('99')).toThrow(/No kernel version/);
  });

  it('does not list the DMG, which changes when it is stapled', () => {
    expect(yml).toMatch(/^dmg:\n(?: {2}.*\n)*? {2}sign: true\n(?: {2}.*\n)*? {2}writeUpdateInfo: false$/m);
    expect(yml).toMatch(/^afterAllArtifactBuild: build\/notarize-dmg\.cjs$/m);
  });
});

describe('notary credentials', () => {
  it('come from a keychain profile or a complete set', () => {
    expect(credentials({ APPLE_KEYCHAIN_PROFILE: 'p' })).toEqual({ keychainProfile: 'p' });
    expect(credentials({ APPLE_ID: 'a' })).toBeNull();
  });
});
