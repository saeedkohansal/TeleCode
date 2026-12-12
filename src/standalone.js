import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSea } from 'node:sea';
import { loadConfig } from './config.js';
import { runSetup } from './setup.js';
import { runNativeSetup, showNativeMessage } from './native-setup.js';
import { openBrowser } from './browser.js';
import { resolveWebUrl } from './web.js';
import {
  closeControlPanel,
  focusControlPanel,
  startControlPanel,
} from './control-panel.js';

const flags = new Set(process.argv.slice(2));
const noOpen = flags.has('--no-open') || process.env.TELEGRAM_NO_BROWSER === '1';
const forceSetup = flags.has('--setup');
const KNOWN_FLAGS = new Set([
  '--help',
  '-h',
  '--version',
  '-v',
  '--setup',
  '--stop',
  '--no-open',
  '--reset',
]);
const unknownFlags = [...flags].filter((flag) => !KNOWN_FLAGS.has(flag));
function sourceVersion() {
  try {
    const packageFile = fileURLToPath(new URL('../package.json', import.meta.url));
    return JSON.parse(fs.readFileSync(packageFile, 'utf8')).version || 'dev';
  } catch {
    return 'dev';
  }
}
const VERSION =
  typeof __TELECODE_VERSION__ === 'string' ? __TELECODE_VERSION__ : sourceVersion();

function sourceRoot() {
  return path.resolve(fileURLToPath(new URL('../', import.meta.url)));
}

function executablePath() {
  try {
    return fs.realpathSync.native(process.execPath);
  } catch {
    return process.execPath;
  }
}

function exeFolder() {
  return path.dirname(executablePath());
}

/**
 * The executable keeps only its runtime data in a visible "TeleCode" folder
 * next to it: .env, .state, uploads and logs. The code itself stays inside the
 * executable. Source runs keep using the project folder. TELEGRAM_APP_ROOT
 * still overrides both.
 */
function initialAppRoot() {
  const override = process.env.TELEGRAM_APP_ROOT?.trim();
  if (override) return path.resolve(override);
  return isSea() ? path.join(exeFolder(), 'TeleCode') : sourceRoot();
}

function fallbackRoot() {
  return path.join(process.env.LOCALAPPDATA || os.homedir(), 'TeleCode');
}

/**
 * Picks the data folder without creating it. TeleCode creates the folder only
 * when it really writes something (setup save, state, logs), so opening the
 * app and cancelling setup leaves no empty folder behind.
 * A read-only exe folder falls back to LOCALAPPDATA.
 */
function usableRoot(root) {
  try {
    if (fs.existsSync(root)) {
      fs.accessSync(root, fs.constants.W_OK);
      return root;
    }
    fs.accessSync(path.dirname(root), fs.constants.W_OK);
    return root;
  } catch {
    const fallback = fallbackRoot();
    process.stderr.write(
      `Cannot write next to the executable (${root}); using ${fallback} instead.\n`,
    );
    return fallback;
  }
}

/**
 * Read-only modes (--help, --version, --stop) never create the app folder.
 * They still need to find an existing configuration, including the
 * LOCALAPPDATA fallback used when the exe folder is read-only.
 */
function existingRoot(root) {
  if (fs.existsSync(path.join(root, '.env'))) return root;
  const fallback = fallbackRoot();
  if (fallback !== root && fs.existsSync(path.join(fallback, '.env'))) return fallback;
  return root;
}

const noDataFolder =
  flags.has('--help') ||
  flags.has('-h') ||
  flags.has('--version') ||
  flags.has('-v') ||
  flags.has('--stop') ||
  unknownFlags.length > 0;
let appRoot = initialAppRoot();
// --help, --version and --stop must not create a data folder: --stop only
// reads an existing configuration. Every other mode needs a writable app root
// (or the LOCALAPPDATA fallback), but the folder itself stays uncreated until
// setup or the bridge writes its first file.
if (isSea()) appRoot = noDataFolder ? existingRoot(appRoot) : usableRoot(appRoot);

function activateRoot() {
  process.env.TELEGRAM_APP_ROOT = appRoot;
  process.title = 'TeleCode';
  try {
    process.chdir(appRoot);
  } catch {
    // Relative paths still resolve against TELEGRAM_APP_ROOT.
  }
}

activateRoot();

