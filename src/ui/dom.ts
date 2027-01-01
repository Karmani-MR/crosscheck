import { Component, Notice, setIcon, type App, View } from 'obsidian';
import type { Host } from './host';
import { webAddress } from './read-text';
import { address, drawText } from './draw-text';

/** One entry in a list. `draw` may run at any time, so it must leave focus, selection and scrolling alone. */
export abstract class Row<T> extends Component {
  abstract readonly el: HTMLElement;
  abstract draw(value: T): void;
  /** Its entry left the page. Not called when the tab closes or moves on. */
  gone?(): void;
}

/** A row on an open page. The host is set here because fields in a subclass are built before its own constructor runs. */
export abstract class PagePart<T> extends Row<T> {
  constructor(protected readonly host: Host) { super(); }
}

/** Keeps one row per key. Rows that stay are updated in place, never rebuilt or moved without need. */
export class Rows<T> extends Component {
  private rows = new Map<string, Row<T>>();
  gone() { for (const row of this.rows.values()) row.gone?.(); }

  constructor(private parent: HTMLElement, private key: (value: T, index: number) => string, private make: (value: T, index: number, all: T[]) => Row<T>) { super(); }

  set(values: T[]) {
    const keys = values.map(this.key);
    for (const [key, row] of this.rows) {
      if (keys.includes(key)) continue;
      row.gone?.();
      this.removeChild(row);
      row.el.remove();
      this.rows.delete(key);
    }
    let place = this.parent.firstElementChild;
    values.forEach((value, i) => {
      const key = keys[i]!;
      let row = this.rows.get(key);
      if (!row) this.rows.set(key, row = this.addChild(this.make(value, i, values)));
      // Moving an element would take the focus out of it, so only move it when it is in the wrong place.
      if (row.el === place) place = place.nextElementSibling;
      else this.parent.insertBefore(row.el, place);
      row.draw(value);
    });
  }
}

const shown = new WeakMap<HTMLElement, string>();
/** Rebuilds the inside of an element only when what it shows has changed. */
export function fill(el: HTMLElement, value: unknown, build: () => void) {
  const now = JSON.stringify(value) ?? '';
  if (shown.get(el) === now) return;
  shown.set(el, now);
  el.empty();
  build();
}

/** Show exactly the words sent, including comments and link destinations. */
export class Markdown extends Component {
  private text = '';
  private quoted = false;
  constructor(private host: Host, private el: HTMLElement) { super(); }

  async set(text: string, quoted = false) {
    if (text === this.text && quoted === this.quoted) return;
    this.text = text;
    this.quoted = quoted;
    this.el.empty();
    if (quoted) { this.el.createDiv({ cls: 'crosscheck-exact', text }); return; }
    drawText(this.el.createDiv(), text, target => {
      void this.host.app.workspace.openLinkText(target, this.host.path);
    });
  }
}

interface ButtonOptions {
  text: string; icon?: string; key?: string; keyName?: string; action?: string; cls?: string; label?: string; once?: boolean;
  /** Taken when a press begins, for what has to be judged as it was then and not at the release. */
  began?(): unknown;
  /** `then` is what `began` gave. Undefined for a press without a beginning, as from a screen reader. */
  run(event: MouseEvent, then?: unknown): void;
  /** For a press that counts for nothing because what the button said or did changed under it. */
  refused?(): void;
}

export const REFUSED = 'That press did nothing, because this had only just changed. Look again before you press.';

/** What held when a press began: what the button said, and what `began` gave. */
interface Press { said: string; then: unknown }
/** The presses still going on: by pointer, for the click that Enter or Space is about to make, and for a Space not let go yet. */
interface Presses { pointers: Map<number, Press>; key?: Press; space?: Press }
const presses = new WeakMap<HTMLElement, Presses>();
const says = (el: HTMLElement) => JSON.stringify([el.textContent, el.getAttribute('aria-label')]);

/** For a button whose words stay while what it would do changes: a press already going on no longer counts. */
export function cancelPress(el: HTMLElement) {
  const at = presses.get(el);
  for (const press of at ? [...at.pointers.values(), at.key, at.space] : []) if (press) press.said = '';
}

