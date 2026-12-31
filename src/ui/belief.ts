import { setIcon } from 'obsidian';
import type { Challenge, DecisionId, ItemId, Page, TurnId } from '../page/model';
import { Markdown, PagePart, Rows, button, fill, inFront, list, name, source } from './dom';
import type { Host } from './host';

interface ItemData {
  id: ItemId | null;
  text: string;
  quoted: boolean;
  line: number;
  state: string;
  from?: { turn: TurnId; by: string };
  challenges: (Challenge & { why: string })[];
  /** What became of it, such as the answer to a question. */
  outcome: string;
  restsOn: ItemId[];
  /** Challenged decisions it rests on, directly or through other items. */
  shaky: ItemId[];
  checkAgain: DecisionId[];
}

/** The goal and what is decided, open and next. */
export class Belief extends PagePart<Page> {
  readonly el = createDiv({ cls: 'crosscheck-belief' });
  private goal = this.el.createDiv({ cls: 'crosscheck-goal' });
  private goalText = this.addChild(new Markdown(this.host, this.goal));
  private more = button(this.el, { text: 'Show all of the goal', cls: 'crosscheck-quiet crosscheck-more', run: () => this.toggleGoal() });
  private groups = (['Decided', 'Open', 'Next'] as const).map(title => {
    const section = this.el.createEl('section', { cls: 'crosscheck-group' });
    section.createEl('h3', { cls: 'crosscheck-heading', text: title });
    const rows = section.createDiv();
    const empty = section.createDiv({ cls: 'crosscheck-empty' });
    return { title, empty, rows: this.addChild(new Rows<ItemData>(rows, (item, i) => item.id ?? `by-hand-${i}`, () => new ItemRow(this.host))) };
  });

  draw(page: Page) {
    this.goal.toggle(!!page.goal);
    this.el.toggleClass('has-no-goal', !page.goal);
    void this.goalText.set(page.goal, page.goalQuoted).then(() => this.measure());
    const items = describe(page);
    for (const { title, rows, empty } of this.groups) {
      rows.set(items[title]);
      empty.toggle(!items[title].length);
      empty.setText({ Decided: 'Nothing yet. Accepting a proposal puts it here.', Open: 'No open questions.', Next: 'No next steps.' }[title]);
    }
  }

  /** A page started from a note can have a very long goal. */
  measure() {
    if (this.goal.hasClass('is-open')) return;
    const cut = this.goal.scrollHeight > this.goal.clientHeight + 4;
    this.goal.toggleClass('is-cut', cut);
    this.more.toggle(cut);
  }

  private toggleGoal() {
    const open = !this.goal.hasClass('is-open');
    this.goal.toggleClass('is-open', open);
    this.more.setText(open ? 'Show less' : 'Show all of the goal');
  }
}

class ItemRow extends PagePart<ItemData> {
  readonly el = createDiv({ cls: 'crosscheck-item', attr: { tabindex: '-1' } });
  private id = this.el.createEl('button', { cls: 'crosscheck-id', attr: { type: 'button' } });
  private main = this.el.createDiv({ cls: 'crosscheck-item-main' });
  private text = this.addChild(new Markdown(this.host, this.main.createDiv({ cls: 'crosscheck-item-text' })));
  private outcome = this.main.createDiv({ cls: 'crosscheck-item-outcome' });
  private meta = this.main.createDiv({ cls: 'crosscheck-meta' });
  private notice = this.main.createDiv({ cls: 'crosscheck-notice' });
  private challenges = this.main.createDiv();
  private error = this.main.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
  private item?: ItemData;
  private busy = false;

  onload() {
    this.error.hide();
    this.id.addEventListener('click', () => this.host.store.openNote(this.host.path, this.item?.line));
    this.el.addEventListener('keydown', event => {
      const readable = this.item?.challenges.filter(c => !c.unread) ?? [], challenge = readable[0];
      if (!challenge || !plainKey(event) || !['k', 'o'].includes(event.key.toLowerCase())) return;
      event.preventDefault();
      const box = (event.target as HTMLElement).closest<HTMLElement>('[data-challenge]');
      // Nobody can answer what they cannot read.
      if (box && !readable.some(c => c.proposal === box.dataset.challenge)) return;
      void this.answer(readable.find(c => c.proposal === box?.dataset.challenge) ?? challenge, event.key.toLowerCase() === 'k' ? 'keep' : 'reopen');
    });
  }

