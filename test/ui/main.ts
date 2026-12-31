import { Plugin } from 'obsidian';
import { registerUi } from '../../src/ui';
import { FakeStore } from './fake-store';
import { fakeEngine } from './fake-voice';

/** The real UI on made-up data, so every state can be shown without a tool or an account. */
export default class UiTestPlugin extends Plugin {
  fake = new FakeStore(this.app);
  engine = fakeEngine();
  async onload() { registerUi(this, this.fake, undefined, this.engine); }
}
