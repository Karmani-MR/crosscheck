import { Modal, Notice, type App } from 'obsidian';
import type { Organizing, OrganizeDone, OrganizeProposal, Suggestion } from '../app/store';
import { button, cancelPress } from './dom';
import { drawHidden, hiddenWords } from './hidden';
import { hiddenCharacters } from '../hidden';
import { coverage, inView, READING } from './reading';

type Kind = 'move' | 'rename' | 'tag' | 'link';
const KINDS: [Kind, string, string][] = [
  ['move', 'Move to a folder', 'Folder'], ['rename', 'Rename', 'New name'],
  ['tag', 'Add a tag', 'Tag'], ['link', 'Add a link to a note', 'Note to link to'],
];
const DONE: Record<Kind, string> = { move: 'Moved', rename: 'Renamed', tag: 'Tag added to', link: 'Link added to' };

const SUGGEST: Record<Kind, string> = { move: 'Move', rename: 'Rename', tag: 'Tag', link: 'Link' };

/** What was done since Obsidian started, so that closing the window loses no Undo. */
const history = new WeakMap<App, OrganizeDone[]>();
const LINKS = 8;
/** Longer than the moment in which the change itself refuses a press (800 ms). */
const AGAIN = 900;
/** No path begins with a slash, so this is no folder's name. */
const NEW = '/new';

/** Exactly the characters that will be added, with every line break marked. */
const marked = (text: string) => text.replace(/\r\n|\n/g, '⏎\n').replace(/\n$/, '');

/** One change at a time: shown as it will be, approved by its own press, and undone by another. Nothing here goes to an AI. */
export class OrganizeModal extends Modal {
  private proposal?: OrganizeProposal;
  private wake = 0;
  private look?: () => void;
  /** One for each Undo that has something to be read first. */
  private looks = new Set<() => void>();
  private watch?: ResizeObserver;
  private sending?: AbortController;
  private lookSend?: () => void;
  private resized?: () => void;
  /** Told when an Undo removed a folder that a move had made. */
  private removed?: (folder: string) => void;

  /** `wish`: what he had typed in the chat, as a start. It is copied, so the chat keeps it. */
  constructor(app: App, private organizing: Organizing, private wish = '') { super(app); }