  draw(item: ItemData) {
    this.item = item;
    const { host } = this, focused = this.el.contains(this.el.doc.activeElement);
    this.el.dataset.item = item.id ?? '';
    this.el.dataset.state = item.state;
    this.el.toggleAttribute('data-flagged', item.checkAgain.length > 0);
    this.el.toggleAttribute('data-shaky', item.shaky.length > 0);
    const label = item.id ? name(item.id) : '';
    fill(this.id, [label, item.state], () => {
      if (item.state === 'done') setIcon(this.id, 'check');
      else if (label) this.id.setText(label);
      else setIcon(this.id, 'pencil-line');
      this.id.setAttr('aria-label', label ? `Show ${label} in the note` : 'Written by hand. Show it in the note');
    });
    void this.text.set(item.text, item.quoted);
    this.outcome.toggle(!!item.outcome);
    this.outcome.setText(item.outcome);

    const meta = !item.checkAgain.length && !item.shaky.length && item.restsOn.length > 0;
    this.meta.toggle(!!item.from || meta);
    fill(this.meta, [item.from, meta && item.restsOn], () => {
      const { from } = item;
      if (from) button(this.meta, { text: `From ${from.by}`, cls: 'crosscheck-text', label: `From ${from.by}. Show that answer`, run: () => host.goTo(from.turn) });
      if (meta) this.meta.createSpan({ text: `Rests on ${list(item.restsOn.map(name))}` });
    });

    this.notice.toggle(!!item.checkAgain.length || !!item.shaky.length);
    fill(this.notice, [item.checkAgain, item.shaky], () => {
      if (item.checkAgain.length) {
        this.notice.createSpan({ text: `${list(item.checkAgain.map(name))} was reopened. Does this still hold?` });
        button(this.notice, { once: true, text: 'Still holds', action: 'still-holds', run: () => { void this.still(); } });
      } else if (item.shaky.length) this.notice.createSpan({ text: `Rests on ${list(item.shaky.map(name))}, which is challenged` });
    });

    fill(this.challenges, item.challenges, () => {
      for (const challenge of item.challenges) this.challenge(challenge);
    });
    // The button that was pressed may be gone, and focus would fall back to the top of the window. Another pane may be in front by now.
    if (focused && inFront(this.el) && this.el.doc.activeElement === this.el.doc.body) this.el.focus({ preventScroll: true });
  }

  private challenge(challenge: ItemData['challenges'][number]) {
    const box = this.challenges.createDiv({ cls: 'crosscheck-challenge', attr: { 'data-challenge': challenge.proposal } });
    const line = box.createDiv();
    line.createEl('strong', { text: `Challenged by ${challenge.by}` });
    if (challenge.unread) { box.createDiv({ cls: 'crosscheck-faint', text: challenge.why }); return; }
    box.createDiv({ cls: 'crosscheck-challenge-text', text: challenge.text });
    if (challenge.source) source(box, challenge.source);
    const actions = box.createDiv({ cls: 'crosscheck-actions' });
    button(actions, { once: true, text: 'Keep', key: 'k', action: 'keep', run: () => { void this.answer(challenge, 'keep'); } });
    button(actions, { once: true, text: 'Reopen', key: 'o', action: 'reopen', run: () => { void this.answer(challenge, 'reopen'); } });
  }

  private answer(challenge: Challenge, answer: 'keep' | 'reopen') {
    const { id, text } = this.item!;
    return this.act(() => answerChallenge(this.host, challenge, answer, text, id));
  }

  private async still() {
    const { id, text } = this.item!;
    if (id) await this.act(() => this.host.store.stillHolds(this.host.path, id, text), 'Marked as still holding.');
  }

  private async act(run: () => Promise<{ ok: boolean; message?: string }>, said?: string) {
    if (this.busy) return;
    this.busy = true;
    this.error.hide();
    const result = await run();
    this.busy = false;
    if (!result.ok) { this.error.setText(result.message ?? ''); this.error.show(); }
    else if (said) this.host.say(said);
  }
}

/** Used by the decision itself and by the answer that challenges it. */
export async function answerChallenge(host: Host, challenge: Pick<Challenge, 'proposal' | 'text'>, answer: 'keep' | 'reopen', about: string, item?: string | null) {
  const label = item ? name(item) : 'The decision';
  const result = await host.store.answerChallenge(host.path, challenge.proposal, answer, challenge.text, about);
  if (!result.ok) return result;
  if (answer === 'keep') host.say(`${label} is kept.`);
  else host.say(`${label} is open again.${result.value.flagged.length ? ` Look again at ${list(result.value.flagged.map(name))}.` : ''}`);
  return result;
}

/** A single letter on its own, not typed into a field. */
export function plainKey(event: KeyboardEvent) {
  const { tagName } = event.target as HTMLElement;
  return !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat && !event.isComposing && !/^(INPUT|TEXTAREA|SELECT)$/.test(tagName);
}

function describe(page: Page): Record<'Decided' | 'Open' | 'Next', ItemData[]> {
  const all = [...page.decisions, ...page.questions, ...page.next];
  const challenged = new Set(page.decisions.filter(d => d.state === 'challenged').map(d => d.id));
  const shaky = (start: (typeof all)[number]) => {
    const seen = new Set<ItemId>(), found: ItemId[] = [], queue = [...start.restsOn];
    for (let id = queue.shift(); id; id = queue.shift()) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (challenged.has(id as DecisionId)) found.push(id);
      queue.push(...all.find(item => item.id === id)?.restsOn ?? []);
    }
    return found;
  };
  const common = (item: (typeof all)[number]) => {
    const turn = page.turns.find(t => t.id === item.from);
    return {
      id: item.id, text: item.text, quoted: !!item.quoted, line: item.line, restsOn: item.restsOn, checkAgain: item.checkAgain, shaky: shaky(item),
      from: turn && { turn: turn.id, by: turn.by }, challenges: [], outcome: '',
    };
  };
  return {
    Decided: page.decisions.map(d => ({ ...common(d), state: d.state, challenges: d.challenges.map(c => ({ ...c, why: page.turns.find(t => t.id === c.turn)?.damaged ? 'The file with its wording was changed or is damaged.' : "Its wording hasn't arrived on this device yet." })), outcome: d.reopenedAs ? `Reopened as ${name(d.reopenedAs)}` : '' })),
    Open: page.questions.map(q => ({ ...common(q), state: q.state, outcome: q.answer ?? '' })),
    Next: page.next.map(n => ({ ...common(n), state: n.done ? 'done' : 'open' })),
  };
}
