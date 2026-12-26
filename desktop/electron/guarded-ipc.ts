// The IPC registration every main-process module uses. Messages from any
// sender other than the app's own page are refused (see security.ts).
// main.ts installs the trusted-page check at startup; until then nothing is
// trusted.
import { ipcMain } from 'electron';
import { createGuardedIpc, type TrustedUrlCheck } from './security';

let trusted: TrustedUrlCheck = () => false;

export function setTrustedUrlCheck(check: TrustedUrlCheck): void {
  trusted = check;
}

export function getTrustedUrlCheck(): TrustedUrlCheck {
  return trusted;
}

export const ipc = createGuardedIpc(ipcMain, () => trusted);
