// The packaged engine starts with only ordinary system variables.
import { describe, expect, it } from 'vitest';
import { engineSpawnEnv } from '../../electron/engine-env';

const parent = {
  HOME: '/Users/u', PATH: '/usr/bin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8',
  HTTPS_PROXY: 'http://proxy:8080', SSL_CERT_FILE: '/etc/ca.pem', SSL_CERT_DIR: '/etc/certs',
  REQUESTS_CA_BUNDLE: '/tmp/their-ca.pem', CURL_CA_BUNDLE: '/tmp/their-ca.pem',
  TAL_ENGINE_TOKEN: 'chosen-by-someone-else', TAL_ENGINE_PORT: '4444',
  TAL_SESSIONS_DB: '/tmp/other.db', PYTHONPATH: '/tmp/evil', PYTHONSTARTUP: '/tmp/x.py',
  DYLD_INSERT_LIBRARIES: '/tmp/x.dylib', NODE_OPTIONS: '--require /tmp/x.js',
  ELECTRON_RUN_AS_NODE: '1', OPENAI_API_KEY: 'sk-from-shell',
};

describe('engineSpawnEnv', () => {
  it('packaged: passes system, locale and proxy variables only (no certificate stores)', () => {
    const env = engineSpawnEnv(parent, { packaged: true, set: { TAL_SESSIONS_DB: '/real.db', TAL_ENGINE_PIDFILE: '/p' } });
    expect(env).toEqual({
      HOME: '/Users/u', PATH: '/usr/bin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8',
      HTTPS_PROXY: 'http://proxy:8080',
      TAL_SESSIONS_DB: '/real.db', TAL_ENGINE_PIDFILE: '/p',
    });
  });

  it('development: passes the parent environment through', () => {
    const env = engineSpawnEnv(parent, { packaged: false, set: { TAL_ENGINE_PIDFILE: '/p' } });
    expect(env.TAL_ENGINE_TOKEN).toBe('chosen-by-someone-else');
    expect(env.TAL_ENGINE_PIDFILE).toBe('/p');
  });
});
