import { isModelName, json, type Input, type Model, type Provider, type ProviderEvent } from './types';

/** Its own reminders each ask the model again. They are for work on files. */
const REMINDERS = ['skill-reminder', 'verify-reminder', 'goal-reminder', 'todo-reminder', 'scope-reminder', 'memory'];
/** Kinds of work a chat has no use for. A `toolCall` counts only once it has worked, because a refused one did nothing. */
const WORK = ['userShell', 'subagent', 'workflow', 'webSearch', 'monitorFeed', 'sideChat'];
const REFUSED = ['failed', 'cancelled', 'rejected', 'timedOut'];
const NOT_READY = 'Muse Code did not get ready for a question.';

/** Its protocol wants IDs that hold the time (UUID version 7). */
function id(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16)), now = Date.now();
  for (let i = 0; i < 6; i++) bytes[i] = Math.floor(now / 2 ** (40 - 8 * i)) % 256;
  bytes[6] = 0x70 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/** It takes a question only in a session, and a session only after a greeting. So each step waits for the reply to the one before. */
function converse(prompt: string, folder: string): Input {
  const line = (it: object) => `${JSON.stringify({ jsonrpc: '2.0', ...it })}\n`;
  const sessionId = id();
  const steps = [
    line({ method: 'initialized' }) + line({ id: 1, method: 'session/start', params: { commandId: id(), sessionId, workspaceRoot: folder, approvalMode: 'denyUnmatched' } }),
    line({ id: 2, method: 'turn/start', params: { commandId: id(), sessionId, input: [{ type: 'text', text: prompt }] } }),
  ];
  let step = 0;
  return {
    first: line({ id: 0, method: 'initialize', params: { clientInfo: { name: 'crosscheck', version: '0' } } }),
    next(said) {
      const event = json(said);
      if (!event || event.method !== undefined || event.id !== step || !event.result) return;
      if (step === 1 && event.result.sessionId !== sessionId) throw new Error(NOT_READY);
      return steps[step++];
    },
  };
}

export const muse: Provider = {
  kind: 'built-in',
  id: 'muse',
  name: 'Muse Code (Meta)',
  binaries: ['muse'],
  manualCheck: true,
  identity: /^Muse Code \d/,
  installUrl: 'https://dev.meta.ai/docs/muse-code',
  signInCommand: 'muse login',
  where: 'On this computer, with its model online at Meta',
  runsIn: 'local',
  limits: 'Crosscheck asks Muse Code to use no tools, but could not confirm that MCP servers you set up in it stay off. Hooks set by an administrator may still run.',
  adds: "Muse Code adds Meta's long instructions for coding, and details of the empty folder it runs in.",
  structure: 'prompt',
  model: 'default',
  auth: {
    args: ['usage', '--json'],
    read: ({ code, stdout, stderr }) => {
      if (code !== 0) return /not logged in/i.test(stderr) ? 'signed-out' : 'unknown';
      // Only this one is shown whole in the documentation. What a subscription prints is not known well enough.
      const said = json(stdout.trim());
      return said?.reason === 'api_key' && said.allowance === null ? 'signed-in' : 'unknown';
    },
  },
  models: {
    args: ['exec', '--list-models'],
    read: ({ code, stdout }): Model[] => code !== 0 ? []
      : [...new Set(stdout.split('\n').map(it => it.trim()).filter(it => it.length <= 256 && isModelName(it)))].map(it => ({ id: it, name: it })),
  },
  memory: { off: 'Muse Code answers without its own memory. Crosscheck has no switch for it.' },
  // Contributor mode lets Meta train on the text. It is on by default with a subscription.
  args: ({ model }) => [
    'serve', '--preset', 'empty', '--disable-shell', '--disable-write', '--disable-request-user-input', '--no-session-log',
    '--contributor-mode', 'off', '--sandbox-network', 'restricted', ...(model ? ['--model', model] : []),
    ...['hooks={}', 'prompt.surfaces={"default":"off"}', 'telemetry.enabled=false', 'tools.web_search.mode="off"', 'tools.web_fetch.enabled=false',
      'plugins.activation.muse-core="off"', ...REMINDERS.map(it => `runtime_capabilities.plugin:tbh-reminders:reminder:${it}.enabled=false`)].flatMap(it => ['-c', it]),
  ],
  input: converse,
  parser() {
    const texts = new Map<string, string>();
    let ended = false, cut = false;
    const end = (reason: 'signed-out' | 'needs-you' | 'failed', message: string): ProviderEvent[] => { ended = true; return [{ type: 'end', ok: false, reason, message }]; };
    return line => {
      const event = json(line);
      if (!event || ended) return [];
      if (event.error) return end('failed', `${NOT_READY} ${event.error.message ?? ''}`.trim());
      const { method, params } = event, item = params?.item;
      if (/^(approval\/request|userInput\/request)/.test(method)) return end('needs-you', 'Muse Code asked for permission or for more input. Crosscheck never gives it, so this run was ended.');
      // Any other request would wait for a reply for ever.
      if (method && event.id !== undefined) return end('failed', 'Muse Code asked for something Crosscheck does not know, so this run was ended.');
      if (typeof method === 'string' && method.startsWith('item/') && item) {
        if (WORK.includes(item.kind) || (item.kind === 'toolCall' && method === 'item/completed' && !REFUSED.includes(item.status)))
          return end('failed', `Muse Code used a tool (${item.tool ?? item.kind}), although its tools are turned off. This run was ended.`);
        if (item.kind !== 'agentMessage') return [];
        // Remarks while it works are not part of the answer.
        if (item.messagePhase === 'commentary') return [];
        const known = String(item.itemId);
        if (!texts.has(known)) texts.set(known, '');
        cut ||= item.truncated === true || item.cutOff === true;
        if (typeof item.text !== 'string' || !item.text) return [];
        texts.set(known, item.text);
        return [{ type: 'answer', text: item.text, part: known }];
      }
      if (method === 'item/delta' && params?.field === 'text' && typeof params.delta === 'string' && texts.has(String(params.itemId))) {
        const known = String(params.itemId), text = texts.get(known)! + params.delta;
        texts.set(known, text);
        return [{ type: 'answer', text, part: known }];
      }
      if (method === 'turn/completed') {
        const { terminal, finishReason, error, reason } = params ?? {};
        if (terminal !== 'completed') return end(error?.kind === 'authRequired' ? 'signed-out' : 'failed', String(error?.message ?? reason ?? 'Muse Code reported a failure.'));
        if (cut || (finishReason !== undefined && finishReason !== 'stop')) return end('failed', finishReason === 'length' ? 'The answer was cut off at the length limit of this model.' : 'Muse Code did not say that its answer is complete.');
        ended = true;
        return [{ type: 'end', ok: true }];
      }
      return [];
    };
  },
};
