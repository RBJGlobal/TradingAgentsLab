// Window, IPC and permission guards for the main window.
//
// The renderer holds the bridge to the main process (preload), so the only
// page that may ever run in it is the app's own UI: the bundled index.html
// in a packaged app, or the Vite dev server in development. Everything here
// enforces that one rule from a different side:
//
// - navigation:  the window never leaves the app's page (links, a dropped
//                URL or file, redirects, sub-frames);
// - IPC:         main answers only messages sent by the app's own main frame;
// - permissions: every web permission is refused, except writing to the
//                clipboard from the app's own page (Copy as Markdown).
import { pathToFileURL } from 'node:url';
import type { Session, WebContents } from 'electron';

export type TrustedUrlCheck = (url: string | undefined | null) => boolean;

/**
 * Build the "is this the app's own page?" check.
 *
 * Packaged: the exact file URL of the bundled index.html (any hash or query,
 * since the router uses the hash). Development: the dev server's origin.
 */
export function makeTrustedUrlCheck(opts: {
  devServerUrl?: string;
  rendererIndexPath: string;
}): TrustedUrlCheck {
  if (opts.devServerUrl) {
    let origin: string;
    try {
      origin = new URL(opts.devServerUrl).origin;
    } catch {
      return () => false;
    }
    return (url) => {
      if (!url) return false;
      try {
        return new URL(url).origin === origin;
      } catch {
        return false;
      }
    };
  }
  const indexHref = pathToFileURL(opts.rendererIndexPath).href;
  return (url) => {
    if (!url) return false;
    try {
      const u = new URL(url);
      if (u.protocol !== 'file:') return false;
      u.hash = '';
      u.search = '';
      return u.href === indexHref;
    } catch {
      return false;
    }
  };
}

// Minimal structural types so this module can be unit-tested without Electron.
type NavEvent = { preventDefault: () => void; url?: string };
type FrameLike = { url?: string; parent?: unknown } | null | undefined;
type IpcEventLike = { senderFrame?: FrameLike };

/** Block every navigation, redirect and webview that is not the app's page. */
export function guardNavigation(wc: WebContents, isTrusted: TrustedUrlCheck): void {
  // Electron's `on` is overloaded per event name; one loose signature here.
  const on = wc.on.bind(wc) as unknown as (e: string, l: (...a: any[]) => void) => void;
  const block = (event: NavEvent, url?: string) => {
    const target = url ?? event.url;
    if (!isTrusted(target)) event.preventDefault();
  };
  on('will-navigate', (event: NavEvent, url?: string) => block(event, url));
  on('will-frame-navigate', (event: NavEvent) => block(event));
  on('will-redirect', (event: NavEvent, url?: string) => block(event, url));
  on('will-attach-webview', (event: NavEvent) => event.preventDefault());
}

/** The one permission the UI needs; everything else is refused. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write']);

export function guardPermissions(session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>, isTrusted: TrustedUrlCheck): void {
  session.setPermissionRequestHandler((_wc, permission, cb, details) => {
    cb(ALLOWED_PERMISSIONS.has(permission) && isTrusted(details?.requestingUrl));
  });
  session.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    if (!ALLOWED_PERMISSIONS.has(permission)) return false;
    return isTrusted(details?.requestingUrl ?? requestingOrigin);
  });
}

/** True when an IPC message comes from the app's own top-level page. */
export function isTrustedSender(event: IpcEventLike | undefined, isTrusted: TrustedUrlCheck): boolean {
  const frame = event?.senderFrame;
  if (!frame) return false;
  // Sub-frames never get the bridge's authority, even on a trusted URL.
  if (frame.parent) return false;
  return isTrusted(frame.url);
}

type IpcMainLike = {
  handle: (channel: string, listener: (event: any, ...args: any[]) => any) => void;
  on: (channel: string, listener: (event: any, ...args: any[]) => void) => unknown;
};

/**
 * `handle`/`on` that drop messages from any sender that is not the app's
 * own page. A refused `handle` rejects (the caller sees an error), a refused
 * `on` is ignored.
 */
export function createGuardedIpc(ipc: IpcMainLike, isTrusted: () => TrustedUrlCheck) {
  return {
    handle(channel: string, listener: (event: any, ...args: any[]) => any): void {
      ipc.handle(channel, (event, ...args) => {
        if (!isTrustedSender(event, isTrusted())) {
          throw new Error(`ipc: refused ${channel} from an untrusted sender`);
        }
        return listener(event, ...args);
      });
    },
    on(channel: string, listener: (event: any, ...args: any[]) => void): void {
      ipc.on(channel, (event, ...args) => {
        if (!isTrustedSender(event, isTrusted())) return;
        listener(event, ...args);
      });
    },
  };
}
