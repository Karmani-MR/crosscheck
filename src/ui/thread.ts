import { setIcon } from 'obsidian';
import type { PageView } from '../app/store';
import type { Page, Proposal, Turn } from '../page/model';
import { answerChallenge, plainKey } from './belief';
import { Markdown, PagePart, Rows, button, fill, list, name, named, plain, source } from './dom';
import type { Host } from './host';

interface TurnData { turn: Turn; running: boolean; stopping: boolean; page: Page }

export class Thread extends PagePart<PageView> {
  readonly el = createDiv({ cls: 'crosscheck-thread' });
  private empty = this.el.createDiv({ cls: 'crosscheck-empty', text: 'No questions yet. Ask one below.' });
  // The answers are history. What came out of them is above, so only the newest two start open.
  private turns = this.addChild(new Rows<TurnData>(this.el.createDiv({ cls: 'crosscheck-turns' }), data => data.turn.id, (_data, i, all) => new TurnRow(this.host, i >= all.length - 2)));

  draw({ page, run }: PageView) {
    if (!page) return;
    this.empty.toggle(!page.turns.length);
    this.turns.set(page.turns.map(turn => ({ turn, page, running: run?.turn === turn.id, stopping: run?.turn === turn.id && run.stopping })));
  }
}

class TurnRow extends PagePart<TurnData> {
  readonly el = createEl('article', { cls: 'crosscheck-turn', attr: { tabindex: '-1' } });
  private head = this.el.createEl('button', { cls: 'crosscheck-turn-head', attr: { type: 'button' } });
  private question = this.el.createDiv({ cls: 'crosscheck-question' });
  private questionText = this.addChild(new Markdown(this.host, this.question));
  private status = this.el.createDiv({ cls: 'crosscheck-status' });
  private reply = this.el.createDiv({ cls: 'crosscheck-reply' });
  private replyText = this.addChild(new Markdown(this.host, this.reply));
  private strip = this.el.createDiv({ cls: 'crosscheck-strip' });
  private proposals = this.addChild(new Rows<{ proposal: Proposal; page: Page }>(this.strip, p => p.proposal.id, () => new ProposalRow(this.host)));
  private data?: TurnData;

  constructor(host: Host, private open: boolean) { super(host); }

  onload() {
    this.head.addEventListener('click', () => { this.open = !this.open; if (this.data) this.draw(this.data); });
  }

