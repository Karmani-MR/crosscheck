import { json, type Provider } from './types';

export const claude: Provider = {
  id: 'claude',
  name: 'Claude',
  binaries: ['claude'],
  installUrl: 'https://code.claude.com/docs',
  signInCommand: 'claude auth login',
  runsIn: 'local',
  readOnly: 'enforced',
  structure: 'prompt',
  auth: {
    args: ['auth', 'status'],
    read: ({ stdout }) => {
      try { return JSON.parse(stdout).loggedIn === true ? 'signed-in' : 'signed-out'; } catch { return 'unknown'; }
    },
  },
  // Aliases that follow the newest version of each family.
  models: [{ id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }, { id: 'haiku', name: 'Haiku' }],
  args: ({ model }) => [
    '--print', '--output-format', 'stream-json', '--verbose', '--safe-mode', '--tools', '',
    '--strict-mcp-config', '--no-session-persistence',
    ...(model ? ['--model', model] : []),
  ],
  parser() {
    let text = '';
    return line => {
      const event = json(line);
      if (!event) return [];
      if (event.type === 'system' && event.subtype === 'init') return [{ type: 'session', id: String(event.session_id) }];
      if (event.type === 'assistant' && !event.isApiErrorMessage && event.message?.model !== '<synthetic>') {
        const added = (event.message?.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
        if (!added) return [];
        text = text ? `${text}\n\n${added}` : added;
        return [{ type: 'answer', text }];
      }
      if (event.type === 'result') {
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
