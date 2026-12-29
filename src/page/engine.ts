import type { NewTurn, PageEngine, TurnResult } from './contract';
import type { DecisionId, ItemId, Page, ProposalId, TurnId } from './model';
import { Edits } from './edits';
import { field, inert } from './markdown';
import { check, readReply } from './reply';
import { challenged, flag, scan } from './scan';
import type { Document } from './scan';

const notOurs = 'This note does not have the Crosscheck property.';
const no = (why: string) => ({ ok: false as const, why });
const quote = (text: string) => text.split('\n').map(line => '> ' + line).join('\n');
const link = (id: string, by?: string) => '[[#^' + id + (by ? '|' + field(by).replace(/[\]|]/g, '') : '') + ']]';
const rests = (ids: ItemId[]) => ids.length ? '\n  - rests on ' + ids.map(id => link(id)).join(', ') : '';

function heading(turn: Omit<NewTurn, 'question'>, id: TurnId) {
  const model = turn.model ? ' (' + field(turn.model) + ')' : '';
  return '### ' + field(turn.at) + ' ' + field(turn.by) + model + ' ^' + id + '\n\n';
}

function question(turn: NewTurn, id: TurnId) {
  return heading(turn, id) + '> [!question] You asked\n' + quote(inert(turn.question)) + '\n\n';
}

function outcome(result: TurnResult, by: string): string {
  if (result.state === 'answered') {
    return '> [!quote] ' + by + ' answered\n' + quote(inert(result.answer.reply));
  }
  const title = result.state === 'failed' ? '[!failure] No answer from ' + by
    : result.state === 'stopped' ? '[!failure] You stopped ' + by : '[!warning] Interrupted';
  return '> ' + title + '\n> ' + field(result.message) + (result.partial ? '\n' + quote(inert(result.partial)) : '');
}

function suggestions(doc: Document, edits: Edits, result: TurnResult, by: string, ids: ProposalId[]) {
  if (result.state !== 'answered') return '';
  const comments = result.answer.comments.map(field);
  const candidates = check(doc.page, result.answer.proposals, comments);
  const rows = candidates.map(p => {
    const id = edits.next('p');
    ids.push(id);
    let label = '**Proposed** ' + p.kind;
    if (p.kind === 'challenge') {
      label = '**Challenge** to';
      const decision = doc.page.decisions.find(d => d.id === p.target);
      if (decision && !doc.problem) {
        edits.after(doc.items.get(decision)!.line, '  - challenged in ' + link(id, by) + ': ' + p.text);
      }
    }
    const target = p.target ? ' ' + link(p.target) : '';
    const source = p.source ? '\n  - source given by the model, not checked: ' + p.source : '';
    return '- ' + label + target + ': ' + p.text + ' ^' + id + rests(p.restsOn) + source;
  });
  for (const comment of comments) rows.push('- **Comment** ' + comment);
  return rows.length ? '\n\n' + rows.join('\n') : '';
}

function restingOn(page: Page, id: DecisionId): ItemId[] {
  const children = new Map<ItemId, ItemId[]>();
  for (const item of [...page.decisions, ...page.questions, ...page.next]) {
    if (!item.id) continue;
    for (const parent of item.restsOn) {
      const group = children.get(parent) ?? [];
      group.push(item.id);
      children.set(parent, group);
    }
  }
  const seen = new Set<ItemId>([id]);
  // Iterating the growing set visits each item once, even in a dependency cycle.
  for (const parent of seen) for (const child of children.get(parent) ?? []) seen.add(child);
  return [...seen].slice(1);
}

