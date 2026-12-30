import type {
  Decision, DecisionId, ItemId, Next, NextId, Page, Proposal, ProposalId,
  Question, QuestionId, Turn, TurnId, TurnState,
} from './model';
import type { Records } from './contract';
import { bullet, noteGoal, noteLine, fenceEnd, fenceStart } from './markdown';
import { decode, display, exact, fileName, indexLine, receipt } from './records';
import type { Saved } from './records';

export interface Line {
  text: string;
  start: number;
  end: number;
  number: number;
  continuation?: boolean;
  misplacedId?: boolean;
}

type Item = Decision | Question | Next;
interface Detail { body: string; line: Line }
interface Row { line: Line; details: Detail[] }
interface ItemRow extends Row { last: Line; start: number; end: number; misplacedId: boolean }
interface Suggestion { line: Line; proposal: Proposal; turn: Turn }
interface Entry { line: Line; turn: Turn; saved?: Saved; receipts: Line[] }

export interface Document {
  page: Page;
  ours: boolean;
  problem?: string;
  threadStart?: number;
  titleLine?: Line;
  /** The line that closes the properties. */
  propertiesEnd?: Line;
  sections: Map<string, Line>;
  items: Map<Item, ItemRow>;
  proposals: Map<ProposalId, Suggestion>;
  reserved: Set<ProposalId>;
  turns: Map<TurnId, Entry>;
  names: string[];
}

const known = ['Goal', 'Decided', 'Open', 'Next', 'Thread'];
const detail = /^[ \t]+[-*+][ \t]+(.*)$/;
export const blockId = /(?:^|\s)\^([a-zA-Z0-9-]+)\s*$/;
export const damagedId = /(?:^|\s)(\^([dqnpt])[ \t]+(\d+))[ \t]*$/i;

function ranges(lines: number[]) {
  const groups = [];
  for (let i = 0; i < lines.length; i++) {
    const first = lines[i]!;
    while (lines[i + 1] === lines[i]! + 1) i++;
    groups.push(first === lines[i] ? String(first) : first + '–' + lines[i]);
  }
  return groups.join(', ');
}

