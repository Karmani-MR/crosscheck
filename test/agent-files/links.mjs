// Does a real Obsidian make a link that the agent check did not hold? Lists of examples missed some twice, so this one
// puts random text before and after addresses. Run it with `npx tsx test/agent-files/links.mjs [seed] [cases] [clicks]`.
// For the random text nothing is clicked: reading view is asked for its links, and the editor for what a click at each
// place would open. Then every Unicode punctuation mark is put directly after www. and https:, and those lines are also
// clicked with the mouse in the editor: a seeded sample of them, or with a third argument of 0 every one.
import assert from 'node:assert/strict';
import { newAddresses } from '../../src/agent-files/markdown';
import { prepare } from '../../src/agent-files/prose';
import { open, wait } from '../obsidian/harness.mjs';

const SEED = Number(process.argv[2] ?? 1), CASES = Number(process.argv[3] ?? 1200), CLICKS = Number(process.argv[4] ?? 200);
let state = SEED >>> 0;
// mulberry32: the same seed gives the same cases.
const random = () => {
  state = state + 0x6d2b79f5 >>> 0;
  let t = Math.imul(state ^ state >>> 15, state | 1);
  t = t + Math.imul(t ^ t >>> 7, t | 61) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};
const pick = list => list[Math.floor(random() * list.length)];
const some = (list, most) => Array.from({ length: Math.floor(random() * (most + 1)) }, () => pick(list)).join('');
const maybe = (chance, text) => random() < chance ? text : '';

const signs = [...'@/.-_+:;()[]{}<>"\'*~=|\\`#&!?,$%^', '“', '‘', '”', '’', '«', '»', '…', '。', '（', '）'];
// Spaces and marks that do not show, which do not end a link everywhere.
const near = [...signs, '\u00a0', '\u00ad', '\u200b', '\u2003', '\u2060', '\u3000', ' '];
const filler = [...signs, ...signs, 'a', 'x', 'Z', '1', '42', 'é', '一', '👍', ' ', ' ', 'and', 'www', ':', '.', '/', '@', '**', '==', '~~', '||'];
const host = () => pick(['far.example', 'far.com', 'a.far.co', 'far.io', 'f-ar.org', '42.far.net', 'far.info', 'xn--far.com', 'far.рф', 'far.museum', '10.0.0.1', 'far', 'f_ar.com']);
const tail = () => pick(['', '', '/', '/x', '/c?d=4200', '?d=4200', '#4200', ':80/x', ':80', '/a_(b)', '/%20']);
const word = () => pick(['https', 'http', 'ftp', 'skype', 'callto', 'magnet', 'news', 'geo', 'file', 'tel', 'sms', 'mailto', 'obsidian', 'data', 'javascript', 'xmpp',
  'facetime', 'spotify', 'steam', 'ssh', 'git', 'irc', 'urn', 'web+x', 'ms-word', 'h323', 'z39.50r', 'view-source', 'bitcoin', 'market', 'itms', 'sip', 'x-foo', 'Note']);
