import { Modal, Setting, type App } from 'obsidian';
import { INACCESSIBLE, LOST_PROBLEM, MISSING, sameForm, UNREADABLE, UNSAVED, UNSAVED_BEFORE } from '../app/note-rules';
import type { Choice, Notes, Question as Asked } from '../app/notes-contract';
import { CAN_MISS, noteName } from '../app/notes-words';
import type { Result, Store } from '../app/store';
import { Gate } from '../context/gate';
import { PERPLEXITY_CAUTION } from '../context/locked';
import { EXCLUDE_FOLDERS } from '../context/sentences';
import { fill, list, named } from './dom';
import { NoteModal, PathPicker } from './note-modals';

/** `unknown`: something in it is gone, and nobody can tell where. */
type Question = Asked & { unknown?: true };

const FEW = 5;
/** A question that has just changed is not answered by a press that was meant for the one before it. */
const LOOK = 700;

/** Opening this dialog changes nothing. Cancel gets focus, and neither a
 * double-click nor a delayed callback on a closed dialog can authorize. */
export class PerplexityNotesWarning extends Modal {
  constructor(app: App, private approve: () => void) { super(app); }
  onOpen() {
    this.setTitle('Allow Perplexity to use selected notes in chat?');
    const el = this.contentEl;
    el.createEl('p', { text: PERPLEXITY_CAUTION });
    el.createEl('p', { text: 'Turning this on sends nothing. You’ll review the exact text before sending.' });
    const row = el.createDiv({ cls: 'modal-button-container' });
    const cancel = row.createEl('button', { text: 'Cancel' });
    const allow = row.createEl('button', { text: 'Allow selected notes' });
    cancel.onclick = () => this.close();
    allow.disabled = true;
    el.win.setTimeout(() => { if (allow.isConnected) allow.disabled = false; }, LOOK);
    allow.onclick = event => {
      if (allow.disabled || !allow.isConnected || event.detail > 1) return;
      allow.disabled = true;
      this.close();
      this.approve();
    };
    cancel.focus();
  }
  onClose() { this.contentEl.empty(); }
}
const OTHERS = "This service can pass your text on to other companies. Crosscheck can't see that.";
const shown = (path: string) => path.replace(/\.md$/i, '');
const quoted = (path: string) => `"${shown(path)}"`;
/** Still there, even if it is spelled in another way: "private" for "Private". */
const has = (entries: string[], entry: string) => entries.some(it => sameForm(it, entry));
/** What it names is judged beside everything in the vault, as the finder does it. */
function readable(entry: string, { folders, notes }: ReturnType<Notes['tree']>) {
  const gate = new Gate({ whole: true, folders: [], excluded: [entry], missing: [], chats: false, fixed: [] });
  gate.unsure(folders, notes);
  return !gate.unreadable.size;
}

/** What stays when the settings are closed and opened again: an exclusion that is only half typed. It is not in use. */
export interface NotesDraft { exclude: string }

/** What may be used from his notes, and which AI may get it. Everything is kept on this computer and starts off. */
export class NotesSettings {
  readonly el: HTMLElement;
  private parts: Record<'top' | 'questions' | 'scope' | 'ais' | 'excluded', HTMLElement>;
  private rest!: HTMLElement;
  private status!: HTMLElement;
  private also!: HTMLElement;
  private error: HTMLElement;
  private fieldError!: HTMLElement;
  private field!: HTMLInputElement;
  /** Exclusions are optional, so they are folded away. Folding changes nothing. */
  private fold!: HTMLDetailsElement;
  private folded!: HTMLElement;
  private stop: (() => void)[] = [];
  /** The exclusion he is asked about before it is taken out. */
  private leaving = '';
  /** Lists he opened in full. */
  private whole = new Set<string>();
  private drawnAt = 0;
  private busy = false;
  /** Only a forward Tab that lands on Choose can finish the text without Enter. */
  private pending?: number;
  /** He pressed "Start again" once, and reads what that clears. */
  private clearing = false;

