import { Component, Notice, setIcon } from 'obsidian';
import type { Speech } from '../voice/voice';
import { button, fill, tell } from './dom';
import { guard, holdBegan, holdEnded, newHold, pressGate, type ChatHold, type Input, type Look } from './mic-guard';

/** One hold per chat, shared by every pane that shows it, including panes opened later. */
const holds = new WeakMap<object, ChatHold>();
const holdOf = (about: object) => { let h = holds.get(about); if (!h) holds.set(about, h = newHold()); return h; };

/**
 * One tracker per Voice, not per pane, so a recording that ends after its last pane closed still stamps its real end.
 * It draws nothing and lives as long as that Voice does.
 */
/** Every live Mic, per chat, so the chat counts as shown while any of its panes is. */
const panes = new WeakMap<object, Set<Mic>>();
const panesOf = (about: object) => { let set = panes.get(about); if (!set) panes.set(about, set = new Set()); return set; };

const tracked = new WeakSet<object>();
function track(voice: Host['voice']) {
  if (tracked.has(voice)) return;
  tracked.add(voice);
  let current: object | undefined;
  voice.subscribe(() => {
    const now = voice.step !== 'idle' ? voice.speech?.about : undefined;
    if (now === current) return;
    if (current) holdEnded(holdOf(current), performance.timeOrigin + performance.now());
    if (now) holdBegan(holdOf(now));
    current = now;
  });
}
import type { Host } from './host';

const BARS = 5;
/** Longer than this, and it is probably not the speech itself that takes the time. */
const SLOW_MS = 6000;

/** The microphone button, and a line that says what it is doing. The same line shows an answer that is being read aloud. */
export class Mic extends Component {
  readonly button: HTMLElement;
  readonly line = createDiv({ cls: 'crosscheck-voice' });
  private time?: HTMLElement;
  private meter?: HTMLElement;
  private slow?: HTMLElement;
  private stopClock?: () => void;

