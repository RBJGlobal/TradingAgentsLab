import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = path.resolve(__dirname, '../../../.github/workflows');
const files = fs.readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f));

describe('workflows', () => {
  it.each(files)('%s uses actions pinned to a full commit', (f) => {
    const uses = [...fs.readFileSync(path.join(DIR, f), 'utf8').matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });

  it.each(files)('%s is read-only unless a job asks for more', (f) => {
    expect(fs.readFileSync(path.join(DIR, f), 'utf8')).toMatch(/^permissions:\n {2}contents: read\b/m);
  });

  it('the release job keeps no checkout credentials, shares no cache and installs the locked engine', () => {
    const y = fs.readFileSync(path.join(DIR, 'release.yml'), 'utf8');
    expect(y).toContain('persist-credentials: false');
    expect(y).not.toMatch(/^\s*cache:/m);
    expect(y).toContain('pip install --require-hashes --no-deps -r engine/requirements.lock');
  });
});
