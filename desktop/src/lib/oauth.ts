/**
 * Renderer-side wrapper for the OpenAI OAuth bridge exposed by preload.
 *
 * The renderer never holds the access/refresh tokens longer than necessary —
 * `getOpenAICredentialsForRequest()` is called just before building the WS
 * start frame, attaches the access token, and returns. Tokens never live in
 * React state.
 */

export interface OAuthStartResult {
  success: boolean;
  email?: string;
  error?: string;
}

export interface OAuthStatus {
  connected: boolean;
  email?: string;
  expiresAt?: number;
  needsRefresh?: boolean;
  /** ChatGPT plan tier from the OAuth JWT — `"free"`, `"plus"`, `"pro"`,
   * `"team"`, `"enterprise"`, etc. `undefined` when JWT decode failed. */
  planType?: string;
  /** True when `planType === "free"`. Codex routing is unreliable on
   * free-tier accounts; UI surfaces a banner. */
  isFreeTier?: boolean;
  /** The saved sign-in no longer works; the user must sign in again. */
  reauthRequired?: boolean;
}

export interface OAuthProgressEvent { message: string }
export interface OAuthPromptEvent { message: string; placeholder?: string }

function bridge() {
  if (!window.tradingAgentsLab?.oauth) {
    throw new Error('oauth bridge not available — preload not loaded');
  }
  return window.tradingAgentsLab.oauth;
}

export function startOpenAIOAuthLogin(): Promise<OAuthStartResult> {
  return bridge().openaiStart();
}

export function getOpenAIOAuthStatus(): Promise<OAuthStatus> {
  return bridge().openaiStatus();
}

export function disconnectOpenAIOAuth(): Promise<boolean> {
  return bridge().openaiDisconnect();
}

/** Tell the main process a run failed because the sign-in is dead, so
 * Settings shows "sign in again" too. */
export function markOpenAIOAuthExpired(): Promise<void> {
  return bridge().openaiMarkExpired();
}

/**
 * True when an engine error text means the ChatGPT sign-in itself was
 * rejected (expired, revoked, or unparseable token), as opposed to a model
 * or network problem. The engine's Codex adapter raises "Codex <status>:
 * <body>" (Pro's full graph surfaces the OpenAI SDK's AuthenticationError
 * instead), and the error reaches the renderer inside an agent message
 * ("[live debate error] ...") or a Pro `run.error` event.
 */
export function isOAuthAuthFailure(text: string | null | undefined): boolean {
  if (!text) return false;
  return (
    /\bCodex 401\b/.test(text) ||
    // Pro's full graph calls Codex through the OpenAI SDK, which raises
    // "AuthenticationError: Error code: 401 - ...".
    /\bAuthenticationError\b|Error code: 401\b/.test(text) ||
    /authentication token|token[_ ]expired|invalid[_ ]token|refresh[_ ]token/i.test(text)
  );
}

export function submitOAuthPromptResponse(value: string): void {
  bridge().openaiPromptResponse(value);
}

/**
 * Get the ChatGPT sign-in ready for an engine request: the main process
 * refreshes the access token if it is near expiry and hands it to the engine
 * directly. Returns only whether a sign-in exists; no token reaches this
 * page. Call it right before a run, a model list or a Telegram refresh, and
 * send `{type: 'stored', kind: 'oauth'}` as the auth.
 */
export async function prepareOpenAIOAuth(): Promise<boolean> {
  return (await bridge().openaiPrepare()).connected;
}

export function onOAuthProgress(
  handler: (event: OAuthProgressEvent) => void,
): () => void {
  return bridge().onProgress(handler);
}

export function onOAuthPrompt(
  handler: (event: OAuthPromptEvent) => void,
): () => void {
  return bridge().onPrompt(handler);
}
