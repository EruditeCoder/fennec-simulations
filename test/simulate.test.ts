import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTape, type ModelPort } from 'fennec-evals';
import { backwardDays, compareRuns, defineSimulation, dice, loadRun, memoryCache, pretendClock, renderRun, simulate, worse, writeRun, type Simulation } from '../src/index.ts';

/* every folder a test makes is removed when this file's tests end, so runs leave nothing behind in the system's temp folder */
const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix: string): string => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };

/* a small world: a counter the agent adds to once a day. Its model says how much to add; the test decides what the model says */
interface Counter { total: number; asked: number[]; closed: boolean }
const PRICES = { m: { input: 1000, output: 1000 } };
const says = (f: (system: string, day: number) => number): ModelPort => async req => ({ model: 'm', add: f(req.system, req.day), usage: { input_tokens: 500, output_tokens: 500 } });
const counter = (system: string, extra: Partial<Simulation<Counter>> = {}): Simulation<Counter> => defineSimulation<Counter>({
  name: 'counter', start: '2026-01-01T09:00:00Z', days: 6,
  setup: () => ({ total: 0, asked: [], closed: false }),
  tick: async w => {
    if (w.state.closed) return;
    const add = await w.turn('daily', { day: w.day }, async ({ model, tool }) => { const r = await model({ model: 'm', system, day: w.day }); await tool('add', { n: r.add }); return 'added ' + r.add; });
    w.note(add);
  },
  tools: (name, input, w) => { if (name !== 'add') throw new Error('no tool ' + name); w.state.total += input.n; w.state.asked.push(w.day); return { total: w.state.total }; },
  metrics: { total: { read: w => w.state.total, better: 'up' } },
  checks: [{ name: 'added something', run: day => (day.turns.some(t => t.text !== 'added 0') ? true : { pass: false, note: 'nothing added' }) }],
  model: says(() => 1), prices: PRICES,
  ...extra,
});

test('the pretend clock only moves when moved, and never backward; the dice repeat for a seed', () => {
  const c = pretendClock('2026-01-01T00:00:00Z');
  c.advance(90_000);
  assert.equal(c.iso(), '2026-01-01T00:01:30.000Z');
  assert.throws(() => c.advance(-1), /only moves forward/);
  assert.throws(() => pretendClock('not a date'), /not a date/);
  const a = dice(7), b = dice(7), other = dice(8);
  const xs = [a(), a(), a()];
  assert.deepEqual(xs, [b(), b(), b()]);
  assert.notDeepEqual(xs, [other(), other(), other()]);
  assert.ok(xs.every(x => x >= 0 && x < 1));
});

test('a run: one record a day with its date, its turn, its reading and its verdict, and the same seed gives the same run', async () => {
  const run = await simulate(counter('s'));
  assert.deepEqual(run.days.map(d => [d.day, d.date, d.verdict, d.metrics.total]), [[1, '2026-01-01', 'good', 1], [2, '2026-01-02', 'good', 2], [3, '2026-01-03', 'good', 3], [4, '2026-01-04', 'good', 4], [5, '2026-01-05', 'good', 5], [6, '2026-01-06', 'good', 6]]);
  assert.deepEqual(run.days[0]!.turns.map(t => [t.id, t.kind, t.text, t.calls, t.tools, t.usd]), [['day01-01-daily', 'daily', 'added 1', 1, ['add'], 1]]);
  assert.deepEqual(run.totals, { good: 6, bad: 0, turns: 6, calls: 6, cached: 0, usd: 6, maxUsd: null, decided: { model: 0, scenario: 0, rule: 0 }, actorUsd: 0 });
  assert.equal(run.stopped, null);
  const again = await simulate(counter('s'));
  assert.deepEqual(again.days, run.days);
});

test('a day is bad when a check fails or an invariant breaks, and the check\'s note is kept', async () => {
  const run = await simulate(counter('s', { model: says((_s, day) => (day === 3 ? 0 : day === 5 ? -100 : 1)), invariants: w => (w.state.total < 0 ? ['the total is below zero'] : []) }));
  assert.deepEqual(run.days.map(d => d.verdict), ['good', 'good', 'bad', 'good', 'bad', 'bad']);
  assert.deepEqual(run.days[2]!.checks, [{ name: 'added something', pass: false, note: 'nothing added' }]);
  assert.deepEqual(run.days[4]!.broken, ['the total is below zero']);
  assert.deepEqual(backwardDays(run, 'total'), [5]);
  const none = await simulate(counter('s', { checks: [] }));
  assert.deepEqual([...new Set(none.days.map(d => d.verdict))], ['unchecked']);
});

