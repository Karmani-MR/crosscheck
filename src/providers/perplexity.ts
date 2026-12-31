import { isModelName, json, MAX_MODEL_LENGTH, type FailureReason, type Model, type Provider } from './types';

const reasons: Record<string, FailureReason> = {
  sign_in_required: 'signed-out', interaction_required: 'needs-you',
};

export const perplexity: Provider = {
  kind: 'built-in',
  id: 'perplexity',
  name: 'Perplexity',
  binaries: ['perplexity'],
  identity: /^perplexity \d/m,
  installUrl: 'https://github.com/perplexityai/perplexity',
  signInCommand: 'perplexity login',
  where: 'Online, at Perplexity',
  runsIn: 'cloud',
  // The run starts in the cloud. That alone does not keep it off a computer: Perplexity's documentation says a
  // session can move to a connected one set to switch automatically. Not reproduced. It can also use connected services.
  limits: 'It may use services connected to your account, and we found no setting that prevents that. Perplexity can move a session to a computer you have connected, if that computer is set to switch automatically. You can change that on Perplexity\'s website, under Settings > Devices.',
  adds: 'Perplexity adds its own instructions.',
  structure: 'prompt',
  model: 'default',
  auth: {
    args: ['computer', 'status'],
    read: ({ code }) => code === 0 ? 'signed-in' : code === 3 || code === 4 ? 'signed-out' : 'unknown',
  },
  // Which ones there are depends on the account, so none are written here.
  models: { args: ['computer', 'models', '--json'], read: ({ code, stdout }) => code === 0 ? readModels(stdout) : [] },
  memory: {
    off: 'Perplexity runs incognito: it does not read or save memory, and it deletes its copy after a day. The answer stays in your vault.',
    on: 'Perplexity may use what it remembers about you, and may remember what is sent.',
  },
  lookThere: 'With its memory off the session is not in your history: "perplexity computer session list --incognito" in a terminal shows it for a day.',
  args: ({ model, timeoutSeconds, memory }) => [
    'computer', 'exec', '--json', '--device', 'cloud', '--no-project', '--no-save-assets',
    '--on-interaction', 'fail', '--timeout', `${timeoutSeconds}s`,
    ...(memory ? [] : ['--incognito']),
    ...(model ? ['--model', model] : []),
    '-',
  ],
  parser() {
    // One turn can hold several answer blocks, and each is resent as it grows.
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
          return [{ type: 'session', id: String(event.thread_id), url: safeUrl(event.web_url), ...(event.incognito === true ? { shortLived: true } : {}) }];
        case 'turn.completed': ended = true; return [{ type: 'remote-ended' }, { type: 'end', ok: true }];
        case 'turn.cancelled': return [{ type: 'remote-ended' }, ...fail('failed', 'The session was stopped.')];
        case 'turn.failed': return [{ type: 'remote-ended' }, ...fail('failed', String(event.error?.message ?? 'Perplexity reported a failure.'))];
        case 'interaction.requested': return [{ type: 'activity', label: `Waiting for you: ${event.title ?? event.kind}` }];
        // Signed out means it never started. Any other error, such as a lost connection, proves nothing.
        case 'error': return [...(event.code === 'sign_in_required' ? [{ type: 'remote-ended' as const }] : []), ...fail(reasons[event.code] ?? 'failed', String(event.error ?? 'Perplexity reported an error.'))];
      }
      const item = event.item;
      if (item?.kind === 'answer_markdown' && typeof item.markdown === 'string') {
        return [{ type: 'answer', text: item.markdown, part: String(item.id) }];
      }
      if (item?.kind === 'step' && item.title) return [{ type: 'activity', label: String(item.title) }];
      return [];
    };
  },
};

function safeUrl(value: unknown) {
  return typeof value === 'string' && /^https:\/\/[^\s/]\S*$/.test(value) ? value : undefined;
}

function label(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_MODEL_LENGTH || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) return '';
  return value.trim();
}

/** Its modes pick a model for you. Some models have two speeds. */
function readModels(stdout: string): Model[] {
  const { modes, models } = json(stdout.trim()) ?? {}, found: Model[] = [];
  const add = (id: unknown, name: string, group: string, called = name) => {
    if (typeof id === 'string' && id.length <= MAX_MODEL_LENGTH && isModelName(id) && !found.some(m => m.id === id)) {
      found.push({ id, name: label(name) || id, group, called: label(called) || id });
    }
  };
  for (const m of Array.isArray(modes) ? modes : []) {
    const [model, ...rest] = label(m?.description).split(' · '), cost = rest.find(part => /usage$/i.test(part));
    const about = [model, cost?.toLowerCase()].filter(Boolean).join(', ');
    const name = label(m?.label) || label(m?.mode);
    add(m?.mode, name + (about && ` (${about})`), 'Modes', model ? `${name}: ${model}` : name);
  }
  for (const m of Array.isArray(models) ? models : []) {
    const name = label(m?.label) || label(m?.model);
    add(m?.model, name, 'Models');
    for (const speed of Array.isArray(m?.speeds) ? m.speeds : []) {
      const pace = label(speed?.label);
      add(speed?.model, name && pace ? `${name} (${pace.toLowerCase()})` : '', 'Models');
    }
  }
  return found;
}
