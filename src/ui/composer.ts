import { Component, Notice, type TFile } from 'obsidian';
import type { Kept } from '../context/contract';
import { CAN_MISS } from '../app/notes-words';
import type { TurnId } from '../page/model';
import type { Ask, ModelChoice, NoteAt, Packet, PageView, ProviderView, Recipient, Result } from '../app/store';
import { looksSecret } from '../context/private';
export { looksSecret };
import { asksToOrganize } from '../app/organize-ask';
import { sentWords } from '../app/packet';
import { OrganizeModal } from './organize-modal';
import { button, fill, inFront, list, named, plural, cancelPress, REFUSED } from './dom';
import { hiddenCharacters } from '../hidden';
import { drawHidden, hiddenPlaces, hiddenWords } from './hidden';
import type { Host } from './host';
import { InSight, type Part } from './in-sight';
import { Mic } from './mic';
import { NotesAbove } from './notes-above';
import { inside, type Chips } from './context-list';
import { perplexityHoldsForReview } from '../app/sent-notes';
import { modelOptions, OTHER, showModel, typedModel } from './model-menu';
import { firstReady, label, mayAnswer, remedy, settled, usable, works } from './providers';
import { openSettings } from './note-modals';
import { untouched } from '../page/title';
import { contextNotice } from './context-notice';
import { READING } from './reading';
import { leftOut, RESTATED, switchOn } from '../memory/wire';

/** `notes`: where they stand in `from`. `kept`: every note whose text is in it, and without it nobody knows. */
interface Edit { text: string; from: string; notes?: readonly NoteAt[]; kept?: Kept[]; /** The memory block in `from`, '' for none. */ memory?: string }

/** Kept until the question is sent, also while its tab is closed. */
export interface Draft {
  question: string;
  provider?: string;
  model?: string;
  /** The text last on screen for this question, and what it was built for. */
  seen?: { text: string; question: string; provider: string; notes?: readonly NoteAt[]; kept?: Kept[]; memory?: string };
  /** The last change to that text that was not the user's own typing. Every view has to show it before it sends. */
  unseen?: { why: string; /** Where the new text begins to be another one. */ at: number };
  /** The user's own version of that text, and the text it started from. */
  edit?: Edit;
  /** From the press on Send until the store has answered, also if the tab moves on meanwhile. */
  sending?: boolean;
  /** The last words that came into the question other than by typing. With notes, every view has to show the text once more. */
  given?: object;
  /** Some of it was spoken, so the answer is read aloud. */
  spoken?: boolean;
  /** The view the user spoke in. */
  speaker?: Composer;
  /** The texts of views that closed before the spoken words were there, the last one at the end. The next view that opens goes on with them. */
  left?: string[];
  /** True when nobody chose `provider`: it was only the one that was ready. */
  defaulted?: boolean;
  /** Where it is on screen: nowhere after its tab closed or moved on, twice if the page is open twice. */
  shownBy?: Set<Composer>;
}
/** What a press on Send goes by, taken when it begins: reading on while the button is held is not enough. */
interface Shown {
  read: Set<string>; editedLook?: { key: string; complete: boolean }; confirmed: string; looked: Draft['unseen']; heard?: object;
  /** Why notes are missing, as far as it was on screen. */
  known: string;
  open: boolean; openedFor: string;
  /** Send was not available for a moment. */
  waiting: boolean;
  chips?: Chips;
}
/** By the note itself, not its path. A renamed note keeps its draft, and a new note under a deleted one's name never gets it. */
export type Drafts = WeakMap<TFile, Draft>;

/** How long a line stands still before it counts as seen. */
const STILL = 250;
/** While the text is being scrolled: how long a place has to stay to have been on screen, a few frames. */
const SHOWN = 40;
/** How long a chip has to have stood there before a press can count as made with it in view. */
const CHIPS = 300;

/** The question, who answers it, and exactly what will be sent: once the text was on screen, only that text goes out. */
export class Composer extends Component {
  readonly el = createDiv({ cls: 'crosscheck-composer' });
  private wayIn = button(this.el, { text: 'Settle', icon: 'arrow-down', key: 'Escape', keyName: 'Esc', cls: 'crosscheck-way-in', run: () => this.enterStrip() });
  private run = this.el.createDiv({ cls: 'crosscheck-run' });
  private help = this.el.createDiv({ cls: 'crosscheck-help' });
  private setup = this.el.createDiv({ cls: 'crosscheck-faint', attr: { 'data-cc': 'context-setup' } });
  private error = this.el.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
  private packetBox = this.el.createDiv({ cls: 'crosscheck-packet' });
  private notice = this.packetBox.createDiv({ cls: 'crosscheck-look', attr: { 'data-cc': 'notice', role: 'group', tabindex: '-1' } });
  private packetNote = this.packetBox.createDiv({ cls: 'crosscheck-packet-note' });
  private packetText = this.packetBox.createEl('textarea', { attr: { 'data-cc': 'packet', spellcheck: 'false' } });
  /** What of the text has not been on screen yet, so that a press that is refused is no riddle. */
  private unreadLine = this.packetBox.createDiv({ cls: 'crosscheck-unread', attr: { 'data-cc': 'unread' } });
  private spots = this.packetBox.createDiv({ cls: 'crosscheck-hidden-list' });
  /** Offered when the chat is asked to organize notes, which an AI answering here cannot do. */
  private offer = this.el.createDiv({ cls: 'crosscheck-offer-organize', attr: { 'data-cc': 'organize-offer' } });
  private question = this.el.createEl('textarea', { cls: 'crosscheck-question-field', attr: { 'data-cc': 'question', rows: '1', placeholder: 'Ask anything' } });
  private bar = this.el.createDiv({ cls: 'crosscheck-bar' });
  private provider = this.bar.createEl('select', { cls: 'dropdown', attr: { 'data-cc': 'provider' } });
  private modelBox = this.bar.createDiv({ cls: 'crosscheck-model-box' });
  private mic: Mic;
  private above?: NotesAbove;
  private send = button(this.bar, { text: 'Send', icon: 'arrow-up', key: 'Enter', keyName: '↵', cls: 'crosscheck-main crosscheck-send', once: true, began: () => ({ ...this.asShown(), waiting: this.waiting || this.shifted }), run: (_, then) => { void this.submit(false, then as Shown | undefined); }, refused: () => this.held() });
  /** What the text holds that does not show. It stands here also while the text is closed. */
  private hidden = this.el.createDiv({ cls: 'crosscheck-hidden', attr: { 'data-cc': 'hidden', role: 'status' } });
  /** After a switch of AI or model: whether memories go with it. For him only, never sent. */
  private memoryLine = this.el.createDiv({ cls: 'crosscheck-memory-line', attr: { 'data-cc': 'memory-line', role: 'status' } });
  private foot = this.el.createDiv({ cls: 'crosscheck-foot' });
  /** He chose another AI or model here. */
  private switched = false;
  private summary = this.foot.createSpan({ cls: 'crosscheck-summary' });
  private previewButton = button(this.foot, { text: 'Show the text', cls: 'crosscheck-text', run: () => { void this.togglePreview(); } });
  private elapsed?: HTMLElement;

