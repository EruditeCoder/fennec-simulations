import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asFile, buildOn, compareRuns, defineSimulation, emptyScenario, listScenarios, loadRun, loadScenario, parseScenario, renderRun, saveScenario, scenarioDiff, scenarioDigest, simulate, writeRun, type ActorModel, type Scenario, type ScenarioFile, type Simulation } from '../src/index.ts';

/* a till: each day the clerk asks the keeper whether to open, and an open day takes what the day's trade is worth. A scenario can
   say what is in the till at the start, how the keeper is instructed and when trade changes */
interface Till { cash: number; trade: number; opened: number[] }
const till = (extra: Partial<Simulation<Till>> = {}): Simulation<Till> => defineSimulation<Till>({
  name: 'till', start: '2026-03-02T09:00:00Z', days: 3, seed: 5,
  setup: ({ given }) => ({ cash: typeof given.cash === 'number' ? given.cash : 0, trade: 10, opened: [] }),
  tick: async w => {
    const d = await w.decide<{ answer: 'yes' | 'no' }>('open', { day: w.day });
    if (d.answer === 'yes') { w.state.cash += w.state.trade; w.state.opened.push(w.day); }
  },
  actors: { keeper: { plays: 'person', name: 'The keeper', brief: 'You keep the shop. Open every day.' } },
  decisions: { open: { by: 'keeper', ask: 'Open today?', answer: { answer: ['yes', 'no'] }, fallback: () => ({ answer: 'yes' }) } },
  on: { trade: (w, data: { worth: number }) => { w.state.trade = data.worth; } },
  metrics: { cash: { read: w => w.state.cash, better: 'up' } },
  ...extra,
});
/* a stand-in for the model that plays the keeper: it does what its instructions say, and the test sees what it was sent */
const keeper = (seen: string[]): ActorModel => async p => { seen.push(p.system + '\n' + p.user); return { text: JSON.stringify({ answer: /Stay shut/.test(p.system + p.user) ? 'no' : 'yes', why: 'As told.' }), usd: 0 }; };
const folder = (files: Record<string, unknown>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fennec-scenarios-'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name + '.json'), typeof body === 'string' ? body : JSON.stringify(body));
  return dir;
};
const BASE: ScenarioFile = {
  about: 'A plain week.', days: 4, given: { cash: 100, shelf: 'full' },
  actors: { keeper: { add: 'Be polite.' } },
  events: [{ id: 'boom', day: 2, type: 'trade', name: 'A fair comes to town.', data: { worth: 50 } }, { id: 'bust', day: 3, type: 'trade', name: 'The fair leaves.', data: { worth: 10 } }],
};

test('a scenario that builds on another says only what differs: replaced, left out, added', () => {
  const base = buildOn(emptyScenario(), { ...BASE, name: 'week' });
  const s = buildOn(base, {
    name: 'long-fair', days: 6, given: { cash: 5 }, actors: { keeper: { add: ['Count the till at night.'] } }, drop: ['bust'],
    events: [{ id: 'boom', day: 2, type: 'trade', name: 'A bigger fair.', data: { worth: 80 } }, { day: 5, type: 'trade', data: { worth: 20 } }],
  });
  assert.equal(s.name, 'long-fair');
  assert.deepEqual(s.from, ['week']);
  assert.equal(s.days, 6);
  assert.equal(s.about, 'A plain week.');
  assert.deepEqual(s.given, { cash: 5, shelf: 'full' });
  assert.deepEqual(s.actors.keeper, { add: ['Be polite.', 'Count the till at night.'] });
  assert.deepEqual(s.events.map(e => [e.id ?? null, e.day, (e.data as { worth: number }).worth]), [['boom', 2, 80], [null, 5, 20]]);
  /* new instructions take the place of the old ones and of what had been added to them */
  const other = buildOn(base, { actors: { keeper: { brief: 'Stay shut.' } } });
  assert.deepEqual(other.actors.keeper, { brief: 'Stay shut.', add: [] });
  assert.throws(() => buildOn(base, { drop: ['bost'] }), /drops the event "bost".*It has: boom, bust/);
});

