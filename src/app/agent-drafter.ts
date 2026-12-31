import { modelProblem, type RunInput } from '../runtime/run';
import type { Outcome } from '../providers/types';
import { isLockedOff } from '../context/locked';
import { LONGEST_WISH, MOST_FOLDER_NAMES, draftSchema, draftText, namesOf, readDraft, recipient, tooManyFolders, type DraftAnswer, type DraftWords, type LastExchange } from './agent-draft';
import type { AgentRuns } from './agents';
import type { Result } from './store';

/** Lets an AI write the words of an agent. It only gives them back: it cannot save, change, turn on or run one. */
export interface Drafter {
  /** Why this AI cannot write a draft at all, in a sentence to show. Empty if it can. */
  noDrafts(provider: string): string;
  /** Free, and touches no disk: builds exactly what `write` would send. */
  prepare(ask: DraftAsk): Result<DraftPlan>;
  /** Only for the very plan that was on screen. Aborting `control` stops it. */
  write(plan: DraftPlan, control: AbortController): Promise<Result<DraftAnswer>>;
}
/** `folders` only if the user lets the AI see their names. Without it, an answer that names folders is refused. */
export interface DraftAsk { provider: string; wish: string; now: DraftWords; folders?: readonly string[]; last?: LastExchange }
export interface DraftPlan {
  /** Whether the note of the last answer goes along. */
  readonly note: boolean;
  /** A comparison key, not for display. Includes the address and key setting, never the key itself. */
  readonly destination: string;
  /** The complete text that is sent. */
  readonly text: string;
  /** The folders whose names are in the text, after the ones this AI may not have were left out. */
  readonly folders?: readonly string[];
  /** Who gets it, where that is, what is sent besides the text, and what Crosscheck cannot prevent. */
  readonly name: string;
  readonly where: string;
  readonly adds: string;
  readonly limits: string;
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
  /** Whether the note settings let this AI have the name of this folder now. */
  mayName(folder: string, ai: string, model: string): boolean;
  /** Taken when Ask is pressed. Ask it last, right before the text leaves: false if one of these names may no longer go, by the disk as it is then. */
  watchNames(ai: string, model: string): (folders: readonly string[]) => boolean;
  runs: Pick<AgentRuns, 'holdForDraft'>;
}
/** The only rule for who may write a draft: an AI that may not see folder names cannot, whatever it would get. `limits` of a built-in tool says what it can still do. */
function noDrafts({ provider: p, model }: Ai) {
  const no = (why: string) => `${p.name} cannot write drafts, because Crosscheck cannot ${why}.`;
  const info = p.kind === 'program' ? { program: true } : p.kind === 'server' ? { address: p.url, model } : { model };
  if (!isLockedOff(p.id, info)) return p.kind !== 'program' && p.kind !== 'server' && p.limits ? no('turn off all of its tools') : '';
  if (info.program) return no('limit what this program does');
  return no(p.kind !== 'server' || isLockedOff('', info) ? 'turn off all of its tools' : 'tell which model gets the text');
}
const no = (message: string): { ok: false; message: string } => ({ ok: false, message });
/** The model that goes with a question to this AI. */
const sentModel = ({ provider, model }: Ai) => provider.model === 'none' ? '' : model;

export class AgentDrafter implements Drafter {
  /** With each plan, the AI as it was set up then. */
  private plans = new WeakMap<DraftPlan, { id: string; ai: string; folders?: string[] }>();
  constructor(private around: Around) {}

  noDrafts(id: string) { const ai = this.around.ai(id); return ai ? noDrafts(ai) : ''; }

  private nameable(folder: string, id: string, model: string) {
    try { return this.around.mayName(folder, id, model); } catch { return false; }
  }