  constructor(private app: App, parent: HTMLElement, private notes: Notes, private store: Store, private draft: NotesDraft) {
    this.el = parent.createDiv({ attr: { 'data-cc': 'notes-settings' } });
    const { descEl } = new Setting(this.el).setName('Notes for AIs').setHeading()
      .setDesc('Crosscheck can look for notes that fit your question and list them above Send. Nothing goes to an AI until you press Send. Each computer has its own permissions. Changing them here won’t change them on another computer.');
    const part = (name: string) => this.el.createDiv({ attr: { 'data-part': name } });
    const top = part('top');
    this.error = descEl.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert', 'data-cc': 'notes-error' } });
    this.parts = { top, questions: part('questions'), scope: part('scope'), ais: part('ais'), excluded: createDiv({ attr: { 'data-part': 'excluded' } }) };
    this.parts.questions.setAttr('role', 'status');
    // The field stays the same element whatever is drawn around it, so the cursor never moves while he types.
    this.exclusions();
    new Setting(this.el).setName('More choices').setHeading();
    this.rest = part('rest');
    this.more();
    const { doc } = this.el;
    const cancel = () => this.cancelBlur();
    doc.addEventListener('pointerdown', cancel, true);
    const win = this.field.doc.defaultView;
    win?.addEventListener('blur', cancel);
    this.stop = [notes.subscribe(() => this.draw()), store.subscribe(() => this.draw()), () => {
      doc.removeEventListener('pointerdown', cancel, true);
      win?.removeEventListener('blur', cancel);
      this.cancelBlur();
    }];
    this.draw();
  }

  /** Every finished choice is saved already. What is half typed stays a draft: it must never replace or become an exclusion by itself. */
  close() { for (const stop of this.stop) stop(); this.stop = []; }
  private get open() { return this.stop.length > 0 && this.el.isConnected; }

  private say(result: Result<unknown>) {
    // These are at the top already, each with its button.
    const above = !result.ok && [UNSAVED, UNREADABLE].includes(result.message);
    this.error.setText(result.ok || above ? '' : result.message);
    if (!result.ok) (above ? this.parts.top : this.error).scrollIntoView({ block: 'nearest' });
    return result.ok;
  }
  private choose(change: Partial<Choice>) {
    const before = this.notes.get().choice;
    const wider = change.scope === 'whole' || (change.scope === 'folders' && before.scope !== 'whole')
      || change.folders?.some(folder => !before.folders.includes(folder)) || change.chats || change.leftOut === false || !!change.excluded;
    if (wider && !this.noDraft()) { this.draw(); return false; }
    const done = this.say(this.notes.choose(change)); this.draw(); return done;
  }