test('a scenario is read by name from its folder, with what it builds on folded in; what cannot be read is said', () => {
  const dir = folder({
    week: BASE,
    'long-fair': { extends: 'week', days: 6, drop: ['bust'] },
    longer: { extends: 'long-fair', days: 9 },
    bare: [{ day: 1, type: 'trade', data: { worth: 1 } }],
    a: { extends: 'b' }, b: { extends: 'a' },
    typo: { dayz: 3 },
    twice: { events: [{ id: 'x', day: 1, type: 'trade' }, { id: 'x', day: 2, type: 'trade' }] },
  });
  const s = loadScenario('longer', dir);
  assert.deepEqual([s.name, s.from, s.days, s.events.length, s.given.cash], ['longer', ['week', 'long-fair'], 9, 1, 100]);
  assert.equal(loadScenario(join(dir, 'week.json')).name, 'week');
  assert.equal(loadScenario('bare', dir).events.length, 1);
  assert.throws(() => loadScenario('weak', dir), /No scenario "weak".*It has: a, b, bare, long-fair, longer, twice, typo, week/);
  assert.throws(() => loadScenario('a', dir), { message: 'The scenario a.json builds on itself: a -> b -> a.' });
  assert.throws(() => loadScenario('typo', dir), /a key a scenario does not have: dayz/);
  assert.throws(() => loadScenario('twice', dir), /two events with the id "x"/);
  assert.throws(() => parseScenario('{"days": 0}', 'x'), /whole number, 1 or more/);
  const lines = listScenarios(dir);
  assert.deepEqual(lines.find(l => l.name === 'longer'), { name: 'longer', about: 'A plain week.', extends: 'long-fair', days: 9, events: 1 });
  assert.match(lines.find(l => l.name === 'typo')!.error!, /dayz/);
});

test('a scenario\'s mark follows what it makes happen, not its name or the order of its keys', () => {
  const a = buildOn(emptyScenario(), { ...BASE, name: 'week' });
  const renamed = buildOn(emptyScenario(), { events: BASE.events, actors: BASE.actors, given: { shelf: 'full', cash: 100 }, days: 4, about: 'Another line.', name: 'copy' });
  assert.equal(scenarioDigest(a), scenarioDigest(renamed));
  assert.match(scenarioDigest(a), /^[0-9a-f]{12}$/);
  assert.notEqual(scenarioDigest(a), scenarioDigest(buildOn(a, { actors: { keeper: { add: 'Smile.' } } })));
  assert.notEqual(scenarioDigest(a), scenarioDigest(buildOn(a, { events: [{ id: 'boom', day: 2, type: 'trade', data: { worth: 51 } }] })));
  assert.notEqual(scenarioDigest(a), scenarioDigest(buildOn(a, { days: 5 })));
});

test('how two scenarios differ is said in sentences, and nothing is said when they do not', () => {
  const a = buildOn(emptyScenario(), { ...BASE, name: 'week' });
  assert.deepEqual(scenarioDiff(a, buildOn(emptyScenario(), { ...BASE, name: 'copy', about: 'x' })), []);
  const b = buildOn(a, { days: 9, seed: 2, given: { cash: 1 }, actors: { keeper: { brief: 'Stay shut.' } }, drop: ['bust'], events: [{ id: 'boom', day: 2, type: 'trade', name: 'A bigger fair.', data: { worth: 80 } }, { day: 7, type: 'trade', name: 'Rain.', data: { worth: 2 } }] });
  assert.deepEqual(scenarioDiff(a, b), [
    'Days: 4 before, 9 now.',
    'The seed: the simulation\'s own before, 2 now.',
    'What the world is given at the start differs at: cash.',
    'The instructions of the part "keeper" differ.',
    '1 event only now: "Rain." (day 7).',
    '1 event only before: "The fair leaves." (day 3).',
    '1 event changed: "A bigger fair." (day 2).',
  ]);
});