  onOpen() {
    this.setTitle('Organize notes');
    this.modalEl.addClass('crosscheck-modal', 'crosscheck-organize');
    const root = this.contentEl;
    root.createDiv({ cls: 'crosscheck-faint', text: 'You approve each change. Nothing is sent to an AI unless you ask one below and press Send. Crosscheck chats, templates and excluded notes are not listed.' });
    const choices = this.organizing.choices();
    if (!choices.ok) { root.createDiv({ cls: 'crosscheck-error', text: choices.message, attr: { role: 'alert' } }); return; }
    const { notes, folders } = choices.value;
    const folderList = () => [...folders, NEW];
    // Also a box inside the window that scrolls, and a window or text that changes size.
    const looked = () => { this.look?.(); this.lookSend?.(); for (const look of this.looks) look(); };
    this.modalEl.addEventListener('scroll', looked, true);
    this.resized = looked;
    this.modalEl.win.addEventListener('resize', this.resized);
    this.watch = new ResizeObserver(looked);
    this.watch.observe(this.modalEl);
    this.watch.observe(root);

    const field = <K extends 'select' | 'input'>(parent: HTMLElement, label: string, tag: K, cc: string) => {
      const box = parent.createEl('label', { cls: 'crosscheck-field' });
      box.createSpan({ text: label });
      return box.createEl(tag, { attr: { 'data-cc': cc, ...tag === 'input' && { type: 'text' }, 'aria-label': label } });
    };
    const options = (select: HTMLSelectElement, values: string[], first: string) => {
      const chosen = select.value;
      select.empty();
      select.createEl('option', { text: first, value: '' });
      for (const value of values) select.createEl('option', { text: value === NEW ? 'A new folder…' : value, value });
      select.value = values.includes(chosen) ? chosen : '';
    };
    const ai = this.organizing.ai, asking = ai && ai.ais().length ? root.createEl('details', { attr: { 'data-cc': 'organize-ask' } }) : undefined;
    const find = field(root, 'Find a note', 'input', 'organize-find');
    const note = field(root, 'Note', 'select', 'organize-note');
    const kind = field(root, 'Change', 'select', 'organize-kind');
    for (const [value, text] of KINDS) kind.createEl('option', { text, value });
    const rest = root.createDiv();
    let value: HTMLInputElement | HTMLSelectElement;
    /** The name of a folder that is made with the move, when that is chosen. */
    let folderName: HTMLInputElement | undefined;
    /** Told when the change that is shown now was made. Gives back what to do if it is undone. */
    let approved: (() => (() => void)) | undefined;
    const show = button(root, { text: 'Show the change', run: () => preview() });
    show.dataset.cc = 'organize-show';
    const error = root.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    const shown = root.createDiv({ attr: { 'data-cc': 'organize-preview' } });
    const done = root.createDiv({ attr: { 'data-cc': 'organize-done' } });

    /** Anything he changes takes the proposal away, even if he then changes it back. */
    /** The change that was just approved, with its Undo. It is moved down to the others when something new is shown. */
    let just: HTMLElement | undefined;
    const drop = () => { if (just?.firstElementChild) done.append(just.firstElementChild); just = undefined; approved = undefined; this.look = undefined; this.proposal?.dismiss(); this.proposal = undefined; window.clearTimeout(this.wake); shown.empty(); error.empty(); };
    const valueField = () => {
      rest.empty();
      folderName = undefined;
      const [id, , label] = KINDS.find(([id]) => id === kind.value)!;
      if (id === 'move' || id === 'link') {
        value = field(rest, label, 'select', 'organize-value');
        options(value as HTMLSelectElement, id === 'move' ? folderList() : notes, id === 'move' ? 'Choose a folder' : 'Choose a note');
      } else value = field(rest, label, 'input', 'organize-value');
      value.addEventListener('input', drop);
      value.addEventListener('change', drop);
      if (id !== 'move') return;
      const naming = rest.createDiv(), chosen = value;
      chosen.addEventListener('change', () => {
        naming.empty();
        folderName = undefined;
        if (chosen.value !== NEW) return;
        folderName = field(naming, 'New folder name', 'input', 'organize-folder-name');
        folderName.placeholder = 'Name, or Existing folder/Name';
        folderName.addEventListener('input', drop);
      });
    };
    const list = () => options(note, notes.filter(path => path.toLowerCase().includes(find.value.trim().toLowerCase())), 'Choose a note');
    find.addEventListener('input', () => { drop(); list(); });
    note.addEventListener('change', drop);
    kind.addEventListener('change', () => { drop(); valueField(); });
    list();
    valueField();

    const preview = () => {
      drop();
      const wanted = (value.value === NEW ? folderName?.value ?? '' : value.value).trim();
      if (!note.value || !wanted) { error.setText('Choose a note and say what to change.'); return; }
      if (value.value === NEW && folders.includes(wanted)) { error.setText('That folder is there already. Choose it in the list.'); return; }
      const made = this.organizing.propose({ kind: kind.value as Kind, note: note.value, value: wanted });
      if (!made.ok) { error.setText(made.message); return; }
      const proposal = this.proposal = made.value, { view } = proposal;
      // What the approval is about stands right above its button. The whole note, which can be long, comes after it.
      const change = shown.createDiv({ attr: { 'data-cc': 'organize-change' } });
      const needed: HTMLElement[] = [change.createDiv({ cls: 'crosscheck-organize-paths', text: view.from === view.to ? `Note: ${view.from}` : `From: ${view.from}\nTo: ${view.to}` })];
      if (view.makes) needed.push(change.createDiv({ cls: 'crosscheck-organize-paths', attr: { 'data-cc': 'organize-makes' }, text: `New folder: ${view.makes}\nApproving makes it. Undo removes it again only if it is empty.` }));
      if (view.before !== view.after) {
        const added = view.after.slice(view.before.length);
        needed.push(change.createDiv({ cls: 'crosscheck-faint', text: 'Exactly this is added at the end of the note. ⏎ marks a line break.' }));
        needed.push(change.createEl('pre', { cls: 'crosscheck-verbatim crosscheck-organize-added', text: marked(added), attr: { 'data-cc': 'organize-added', tabindex: '0', 'aria-label': 'Text that will be added' } }));
        if (hiddenCharacters(added).length) drawHidden(change.createDiv({ cls: 'crosscheck-hidden-list' }), added);
      }
      if (proposal.links?.total) {
        const { total, unlisted, notes } = proposal.links, rest = notes.length - LINKS;
        needed.push(change.createDiv({ cls: 'crosscheck-error', attr: { 'data-cc': 'organize-links' }, text: [
          `${total === 1 ? '1 link' : `${total} links`} to this note will break, because Crosscheck does not rewrite links:`,
          ...notes.slice(0, LINKS).map(n => `${n.path} (${n.count})`),
          ...rest > 0 ? [`and ${rest} more notes`] : [],
          ...unlisted ? [`${unlisted} in notes that are not listed here (excluded, templates or Crosscheck's own)`] : [],
          'Undo makes them work again.',
        ].join('\n') }));
      } else if (view.warning) needed.push(change.createDiv({ cls: 'crosscheck-faint', text: 'Obsidian knows of no link that this breaks. Crosscheck does not rewrite links.' }));
      if (proposal.access) needed.push(change.createDiv({ cls: 'crosscheck-faint', text: proposal.access, attr: { 'data-cc': 'organize-access' } }));
      const why = change.createDiv({ cls: 'crosscheck-faint', attr: { role: 'status' } });
      let read = false;
      const approve = button(change, { text: 'Approve this change', cls: 'crosscheck-main', once: true, run: async () => {
        if (this.proposal !== proposal || !inView(this.modalEl, needed)) { this.look?.(); return; }
        this.proposal = undefined;
        this.look = undefined;
        // It stays where it was: a second click must land on nothing, not on whatever moves up.
        approve.disabled = true;
        const told = approved;
        const result = await proposal.approve(view);
        approve.lastChild!.textContent = result.ok ? 'Approved' : 'Not done';
        if (!result.ok) { error.setText(result.message); return; }
        history.set(this.app, [...history.get(this.app) ?? [], result.value]);
        if (view.makes && !folders.includes(view.makes)) folders.push(view.makes);
        const unmark = told?.();
        // Undo stands beside "Approved", where he is looking, and not below the whole note.
        just = createDiv();
        approve.before(just);
        this.record(just, result.value, approve, unmark);
        note.focus({ preventScroll: true });
        just.scrollIntoView({ block: 'nearest' });
      } });
      approve.dataset.cc = 'organize-approve';
      // A second press aimed at "Show the change" must not land on this.
      approve.disabled = true;
      const text = (label: string, words: string) => {
        shown.createDiv({ cls: 'crosscheck-faint', text: label });
        shown.createEl('pre', { cls: 'crosscheck-verbatim', text: words, attr: { tabindex: '0', 'aria-label': label } });
        if (hiddenCharacters(words).length) drawHidden(shown.createDiv({ cls: 'crosscheck-hidden-list' }), words);
      };
      if (view.before === view.after) text('The note’s text stays as it is', view.before);
      else { text('Before', view.before); text('After', view.after); }
      this.look = () => {
        const seen = inView(this.modalEl, needed);
        approve.disabled = !read || !seen;
        why.setText(seen ? '' : 'Scroll until everything above this button is in view. Then you can approve.');
      };
      change.scrollIntoView({ block: 'nearest' });
      this.wake = window.setTimeout(() => { read = true; this.look?.(); }, READING);
    };
    // A folder that Undo removed is no longer offered, and its name can be used again.
    this.removed = folder => {
      const at = folders.indexOf(folder);
      if (at >= 0) folders.splice(at, 1);
      if (kind.value === 'move') options(value as HTMLSelectElement, folderList(), 'Choose a folder');
      for (const option of Array.from(asking?.querySelectorAll<HTMLOptionElement>('[data-cc="ask-folder"] option') ?? [])) if (option.value === folder) option.remove();
    };
    if (asking) this.asking(asking, folders, (suggestion, chosen) => {
      find.value = '';
      list();
      note.value = suggestion.note;
      kind.value = suggestion.kind;
      const making = suggestion.kind === 'move' && this.organizing.isNew(suggestion.value);
      // A folder that is there but was not when this window opened.
      if (suggestion.kind === 'move' && !making && !folders.includes(suggestion.value)) folders.push(suggestion.value);
      valueField();
      value.value = suggestion.value;
      if (making) {
        value.value = NEW;
        value.dispatchEvent(new Event('change'));
        folderName!.value = suggestion.value;
      }
      preview();
      approved = chosen;
    });
    // What he has left out since is not named again. It stays, in case he puts it back.
    for (const done_ of history.get(this.app) ?? []) if (done_.shows()) this.record(done, done_);
  }

