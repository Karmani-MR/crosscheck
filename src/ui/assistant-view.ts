import { Menu } from 'obsidian';
import type { PageView } from '../app/store';
import { button, fill } from './dom';
import { PagePicker } from './modals';
import { CrosscheckPageView } from './page-view';

export const ASSISTANT_VIEW = 'crosscheck-assistant';

/** The same chat as in a tab, small enough to keep beside a note. What was decided stays in the full chat. */
export class CrosscheckAssistantView extends CrosscheckPageView {
  navigation = false;
  protected panel = true;

  getViewType() { return ASSISTANT_VIEW; }
  getIcon() { return 'mic'; }
  getDisplayText() { return 'Crosscheck assistant'; }

  async onOpen() {
    this.contentEl.addClass('crosscheck-assistant');
    await super.onOpen();
  }

  /** Items are not shown here, so they are looked up in the full chat. */
  goTo(id: string) {
    if (this.shows(id)) super.goTo(id);
    else void this.actions.openPage(this.path).then(view => view?.goTo(id));
  }

  protected drawHeader({ page, status }: PageView) {
    this.header.toggle(status !== 'missing');
    fill(this.header, [page?.title, status, this.path], () => {
      const title = button(this.header, { text: this.title(), icon: 'chevron-down', cls: 'crosscheck-quiet crosscheck-chat-name', label: 'Show another chat here', run: () => {
        new PagePicker(this.app, this.store.get().pages, path => { void this.actions.openAssistant(path); }).open();
      } });
      title.dataset.cc = 'chat-name';
      const tools = this.header.createDiv({ cls: 'crosscheck-tools' });
      button(tools, { text: '', icon: 'plus', cls: 'crosscheck-quiet', label: 'New chat', run: event => { void this.actions.newInAssistant(event.currentTarget as HTMLElement); } }).dataset.cc = 'new-here';
      button(tools, { text: '', icon: 'maximize-2', cls: 'crosscheck-quiet', label: 'Open the full chat', run: () => { void this.actions.openPage(this.path); } }).dataset.cc = 'full-chat';
      button(tools, { text: '', icon: 'sliders-horizontal', cls: 'crosscheck-quiet', label: 'Voice options', run: event => this.options(event) }).dataset.cc = 'voice-options';
    });
  }

  private options(event: MouseEvent) {
    const { settings } = this.store.get(), menu = new Menu();
    menu.addItem(item => item.setTitle('Read answers aloud when I talk').setIcon('volume-2').setChecked(!settings.mute).onClick(() => {
      if (!settings.mute) this.voice.speaker.stop();
      void this.store.setSettings({ mute: !settings.mute });
    }));
    menu.addItem(item => item.setTitle('Send as soon as I stop talking').setIcon('send').setChecked(settings.sendSpoken).onClick(() => { void this.store.setSettings({ sendSpoken: !settings.sendSpoken }); }));
    const { left, bottom } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    menu.showAtPosition({ x: left, y: bottom + 4 }, this.contentEl.doc);
  }
}