  constructor(private host: Pick<Host, 'voice' | 'say' | 'isReading'>, bar: HTMLElement, private speech: Speech) {
    super();
    this.button = button(bar, { text: '', icon: 'mic', cls: 'crosscheck-mic', run: event => this.press(event) });
    this.button.dataset.cc = 'mic';
    track(host.voice);
    this.gate = pressGate(undefined, undefined, holdOf(this.speech.about));
    // The look is taken when the press begins, per pointer and per key, so a redraw between down and up can never turn a Stop into a start.
    const look = (): Look => this.button.hasClass('is-listening') ? 'stop' : this.button.getAttr('aria-disabled') === 'true' ? 'off' : 'talk';
    this.button.addEventListener('pointerdown', event => {
      const id = event.pointerId, win = this.button.win;
      this.gate.down('pointer', look(), id);
      // The release is watched on the window the button is in when the press begins, so a popout works too.
      const done = (e: PointerEvent) => {
        if (e.pointerId !== id) return;
        if (e.type !== 'pointerup' || !this.button.contains(e.target as Node)) this.gate.abandon('pointer', id);
        win.removeEventListener('pointerup', done, true); win.removeEventListener('pointercancel', done, true);
      };
      win.addEventListener('pointerup', done, true); win.addEventListener('pointercancel', done, true);
      this.register(() => { win.removeEventListener('pointerup', done, true); win.removeEventListener('pointercancel', done, true); });
    });
    const code = (key: string) => key === ' ' ? 1 : 2;
    this.button.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      // A held key never presses again.
      if (event.repeat) { event.preventDefault(); return; }
      this.lastKey = code(event.key);
      this.gate.down('key', look(), this.lastKey);
    });
    this.button.addEventListener('keyup', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      // The click from this key comes in the same task; only this key's down is dropped after it.
      const key = code(event.key); this.button.win.setTimeout(() => { this.gate.abandon('key', key); if (this.lastKey === key) this.lastKey = undefined; }, 0);
    });
    this.button.addEventListener('blur', () => { this.gate.abandon('key', 1); this.gate.abandon('key', 2); this.lastKey = undefined; });
  }

  private gate!: ReturnType<typeof pressGate>;
  private lastKey?: number;

  onunload() {
    const set = panesOf(this.speech.about);
    set.delete(this);
    // Closing is not Done. When the last pane of a chat that is starting or listening closes, the recording is cancelled:
    // the track stops, the sound is thrown away, and nothing is transcribed. Words already being written still arrive in the draft.
    const { voice } = this.host;
    if (set.size === 0 && voice.speech?.about === this.speech.about && (voice.step === 'starting' || voice.step === 'listening')) voice.cancel();
  }

  onload() {
    panesOf(this.speech.about).add(this);
    // If this chat cannot draw, Voice turns its recording off; the guard says so once, redraws once, then falls back to a plain state.
    const draw = guard({
      draw: () => this.draw(),
      recording: () => this.mine && this.host.voice.step !== 'idle',
      notice: text => { new Notice(text); },
      fallback: () => this.reset(),
      later: (run, ms) => { const id = this.line.win.setTimeout(run, ms); this.register(() => this.line.win.clearTimeout(id)); },
    });
    // The hold follows the recording itself, not the screen: this runs apart from drawing, so a draw that fails can't skip it.
    // A pane opened while this chat is already busy joins its attempt; the end time is the chat's own, not a fresh one.
    let busy = this.busy;
    if (busy) this.gate.began();
    this.register(this.host.voice.subscribe(() => {
      const now = this.busy;
      if (now && !busy) this.gate.began(); else if (!now && busy) this.gate.ended();
      busy = now;
    }, this.speech.about));
    this.register(this.host.voice.subscribe(draw, this.speech.about));
    this.register(() => this.stopClock?.());
    this.draw();
  }

  /** Icon, class, tooltip and accessible state are reset together, so the button never looks like Stop while voice is idle. */
  private reset() {
        // Icon, class, tooltip and accessible state are reset together, so the button never looks like Stop while voice is idle.
        this.stopClock?.();
        this.line.hide();
        this.button.removeClass('is-listening');
        this.gate.drawn('talk');
        try { this.button.empty(); setIcon(this.button.createSpan({ cls: 'crosscheck-icon', attr: { 'aria-hidden': 'true' } }), 'mic'); }
        catch { this.button.setText('Talk'); }
        this.button.setAttr('aria-label', 'Talk');
        this.button.setAttr('aria-disabled', String(this.host.voice.step !== 'idle'));
      }

  /** This chat is shown while any of its panes is, so closing one of several panes doesn't end the recording. */
  visible() { for (const mic of panesOf(this.speech.about)) if (mic.shown()) return true; return false; }
  private shown() { return this.line.isConnected && !!this.line.parentElement?.isShown(); }

  /** From the press until the words are there. */
  get busy() { return this.mine && this.host.voice.step !== 'idle'; }

  /** Every tab that shows this chat can stop or cancel it. */
  private get mine() { return this.host.voice.speech?.about === this.speech.about; }

  /** A click with a count came from a pointer; one with none from a key, if a key began a press. */
  private by(event?: MouseEvent): [Input?, number?] {
    if (!event) return [];
    if (event.detail > 0) { const id = (event as PointerEvent).pointerId; return ['pointer', typeof id === 'number' && id >= 0 ? id : undefined]; }
    return this.lastKey !== undefined ? ['key', this.lastKey] : [];
  }

  private press(event?: MouseEvent) {
    const { voice } = this.host;
    const listening = this.mine && voice.step === 'listening';
    const shown: Look = this.button.hasClass('is-listening') ? 'stop' : 'talk';
    const action = this.gate.decide(shown, listening, event?.detail ?? 1, ...this.by(event));
    // A press that began on Stop never starts a recording. The stale look stays until a redraw succeeds; the guard handles a failed one.
    if (action === 'finish') void voice.finish();
    else if (action === 'start') void voice.start(this.speech);
    else if (action === 'redraw') { try { this.draw(); } catch { this.reset(); } }
  }

  private draw() {
    const { voice } = this.host, step = this.mine ? voice.step : 'idle', listening = step === 'listening';
    const problem = this.mine ? voice.problem : undefined;
    const reading = !this.mine && this.host.isReading() ? 'reading' : '';
    fill(this.button, listening, () => { setIcon(this.button.createSpan({ cls: 'crosscheck-icon', attr: { 'aria-hidden': 'true' } }), listening ? 'square' : 'mic'); });
    this.button.setAttr('aria-label', listening ? 'Stop, and write down what I said' : 'Talk');
    this.button.toggleClass('is-listening', listening);
    this.gate.drawn(listening ? 'stop' : 'talk');
    // Pressed twice, or while another chat has the microphone, it would do nothing.
    this.button.setAttr('aria-disabled', String(voice.step !== 'idle' && !listening));

    this.line.toggle(step !== 'idle' || !!problem || !!reading);
    this.line.dataset.step = problem ? 'problem' : reading || step;
    const again = step === 'writing' && voice.again, { doc } = this.line, inside = this.line.contains(doc.activeElement);
    fill(this.line, [step, problem, reading, again], () => {
      this.time = this.meter = this.slow = undefined;
      if (problem) { this.drawProblem(problem.message, problem.command); return; }
      const mark = this.line.createSpan({ cls: 'crosscheck-voice-mark', attr: { 'aria-hidden': 'true' } });
      const words = this.line.createDiv({ cls: 'crosscheck-voice-words' });
      if (reading) {
        setIcon(mark, 'volume-2');
        words.setText('Reading the answer aloud');
        button(this.line, { text: 'Stop', run: () => voice.speaker.stop() }).dataset.cc = 'stop-reading';
        return;
      }
      if (listening) {
        this.meter = mark.createSpan({ cls: 'crosscheck-meter' });
        for (let i = 0; i < BARS; i++) this.meter.createSpan();
        words.createSpan({ text: 'Listening' });
        this.time = this.line.createSpan({ cls: 'crosscheck-elapsed' });
      } else {
        mark.addClass('crosscheck-ring');
        words.createDiv({ text: again ? 'Trying again to write down what you said' : step === 'writing' ? 'Writing down what you said' : 'Turning the microphone on' });
        if (step === 'writing') this.slow = words.createDiv({ cls: 'crosscheck-faint', text: `${again ? 'There was no answer yet, so another try was started.' : 'The first time,'} macOS may have to download its language model. That can take a few minutes.` });
        this.slow?.toggle(again);
      }
      button(this.line, { text: 'Cancel', label: 'Cancel. What you said is thrown away.', run: () => { voice.cancel(); this.button.focus(); } }).dataset.cc = 'cancel-voice';
    });
    // The button that had the focus was drawn again, or an error with a Close button took its place.
    if (inside && !this.line.contains(doc.activeElement)) this.line.findAll('button').at(-1)?.focus({ preventScroll: true });
    if (this.mine && step !== 'idle') this.startClock(); else this.stopClock?.();
    if (this.mine) this.host.say(problem?.message ?? { idle: '', starting: '', listening: 'Listening.', writing: again ? 'No answer yet. Trying again to write down what you said.' : 'Writing down what you said.' }[step]);
  }

  private drawProblem(message: string, command?: string) {
    const words = this.line.createDiv({ cls: 'crosscheck-voice-words' });
    words.createDiv({ text: message });
    const actions = words.createDiv({ cls: 'crosscheck-actions' });
    if (command) {
      actions.createEl('code', { cls: 'crosscheck-command', text: command });
      button(actions, { text: 'Copy command', run: event => {
        const pressed = event.currentTarget as HTMLElement;
        void actions.win.navigator.clipboard.writeText(command).then(() => tell(pressed, 'Command copied. Paste it into a terminal.'), () => tell(pressed, 'The clipboard is not available.'));
      } });
    }
    button(actions, { text: 'Close', run: () => { this.host.voice.cancel(); this.button.focus(); } }).dataset.cc = 'close-voice';
  }

  private startClock() {
    this.stopClock?.();
    const { win } = this.line, id = win.setInterval(() => this.tick(), 80);
    this.stopClock = () => win.clearInterval(id);
    this.tick();
  }

  private tick() {
    const { voice } = this.host, ms = Date.now() - voice.since, seconds = Math.floor(ms / 1000);
    this.time?.setText(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
    // Speech is mostly quiet in numbers, so small levels are stretched.
    this.meter?.setCssProps({ '--crosscheck-level': Math.sqrt(voice.level).toFixed(2) });
    if (ms > SLOW_MS) this.slow?.show();
  }
}
