// The renderer never reads a saved credential: the only remaining reads are
// the local model's address and name, and the stores that feed the engine
// and the webhook editor keep values out of what the page sees.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEngineSecrets, RENDERER_READABLE_SECRETS } from '../../electron/engine-secrets';
import { listWebhooksForRenderer, mergeWebhooksFromRenderer, urlHint } from '../../electron/webhook-store';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

describe('renderer source', () => {
  const src = path.resolve(__dirname, '../../src');

  it('reads saved settings only through the allowlisted local model names', () => {
    const readers = files(src)
      .filter((f) => !f.endsWith(path.join('lib', 'secrets.ts')))
      .filter((f) => /\bgetSecret\(|secrets\.get\(/.test(readFileSync(f, 'utf8')))
      .map((f) => path.relative(src, f));
    expect(readers).toEqual([path.join('lib', 'local-llm.ts')]);
    expect([...RENDERER_READABLE_SECRETS].sort()).toEqual(['local:base-url', 'local:model']);
  });

  it('never asks for OAuth tokens', () => {
    for (const f of files(src)) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/openaiCredentials|oauth:openai:credentials/);
    }
  });
});

describe('engine snapshot', () => {
  it('collects saved credentials and survives unreadable entries', () => {
    const saved: Record<string, string> = {
      'llm:anthropic': 'A-KEY',
      'data:alpaca-key-id': 'KID',
      'data:alpaca-secret': 'KSEC',
      'telegram:bot-token': 'TG',
      'webhooks:configs': '[{"id":"w","url":"https://x"}]',
      // Not used by this app's engine, so never pushed.
      'data:alpha-vantage': 'AV-KEY',
    };
    const snap = buildEngineSecrets(
      { access: 'ACC', expires: 1, account_id: 'a' },
      (k) => {
        if (k === 'llm:openai') throw new Error('decrypt failed');
        return saved[k] ?? null;
      },
    );
    expect(snap).toEqual({
      llm: { anthropic: 'A-KEY' },
      oauth_openai: { access: 'ACC', expires: 1, account_id: 'a' },
      alpaca: { key_id: 'KID', secret: 'KSEC' },
      telegram_token: 'TG',
      webhooks: [{ id: 'w', url: 'https://x' }],
    });
  });

  it('leaves Alpaca out when only one half is saved', () => {
    const snap = buildEngineSecrets(null, (k) => (k === 'data:alpaca-key-id' ? 'KID' : null));
    expect(snap.alpaca).toBeUndefined();
    expect(snap.oauth_openai).toBeUndefined();
  });
});

describe('webhook store', () => {
  const saved = JSON.stringify([
    { id: 'a', name: 'A', kind: 'slack', url: 'https://hooks.slack.com/services/T/B/XYZ9', filter: {} },
    { id: 't', name: 'T', kind: 'telegram', url: 'https://api.telegram.org/bot1:TOK/sendMessage', telegram_chat_id: '5', filter: {} },
  ]);

  it('hint shows the host and the last four characters only', () => {
    expect(urlHint('https://hooks.slack.com/services/T/B/XYZ9')).toBe('hooks.slack.com …XYZ9');
    const listed = JSON.stringify(listWebhooksForRenderer(saved));
    expect(listed).not.toContain('services/T/B');
    expect(listed).not.toContain('TOK');
  });

  it('a new receiver needs a valid URL; Telegram needs a chat id', () => {
    expect(() => mergeWebhooksFromRenderer(saved, [{ id: 'n', kind: 'generic', url: '' }])).toThrow(/needs a URL/);
    expect(() => mergeWebhooksFromRenderer(saved, [{ id: 'n', kind: 'generic', url: 'ftp://x' }])).toThrow(/http/);
    expect(() => mergeWebhooksFromRenderer(saved, [{ id: 'n', kind: 'telegram', url: 'https://x' }])).toThrow(/Chat ID/);
    expect(() => mergeWebhooksFromRenderer(saved, [{ id: 'n', kind: 'nope', url: 'https://x' }])).toThrow();
    expect(() => mergeWebhooksFromRenderer(saved, 'x')).toThrow();
  });

  it('a changed URL never inherits the saved signing secret', () => {
    const withSecret = JSON.stringify([{ id: 'g', name: 'G', kind: 'generic', url: 'https://g.example/h', secret: 'S1', filter: {} }]);
    const out = mergeWebhooksFromRenderer(withSecret, [{ id: 'g', kind: 'generic', url: 'https://other.example/h' }]);
    expect(out[0].secret).toBeUndefined();
  });

  it('the main-process transcript CSP matches the renderer one', async () => {
    const { TRANSCRIPT_CSP: main } = await import('../../electron/transcript-csp');
    const { TRANSCRIPT_CSP: page } = await import('../../src/lib/transcript-html');
    expect(main).toBe(page);
  });

  it('a typed URL replaces the saved one; removed receivers are dropped', () => {
    const out = mergeWebhooksFromRenderer(saved, [{ id: 'a', kind: 'slack', name: 'A', url: 'https://new.example/h' }]);
    expect(out).toHaveLength(1);
    expect(out[0].url).toBe('https://new.example/h');
  });

  it('a blank URL keeps the saved one, and the secret is kept, set or cleared', () => {
    const withSecret = JSON.stringify([{ id: 'g', name: 'G', kind: 'generic', url: 'https://g.example/h', secret: 'S1', filter: {} }]);
    expect(mergeWebhooksFromRenderer(withSecret, [{ id: 'g', kind: 'generic', url: '' }])[0]).toMatchObject({ url: 'https://g.example/h', secret: 'S1' });
    expect(mergeWebhooksFromRenderer(withSecret, [{ id: 'g', kind: 'generic', url: '', secret: 'S2' }])[0].secret).toBe('S2');
    expect(mergeWebhooksFromRenderer(withSecret, [{ id: 'g', kind: 'generic', url: '', secret: '' }])[0].secret).toBeUndefined();
  });
});
