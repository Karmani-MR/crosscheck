/** Time, longest pause, processor time and memory on a made-up vault on disk. Use: node --expose-gc --import tsx test/context/speed.ts */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { diskLook, diskReader, Finder } from '../../src/context/index';
import { QUESTIONS } from './questions';
import { asking, WHOLE } from './rate';
import { bigVault, shelfOf } from './vault';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'crosscheck-context-')));
try {
  const files = bigVault(), sizes = Object.values(files).map(t => t.length).sort((a, b) => a - b);
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(root, dirname(path)), { recursive: true }); writeFileSync(join(root, path), text); }
  console.log('notes', sizes.length, 'characters', sizes.reduce((a, b) => a + b, 0), 'half under', sizes[sizes.length >> 1], '9 in 10 under', sizes[Math.floor(sizes.length * 0.9)], 'longest', sizes.at(-1));
  const memory = shelfOf(files), heap = () => { (globalThis as { gc?: () => void }).gc?.(); (globalThis as { gc?: () => void }).gc?.(); return process.memoryUsage().heapUsed / 1048576; };
  const links = new Map(Object.keys(files).map(path => [path, memory.links(path)]));
  const finder = new Finder({ ...memory, links: path => links.get(path) ?? {}, read: diskReader(root), gone: diskLook(root) }), before = heap();
  // Runs whenever the finder lets go, as typing would.
  let last = performance.now(), on = true;
  const gaps: number[] = [], beat = () => { const now = performance.now(); gaps.push(now - last); last = now; if (on) setImmediate(beat); };
  setImmediate(beat);
  const measure = async (name: string, work: () => Promise<unknown>) => {
    await new Promise(setImmediate); gaps.length = 0;
    const cpu = process.cpuUsage(), start = performance.now();
    await work();
    const time = performance.now() - start, used = process.cpuUsage(cpu); await new Promise(setImmediate);
    const sorted = [...gaps].sort((a, b) => b - a);
    console.log(name, 'ms', time.toFixed(0), 'cpu ms', ((used.user + used.system) / 1000).toFixed(0), 'longest pauses ms', sorted.slice(0, 5).map(g => g.toFixed(1)).join(' '), 'pauses over 16 ms', sorted.filter(g => g > 16).length);
  };
  finder.use(WHOLE);
  await measure('build', () => finder.ready());
  const times: number[] = [];
  await measure('32 questions', async () => { for (const { question } of QUESTIONS) { const start = performance.now(); await finder.find(asking(question)); times.push(performance.now() - start); } });
  times.sort((a, b) => a - b);
  console.log('one question ms: middle', times[16]!.toFixed(1), 'slowest', times.at(-1)!.toFixed(1));
  finder.changed('Shop/Rain policy.md');
  await measure('one changed note', () => finder.ready());
  on = false;
  console.log('index MB', (heap() - before).toFixed(1));
  finder.close();
  console.log('after close MB', (heap() - before).toFixed(1));
} finally { rmSync(root, { recursive: true, force: true }); }
