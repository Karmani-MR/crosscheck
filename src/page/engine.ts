import type { AnswerFile, NewTurn, PageEngine, TurnResult } from './contract';
import { MAX_QUESTION_BYTES } from './contract';
import type { DecisionId, ItemId, Page, ProposalId, RunMark, TurnId } from './model';
import { Edits } from './edits';
import { noteGoal, noteLine } from './markdown';
import { check, readReply } from './reply';
import { asQuestion, blockId, damagedId, flag, scan } from './scan';
import { untouched } from './title';
import { decode, exact as wording, indexLine, receipt, record } from './records';
import type { Saved } from './records';

const notOurs = 'This note does not have the Crosscheck property.';
const no = (why: string) => ({ ok: false as const, why });
const link = (id: string) => '[[#^' + id + ']]';
const rests = (ids: ItemId[]) => ids.length ? '\n  - rests on ' + ids.map(link).join(', ') : '';

function waiting(id: TurnId, turn: NewTurn, run: RunMark): Saved {
  const { at, by, model, question } = turn;
  return { id, at, by, model, question, state: 'waiting', run: { device: run.device, until: run.until }, reply: '', proposals: [] };
}

function completed(id: TurnId, turn: NewTurn, result: TurnResult, page: Page, edits: Edits): Saved {
  const { at, by, question } = turn;
  const model = result.state === 'answered' && result.model || turn.model;
  const base = { id, at, by, model, question };
  if (result.state !== 'answered') {
    return { ...base, state: result.state, reply: result.partial, message: result.message, proposals: [] };
  }
  const comments = [...result.answer.comments];
  const proposals = check(page, result.answer.proposals, comments).map(p => ({ ...p, id: edits.next('p') }));
  const reply = [result.answer.reply, ...comments.map(c => '**Comment** ' + c)].filter(Boolean).join('\n\n');
  return { ...base, state: 'answered', reply, proposals };
}

