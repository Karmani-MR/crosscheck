import { spokenLines } from '../../ui/spoken';
import type { Speech } from '../voice';

/** What Talk mode needs from the one shared Voice. It never opens a microphone or calls yap itself. */
export interface VoiceLike {
  step: 'idle' | 'starting' | 'listening' | 'writing';
  speech?: Speech;
  start(speech: Speech): Promise<void>;
  finish(): Promise<void>;
  cancel(): void;
  subscribe(changed: () => void): () => void;
  speaker: { now?: unknown; asked?: unknown; read(about: unknown, lines: string[], visible: () => boolean): Promise<boolean>; stop(): void };
}

/** What the chat gives Talk mode. Only these, so nothing is sent or changed from here. */
export interface TalkChat {
  about: object;
  visible(): boolean;
  /** Puts words in the question box without moving the cursor away from what is being typed. */
  fill(words: string): void;
}

export type TalkStep = 'off' | 'ready' | 'listening' | 'writing' | 'reading';

/**
 * Default voice, version 1: press to talk, see the words in the question box, press Send as for a typed question,
 * hear the answer read by a voice on this Mac, press Talk or Stop to interrupt. Speech never sends anything by itself.
 * Off until the setting is on; each session begins with a press.
 */
export class Talk {
  step: TalkStep = 'off';
  /** Shown while the session is on: where the sound goes. Not "stays on this Mac" until the network has been checked. */
  readonly sign = 'Talking: sound is turned into text on this computer. Nothing is sent until you press Send.';
  /** Set when no voice on this computer can read the answer. */
  problem?: string;
  /** The one Speech this Talk started. Talk only ever acts on its own. */
  private mine?: Speech;
  /** Each answer() gets its own number. Stop, End, a new session and a newer answer raise it; only the current one may speak. */
  private readTurn = 0;
  /** Readings still waiting for voices to load. */
  private waiting = 0;
  private unsubscribe?: () => void;
  private listeners = new Set<() => void>();

  constructor(private voice: VoiceLike, private chat: TalkChat, private enabled: () => boolean) {}

  subscribe(changed: () => void) { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; }

  /** A press on Start talking. Does nothing if the setting is off. */
  begin(pressed: boolean) {
    if (!pressed || !this.enabled() || this.step !== 'off' || !this.chat.visible()) return false;
    this.readTurn++;
    this.unsubscribe = this.voice.subscribe(() => this.follow());
    this.set('ready');
    return true;
  }

  /** A press on Talk. Interrupts any answer being read: Voice.start stops the speaker first. */
  async talk(pressed: boolean) {
    if (!pressed || this.step === 'off') return;
    if (!this.enabled() || !this.chat.visible()) { this.end(); return; } // setting went off or chat left before settingChanged() ran
    if (this.voice.step !== 'idle') return;
    const speech: Speech = {
      about: this.chat.about,
      began: () => {},
      visible: () => this.mine === speech && this.step !== 'off' && this.chat.visible() && this.enabled(),
      words: text => { if (this.step !== 'off' && this.mine === speech) { this.mine = undefined; this.chat.fill(text); } },
    };
    this.mine = speech;
    await this.voice.start(speech);
    // A late return must only clear its own press, never a newer one.
    if (this.mine === speech && this.voice.speech !== speech) this.mine = undefined;
    this.follow();
  }

  /** A press on Done: the microphone turns off and the words go into the question box. */
  async done(pressed: boolean) { if (pressed && this.ours() && this.voice.step === 'listening') await this.voice.finish(); }

  /** The setting changed. Turning it off ends the session at once. */
  settingChanged() { if (!this.enabled()) this.end(); }

  private ours() { return !!this.mine && this.voice.speech === this.mine; }
  private reading() { return this.voice.speaker.now === this.chat.about; }

  /** After Marc pressed Send in the chat and the answer arrived. Reads only with voices on this Mac. */
  async answer(text: string) {
    // Never while a microphone is on (it would hear the answer), never over another chat's reading, never with the setting off.
    const mine = ++this.readTurn;
    const free = () => mine === this.readTurn && this.step !== 'off' && this.enabled() && this.chat.visible() && this.voice.step === 'idle';
    const lines = spoken(text);
    if (!free() || !lines.length) return false; // nothing to say, so nothing is asked of the Speaker
    const { now, asked } = this.voice.speaker;
    if ((now !== undefined && now !== this.chat.about) || (asked !== undefined && asked !== this.chat.about)) return false; // another chat's reading, even while its voices load
    this.waiting++;
    // The Speaker checks this again after its voices have loaded, just before speaking, and every 300 ms while reading.
    const ok = await this.voice.speaker.read(this.chat.about, lines, free).finally(() => { this.waiting--; });
    if (mine !== this.readTurn) return false;
    if (!this.enabled() || !this.chat.visible()) { this.end(); return false; }
    if (ok && this.voice.speaker.now !== this.chat.about) return false; // nothing was read
    this.problem = ok ? undefined : 'No voice on this computer can read the answer. The answer is on screen.';
    for (const f of [...this.listeners]) f();
    return ok;
  }

  /** Stop the reading. Always works. */
  stop() {
    // A press while the voices are still loading cancels the reading that is waiting.
    this.readTurn++;
    if (this.reading() || this.voice.speaker.asked === this.chat.about) this.voice.speaker.stop(); // only our own reading, or our own still waiting; never another chat's
    this.follow();
  }

  /** End, leaving the chat, closing the tab, the Mac sleeping or locking, plugin off, quit. */
  end() {
    if (this.step === 'off') return;
    this.unsubscribe?.(); this.unsubscribe = undefined;
    if (this.ours()) this.voice.cancel();
    this.mine = undefined;
    this.readTurn++;
    if (this.reading() || this.voice.speaker.asked === this.chat.about) this.voice.speaker.stop(); // only our own reading, or our own still waiting; never another chat's
    this.set('off');
  }

  private follow() {
    if (this.step === 'off') return;
    if (!this.chat.visible() || !this.enabled()) { this.end(); return; }
    if (this.mine && this.voice.speech !== this.mine && this.voice.step !== 'idle') this.mine = undefined; // another chat took the microphone
    const v = this.ours() ? this.voice.step : 'idle';
    this.set(v === 'listening' || v === 'starting' ? 'listening' : v === 'writing' ? 'writing' : this.reading() ? 'reading' : 'ready');
  }
  private set(step: TalkStep) { if (step === this.step) return; this.step = step; for (const f of [...this.listeners]) f(); }
}

/** The answer as read aloud, by the plugin's one shared reader. */
export function spoken(text: string): string[] { return spokenLines(text); }
