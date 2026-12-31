import type { AgentRun, EarlierMessage, Plan } from '../../app/agents-contract';
import { markedText } from '../../hidden';
import { button, list, plural } from '../dom';
import { RUN_STATES, disclosure, when } from './progress';

const letters = new Intl.Segmenter('en');
function firstLine(text: string) {
  const line = text.split(/\r?\n/, 1)[0]!;
  const end = line.length > 96 ? letters.segment(line).containing(96)!.index : line.length;
  return markedText(line.slice(0, end).trimEnd()) + (end < line.length ? '…' : '');
}

/** Follow only the messages that actually went with a run, not the ones above it on screen. */
function withLeftOut(runs: AgentRun[]) {
  const following = new Map<string, string[]>(), warn = new Set<string>();
  for (const run of runs) {
    for (const id of run.took) {
      const next = following.get(id) ?? [];
      next.push(run.id);
      following.set(id, next);
    }
  }
  const add = (id: string) => { for (const next of following.get(id) ?? []) warn.add(next); };
  for (const run of runs) if (run.leftOut) add(run.id);
  for (const id of warn) add(id);
  return warn;
}

/** Always describe what the plan includes, not what the user asked to include. */
export function earlierChoices(parent: HTMLElement, { earlier, omitted }: Plan, runs: AgentRun[],
  choose: (run?: AgentRun, restore?: EarlierMessage) => void, show: (entry: EarlierMessage) => void, hold: () => void) {
  const included = earlier.filter(e => e.included);
  const out = [...earlier.filter(e => !e.included && !runs.find(run => run.id === e.run)?.leftOut), ...omitted];
  const listed = new Set([...included, ...out].map(e => e.run));
  const other = runs.filter(run => !listed.has(run.id));
  if (!included.length && !out.length && !other.length) return;
  const box = parent.createDiv({ cls: 'crosscheck-history' });
  const cls = 'crosscheck-text crosscheck-history-action';
  const warn = withLeftOut(runs);
  const describe = (row: HTMLElement, run: AgentRun) => {
    if (run.reply) row.createDiv({ cls: 'crosscheck-reply-line', text: 'Reply: ' + firstLine(run.reply) });
    if (warn.has(run.id)) row.createDiv({ cls: 'crosscheck-skipped', text: 'Written with the message you left out in view. It can quote it.' });
  };
  const excluded = out.filter(e => !e.changed);
  if (excluded.length) {
    const reasons = new Set(excluded.map(e => markedText(e.message.replace(/^Left out: /, ''))));
    box.createDiv({ cls: 'crosscheck-skipped', text: plural(excluded.length, 'earlier message') + ' left out: ' + [...reasons].join(' ') });
  }
  for (const entry of out.filter(e => e.changed)) {
    const run = runs.find(r => r.id === entry.run);
    const row = box.createDiv({ cls: 'crosscheck-history-item', attr: { 'data-omitted': entry.run } });
    row.createDiv({ text: when(entry.startedAt) + ' · ' + markedText(entry.task || 'A passed reply') });
    row.createDiv({ cls: 'crosscheck-skipped', text: markedText(entry.message) });
    if (run) {
      describe(row, run);
      button(row, { cls, text: 'Add back', action: 'restore-earlier', run: () => choose(run, entry) });
    }
  }
  if (included.length) {
    button(box, { cls, text: 'Leave all out for this task', action: 'omit-all', run: () => choose() });
    box.createDiv({ cls: 'crosscheck-faint', text: 'A message you leave out individually stays out until you add it back. Anything built on it is left out with it.' });
  }
  for (const entry of included) {
    const run = runs.find(r => r.id === entry.run);
    const row = box.createDiv({ cls: 'crosscheck-history-item', attr: { 'data-earlier': entry.run } });
    row.createDiv({ text: when(entry.startedAt) + ' · ' + markedText(entry.task || 'A passed reply') });
    if (run) {
      const record = entry.notes.length ? 'Changes: ' + list(entry.notes.map(markedText))
        : run.noteChanges === 'none' ? 'No notes changed' : 'No record of changes';
      row.createDiv({ cls: 'crosscheck-faint', text: [RUN_STATES[run.state], entry.reply ? 'With reply' : 'No reply',
        plural(entry.size, 'character'), record].join(' · ') });
      describe(row, run);
    }
    if (entry.message) row.createDiv({ cls: 'crosscheck-skipped', text: markedText(entry.message) });
    const actions = row.createDiv({ cls: 'crosscheck-history-actions' });
    if (entry.at) button(actions, { cls, text: 'Show in the text', action: 'show-earlier', run: () => show(entry) });
    if (run) button(actions, { cls, text: 'Leave out', action: 'omit-one', run: () => choose(run) });
  }
  if (included.length > 2) {
    const text = 'Show ' + (included.length - 2) + ' more';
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
    row.createDiv({ text: when(run.startedAt) + ' · ' + firstLine(run.task || 'A passed reply') });
    describe(row, run);
    button(row, { cls, text: run.leftOut ? 'Add back' : 'Add', action: 'add-earlier', run: () => choose(run) });
  }
}
