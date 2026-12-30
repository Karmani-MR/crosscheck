// Only the settings components used by the provider picker, on fake-page.
export * from './stand-in/obsidian';
export const SecretComponent = undefined;
HTMLElement.prototype.getText = function () { return this.textContent; };
HTMLElement.prototype.dispatchEvent = function (event) {
  for (const listener of this.listeners) if (listener.type === event.type) listener.run(event);
};
HTMLElement.prototype.setCustomValidity = function (message) { this.validity = { valid: !message }; };
HTMLElement.prototype.validity = { valid: true };
document.win = window;

export class PluginSettingTab {
  constructor(app) { this.app = app; this.containerEl = document.body.createDiv(); }
  hide() {}
}

export class Setting {
  constructor(parent) {
    this.settingEl = parent.createDiv();
    this.nameEl = this.settingEl.createDiv();
    this.descEl = this.settingEl.createDiv();
    this.controlEl = this.settingEl.createDiv();
  }
  setName(name) { this.nameEl.setText(name); return this; }
  setDesc(text) { this.descEl.setText(text); return this; }
  setHeading() { return this; }
  add(tag, init) {
    const el = this.controlEl.createEl(tag);
    init({
      buttonEl: el, inputEl: el, toggleEl: el, selectEl: el,
      setValue(value) { el.value = value; return this; },
      getValue() { return el.value; },
      setPlaceholder() { return this; },
      setButtonText(text) { el.setText(text); return this; },
      setDisabled(value) { el.disabled = value; return this; },
      setCta() { return this; },
      setWarning() { return this; },
      addOption(value, text) { el.createEl('option', { value, text }); return this; },
      onClick(fn) { el.addEventListener('click', fn); return this; },
      onChange(fn) { el.addEventListener('change', () => fn(el.value)); return this; },
    });
    return this;
  }
  addButton(init) { return this.add('button', init); }
  addText(init) { return this.add('input', init); }
  addTextArea(init) { return this.add('textarea', init); }
  addToggle(init) { return this.add('div', init); }
  addDropdown(init) { return this.add('select', init); }
}
