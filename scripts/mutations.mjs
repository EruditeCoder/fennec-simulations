// Proves the tests can fail. Each mutation below puts one real bug into a copy of src/, runs the tests against the copy, and
// expects them to go red. A mutation the tests survive is a hole in the tests, and this script exits 1 naming it.
// Run: node scripts/mutations.mjs
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const MUTATIONS = [
  { name: 'a reply in the cache is paid for again', file: 'src/simulate.ts', from: 'if (hit !== undefined) { cached++; hits.add(me); return hit; }', to: '' },
  { name: 'the spend cap is not kept', file: 'src/simulate.ts', from: 'if (cap !== null && (spent >= cap || spent + (paid ? spent / paid : 0) > cap))', to: 'if (false)' },
  { name: 'the dice ignore their seed', file: 'src/clock.ts', from: 'let a = seed >>> 0;', to: 'let a = (Math.random() * 2 ** 32) >>> 0; void seed;' },
  { name: 'a failed check does not make a bad day', file: 'src/simulate.ts', from: "today.broken.length || today.checks.some(c => !c.pass) ? 'bad'", to: "today.broken.length ? 'bad'" },
  { name: 'a broken invariant is not seen', file: 'src/simulate.ts', from: 'today.broken = sim.invariants ? sim.invariants(world) : [];', to: 'today.broken = [];' },
  { name: 'a metric with nothing to read is drawn as zero', file: 'src/simulate.ts', from: "today.metrics[name] = typeof v === 'number' && Number.isFinite(v) ? v : null;", to: "today.metrics[name] = typeof v === 'number' && Number.isFinite(v) ? v : 0;" },
  { name: 'a rule that waits fires at once', file: 'src/simulate.ts', from: '+ (r.afterDays ?? 0) * DAY_MS', to: '+ 0' },
  { name: 'a curated event fires a day late', file: 'src/simulate.ts', from: 'for (const e of scenario.filter(e => e.day === d &&', to: 'for (const e of scenario.filter(e => e.day === d - 1 &&' },
  { name: 'a scenario the simulation cannot handle runs anyway', file: 'src/simulate.ts', from: "if (typeof sim.on?.[e.type] !== 'function') throw", to: "if (false) throw" },
  { name: 'a turn is stamped with the real clock, not the pretend one', file: 'src/simulate.ts', from: 'usageOf: sim.usageOf, now: clock.now, meta:', to: 'usageOf: sim.usageOf, meta:' },
  { name: 'a turn that throws ends the whole run', file: 'src/simulate.ts', from: "else world.note('The agent\\'s beat failed: ' + words(e), 'agent');", to: 'else throw e;' },
  { name: 'a day that turned bad is not counted', file: 'src/compare.ts', from: "b.verdict === 'good' && a.verdict === 'bad' ? 'broke'", to: "b.verdict === 'good' && a.verdict === 'bad' ? 'same'" },
  { name: 'a metric that ends worse is called better', file: 'src/compare.ts', from: "(m.better === 'up' ? a > b : a < b) ? 'better' : 'worse'", to: "(m.better === 'up' ? a > b : a < b) ? 'better' : 'better'" },
  { name: 'text from a run can close the data block of the report page', file: 'src/report.ts', from: ".replace(/</g, '\\\\u003c')", to: '' },
];

let holes = 0;
for (const m of MUTATIONS) {
  const dir = mkdtempSync(join(tmpdir(), 'fennec-simulations-mutation-'));
  for (const d of ['src', 'test']) cpSync(join(root, d), join(dir, d), { recursive: true });
  cpSync(join(root, 'package.json'), join(dir, 'package.json'));
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  const file = join(dir, m.file), text = readFileSync(file, 'utf8');
  if (text.split(m.from).length !== 2) { console.log('x  ' + m.name + ': the line to mutate was not found exactly once in ' + m.file); holes++; rmSync(dir, { recursive: true, force: true }); continue; }
  writeFileSync(file, text.replace(m.from, () => m.to));
  const r = spawnSync(process.execPath, ['--test', 'test/*.test.ts'], { cwd: dir, encoding: 'utf8' });
  const failedTests = new Set([...(r.stdout + r.stderr).matchAll(/^✖ (.+?) \(/gm)].map(x => x[1]));
  if (r.status === 0) { console.log('x  ' + m.name + ': the tests still pass'); holes++; }
  else console.log('ok ' + m.name + ': caught by ' + failedTests.size + ' test' + (failedTests.size === 1 ? '' : 's'));
  rmSync(dir, { recursive: true, force: true });
}
console.log(holes ? holes + ' of ' + MUTATIONS.length + ' mutations survived.' : 'All ' + MUTATIONS.length + ' mutations were caught.');
process.exitCode = holes ? 1 : 0;
