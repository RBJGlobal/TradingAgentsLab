// electron-builder `mac.sign` hook. It signs exactly as electron-builder
// would (same options, @electron/osx-sign), with one change: files under
// Contents/Resources/engine/ (the frozen Python engine) get
// entitlements.engine.plist, and everything else keeps the app's own
// entitlements. Every file is signed with the same identity, so library
// validation holds in both.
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

module.exports = async function sign(opts) {
  const { signAsync } = await import('@electron/osx-sign');
  await signAsync(withEngineEntitlements(opts));
};
module.exports.withEngineEntitlements = withEngineEntitlements;