  private draw() {
    if (!this.open) return;
    const { notes, parts } = this, { choice, always, problem, ready, cut, guarded, cleared, pendingAis, recoveryWarning } = notes.get();
    const active = this.el.doc.activeElement, at = (active?.closest('[data-key]') as HTMLElement | null)?.dataset.key;
    let asked: Question[] = [], unknown = false;
    try { asked = notes.questions(); } catch { unknown = true; }
    const ais = this.store.get().providers.map(({ id, name, own, model, file }) => ({ id, name, own: !!own, model, file, on: notes.permission(id) === 'on', never: notes.never(id, model) }));
    if (this.leaving && !choice.excluded.includes(this.leaving) && !asked.some(it => it.entry === this.leaving)) this.leaving = '';

    if (problem !== UNREADABLE) this.clearing = false;
    const pendingNames = pendingAis && ais.filter(it => pendingAis.includes(it.id)).map(it => it.name);
    fill(parts.top, [problem, ready, unknown, this.clearing, cleared, cleared && choice.excluded.length, pendingAis && [pendingAis, ais, choice, always, recoveryWarning]], () => {
      if (cleared) {
        // Exclusions that are still in force from before make "none" untrue. He can keep them, or remove them below.
        const kept = choice.excluded.length;
        const row = this.row(parts.top, 'cleared').setDesc((cleared === MISSING
          ? `Crosscheck can’t find your earlier choices. No notes are used.${kept ? '' : ' Add your exclusions again or confirm that you have none.'}`
          : `Your choices were cleared, and no notes are used. The old file is kept in Crosscheck's folder on this computer, as "${cleared}".`)
          + (kept ? ` ${kept === 1 ? 'One exclusion is' : `${kept} exclusions are`} still in force from before, listed below. Keep ${kept === 1 ? 'it' : 'them'}, or remove what you don't want first.` : ''));
        row.addButton(b => b.setButtonText(kept ? 'Keep these exclusions' : 'I have no exclusions').onClick(() => {
          if (this.draft.exclude.trim()) { this.fold.open = true; this.field.focus(); return; }
          this.say(kept ? notes.keepExclusions() : notes.acknowledgeNone());
          this.draw();
        }));
      }
      if (!problem && ready && !unknown) return;
      const setting = this.row(parts.top, 'state'), wrong = problem || (ready ? "Crosscheck can't check your exclusions right now, so it gives out no notes." : '');
      if (wrong) setting.descEl.createDiv({ cls: 'crosscheck-error', text: wrong, attr: { role: 'alert', 'data-cc': 'notes-problem' } });
      else setting.setDesc('Still reading your notes.');
      if (problem === UNSAVED || problem === UNSAVED_BEFORE || problem === LOST_PROBLEM) setting.addButton(b => {
        if (recoveryWarning) setting.descEl.createDiv({ text: recoveryWarning, attr: { role: 'alert' } });
        setting.descEl.createDiv({ text: pendingNames?.length
          ? `Save again will allow notes for ${list(pendingNames)}. Change the switches below first if needed.`
          : 'No AI will be allowed to get notes after Save again.', attr: { 'data-cc': 'pending-permissions' } });
        b.buttonEl.dataset.cc = 'notes-retry';
        b.setButtonText('Save again').setCta().onClick(() => {
          this.cancelBlur();
          if (!this.open || !b.buttonEl.isConnected) return;
          if (this.draft.exclude.trim()) { this.fold.open = true; this.field.focus(); return; }
          // Re-read even if the provider update has not notified the UI yet.
          // A changed preview replaces this button and needs its own press.
          this.draw();
          if (!b.buttonEl.isConnected) return;
          this.say(notes.saveAgain(pendingAis ?? []));
        });
      });
      if (problem === INACCESSIBLE) setting.addButton(b => b.setButtonText('Try again').onClick(() => this.say(notes.retryLoad())));
      if (problem === UNREADABLE) this.startAgain(setting);
    });
    fill(parts.questions, [asked, problem, this.leaving, this.busy, guarded, choice.excluded, [...this.whole]], () => {
      this.drawnAt = Date.now();
      if (!asked.length) return;
      if (problem === UNREADABLE || problem === INACCESSIBLE) {
        new Setting(parts.questions).setName('Needs your answer').setDesc(problem === UNREADABLE ? 'Start again first. Then you can answer these.' : 'Try again first. Then you can answer these.');
        return;
      }
      new Setting(parts.questions).setName('Needs your answer').setDesc(asked.length > 1 ? 'No notes are used until you answer these.' : 'No notes are used until you answer this.').setHeading();
      for (const question of asked.slice(0, FEW)) this.ask(question, choice.excluded, has(guarded, question.entry));
      if (asked.length > FEW) parts.questions.createDiv({ cls: 'setting-item-description', text: `and ${asked.length - FEW} more questions` });
    });
    const some = ais.some(it => it.on && !it.never);
    fill(parts.scope, [choice.scope, choice.folders, some, !!problem, this.whole.has('folders')], () => {
      new Setting(parts.scope).setName('Which notes may be used').setHeading();
      this.scope(choice, some || !!problem);
      if (choice.scope === 'folders') this.folders(choice.folders);
    });
    fill(parts.ais, [ais, pendingAis, problem, ready, unknown], () => {
      const status = pendingAis ? 'No AI gets notes now. The switches show which AIs you will allow if Save again succeeds.' : 'Off until you turn it on.';
      new Setting(parts.ais).setName('Which AIs may get notes').setDesc(`${status} ${CAN_MISS}`).setHeading();
      for (const { id, name, own, model, on, never } of ais) {
        const checked = !never && (pendingAis ? pendingAis.includes(id) : on);
        const desc = never || [pendingAis && checked && 'Off now. Will be allowed after Save again.', own && OTHERS, own && !model && 'It gets notes only with a model you choose under the question.'].filter(Boolean).join(' ');
        const warn = id === 'perplexity' && !checked;
        const blocked = !!never || (warn && (!notes.reviewPerplexityNotes || !!pendingAis || !!problem || !ready || unknown));
        const setting = this.toggle(parts.ais, `ai:${id}`, name, desc, checked, to => {
          if (to && !this.noDraft()) return;
          if (to && id === 'perplexity') {
            if (blocked || !warn) return;
            const confirm = notes.reviewPerplexityNotes?.();
            if (!confirm) {
              this.say({ ok: false, message: 'Perplexity settings could not be verified. Check them and try again.' });
              return;
            }
            new PerplexityNotesWarning(this.app, () => {
              this.draw();
              if (!this.open || !setting.settingEl.isConnected || !this.noDraft()) return;
              this.say(confirm());
              this.draw();
            }).open();
            return;
          }
          this.say(notes.allow(id, to));
          this.draw();
        }, blocked);
        setting.settingEl.dataset.permission = never ? 'never' : checked ? 'on' : 'off';
        setting.settingEl.dataset.activePermission = never ? 'never' : on ? 'on' : 'off';
      }
    });
    fill(parts.excluded, [choice.excluded, guarded, cleared, this.leaving, asked.map(it => it.entry), this.busy, this.whole.has('excluded')], () => this.excluded(choice.excluded, guarded, asked, cleared));
    // Never folded over what he still has to see. It is only ever opened here, not closed.
    if (cleared || this.leaving || this.draft.exclude.trim()) this.fold.open = true;
    this.typed();
    fill(this.rest, [choice.chats, choice.leftOut, always, cut, some, choice.scope, !!problem], () => {
      this.toggle(this.rest, 'chats', 'Also use other Crosscheck chats', 'A chat can quote notes and answers of other AIs.', choice.chats, chats => this.choose({ chats }));
      this.toggle(this.rest, 'left-out', 'Suggested notes start left out', 'You add each one yourself. Notes that are always included stay in.', choice.leftOut, leftOut => this.choose({ leftOut }));
      this.always(always.map(it => it.path), cut, always.length > 2 || !some || !choice.scope || choice.scope === 'off' || !!problem);
    });
    // What had the focus was drawn again, so the focus goes back there.
    if (at && !this.el.contains(this.el.doc.activeElement) && !active?.isConnected) (this.el.find(`[data-key="${CSS.escape(at)}"] :is(select, input, button, [tabindex])`) as HTMLElement | null)?.focus({ preventScroll: true });
  }

