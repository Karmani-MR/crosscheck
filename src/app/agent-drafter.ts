import { modelProblem, type RunInput } from '../runtime/run';
import type { Outcome } from '../providers/types';
import { isLockedOff } from '../context/locked';
import { LONGEST_WISH, MOST_FOLDER_NAMES, draftSchema, draftText, readDraft, tooManyFolders, writtenNames, type DraftAnswer, type DraftWords, type Exchange } from './agent-draft';
import type { AgentRuns } from './agents';
import type { Result } from './store';

/** Lets an AI write the words of an agent. It only gives them back: it cannot save, change, turn on or run one. */
export interface Drafter {
  /** Why this AI may not see folder names, in a sentence to show. Empty if it may. */
  noFolders(provider: string): string;
  /** Free, and touches no disk: builds exactly what `write` would send. */
  prepare(ask: DraftAsk): Result<DraftPlan>;
  /** Only for the very plan that was on screen. Aborting `control` stops it. */
  write(plan: DraftPlan, control: AbortController): Promise<Result<DraftAnswer>>;
}
/** `folders` only if the user lets the AI see their names. Without it, an answer that names folders is refused. `sawFolders`: the note was written with those names in view. `notHis`: folder names that an AI, or nobody knows who, wrote into the form. */
export interface DraftAsk { provider: string; wish: string; now: DraftWords; notHis: readonly string[]; folders?: readonly string[]; last?: Exchange & { sawFolders?: boolean } }
export interface DraftPlan {
  /** The complete text that is sent. */
  readonly text: string;
  /** Who gets it, where that is, what is sent besides the text, and what Crosscheck cannot prevent. */
  readonly name: string;
  readonly where: string;
  readonly adds: string;
  readonly limits: string;
  /** What is on this computer's disk while it runs. Empty for most. */
  readonly disk: string;
  /** Empty: the AI's own default. */
  readonly model: string;
}

/** The longest an answer may take. */
export const DRAFT_SECONDS = 300;

type Ai = { provider: RunInput['provider']; file?: string; model: string };
interface Around {
  ai(id: string): Ai | undefined;
  ask(input: RunInput): Promise<Outcome>;
  explain(outcome: Exclude<Outcome, { status: 'answered' }>): string;
  closed(): boolean;
  runs: Pick<AgentRuns, 'holdForDraft'>;
}
/** `limits` of a built-in tool says what it can still do. For an added AI, one rule decides, and the reason has to fit it. */
function noFolders({ provider: p, model }: Ai) {
  const no = (why: string) => `Not available for ${p.name}, because Crosscheck cannot ${why}.`;
  if (p.kind !== 'program' && p.kind !== 'server') return p.limits ? no('turn off all of its tools') : '';
  const info = p.kind === 'server' ? { address: p.url, model } : { program: true };
  if (!isLockedOff(p.id, info)) return '';
  if (info.program) return no('limit what this program does');
  return no(isLockedOff('', info) ? 'turn off all of its tools' : 'tell which model gets it');
}
/** A program writes its answer to a file in the run's folder. See `Leftovers` for what a crash leaves. */
const DISK = 'While it runs, its answer is in a private temporary folder. Crosscheck deletes the folder when the run ends. After a crash on macOS or Linux, it tries again the next time it starts in this vault.';
const no = (message: string): { ok: false; message: string } => ({ ok: false, message });

export class AgentDrafter implements Drafter {
  /** With each plan, the AI as it was set up then. */
  private plans = new WeakMap<DraftPlan, { id: string; ai: string; folders: boolean }>();
  constructor(private around: Around) {}

  noFolders(id: string) { const ai = this.around.ai(id); return ai ? noFolders(ai) : ''; }

  prepare({ provider: id, wish, now, notHis, folders, last }: DraftAsk): Result<DraftPlan> {
    const ai = this.around.ai(id);
    if (!ai) return no('Choose an AI first.');
    // The page has turned them off by now. Here it holds for any caller.
    const barred = (folders || last?.sawFolders) && noFolders(ai);
    if (barred) return no(`Folder names were not sent. ${barred}`);
    const names = noFolders(ai) && writtenNames(now, notHis);
    if (names && names.length) return no(`${ai.provider.name} never gets folder names, and the form has some that an AI may have written: ${names.join(', ')}. Nothing can be sent until they are gone.`);
    if (!wish.trim()) return no('Say first what you want.');
    if (wish.trim().length > LONGEST_WISH) return no(`That is too long. It can have ${LONGEST_WISH.toLocaleString('en')} characters.`);
    if (folders && tooManyFolders(folders)) return no(`This vault has too many folders to send all their names: ${folders.length.toLocaleString('en')}. At most ${MOST_FOLDER_NAMES.count} names and ${MOST_FOLDER_NAMES.characters.toLocaleString('en')} characters can go. Turn off "Let the AI see folder names", and choose the folders yourself.`);
    const { provider } = ai, model = provider.model === 'none' ? '' : ai.model, problem = modelProblem(provider, model);
    if (problem) return no(problem);
    const { name, where, adds, limits } = provider, plan: DraftPlan = { text: draftText(wish, now, folders, last), name, where, adds, limits, disk: provider.kind === 'program' ? DISK : '', model };
    this.plans.set(plan, { id, ai: JSON.stringify(ai), folders: !!folders });
    return { ok: true, value: plan };
  }

  async write(plan: DraftPlan, control: AbortController): Promise<Result<DraftAnswer>> {
    const { around } = this, made = this.plans.get(plan), ai = made && around.ai(made.id);
    if (!ai || JSON.stringify(ai) !== made!.ai) return no('This AI was changed in the settings. Check what is sent, then ask again.');
    const held = around.runs.holdForDraft(control);
    if (!held.ok) return held;
    try {
      const outcome = await around.ask({
        provider: ai.provider, prompt: plan.text, schema: draftSchema(made!.folders), model: plan.model || undefined, memory: false, file: ai.file,
        timeoutSeconds: DRAFT_SECONDS, signal: control.signal,
      });
      if (around.closed()) return no('Crosscheck is closing.');
      // An answer can win over a Stop that came just before it. It is dropped all the same.
      if (control.signal.aborted) return no(outcome.status !== 'answered' && outcome.mayStillBeRunning ? around.explain(outcome) : 'You stopped it. Nothing was filled in.');
      if (outcome.status !== 'answered') return no(`${around.explain(outcome).replace(/[^.!?]$/, '$&.')} Nothing was filled in.`);
      const reply = readDraft(outcome.text, made!.folders);
      return reply ? { ok: true, value: reply } : no(`${plan.name} did not answer in the form it was asked for, so nothing was filled in. What you wrote is still here. Ask again, or choose another AI.`);
    } finally { held.value(); }
  }
}
