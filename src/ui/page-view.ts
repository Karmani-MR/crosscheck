import { ItemView, Keymap, type TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type { PageView, Store } from '../app/store';
import { plain } from '../page/markdown';
import type { ProposalId } from '../page/model';
import type { Actions } from './actions';
import { Belief } from './belief';
import { drawChallengeLine } from './challenge-line';
import { Composer, type Draft, type Drafts } from './composer';
import { button, fill, name, plural } from './dom';
import { ICON, type Host } from './host';
import { drawOrphans } from './orphans';
import { drawStart } from './start';
import { Thread } from './thread';

export const PAGE_VIEW = 'crosscheck-page';

export class CrosscheckPageView extends ItemView {
  navigation = true;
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
  private header!: HTMLElement;
  private banner!: HTMLElement;
  private scroll!: HTMLElement;
  private away!: HTMLElement;
  private live!: HTMLElement;
  private start!: HTMLElement;
  /** Challenges already on the page when it was opened are not news. */
  private seen?: Set<ProposalId>;
  private line?: { svg: SVGElement; row: HTMLElement; from: HTMLElement; to: HTMLElement; at: string };
  private arrived: { proposal: ProposalId; decision: string } | null = null;
  /** True while the reader is at the end of the thread, so new text may follow. */
  private following = false;
  /** Where `follow` last put the thread, and how large everything was then. */
  private placed = { top: -1, size: '' };
  private offscreen?: IntersectionObserver;

  constructor(leaf: WorkspaceLeaf, readonly store: Store, private actions: Actions, private drafts: Drafts) { super(leaf); }

  getViewType() { return PAGE_VIEW; }
  getIcon() { return ICON; }
  getDisplayText() { return plain(this.view?.page?.title ?? '') || this.path.split('/').pop()?.replace(/\.md$/, '') || 'Crosscheck'; }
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
    this.scroll = this.frame.createDiv({ cls: 'crosscheck-scroll' });
    this.away = button(this.frame, { text: 'Challenged', icon: 'arrow-up', cls: 'crosscheck-away', run: () => {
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
    this.show(this.path);
  }

  async onClose() { this.offscreen?.disconnect(); }

  onResize() {
    this.belief?.measure();
    this.checkLine();
    this.playArrival();
  }

  /** Obsidian focuses the view when its tab is chosen. */
  focusQuestion() { this.composer?.focus(); }
  openPreview() { void this.composer?.togglePreview(true); }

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
  private hostFor(path: string): Host {
    const here = (run: () => void) => { if (this.host === host) run(); };
    const host: Host = {
      app: this.app, store: this.store, path,
      say: message => here(() => this.live.setText(message)),
      goTo: id => here(() => this.goTo(id)),
      settled: id => here(() => this.settled(id)),
      askAgain: question => here(() => this.composer?.putBack(question)),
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
    this.arrived = null;
    this.dropLine();
    for (const part of [this.belief, this.thread, this.composer]) if (part) { this.removeChild(part); part.el.remove(); }
    this.belief = this.thread = this.composer = undefined;
    this.offscreen?.disconnect();
    this.away.hide();
    this.away.removeClass('is-arriving');
    this.live.empty();
    // Their buttons would act on the new page under the old one's name until it has loaded.
    this.header.hide();
    this.banner.hide();
    this.host = undefined;
    this.frame.toggle(!!path);
    this.start.toggle(!path);
    this.drawTitle();
    if (!path) { this.drawStartScreen(); return; }

    const draft: Draft = (file && this.drafts.get(file)) ?? { question: '' };
    if (file) this.drafts.set(file, draft);
    const host = this.host = this.hostFor(path);
    this.belief = this.addChild(new Belief(host));
    this.thread = this.addChild(new Thread(host));
    this.composer = this.addChild(new Composer(host, file, draft, () => this.enterStrip()));
    this.scroll.append(this.belief.el, this.thread.el);
    this.frame.append(this.composer.el);
    this.offscreen = new IntersectionObserver(() => this.drawAway());
    const grown = new ResizeObserver(() => { this.follow(); this.drawAway(); this.checkLine(); });
    for (const el of [this.belief.el, this.thread.el, this.thread.el.lastElementChild!, this.scroll]) grown.observe(el);
    this.thread.register(() => grown.disconnect());
    this.stopWatching = this.store.watch(path, view => this.update(view));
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
    if (first) this.following = this.isWide();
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

  private drawHeader({ page, status }: PageView) {
    this.header.toggle(status !== 'missing');
    fill(this.header, [page?.title, page?.sample, status, this.path], () => {
      const title = this.header.createDiv({ cls: 'crosscheck-title' });
      title.createEl('h2', { text: this.getDisplayText() });
      if (page?.sample) title.createSpan({ cls: 'crosscheck-sample', text: 'Sample' });
      const tools = this.header.createDiv({ cls: 'crosscheck-tools' });
      button(tools, { text: 'Open note', icon: 'file-text', cls: 'crosscheck-quiet', run: () => this.store.openNote(this.path) });
      button(tools, { text: '', icon: 'copy', cls: 'crosscheck-quiet', label: 'Copy page for any AI', run: () => this.actions.copy(this.path) });
      button(tools, { text: '', icon: 'clipboard-paste', cls: 'crosscheck-quiet', label: 'Paste a chat', run: () => this.actions.paste(this.path) });
      if (page?.sample) this.header.createDiv({ cls: 'crosscheck-sample-note', text: 'The shop and both answers are made up. No AI was asked.' });
    });
  }

  private drawBanner({ status, why }: PageView) {
    // The page may be gone, or hold other work by now.
    const orphans = this.store.get().orphans.filter(run => run.path === this.path);
    this.banner.toggle(status === 'missing' || status === 'unreadable' || orphans.length > 0);
    fill(this.banner, [status, why, orphans], () => {
      if (status === 'missing') {
        this.banner.createEl('strong', { text: 'This note is gone' });
        this.banner.createDiv({ text: `${why} If you put it back, this page returns by itself.` });
        const actions = this.banner.createDiv({ cls: 'crosscheck-actions' });
        button(actions, { text: 'Show my pages', run: () => this.actions.openList() });
        button(actions, { text: 'New page', run: () => this.actions.newPage() });
      } else if (status === 'unreadable') {
        this.banner.createEl('strong', { text: 'This page cannot be read' });
        this.banner.createDiv({ text: why });
        this.banner.createDiv({ text: 'Fix it in the note and it will show here again. Until then nothing can be sent or added. What you typed stays here.' });
        button(this.banner.createDiv({ cls: 'crosscheck-actions' }), { text: 'Open note', cls: 'crosscheck-main', run: () => this.store.openNote(this.path) });
      }
      drawOrphans(this.banner, orphans, this.store);
    });
  }

  private drawStartScreen() { drawStart(this.start, this.store, this.actions); }

  /** Says what a sighted user would notice. */
  private announce(before: PageView | undefined, { page, run }: PageView) {
    if (!before?.run || run || !page) return;
    const turn = page.turns.find(t => t.id === before.run!.turn);
    if (!turn) return;
    const challenge = turn.proposals.find(p => p.kind === 'challenge');
    const by = plain(turn.by);
    const words = turn.damaged ? "This turn was changed by hand and can't be read safely."
      : { answered: `${by} answered.`, failed: `No answer from ${by}. ${turn.message ?? ''}`, stopped: `${by} was stopped.`, interrupted: 'Interrupted.', waiting: '', pasted: '' }[turn.state];
    this.host?.say(`${words}${challenge?.target ? ` It challenges ${name(challenge.target)}.` : ''}${turn.proposals.length ? ` ${plural(turn.proposals.length, 'change')} to settle. Press Escape in the question field to reach them.` : ''}`);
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
    if (!this.view?.page) { this.away.hide(); return; }
    const last = this.frame.findAll('.crosscheck-proposal[data-state="pending"]').at(-1);
    this.composer?.wayInEl.toggleClass('is-below', !!last && last.getBoundingClientRect().bottom > this.scroller().getBoundingClientRect().bottom + 1);
    const hidden = this.frame.findAll('.crosscheck-item[data-state="challenged"]').filter(el => !this.inSight(el));
    this.away.toggle(hidden.length > 0);
    const id = hidden[0]?.dataset.item;
    if (!id) return;
    this.away.dataset.target = id;
    this.away.find('span:last-child').setText(`${name(id)} is challenged`);
  }

  /** Waits for the view to be visible if it is behind another tab, and for the text to stop moving. */
  private playArrival() {
    if (!this.arrived || !this.contentEl.isShown()) return;
    const { proposal, decision } = this.arrived, { win } = this.contentEl, { host } = this;
    this.arrived = null;
    this.dropLine();
    // The decision turns amber when the line reaches it, not before.
    this.find(`[data-item="${decision}"]`)?.addClass('is-awaited');
    let before = '', still = 0, tries = 0;
    const look = () => {
      // Another page can have the same IDs.
      if (this.host !== host) return;
      const row = this.find(`[data-proposal="${proposal}"][data-state="pending"]`), item = this.find(`[data-item="${decision}"]`);
      if (!row || !item || !this.composer) { item?.removeClass('is-awaited'); return; }
      const now = whereabouts(row, item);
      still = now === before ? still + 1 : 0;
      before = now;
      if (still < 3 && ++tries < 25) { win.setTimeout(look, 40); return; }
      this.drawAway();
      const from = this.inSight(row) ? row : this.composer.wayInEl, to = this.inSight(item) ? item : this.away;
      item.removeClass('is-awaited');
      to.addClass('is-arriving');
      win.setTimeout(() => to.removeClass('is-arriving'), 2500);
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

const sizeOf = (el: HTMLElement) => `${el.scrollHeight} ${el.clientHeight}`;
const whereabouts = (...els: HTMLElement[]) => els.map(el => { const { left, top, width } = el.getBoundingClientRect(); return `${Math.round(left)} ${Math.round(top)} ${Math.round(width)}`; }).join(', ');
