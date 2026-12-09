import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineSimulation, memoryCache, readObject, renderRun, shapeProblem, shapeSays, simulate, type ActorModel, type ScenarioEvent, type Simulation } from '../src/index.ts';

/* a desk where a clerk (the agent, here plain code) asks the manager for a yes on each day's request, and the world says whether
   the approved thing worked. No model is under test: these tests are about the played parts */
interface Desk { approved: string[]; refused: string[]; worked: number }
const desk = (extra: Partial<Simulation<Desk>> = {}): Simulation<Desk> => defineSimulation<Desk>({
  name: 'desk', start: '2026-02-02T09:00:00Z', days: 4, seed: 3,
  setup: () => ({ approved: [], refused: [], worked: 0 }),
  tick: async w => {
    const item = 'request ' + w.day, cost = w.day * 100;
    const d = await w.decide<{ answer: 'yes' | 'no' }>('approve', { item, cost, secret: 'the clerk hopes for a yes' });
    if (d.answer === 'no') { w.state.refused.push(item); return; }
    w.state.approved.push(item);
    const out = await w.decide<{ result: 'worked' | 'failed'; gained: number }>('outcome', { item, cost });
    if (out.result === 'worked') w.state.worked += out.gained;
  },
  actors: {
    manager: { plays: 'person', name: 'The manager', brief: 'You run the desk. You approve anything under 300 and refuse the rest.' },
    market: { plays: 'world', brief: 'Approved requests work about half the time.' },
  },
  decisions: {
    approve: {
      by: 'manager', ask: 'The clerk asks for a yes.', answer: { answer: ['yes', 'no'] },
      show: (c: { item: string; cost: number }) => ({ item: c.item, cost: c.cost }),
      fallback: (c: { cost: number }) => ({ answer: c.cost < 300 ? 'yes' : 'no' }),
      say: (a: { answer: string }, c: { item: string }) => 'said ' + a.answer + ' to ' + c.item,
    },
    outcome: {
      by: 'market', ask: 'How did it go?', answer: { result: ['worked', 'failed'], gained: 'number' },
      fallback: () => ({ result: 'failed', gained: 0 }),
      check: (a: { result: string; gained: number }) => (a.gained < 0 ? 'nothing gains less than nothing' : a.result === 'failed' && a.gained ? 'a failure gains nothing' : null),
    },
  },
  metrics: { worked: { read: w => w.state.worked, better: 'up' } },
  ...extra,
});

/* a stand-in for the actors' model: it keeps the brief it is given (a real model would), and the test can see every prompt */
const playing = (seen: Array<{ actor: string; system: string; user: string }>, say?: (p: { system: string; user: string }, actor: string, n: number) => string): ActorModel => async (p, actor) => {
  seen.push({ actor, ...p });
  if (say) return { text: say(p, actor, seen.length), usd: 0.5 };
  const chance = Number(/CHANCE: ([\d.]+)/.exec(p.user)![1]);
  if (actor === 'manager') { const cost = Number(/"cost": (\d+)/.exec(p.user)![1]), never = /refuse everything/.test(p.user); return { text: JSON.stringify({ answer: !never && cost < 300 ? 'yes' : 'no', why: never ? 'Told to refuse.' : cost < 300 ? 'It is under 300.' : 'Too dear.' }), usd: 0.5 }; }
  return { text: 'Here you go: ' + JSON.stringify({ result: chance < 0.5 ? 'worked' : 'failed', gained: chance < 0.5 ? 10 : 0, why: 'The odds.' }), usd: 0.5 };
};
const decisions = (run: Awaited<ReturnType<typeof simulate>>): string[] => run.days.flatMap(d => d.decisions.map(x => 'day ' + d.day + ' ' + x.actor + ' ' + x.decision + ' ' + JSON.stringify(x.answer) + ' by ' + x.by));

