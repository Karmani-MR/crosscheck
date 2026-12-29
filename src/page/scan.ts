import type {
  Decision, DecisionId, ItemId, Next, NextId, Page, Proposal, ProposalId,
  Question, QuestionId, Turn, TurnId, TurnState,
} from './model';
import { fenceEnd, fenceStart } from './markdown';

export interface Line {
  text: string;
  start: number;
  end: number;
  number: number;
}

type Item = Decision | Question | Next;
interface Detail { body: string; line: Line }
interface Row { line: Line; details: Detail[] }
interface Suggestion extends Row { proposal: Proposal; turn: Turn }
interface Entry { turn: Turn; outcome?: Line; mark?: Line }

export interface Document {
  page: Page;
  ours: boolean;
  problem?: string;
  threadStart?: number;
  sections: Map<string, Line>;
  items: Map<Item, Row>;
  proposals: Map<ProposalId, Suggestion>;
  turns: Map<TurnId, Entry>;
}

const known = ['Goal', 'Decided', 'Open', 'Next', 'Thread'];
const bullet = /^(?:[-*+]|\d+[.)])[ \t]+/;
const detail = /^[ \t]+[-*+][ \t]+(.*)$/;
const blockId = /(?:^|\s)\^([a-zA-Z0-9-]+)\s*$/;

function itemLine(page: Page, section: string, line: Line): Item | undefined {
  if (!bullet.test(line.text)) return;
  const body = line.text.replace(bullet, '');
  const id = blockId.exec(body)?.[1] ?? null;
  const raw = body.replace(blockId, '').trimEnd();
  const done = /^\[[xX]\](?:\s|$)/.test(raw);
  const label = raw.replace(/^\[[ xX]\](?:\s+|$)/, '');
  const base = { text: label, line: line.number, restsOn: [], checkAgain: [] };
  // Don't assign a second anchor to a hand-written item with a custom block ID.
  if (section === 'Decided' && (!id || /^d\d+$/.test(id))) {
    const reopened = label.startsWith('~~') && label.endsWith('~~') && label.length > 4;
    const decision: Decision = { ...base, id: id as DecisionId | null, challenges: [],
      text: reopened ? label.slice(2, -2) : label, state: reopened ? 'reopened' : 'standing' };
    page.decisions.push(decision);
    return decision;
  }
  if (section === 'Open' && (!id || /^q\d+$/.test(id))) {
    const question: Question = { ...base, id: id as QuestionId | null, state: done ? 'closed' : 'open' };
    page.questions.push(question);
    return question;
  }
  if (section === 'Next' && (!id || /^n\d+$/.test(id))) {
    const next: Next = { ...base, id: id as NextId | null, done };
    page.next.push(next);
    return next;
  }
}

function turnLine(text: string): Turn | undefined {
  const m = /^### (\d{4}-\d\d-\d\d \d\d:\d\d) (.+) \^(t\d+)\s*$/.exec(text);
  if (!m) return;
  const name = m[2]!;
  const model = / \(([^()]*)\)$/.exec(name);
  return { id: m[3] as TurnId, at: m[1]!, by: model ? name.slice(0, model.index) : name,
    ...(model ? { model: model[1] } : {}), question: '', state: 'interrupted', reply: '', proposals: [] };
}

function outcome(header: string): TurnState | undefined {
  if (header.startsWith('[!todo] Waiting for ')) return 'waiting';
  if (header.startsWith('[!quote] Pasted from ')) return 'pasted';
  if (header.startsWith('[!quote] ')) return 'answered';
  if (header.startsWith('[!failure] No answer from ')) return 'failed';
  if (header.startsWith('[!failure] You stopped ')) return 'stopped';
  if (header === '[!warning] Interrupted') return 'interrupted';
}

