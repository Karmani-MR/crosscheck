// Just enough of Obsidian's API to show the agents page in a plain browser, without Obsidian. Only for tests.
type Info = { cls?: string; text?: string; attr?: Record<string, unknown>; type?: string; value?: string; placeholder?: string; href?: string } | string;
const make = (tag: string, info?: Info) => {
  const el = document.createElement(tag), o = typeof info === 'string' ? { cls: info } : info ?? {};
  if (o.cls) el.className = o.cls;
  if (o.text !== undefined) el.textContent = o.text;
  for (const [k, v] of Object.entries({ ...o.attr, type: o.type, value: o.value, placeholder: o.placeholder, href: o.href })) if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  return el;
};
const own = (proto: object, all: Record<string, unknown>) => { for (const [k, value] of Object.entries(all)) Object.defineProperty(proto, k, { value, configurable: true, writable: true }); };
const into = (tag: string) => function (this: Node, info?: Info) { return this.appendChild(make(tag, info)); };
Object.assign(window, { activeWindow: window, activeDocument: document, createDiv: (i?: Info) => make('div', i), createSpan: (i?: Info) => make('span', i), createEl: make });
own(Node.prototype, {
  createDiv: into('div'), createSpan: into('span'), createEl(this: Node, tag: string, info?: Info) { return this.appendChild(make(tag, info)); },
  appendText(this: Node, text: string) { this.appendChild(document.createTextNode(text)); }, empty(this: Node) { while (this.lastChild) this.lastChild.remove(); }, instanceOf(this: Node, type: never) { return this instanceof type; },
});
for (const [name, get] of [['win', () => window], ['doc', () => document]] as const) Object.defineProperty(Node.prototype, name, { get });
own(Element.prototype, {
  setText(this: Element, text: string) { this.textContent = text; }, getText(this: Element) { return this.textContent; }, setAttr(this: Element, k: string, v: unknown) { if (v === null) this.removeAttribute(k); else this.setAttribute(k, String(v)); },
  addClass(this: Element, ...c: string[]) { this.classList.add(...c); }, addClasses(this: Element, c: string[]) { this.classList.add(...c); }, removeClass(this: Element, ...c: string[]) { this.classList.remove(...c); }, toggleClass(this: Element, c: string, on: boolean) { this.classList.toggle(c, on); },
  hasClass(this: Element, c: string) { return this.classList.contains(c); }, getAttr(this: Element, name: string) { return this.getAttribute(name); },
  find(this: Element, s: string) { return this.querySelector(s); }, findAll(this: Element, s: string) { return [...this.querySelectorAll(s)]; },
});
own(HTMLElement.prototype, {
  onWindowMigrated() { return () => {}; },
  hide(this: HTMLElement) { this.style.display = 'none'; }, show(this: HTMLElement) { this.style.display = ''; }, toggle(this: HTMLElement, on: boolean) { this.style.display = on ? '' : 'none'; },
  isShown(this: HTMLElement) { return this.offsetParent !== null; }, setCssProps(this: HTMLElement, all: Record<string, string>) { for (const [k, v] of Object.entries(all)) this.style.setProperty(k, v); },
});
own(Array.prototype, { remove(this: unknown[], it: unknown) { const i = this.indexOf(it); if (i >= 0) this.splice(i, 1); } });

export class Component {
  private kids: Component[] = []; private ends: (() => void)[] = []; private on = false;
  load() { if (this.on) return; this.on = true; this.onload(); for (const kid of [...this.kids]) kid.load(); }
  unload() { if (!this.on) return; this.on = false; for (const kid of this.kids.splice(0)) kid.unload(); for (const end of this.ends.splice(0)) end(); this.onunload(); }
  onload() {} onunload() {}
  addChild<T extends Component>(kid: T) { this.kids.push(kid); if (this.on) kid.load(); return kid; }
  removeChild<T extends Component>(kid: T) { this.kids.remove(kid); kid.unload(); return kid; }
  register(end: () => void) { this.ends.push(end); }
  registerEvent() {}
}
export class View extends Component {}
export class ItemView extends View {
  containerEl = createDiv({ cls: 'workspace-leaf-content' }); contentEl = this.containerEl.createDiv({ cls: 'view-content' });
  constructor(public leaf: { app: unknown }) { super(); }
  get app() { return this.leaf.app; }
}
/** What was told in notices, for the test to read. */
export const notices: string[] = [];
export class Notice { constructor(text: string) { notices.push(text); } }
export const setIcon = (el: HTMLElement, name: string) => { el.innerHTML = '<svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><circle cx="12" cy="12" r="7"/></svg>'; el.dataset.icon = name; };
export const picker = { wait: false, choose() {} };
export class Modal {}
export class TFile {}
export class FuzzySuggestModal<T> {
  constructor(public app: unknown) {}
  setPlaceholder() {} getItems(): T[] { return []; } onChooseItem(_: T) {}
  /** Takes the first one, as Enter would: at once, or when the test says so. */
  open() { const choose = () => this.onChooseItem(this.getItems()[0]!); if (picker.wait) picker.choose = choose; else choose(); }
}
export class ButtonComponent {
  buttonEl: HTMLElement;
  constructor(parent: HTMLElement) { this.buttonEl = parent.appendChild(make('button')); }
  setButtonText(text: string) { this.buttonEl.textContent = text; return this; }
  setCta() { return this; } setWarning() { return this; }
  onClick(run: () => void) { this.buttonEl.addEventListener('click', run); return this; }
}
