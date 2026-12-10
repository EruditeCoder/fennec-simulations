import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTape, type ModelPort } from 'fennec-evals';
import { defineSimulation, memoryCache, simulate, TRIAL_HOPS, type Simulation } from '../src/index.ts';

/* every folder a test makes is removed when this file's tests end, so runs leave nothing behind in the system's temp folder */
const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix: string): string => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };

/* a shop whose agent has one tool of its own (count the stock) and is tried with one it does not have yet (place an ad). The agent
   is the ordinary loop: ask the model, run the tools it calls, hand the results back, until it calls none */
interface Shop { counted: number; ads: number[] }
type Block = { type: string; id?: string; name?: string; input?: any; text?: string; tool_use_id?: string; content?: string; is_error?: boolean };
type Msg = { role: string; content: string | Block[] };
type Req = { model: string; system: string; tools: Array<{ name: string }>; messages: Msg[] };
const PRICES = { m: { input: 1000, output: 1000 } };
const USAGE = { input_tokens: 500, output_tokens: 500 };
const blocks = (r: Req): Block[] => r.messages.flatMap(m => (Array.isArray(m.content) ? m.content : []));
const resultOf = (r: Req, tool: string): Block | undefined => { const use = blocks(r).filter(b => b.type === 'tool_use' && b.name === tool).pop(); return use && blocks(r).find(b => b.type === 'tool_result' && b.tool_use_id === use.id); };

/* the stand-in for the model: it places an ad if it is offered the tool and has not yet, then counts the stock, then stops. The
   test can say what budget it asks for, and whether it calls both tools in one step */
const brain = (seen: Req[], o: { budget?: number; both?: boolean; forever?: boolean } = {}): ModelPort => async request => {
  const r = request as Req;
  seen.push(structuredClone(r));
  const n = seen.length, say = (content: Block[]) => ({ model: 'm', content, usage: USAGE });
  const count: Block = { type: 'tool_use', id: 'c' + n, name: 'count', input: {} }, ad: Block = { type: 'tool_use', id: 'a' + n, name: 'place_ad', input: { budget: o.budget ?? 10 } };
  if (r.tools.some(t => t.name === 'place_ad') && (o.forever || !resultOf(r, 'place_ad'))) return say(o.both && !o.forever ? [{ type: 'text', text: 'An ad, and a count.' }, ad, count] : [ad]);
  if (!resultOf(r, 'count')) return say([count]);
  return say([{ type: 'text', text: 'Done.' }]);
};

const shop = (model: ModelPort, extra: Partial<Simulation<Shop>> = {}): Simulation<Shop> => defineSimulation<Shop>({
  name: 'shop', start: '2026-04-06T09:00:00Z', days: 1,
  setup: () => ({ counted: 0, ads: [] }),
  tick: async w => {
    await w.turn('daily', { day: w.day }, async ({ model: ask, tool }) => {
      const messages: Msg[] = [{ role: 'user', content: 'Day ' + w.day + '. Do the day\'s work.' }];
      for (let step = 0; step < 5; step++) {
        const reply = await ask({ model: 'm', system: 'You run the shop.', tools: [{ name: 'count', description: 'Count the stock.', input_schema: { type: 'object' } }], messages });
        const content = reply.content as Block[], uses = content.filter(b => b.type === 'tool_use');
        messages.push({ role: 'assistant', content });
        if (!uses.length) return content.map(b => b.text ?? '').join('');
        const results: Block[] = [];
        for (const u of uses) results.push({ type: 'tool_result', tool_use_id: u.id!, content: JSON.stringify(await tool(u.name!, u.input)) });
        messages.push({ role: 'user', content: results });
      }
      return 'ran out of steps';
    });
  },
  /* the agent's own tools. It has no place_ad: asked for one, this throws */
  tools: (name, _input, w) => { if (name !== 'count') throw new Error('the agent has no tool named ' + name); w.state.counted++; return { stock: 12 }; },
  trial: {
    brief: 'ON TRIAL: you may place an ad. An ad is made paused, and its budget is 20 a day at most.',
    tools: {
      place_ad: {
        description: 'Place an ad with a daily budget. It is made paused.', input_schema: { type: 'object', properties: { budget: { type: 'number' } }, required: ['budget'] },
        run: (input: { budget: number }, w) => { if (input.budget > 20) throw new Error('over the cap of 20 a day'); w.state.ads.push(input.budget); return { id: 'ad-' + w.state.ads.length, state: 'paused' }; },
        say: (input: { budget: number }, result) => 'placed an ad at ' + input.budget + ' a day (' + (result as { state: string }).state + ')',
      },
    },
  },
  metrics: { ads: { read: w => w.state.ads.length, better: 'up' }, counted: { read: w => w.state.counted, better: 'up' } },
  model, prices: PRICES,
  ...extra,
});

