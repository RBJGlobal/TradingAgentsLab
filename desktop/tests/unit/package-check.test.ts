import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const pkg = require('../../build/check-package.cjs') as {
  unexpectedFiles: (f: string[]) => string[];
  testFiles: (f: string[]) => string[];
  notesIn: (t: string) => string[];
};
const sign = require('../../build/sign.cjs') as { fuseWire: (b: Buffer) => string; checkFuses: (w: string) => void };
const root = path.resolve(__dirname, '../..');

describe('package contents', () => {
  it('accepts the app and names anything else', () => {
    const own = ['/package.json', '/build/icon.icns', '/dist/index.html', '/dist/assets/index-Ab1.js', '/dist-electron/main.js'];
    expect(pkg.unexpectedFiles(own)).toEqual([]);
    expect(pkg.unexpectedFiles([...own, '/.env', '/dist/notes.md', '/src/main.tsx'])).toEqual(['/.env', '/dist/notes.md', '/src/main.tsx']);
  });

  it('finds test files', () => {
    const t = ['_internal/google/genai/tests/a.py', 'x/test_a.py', 'x/conftest.py', '/dist/a.test.js'];
    expect(pkg.testFiles([...t, '_internal/latest.py', '_internal/contest/a.py', '/dist/assets/index-test.js'])).toEqual(t);
  });

  it('finds working notes but not the text the app shows', () => {
    expect(pkg.notesIn('not a registered investment advisor. Want to connect with the founder?')).toEqual([]);
    expect(pkg.notesIn('see backlog item; asked the founder')).toHaveLength(2);
    expect(pkg.notesIn('cadvisor')).toEqual([]);
  });

  it('is checked on every build', () => {
    expect(readFileSync(path.join(root, 'electron-builder.yml'), 'utf8')).toMatch(/^afterPack: build\/check-package\.cjs$/m);
  });
});

describe('fuses of the signed app', () => {
  const marker = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
  const wire = (s: string) => Buffer.concat([Buffer.from('xx'), marker, Buffer.from([1, s.length]), Buffer.from(s), Buffer.from('yy')]);

  it('are read whole and must match exactly', () => {
    expect(sign.fuseWire(wire('010011011'))).toBe('010011011');
    expect(() => sign.checkFuses('010011011')).not.toThrow();
    for (const w of ['000011011', '110011011', '01001101', '0100110111']) expect(() => sign.checkFuses(w)).toThrow(/fuses/);
    expect(() => sign.fuseWire(Buffer.from('none'))).toThrow(/fuses/);
  });
});
