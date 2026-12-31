import { existsSync, readFileSync } from 'node:fs';
import type { Problem, SpeechEngine } from '../../src/voice/engine';

/** Stands in for yap. A test says what it finds, how long it takes and what it hears. */
export function fakeEngine() {
  const engine = {
    missing: false, text: 'What should the shop do when it rains?', wait: 300, linger: 0, fail: '', stuck: false, aborted: 0,
    /** Each recording: its path, whether it was there, its first bytes and its size. */
    files: [] as { path: string; there: boolean; head: string; size: number; seconds: number }[],
    check: async (): Promise<Problem | undefined> => engine.missing ? { message: 'To talk, install yap.', command: 'brew install yap' } : undefined,
    async transcribe(path: string, seconds: number, signal: AbortSignal, again: () => void): ReturnType<SpeechEngine['transcribe']> {
      const there = existsSync(path), bytes = there ? readFileSync(path) : Buffer.alloc(0);
      engine.files.push({ path, there, head: bytes.subarray(0, 12).toString('latin1'), size: bytes.length, seconds });
      signal.addEventListener('abort', () => { engine.aborted++; });
      if (engine.stuck) window.setTimeout(again, 500);
      await new Promise(resolve => { window.setTimeout(resolve, engine.wait); signal.addEventListener('abort', resolve); });
      // A stopped yap can need a moment to end, and still has the file open until then.
      if (signal.aborted && engine.linger) await new Promise(resolve => { window.setTimeout(resolve, engine.linger); });
      return engine.fail ? { problem: { message: engine.fail } } : { text: engine.text };
    },
  };
  return engine;
}
