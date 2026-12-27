// Packaging requires a release build, and the release flag is baked into main.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..');
const marker = path.join(root, 'dist-electron', 'release-build.txt');
const backup = `${marker}.test-backup`;

describe('release build', () => {
  afterEach(() => {
    rmSync(marker, { force: true });
    if (existsSync(backup)) renameSync(backup, marker);
  });

  it('the packaging hook refuses a build without the release marker', async () => {
    if (existsSync(marker)) renameSync(marker, backup);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const hook = require(path.join(root, 'build', 'require-release-build.cjs'));
    const context = {
      packager: { config: {} as { releaseInfo?: unknown }, platformSpecificBuildOptions: { minimumSystemVersion: '13.0' } },
    };
    await expect(hook.default(context)).rejects.toThrow(/release build/);
    mkdirSync(path.dirname(marker), { recursive: true });
    writeFileSync(marker, 'release build test\n');
    await expect(hook.default(context)).rejects.toThrow(/release build/);
    const main = path.join(root, 'dist-electron', 'main.js');
    if (!existsSync(main)) writeFileSync(main, '// test\n');
    const { createHash } = await import('node:crypto');
    const { readFileSync } = await import('node:fs');
    const hash = createHash('sha256').update(readFileSync(main)).digest('hex');
    writeFileSync(marker, `release build test main.js ${'0'.repeat(64)}\n`);
    await expect(hook.default(context)).rejects.toThrow(/release build/);
    writeFileSync(marker, `release build test main.js ${hash}\n`);
    await expect(hook.default(context)).resolves.toBeUndefined();
    expect(context.packager.config.releaseInfo).toEqual({ minimumSystemVersion: '22.0.0' });
  });

  it('electron-builder runs the hook and every packaging script builds a release', async () => {
    const { readFileSync } = await import('node:fs');
    const yml = readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
    expect(yml).toMatch(/^beforePack: build\/require-release-build\.cjs$/m);
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(pkg.scripts['build:release']).toContain('TAL_RELEASE_BUILD=1');
    for (const k of ['dist:dir', 'dist:mac']) expect(pkg.scripts[k]).toContain('npm run build:release');
    const vite = readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
    expect(vite).toContain('__TAL_RELEASE_BUILD__');
  });

  it('every packaging path builds with build:release', () => {
    const fs = require('node:fs') as typeof import('node:fs');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    for (const name of ['dist:dir', 'dist:mac']) expect(pkg.scripts[name], name).toContain('build:release');
    const wf = fs.readFileSync(path.join(root, '..', '.github', 'workflows', 'release.yml'), 'utf8');
    expect(wf).toMatch(/npm run build:release/);
    expect(wf).not.toMatch(/npm run build\s*$/m);
  });
});
