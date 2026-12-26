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

  it('the app entitlements carry no library-validation or DYLD exception', () => {
    expect(plist('entitlements.mac.plist')).not.toMatch(/disable-library-validation|allow-dyld-environment-variables/);
    expect(plist('entitlements.engine.plist')).toMatch(/disable-library-validation/);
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
