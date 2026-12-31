import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nodeTest, { type TestContext } from 'node:test';
import { FileGate, type Control, type Host, type Operation, type RecoveryControl } from '../../src/agent-files';
import type { Policy } from '../../src/context/contract';

export const monday = 'Shop/Monday.md';
export const text = '# Monday\n- Check for closures.\n';
export const op = (kind: Operation['kind'], fields: Partial<Operation> = {}): Operation =>
  ({ kind, file: null, name: null, folder: null, text: null, removeProperties: [], ...fields });
/** What Codex answers: words for the user, then changes. */
export const says = (reply: string, ...operations: Operation[]) => JSON.stringify({ reply, operations });
export const reply = (...operations: Operation[]) => says('', ...operations);

/** The file gate checks who owns its history, which Windows cannot answer. Agents are refused there, so their tests are skipped. */
export const test = (name: string, work: (t: TestContext) => void | Promise<void>) =>
  nodeTest(name, { skip: !process.getuid && 'agents need a POSIX system' }, work);

export function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'crosscheck-file-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'vault'), history = join(dir, 'history');
  const path = (s: string) => join(root, s);
  const read = (s: string) => readFileSync(path(s), 'utf8');
  const write = (s: string, body: string) => writeFileSync(path(s), body);
  const exists = (s: string) => existsSync(path(s));
  for (const folder of ['Shop/April', 'Archive', 'Other', 'Shop/Custom templates', 'Shop/Answers']) {
    mkdirSync(path(folder), { recursive: true });
  }
  write(monday, text);
  write('Shop/April/Plan.md', 'Plan');
  write('Archive/April.md', 'Look only');
  write('Other/Other.md', 'Not granted');
  const busy = new Set<string>();
  const trashed: string[] = [];
  const host: Host = {
    resolvesNote: name => exists('Shop/' + name.replace(/\.md$/, '') + '.md'),
    // Stand-in for these small fixtures only. The adapter suite uses Obsidian's reader.
    parseYaml(source) {
      const result: Record<string, unknown> = {};
      let key = '';
      for (const line of source.trimEnd().split(/\r?\n/)) {
        if (!line.trim() || line.trimStart().startsWith('#')) continue;
        const item = /^\s*-\s+(.+)$/.exec(line);
        if (item) { ((result[key] ??= []) as string[]).push(item[1]!); continue; }
        const part = /^([^:]+):\s*(.*)$/.exec(line);
        if (!part || /:\s|^[-?]\s|^!|^['"][^'"]*$/.test(part[2]!)) throw new Error('Bad fixture.');
        key = part[1]!.trim();
        const raw = part[2]!.trim();
        result[key] = raw.startsWith('[') ? raw.slice(1, -1).split(',').map(s => s.trim())
          : raw ? raw.replace(/^(['"])(.*)\1$/, '$2') : null;
      }
      return result;
    },
    busy: s => busy.has(s),
    async process(s, compare) { write(s, compare(read(s))); },
    async trash(s, verify) {
      verify();
      renameSync(path(s), join(dir, 'trashed-' + trashed.length));
      trashed.push(s);
    },
  };
  const excluded = ['Shop/Custom templates', 'Shop/Answers'];
  // These tests exercise the file gate itself. Only tests may unconditionally allow notes.
  const policy: Policy & { watch(): () => undefined } = {
    watch: () => () => undefined,
    mayName: () => ({ use: 'yes' }),
    mayRead: () => ({ use: 'yes' }),
    mayUse: (_, text) => ({ use: 'yes', text, hidden: 0, print: text }),
  };
  const options = { root, history, host, localPilot: true, excluded: () => excluded, policy };
  const gate = new FileGate(options);
  const grants = [gate.bind('Shop', true, true), gate.bind('Archive')];
  const preview = (paths = [monday]) => gate.preview(grants, paths);
  const abort = new AbortController();
  const control: Control = { signal: abort.signal, authorized: () => true, decisionIds: ['d1'] };
  const recovery: RecoveryControl = { recovery: true, signal: abort.signal, authorized: () => true };
  const p = preview();
  const file = p.files[0]!.id, folder = p.folders[0]!.id;
  const create = op('create', { name: 'Handoff.md', folder, text: '# Handoff\n- Call the owner.' });
  const append = op('append', { file, text: '- Owner: shop manager.' });
  const apply = (...ops: Operation[]) => gate.apply(p, reply(...ops), control);
  return { dir, root, history, path, read, write, exists, busy, trashed, host, excluded, options,
    gate, grants, preview, abort, control, recovery, p, file, folder, create, append, apply };
}