  private view?: PageView;
  private packet?: Packet;
  /** What `packet` was built for. */
  private packetFor?: Ask;
  private noticeName!: HTMLElement;
  /** Why the text cannot be built. */
  private problem = '';
  /** Why the text on screen needs a look before it is sent. */
  private why = '';
  /** True for a moment after the text on screen changed. */
  private reading = false;
  private wake = 0;
  /** True for a moment after a press that only said why it did not send. */
  private paused = false;
  private pause = 0;
  /** True for a moment after what goes with the question, or who gets it, changed: a press on the button may have been aimed at what was there before. */
  private shifted = false;
  private shift = 0;
  private attached?: string;
  /** The change in `draft.unseen` that this view has shown. */
  private looked?: Draft['unseen'];
  /** The same for `draft.given`. */
  private heard?: object;
  /** The text that needed a look, and who gets it, as this view has shown it after a press. See `confirmedState`. */
  private confirmed = '';
  /** Only notes this view has shown in full, each for one version and one recipient. */
  private read = new Set<string>();
  /** An edit can remove whole notes. Seeing it says nothing about the originals. */
  private editedLook?: { key: string; complete: boolean };
  /** What this view last put into its own text field, or what he made of it there. The draft can hold what another view shows. */
  private field?: Edit;
  private inSight = new InSight(this.packetText);
  private glance = 0;
  private previewOpen = false;
  /** Whom the text was for when it was last opened, or named by a press, with what was allowed then. A text that just stays open after a change of that was not looked at again, even if it is the same. */
  private openedFor = '';
  /** The last failure that made the list search again, so that the same one does not do it without end. */
  private failure = '';
  /** The last press went through. */
  private out = false;
  /** Raised with every change, so a slow preview cannot overwrite a newer one. */
  private version = 0;
  private built = -1;
  private pending = 0;
  private stopClock?: () => void;

  /** `file` is the page this was made for. Its tab may show another page by the time something has been waited for. */
  constructor(private host: Host, private file: TFile | null, private draft: Draft, private enterStrip: () => void) {
    super();
    this.mic = this.addChild(new Mic(host, this.bar, {
      about: draft,
      began: () => { draft.speaker = this; },
      visible: () => this.mic.visible(),
      words: text => this.said(text),
    }));
    this.send.before(this.mic.button);
    const { store, app } = host;
    if (!store.notes) return;
    const above = this.above = new NotesAbove(app, store.notes, { compact: () => !this.reviews, changed: () => { this.watchSet(); this.changed(); }, focus: () => this.focus(), warn: message => this.warn(message), reader: () => { const opened = this.nowFor; return (name, version) => { const to = this.recipient(); if (to && opened === this.whom(to)) this.read.add(this.noteKey(to, { name, version })); }; }, drop: () => this.startAgain(), follow: () => this.follow() });
    this.packetBox.before(above.list.el);
    this.register(() => above.close());
  }