test('rules: one fires on its day, one on every day its test names, one a set time after its condition first holds, and each is noted', async () => {
  const run = await simulate(counter('s', { rules: [
    { name: 'A bonus arrives.', day: 2, do: w => { w.state.total += 10; } },
    { name: 'Every other day.', day: d => d % 2 === 1, do: () => {} },
    { name: 'The counter closes.', when: w => w.state.total >= 12, afterDays: 2, do: w => { w.state.closed = true; } },
  ] }));
  /* a condition is looked at when a step begins: the total passed 12 during day 2, so it is first seen holding on day 3, and two
     days after that is day 5. From then the counter is closed and the agent takes no turn */
  assert.deepEqual(run.days.map(d => d.events.filter(e => !e.text.startsWith('added')).map(e => e.text)), [['Every other day.'], ['A bonus arrives.'], ['Every other day.'], [], ['Every other day.', 'The counter closes.'], []]);
  assert.deepEqual(run.days.map(d => d.turns.length), [1, 1, 1, 1, 0, 0]);
  assert.deepEqual(run.days.map(d => d.metrics.total), [1, 12, 13, 14, 14, 14]);
});

test('a scenario: each curated event fires on its day in the step its hour lies in, in hour order, stamped with the pretend time', async () => {
  const sim = counter('s', {
    stepsPerDay: 4, // steps at 09:00, 15:00, 21:00, 03:00
    on: { gift: (w, data) => { w.state.total += data.n; }, visit: () => {} },
    scenario: [
      { day: 2, hour: 13, type: 'gift', name: 'A late gift of 5.', data: { n: 5 } },
      { day: 2, hour: 7, type: 'gift', name: 'An early gift of 100.', data: { n: 100 } },
      { day: 2, hour: 12, type: 'visit', who: 'person' },
      { day: 9, type: 'gift', data: { n: 1000 } },
    ],
  });
  const run = await simulate(sim, { days: 3 });
  const curated = run.days.map(d => d.events.filter(e => e.kind !== 'note').map(e => [e.at.slice(11, 16), e.kind, e.text]));
  /* hour 7 lies in the second step (15:00), hours 12 and 13 in the third (21:00); a day the run never reaches never fires */
  assert.deepEqual(curated, [[], [['15:00', 'world', 'An early gift of 100.'], ['21:00', 'person', 'visit'], ['21:00', 'world', 'A late gift of 5.']], []]);
  assert.deepEqual(run.days.map(d => d.metrics.total), [4, 113, 117]);
  /* a scenario passed at run time takes the place of the simulation's own */
  const other = await simulate(sim, { days: 3, scenario: [{ day: 1, type: 'gift', data: { n: 7 } }] });
  assert.deepEqual(other.days.map(d => d.metrics.total), [11, 15, 19]);
});

test('a scenario naming a type the simulation cannot handle is refused before anything runs, with the types it can', async () => {
  let ran = 0;
  const sim = counter('s', { on: { gift: () => {} }, scenario: [{ day: 1, type: 'strike' }], setup: () => { ran++; return { total: 0, asked: [], closed: false }; } });
  await assert.rejects(simulate(sim), /type "strike", and the simulation has no handler for it\. It handles: gift \(and decide and brief, which are built in\)\./);
  assert.equal(ran, 0);
  await assert.rejects(simulate(counter('s', { on: { gift: () => {} }, scenario: [{ day: 0, type: 'gift' }] })), /has no day/);
  await assert.rejects(simulate(counter('s', { on: { gift: () => {} }, scenario: [{ day: 1, hour: 30, type: 'gift' }] })), /hour is not between 0 and 23/);
});

test('a metric with nothing to read is a gap, never a zero', async () => {
  const run = await simulate(counter('s', { metrics: { late: { read: w => (w.day < 3 ? null : w.state.total), better: 'up' } } }));
  assert.deepEqual(run.days.map(d => d.metrics.late), [null, null, 3, 4, 5, 6]);
  assert.deepEqual(backwardDays(run, 'late'), []);
});

