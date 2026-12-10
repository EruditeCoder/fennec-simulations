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
  { name: 'a reply in the cache is paid for again', file: 'src/simulate.ts', from: 'if (hit !== undefined) { cached++; turnHits++; mine.hits++; return hit; }', to: '' },
  { name: 'the spend cap is not kept', file: 'src/simulate.ts', from: 'if (cap !== null && (spent >= cap || spent + (paid ? spent / paid : 0) > cap))', to: 'if (false)' },
  { name: 'the dice ignore their seed', file: 'src/clock.ts', from: 'let a = seed >>> 0;', to: 'let a = (Math.random() * 2 ** 32) >>> 0; void seed;' },
  { name: 'a failed check does not make a bad day', file: 'src/simulate.ts', from: "today.broken.length || today.checks.some(c => !c.pass) ? 'bad'", to: "today.broken.length ? 'bad'" },
  { name: 'a broken invariant is not seen', file: 'src/simulate.ts', from: 'today.broken = sim.invariants ? sim.invariants(world) : [];', to: 'today.broken = [];' },
  { name: 'a metric with nothing to read is drawn as zero', file: 'src/simulate.ts', from: "today.metrics[name] = typeof v === 'number' && Number.isFinite(v) ? v : null;", to: "today.metrics[name] = typeof v === 'number' && Number.isFinite(v) ? v : 0;" },
  { name: 'a rule that waits fires at once', file: 'src/simulate.ts', from: '+ (r.afterDays ?? 0) * DAY_MS', to: '+ 0' },
  { name: 'a curated event fires a day late', file: 'src/simulate.ts', from: 'for (const e of scenario.filter(e => e.day === d &&', to: 'for (const e of scenario.filter(e => e.day === d - 1 &&' },
  { name: 'a scenario the simulation cannot handle runs anyway', file: 'src/simulate.ts', from: "if (typeof sim.on?.[e.type] !== 'function') throw", to: "if (false) throw" },
  { name: 'the model decides where the scenario forced a decision', file: 'src/simulate.ts', from: "      if (i >= 0) {\n        const f = forced[i]!;", to: "      if (i >= 0 && !sim.actorModel) {\n        const f = forced[i]!;" },
  { name: 'a decision the scenario takes draws no chance, so the dice fall out of step', file: 'src/simulate.ts', from: 'const chance = chances();', to: 'const chance = forced.some(f => f.decision === name) ? 0 : chances();' },
  { name: 'a decision draws from the world\'s dice, so one more question changes the weather', file: 'src/simulate.ts', from: 'const chance = chances();', to: 'const chance = rand();' },
  { name: 'an answer that breaks the decision check is used', file: 'src/simulate.ts', from: "again = got === undefined ? 'it was not a JSON object' : usable(got) ?? undefined;", to: "again = got === undefined ? 'it was not a JSON object' : undefined;" },
  { name: 'an actor is shown the whole context, not only what its part would see', file: 'src/simulate.ts', from: 'shown = dec.show ? dec.show(context, world) : context,', to: 'shown = context,' },
  { name: 'an actor forgets what it decided before', file: 'src/simulate.ts', from: 'so_far: part.soFar, again', to: 'so_far: [], again' },
  { name: 'instructions a scenario adds never reach the actor', file: 'src/simulate.ts', from: "added: part.added.map(a => 'day ' + a.day + ': ' + a.text), so_far", to: 'added: [], so_far' },
  { name: 'what the actors cost is not counted against the cap', file: 'src/simulate.ts', from: 'else { spent += usd; actorSpent += usd; if (rec.usd !== null) rec.usd += usd; }', to: 'else { actorSpent += usd; if (rec.usd !== null) rec.usd += usd; }' },
  { name: 'a request to stop the run is ignored', file: 'src/simulate.ts', from: 'if (asked_to_stop && !stopped) stopped = { day: d, why: asked_to_stop };', to: '' },
  { name: 'a turn is stamped with the real clock, not the pretend one', file: 'src/simulate.ts', from: 'usageOf: sim.usageOf, now: clock.now, meta:', to: 'usageOf: sim.usageOf, meta:' },
  { name: 'a turn that throws ends the whole run', file: 'src/simulate.ts', from: "else world.note('The agent\\'s beat failed: ' + words(e), 'agent');", to: 'else throw e;' },
  { name: 'a day that turned bad is not counted', file: 'src/compare.ts', from: "b.verdict === 'good' && a.verdict === 'bad' ? 'broke'", to: "b.verdict === 'good' && a.verdict === 'bad' ? 'same'" },
  { name: 'a metric that ends worse is called better', file: 'src/compare.ts', from: "(m.better === 'up' ? a > b : a < b) ? 'better' : 'worse'", to: "(m.better === 'up' ? a > b : a < b) ? 'better' : 'better'" },
  { name: 'text from a run can close the data block of the report page', file: 'src/report.ts', from: ".replace(/</g, '\\\\u003c')", to: '' },
  { name: 'an event a scenario leaves out still happens', file: 'src/scenario.ts', from: 'if (e.id !== undefined && drop.has(e.id)) continue;', to: '' },
  { name: 'an event that takes another\'s place is added beside it', file: 'src/scenario.ts', from: 'if (e.id !== undefined && mine.has(e.id)) { out.events.push(mine.get(e.id)!); placed.add(e.id); } else out.events.push(e);', to: 'out.events.push(e);' },
  { name: 'new instructions keep what was added to the old ones', file: 'src/scenario.ts', from: '{ brief: n.brief, add: listOf(n.add) }', to: '{ brief: n.brief, add: [...(b?.add ?? []), ...listOf(n.add)] }' },
  { name: 'a scenario that builds on itself is not refused', file: 'src/scenario.ts', from: 'if (seen.includes(file)) throw', to: 'if (seen.length > 40) throw' },
  { name: 'a mistyped key in a scenario is ignored', file: 'src/scenario.ts', from: 'if (unknown.length) throw', to: 'if (false) throw' },
  { name: 'a renamed scenario gets another mark', file: 'src/scenario.ts', from: 'const body = { days: s.days ?? null,', to: 'const body = { name: s.name, days: s.days ?? null,' },
  { name: 'a changed event goes unsaid when two scenarios are compared', file: 'src/scenario.ts', from: 'const changed = after.events.filter(e => e.id !== undefined && b.has(key(e)) && !same(b.get(key(e)), e));', to: 'const changed: ScenarioEvent[] = [];' },
  { name: 'a scenario already kept is overwritten', file: 'src/scenario.ts', from: 'if (existsSync(file) && !o.replace) throw', to: 'if (false) throw' },
  { name: 'what a scenario gives the world never reaches setup', file: 'src/simulate.ts', from: 'given: sc.given });', to: 'given: {} });' },
  { name: 'a scenario\'s instructions never reach the played part', file: 'src/simulate.ts', from: '[sc.actors[k]?.brief ?? a.brief, ...(sc.actors[k]?.add ?? [])]', to: '[a.brief]' },
  { name: 'the days the command asks for lose to the scenario\'s', file: 'src/simulate.ts', from: 'o.days ?? sc.days ?? sim.days', to: 'sc.days ?? o.days ?? sim.days' },
  { name: 'a run forgets how many days it really ran', file: 'src/simulate.ts', from: '{ ...sc, days: asked, seed,', to: '{ ...sc, seed,' },
  { name: 'two runs of different scenarios are compared as one change', file: 'src/compare.ts', from: 'scenario: before.scenario && after.scenario ? scenarioDiff(before.scenario, after.scenario) : null', to: 'scenario: []' },
  { name: 'a tool on trial is never offered to the model', file: 'src/trial.ts', from: ', ...names.map(n => ({ name: n, description: trial.tools[n]!.description, input_schema: trial.tools[n]!.input_schema }))] };', to: '] };' },
  { name: 'the note on the tools on trial never reaches the model', file: 'src/trial.ts', from: 'const brief = trial.brief?.trim();', to: "const brief = '';" },
  { name: 'what happened on trial is gone from the agent\'s next request', file: 'src/trial.ts', from: 'convs.set(key, [...(convs.get(key) ?? []), { after: agentRequest.messages.length, messages: exchange }]);', to: '' },
  { name: 'what happened on trial is put back after the step that followed it', file: 'src/trial.ts', from: 'request.messages.forEach((m, i) => { for (const x of kept.filter(k => k.after === i)) messages.push(...x.messages); messages.push(m); });', to: 'request.messages.forEach(m => { messages.push(m); }); for (const x of kept.filter(k => k.after < request.messages.length)) messages.push(...x.messages);' },
  { name: 'a call a tool on trial refused reads as one that worked', file: 'src/trial.ts', from: "content: text, ...(error !== undefined ? { is_error: true } : {}) });", to: 'content: text });' },
  { name: 'a call the agent never ran is left in the conversation without a result', file: 'src/trial.ts', from: ".filter(b => b.type !== 'tool_use' || mine.some(c => c.id === b.id));", to: '.filter(() => true);' },
  { name: 'a request with no tools of its own is offered the tools on trial', file: 'src/trial.ts', from: 'if (!request.tools?.length) return request;', to: '' },
  { name: 'a tool on trial may take the name of one the agent has', file: 'src/trial.ts', from: 'if (clash) throw', to: 'if (false) throw' },
  { name: 'a model that never comes back from the tools on trial is given twice as long', file: 'src/simulate.ts', from: 'for (let hop = 0; hop <= TRIAL_HOPS; hop++) {', to: 'for (let hop = 0; hop <= TRIAL_HOPS * 2; hop++) {' },
  { name: 'a call that took several requests is priced as its last one', file: 'src/simulate.ts', from: 'if (x && (x.sent > 1 || x.hits)) c.usd = x.sent === x.hits ? 0 : x.usd;', to: 'if (x && x.sent === x.hits) c.usd = 0;' },
  { name: 'a call to a tool on trial leaves no record in its day', file: 'src/simulate.ts', from: '(today.trials ??= []).push({ at: clock.iso(), turn: turnId, ...c });', to: '' },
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
