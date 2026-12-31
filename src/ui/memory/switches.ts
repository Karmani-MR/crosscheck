// Each AI's own memory switch. Not set by Marc: on from the start for Codex and Claude in a fresh profile, else it follows whether that AI may get notes. Locked-off AIs can't be turned on in this version.
import { ButtonComponent, Modal, Notice, Setting, type App } from 'obsidian';
import type { LiveStore } from '../../app/live-store';
import { ALLOW, CANCEL, needsWarning, WARNING_TITLE, WARNING_WORDS, warningChoice, type Current, type Target } from '../../memory/perplexity';
import { DEFAULT_MARK, itself, memoryState, type Binding, type MemorySettings, type MemoryState, type SwitchValue } from '../../memory/settings';

const SAYS: Record<MemoryState, string> = {
  changed: 'Off: this AI changed since you turned memory on (another program, address or model), or you turned it on before this was checked. It gets no memories until you turn it on again.',
  'on': 'On: you turned it on.',
  'off': 'Off.',
  'default-on': 'On from the start for this AI. Turn it off here if you like.',
  'follows-notes-on': 'Follows notes: on. This AI may get notes, so it may get memories.',
  'follows-notes-off': 'Follows notes: off. This AI may not get notes, so it gets no memories.',
  'locked': 'Crosscheck shares no memories with this AI in this version.',
};

/** Perplexity's memory warning, about the program saved when it opened. Cancel is the default; only Allow writes the yes, once, and
 * only if that program is still the one saved. Escape or closing writes nothing. */
export class PerplexityMemoryWarning extends Modal {
  private choice;
  constructor(app: App, ai: string, current: Current, accept: (t: Target) => Promise<void>, private after: () => void) {
    super(app);
    let warned: Target | undefined; try { warned = current(ai); } catch { warned = undefined; }
    this.choice = warningChoice(warned, () => current(ai), accept);
  }
  onOpen() {
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle(WARNING_TITLE);
    for (const text of WARNING_WORDS) this.contentEl.createEl('p', { text });
    const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
    const cancel = new ButtonComponent(row).setButtonText(CANCEL).setCta().onClick(() => { this.choice.cancel(); this.close(); });
    new ButtonComponent(row).setButtonText(ALLOW).setWarning().onClick(async event => {
      if (event.detail > 1) return;
      let ok = false; try { ok = await this.choice.allow(); } catch { ok = false; }
      if (!ok) new Notice('Nothing was allowed: the program for Perplexity changed, or the choice could not be saved. Read the warning again.');
      this.close();
    });
    cancel.buttonEl.focus();
  }
  onClose() { this.choice.cancel(); this.contentEl.empty(); this.after(); }
}

