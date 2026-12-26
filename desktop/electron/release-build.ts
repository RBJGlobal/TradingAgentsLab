// Whether this main-process bundle came from a release build.
//
// `TAL_RELEASE_BUILD=1 vite build` (npm run build:release, which every
// electron-builder script uses) bakes the value in as a constant, so it
// cannot change after the build. Code that decides between development and
// packaged behaviour uses `isPackagedApp()` below, never `app.isPackaged`
// alone: Electron derives `isPackaged` from the executable's name, which is
// not something the build controls.

import { app } from 'electron';

declare const __TAL_RELEASE_BUILD__: boolean | undefined;

export function isReleaseBuild(): boolean {
  return typeof __TAL_RELEASE_BUILD__ !== 'undefined' && __TAL_RELEASE_BUILD__ === true;
}

/** True for a release build and for any app Electron reports as packaged. */
export function isPackagedApp(): boolean {
  return isReleaseBuild() || app.isPackaged;
}
