import path from 'node:path';
import { envFor, locate } from '../runtime/locate';
import { exec } from '../runtime/process';
import type { SpeechEngine } from './engine';

const TOOL = { name: 'yap', binaries: ['yap'] };
/** It takes about a second, but now and then it gets stuck. Another try then helps. */
const FIRST_MS = 20 * 1000;
/** The first time, macOS may have to download a language model. */
const LIMIT_MS = 10 * 60 * 1000;
const DICTATE = 'You can also use the Dictation feature of macOS in the question field.';

/** A free command line tool around the speech recognition that is built into macOS 26. https://github.com/finnvoor/yap */
export const yapWithin = (firstMs: number): SpeechEngine => ({
  async check() {
    if ((await locate(TOOL)).found) return undefined;
    if (process.platform !== 'darwin') return { message: 'Talking works only on a Mac with macOS 26 or later so far. You can still type.' };
    return { message: `To talk, install yap, a free tool that uses the speech recognition built into macOS 26. Run this in a terminal, then press the microphone again. ${DICTATE}`, command: 'brew install yap' };
  },

  async transcribe(file, signal, again) {
    const at = await locate(TOOL);
    if (!at.found) return { problem: { message: at.message } };
    const env = await envFor(at.file);
    const run = (ms: number) => exec(at.file, ['transcribe', file, '--txt'], env, path.dirname(file), ms, signal);
    if (signal.aborted) return { text: '' };
    let said = await run(firstMs);
    if (!signal.aborted && said.code === null && /Timed out/.test(said.stderr)) { again(); said = await run(LIMIT_MS); }
    if (signal.aborted) return { text: '' };
    const { code, stdout, stderr } = said;
    if (code === 0) return { text: stdout.replace(/\s+/g, ' ').trim() };
    if (/not supported/i.test(stderr)) return { problem: { message: `macOS can't write down speech in the language and region this Mac is set to. ${DICTATE}` } };
    if (/not available/i.test(stderr)) return { problem: { message: `The speech recognition of macOS is not available on this Mac. ${DICTATE}` } };
    if (/Timed out/.test(stderr)) return { problem: { message: 'It took more than 10 minutes to write down what you said, so it was stopped. macOS may still be downloading its language model. Try again later.' } };
    const why = stderr.replace(/^Error:\s*/, '').split('\n')[0]!.trim();
    return { problem: { message: `What you said could not be written down.${why ? ` yap says: ${why}` : ''}` } };
  },
});

export const yap = yapWithin(FIRST_MS);
