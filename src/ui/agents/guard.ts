// As in chat, give the user time to read what just appeared under the pointer.
const READING = 700;
const actions = 'button:is([data-action="approve"], [data-action="leave-out"], [data-action="undo"], [data-action="undo-run"], [data-action="run"], .crosscheck-history-action, .mod-cta)';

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
