import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron/simple';

// Single source of truth for the displayed version: package.json, baked in
// at build time. The footer/About previously hardcoded the version string and
// shipped stale after a bump (founder caught it on the v1.1.0 OTA test).
const pkgVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;

// Release builds (npm run build:release, used by every packaging script) bake
// TAL_RELEASE_BUILD=1 into the main process as a constant (electron/release-
// build.ts) and leave a marker that the packaging step requires
// (build/require-release-build.cjs). Plain `npm run build`, used for
// development and the e2e tests, removes the marker.
const releaseBuild = process.env.TAL_RELEASE_BUILD === '1';
// The Apple team the release will be signed by (electron/engine-integrity.ts).
// Empty in a build from source; build/sign.cjs refuses to sign a build whose
// baked team does not match the signing certificate.
const signingTeam = releaseBuild && /^[A-Z0-9]{10}$/.test(process.env.TAL_SIGNING_TEAM ?? '')
  ? (process.env.TAL_SIGNING_TEAM as string)
  : '';
const RELEASE_MARKER = 'dist-electron/release-build.txt';
const releaseMarker = {
  name: 'tal-release-marker',
  // The marker names the exact main.js it belongs to (its SHA-256).
  writeBundle() {
    if (releaseBuild) {
      const hash = createHash('sha256').update(readFileSync('dist-electron/main.js')).digest('hex');
      writeFileSync(RELEASE_MARKER, `release build ${pkgVersion} main.js ${hash} team ${signingTeam || 'none'}\n`);
    } else {
      rmSync(RELEASE_MARKER, { force: true });
    }
  },
};

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkgVersion),
  },
  plugins: [
    react(),
    electron({
      main: {
        entry: 'electron/main.ts',
        vite: {
          define: {
            __TAL_RELEASE_BUILD__: JSON.stringify(releaseBuild),
            __TAL_SIGNING_TEAM__: JSON.stringify(signingTeam),
            // The sign-in callback listens on this Mac only, whatever the
            // environment says.
            'process.env.PI_OAUTH_CALLBACK_HOST': JSON.stringify('127.0.0.1'),
          },
          plugins: [releaseMarker],
        },
      },
      preload: {
        input: 'electron/preload.ts',
      },
      renderer: {},
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
  },
});