test('the reply cache: a second run of the same simulation pays for nothing, and a changed prompt pays for everything after it', async () => {
  const cache = memoryCache();
  let paid = 0;
  const model: ModelPort = async req => { paid++; return says(() => 1)(req); };
  const first = await simulate(counter('s', { model }), { cache });
  assert.deepEqual([paid, first.totals.cached, first.totals.usd], [6, 0, 6]);
  const second = await simulate(counter('s', { model }), { cache });
  assert.deepEqual([paid, second.totals.cached, second.totals.usd, second.days[0]!.turns[0]!.cached], [6, 6, 0, 1]);
  assert.deepEqual(second.days.map(d => d.metrics), first.days.map(d => d.metrics));
  const changed = await simulate(counter('a new prompt', { model }), { cache });
  assert.deepEqual([paid, changed.totals.cached, changed.totals.usd], [12, 0, 6]);
  /* with no model at all, a cached run still plays, and a request the cache never saw is an error the day records */
  const offline = await simulate(counter('s', { model: undefined }), { cache });
  assert.equal(offline.totals.cached, 6);
  const lost = await simulate(counter('never sent', { model: undefined }), { cache, days: 1 });
  assert.match(lost.days[0]!.events.map(e => e.text).join(), /no model, and the reply cache has no answer/);
});

test('the spend cap: the run stops before the call that would cross it, says so, and keeps the days it finished', async () => {
  const run = await simulate(counter('s'), { maxUsd: 3.5 });
  assert.deepEqual(run.stopped, { day: 4, why: 'the spend cap of $3.50 ($3.00 spent)' });
  assert.deepEqual(run.days.map(d => d.verdict), ['good', 'good', 'good', 'unfinished']);
  assert.equal(run.totals.usd, 3);
  assert.match(run.days[3]!.turns[0]!.error!, /Stopped before it finished/);
  await assert.rejects(simulate(counter('s', { prices: undefined }), { maxUsd: 1 }), /needs prices/);
});

test('the spend cap reached inside a rule stops the run there and keeps it, as it does anywhere else', async () => {
  /* each day a rule asks a played part to decide, at $1 a call, and the agent's own call costs $1: $2 a day */
  const sim = counter('s', {
    actors: { boss: { plays: 'person', brief: 'Say yes.' } },
    decisions: { go: { by: 'boss', ask: 'Go on?', answer: { answer: ['yes', 'no'] }, fallback: () => ({ answer: 'yes' }) } },
    actorModel: async () => ({ text: JSON.stringify({ answer: 'yes', why: 'Fine.' }), usd: 1 }),
    rules: [{ name: 'The boss is asked.', day: () => true, do: async w => { await w.decide('go', { day: w.day }); } }],
  });
  const run = await simulate(sim, { maxUsd: 1.5 });
  assert.deepEqual(run.stopped, { day: 2, why: 'the spend cap of $1.50 ($2.00 spent)' });
  assert.deepEqual(run.days.map(d => [d.day, d.verdict, d.turns.length]), [[1, 'good', 1], [2, 'unfinished', 0]]);
  assert.deepEqual([run.totals.usd, run.totals.actorUsd], [2, 1]);
});

test('world.stop ends the run after the step it is called in, with its reason, and keeps the day', async () => {
  const run = await simulate(counter('s', { tick: async w => { w.state.total += 1; if (w.day === 3) { w.stop('the provider is out of quota'); w.stop('a second reason is not kept'); } } }));
  assert.deepEqual(run.stopped, { day: 3, why: 'the provider is out of quota' });
  assert.deepEqual(run.days.map(d => [d.day, d.verdict, d.metrics.total]), [[1, 'bad', 1], [2, 'bad', 2], [3, 'unfinished', 3]]);
});

test('stopAfterBad ends a run that is going nowhere', async () => {
  const run = await simulate(counter('s', { model: says((_s, day) => (day >= 2 ? 0 : 1)) }), { stopAfterBad: 2 });
  assert.deepEqual(run.days.map(d => d.verdict), ['good', 'bad', 'bad']);
  assert.deepEqual(run.stopped, { day: 3, why: '2 bad days in a row' });
});

