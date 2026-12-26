// Before a packaged engine starts, the app bundle's code signature is
// checked: the bundle must be sealed and signed with the Developer ID
// certificate of the team the build was made for, under our bundle
// identifier. The seal covers every file under Contents/Resources/engine,
// so the engine that starts, and receives the saved credentials, is the one
// that was signed. Any failure (an invalid seal, another signer, a missing
// codesign, a timeout) means no engine.
//
// The team is baked in at build time (TAL_SIGNING_TEAM for
// `npm run build:release`, checked against the signing identity by
// build/sign.cjs). A build from source with no signing team skips the check,
// so contributors and forks can run what they build; the asar integrity fuse
// seals the baked value in a signed build.

import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';

export const APP_BUNDLE_ID = 'ai.tradingagentslab.desktop';
declare const __TAL_SIGNING_TEAM__: string | undefined;

/** The team this build was signed for, or '' for a build from source. */
export function expectedTeam(): string {
  const t = typeof __TAL_SIGNING_TEAM__ !== 'undefined' ? __TAL_SIGNING_TEAM__ : '';
  return /^[A-Z0-9]{10}$/.test(t) ? t : '';
}

/** The message every failed check carries; the app shows the user a plain
 * explanation when it sees it (main.ts). */
export const SIGNATURE_FAILED = 'engine: the app signature check failed';
export const CODESIGN = '/usr/bin/codesign';
const VERIFY_TIMEOUT_MS = 30_000;

export function signatureRequirement(bundleId = APP_BUNDLE_ID, teamId = expectedTeam()): string {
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
  deps: { run?: Runner; realpath?: (p: string) => string; team?: string } = {},
): Promise<{ bundle: string; engineDir: string; engineCmd: string }> {
  const bundle = appBundleOf(execPath, deps.realpath);
  if (!bundle) return Promise.reject(new Error('engine: app bundle not found'));
  const engineDir = path.join(bundle, 'Contents', 'Resources', 'engine');
  const engine = { bundle, engineDir, engineCmd: path.join(engineDir, 'tal-engine') };
  const team = deps.team ?? expectedTeam();
  if (!team) {
    process.stderr.write('[engine] build from source (no signing team): signature check skipped\n');
    return Promise.resolve(engine);
  }
  const run = deps.run ?? defaultRunner;
  return new Promise((resolve, reject) => {
    try {
      run(
        CODESIGN,
        ['--verify', '--strict', `-R=${signatureRequirement(APP_BUNDLE_ID, team)}`, bundle],
        { timeout: VERIFY_TIMEOUT_MS },
        (err) => {
          if (err) {
            reject(new Error(SIGNATURE_FAILED));
            return;
          }
          resolve(engine);
        },
      );
    } catch {
      reject(new Error(SIGNATURE_FAILED));
    }
  });
}