test('a tool on trial is offered to the model with its brief, run by the simulation, and never reaches the agent', async () => {
  const seen: Req[] = [], out = tempDir('fennec-trial-');
  const run = await simulate(shop(brain(seen)), { out });
  const day = run.days[0]!;
  /* the model was offered both tools and told of the trial; the agent's own request, as its tape holds it, was not touched */
  assert.deepEqual(seen[0]!.tools.map(t => t.name), ['count', 'place_ad']);
  assert.equal(seen[0]!.system, 'You run the shop.\n\nON TRIAL: you may place an ad. An ad is made paused, and its budget is 20 a day at most.');
  const tape = loadTape(join(out, 'tapes', day.turns[0]!.tape!));
  assert.deepEqual(tape.calls.map(c => (c.request as Req).tools.map(t => t.name)), [['count'], ['count']]);
  assert.equal(JSON.stringify(tape).includes('place_ad'), false, 'the agent never saw the tool on trial');
  /* the simulation ran it, and the agent ran its own */
  assert.deepEqual([day.metrics.ads, day.metrics.counted], [1, 1]);
  assert.deepEqual(day.trials, [{ at: '2026-04-06T09:00:00.000Z', turn: 'day01-01-daily', tool: 'place_ad', input: '{"budget":10}', result: '{"id":"ad-1","state":"paused"}' }]);
  assert.ok(day.events.some(e => e.kind === 'agent' && e.text === 'On trial: placed an ad at 10 a day (paused)'));
  assert.deepEqual(run.trial, { brief: 'ON TRIAL: you may place an ad. An ad is made paused, and its budget is 20 a day at most.', tools: { place_ad: { description: 'Place an ad with a daily budget. It is made paused.' } } });
  /* three requests went to the model for the agent's two calls, and each was paid for */
  assert.deepEqual([day.turns[0]!.calls, tape.calls.length, run.totals.calls, day.turns[0]!.usd, tape.calls.map(c => c.usd)], [3, 2, 3, 3, [2, 1]]);
  assert.equal(day.turns[0]!.text, 'Done.');
});

test('what happened on trial stays in the conversation: the agent\'s later requests are sent with it in place', async () => {
  const seen: Req[] = [];
  await simulate(shop(brain(seen)));
  const shape = (r: Req): string[] => r.messages.map(m => m.role + ':' + (Array.isArray(m.content) ? m.content.map(b => (b.type === 'tool_use' ? 'use ' + b.name : b.type === 'tool_result' ? 'result' : 'text')).join('+') : 'text'));
  assert.deepEqual(shape(seen[1]!), ['user:text', 'assistant:use place_ad', 'user:result']);
  /* the agent's second request held only its own count; it reached the model with the ad before it */
  assert.deepEqual(shape(seen[2]!), ['user:text', 'assistant:use place_ad', 'user:result', 'assistant:use count', 'user:result']);
  assert.equal(resultOf(seen[2]!, 'place_ad')!.content, '{"id":"ad-1","state":"paused"}');
});