  onload() {
    named(this.packetText, 'The text that will be sent');
    this.noticeName = named(this.notice, '');
    named(this.question, 'Your question');
    named(this.provider, 'AI');
    this.send.dataset.cc = 'send';
    this.previewButton.dataset.cc = 'preview';
    this.previewButton.setAttr('aria-expanded', 'false');
    for (const el of [this.wayIn, this.run, this.help, this.error, this.packetBox, this.offer]) el.hide();
    this.question.before(this.mic.line);
    // What went wrong before is no longer the point.
    this.mic.button.addEventListener('click', () => this.error.hide());
    if (this.draft.left !== undefined) {
      const { left, question, speaker } = this.draft, others = [...this.draft.shownBy ?? []];
      // Text typed in another view since is kept too, if that view is closed as well.
      this.draft.question = [...left, others.some(it => it.question.value === question) ? '' : question].filter(text => text.trim()).join('\n');
      this.draft.left = undefined;
      if (!speaker || !others.includes(speaker)) this.draft.speaker = this;
    }
    this.question.value = this.draft.question;
    this.question.addEventListener('input', () => {
      this.draft.question = this.question.value;
      for (const composer of new Set([this, ...this.draft.shownBy ?? []])) composer.confirmed = '';
      // "Press Send again" was about the text as it stood.
      if (this.error.getText().endsWith('Press Send again.')) this.error.hide();
      if (!this.question.value) { this.draft.spoken = false; this.draft.given = undefined; }
      this.changed(this.previewOpen ? 0 : 150);
    });
    this.question.addEventListener('keydown', event => {
      if (event.isComposing) return;
      // Enter waits out a change of chips or AI just as the button does.
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (!event.repeat) void this.submit(false, { ...this.asShown(), waiting: this.waiting || this.shifted }); }
      if (event.key === 'Escape' && this.wayIn.isShown()) { event.preventDefault(); event.stopPropagation(); this.enterStrip(); }
    });
    this.provider.addEventListener('change', () => {
      this.switched = true;
      this.draft.provider = this.provider.value;
      this.draft.model = this.draft.defaulted = undefined;
      this.error.hide();
      void this.host.store.setSettings({ provider: this.provider.value });
      this.drawProviders();
      for (const composer of this.draft.shownBy ?? []) { composer.drawProviders(); composer.watchSet(); composer.changed(); }
    });
    this.packetText.addEventListener('input', () => {
      // Without `kept` nobody knows which notes it holds, and then it is never sent.
      const { from = '', notes, kept, memory } = this.field ?? { kept: this.above ? undefined : [] };
      this.draft.edit = this.field = { text: this.packetText.value, from, notes, kept, memory };
      this.editChanged();
    });
    const on = this.draft.shownBy ??= new Set();
    on.add(this);
    this.register(() => {
      on.delete(this);
      if (this.draft.speaker === this && this.mic.busy) {
        (this.draft.left ??= []).push(this.question.value);
        if (this.draft.question === this.question.value) this.draft.question = '';
      }
      window.clearTimeout(this.pending);
      window.clearTimeout(this.wake);
      window.clearTimeout(this.pause);
      window.clearTimeout(this.shift);
      window.clearTimeout(this.glance);
    });
    // Scrolling does not bubble.
    this.el.addEventListener('scroll', event => {
      this.lookSoon();
      if (event.target !== this.packetText) return;
      // Ordinary scrolling never stands still for long. A place that stayed for some frames was shown all the same.
      const at = this.packetText.scrollTop;
      this.el.win.setTimeout(() => { if (this.packetText.scrollTop === at) this.lookNow(); }, SHOWN);
    }, true);
    this.unreadLine.createSpan();
    this.unreadLine.hide();
    button(this.unreadLine, { text: 'Show the next part', cls: 'crosscheck-text', run: () => { const [next] = this.unread(); if (next) this.inSight.showUnseen(next); this.lookSoon(); } }).dataset.cc = 'show-unread';
    // Whoever comes back to this view has to look again.
    const size = new ResizeObserver(() => { if (!this.onScreen) { this.looked = this.heard = undefined; this.confirmed = ''; } this.lookSoon(); });
    size.observe(this.el);
    this.register(() => size.disconnect());
    this.startClock();
    this.register(this.el.onWindowMigrated(() => this.startClock()));
    this.register(() => this.stopClock?.());
    let reviewed = this.reviews;
    this.register(this.host.store.subscribe(() => {
      this.drawProviders(); this.drawSetup();
      if (reviewed === this.reviews) return;
      reviewed = this.reviews;
      this.above?.redraw();
      this.drawPacket();
    }));
    if (this.host.store.notes) this.register(this.host.store.notes.subscribe(() => this.drawSetup()));
    this.drawSetup();
    this.register(this.host.voice.subscribe(() => this.drawSend()));
    this.drawProviders();
  }

  /** The page changed. Nothing the user typed is touched. */
  set(view: PageView) {
    this.view = view;
    // A chat with history is now known to be one.
    if (view.page && (view.page.turns.length || !this.draft.provider)) this.drawProviders();
    this.drawSetup();
    const { run } = view, { store } = this.host;
    this.run.toggle(!!run);
    fill(this.run, run && [run.turn, run.provider, run.model, run.activity, run.stopping], () => {
      if (!run) return;
      const name = store.get().providers.find(p => p.id === run.provider)?.name ?? run.provider;
      this.run.createSpan({ cls: 'crosscheck-ring', attr: { 'aria-hidden': 'true' } });
      const words = this.run.createDiv({ cls: 'crosscheck-run-words' });
      words.createSpan({ cls: 'crosscheck-by', text: run.stopping ? `Stopping ${name}` : `${name} is working` });
      if (run.activity) words.createSpan({ cls: 'crosscheck-activity', text: run.activity });
      this.elapsed = this.run.createSpan({ cls: 'crosscheck-elapsed', attr: { 'data-cc': 'elapsed', 'aria-label': `Time so far. It gives up after ${plural(Math.round(run.timeoutSeconds / 60), 'minute')}.` } });
      const stop = button(this.run, { text: 'Stop', icon: 'square', run: () => { store.stop(this.path); this.question.focus(); } });
      stop.dataset.cc = 'stop';
      stop.disabled = run.stopping;
    });
    this.tick();
    this.drawPacket();
    this.changed();
  }

  private drawSetup() {
    const { store } = this.host, page = this.view?.page;
    const fresh = !!page && !this.view?.run && untouched(page);
    const offer = fresh ? store.contextOffer?.() : undefined;
    // Without review, a standing report that access is on says nothing he can act on. A problem and the offer still show.
    const notice = !fresh ? '' : this.reviews || offer ? contextNotice(store.notes, !!offer, store.contextNotice) : store.contextNotice ?? '';
    this.setup.toggle(!!offer || !!notice);
    fill(this.setup, [offer, notice, this.reviews], () => {
      if (!offer && !notice) return;
      // One line until he asks. Turn on stands below the whole text, so it cannot be pressed unread.
      const box = offer && !this.reviews ? this.setup.createEl('details', { cls: 'crosscheck-offer' }) : this.setup;
      if (box !== this.setup) box.createEl('summary', { text: 'Let AIs use your notes?' });
      box.createSpan({ text: notice + ' ' });
      if (!offer) return;
      const turn = box.createEl('button', { text: 'Turn on', attr: { 'data-cc': 'turn-on-context', type: 'button' } });
      turn.addEventListener('keydown', event => { if (event.repeat) event.preventDefault(); });
      turn.addEventListener('click', async event => {
        if (turn.disabled || event.detail > 1 || !turn.isConnected || !this.setup.contains(turn)
          || !this.onScreen || !this.view?.page || !untouched(this.view.page) || !store.enableContext) return;
        turn.disabled = true;
        const result = await store.enableContext(offer);
        if (!this.el.isConnected) return;
        if (!result.ok) this.warn(result.message);
        this.drawSetup();
        this.changed();
      });
    });
  }

  /** How many changes the newest answer still has to settle. */
  setWayIn(changes: number, challenges: number) {
    this.wayIn.toggle(changes + challenges > 0);
    this.wayIn.toggleClass('is-challenge', challenges > 0);
    const words = [challenges && plural(challenges, 'challenge'), changes && plural(changes, 'change')].filter(Boolean).join(' and ');
    this.wayIn.find('span:not(.crosscheck-icon)').setText(`Settle ${words}`);
  }
  get wayInEl() { return this.wayIn; }

  focus() { this.question.focus(); }

  private get reviews() { return !!this.host.store.get().settings.review; }
  private watchSet() {
    const now = JSON.stringify([this.provider.value, this.above?.kept().map(it => [it.path, it.print])]), before = this.attached;
    this.attached = now;
    if (before === undefined || before === now || this.reviews) return;
    this.shifted = true;
    cancelPress(this.send);
    window.clearTimeout(this.shift);
    this.shift = window.setTimeout(() => { this.shifted = false; this.drawSend(); }, READING);
    this.drawSend();
  }

  private get path() { return this.file?.path ?? this.host.path; }
  /** Also true when another note has its name now. */
  private get gone() { return !this.file || this.host.app.vault.getFileByPath(this.file.path) !== this.file; }

  putBack(saved: string) {
    // The note says so when the text was edited. That is about the last time, not part of the question.
    const question = saved.replace(/\s*\(The text was edited before it was sent[^)]*\)\s*$/, '');
    this.question.value = this.question.value.trim() ? `${this.question.value.trimEnd()}\n${question}` : question;
    this.draft.question = this.question.value;
    this.draft.given = {};
    this.changed();
    this.focus();
  }

  /** Spoken words go only to the view they were spoken in, after what is there by now. Another view keeps its own text. */
  private said(words: string) {
    const { draft } = this, at = draft.speaker;
    const add = (text: string) => [text.trimEnd(), words].filter(Boolean).join(' ');
    draft.spoken = true;
    draft.given = {};
    if (!at || !draft.shownBy?.has(at)) {
      // It was the last to close, because only one view is spoken in at a time.
      const left = draft.left ??= [];
      left.push(add(left.pop() ?? ''));
      new Notice(`What you said is kept. It is in the question field when you open "${this.file?.basename}" again.`);
      return;
    }
    const { question, el: { doc } } = at, was = question.value, { scrollTop, selectionStart, selectionEnd, selectionDirection } = question;
    if (was && doc.activeElement === question) {
      // The user may be in the middle of a word, so the cursor, a selection and every space stay as they are.
      question.value = `${was} ${words}`;
      question.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      question.scrollTop = scrollTop;
    } else {
      question.value = add(was);
      // Cancel is gone by now, and leaves the focus nowhere.
      if (at.freeToFocus(at.mic.button)) at.focus();
    }
    draft.question = question.value;
    at.changed();
  }

  /** False in a tab that is behind another one. */
  private get onScreen() { return this.el.isShown() && this.el.doc.visibilityState === 'visible'; }

  /**
   * After any wait, the focus moves only if this is true. Otherwise what the user types next would land in the wrong place.
   * It is free when it is nowhere, on something here that is out of sight by now, or on one of the elements given. An open menu or dialog keeps it.
   */
  private freeToFocus(...from: HTMLElement[]) {
    const { activeElement: at, body } = this.el.doc;
    if (!inFront(this.el) || body.querySelector('.modal-container, .menu')) return false;
    return !at || at === body || from.some(el => el.contains(at)) || (this.el.contains(at) && at.instanceOf(HTMLElement) && !at.isShown());
  }

  warn(message: string) { this.error.setText(message); this.error.show(); }

  async togglePreview(open = !this.previewOpen) {
    try { await this.toggleText(open); } catch { this.warn('Something went wrong, so the text could not be shown. Your question is still here.'); }
  }

  private async toggleText(open: boolean) {
    // Never show a packet that is a moment behind the question.
    if (open) await this.rebuild();
    // The note may have become unreadable meanwhile.
    if (open && this.unreadable) return;
    this.previewOpen = open;
    this.openedFor = open ? this.nowFor : '';
    if (open) this.put(); else this.why = '';
    if (open) this.tellUnseen();
    this.drawPacket();
    if (!open) return;
    this.bringIntoSight();
    // The tab can be behind another one by now.
    if (this.onScreen) this.looked = this.draft.unseen;
  }

  /** Another view can have noticed the change first. */
  private tellUnseen() {
    const { unseen } = this.draft;
    if (unseen && this.looked !== unseen) this.lookAgain(unseen.why);
  }

  private get chosen(): ProviderView | undefined {
    const { providers, settings } = this.host.store.get();
    const wanted = this.draft.provider ?? settings.provider;
    const found = providers.find(p => p.id === wanted);
    // An empty chat does not open on an AI that can't answer while another one is ready.
    const idle = !this.draft.provider && !!this.view?.page && !this.view.page.turns.length && found && (!usable(found) || found.state === 'broken') && providers.some(works);
    return (idle ? undefined : found) ?? firstReady(providers);
  }

  /** The one in the list, which is the one a press sends to. */
  private get shown() { return this.host.store.get().providers.find(p => p.id === this.provider.value) ?? this.chosen; }

  /** Something of the user's is in this chat, apart from its history. */
  private get started() {
    const { question, edit, left } = this.draft;
    return !!(question.trim() || edit || left?.length || this.previewOpen || this.mic.busy || this.above?.kept().length);
  }

  /** From here on only the user's own choice changes who gets this chat. */
  private keep(p: ProviderView) {
    if (this.draft.provider) return;
    this.draft.provider = p.id;
    this.draft.defaulted = p.id !== this.host.store.get().settings.provider;
    this.draft.model ??= p.model;
  }

  private drawProviders() {
    const { providers, settings } = this.host.store.get(), { draft } = this;
    const used = this.started || !!this.view?.page?.turns.length;
    const held = providers.find(p => p.id === draft.provider), removed = !!draft.provider && !held && providers.length > 0;
    const tell = removed && (used || !draft.defaulted);
    // A default in an empty chat that can't answer any more gives way. So does an AI that was removed, with its model.
    // An AI the chat only fell to, not one picked here, does not hold a chat with nothing typed or said while it can't answer and another is ready.
    const stuck = draft.defaulted !== undefined && !draft.question.trim() && !draft.edit && !!held && !usable(held) && !this.view?.page?.turns.length && providers.some(works);
    if (removed || stuck || draft.defaulted && !used && held && !settled(held, providers)) draft.provider = draft.model = draft.defaulted = undefined;
    const chosen = this.chosen;
    if (tell && chosen) this.warn(`The AI chosen for this chat was removed. It would now go to ${chosen.name}.`);
    fill(this.provider, providers.map(label), () => providers.forEach(p => this.provider.createEl('option', { value: p.id, text: inShort(label(p)), title: label(p) })));
    this.bar.toggleClass('is-long', !!chosen && label(chosen).length > 14);
    if (!chosen) return;
    // Kept, so a change elsewhere cannot swap the AI under a half-typed question. An empty chat waits for one that is ready.
    const his = chosen.id === settings.provider;
    if (this.started || (his || this.view?.page?.turns.length ? chosen.state !== 'checking' : settled(chosen, providers))) this.keep(chosen);
    if (draft.provider === chosen.id) draft.model ??= chosen.model;
    this.provider.value = chosen.id;
    void this.drawModels(chosen);
    this.followModel(chosen);
    const problem = !usable(chosen) || chosen.state === 'broken';
    const none = !providers.some(mayAnswer);
    this.help.toggle(problem || none);
    fill(this.help, (problem || none) && [problem && chosen, none], () => {
      if (problem) remedy(this.help, chosen, this.host.store);
      if (problem && !providers.some(usable)) this.help.createDiv({ cls: 'crosscheck-faint', text: 'No AI is ready here yet. You can still copy this chat into any AI, then paste its answer back.' });
      if (none) button(this.help, { text: 'Add an AI', cls: 'crosscheck-text', run: () => openSettings(this.host.app) }).dataset.cc = 'add-ai';
    });
    this.drawPacket();
  }

  private modelsFor = '';
  /** What the field was last given. The draft can change in another tab that shows it too. */
  private modelShown = '';
  private modelField?: HTMLSelectElement | HTMLInputElement;
  private async drawModels(p: ProviderView) {
    const key = `${p.id} ${p.state} ${p.file} ${p.modelUse}`;
    if (key === this.modelsFor) return;
    // The last AI's models must not be on offer, or in use, while this one's are being read.
    if (!this.modelsFor.startsWith(`${p.id} `)) fill(this.modelBox, p.id, () => { this.buildModel(p, [], true); });
    this.modelsFor = key;
    const found = await this.host.store.models(p.id);
    if (this.modelsFor !== key) return;
    const { modelField: field } = this, inside = !!field && field === field.doc.activeElement;
    // A name that is being typed is finished first, and the new list is read after that.
    if (inside && field.instanceOf(HTMLInputElement)) {
      this.modelsFor = `${p.id} `;
      field.addEventListener('blur', () => { field.win.setTimeout(() => { if (this.el.isConnected) this.drawProviders(); }); }, { once: true });
      return;
    }
    fill(this.modelBox, [p.id, p.modelUse, found], () => { this.buildModel(p, found); if (inside) this.modelField?.focus(); });
  }

  private buildModel(p: ProviderView, found: ModelChoice[], reading = false, typing = false) {
    this.modelField = undefined;
    if (p.modelUse === 'none') return;
    const attr = { 'data-cc': 'model' }, none = p.modelUse === 'needed' ? 'Choose a model' : 'Default model';
    let field: HTMLSelectElement | HTMLInputElement;
    if ((found.length || reading) && !typing) {
      field = this.modelBox.createEl('select', { cls: 'dropdown', attr });
      field.disabled = reading;
      modelOptions(field, found, none);
    } else field = this.modelBox.createEl('input', { type: 'text', placeholder: found.length || p.modelUse === 'needed' ? 'Model name' : none, attr: { ...attr, spellcheck: 'false' } });
    this.modelField = field;
    named(field, `${p.name} model`);
    // `p` can be from before a list was waited for, so the model is read now.
    if (!typing) this.showModel(this.modelOf(p.id));
    const choose = (model: string) => {
      this.modelShown = this.draft.model = model;
      this.switched = true;
      // Choosing its model is choosing this AI.
      this.draft.provider = p.id;
      this.draft.defaulted = undefined;
      this.host.store.setProvider(p.id, { model });
      this.drawMemoryLine();
    };
    const again = (typing: boolean, focus: boolean) => { this.modelBox.empty(); this.buildModel(p, found, false, typing); if (focus) this.modelField?.focus(); };
    if (!typing || !field.instanceOf(HTMLInputElement)) {
      field.addEventListener('change', () => { if (field.value === OTHER) again(true, true); else choose(field.value.trim()); });
      return;
    }
    typedModel(field, choose, focus => again(false, focus));
  }

  private showModel(model: string) {
    if (this.modelField) showModel(this.modelField, this.modelShown = model);
  }

  /** What is on screen must be what is sent, also when it was chosen in another tab. Half a typed name is left alone. */
  private followModel(p: ProviderView) {
    const model = this.modelOf(p.id);
    if (model !== this.modelShown) this.showModel(model);
  }

  /** The model that would be sent to this AI now. The box and Send both take it from here. */
  private modelOf(id: string) {
    return this.draft.model ?? this.host.store.get().providers.find(p => p.id === id)?.model ?? '';
  }

  /** The AI is the one shown, and the model is always that AI's own. */
  private ask(): Ask {
    const provider = this.provider.value;
    return { path: this.path, provider, model: this.modelOf(provider), question: this.question.value, ...this.above && { notes: this.above.kept() } };
  }

  /** For the words in the box, or else the question asked last, so that it stays after Send. */
  private drawOffer() {
    // A question he edited out of the text, or one that is damaged or not here, is not brought back.
    const last = this.view?.page?.turns.at(-1);
    const typed = this.question.value.trim(), wish = typed || (last?.missing || last?.damaged ? '' : sentWords(last?.question ?? ''));
    const offered = !!this.host.store.organizing && asksToOrganize(wish);
    this.offer.toggle(offered);
    fill(this.offer, offered && wish, () => {
      if (!offered) return;
      this.offer.createSpan({ text: 'Crosscheck can do this here, one change at a time, each with your approval.' });
      const open = button(this.offer, { text: 'Organize notes…', icon: 'folder-tree', cls: 'crosscheck-main', once: true, run: () => { const organizing = this.host.store.organizing; if (organizing) new OrganizeModal(this.host.app, organizing, wish).open(); } });
      open.dataset.cc = 'organize-offer-open';
    });
  }

  private changed(wait = 0) {
    this.drawOffer();
    this.version++;
    window.clearTimeout(this.pending);
    this.pending = window.setTimeout(() => { void this.rebuild(); }, wait);
    this.drawSend();
  }

  private follow() { if (this.file && this.shown) this.above?.look(this.file, this.ask(), this.shown!.name, this.draft.edit?.kept); }

  /** Asks the store what it would send now. */
  private async rebuild() {
    this.follow();
    const version = this.version, ask = this.ask();
    if (this.built === version) return;
    const result = await this.host.store.preview(ask).catch((): Result<Packet> => ({ ok: false, message: 'Something went wrong while the text was built. Change your question or close the chat and open it again.' }));
    if (version !== this.version) { await this.rebuild(); return; }
    this.built = version;
    this.packet = result.ok ? result.value : undefined;
    // An edited text keeps its notes, so another search changes nothing.
    if (ask.notes?.length && !this.draft.edit) {
      const failure = result.ok ? '' : JSON.stringify([result.message, ask]), again = failure && failure !== this.failure;
      this.failure = failure;
      if (again) this.above?.again();
    }
    this.packetFor = ask;
    this.problem = result.ok ? '' : result.message;
    if (this.previewOpen) this.put();
    this.drawPacket();
  }

  /** Puts the text on screen. While it is hidden it stays as the user last saw it. */
  private put() {
    const { packet, draft, packetText: el } = this;
    // Text that was built after the tab moved on was never seen.
    if (!draft.shownBy?.has(this)) return;
    if (!draft.edit && packet && this.packetFor) {
      const { question, provider } = this.packetFor, now = { text: packet.text, question, provider, notes: packet.notes, kept: this.packetFor.notes ?? [], memory: packet.memory ?? '' };
      const what = draft.seen && !same(draft.seen.text, packet.text) ? whatChanged(draft.seen, now) : 'question';
      if (what !== 'question') this.lookAgain((draft.unseen = { why: changedSince(what), at: firstChange(draft.seen!.text, now.text) }).why);
      draft.seen = now;
    }
    const text = draft.edit?.text ?? draft.seen?.text ?? '';
    this.field = draft.edit ?? (draft.seen && { text, from: text, notes: draft.seen.notes, kept: draft.seen.kept, memory: draft.seen.memory });
    if (same(el.value, text)) return;
    const { scrollTop, selectionStart, selectionEnd } = el;
    el.value = text;
    el.setSelectionRange(selectionStart, selectionEnd);
    el.scrollTop = scrollTop;
  }

  private lookAgain(why: string) {
    this.why = why;
    this.reading = true;
    // The same words on the button, for another text: a press that began before does not send it.
    for (const el of [this.send, this.notice.querySelector<HTMLButtonElement>('[data-cc="as-edited"]')]) if (el) cancelPress(el);
    window.clearTimeout(this.wake);
    this.wake = window.setTimeout(() => { this.reading = false; this.drawSend(); }, READING);
  }

  /** Only after a press: whoever types is not moved. */
  private bringIntoSight(top = [this.notice, this.packetNote].find(el => el.isShown())) {
    if (top) this.el.scrollTop += top.getBoundingClientRect().top - this.el.getBoundingClientRect().top - 10;
  }

  /** Only what stands still for a moment can have been read. */
  private lookSoon() {
    window.clearTimeout(this.glance);
    this.glance = window.setTimeout(() => {
      if (this.onScreen && this.above?.glance(STILL)) this.lookSoon();
      this.lookNow();
    }, STILL);
  }

  /** The parts of the open text that still have to be on screen before it can be sent. */
  private unread(): (Part & { key: string; name: string })[] {
    const { seen, edit } = this.draft, to = this.recipient();
    if (!this.previewOpen || !this.openedFor || this.openedFor !== this.nowFor || !to) return [];
    if (edit) {
      if (!edit.notes?.some(note => !this.read.has(this.noteKey(to, note))) || !same(this.packetText.value, edit.text)) return [];
      const key = this.editKey(to, edit);
      return this.editedLook?.key === key && this.editedLook.complete ? [] : [{ key, name: 'your edited text', from: 0, to: this.packetText.value.length }];
    }
    if (!seen?.notes?.length || to.provider !== seen.provider || !same(this.packetText.value, seen.text)) return [];
    return seen.notes.filter(note => !this.read.has(this.noteKey(to, note))).map(note => ({ ...inField(note, seen.text), key: this.noteKey(to, note), name: `"${note.name}"` }));
  }

  private lookNow() {
    // A dialog can cover it.
    if (!this.onScreen || this.el.doc.body.querySelector('.modal-container')) return;
    const { edit } = this.draft, to = this.recipient(), parts = this.unread();
    // Keep only the current text, not a copy of every keystroke.
    if (edit && to && parts.length && this.editedLook?.key !== parts[0]!.key) {
      if (this.editedLook) this.inSight.forget(this.editedLook.key);
      this.editedLook = { key: parts[0]!.key, complete: false };
    }
    const done = parts.length ? this.inSight.look(parts) : [];
    if (edit) { if (this.editedLook && done.includes(this.editedLook.key)) this.editedLook.complete = true; }
    else for (const key of done) this.read.add(key);
    this.drawUnread();
  }

  private drawUnread() {
    if (!this.unreadLine) return;
    const parts = this.unread();
    // Read to the end, the line keeps its room: the buttons must not move under a pointer that is about to press one.
    this.unreadLine.toggleClass('is-read', !parts.length);
    if (!this.previewOpen) this.unreadLine.hide(); else if (parts.length) this.unreadLine.show();
    if (!parts.length) return;
    const words = `Not all of ${list(parts.map(part => part.name))} has been on screen yet. Send waits for that.`;
    const line = this.unreadLine.firstElementChild!;
    if (line.textContent !== words) line.textContent = words;
  }

  /** Scrolls the text to the first note not read yet, or to what changed in it. */
  private showChange(packet: Packet) {
    const { draft: { edit, unseen }, looked } = this, to = this.recipient();
    if (edit || !same(this.packetText.value, packet.text)) return;
    const note = to && packet.notes?.find(it => !this.read.has(this.noteKey(to, it)));
    if (note) this.inSight.showUnseen({ ...inField(note, packet.text), key: this.noteKey(to!, note) });
    else if (unseen && unseen !== looked) this.inSight.show(inField({ from: unseen.at, to: unseen.at }, packet.text));
  }

  /** With what is allowed as it is now, so a change of it asks again. */
  private whom(to: Recipient) { return JSON.stringify([whom(to), this.allowed]); }
  private get allowed() { return this.host.store.notes?.version() ?? 0; }
  /** Empty without an AI. */
  private get nowFor() { const to = this.recipient(); return to ? this.whom(to) : ''; }
  private noteKey(to: Recipient, { name, version }: Pick<NoteAt, 'name' | 'version'>) { return JSON.stringify([this.whom(to), name, version]); }
  private editKey(to: Recipient, edit: Edit) { return JSON.stringify([this.whom(to), edit.notes?.map(({ name, version }) => [name, version]), edit.text]); }
  private recipient() { return this.host.store.recipient(this.ask()); }

  private get unreadable() { return this.view?.status === 'unreadable'; }

  /** Nobody can tell which notes are in the text he changed, so none of them could be checked. */
  private get unknown() { return !!this.draft.edit && !this.draft.edit.kept; }
  private get stale() { return !this.unknown && !!this.draft.edit && !!this.packet && this.draft.edit.from !== this.packet.text; }

  /** Why this text has to be looked at before it goes. */
  private get mustShow() {
    const last = this.view?.page?.turns.filter(t => t.state !== 'pasted').at(-1);
    const unread = last?.missing ? "The last answer isn't on this device yet" : last?.damaged ? 'The last answer is damaged' : '';
    return `${unread ? `${unread}, so it is left out. You may have edited what you sent then.` : 'You edited the last message.'} This one is built from the whole chat again, so check it before sending.`;
  }

  private drawPacket() {
    const { packet, stale, unknown, previewOpen: open, shown: chosen, unreadable } = this, edited = !!this.draft.edit;
    this.packetBox.toggle(open);
    this.el.toggleClass('is-reading', open);
    this.previewButton.setText(open ? 'Hide the text' : 'Show the text');
    this.previewButton.setAttr('aria-expanded', String(open));
    // There is no text to show for an unreadable note. Text that was open already can still be closed.
    const offer = open || !unreadable;
    if (!offer && this.previewButton === this.el.doc.activeElement) this.focus();
    // Without review the text is behind each sent message, not here.
    const quiet = !this.reviews && !open && !edited;
    this.previewButton.toggle(offer && !quiet);
    const parts = packet?.parts.filter(p => p.characters).map(p => p.label.toLowerCase()) ?? [];
    const unread = [packet?.missingTurns && plural(packet.missingTurns, 'missing answer'), packet?.damagedTurns && plural(packet.damagedTurns, 'damaged answer')].filter(it => typeof it === 'string');
    const left = unread.length ? `. ${list(unread)} left out` : '';
    this.summary.setText(unreadable ? 'Nothing can be sent until the note is fixed.' : this.problem || (quiet ? '' : !edited ? parts.length ? `Sends ${parts.join(', ')}${left}` : '' : open && !stale && !unknown ? 'Sends the text as you edited it' : 'Your edited text is kept'));

    const words = unknown ? UNKNOWN : stale ? [this.why, STALE].filter(Boolean).join(' ') : this.why || (packet?.mustShow && !edited ? this.mustShow : '');
    this.notice.toggle(!!words);
    this.above?.warn(words.includes(CAN_MISS));
    this.above?.list.setMemory(packet?.memory ?? '');
    this.above?.list.setEarlier(!!packet?.parts.some(part => /^last (\d+ )?turns?$/.test(part.label)));
    this.foot.toggle(!quiet || !!this.summary.textContent);
    fill(this.notice, [words, stale, unknown], () => {
      this.noticeName.setText(words);
      this.notice.createDiv({ text: words });
      if (!stale && !unknown) return;
      const actions = this.notice.createDiv({ cls: 'crosscheck-actions' });
      if (stale) button(actions, { text: 'Send as edited', once: true, began: () => this.asShown(), run: (_, then) => { void this.submit(true, then as Shown | undefined); } }).dataset.cc = 'as-edited';
      button(actions, { text: 'Start again from the chat', run: () => this.startAgain() }).dataset.cc = 'start-again';
    });

    fill(this.packetNote, [packet?.omittedTurns, edited, stale, unknown, chosen?.name, chosen?.adds, chosen?.where, chosen?.limits, unreadable], () => {
      if (unreadable) { this.packetNote.setText("This text is kept here. It can't be sent until the note is fixed."); return; }
      this.packetNote.createSpan({ text: `This is the text Crosscheck sends to ${chosen?.name ?? 'the AI'}. You can change it.${chosen ? ` ${chosen.adds} ${chosen.where}.${chosen.limits && ` ${chosen.limits}`}` : ''}` });
      if (packet?.omittedTurns) this.packetNote.createSpan({ text: ` ${plural(packet.omittedTurns, 'older turn')} left out to keep it short.` });
      if (edited && !stale && !unknown) button(this.packetNote, { text: 'Start again from the chat', run: () => this.startAgain() }).dataset.cc = 'start-again';
    });
    this.drawHidden();
    this.drawMemoryLine();
    this.drawSend();
    this.lookSoon();
  }

  private drawMemoryLine() {
    const { shown, packet } = this, last = this.view?.page?.turns.filter(t => t.state !== 'pasted').at(-1);
    const moved = !!shown && (this.switched || (!!last && last.by !== shown.name));
    const note = shown ? this.host.store.memoryNote?.(shown.id, this.modelOf(shown.id)) ?? '' : '';
    // Earlier answers go as they are written. Only marked blocks can be found in them, not a fact said again in other words.
    const without = !!note && note !== switchOn(shown!.name), earlier = !!packet?.parts.some(part => /^last (\d+ )?turns?$/.test(part.label));
    const words = !shown ? '' : [moved || (without && earlier) ? note : '', packet?.memoriesCut ? leftOut(packet.memoriesCut, shown.name) : '',
      earlier && note && (moved || without || packet?.memoriesCut) ? RESTATED : ''].filter(Boolean).join(' ');
    this.memoryLine.toggle(!!words);
    fill(this.memoryLine, words, () => { this.memoryLine.setText(words); });
  }

  /** The text goes out as it is. This only says what the user cannot see in it. */
  private drawHidden() {
    const { packet, draft: { edit }, previewOpen: open, unreadable } = this;
    // The text on screen can be an older one than the packet for a moment, so the list is made from what is on screen.
    const words = unreadable ? '' : hiddenIn(packet, edit?.text), spots = open ? this.packetText.value : '';
    this.hidden.toggle(!!words);
    fill(this.hidden, words, () => { this.hidden.setText(words); });
    fill(this.spots, hiddenCharacters(spots).length ? spots : '', () => { if (hiddenCharacters(spots).length) drawHidden(this.spots, spots); });
  }

  /** The only way an edit is thrown away. */
  private startAgain() {
    const { draft } = this;
    // What was on screen before the edit stays known, so a change since then is shown before it is sent.
    if (draft.edit) draft.seen ??= { text: draft.edit.from, question: '', provider: this.provider.value, notes: draft.edit.notes, kept: draft.edit.kept };
    draft.edit = undefined;
    this.editChanged();
    this.tellUnseen();
    this.drawPacket();
    this.focus();
    if (this.notice.isShown()) this.bringIntoSight();
  }

  /** Another tab may show the same draft. This one goes last, because the text in it is the one just seen. */
  private editChanged() {
    for (const composer of [...[...this.draft.shownBy ?? []].filter(it => it !== this), this]) {
      composer.why = '';
      composer.above?.hold(this.draft.edit?.kept);
      // Hidden text was not seen, so it is only put in when it is opened.
      if (composer.previewOpen) composer.put();
      composer.drawPacket();
    }
  }

  private drawSend() {
    const chosen = this.shown;
    // Typing, speaking or opening the text keeps the AI that was on screen for it.
    if (chosen && chosen.id === this.provider.value && this.started) this.keep(chosen);
    this.send.toggle(!this.view?.run);
    // The AI's name is the last thing read before the press.
    this.send.find('span:not(.crosscheck-icon)').setText(chosen ? `Send to ${chosen.name}` : 'Send');
    for (const el of [this.send, this.notice.querySelector<HTMLButtonElement>('[data-cc="as-edited"]')]) {
      if (!el) continue;
      el.disabled = !this.question.value.trim() || !chosen || !usable(chosen);
      // It works again in a moment, and `disabled` would take the keyboard focus away until then.
      el.setAttr('aria-disabled', String(this.waiting || this.shifted));
    }
  }

  /** The question is not finished before its spoken words are written down. */
  private get waiting() { return !!this.draft.sending || (this.previewOpen && this.reading) || this.paused || this.mic.busy; }

  private asShown(): Shown {
    const { confirmed, looked, heard, openedFor } = this;
    return { read: new Set(this.read), editedLook: this.editedLook && { ...this.editedLook }, confirmed, looked, heard, known: this.above?.known ?? '', open: this.previewOpen, openedFor, waiting: this.waiting, chips: this.above?.list.stood(CHIPS) };
  }

  private async submit(asEdited = false, then = this.asShown()) {
    if (this.send.disabled || this.view?.run) return;
    // The first press is on its way, and this one adds nothing to it.
    if (this.draft.sending) return;
    if (this.waiting || then.waiting) {
      if (then.waiting) new Notice(REFUSED, 4000);
      this.held();
      return;
    }
    // A warning is answered by the press that follows it, and by no later one.
    for (const composer of new Set([this, ...this.draft.shownBy ?? []])) composer.confirmed = '';
    this.error.hide();
    this.setSending(true);
    this.out = false;
    try { await this.deliver(asEdited, then); }
    catch { this.refuse(this.out ? 'Your question was sent, but something went wrong on this screen. Close the chat and open it again.' : 'Your question was not sent.'); }
    finally { this.setSending(false); }
  }

  /** A press that sends nothing says so here, and it stays: a notice is soon gone. What already says why is left. */
  private held() {
    if (this.draft.sending || this.error.isShown()) return;
    this.warn(this.mic.busy ? 'Nothing was sent, because your spoken words are still being written down. Press Send again.' : 'Nothing was sent, because this had only just changed. Press Send again.');
  }

  private setSending(sending: boolean) {
    this.draft.sending = sending;
    for (const composer of new Set([this, ...this.draft.shownBy ?? []])) composer.drawSend();
  }

  /**
   * Everything is taken at the moment of the press. Typing on, or showing another page in this tab, changes nothing about it.
   * What there is to say afterwards goes to wherever the draft is on screen by then.
   * `again`: what is there now is not what the press was for, so this only says what there is to say about it.
   */
  private async deliver(asEdited: boolean, then: Shown, again = false): Promise<void> {
    const { draft } = this, { store } = this.host, ask = this.ask(), { known } = then;
    const shown = then.open && this.previewOpen ? this.packetText.value : undefined, unseen = then.looked === draft.unseen ? undefined : draft.unseen;
    // Nothing goes to a model the box does not name.
    if (this.modelField && this.modelField.value.trim() !== ask.model.trim()) {
      this.showModel(ask.model);
      this.refuse('The model shown was not the one that would be used, so nothing was sent. Check the model, then press Send again.');
      return;
    }
    const to = store.recipient(ask), news = this.above ? await this.above.settle(ask) : '';
    if (news !== undefined && !this.reviews && !draft.edit && !this.previewOpen) await this.above?.complete(ask);
    const { seen, edit, spoken, given } = draft;
    // The notice says so already while the text is open.
    if (edit && !edit.kept) { if (this.previewOpen && this.onScreen) this.bringIntoSight(); else this.refuse(UNKNOWN); return; }
    // The list for the question of the press was not finished, and each key would start the search again. A text he edited has its notes already.
    if (news === undefined && !edit) { this.refuse('You typed on after you pressed Send, so nothing was sent.'); return; }
    const mine = this.above?.same();
    let done = false;
    if (this.above) { ask.notes = edit?.kept ?? this.above.kept(); ask.still = () => done ? '' : mine?.() ?? ''; }
    let built: Result<Packet>;
    // Again if the page got a new name meanwhile.
    do { ask.path = this.path; built = await store.preview(ask); } while (ask.path !== this.path);
    // Its path may lead to a new page by now.
    if (!built.ok && ask.notes?.length && !edit) this.above?.again();
    if (!built.ok || !to || this.gone) { this.refuse(built.ok ? 'Choose an AI first.' : built.message); return; }

    const packet = built.value, text = edit?.text ?? packet.text, stale = !!edit && edit.from !== packet.text;
    // A chip out of sight names nothing: then the text is opened and read through instead.
    let cramped = !this.reviews && !!then.chips?.hidden;
    // With review off, permission already covers what goes: one press sends. A text he opened or edited, or one
    // that may bring back what he once took out, is still looked at first.
    const direct = !this.reviews && !edit && !this.previewOpen && !packet.mustShow && !cramped
      && !perplexityHoldsForReview(ask, packet.memory, text);
    if (direct) {
      const hidden = hiddenIn(packet), secret = looksSecret(ask.question);
      // No notes is no reason to stop: the chips say what goes. One they named and may not go is caught below.
      const reasons = [secret && 'Your question looks like it holds a password or key.', hidden].filter(Boolean);
      const state = reasons.length ? JSON.stringify([this.whom(to), secret && ask.question, hidden && [packet.invisible, rest({ text, question: ask.question })]]) : '';
      if (state && !(this.onScreen && then.confirmed === state)) {
        const sentence = `Nothing was sent yet. ${reasons.join(' ')} Press Send again to send it.`, at = this.nowAt();
        this.refuse(sentence);
        at?.showAttached(packet, ask);
        if (at?.onScreen) { at.confirmed = state; at.holdBriefly(); }
        return;
      }
      // What goes is what the chips named at the press. If they did not yet, they do now, and this press sends nothing.
      const changed = then.chips && unlike(then.chips, ask.notes ?? [], packet.memory ?? '');
      if (changed) {
        const at = this.nowAt();
        at?.showAttached(packet, ask);
        // Shown as chips, unless they do not all fit: then this press opens the text.
        cramped = !!at?.above?.list.cramped();
        if (!cramped) {
          this.refuse(changed);
          at?.holdBriefly();
          return;
        }
      } else {
        // The chips were pressed on, the text was not on screen. So Perplexity gets nothing from notes or memories this way,
        // and a message edited since the text was built stops it.
        const result = await store.send({ ...ask, packet: text, chips: ask.provider !== 'perplexity', memory: packet.memory ?? '' }, to);
        done = true;
        if (!result.ok) { this.refuse(result.message); return; }
        this.out = true;
        this.delivered(ask, result.value, spoken);
        return;
      }
    }
    // Nothing is waited for from here until the store has the text.
    const notes = (edit ? edit.notes : packet.notes) ?? [], unread = notes.filter(note => !then.read.has(this.noteKey(to, note)));
    const secret = looksSecret(ask.question) || !!edit && looksSecret(edit.text) && !looksSecret(edit.from);
    const hides = confirmedState(text, ask, this.whom(to), packet, notes, !!edit);
    const state = hides || secret ? JSON.stringify([hides, secret && [this.whom(to), text]]) : '', asks = !!state && !(this.onScreen && then.confirmed === state);
    // Both reasons at once, so that one press shows everything.
    const holds = asks && hiddenCharacters(text).length ? hiddenIn(packet, edit?.text) || 'The text holds characters that do not show.' : '';
    const missed = !unread.length ? '' : !edit
      ? `Read ${unread.length === 1 ? `"${unread[0]!.name}"` : `the ${unseenWords(unread)} you have not seen yet`} in the text below, then press Send again.`
      : then.editedLook?.complete && then.editedLook.key === this.editKey(to, edit) ? ''
      : 'Read all of your edited text below, then press Send again.';
    const lack = this.above?.lacks(known, edit?.kept);
    const other = edit && !same(shown, text) ? 'This is the text as you edited it. Check it, then send.'
      : !edit && !same(shown ?? seen?.text ?? text, text) ? changedSince(whatChanged(seen, { ...ask, text, notes }))
      : perplexityHoldsForReview({ provider: ask.provider, notes: [...ask.notes ?? [], ...notes] }, packet.memory || edit?.memory, text)
        && (shown === undefined || then.openedFor !== this.whom(to))
        ? 'Review the exact text below before sending it to Perplexity. Then press Send again.'
      : unseen ? unseen.why : !edit && news && !lack ? news
      : !edit && packet.mustShow && shown === undefined && !seen ? this.mustShow
      : '';
    // The line below Send can be scrolled away, so the count stands in the notice too, and first.
    const put = notes.length && given && then.heard !== given ? 'Part of your question was spoken or put back. Check it, then send.' : '';
    const changedAgain = again && !holds && !missed && !lack ? 'The text changed after you pressed Send. Check it, then send.' : '';
    // One line that asks him to look and press again is enough.
    const asked = /(then send|Send again|before sending)\.$/.test(other || changedAgain);
    // Asked for in the settings: no question goes before its text was on this screen. Said unless another line already asks him to look.
    const look = shown !== undefined ? ''
      : cramped ? `Not all of what goes with your question fits on screen.${asked ? '' : ' Check the text below, then send.'}`
      : this.reviews && !asked && !(asks && secret) && !holds && !missed && !put && !lack ? 'Check the text below, then send.' : '';
    const reasons = [asks && secret && 'Your question looks like it holds a password or key.', holds, missed, put, other || changedAgain, other === look ? '' : look, lack?.text].filter(Boolean);
    const why = reasons.length ? [(notes.length || news || lack || this.reviews || secret || cramped) && 'Nothing was sent yet.', ...reasons, notes.length ? CAN_MISS : holds && !other ? 'Check it, then send.' : ''].filter(Boolean).join(' ') : '';
    if (why || (stale && !asEdited)) {
      const now = this.ask();
      // Words about the old text would stand above the new one.
      if (draft.shownBy?.has(this) && (draft.edit !== edit || now.question !== ask.question || now.provider !== ask.provider || now.model !== ask.model)) return this.deliver(asEdited, then, true);
      const at = this.nowAt();
      at?.look(packet, ask, why, again);
      if (!at?.onScreen) this.tellAway(why || STALE);
      // Only for the view with the press, and only for the text that was judged and now stands in it.
      else if (at === this && !again && same(this.packetText.value, text)) { this.looked = draft.unseen; this.confirmed = state; this.heard = given; lack?.saw(); }
      return;
    }
    // The text was built for whoever was set at the press. The store sends it to nobody else.
    // Which memory block stands in the text he saw, so the store can check it is still exactly that one (or that there was none).
    const result = await store.send({ ...ask, ...edit && { notes: edit.kept }, packet: text, seen: !!edit || shown !== undefined || !!seen, flagged: packet.mustShow, memory: (edit ? edit.memory : packet.memory) ?? '' }, to);
    done = true;
    if (!result.ok) { this.refuse(result.message); return; }
    this.out = true;
    // Anything typed while the question was being saved stays.
    if (draft.edit === edit) draft.edit = undefined;
    this.delivered(edit ? { ...ask, notes: edit.kept } : ask, result.value, spoken);
  }

  private delivered(ask: Ask, turn: TurnId, spoken?: boolean) {
    const { draft } = this;
    if (spoken && this.file) this.host.voice.asked.set(this.file, turn);
    if (draft.question === ask.question) { draft.question = ''; draft.seen = draft.unseen = draft.given = undefined; draft.spoken = false; }
    for (const composer of draft.shownBy ?? []) composer.sent(ask.question, ask.notes);
  }

  /** Names what was about to go, also before the list has caught up with what was typed last. */
  private showAttached(packet: Packet, ask: Ask) {
    this.packet = packet;
    this.packetFor = ask;
    this.drawPacket();
  }

  /** A second Enter right after the sentence appeared is not an answer to it. */
  private holdBriefly() {
    this.paused = true;
    cancelPress(this.send);
    window.clearTimeout(this.pause);
    this.pause = window.setTimeout(() => { this.paused = false; this.drawSend(); }, READING);
    this.drawSend();
  }

  /** This composer, or the one that has its draft now. One that is on screen comes first. */
  private nowAt(): Composer | undefined {
    const on = [...this.draft.shownBy ?? []], own = on.filter(it => it === this);
    return [...own, ...on].find(it => it.onScreen) ?? own[0] ?? on[0];
  }

  /** The page is not on screen any more, and a question that quietly was not sent would be worse than a notice. */
  private tellAway(message: string) {
    new Notice(`Your question on "${this.file?.basename}" was not sent. It is kept there. ${message}`);
  }

  private refuse(message: string) {
    if (this.gone) { new Notice(`"${this.file?.basename}" was deleted, so your question on it was not sent.`); return; }
    const at = this.nowAt();
    if (!at) { this.tellAway(message); return; }
    at.warn(message);
    at.bringIntoSight(at.error);
  }

  /** Opens the text and says why it was not sent yet. */
  private look(packet: Packet, ask: Ask, why: string, typedOn: boolean) {
    this.packet = packet;
    this.packetFor = ask;
    this.problem = '';
    this.previewOpen = true;
    this.openedFor = this.nowFor;
    this.put();
    this.lookAgain(why);
    this.drawPacket();
    this.changed();
    // Focus goes to a choice, but not onto its buttons, where a held Enter would press one.
    // The question is left only if nothing was typed in it since.
    const from = [this.send, this.notice, ...!typedOn && this.question.value === ask.question ? [this.question] : []];
    if (this.stale && this.freeToFocus(...from)) this.notice.focus(); else this.host.say(why || STALE);
    if (!typedOn && this.question.value === ask.question) this.bringIntoSight();
    this.showChange(packet);
  }

  private sent(question: string, notes: Kept[] = []) {
    this.above?.sent(notes);
    if (this.question.value === question) {
      this.question.value = '';
      if (!this.draft.edit) void this.togglePreview(false);
    }
    this.changed();
    if (this.freeToFocus(this.send)) this.focus();
  }

  /** Runs in the window the page is in, because a window that is out of sight slows its timers down. */
  private startClock() {
    this.stopClock?.();
    const { win } = this.el, id = win.setInterval(() => this.tick(), 1000);
    this.stopClock = () => win.clearInterval(id);
  }

  private tick() {
    const { run } = this.view ?? {};
    if (!run || !this.elapsed) return;
    const seconds = Math.max(0, Math.floor((Date.now() - run.startedAt) / 1000));
    this.elapsed.setText(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
  }
}