test('a run in a scenario: its days, what the world is given, the instructions and the events are the scenario\'s', async () => {
  const seen: string[] = [];
  const s = buildOn(emptyScenario(), { ...BASE, name: 'week' });
  const run = await simulate(till({ actorModel: keeper(seen) }), { scenario: s });
  assert.equal(run.days.length, 4);
  /* 100 given, then 10 on day 1, 50 on day 2 (the fair), 10 and 10 */
  assert.deepEqual(run.days.map(d => d.metrics.cash), [110, 160, 170, 180]);
  assert.ok(seen.every(p => p.includes('You keep the shop. Open every day.\n\nBe polite.')), 'what a scenario adds is in the brief from day 1');
  assert.equal(run.actors.keeper!.brief, 'You keep the shop. Open every day.\n\nBe polite.');
  assert.deepEqual([run.scenario.name, run.scenario.days, run.scenario.seed, run.scenario.start, run.scenario.digest.length], ['week', 4, 5, '2026-03-02T09:00:00.000Z', 12]);
  /* instructions that replace the simulation's own */
  const shut = await simulate(till({ actorModel: keeper([]) }), { scenario: buildOn(s, { actors: { keeper: { brief: 'Stay shut.' } } }) });
  assert.deepEqual(shut.days.map(d => d.metrics.cash), [100, 100, 100, 100]);
  assert.equal(shut.actors.keeper!.brief, 'Stay shut.');
  /* what the command says wins over what the scenario says */
  assert.equal((await simulate(till(), { scenario: s, days: 2 })).scenario.days, 2);
  assert.equal((await simulate(till(), { scenario: buildOn(s, { start: '2026-06-01T09:00:00Z' }) })).days[0]!.date, '2026-06-01');
  await assert.rejects(() => simulate(till(), { scenario: buildOn(s, { actors: { owner: { add: 'x' } } }) }), /instructs the part "owner".*It has: keeper/);
  await assert.rejects(() => simulate(till(), { scenario: buildOn(s, { variant: 'night' }) }), /No variant named "night"/);
});

test('a run keeps its scenario whole, so it can be run again as it was, and two runs say how their scenarios differ', async () => {
  const dir = folder({ week: BASE, shut: { extends: 'week', actors: { keeper: { brief: 'Stay shut.' } } } });
  const first = await simulate(till({ actorModel: keeper([]) }), { scenario: loadScenario('week', dir), days: 3, seed: 9 });
  /* through a file and back, as a finished run is */
  const out = mkdtempSync(join(tmpdir(), 'fennec-run-'));
  writeRun(first, out);
  const { digest, ...kept } = loadRun(out).scenario;
  const again = await simulate(till({ actorModel: keeper([]) }), { scenario: kept });
  assert.deepEqual(again.days.map(d => [d.events, d.metrics]), first.days.map(d => [d.events, d.metrics]));
  assert.equal(again.scenario.digest, digest);
  assert.deepEqual([again.seed, again.days.length], [9, 3]);
  assert.deepEqual(compareRuns(first, again).scenario, []);
  const other = await simulate(till({ actorModel: keeper([]) }), { scenario: loadScenario('shut', dir), days: 3, seed: 9 });
  assert.deepEqual(compareRuns(first, other).scenario, ['The instructions of the part "keeper" differ.']);
  assert.match(renderRun(other, first), /"scenario":\["The instructions of the part \\"keeper\\" differ\."\]/);
  /* a run made before runs kept their scenario: nothing is claimed about it */
  const old = { ...first } as Partial<typeof first>; delete old.scenario;
  assert.equal(compareRuns(old as typeof first, again).scenario, null);
  /* a run with no scenario given keeps the simulation's own events */
  const own = await simulate(till({ scenario: [{ day: 1, type: 'trade', data: { worth: 3 } }] }));
  assert.deepEqual([own.scenario.name, own.scenario.events.length, own.days[0]!.metrics.cash], [null, 1, 3]);
});

