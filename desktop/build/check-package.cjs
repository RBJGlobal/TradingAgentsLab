// electron-builder afterPack hook: the package holds the app and nothing
// else. It stops on a file the app does not need, on a test file, and on
// working notes left in the app's own text.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ALLOWED = [
  /^\/package\.json$/,
  /^\/build\/icon\.(icns|png)$/,
  /^\/dist\/index\.html$/,
  /^\/dist\/assets\/[\w.-]+\.(js|css|woff2?|png|svg|jpg|webp)$/,
  /^\/dist-electron\/[\w.-]+\.(js|mjs)$/,
  /^\/dist-electron\/release-build\.txt$/,
];
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|(^|\/)(test_[^/]*|[^/]*_test|conftest)\.pyc?$|\.(test|spec)\.[cm]?[jt]sx?$/;

const NOTES = /\b(founder|advisor|backlog|worklog|handover|claudelink)\b/gi;
// Text the app shows on purpose.
const SHOWN = [/not a registered investment advisor/gi, /connect with the founder/gi];

function unexpectedFiles(asarFiles) {
  return asarFiles.filter((f) => !ALLOWED.some((re) => re.test(f)));
}

function testFiles(files) {
  return files.filter((f) => TEST_FILE.test(f));
}

function notesIn(text) {
  let t = text;
  for (const re of SHOWN) t = t.replace(re, '');
  return [...t.matchAll(NOTES)].map((m) => t.slice(Math.max(0, m.index - 30), m.index + 40));
}

function walk(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [path.relative(base, p)];
  });
}

exports.default = async function checkPackage(context) {
  const asar = require('@electron/asar');
  const resources = path.join(
    context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources');
  const archive = path.join(resources, 'app.asar');
  const files = asar.listPackage(archive).filter((f) => !asar.statFile(archive, f.slice(1)).files);
  const problems = [
    ...unexpectedFiles(files).map((f) => `unexpected file ${f}`),
    ...testFiles(files).map((f) => `test file ${f}`),
    ...testFiles(walk(path.join(resources, 'engine'))).map((f) => `test file engine/${f}`),
  ];
  for (const f of files.filter((x) => /\.(js|mjs|css|html|json|txt)$/.test(x))) {
    for (const n of notesIn(asar.extractFile(archive, f.slice(1)).toString('utf8'))) problems.push(`note in ${f}: ${n}`);
  }
  if (problems.length) throw new Error(`The package holds things it should not:\n  ${problems.slice(0, 20).join('\n  ')}`);
};
exports.unexpectedFiles = unexpectedFiles;
exports.testFiles = testFiles;
exports.notesIn = notesIn;
