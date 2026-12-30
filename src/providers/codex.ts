import { json, type Provider } from './types';

/**
 * A plain answer needs no tools. `apps` and `plugins` matter most: they reach
 * the user's connected ChatGPT services and are outside the file sandbox.
 * Set with -c, which ignores names a given Codex version does not know.
 * `npm run test:codex` shows what the installed Codex really offers the model.
 */
const OFF = [
  'apps', 'plugins', 'remote_plugin', 'hooks', 'shell_tool', 'unified_exec', 'browser_use',
  'browser_use_external', 'in_app_browser', 'computer_use', 'image_generation', 'multi_agent',
  'view_image', 'goals', 'skill_search', 'tool_suggest', 'sleep_tool',
];

/** Even if a tool is left, it may read only the empty folder the run starts in, and write nowhere. */
const ONLY_RUN_FOLDER = [
  'default_permissions="crosscheck"',
  'permissions.crosscheck.filesystem={":workspace_roots"={"."="read"}}',
  'permissions.crosscheck.network.enabled=false',
  'approval_policy="never"',
];

/**
 * Coding skills and sub-agents have no place in an answer. The user's global
 * AGENTS.md is still sent: Codex has no switch for it.
 */
const NO_EXTRAS = ['agents.enabled=false', 'skills.include_instructions=false', 'skills.bundled.enabled=false'];

export const codex: Provider = {
  kind: 'built-in',
  id: 'codex',
  name: 'Codex',
  binaries: ['codex'],
  macApp: 'ChatGPT.app/Contents/Resources/codex-cli/bin',
  identity: /^codex-cli \d/m,
  installUrl: 'https://github.com/openai/codex',
  signInCommand: 'codex login',
  where: 'On this computer, with its model online at OpenAI',
  runsIn: 'local',
  limits: '',
  adds: 'Codex adds a fixed reply format, its own instructions, and your global AGENTS.md file if you have one.',
  structure: 'schema',
  model: 'default',
  auth: {
    args: ['login', 'status'],
    read: ({ code, stdout, stderr }) =>
      /not logged in/i.test(stdout + stderr) ? 'signed-out' : code === 0 && /logged in/i.test(stdout + stderr) ? 'signed-in' : 'unknown',
  },
  models: {
    args: ['debug', 'models'],
    read: ({ stdout }) => (json(stdout.trim())?.models ?? [])
      .filter((m: any) => m?.visibility === 'list' && typeof m.slug === 'string')
      .map((m: any) => {
        // The slug is what gets sent, so it is shown where the display name does not already say it.
        const name = String(m.display_name ?? m.slug);
        return { id: m.slug, name: name.toLowerCase() === m.slug.toLowerCase() ? name : `${name} (${m.slug})` };
      }),
  },
  memory: {
    off: 'Codex answers without its own memory.',
    on: 'Codex may use the memory it keeps on this computer, if you turned that on in Codex. Crosscheck cannot show which parts. Nothing asked here is saved to it. This is not your ChatGPT memory.',
  },
  args: ({ model, schemaFile, memory = false }) => [
    'exec', '--json', '--ephemeral', '--skip-git-repo-check',
    '--ignore-user-config', '--ignore-rules',
    ...['web_search="disabled"', ...ONLY_RUN_FOLDER, ...NO_EXTRAS, ...OFF.map(name => `features.${name}=false`),
      `features.memories=${memory}`, `memories.use_memories=${memory}`, 'memories.generate_memories=false'].flatMap(value => ['-c', value]),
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
      // A remark made while working is not the answer.
      if (item?.type === 'agent_message' && item.phase === 'commentary') return [{ type: 'activity', label: 'Working' }];
      if (item?.type === 'agent_message' && typeof item.text === 'string') return [{ type: 'answer', text: item.text }];
      if (item?.type === 'reasoning') return [{ type: 'activity', label: 'Thinking' }];
      return [];
    };
  },
};