function callout(entry: Entry, rows: Line[], line: Line, claim: (text: string) => void): number {
  const header = line.text.slice(2).trimEnd();
  const body: string[] = [];
  let fence: string | undefined;
  let i = line.number + 1;
  while (i < rows.length && /^>(?: |$)/.test(rows[i]!.text)) {
    const value = rows[i++]!.text.slice(2);
    body.push(value);
    if (fence) {
      if (fenceEnd(value, fence)) fence = undefined;
    } else {
      fence = fenceStart(value);
      if (!fence) claim(value);
    }
  }
  const { turn } = entry;
  const state = outcome(header);
  if (header === '[!question] You asked') turn.question = body.join('\n');
  if (state && !entry.outcome) {
    entry.outcome = line;
    turn.state = state;
    if (turn.model && header.includes(turn.by + ' (' + turn.model + ')')) {
      turn.by += ' (' + turn.model + ')';
      delete turn.model;
    }
    if (state === 'waiting') {
      const m = /^Run (.+), gives up at (\S+)$/.exec(body[0] ?? '');
      if (m) {
        entry.mark = rows[line.number + 1];
        turn.run = { device: m[1]!, until: m[2]! };
      }
    } else {
      if (state !== 'answered' && state !== 'pasted') turn.message = body.shift() ?? '';
      turn.reply = body.join('\n');
    }
  }
  return i - 1;
}

