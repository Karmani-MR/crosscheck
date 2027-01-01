import { Notice } from 'obsidian';
import { REFUSED } from '../dom';

/** Sent to a button whose press was refused, so that what it belongs to can say so where it stays. */
export const HELD = 'crosscheck-held';

// As in chat, give the user time to read what just appeared under the pointer.
const READING = 700;
const actions = 'button:is([data-action="approve"], [data-action="leave-out"], [data-action="undo"], [data-action="undo-run"], [data-action="run"], [data-action="check-run"], [data-action="send-handoff"], [data-action="check-handoff"], .crosscheck-history-action, .mod-cta)';

/**
 * A button that only shows the text says so in its action too: one that is `ready` runs or sends.
 * A button that comes to say something else is a new button: held like one, so a press meant for what it said
 * before does nothing. Also when nothing was pressed to change it, as after a resize or a scroll.
 */
export function relabel(button: HTMLButtonElement, text: string, action: string, hold: () => void) {
  button.dataset.action = action;
  const words = button.lastElementChild!;
  if (words.textContent === text) return;
  words.setText(text);
  hold();
}

/** One gesture must belong to one button on one revision, even when a different tab settles a change. */
export class ActionGuard {
  private down?: HTMLButtonElement;
  /** Enter or Space still down. A held Space presses at the release, long after what it was pressed for may have gone. */
  private key?: { button: HTMLButtonElement; good: boolean };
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
    root.addEventListener('keydown', e => {
      const button = action(e);
      if (button && (e.key === 'Enter' || e.key === ' ') && !e.repeat) this.key = { button, good: !blocked(button) };
    }, true);
    root.addEventListener('focusout', () => { this.key = undefined; }, true);
    root.addEventListener('click', e => {
      const button = action(e), down = this.down, key = e.detail ? undefined : this.key;
      this.down = this.key = undefined;
      // Keyboard and screen-reader activation have no pointerdown. button() already ignores repeated Enter.
      if (button && (blocked(button) || e.detail > 1 || (e.detail === 1 && button !== down) || (key?.button === button && !key.good))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        // The rest of a double click is no press of its own, and saying anything about it would ask for one.
        if (e.detail > 1 || button.disabled) return;
        say?.(REFUSED);
        button.dispatchEvent(new CustomEvent(HELD));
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
    if (this.key) this.key.good = false;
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