  private row(parent: HTMLElement, key: string) { const setting = new Setting(parent); setting.settingEl.dataset.key = key; return setting; }
  /** A line of a list. Obsidian's own class keeps the button beside the name in a narrow window too. */
  private entry(parent: HTMLElement, key: string, name: string) { const setting = this.row(parent, key).setName(name); setting.settingEl.addClass('mod-toggle'); return setting; }

  private scope({ scope, folders }: Choice, some: boolean) {
    const says = !scope || scope === 'off' ? 'No notes are used.' : scope === 'folders' && !folders.length ? 'Add a folder. Until then no notes are used.' : some ? '' : 'No AI gets notes until you allow one below.';
    this.row(this.parts.scope, 'scope').setName('Use notes from').setDesc(says).addDropdown(drop => {
      drop.addOption('off', 'None').addOption('folders', 'Only folders you pick').addOption('whole', 'The whole vault').setValue(scope || 'off').onChange(to => {
        if (!this.choose({ scope: to as Choice['scope'] })) drop.setValue(this.notes.get().choice.scope || 'off');
      });
      named(drop.selectEl, 'Use notes from');
    }).settingEl.dataset.cc = 'notes-scope';
  }

  private folders(folders: string[]) {
    const { scope } = this.parts;
    this.row(scope, 'add-folder').setName('Folders to use').addButton(b => b.setButtonText('Add a folder').onClick(() =>
      this.pick(this.notes.tree().folders.filter(it => !folders.includes(it)), 'Add a folder', folder => this.choose({ folders: [...new Set([...this.notes.get().choice.folders, folder])] }))));
    this.long(scope, 'folders', folders, folder => {
      this.entry(scope, `folder:${folder}`, folder).addExtraButton(b => {
        b.setIcon('x').setTooltip('Remove').onClick(() => this.choose({ folders: this.notes.get().choice.folders.filter(it => it !== folder) }));
        named(b.extraSettingsEl, `Remove ${quoted(folder)} from the folders to use`);
      });
    });
  }