function proposalLine(text: string): Proposal | undefined {
  const head = /^- \*\*(Proposed|Accepted|Rejected|Challenge|Reopened|Kept)\*\* /.exec(text);
  const id = blockId.exec(text)?.[1];
  if (!head || !id || !/^p\d+$/.test(id)) return;
  const challenge = ['Challenge', 'Reopened', 'Kept'].includes(head[1]!);
  const body = text.slice(head[0].length).replace(blockId, '').trimEnd();
  const m = /^(decide|open|close|next|to)(?: \[\[#\^([dq]\d+)\]\])?: (.+)$/.exec(body);
  if (!m || challenge !== (m[1] === 'to')) return;
  const kind = challenge ? 'challenge' : m[1] as Proposal['kind'];
  const target = (m[2] ?? null) as ItemId | null;
  const state = head[1] === 'Proposed' || head[1] === 'Challenge' ? 'pending'
    : head[1] === 'Accepted' || head[1] === 'Reopened' ? 'accepted' : 'rejected';
  return { id: id as ProposalId, kind, target, text: m[3]!, state, restsOn: [] };
}

function refs(details: Detail[], ids: Set<ItemId | null>): ItemId[] {
  const result = new Set<ItemId>();
  for (const { body } of details) {
    if (!body.startsWith('rests on ')) continue;
    for (const m of body.matchAll(/\[\[#\^([dqn]\d+)(?:\|[^\]]*)?\]\]/g)) {
      const id = m[1] as ItemId;
      if (ids.has(id)) result.add(id);
    }
  }
  return [...result];
}

export function challenged(body: string): ProposalId | undefined {
  return /^challenged in \[\[#\^(p\d+)(?:\|[^\]]*)?\]\]/.exec(body)?.[1] as ProposalId | undefined;
}

export function flag(body: string): DecisionId | undefined {
  return /^check again: \[\[#\^(d\d+)\]\] was reopened\s*$/.exec(body)?.[1] as DecisionId | undefined;
}

// Resolve links only after scanning every section: the thread can come first.
function resolve(doc: Document) {
  const ids = new Set([...doc.items.keys()].map(item => item.id));
  for (const { proposal, details } of doc.proposals.values()) {
    proposal.restsOn = refs(details, ids);
    for (const { body } of details) {
      const became = /^became \[\[#\^([dqn]\d+)\]\]/.exec(body);
      if (became) proposal.became = became[1] as ItemId;
      const source = /^source given by the model, not checked: (.+)/.exec(body);
      if (source) proposal.source = source[1];
    }
  }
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
        const id = challenged(body);
        const entry = id && doc.proposals.get(id);
        if (!entry || entry.proposal.state !== 'pending' || entry.proposal.kind !== 'challenge' ||
            entry.proposal.target !== item.id) continue;
        const { turn, proposal } = entry;
        item.challenges.push({ proposal: proposal.id, turn: turn.id, by: turn.by, text: proposal.text,
          ...(proposal.source ? { source: proposal.source } : {}) });
      } else if ('state' in item && body.startsWith('answered:')) {
        item.state = 'closed';
        item.answer = body.slice('answered:'.length).trim();
      }
    }
    if ('challenges' in item) {
      if (item.state === 'reopened') item.challenges = [];
      else if (item.challenges.length) item.state = 'challenged';
    }
  }
}

export function scan(text: string): Document {
  const page: Page = { title: '', goal: '', sample: false, decisions: [], questions: [], next: [], turns: [] };
  const doc: Document = { page, ours: false, items: new Map(), proposals: new Map(), turns: new Map(), sections: new Map() };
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
  if (keys.length !== 1 || !/^crosscheck\s*:\s+1\s*(?: #.*)?$/.test(keys[0]!)) return doc;
  doc.ours = true;
  page.sample = props.some(s => /^sample\s*:\s+true\s*(?: #.*)?$/.test(s));

  const seen = new Set<string>(), goal: string[] = [];
  function claim(value: string) {
    const anchor = blockId.exec(value)?.[1];
    if (!anchor) return;
    if (seen.has(anchor)) doc.problem = 'The block ID ^' + anchor + ' appears twice.';
    seen.add(anchor);
  }
  let section = '', fence: string | undefined;
  let entry: Entry | undefined, current: Row | undefined;
  for (let i = end + 1; i < rows.length; i++) {
    const line = rows[i]!, value = line.text;
    if (fence) {
      if (value.trim() && section) doc.sections.set(section, line);
      if (section === 'Goal') goal.push(value);
      if (fenceEnd(value, fence)) fence = undefined;
      continue;
    }
    claim(value);
    const heading = /^## (.*)/.exec(value);
    if (heading) {
      section = heading[1]!.trim();
      if (section === 'Thread') doc.threadStart = line.start;
      if (known.includes(section) && doc.sections.has(section)) doc.problem = 'The ' + section + ' heading appears twice.';
      doc.sections.set(section, line);
      current = entry = undefined;
      continue;
    }
    if (value.trim() && section) doc.sections.set(section, line);
    if (section === 'Goal') goal.push(value);
    fence = fenceStart(value);
    if (fence) { current = undefined; continue; }
    if (!page.title && value.startsWith('# ')) page.title = value.slice(2).trim();
    const d = detail.exec(value);
    if (d && current) {
      current.details.push({ line, body: d[1]! });
      continue;
    }
    if (/^\S/.test(value)) current = undefined;
    if (section === 'Thread') {
      if (value.startsWith('### ')) {
        const turn = turnLine(value);
        entry = turn && { turn };
        if (entry) {
          doc.turns.set(entry.turn.id, entry);
          page.turns.push(entry.turn);
        }
      } else if (entry && value.startsWith('> ')) {
        i = callout(entry, rows, line, claim);
        doc.sections.set(section, rows[i]!);
      } else if (entry && value.startsWith('- **Comment** ')) {
        // Comments are part of the displayed reply, not actionable proposals.
        entry.turn.reply += (entry.turn.reply ? '\n\n' : '') + value.slice(2);
      } else if (entry && value.startsWith('- **')) {
        const proposal = proposalLine(value);
        if (proposal) {
          entry.turn.proposals.push(proposal);
          current = { line, details: [] };
          doc.proposals.set(proposal.id, { ...current, proposal, turn: entry.turn });
        }
      }
    } else {
      const item = itemLine(page, section, line);
      if (item) {
        current = { line, details: [] };
        doc.items.set(item, current);
      }
    }
  }
  if (!doc.sections.has('Thread')) doc.problem = 'The Thread heading is missing.';
  if (fence) doc.problem = 'A code block has no closing fence.';
  page.goal = goal.join('\n').trim();
  resolve(doc);
  return doc;
}
