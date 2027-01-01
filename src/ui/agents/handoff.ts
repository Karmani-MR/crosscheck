import { markedText } from '../../hidden';
import { looksSecret } from '../composer';
import { Row, button, fill, list, named, plural } from '../dom';
import { avatar, faceOf } from './avatar';
import type { Desk } from './desk';
import { explainMarks } from './exact';
import { HELD, relabel } from './guard';
import { icon, live } from './progress';
import { Seen } from './seen';
import type { AgentRun, Handoff } from '../../app/agents-contract';

const HELD_BACK = 'Nothing was sent, because this had only just changed. Press the button again.';

/** The text of each note as it is in what goes out, in the order of the plan. */
function notesSent(text: string) {
  return [...text.matchAll(/^<note-([0-9a-f]{12}) id="[^"\n]*" name="[^\n]*" edit="(?:yes|no)">\n([\s\S]*?)\n<\/note-\1>$/gm)].map(m => m[2]!);
}

/**
 * A message from one agent to another that has not been sent: all of it, and one button that sends it. With "Let me
 * review the text before each send" on, the button first has him read the whole text.
 */
export class HandoffCard extends Row<Handoff> {
  readonly el = createEl('article', { cls: 'crosscheck-handoff', attr: { tabindex: '-1' } });
  private head = this.el.createDiv({ cls: 'crosscheck-handoff-head' });
  private body = this.el.createDiv();
  private problem = this.el.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
  private bar = this.el.createDiv({ cls: 'crosscheck-actions' });
  private send = button(this.bar, { text: 'Send', icon: 'send-horizontal', cls: 'crosscheck-main', action: 'send-handoff', run: () => this.press(), refused: () => this.held() });
  private again = button(this.bar, { text: 'Show the new text', action: 'renew-handoff', run: () => this.renew() });
  private drop = button(this.bar, { text: 'Don’t send', cls: 'crosscheck-quiet', action: 'cancel-handoff', run: () => {
    this.desk.agents.cancelHandoff(this.item.id);
    this.desk.say('Not sent.');
  } });
  /** After the buttons, so that its going away moves none of them. */
  private hint = this.bar.createSpan({ cls: 'crosscheck-faint' });
  private item!: Handoff;
  private busy = '';
  private failed = '';
  private all?: HTMLDetailsElement;
  /** With review on, every private line of the text that goes out has to have been on screen, on this card. */
  private seen = new Seen(() => this.label());
  private text = '';
  /** What the last press only warned about. It covers that one pending send. */
  private warned = '';

  constructor(private desk: Desk) {
    super();
    this.send.dataset.send = '';
    // The buttons stay at the bottom of what shows. What a press has to say stays with them, not under them.
    this.bar.prepend(this.problem);
    this.send.addEventListener(HELD, () => this.held());
    this.register(() => this.seen.stop());
  }

  draw(item: Handoff) {
    this.item = item;
    this.el.dataset.handoff = item.id;
    const view = this.desk.agents.get();
    fill(this.head, [item.fromAgent, item.toAgent], () => {
      avatar(this.head.createSpan(), faceOf(view, item.fromAgentId, item.fromAgent));
      icon(this.head, 'arrow-right');
      avatar(this.head.createSpan(), faceOf(view, item.to, item.toAgent));
      this.head.createEl('strong', { text: item.fromAgent + ' to ' + item.toAgent });
      this.head.createSpan({ cls: 'crosscheck-badge', text: 'Waiting for you', attr: { 'data-state': 'needs' } });
    });
    fill(this.body, [item.id, item.plan.text], () => this.drawPlan(item));
    const working = view.runs.filter(live);
    this.busy = working.some(r => r.agentId === item.to) ? item.toAgent + ' is working. Send when it is done.'
      : working.length >= view.most ? view.most + ' teammates are working. Send when one is done.' : '';
    this.label();
    this.send.toggle(!item.problem);
    this.send.disabled = !!this.busy;
    this.again.toggle(!!item.problem);
    const message = item.problem || this.failed || this.busy;
    this.problem.setText(message);
    this.problem.toggle(!!message);
  }

  private get reviews() { return !!this.desk.help?.store.get().settings.review; }

  private label() {
    const ready = !this.reviews || this.seen.done, { unread } = this.seen;
    relabel(this.send, ready ? 'Send to ' + this.item.toAgent : 'Check the text', ready ? 'send-handoff' : 'check-handoff', () => this.desk.hold());
    this.hint.setText('Scroll through the whole text to send.' + (unread ? ' ' + plural(unread, 'line') + ' not shown yet.' : ''));
    this.hint.toggle(!ready && !!this.all?.open && !this.item.problem);
  }

  /**
   * What one agent passes to the other is the message, unfolded: the question, the reply, each note and memory.
   * The fixed instructions and the IDs come with it in the whole text, one press away.
   */
  private drawPlan({ plan, from, to, toAgent, question }: Handoff) {
    const body = this.body, view = this.desk.agents.get(), ai = view.ais.find(it => it.id === view.agents.find(a => a.id === to)?.ai);
    const source = view.runs.find(r => r.id === from), reply = source?.reply;
    const passed = body.createDiv({ cls: 'crosscheck-bubble crosscheck-passed' });
    if (question) passed.createDiv({ cls: 'crosscheck-passed-question', text: markedText(question) });
    if (reply) passed.createDiv({ text: markedText(reply) });
    // The record of the run says when its reply was too long to keep whole. The card has to say it too.
    const cut = reply && /The reply had ([\d,]+) characters, so only its beginning was kept\./.exec(source.message);
    if (cut) body.createDiv({ cls: 'crosscheck-cut', text: 'The reply was cut. Only the first ' + reply.length.toLocaleString('en') + ' of ' + cut[1] + ' characters go to ' + toAgent + '.' });
    const sent = notesSent(plan.text);
    plan.files.forEach((file, i) => {
      const box = body.createDiv({ cls: 'crosscheck-passed-note' });
      box.createDiv({ cls: 'crosscheck-faint', text: 'Note: ' + markedText(file.path) + (file.edit ? ' (it can change this)' : ' (read only)') });
      if (sent.length === plan.files.length) box.createDiv({ cls: 'crosscheck-passed-text', text: markedText(sent[i]!), attr: { tabindex: '0' } });
    });
    if (plan.memories.length) {
      body.createDiv({ cls: 'crosscheck-faint', text: plural(plan.memories.length, 'memory', 'memories') + ' also sent:' });
      const ul = body.createEl('ul', { attr: { 'data-cc': 'agent-memories' } });
      for (const line of plan.memories) ul.createEl('li', { text: line.replace(/^-\s*/, '') });
    }
    const facts = body.createDiv({ cls: 'crosscheck-handoff-facts' });
    explainMarks(facts, plan);
    for (const note of plan.skipped) facts.createDiv({ text: 'Not sent: ' + note.path + '. ' + note.message });
    const edits = plan.files.filter(f => f.edit).map(f => markedText(f.path));
    const changes = [edits.length && 'change ' + list(edits), plan.folders.length && 'make new notes in ' + list(plan.folders.map(f => markedText(f)))].filter(Boolean);
    facts.createDiv({ text: (plan.files.length ? '' : 'No notes sent. ') + (plan.noChanges || (changes.length ? toAgent + ' may ' + changes.join(' and ') + '.' : 'It cannot make new notes.')) });
    const all = this.all = body.createEl('details', { cls: 'crosscheck-everything' });
    all.createEl('summary', { text: 'Show everything sent' });
    all.createDiv({ cls: 'crosscheck-faint', text: 'Word for word, with the fixed instructions, the role of ' + toAgent + ' and ID numbers. ' + [ai?.adds, ai?.where].filter(Boolean).join(' ') });
    const exact = all.createDiv({ cls: 'crosscheck-handoff-text', attr: { tabindex: '0', role: 'document' } });
    exact.setText(plan.invisible.length ? markedText(plan.text) : plan.text);
    named(exact, 'The exact text for ' + toAgent);
    // The notes could not be told apart: the whole text is open from the start.
    all.open = sent.length !== plan.files.length;
    // Another text is another thing to read.
    if (this.text !== plan.text) this.seen.reset();
    this.text = plan.text;
    this.seen.watch(exact);
    all.addEventListener('toggle', () => { this.label(); this.desk.hold(); });
  }

  private press() {
    const { plan, toAgent, problem } = this.item;
    if (problem || this.busy) return;
    if (this.failed === HELD_BACK) { this.failed = ''; this.problem.setText(''); this.problem.hide(); }
    if (this.reviews) {
      // As for a task: a press opens what goes out, or moves on to what was not shown yet. It cannot also send.
      const seen = this.seen.done;
      this.seen.look();
      if (!seen || !this.seen.done) { this.check(); return; }
    } else if (this.stops()) return;
    const done = this.desk.agents.run(plan);
    if (done.ok) this.forgetDraft();
    this.failed = done.ok ? '' : done.message;
    this.desk.say(done.ok ? 'Sent to ' + toAgent + '.' : done.message);
    this.desk.redraw();
    if (!done.ok) { this.problem.setText(done.message); this.problem.show(); this.desk.hold(); }
  }

  /** A press that sent nothing says so on the card, and it stays: a notice is soon gone. What already says why is left. */
  private held() {
    if (this.failed || this.item.problem || this.busy) return;
    this.failed = HELD_BACK;
    this.problem.setText(this.failed);
    this.problem.show();
    this.desk.hold();
  }

  private check() {
    this.all!.open = true;
    this.label();
    this.seen.next();
    this.desk.say(this.seen.done ? 'This is everything that will be sent. Press Send to ' + this.item.toAgent + ' to send it.'
      : 'Nothing was sent. Scroll through the whole text to the end, then press the button again.');
    this.desk.hold();
  }

  /** As in chat: with review off, one press still stops once for a likely password or characters that do not show. */
  private stops() {
    const { plan, question, toAgent } = this.item;
    const reasons = [looksSecret(question) && 'Your question looks like it holds a password or key.',
      plan.invisible.length && 'The text holds characters that do not show.'].filter(Boolean);
    const state = JSON.stringify([plan.text, question]), confirmed = this.warned === state;
    this.warned = '';
    if (!reasons.length || confirmed) { this.failed = ''; return false; }
    this.warned = state;
    this.failed = `Nothing was sent yet. ${reasons.join(' ')} Press Send to ${toAgent} again to send it.`;
    this.problem.setText(this.failed);
    this.problem.show();
    this.desk.say(this.failed);
    this.bar.scrollIntoView({ block: 'nearest' });
    // A second press right away is no answer to a sentence that just appeared.
    this.desk.hold();
    return true;
  }

  /**
   * What was typed under the reply is kept until it has gone out, so Don’t send loses nothing. A question or a
   * choice of notes that has changed since this text was made has not gone out, so it stays.
   */
  private forgetDraft() {
    const all = drafts.get(this.desk), { id, from, to, question, plan } = this.item;
    const draft = all?.get(from);
    if (draft?.to !== to) return;
    const sent = made.get(this.desk)?.get(id) ?? { question, notes: [...plan.files, ...plan.skipped].map(f => f.path) };
    if (draft.question.trim() === sent.question && draft.notes.size === sent.notes.length && sent.notes.every(n => draft.notes.has(n))) all!.delete(from);
  }

  private renew() {
    const { from, to, question, plan } = this.item;
    // The notes he chose go along again. A handoff made in another tab has only the ones its text names.
    const notes = made.get(this.desk)?.get(this.item.id)?.notes ?? [...plan.files, ...plan.skipped].map(f => f.path);
    // The new card is drawn during this call, so it is noted by what comes back.
    const again = this.desk.agents.handoff({ from, to, question: question || undefined, notes });
    if (again.ok) remember(this.desk, again.value, { question, notes });
    else { this.failed = again.message; this.problem.setText(again.message); this.problem.show(); this.desk.say(again.message); }
  }
}

interface Draft { to: string; question: string; notes: Set<string> }
/** Kept while the tab is open, so a redraw or a look elsewhere never loses a typed question. */
const drafts = new WeakMap<Desk, Map<string, Draft>>();
const NOTES = 50;
/** The question and notes that went into each handoff. */
const made = new WeakMap<Desk, Map<string, { question: string; notes: string[] }>>();
function remember(desk: Desk, id: string, what: { question: string; notes: string[] }) {
  made.set(desk, (made.get(desk) ?? new Map<string, { question: string; notes: string[] }>()).set(id, what));
}

/** Under a reply: choose who gets it. This only makes the card above; nothing is sent here. */
export function handoffForm(box: HTMLElement, desk: Desk, run: AgentRun, shown: (id: string) => void) {
  const others = desk.agents.get().agents.filter(a => a.id !== run.agentId && a.enabled && !a.problem);
  if (!others.length) return;
  const all = drafts.get(desk) ?? new Map<string, Draft>();
  drafts.set(desk, all);
  const draft = all.get(run.id) ?? { to: '', question: '', notes: new Set<string>() };
  all.set(run.id, draft);
  const to = box.createDiv({ cls: 'crosscheck-chips', attr: { role: 'group', 'aria-label': 'Pass the reply to' } });
  const question = box.createEl('input', { type: 'text', attr: { placeholder: 'Question for them (optional)', 'data-field': 'handoff-question' } });
  question.value = draft.question;
  named(question, 'Question to go with the reply');
  question.addEventListener('input', () => { draft.question = question.value; });
  const notes = box.createEl('details', { cls: 'crosscheck-handoff-notes' });
  notes.createEl('summary', { text: 'Include notes' });
  const rows = notes.createDiv({ cls: 'crosscheck-notes' });
  const error = box.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
  error.hide();
  const pick = (id: string) => {
    if (draft.to !== id) draft.notes.clear();
    draft.to = id;
    for (const chip of to.findAll('button')) chip.setAttr('aria-pressed', String(chip.dataset.agent === id));
    rows.empty();
    notes.toggle(!!id);
    for (const path of id ? desk.agents.notes(id).slice(0, NOTES) : []) {
      const row = rows.createEl('label', { cls: 'crosscheck-tick' });
      const tick = row.createEl('input', { type: 'checkbox' });
      tick.checked = draft.notes.has(path);
      tick.addEventListener('change', () => { if (tick.checked) draft.notes.add(path); else draft.notes.delete(path); });
      row.createSpan({ text: path });
    }
  };
  for (const agent of others) {
    const chip = button(to, { text: '', cls: 'crosscheck-chip', action: 'handoff-to', run: () => { pick(agent.id); error.hide(); } });
    avatar(chip.createSpan(), faceOf(desk.agents.get(), agent.id, agent.name));
    chip.createSpan({ text: agent.name });
    chip.dataset.agent = agent.id;
  }
  pick(others.some(a => a.id === draft.to) ? draft.to : others.length === 1 ? others[0]!.id : '');
  button(box, { text: 'Show what will be sent', cls: 'crosscheck-main', action: 'preview-handoff', run: () => {
    const show = (message: string) => { error.setText(message); error.show(); desk.say(message); };
    if (!draft.to) { show('Choose who gets it.'); return; }
    const what = { question: draft.question.trim(), notes: [...draft.notes] };
    const result = desk.agents.handoff({ from: run.id, to: draft.to, question: what.question || undefined, notes: what.notes });
    if (!result.ok) { show(result.message); return; }
    remember(desk, result.value, what);
    shown(result.value);
  } });
}