  private pick(paths: string[], title: string, done: (path: string) => void) { new PathPicker(this.app, paths, title, done, this.el).open(); }

  /** The first few, and a button for all of them. */
  private long(parent: HTMLElement, name: string, all: string[], draw: (it: string) => void) {
    const some = this.whole.has(name) || all.length <= FEW + 1 ? all : all.slice(0, FEW);
    some.forEach(draw);
    if (some.length < all.length) this.row(parent, `all:${name}`).addButton(b => b.setButtonText(`and ${all.length - some.length} more`).onClick(() => { this.whole.add(name); this.draw(); }));
  }

  private toggle(parent: HTMLElement, key: string, name: string, desc: string, value: boolean, change: (on: boolean) => void, off = false) {
    return this.row(parent, key).setName(name).setDesc(desc).setDisabled(off).addToggle(toggle => {
      const el = toggle.toggleEl, ai = key.startsWith('ai:');
      const input = ai ? el.querySelector?.<HTMLInputElement>('input[type="checkbox"]') : null;
      // Older Obsidian also puts the label in the tab order, but only its
      // native checkbox handles Space. Newer versions use the label itself.
      const control = input && input.tabIndex >= 0 ? input : el;
      if (control !== el) el.removeAttribute('tabindex');
      const show = () => {
        toggle.setValue(value);
        if (!ai) return;
        // Obsidian can paint an enabled switch without checking the native input.
        if (input) input.checked = value;
        control.setAttr('role', 'switch');
        control.setAttr('aria-checked', String(value));
      };
      show();
      toggle.setDisabled(off).onChange(on => { if (on === value) return; change(on); if (toggle.toggleEl.isConnected) show(); });
      named(control, name);
    });
  }

  /** The list of exclusions, and the field for another one. */
  private exclusions() {
    const { el, draft } = this, { excluded } = this.parts;
    this.fold = el.createEl('details', { cls: 'crosscheck-optional', attr: { 'data-cc': 'notes-optional' } });
    this.folded = this.fold.createEl('summary');
    const head = new Setting(this.fold).setName('Never use').setDesc(EXCLUDE_FOLDERS).setHeading();
    head.settingEl.dataset.cc = 'notes-exclusions';
    this.also = head.descEl.createDiv();
    this.fold.append(excluded);
    const setting = this.row(this.fold, 'exclude').setName('Exclude a folder or note');
    this.status = setting.descEl.createDiv({ attr: { role: 'status', 'data-cc': 'notes-typed' } });
    this.fieldError = setting.descEl.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    setting.addText(text => {
      this.field = text.setPlaceholder('Folder or note').setValue(draft.exclude).inputEl;
      this.field.spellcheck = false;
      named(this.field, 'Exclude a folder or note');
    });
    this.field.addEventListener('input', () => { this.cancelBlur(); draft.exclude = this.field.value; this.fieldError.setText(''); this.typed(); });
    this.field.addEventListener('focus', () => this.cancelBlur());
    this.field.addEventListener('keydown', event => {
      this.cancelBlur();
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      this.add();
    });
    setting.addButton(b => {
      // Blur alone means nothing: a heading, Shift+Tab, Escape or another window
      // can all move focus. Check where an ordinary forward Tab actually landed.
      this.field.addEventListener('keydown', event => {
        if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
        this.pending = this.field.win.setTimeout(() => {
          this.pending = undefined;
          if (this.open && this.field.doc.activeElement === b.buttonEl) this.add();
        }, 0);
      });
      b.setButtonText('Choose…').onClick(() => {
        if (!this.noDraft()) return;
        const { folders, notes } = this.notes.tree(), { excluded } = this.notes.get().choice;
        this.pick([...folders, ...notes].filter(it => !excluded.includes(it)), 'Exclude a folder or note', path => this.exclude(path));
      });
    });
  }

