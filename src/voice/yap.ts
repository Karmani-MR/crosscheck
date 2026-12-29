import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ExecResult } from '../providers/types';
import { envFor, locate } from '../runtime/locate';
import { exec } from '../runtime/process';
import type { Problem, SpeechEngine } from './engine';

const TOOL = { name: 'yap', binaries: ['yap'] };
/** In its `--help`, so that another program with this name never gets a recording. */
const IDENTITY = /transcri/i;
const TRIES = 3;
/** The first time, macOS may have to download a language model. */
const LIMIT_MS = 10 * 60 * 1000;
/** An answer takes less than a second, but often enough one yap gets none from macOS while another one does. */
export const patience = (seconds: number) => 1500 + seconds * 100;
const INSTALL = 'brew install yap';
const DICTATE = 'You can also use the Dictation feature of macOS in the question field.';

/** A free command line tool around the speech recognition that is built into macOS 26. https://github.com/finnvoor/yap */
export function yapWith(wait: (seconds: number) => number, limitMs = LIMIT_MS): SpeechEngine {
  /** Only ever a program that said what it is. It is asked once while Obsidian is open. */
  let tool = '';

  async function check(): Promise<Problem | undefined> {
    const known = tool;
    tool = '';
    if (process.platform !== 'darwin') return { message: 'Talking works only on a Mac with macOS 26 or later so far. You can still type.' };
    const at = await locate(TOOL);
    if (!at.found) return { message: `To talk, install yap, a free tool that uses the speech recognition built into macOS 26. Run this in a terminal, then press the microphone again. ${DICTATE}`, command: INSTALL };
    if (at.file === known) { tool = known; return undefined; }
    const help = await exec(at.file, ['--help'], await envFor(at.file), tmpdir(), 15000);
    if (!IDENTITY.test(help.stdout + help.stderr)) return { message: `The program at ${at.file} did not say that it is the yap that writes down speech, so it was not used. ${DICTATE}` };
    tool = at.file;
    return undefined;
  }

  async function transcribe(file: string, seconds: number, signal: AbortSignal, again: () => void): ReturnType<SpeechEngine['transcribe']> {
    const problem = tool ? undefined : await check();
    if (problem) return { problem };
    const yap = tool, env = await envFor(yap), until = Date.now() + limitMs;
    if (signal.aborted) return { text: '' };

    const all = new AbortController(), stop = () => all.abort(), tries: Promise<ExecResult>[] = [];
    signal.addEventListener('abort', stop);
    let timer: ReturnType<typeof setInterval> | undefined;
    // The first answer counts. An error counts only when no other try is left that could still answer.
    const { code, stdout, stderr } = await new Promise<ExecResult>(done => {
      let failed = 0, error: ExecResult | undefined;
      const next = () => {
        const one = exec(yap, ['transcribe', file, '--txt'], env, path.dirname(file), until - Date.now(), all.signal);
        tries.push(one);
        void one.then(result => {
          if (result.code === 0) { done(result); return; }
          // What yap says about it is worth more than a time limit.
          if (result.code !== null) error = result;
          if (++failed === tries.length) done(error ?? result);
        });
      };
      next();
      timer = setInterval(() => { if (tries.length < TRIES) { next(); again(); } }, wait(seconds));
    });
    clearInterval(timer);
    signal.removeEventListener('abort', stop);
    stop();
    // The recording is removed after this, so none may be reading it. They are killed, which takes a moment and not longer.
    const ended = Promise.all(tries.map(async one => (await one).ended));
    await Promise.race([ended, new Promise(resolve => { setTimeout(resolve, 1000); })]);

    if (signal.aborted) return { text: '' };
    if (code === 0) return { text: stdout.replace(/\s+/g, ' ').trim() };
    if (/not supported/i.test(stderr)) return { problem: { message: `macOS can't write down speech in the language and region this Mac is set to. ${DICTATE}` } };
    if (/not available/i.test(stderr)) return { problem: { message: `The speech recognition of macOS is not available on this Mac. ${DICTATE}` } };
    if (/Timed out/.test(stderr)) return { problem: { message: 'It took more than 10 minutes to write down what you said, so it was stopped. macOS may still be downloading its language model. Try again later.' } };
    const why = stderr.replace(/^Error:\s*/, '').split('\n')[0]!.trim();
    return { problem: { message: `What you said could not be written down.${why ? ` yap says: ${why}` : ''}` } };
  }

  return { check, transcribe };
}

export const yap = yapWith(patience);
