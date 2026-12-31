import { Component, Notice, type TFile } from 'obsidian';
import type { Ask, ModelChoice, Packet, PageView, ProviderView, Result } from '../app/store';
import { button, fill, inFront, list, named, plural } from './dom';
import { hiddenCharacters } from '../hidden';
import { drawHidden, hiddenPlaces, hiddenWords } from './hidden';
import type { Host } from './host';
import { Mic } from './mic';
import { modelOptions, OTHER, showModel, typedModel } from './model-menu';
import { label, remedy, usable } from './providers';

/** Kept until the question is sent, also while its tab is closed. */
export interface Draft {
  question: string;
  provider?: string;
  model?: string;
  /** The text last on screen for this question, and what it was built for. */
  seen?: { text: string; question: string; provider: string };
  /** The last change to that text that was not the user's own typing. Every view has to show it before it sends. */
  unseen?: { why: string };
  /** The user's own version of that text, and the text it started from. */
  edit?: { text: string; from: string };
  /** From the press on Send until the store has answered, also if the tab moves on meanwhile. */
  sending?: boolean;
  /** Some of it was spoken, so the answer is read aloud. */
  spoken?: boolean;
  /** The view the user spoke in. */
  speaker?: Composer;
  /** The texts of views that closed before the spoken words were there, the last one at the end. The next view that opens goes on with them. */
  left?: string[];
  /** Where it is on screen: nowhere after its tab closed or moved on, twice if the page is open twice. */
  shownBy?: Set<Composer>;
}
/** By the note itself, not its path. A renamed note keeps its draft, and a new note under a deleted one's name never gets it. */
export type Drafts = WeakMap<TFile, Draft>;

/** After new text appears, a double click or a second Enter must not send it unread. */
const READING = 700;

