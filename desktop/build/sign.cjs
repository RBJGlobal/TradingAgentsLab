// electron-builder `mac.sign` hook. It signs exactly as electron-builder
// would (same options, @electron/osx-sign), with one change: files under
// Contents/Resources/engine/ (the frozen Python engine) get
// entitlements.engine.plist, and everything else keeps the app's own
// entitlements. Every file is signed with the same identity, so library
// validation holds in both. After signing, the app's team must match the
// team baked into the main process (TAL_SIGNING_TEAM), or packaging stops.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ENGINE_ENTITLEMENTS = path.join(__dirname, 'entitlements.engine.plist');

function isEngineFile(appPath, filePath) {
  const engineDir = path.join(appPath, 'Contents', 'Resources', 'engine') + path.sep;
  return filePath.startsWith(engineDir);
}

function withEngineEntitlements(opts) {
  const base = opts.optionsForFile;
  return {
    ...opts,
    optionsForFile: (filePath) => {
      const o = base ? base(filePath) : {};
      return isEngineFile(opts.app, filePath) ? { ...o, entitlements: ENGINE_ENTITLEMENTS } : o;
    },
  };
}

/** The team baked into the main process ("team XXXXXXXXXX" in the release
 * marker, see vite.config.ts), or '' when none was given. */
function bakedTeam(markerPath = path.join(__dirname, '..', 'dist-electron', 'release-build.txt')) {
  const m = /team ([A-Z0-9]{10})\b/.exec(fs.readFileSync(markerPath, 'utf8'));
  return m ? m[1] : '';
}

/** The app's signing team must be the one baked in, or the signed app could
 * never start its engine (electron/engine-integrity.ts). */
function checkTeam(baked, signedTeam) {
  if (baked !== signedTeam) {
    throw new Error(
      `This build expects signing team "${baked || 'none'}" but is signed by "${signedTeam}". ` +
        `Set TAL_SIGNING_TEAM=${signedTeam} for npm run build:release, then package again.`,
    );
  }
}

/** The main.js inside the signed app must carry the same team, so a build
 * that skipped the check can never pass signing with a real certificate. */
function checkShippedTeam(mainJs, baked) {
  if (baked && !new RegExp(`\\b${baked}\\b`).test(mainJs)) {
    throw new Error(`The packaged main.js does not contain signing team "${baked}". Run npm run build:release again.`);
  }
}

function shippedMain(app) {
  const asar = require('@electron/asar');
  return asar.extractFile(path.join(app, 'Contents', 'Resources', 'app.asar'), 'dist-electron/main.js').toString('utf8');
}

/** The TeamIdentifier of the signed app (codesign -dv prints to stderr). */
function signedTeamOf(app) {
  const res = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', app], { encoding: 'utf8' });
  return (/^TeamIdentifier=([A-Z0-9]{10})$/m.exec(String(res.stderr || '')) || [])[1] || '';
}

const FUSE_MARKER = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
// In order: run as Node 0, cookie encryption 1, NODE_OPTIONS 0, inspect
// switches 0, asar integrity 1, only the asar 1, browser V8 snapshot 0,
// file protocol privileges 1, wasm trap handlers 1 (Electron's default).
const EXPECTED_FUSES = '010011011';

/** Every fuse in the Electron binary, including ones @electron/fuses has no name for. */
function fuseWire(binary) {
  const at = binary.indexOf(FUSE_MARKER);
  if (at < 0 || binary.indexOf(FUSE_MARKER, at + 1) >= 0) throw new Error('Cannot read the Electron fuses.');
  const start = at + FUSE_MARKER.length;
  return binary.subarray(start + 2, start + 2 + binary[start + 1]).toString('latin1');
}

function checkFuses(wire) {
  if (wire !== EXPECTED_FUSES) {
    throw new Error(`The Electron fuses are ${wire}, expected ${EXPECTED_FUSES}. A new Electron may have added one: review it first.`);
  }
}

function shippedFuses(app) {
  return fuseWire(fs.readFileSync(path.join(
    app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework')));
}

module.exports = async function sign(opts) {
  const { signAsync } = await import('@electron/osx-sign');
  await signAsync(withEngineEntitlements(opts));
  const baked = bakedTeam();
  checkTeam(baked, signedTeamOf(opts.app));
  checkShippedTeam(shippedMain(opts.app), baked);
  checkFuses(shippedFuses(opts.app));
};
module.exports.withEngineEntitlements = withEngineEntitlements;
module.exports.checkTeam = checkTeam;
module.exports.fuseWire = fuseWire;
module.exports.checkFuses = checkFuses;
module.exports.bakedTeam = bakedTeam;
module.exports.checkShippedTeam = checkShippedTeam;