export const engine: PageEngine = {
  readReply, restingOn,

  create({ title, date, goal, sample }) {
    return ['---', 'crosscheck: 1', 'created: ' + field(date), ...(sample ? ['sample: true'] : []),
      '---', '# ' + field(title), '', '## Goal', inert(goal), '', '## Decided', '', '## Open', '',
      '## Next', '', '## Thread', ''].join('\n');
  },

  parse(text) {
    const doc = scan(text);
    if (!doc.ours) return { ok: false, reason: 'not-ours', why: notOurs };
    if (doc.problem) return { ok: false, reason: 'unreadable', why: doc.problem };
    return { ok: true, page: doc.page };
  },

  begin(text, turn, run) {
    const doc = scan(text);
    if (!doc.ours) return no(notOurs);
    const edits = new Edits(text, doc);
    if (!doc.problem) {
      for (const [item, { line }] of doc.items) {
        if (item.id) continue;
        const prefix = 'challenges' in item ? 'd' : 'done' in item ? 'n' : 'q';
        edits.change(line.end, line.end, ' ^' + edits.next(prefix));
      }
    }
    const id = edits.next('t');
    edits.add('Thread', question(turn, id) + '> [!todo] Waiting for ' + field(turn.by) +
      '\n> Run ' + field(run.device) + ', gives up at ' + field(run.until));
    return edits.done(id);
  },

  finish(text, id, turn, result) {
    const doc = scan(text);
    if (!doc.ours) return no(notOurs);
    const edits = new Edits(text, doc);
    const found = doc.problem ? undefined : doc.turns.get(id);
    // After deletion a new turn can have the same ID. Don't overwrite that run.
    const entry = found?.turn.at === turn.at && found.turn.by === field(turn.by) ? found : undefined;
    if (entry?.outcome && entry.turn.state !== 'waiting') return no('This turn is no longer waiting.');
    const proposals: ProposalId[] = [];
    const by = field(turn.by);
    const content = outcome(result, by) + suggestions(doc, edits, result, by, proposals);
    if (entry?.outcome) {
      // Only our two lines, not the entire turn: the question may have been edited.
      if (entry.outcome.text === '> [!todo] Waiting for ' + by) {
        edits.change(entry.outcome.start, (entry.mark ?? entry.outcome).end, content);
      } else {
        // The user wrote on the status line itself. Keep the whole line.
        edits.change(entry.outcome.start, entry.outcome.start, content + '\n\n');
      }
    } else {
      id = edits.next('t');
      edits.add('Thread', question(turn, id) + content);
    }
    return edits.done({ turn: id, proposals });
  },

  paste(text, { from, at, chat }) {
    const doc = scan(text);
    if (!doc.ours) return no(notOurs);
    const edits = new Edits(text, doc), id = edits.next('t');
    edits.add('Thread', heading({ at, by: from }, id) + '> [!quote] Pasted from ' + field(from) + '\n' + quote(inert(chat)));
    return edits.done(id);
  },

  settle(text, id, choice) {
    const doc = scan(text);
    if (!doc.ours || doc.problem) return no(doc.problem ?? notOurs);
    const row = doc.proposals.get(id);
    if (!row || row.proposal.state !== 'pending') return no('This proposal is gone or has already been settled.');
    const { proposal, line, turn } = row;
    if (proposal.kind === 'challenge') return no('Choose whether to keep or reopen this decision.');
    const edits = new Edits(text, doc);
    edits.status(line, 'Proposed', choice.accept ? 'Accepted' : 'Rejected');
    if (!choice.accept) return edits.done(null);
    const label = field(choice.text ?? proposal.text);
    if (!label) return no('Enter some text before accepting.');
    let became: ItemId;
    if (proposal.kind === 'close') {
      const q = doc.page.questions.find(q => q.id === proposal.target);
      if (!q?.id || q.state !== 'open') return no('This question is gone or already answered.');
      became = q.id;
      edits.after(doc.items.get(q)!.line, '  - answered: ' + label + rests(proposal.restsOn));
    } else {
      const [section, prefix] = proposal.kind === 'decide' ? ['Decided', 'd'] as const
        : proposal.kind === 'open' ? ['Open', 'q'] as const : ['Next', 'n'] as const;
      became = edits.next(prefix);
      const bullet = prefix === 'n' ? '- [ ] ' : '- ';
      edits.add(section, bullet + label + ' ^' + became + '\n  - from ' + link(turn.id, turn.by) + rests(proposal.restsOn));
    }
    edits.after(line, '  - became ' + link(became));
    return edits.done(became);
  },

  answerChallenge(text, id, answer) {
    const doc = scan(text);
    if (!doc.ours || doc.problem) return no(doc.problem ?? notOurs);
    const row = doc.proposals.get(id);
    const decision = doc.page.decisions.find(d => d.challenges.some(c => c.proposal === id));
    if (!row || !decision?.id) return no('This challenge is gone or has already been settled.');
    const edits = new Edits(text, doc);
    const { line, details } = doc.items.get(decision)!;
    const marker = details.find(d => challenged(d.body) === id)!.line;
    const start = marker.start + marker.text.indexOf('challenged in');
    const keep = answer === 'keep';
    edits.change(start, start + 'challenged in'.length, keep ? 'kept after' : 'reopened after');
    edits.status(row.line, 'Challenge', keep ? 'Kept' : 'Reopened');
    const flagged: ItemId[] = [];
    if (!keep) {
      const question = edits.next('q');
      const label = decision.text;
      const pos = line.start + line.text.lastIndexOf(label, line.text.lastIndexOf('^') - label.length);
      edits.change(pos, pos + label.length, '~~' + label + '~~');
      edits.after(line, '  - reopened as ' + link(question));
      edits.after(row.line, '  - became ' + link(question));
      edits.add('Open', '- ' + field(label) + (label.endsWith('?') ? '' : '?') + ' ^' + question +
        '\n  - from ' + link(decision.id));
      const affected = new Set(restingOn(doc.page, decision.id));
      for (const [item, { line }] of doc.items) {
        if (!item.id || !affected.has(item.id) || item.checkAgain.includes(decision.id)) continue;
        flagged.push(item.id);
        edits.after(line, '  - check again: ' + link(decision.id) + ' was reopened');
      }
    }
    return edits.done({ flagged });
  },

  stillHolds(text, id) {
    const doc = scan(text);
    if (!doc.ours || doc.problem) return no(doc.problem ?? notOurs);
    const edits = new Edits(text, doc);
    for (const [item, { details }] of doc.items) {
      if (item.id !== id || !item.checkAgain.length) continue;
      for (const d of details) if (flag(d.body)) edits.remove(d.line);
      return edits.done(undefined);
    }
    return no('This item is gone or no longer needs another look.');
  },
};
