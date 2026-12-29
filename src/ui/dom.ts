import { Component, MarkdownRenderer, Notice, setIcon } from 'obsidian';
import type { Host } from './host';
import { otherAddress, webAddress } from './read-text';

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

/**
 * The goal and items. Only lines written in the note are Markdown, and Obsidian draws those. Drawn off screen first, so a change does not flash.
 * Exact wording from an answer file may come from a model, so it must never reach a renderer that runs code.
 */
export class Markdown extends Component {
  private text = '';
  private quoted = false;
  private drawn?: Component;
  constructor(private host: Host, private el: HTMLElement) { super(); }

  async set(text: string, quoted = false) {
    if (text === this.text && quoted === this.quoted) return;
    this.text = text;
    this.quoted = quoted;
    if (this.drawn) this.removeChild(this.drawn);
    this.drawn = undefined;
    if (quoted) { this.el.empty(); this.el.createDiv({ cls: 'crosscheck-exact', text }); return; }
    const holder = createDiv({ cls: 'crosscheck-markdown markdown-rendered' }), drawn = this.drawn = this.addChild(new Component());
    await MarkdownRenderer.render(this.host.app, text, holder, this.host.path, drawn);
    if (this.drawn !== drawn) return;
    // Ticking a box here would not change the note.
    holder.findAll('input[type="checkbox"]').forEach(box => { (box as HTMLInputElement).disabled = true; });
    this.el.replaceChildren(holder);
  }
}

interface ButtonOptions { text: string; icon?: string; key?: string; keyName?: string; action?: string; cls?: string; label?: string; run(event: MouseEvent): void }

export function button(parent: HTMLElement, { text, icon, key, keyName, action, cls, label, run }: ButtonOptions) {
  const el = parent.createEl('button', { cls: `crosscheck-button ${cls ?? ''}`, attr: { type: 'button' } });
  if (icon) setIcon(el.createSpan({ cls: 'crosscheck-icon', attr: { 'aria-hidden': 'true' } }), icon);
  if (text) el.createSpan({ text });
  if (key) {
    el.setAttr('aria-keyshortcuts', key);
    el.createEl('kbd', { cls: 'crosscheck-key', text: keyName ?? key.toUpperCase(), attr: { 'aria-hidden': 'true' } });
  }
  if (action) el.dataset.action = action;
  if (label) el.setAttr('aria-label', label);
  el.addEventListener('click', run);
  // A held Enter would press it again and again, also after it has come to mean something else.
  el.addEventListener('keydown', event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); });
  return el;
}

/** Obsidian puts dialogs and notices in the window that last had the focus. A button can be pressed in another one. */
export const inUse = (el: HTMLElement) => el.win === activeWindow;

/** False once its tab has moved on or another pane or window is in use. Every window has an active pane of its own. */
export const inFront = (el: HTMLElement) => inUse(el) && !!el.closest('.workspace-leaf.mod-active');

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

/** Follows every link to the web, unless its words are already the address. */
export function address(parent: Node, words: string, href: string) {
  const other = otherAddress(words, href);
  if (other) parent.createSpan({ cls: 'crosscheck-address', text: ` (${other})` });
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