function printHelp() {
  process.stdout.write(
    [
      `TeleCode ${VERSION} - Telegram <-> OpenCode bridge`,
      '',
      'Usage:',
      '  TeleCode.exe             Start the bridge (first run: native setup)',
      '  TeleCode.exe --setup     Re-run the native setup dialog',
      '  TeleCode.exe --stop      Ask the running bridge to stop gracefully',
      '  TeleCode.exe --no-open   Do not open the web panel automatically',
      '  TeleCode.exe --version   Show the version',
      '  TeleCode.exe --help      Show this help',
      '',
      `Data folder: ${appRoot}`,
      '',
    ].join('\n'),
  );
}

function panelUrl(config) {
  if (!config?.webPort) return null;
  return resolveWebUrl(config.webHost, config.webPort);
}

/** Add the panel token only to the URL handed to the browser. */
function withPanelToken(url, token) {
  if (!url || !token) return url;
  const value = new URL(url);
  value.searchParams.set('token', token);
  return value.toString();
}

function runningPid(stateDir) {
  const candidates = [
    path.join(stateDir, 'bridge.lock'),
    path.join(stateDir, 'bridge.pid'),
  ];
  for (const file of candidates) {
    try {
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      const pid = Number(record?.pid);
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
      try {
        process.kill(pid, 0);
        return pid;
      } catch (error) {
        if (error.code === 'EPERM') return pid;
      }
    } catch {
      // Missing or stale file.
    }
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** A relaunched process waits for the previous pid so it never meets its lock. */
async function waitForPreviousExit(pid, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!alive(pid)) return true;
    await sleep(200);
  }
  return false;
}

/** --reset is used by the panel: delete configuration and runtime state. */
async function resetDataFolder() {
  const envFile = path.join(appRoot, '.env');
  const stateDir = path.join(appRoot, '.state');
  await fs.promises.rm(envFile, { force: true }).catch(() => {});
  await fs.promises.rm(stateDir, { recursive: true, force: true }).catch(() => {});
  // The portable app owns its folder, so a reset should also remove it when
  // nothing else is stored there. The next setup save recreates it, and any
  // user file keeps the folder alive. Never do this for a source checkout.
  if (!isSea()) return;
  // activateRoot() changes into the data folder; Windows refuses to remove a
  // directory that is still a process working directory.
  try {
    process.chdir(path.dirname(appRoot));
  } catch {
    try {
      process.chdir(exeFolder());
    } catch {
      // Keep whatever cwd is left; the rmdir below stays best-effort.
    }
  }
  try {
    const entries = await fs.promises.readdir(appRoot);
    if (entries.length === 0) await fs.promises.rmdir(appRoot);
  } catch {
    // The folder holds user files or cannot be removed; leave it in place.
  }
}

async function stopBridge() {
  if (!fs.existsSync(path.join(appRoot, '.env'))) {
    process.stdout.write('The bridge is not running (no configuration found).\n');
    return;
  }
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    process.stderr.write(`Cannot stop the bridge: ${error.message}\n`);
    process.exitCode = 1;
    return;
  }

  const pid = runningPid(config.stateDir);
  if (!pid) {
    process.stdout.write('The bridge is not running.\n');
    return;
  }

  const requestFile = path.join(config.stateDir, 'stop.request');
  await fs.promises.mkdir(config.stateDir, { recursive: true });
  await fs.promises.writeFile(
    requestFile,
    `${JSON.stringify({ requestedAt: new Date().toISOString(), pid, by: 'TeleCode.exe --stop' })}\n`,
    'utf8',
  );
  process.stdout.write(`Stop requested for pid ${pid}; waiting for a graceful shutdown...\n`);

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await sleep(250);
    if (!alive(pid)) {
      process.stdout.write('Bridge stopped.\n');
      return;
    }
  }
  process.stderr.write(
    `Bridge pid ${pid} did not stop in time. Close its console window or use Task Manager.\n`,
  );
  process.exitCode = 1;
}

async function waitForPanel(url, timeoutMs = 40_000, token = '') {
  const deadline = Date.now() + timeoutMs;
  const health = new URL('/healthz', url);
  if (token) health.searchParams.set('token', token);
  const healthUrl = health.toString();
  while (Date.now() < deadline) {
    try {
      const response = await fetch(healthUrl, {
        cache: 'no-store',
        signal: AbortSignal.timeout(1500),
      });
      if (response.ok) return true;
    } catch {
      // The bridge is still starting.
    }
    await sleep(500);
  }
  return false;
}

