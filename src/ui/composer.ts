import { Component } from 'obsidian';
import type { ModelChoice, Packet, PageView, ProviderView } from '../app/store';
import { button, fill, named, plural } from './dom';
import type { Host } from './host';
import { LIMITS, label, remedy, usable } from './providers';

export interface Draft { question: string; provider?: string; model?: string }

/** The question, who answers it, and exactly what will be sent. */
export class Composer extends Component {
  readonly el = createDiv({ cls: 'crosscheck-composer' });
  private wayIn = button(this.el, { text: 'Settle', icon: 'arrow-down', key: 'Escape', keyName: 'Esc', cls: 'crosscheck-way-in', run: () => this.enterStrip() });
  private run = this.el.createDiv({ cls: 'crosscheck-run' });
  private help = this.el.createDiv({ cls: 'crosscheck-help' });
  private error = this.el.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
  private packetBox = this.el.createDiv({ cls: 'crosscheck-packet' });
  private packetNote = this.packetBox.createDiv({ cls: 'crosscheck-packet-note' });
  private packetText = this.packetBox.createEl('textarea', { attr: { 'data-cc': 'packet', spellcheck: 'false' } });
  private question = this.el.createEl('textarea', { cls: 'crosscheck-question-field', attr: { 'data-cc': 'question', rows: '1', placeholder: 'Ask any AI about this page' } });
  private bar = this.el.createDiv({ cls: 'crosscheck-bar' });
  private provider = this.bar.createEl('select', { cls: 'dropdown', attr: { 'data-cc': 'provider' } });
  private modelBox = this.bar.createDiv({ cls: 'crosscheck-model-box' });
  private model?: HTMLSelectElement | HTMLInputElement;
  private send = button(this.bar, { text: 'Send', key: 'Enter', keyName: '↵', cls: 'crosscheck-main crosscheck-send', run: () => { void this.submit(); } });
  private foot = this.el.createDiv({ cls: 'crosscheck-foot' });
  private summary = this.foot.createSpan({ cls: 'crosscheck-summary' });
  private previewButton = button(this.foot, { text: 'Show the text', cls: 'crosscheck-text', run: () => { void this.togglePreview(); } });
  private elapsed?: HTMLElement;

  private view?: PageView;
  private packet?: Packet;
  /** The text the user's own edit started from. Null while the packet is untouched. */
  private editedFrom: string | null = null;
  private previewOpen = false;
  private sending = false;
  /** Raised with every change, so a slow preview cannot overwrite a newer one. */
  private version = 0;
  private built = -1;
  private pending = 0;

  constructor(private host: Host, private draft: Draft, private enterStrip: () => void) { super(); }

