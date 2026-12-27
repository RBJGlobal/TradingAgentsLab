// A packaged build starts only without command-line switches. Finder, the
// Dock and the updater launch it with none (macOS may add -psn_ and Cocoa
// -NS/-Apple preference arguments, which are allowed), so any other switch
// means someone started it by hand; development and debugging switches are refused this
// way whatever their name. The Node inspector switches are also turned off
// at the binary level by the EnableNodeCliInspectArguments fuse
// (electron-builder.yml). Development builds are not affected (`npm run dev`
// attaches DevTools with switches).

// Named so Chromium's own parsed command line can be asked about them too
// (it also reads switches from places other than argv).
const NAMED = [
  '--remote-debugging-port',
  '--remote-debugging-pipe',
  '--remote-debugging-address',
  '--remote-allow-origins',
  '--inspect',
  '--inspect-brk',
  '--inspect-port',
  '--inspect-publish-uid',
  '--debug',
  '--debug-brk',
  '--renderer-cmd-prefix',
  '--utility-cmd-prefix',
  '--gpu-launcher',
  '--browser-subprocess-path',
  '--log-net-log',
  '--ssl-key-log-file',
  '--js-flags',
  '--no-sandbox',
  '--disable-web-security',
  '--ignore-certificate-errors',
];

/** Arguments macOS itself may add: the old process serial number and
 * Cocoa user defaults (-NS..., -Apple..., e.g. -AppleLanguages). These set
 * preferences only; they cannot load code. */
function isSystemArgument(arg: string): boolean {
  return arg.startsWith('-psn_') || /^-(NS|Apple)[A-Za-z]/.test(arg);
}

/** The first switch found, or null. Every argument after the executable
 * that starts with "-" (after Chromium's whitespace trimming) counts.
 * `hasSwitch`, when given, is Chromium's own parsed view
 * (app.commandLine.hasSwitch) and is asked about every named switch. */
export function debugSwitchIn(
  argv: readonly string[],
  hasSwitch?: (name: string) => boolean,
): string | null {
  for (const raw of argv.slice(1)) {
    if (typeof raw !== 'string') continue;
    const arg = raw.trim();
    if (!arg.startsWith('-') || isSystemArgument(arg)) continue;
    return ('--' + arg.replace(/^-+/, '')).split('=')[0].trim().toLowerCase();
  }
  if (hasSwitch) {
    for (const name of NAMED) {
      try {
        if (hasSwitch(name.slice(2))) return name;
      } catch {
        // A failing lookup is not a reason to start.
        return name;
      }
    }
  }
  return null;
}

/** Environment variables a packaged build does not start with. Node acts on
 * these before the app's first line, and the app needs none of them. */
const LAUNCH_VARIABLES = [
  'NODE_COMPILE_CACHE',
  'NODE_COMPILE_CACHE_PORTABLE',
  'NODE_USE_ENV_PROXY',
  'NODE_USE_SYSTEM_CA',
  'NODE_DEBUG',
] as const;

/** The first of those variables set to any non-empty text, or null. */
export function launchVariableIn(env: Readonly<Record<string, string | undefined>>): string | null {
  return LAUNCH_VARIABLES.find((name) => Boolean(env[name])) ?? null;
}

/** The refused switch as safe display text: letters, digits and dashes only. */
export function switchLabel(name: string): string {
  const label = name.replace(/[^A-Za-z0-9-]/g, '').slice(0, 48);
  // A one-letter option is written with one dash.
  return (/^--[A-Za-z0-9]$/.test(label) ? label.slice(1) : label) || 'an option';
}

type Spawn = (cmd: string, args: string[], opts: { detached: boolean; stdio: 'ignore' }) => { unref: () => void };

/** Tell the user why the app closed, without keeping it running: a separate
 * osascript process shows the alert after this process has exited. */
function showRefusal(appName: string, message: string, spawn: Spawn): void {
  try {
    spawn(
      '/usr/bin/osascript',
      ['-e', 'on run argv', '-e', 'display alert (item 1 of argv) message (item 2 of argv) as critical', '-e', 'end run',
        `${appName} did not start`, message],
      { detached: true, stdio: 'ignore' },
    ).unref();
  } catch {
    // The app still refuses to start; only the explanation is missing.
  }
}

export function explainRefusal(appName: string, name: string, spawn: Spawn): void {
  showRefusal(
    appName,
    `It was opened with the command-line option ${switchLabel(name)}, which this app does not accept. ` +
      'Open it from the Applications folder or the Dock.',
    spawn,
  );
}

/** `name` is always one of LAUNCH_VARIABLES, so it is shown as it is. */
export function explainVariableRefusal(appName: string, name: string, spawn: Spawn): void {
  showRefusal(
    appName,
    `The environment variable ${name} is set, and this app does not start with it. ` +
      'Remove it, then open the app from the Applications folder or the Dock.',
    spawn,
  );
}
