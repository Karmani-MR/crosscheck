import { json, reportedModel, type Model, type Provider, type ProviderEvent } from './types';

/** Nothing of the user's is loaded, no tool can be used and nothing is kept. */
const BARE = [
  '--print', '--output-format', 'stream-json', '--verbose', '--safe-mode', '--tools', '',
  '--strict-mcp-config', '--disallowedTools', 'mcp__*', '--disable-slash-commands', '--no-session-persistence',
];
/** Claude Code's opening handshake. It asks no model anything. */
const HELLO = `${JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })}\n`;
const LATER = 'exact version shown after the answer';
const NEWEST = 'Newest of its kind (changes with Claude updates)';
const EXACT = 'Exact version';
/**
 * The installed Claude Code says which exact ID each of its aliases stands for, and that differs between
 * its versions. So there is no table here. Where it does not say, the names alone are offered.
 */
function readModels(stdout: string): Model[] {
  let listed: unknown;
  for (const line of stdout.split('\n')) {
    const event = json(line.trim());
    if (event?.type === 'control_response') listed ??= event.response?.response?.models;
  }
  const aliases: Model[] = [], exact: Model[] = [];
  for (const m of Array.isArray(listed) ? listed : []) {
    const id = reportedModel(m?.value), resolved = reportedModel(m?.resolvedModel);
    // Its "default" does not follow a model set in Claude's own settings, so no version is claimed for it.
    if (!id || id === 'default') continue;
    const name = id[0]!.toUpperCase() + id.slice(1);
    if (id !== resolved) aliases.push({ id, name: `${name}: ${resolved ? `now ${resolved}` : LATER}`, group: NEWEST });
    if (resolved && !exact.some(e => e.id === resolved)) exact.push({ id: resolved, name: resolved, group: EXACT });
  }
  const found = [...aliases, ...exact];
  // Without its list, the aliases that `claude --help` documents, and Haiku.
  return [{ id: '', name: 'Default model', note: `Default: ${LATER}` }, ...found.length ? found
    : ['fable', 'opus', 'sonnet', 'haiku'].map(id => ({ id, name: `${id[0]!.toUpperCase()}${id.slice(1)}: ${LATER}`, group: NEWEST }))];
}


export const claude: Provider = {
  kind: 'built-in',
  id: 'claude',
  name: 'Claude',
  binaries: ['claude'],
  identity: /\(Claude Code\)/,
  installUrl: 'https://code.claude.com/docs',
  signInCommand: 'claude auth login',
  where: 'On this computer, with its model online at Anthropic',
  runsIn: 'local',
  limits: '',
  adds: 'Claude adds its own instructions.',
  structure: 'prompt',
  model: 'default',
  auth: {
    args: ['auth', 'status'],
    read: ({ stdout }) => {
      try { return JSON.parse(stdout).loggedIn === true ? 'signed-in' : 'signed-out'; } catch { return 'unknown'; }
    },
  },
  models: { args: [...BARE, '--input-format', 'stream-json'], input: HELLO, read: ({ stdout }) => readModels(stdout) },
  memory: { off: "Claude answers without its own memory. Crosscheck cannot turn it on, because that would also bring back Claude's hooks, plugins and instruction files." },
  // `--tools ''` does not cover MCP tools, and one MCP server is built in, so those are denied too.
  args: ({ model }) => [
    ...BARE,
    ...(model ? ['--model', model] : []),
  ],
  parser() {
    let parts = 0, ended = false;
    return line => {
      const event = json(line);
      if (!event || ended) return [];
      const using = (value: unknown): ProviderEvent[] => { const id = reportedModel(value); return id ? [{ type: 'model', id }] : []; };
      if (event.type === 'system' && event.subtype === 'init') return [{ type: 'session', id: String(event.session_id) }, ...using(event.model)];
      if (event.type === 'assistant' && !event.isApiErrorMessage && event.message?.model !== '<synthetic>') {
        const added = (Array.isArray(event.message?.content) ? event.message.content : [])
          .filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('');
        // What the answer itself names counts over what was said at the start.
        return [...using(event.message?.model), ...added ? [{ type: 'answer' as const, text: added, part: String(++parts) }] : []];
      }
      if (event.type === 'result') {
        ended = true;
        // A signed-out run says subtype "success" with is_error true.
        if (event.is_error || event.subtype !== 'success') {
          const message = String(event.result ?? event.subtype ?? 'Claude reported a failure.');
          return [{ type: 'end', ok: false, message, reason: /not logged in|\/login/i.test(message) ? 'signed-out' : 'failed' }];
        }
        return [
          ...(typeof event.result === 'string' && event.result ? [{ type: 'answer' as const, text: event.result }] : []),
          { type: 'end', ok: true },
        ];
      }
      return [];
    };
  },
};
