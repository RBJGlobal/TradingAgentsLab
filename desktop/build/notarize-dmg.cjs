// electron-builder afterAllArtifactBuild hook: notarize the signed DMG and
// attach the ticket, so it opens cleanly offline too. The update feed does
// not list the DMG (dmg.writeUpdateInfo), so changing it here is safe.
// Skipped when no notary credentials are given, as for local test packages.
'use strict';
const { spawnSync } = require('node:child_process');

function credentials(env) {
  if (env.APPLE_KEYCHAIN_PROFILE) return { keychainProfile: env.APPLE_KEYCHAIN_PROFILE };
  if (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID) {
    return { appleId: env.APPLE_ID, appleIdPassword: env.APPLE_APP_SPECIFIC_PASSWORD, teamId: env.APPLE_TEAM_ID };
  }
  return null;
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed: ${r.stderr || r.stdout}`);
}

exports.default = async function notarizeDmg(result) {
  const creds = credentials(process.env);
  for (const dmg of result.artifactPaths.filter((p) => p.endsWith('.dmg'))) {
    if (!creds) {
      console.log(`  - DMG not notarized (no notary credentials): ${dmg}`);
      continue;
    }
    run('/usr/bin/codesign', ['--verify', '--strict', dmg]);
    const { notarize } = require('@electron/notarize');
    await notarize({ appPath: dmg, ...creds });
    run('/usr/bin/xcrun', ['stapler', 'validate', dmg]);
    console.log(`  - DMG notarized and stapled: ${dmg}`);
  }
  return [];
};
exports.credentials = credentials;
