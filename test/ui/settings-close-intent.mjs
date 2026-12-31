// Delay closing past the blur callback. No click or close is needed to test
// whether a press alone accidentally changes the on-disk exclusions.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

const dark = !process.argv.includes('light');
const o = await open({entry:'test/ui/notes-plugin.ts',dark});
try {
  const s = await o.openSettings(), field = s.locator('[data-key="exclude"] input');
  const file = path.join(o.vault,'../private/notes.json'), saved = () => readFileSync(file,'utf8');
  const real = s === o.page ? '.modal-container .modal-close-button' : '.titlebar-button.mod-close';
  console.log(o.version,dark ? 'dark' : 'light',real);
  await o.page.evaluate(() => app.plugins.plugins.crosscheck.notes.rules.choose({scope:'whole',excluded:['Private']}));
  const before = saved();
  await s.locator(real).first().waitFor({state:'attached'});
  const failed = [];
  for (const action of ['delayed close','close then release inside','release outside','cancel','outside press','pending blur then close']) {
    await field.fill('Priv');
    await field.evaluate((el,{action,real}) => {
      const doc = el.ownerDocument;
      const inside = doc.querySelector('[data-cc="notes-settings"]');
      const close = doc.querySelector(real), target = close.querySelector('svg path, svg') || close;
      const event = (node,type) => node.dispatchEvent(new PointerEvent(type,{bubbles:true,composed:true,pointerId:7}));
      if (action === 'pending blur then close') el.blur();
      event(action.includes('close') ? target : action === 'outside press' ? doc.body : inside,'pointerdown');
      el.blur();
      if (action === 'cancel') {
        event(inside,'pointercancel');
        event(inside,'pointerup'); // must not consume a canceled blur
      } else event(action === 'release outside' ? doc.body : action === 'delayed close' ? target : inside,'pointerup');
    },{action,real});
    await wait(200);
    if (saved() !== before || await field.inputValue() !== 'Priv') failed.push(action);
    else console.log('PASS',action);
    await field.fill('');
    await o.page.evaluate(() => app.plugins.plugins.crosscheck.notes.rules.choose({excluded:['Private']}));
  }
  assert.deepEqual(failed,[]);
  await field.fill('Trips');
  await s.keyboard.press('Tab');
  await wait(300);
  assert.deepEqual(JSON.parse(saved()).excluded,['Private','Trips']);
  await field.fill('Harbor');
  await s.keyboard.press('Enter');
  assert.deepEqual(JSON.parse(saved()).excluded,['Private','Trips','Harbor']);
  await field.fill('../Private');
  await s.locator('[data-key="ai:codex"] .checkbox-container').click();
  assert.deepEqual(JSON.parse(saved()).ais,{});
  assert.equal(await field.inputValue(),'../Private');
  console.log('PASS Tab, explicit Enter, invalid draft blocks grant');
  assert.deepEqual(o.errors,[]);
} finally { await o.close(); }
