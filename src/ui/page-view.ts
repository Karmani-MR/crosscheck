import { ItemView, Keymap, type TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type { PageView, Store } from '../app/store';
import type { Page, ProposalId, Turn } from '../page/model';
import { titleOf } from '../page/title';
import type { Actions } from './actions';
import { Belief } from './belief';
import { drawChallengeLine } from './challenge-line';
import { Composer, type Draft, type Drafts } from './composer';
import { button, fill, name, plural } from './dom';
import { ICON, type Host } from './host';
import type { Voice } from '../voice/voice';
import { drawOrphans } from './orphans';
import { spokenLines } from './spoken';
import { drawStart } from './start';
import { toolButtons } from './tools';
import { DAMAGED, MISSING, NO_VOICE, Thread } from './thread';

export const PAGE_VIEW = 'crosscheck-page';

export class CrosscheckPageView extends ItemView {
  navigation = true;
  /** True beside a note: only the conversation, always in one column. */
  protected panel = false;
  path = '';
  /** The note behind `path`. A new note under the same name is another page. */
  private file: TFile | null = null;
  private view?: PageView;
  /** Belongs to the page now shown. */
  private host?: Host;
  private stopWatching?: () => void;
  private belief?: Belief;
  private thread?: Thread;
  private composer?: Composer;
  private frame!: HTMLElement;
  protected header!: HTMLElement;
  private banner!: HTMLElement;
  private scroll!: HTMLElement;
  private awayRow!: HTMLElement;
  private away!: HTMLElement;
  private live!: HTMLElement;
  private start!: HTMLElement;
  /** Challenges already on the page when it was opened are not news. */
  private seen?: Set<ProposalId>;
  private line?: { svg: SVGElement; row: HTMLElement; from: HTMLElement; to: HTMLElement; at: string };
  private arrived: { proposal: ProposalId; decision: string } | null = null;
  /** The one that waits for its line. */
  private arriving: typeof this.arrived = null;
  /** True while the reader is at the end of the thread, so new text may follow. */
  private following = false;
  /** Where `follow` last put the thread, and how large everything was then. */
  private placed = { top: -1, size: '' };
  private offscreen?: IntersectionObserver;
  private grown?: ResizeObserver;

  constructor(leaf: WorkspaceLeaf, readonly store: Store, protected actions: Actions, private drafts: Drafts, protected voice: Voice) { super(leaf); }

  getViewType() { return PAGE_VIEW; }
  getIcon() { return ICON; }
  getDisplayText() { return this.title(); }
  protected title() { return titleOf(this.view?.page, this.path.split('/').pop()?.replace(/\.md$/, '') || 'Crosscheck'); }
  get readable() { return this.view?.status === 'ready'; }
  getState() { return { ...super.getState(), path: this.path }; }
  async setState(state: unknown, result: ViewStateResult) {
    await super.setState(state, result);
    const path = (state as { path?: unknown } | null)?.path;
    this.show(typeof path === 'string' ? path : '');
  }

  async onOpen() {
    const root = this.contentEl;
    root.addClass('crosscheck-view');
    this.start = root.createDiv({ cls: 'crosscheck-start' });
    this.frame = root.createDiv({ cls: 'crosscheck-frame' });
    this.header = this.frame.createDiv({ cls: 'crosscheck-header' });
    this.banner = this.frame.createDiv({ cls: 'crosscheck-banner' });
    this.awayRow = this.frame.createDiv({ cls: 'crosscheck-away-row' });
    this.scroll = this.frame.createDiv({ cls: 'crosscheck-scroll' });
    this.away = button(this.awayRow, { text: 'Challenged', icon: 'arrow-up', cls: 'crosscheck-away', run: () => {
      const id = this.away.dataset.target;
      if (id) this.goTo(id);
    } });
    this.live = root.createDiv({ cls: 'crosscheck-live', attr: { 'aria-live': 'polite' } });
    this.register(this.store.subscribe(() => { if (!this.path) this.drawStartScreen(); else if (this.view) this.drawBanner(this.view); }));
    this.register(() => this.stopWatching?.());

    // Links in the goal and items do nothing in a custom view unless it opens them.
    const follow = (event: MouseEvent) => {
      const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a.internal-link');
      if (!link || (event.type === 'auxclick' && event.button !== 1)) return;
      event.preventDefault();
      void this.app.workspace.openLinkText(link.dataset.href ?? link.getAttr('href') ?? '', this.path, Keymap.isModEvent(event) || 'tab');
    };
    this.registerDomEvent(root, 'click', follow);
    this.registerDomEvent(root, 'auxclick', follow);
    this.registerDomEvent(this.frame, 'keydown', event => {
      if (event.key !== 'Escape' || !(event.target as HTMLElement).closest('.crosscheck-proposal')) return;
      event.preventDefault();
      event.stopPropagation();
      this.focusQuestion();
    });

    // `scroll` events do not bubble, and which element scrolls depends on the width.
    this.registerDomEvent(this.frame, 'scroll', () => {
      const el = this.scroller();
      this.drawAway();
      this.checkLine();
      // Our own scrolling, or the browser's when something grows or shrinks, is not the reader moving away.
      if (this.following && (Math.abs(el.scrollTop - this.placed.top) < 2 || sizeOf(el) !== this.placed.size)) return;
      this.following = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    }, { capture: true });
    this.register(root.onWindowMigrated(() => {
      if (!this.belief) return;
      this.observe();
      // Its timers stayed behind in the other window.
      this.arrived ??= this.arriving;
      this.playArrival();
    }));
    this.registerEvent(this.app.workspace.on('layout-change', () => this.clearStatusBar()));
    this.show(this.path);
  }

  async onClose() { this.offscreen?.disconnect(); this.grown?.disconnect(); }

  onResize() {
    this.clearStatusBar();
    this.belief?.measure();
    this.checkLine();
    this.playArrival();
  }

  /** Obsidian focuses the view when its tab is chosen. */
  focusQuestion() { this.composer?.focus(); }
  openPreview() { void this.composer?.togglePreview(true); }

  protected shows(id: string) { return !!this.find(`[data-item="${id}"], [data-turn="${id}"]`)?.isShown(); }

  goTo(id: string) {
    const el = this.find(`[data-item="${id}"], [data-turn="${id}"]`);
    el?.scrollIntoView({ block: el.dataset.turn ? 'start' : 'center' });
    el?.focus({ preventScroll: true });
  }

  enterStrip() {
    const rows = this.frame.findAll('.crosscheck-proposal[data-state="pending"]');
    const turn = rows.at(-1)?.closest('.crosscheck-turn');
    const row = rows.find(row => row.closest('.crosscheck-turn') === turn);
    if (!row) return;
    row.focus({ preventScroll: true });
    // All of the changes if they fit, and always the one that has the focus.
    row.parentElement!.scrollIntoView({ block: 'nearest' });
    row.scrollIntoView({ block: 'nearest' });
  }

  settled(id: ProposalId) {
    const row = this.find(`[data-proposal="${id}"]`);
    const others = row?.closest<HTMLElement>('.crosscheck-turn')?.findAll('.crosscheck-proposal[data-state="pending"]').filter(el => el !== row);
    if (others?.length) others[0]!.focus();
    else this.focusQuestion();
  }

  /** For the parts of one page. Once the tab shows another, whatever they were waiting for must not speak, scroll or move focus there. */
  private hostFor(path: string, file: TFile | null): Host {
    const here = (run: () => void) => { if (this.host === host) run(); };
    const { voice } = this;
    const host: Host = {
      app: this.app, store: this.store, voice, path, file,
      say: message => here(() => this.live.setText(message)),
      goTo: id => here(() => this.goTo(id)),
      settled: id => here(() => this.settled(id)),
      holdStill: change => here(() => this.holdStill(change)),
      askAgain: question => here(() => this.composer?.putBack(question)),
      read: turn => voice.speaker.read({ file, turn: turn.id }, aloud(turn), () => this.host === host && this.contentEl.isShown()),
      isReading: turn => { const now = voice.speaker.now as { file: unknown; turn: string } | undefined; return !!now && now.file === file && (!turn || now.turn === turn); },
    };
    return host;
  }

  private find(selector: string) { return this.frame.querySelector<HTMLElement>(selector); }

  private show(path: string) {
    if (!this.frame) { this.path = path; return; }
    const file = path ? this.app.vault.getFileByPath(path) : null;
    if (path && path === this.path && file === this.file && this.stopWatching) return;
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.path = path;
    this.file = file;
    this.view = undefined;
    this.seen = undefined;
    this.arrived = this.arriving = null;
    this.dropLine();
    for (const part of [this.belief, this.thread, this.composer]) if (part) { this.removeChild(part); part.el.remove(); }
    this.belief = this.thread = this.composer = undefined;
    this.offscreen?.disconnect();
    this.grown?.disconnect();
    this.awayRow.hide();
    this.away.removeClass('is-arriving');
    this.live.empty();
    // Their buttons would act on the new page under the old one's name until it has loaded.
    this.header.hide();
    this.banner.hide();
    this.host = undefined;
    this.frame.toggle(!!path);
    this.start.toggle(!path);
    this.drawTitle();
    this.actions.tabs.trigger('moved');
    if (!path) { this.drawStartScreen(); return; }

    const draft: Draft = (file && this.drafts.get(file)) ?? { question: '' };
    if (file) this.drafts.set(file, draft);
    const host = this.host = this.hostFor(path, file);
    this.belief = this.addChild(new Belief(host));
    this.thread = this.addChild(new Thread(host));
    this.composer = this.addChild(new Composer(host, file, draft, () => this.enterStrip()));
    this.scroll.append(this.belief.el, this.thread.el);
    this.frame.append(this.composer.el);
    this.observe();
    this.stopWatching = this.store.watch(path, view => this.update(view));
  }

  /** Obsidian's status bar floats over the bottom right corner. The composer stands clear of it where the two would meet. */
  private clearStatusBar() {
    if (!this.composer) return;
    const bar = this.contentEl.doc.querySelector<HTMLElement>('.status-bar')?.getBoundingClientRect();
    // The frame and the sides of the composer stay put when the composer moves up, so this cannot swing back and forth.
    const frame = this.frame.getBoundingClientRect(), card = this.composer.el.getBoundingClientRect();
    const under = bar && bar.height && card.width && bar.left < card.right && bar.right > card.left ? Math.max(0, frame.bottom - bar.top) : 0;
    this.frame.style.setProperty('--crosscheck-under', `${Math.ceil(under)}px`);
  }

  /** Observers only work in the window they were made in. */
  private observe() {
    const win = this.contentEl.win as Window & typeof globalThis;
    this.offscreen?.disconnect();
    this.grown?.disconnect();
    this.offscreen = new win.IntersectionObserver(() => this.drawAway());
    this.grown = new win.ResizeObserver(() => { this.clearStatusBar(); this.follow(); this.drawAway(); this.checkLine(); });
    for (const el of [this.belief!.el, this.thread!.el, this.thread!.el.lastElementChild!, this.scroll]) this.grown.observe(el);
    this.watchChallenges();
  }

  private update(view: PageView) {
    const file = this.app.vault.getFileByPath(view.path);
    // Nothing typed or opened here belongs to a new note under the old name.
    if (file && file !== this.file) { this.show(view.path); return; }
    const before = this.view, first = !before?.page && !!view.page;
    if (view.path !== this.path) {
      this.path = view.path;
      if (this.host) this.host.path = view.path;
      this.app.workspace.requestSaveLayout();
    }
    this.view = view;
    this.frame.dataset.status = view.status;
    if (view.status === 'loading') return;

    this.drawHeader(view);
    this.drawBanner(view);
    this.scroll.toggle(!!view.page);
    this.composer?.el.toggle(view.status !== 'missing');
    if (view.page) {
      const { page } = view;
      this.frame.toggleClass('is-plain', isPlain(page));
      this.belief!.draw(page);
      this.thread!.draw(view);
      this.watchChallenges();
      const last = page.turns.at(-1)?.proposals.filter(p => p.state === 'pending') ?? [];
      const challenges = last.filter(p => p.kind === 'challenge');
      this.composer!.setWayIn(last.length - challenges.length, challenges.length);
      this.announce(before, view);

      const known = this.seen ?? new Set(page.turns.flatMap(t => t.proposals.map(p => p.id)));
      const fresh = challenges.find(p => !known.has(p.id));
      page.turns.forEach(t => t.proposals.forEach(p => known.add(p.id)));
      this.seen = known;
      if (fresh?.target) this.arrived = { proposal: fresh.id, decision: fresh.target };
    } else this.composer?.setWayIn(0, 0);
    this.composer?.set(view);

    // A narrow page starts at the top, with what is decided. A wide one has room to show the newest answer too.
    if (first) this.following = this.panel || this.isWide();
    if (view.run && view.run.turn !== before?.run?.turn) this.following = true;
    this.follow();
    this.checkLine();
    this.playArrival();
    this.drawTitle();
  }

  /** Not in the typings. Without these the tab and the bar above the page keep the old title. */
  private drawTitle() {
    (this.leaf as { updateHeader?(): void }).updateHeader?.();
    (this as { titleEl?: HTMLElement }).titleEl?.setText(this.getDisplayText());
  }

  protected drawHeader({ page, status }: PageView) {
    this.header.toggle(status !== 'missing');
    // The two made-up answers. Any later one is real.
    const added = (page?.turns.length ?? 0) > 2;
    fill(this.header, [page?.title, page?.sample, added, status, this.path], () => {
      const title = this.header.createDiv({ cls: 'crosscheck-title' });
      title.createEl('h2', { text: this.title() });
      if (page?.sample) title.createSpan({ cls: 'crosscheck-sample', text: 'Sample' });
      const tools = this.header.createDiv({ cls: 'crosscheck-tools' });
      button(tools, { text: 'Open note', icon: 'file-text', cls: 'crosscheck-quiet', run: () => this.store.openNote(this.path) });
      button(tools, { text: '', icon: 'copy', cls: 'crosscheck-quiet', label: 'Copy chat for any AI', run: event => this.actions.copy(this.path, event.currentTarget as HTMLElement) });
      button(tools, { text: '', icon: 'clipboard-paste', cls: 'crosscheck-quiet', label: 'Paste a chat', run: event => this.actions.paste(this.path, event.currentTarget as HTMLElement) });
      toolButtons(tools, this.app, this.store);
      if (page?.sample) this.header.createDiv({ cls: 'crosscheck-sample-note', text: added ? 'The shop and the first two answers are made up.' : 'The shop and both answers are made up. No AI was asked.' });
    });
  }

  private drawBanner({ status, why, page }: PageView) {
    // The page may be gone, or hold other work by now.
    const orphans = this.store.get().orphans.filter(run => run.path === this.path), problems = page?.problems ?? [];
    const refocus = this.banner.querySelector('[data-action="open-note"]:focus');
    this.banner.toggle(status === 'missing' || status === 'unreadable' || orphans.length > 0 || problems.length > 0);
    fill(this.banner, [status, why, orphans, problems], () => {
      if (status === 'missing') {
        this.banner.createEl('strong', { text: 'This note is gone' });
        this.banner.createDiv({ text: `${why} If you put it back, this chat returns by itself.` });
        const actions = this.banner.createDiv({ cls: 'crosscheck-actions' });
        button(actions, { text: 'Show my chats', run: () => this.actions.openList() });
        button(actions, { text: 'New chat', run: event => { void this.actions.newChat(event.currentTarget as HTMLElement); } });
      } else if (status === 'unreadable') {
        this.banner.createEl('strong', { text: 'This chat cannot be read' });
        this.banner.createDiv({ text: why });
        this.banner.createDiv({ text: 'Fix it in the note and it will show here again. Until then nothing can be sent or added. What you typed stays here.' });
        button(this.banner.createDiv({ cls: 'crosscheck-actions' }), { text: 'Open note', action: 'open-note', cls: 'crosscheck-main', run: () => this.store.openNote(this.path) });
      } else if (problems.length) {
        this.banner.createEl('strong', { text: 'Something in this note needs repair' });
        // The page itself must stay in sight. Mending these brings up the next ones.
        for (const problem of problems.slice(0, 4)) this.banner.createDiv({ cls: 'crosscheck-problem', text: problem });
        if (problems.length > 4) this.banner.createDiv({ cls: 'crosscheck-faint', text: `And ${problems.length - 4} more.` });
        button(this.banner.createDiv({ cls: 'crosscheck-actions' }), { text: 'Open note', action: 'open-note', run: () => this.store.openNote(this.path) });
      }
      drawOrphans(this.banner, orphans, this.store);
      if (refocus) this.banner.querySelector<HTMLElement>('[data-action="open-note"]')?.focus();
    });
  }

  private drawStartScreen() { drawStart(this.start, this.store, this.actions); }

  /** Says what a sighted user would notice. */
  private announce(before: PageView | undefined, { page, run }: PageView) {
    if (!before?.run || run || !page) return;
    const turn = page.turns.find(t => t.id === before.run!.turn);
    if (!turn) return;
    const challenge = turn.proposals.find(p => p.kind === 'challenge');
    const { by } = turn, words = turn.missing ? MISSING : turn.damaged ? DAMAGED
      : { answered: `${by} answered.`, failed: `No answer from ${by}. ${turn.message ?? ''}`, stopped: `${by} was stopped.`, interrupted: 'Interrupted.', waiting: '', pasted: '' }[turn.state];
    this.host?.say(`${words}${challenge?.target ? ` It challenges ${name(challenge.target)}.` : ''}${turn.proposals.length ? ` ${plural(turn.proposals.length, 'change')} to settle. Press Escape in the question field to reach them.` : ''}`);
    this.readAloud(turn);
  }

  /** A spoken question gets a spoken answer, once, from a view that can be seen. */
  private readAloud(turn: Turn) {
    const { voice, file, host } = this;
    if (!host || !file || voice.asked.get(file) !== turn.id || !this.contentEl.isShown()) return;
    voice.asked.delete(file);
    if (turn.state !== 'answered' || turn.missing || turn.damaged || this.store.get().settings.mute || voice.step !== 'idle') return;
    void host.read(turn).then(done => { if (!done) this.composer?.warn(NO_VOICE); });
  }

  // Scrolling

  private isWide() { return this.scroll.win.getComputedStyle(this.scroll).display === 'contents'; }
  private scroller() { return this.isWide() ? this.thread!.el : this.scroll; }

  /** Keeps the start of the newest turn in sight, but only if the reader was already at the end. */
  private follow() {
    if (!this.following || !this.thread) return;
    const scroller = this.scroller(), last = this.thread.el.findAll('.crosscheck-turn').at(-1);
    if (!last) return;
    const top = last.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = Math.max(scroller.scrollTop, Math.min(top - 12, scroller.scrollHeight - scroller.clientHeight));
    this.placed = { top: scroller.scrollTop, size: sizeOf(scroller) };
  }

  /** When the text gets shorter at its end, the browser would move everything down, and the second click of a double
   * click would then land on whatever arrived under the pointer. Empty room below keeps it all where it was. */
  private holdStill(change: () => void) {
    const scroller = this.scroller(), turns = this.thread!.el.lastElementChild as HTMLElement, from = scroller.scrollTop;
    this.following = false;
    turns.style.removeProperty('padding-bottom');
    change();
    if (from) {
      // Start with more than enough, then take away what is not needed.
      const room = from + scroller.clientHeight;
      turns.style.paddingBottom = `${room}px`;
      const spare = scroller.scrollHeight - scroller.clientHeight - from;
      turns.style.paddingBottom = `${Math.max(0, Math.ceil(room - spare))}px`;
    }
    scroller.scrollTop = from;
    this.placed = { top: scroller.scrollTop, size: sizeOf(scroller) };
  }

  // Challenges

  private watchChallenges() {
    this.offscreen?.disconnect();
    this.frame.findAll('.crosscheck-item[data-state="challenged"]').forEach(el => this.offscreen?.observe(el));
    this.drawAway();
  }

  private inSight(el: HTMLElement) {
    const a = el.getBoundingClientRect(), box = el.closest(this.isWide() ? '.crosscheck-belief, .crosscheck-thread' : '.crosscheck-scroll')!.getBoundingClientRect();
    return a.height > 0 && a.top + 20 < box.bottom && a.bottom - 20 > box.top;
  }

  /** A challenged decision that is scrolled out of sight stays one click away, and so do changes further down. */
  private drawAway() {
    if (!this.view?.page) { this.awayRow.hide(); return; }
    // Behind another tab nothing has a place, so nothing can be said about what is in sight.
    if (!this.contentEl.isShown()) return;
    const last = this.frame.findAll('.crosscheck-proposal[data-state="pending"]').at(-1);
    this.composer?.wayInEl.toggleClass('is-below', !!last && last.getBoundingClientRect().bottom > this.scroller().getBoundingClientRect().bottom + 1);
    // The panel has no decisions to go to.
    if (this.panel) { this.awayRow.hide(); return; }
    const hidden = this.frame.findAll('.crosscheck-item[data-state="challenged"]').filter(el => !this.inSight(el));
    const first = hidden[0], id = first?.dataset.item;
    if (id) {
      this.away.dataset.target = id;
      this.away.find('span:last-child').setText(`${name(id)} is challenged`);
    }
    this.showAway(!!id);
    this.away.toggleClass('is-below', !!first && first.getBoundingClientRect().top > this.away.getBoundingClientRect().top);
  }

  /** The button has a row of its own, so it covers nothing. What is being read stays where it is when the row comes or goes. */
  private showAway(shown: boolean) {
    if (this.awayRow.isShown() === shown) return;
    const el = this.isWide() ? this.belief!.el : this.scroll, from = el.scrollTop, top = el.getBoundingClientRect().top;
    this.awayRow.toggle(shown);
    // At the very top the text moves down instead, or its first line would be cut off.
    if (from) el.scrollTop = from + el.getBoundingClientRect().top - top;
  }

  /** Waits for the view to be visible if it is behind another tab, and for the text to stop moving. */
  private playArrival() {
    if (this.panel || !this.arrived || !this.contentEl.isShown()) return;
    const arrival = this.arriving = this.arrived, { proposal, decision } = arrival, { win } = this.contentEl;
    this.arrived = null;
    this.dropLine();
    // The decision turns amber when the line reaches it, not before.
    this.find(`[data-item="${decision}"]`)?.addClass('is-awaited');
    let before = '', still = 0, tries = 0;
    const look = () => {
      // Another page, a newer challenge or another window took over.
      if (this.arriving !== arrival) return;
      const row = this.find(`[data-proposal="${proposal}"][data-state="pending"]`), item = this.find(`[data-item="${decision}"]`);
      if (!row || !item || !this.composer) { this.arriving = null; item?.removeClass('is-awaited'); return; }
      const now = whereabouts(row, item);
      still = now === before ? still + 1 : 0;
      before = now;
      if (still < 3 && ++tries < 25) { win.setTimeout(look, 40); return; }
      this.arriving = null;
      this.drawAway();
      const from = this.inSight(row) ? row : this.composer.wayInEl, to = this.inSight(item) ? item : this.away;
      item.removeClass('is-awaited');
      to.addClass('is-arriving');
      window.setTimeout(() => to.removeClass('is-arriving'), 2500);
      const svg = drawChallengeLine(this.frame, from, to);
      this.line = svg && { svg, row, from, to, at: whereabouts(from, to) };
    };
    win.setTimeout(look, 40);
  }

  /** A line that no longer joins the two, or whose challenge is answered, would point at the wrong thing. */
  private checkLine() {
    const { line } = this;
    if (line && (line.row.dataset.state !== 'pending' || whereabouts(line.from, line.to) !== line.at)) this.dropLine();
  }
  private dropLine() { this.line?.svg.remove(); this.line = undefined; }
}

/** Only questions and answers so far. Empty headings beside them would look like a form to fill in. */
const isPlain = (page: Page) => !page.goal && ![page.decisions, page.questions, page.next].some(items => items.length) && !page.turns.some(turn => turn.proposals.length);

/** What is waiting to be settled is only counted. It is never accepted by voice. */
function aloud(turn: Turn): string[] {
  const lines = spokenLines(turn.reply), waiting = turn.proposals.filter(p => p.state === 'pending').length;
  if (waiting) lines.push(`${turn.by} proposes ${plural(waiting, 'change')}. You decide on the screen.`);
  return lines;
}

const sizeOf = (el: HTMLElement) => `${el.scrollHeight} ${el.clientHeight}`;
const whereabouts = (...els: HTMLElement[]) => els.map(el => { const { left, top, width } = el.getBoundingClientRect(); return `${Math.round(left)} ${Math.round(top)} ${Math.round(width)}`; }).join(', ');
