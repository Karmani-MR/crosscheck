import type { Problem, SpeechEngine } from './engine';
import { NotWanted, RATE, record, wav, type Recording } from './recorder';
import { SoundFile, removeLeftovers } from './sound-file';
import { Speaker } from './speaker';

const MOST_MS = 5 * 60 * 1000;
/** Quieter than this is a microphone that is off, not a quiet voice. */
const SILENT = 0.003;
const NOTHING = 'Nothing was heard, so nothing was written down. Check which microphone is chosen in the sound settings, and that Obsidian may use it.';

/** A question that is spoken. More than one tab can show its chat, and the one that began can be closed. */
export interface Speech {
  about: object;
  /** The user pressed to talk. */
  began(): void;
  /** Recording never goes on out of sight. */
  visible(): boolean;
  /** Can come after its tab was closed. */
  words(text: string): void;
  /** Its own screen could not show the microphone, so the recording was cancelled. Shows a notice another way. */
  unseen?(): void;
}

/** One microphone and one voice for all open chats. */
export class Voice {
  step: 'idle' | 'starting' | 'listening' | 'writing' = 'idle';
  /** When this step began. */
  since = 0;
  /** Who it is about. Stays after a problem, so that the right chat shows it. */
  speech?: Speech;
  problem?: Problem;
  readonly speaker = new Speaker(() => this.tell());
  /** The turn each spoken question became, by its note. Its answer is read aloud. */
  readonly asked = new WeakMap<object, string>();
  private recording?: Recording;
  /** Raised when there was no answer yet and another try to write it down began. */
  again = false;
  /** Every recording still on disk. After Cancel, one stays until yap has ended, and another can begin meanwhile. */
  private files = new Set<SoundFile>();
  private work?: AbortController;
  private listeners = new Map<() => void, object | undefined>();
  private timer = 0;
  /** Raised when what was going on no longer counts. */
  private attempt = 0;
  private closed = false;

  constructor(private engine: SpeechEngine) { removeLeftovers(); }

  /** `owner` is the `about` of the chat this listener draws. If it fails while that chat records, the recording is cancelled. */
  subscribe(changed: () => void, owner?: object) {
    this.listeners.set(changed, owner);
    return () => { this.listeners.delete(changed); };
  }

  get level() { return this.recording?.level() ?? 0; }

  /** Only ever called by a press on the microphone. */
  async start(speech: Speech) {
    if (this.step !== 'idle' || this.closed || !stillWanted(speech)) return;
    // Or the microphone would hear it.
    this.speaker.stop();
    const attempt = ++this.attempt;
    this.problem = undefined;
    this.speech = speech;
    try { speech.began(); } catch { /* a chat that fails here still gets a usable microphone state */ }
    this.go('starting');
    let problem: Problem | undefined;
    try { problem = await this.engine.check(); } catch { problem = { message: 'The speech engine could not be checked. Try again.' }; }
    if (attempt !== this.attempt) return;
    if (problem) { this.fail(problem); return; }
    if (!stillWanted(speech)) { this.cancel(); return; } // switched off or left while the engine was checked
    let recording: Recording;
    try { recording = await record(() => { if (attempt === this.attempt) void this.finish(); }, () => attempt === this.attempt && stillWanted(speech)); }
    catch (error) { if (attempt === this.attempt) { if (error instanceof NotWanted) this.cancel(); else this.fail({ message: refused(error) }); } return; }
    // The question about the microphone can stay open for long.
    if (attempt !== this.attempt || !stillWanted(speech)) { recording.drop(); if (attempt === this.attempt) this.cancel(); return; }
    this.recording = recording;
    this.go('listening');
    // A listener may have ended or finished this recording while it was announced: then no timer is installed.
    if (attempt !== this.attempt || this.recording !== recording || (this.step as Voice['step']) !== 'listening') return;
    let timer = 0;
    try { timer = this.timer = window.setInterval(() => {
      // A timer from an older recording never acts on a newer one.
      if (attempt !== this.attempt || this.recording !== recording) { window.clearInterval(timer); return; }
      let shown: boolean;
      try { shown = speech.visible(); } catch { this.cancel(); return; } // a chat that cannot answer: the sound is dropped, not written down
      if (!shown || Date.now() - this.since > MOST_MS) void this.finish();
    }, 200); } catch { this.cancel(); } // without its watch, the recording does not go on
  }

  /** Turns the microphone off and writes down what was said. */
  async finish() {
    const { recording, attempt, speech } = this;
    if (this.step !== 'listening' || !recording) return;
    this.recording = undefined;
    window.clearInterval(this.timer);
    const { signal } = this.work = new AbortController();
    this.go('writing');
    let result: { text: string } | { problem: Problem };
    try {
      const { samples, peak } = await recording.finish();
      if (attempt !== this.attempt) return;
      if (peak < SILENT) result = { text: '' };
      else {
        const file = new SoundFile(wav(samples));
        this.files.add(file);
        try { result = await this.engine.transcribe(file.path, samples.length / RATE, signal, () => { if (attempt === this.attempt) { this.again = true; this.tell(); } }); } finally { file.remove(); this.files.delete(file); }
      }
    } catch { result = { problem: { message: 'The recording could not be used. Try again.' } }; }
    if (attempt !== this.attempt) return;
    this.work = undefined;
    if ('problem' in result) { this.fail(result.problem); return; }
    if (!result.text) { this.fail({ message: NOTHING }); return; }
    this.speech = undefined;
    this.go('idle');
    speech!.words(result.text);
  }

  /** Throws away what was said. finish() removes the file once nothing reads it any more. */
  cancel() {
    this.attempt++;
    window.clearInterval(this.timer);
    this.recording?.drop();
    this.recording = undefined;
    this.work?.abort();
    this.work = undefined;
    this.speech = this.problem = undefined;
    this.go('idle');
  }

  /** For plugin unload and app quit, where there is no time to wait. */
  close() {
    this.closed = true;
    this.cancel();
    for (const file of this.files) file.remove();
    this.speaker.stop();
  }

  private fail(problem: Problem) { this.problem = problem; this.go('idle'); }
  private go(step: Voice['step']) { this.step = step; this.again = false; this.since = Date.now(); this.tell(); }
  /** A listener that fails can never stop the microphone from being turned off. Its error is not logged, as it may hold private text. */
  private tell() {
    let unseen: Speech | undefined;
    for (const [changed, owner] of [...this.listeners]) {
      try { changed(); } catch {
        console.error('Crosscheck: a voice listener failed.');
        // Fail closed: if the chat that records cannot show it, the microphone is turned off. Others failing change nothing.
        if (owner !== undefined && this.speech && owner === this.speech.about && this.step !== 'idle') unseen = this.speech;
      }
    }
    if (unseen && this.speech === unseen) { this.cancel(); try { unseen.unseen?.(); } catch { /* nothing more can be shown */ } }
  }
}

/** Asks the chat whether it still wants the recording. A chat that cannot answer does not. */
function stillWanted(speech: Speech) { try { return speech.visible(); } catch { return false; } }

function refused(error: unknown): string {
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') return 'Obsidian may not use the microphone, so nothing was recorded. On a Mac, allow it under System Settings, Privacy & Security, Microphone. Then restart Obsidian.';
  if (name === 'NotFoundError') return 'No microphone was found, so nothing was recorded.';
  return 'The microphone could not be turned on, so nothing was recorded. Another app may be using it.';
}
