import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * Append-only conversation transcript shared by the bridge and the web panel.
 * Entries are kept in memory (bounded) and mirrored to `.state/transcript.jsonl`.
 */
export class Transcript {
  constructor({ filePath, logger, limit = 500, maxBytes = 5 * 1024 * 1024 }) {
    this.filePath = filePath;
    this.logger = logger;
    this.limit = limit;
    this.maxBytes = maxBytes;
    this.entries = [];
    this.sequence = 0;
    this.bytes = 0;
  }

  async init() {
    await fsp.mkdir(path.dirname(this.filePath), { recursive: true });
    let raw = '';
    try {
      raw = await fsp.readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return;
    }
    this.bytes = Buffer.byteLength(raw);

    const parsed = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry === 'object' && Number.isInteger(entry.id)) parsed.push(entry);
      } catch {
        // A torn last line is ignored; the rest of the transcript is usable.
      }
    }
    this.entries = parsed.slice(-this.limit);
    this.sequence = this.entries.reduce((max, entry) => Math.max(max, entry.id), 0);
    if (this.bytes > this.maxBytes) this.rotate();
  }

  rotate() {
    const content = this.entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporary, content, 'utf8');
      try {
        fs.renameSync(temporary, this.filePath);
      } catch (error) {
        if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        fs.rmSync(this.filePath, { force: true });
        fs.renameSync(temporary, this.filePath);
      }
      this.bytes = Buffer.byteLength(content);
    } catch (error) {
      this.logger?.warn('Could not rotate the transcript file.', { error: error.message });
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  /**
   * Remove every entry and truncate the transcript file. Used by the web
   * panel's "Clear chat" action. The sequence keeps growing so ids stay
   * unique within a running process.
   */
  clear() {
    this.entries = [];
    this.bytes = 0;
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporary, '', 'utf8');
      try {
        fs.renameSync(temporary, this.filePath);
      } catch (error) {
        if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        fs.rmSync(this.filePath, { force: true });
        fs.renameSync(temporary, this.filePath);
      }
    } catch (error) {
      this.logger?.warn('Could not clear the transcript file.', { error: error.message });
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  append(entry) {
    const record = {
      id: ++this.sequence,
      ts: new Date().toISOString(),
      ...entry,
    };
    this.entries.push(record);
    if (this.entries.length > this.limit) this.entries.shift();

    const line = `${JSON.stringify(record)}\n`;
    try {
      fs.appendFileSync(this.filePath, line, 'utf8');
      this.bytes += Buffer.byteLength(line);
      if (this.bytes > this.maxBytes) this.rotate();
    } catch (error) {
      this.logger?.warn('Could not append to the transcript file.', { error: error.message });
    }
    return record;
  }

  list(limit = 200) {
    const count = Math.max(1, Math.min(this.limit, Number(limit) || 200));
    return this.entries.slice(-count);
  }
}