  private typed() {
    const text = this.draft.exclude.trim(), count = this.notes.get().choice.excluded.length;
    this.status.setText(text ? `${quoted(text)} is not excluded yet. Press Enter to exclude it.` : '');
    this.folded.setText(`Exclude folders or notes (optional) · ${count ? `${count} excluded` : 'none added'}${text ? ' · typed text is not excluded yet' : ''}`);
  }
  private cancelBlur() {
    if (this.pending !== undefined) this.field.win.clearTimeout(this.pending);
    this.pending = undefined;
  }
  /** A separate choice cannot also approve a half-typed exclusion. */
  private noDraft() {
    this.cancelBlur();
    if (!this.draft.exclude.trim()) return true;
    this.fieldError.setText('Press Enter in the exclusion field first, or clear it. Then try again.');
    this.fold.open = true;
    this.field.scrollIntoView({ block: 'nearest' });
    return false;
  }
  private add() {
    const text = this.draft.exclude.trim();
    if (!text) return;
    const tree = this.notes.tree(), path = !tree.folders.includes(text) && tree.notes.includes(`${text}.md`) ? `${text}.md` : text;
    if (!readable(path, tree)) { this.fieldError.setText(`${quoted(text)} doesn't clearly name a folder or note, so it would protect nothing. Type the name as Obsidian shows it.`); return; }
    this.leaving = '';
    if (this.exclude(path)) { this.draft.exclude = this.field.value = ''; this.fieldError.setText(''); }
    this.typed();
  }
  private exclude(path: string) {
    const done = this.say(this.notes.choose({ excluded: [...new Set([...this.notes.get().choice.excluded, path])] }));
    this.draw();
    return done && this.notes.get().choice.excluded.includes(path);
  }

