import { spawn } from 'node:child_process';

/**
 * Opens a local HTTP URL in the user's default browser. The standalone app is
 * Windows-first, but keeping the small platform switch makes source runs on
 * macOS/Linux behave the same way.
 */
export function openBrowser(url) {
  if (!/^https?:\/\//i.test(String(url ?? ''))) return false;

  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'explorer.exe';
    args = [url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