/** Draws one row per AI into `el`, and draws them again after each change. */
export function drawSwitches(app: App, el: HTMLElement, store: LiveStore, settings: () => MemorySettings, save: (ai: string, value: SwitchValue) => Promise<void>, notesOn: (ai: string) => boolean,
  accept: (t: Target) => Promise<void> = async () => { throw new Error('no'); }, current: Current = () => undefined, binding?: Binding) {
  const about = (ai: string) => { try { return store.noteChoices?.about(ai); } catch { return { program: true }; } };
  /** After a row action, that row's new controls ignore input for a moment, so the second click of a double click never lands on them. */
  const quiet = new Map<string, number>(), QUIET_MS = 800;
  const hush = (ai: string) => quiet.set(ai, Date.now() + QUIET_MS);
  /** After Allow or Turn off a tall row gets shorter, so another AI's control can move under the pointer: then every row is quiet. */
  const ALL = '\0all';
  const hushAll = () => quiet.set(ALL, Date.now() + QUIET_MS);
  const hushed = (ai: string) => Math.max(quiet.get(ai) ?? 0, quiet.get(ALL) ?? 0) > Date.now();
  const draw = () => {
    el.empty();
    for (const p of store.get().providers) {
      // Perplexity: a button to read its own warning, not a toggle, until he allowed it for the program saved now.
      if (needsWarning(p.id, itself(about(p.id)), settings(), undefined, current)) {
        const w = new Setting(el).setName(p.name).setDesc('Crosscheck shares no memories with this AI until you read the warning and allow it.')
          .addButton(b => b.setButtonText('Read the warning').onClick(() => new PerplexityMemoryWarning(app, p.id, current, accept, () => draw()).open()));
        w.settingEl.dataset.memoryAi = p.id; w.settingEl.dataset.memoryState = 'warning';
        continue;
      }
      const state = memoryState(settings(), about, undefined, current, notesOn, binding)(p.id), locked = state === 'locked';
      const own = settings().memoryOn?.[p.id];
      const setting = new Setting(el).setName(p.name).setDesc(SAYS[state]);
      setting.settingEl.dataset.memoryAi = p.id; setting.settingEl.dataset.memoryState = state;
      // His on, for a program that is not the one now: the question, with the program shown here only, and one click for this AI only.
      const was = settings().bound?.[p.id];
      // Asked only when Allow would work: a Turn on keeps its default rules, so with another program set it can't be allowed here.
      const allowable = typeof was === 'string' && (!was.startsWith(DEFAULT_MARK) || (() => { try { return binding?.defaultOk(p.id) === true; } catch { return false; } })());
      const shown = state === 'changed' && own === true && allowable ? (() => { try { return binding?.program?.(p.id); } catch { return undefined; } })() : undefined;
      if (shown && binding?.allow) {
        setting.setDesc('');
        setting.descEl.createDiv({ text: `The program used for ${p.name} changed. Allow this program to use approved memories?` });
        setting.descEl.createDiv({ text: `Before: ${shown.was ?? 'not known on this computer'}`, cls: 'cc-memory-was' });
        setting.descEl.createDiv({ text: `Now: ${shown.now}`, cls: 'cc-memory-now' });
        setting.settingEl.dataset.memoryState = 'program-changed';
        setting.addButton(b => b.setButtonText('Allow this program').onClick(async () => {
          if (hushed(p.id)) return;
          b.setDisabled(true);
          hush(p.id); hushAll();
          try { await binding.allow!(p.id, shown); } catch (e) { new Notice(e instanceof Error ? e.message : 'Nothing changed.'); }
          hush(p.id); hushAll(); draw();
        }));
      }
      // His on, paused because the AI changed: only the guarded Allow above, and a plain Turn off. No toggle or follow-notes here,
      // so nothing turns it on for a program he was not shown.
      if (state === 'changed' && own === true) {
        setting.addButton(b => b.setButtonText('Turn off').onClick(async () => {
          if (hushed(p.id)) return;
          b.setDisabled(true);
          hush(p.id); hushAll();
          try { await save(p.id, false); } catch { /* not saved: show what is saved */ }
          hush(p.id); hushAll(); draw();
        }));
        continue;
      }
      // Off from a file older than version 2, or set by him: he can let it follow notes again.
      if (!locked && own !== 'notes' && !(own === undefined && settings().absent === 'notes')) setting.addExtraButton(b => b.setIcon('rotate-ccw').setTooltip('Follow notes again').onClick(async () => {
        if (hushed(p.id)) return;
        hush(p.id);
        try { await save(p.id, 'notes'); } catch { /* not saved: show what is saved */ }
        hush(p.id); draw();
      }));
      setting.addToggle(t => {
        const was = state === 'on' || state === 'default-on' || state === 'follows-notes-on';
        t.setValue(was).setDisabled(locked || hushed(p.id));
        // Freshly drawn right after a row action: disabled until the moment is over, and any change that still comes is put back, unsaved.
        if (!locked && hushed(p.id)) setTimeout(() => { if (!hushed(p.id)) t.setDisabled(false); }, QUIET_MS + 20);
        t.onChange(async v => {
          if (hushed(p.id)) { t.setValue(was); return; }
          hush(p.id);
          try { await save(p.id, v); } catch { /* not saved: show what is saved */ }
          hush(p.id); draw();
        });
      });
    }
  };
  draw();
  return draw;
}

export class MemorySwitchesModal extends Modal {
  /** `save` changes one switch; saves run one at a time from what is saved. */
  constructor(app: App, private store: LiveStore, private settings: () => MemorySettings, private save: (ai: string, value: SwitchValue) => Promise<void>, private notesOn: (ai: string) => boolean = () => false,
    private accept: (t: Target) => Promise<void> = async () => { throw new Error('no'); }, private current: Current = () => undefined, private binding?: Binding) { super(app); }
  onOpen() {
    this.modalEl.addClass('crosscheck-modal');
    this.setTitle('Which AIs may get memories');
    this.contentEl.createEl('p', { cls: 'crosscheck-faint', text: 'Approved memories can go with your question to the AIs switched on here. In a new vault Codex and Claude start on; another AI follows its notes permission until you set its switch, and one you switch on gets approved memories even if it may not get notes. With review on, and always for Perplexity, you see them in the text first. Otherwise they are named above the message box before a press sends them.' });
    drawSwitches(this.app, this.contentEl.createDiv(), this.store, this.settings, this.save, this.notesOn, this.accept, this.current, this.binding);
  }
  onClose() { this.contentEl.empty(); }
}


