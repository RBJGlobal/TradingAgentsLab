// Before a packaged engine starts, the app bundle's code signature is
// checked: the bundle must be sealed and signed with our team's
// Developer ID certificate under our bundle identifier. The seal covers every file under
// Contents/Resources/engine, so the engine that starts, and receives the
// saved credentials, is the one that was signed. Any failure (an invalid
// seal, another signer, a missing codesign, a timeout) means no engine.

import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';

export const APP_BUNDLE_ID = 'ai.tradingagentslab.desktop';
export const TEAM_ID = '6KR5F3225N';
export const CODESIGN = '/usr/bin/codesign';
const VERIFY_TIMEOUT_MS = 30_000;

export function signatureRequirement(bundleId = APP_BUNDLE_ID, teamId = TEAM_ID): string {
  // The leaf field marks a Developer ID Application certificate, so a
  // development or App Store certificate of the same team does not satisfy it.
  return (
    `identifier "${bundleId}" and anchor apple generic and ` +
    `certificate leaf[field.1.2.840.113635.100.6.1.13] exists and ` +
    `certificate leaf[subject.OU] = "${teamId}"`
  );
}

/** The .app bundle that holds the running executable (symlinks resolved),
 * or null when the executable is not at <bundle>.app/Contents/MacOS/<name>. */
export function appBundleOf(execPath: string, realpath: (p: string) => string = realpathSync): string | null {
  let exe: string;
  try {
    exe = realpath(execPath);
  } catch {
    return null;
  }
  const macos = path.dirname(exe);
  const contents = path.dirname(macos);
  const bundle = path.dirname(contents);
  if (path.basename(macos) !== 'MacOS' || path.basename(contents) !== 'Contents') return null;
  if (!bundle.endsWith('.app')) return null;
  return bundle;
}

type Runner = (
  file: string,
  args: string[],
  opts: { timeout: number },
  cb: (err: Error | null) => void,
) => void;

const defaultRunner: Runner = (file, args, opts, cb) => {
  execFile(file, args, { timeout: opts.timeout, windowsHide: true }, (err) => cb(err));
};

/** Resolves with the verified engine executable path, rejects otherwise. */
export function verifiedEngine(
  execPath: string,
  deps: { run?: Runner; realpath?: (p: string) => string } = {},
): Promise<{ bundle: string; engineDir: string; engineCmd: string }> {
  const bundle = appBundleOf(execPath, deps.realpath);
  if (!bundle) return Promise.reject(new Error('engine: app bundle not found'));
  const run = deps.run ?? defaultRunner;
  return new Promise((resolve, reject) => {
    try {
      run(
        CODESIGN,
        ['--verify', '--strict', `-R=${signatureRequirement()}`, bundle],
        { timeout: VERIFY_TIMEOUT_MS },
        (err) => {
          if (err) {
            reject(new Error('engine: the app signature check failed'));
            return;
          }
          const engineDir = path.join(bundle, 'Contents', 'Resources', 'engine');
          resolve({ bundle, engineDir, engineCmd: path.join(engineDir, 'tal-engine') });
        },
      );
    } catch {
      reject(new Error('engine: the app signature check failed'));
    }
  });
}
