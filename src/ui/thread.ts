import { setIcon } from 'obsidian';
import { stay } from '../notice';
import type { PageView } from '../app/store';
import type { Page, Proposal, Turn } from '../page/model';
import { answerChallenge, plainKey } from './belief';
import { noteLine } from '../page/markdown';
import { untouched } from '../page/title';
import { PagePart, Rows, SYNC, button, fill, list, name, named, savedAs, source, tell } from './dom';
import { drawText } from './draw-text';
import type { Host } from './host';

interface TurnData { turn: Turn; running: boolean; stopping: boolean; page: Page }

export class Thread extends PagePart<PageView> {
  readonly el = createDiv({ cls: 'crosscheck-thread' });
  private empty = this.el.createDiv({ cls: 'crosscheck-empty' });
  // The answers are history. What came out of them is above, so only the newest two start open.
  private turns = this.addChild(new Rows<TurnData>(this.el.createDiv({ cls: 'crosscheck-turns' }), data => data.turn.id, (_data, i, all) => new TurnRow(this.host, i >= all.length - 2)));

  draw({ page, run }: PageView) {
    if (!page) return;
    this.empty.toggle(!page.turns.length);
    const fresh = untouched(page);
    this.empty.toggleClass('is-fresh', fresh);
    // Only rebuilt when it changes, so a focused starter stays focused.
    fill(this.empty, fresh, () => this.drawEmpty(fresh));
    // The room kept under a folded answer is not needed once there is a newer one.
    const turns = this.el.lastElementChild as HTMLElement;
    if (turns.childElementCount !== page.turns.length) turns.style.removeProperty('padding-bottom');
    this.turns.set(page.turns.map(turn => ({ turn, page, running: run?.turn === turn.id, stopping: run?.turn === turn.id && run.stopping })));
  }

  /** A starter only puts words in the question field, to be finished and sent by the user. */
  private drawEmpty(fresh: boolean) {
    if (!fresh) { this.empty.setText('No questions yet. Ask one below.'); return; }
    const box = this.empty.createDiv({ cls: 'crosscheck-hello' });
    box.createDiv({ cls: 'crosscheck-hello-title', text: 'What are you working on?' });
    const starters = box.createDiv({ cls: 'crosscheck-starters', attr: { role: 'group', 'aria-label': 'Ways to start' } });
    for (const [text, icon, words] of STARTERS) {
      button(starters, { text, icon, cls: 'crosscheck-starter', run: () => this.host.askAgain(words) }).dataset.cc = 'starter';
    }
  }
}

const STARTERS = [
  ['Plan something', 'list-checks', 'Help me plan '],
  ['Test an idea', 'lightbulb', 'Find the weak spots in this idea: '],
  ['Make a decision', 'scale', 'Help me decide between '],
] as const;

class TurnRow extends PagePart<TurnData> {
  readonly el = createEl('article', { cls: 'crosscheck-turn', attr: { tabindex: '-1' } });
  // The question first, then who answers it, as in any chat.
  private question = this.el.createDiv({ cls: 'crosscheck-question' });
  private head = this.el.createEl('button', { cls: 'crosscheck-turn-head', attr: { type: 'button' } });
  private status = this.el.createDiv({ cls: 'crosscheck-status' });
  private reply = this.el.createDiv({ cls: 'crosscheck-reply' });
  private replyText = this.reply.createDiv();
  private sentBox = this.el.createEl('details', { cls: 'crosscheck-turn-sent', attr: { 'data-cc': 'sent' } });
  private strip = this.el.createDiv({ cls: 'crosscheck-strip' });
  private proposals = this.addChild(new Rows<{ proposal: Proposal; page: Page }>(this.strip, p => p.proposal.id, () => new ProposalRow(this.host)));
  private reader!: HTMLElement;
  private data?: TurnData;

  constructor(host: Host, private open: boolean) { super(host); }

