import assert from 'node:assert/strict';
import { chmodSync, lstatSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileGate } from '../../src/agent-files';
import { templateFolders } from '../../src/agent-files/obsidian';
import { prepare } from '../../src/agent-files/prose';
import { fixture, monday, op, reply, test, text } from './fixture';

test('ordinary edits to 24 different notes go straight through the file gate', async t => {
  const f = fixture(t);
  f.write('Shop/notes.md', '# Part two');
  f.write('Shop/Delivery.md', 'Shipping dates');
  const cases = [
    ['# Monday\n- [ ] Call [[Ana]]', '- [x] Book room'],
    ['# Launch\n**Owner**: Ben', 'See [[Delivery|shipping date]].'],
    ['## Budget\nRent $450', '**Tax**: $35.00'],
    ['# Week one\n* Prep\n  * Labels', '    * Sign off'],
    ['# Estimate\nA & B', '5 + 4 = 9'],
    ['# Reading\n> Quote', '> More from #chapter-2'],
    ['# Shop\n| Item | Amount |\n| --- | --- |', '| Rentals | $20 |'],
    ['# Calendar\n2026. Move', '2027. Start again'],
    ['Travel #trip\n- Tickets', '1) Paris\n2) Rome'],
    ['Daily \u{1f6f6}', '\u{1f469}\u200d\u{1f4bb} Done'],
    ['Mail ana@example.com', '@Team: send the draft'],
    ['Plan [web](https://example.org)', 'Again [web](https://example.org)'],
    ['---\ntags: [shop, daily]\n---\nMorning', '#evening'],
    ['---\ncssclasses: wide\n---\nSummary', 'Owner: Kim'],
    ['# Costs\r\nFee: 5%', 'Cost: €30'],
    ['# Library\n![[drawing.png]]', '![[notes#Part two]]'],
    ['# Recipe\n½ cup water', 'Café, tea & milk'],
    ['# Quote\n---\nNew section', '--- and more'],
    ['# Log\n~~~dataview\nLIST\n~~~', 'Outside **the query**'],
    ['# Survey\n<em>Private</em>', 'Next: [[Results]]'],
    ['# Draft\n<% tp.file.title %>', 'More to come.'],
    ['# Formula\nx = 2', 'Is x < 4?'],
    ['## Sources\nSee https://example.org', 'Again https://example.org'],
    ['# Minutes\n- [x] Done', '  - [ ] Follow up with [[Lee]]'],
  ] as const;
  const paths = cases.map(([before], i) => {
    const path = 'Shop/Minutes, Q&A ' + i + '!.md';
    f.write(path, before);
    return path;
  });
  const p = f.preview(paths);
  const run = await f.gate.apply(p, reply(...cases.map(([, addition], i) =>
    op('append', { file: p.files[i]!.id, text: addition }))), f.control);
  const held = run.entries.filter(e => e.state === 'held');
  t.diagnostic(held.length + ' held of ' + cases.length + ' ordinary edits');
  assert.deepEqual(held, []);
  assert.equal(run.entries.filter(e => e.state === 'applied').length, 24);
  cases.forEach(([before, addition], i) =>
    assert.equal(f.read(paths[i]!), before + (before.includes('\r\n') ? '\r\n' : '\n') + addition));
});

test('the resulting construct matters, including changes next to untouched text', () => {
  for (const [before, after] of [
    ['[photo](https://example.org)', '![photo](https://example.org)'],
    ['[photo](\nhttps://example.org)', '![photo](\nhttps://example.org)'],
    ['<img\n>', '<img\nsrc="https://example.org"\n>'],
    ['[id]: https://example.org', '![photo][id]\n[id]: https://example.org'],
    ['![photo][id]', '![photo][id]\n[id]: https://example.org'],
    ['~~~dataview\n~~~', '~~~dataview\nLIST\n~~~'],
    ['<%\n%>', '<%\nmore\n%>'], ['<script>\n</script>', '<script>\nmore\n</script>'],
    ['A\nB', 'A\n\u200bB'], ['A\nB', 'A\nB\u202e'], ['A\r\nB', 'A\nB'],
  ] as const) assert.ok(prepare(before, 'replace', after, []).reasons.length, after);
  for (const after of ['Plan: [[Today]]\n', '**Plan**\n', 'Our Plan\n']) {
    assert.deepEqual(prepare('Plan\n', 'replace', after, []).reasons, []);
  }
  assert.deepEqual(prepare('![photo](https://example.org)', 'append', 'More text.', []).reasons, []);
  // The same address in another spelling is another word.
  assert.deepEqual(prepare('![photo](https://example.org)', 'append', 'https://example.org', []).reasons, ['Check the web address: https://example.org']);
});

test('malformed properties are rejected; emptying properties or removing a list member waits', async t => {
  const f = fixture(t);
  const before = '---\nowner: Ana\npeople:\n  - Ana\n  - Bob\nprivate: true\ncssclasses: wide\n---\nBody';
  f.write(monday, before);
  const edit = (field: string) => {
    const p = f.preview();
    return f.gate.apply(p, reply(op('replace', { file: p.files[0]!.id, text: '---\n' + field + '\n---\nBody' })), f.control);
  };
  for (const field of ['owner: "Ana', 'owner: Ana: boss', 'owner: - x', 'owner: !x y', 'owner: a\n...', 'owner: a\n\tb']) {
    await assert.rejects(edit(field));
  }
  for (const field of ['owner: ""', 'owner:', 'people:\n  - Ana', 'people: [Ana, Chi]']) {
    assert.equal((await edit(field)).entries[0]!.state, 'held');
  }
  assert.equal(f.read(monday), before);
  const update = await edit('owner: Kim\nstatus: open\npriority: high\ncourse: Finance\ntags: [meeting]\nrelated: Notes');
  assert.equal(update.entries[0]!.state, 'applied');
  assert.match(f.read(monday), /private: true\ncssclasses: wide/);
});

