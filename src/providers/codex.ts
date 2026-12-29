import { json, type Provider } from './types';

/**
 * Tools a plain answer does not need. `apps` and `plugins` matter most: they
 * reach the user's connected ChatGPT services and are outside the file sandbox.
 * Set with -c, which ignores names a given Codex version does not know.
 */
const OFF = [
  'apps', 'plugins', 'remote_plugin', 'hooks', 'shell_tool', 'unified_exec', 'browser_use',
  'browser_use_external', 'in_app_browser', 'computer_use', 'image_generation', 'multi_agent',
];

export const codex: Provider = {
  id: 'codex',
  name: 'Codex',
  binaries: ['codex'],
  installUrl: 'https://github.com/openai/codex',
  signInCommand: 'codex login',
  runsIn: 'local',
  readOnly: 'enforced',
  structure: 'schema',
  auth: {
    args: ['login', 'status'],
    read: ({ code, stdout, stderr }) =>
      /not logged in/i.test(stdout + stderr) ? 'signed-out' : code === 0 ? 'signed-in' : 'unknown',
  },
  models: {
    args: ['debug', 'models'],
    read: ({ stdout }) => (json(stdout.trim())?.models ?? [])
      .filter((m: any) => m?.visibility === 'list' && typeof m.slug === 'string')
      .map((m: any) => ({ id: m.slug, name: String(m.display_name ?? m.slug) })),
  },
  args: ({ model, schemaFile }) => [
    'exec', '--json', '--sandbox', 'read-only', '--ephemeral', '--skip-git-repo-check',
    '--ignore-user-config', '--ignore-rules',
    '-c', 'web_search="disabled"',
    ...OFF.flatMap(name => ['-c', `features.${name}=false`]),
    ...(model ? ['--model', model] : []),
    ...(schemaFile ? ['--output-schema', schemaFile] : []),
    '-',
  ],
  parser() {
    let ended = false;
    return line => {
      const event = json(line);
      if (!event || ended) return [];
      if (event.type === 'thread.started') return [{ type: 'session', id: String(event.thread_id) }];
      if (event.type === 'turn.completed') { ended = true; return [{ type: 'end', ok: true }]; }
      if (event.type === 'turn.failed') {
        ended = true;
        const message = String(event.error?.message ?? 'Codex reported a failure.');
        return [{ type: 'end', ok: false, message, reason: /\b401\b/.test(message) ? 'signed-out' : 'failed' }];
      }
      // Top-level errors include passing reconnects, so they are not an ending.
      if (event.type === 'error') return [{ type: 'activity', label: String(event.message ?? 'Reconnecting') }];
      const item = event.item;
      if (item?.type === 'agent_message' && typeof item.text === 'string') return [{ type: 'answer', text: item.text }];
      if (item?.type === 'reasoning') return [{ type: 'activity', label: 'Thinking' }];
      return [];
    };
  },
};
