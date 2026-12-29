import { Component } from 'obsidian';
import type { ModelChoice, Packet, PageView, ProviderView } from '../app/store';
import { button, fill, named, plural } from './dom';
import type { Host } from './host';
import { LIMITS, label, remedy, usable } from './providers';

/** Kept until the question is sent, also while its tab is closed. */
export interface Draft {
  question: string;
  provider?: string;
  model?: string;
  /** The text last on screen for this question, and what it was built for. */
  seen?: { text: string; question: string; provider: string };
  /** The user's own version of that text, and the text it started from. */
  edit?: { text: string; from: string };
}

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
  private question = this.el.createEl('textarea', { cls: 'crosscheck-question-field', attr: { 'data-cc': 'question', rows: '1', placeholder: 'Ask any AI about this page' } });
  private bar = this.el.createDiv({ cls: 'crosscheck-bar' });
  private provider = this.bar.createEl('select', { cls: 'dropdown', attr: { 'data-cc': 'provider' } });
  private modelBox = this.bar.createDiv({ cls: 'crosscheck-model-box' });
  private send = button(this.bar, { text: 'Send', key: 'Enter', keyName: '↵', cls: 'crosscheck-main crosscheck-send', run: () => { void this.submit(); } });
  private foot = this.el.createDiv({ cls: 'crosscheck-foot' });
  private summary = this.foot.createSpan({ cls: 'crosscheck-summary' });
  private previewButton = button(this.foot, { text: 'Show the text', cls: 'crosscheck-text', run: () => { void this.togglePreview(); } });
  private elapsed?: HTMLElement;

  private view?: PageView;
  private packet?: Packet;
  private noticeName!: HTMLElement;
  /** Why the text cannot be built. */
  private problem = '';
  /** Why the text on screen needs a look before it is sent. */
  private why = '';
  private notBefore = 0;
  private previewOpen = false;
  private sending = false;
  /** Raised with every change, so a slow preview cannot overwrite a newer one. */
  private version = 0;
  private built = -1;
  private pending = 0;

  constructor(private host: Host, private draft: Draft, private enterStrip: () => void) { super(); }

  onload() {
    named(this.packetText, 'The text that will be sent');
    this.noticeName = named(this.notice, '');
    named(this.question, 'Your question');
    named(this.provider, 'AI');
    this.send.dataset.cc = 'send';
    this.previewButton.dataset.cc = 'preview';
    this.previewButton.setAttr('aria-expanded', 'false');
    for (const el of [this.wayIn, this.run, this.help, this.error, this.packetBox]) el.hide();
    this.question.value = this.draft.question;
    this.question.addEventListener('input', () => { this.draft.question = this.question.value; this.changed(this.previewOpen ? 0 : 150); });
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
      this.changed();
    });
    this.packetText.addEventListener('input', () => {
      this.draft.edit = { text: this.packetText.value, from: this.draft.edit?.from ?? this.draft.seen?.text ?? '' };
      this.why = '';
      this.drawPacket();
    });
    this.registerInterval(window.setInterval(() => this.tick(), 1000));
    this.register(this.host.store.subscribe(() => this.drawProviders()));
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
      const stop = button(this.run, { text: 'Stop', run: () => { store.stop(this.host.path); this.question.focus(); } });
      stop.dataset.cc = 'stop';
      stop.disabled = run.stopping;
    });
    this.tick();
    this.drawSend();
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

  putBack(saved: string) {
    // The note says so when the text was edited. That is about the last time, not part of the question.
    const question = saved.replace(/\s*\(The text was edited before it was sent[^)]*\)\s*$/, '');
    this.question.value = this.question.value.trim() ? `${this.question.value.trimEnd()}\n${question}` : question;
    this.draft.question = this.question.value;
    this.changed();
    this.focus();
  }

  async togglePreview(open = !this.previewOpen) {
    // Never show a packet that is a moment behind the question.
    if (open) await this.rebuild();
    this.previewOpen = open;
    if (open) this.put(); else this.why = '';
    this.drawPacket();
  }

  private get chosen(): ProviderView | undefined {
    const { providers, settings } = this.host.store.get();
    const wanted = this.draft.provider ?? settings.provider;
    return providers.find(p => p.id === wanted) ?? providers.find(p => ['answered', 'signed-in'].includes(p.state)) ?? providers[0];
  }

  private drawProviders() {
    const { providers } = this.host.store.get(), chosen = this.chosen;
    fill(this.provider, providers.map(label), () => providers.forEach(p => this.provider.createEl('option', { value: p.id, text: label(p) })));
    if (!chosen) return;
    // Kept, so a change of settings elsewhere cannot swap the AI under a half-typed question.
    if (chosen.state !== 'checking') this.draft.provider ??= chosen.id;
    if (this.draft.provider === chosen.id) this.draft.model ??= chosen.model;
    this.provider.value = chosen.id;
    void this.drawModels(chosen);
    const problem = !usable(chosen) || chosen.state === 'broken';
    this.help.toggle(problem);
    fill(this.help, problem && chosen, () => {
      if (!problem) return;
      remedy(this.help, chosen, this.host.store);
      if (!providers.some(usable)) this.help.createDiv({ cls: 'crosscheck-faint', text: 'No AI is ready here yet. You can still copy this page into any AI, then paste its answer back.' });
    });
    this.drawPacket();
    this.drawSend();
  }

  private modelsFor = '';
  private async drawModels(p: ProviderView) {
    const key = `${p.id} ${p.state} ${p.file}`;
    if (key === this.modelsFor) return;
    // The last AI's models must not be on offer, or in use, while this one's are being read.
    if (!this.modelsFor.startsWith(`${p.id} `)) fill(this.modelBox, p.id, () => { this.buildModel(p, [], true); });
    this.modelsFor = key;
    const found = await this.host.store.models(p.id);
    if (this.modelsFor === key) fill(this.modelBox, [p.id, found], () => this.buildModel(p, found));
  }

  private buildModel(p: ProviderView, found: ModelChoice[], reading = false) {
    const attr = { 'data-cc': 'model' }, chosen = this.draft.model ?? p.model;
    let field: HTMLSelectElement | HTMLInputElement;
    if (found.length || reading) {
      field = this.modelBox.createEl('select', { cls: 'dropdown', attr });
      field.disabled = reading;
      field.createEl('option', { value: '', text: 'Default model' });
      const all = chosen && !found.some(m => m.id === chosen) ? [...found, { id: chosen, name: chosen }] : found;
      for (const { id, name } of all) field.createEl('option', { value: id, text: name });
    } else field = this.modelBox.createEl('input', { type: 'text', placeholder: 'Default model', attr: { ...attr, spellcheck: 'false' } });
    named(field, `${p.name} model`);
    field.value = chosen;
    field.addEventListener('change', () => {
      this.draft.model = field.value.trim();
      this.host.store.setProvider(p.id, { model: this.draft.model });
    });
  }

  /** The AI is the one shown, and the model is always that AI's own. */
  private ask() {
    const provider = this.provider.value, { providers } = this.host.store.get();
    return { path: this.host.path, provider, model: this.draft.model ?? providers.find(p => p.id === provider)?.model ?? '', question: this.question.value };
  }

  private changed(wait = 0) {
    this.version++;
    window.clearTimeout(this.pending);
    this.pending = window.setTimeout(() => { void this.rebuild(); }, wait);
    this.drawSend();
  }

  /** Asks the store what it would send now. */
  private async rebuild() {
    const version = this.version;
    if (this.built === version) return;
    const result = await this.host.store.preview(this.ask());
    if (version !== this.version) { await this.rebuild(); return; }
    this.built = version;
    this.packet = result.ok ? result.value : undefined;
    this.problem = result.ok ? '' : result.message;
    if (this.previewOpen) this.put();
    this.drawPacket();
  }

  /** Puts the text on screen. While it is hidden it stays as the user last saw it. */
  private put() {
    const { packet, draft, packetText: el } = this;
    if (!draft.edit && packet) {
      const { question, provider } = this.ask();
      if (draft.seen && whatChanged(draft.seen, { text: packet.text, question, provider }) === 'page') this.lookAgain(PAGE_CHANGED);
      draft.seen = { text: packet.text, question, provider };
    }
    const text = draft.edit?.text ?? draft.seen?.text ?? '';
    if (same(el.value, text)) return;
    const { scrollTop, selectionStart, selectionEnd } = el;
    el.value = text;
    el.setSelectionRange(selectionStart, selectionEnd);
    el.scrollTop = scrollTop;
  }

  private lookAgain(why: string) { this.why = why; this.notBefore = Date.now() + READING; }

  private get stale() { return !!this.draft.edit && !!this.packet && this.draft.edit.from !== this.packet.text; }

  private drawPacket() {
    const { packet, stale, previewOpen: open, chosen } = this, edited = !!this.draft.edit;
    this.packetBox.toggle(open);
    this.previewButton.setText(open ? 'Hide the text' : 'Show the text');
    this.previewButton.setAttr('aria-expanded', String(open));
    const parts = packet?.parts.filter(p => p.characters).map(p => p.label.toLowerCase()) ?? [];
    this.summary.setText(this.problem || (!edited ? parts.length ? `Sends ${parts.join(', ')}` : '' : open && !stale ? 'Sends the text as you edited it' : 'Your edited text is kept'));

    const words = stale ? 'The question, the AI or the page changed after you edited this text. That change is not in it.' : this.why || (packet?.mustShow && !edited ? MUST_SHOW : '');
    this.notice.toggle(!!words);
    fill(this.notice, [words, stale], () => {
      this.noticeName.setText(words);
      this.notice.createDiv({ text: words });
      if (!stale) return;
      const actions = this.notice.createDiv({ cls: 'crosscheck-actions' });
      button(actions, { text: 'Send as edited', run: () => { void this.submit(true); } }).dataset.cc = 'as-edited';
      button(actions, { text: 'Start again from the page', run: () => this.startAgain() }).dataset.cc = 'start-again';
    });

    fill(this.packetNote, [packet?.omittedTurns, edited, stale, chosen?.readOnly, chosen?.name], () => {
      const where = chosen?.runsIn === 'cloud' ? ' It runs online.' : '';
      this.packetNote.createSpan({ text: `This is the text Crosscheck sends to ${chosen?.name ?? 'the AI'}. You can change it. A fixed reply format and the tool's own instructions may be added.${where}${chosen && !chosen.readOnly ? ` ${LIMITS}` : ''}` });
      if (packet?.omittedTurns) this.packetNote.createSpan({ text: ` ${plural(packet.omittedTurns, 'older turn')} left out to keep it short.` });
      if (edited && !stale) button(this.packetNote, { text: 'Start again from the page', run: () => this.startAgain() }).dataset.cc = 'start-again';
    });
  }

  /** The only way an edit is thrown away. */
  private startAgain() {
    this.draft.edit = this.draft.seen = undefined;
    this.why = '';
    this.put();
    this.drawPacket();
    this.focus();
  }

  private drawSend() {
    const chosen = this.chosen;
    this.send.toggle(!this.view?.run);
    this.send.disabled = this.sending || !this.question.value.trim() || !chosen || !usable(chosen);
  }

  private async submit(asEdited = false) {
    if (this.send.disabled || this.view?.run || (this.previewOpen && Date.now() < this.notBefore)) return;
    this.sending = true;
    this.drawSend();
    this.error.hide();
    // What the user can see now, or saw last. Building the text again may replace it.
    const { seen } = this.draft, shown = this.previewOpen ? this.packetText.value : undefined;
    this.version++;
    await this.rebuild();
    const ask = this.ask(), { packet } = this, { edit } = this.draft;
    const text = edit?.text ?? packet?.text ?? '';
    const why = !packet ? '' : edit ? (!same(shown, text) ? 'This is the text as you edited it. Check it, then send.' : '')
      : !same(shown ?? seen?.text ?? text, text) ? `The ${whatChanged(seen, { ...ask, text })} changed, so the text did too. Check it, then send.`
      : packet.mustShow && shown === undefined && !seen ? MUST_SHOW : '';
    if (why || (this.stale && !asEdited)) {
      this.previewOpen = true;
      this.put();
      this.lookAgain(why);
      this.sending = false;
      this.drawPacket();
      this.drawSend();
      // Focus goes to a choice, but not onto its buttons, where a held Enter would press one.
      if (this.stale) this.notice.focus(); else this.host.say(why);
      return;
    }
    const result = packet
      ? await this.host.store.send({ ...ask, packet: text, seen: !!edit || shown !== undefined || !!seen })
      : { ok: false as const, message: this.problem };
    this.sending = false;
    if (!result.ok) {
      this.error.setText(result.message);
      this.error.show();
    } else {
      // Anything typed while the question was being saved stays.
      if (this.question.value === ask.question) this.question.value = '';
      this.draft.question = this.question.value;
      this.draft.edit = this.draft.seen = undefined;
      void this.togglePreview(false);
      this.changed();
      if (this.el.contains(this.el.doc.activeElement) || this.el.doc.activeElement === this.el.doc.body) this.focus();
    }
    this.drawSend();
  }

  private tick() {
    const { run } = this.view ?? {};
    if (!run || !this.elapsed) return;
    const seconds = Math.max(0, Math.floor((Date.now() - run.startedAt) / 1000));
    this.elapsed.setText(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
  }
}

const PAGE_CHANGED = 'The page changed, so the text did too. Check it, then send.';
const MUST_SHOW = 'You edited the last message. This one is built from the whole page again, so check it before sending.';

/** A text field turns every line ending into a plain one. */
const same = (a: string | undefined, b: string) => a?.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');

/** Names what made the text different, for the sentence that asks for another look. */
function whatChanged(before: Draft['seen'], now: NonNullable<Draft['seen']>) {
  if (before?.provider !== now.provider) return 'AI';
  // The text ends with the question.
  const rest = ({ text, question }: typeof now) => text.endsWith(question.trim()) ? text.slice(0, text.length - question.trim().length) : text;
  return rest(before) === rest(now) ? 'question' : 'page';
}