  onload() {
    this.sentBox.createEl('summary', { text: 'See exactly what was sent' });
    // It can be long, so it is only put in when asked for.
    this.sentBox.addEventListener('toggle', () => this.drawSent());
    const tools = this.reply.createDiv({ cls: 'crosscheck-reply-tools' });
    button(tools, { text: 'Copy text', icon: 'copy', cls: 'crosscheck-quiet', run: event => { void this.copy(event.currentTarget as HTMLElement); } });
    this.reader = button(tools, { text: 'Read aloud', icon: 'volume-2', cls: 'crosscheck-quiet', run: event => { void this.read(event.currentTarget as HTMLElement); } });
    this.reader.dataset.cc = 'read';
    this.register(this.host.voice.subscribe(() => this.drawReader()));
    this.head.addEventListener('click', () => this.host.holdStill(() => { this.open = !this.open; if (this.data) this.draw(this.data); }));
  }

  gone() { this.proposals.gone(); }

  private async copy(button: HTMLElement) {
    try {
      // The clipboard only takes text from the window in use.
      await this.el.win.navigator.clipboard.writeText(this.data!.turn.reply);
      tell(button, 'Text copied.');
    } catch { tell(button, 'The text could not be copied.'); }
  }

  private async read(button: HTMLElement) {
    const { host } = this, { turn } = this.data!;
    if (host.isReading(turn.id)) host.voice.speaker.stop();
    // The microphone would hear it.
    else if (host.voice.step !== 'idle') tell(button, 'The microphone is on.');
    else if (!await host.read(turn)) tell(button, 'No voice.', NO_VOICE);
  }

  private drawSent() {
    const turn = this.data?.turn;
    const text = turn && turn.state !== 'pasted' && turn.question ? this.host.store.sentText?.(this.host.path, turn) : undefined;
    this.sentBox.toggle(text !== undefined);
    const shown = this.sentBox.open ? text ?? '' : '';
    fill(this.sentBox, shown, () => {
      this.sentBox.createEl('summary', { text: 'See exactly what was sent' });
      if (shown) this.sentBox.createEl('pre', { text: shown, attr: { tabindex: '0' } });
    });
  }

  private drawReader() {
    const reading = !!this.data && this.host.isReading(this.data.turn.id);
    this.reader.find('span:last-child').setText(reading ? 'Stop reading' : 'Read aloud');
    // The way to stop it stays in sight.
    this.reader.parentElement!.toggleClass('is-reading', reading);
  }