// Only the links and outcomes Crosscheck writes count as details.
function knownDetail(section: string, body: string) {
  return flag(body) || /^from \[\[#\^[td]\d+\]\]$/.test(body) ||
    /^rests on \[\[#\^[dqn]\d+\]\](?:, \[\[#\^[dqn]\d+\]\])*$/.test(body) ||
    (section === 'Decided' && /^reopened as \[\[#\^q\d+\]\]$/.test(body)) ||
    (section === 'Open' && body.startsWith('answered:'));
}

function itemLine(doc: Document, section: string, line: Line, rows: Line[]): ItemRow | undefined {
  if (!['Decided', 'Open', 'Next'].includes(section) || !bullet.test(line.text) ||
      /^([-*])(?:[ \t]*\1){2,}[ \t]*$/.test(line.text)) return;
  const first = line.text.replace(blockId, '').trimEnd();
  const raw = line.text.replace(bullet, '').replace(blockId, '').trimEnd();
  const anchor = blockId.exec(line.text)?.[1];
  const done = /^\[[xX]\](?:\s|$)/.test(raw);
  const words = [raw.replace(/^\[[ xX]\](?:\s+|$)/, '')];
  let start = line.start + first.length - words[0]!.length;
  let last = line;
  // Obsidian indexes an item at the end of its paragraph, before nested lists.
  for (let i = line.number + 1; !anchor && i < rows.length; ++i) {
    const next = rows[i]!, value = next.text.trimStart();
    if (!value || value === next.text || bullet.test(value) || fenceStart(value) ||
        /^(?:>|#|<!--|%%|\$\$|---|\*\*\*)/.test(value)) break;
    last = next;
    next.continuation = true;
    if (!words[0] && words.length === 1) start = next.end - value.length;
    words.push(value.replace(blockId, '').trimEnd());
    if (blockId.test(value) || damagedId.test(value)) break;
  }
  const label = words.join(' ').trim();
  const id = blockId.exec(last.text)?.[1] ?? null;
  const end = last.start + last.text.replace(blockId, '').trimEnd().length;
  const prefix = section === 'Decided' ? 'd' : section === 'Open' ? 'q' : 'n';
  let misplacedId = false;
  for (let i = line.number; i <= last.number; i++) {
    const part = rows[i]!;
    if (/(?:^|\s)\^[dqn][ \t]*\d+\b/i.test(part.text.replace(damagedId, '').replace(blockId, '')) ||
        (part === last && id && /^[dqn]\d+$/i.test(id) && id[0] !== prefix)) {
      part.misplacedId = misplacedId = true;
    }
  }
  const row = { line, last, start, end, details: [], misplacedId };
  const { page } = doc;
  const base = { text: label, line: line.number, restsOn: [], checkAgain: [] };
  // Preserve foreign anchors on moved items without treating them as typed IDs.
  if (section === 'Decided') {
    const reopened = label.startsWith('~~') && label.endsWith('~~') && label.length > 4;
    const decision: Decision = { ...base, id: id && /^d\d+$/.test(id) ? id as DecisionId : null, challenges: [],
      text: reopened ? label.slice(2, -2) : label,
      state: reopened ? 'reopened' : 'standing' };
    page.decisions.push(decision);
    doc.items.set(decision, row);
  } else if (section === 'Open') {
    const question: Question = { ...base, id: id && /^q\d+$/.test(id) ? id as QuestionId : null, state: done ? 'closed' : 'open' };
    page.questions.push(question);
    doc.items.set(question, row);
  } else {
    const next: Next = { ...base, id: id && /^n\d+$/.test(id) ? id as NextId : null, done };
    page.next.push(next);
    doc.items.set(next, row);
  }
  return row;
}

function refs(details: Detail[], ids: Set<ItemId | null>): ItemId[] {
  const result = new Set<ItemId>();
  for (const { body } of details) {
    if (!body.startsWith('rests on ')) continue;
    for (const m of body.matchAll(/\[\[#\^([dqn]\d+)(?:\|[^\[\]]*)?\]\]/g)) {
      const id = m[1] as ItemId;
      if (ids.has(id)) result.add(id);
    }
  }
  return [...result];
}

export function flag(body: string): DecisionId | undefined {
  return /^check again: \[\[#\^(d\d+)\]\] was reopened\s*$/.exec(body)?.[1] as DecisionId | undefined;
}

const turnLine = /^- (\d{4}-\d\d-\d\d \d\d:\d\d) · (.+) · (waiting|answered|failed|stopped|interrupted|pasted) · (\S+) \^(t\d+)$/;
const receiptLine = /^  - (?:Decision|Question|Answer|Next step|Challenge), (pending|accepted|rejected|kept|reopened)\b/;

function attach(doc: Document, entry: Entry, duplicates: Set<string>, records?: Records) {
  const { turn, line, receipts } = entry;
  const file = turn.file!;
  if (!fileName.test(file)) { turn.damaged = true; delete turn.file; return; }
  if (!records?.has(file) && !duplicates.has(file)) { turn.missing = true; return; }
  turn.damaged = true;
  const saved = decode(file, records?.get(file));
  if (!saved) return;
  // A deleted proposal line does not free its ID for a different action.
  for (const p of saved.proposals) doc.reserved.add(p.id);
  if (duplicates.has(file) || indexLine(saved, file) !== line.text || receipts.length !== saved.proposals.length) return;
  const shown = display(saved, file);
  for (const [i, p] of shown.proposals.entries()) {
    const row = receipts[i]!.text;
    const match = receiptLine.exec(row);
    const became = / → \[\[#\^([dqn]\d+)\]\] \^p\d+$/.exec(row)?.[1] as ItemId | undefined;
    const status = match?.[1];
    if (!status || receipt(p, status, became) !== row) return;
    const challenge = p.kind === 'challenge';
    if (status === 'accepted' || status === 'reopened') {
      if (challenge !== (status === 'reopened') || !became ||
          (p.kind === 'close' ? became !== p.target : became[0] !== (p.kind === 'decide' ? 'd' : p.kind === 'next' ? 'n' : 'q'))) return;
      p.state = 'accepted';
      p.became = became;
    } else {
      if (became || saved.proposals[i]!.accepted !== undefined) return;
      if (status !== 'pending') {
        if (challenge !== (status === 'kept')) return;
        p.state = 'rejected';
      }
    }
  }
  delete turn.damaged;
  Object.assign(turn, shown);
  entry.saved = saved;
  turn.proposals.forEach((proposal, i) => doc.proposals.set(proposal.id, { proposal, line: receipts[i]!, turn }));
}

export function asQuestion(text: string) {
  const words = text.trim().replace(/\.$/, '');
  return words + (words.endsWith('?') ? '' : '?');
}

// Resolve links only after scanning every section: the thread can come first.
function resolve(doc: Document, repairIds: boolean, anchors: Set<string>, records?: Records) {
  const items = new Map([...doc.items.keys()].map(item => [item.id, item]));
  const ids = new Set(items.keys());
  for (const [item, { details }] of doc.items) {
    item.restsOn = refs(details, ids);
    for (const { body } of details) {
      const from = /^from \[\[#\^(t\d+)(?:\||\])/.exec(body);
      if (from) item.from = from[1] as TurnId;
      const check = flag(body);
      if (check) item.checkAgain.push(check);
      if ('challenges' in item) {
        const reopened = /^reopened as \[\[#\^(q\d+)\]\]/.exec(body);
        if (reopened) {
          item.state = 'reopened';
          item.reopenedAs = reopened[1] as QuestionId;
        }
      } else if ('state' in item && body.startsWith('answered:')) {
        item.state = 'closed';
        item.answer = body.slice('answered:'.length).trim();
      }
    }
  }
  const names = new Set(doc.names), duplicates = new Set<string>();
  for (const { file } of doc.page.turns) {
    if (!file || !fileName.test(file)) continue;
    if (names.has(file)) duplicates.add(file);
    names.add(file);
  }
  doc.names = [...names];
  for (const entry of doc.turns.values()) {
    attach(doc, entry, duplicates, records);
    const { turn } = entry;
    if (turn.damaged || turn.missing) {
      for (const row of entry.receipts) {
        const m = /^  - Challenge, pending · \[\[#\^(d\d+)\]\].* \^(p\d+)$/.exec(row.text.replace(damagedId, ' ^$2$3'));
        if (!m) continue;
        const item = items.get(m[1] as DecisionId);
        if (!item || !('challenges' in item) || item.state === 'reopened') continue;
        item.state = 'challenged';
        item.challenges.push({ proposal: m[2] as ProposalId, turn: turn.id, by: turn.by, text: '', unread: true });
      }
    }
    for (const [i, p] of turn.proposals.entries()) {
      const item = items.get(p.became ?? p.target);
      if (p.kind === 'challenge') {
        if (p.state === 'accepted') continue;
        if (!item || !('challenges' in item) || item.state === 'reopened') {
          // A skipped line can still hold the target. A struck item has a known ID.
          const unmatched = !item && p.target && anchors.has(p.target);
          if (p.state === 'pending' && (repairIds || unmatched)) p.repairIds = true;
          else p.noDecision = true;
        } else if (p.state === 'pending') {
          item.state = 'challenged';
          item.challenges.push({ proposal: p.id, turn: turn.id, by: turn.by, text: p.text,
            ...(p.source ? { source: p.source } : {}) });
        }
        continue;
      }
      if (!item || p.state !== 'accepted') continue;
      const wording = entry.saved!.proposals[i]!.accepted ?? p.text;
      if (p.kind === 'close') {
        if ('answer' in item && item.answer === noteLine(wording)) item.answer = wording;
      } else if (item.from === turn.id && item.text === noteLine(wording)) {
        item.text = wording;
        item.quoted = true;
      }
    }
  }
  for (const d of doc.page.decisions) {
    if (!d.quoted || !d.reopenedAs) continue;
    const question = items.get(d.reopenedAs), wording = asQuestion(d.text);
    if (question && question.text === noteLine(wording)) {
      question.text = wording;
      question.quoted = true;
    }
  }
}

export function scan(text: string, records?: Records): Document {
  const page: Page = { title: '', goal: '', sample: false, decisions: [], questions: [], next: [], turns: [] };
  const doc: Document = { page, ours: false, items: new Map(), proposals: new Map(), reserved: new Set(),
    turns: new Map(), sections: new Map(), names: [] };
  const rows: Line[] = [];
  for (const match of text.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    const start = match.index!, value = match[1]!;
    rows.push({ text: value, start, end: start + value.length, number: rows.length });
  }
  if (!/^\ufeff?---[ \t]*$/.test(rows[0]!.text)) return doc;
  const end = rows.findIndex((l, i) => i > 0 && /^---[ \t]*$/.test(l.text));
  if (end < 0) return doc;
  const props = rows.slice(1, end).map(l => l.text);
  const keys = props.filter(s => /^crosscheck\s*:/.test(s));
  if (keys.length !== 1) return doc;
  if (/^crosscheck\s*:\s+1\s*(?: #.*)?$/.test(keys[0]!)) {
    doc.ours = true;
    doc.problem = 'This note was made by an unreleased build of Crosscheck.';
    return doc;
  }
  if (!/^crosscheck\s*:\s+2\s*(?: #.*)?$/.test(keys[0]!)) return doc;
  doc.ours = true;
  doc.propertiesEnd = rows[end];
  page.sample = props.some(s => /^sample\s*:\s+true\s*(?: #.*)?$/.test(s));

  const seen = new Set<string>(), goal: string[] = [];
  const skipped: number[] = [], misplaced: number[] = [];
  function claim(value: string) {
    const anchor = blockId.exec(value)?.[1];
    if (!anchor) return;
    if (seen.has(anchor.toLowerCase())) doc.problem = 'The block ID ^' + anchor + ' appears twice.';
    seen.add(anchor.toLowerCase());
  }
  let section = '', fence: string | undefined;
  let opened = 0, listFence = false;
  const refuse = () => {
    doc.problem = 'A block started on line ' + opened + ' is not closed. Close it before adding more text.';
    return doc;
  };
  let entry: Entry | undefined, current: Row | undefined;
  for (let i = end + 1; i < rows.length; i++) {
    const line = rows[i]!, value = line.text;
    if (!value) {
      if (section === 'Goal') goal.push(value);
      continue;
    }
    if (fence) {
      if (listFence && /^\S/.test(value)) return refuse();
      if (value.trim() && section) doc.sections.set(section, line);
      if (section === 'Goal') goal.push(value);
      else if (section !== 'Thread' && !line.continuation && value.trim()) skipped.push(i + 1);
      if (fenceEnd(listFence ? value.trimStart() : value, fence)) fence = undefined;
      continue;
    }
    const list = /^\s*(?:[-*+]|\d+[.)])[ \t]+/.exec(value);
    const started = fenceStart(list ? value.slice(list[0].length) : value);
    const damaged = !started && damagedId.exec(value);
    if (damaged) {
      const fixed = '^' + damaged[2] + damaged[3];
      (page.problems ??= []).push('Line ' + (i + 1) + ' ends in "' + damaged[1] +
        '", which looks like a damaged ID. Write "' + fixed + '" to repair it.');
    }
    if (/^#(?:[ \t]|$)/.test(value)) {
      if (page.title) skipped.push(i + 1);
      if (!page.title && (page.title = value.slice(1).trim())) doc.titleLine = line;
      section = '';
      current = entry = undefined;
      claim(value);
      continue;
    }
    claim(value);
    const heading = /^## (.*)/.exec(value);
    if (heading) {
      section = heading[1]!.trim();
      if (!known.includes(section)) skipped.push(i + 1);
      if (section === 'Thread') doc.threadStart = line.start;
      if (known.includes(section) && doc.sections.has(section)) doc.problem = 'The ' + section + ' heading appears twice.';
      doc.sections.set(section, line);
      current = entry = undefined;
      continue;
    }
    if (value.trim() && section) doc.sections.set(section, line);
    if (section === 'Goal') goal.push(value);
    fence = started || undefined;
    if (fence) {
      if (section !== 'Goal' && section !== 'Thread' && !line.continuation) skipped.push(i + 1);
      opened = i + 1;
      listFence = !!list;
      current = undefined;
      continue;
    }
    const d = detail.exec(value);
    if (d && current) {
      current.details.push({ line, body: d[1]! });
      if (!knownDetail(section, d[1]!)) skipped.push(i + 1);
      continue;
    }
    if (/^\S/.test(value)) current = undefined;
    if (section === 'Thread') {
      // Read the index, but verify against the original bytes so no action is enabled.
      const m = turnLine.exec(damaged ? value.replace(damagedId, ' ^$2$3') : value);
      if (m) {
        const turn: Turn = { id: m[5] as TurnId, at: m[1]!, by: m[2]!.trim(), file: m[4]!,
          state: m[3] as TurnState, question: '', reply: '', proposals: [] };
        entry = { line, turn, receipts: [] };
        if (doc.turns.has(turn.id)) doc.problem = 'The turn ID ^' + turn.id + ' appears twice.';
        doc.turns.set(turn.id, entry);
        page.turns.push(turn);
      } else if (entry && receiptLine.test(value)) {
        entry.receipts.push(line);
      } else if (/\.json \^t\d+$| \^[tp]\d+$|^[^-]*- .* · .* · .*\.json/.test(value)) {
        doc.problem = 'Check the turn or proposal on line ' + (i + 1) + '.';
        return doc;
      }
    } else if (section !== 'Goal') {
      const item = itemLine(doc, section, line, rows);
      if (item) current = item;
      else if (value.trim() && !line.continuation) skipped.push(i + 1);
      if (line.misplacedId) misplaced.push(i + 1);
    }
  }
  if (fence) return refuse();
  if (!doc.sections.has('Thread')) doc.problem = 'The Thread heading is missing.';
  const missing = known.filter(name => !doc.sections.has(name));
  const warnings: string[] = [];
  if (skipped.length) warnings.push('Crosscheck does not read ' +
    (skipped.length === 1 ? 'line ' : 'these lines: ') + ranges(skipped) + '.');
  if (missing.length) warnings.push((missing.length === 1 ? 'Missing heading: ' : 'Missing headings: ') +
    missing.map(name => '## ' + name).join(', ') + '.');
  if (misplaced.length) warnings.push((misplaced.length === 1 ? 'Check the ID on line ' : 'Check the IDs on lines ') +
    ranges(misplaced) + '. Put the ID last. Use lowercase d for Decided, q for Open or n for Next. Keep the original number.');
  const repairIds = !!(misplaced.length || page.problems?.length || !doc.sections.has('Decided'));
  if (warnings.length) page.problems = warnings.concat(page.problems ?? []);
  page.goal = goal.join('\n').trim();
  if (!doc.problem) {
    const keys = props.filter(s => /^exact\s*:/.test(s));
    const key = keys.length === 1 && /^exact\s*:\s+(\S+)\s*$/.exec(keys[0]!)?.[1];
    if (key && fileName.test(key)) {
      doc.names.push(key);
      const data = exact(key, records?.get(key));
      if (data && !page.turns.some(t => t.file === key)) {
        if (page.title === noteLine(data.title)) {
          page.title = data.title;
          page.titleQuoted = true;
        }
        const from = /^From [^\r\n]+\n\n/.exec(data.goal)?.[0] ?? '';
        if (page.goal === noteGoal(data.goal) ||
            (from && page.goal === (from + noteGoal(data.goal.slice(from.length))).trim())) {
          page.goal = data.goal;
          page.goalQuoted = true;
        }
      }
    }
    resolve(doc, repairIds, seen, records);
  }
  return doc;
}