async function showRunning(config, pid, reason) {
  const url = panelUrl(config);
  process.stdout.write(`${reason} (pid ${pid}).\n`);
  // A second double-click should bring the existing dashboard forward instead
  // of opening a browser. Source runs have no dashboard, so they keep the URL.
  if (isSea() && (await focusControlPanel(config.stateDir))) {
    process.stdout.write('TeleCode is already running; showing its window.\n');
    return;
  }
  if (url) {
    process.stdout.write(`Web panel: ${url}\n`);
    if (!noOpen) openBrowser(withPanelToken(url, config.webToken));
  } else {
    process.stdout.write('The web panel is disabled for this configuration.\n');
  }
}
async function runEmbeddedSetup() {
  if (!isSea()) {
    await runSetup({ appRoot, autoOpen: !noOpen });
    return true;
  }
  const result = await runNativeSetup({
    appRoot,
    envFile: path.join(appRoot, '.env'),
    // The data folder is not a project. Default the workspace to the folder
    // beside the exe so setup never points OpenCode at .env/.state by accident.
    defaultWorkspace: exeFolder(),
  });
  return result !== null;
}

async function main() {
  // A panel restart spawns the next process before this one has fully exited.
  const waitPid = Number(process.env.TELECODE_WAIT_PID);
  delete process.env.TELECODE_WAIT_PID;
  if (Number.isInteger(waitPid) && waitPid > 0) {
    await waitForPreviousExit(waitPid);
  }
  if (flags.has('--reset')) {
    await resetDataFolder();
  }

  if (flags.has('--help') || flags.has('-h')) {
    printHelp();
    return;
  }
  if (flags.has('--version') || flags.has('-v')) {
    process.stdout.write(`TeleCode ${VERSION}\n`);
    return;
  }
  if (unknownFlags.length > 0) {
    process.stderr.write(`Unknown option: ${unknownFlags.join(', ')}\n\n`);
    printHelp();
    process.exitCode = 1;
    return;
  }

  if (flags.has('--stop')) {
    await stopBridge();
    return;
  }

  process.stdout.write(`TeleCode ${VERSION} - Telegram <-> OpenCode bridge\nData folder: ${appRoot}\n`);

  let config = null;
  let configError = null;
  try {
    config = loadConfig();
  } catch (error) {
    configError = error;
  }

  if (config) {
    const pid = runningPid(config.stateDir);
    if (pid) {
      await showRunning(
        config,
        pid,
        forceSetup ? 'Stop the running bridge before setup' : 'Bridge is already running',
      );
      if (forceSetup) process.exitCode = 1;
      return;
    }
  }

  if (!config || forceSetup) {
    if (configError) {
      process.stdout.write(`Configuration needs attention: ${configError.message}\n`);
    } else if (forceSetup) {
      process.stdout.write('Opening the setup dialog. Existing settings will be replaced.\n');
    } else {
      process.stdout.write('No valid configuration found. Starting first-run setup.\n');
    }

    try {
      const configured = await runEmbeddedSetup();
      if (!configured) {
        process.stdout.write('Setup cancelled.\n');
        return;
      }
      activateRoot();
      config = loadConfig();
    } catch (error) {
      const message = `Setup failed: ${error.message}`;
      process.stderr.write(`${message}\n`);
      showNativeMessage(message, { error: true });
      process.exitCode = 1;
      return;
    }
  }

  const url = panelUrl(config);
  process.stdout.write(
    [
      '',
      `Workspace: ${config.workspace}`,
      `OpenCode:  ${config.opencodeCommand}`,
      `Model:     ${config.model || 'OpenCode default'}`,
      `Panel:     ${url || 'disabled'}`,
      '',
    ].join('\n'),
  );

  // The portable build shows the native dashboard instead of a console. It
  // opens before the bridge finishes starting and refreshes itself from
  // .state/panel/status.json.
  if (isSea()) {
    try {
      await startControlPanel({
        appRoot: config.appRoot,
        stateDir: config.stateDir,
        version: VERSION,
        iconSource: process.execPath,
      });
    } catch (error) {
      process.stderr.write(`Could not open the TeleCode window: ${error.message}\n`);
    }
  }

  try {
    // bridge.js starts its long-running main loop on import. Config is loaded
    // only after setup has written .env, so no stale values are involved.
    await import('./bridge.js');
  } catch (error) {
    process.stderr.write(`Could not start the bridge: ${error.stack || error.message}\n`);
    await closeControlPanel();
    process.exitCode = 1;
    return;
  }

  if (!isSea() && url && !noOpen) {
    // The setup page redirects itself, so only auto-open on normal starts.
    if (!forceSetup) {
      const panelUrl = withPanelToken(url, config.webToken);
      void waitForPanel(url, 40_000, config.webToken).then((ready) => {
        if (ready) openBrowser(panelUrl);
      });
    }
  }
}

main().catch(async (error) => {
  process.stderr.write(`bridge launcher failed: ${error.stack || error.message}\n`);
  await closeControlPanel();
  process.exitCode = 1;
});