  /** Ask, look, send, then one suggestion at a time into the preview above. */
  private asking(box: HTMLDetailsElement, folders: string[], review: (suggestion: Suggestion, approved: () => (() => void)) => void) {
    const ai = this.organizing.ai!;
    box.createEl('summary', { text: 'Ask an AI to suggest changes' });
    box.open = !!this.wish;
    const field = <K extends 'select' | 'textarea'>(label: string, tag: K, cc: string) => {
      const row = box.createEl('label', { cls: 'crosscheck-field' });
      row.createSpan({ text: label });
      return row.createEl(tag, { attr: { 'data-cc': cc, 'aria-label': label } });
    };
    const who = field('AI', 'select', 'ask-ai');
    for (const { id, name } of ai.ais()) who.createEl('option', { text: name, value: id });
    const where = field('Which notes', 'select', 'ask-folder');
    where.createEl('option', { text: 'All the notes it may read', value: '' });
    for (const folder of folders) where.createEl('option', { text: folder, value: folder });
    const wish = field('What should it do?', 'textarea', 'ask-wish');
    wish.value = this.wish;
    const show = button(box, { text: 'Show what will be sent', run: () => prepare() });
    show.dataset.cc = 'ask-show';
    // What is said after a press stands below Send, in this order.
    const shown = box.createDiv();
    const error = box.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert', 'data-cc': 'ask-error' } });
    const failed = (message: string) => { error.setText(message); error.scrollIntoView({ block: 'nearest' }); };
    /** Stays when the shown text goes, so that a send which was on its way is not forgotten. */
    const gone = box.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert', 'data-cc': 'ask-gone' } });
    const results = box.createDiv({ attr: { 'data-cc': 'ask-results' } });
    let wake = 0;
    /** Any edit takes the shown text away, and stops a send on its way. */
    const drop = () => {
      if (this.sending) gone.setText('The send was stopped and its answer will not be used. The names may already have been sent.');
      window.clearTimeout(wake); this.lookSend = undefined; this.sending?.abort(); this.sending = undefined; shown.empty(); results.empty(); error.empty();
    };
    for (const el of [who, where]) el.addEventListener('change', drop);
    wish.addEventListener('input', drop);
    const prepare = () => {
      drop();
      const made = ai.prepare({ provider: who.value, wish: wish.value, folder: where.value });
      if (!made.ok) { failed(made.message); return; }
      const plan = made.value;
      // Recipient, names and words: all of it has to have been on screen before Send works.
      const whole = shown.createDiv();
      whole.createDiv({ cls: 'crosscheck-faint', text: `To ${plan.name}${plan.model ? `, model ${plan.model}` : ''}. ${plan.where}. ${plan.adds} ${plan.limits}` });
      whole.createDiv({ cls: 'crosscheck-faint', text: `The names of ${plan.notes.length} notes and ${plan.folders.length} folders and your words. No note's text. ${plan.left ? `${plan.left} notes are left out, as ${plan.name} may not read them.` : ''}` });
      whole.createEl('pre', { cls: 'crosscheck-verbatim', text: plan.text, attr: { 'data-cc': 'ask-text', tabindex: '0', 'aria-label': 'Exactly what will be sent' } });
      const hidden = hiddenWords(hiddenCharacters(plan.text).map(({ kind }) => ({ kind, count: 1 })));
      const reasons = [plan.secret && 'Your words or a name look like they hold a password or key.', hidden && `The text holds ${hidden}.`].filter(Boolean);
      if (hidden) drawHidden(shown.createDiv({ cls: 'crosscheck-hidden-list' }), plan.text);
      const why = createDiv({ cls: 'crosscheck-faint', attr: { role: 'status', 'data-cc': 'ask-why' } });
      const covered = coverage([this.modalEl, this.contentEl], whole);
      let read = false, confirmed = false, sent = false, stopped = '';
      const look = () => {
        const all = covered();
        if (sent) return false;
        send.disabled = !read || !all;
        why.setText(all ? stopped : 'Scroll through all of the text above. Send works once every part of it has been on screen.');
        return all && read;
      };
      const hold = () => { read = false; cancelPress(send); window.clearTimeout(wake); wake = window.setTimeout(() => { read = true; look(); }, READING); look(); };
      const send = button(shown, { text: `Send to ${plan.name}`, cls: 'crosscheck-main', once: true, run: async () => {
        if (sent || !look()) return;
        // The same stop as in the chat: said first, and sent on the next press.
        if (reasons.length && !confirmed) {
          confirmed = true;
          stopped = `Nothing was sent yet. ${reasons.join(' ')} Press Send again to send it.`;
          hold();
          why.scrollIntoView({ block: 'nearest' });
          return;
        }
        sent = true;
        this.lookSend = undefined;
        why.empty();
        gone.empty();
        const control = this.sending = new AbortController();
        send.disabled = true;
        const waiting = shown.createDiv({ cls: 'crosscheck-faint', text: 'Waiting for the answer…', attr: { role: 'status' } });
        const stop = button(shown, { text: 'Stop', run: () => { drop(); failed('Stopped. The names may already have been sent.'); } });
        stop.scrollIntoView({ block: 'nearest' });
        const found = await ai.send(plan, control);
        if (this.sending !== control) return;
        this.sending = undefined;
        waiting.remove();
        stop.remove();
        if (!found.ok) { failed(found.message); return; }
        results.createDiv({ cls: 'crosscheck-faint', attr: { role: 'status' }, text: found.value.length ? `${plan.name} suggests these. Nothing is changed yet: look at each one, then approve it or not.` : `${plan.name} suggests no change.` });
        for (const suggestion of found.value) {
          const row = results.createDiv({ cls: 'crosscheck-organize-row', attr: { 'data-cc': 'ask-row' } });
          const said = `${SUGGEST[suggestion.kind]} ${suggestion.note} → ${suggestion.value}${suggestion.kind === 'move' && this.organizing.isNew(suggestion.value) ? ' (new folder)' : ''}`;
          const words = row.createSpan({ text: said });
          const look = button(row, { text: 'Look', label: `Look at: ${said}`, run: () => review(suggestion, () => {
            look.hide();
            words.setText(`Done: ${said}`);
            return () => { look.show(); words.setText(said); };
          }) });
        }
        results.scrollIntoView({ block: 'nearest' });
      } });
      send.dataset.cc = 'ask-send';
      shown.append(why);
      this.lookSend = look;
      shown.scrollIntoView({ block: 'start' });
      hold();
    };
  }

