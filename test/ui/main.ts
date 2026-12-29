import { Plugin } from 'obsidian';
import { registerUi } from '../../src/ui';
import { FakeStore } from './fake-store';

/** The real UI on made-up data, so every state can be shown without a tool or an account. */
export default class UiTestPlugin extends Plugin {
  fake = new FakeStore(this.app);
  async onload() { registerUi(this, this.fake); }
}