/**
 * A press means what was there when it began. One on a button that says something else by the release does nothing:
 * a button can change while it is held, under a wheel or a finger. A screen reader's press has no beginning.
 * Gives what `began` gave for the press that is going through now.
 */
function pressStart(el: HTMLElement, began?: () => unknown, refused?: () => void) {
  const at: Presses = { pointers: new Map() };
  presses.set(el, at);
  const take = (): Press => ({ said: says(el), then: began?.() });
  let going: Press | undefined;
  // While another button is held, pressing and releasing the left button both come as pointermove.
  const down = (event: PointerEvent) => { if (event.button === 0 && (event.type === 'pointerdown' || event.buttons & 1)) at.pointers.set(event.pointerId, take()); };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', down);
  el.addEventListener('pointercancel', event => { at.pointers.delete(event.pointerId); });
  el.addEventListener('keydown', event => {
    if (event.repeat) return;
    if (event.key === 'Enter') at.key = take();
    if (event.key === ' ') at.space = take();
  });
  // The click of a Space comes right after this.
  el.addEventListener('keyup', event => { if (event.key === ' ') { at.key = at.space; at.space = undefined; } });
  el.addEventListener('blur', () => { at.key = at.space = undefined; });
  el.addEventListener('click', event => {
    const { pointerId } = event as PointerEvent;
    going = event.detail ? at.pointers.get(pointerId) : at.key;
    if (event.detail) at.pointers.delete(pointerId); else at.key = undefined;
    if (!going || going.said === says(el)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.detail > 1) return;
    new Notice(REFUSED, 4000);
    refused?.();
  }, true);
  return () => going?.then;
}

export function button(parent: HTMLElement, { text, icon, key, keyName, action, cls, label, once, began, run, refused }: ButtonOptions) {
  const el = parent.createEl('button', { cls: `crosscheck-button ${cls ?? ''}`, attr: { type: 'button' } });
  if (icon) setIcon(el.createSpan({ cls: 'crosscheck-icon', attr: { 'aria-hidden': 'true' } }), icon);
  if (text) el.createSpan({ text });
  if (key) {
    el.setAttr('aria-keyshortcuts', key);
    el.createEl('kbd', { cls: 'crosscheck-key', text: keyName ?? key.toUpperCase(), attr: { 'aria-hidden': 'true' } });
  }
  if (action) el.dataset.action = action;
  if (label) el.setAttr('aria-label', label);
  const then = pressStart(el, began, refused);
  // `once`, for whatever settles or sends something: the second click of a double click belongs to what was under the first.
  el.addEventListener('click', event => { if (!once || event.detail <= 1) run(event, then()); });
  // A held Enter would press it again and again, also after it has come to mean something else.
  el.addEventListener('keydown', event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); });
  return el;
}

/** Obsidian puts dialogs and notices in the window that last had the focus. A button can be pressed in another one. */
export const inUse = (el: HTMLElement) => el.win === activeWindow;

/** A tab behind another one cannot count as having shown its text. */
export const onScreen = (el: HTMLElement) => el.isShown() && el.doc.visibilityState === 'visible';

/** False once its tab has moved on or another pane or window is in use. Every window has an active pane of its own. */
export const inFront = (el: HTMLElement) => inUse(el) && !!el.closest('.workspace-leaf.mod-active');

/** What the user can do, with or without a key press. A window that gets the focus means that he was in another one. */
const ACTS = ['pointerdown', 'keydown', 'beforeinput', 'input', 'compositionstart', 'paste', 'cut', 'drop', 'focus'];
const MODIFIERS = ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock'];

/** Watches the user from a press until what it asked for is done, so that nothing opens over what he does by then and his next words land nowhere else. Always ends with `stop`. */
export class Watch {
  private acts = 0;
  private asked: Event | undefined;
  private button?: Element | null;
  private windows: Set<Window>;
  private top?: HTMLElement;
  private from: unknown[];

  constructor(private app: App, private doc = activeDocument) {
    // The press that asked for it is still on its way.
    this.asked = doc.win.event;
    if (this.asked?.type === 'click') this.button = (this.asked.target as Element).closest('button, .clickable-icon');
    this.windows = new Set([window, doc.win]);
    app.workspace.iterateAllLeaves(leaf => { this.windows.add(leaf.view.containerEl.win); });
    this.top = this.layer();
    this.from = this.place();
    for (const win of this.windows) for (const name of ACTS) win.addEventListener(name, this.act, true);
  }