  /** What was changed stays said in every state of the row. What an Undo answers goes below it. */
  private record(parent: HTMLElement, done: OrganizeDone, approved?: HTMLButtonElement, unmark?: () => void) {
    const { view } = done, item = parent.createDiv({ cls: 'crosscheck-organize-item' });
    const added = view.after.slice(view.before.length).trim();
    item.createDiv({ attr: { 'data-cc': 'organize-label' }, text: view.from !== view.to ? `${DONE[view.kind]} ${view.from} → ${view.to}` : `${view.kind === 'tag' ? 'Tag' : 'Link'} ${added} added to ${view.from}` });
    const folder = view.from.includes('/') ? `the folder ${view.from.slice(0, view.from.lastIndexOf('/'))}` : 'the top folder of the vault';
    // Said before the button: Undo of a tag or link leaves a second full copy of the note on the disk.
    const warning = view.from === view.to && done.said === undefined ? item.createDiv({ cls: 'crosscheck-faint', attr: { 'data-cc': 'organize-copy', tabindex: '0', role: 'note' }, text: done.copies
      ? `Undo keeps a full copy of the note as it is now. It goes outside the vault, to Crosscheck's private folder on this computer: ${done.copies}\nIf it can't be moved there (for example from another disk), it stays as a hidden file in ${folder}. Crosscheck never deletes it: it stays until you delete it.`
      : `Undo keeps a full copy of the note as it is now, as a hidden file in ${folder}, because Crosscheck can't use its private folder. Crosscheck never deletes it: it stays until you delete it. No record of Undo can be kept either: if Obsidian closes in the middle of it, the note may be left only under that hidden name.` }) : undefined;
    const row = item.createDiv({ cls: 'crosscheck-organize-row crosscheck-organize-state' });
    if (approved) {
      // From here on it only says what became of the change.
      approved.dataset.cc = 'organize-state';
      row.append(approved);
    }
    const words = item.createDiv({ cls: 'crosscheck-organize-said', text: done.said ?? '', attr: { role: 'status' } });
    if (done.said !== undefined) return;
    let held = true;
    /** Nothing to undo with while what Undo keeps is not wholly in view. */
    const seen = () => !warning || inView(this.modalEl, [warning]);
    const look = () => { undo.disabled = held || !seen(); };
    const hold = () => { held = true; look(); window.setTimeout(() => { held = false; look(); }, AGAIN); };
    const undo = button(row, { text: 'Undo', once: true, run: async () => {
      if (held || !seen()) { look(); return; }
      held = true;
      look();
      // Left out since it was listed, or not checkable now: it is not read, and Undo waits.
      if (!done.shows()) {
        words.setText('That note is left out now, or your exclusions can\u2019t be checked, so nothing was undone.');
        hold();
        return;
      }
      const result = await done.undo();
      if (result.ok && result.folder?.removed) this.removed?.(result.folder.folder);
      const back = view.from === view.to ? `${view.to} is as it was before.` : `moved back to ${view.from}.`;
      const emptied = result.folder ? result.folder.removed ? ` The new folder ${result.folder.folder} was empty and is removed.` : ` The folder ${result.folder.folder} is kept, as it is not empty or could not be removed.` : '';
      words.setText(!result.ok ? result.message : `Undone: ${back}${emptied}${result.value ? ` A full copy of the note from just before Undo is ${result.value.outside ? `kept outside the vault: ${result.value.at}` : `the hidden file ${result.value.at} in ${folder}`}\nIt stays until you delete it. It is listed here until Obsidian is closed.` : ''}`);
      // Nothing was written, so the button stays. After a moment, so that a second click lands on nothing.
      if (!result.ok && result.again) { hold(); words.scrollIntoView({ block: 'nearest' }); return; }
      this.looks.delete(look);
      undo.remove();
      // The button beside it must not go on saying "Approved".
      if (approved?.lastChild) approved.lastChild.textContent = result.ok ? 'Undone' : 'Check the note';
      if (result.ok) unmark?.();
      warning?.remove();
      // A hidden file was left, or may have been: that stays listed, so that it can be found.
      if (!result.ok || result.value) done.said = words.textContent ?? '';
      else history.set(this.app, (history.get(this.app) ?? []).filter(it => it !== done));
      words.scrollIntoView({ block: 'nearest' });
    } });
    undo.dataset.cc = 'organize-undo';
    this.looks.add(look);
    if (warning) this.watch?.observe(warning);
    hold();
  }

  onClose() {
    if (this.sending) new Notice('The send was stopped and its answer will not be used. The names may already have been sent.');
    if (this.resized) this.modalEl.win.removeEventListener('resize', this.resized);
    this.watch?.disconnect(); this.looks.clear();
    this.lookSend = undefined; this.sending?.abort(); this.sending = undefined; this.look = undefined; window.clearTimeout(this.wake); this.proposal?.dismiss(); this.proposal = undefined; this.contentEl.empty(); }
}