function index(t: Saved, file: AnswerFile) {
  return [indexLine(t, file.name), ...t.proposals.map(p => receipt(p))].join('\n');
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

  create({ title, date, goal, sample, from }) {
    const source = from && !/[\r\n]/.test(from) ? 'From ' + from + '\n\n' : '';
    const heading = noteLine(title), lines = noteGoal(goal);
    const file = heading !== title || lines !== goal ? record({ title, goal: source + goal }) : undefined;
    const text = ['---', 'crosscheck: 2', 'created: ' + noteLine(date), ...(sample ? ['sample: true'] : []),
      ...(file ? ['exact: ' + file.name] : []),
      '---', '# ' + heading, '', '## Goal', source + lines, '', '## Decided', '', '## Open', '',
      '## Next', '', '## Thread', ''].join('\n');
    return { text, ...(file ? { record: file } : {}) };
  },

  parse(text, records) {
    const doc = scan(text, records);
    if (!doc.ours) return { ok: false, reason: 'not-ours', why: notOurs, names: [] };
    if (doc.problem) return { ok: false, reason: 'unreadable', why: doc.problem, names: [] };
    return { ok: true, page: doc.page, names: doc.names };
  },

  apply(text, edit, written) {
    if (text !== edit.before) return no('The note changed. Check the latest version and try again.');
    if (edit.record && (written?.name !== edit.record.name || written.body !== edit.record.body ||
        !(decode(written.name, written.body) || wording(written.name, written.body)))) return no('The answer file could not be verified.');
    return edit;
  },

  rescue(input, turn, result) {
    const { text, record: exact } = engine.create(input), doc = scan(text);
    const edits = new Edits(text, doc);
    const saved = completed('t1', turn, result, doc.page, edits);
    const file = record(saved);
    return { text: text + '\n' + index(saved, file) + '\n', record: file, ...(exact ? { exact } : {}) };
  },

  name(text, title) {
    const doc = scan(text), { titleLine, propertiesEnd } = doc;
    if (!doc.ours || doc.problem) return no(doc.problem ?? notOurs);
    // The first turn is there by now, and nothing else may be.
    if (!untouched({ ...doc.page, turns: doc.page.turns.slice(1) }) || doc.names.length > doc.turns.size || !titleLine || !propertiesEnd) return no('This chat already has a title.');
    const edits = new Edits(text, doc), heading = noteLine(title);
    const file = heading === title ? undefined : record({ title, goal: '' });
    if (file) edits.change(propertiesEnd.start, propertiesEnd.start, 'exact: ' + file.name + '\n');
    edits.change(titleLine.start, titleLine.end, '# ' + heading);
    return edits.done(undefined, file);
  },

  begin(text, turn, run, records) {
    const doc = scan(text, records);
    if (!doc.ours || doc.problem) return no(doc.problem ?? notOurs);
    const edits = new Edits(text, doc);
    for (const [item, { line, last, misplacedId }] of doc.items) {
      if (item.id || misplacedId || blockId.test(line.text) || blockId.test(last.text) ||
          damagedId.test(line.text) || damagedId.test(last.text)) continue;
      const prefix = 'challenges' in item ? 'd' : 'done' in item ? 'n' : 'q';
      edits.change(last.end, last.end, ' ^' + edits.next(prefix));
    }
    const id = edits.next('t'), saved = waiting(id, turn, run);
    const file = record(saved);
    if (Buffer.byteLength(file.body) > MAX_QUESTION_BYTES) return no('The question is too long. The most is 1 MB, so that its answer can be kept with it.');
    if (!decode(file.name, file.body)) return no('The run details of the question are invalid.');
    edits.add('Thread', index(saved, file));
    return edits.done(id, file);
  },

  finish(text, id, turn, result, run, records, waitingName) {
    const doc = scan(text, records);
    if (!doc.ours || doc.problem) return no(doc.problem ?? notOurs);
    const found = doc.turns.get(id);
    if (!found || found.turn.state !== 'waiting' || found.receipts.length ||
        !found.turn.file || found.line.text !== indexLine(waiting(id, turn, run ?? { device: '', until: '' }), found.turn.file) ||
        (waitingName ? found.turn.file !== waitingName : !found.saved || found.saved.question !== turn.question ||
          (run && (found.saved.run?.device !== run.device || found.saved.run.until !== run.until)))) {
      return no('The saved question is gone or is no longer waiting for this answer.');
    }
    const edits = new Edits(text, doc);
    const saved = completed(id, turn, result, doc.page, edits), file = record(saved);
    if (!decode(file.name, file.body)) return no('The answer is too large or has an invalid format.');
    edits.change(found.line.start, found.line.end, index(saved, file));
    return edits.done({ turn: id, proposals: saved.proposals.map(p => p.id) }, file);
  },

  paste(text, { from, at, chat }, records) {
    const doc = scan(text, records);
    if (!doc.ours || doc.problem) return no(doc.problem ?? notOurs);
    const edits = new Edits(text, doc), id = edits.next('t');
    const saved: Saved = { id, by: from || 'another chat', at, question: '', state: 'pasted', reply: chat, proposals: [] };
    const file = record(saved);
    if (!decode(file.name, file.body)) return no('The chat is too large or its date is invalid.');
    edits.add('Thread', index(saved, file));
    return edits.done(id, file);
  },

  settle(text, id, choice, records) {
    const doc = scan(text, records);
    if (!doc.ours || doc.problem) return no(doc.problem ?? notOurs);
    const row = doc.proposals.get(id);
    if (!row || row.proposal.state !== 'pending') return no('This proposal is gone or has already been settled.');
    const { proposal, line, turn } = row;
    if (proposal.kind === 'challenge' && !proposal.noDecision) return no('Choose whether to keep or reopen this decision.');
    if (proposal.kind === 'challenge' && choice.accept) return no('This decision is no longer standing. Dismiss the challenge instead.');
    const edits = new Edits(text, doc);
    if (!choice.accept) {
      edits.change(line.start, line.end, receipt(proposal, proposal.kind === 'challenge' ? 'Kept' : 'Rejected'));
      return edits.done(null);
    }
    const words = choice.text ?? proposal.text;
    if (!words.trim()) return no('Enter some text before accepting.');
    const label = noteLine(words);
    let file: AnswerFile | undefined;
    if (words !== proposal.text) {
      const entry = doc.turns.get(turn.id)!;
      const saved = entry.saved!;
      saved.proposals.find(p => p.id === id)!.accepted = words;
      file = record(saved);
      if (!decode(file.name, file.body)) return no('The edited proposal is too large.');
      edits.change(entry.line.start, entry.line.end, indexLine(saved, file.name));
    }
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
      edits.add(section, bullet + label + ' ^' + became + '\n  - from ' + link(turn.id) +
        dependencies(doc.page, proposal.restsOn));
    }
    edits.change(line.start, line.end, receipt(proposal, 'Accepted', became));
    return edits.done(became, file);
  },

  answerChallenge(text, id, answer, records) {
    const doc = scan(text, records);
    if (!doc.ours || doc.problem) return no(doc.problem ?? notOurs);
    const decision = doc.page.decisions.find(d => d.challenges.some(c => c.proposal === id));
    const proposal = doc.proposals.get(id)?.proposal;
    if (proposal?.noDecision && proposal.state === 'pending') return no('This decision is no longer standing. Dismiss the challenge instead.');
    if (!decision?.id) return no('This challenge is gone or has already been settled.');
    if (decision.challenges.some(c => c.unread && (answer === 'reopen' || c.proposal === id))) {
      return no('Restore the missing or damaged answer before resolving this challenge.');
    }
    const edits = new Edits(text, doc);
    const { last, start, end } = doc.items.get(decision)!;
    const question = answer === 'keep' ? undefined : edits.next('q');
    for (const challenge of decision.challenges) {
      if (!question && challenge.proposal !== id) continue;
      const { proposal, line } = doc.proposals.get(challenge.proposal)!;
      edits.change(line.start, line.end, receipt(proposal, question ? 'Reopened' : 'Kept', question));
    }
    const flagged: ItemId[] = [];
    if (question) {
      if (!decision.text.trim()) return no('Give the decision some text before reopening it.');
      // A hand-written tilde next to a strike marker could open a code fence.
      if (text[start] !== '~' && text[end - 1] !== '~') {
        edits.change(start, start, '~~');
        edits.change(end, end, '~~');
      }
      edits.after(last, '  - reopened as ' + link(question));
      edits.add('Open', '- ' + noteLine(asQuestion(decision.text)) + ' ^' + question +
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
