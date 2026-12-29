import { Component, MarkdownRenderer, setIcon } from 'obsidian';
import type { Host } from './host';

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

/** Markdown that is drawn off screen first, so a change does not flash. */
export class Markdown extends Component {
  private text = '';
  private drawn?: Component;
  constructor(private host: Host, private el: HTMLElement) { super(); }

  async set(text: string) {
    if (text === this.text) return;
    this.text = text;
    if (this.drawn) this.removeChild(this.drawn);
    const holder = createDiv({ cls: 'crosscheck-markdown markdown-rendered' }), drawn = this.drawn = this.addChild(new Component());
    await MarkdownRenderer.render(this.host.app, headingsToBold(text), holder, this.host.path, drawn);
    if (this.text !== text) return;
    // Ticking a box here would not change the note.
    holder.findAll('input[type="checkbox"]').forEach(box => { (box as HTMLInputElement).disabled = true; });
    this.el.replaceChildren(holder);
  }
}

/** Headings from an answer or another note are kept in the page as `\\## Text`, because its own headings have a meaning. Code is left alone. */
const headingsToBold = (text: string) => text.replace(/^ {0,3}(`{3,}|~{3,})[^]*?(?:^ {0,3}\1|$(?![^]))|^ {0,3}\\#{1,6}[ \t]+(.+)$/gm,
  (all, _fence, words?: string) => words ? `**${words.replace(/\*\*|[ \t]+#*[ \t]*$/g, '')}**` : all);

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

/** False once its tab has moved on or another pane is in use. */
export const inFront = (el: HTMLElement) => !!el.closest('.workspace-leaf.mod-active');

let labels = 0;
/** Names a field or group for screen readers. Obsidian shows every aria-label as a tooltip, which is only noise here. */
export function named(el: HTMLElement, text: string) {
  const label = createSpan({ text, attr: { id: `crosscheck-label-${++labels}`, hidden: '' } });
  el.before(label);
  el.setAttr('aria-labelledby', label.id);
  return label;
}

/** Single lines are kept in the page with their Markdown escaped. Text that is not rendered has to undo that. */
export const plain = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/&lt;/g, '<');

/** Only real web addresses become links, and nothing is loaded until one is clicked. */
export function source(parent: HTMLElement, stored: string) {
  const value = plain(stored);
  const el = parent.createDiv({ cls: 'crosscheck-source' });
  el.createSpan({ text: 'Source given by the model, not checked: ' });
  let url: URL | undefined;
  try { url = new URL(value); } catch { /* the model wrote something else */ }
  if (url && /^https?:$/.test(url.protocol)) {
    el.createEl('a', { text: value.replace(/^https?:\/\//, ''), href: url.href, attr: { target: '_blank', rel: 'noopener noreferrer' } });
  } else el.createSpan({ text: value });
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The short name shown for an item, such as D1. */
export const name = (id: string) => id.toUpperCase();
export const list = (words: string[]) => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
