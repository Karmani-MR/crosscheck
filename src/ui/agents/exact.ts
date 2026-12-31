import { hiddenCharacters, markedText } from '../../hidden';
import type { AgentView, EarlierMessage, Plan } from '../../app/agents-contract';
import { button, named, onScreen, plural } from '../dom';
import { hiddenWords } from '../hidden';
import { relabel } from './guard';
import { when } from './progress';
import { Seen } from './seen';

export function explainMarks(parent: HTMLElement, { invisible, earlier }: Plan) {
  if (!invisible.length) return;
  const part = { task: 'the task', instructions: 'the instructions', role: 'the teammate’s name or role', folder: 'a folder', note: 'a note', earlier: 'an earlier message' };
  const row = parent.createDiv({ cls: 'crosscheck-marks' });
  row.createEl('strong', { text: 'Also sent: ' + hiddenWords(invisible) + '. ' });
  const places = new Set(invisible.map(e => {
    if (e.part !== 'earlier') return markedText(e.path) || part[e.part];
    const prior = earlier.find(m => m.run === e.path);
    return prior ? 'earlier message from ' + when(prior.startedAt) + ' (' + markedText(prior.task || 'a passed reply') + ')' : 'an earlier message';
  }));
  row.appendText('Where: ' + [...places].join(', ') + '. Marks like [U+200B] appear only in the preview. The original characters are sent.');
}

/**
 * The text that goes out. By default one press on Run sends it, and this only shows it when asked. With "Let me review
 * the text before each send" on, a run needs every private line to have been on screen. Another draft, or an older
 * version of the same one, doesn't count.
 */
export class ExactText {
  private text: HTMLTextAreaElement;
  private heading: HTMLElement;
  private replies: EarlierMessage[] = [];
  private toggle: HTMLButtonElement;
  private reminder: HTMLElement;
  private current?: string;
  private inputs = '';
  private name = '';
  private marked = false;
  /** A press has already brought this text into view, so the next one moves on in it. */
  private brought = false;
  readonly seen = new Seen(() => this.label());

  constructor(box: HTMLElement, byRun: HTMLElement, private start: HTMLButtonElement, private hold: () => void, private review: () => boolean) {
    this.heading = box.createDiv({ cls: 'crosscheck-exact-replies' });
    this.heading.createSpan();
    button(this.heading, { text: 'Show first reply', action: 'first-reply', cls: 'crosscheck-text crosscheck-history-action',
      run: () => this.open(this.replies.at(-1)) });
    this.text = box.createEl('textarea', { cls: 'crosscheck-exact-text', attr: { readonly: '', spellcheck: 'false' } });
    named(this.text, 'The exact text');
    this.text.hide();
    this.seen.watch(this.text);
    const row = byRun.createDiv();
    this.reminder = row.createSpan({ text: 'Check the exact text before you run. ' });
    this.toggle = button(row, { text: 'Show the exact text', cls: 'crosscheck-text', action: 'show-text', once: true, run: () => {
      const open = this.toggle.getAttribute('aria-expanded') !== 'true';
      if (open) this.open();
      else { this.show(false); this.hold(); }
    } });
    this.show(false);
  }

  draw(plan: Plan | undefined, agent: AgentView, task: string, notes: string[]) {
    const inputs = JSON.stringify([agent.version, task, notes, plan?.earlier]);
    this.name = agent.name;
    if (this.current !== plan?.text || inputs !== this.inputs) {
      this.inputs = inputs;
      // An expanded box can be far off screen. A change always needs a fresh check.
      this.forget();
      this.current = plan?.text;
      this.replies = plan?.earlier.filter(e => e.included && e.reply) ?? [];
      this.heading.firstElementChild!.setText('Includes ' + plural(this.replies.length, 'earlier reply', 'earlier replies') + '. ');
      this.marked = !!plan?.invisible.length;
      this.text.value = plan && this.marked ? markedText(plan.text) : plan?.text ?? '';
    }
    this.show(!!plan && this.toggle.getAttribute('aria-expanded') === 'true');
  }

  reset() {
    this.forget();
    this.show(false);
  }

  private forget() {
    this.brought = false;
    this.seen.reset();
  }

  /** Invisible characters are checked again after the screen was away, as before. */
  resized() {
    if (!this.marked || !this.seen.done || onScreen(this.start)) return;
    this.forget();
    this.show(this.toggle.getAttribute('aria-expanded') === 'true');
  }

  /** A press that opens the preview, or moves it on to what was not shown yet, cannot also launch a run. */
  checked(plan: Plan) {
    if (this.current !== plan.text || !onScreen(this.start)) return false;
    if (!this.review()) return true;
    // Only what was seen before this press counts, and it must still be so.
    const seen = this.seen.done;
    this.seen.look();
    if (seen && this.seen.done) return true;
    this.open();
    return false;
  }

  open(entry?: EarlierMessage) {
    if (!onScreen(this.start)) return;
    if (entry && !entry.at) return;
    const fresh = !this.brought || this.toggle.getAttribute('aria-expanded') !== 'true';
    this.brought = true;
    this.show(true);
    if (entry?.at) {
      this.jump(entry);
      this.top();
    } else if (fresh) this.top(); // First the top of what is shown; later presses move on to the lines not seen yet.
    else if (this.seen.done) this.text.scrollIntoView({ block: 'nearest' });
    else this.seen.next();
    this.hold();
  }

  private top() {
    if (this.replies.length) this.heading.scrollIntoView({ block: 'start' });
    else this.text.scrollIntoView({ block: 'center' });
  }

  private jump(entry: EarlierMessage) {
    const { text, current } = this;
    if (!entry.at || !current) return;
    // Offsets come from the packet, never a search for words a task or another reply could repeat.
    const { start, reply, end } = entry.at;
    const marks = this.marked ? hiddenCharacters(current) : [];
    const offset = (at: number) => {
      let n = current.slice(0, at).replace(/\r\n/g, '\n').length;
      for (const mark of marks) if (mark.index < at) n += mark.code.length + 2 - mark.length;
      return n;
    };
    const from = offset(entry.reply ? reply : start);
    text.focus({ preventScroll: true });
    text.setSelectionRange(from, offset(end), 'backward');
    // A textarea has no child nodes. Measure wrapped lines at the same width, without touching its value.
    const measure = text.cloneNode(false) as HTMLTextAreaElement;
    Object.assign(measure.style, { position: 'absolute', visibility: 'hidden', width: text.offsetWidth + 'px', height: '0', minHeight: '0', overflowY: 'scroll' });
    measure.value = text.value.slice(0, from);
    text.after(measure);
    text.scrollTop = measure.scrollHeight - 3 * parseFloat(text.win.getComputedStyle(text).lineHeight);
    measure.remove();
  }

  private show(open: boolean) {
    this.label();
    this.toggle.toggle(!!this.current);
    this.toggle.setAttr('aria-expanded', String(open));
    this.toggle.lastElementChild!.setText(open ? 'Hide the exact text' : 'Show the exact text');
    this.heading.toggle(open && !!this.replies.length);
    this.text.toggle(!!this.current && open);
  }

  label() {
    const ready = !this.review() || this.seen.done, open = this.toggle.getAttribute('aria-expanded') === 'true', { unread } = this.seen;
    relabel(this.start, ready ? 'Run ' + this.name : 'Check the text', ready ? 'run' : 'check-run', this.hold);
    this.reminder.setText(!open ? 'Check the exact text before you run. '
      : 'Scroll through the whole exact text before you run. ' + (unread ? plural(unread, 'line') + ' not shown yet. ' : ''));
    this.reminder.toggle(!!this.current && !ready);
  }
}