test('a scenario is kept under a name and reads back the same; one already there is not overwritten', () => {
  const dir = folder({ week: BASE });
  const s: Scenario = buildOn(loadScenario('week', dir), { actors: { keeper: { add: 'Smile.' } }, days: 8 });
  const file = saveScenario(dir, 'smiling', asFile(s));
  assert.ok(existsSync(file));
  assert.equal(scenarioDigest(loadScenario('smiling', dir)), scenarioDigest(s));
  assert.throws(() => saveScenario(dir, 'smiling', asFile(s)), /already in/);
  assert.throws(() => saveScenario(dir, '../out', asFile(s)), /name is letters/);
  saveScenario(dir, 'smiling', { extends: 'week', days: 2 }, { replace: true });
  assert.deepEqual([loadScenario('smiling', dir).days, loadScenario('smiling', dir).from], [2, ['week']]);
});

test('the command line: list, run by name with a change kept as a new scenario, and run an earlier run again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fennec-cli-'));
  mkdirSync(join(dir, 'scenarios'));
  writeFileSync(join(dir, 'scenarios', 'week.json'), JSON.stringify(BASE));
  writeFileSync(join(dir, 'fennec.sim.mjs'), [
    'export default {',
    '  name: "till", start: "2026-03-02T09:00:00Z", days: 3,',
    '  setup: ({ given }) => ({ cash: given.cash ?? 0, trade: 10 }),',
    '  tick: async w => { const d = await w.decide("open", {}); if (d.answer === "yes") w.state.cash += w.state.trade; },',
    '  actors: { keeper: { plays: "person", brief: "Open every day." } },',
    '  actorModel: async p => JSON.stringify({ answer: /Stay shut/.test(p.system + p.user) ? "no" : "yes", why: "As told." }),',
    '  decisions: { open: { by: "keeper", ask: "Open today?", answer: { answer: ["yes", "no"] }, fallback: () => ({ answer: "yes" }) } },',
    '  on: { trade: (w, data) => { w.state.trade = data.worth; } },',
    '  metrics: { cash: { read: w => w.state.cash, better: "up" } },',
    '};',
  ].join('\n'));
  const cli = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), ...args], { cwd: dir, encoding: 'utf8' });
  assert.match(cli('scenarios').stdout, /week\s+4 days · 2 events · A plain week\./);
  const first = cli('run', '--scenario', 'week', '--no-cache', '--out', 'runs/first');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(loadRun(join(dir, 'runs', 'first')).days[3]!.metrics.cash, 180);
  /* a change for this run, kept as a scenario that says only what differs */
  const shut = cli('run', '--scenario', 'week', '--brief-add', 'keeper=Stay shut.', '--days', '2', '--save-as', 'shut', '--against', 'runs/first', '--no-cache', '--out', 'runs/shut');
  assert.match(shut.stdout, /Kept as the scenario "shut"/);
  assert.match(shut.stdout, /did not run the same scenario: Days: 4 before, 2 now\. The instructions of the part "keeper" differ\./);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'scenarios', 'shut.json'), 'utf8')), { extends: 'week', actors: { keeper: { add: ['Stay shut.'] } }, days: 2 });
  assert.equal(loadRun(join(dir, 'runs', 'shut')).days[1]!.metrics.cash, 100);
  assert.match(cli('scenario', 'diff', 'week', 'shut').stdout, /Days: 4 before, 2 now\./);
  assert.match(cli('scenario', 'shut').stdout, /"builds_on": \[\s*"week"\s*\]/);
  /* an earlier run again, exactly: the same scenario, set against it, nothing worse */
  const again = cli('run', '--rerun', 'runs/shut', '--no-cache', '--out', 'runs/again');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.doesNotMatch(again.stdout, /did not run the same scenario/);
  assert.equal(loadRun(join(dir, 'runs', 'again')).scenario.digest, loadRun(join(dir, 'runs', 'shut')).scenario.digest);
  assert.match(cli('run', '--scenario', 'weak').stderr, /No scenario "weak"/);
});
