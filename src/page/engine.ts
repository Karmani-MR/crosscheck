import type { NewTurn, PageEngine, TurnResult } from './contract';
import type { DecisionId, ItemId, Page, ProposalId, TurnId } from './model';
import { Edits } from './edits';
import { externalField, field, newlines, plain, store } from './markdown';
import { check, readReply } from './reply';
import { blockId, challenged, flag, scan } from './scan';
import type { Document } from './scan';

const notOurs = 'This note does not have the Crosscheck property.';
const no = (why: string) => ({ ok: false as const, why });
const link = (id: string, by?: string) => '[[#^' + id + (by ? '|' + field(by).replace(/[\]|]/g, '') : '') + ']]';
const rests = (ids: ItemId[]) => ids.length ? '\n  - rests on ' + ids.map(id => link(id)).join(', ') : '';

function heading(turn: Omit<NewTurn, 'question'>, id: TurnId, by = field(turn.by)) {
  const model = turn.model ? ' (' + field(turn.model) + ')' : '';
  return '### ' + field(turn.at) + ' ' + by + model + ' ^' + id + '\n\n';
}

function question(turn: NewTurn, id: TurnId) {
  return heading(turn, id) + '> [!question] You asked\n\n' + store(turn.question) + '\n\n';
}

function outcome(result: TurnResult, by: string): string {
  if (result.state === 'answered') {
    return '> [!quote] ' + by + ' answered\n\n' + store(result.answer.reply);
  }
  const title = result.state === 'failed' ? '[!failure] No answer from ' + by
    : result.state === 'stopped' ? '[!failure] You stopped ' + by : '[!warning] Interrupted';
  return '> ' + title + '\n\n' + store(result.message) +
    (result.partial ? '\n\n> [!quote] Partial answer\n\n' + store(result.partial) : '');
}