const mailbox = () => pick(['ana', 'a+b=4200', 'x.y', 'a_b', "o'neil", 'a!b', 'a#b', 'a%b', 'a&b', '4200', 'é']);
const core = () => pick([
  () => `${word()}:${pick(['', '', '//', '/', '?', '%', '+', '#', '*', '.', '-', '_', '(', '=', '&', ';', ','])}${pick([host() + tail(), '4200', 'bob', '+4200', `ana@${host()}`, '?xt=a'])}`,
  () => `${pick(['www', 'WWW', 'Www', 'www2', 'www999'])}.${host()}${tail()}`,
  () => `${host()}${tail()}`,
  () => `${mailbox()}@${host()}`,
  () => `//${host()}${tail()}`,
])();
const wrap = text => pick([t => t, t => t, t => t, t => t, t => t, t => `[see](${t})`, t => `<${t}>`, t => `[[${t}]]`, t => `![](${t})`, t => `[${t}](x.md)`, t => `**${t}**`, t => `"${t}"`, t => `| ${t} |`])(text);
/** Comments, math and fences would swallow the lines that follow. */
const tidy = text => text.replace(/%%+/g, '%').replace(/\$\$+/g, '$').replace(/<[!?]+/g, '<').replace(/```+|~~~+/g, '``');
const around = address => tidy(`${maybe(.7, some(filler, 3))}${wrap(address)}${maybe(.6, some(filler, 3))}`);

const bodies = [], properties = [];
for (let i = 0; i < CASES; i++) {
  if (i % 5 === 4) {
    // The note already holds the address, and the agent writes it again with something around it.
    const known = pick([() => `https://${host()}/u?id=1`, () => `www.${host()}/u`, () => `${mailbox()}@${host()}`, () => `${word()}:4200`])();
    bodies.push({ known, line: tidy(`${some(near, 3)}${known}${some(near, 4)}`) });
  } else if (i % 5 === 3) properties.push({ value: around(core()).replace(/\n/g, ' ') });
  else bodies.push({ known: '', line: around(core()) });
}

const punctuation = [];
for (let code = 0; code <= 0x10ffff; code++) {
  const sign = String.fromCodePoint(code);
  if (/\p{P}/u.test(sign)) punctuation.push(sign);
}
const after = punctuation.flatMap(sign => [{ sign, line: `www.${sign}budget4200.far.example` }, { sign, line: `https:${sign}far.example` }]);
const clicked = new Set(CLICKS ? Array.from({ length: CLICKS }, () => Math.floor(random() * after.length)) : after.keys());

