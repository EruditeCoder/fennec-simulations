/**
 * The whole loop, start to end, with no API key: thirty simulated days with one prompt, the same thirty with another, and a report
 * that sets the second against the first. Run it twice and the second time every model call comes from the reply cache.
 * Run: npm run example
 */
import { join } from 'node:path';
import { compareRuns, folderCache, simulate, worse, writeRun } from '../../src/index.ts';
import sim from './fennec.sim.ts';

const here = import.meta.dirname;
const cache = folderCache(join(here, 'runs', '.cache'));

const before = await simulate(sim, { variant: 'when empty', cache, out: join(here, 'runs', 'when-empty') });
writeRun(before, join(here, 'runs', 'when-empty'));

const now = await simulate(sim, { cache, out: join(here, 'runs', 'latest') });
const page = writeRun(now, join(here, 'runs', 'latest'), before);

const c = compareRuns(before, now);
for (const d of now.days) console.log('day ' + String(d.day).padStart(2), d.verdict.padEnd(5), d.checks.filter(k => !k.pass).map(k => k.name + (k.note ? ' (' + k.note + ')' : '')).join(', ') || d.events.slice(0, 1).map(e => e.text).join(''));
console.log('\nGood days: ' + before.totals.good + ' before, ' + now.totals.good + ' now. ' + c.fixed + ' turned good, ' + c.broke + ' turned bad.');
for (const m of c.metrics) console.log(m.name + ': ' + m.before + ' before, ' + m.after + ' now (' + m.change + ').');
console.log(now.totals.calls + ' model calls, ' + now.totals.cached + ' from the reply cache.');
const said = now.days.flatMap(d => d.decisions).reduce((m, x) => { const a = String(x.answer.answer); m[a] = (m[a] ?? 0) + 1; return m; }, {} as Record<string, number>);
console.log('The owner (a played part) was asked ' + now.days.flatMap(d => d.decisions).length + ' times: ' + Object.entries(said).map(([a, n]) => a + ' ' + n).join(', ') + '.');
console.log('\nReport: ' + page);
console.log(worse(c) ? 'Something ended worse: in CI this run would fail.' : 'Nothing ended worse.');
