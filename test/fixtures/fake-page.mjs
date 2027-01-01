// The little of a page that the New Agent form and its microphone touch, for unit tests without a window. It lays nothing out:
// everything that is not hidden counts as shown. Selectors are only tags, classes, attributes, :enabled, and commas and spaces between them.
const SIMPLE = /^([a-z0-9]*)((?:\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]|:[\w-]+(?:\([^)]*\))?)*)$/i;
function one(el, selector) {
  const either = /^([^:]*):is\((.*)\)$/.exec(selector);
  if (either) return (!either[1] || one(el, either[1])) && matches(el, either[2]);
  const found = SIMPLE.exec(selector);
  if (!found) throw new Error('The stand-in page cannot read this selector: ' + selector);
  const [, tag, rest] = found;
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  return (rest.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+(?:\([^)]*\))?/g) ?? []).every(part => {
    if (part[0] === '.') return el.classList.contains(part.slice(1));
    if (part === ':enabled') return !el.disabled;
    if (part.startsWith(':not(')) return !matches(el, part.slice(5, -1));
    if (part[0] === ':') throw new Error('The stand-in page cannot read this selector: ' + selector);
    const [name, value] = part.slice(1, -1).split('=');
    return value === undefined ? el.hasAttribute(name) : el.getAttribute(name) === value.slice(1, -1);
  });
}
const matches = (el, selector) => selector.split(/,(?![^(]*\))/).some(chain => {
  const parts = chain.trim().split(/\s+(?![^(]*\))(?![^[]*\])/);
  if (!one(el, parts.pop())) return false;
  for (let up = el.parentElement; up && parts.length; up = up.parentElement) if (one(up, parts.at(-1))) parts.pop();
  return !parts.length;
});

class Events {
  listeners = [];
  addEventListener(type, run, capture) { this.listeners.push({ type, run, capture: capture === true || !!capture?.capture }); }
  removeEventListener(type, run) { this.listeners = this.listeners.filter(l => l.type !== type || l.run !== run); }
}
export class Node extends Events {
  childNodes = []; parentNode = null;
  get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
  get children() { return this.childNodes.filter(n => n instanceof Element); }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get nextElementSibling() { const all = this.parentNode?.children ?? []; return all[all.indexOf(this) + 1] ?? null; }
  get isConnected() { return this === document.documentElement || !!this.parentNode?.isConnected; }
  insertBefore(node, before) {
    node.remove();
    node.parentNode = this;
    const at = before ? this.childNodes.indexOf(before) : -1;
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, node);
    return node;
  }
  appendChild(node) { return this.insertBefore(node, null); }
  append(...nodes) { for (const node of nodes) this.appendChild(typeof node === 'string' ? new Text(node) : node); }
  prepend(...nodes) { const first = this.childNodes[0] ?? null; for (const node of nodes) this.insertBefore(node, first); }
  replaceWith(node) { this.parentNode.insertBefore(node, this); this.remove(); }
  before(node) { this.parentNode.insertBefore(node, this); }
  remove() { if (this.parentNode) this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1); this.parentNode = null; }
  hasChildNodes() { return this.childNodes.length > 0; }
  contains(node) { for (; node; node = node.parentNode) if (node === this) return true; return false; }
  get textContent() { return this.childNodes.map(n => n.textContent).join(''); }
  set textContent(text) { for (const n of [...this.childNodes]) n.remove(); if (text !== '' && text != null) this.appendChild(new Text(String(text))); }
}
class Text extends Node {
  constructor(data) { super(); this.data = data; }
  get textContent() { return this.data; }
  get nodeValue() { return this.data; }
  set nodeValue(data) { this.data = String(data); }
}
export class Element extends Node {
  attributes = new Map();
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    const get = () => (this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean), set = all => this.setAttribute('class', all.join(' '));
    this.classList = {
      contains: c => get().includes(c),
      add: (...c) => set([...new Set([...get(), ...c])]),
      remove: (...c) => set(get().filter(one => !c.includes(one))),
      toggle: (c, on = !get().includes(c)) => { if (on) this.classList.add(c); else this.classList.remove(c); return on; },
    };
  }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(value) { this.setAttribute('class', value); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  toggleAttribute(name, on = !this.hasAttribute(name)) { if (on) this.setAttribute(name, ''); else this.removeAttribute(name); return on; }
  get dataset() {
    const of = key => 'data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    return new Proxy({}, {
      get: (_, key) => this.getAttribute(of(key)) ?? undefined,
      set: (_, key, value) => { this.setAttribute(of(key), value); return true; },
    });
  }
  matches(selector) { return matches(this, selector); }
  closest(selector) { for (let el = this; el; el = el.parentElement) if (el.matches(selector)) return el; return null; }
  querySelectorAll(selector) { return this.children.flatMap(kid => [...kid.matches(selector) ? [kid] : [], ...kid.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }
  /** One line. Whether it is on screen is for a test to say, with `elementFromPoint`. */
  get ownerDocument() { return document; }
  getClientRects() { return [{ top: 0, bottom: 2, left: 0, right: 2, width: 2, height: 2 }]; }
}
export class HTMLElement extends Element {
  style = { display: '', setProperty() {} };
  value = ''; checked = false; disabled = false; scrollTop = 0; open = false;
  selectionStart = 0; selectionEnd = 0; selectionDirection = 'none';
  get offsetParent() { for (let el = this; el; el = el.parentElement) if (el.style.display === 'none') return null; return this.isConnected ? this.parentElement : null; }
  get options() { return this.querySelectorAll('option'); }
  get control() { return this.querySelector('input, select, textarea'); }
  focus() { document.activeElement = this; }
  blur() { if (document.activeElement === this) document.activeElement = document.body; }
  scrollIntoView() {}
  setSelectionRange() {}
  click() {
    const event = { type: 'click', target: this, currentTarget: this, detail: 0, stopped: false, preventDefault() {}, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; } };
    // Down to the button first, then back up, as in a browser.
    const up = [];
    for (let el = this; el; el = el.parentElement) up.push(el);
    for (const [path, capture] of [[[...up].reverse(), true], [up, false]]) for (const el of path) {
      if (event.stopped) return;
      for (const l of [...el.listeners]) if (l.type === 'click' && l.capture === capture) l.run(event);
    }
  }
}

class HTMLSelectElement extends HTMLElement {}

export const document = Object.assign(new Events(), { visibilityState: 'visible', createElement: tag => new (tag === 'select' ? HTMLSelectElement : HTMLElement)(tag), createTextNode: text => new Text(text) });
document.documentElement = new HTMLElement('html');
document.body = document.documentElement.appendChild(new HTMLElement('body'));
document.activeElement = document.body;

/** Puts the page where the code under test looks for it. */
export function installPage() {
  // As in a browser, the window is the global object itself, so what Obsidian puts on it is found by its name.
  const events = new Events();
  Object.assign(globalThis, {
    window: globalThis, document, Node, Element, HTMLElement, HTMLSelectElement, innerHeight: 800, getComputedStyle: () => ({}), requestAnimationFrame: run => setTimeout(run, 0),
    addEventListener: (type, run) => events.addEventListener(type, run), removeEventListener: (type, run) => events.removeEventListener(type, run),
    speechSynthesis: { getVoices: () => [], speak() {}, cancel() {} },
  });
}
