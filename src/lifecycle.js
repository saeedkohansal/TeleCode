import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Persists bridge start/stop information so the next startup can report how
 * long the bot was offline, and whether the previous process ended uncleanly.
 */
export class Lifecycle {
  constructor({ filePath, logger, heartbeatMs = 30_000 }) {
    this.filePath = filePath;
    this.stopRequestFile = path.join(path.dirname(filePath), 'stop.request');
    this.logger = logger;
    this.heartbeatMs = heartbeatMs;
    this.record = null;
    this.lastWriteAt = 0;
  }

  async init() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
  }

  async read() {
    try {
      const value = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      return value && typeof value === 'object' ? value : null;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.logger?.warn('Could not read the lifecycle file.', { error: error.message });
      }
      return null;
    }
  }

  async write() {
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(this.record, null, 2)}\n`, 'utf8');
    try {
      await fs.rename(temporary, this.filePath);
    } catch (error) {
      if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      await fs.rm(this.filePath, { force: true });
      await fs.rename(temporary, this.filePath);
    }
    this.lastWriteAt = Date.now();
  }

  /**
   * Marks the bridge as running and returns what the previous run left behind.
   * `downtimeMs` is measured from the last heartbeat (or the graceful stop time)
   * so an abrupt shutdown is still reported on the next start.
   */
  async begin() {
    const previous = await this.read();
    const now = Date.now();
    let downtimeMs = null;
    const unclean = Boolean(previous?.running);

    if (unclean) {
      const marker = Number(previous?.lastSeenAt) || Number(previous?.startedAt) || null;
      if (marker) downtimeMs = Math.max(0, now - marker);
    } else if (Number(previous?.lastStoppedAt)) {
      downtimeMs = Math.max(0, now - Number(previous.lastStoppedAt));
    }

    this.record = {
      pid: process.pid,
      running: true,
      startedAt: now,
      lastSeenAt: now,
      lastStoppedAt: null,
      stopReason: null,
      previousDowntimeMs: downtimeMs,
      previousUnclean: unclean,
    };
    await this.write();
    return { previous, downtimeMs, unclean };
  }

  /** Refreshes `lastSeenAt`, throttled so the poll loop stays cheap. */
  async heartbeat() {
    if (!this.record || Date.now() - this.lastWriteAt < this.heartbeatMs) return;
    this.record.lastSeenAt = Date.now();
    await this.write();
  }

  /** Records a graceful shutdown so the next start can report real downtime. */
  async end(reason = 'stopped') {
    if (!this.record) return;
    const now = Date.now();
    this.record.running = false;
    this.record.lastSeenAt = now;
    this.record.lastStoppedAt = now;
    this.record.stopReason = String(reason);
    await this.write();
  }

  /** A stop request written by `npm run stop` so the bridge can shut down gracefully. */
  async stopRequested() {
    try {
      await fs.access(this.stopRequestFile);
      return true;
    } catch {
      return false;
    }
  }

  async clearStopRequest() {
    await fs.rm(this.stopRequestFile, { force: true }).catch(() => {});
  }
}