/** Why the chips at the press were not what was about to go, or nothing. */
function unlike(chips: Chips, notes: readonly Kept[], memory: string) {
  const paths = notes.map(note => note.path).sort(), block = inside(memory);
  if (chips.memory === block && JSON.stringify(chips.notes) === JSON.stringify(paths)) return '';
  const added = [paths.some(path => !chips.notes.includes(path)) && 'notes', block && block !== chips.memory && 'memories'].filter(Boolean);
  return added.length ? `Added ${added.join(' and ')}. Press Send again.` : 'What goes with your question changed. Press Send again.';
}

/** For the text as the user edited it, or for the one that was built. */
function hiddenIn(packet?: Packet, edited?: string) {
  if (edited === undefined) return packet?.invisible.length ? `The text holds ${hiddenPlaces(packet.invisible)}.` : '';
  const words = hiddenWords(hiddenCharacters(edited).map(({ kind }) => ({ kind, count: 1 })));
  return words && `Your edited text holds ${words}.`;
}

/**
 * What a confirmation is for: this exact text, without the question, and the AI, model and address it goes to.
 * This confirms only a warning about characters that do not show, never visibility of a note.
 * The question can be typed on, but not on a line that holds such characters. Empty if there is no reason.
 */
function confirmedState(text: string, ask: Ask, to: string, packet: Packet, notes: readonly NoteAt[], edited: boolean) {
  const lines = text.split('\n').filter(line => hiddenCharacters(line).length);
  if (!lines.length) return '';
  return JSON.stringify([to, notes.map(note => note.version), edited ? text : [rest({ text, question: ask.question }), packet.invisible, lines]]);
}

