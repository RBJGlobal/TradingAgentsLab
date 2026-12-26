import { describe, expect, it } from 'vitest';
import { debugSwitchIn } from '../../electron/debug-switches';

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
