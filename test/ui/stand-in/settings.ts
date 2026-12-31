// The little of Obsidian's settings controls the settings tab touches, on top of the stand-in page. Only for tests.
export * from './obsidian';
type Run = (...args: never[]) => void;
const control = (tag: string, parent: any) => {
  const el = parent.createEl(tag);
  let changed: Run = () => {};
  const self: any = {
    inputEl: el, buttonEl: el, toggleEl: el, selectEl: el, extraSettingsEl: el,
    setValue(v: unknown) { if (typeof v === 'boolean') el.checked = v; else el.value = v; return self; },
    getValue() { return tag === 'input' && el.type === 'checkbox' ? el.checked : el.value; },
    setPlaceholder() { return self; }, setButtonText(t: string) { el.textContent = t; return self; }, setTooltip() { return self; }, setIcon() { return self; },
    setCta() { return self; }, setWarning() { return self; }, setDisabled(d: boolean) { el.disabled = d; return self; },
    addOption(value: string, text: string) { el.createEl('option', { value, text }); return self; },
    onChange(run: Run) { changed = run; return self; }, onClick(run: Run) { el.addEventListener('click', run); return self; },
    change(v: never) { changed(v); },
  };
  if (tag === 'input') el.type = 'text';
  return self;
};
export class Setting {
  settingEl: any; nameEl: any; descEl: any; controlEl: any;
  constructor(parent: any) {
    this.settingEl = parent.createDiv({ cls: 'setting-item' });
    this.nameEl = this.settingEl.createDiv(); this.descEl = this.settingEl.createDiv(); this.controlEl = this.settingEl.createDiv();
  }
  setName(t: string) { this.nameEl.setText(t); return this; }
  setDesc(t: string) { this.descEl.setText(t); return this; }
  setHeading() { return this; } setDisabled() { return this; }
  private add(tag: string, set: (c: any) => void, type?: string) { const c = control(tag, this.controlEl); if (type) c.inputEl.type = type; set(c); return this; }
  addText(set: (c: any) => void) { return this.add('input', set); }
  addTextArea(set: (c: any) => void) { return this.add('textarea', set); }
  addToggle(set: (c: any) => void) { return this.add('input', set, 'checkbox'); }
  addButton(set: (c: any) => void) { return this.add('button', set); }
  addExtraButton(set: (c: any) => void) { return this.add('button', set); }
  addDropdown(set: (c: any) => void) { return this.add('select', set); }
}
export class PluginSettingTab {
  containerEl: any = (document as any).body.createDiv();
  constructor(public app: unknown) {}
  hide() {}
}
