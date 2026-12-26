// A packaged build starts only without command-line switches. Finder, the
// Dock and the updater launch it with none, so any switch means someone
// started it by hand; development and debugging switches are refused this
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

/** Arguments macOS itself may add (the old process serial number). */
function isSystemArgument(arg: string): boolean {
  return arg.startsWith('-psn_');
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
