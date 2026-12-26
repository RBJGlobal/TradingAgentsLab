// Unit tests for the trusted-page check and the IPC sender guard.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createGuardedIpc, isTrustedSender, makeTrustedUrlCheck } from '../../electron/security';

const INDEX = path.resolve('/Applications/Trading Agents Lab.app/Contents/Resources/app.asar/dist/index.html');
const OWN = pathToFileURL(INDEX).href;

describe('makeTrustedUrlCheck (packaged)', () => {
  const ok = makeTrustedUrlCheck({ rendererIndexPath: INDEX });
  it('accepts the bundled page with any hash or query', () => {
    expect(ok(OWN)).toBe(true);
    expect(ok(`${OWN}#/history`)).toBe(true);
    expect(ok(`${OWN}?x=1`)).toBe(true);
  });
  it('refuses everything else', () => {
    for (const u of [
      'https://attacker.example/', 'http://localhost:5173/', 'file:///tmp/evil.html',
      pathToFileURL(path.join(path.dirname(INDEX), 'other.html')).href,
      'javascript:alert(1)', 'data:text/html,hi', '', undefined, null, 'not a url',
    ]) expect(ok(u as string)).toBe(false);
  });
});

describe('makeTrustedUrlCheck (development)', () => {
  const ok = makeTrustedUrlCheck({ devServerUrl: 'http://localhost:5173/', rendererIndexPath: INDEX });
  it('accepts only the dev server origin', () => {
    expect(ok('http://localhost:5173/#/x')).toBe(true);
    expect(ok('http://localhost:5174/')).toBe(false);
    expect(ok('https://localhost:5173/')).toBe(false);
    expect(ok(OWN)).toBe(false);
  });
});

describe('isTrustedSender / createGuardedIpc', () => {
  const trusted = makeTrustedUrlCheck({ rendererIndexPath: INDEX });
  it('needs a top-level frame on the app page', () => {
    expect(isTrustedSender({ senderFrame: { url: OWN, parent: null } }, trusted)).toBe(true);
    expect(isTrustedSender({ senderFrame: { url: OWN, parent: {} } }, trusted)).toBe(false);
    expect(isTrustedSender({ senderFrame: { url: 'https://x.example/', parent: null } }, trusted)).toBe(false);
    expect(isTrustedSender({ senderFrame: null }, trusted)).toBe(false);
    expect(isTrustedSender(undefined, trusted)).toBe(false);
  });
  it('rejects handle and ignores on for untrusted senders', async () => {
    const handles = new Map<string, (...a: any[]) => any>();
    const ons = new Map<string, (...a: any[]) => any>();
    const ipc = createGuardedIpc(
      { handle: (c, l) => { handles.set(c, l); }, on: (c, l) => { ons.set(c, l); } },
      () => trusted,
    );
    const work = vi.fn(() => 'done');
    ipc.handle('x', work);
    ipc.on('y', work);
    expect(await handles.get('x')!({ senderFrame: { url: OWN, parent: null } })).toBe('done');
    expect(() => handles.get('x')!({ senderFrame: { url: 'https://x.example/', parent: null } }))
      .toThrow(/untrusted sender/);
    ons.get('y')!({ senderFrame: { url: 'https://x.example/', parent: null } });
    expect(work).toHaveBeenCalledTimes(1);
  });
});