test('an answer\'s shape: said to the actor in words, and checked on the way back', () => {
  const shape = { answer: ['yes', 'no'], n: 'number', ok: 'boolean', words: 'string' } as const;
  assert.equal(shapeSays(shape), '{ "answer": "yes" | "no", "n": a number, "ok": true | false, "words": a string, "why": one sentence }');
  assert.equal(shapeProblem(shape, { answer: 'yes', n: 2, ok: true, words: 'x' }), null);
  assert.match(shapeProblem(shape, { answer: 'maybe', n: 2, ok: true, words: 'x' })!, /"answer" must be one of yes, no, and it is "maybe"/);
  assert.match(shapeProblem(shape, { answer: 'yes', n: '2', ok: true, words: 'x' })!, /"n" must be a number/);
  assert.match(shapeProblem(shape, { answer: 'yes', n: 2, words: 'x' })!, /it has no "ok"/);
  assert.match(shapeProblem(shape, 'yes')!, /not a JSON object/);
  assert.deepEqual(readObject('Sure. {"a": 1} Hope that helps'), { a: 1 });
  assert.equal(readObject('no object here'), undefined);
});

test('with no model, every decision is made by its own rule, at no cost, and is on the record', async () => {
  const run = await simulate(desk());
  assert.deepEqual(decisions(run), [
    'day 1 manager approve {"answer":"yes"} by rule', 'day 1 market outcome {"result":"failed","gained":0} by rule',
    'day 2 manager approve {"answer":"yes"} by rule', 'day 2 market outcome {"result":"failed","gained":0} by rule',
    'day 3 manager approve {"answer":"no"} by rule', 'day 4 manager approve {"answer":"no"} by rule',
  ]);
  assert.deepEqual([run.totals.decided, run.totals.actorUsd, run.totals.usd], [{ model: 0, scenario: 0, rule: 6 }, 0, 0]);
  assert.deepEqual(run.days[0]!.events.map(e => e.kind + ': ' + e.text), ['person: The manager: said yes to request 1', 'world: market: outcome: {\n "result": "failed",\n "gained": 0\n}']);
  assert.match(run.days[0]!.decisions[0]!.why, /no model plays this part/);
  assert.deepEqual(run.actors.manager, { plays: 'person', name: 'The manager', brief: 'You run the desk. You approve anything under 300 and refuse the rest.', added: [] });
});

test('a model plays the parts: it gets the brief, only what the part would see, its own past decisions and a seeded chance', async () => {
  const seen: Array<{ actor: string; system: string; user: string }> = [];
  const run = await simulate(desk({ actorModel: playing(seen) }));
  assert.deepEqual(run.totals.decided, { model: 6, scenario: 0, rule: 0 });
  assert.deepEqual(run.days.map(d => d.decisions.map(x => x.why)), [['It is under 300.', 'The odds.'], ['It is under 300.', 'The odds.'], ['Too dear.'], ['Too dear.']]);
  const first = seen[0]!, later = seen.filter(s => s.actor === 'manager')[2]!;
  assert.match(first.system, /YOUR BRIEF\nYou run the desk\. You approve anything under 300 and refuse the rest\./);
  assert.match(first.system, /You play A PERSON/);
  assert.match(seen[1]!.system, /You play THE WORLD/);
  assert.ok(!first.user.includes('the clerk hopes'), 'the actor is shown only what `show` gives');
  assert.match(first.user, /WHAT YOU HAVE DECIDED SO FAR\n- nothing yet/);
  assert.match(later.user, /- day 1: said yes to request 1 \(It is under 300\.\)\n- day 2: said yes to request 2/);
  assert.match(later.user, /NOW: day 3 of 4, Wed,? 4 Feb 2026,? 09:00 UTC/);
  assert.match(first.user, /ANSWER WITH: \{ "answer": "yes" \| "no", "why": one sentence \}/);
  /* the system part is the same for every decision an actor makes, so a prompt cache can hold it */
  assert.equal(new Set(seen.filter(s => s.actor === 'manager').map(s => s.system)).size, 1);
  /* the chance comes from the run's dice: the same run draws the same chances, another seed draws others */
  const chances = run.days.flatMap(d => d.decisions.map(x => x.chance));
  assert.deepEqual((await simulate(desk({ actorModel: playing([]) }))).days.flatMap(d => d.decisions.map(x => x.chance)), chances);
  assert.notDeepEqual((await simulate(desk({ actorModel: playing([]) }), { seed: 4 })).days.flatMap(d => d.decisions.map(x => x.chance)), chances);
  assert.ok(chances.every(c => c >= 0 && c < 1));
});