test('a turn that throws is a fact of its day, and the run goes on', async () => {
  const run = await simulate(counter('s', { model: async req => { if (req.day === 2) throw new Error('the model is down'); return says(() => 1)(req); } }));
  assert.equal(run.days.length, 6);
  assert.equal(run.days[1]!.turns[0]!.error, 'the model is down');
  assert.match(run.days[1]!.events.map(e => e.kind + ' ' + e.text).join(), /agent The agent's beat failed: the model is down/);
  assert.deepEqual(run.days.map(d => d.metrics.total), [1, 1, 2, 3, 4, 5]);
});

test('tapes: every turn is kept as a fennec-evals tape that loads clean, stamped with the pretend time', async () => {
  const out = tempDir('fennec-simulations-');
  const run = await simulate(counter('s'), { out, days: 2 });
  assert.deepEqual(readdirSync(join(out, 'tapes')).sort(), ['day01-01-daily.tape.json', 'day02-01-daily.tape.json']);
  const tape = loadTape(join(out, 'tapes', run.days[1]!.turns[0]!.tape!));
  assert.deepEqual([tape.agent, tape.kind, tape.at, tape.output, tape.meta?.day], ['counter', 'daily', '2026-01-02T09:00:00.000Z', 'added 1', 2]);
  assert.deepEqual(tape.tools.map(c => [c.name, c.input, c.result]), [['add', { n: 1 }, { total: 2 }]]);
  const kept = await simulate(counter('s'), { days: 1 });
  assert.equal(kept.days[0]!.turns[0]!.tape, undefined);
});

test('variants: a named one overrides the simulation, and an unknown name is refused with the names there are', async () => {
  const sim = { ...counter('s'), variants: { double: { model: says(() => 2), note: 'Adds two a day.' } } };
  const run = await simulate(sim, { variant: 'double' });
  assert.deepEqual([run.variant, run.note, run.days[5]!.metrics.total], ['double', 'Adds two a day.', 12]);
  await assert.rejects(simulate(sim, { variant: 'triple' }), /No variant named "triple"\. The simulation has: double/);
});

test('run against run: days turned good and bad, where each metric ends, and the first day the runs part', async () => {
  const before = await simulate(counter('s', { model: says((_s, day) => (day === 2 ? 0 : 1)) }));
  const after = await simulate(counter('s', { model: says((_s, day) => (day === 5 ? 0 : day === 4 ? 3 : 1)) }));
  const c = compareRuns(before, after);
  assert.deepEqual(c.days.map(d => d.change), ['same', 'fixed', 'same', 'same', 'broke', 'same']);
  assert.deepEqual([c.fixed, c.broke, c.partsAt], [1, 1, 2]);
  assert.deepEqual(c.metrics, [{ name: 'total', better: 'up', before: 5, after: 7, change: 'better', backwardBefore: 0, backwardAfter: 0 }]);
  assert.equal(worse(c), true);
  const same = compareRuns(before, before);
  assert.deepEqual([same.partsAt, same.fixed, same.broke, worse(same)], [null, 0, 0, false]);
  const down = compareRuns(after, before);
  assert.deepEqual([down.metrics[0]!.change, worse(down)], ['worse', true]);
});

test('the report: a run is written and read back, and text from a run cannot close the data block or become markup', async () => {
  const nasty = '</script><img src=x onerror=alert(1)>';
  const sim = counter('s', { tick: async w => { w.note(nasty); await w.turn('daily', null, async ({ model }) => { await model({ model: 'm', system: 's', day: w.day }); return nasty; }); } });
  const run = await simulate(sim, { days: 2 });
  const dir = tempDir('fennec-simulations-');
  const page = writeRun(run, dir, run);
  assert.ok(existsSync(page));
  assert.deepEqual(loadRun(dir).days, run.days);
  const html = renderRun(run, run);
  const data = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)![1]!;
  assert.ok(!data.includes('<'));
  assert.equal(JSON.parse(data).run.days[0].turns[0].text, nasty);
  assert.equal(JSON.parse(data).cmp.partsAt, null);
  assert.equal(html.split('<img').length, 1);
  assert.throws(() => loadRun(join(dir, 'report.html')), /./);
});
