import { setIcon } from 'obsidian';
import type { AgentRun } from '../../app/agents-contract';
import type { Result } from '../../app/store';
import { plural } from '../dom';
import { ConfirmModal } from '../modals';
import type { Desk } from './desk';

export function lock(control: HTMLButtonElement, blocked: boolean) {
  if (control.disabled === blocked) return;
  control.disabled = blocked;
  const icon = control.find('.crosscheck-icon');
  if (icon) setIcon(icon, blocked ? 'lock' : 'undo-2');
}

export class RunActions {
  private busy = false;
  private error: HTMLElement;
  constructor(private desk: Desk, private pane: HTMLElement, private land: () => void) {
    this.error = pane.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert', tabindex: '-1' } });
    this.error.hide();
  }

  async press(done: string, work: () => Promise<Result>, at: HTMLElement) {
    if (this.busy) return;
    this.busy = true;
    this.error.hide();
    const result = await work();
    this.busy = false;
    if (!result.ok) {
      const row = at.closest('.crosscheck-change');
      if (row?.isConnected) row.append(this.error);
      else this.pane.prepend(this.error);
      this.error.setText(result.message);
      this.error.show();
    }
    this.desk.say(result.ok ? done : result.message);
    this.restore(at);
  }

  private restore(at: HTMLElement) {
    const { doc } = this.pane;
    if (!this.pane.isShown() || (doc.activeElement !== doc.body && doc.activeElement !== at)) return;
    if (this.error.isShown()) this.error.focus();
    else if (doc.activeElement === doc.body) this.land();
  }

  undo(run: AgentRun, at: HTMLElement, index?: number) {
    const all = index === undefined;
    const trashes = all ? run.changes.flatMap(c => c.trashes) : run.changes[index]!.trashes;
    const waiting = all ? run.changes.filter(c => c.state === 'held').length : 0;
    // Bind confirmation to the exact run version whose paths were shown.
    const work = () => this.press('Undone.', () => this.desk.agents.undo(run.id, run.version, { change: index, trash: trashes.length > 0 }), at);
    if (!trashes.length && !waiting) { void work(); return; }
    new ConfirmModal(this.desk.app, at, {
      title: all ? 'Undo the whole run?' : 'Undo this note?',
      text: trashes.length ? 'Undo moves these notes to the trash:' : '', items: trashes,
      more: waiting ? `${plural(waiting, 'change')} that still ${waiting === 1 ? 'waits' : 'wait'} for you will be canceled.` : '',
      action: 'Undo', run: async () => { await work(); return ''; }, closed: () => this.restore(at),
    }).open();
  }
}
