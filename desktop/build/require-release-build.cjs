// electron-builder beforePack hook: package only a release build of the
// main process (npm run build:release; see electron/release-build.ts and
// vite.config.ts). A packaged app then behaves as one whatever its
// executable is called. The marker must name the main.js being packaged.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function requireReleaseBuild() {
  const dir = path.join(__dirname, '..', 'dist-electron');
  const marker = path.join(dir, 'release-build.txt');
  const fail = () => {
    throw new Error('Not a release build: run `npm run build:release` before packaging.');
  };
  if (!fs.existsSync(marker)) fail();
  const m = /main\.js ([0-9a-f]{64})/.exec(fs.readFileSync(marker, 'utf8'));
  if (!m) fail();
  const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'main.js'))).digest('hex');
  if (hash !== m[1]) fail();
};
