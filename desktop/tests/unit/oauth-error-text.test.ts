// Sign-in and refresh failures reach the renderer only as fixed messages.
// Uses the real OAuth library with a mocked token endpoint: a response
// that is missing a field makes the library quote the whole body (tokens
// included) in its error, and none of that may reach the renderer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();

vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }));
vi.mock('../../electron/secrets', () => ({
  isEncryptionAvailable: () => true,
  getSecret: (k: string) => store.get(k) ?? null,
  setSecret: (k: string, v: string) => void store.set(k, v),
  deleteSecret: (k: string) => void store.delete(k),
}));

import {
  OPENAI_OAUTH_SECRET_KEY,
  OpenAIOAuthService,
  friendlyError,
} from '../../electron/oauth-openai';

const CANARY_ACCESS = 'canary-access-7f3a9c';
const CANARY_REFRESH = 'canary-refresh-51be20';

describe('OAuth error text', () => {
  beforeEach(() => {
    store.clear();
    store.set(
      OPENAI_OAUTH_SECRET_KEY,
      JSON.stringify({ access: 'old', refresh: 'old-refresh', expires: Date.now() - 1000 }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a refresh response missing fields does not put tokens in progress events', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ access_token: CANARY_ACCESS, id_token: CANARY_REFRESH }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const events: string[] = [];
    const svc = new OpenAIOAuthService((e) => events.push(JSON.stringify(e)), () => {});
    await svc.refreshIfNeeded();
    const all = events.join('\n');
    expect(events.length).toBeGreaterThan(0);
    expect(all).not.toContain(CANARY_ACCESS);
    expect(all).not.toContain(CANARY_REFRESH);
    expect(all).toContain('OpenAI sign-in failed');
  });

  it('a failed token request reports only its status code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(`{"error":"x","echo":"${CANARY_ACCESS}"}`, { status: 400 })),
    );
    const events: string[] = [];
    const svc = new OpenAIOAuthService((e) => events.push(JSON.stringify(e)), () => {});
    await svc.refreshIfNeeded();
    const all = events.join('\n');
    expect(all).not.toContain(CANARY_ACCESS);
    expect(all).toContain('HTTP 400');
  });

  it('keeps the known messages and hides unknown text', () => {
    expect(friendlyError(new Error('listen EADDRINUSE: address already in use'))).toMatch(/Port 1455/);
    expect(friendlyError(new Error('connect ETIMEDOUT'))).toMatch(/timed out/);
    expect(friendlyError(new Error('getaddrinfo ENOTFOUND auth.openai.com'))).toMatch(/Network error/);
    expect(friendlyError(new Error(`response missing fields: {"access_token":"${CANARY_ACCESS}"}`)))
      .toBe('OpenAI sign-in failed. Please try again.');
    expect(friendlyError('anything')).not.toContain('anything');
  });
});
