// The credential snapshot the main process pushes to the engine.
//
// The renderer never reads raw credentials (see the secrets:get allowlist
// in main.ts). The engine needs them for runs, key tests and model lists, so
// main decrypts them here and writes them to the engine's stdin (engine-
// runner.ts), a pipe only main can write to. Requests from the renderer name
// a credential ("stored") and the engine looks it up (engine/secret_store.py).
//
// The OpenAI refresh token is never part of the snapshot: only the current
// access token, its expiry and the account id. Main refreshes before runs.
import { getSecret } from './secrets';

/** Saved-credential names the renderer may still read (not secrets). */
export const RENDERER_READABLE_SECRETS: ReadonlySet<string> = new Set([
  'local:base-url',
  'local:model',
]);

export const LLM_PROVIDERS = ['openai', 'anthropic', 'openrouter', 'gemini', 'xai', 'minimax'] as const;

/** Saved names whose change must reach the engine. */
export function affectsEngine(key: string): boolean {
  return (
    key.startsWith('llm:') ||
    key.startsWith('data:') ||
    key.startsWith('oauth:') ||
    key === 'telegram:bot-token' ||
    key === 'webhooks:configs'
  );
}

export interface OAuthForEngine {
  access: string;
  expires: number;
  account_id: string;
}

export interface EngineSecrets {
  llm: Record<string, string>;
  oauth_openai?: OAuthForEngine;
  alpaca?: { key_id: string; secret: string };
  telegram_token?: string;
  webhooks: unknown[];
}

type Read = (key: string) => string | null;

function safeRead(read: Read, key: string): string | null {
  try {
    return read(key);
  } catch {
    return null; // encryption unavailable or a damaged entry: push without it
  }
}

export function buildEngineSecrets(
  oauth: OAuthForEngine | null,
  read: Read = getSecret,
): EngineSecrets {
  const llm: Record<string, string> = {};
  for (const p of LLM_PROVIDERS) {
    const v = safeRead(read, `llm:${p}`);
    if (v) llm[p] = v;
  }
  const out: EngineSecrets = { llm, webhooks: [] };
  if (oauth?.access) out.oauth_openai = oauth;
  const keyId = safeRead(read, 'data:alpaca-key-id');
  const secret = safeRead(read, 'data:alpaca-secret');
  if (keyId && secret) out.alpaca = { key_id: keyId, secret };
  const tg = safeRead(read, 'telegram:bot-token');
  if (tg) out.telegram_token = tg;
  const hooks = safeRead(read, 'webhooks:configs');
  if (hooks) {
    try {
      const parsed = JSON.parse(hooks) as unknown;
      if (Array.isArray(parsed)) out.webhooks = parsed;
    } catch {
      /* unreadable list: push none */
    }
  }
  return out;
}
