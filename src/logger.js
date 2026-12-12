import fs from 'node:fs';
import path from 'node:path';

const LEVELS = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

const MAX_LOG_BYTES = 5 * 1024 * 1024;

function serialize(value) {
  if (value === undefined) return '';
  if (value instanceof Error) {
    return JSON.stringify({ name: value.name, message: value.message });
  }
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({ value: String(value) });
  }
}

/**
 * stderr-only logger. The bridge never writes runtime output to stdout: stdout
 * belongs to the process itself and may be piped anywhere.
 */
export function createLogger({ level = 'info', file = null } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  let fileReady = false;
  let fileBytes = 0;

  if (file) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        fileBytes = fs.statSync(file).size;
      } catch {
        fileBytes = 0;
      }
      fileReady = true;
    } catch {
      fileReady = false;
    }
  }

  function rotateIfNeeded() {
    if (!file || fileBytes < MAX_LOG_BYTES) return;
    try {
      fs.rmSync(`${file}.1`, { force: true });
      fs.renameSync(file, `${file}.1`);
      fileBytes = 0;
    } catch {
      // A failed rename must not stop logging; keep appending instead.
    }
  }

  function write(levelName, message, meta) {
    if ((LEVELS[levelName] ?? LEVELS.info) > threshold) return;

    const suffix = meta === undefined ? '' : ` ${serialize(meta)}`;
    const line = `${new Date().toISOString()} ${levelName.toUpperCase()} ${message}${suffix}\n`;

    try {
      process.stderr.write(line);
    } catch {
      // stderr must never take the bridge down.
    }

    if (fileReady) {
      rotateIfNeeded();
      try {
        fs.appendFileSync(file, line, 'utf8');
        fileBytes += Buffer.byteLength(line);
      } catch {
        fileReady = false;
      }
    }
  }

  return {
    error: (message, meta) => write('error', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    info: (message, meta) => write('info', message, meta),
    debug: (message, meta) => write('debug', message, meta),
  };
}
