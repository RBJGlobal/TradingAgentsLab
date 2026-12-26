import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { withEngineEntitlements } = require('../../build/sign.cjs');
const BUILD = path.resolve(__dirname, '../../build');
const plist = (f: string) => fs.readFileSync(path.join(BUILD, f), 'utf8');

describe('sign hook entitlements split', () => {
  const app = '/out/Trading Agents Lab.app';
  const base = () => ({ entitlements: path.join(BUILD, 'entitlements.mac.plist'), hardenedRuntime: true });
  const opts = withEngineEntitlements({ app, optionsForFile: base });

  it('gives the engine its own entitlements and keeps the rest', () => {
    const e = opts.optionsForFile(`${app}/Contents/Resources/engine/tal-engine`);
    expect(e.entitlements).toBe(path.join(BUILD, 'entitlements.engine.plist'));
    expect(e.hardenedRuntime).toBe(true);
    for (const f of [app, `${app}/Contents/Frameworks/Trading Agents Lab Helper (Renderer).app`,
                     `${app}/Contents/Resources/engine-not/x`, `${app}/Contents/MacOS/Trading Agents Lab`]) {
      expect(opts.optionsForFile(f).entitlements, f).toBe(path.join(BUILD, 'entitlements.mac.plist'));
    }
  });

  it('neither the app nor the engine carries a library-validation or DYLD exception', () => {
    for (const f of ['entitlements.mac.plist', 'entitlements.engine.plist']) {
      expect(plist(f), f).not.toMatch(/disable-library-validation|allow-dyld-environment-variables/);
    }
  });

  it('electron-builder.yml turns the fuses off and uses the hook', () => {
    const yml = fs.readFileSync(path.resolve(__dirname, '../../electron-builder.yml'), 'utf8');
    for (const line of ['runAsNode: false', 'enableNodeOptionsEnvironmentVariable: false',
                        'enableNodeCliInspectArguments: false', 'onlyLoadAppFromAsar: true',
                        'enableEmbeddedAsarIntegrityValidation: true', 'sign: build/sign.cjs']) {
      expect(yml).toContain(line);
    }
  });
});

describe('signing team check', () => {
  it('packaging stops when the signing team differs from the baked team', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const hook = require(path.join(BUILD, 'sign.cjs'));
    expect(() => hook.checkTeam('6KR5F3225N', '6KR5F3225N')).not.toThrow();
    expect(() => hook.checkTeam('', 'ABCDE12345')).toThrow(/TAL_SIGNING_TEAM=ABCDE12345/);
    expect(() => hook.checkTeam('6KR5F3225N', 'ABCDE12345')).toThrow(/expects signing team "6KR5F3225N"/);
  });

  it('reads the team from the release marker', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const hook = require(path.join(BUILD, 'sign.cjs'));
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tal-marker-'));
    const m = path.join(dir, 'release-build.txt');
    fs.writeFileSync(m, `release build 1.0.0 main.js ${'0'.repeat(64)} team 6KR5F3225N\n`);
    expect(hook.bakedTeam(m)).toBe('6KR5F3225N');
    fs.writeFileSync(m, `release build 1.0.0 main.js ${'0'.repeat(64)} team none\n`);
    expect(hook.bakedTeam(m)).toBe('');
  });

  it('packaging stops when the packaged main.js lacks the baked team', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const hook = require(path.join(BUILD, 'sign.cjs'));
    expect(() => hook.checkShippedTeam('const t="6KR5F3225N";', '6KR5F3225N')).not.toThrow();
    expect(() => hook.checkShippedTeam('const t="";', '6KR5F3225N')).toThrow(/does not contain signing team/);
    expect(() => hook.checkShippedTeam('const t="X6KR5F3225N";', '6KR5F3225N')).toThrow(/does not contain/);
    expect(() => hook.checkShippedTeam('const t="";', '')).not.toThrow();
  });
});
