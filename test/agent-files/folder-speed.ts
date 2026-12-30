// Run separately: node_modules/.bin/tsx test/agent-files/folder-speed.ts [--repeat]
// Only the picker is timed, not fixture creation or cleanup. No timing threshold in tests.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { AgentRuns } from '../../src/app/agents';
import { fixture, test } from './fixture';

test('CPU and elapsed time to list sibling folders', t => {
  const f = fixture(t), folders: string[] = [];
  const runs = process.argv.includes('--repeat') ? 7 : 1;
  const median = (ns: number[]) => ns.sort((a, b) => a - b)[Math.floor(ns.length / 2)]!.toFixed(1);
  const agents = new AgentRuns({
    folder: () => f.dir, gate: () => f.gate, closed: () => false, tool: () => '',
    tree: () => ({ folders, notes: [] }), ask: async () => { throw new Error('No AI in this measurement.'); },
  });
  assert.ok(agents.turnOn(true).ok);
  for (const size of [50, 500, 1000, 2500, 5000]) {
    for (let i = folders.length; i < size; i++) {
      const path = 'Project ' + String(i).padStart(4, '0');
      mkdirSync(f.path(path));
      folders.push(path);
    }
    const used: number[] = [], elapsed: number[] = [];
    for (let n = 0; n < runs; n++) {
      const start = performance.now(), cpu = process.cpuUsage();
      const selected = agents.folders();
      const { user, system } = process.cpuUsage(cpu);
      elapsed.push(performance.now() - start);
      used.push((user + system) / 1000);
      assert.deepEqual(selected, folders);
    }
    console.log(size, 'siblings:', median(used), 'ms CPU,', median(elapsed), 'ms elapsed (median of', runs + ')');
  }
});
