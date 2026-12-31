import type { App, Plugin } from 'obsidian';
import type { Choices, openNotes as open } from './note-shelf';
import type { Agents, AgentsView } from './agents-contract';
import type { Question } from '../context/index';

interface Owner {
  agents: Pick<Agents, 'subscribe'> & { get(): Pick<AgentsView, 'on' | 'agents'> };
  /** Settings supplies this. Off still returns exclusions: whole false, folders empty. */
  noteChoices?: Choices;
}
interface Session { opened?: ReturnType<typeof open>; failed?: boolean; refresh(): void }
const sessions = new WeakMap<App, Session>();

/** Undefined until layout, after unload or in a vault without a local file adapter. */
export const sharedNotes = (app: App) => sessions.get(app)?.opened?.notes;
/** For shared memory's last check of a gone source. Undefined until layout. */
export const sharedFinder = (app: App) => sessions.get(app)?.opened?.finder;

/**
 * Whether the name of this folder may go to the AI that drafts an agent. The agent being written has no folders yet, so this is
 * asked as a draft: only a folder with a note that AI may have, without any chat-only exception. Asked as an agent without folders nothing passes, and asked with
 * the folder itself, an empty one that nobody chose would pass. A no while there are no note settings.
 */
export const mayNameForDraft = (app: App, folder: string, ai: string, model: string, purpose: 'draft'): boolean =>
  purpose === 'draft' && sharedNotes(app)?.mayName(folder, { kind: purpose, ai, ...(model && { model }) }).use === 'yes';

/**
 * The same names once more, by the disk: the connector's own last check, as for notes. `mayNameForDraft` answers from what was read
 * before, so a note that was just changed outside Obsidian can still count there. Make it when Ask is pressed, and ask it right before the send.
 */
export function watchNamesForDraft(app: App, ai: string, model: string, purpose: 'draft'): (folders: readonly string[]) => boolean {
  if (purpose !== 'draft') return () => false;
  const notes = sharedNotes(app), still = notes?.watch({ kind: purpose, ai, ...(model && { model }) });
  return folders => {
    const [first, ...rest] = folders.map(folder => ({ folder }));
    if (!first) return true;
    if (!notes || sharedNotes(app) !== notes || still!([first, ...rest]) !== undefined) {
      // So that the next look at the text already leaves out what changed, also before Obsidian tells of it.
      notes?.recheck(folders);
      return false;
    }
    return true;
  };
}

/** Settles when the finder has read what it is reading now. Undefined if it reads nothing, or there is none. */
export const notesReading = (app: App): Promise<void> | undefined => sessions.get(app)?.opened?.finder.busy();

/** Keep the finder's own list and its errors, even when no notes may be sent. */
export const noteQuestions = (app: App): Question[] | undefined => {
  const opened = sessions.get(app)?.opened;
  return opened?.notes.needsRestart() ? [] : opened?.finder.doubts();
};
export const notesFailed = (app: App): boolean => sessions.get(app)?.failed === true;

/** Settings calls this on every change, including a change back to the old value. */
export function refreshNotes(app: App) { sessions.get(app)?.refresh(); }

/** Register before the store starts its agents. Never wait for layout during plugin load. */
export function startNotes(plugin: Plugin, store: Owner, parseYaml: Parameters<typeof open>[2], openNotes: typeof open) {
  const { app } = plugin;
  if (sessions.has(app)) return;
  let revision = 0, previous: number | undefined, stop: (() => void) | undefined;
  const session: Session = {
    refresh() { revision++; session.opened?.notes.refresh(); },
  };
  sessions.set(app, session);
  // An old connector or delayed onLayoutReady must not start using another session's choices.
  const settings = () => {
    const choices = store.noteChoices;
    if (sessions.get(app) !== session || !choices) throw new Error('Note settings are not ready.');
    return choices;
  };
  const choices: Choices = {
    bounds: () => settings().bounds(),
    about: ai => settings().about(ai),
    allowed: ai => settings().allowed(ai),
    always: () => settings().always(),
    version() {
      const now = settings().version();
      if (!Number.isFinite(now)) throw new Error('Note settings are not ready.');
      if (now !== previous) { previous = now; revision++; }
      return revision;
    },
  };
  plugin.register(() => {
    stop?.();
    if (sessions.get(app) === session) sessions.delete(app);
    // Revoke any outstanding checks even if a caller still holds the connector.
    session.opened?.notes.refresh();
  });
  app.workspace.onLayoutReady(() => {
    if (sessions.get(app) !== session || session.opened || session.failed) return;
    try { session.opened = openNotes(plugin, choices, parseYaml); }
    catch { session.failed = true; return; } // Never keep or display a disk error.
    const permissions = () => {
      const { on, agents } = store.agents.get();
      return JSON.stringify([on, agents.map(({ id, version, model, enabled, folders }) => [id, version, model, enabled, folders])]);
    };
    let last = permissions();
    stop = store.agents.subscribe(() => {
      const now = permissions();
      if (last !== now) { last = now; session.refresh(); }
    });
  });
}
