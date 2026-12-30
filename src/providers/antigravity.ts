import { isModelName, json, looksLikeKey, type Model, type Provider, type ProviderEvent } from './types';

const AGENT = 'crosscheck';
/** For one run only. It is passed on the command line, so nothing in the user's own settings changes. */
const SETTINGS = JSON.stringify({
  agentMode: '', toolPermission: 'strict',
  permissions: { allow: [], ask: [], deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] },
  enableTerminalSandbox: true, allowNonWorkspaceAccess: false, useG1Credits: false,
});
/** An agent without tools. Without this file Antigravity offers its model about 15 tools. */
const INSTRUCTIONS = `---
name: ${AGENT}
description: Answers one question in text, without tools.
tools: []
excludeDefaultComponents: true
mainAgent: true
commandExecutionPolicy: off
---
Answer the message in text only. Do not use tools.
`;

export const antigravity: Provider = {
  kind: 'built-in',
  id: 'antigravity',
  name: 'Antigravity (Gemini)',
  binaries: ['agy'],
  manualCheck: true,
  // Its `--version` prints only a number.
  identity: /^Usage: antigravity login\b/m,
  identityArgs: ['login', '--help'],
  installUrl: 'https://antigravity.google/docs/cli/install/',
  signInCommand: 'agy login',
  where: 'On this computer, with its model online at Google',
  runsIn: 'local',
  limits: 'Antigravity also starts the add-ons you set up in it (MCP servers and hooks), and Crosscheck cannot stop that. A hook can add text or act on its own. Antigravity keeps the conversation on this computer, under ~/.gemini.',
  adds: 'Antigravity adds the time, a note about its settings and a short instruction from Crosscheck.',
  structure: 'prompt',
  model: 'default',
  auth: {
    args: ['login', '--status'],
    // As documented: 0 when signed in, otherwise 1. A 1 can also mean that it could not find out.
    read: ({ code, stdout, stderr }) => code === 0 ? 'signed-in' : /not signed in/i.test(stdout + stderr) ? 'signed-out' : 'unknown',
  },
  models: {
    args: ['models'],
    read: ({ code, stdout }): Model[] => {
      const found: Model[] = [];
      for (const line of code === 0 ? stdout.split('\n') : []) {
        // "gemini-made-up-high   Gemini Made-up (High)". A sentence does not look like that.
        const [, id, name] = /^\s*(\S+)(?:\s+(\S.*?))?\s*$/.exec(line) ?? [];
        if (!id || !/[-\d]/.test(id) || id.length > 256 || !isModelName(id) || found.some(m => m.id === id)) continue;
        // The ID may be fine while the rest of a CLI line is private or misleading.
        const safe = name && name.length <= 100 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u.test(name) && !looksLikeKey(name);
        found.push({ id, name: safe ? name : id });
      }
      return found;
    },
  },
  memory: { off: 'Antigravity gets no memory from Crosscheck. Crosscheck has no switch for the memory it keeps.' },
  args: ({ model }) => [
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--no-server', '--disable-slash-commands',
    '--agent', AGENT, '--settings', SETTINGS, ...(model ? ['--model', model] : []),
  ],
  files: { [`.agents/agents/${AGENT}.md`]: INSTRUCTIONS },
  input: prompt => ({ first: `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n` }),
  parser() {
    const texts = new Map<string, string>();
    const tools = new Map<unknown, string>();
    let ready = false, ended = false;
    const end = (reason: 'signed-out' | 'needs-you' | 'failed', message: string): ProviderEvent[] => { ended = true; return [{ type: 'end', ok: false, reason, message }]; };
    const used = (tool: string) => end('failed', `Antigravity used a tool (${tool}), although its tools are turned off. This run was ended.`);
    return line => {
      const event = json(line);
      if (!event || ended) return [];
      if (event.event === 'init') {
        const { agent, permission_mode } = event.init ?? {};
        ready = agent === AGENT && permission_mode === 'strict';
        return ready ? [] : end('failed', "Antigravity did not take Crosscheck's settings, which turn its tools off. This run was ended.");
      }
      const step = event.step_update;
      if (event.event === 'step_update' && step) {
        if (step.step_type === 'tool') {
          // One with an error was refused and did nothing.
          if (step.tool_info?.error) tools.delete(step.step_index); else tools.set(step.step_index, String(step.tool_name ?? 'unknown'));
          if (step.state === 'DONE' && tools.has(step.step_index)) return used(tools.get(step.step_index)!);
        }
        if (step.subagent_info) return used('a sub-agent');
        if (step.step_type !== 'agent_response' || typeof step.text_delta !== 'string' || !step.text_delta) return [];
        if (!ready) return end('failed', 'Antigravity did not say how it was started. This run was ended.');
        const part = String(step.step_index), text = (texts.get(part) ?? '') + step.text_delta;
        texts.set(part, text);
        return [{ type: 'answer', text, part }];
      }
      if (event.event === 'result') {
        const { status, response, error } = event.result ?? {};
        if (status === 'WAITING') return end('needs-you', 'Antigravity asked for permission or for more input. Crosscheck never gives it, so this run was ended.');
        if (status !== 'SUCCESS') {
          const message = typeof error === 'string' ? error : String(error?.message ?? `Antigravity ended with "${status}".`);
          return end(/authentication (failed|required)|not signed in/i.test(message) ? 'signed-out' : 'failed', message);
        }
        if (!ready) return end('failed', 'Antigravity did not say how it was started. This run was ended.');
        for (const tool of tools.values()) return used(tool);
        ended = true;
        return [...(typeof response === 'string' && response.trim() ? [{ type: 'answer' as const, text: response.trimEnd() }] : []), { type: 'end', ok: true }];
      }
      return [];
    };
  },
};
