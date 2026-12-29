import type {
  Decision, DecisionId, ItemId, Next, NextId, Page, Proposal, ProposalId,
  Question, QuestionId, Turn, TurnId, TurnState,
} from './model';
import { bullet, columns, continuation, fenceEnd, fenceStart, language, plain, restore } from './markdown';

export interface Line {
  text: string;
  start: number;
  end: number;
  number: number;
}

type Item = Decision | Question | Next;
interface Detail { body: string; line: Line }
interface Row { line: Line; details: Detail[] }
interface ItemRow extends Row { last: Line; start: number; end: number }
interface Suggestion extends Row { proposal: Proposal; turn: Turn }
interface Entry {
  turn: Turn;
  outcome?: Line;
  mark?: Line;
  expect?: 'question' | 'reply' | 'message';
  questionRead?: boolean;
}

export interface Document {
  page: Page;
  ours: boolean;
  problem?: string;
  threadStart?: number;
  sections: Map<string, Line>;
  items: Map<Item, ItemRow>;
  proposals: Map<ProposalId, Suggestion>;
  turns: Map<TurnId, Entry>;
  blocks: { start: number; end: number }[];
}

const known = ['Goal', 'Decided', 'Open', 'Next', 'Thread'];
const detail = /^[ \t]+[-*+][ \t]+(.*)$/;
export const blockId = /(?:^|\s)\^([a-zA-Z0-9-]+)\s*$/;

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
  for (let i = line.number + 1; i < rows.length; ++i) {
    const next = rows[i]!, value = next.text.trimStart();
    if (!value || value === next.text || bullet.test(value) || fenceStart(value) ||
        /^(?:>|#|<!--|%%|\$\$|---|\*\*\*)/.test(value)) break;
    last = next;
    if (!anchor) {
      if (!words[0] && words.length === 1) start = next.end - value.length;
      words.push(value.replace(blockId, '').trimEnd());
    }
    if (blockId.test(value)) break;
  }
  const label = words.join(' ').trim();
  const id = anchor ?? blockId.exec(last.text)?.[1] ?? null;
  const end = anchor ? line.start + first.length : last.start + last.text.replace(blockId, '').trimEnd().length;
  const row = { line, last, start, end, details: [] };
  const { page } = doc;
  const base = { text: label, line: line.number, restsOn: [], checkAgain: [] };
  // Preserve foreign anchors on moved items without treating them as typed IDs.
  if (section === 'Decided') {
    const reopened = label.startsWith('~~') && label.endsWith('~~') && label.length > 4;
    const decision: Decision = { ...base, id: id && /^d\d+$/.test(id) ? id as DecisionId : null, challenges: [],
      text: reopened ? label.slice(2, -2).replace(/^&#126;|&#126;$/g, '~') : label,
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

function turnLine(text: string): Turn | undefined {
  const m = /^### (\d{4}-\d\d-\d\d \d\d:\d\d) (.+) \^(t\d+)\s*$/.exec(text);
  if (!m) return;
  const name = m[2]!.trim();
  const split = name.endsWith(')') ? name.indexOf(' (') : -1;
  return { id: m[3] as TurnId, at: m[1]!, by: split > 0 ? name.slice(0, split) : name,
    ...(split > 0 ? { model: name.slice(split + 2, -1) } : {}), question: '', state: 'interrupted', reply: '', proposals: [] };
}

function outcome(header: string): TurnState | undefined {
  if (header.startsWith('[!todo] Waiting for ')) return 'waiting';
  if (header.startsWith('[!quote] Pasted from ')) return 'pasted';
  if (/^\[!quote\] .+ answered\b/.test(header)) return 'answered';
  if (header.startsWith('[!failure] No answer from ')) return 'failed';
  if (header.startsWith('[!failure] You stopped ')) return 'stopped';
  if (header === '[!warning] Interrupted') return 'interrupted';
}

function callout(entry: Entry, rows: Line[], line: Line) {
  const header = line.text.slice(2).trimEnd();
  const { turn } = entry;
  const state = outcome(header);
  if (entry.expect && (state || header === '[!question] You asked' || header === '[!quote] Partial answer')) {
    turn.damaged = true;
  }
  if (header === '[!question] You asked') entry.expect = 'question';
  else if (header === '[!quote] Partial answer') entry.expect = 'reply';
  else if (state && !entry.outcome) {
    entry.outcome = line;
    turn.state = state;
    if (turn.model && header.includes(turn.by + ' (' + turn.model + ')')) {
      turn.by += ' (' + turn.model + ')';
      delete turn.model;
    }
    if (state === 'waiting') {
      const m = /^> Run (.+), gives up at (\S+)$/.exec(rows[line.number + 1]?.text ?? '');
      if (m) {
        entry.mark = rows[line.number + 1];
        turn.run = { device: m[1]!, until: m[2]! };
      }
    } else entry.expect = state === 'answered' || state === 'pasted' ? 'reply' : 'message';
  }
}

// Raw HTML, comments and display math can swallow a later block. Return the
// first delimiter still open at the end of this line, including mid-line $$.
const closers: Record<string, string> = {
  '<pre': '</pre>', '<style': '</style>', '<script': '</script>', '<textarea': '</textarea>',
  '<!--': '-->', '<?': '?>', '<![cdata[': ']]>', '<!': '>', '%%': '%%', '$$': '$$',
};

function unclosed(value: string, end?: string) {
  const input = value.toLowerCase();
  const opening = /<(?:pre|style|script|textarea)(?=[\s>]|$)|<!--|<\?|<!\[cdata\[|<!|%%|\$\$/g;
  let at = 0;
  while (at < input.length) {
    if (!end) {
      opening.lastIndex = at;
      const found = opening.exec(input);
      if (!found) break;
      end = closers[found[0]]!;
      at = opening.lastIndex;
    }
    const close = input.indexOf(end, at);
    if (close < 0) break;
    at = close + end.length;
    end = undefined;
  }
  return end;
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
    for (const m of body.matchAll(/\[\[#\^([dqn]\d+)(?:\|[^\[\]]*)?\]\]/g)) {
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
  const doc: Document = { page, ours: false, items: new Map(), proposals: new Map(), turns: new Map(), sections: new Map(), blocks: [] };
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
    if (seen.has(anchor.toLowerCase())) doc.problem = 'The block ID ^' + anchor + ' appears twice.';
    seen.add(anchor.toLowerCase());
  }
  let section = '', fence: string | undefined;
  let commentEnd: string | undefined;
  let opened = 0;
  const refuse = () => {
    doc.problem = 'A block started on line ' + opened + ' is not closed. Close it before adding more text.';
    return doc;
  };
  let listIndent = 0;
  let entry: Entry | undefined, current: Row | undefined;
  for (let i = end + 1; i < rows.length; i++) {
    const line = rows[i]!, value = line.text;
    if (!value) {
      if (section === 'Goal') goal.push(value);
      continue;
    }
    const saved = /^`{3,}crosscheck-answer[ \t]*$/.test(value);
    // A callout's '>' must not double as the end of an HTML declaration.
    if ((saved || value.startsWith('> [!')) && (fence || commentEnd)) return refuse();
    let inner = continuation(value, listIndent);
    if (inner === undefined) {
      // An unclosed list fence still affects Live Preview outside the list.
      if (fence) return refuse();
      listIndent = 0;
      inner = value;
    }
    if (fence) {
      if (value.trim() && section) doc.sections.set(section, line);
      if (section === 'Goal') goal.push(value);
      if (fenceEnd(inner, fence)) fence = undefined;
      continue;
    }
    if (saved && section === 'Thread' && entry) {
      const mark = value.slice(0, value.indexOf(language));
      const start = i;
      opened = start + 1;
      while (++i < rows.length && !fenceEnd(rows[i]!.text, mark)) {
        // Never borrow the next block's closing fence. A literal example
        // inside this block would have a shorter run of backticks.
        const inner = rows[i]!.text;
        if (inner.startsWith(mark) && /^`+crosscheck-answer[ \t]*$/.test(inner)) return refuse();
      }
      if (i === rows.length) return refuse();
      const body = restore(rows.slice(start, i + 1).map(row => row.text));
      doc.blocks.push({ start: line.start, end: rows[i]!.end });
      doc.sections.set(section, rows[i]!);
      if (body === undefined || !entry.expect || rows[start - 1]?.text.trim()) entry.turn.damaged = true;
      else {
        entry.turn[entry.expect] = body;
        if (entry.expect === 'question') entry.questionRead = true;
      }
      entry.expect = undefined;
      current = undefined;
      continue;
    }
    const list = !commentEnd && bullet.exec(value);
    if (list) {
      listIndent = columns(list[0]);
      inner = value.slice(list[0].length);
      current = undefined;
    }
    // Live Preview also follows a fence on an indented or nested list marker.
    const nested = !commentEnd && /^([ \t]+(?:[-*+]|\d+[.)])[ \t]+)/.exec(value);
    const nestedFence = nested && fenceStart(value.slice(nested[0].length));
    if (nestedFence && nested) listIndent = columns(nested[0]);
    const started = !commentEnd && (nestedFence || fenceStart(inner));
    const wasOpen = !!commentEnd;
    if (!started && (wasOpen || (/[<%$]/.test(value) && !/^(?: {4}|\t)/.test(inner)))) {
      commentEnd = unclosed(value, commentEnd);
      if (!wasOpen && commentEnd) opened = i + 1;
    }
    if (wasOpen || commentEnd || /^ {0,3}(<!--|%%|\$\$)/.test(inner)) {
      if (section) doc.sections.set(section, line);
      if (section === 'Goal') goal.push(value);
      continue;
    }
    if (/^#(?:[ \t]|$)/.test(value)) {
      if (!page.title) page.title = value.slice(1).trim();
      section = '';
      current = entry = undefined;
      claim(value);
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
    fence = started || undefined;
    if (fence) {
      opened = i + 1;
      if (!listIndent) current = undefined;
      continue;
    }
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
        callout(entry, rows, line);
      } else if (entry && value.startsWith('- **Comment** ')) {
        // Comments are part of the displayed reply, not actionable proposals.
        entry.turn.reply += (entry.turn.reply ? '\n\n' : '') + '**Comment** ' + plain(value.slice('- **Comment** '.length));
      } else if (entry && value.startsWith('- **')) {
        const proposal = proposalLine(value);
        if (proposal) {
          entry.turn.proposals.push(proposal);
          current = { line, details: [] };
          doc.proposals.set(proposal.id, { ...current, proposal, turn: entry.turn });
        }
      }
    } else {
      const item = itemLine(doc, section, line, rows);
      if (item) current = item;
    }
  }
  if (fence || commentEnd) return refuse();
  if (!doc.sections.has('Thread')) doc.problem = 'The Thread heading is missing.';
  for (const { turn, expect, questionRead } of doc.turns.values()) {
    if (turn.damaged || expect || (!questionRead && turn.state !== 'pasted')) {
      turn.damaged = true;
      turn.question = turn.reply = turn.message = '';
    }
  }
  page.goal = goal.join('\n').trim();
  resolve(doc);
  return doc;
}
