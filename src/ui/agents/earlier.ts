import type { AgentRun, Plan } from '../../app/agents-contract';
import { markedText } from '../../hidden';
import { button, list, plural } from '../dom';
import { RUN_STATES, disclosure, when } from './progress';

/** Always describe what the plan includes, not what the user asked to include. */
export function earlierChoices(parent: HTMLElement, { earlier }: Plan, runs: AgentRun[], choose: (run?: AgentRun) => void, hold: () => void) {
  const other = runs.filter(run => !earlier.some(e => e.run === run.id));
  if (!earlier.length && !other.length) return;
  const box = parent.createDiv({ cls: 'crosscheck-history' });
  const cls = 'crosscheck-text crosscheck-history-action';
  if (earlier.length) {
    button(box, { cls, text: 'Leave all out for this task', action: 'omit-all', run: () => choose() });
    box.createDiv({ cls: 'crosscheck-faint', text: 'A message you leave out individually stays out until you add it back.' });
  }
  for (const entry of earlier) {
    const run = runs.find(r => r.id === entry.run);
    const row = box.createDiv({ cls: 'crosscheck-history-item', attr: { 'data-earlier': entry.run } });
    row.createDiv({ text: when(entry.startedAt) + ' · ' + markedText(entry.task) });
    if (entry.included && run) {
      const record = entry.notes.length ? 'Changes: ' + list(entry.notes.map(markedText))
        : run.noteChanges === 'none' ? 'No notes changed' : 'No record of changes';
      row.createDiv({ cls: 'crosscheck-faint', text: [RUN_STATES[run.state], entry.reply ? 'With reply' : 'No reply',
        plural(entry.size, 'character'), record].join(' · ') });
    }
    if (entry.message) row.createDiv({ cls: 'crosscheck-skipped', text: markedText(entry.message) });
    if (run) button(row, { cls, text: 'Leave out', action: 'omit-one', run: () => choose(run) });
  }
  if (earlier.length > 2) {
    const text = 'Show ' + (earlier.length - 2) + ' more';
    const more = button(box.createDiv({ cls: 'crosscheck-history-more' }), { text, cls: 'crosscheck-text', action: 'more-earlier', run: () => {
      const expanded = box.classList.toggle('is-expanded');
      more.setAttr('aria-expanded', String(expanded));
      more.lastElementChild!.setText(expanded ? 'Show fewer' : text);
      hold();
    } });
    more.setAttr('aria-expanded', 'false');
  }
  if (!other.length) return;
  const { details } = disclosure(box, 'Add earlier messages');
  details.addEventListener('toggle', hold);
  const options = details.createDiv({ cls: 'crosscheck-history-options' });
  for (const run of other) {
    const row = options.createDiv({ cls: 'crosscheck-history-item', attr: { 'data-option': run.id } });
    row.createSpan({ text: when(run.startedAt) + ' · ' + markedText(run.task.slice(0, 80)) + ' ' });
    button(row, { cls, text: run.leftOut ? 'Add back' : 'Add', action: 'add-earlier', run: () => choose(run) });
  }
}