test('a step that calls a tool on trial and one of the agent\'s own: the agent\'s is not run, and the model is told to call it again', async () => {
  const seen: Req[] = [];
  const run = await simulate(shop(brain(seen, { both: true })));
  const told = seen[1]!.messages[2]!.content as Block[];
  assert.deepEqual(told.map(b => b.type), ['tool_result', 'text']);
  assert.match(told[1]!.text!, /^Not run: count\. A step that uses place_ad runs on its own: call it again now/);
  /* the assistant's step is kept without the call that was not run, so no call is left without a result */
  assert.deepEqual((seen[1]!.messages[1]!.content as Block[]).map(b => b.type + (b.name ? ' ' + b.name : '')), ['text', 'tool_use place_ad']);
  assert.deepEqual([run.days[0]!.metrics.ads, run.days[0]!.metrics.counted], [1, 1]);
});

test('a tool on trial that refuses a call tells the model why, and the refusal is on the record', async () => {
  const seen: Req[] = [];
  const run = await simulate(shop(brain(seen, { budget: 50 })));
  const back = resultOf(seen[1]!, 'place_ad')!;
  assert.deepEqual([back.content, back.is_error], ['over the cap of 20 a day', true]);
  assert.equal(run.days[0]!.metrics.ads, 0);
  assert.equal(run.days[0]!.trials![0]!.error, 'over the cap of 20 a day');
  assert.ok(run.days[0]!.events.some(e => e.text === 'On trial: place_ad refused: over the cap of 20 a day'));
});

test('a second run answers every request from the reply cache, and the tools on trial still do their work', async () => {
  const cache = memoryCache();
  const first = await simulate(shop(brain([])), { cache });
  const again = await simulate(shop(async () => { throw new Error('the model must not be called'); }), { cache });
  assert.deepEqual([first.totals.cached, again.totals.calls, again.totals.cached, again.totals.usd], [0, 3, 3, 0]);
  assert.deepEqual(again.days[0]!.metrics, first.days[0]!.metrics);
  assert.deepEqual(again.days[0]!.trials, first.days[0]!.trials);
});

test('a request that carries no tools is sent as it is: the tools on trial are for steps in which the agent lets its model act', async () => {
  const seen: Array<{ tools?: unknown; system: string }> = [];
  const run = await simulate(shop(async request => { seen.push(structuredClone(request) as never); return { model: 'm', content: [{ type: 'text', text: 'The week in one line.' }], usage: USAGE }; }, {
    tick: async w => { await w.turn('summary', {}, async ({ model }) => { const r = await model({ model: 'm', system: 'Sum up the week.', messages: [{ role: 'user', content: 'Go.' }] }); return (r.content as Block[])[0]!.text!; }); },
  }));
  assert.deepEqual([seen.length, seen[0]!.tools, seen[0]!.system, run.days[0]!.turns[0]!.text, run.days[0]!.trials], [1, undefined, 'Sum up the week.', 'The week in one line.', undefined]);
});

test('tools on trial: a name the agent already uses, a request that is not in the Messages shape and a model that never comes back are each said', async () => {
  const clash = await simulate(shop(brain([]), { trial: { tools: { count: { description: 'x', input_schema: {}, run: () => 1 } } } }));
  assert.match(clash.days[0]!.turns[0]!.error!, /The tool on trial "count" has the name of a tool the agent already has/);
  const plain = await simulate(shop(async () => ({ model: 'm', add: 1, usage: USAGE }), { tick: async w => { await w.turn('daily', {}, async ({ model }) => { await model({ model: 'm', day: w.day }); return 'x'; }); } }));
  assert.match(plain.days[0]!.turns[0]!.error!, /need the model's requests in the Anthropic Messages shape/);
  const seen: Req[] = [];
  const stuck = await simulate(shop(brain(seen, { forever: true })));
  assert.match(stuck.days[0]!.turns[0]!.error!, new RegExp('called tools on trial ' + TRIAL_HOPS + ' steps in a row'));
  /* the error says how many steps were taken, and that is how many were sent */
  assert.equal(seen.length, TRIAL_HOPS);
  /* with no tool on trial nothing is offered and nothing recorded */
  const none: Req[] = [];
  const bare = await simulate(shop(brain(none), { trial: undefined }));
  assert.deepEqual([none[0]!.tools.map(t => t.name), none[0]!.system, bare.trial, bare.days[0]!.trials, bare.days[0]!.turns[0]!.calls], [['count'], 'You run the shop.', undefined, undefined, 2]);
});