  onload() {
    named(this.packetText, 'Everything that will be sent');
    named(this.question, 'Your question');
    named(this.provider, 'AI');
    this.send.dataset.cc = 'send';
    this.previewButton.dataset.cc = 'preview';
    this.previewButton.setAttr('aria-expanded', 'false');
    for (const el of [this.wayIn, this.run, this.help, this.error, this.packetBox]) el.hide();
    this.question.value = this.draft.question;
    this.question.addEventListener('input', () => { this.draft.question = this.question.value; this.changed(150); });
    this.question.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void this.submit(); }
      if (event.key === 'Escape' && this.wayIn.isShown()) { event.preventDefault(); event.stopPropagation(); this.enterStrip(); }
    });
    this.provider.addEventListener('change', () => {
      this.draft.provider = this.provider.value;
      this.draft.model = undefined;
      void this.host.store.setSettings({ provider: this.provider.value });
      this.changed();
    });
    this.packetText.addEventListener('input', () => { this.editedFrom ??= this.packet?.text ?? ''; this.drawSummary(); });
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

  putBack(question: string) {
    this.question.value = this.question.value.trim() ? `${this.question.value.trimEnd()}\n${question}` : question;
    this.draft.question = this.question.value;
    this.changed();
    this.focus();
  }

  async togglePreview(open = !this.previewOpen) {
    this.previewOpen = open;
    // Never show a packet that is a moment behind the question.
    if (open) await this.rebuild();
    this.packetBox.toggle(this.previewOpen);
    this.previewButton.setText(this.previewOpen ? 'Hide the text' : 'Show the text');
    this.previewButton.setAttr('aria-expanded', String(this.previewOpen));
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
    this.provider.value = chosen.id;
    void this.drawModels(chosen);
    const problem = !usable(chosen) || chosen.state === 'broken';
    this.help.toggle(problem);
    fill(this.help, problem && chosen, () => {
      if (!problem) return;
      remedy(this.help, chosen, this.host.store);
      if (!providers.some(usable)) this.help.createDiv({ cls: 'crosscheck-faint', text: 'No AI is ready here yet. You can still copy this page into any AI, then paste its answer back.' });
    });
    this.drawSend();
  }

  private modelsFor = '';
  private async drawModels(p: ProviderView) {
    const key = `${p.id} ${p.state} ${p.file}`;
    if (key === this.modelsFor) return;
    this.modelsFor = key;
    const found = await this.host.store.models(p.id);
    if (this.modelsFor !== key) return;
    const chosen = this.draft.model ?? p.model;
    fill(this.modelBox, [p.id, found], () => this.buildModel(p, found, chosen));
  }

  private buildModel(p: ProviderView, found: ModelChoice[], chosen: string) {
    const attr = { 'data-cc': 'model' };
    if (found.length) {
      const select = this.model = this.modelBox.createEl('select', { cls: 'dropdown', attr });
      select.createEl('option', { value: '', text: 'Default model' });
      const all = chosen && !found.some(m => m.id === chosen) ? [...found, { id: chosen, name: chosen }] : found;
      for (const { id, name } of all) select.createEl('option', { value: id, text: name });
    } else this.model = this.modelBox.createEl('input', { type: 'text', placeholder: 'Default model', attr: { ...attr, spellcheck: 'false' } });
    named(this.model, `${p.name} model`);
    this.model.value = chosen;
    this.model.addEventListener('change', () => {
      this.draft.model = this.model!.value.trim();
      this.host.store.setProvider(p.id, { model: this.draft.model });
    });
  }

  private ask() {
    return { path: this.host.path, provider: this.provider.value, model: this.model?.value.trim() ?? '', question: this.question.value };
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
    if (this.editedFrom === null && this.packetText.value !== (this.packet?.text ?? '')) this.packetText.value = this.packet?.text ?? '';
    this.drawSummary(result.ok ? '' : result.message);
  }

  private drawSummary(problem = '') {
    const { packet, editedFrom } = this, edited = editedFrom !== null, stale = edited && editedFrom !== packet?.text;
    const parts = packet?.parts.filter(p => p.characters).map(p => p.label.toLowerCase()) ?? [];
    this.summary.setText(problem || (stale ? 'Sends the text as you edited it, without your newer changes' : edited ? 'Sends the text as you edited it' : `Sends ${parts.join(', ')}`));
    const chosen = this.chosen;
    fill(this.packetNote, [packet?.omittedTurns, edited, stale, chosen?.readOnly, chosen?.name], () => {
      const where = chosen?.runsIn === 'cloud' ? ' It runs online.' : '';
      this.packetNote.createSpan({ text: `This is everything Crosscheck sends to ${chosen?.name ?? 'the AI'}. You can change it. The tool may add its own instructions.${where}${chosen && !chosen.readOnly ? ` ${LIMITS}` : ''}` });
      if (packet?.omittedTurns) this.packetNote.createSpan({ text: ` ${plural(packet.omittedTurns, 'older turn')} left out to keep it short.` });
      if (!edited) return;
      if (stale) this.packetNote.createSpan({ cls: 'crosscheck-stale', text: ' The question or page changed after your edit, and that is not included.' });
      button(this.packetNote, { text: 'Undo my edits', run: () => { this.editedFrom = null; this.packetText.value = this.packet?.text ?? ''; this.drawSummary(); this.packetText.focus(); } });
    });
  }

  private drawSend() {
    const chosen = this.chosen;
    this.send.toggle(!this.view?.run);
    this.send.disabled = this.sending || !this.question.value.trim() || !chosen || !usable(chosen);
  }

  private async submit() {
    if (this.send.disabled || this.view?.run) return;
    this.sending = true;
    this.drawSend();
    this.error.hide();
    await this.rebuild();
    const ask = this.ask();
    const result = this.packet
      ? await this.host.store.send({ ...ask, packet: this.editedFrom === null ? this.packet.text : this.packetText.value })
      : { ok: false as const, message: this.summary.getText() };
    this.sending = false;
    if (!result.ok) {
      this.error.setText(result.message);
      this.error.show();
    } else {
      // Anything typed while the question was being saved stays.
      if (this.question.value === ask.question) this.question.value = '';
      this.draft.question = this.question.value;
      this.editedFrom = null;
      this.changed();
      if (this.previewOpen) void this.togglePreview(false);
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
