export interface SecretListing {
  key: string;
  hint: string;
  updatedAt: string;
}

export interface SecretEntry {
  hint: string;
  updatedAt: string;
}

export interface CorruptionRecovery {
  backupPath: string;
  recoveredAt: string;
}

export interface SecretsAvailability {
  available: boolean;
  filePath: string;
  corruptionRecovery: CorruptionRecovery | null;
}

function bridge() {
  if (!window.tradingAgentsLab?.secrets) {
    throw new Error('secrets bridge not available — preload not loaded');
  }
  return window.tradingAgentsLab.secrets;
}

export function getAvailability(): Promise<SecretsAvailability> {
  return bridge().availability();
}

export function setSecret(key: string, value: string): Promise<SecretEntry> {
  return bridge().set(key, value);
}

/**
 * Read a saved setting. Only non-secret settings answer (the local model's
 * address and name); credentials are write-only from this page and reach
 * the engine from the main process. Use `hasSecret` to know whether one is
 * saved.
 */
export function getSecret(key: string): Promise<string | null> {
  return bridge().get(key);
}

/** Whether a credential is saved, from the listing (no value is read). */
export async function hasSecret(key: string): Promise<boolean> {
  return (await bridge().list()).some((e) => e.key === key);
}

/** Whether every one of these credentials is saved. */
export async function hasSecrets(keys: string[]): Promise<boolean> {
  const saved = new Set((await bridge().list()).map((e) => e.key));
  return keys.every((k) => saved.has(k));
}

export function listSecrets(): Promise<SecretListing[]> {
  return bridge().list();
}

export function deleteSecret(key: string): Promise<boolean> {
  return bridge().delete(key);
}

export function onSecretsRecovered(
  handler: (info: CorruptionRecovery) => void,
): () => void {
  return bridge().onRecovered(handler);
}
