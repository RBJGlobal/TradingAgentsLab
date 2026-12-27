// The first module main.ts loads: a packaged build stops here when it was
// started with a command-line switch or an environment variable it does not
// accept (see debug-switches.ts). It runs when it is imported, before the code
// of every other module, so it imports only what the check needs.

import { app } from 'electron';
import { spawn } from 'node:child_process';
import {
  debugSwitchIn,
  explainRefusal,
  explainVariableRefusal,
  launchVariableIn,
  switchLabel,
} from './debug-switches';
import { isPackagedApp } from './release-build';

const APP_NAME = 'Trading Agents Lab';

if (isPackagedApp()) {
  const variable = launchVariableIn(process.env);
  const option = variable ? null : debugSwitchIn(process.argv, (n) => app.commandLine.hasSwitch(n));
  if (variable) {
    process.stderr.write(`[startup] refused environment variable ${variable}\n`);
    explainVariableRefusal(APP_NAME, variable, spawn);
  } else if (option) {
    process.stderr.write(`[startup] refused command-line option ${switchLabel(option)}\n`);
    explainRefusal(APP_NAME, option, spawn);
  }
  if (variable || option) {
    app.exit(1);
    process.exit(1);
  }
}
