import { markedText } from '../../hidden';
import type { AgentView, Plan } from '../../app/agents-contract';
import { button, named, onScreen } from '../dom';
import { hiddenWords } from '../hidden';
import { when } from './progress';

export function explainMarks(parent: HTMLElement, { invisible, earlier }: Plan) {
  if (!invisible.length) return;
  const part = { task: 'the task', instructions: 'the instructions', role: 'the agent’s name or job', folder: 'a folder', note: 'a note' };
  const row = parent.createDiv({ cls: 'crosscheck-marks' });
  row.createEl('strong', { text: 'Also sent: ' + hiddenWords(invisible) + '. ' });
  const places = new Set(invisible.map(e => {
    if (e.part !== 'earlier') return markedText(e.path) || part[e.part];
    const prior = earlier.find(m => m.run === e.path);
    return prior ? 'earlier message from ' + when(prior.startedAt) + ' (' + markedText(prior.task) + ')' : 'an earlier message';
  }));
  row.appendText('Where: ' + [...places].join(', ') + '. Marks like [U+200B] appear only in the preview. The original characters are sent.');
}

/** Opening a different draft, or an older version of the same one, doesn't count. */
export class ExactText {
  private text: HTMLTextAreaElement;
  private toggle: HTMLButtonElement;
  private reminder: HTMLElement;
  private current?: string;
  private inputs = '';
  private name = '';
  private opened = false;
  private marked = false;

  constructor(box: HTMLElement, byRun: HTMLElement, private start: HTMLButtonElement, private hold: () => void) {
    this.text = box.createEl('textarea', { cls: 'crosscheck-exact-text', attr: { readonly: '', spellcheck: 'false' } });
    named(this.text, 'The exact text');
    this.text.hide();
    const row = byRun.createDiv();
    this.reminder = row.createSpan({ text: 'Check the exact text before you run. ' });
    this.toggle = button(row, { text: 'Show the exact text', cls: 'crosscheck-text', action: 'show-text', run: () => {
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
      this.opened = false;
      this.current = plan?.text;
      this.marked = !!plan?.invisible.length;
      this.text.value = plan && this.marked ? markedText(plan.text) : plan?.text ?? '';
    }
    this.show(!!plan && this.toggle.getAttribute('aria-expanded') === 'true');
  }

  reset() {
    this.opened = false;
    this.show(false);
  }

  /** A press that opens the preview cannot also launch a run. */
  checked(plan: Plan) {
    if (this.current !== plan.text || !onScreen(this.start)) return false;
    if (this.opened) return true;
    this.open();
    return false;
  }

  resized() {
    if (!this.marked || !this.opened || onScreen(this.start)) return;
    this.opened = false;
    this.show(this.toggle.getAttribute('aria-expanded') === 'true');
  }

  open() {
    if (!onScreen(this.start)) return;
    this.opened = true;
    this.show(true);
    this.text.scrollIntoView({ block: 'center' });
    this.hold();
  }

  private show(open: boolean) {
    this.start.lastElementChild!.setText(this.opened ? 'Run ' + this.name : 'Check the text');
    this.reminder.toggle(!!this.current && !this.opened);
    this.toggle.toggle(!!this.current);
    this.toggle.setAttr('aria-expanded', String(open));
    this.toggle.lastElementChild!.setText(open ? 'Hide the exact text' : 'Show the exact text');
    this.text.toggle(!!this.current && open);
  }
}
