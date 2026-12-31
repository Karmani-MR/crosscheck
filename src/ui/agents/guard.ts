import { Notice } from 'obsidian';

// As in chat, give the user time to read what just appeared under the pointer.
const READING = 700;
const REFUSED = 'That press did nothing, because this had only just changed. Look again before you press.';
const actions = 'button:is([data-action="approve"], [data-action="leave-out"], [data-action="undo"], [data-action="undo-run"], [data-action="run"], [data-action="send-handoff"], .crosscheck-history-action, .mod-cta)';

/** One gesture must belong to one button on one revision, even when a different tab settles a change. */
export class ActionGuard {
  private down?: HTMLButtonElement;
  private wake?: number;
  private readonly held = new Set<HTMLButtonElement>();

  private notice?: Notice;

  /** A press that meant something and did nothing is said on screen, and to `say`: it is never dropped without a word. */
  constructor(private root: HTMLElement, say?: (message: string) => void) {
    const action = (e: Event) => (e.target as Element).closest<HTMLButtonElement>(actions);
    const blocked = (button: HTMLButtonElement) => button.disabled || button.getAttribute('aria-disabled') === 'true';
    root.addEventListener('pointerdown', e => {
      const button = action(e);
      this.down = button && !blocked(button) ? button : undefined;
    }, true);
    root.addEventListener('pointercancel', () => { this.down = undefined; }, true);
    root.addEventListener('click', e => {
      const button = action(e), down = this.down;
      this.down = undefined;
      // Keyboard and screen-reader activation have no pointerdown. button() already ignores repeated Enter.
      if (button && (blocked(button) || e.detail > 1 || (e.detail === 1 && button !== down))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        // The rest of a double click is no press of its own, and saying anything about it would ask for one.
        if (e.detail > 1 || button.disabled) return;
        say?.(REFUSED);
        // It floats over the window, so it moves no button.
        this.notice?.hide();
        this.notice = new Notice(REFUSED, 4000);
      }
    }, true);
  }

  /** Runs `work`, and holds only if it moved, renamed or replaced a control, or `changed` says that what a press would do is different.
   * What an agent reports while it works changes neither, so it must not keep Run waiting. */
  steady(work: () => void, changed: () => boolean) {
    const before = this.seen();
    work();
    const after = this.seen(), other = changed();
    if (other || before.size !== after.size || [...after].some(([button, at]) => before.get(button) !== at)) this.hold();
  }

  /** Where each guarded control is on screen, and what it says. */
  private seen() {
    return new Map(this.root.findAll(actions).filter(button => button.isShown()).map(button => {
      const { x, y, width } = button.getBoundingClientRect();
      return [button, [Math.round(x), Math.round(y), Math.round(width), button.textContent].join()];
    }));
  }

  /** Every change of version, position or plan cancels a press in progress. Stop stays immediately available. */
  hold() {
    this.down = undefined;
    window.clearTimeout(this.wake);
    for (const button of this.root.findAll(actions) as HTMLButtonElement[]) {
      button.setAttr('aria-disabled', 'true');
      this.held.add(button);
    }
    // Also one that left the screen since an earlier hold: it must not stay held when it comes back.
    this.wake = window.setTimeout(() => {
      for (const button of this.held) button.removeAttribute('aria-disabled');
      this.held.clear();
    }, READING);
  }
}