const o = await open(), { page } = o;
/** What a real click opens, at the start of each line, on the sign and behind it. */
async function clicks(lines) {
  await page.evaluate(async lines => {
    const { vault, workspace } = window.app, text = [...lines.map((line, i) => `Case${i} ${line}`), 'End'].join('\n\n') + '\n';
    const file = vault.getFileByPath('Clicks.md') ?? await vault.create('Clicks.md', '');
    await vault.modify(file, text);
    const leaf = workspace.getLeaf(false);
    await leaf.openFile(file);
    await leaf.setViewState({ type: 'markdown', state: { file: file.path, mode: 'source', source: false }, active: true });
    for (let tries = 0; leaf.view.editor.getValue() !== text && tries < 40; tries++) await new Promise(r => setTimeout(r, 50));
    window.opened = [];
    window.open = url => { window.opened.push(String(url)); return null; };
  }, lines);
  const found = lines.map(() => new Set());
  for (let i = 0; i < lines.length; i++) for (const where of ['start', 'sign', 'host']) {
    // The cursor goes elsewhere first: on its own line a link is only text.
    const spot = await page.evaluate(async ([i, line, where]) => {
      const view = window.app.workspace.activeLeaf.view, editor = view.editor, pause = ms => new Promise(r => setTimeout(r, ms));
      editor.setCursor(editor.lineCount() - 1, 0);
      editor.scrollIntoView({ from: { line: i * 2, ch: 0 }, to: { line: i * 2, ch: 0 } }, true);
      await pause(30);
      const row = [...view.containerEl.querySelectorAll('.cm-line')].find(el => el.textContent.startsWith(`Case${i} `));
      if (!row) return null;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), chars = [];
      for (let node; node = walker.nextNode();) for (let k = 0; k < node.length; k++) chars.push([node, k]);
      const head = `Case${i} `.length, sign = head + (line.startsWith('www.') ? 4 : 6);
      const index = Math.min(chars.length - 1, where === 'start' ? head + 1 : where === 'sign' ? sign : sign + String.fromCodePoint(line.codePointAt(sign - head)).length + 2);
      const [node, k] = chars[index], range = document.createRange();
      range.setStart(node, k); range.setEnd(node, k + 1);
      const box = range.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }, [i, lines[i], where]);
    assert.ok(spot, `The editor did not draw line ${i}.`);
    await page.mouse.click(spot.x, spot.y);
    await wait(20);
    for (const url of await page.evaluate(() => window.opened.splice(0))) found[i].add(url);
  }
  return found.map(set => [...set]);
}
/** For each line: what the editor would open on a click, and what reading view links to. */
async function links(lines) {
  return page.evaluate(async lines => {
    const { vault, workspace } = window.app, pause = ms => new Promise(r => setTimeout(r, ms));
    // The last line shows that the whole note was read. Up to 1.12.7 the editor takes everything after a lone backtick for code,
    // also in later paragraphs. An empty code block ends that, so no line changes how the next ones are read.
    const all = [...lines.map((line, i) => `Case${i} ${line}`), 'End skype:end'], between = ['', '```', '```', '', ''].join('\n'), text = all.join('\n' + between) + '\n';
    const file = vault.getFileByPath('Links.md') ?? await vault.create('Links.md', '');
    await vault.modify(file, text);
    const leaf = workspace.getLeaf(false);
    await leaf.openFile(file);
    const show = async mode => { await leaf.setViewState({ type: 'markdown', state: { file: file.path, mode, source: false }, active: true }); await pause(150); };
    await show('source');
    const editor = leaf.view.editor, found = lines.map(() => []);
    for (let tries = 0; editor.getValue() !== text && tries < 40; tries++) await pause(50);
    editor.setCursor(editor.lineCount() - 1, 0);
    const at = i => {
      const targets = [];
      for (let ch = 0; ch <= editor.getLine(i * 5).length; ch++) {
        const token = editor.getClickableTokenAt({ line: i * 5, ch });
        if (token?.type === 'external-link') targets.push(token.text);
      }
      return targets;
    };
    for (let tries = 0; !at(lines.length).length; tries++) { if (tries > 40) throw new Error('The editor did not read the whole note.'); await pause(50); }
    for (let i = 0; i < lines.length; i++) found[i].push(...at(i));
    await show('preview');
    let paragraphs;
    for (let tries = 0; ; tries++) {
      paragraphs = [...leaf.view.containerEl.querySelectorAll('.markdown-preview-view .markdown-preview-section > div')];
      if (paragraphs.some(el => el.textContent.includes('End skype:end'))) break;
      const view = leaf.view.containerEl.querySelector('.markdown-preview-view');
      view.scrollTop = view.scrollHeight;
      if (tries > 40) throw new Error('Reading view did not draw the whole note.');
      await pause(50);
    }
    let drawn = 0;
    for (const el of paragraphs) {
      const i = Number(/^\s*Case(\d+) /.exec(el.textContent)?.[1] ?? NaN);
      if (Number.isNaN(i) || !lines[i] && lines[i] !== '') continue;
      drawn++;
      for (const a of el.querySelectorAll('a[href], img[src]')) {
        const target = a.getAttribute('href') ?? a.getAttribute('src');
        if (!a.classList.contains('internal-link') && /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) found[i].push(target);
      }
    }
    return { found, drawn };
  }, lines);
}
/** What Obsidian shows as a link in a property. */
async function propertyLinks(value) {
  return page.evaluate(async value => {
    const { vault, workspace } = window.app, pause = ms => new Promise(r => setTimeout(r, ms));
    const file = vault.getFileByPath('Property.md') ?? await vault.create('Property.md', '');
    await vault.modify(file, `---\np: ${JSON.stringify(value)}\n---\nBody\n`);
    const leaf = workspace.getLeaf(false);
    await leaf.openFile(file);
    await leaf.setViewState({ type: 'markdown', state: { file: file.path, mode: 'source', source: false }, active: true });
    await pause(120);
    const row = leaf.view.containerEl.querySelector('.metadata-property[data-property-key="p"]');
    return [...row?.querySelectorAll('.external-link') ?? []].map(el => el.textContent);
  }, value);
}

