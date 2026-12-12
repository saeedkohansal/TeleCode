import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Runs every `*.test.js` file in `test/` with the Node.js test runner.
 *
 * Passing explicit file paths instead of a directory keeps the command working
 * across Node.js 20, 22, 24 and 26 on Windows, Linux and macOS.
 */
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const testDir = path.join(root, 'test');

const files = readdirSync(testDir)
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => path.join(testDir, name));

if (files.length === 0) {
  process.stderr.write('No test files found in test/.\n');
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
if (result.error) {
  process.stderr.write(`Could not start the test runner: ${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);
