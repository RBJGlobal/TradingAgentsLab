// The environment the engine process starts with.
//
// Development passes the parent environment through (developers rely on
// TAL_ENGINE_LOG_LEVEL, a venv, proxies and so on). A packaged app passes
// only the variables an ordinary network client needs, so nothing set in
// the user's environment can choose the engine's token or port, change how
// the frozen Python starts, or load code into it.

/** Exact names passed through in a packaged app. */
const PASS_EXACT = new Set([
  'HOME',
  'PATH',
  'TMPDIR',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'TZ',
  // Corporate networks: proxies. The engine verifies TLS against its
  // bundled certifi store only, so certificate-store variables
  // (SSL_CERT_FILE, SSL_CERT_DIR, REQUESTS_CA_BUNDLE, CURL_CA_BUNDLE) are not
  // passed. A custom corporate CA is not supported in packaged builds yet.
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
]);

function passes(name: string): boolean {
  return PASS_EXACT.has(name) || name.startsWith('LC_');
}

export function engineSpawnEnv(
  parent: NodeJS.ProcessEnv,
  opts: { packaged: boolean; set: Record<string, string> },
): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {};
  if (opts.packaged) {
    for (const [k, v] of Object.entries(parent)) {
      if (v !== undefined && passes(k)) base[k] = v;
    }
  } else {
    Object.assign(base, parent);
  }
  return { ...base, ...opts.set };
}