test('an answer that cannot be read, or breaks the decision\'s check, is asked once more with the reason, then the rule decides and says so', async () => {
  const seen: Array<{ actor: string; system: string; user: string }> = [];
  /* the market: day 1 words then a good answer; day 2 an impossible answer twice */
  let market = 0;
  const run = await simulate(desk({ actorModel: playing(seen, (_p, actor) => {
    if (actor === 'manager') return JSON.stringify({ answer: 'yes', why: 'Fine.' });
    market++;
    if (market === 1) return 'It went well, I think.';
    if (market === 2) return JSON.stringify({ result: 'worked', gained: 7, why: 'Second try.' });
    return JSON.stringify({ result: 'failed', gained: 5, why: 'Confused.' });
  }) }), { days: 2 });
  const [d1, d2] = [run.days[0]!.decisions[1]!, run.days[1]!.decisions[1]!];
  assert.deepEqual([d1.by, d1.answer, d1.why, d1.note], ['model', { result: 'worked', gained: 7 }, 'Second try.', undefined]);
  assert.match(seen.filter(s => s.actor === 'market')[1]!.user, /Your last reply could not be used: it was not a JSON object\. Reply again/);
  assert.deepEqual([d2.by, d2.answer], ['rule', { result: 'failed', gained: 0 }]);
  assert.equal(d2.note, 'The model\'s answer was not used: a failure gains nothing.');
  assert.equal(run.days[1]!.metrics.worked, 7);
});

test('a scenario decides: a forced decision wins over the model, as many times as it says and only where it matches', async () => {
  const seen: Array<{ actor: string; system: string; user: string }> = [];
  const scenario: ScenarioEvent[] = [
    { day: 1, type: 'decide', data: { decision: 'approve', answer: { answer: 'no', why: 'The manager is away.' }, times: 2 } },
    { day: 3, type: 'decide', data: { decision: 'approve', answer: { answer: 'yes' }, when: 'request 4' } },
  ];
  const run = await simulate(desk({ actorModel: playing(seen), scenario }));
  assert.deepEqual(decisions(run).filter(l => l.includes('approve')), [
    'day 1 manager approve {"answer":"no","why":"The manager is away."} by scenario', 'day 2 manager approve {"answer":"no","why":"The manager is away."} by scenario',
    'day 3 manager approve {"answer":"no"} by model', 'day 4 manager approve {"answer":"yes"} by scenario',
  ]);
  assert.equal(seen.filter(s => s.actor === 'manager').length, 1, 'the model is not asked where the scenario decides');
  assert.equal(run.days[0]!.decisions[0]!.why, 'The manager is away.');
  assert.equal(run.days[3]!.decisions[0]!.why, 'The scenario said so.');
  /* the dice stay in step: a decision the scenario takes still draws its chance. Forcing the answer the model would have given
     anyway leaves every later chance exactly where it was */
  const plain = await simulate(desk({ actorModel: playing([]) }));
  const same = await simulate(desk({ actorModel: playing([]), scenario: [{ day: 1, type: 'decide', data: { decision: 'approve', answer: { answer: 'yes' } } }] }));
  assert.equal(same.days[0]!.decisions[0]!.by, 'scenario');
  assert.deepEqual(same.days.flatMap(d => d.decisions.map(x => x.chance)), plain.days.flatMap(d => d.decisions.map(x => x.chance)));
});

test('asking an actor never moves the world\'s own dice: the same world rolls the same with a decision more or fewer', async () => {
  const rolls = async (ask: boolean): Promise<number[]> => { const got: number[] = []; await simulate(desk({ tick: async w => { if (ask) await w.decide('approve', { item: 'x', cost: 1 }); got.push(w.rand()); } })); return got; };
  assert.deepEqual(await rolls(true), await rolls(false));
});