/** Everything that decides who gets a question and how. */
const whom = ({ provider, model, file, memory, where, own, moved, resolvedFile }: Recipient) =>
  JSON.stringify([provider, model, file, memory, where, own, moved, resolvedFile]);
/** The same part in the text field, where every line ending is one character. */
const inField = <T extends { from: number; to: number }>(part: T, text: string) => { const at = (place: number) => plainEnds(text.slice(0, place)).length; return { ...part, from: at(part.from), to: at(part.to) }; };
const firstChange = (before: string, now: string) => { let at = 0; while (at < now.length && before[at] === now[at]) at++; return at; };

const changedSince = (what: 'AI' | 'notes' | 'chat' | 'question') => `The ${what} changed, so the text did too. Check it, then send.`;
/** A long name loses its middle, so that its ending, such as "(added)", stays in sight. */
const inShort = (name: string) => name.length > 32 ? `${name.slice(0, 19).trimEnd()}…${name.slice(-12).trimStart()}` : name;
const UNKNOWN = 'Crosscheck cannot tell which notes are in the text you edited, so it cannot be sent. Your text stays here until you start again.';
const STALE = 'The question, the AI or the chat changed after you edited this text. That change is not in it.';

/** A text field turns every line ending into a plain one. */
const plainEnds = (text: string) => text.replace(/\r\n?/g, '\n');
const same = (a: string | undefined, b: string) => a !== undefined && plainEnds(a) === plainEnds(b);

/** Names what made the text different, for the sentence that asks for another look. */
function whatChanged(before: Draft['seen'], now: NonNullable<Draft['seen']>) {
  if (before?.provider !== now.provider) return 'AI';
  const versions = (notes: readonly NoteAt[] = []) => JSON.stringify(notes.map(note => [note.name, note.version]));
  if (versions(before.notes) !== versions(now.notes)) return 'notes';
  return rest(before) === rest(now) ? 'question' : 'chat';
}

/** The text ends with the question. */
const rest = ({ text, question }: { text: string; question: string }) => text.endsWith(question.trim()) ? text.slice(0, text.length - question.trim().length) : text;

/** "2 notes", "2 memories" or "1 note and 2 memories": memories are named as memories. */
function unseenWords(unread: readonly { name: string }[]) {
  const m = unread.filter(u => u.name.startsWith('memory "')).length, n = unread.length - m;
  const words = [n && (n === 1 ? '1 note' : `${n} notes`), m && (m === 1 ? '1 memory' : `${m} memories`)].filter(Boolean);
  return words.join(' and ');
}