  draw(data: TurnData) {
    this.data = data;
    const { turn, page, running, stopping } = data;
    this.el.dataset.turn = turn.id;
    this.el.dataset.state = turn.state;
    this.el.toggleClass('is-open', this.open);
    this.head.setAttr('aria-expanded', String(this.open));
    fill(this.head, [turn.by, turn.model, turn.at, turn.state === 'pasted'], () => {
      setIcon(this.head.createSpan({ cls: 'crosscheck-fold', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
      this.head.createSpan({ cls: 'crosscheck-by', text: turn.state === 'pasted' ? `Pasted from ${turn.by}` : turn.by });
      if (turn.model) this.head.createSpan({ cls: 'crosscheck-model', text: turn.model });
      this.head.createEl('time', { cls: 'crosscheck-time', text: shortTime(turn.at) });
    });
    this.question.toggle(!!turn.question);
    void this.questionText.set(turn.question);

    const words = statusOf(turn, running, stopping);
    this.status.toggle(!!words);
    fill(this.status, [words, turn.state], () => {
      if (!words) return;
      this.status.createDiv({ text: plain(words) });
      if (turn.question && turn.state !== 'waiting') {
        button(this.status, { text: 'Put the question back', label: 'Put the question back in the box below. Nothing is sent.', run: () => this.host.askAgain(turn.question) });
      }
      if (turn.reply && turn.state !== 'waiting') this.status.createDiv({ cls: 'crosscheck-faint', text: 'This part arrived before it ended:' });
    });

    // Drawing a long history costs time, so closed answers wait until they are opened.
    this.reply.toggle(this.open && !!turn.reply);
    if (this.open) void this.replyText.set(turn.reply);

    const shown = this.open ? turn.proposals : turn.proposals.filter(p => p.state === 'pending');
    this.strip.toggle(shown.length > 0);
    this.proposals.set(shown.map(proposal => ({ proposal, page })));
  }
}

const VERB = { decide: 'Decide', open: 'Open question', close: 'Answers', next: 'Next step', challenge: 'Challenges' };

class ProposalRow extends PagePart<{ proposal: Proposal; page: Page }> {
  readonly el = createDiv({ cls: 'crosscheck-proposal', attr: { role: 'group', tabindex: '-1' } });
  private body = this.el.createDiv({ cls: 'crosscheck-proposal-body' });
  private label = named(this.body, '');
  private error = this.el.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
  private proposal?: Proposal;
  private page?: Page;
  private busy = false;
  private editing = false;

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
      this.editing = false;
      if (this.el.contains(this.el.doc.activeElement)) this.host.settled(proposal.id);
    }
    this.proposal = proposal;
    this.page = page;
    this.el.dataset.proposal = proposal.id;
    this.el.dataset.state = proposal.state;
    this.el.dataset.kind = proposal.kind;
    // Someone's half-typed wording must survive an update.
    if (!this.editing) this.show();
  }

  /** Where the keyboard lands. The keys work anywhere inside. */
  focus() { this.el.focus(); }

  private show() {
    const proposal = this.proposal!, { kind, state, target, became } = proposal, text = plain(proposal.text);
    const about = (target && [...this.page!.decisions, ...this.page!.questions].find(item => item.id === target)?.text) ?? '';
    this.label.setText(`${VERB[kind]}${target ? ` ${name(target)}` : ''}: ${text}`);
    fill(this.body, [proposal, about], () => {
      const words = this.body.createDiv({ cls: 'crosscheck-proposal-words' });
      const head = words.createDiv({ cls: 'crosscheck-verb' });
      if (state === 'pending') head.createSpan({ text: VERB[kind] });
      else head.createSpan({ text: kind === 'challenge' ? (state === 'accepted' ? 'Reopened' : 'Kept') : state === 'accepted' ? 'Accepted' : 'Rejected' });
      const link = target ?? became;
      if (link) button(head, { text: name(link), cls: 'crosscheck-text', label: `Show ${name(link)}`, run: () => this.host.goTo(link) });
      if (about && state === 'pending') words.createDiv({ cls: 'crosscheck-about', text: plain(about) });
      words.createDiv({ cls: 'crosscheck-proposal-text', text });
      if (state !== 'pending') return;
      if (proposal.restsOn.length) words.createDiv({ cls: 'crosscheck-meta', text: `Rests on ${list(proposal.restsOn.map(name))}` });
      if (proposal.source) source(words, proposal.source);
      const actions = this.body.createDiv({ cls: 'crosscheck-actions' });
      if (kind === 'challenge') {
        button(actions, { text: 'Keep', key: 'k', action: 'keep', run: () => { void this.answer('keep'); } });
        button(actions, { text: 'Reopen', key: 'o', action: 'reopen', run: () => { void this.answer('reopen'); } });
      } else {
        button(actions, { text: 'Accept', key: 'a', action: 'accept', cls: 'crosscheck-main', run: () => { void this.settle({ accept: true }); } });
        button(actions, { text: 'Edit', key: 'e', action: 'edit', run: () => this.edit() });
        button(actions, { text: 'Reject', key: 'r', action: 'reject', run: () => { void this.settle({ accept: false }); } });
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
    this.editing = true;
    fill(this.body, 'editing', () => {
      const input = this.body.createEl('textarea', { cls: 'crosscheck-edit', text: plain(this.proposal!.text), attr: { rows: '2' } });
      named(input, 'Your wording');
      const accept = () => { void this.settle({ accept: true, text: input.value.replace(/\s+/g, ' ').trim() }); };
      const cancel = () => { this.editing = false; this.show(); this.focus(); };
      const actions = this.body.createDiv({ cls: 'crosscheck-actions' });
      button(actions, { text: 'Accept this wording', key: 'Enter', keyName: '↵', cls: 'crosscheck-main', run: accept });
      button(actions, { text: 'Cancel', key: 'Escape', keyName: 'Esc', run: cancel });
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
    if ('text' in choice && !choice.text) return this.failed('Write something first, or cancel.');
    return this.act(() => this.host.store.settle(this.host.path, this.proposal!.id, choice), choice.accept ? 'Accepted.' : 'Rejected.');
  }

  private answer(answer: 'keep' | 'reopen') {
    return this.act(() => answerChallenge(this.host, this.proposal!.id, answer, this.proposal!.target));
  }

  private async act(run: () => Promise<{ ok: boolean; message?: string }>, said?: string) {
    if (this.busy) return;
    this.busy = true;
    const result = await run();
    this.busy = false;
    if (!result.ok) this.failed(result.message ?? '');
    else { this.error.hide(); if (said) this.host.say(said); }
  }

  private failed(message: string) { this.error.setText(message); this.error.show(); }
}

function statusOf(turn: Turn, running: boolean, stopping: boolean): string {
  if (turn.state === 'waiting') {
    if (running) return stopping ? `Stopping ${turn.by}` : `Waiting for ${turn.by}`;
    const until = turn.run && new Date(turn.run.until);
    return `${turn.by} may be running on another computer.${until && !Number.isNaN(until.getTime()) ? ` It gives up at ${until.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : ''}`;
  }
  if (turn.state === 'answered' || turn.state === 'pasted') return '';
  const what = turn.state === 'failed' ? `No answer from ${turn.by}.` : turn.state === 'stopped' ? `You stopped ${turn.by}.` : 'Interrupted.';
  // The message for a stop only says the same again.
  return turn.message && turn.state !== 'stopped' && !what.startsWith(turn.message.replace(/\.$/, '')) ? `${what} ${turn.message}` : what;
}

/** Today needs only the time. */
function shortTime(at: string) {
  const [day, time] = at.split(' ');
  const now = new Date(), two = (n: number) => String(n).padStart(2, '0');
  return time && day === `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}` ? time : at;
}