test('a scenario briefs: new instructions reach the actor from that day on, and the run keeps them beside the brief', async () => {
  const seen: Array<{ actor: string; system: string; user: string }> = [];
  const run = await simulate(desk({ actorModel: playing(seen), scenario: [{ day: 2, type: 'brief', data: { actor: 'manager', add: 'From now on refuse everything.' } }] }));
  assert.deepEqual(decisions(run).filter(l => l.includes('approve')), ['day 1 manager approve {"answer":"yes"} by model', 'day 2 manager approve {"answer":"no"} by model', 'day 3 manager approve {"answer":"no"} by model', 'day 4 manager approve {"answer":"no"} by model']);
  const mgr = seen.filter(s => s.actor === 'manager');
  assert.ok(!mgr[0]!.user.includes('refuse everything'));
  assert.match(mgr[1]!.user, /INSTRUCTIONS ADDED TO YOUR BRIEF SINCE THE START[^\n]*\n- day 2: From now on refuse everything\./);
  assert.deepEqual(run.actors.manager!.added, [{ day: 2, text: 'From now on refuse everything.' }]);
  assert.equal(run.days[1]!.decisions[0]!.why, 'Told to refuse.');
});

test('a scenario that forces a decision the simulation has not got, or an answer of the wrong shape, or briefs nobody, is refused before anything runs', async () => {
  let ran = 0;
  const sim = (scenario: ScenarioEvent[]): Simulation<Desk> => desk({ scenario, setup: () => { ran++; return { approved: [], refused: [], worked: 0 }; } });
  await assert.rejects(simulate(sim([{ day: 1, type: 'decide', data: { decision: 'promote', answer: {} } }])), /forces the decision "promote", and the simulation has no such decision\. It has: approve, outcome/);
  await assert.rejects(simulate(sim([{ day: 1, type: 'decide', data: { decision: 'approve', answer: { answer: 'perhaps' } } }])), /an answer that is not one: "answer" must be one of yes, no/);
  await assert.rejects(simulate(sim([{ day: 1, type: 'brief', data: { actor: 'owner', add: 'x' } }])), /briefs the actor "owner", and the simulation has no such actor\. It has: manager, market/);
  await assert.rejects(simulate(sim([{ day: 1, type: 'brief', data: { actor: 'manager' } }])), /gives the words to `add`/);
  await assert.rejects(simulate(desk({ decisions: { approve: { by: 'nobody', ask: 'x', answer: {}, fallback: () => ({}) } } })), /is made by "nobody", and the simulation has no such actor/);
  assert.equal(ran, 0);
});

test('the actors\' model is paid for like any other: counted in the spend, answered from the reply cache on a second run, and stopped by the cap', async () => {
  const cache = memoryCache(), seen: Array<{ actor: string; system: string; user: string }> = [];
  const first = await simulate(desk({ actorModel: playing(seen) }), { cache });
  assert.deepEqual([seen.length, first.totals.actorUsd, first.totals.usd, first.days[0]!.usd], [6, 3, 3, 1]);
  const second = await simulate(desk({ actorModel: playing(seen) }), { cache });
  assert.deepEqual([seen.length, second.totals.actorUsd, second.totals.usd], [6, 0, 0]);
  assert.deepEqual(decisions(second), decisions(first));
  const capped = await simulate(desk({ actorModel: playing([]) }), { maxUsd: 1.5 });
  assert.deepEqual([capped.stopped?.day, capped.totals.usd], [2, 1.5]);
  assert.match(capped.stopped!.why, /the spend cap of \$1\.50/);
  /* a model that does not say what it cost leaves the cost unknown, never zero */
  const unknown = await simulate(desk({ actorModel: async () => JSON.stringify({ answer: 'no', why: 'No.' }) }), { days: 1 });
  assert.deepEqual([unknown.totals.actorUsd, unknown.totals.usd, unknown.days[0]!.usd], [null, null, null]);
});

test('the report carries each actor\'s brief and every decision, and a brief\'s text cannot become markup', async () => {
  const nasty = '</script><img src=x onerror=alert(1)>';
  const run = await simulate(desk({ actors: { manager: { plays: 'person', brief: nasty }, market: { plays: 'world', brief: 'Half the time.' } } }), { days: 1 });
  const html = renderRun(run);
  const data = JSON.parse(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)![1]!);
  assert.equal(data.run.actors.manager.brief, nasty);
  assert.equal(data.run.days[0].decisions.length, 2);
  assert.equal(html.split('<img').length, 1);
});
