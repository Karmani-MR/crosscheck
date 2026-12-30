import { json, type Provider } from './types';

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
  // Aliases that follow the newest version of each family.
  models: [{ id: 'fable', name: 'Fable' }, { id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }, { id: 'haiku', name: 'Haiku' }],
  memory: { off: "Claude answers without its own memory. Crosscheck cannot turn it on, because that would also bring back Claude's hooks, plugins and instruction files." },
  // `--tools ''` does not cover MCP tools, and one MCP server is built in, so those are denied too.
  args: ({ model }) => [
    '--print', '--output-format', 'stream-json', '--verbose', '--safe-mode', '--tools', '',
    '--strict-mcp-config', '--disallowedTools', 'mcp__*', '--disable-slash-commands', '--no-session-persistence',
    ...(model ? ['--model', model] : []),
  ],
  parser() {
    let parts = 0, ended = false;
    return line => {
      const event = json(line);
      if (!event || ended) return [];
      if (event.type === 'system' && event.subtype === 'init') return [{ type: 'session', id: String(event.session_id) }];
      if (event.type === 'assistant' && !event.isApiErrorMessage && event.message?.model !== '<synthetic>') {
        const added = (Array.isArray(event.message?.content) ? event.message.content : [])
          .filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('');
        if (!added) return [];
        return [{ type: 'answer', text: added, part: String(++parts) }];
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