  private excluded(entries: string[], guarded: string[], asked: Question[], cleared: string) {
    const { excluded: el } = this.parts;
    if (cleared) this.row(el, 'list-cleared').setName('Your list was cleared. Add your folders again.');
    this.long(el, 'excluded', entries, entry => {
      if (has(asked.map(it => it.entry), entry)) { this.row(el, `excluded:${entry}`).setName(shown(entry)).setDesc('It has an open question above.'); return; }
      if (this.leaving === entry) { const setting = this.row(el, `excluded:${entry}`).setName(shown(entry)); this.warn(setting, entry, () => this.choose({ excluded: this.notes.get().choice.excluded.filter(it => it !== entry) })); return; }
      this.entry(el, `excluded:${entry}`, shown(entry)).addExtraButton(b => {
        b.setIcon('x').setTooltip('Remove').onClick(() => this.leave(entry));
        named(b.extraSettingsEl, `Remove ${quoted(entry)} from what is never used`);
      });
    });
    const others = guarded.filter(it => !entries.includes(it));
    this.also.setText(`${others.length ? `Your templates in ${list(others.map(quoted))} and Crosscheck's` : "Crosscheck's"} own answers and memory are never used either.`);
  }

  private leave(entry: string) { this.leaving = entry; this.draw(); }
  /** Taking an exclusion out is a step of its own, which first says what is gone then. */
  private warn(setting: Setting, entry: string, run: () => void, replaced = false) {
    const from = Date.now();
    const text = replaced ? `Crosscheck will stop asking about ${quoted(entry)}. What is still on your list stays protected. Anything else that was in it is no longer protected.`
      : `Crosscheck will no longer protect ${quoted(entry)}. If it was renamed, add the new name to this list first.`;
    const folder = this.notes.get().choice.excluded.find(it => sameForm(it, entry + '/') && !sameForm(it, entry));
    const moved = folder ? ` "${folder}" still protects the folder, but AIs may now use notes moved out of it.` : '';
    setting.descEl.createDiv({ cls: replaced ? '' : 'crosscheck-error', text: text + moved, attr: { 'data-cc': 'notes-warning' } });
    setting.addButton(b => b.setButtonText('Remove').setWarning().setDisabled(this.busy).onClick(() => {
      if (Date.now() - from < LOOK || !b.buttonEl.isConnected) return;
      if (!this.noDraft()) return;
      this.leaving = '';
      run();
    }));
    setting.addButton(b => b.setButtonText('Keep').setDisabled(this.busy).onClick(() => this.leave('')));
  }

  /** For choices that cannot be read. What it clears is said first. */
  private startAgain(setting: Setting) {
    if (!this.clearing) { setting.addButton(b => b.setButtonText('Start again').onClick(() => { this.clearing = true; this.draw(); })); return; }
    // Cancel is where the first button was, so a double click would close this at once.
    const from = Date.now();
    setting.descEl.createDiv({ cls: 'crosscheck-error', text: 'This clears your choices, also the folders you never want used. Add those again before you choose any notes.', attr: { role: 'alert', 'data-cc': 'notes-warning' } });
    setting.addButton(b => b.setButtonText('Start again').setWarning().onClick(() => { if (Date.now() - from < LOOK) return; this.clearing = false; this.say(this.notes.startAgain()); this.draw(); }));
    setting.addButton(b => b.setButtonText('Cancel').onClick(() => { if (Date.now() - from < LOOK) return; this.clearing = false; this.draw(); }));
  }

  /** Until he answers, no notes are used. */
  private ask(question: Question, excluded: string[], guarded: boolean) {
    const { entry, why, now, unknown } = question, name = quoted(entry), { notes } = this;
    // The exclusion itself is among them as long as it covers anything.
    const places = now.filter(it => it !== entry), setting = this.row(this.parts.questions, `question:${entry}`).setName(shown(entry)), { descEl, settingEl } = setting;
    settingEl.dataset.cc = 'notes-question';
    settingEl.dataset.why = why;
    // Once it was taken out or replaced, the finder takes no Confirm for it any more.
    const listed = has(excluded, entry), template = guarded && !listed, over = !listed && !guarded;
    // Correct can only put the places in the stead of what is in the list as it is. Otherwise it adds them.
    const adds = unknown || !excluded.includes(entry);
    const line = (text: string) => descEl.createDiv({ text });
    if (why === 'unreadable') line("This entry doesn't clearly name a folder or note, so it protects nothing.");
    else if (why === 'gone') line(`Crosscheck can't find this folder or note any more. If it was renamed outside Obsidian, its notes are not protected under the new name. Add the new name to this list before you ${over ? 'remove it' : 'confirm'}.`);
    else if (unknown) line(`Something was deleted or moved out of ${name}, and Crosscheck can't tell where it is now.`);
    else if (why === 'note') line('There is no folder with this name, only a note.');
    else if (why === 'other') line('Something else has this name now, or only a part of it is left.');
    else line(`${name} or something in it was moved.`);
    if (over) line('It is no longer in the list below, but it still waits for your answer.');
    if (template) line("It comes from your templates folder in Obsidian's settings.");
    if (places.length) {
      line(unknown ? 'Found so far:' : why === 'note' ? 'What is there now:' : 'It is here now:');
      const el = descEl.createEl('ul', { attr: { 'data-cc': 'notes-places' } });
      for (const path of places.slice(0, FEW)) el.createEl('li', { text: /\.md$/i.test(path) ? shown(path) + (why === 'note' ? ' (note)' : '') : `The whole folder "${path}"` });
      if (places.length > FEW) el.createEl('li', { text: `and ${places.length - FEW} more` });
    }
    if (this.leaving === entry) { this.warn(setting, entry, () => void this.answer(notes.giveUp(question)), over && !!excluded.length); return; }
    const confirm = why !== 'unreadable' && why !== 'note' && !over;
    if (places.length) line(adds ? `Correct also excludes ${places.length > 1 ? 'these places' : 'this place'}${unknown ? ', but you still have to answer' : ''}.` : `Correct excludes ${places.length > 1 ? 'these places' : 'this place'} instead${now.includes(entry) ? `, and keeps ${name}` : ''}.`);
    if (confirm && (unknown || places.length)) line(unknown ? 'Confirm only if the AIs you allowed may use what is gone.' : `If you confirm, the AIs you allowed can use notes in ${places.length > 1 ? 'these places' : quoted(places[0]!)}.`);
    const left = [...confirm ? ['confirm'] : [], ...template ? [] : ['remove']];
    const press = (text: string, run: () => void) => setting.addButton(b => {
      b.setButtonText(text).setDisabled(this.busy).onClick(() => { if (Date.now() - this.drawnAt >= LOOK && this.noDraft() && b.buttonEl.isConnected) run(); });
      named(b.buttonEl, `${text} ${name}`);
      b.buttonEl.dataset.answer = text.toLowerCase();
    });
    if (places.length) press('Correct', () => void this.answer(notes.correct(question), adds && `The places were added.${left.length ? ` Now ${left.join(' or ')} it.` : ''}`));
    if (confirm) press('Confirm', () => void this.answer(notes.confirm(question)));
    // The setting of another plugin cannot be changed here.
    if (!template) press('Remove', () => this.leave(entry));
  }

  private async answer(asked: Promise<Result<boolean>>, then?: string | false) {
    this.busy = true;
    this.draw();
    const done = await asked.catch(() => ({ ok: false as const, message: 'Your answer could not be saved, so the question stays open.' }));
    this.busy = false;
    if (!this.open) return;
    this.draw();
    let open = false;
    try { open = this.notes.questions().length > 0; } catch { /* Said at the top. */ }
    this.say(done.ok ? done.value || !open ? done : { ok: false, message: then || 'Something changed. Look at the question again.' } : done);
  }

  /** Never drawn again either: it is a field too. */
  private more() {
    const { notes } = this;
    this.row(this.el, 'name').setName('Your name').setDesc('Optional. It tells notes about you from notes about others. It stays on this computer and is never sent.').addText(text => {
      text.setValue(notes.name()).onChange(name => notes.setName(name));
      named(text.inputEl, 'Your name');
    });
  }

  private always(paths: string[], cut: boolean, off: boolean) {
    const { rest, notes } = this;
    this.row(rest, 'always').setName('Always include').setDesc(`Up to three notes that go with every question to an AI you allowed. If one changes, you look at it again first.${cut ? ' The saved list held more than three, so the others were left out.' : ''}`)
      .addButton(b => b.setButtonText('Add a note').setDisabled(off).onClick(() => this.pick(notes.tree().notes.filter(it => !paths.includes(it) && notes.standing(it) === 'yes'), 'Add a note', path => void this.mark(path))));
    for (const path of paths) this.entry(rest, `always:${path}`, noteName(path)).setDesc(shown(path)).addExtraButton(b => {
      b.setIcon('x').setTooltip('Remove').onClick(() => { this.say(notes.unmark(path)); this.draw(); });
      named(b.extraSettingsEl, `Remove ${quoted(path)} from "Always include"`);
    });
  }
  private async mark(path: string) {
    if (!this.noDraft()) return;
    const { notes } = this, note = await notes.openForUser(path);
    if (!this.open) return;
    if (!note) { this.say({ ok: false, message: 'This note could not be read, or it may not be used.' }); return; }
    new NoteModal(this.app, note, [{ text: 'Always include', cta: true, run: () => { const done = notes.mark(path, note.print); return done.ok ? '' : done.message; } }], this.el).open();
  }
}