test('only approved unfamiliar plain properties can be remembered locally', async t => {
  const f = fixture(t);
  const edit = (gate: FileGate, field: string) => {
    const p = gate.preview(f.grants, [monday]);
    return gate.apply(p, reply(op('replace', { file: p.files[0]!.id, text: '---\n' + field + '\n---\n' + text })), f.control);
  };
  for (const name of ['dg-publish', 'share_link', 'kanban-plugin', 'obsidianUIMode', 'published', 'cssclasses', 'private']) {
    const run = await edit(f.gate, name + ': yes');
    assert.equal(run.entries[0]!.state, 'held');
    assert.equal(run.entries[0]!.allowProperties, undefined);
    await assert.rejects(f.gate.approve(run, f.control, [0], [name]));
  }
  const run = await edit(f.gate, 'semester: fall\ncohort: junior');
  assert.deepEqual(run.entries[0]!.allowProperties, ['semester', 'cohort']);
  await assert.rejects(f.gate.approve(run, f.control, [0], ['publish']));
  await f.gate.approve(run, f.control, [0], ['semester']);
  const path = join(f.history, 'properties');
  assert.equal(lstatSync(path).mode & 0o777, 0o600);
  const again = new FileGate(f.options);
  assert.equal((await edit(again, 'semester: winter')).entries[0]!.state, 'applied');
  assert.equal((await edit(again, 'cohort: senior')).entries[0]!.state, 'held');
  assert.equal((await edit(again, 'semester: ""')).entries[0]!.state, 'held');
  assert.equal((await edit(again, 'semester: <script>')).entries[0]!.state, 'held');
  const other = new FileGate({ ...f.options, history: join(f.dir, 'other-device') });
  assert.equal((await edit(other, 'semester: summer')).entries[0]!.state, 'held');
  writeFileSync(path, '["cohort"]');
  assert.equal((await edit(again, 'cohort: senior')).entries[0]!.state, 'held');
  assert.match(again.propertyProblem!, /property list/);
  const p = again.preview(f.grants, [monday]);
  const run2 = await again.apply(p, reply({ ...f.append, file: p.files[0]!.id }), f.control);
  assert.equal(run2.entries[0]!.state, 'applied');
  await again.undo(run2, f.recovery);
  again.history();
  assert.match(again.historyProblems[0]!, /property list/);
});

test('instruction file families are protected and template settings use normalized paths', async t => {
  const f = fixture(t);
  for (const name of ['AGENTS.override.md', 'CLAUDE.local.md', 'GEMINI.md', 'SKILL.md',
    'copilot-instructions.md', 'agents.office.md', 'project.instructions.md']) {
    const p = f.preview();
    await assert.rejects(f.gate.apply(p, reply({ ...f.create, folder: p.folders[0]!.id, name }), f.control));
  }
  const config = { internalPlugins: { plugins: { templates: { enabled: true, instance: { options: {} } } } },
    plugins: { enabledPlugins: new Set(), plugins: {} } };
  assert.deepEqual(templateFolders(config as never), []);
  for (const path of ['/Shop/April', 'Shop//April', 'Shop/April/', 'Shop/April ', 'Shop\\April', '/']) {
    f.excluded.push(path);
    assert.throws(() => f.preview(['Shop/April/Plan.md']));
    f.excluded.pop();
  }
});

test('a damaged receipt leaves the other run available for Undo; changed disk identity is explained', async t => {
  const f = fixture(t);
  const good = await f.apply(f.append);
  const p = f.preview();
  const bad = await f.gate.apply(p, reply({ ...f.create, folder: p.folders[0]!.id }), f.control);
  writeFileSync(join(f.history, bad.id + '.json'), 'x');
  const again = new FileGate(f.options);
  const [only] = again.history();
  assert.deepEqual(only, good);
  assert.ok(again.historyProblems[0]?.includes(bad.id));
  await again.undo(only!, f.recovery);
  assert.equal(f.read(monday), text);
  writeFileSync(join(f.history, 'vault'), 'other binding');
  assert.throws(() => new FileGate(f.options), /disk identifier/);
});

test('file modes survive moves and Undo; canceling a pending change is explicit', async t => {
  const f = fixture(t);
  const mode = (name: string) => lstatSync(f.path(name)).mode & 0o777;
  chmodSync(f.path(monday), 0o640);
  const p = f.preview();
  const held = await f.gate.apply(p, reply(op('move', { file: p.files[0]!.id, folder: p.folders[0]!.id, name: 'Moved.md' })), f.control);
  const moved = await f.gate.approve(held, f.control, [0]);
  assert.equal(mode('Shop/Moved.md'), 0o640);
  await f.gate.undo(moved, f.recovery, true);
  assert.equal(mode(monday), 0o640);
  const q = f.preview();
  const run = await f.gate.apply(q, reply({ ...f.create, folder: q.folders[0]!.id }, op('delete', { file: q.files[0]!.id })), f.control);
  assert.equal(mode('Shop/Handoff.md'), 0o666 & ~process.umask());
  const undone = await f.gate.undo(run, f.recovery, true);
  assert.match(undone.entries[1]!.message!, /Undo canceled/);
});