  prepare({ provider: id, wish, now, folders: asked, last }: DraftAsk): Result<DraftPlan> {
    const ai = this.around.ai(id);
    if (!ai) return no('Choose an AI first.');
    // Before anything he wrote is looked at.
    const why = noDrafts(ai);
    if (why) return no(why);
    if (!wish.trim()) return no('Say first what you want.');
    if (wish.trim().length > LONGEST_WISH) return no(`That is too long. It can have ${LONGEST_WISH.toLocaleString('en')} characters.`);
    const folders = asked?.filter(folder => this.nameable(folder, id, ai.model));
    if (folders && tooManyFolders(folders)) return no(`This vault has too many folders to send all their names: ${folders.length.toLocaleString('en')}. At most ${MOST_FOLDER_NAMES.count} names and ${MOST_FOLDER_NAMES.characters.toLocaleString('en')} characters can go. Turn off "Let the AI see folder names", and choose the folders yourself.`);
    const { provider } = ai, model = sentModel(ai), problem = modelProblem(provider, model);
    if (problem) return no(problem);
    const destination = JSON.stringify([provider, ai.file]);
    // A note goes back only to who wrote it, and only while that one still gets everything it had then.
    // Looking for folder names in it would miss other spellings. A folder counts only under its exact path:
    // a moved or renamed one is another one, even if a part of its path reads the same.
    const listed = new Set(folders), had = last?.gave ?? { folders: [], names: [] };
    const kept = had.folders.every(path => listed.has(path)), named = new Set([...listed, ...namesOf(had.folders)]);
    const note = !!last && last.by === recipient(destination, model) && kept && had.names.every(name => named.has(name));
    const before = last && { user: last.user, note: note ? last.note : undefined };
    const { name, where, adds, limits } = provider, plan: DraftPlan = { note, text: draftText(wish, now, folders, before), folders: folders && [...folders], name, where, adds, limits, model, destination };
    this.plans.set(plan, { id, ai: JSON.stringify(ai), folders });
    return { ok: true, value: plan };
  }

  async write(plan: DraftPlan, control: AbortController): Promise<Result<DraftAnswer>> {
    const { around } = this, made = this.plans.get(plan), ai = made && around.ai(made.id);
    if (!ai || JSON.stringify(ai) !== made!.ai) return no('This AI was changed in the settings. Check what is sent, then ask again.');
    const why = noDrafts(ai);
    if (why) return no(why);
    const held = around.runs.holdForDraft(control);
    if (!held.ok) return held;
    // Before anything is waited for, so that a choice taken back and given again in between is noticed too.
    let stillNamed: ReturnType<Around['watchNames']> | undefined;
    try { if (made!.folders) stillNamed = around.watchNames(made!.id, plan.model); } catch { /* then no name goes */ }
    const recipient = ai.provider.kind === 'server' ? `${plan.name} at ${ai.provider.url}` : plan.name;
    try {
      const outcome = await around.ask({
        provider: ai.provider, prompt: plan.text, schema: draftSchema(!!made!.folders), model: plan.model || undefined, memory: false, file: ai.file,
        timeoutSeconds: DRAFT_SECONDS, signal: control.signal,
        // Sign-in and reading a key can take time. Keep the approved model, not a new one.
        stillAllowed: () => {
          const now = around.ai(made!.id);
          // The model in the text on screen is the one sent, even if the setting has moved on. So it is the one asked about.
          if (!now || JSON.stringify([now.provider, now.file]) !== plan.destination || noDrafts(now) || noDrafts({ ...now, model: plan.model }))
            return 'This AI changed or can no longer write drafts. Nothing was sent. Check the settings before asking again.';
          // Last the disk, because what is known can be behind it. Nothing is waited for between this and the send.
          const names = made!.folders ?? [];
          if (!names.every(folder => this.nameable(folder, made!.id, plan.model)) || (made!.folders && !stillNamed?.(names)))
            return 'Which folder names this AI may have has changed. Nothing was sent. Check the text before asking again.';
        },
      });
      if (around.closed()) return no('Crosscheck is closing.');
      // An answer can win over a Stop that came just before it. It is dropped all the same.
      const sent = `Your words went to ${recipient}.`;
      if (control.signal.aborted) {
        const stopped = outcome.status !== 'answered' && outcome.mayStillBeRunning ? around.explain(outcome) : 'You stopped it. Nothing was filled in.';
        if (outcome.status !== 'answered' && outcome.notSent) return no(stopped);
        return no(stopped + ' ' + (outcome.status === 'answered' ? sent : `Your words may already have gone to ${recipient}.`));
      }
      if (outcome.status !== 'answered') return no(outcome.notSent ? outcome.message : `${around.explain(outcome).replace(/[^.!?]$/, '$&.')} Nothing was filled in.`);
      let reason = '';
      const reply = readDraft(outcome.text, !!made!.folders, message => { reason = message; });
      if (reason) return no(sent + ' ' + reason);
      return reply ? { ok: true, value: reply } : no(`${sent} ${plan.name} did not answer in the form it was asked for, so nothing was filled in. What you wrote is still here.`);
    } finally { held.value(); }
  }
}