/** The question, who answers it, and exactly what will be sent: once the text was on screen, only that text goes out. */
export class Composer extends Component {
  readonly el = createDiv({ cls: 'crosscheck-composer' });
  private wayIn = button(this.el, { text: 'Settle', icon: 'arrow-down', key: 'Escape', keyName: 'Esc', cls: 'crosscheck-way-in', run: () => this.enterStrip() });
  private run = this.el.createDiv({ cls: 'crosscheck-run' });
  private help = this.el.createDiv({ cls: 'crosscheck-help' });
  private error = this.el.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
  private packetBox = this.el.createDiv({ cls: 'crosscheck-packet' });
  private notice = this.packetBox.createDiv({ cls: 'crosscheck-look', attr: { 'data-cc': 'notice', role: 'group', tabindex: '-1' } });
  private packetNote = this.packetBox.createDiv({ cls: 'crosscheck-packet-note' });
  private packetText = this.packetBox.createEl('textarea', { attr: { 'data-cc': 'packet', spellcheck: 'false' } });
  private spots = this.packetBox.createDiv({ cls: 'crosscheck-hidden-list' });
  private question = this.el.createEl('textarea', { cls: 'crosscheck-question-field', attr: { 'data-cc': 'question', rows: '1', placeholder: 'Ask anything' } });
  private bar = this.el.createDiv({ cls: 'crosscheck-bar' });
  private provider = this.bar.createEl('select', { cls: 'dropdown', attr: { 'data-cc': 'provider' } });
  private modelBox = this.bar.createDiv({ cls: 'crosscheck-model-box' });
  private mic: Mic;
  private send = button(this.bar, { text: 'Send', icon: 'arrow-up', key: 'Enter', keyName: '↵', cls: 'crosscheck-main crosscheck-send', run: () => { void this.submit(); } });
  /** What the text holds that does not show. It stands here also while the text is closed. */
  private hidden = this.el.createDiv({ cls: 'crosscheck-hidden', attr: { 'data-cc': 'hidden', role: 'status' } });
  private foot = this.el.createDiv({ cls: 'crosscheck-foot' });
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
  /** The change in `draft.unseen` that this view has shown. */
  private looked?: Draft['unseen'];
  /** The text with characters that do not show, and who gets it, as this view has shown it after a press. See `hiddenState`. */
  private confirmed = '';
  private previewOpen = false;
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
  }

  onload() {
    named(this.packetText, 'The text that will be sent');
    this.noticeName = named(this.notice, '');
    named(this.question, 'Your question');
    named(this.provider, 'AI');
    this.send.dataset.cc = 'send';
    this.previewButton.dataset.cc = 'preview';
    this.previewButton.setAttr('aria-expanded', 'false');
    for (const el of [this.wayIn, this.run, this.help, this.error, this.packetBox]) el.hide();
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
      if (!this.question.value) this.draft.spoken = false;
      this.changed(this.previewOpen ? 0 : 150);
    });
    this.question.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (!event.repeat) void this.submit(); }
      if (event.key === 'Escape' && this.wayIn.isShown()) { event.preventDefault(); event.stopPropagation(); this.enterStrip(); }
    });
    this.provider.addEventListener('change', () => {
      this.draft.provider = this.provider.value;
      this.draft.model = undefined;
      void this.host.store.setSettings({ provider: this.provider.value });
      this.drawProviders();
      for (const composer of this.draft.shownBy ?? []) composer.changed();
    });
    this.packetText.addEventListener('input', () => {
      this.draft.edit = { text: this.packetText.value, from: this.draft.edit?.from ?? this.draft.seen?.text ?? '' };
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
    });
    // Whoever comes back to this view has to look again.
    const size = new ResizeObserver(() => { if (!this.onScreen) { this.looked = undefined; this.confirmed = ''; } });
    size.observe(this.el);
    this.register(() => size.disconnect());
    this.startClock();
    this.register(this.el.onWindowMigrated(() => this.startClock()));
    this.register(() => this.stopClock?.());
    this.register(this.host.store.subscribe(() => this.drawProviders()));
    this.register(this.host.voice.subscribe(() => this.drawSend()));
    this.drawProviders();
  }

  /** The page changed. Nothing the user typed is touched. */
  set(view: PageView) {
    this.view = view;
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
      const stop = button(this.run, { text: 'Stop', run: () => { store.stop(this.path); this.question.focus(); } });
      stop.dataset.cc = 'stop';
      stop.disabled = run.stopping;
    });
    this.tick();
    this.drawPacket();
    this.changed();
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

  private get path() { return this.file?.path ?? this.host.path; }
  /** Also true when another note has its name now. */
  private get gone() { return !this.file || this.host.app.vault.getFileByPath(this.file.path) !== this.file; }

  putBack(saved: string) {
    // The note says so when the text was edited. That is about the last time, not part of the question.
    const question = saved.replace(/\s*\(The text was edited before it was sent[^)]*\)\s*$/, '');
    this.question.value = this.question.value.trim() ? `${this.question.value.trimEnd()}\n${question}` : question;
    this.draft.question = this.question.value;
    this.changed();
    this.focus();
  }

  /** Spoken words go only to the view they were spoken in, after what is there by now. Another view keeps its own text. */
  private said(words: string) {
    const { draft } = this, at = draft.speaker;
    const add = (text: string) => [text.trimEnd(), words].filter(Boolean).join(' ');
    draft.spoken = true;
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
    // Never show a packet that is a moment behind the question.
    if (open) await this.rebuild();
    // The note may have become unreadable meanwhile.
    if (open && this.unreadable) return;
    this.previewOpen = open;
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
    return providers.find(p => p.id === wanted) ?? providers.find(p => ['answered', 'signed-in'].includes(p.state)) ?? providers[0];
  }

  private drawProviders() {
    const { providers } = this.host.store.get(), chosen = this.chosen;
    fill(this.provider, providers.map(label), () => providers.forEach(p => this.provider.createEl('option', { value: p.id, text: inShort(label(p)), title: label(p) })));
    this.bar.toggleClass('is-long', !!chosen && label(chosen).length > 14);
    if (!chosen) return;
    // Kept, so a change of settings elsewhere cannot swap the AI under a half-typed question.
    if (chosen.state !== 'checking') this.draft.provider ??= chosen.id;
    if (this.draft.provider === chosen.id) this.draft.model ??= chosen.model;
    this.provider.value = chosen.id;
    void this.drawModels(chosen);
    this.followModel(chosen);
    const problem = !usable(chosen) || chosen.state === 'broken';
    this.help.toggle(problem);
    fill(this.help, problem && chosen, () => {
      if (!problem) return;
      remedy(this.help, chosen, this.host.store);
      if (!providers.some(usable)) this.help.createDiv({ cls: 'crosscheck-faint', text: 'No AI is ready here yet. You can still copy this chat into any AI, then paste its answer back.' });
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
    if (!typing) this.showModel(this.draft.model ?? p.model);
    const choose = (model: string) => {
      this.modelShown = this.draft.model = model;
      this.host.store.setProvider(p.id, { model });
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
    const model = this.draft.model ?? p.model;
    if (model !== this.modelShown) this.showModel(model);
  }

  /** The AI is the one shown, and the model is always that AI's own. */
  private ask(): Ask {
    const provider = this.provider.value, { providers } = this.host.store.get();
    return { path: this.path, provider, model: this.draft.model ?? providers.find(p => p.id === provider)?.model ?? '', question: this.question.value };
  }

  private changed(wait = 0) {
    this.version++;
    window.clearTimeout(this.pending);
    this.pending = window.setTimeout(() => { void this.rebuild(); }, wait);
    this.drawSend();
  }

  /** Asks the store what it would send now. */
  private async rebuild() {
    const version = this.version, ask = this.ask();
    if (this.built === version) return;
    const result = await this.host.store.preview(ask);
    if (version !== this.version) { await this.rebuild(); return; }
    this.built = version;
    this.packet = result.ok ? result.value : undefined;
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
      const { question, provider } = this.packetFor;
      const what = draft.seen && !same(draft.seen.text, packet.text) ? whatChanged(draft.seen, { text: packet.text, question, provider }) : 'question';
      if (what !== 'question') this.lookAgain((draft.unseen = { why: changedSince(what) }).why);
      draft.seen = { text: packet.text, question, provider };
    }
    const text = draft.edit?.text ?? draft.seen?.text ?? '';
    if (same(el.value, text)) return;
    const { scrollTop, selectionStart, selectionEnd } = el;
    el.value = text;
    el.setSelectionRange(selectionStart, selectionEnd);
    el.scrollTop = scrollTop;
  }

  private lookAgain(why: string) {
    this.why = why;
    this.reading = true;
    window.clearTimeout(this.wake);
    this.wake = window.setTimeout(() => { this.reading = false; this.drawSend(); }, READING);
  }

  /** Only after a press: whoever types is not moved. */
  private bringIntoSight(top = [this.notice, this.packetNote].find(el => el.isShown())) {
    if (top) this.el.scrollTop += top.getBoundingClientRect().top - this.el.getBoundingClientRect().top - 10;
  }

  private get unreadable() { return this.view?.status === 'unreadable'; }

  private get stale() { return !!this.draft.edit && !!this.packet && this.draft.edit.from !== this.packet.text; }

  /** Why this text has to be looked at before it goes. */
  private get mustShow() {
    const last = this.view?.page?.turns.filter(t => t.state !== 'pasted').at(-1);
    const unread = last?.missing ? "The last answer isn't on this device yet" : last?.damaged ? 'The last answer is damaged' : '';
    return `${unread ? `${unread}, so it is left out. You may have edited what you sent then.` : 'You edited the last message.'} This one is built from the whole chat again, so check it before sending.`;
  }

  private drawPacket() {
    const { packet, stale, previewOpen: open, chosen, unreadable } = this, edited = !!this.draft.edit;
    this.packetBox.toggle(open);
    this.previewButton.setText(open ? 'Hide the text' : 'Show the text');
    this.previewButton.setAttr('aria-expanded', String(open));
    // There is no text to show for an unreadable note. Text that was open already can still be closed.
    const offer = open || !unreadable;
    if (!offer && this.previewButton === this.el.doc.activeElement) this.focus();
    this.previewButton.toggle(offer);
    const parts = packet?.parts.filter(p => p.characters).map(p => p.label.toLowerCase()) ?? [];
    const unread = [packet?.missingTurns && plural(packet.missingTurns, 'missing answer'), packet?.damagedTurns && plural(packet.damagedTurns, 'damaged answer')].filter(it => typeof it === 'string');
    const left = unread.length ? `. ${list(unread)} left out` : '';
    this.summary.setText(unreadable ? 'Nothing can be sent until the note is fixed.' : this.problem || (!edited ? parts.length ? `Sends ${parts.join(', ')}${left}` : '' : open && !stale ? 'Sends the text as you edited it' : 'Your edited text is kept'));

    const words = stale ? [this.why, STALE].filter(Boolean).join(' ') : this.why || (packet?.mustShow && !edited ? this.mustShow : '');
    this.notice.toggle(!!words);
    fill(this.notice, [words, stale], () => {
      this.noticeName.setText(words);
      this.notice.createDiv({ text: words });
      if (!stale) return;
      const actions = this.notice.createDiv({ cls: 'crosscheck-actions' });
      button(actions, { text: 'Send as edited', run: () => { void this.submit(true); } }).dataset.cc = 'as-edited';
      button(actions, { text: 'Start again from the chat', run: () => this.startAgain() }).dataset.cc = 'start-again';
    });

    fill(this.packetNote, [packet?.omittedTurns, edited, stale, chosen?.name, chosen?.adds, chosen?.where, chosen?.limits, unreadable], () => {
      if (unreadable) { this.packetNote.setText("This text is kept here. It can't be sent until the note is fixed."); return; }
      this.packetNote.createSpan({ text: `This is the text Crosscheck sends to ${chosen?.name ?? 'the AI'}. You can change it.${chosen ? ` ${chosen.adds} ${chosen.where}.${chosen.limits && ` ${chosen.limits}`}` : ''}` });
      if (packet?.omittedTurns) this.packetNote.createSpan({ text: ` ${plural(packet.omittedTurns, 'older turn')} left out to keep it short.` });
      if (edited && !stale) button(this.packetNote, { text: 'Start again from the chat', run: () => this.startAgain() }).dataset.cc = 'start-again';
    });
    this.drawHidden();
    this.drawSend();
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
    if (draft.edit) draft.seen ??= { text: draft.edit.from, question: '', provider: this.provider.value };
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
      // Hidden text was not seen, so it is only put in when it is opened.
      if (composer.previewOpen) composer.put();
      composer.drawPacket();
    }
  }

  private drawSend() {
    const chosen = this.chosen;
    this.send.toggle(!this.view?.run);
    // The AI's name is the last thing read before the press.
    this.send.find('span:not(.crosscheck-icon)').setText(chosen ? `Send to ${chosen.name}` : 'Send');
    for (const el of [this.send, this.notice.querySelector<HTMLButtonElement>('[data-cc="as-edited"]')]) {
      if (!el) continue;
      el.disabled = !this.question.value.trim() || !chosen || !usable(chosen);
      // It works again in a moment, and `disabled` would take the keyboard focus away until then.
      el.setAttr('aria-disabled', String(this.waiting));
    }
  }

  /** The question is not finished before its spoken words are written down. */
  private get waiting() { return !!this.draft.sending || (this.previewOpen && this.reading) || this.mic.busy; }

  private async submit(asEdited = false) {
    if (this.send.disabled || this.waiting || this.view?.run) return;
    this.error.hide();
    this.setSending(true);
    try { await this.deliver(asEdited); } finally { this.setSending(false); }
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
  private async deliver(asEdited: boolean, again = false): Promise<void> {
    const { draft } = this, { store } = this.host, ask = this.ask(), { seen, edit, spoken } = draft;
    const shown = this.previewOpen ? this.packetText.value : undefined, unseen = this.looked === draft.unseen ? undefined : draft.unseen;
    const to = () => store.get().providers.find(p => p.id === ask.provider), before = to(), pressedFor = recipient(before);
    let built: Result<Packet>;
    // Again if the page got a new name meanwhile.
    do { ask.path = this.path; built = await store.preview(ask); } while (ask.path !== this.path);
    // Its path may lead to a new page by now.
    if (!built.ok || this.gone) { this.refuse(built.ok ? '' : built.message); return; }

    const packet = built.value, text = edit?.text ?? packet.text, stale = !!edit && edit.from !== packet.text;
    // Nothing is waited for from here until the store has the text.
    const state = hiddenState(packet, ask, to(), edit?.text);
    const holds = state && !(this.onScreen && this.confirmed === state) ? hiddenIn(packet, edit?.text) || 'The text holds characters that do not show.' : '';
    const other = edit && !same(shown, text) ? 'This is the text as you edited it. Check it, then send.'
      : !edit && !same(shown ?? seen?.text ?? text, text) ? changedSince(whatChanged(seen, { ...ask, text }))
      : unseen ? unseen.why
      : !edit && packet.mustShow && shown === undefined && !seen ? this.mustShow : '';
    // The line below Send can be scrolled away, so the count stands in the notice too, and first.
    const why = holds ? `${holds} ${other || 'Check it, then send.'}` : other || (again ? 'The text changed after you pressed Send. Check it, then send.' : '');
    if (why || (stale && !asEdited)) {
      const now = this.ask();
      // Words about the old text would stand above the new one.
      if (draft.shownBy?.has(this) && (draft.edit !== edit || now.question !== ask.question || now.provider !== ask.provider || now.model !== ask.model)) return this.deliver(asEdited, true);
      const at = this.nowAt();
      at?.look(packet, ask, why, again);
      if (!at?.onScreen) this.tellAway(why || STALE);
      // Only for the view with the press, and only for the text that was judged and now stands in it.
      else if (at === this && !again && same(this.packetText.value, text)) { this.looked = draft.unseen; this.confirmed = state; }
      return;
    }
    // The text was built for whoever was set at the press. From here on the store keeps to that.
    if (recipient(to()) !== pressedFor) { this.refuse(`The settings of ${before?.name} changed after you pressed Send, so your question was not sent.`); return; }
    const result = await store.send({ ...ask, packet: text, seen: !!edit || shown !== undefined || !!seen });
    if (!result.ok) { this.refuse(result.message); return; }
    // Anything typed while the question was being saved stays.
    if (draft.edit === edit) draft.edit = undefined;
    if (spoken && this.file) this.host.voice.asked.set(this.file, result.value);
    if (draft.question === ask.question) { draft.question = ''; draft.seen = draft.unseen = undefined; draft.spoken = false; }
    for (const composer of draft.shownBy ?? []) composer.sent(ask.question);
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
    this.put();
    this.lookAgain(why);
    this.drawPacket();
    this.changed();
    // Focus goes to a choice, but not onto its buttons, where a held Enter would press one.
    // The question is left only if nothing was typed in it since.
    const from = [this.send, this.notice, ...!typedOn && this.question.value === ask.question ? [this.question] : []];
    if (this.stale && this.freeToFocus(...from)) this.notice.focus(); else this.host.say(why || STALE);
    if (!typedOn && this.question.value === ask.question) this.bringIntoSight();
  }

  private sent(question: string) {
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

/** For the text as the user edited it, or for the one that was built. */
function hiddenIn(packet?: Packet, edited?: string) {
  if (edited === undefined) return packet?.invisible.length ? `The text holds ${hiddenPlaces(packet.invisible)}.` : '';
  const words = hiddenWords(hiddenCharacters(edited).map(({ kind }) => ({ kind, count: 1 })));
  return words && `Your edited text holds ${words}.`;
}

/**
 * What a confirmation is for: this exact text, without the question, and the AI, model and address it goes to.
 * The question can be typed on, but not on a line that holds such characters. Empty if the text holds none.
 */
function hiddenState(packet: Packet, ask: Ask, to: ProviderView | undefined, edited?: string) {
  const text = edited ?? packet.text, lines = text.split('\n').filter(line => hiddenCharacters(line).length);
  if (!lines.length) return '';
  return JSON.stringify([ask.provider, ask.model, to?.file, to?.where, to?.own, edited ?? [rest({ text, question: ask.question }), packet.invisible, lines]]);
}

/** Everything in the settings that decides who gets a question and how. */
const recipient = (to: ProviderView | undefined) => JSON.stringify([to?.id, to?.file, to?.model, to?.memory?.used, to?.where, to?.own]);

const changedSince = (what: 'AI' | 'chat' | 'question') => `The ${what} changed, so the text did too. Check it, then send.`;
/** A long name loses its middle, so that its ending, such as "(added)", stays in sight. */
const inShort = (name: string) => name.length > 32 ? `${name.slice(0, 19).trimEnd()}…${name.slice(-12).trimStart()}` : name;
const STALE = 'The question, the AI or the chat changed after you edited this text. That change is not in it.';

/** A text field turns every line ending into a plain one. */
const same = (a: string | undefined, b: string) => a?.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');

/** Names what made the text different, for the sentence that asks for another look. */
function whatChanged(before: Draft['seen'], now: NonNullable<Draft['seen']>) {
  if (before?.provider !== now.provider) return 'AI';
  return rest(before) === rest(now) ? 'question' : 'chat';
}

/** The text ends with the question. */
const rest = ({ text, question }: { text: string; question: string }) => text.endsWith(question.trim()) ? text.slice(0, text.length - question.trim().length) : text;
