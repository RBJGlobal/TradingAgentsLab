/// <reference types="vite/client" />


declare module '*.module.css' {
  const classes: { readonly [key: string]: string };
  export default classes;
}

interface EngineHandshakeBridge {
  port: number;
  token: string;
}

interface SecretListingBridge {
  key: string;
  hint: string;
  updatedAt: string;
}

interface SecretEntryBridge {
  hint: string;
  updatedAt: string;
}

interface WebhookForRendererBridge {
  id: string;
  name: string;
  kind: string;
  url: string;
  url_hint: string;
  has_secret: boolean;
  telegram_chat_id?: string;
  filter: unknown;
}

interface CorruptionRecoveryBridge {
  backupPath: string;
  recoveredAt: string;
}

interface SecretsAvailabilityBridge {
  available: boolean;
  filePath: string;
  corruptionRecovery: CorruptionRecoveryBridge | null;
}

interface SecretsBridge {
  availability: () => Promise<SecretsAvailabilityBridge>;
  set: (key: string, value: string) => Promise<SecretEntryBridge>;
  get: (key: string) => Promise<string | null>;
  list: () => Promise<SecretListingBridge[]>;
  delete: (key: string) => Promise<boolean>;
  listWebhooks: () => Promise<WebhookForRendererBridge[]>;
  saveWebhooks: (configs: unknown[]) => Promise<WebhookForRendererBridge[]>;
  onRecovered: (
    handler: (info: CorruptionRecoveryBridge) => void,
  ) => () => void;
}

interface OAuthStartResultBridge {
  success: boolean;
  email?: string;
  error?: string;
}

interface OAuthStatusBridge {
  connected: boolean;
  email?: string;
  expiresAt?: number;
  needsRefresh?: boolean;
  planType?: string;
  isFreeTier?: boolean;
  reauthRequired?: boolean;
}

interface OAuthProgressEventBridge { message: string }
interface OAuthPromptEventBridge { message: string; placeholder?: string }

interface OAuthBridge {
  openaiStart: () => Promise<OAuthStartResultBridge>;
  openaiStatus: () => Promise<OAuthStatusBridge>;
  openaiDisconnect: () => Promise<boolean>;
  openaiMarkExpired: () => Promise<void>;
  openaiPromptResponse: (value: string) => void;
  /** Refresh the ChatGPT sign-in if needed and hand it to the engine.
   * Returns no token. */
  openaiPrepare: () => Promise<{ connected: boolean }>;
  onProgress: (handler: (event: OAuthProgressEventBridge) => void) => () => void;
  onPrompt: (handler: (event: OAuthPromptEventBridge) => void) => () => void;
}

type MenuChannel =
  | 'menu:navigate'
  | 'menu:new-analysis'
  | 'menu:stop-stream'
  | 'menu:check-upstream';

interface UpstreamCheckResultBridge {
  status: 'ok' | 'behind' | 'error';
  latestTag: string;
  upstreamHead: string;
  ourHead: string;
  behindCount: number;
  aheadCount: number;
  behindCommits: string[];
  checkedAt: string;
  error?: string;
  compareUrl: string;
}

interface ConsentStateBridge {
  acceptedVersion: number | null;
  requiredVersion: number;
}

interface ConsentBridge {
  get: () => Promise<ConsentStateBridge>;
  accept: () => Promise<boolean>;
  decline: () => Promise<void>;
}

interface UpdatesStateBridge {
  autoUpdate: boolean;
  currentVersion: string;
  supported: boolean;
  /** True when the updater privacy hardening did not hold: every check is refused. */
  checksUnavailable?: boolean;
}

interface UpdatesStatusBridge {
  state:
    | 'idle'
    | 'checking'
    | 'available'
    | 'not-available'
    | 'downloading'
    | 'downloaded'
    | 'error'
    | 'dev'
    | 'unavailable';
  version?: string;
  percent?: number;
  message?: string;
}

interface UpdatesBridge {
  getState: () => Promise<UpdatesStateBridge>;
  setAuto: (enabled: boolean) => Promise<boolean>;
  check: () => Promise<{ ok: boolean; reason?: string }>;
  install: () => Promise<void>;
  onStatus: (handler: (status: UpdatesStatusBridge) => void) => () => void;
}

interface TradingAgentsLabBridge {
  platform: NodeJS.Platform;
  getEngineHandshake: () => Promise<EngineHandshakeBridge>;
  onEngineExited: (handler: () => void) => () => void;
  consent: ConsentBridge;
  updates: UpdatesBridge;
  secrets: SecretsBridge;
  oauth: OAuthBridge;
  onMenuCommand: (
    channel: MenuChannel,
    handler: (...args: unknown[]) => void,
  ) => () => void;
  checkUpstream: () => Promise<UpstreamCheckResultBridge>;
  transcript: {
    /** Writes a standalone HTML transcript to userData/transcripts and
     * opens it in the default browser; resolves with the file path. */
    openHtml: (html: string, baseName: string) => Promise<string>;
  };
  shutdown: () => Promise<void>;
  restart: () => Promise<void>;
}

declare global {
  // Build-time constant from vite.config.ts `define` (package.json version).
  const __APP_VERSION__: string;

  interface Window {
    tradingAgentsLab: TradingAgentsLabBridge;
  }
}

export {};
