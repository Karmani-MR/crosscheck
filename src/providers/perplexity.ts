import { json, type FailureReason, type Provider } from './types';

const reasons: Record<string, FailureReason> = {
  sign_in_required: 'signed-out', interaction_required: 'needs-you',
};

export const perplexity: Provider = {
  id: 'perplexity',
  name: 'Perplexity',
  binaries: ['perplexity'],
  identity: /^perplexity \d/m,
  installUrl: 'https://github.com/perplexityai/perplexity',
  signInCommand: 'perplexity login',
  runsIn: 'cloud',
  // Cloud keeps it off this computer's files. It can still use connected services.
  readOnly: 'not-enforceable',
  structure: 'prompt',
  auth: {
    args: ['computer', 'status'],
    read: ({ code }) => code === 0 ? 'signed-in' : code === 3 || code === 4 ? 'signed-out' : 'unknown',
  },
  args: ({ model, timeoutSeconds }) => [
    'computer', 'exec', '--json', '--device', 'cloud', '--no-project', '--no-save-assets',
    '--on-interaction', 'fail', '--timeout', `${timeoutSeconds}s`,
    ...(model ? ['--model', model] : []),
    '-',
  ],
  parser() {
    // One turn can hold several answer blocks, and each is resent as it grows.
    const answers = new Map<string, string>();
    let ended = false;
    return line => {
      const event = json(line);
      if (!event || ended) return [];
      const fail = (reason: FailureReason, message: string) => {
        ended = true;
        return [{ type: 'end' as const, ok: false as const, reason, message }];
      };
      switch (event.type) {
        case 'session.started':
          return [{ type: 'session', id: String(event.thread_id), url: safeUrl(event.web_url) }];
        case 'turn.completed': ended = true; return [{ type: 'remote-ended' }, { type: 'end', ok: true }];
        case 'turn.cancelled': return [{ type: 'remote-ended' }, ...fail('failed', 'The session was stopped.')];
        case 'turn.failed': return [{ type: 'remote-ended' }, ...fail('failed', String(event.error?.message ?? 'Perplexity reported a failure.'))];
        case 'interaction.requested': return [{ type: 'activity', label: `Waiting for you: ${event.title ?? event.kind}` }];
        // Signed out means it never started. Any other error, such as a lost connection, proves nothing.
        case 'error': return [...(event.code === 'sign_in_required' ? [{ type: 'remote-ended' as const }] : []), ...fail(reasons[event.code] ?? 'failed', String(event.error ?? 'Perplexity reported an error.'))];
      }
      const item = event.item;
      if (item?.kind === 'answer_markdown' && typeof item.markdown === 'string') {
        answers.set(String(item.id), item.markdown);
        return [{ type: 'answer', text: [...answers.values()].join('\n\n') }];
      }
      if (item?.kind === 'step' && item.title) return [{ type: 'activity', label: String(item.title) }];
      return [];
    };
  },
};

function safeUrl(value: unknown) {
  return typeof value === 'string' && value.startsWith('https://') ? value : undefined;
}
