import type { ModelChoice } from '../app/store';

/** No model name can hold a space. */
export const OTHER = 'another model';

export function modelOptions(menu: HTMLSelectElement, found: ModelChoice[], none: string) {
  menu.empty();
  // A tool can word its own default, with the empty ID.
  const own = found.find(m => !m.id);
  menu.createEl('option', { value: '', text: own?.name ?? none });
  // The closed box shows only the name, so that it stays short.
  if (own?.note) menu.createEl('option', { text: own.note, attr: { disabled: '' } });
  const groups = new Map<string, HTMLElement>();
  for (const { id, name, group } of found.filter(m => m.id)) {
    if (group && !groups.has(group)) groups.set(group, menu.createEl('optgroup', { attr: { label: group } }));
    (group ? groups.get(group)! : menu).createEl('option', { value: id, text: name });
  }
  if (!menu.disabled) menu.createEl('option', { value: OTHER, text: 'Another model…' });
}

/** Preserve the choice even when the tool no longer lists it. */
export function showModel(field: HTMLSelectElement | HTMLInputElement, model: string) {
  if (field.instanceOf(HTMLSelectElement) && ![...field.options].some(o => o.value === model)) {
    const option = field.createEl('option', { value: model, text: model });
    field.insertBefore(option, field.querySelector(`option[value="${OTHER}"]`));
  }
  field.value = model;
}

/** Left empty, it goes back to the list and to the model that was chosen. */
export function typedModel(field: HTMLInputElement, choose: (model: string) => void, back: (focus: boolean) => void) {
  let done = false;
  const typed = (focus: boolean) => {
    if (done) return;
    done = true;
    const model = field.value.trim();
    if (model) choose(model);
    // A field that loses focus because it is being removed cannot be replaced meanwhile.
    field.win.setTimeout(() => { if (field.isConnected) back(focus); });
  };
  field.addEventListener('blur', () => typed(false));
  field.addEventListener('keydown', event => {
    if (!event.isComposing && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); typed(true); }
  });
}

/** A model menu with a way to type another name. `choose` gets every choice. */
export function modelField(box: HTMLElement, attr: Record<string, string>, value: () => string, choose: (model: string) => void, models: () => Promise<ModelChoice[]>, none: string) {
  const menu = box.createEl('select', { cls: 'dropdown', attr });
  // Keep the draft usable even if the tool never answers. Refresh only the menu, not a field being typed in.
  let found: ModelChoice[] = [];
  const draw = () => {
    modelOptions(menu, found, none);
    showModel(menu, value());
  };
  draw();
  void models().then(listed => { found = listed; if (menu.isConnected) draw(); }, () => {});
  menu.addEventListener('change', () => {
    if (menu.value !== OTHER) { choose(menu.value); return; }
    const previous = value();
    const input = createEl('input', { type: 'text', placeholder: 'Model name', attr: { ...attr, spellcheck: 'false' } });
    menu.replaceWith(input);
    input.addEventListener('input', () => choose(input.value.trim() || previous));
    typedModel(input, choose, focus => {
      draw();
      input.replaceWith(menu);
      if (focus) menu.focus();
    });
    input.focus();
  });
}
