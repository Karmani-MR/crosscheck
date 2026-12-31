import { check, MAX_TOTAL } from './guard';
import type { Grant, Image } from './guard';

const kinds = ['create', 'append', 'replace', 'delete', 'move'] as const;
const nullable = { type: ['string', 'null'] };
const fields = {
  kind: { type: 'string', enum: kinds }, file: nullable, folder: nullable, name: nullable, text: nullable,
  removeProperties: { type: 'array', items: { type: 'string' } },
};
export const CHANGE_SCHEMA = {
  type: 'object', required: ['reply', 'operations'], additionalProperties: false,
  properties: {
    reply: { type: 'string' },
    operations: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: Object.keys(fields), properties: fields } },
  },
} as const;

export interface Operation {
  kind: typeof kinds[number];
  file: string | null;
  folder: string | null;
  name: string | null;
  text: string | null;
  removeProperties: string[];
}

export interface Review { readonly id: string; readonly text: string }
export interface Preview {
  skipped?: { path: string; message: string; review?: Review }[];
  files: { id: string; path: string; text: string; edit: boolean; hidden: number; added: boolean; reason?: string }[];
  folders: { id: string; path: string; create: boolean }[];
}

export interface Control {
  recovery?: false;
  signal: AbortSignal;
  /** Check current agent, grants, connection revision and plugin shutdown. */
  authorized: () => boolean;
  decisionIds?: string[];
  /** A new random UUID from the store. It becomes the receipt's ID, so a run cut off midway can be matched with what it wrote. */
  runId?: string;
  changed?: (path: string) => void;
}

/** Explicit local Undo or Leave out. Check pilot vault access, Stop and shutdown. */
export interface RecoveryControl {
  recovery: true;
  signal: AbortSignal;
  authorized: () => boolean;
  runId?: string;
  changed?: (path: string) => void;
}

export interface Host {
  resolvesNote(name: string, source: string): boolean;
  parseYaml(text: string): unknown;
  busy(path: string): boolean;
  /** What each open editor holds for this note. It can be ahead of the file by a few seconds. */
  drafts?(path: string): string[];
  process(path: string, compare: (before: string) => string): Promise<void>;
  trash(path: string, verify: () => void): Promise<void>;
}

export interface Step {
  grant: Grant;
  name: string;
  before: Image | null;
  after: { text: string; hash: string } | null;
  stamp?: string;
  restoredStamp?: string;
  state: 'planned' | 'writing' | 'done' | 'undoing' | 'undone' | 'conflict' | 'uncertain';
}

export type Replacement = { before: string; after: string } &
  ({ beforeLine: number; afterLine: number } | { property: string });

export interface Entry {
  /** Body line numbers start at 1, excluding the properties block. */
  replacements?: Replacement[];
  localNotes?: string[];
  kind: Operation['kind'];
  steps: Step[];
  reasons: string[];
  /** Only these unknown, plain property names may be allowed on this device. */
  allowProperties?: string[];
  state: 'ready' | 'held' | 'left-out' | 'applied' | 'conflict' | 'stopped' | 'undone' | 'interrupted';
  message?: string;
}

export interface Receipt {
  id: string;
  started: number;
  decisionIds: string[];
  entries: Entry[];
}

const invalid = 'The teammate did not answer in the agreed form.';
function exact(obj: object, keys: string[]) {
  return obj && typeof obj === 'object' && Object.keys(obj).length === keys.length &&
    keys.every(k => Object.hasOwn(obj, k));
}

// JSON.parse accepts the last of two equal keys. Don't let two consumers
// disagree about which operation or destination the model requested.
function uniqueKeys(raw: string) {
  const stack: Set<string>[] = [];
  for (const m of raw.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (m[0] === '{') stack.push(new Set());
    else if (m[0] === '}') stack.pop();
    else if (m[0].endsWith(':')) {
      const key = JSON.parse(m[0].slice(0, -1));
      const set = stack.at(-1);
      check(set && !set.has(key), invalid);
      set.add(key);
    }
  }
}

function parseAnswer(raw: string): { reply: string; operations: Operation[] } {
  check(typeof raw === 'string' && Buffer.byteLength(raw) <= MAX_TOTAL, invalid);
  let data: { reply: string; operations: Operation[] };
  try { data = JSON.parse(raw); } catch { throw new Error(invalid); }
  check(exact(data, ['reply', 'operations']) && typeof data.reply === 'string' && Array.isArray(data.operations), invalid);
  uniqueKeys(raw);
  return data;
}

/** The words for the user, from a whole and unambiguous answer only. They are to be shown and never decide anything. */
export const parseReply = (raw: string) => parseAnswer(raw).reply;

export function parseChanges(raw: string): Operation[] {
  const { operations } = parseAnswer(raw);
  check(operations.length <= 24, invalid);
  for (const op of operations) {
    check(exact(op, Object.keys(fields)) && kinds.includes(op.kind), invalid);
    const dest = op.kind === 'create' || op.kind === 'move';
    const text = op.kind === 'append' || op.kind === 'create' || op.kind === 'replace';
    check((op.kind === 'create' ? op.file === null : typeof op.file === 'string') &&
      (dest ? typeof op.folder === 'string' && typeof op.name === 'string' : op.folder === null && op.name === null) &&
      (text ? typeof op.text === 'string' : op.text === null) &&
      Array.isArray(op.removeProperties) && op.removeProperties.length <= 32 &&
      (!op.removeProperties.length || op.kind === 'replace') &&
      op.removeProperties.every(s => typeof s === 'string'), invalid);
  }
  return operations;
}