function suggestions(doc: Document, edits: Edits, result: TurnResult, by: string, ids: ProposalId[]) {
  if (result.state !== 'answered') return '';
  const comments = [...result.answer.comments];
  const candidates = check(doc.page, result.answer.proposals, comments);
  const rows = candidates.map(p => {
    const id = edits.next('p');
    const labelText = externalField(p.text);
    ids.push(id);
    let label = '**Proposed** ' + p.kind;
    if (p.kind === 'challenge') {
      label = '**Challenge** to';
      const decision = doc.page.decisions.find(d => d.id === p.target);
      if (decision) {
        edits.after(doc.items.get(decision)!.last, '  - challenged in ' + link(id, by) + ': ' + labelText);
      }
    }
    const target = p.target ? ' ' + link(p.target) : '';
    const source = p.source ? '\n  - source given by the model, not checked: ' + externalField(p.source) : '';
    return '- ' + label + target + ': ' + labelText + ' ^' + id + rests(p.restsOn) + source;
  });
  for (const comment of comments) rows.push('- **Comment** ' + externalField(comment));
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

// A pending proposal may outlive a dependency. Check at acceptance, not just at reopening.
function dependencies(page: Page, ids: ItemId[], flagged: DecisionId[] = []) {
  let details = rests(ids);
  if (!ids.length) return details;
  const items = new Map([...page.decisions, ...page.questions, ...page.next].map(item => [item.id, item]));
  const seen = new Set(ids);
  for (const id of seen) {
    const item = items.get(id);
    if (!item) continue;
    if ('challenges' in item && item.state === 'reopened' && item.id && !flagged.includes(item.id)) {
      details += '\n  - check again: ' + link(item.id) + ' was reopened';
    }
    for (const parent of item.restsOn) seen.add(parent);
  }
  return details;
}

export const engine: PageEngine = {
  readReply, restingOn,

  create({ title, date, goal, sample }) {
    return ['---', 'crosscheck: 1', 'created: ' + field(date), ...(sample ? ['sample: true'] : []),
      '---', '# ' + field(title), '', '## Goal', newlines(goal).split('\n').map(field).join('\n'), '', '## Decided', '', '## Open', '',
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
    if (doc.problem) return no(doc.problem);
    const edits = new Edits(text, doc);
    for (const [item, { line, last }] of doc.items) {
      if (item.id || blockId.test(line.text) || blockId.test(last.text)) continue;
      const prefix = 'challenges' in item ? 'd' : 'done' in item ? 'n' : 'q';
      edits.change(last.end, last.end, ' ^' + edits.next(prefix));
    }
    const id = edits.next('t');
    edits.add('Thread', question(turn, id) + '> [!todo] Waiting for ' + field(turn.by) +
      '\n> Run ' + field(run.device) + ', gives up at ' + field(run.until));
    return edits.done(id);
  },

  finish(text, id, turn, result, run) {
    const doc = scan(text);
    if (!doc.ours) return no(notOurs);
    if (doc.problem) return no(doc.problem);
    const edits = new Edits(text, doc);
    const found = doc.turns.get(id);
    // After deletion a new turn can have the same ID. Don't overwrite that run.
    const mark = found?.turn.run;
    const sameRun = !run || !mark || (mark.device === run.device && mark.until === run.until);
    const entry = sameRun && found?.turn.at === turn.at && (found.turn.by === turn.by || found.turn.by === field(turn.by))
      ? found : undefined;
    if (entry?.turn.damaged) return no('The saved question is damaged. Its text was not changed.');
    if (entry?.outcome && entry.turn.state !== 'waiting') return no('This turn is no longer waiting.');
    const proposals: ProposalId[] = [];
    const by = field(turn.by);
    const content = outcome(result, by) + suggestions(doc, edits, result, by, proposals);
    if (entry?.outcome) {
      // Only our two lines, not the entire turn: the question may have been edited.
      if (entry.outcome.text === '> [!todo] Waiting for ' + by) {
        const end = (entry.mark ?? entry.outcome).end;
        // Keep adjacent user quotations separate from the new answer.
        const gap = /^(?:\r\n?|\n)>/.test(text.slice(end, end + 3)) ? '\n' : '';
        edits.change(entry.outcome.start, end, content + gap);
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
    if (doc.problem) return no(doc.problem);
    const edits = new Edits(text, doc), id = edits.next('t');
    const by = externalField(from) || 'another chat';
    edits.add('Thread', heading({ at, by: from }, id, by) + '> [!quote] Pasted from ' + by + '\n\n' + store(chat));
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
    const label = externalField(choice.text ?? plain(proposal.text));
    if (!label) return no('Enter some text before accepting.');
    let became: ItemId;
    if (proposal.kind === 'close') {
      const q = doc.page.questions.find(q => q.id === proposal.target);
      if (!q?.id || q.state !== 'open') return no('This question is gone or already answered.');
      became = q.id;
      edits.after(doc.items.get(q)!.last, '  - answered: ' + label + dependencies(doc.page, proposal.restsOn, q.checkAgain));
    } else {
      const [section, prefix] = proposal.kind === 'decide' ? ['Decided', 'd'] as const
        : proposal.kind === 'open' ? ['Open', 'q'] as const : ['Next', 'n'] as const;
      became = edits.next(prefix);
      const bullet = prefix === 'n' ? '- [ ] ' : '- ';
      edits.add(section, bullet + label + ' ^' + became + '\n  - from ' + link(turn.id, turn.by) +
        dependencies(doc.page, proposal.restsOn));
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
    const { last, start, end, details } = doc.items.get(decision)!;
    const keep = answer === 'keep';
    // Keeping addresses one objection. Reopening resolves all with the same new question.
    const question = keep ? undefined : edits.next('q');
    const resolved = new Set(keep ? [id] : decision.challenges.map(c => c.proposal));
    for (const proposal of resolved) {
      const suggestion = doc.proposals.get(proposal)!;
      edits.status(suggestion.line, 'Challenge', keep ? 'Kept' : 'Reopened');
      if (question) edits.after(suggestion.line, '  - became ' + link(question));
    }
    for (const detail of details) {
      const proposal = challenged(detail.body);
      if (!proposal || !resolved.has(proposal)) continue;
      const start = detail.line.start + detail.line.text.indexOf('challenged in');
      edits.change(start, start + 'challenged in'.length, keep ? 'kept after' : 'reopened after');
    }
    const flagged: ItemId[] = [];
    if (question) {
      // A trailing < is safe only until the closing ~~ or ? is appended.
      const label = decision.text.replace(/<$/, '&lt;');
      if (!label) return no('Give the decision some text before reopening it.');
      const startsTilde = text[start] === '~';
      const tail = text[end - 1] === '<' ? '&lt;' : text[end - 1] === '~' && end - start > 1 ? '&#126;' : '';
      edits.change(start, start + Number(startsTilde), startsTilde ? '~~&#126;' : '~~');
      edits.change(end - (tail ? 1 : 0), end, tail + '~~');
      edits.after(last, '  - reopened as ' + link(question));
      edits.add('Open', '- ' + label + (label.endsWith('?') ? '' : '?') + ' ^' + question +
        '\n  - from ' + link(decision.id));
      const affected = new Set(restingOn(doc.page, decision.id));
      for (const [item, { last }] of doc.items) {
        if (!item.id || !affected.has(item.id) || item.checkAgain.includes(decision.id)) continue;
        flagged.push(item.id);
        edits.after(last, '  - check again: ' + link(decision.id) + ' was reopened');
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