  draw(data: TurnData) {
    this.data = data;
    const { turn, page, running, stopping } = data;
    this.el.dataset.turn = turn.id;
    // A turn that cannot be read may say it is waiting. It is not running, so it must not look like it.
    this.el.dataset.state = turn.missing ? 'missing' : turn.damaged ? 'damaged' : turn.state;
    this.el.toggleClass('is-open', this.open);
    this.head.setAttr('aria-expanded', String(this.open));
    fill(this.head, [turn.by, turn.model, turn.at, turn.state === 'pasted'], () => {
      setIcon(this.head.createSpan({ cls: 'crosscheck-avatar', attr: { 'aria-hidden': 'true' } }), turn.state === 'pasted' ? 'clipboard-paste' : 'sparkles');
      this.head.createSpan({ cls: 'crosscheck-by', text: turn.state === 'pasted' ? `Pasted from ${turn.by}` : turn.by });
      if (turn.model) this.head.createSpan({ cls: 'crosscheck-model', text: turn.model });
      setIcon(this.head.createSpan({ cls: 'crosscheck-fold', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
      this.head.createEl('time', { cls: 'crosscheck-time', text: shortTime(turn.at) });
    });
    this.question.toggle(!!turn.question);
    drawText(this.question, turn.question);

    const words = statusOf(turn, running, stopping);
    this.status.toggle(!!words);
    fill(this.status, [words, turn.state, turn.question, turn.missing, turn.damaged, turn.file], () => {
      if (!words) return;
      this.status.createDiv({ text: words });
      if (turn.missing || turn.damaged) {
        if (turn.missing) this.status.createDiv({ cls: 'crosscheck-faint', text: SYNC });
        if (turn.file) this.status.createDiv({ cls: 'crosscheck-faint', text: `File: ${turn.file}` });
        return;
      }
      if (turn.question && turn.state !== 'waiting') {
        button(this.status, { text: 'Put the question back', label: 'Put the question back in the box below. Nothing is sent.', run: () => this.host.askAgain(turn.question) });
      }
      if (turn.reply && turn.state !== 'waiting') this.status.createDiv({ cls: 'crosscheck-faint', text: 'This part arrived before it ended:' });
    });

    this.drawSent();
    // Drawing a long history costs time, so closed answers wait until they are opened.
    this.reply.toggle(this.open && !!turn.reply);
    if (this.open) drawText(this.replyText, turn.reply);

    const shown = this.open ? turn.proposals : turn.proposals.filter(p => p.state === 'pending');
    this.strip.toggle(shown.length > 0);
    this.proposals.set(shown.map(proposal => ({ proposal, page })));
  }
}

export const NO_VOICE = 'This computer has no voice that can read aloud without the internet.';
export const MISSING = "This answer hasn't arrived on this device yet.";
export const DAMAGED = 'The file with this answer was changed or is damaged, so the answer is not shown or sent.';
const REPLACED = 'This changed in the note while you were editing. Cancel to see it as it is now.';
const VERB = { decide: 'Decide', open: 'Open question', close: 'Answers', next: 'Next step', challenge: 'Challenges' };

class ProposalRow extends PagePart<{ proposal: Proposal; page: Page }> {
  readonly el = createDiv({ cls: 'crosscheck-proposal', attr: { role: 'group', tabindex: '-1' } });
  private body = this.el.createDiv({ cls: 'crosscheck-proposal-body' });
  private label = named(this.body, '');
  private error = this.el.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
  private proposal?: Proposal;
  private page?: Page;
  private busy = false;
  /** The proposal the edit field was opened for. */
  private editing?: Proposal;
  /** What that proposal was about then. */
  private editedAbout = '';
  private input?: HTMLTextAreaElement;

  onload() {
    // The keyboard lands on the whole row, so the row carries the name.
    this.el.setAttr('aria-labelledby', this.label.id);
    this.body.removeAttribute('aria-labelledby');
    this.error.hide();
    this.el.addEventListener('keydown', event => this.key(event));
  }

  draw({ proposal, page }: { proposal: Proposal; page: Page }) {
    // Move on before the buttons disappear, while it is still known that focus was here.
    if (this.proposal?.state === 'pending' && proposal.state !== 'pending') {
      this.gone();
      if (this.el.contains(this.el.doc.activeElement)) this.host.settled(proposal.id);
    }
    this.proposal = proposal;
    this.page = page;
    this.el.dataset.proposal = proposal.id;
    this.el.dataset.state = proposal.state;
    this.el.dataset.kind = proposal.kind;
    // Someone's half-typed wording must survive an update.
    if (!this.editing) this.show();
    else if (!this.editsThis) this.failed(REPLACED);
  }

  /** The note can be replaced by one that uses the same IDs. */
  private get editsThis() { return !this.editing || (this.about === this.editedAbout && JSON.stringify(this.editing) === JSON.stringify(this.proposal)); }

  /** The user's own wording, if it is not what the edit field started with. */
  private get typed() {
    const words = this.editing && this.input ? oneLine(this.input.value) : '';
    return this.editing && words !== oneLine(this.editing.text) ? words : '';
  }

  /** The proposal was settled elsewhere or left the page, so the edit field goes. While an action runs, its result decides what to say. */
  gone() {
    if (!this.busy) keepWords(this.typed, 'The proposal was settled or removed meanwhile.');
    this.editing = undefined;
  }

  /** Where the keyboard lands. The keys work anywhere inside. */
  focus() { this.el.focus(); }

  /** The decision or question it is about, as it reads now. */
  private get about() {
    const { target } = this.proposal!;
    return (target && [...this.page!.decisions, ...this.page!.questions].find(item => item.id === target)?.text) ?? '';
  }

  private show() {
    const proposal = this.proposal!, { kind, state, target, became } = proposal, { text } = proposal, { about } = this;
    const verb = state === 'pending' ? VERB[kind] : proposal.noDecision ? 'Closed'
      : kind === 'challenge' ? (state === 'accepted' ? 'Reopened' : 'Kept') : state === 'accepted' ? 'Accepted' : 'Rejected';
    this.label.setText(`${verb}${target ? ` ${name(target)}` : ''}: ${text}`);
    fill(this.body, [proposal, about], () => {
      const words = this.body.createDiv({ cls: 'crosscheck-proposal-words' });
      const head = words.createDiv({ cls: 'crosscheck-verb' });
      head.createSpan({ text: verb });
      const link = target ?? became;
      if (link && (proposal.noDecision || proposal.repairIds) && !about) head.createSpan({ text: name(link) });
      else if (link) button(head, { text: name(link), cls: 'crosscheck-text', label: `Show ${name(link)}`, run: () => this.host.goTo(link) });
      if (about && state === 'pending') words.createDiv({ cls: 'crosscheck-about', text: about });
      words.createDiv({ cls: 'crosscheck-proposal-text', text });
      if (state !== 'pending') return;
      if (proposal.restsOn.length) words.createDiv({ cls: 'crosscheck-meta', text: `Rests on ${list(proposal.restsOn.map(name))}` });
      if (proposal.source) source(words, proposal.source);
      if (proposal.repairIds) {
        words.createDiv({ cls: 'crosscheck-meta', text: 'Check the Decided heading and IDs in the note before settling this challenge.' });
        return;
      }
      const actions = this.body.createDiv({ cls: 'crosscheck-actions' });
      if (proposal.noDecision) {
        words.createDiv({ cls: 'crosscheck-meta', text: 'This decision is no longer standing.' });
        button(actions, { once: true, text: 'Dismiss', action: 'dismiss', run: () => { void this.settle({ accept: false }); } });
      } else if (kind === 'challenge') {
        button(actions, { once: true, text: 'Keep', key: 'k', action: 'keep', run: () => { void this.answer('keep'); } });
        button(actions, { once: true, text: 'Reopen', key: 'o', action: 'reopen', run: () => { void this.answer('reopen'); } });
      } else {
        button(actions, { once: true, text: 'Accept', key: 'a', action: 'accept', cls: 'crosscheck-main', run: () => { void this.settle({ accept: true }); } });
        button(actions, { once: true, text: 'Edit', key: 'e', action: 'edit', run: () => this.edit() });
        button(actions, { once: true, text: 'Reject', key: 'r', action: 'reject', run: () => { void this.settle({ accept: false }); } });
      }
    });
  }

  private key(event: KeyboardEvent) {
    if (!plainKey(event) || this.proposal?.state !== 'pending' || this.editing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const action = { a: 'accept', e: 'edit', r: 'reject', k: 'keep', o: 'reopen' }[event.key.toLowerCase()];
    if (step) {
      const rows = this.el.closest('.crosscheck-thread')!.findAll('.crosscheck-proposal[data-state="pending"]');
      rows[rows.indexOf(this.el) + step]?.focus();
    } else {
      const target = action && this.body.find(`[data-action="${action}"]`);
      if (!target) return;
      target.click();
    }
    event.preventDefault();
  }

  private edit() {
    this.editing = this.proposal;
    this.editedAbout = this.about;
    fill(this.body, 'editing', () => {
      const input = this.input = this.body.createEl('textarea', { cls: 'crosscheck-edit', text: this.proposal!.text, attr: { rows: '2' } });
      named(input, 'Your wording');
      savedAs(input, text => noteLine(oneLine(text)));
      const accept = () => { void this.settle({ accept: true, text: oneLine(input.value) }); };
      const cancel = () => { this.editing = undefined; this.error.hide(); this.show(); this.focus(); };
      const actions = this.body.createDiv({ cls: 'crosscheck-actions' });
      button(actions, { once: true, text: 'Accept this wording', key: 'Enter', keyName: '↵', cls: 'crosscheck-main', run: accept });
      button(actions, { once: true, text: 'Cancel', key: 'Escape', keyName: 'Esc', run: cancel });
      input.addEventListener('keydown', event => {
        if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Enter') accept(); else cancel();
      });
      input.focus();
      input.select();
    });
  }

  private settle(choice: { accept: true; text?: string } | { accept: false }) {
    if (!this.editsThis) return this.failed(REPLACED);
    if ('text' in choice && !choice.text) return this.failed('Write something first, or cancel.');
    const { id, text, noDecision } = this.editing ?? this.proposal!, { about } = this;
    const said = noDecision ? 'Closed.' : choice.accept ? 'Accepted.' : 'Rejected.';
    return this.act(() => this.host.store.settle(this.host.path, id, choice, text, about), said);
  }

  private answer(answer: 'keep' | 'reopen') {
    const { id, text, target } = this.proposal!, { about } = this;
    return this.act(() => answerChallenge(this.host, { proposal: id, text }, answer, about, target));
  }

  private async act(run: () => Promise<{ ok: boolean; message?: string }>, said?: string) {
    if (this.busy) return;
    this.busy = true;
    this.error.hide();
    const { typed } = this, result = await run();
    this.busy = false;
    if (!result.ok) {
      this.failed(result.message ?? '');
      if (!this.editing || !this.el.isConnected) keepWords(typed, result.message ?? '');
      return;
    }
    // The page may be redrawn only after this, and wording that was used is not lost.
    this.editing = undefined;
    this.error.hide();
    if (said) this.host.say(said);
  }

  private failed(message: string) { this.error.setText(message); this.error.show(); }
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The field they were typed in is gone, and nobody should have to think of them twice. */
function keepWords(words: string, why: string) {
  if (!words) return;
  stay(() => {
    const text = createFragment(), box = text.createDiv({ cls: 'crosscheck-kept' });
    box.createDiv({ text: `Your wording was not used. ${why}` });
    box.createDiv({ cls: 'crosscheck-kept-words', text: words });
    button(box, { text: 'Copy your wording', run: () => { void box.win.navigator.clipboard.writeText(words); } });
    return text;
  });
}

function statusOf(turn: Turn, running: boolean, stopping: boolean): string {
  const by = turn.by;
  // Whatever else the note says about it can't be relied on.
  if (turn.missing) return MISSING;
  if (turn.damaged) return DAMAGED;
  if (turn.state === 'waiting') {
    if (running) return stopping ? `Stopping ${by}` : `Waiting for ${by}`;
    const until = turn.run && new Date(turn.run.until);
    return `${by} may be running on another computer.${until && !Number.isNaN(until.getTime()) ? ` It gives up at ${until.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : ''}`;
  }
  if (turn.state === 'answered' || turn.state === 'pasted') return '';
  const what = turn.state === 'failed' ? `No answer from ${by}.` : turn.state === 'stopped' ? `You stopped ${by}.` : 'Interrupted.';
  // The message for a stop only says the same again.
  return turn.message && turn.state !== 'stopped' && !what.startsWith(turn.message.replace(/\.$/, '')) ? `${what} ${turn.message}` : what;
}

/** Today needs only the time. */
function shortTime(at: string) {
  const [day, time] = at.split(' ');
  const now = new Date(), two = (n: number) => String(n).padStart(2, '0');
  return time && day === `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}` ? time : at;
}
