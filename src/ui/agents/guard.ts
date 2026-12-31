// As in chat, give the user time to read what just appeared under the pointer.
const READING = 700;
const actions = 'button:is([data-action="approve"], [data-action="leave-out"], [data-action="undo"], [data-action="undo-run"], [data-action="run"], [data-action="send-handoff"], .crosscheck-history-action, .mod-cta)';

/** One gesture must belong to one button on one revision, even when a different tab settles a change. */
export class ActionGuard {
  private down?: HTMLButtonElement;
  private wake?: number;

  constructor(private root: HTMLElement) {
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
    const buttons = this.root.findAll(actions);
    for (const button of buttons) button.setAttr('aria-disabled', 'true');
    this.wake = window.setTimeout(() => {
      for (const button of buttons) button.removeAttribute('aria-disabled');
    }, READING);
  }
}
