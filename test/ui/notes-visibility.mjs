// Ways in which notes could go out, or stay out, without him knowing. Each was found by a review. A real Obsidian with a stand-in for the store and the notes.
// Run with: node test/ui/notes-holes.mjs [part of a name]   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { open, wait } from '../obsidian/harness.mjs';

const o = await open({ entry: 'test/ui/list-plugin.ts' }), { page } = o, only = process.argv[2] ?? '';
page.setDefaultTimeout(6000);
const plugin = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck, arg), [String(fn), arg]);
const notes = change => plugin((p, change) => p.fake.made.set(change), change);
const sent = () => plugin(p => p.fake.calls.filter(c => c[0] === 'send').length);
const until = async (what, is) => { for (let i = 0; i < 60; i++) { if (await is()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };
const note = (name, more = {}) => ({ path: `Shop/${name}.md`, name, from: 'words', reason: 'mentions kayak', state: 'included', personal: [], parts: [], text: `The note ${name} says MARKED.`, size: 40, whole: 40, shortened: false, hidden: 0, unseen: false, origin: 'unknown', print: name, ...more });
const X = note('X'), KAYAK = { kayak: { notes: [X] } };

let path, number = 0;
/** Another view of the same chat, beside what is open. */
const show = async (split = false) => page.evaluate(async ([path, split]) => { const { workspace } = app, leaf = workspace.getLeaf(split ? 'split' : 'tab'); await leaf.setViewState({ type: 'crosscheck-page', state: { path }, active: true }); workspace.setActiveLeaf(leaf, { focus: true }); (window.views ??= []).push(leaf); }, [path, split]);
/** The parts of one view, by the order in which they were opened. */
const view = n => {
  const at = name => page.locator(`[data-hole="${n}"] [data-cc="${name}"]`).first(), mark = () => page.evaluate(n => { window.views[n].view.containerEl.dataset.hole = n; }, n);
  return { at, mark, type: async text => { await at('question').fill(text); }, press: async (times = 1) => { for (let i = 0; i < times; i++) { await page.evaluate(n => { window.app.workspace.setActiveLeaf(window.views[n], { focus: true }); }, n); await at('question').focus(); await page.keyboard.press('Enter'); await wait(1000); if (await at('as-edited').isVisible()) { await at('as-edited').click(); await wait(1000); } } },
    text: () => at('packet').inputValue(), openText: async () => { await at('preview').click(); await at('packet').waitFor(); await wait(400); }, edit: () => at('packet').evaluate(el => { if (!el.value.includes('MARKED')) throw new Error('The note is not in the text.'); el.value = el.value.replace('MARKED', 'MARKEd'); el.dispatchEvent(new Event('input', { bubbles: true })); }), notice: async () => await at('notice').isVisible() ? at('notice').innerText() : '' };
};
const failed = [];
async function test(name, run) {
  if (!name.includes(only)) return;
  path = `Crosscheck/Hole ${++number}.md`;
  try {
    await plugin((p, path) => { const { fake: f } = p; delete f.send; f.calls = []; f.held = undefined; f.alike = false; f.slow.preview = 0; f.settings.provider = 'codex'; f.providers.forEach(it => { it.model = it.file = ''; if (it.id === 'claude') it.state = 'answered'; if (it.memory) it.memory.used = false; }); f.made.set({}); window.views = []; return f.add(path, { title: 'Winter storage', goal: 'Dry.', sample: false, decisions: [], questions: [], next: [], turns: [] }); }, path);
    await show();
    const a = view(0);
    await a.mark();
    await wait(500);
    await run(a);
    console.log('ok  ', name);
  } catch (error) { failed.push(name); console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 6).join(' ')); }
  for (let i = 0; i < 3 && await page.locator('.modal-container').count(); i++) await page.keyboard.press('Escape');
  await page.evaluate(() => app.workspace.detachLeavesOfType('crosscheck-page'));
}

const body=Array.from({length:500},(_,i)=>i?'L'+(i+1):'MARKED').join('\n')
for(const mode of ['still','skip','hidden','full','edit'])await test(mode,async a=>{
 await notes({answers:{kayak:{notes:[note('X',{text:body,size:body.length,whole:body.length})]}}})
 await a.type('Where is the kayak?');await wait(1200)
 const click=async()=>{await a.at('send').click();await wait(1050)}
 const field=a.at('packet')
 await click()
 console.log(mode,'first',await sent(),await a.notice())
 assert.equal(await sent(),0,'first click')
 const stats=()=>field.evaluate(e=>[e.scrollTop,e.scrollHeight,e.clientHeight,e.value.includes('L500')])
 console.log(mode,await stats())
 assert.ok((await stats())[3])
 const original=await a.text()
 assert.ok(original.includes(body))
 assert.ok((await stats())[1] > 10*(await stats())[2])
 if(mode==='edit'){await a.edit();await wait(850);await click();console.log('edited no review',await sent(),await a.notice());assert.equal(await sent(),0,'early edited send')}
 if(mode==='skip'){await field.evaluate(e=>e.scrollTop=e.scrollHeight);await wait(750)}
 if(mode==='hidden'){
 await page.evaluate(async()=>{const l=app.workspace.getLeaf('tab');await l.setViewState({type:'empty',active:true});app.workspace.setActiveLeaf(l);window.other=l});await wait(550)
 console.log('hidden',await field.isVisible(),await stats())
 assert.equal(await field.isVisible(),false)
 await field.evaluate(e=>{e.scrollTop=e.scrollHeight;e.dispatchEvent(new Event('scroll'))});await wait(750)
 await page.evaluate(()=>{app.workspace.setActiveLeaf(window.views[0],{focus:true});window.other.detach()});await wait(600)}
 if(['full','edit'].includes(mode)){
 await field.evaluate(e=>e.scrollTop=0);await wait(650)
 for(let i=0;i<180;i++){const end=await field.evaluate(e=>{let before=e.scrollTop;e.scrollTop+=Math.floor(e.clientHeight*.65);return before===e.scrollTop});await wait(350);if(end)break}}
 console.log(mode,'before next',await stats())
 assert.equal(await sent(),0,'unexpected send before click')
 const expected=mode==='edit'?original.replace('MARKED','MARKEd'):original
 assert.equal(await a.text(),expected)
 await click()
 console.log(mode,'after',await sent(),await a.notice(),await plugin(p=>p.fake.calls.filter(c=>c[0]==='send').map(c=>[c[1].packet.includes('L500'),c[1].packet.includes('MARKEd'),c[1].packet.length])))
 const packets=await plugin(p=>p.fake.calls.filter(c=>c[0]==='send').map(c=>c[1].packet))
 assert.equal(packets.length,['full','edit'].includes(mode)?1:0, mode+' count')
 if(packets.length){assert.ok(packets[0].includes('L500'));assert.equal(packets[0],expected)}
})
await o.close();assert.deepEqual(failed,[]);assert.deepEqual(o.errors,[])