  stop() { for (const win of this.windows) for (const name of ACTS) win.removeEventListener(name, this.act, true); }

  /** He did anything at all, or is somewhere else. If that is wrong now and then, he gets a notice instead of an open chat. */
  movedOn() {
    const top = this.layer();
    return this.acts > 0 || this.place().some((it, i) => it !== this.from[i]) || (!!top && top !== this.top);
  }

  /** From now on, for the time in which our own tab opens and changes the place itself. */
  untouched() { const { acts } = this; return () => this.acts === acts; }

  private layer() { return this.doc.body.findAll('.modal-container, .menu').at(-1); }
  private place() { const { workspace } = this.app; return [activeDocument, workspace.getActiveViewOfType(View), workspace.getActiveFile()]; }

  private act = (event: Event) => {
    if (event === this.asked) return;
    const { type, target } = event, { key, repeat } = event as KeyboardEvent;
    // The command palette gives the focus back only after its command has started.
    if (type === 'focus' && target !== event.currentTarget) return;
    // The second half of a double click.
    if (type === 'pointerdown' && this.button?.contains(target as Node)) return;
    if (type === 'keydown' && (repeat || MODIFIERS.includes(key))) return;
    this.acts++;
  };
}

/** A notice, or a few words on the button itself when the notice would show in another window. */
export function tell(button: HTMLElement | undefined, short: string, long = short) {
  if (!button || inUse(button)) { new Notice(long); return; }
  if (button.dataset.told) return;
  const inside = [...button.childNodes], label = button.getAttribute('aria-label');
  button.dataset.told = 'true';
  button.setText(short);
  button.removeAttribute('aria-label');
  window.setTimeout(() => {
    button.replaceChildren(...inside);
    if (label) button.setAttr('aria-label', label);
    delete button.dataset.told;
  }, 3000);
}

/** The up and down arrows go from one button of a list to the next. */
export function arrowKeys(root: HTMLElement) {
  root.addEventListener('keydown', event => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const all = root.findAll('button').filter(el => el.isShown()), next = all[all.indexOf(event.target as HTMLElement) + step];
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
}

let labels = 0;
/** Names a field or group for screen readers. Obsidian shows every aria-label as a tooltip, which is only noise here. */
export function named(el: HTMLElement, text: string) {
  const label = createSpan({ text, attr: { id: `crosscheck-label-${++labels}`, hidden: '' } });
  el.before(label);
  el.setAttr('aria-labelledby', label.id);
  return label;
}

/** Shown on a missing answer and in the settings, because Sync leaves these files out until it is told to take them. */
export const SYNC = 'If you use Obsidian Sync, turn on "all other types" on this device.';

/** A line under a field that says what the note will hold, if that is not what was typed. The exact text is kept as well, in a file. */
export function savedAs(field: HTMLInputElement | HTMLTextAreaElement, written: (text: string) => string) {
  const el = createDiv({ cls: 'crosscheck-saved', attr: { id: `crosscheck-label-${++labels}` } });
  field.after(el);
  field.setAttr('aria-describedby', el.id);
  const draw = () => {
    const text = field.value.trim(), note = text && written(text);
    el.toggle(note !== text);
    el.setText(`Saved in the note as: ${note}`);
  };
  field.addEventListener('input', draw);
  draw();
}

/** Only real web addresses become links, and nothing is loaded until one is clicked. */
export function source(parent: HTMLElement, value: string) {
  const el = parent.createDiv({ cls: 'crosscheck-source' });
  el.createSpan({ text: 'Source given by the model, not checked: ' });
  const url = webAddress(value);
  if (!url) { el.createSpan({ text: value }); return; }
  const text = value.replace(/^https:\/\//i, '');
  el.createEl('a', { text, href: url.href, attr: { target: '_blank', rel: 'noopener noreferrer' } });
  address(el, text, url.href);
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The short name shown for an item, such as D1. */
export const name = (id: string) => id.toUpperCase();
export const list = (words: string[]) => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