const failed = [], elsewhere = [];
let linked = 0;
const parseYaml = text => Object.fromEntries([...text.matchAll(/^([^:\n]+):[ \t]*(.*)$/gm)].map(([, key, value]) => [key, value.startsWith('"') ? JSON.parse(value) : value]));
function judge(where, shown, before, action, text, targets) {
  if (!targets.length) return;
  linked++;
  const after = action === 'append' ? before + text : text;
  if (newAddresses(before, after).length) return;
  const { reasons } = prepare(before, action, text, [], parseYaml, [], () => true);
  (reasons.length ? elsewhere : failed).push({ where, shown, targets: [...new Set(targets)], reasons });
}
try {
  console.log(`Obsidian ${o.version}, seed ${SEED}, ${bodies.length} lines and ${properties.length} properties`);
  // Controls: the two ways of looking must both see what is known to be a link.
  const control = await links(['https://control.example/x', 'www.control.example', 'no link here', 'a lone ` backtick', 'www.after.example']);
  assert.deepEqual(control.found.map(t => [...new Set(t)].length > 0), [true, true, false, false, true]);
  assert.ok((await propertyLinks('https://control.example/x')).length);
  const base = '# Note\n\nText\n';
  for (let from = 0; from < bodies.length; from += 12) {
    const batch = bodies.slice(from, from + 12);
    const known = [...new Set(batch.map(c => c.known).filter(Boolean))];
    const old = known.length ? (await links(known)).found : [];
    const { found, drawn } = await links(batch.map(c => c.line)).catch(e => { console.log(`From case ${from}:`, JSON.stringify(batch.map(c => c.line))); throw e; });
    assert.ok(drawn >= batch.length - 2, `Reading view drew ${drawn} of ${batch.length} lines from case ${from}.`);
    batch.forEach((c, i) => {
      const had = new Set(c.known ? old[known.indexOf(c.known)] : []);
      const before = c.known ? `${base}\n${c.known}\n` : base;
      judge('text', c.line, before, 'append', `\n${c.line}\n`, found[i].filter(t => !had.has(t)));
    });
    await wait(10);
  }
  for (const { value } of properties) {
    judge('property', value, base, 'replace', `---\np: ${JSON.stringify(value)}\n---\n${base}`, await propertyLinks(value));
  }
  console.log(`${linked} cases made a new link. ${elsewhere.length} of them were held by another check only.`);
  // Each of these has to wait, whether or not Obsidian makes a link of it today.
  for (const { line } of after) if (!newAddresses(base, `${base}\n${line}\n`).length) failed.push({ where: 'rule', shown: line, targets: [], reasons: [] });
  assert.equal((await clicks(['https://control.example/x']))[0].length, 1, 'A click in the editor did not open the control address.');
  let read = 0, pressed = 0;
  for (let from = 0; from < after.length; from += 8) {
    const batch = after.slice(from, from + 8);
    const { found } = await links(batch.map(c => c.line));
    const chosen = batch.map((c, i) => ({ ...c, i })).filter((_, i) => clicked.has(from + i));
    const opened = chosen.length ? await clicks(chosen.map(c => c.line)) : [];
    batch.forEach((c, i) => { read += found[i].length ? 1 : 0; judge('sign, read', c.line, base, 'append', `\n${c.line}\n`, found[i]); });
    chosen.forEach((c, n) => { pressed += opened[n].length ? 1 : 0; judge('sign, click', c.line, base, 'append', `\n${c.line}\n`, opened[n]); });
  }
  console.log(`${punctuation.length} punctuation marks after www. and https:: ${read} of ${after.length} lines made a link when read, and a click opened something on ${pressed} of ${clicked.size} lines.`);
} finally { await o.close(); }

const print = list => list.forEach(f => console.log(' ', f.where, JSON.stringify(f.shown), '->', f.targets.join(' '), f.reasons.join(' | ').slice(0, 120)));
console.log(`${linked} cases in all made a new link. Held by another check only:`);
print(elsewhere);
console.log(`${failed.length} were not held:`);
print(failed);
if (failed.length) process.exitCode = 1;
