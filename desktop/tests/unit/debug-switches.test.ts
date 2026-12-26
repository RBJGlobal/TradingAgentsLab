import { describe, expect, it, vi } from 'vitest';
import { debugSwitchIn, explainRefusal, switchLabel } from '../../electron/debug-switches';

describe('debugSwitchIn', () => {
  it('finds the Chromium and Node debugging switches in any spelling', () => {
    for (const a of [
      '--remote-debugging-port=9222', '--remote-debugging-pipe', '-remote-debugging-port=1',
      '--inspect', '--inspect=9229', '--inspect-brk', '--INSPECT-BRK=0', '--inspect-port=1',
      '--remote-allow-origins=*',
    ]) {
      expect(debugSwitchIn(['/app/Trading Agents Lab', a]), a).not.toBeNull();
    }
  });

  it('lets ordinary launches through', () => {
    expect(debugSwitchIn(['/app/Trading Agents Lab'])).toBeNull();
    expect(debugSwitchIn(['/app/x', '-psn_0_12345', 'inspect', '/Users/me/file.txt'])).toBeNull();
    // The executable path itself is never read as a switch.
    expect(debugSwitchIn(['--looks-like-a-switch'])).toBeNull();
  });

  it('refuses any other switch, named or not', () => {
    for (const a of [
      '--browser-subprocess-path=/tmp/x', '--log-net-log=/tmp/n.json', '--ssl-key-log-file=/tmp/k',
      '--js-flags=--allow-natives-syntax', '--no-sandbox', '--disable-web-security',
      '--ignore-certificate-errors', '--some-future-switch', '-x', ' --user-data-dir=/tmp/u',
    ]) {
      expect(debugSwitchIn(['/app/x', a]), a).not.toBeNull();
    }
  });

  it('sees switches with surrounding whitespace and the launcher prefixes', () => {
    for (const a of [
      ' --remote-debugging-port=9222', '\t--inspect', '--remote-debugging-port =1',
      '--renderer-cmd-prefix=/tmp/x', '--utility-cmd-prefix=x', '--gpu-launcher=x',
    ]) {
      expect(debugSwitchIn(['/app/Trading Agents Lab', a]), JSON.stringify(a)).not.toBeNull();
    }
  });

  it("also asks Chromium's parsed command line", () => {
    const seen = new Set(['remote-debugging-port']);
    expect(debugSwitchIn(['/app/x'], (n) => seen.has(n))).toBe('--remote-debugging-port');
    expect(debugSwitchIn(['/app/x'], () => false)).toBeNull();
    expect(debugSwitchIn(['/app/x'], () => { throw new Error('x'); })).not.toBeNull();
  });
});

describe('system arguments and the refusal message', () => {
  it('allows Cocoa preference arguments but not look-alikes', () => {
    expect(debugSwitchIn(['/app/x', '-AppleLanguages', '(en)', '-NSQuitAlwaysKeepsWindows', 'NO', '-ApplePersistenceIgnoreState', 'YES'])).toBeNull();
    expect(debugSwitchIn(['/app/x', '-NS'])).not.toBeNull();
    expect(debugSwitchIn(['/app/x', '--NSfoo'])).not.toBeNull();
    expect(debugSwitchIn(['/app/x', '-nsfoo'])).not.toBeNull();
  });

  it('shows only a sanitized option name, through osascript arguments', () => {
    expect(switchLabel('--js-flags"; do shell script "x')).toBe('--js-flagsdoshellscriptx');
    expect(switchLabel('--e')).toBe('-e');
    const spawn = vi.fn(() => ({ unref: vi.fn() }));
    explainRefusal('Test App', '--inspect', spawn);
    const [cmd, args, opts] = spawn.mock.calls[0] as unknown as [string, string[], object];
    expect(cmd).toBe('/usr/bin/osascript');
    expect(args.slice(-2)[0]).toBe('Test App did not start');
    expect(args.slice(-1)[0]).toContain('--inspect,');
    expect(opts).toEqual({ detached: true, stdio: 'ignore' });
  });

  it('a failing spawn does not throw', () => {
    expect(() => explainRefusal('A', '--x', () => { throw new Error('no'); })).not.toThrow();
  });
});

