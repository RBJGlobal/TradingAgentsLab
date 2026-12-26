import { isPackagedApp } from './release-build';

/**
 * URL of the Vite dev server, or undefined when there is none.
 *
 * vite-plugin-electron sets VITE_DEV_SERVER_URL for `npm run dev`. It is a
 * development setting only, so a packaged app always loads its bundled UI
 * and never reads the variable. Read it through this function, not from
 * process.env directly.
 */
export function getDevServerUrl(): string | undefined {
  if (isPackagedApp()) return undefined;
  return process.env['VITE_DEV_SERVER_URL'] || undefined;
}
