import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../src/config.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function main() {
  const config = loadConfig();
  const stateDir = config.stateDir.replace(/[\\/]+$/, '');
  const pidFile = path.join(stateDir, 'bridge.pid');
  const stopRequestFile = path.join(stateDir, 'stop.request');

  let record = null;
  try {
    record = JSON.parse(await fs.readFile(pidFile, 'utf8'));
  } catch {
    // No pid file.
  }

  const pid = Number(record?.pid);
  if (!Number.isInteger(pid) || pid <= 0) {
    await fs.rm(stopRequestFile, { force: true });
    console.log(
      JSON.stringify(
        {
          ok: false,
          error: 'not_running',
          message:
            'No .state/bridge.pid found. The bridge is not running, or it was started by an older version.',
        },
        null,
        2,
      ),
    );
    process.exitCode = 1;
    return;
  }

  if (!processIsAlive(pid)) {
    await fs.rm(pidFile, { force: true });
    await fs.rm(stopRequestFile, { force: true });
    console.log(
      JSON.stringify(
        { ok: true, running: false, message: `Bridge pid ${pid} was not running; cleaned stale pid file.` },
        null,
        2,
      ),
    );
    return;
  }

  // Ask the bridge to stop itself so it can send the "bridge offline" message
  // to Telegram before exiting. Windows taskkill /F cannot trigger SIGTERM.
  await fs.writeFile(
    stopRequestFile,
    `${JSON.stringify({ requestedAt: new Date().toISOString(), pid, by: 'npm run stop' })}\n`,
    'utf8',
  );

  let graceful = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await sleep(250);
    if (!processIsAlive(pid)) {
      graceful = true;
      break;
    }
  }

  if (graceful) {
    await fs.rm(pidFile, { force: true });
    await fs.rm(stopRequestFile, { force: true });
    console.log(
      JSON.stringify(
        { ok: true, running: false, pid, graceful: true, message: 'Bridge stopped gracefully.' },
        null,
        2,
      ),
    );
    return;
  }

  let ok = false;
  let errorText = '';

  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    ok = result.status === 0;
    errorText = (result.stderr || result.stdout || '').trim();
  } else {
    try {
      process.kill(pid, 'SIGKILL');
      ok = true;
    } catch (error) {
      errorText = error.message;
    }
  }

  if (ok) {
    await fs.rm(pidFile, { force: true });
    await fs.rm(stopRequestFile, { force: true });
  }

  console.log(
    JSON.stringify(
      ok
        ? {
            ok: true,
            running: false,
            pid,
            graceful: false,
            message: 'Bridge did not stop in time and was force-terminated.',
          }
        : { ok: false, running: true, pid, error: errorText || 'kill failed' },
      null,
      2,
    ),
  );
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`stop failed: ${error.message}`);
  process.exitCode = 1;
});
