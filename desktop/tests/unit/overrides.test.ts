import { readFileSync } from 'node:fs';
import path from 'node:path';
import semver from 'semver';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');
const json = (p: string) => JSON.parse(readFileSync(path.join(root, p), 'utf8'));
type Lock = Record<string, { dependencies?: Record<string, string> }>;
const lock = json('package-lock.json').packages as Lock;
const overrides = json('package.json').overrides as Record<string, Record<string, unknown>>;

// An override is ours to maintain. Once the package it corrects accepts the
// corrected version by itself, this fails and the override should be removed.
describe('npm overrides are still needed', () => {
  const entries = Object.entries(overrides).flatMap(([parent, deps]) =>
    Object.entries(deps).filter(([, range]) => typeof range === 'string').map(([dep, range]) => [parent, dep, range as string] as const));

  it.each(entries)('%s: %s', (parent, dep, range) => {
    const own = lock[`node_modules/${parent}`]?.dependencies?.[dep];
    // Not a direct dependency: something further down asks for it.
    const asked = own ? [own] : Object.values(lock).map((p) => p.dependencies?.[dep]).filter((r): r is string => !!r);
    expect(asked.some((r) => !semver.intersects(r, range))).toBe(true);
  });
});
