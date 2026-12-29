import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const FOLDER = 'crosscheck-voice-';
const OLD_MS = 60 * 60 * 1000;

/** A recording on disk, for as long as it takes to write it down. Its folder can only be read by this user. */
export class SoundFile {
  private folder = mkdtempSync(path.join(tmpdir(), `${FOLDER}${process.pid}-`));
  readonly path = path.join(this.folder, 'speech.wav');
  constructor(bytes: Uint8Array) {
    try { writeFileSync(this.path, bytes, { mode: 0o600 }); } catch (error) { this.remove(); throw error; }
  }
  remove() { rmSync(this.folder, { recursive: true, force: true }); }
}

/** After a crash. Another vault may be open and using its own, so only those whose window is gone are removed. Its number may be in use again, so old ones go too. */
export function removeLeftovers() {
  for (const name of readdirSync(tmpdir())) {
    const pid = Number(/^crosscheck-voice-(\d+)-/.exec(name)?.[1]);
    if (!pid) continue;
    const folder = path.join(tmpdir(), name);
    try { if (pid === process.pid || !running(pid) || Date.now() - statSync(folder).mtimeMs > OLD_MS) rmSync(folder, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

function running(pid: number) {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}
