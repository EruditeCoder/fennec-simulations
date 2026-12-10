/**
 * Thirty days of a made-up shop, to show the whole loop with no API key. An agent reorders stock every morning. Its "model" is a
 * script that follows the rules it finds in its prompt, so every run is free and repeatable. Swap `scriptedModel` for a real model
 * call and nothing else here changes.
 *
 * The shop's owner is a PLAYED PART: every order goes to the owner for a yes, and the owner decides from a brief ("refuse an order
 * the shop cannot pay for"). Here a script plays the owner too, so the example stays free; with a real model you would write only
 * the brief.
 *
 * Three prompts are tried. The first reorders an item only when it has run out. The second keeps five days of cover, which stops
 * the empty shelves, and then a supplier strike (one of four curated events in scenarios/strike.json) shows its flaw: it orders the same goods again every morning while they are late.
 * The third counts what is already on order.
 */
import { join } from 'node:path';
import { defineSimulation, loadScenario, type ActorModel, type World } from '../../src/index.ts';
import type { ModelPort, Ports } from 'fennec-evals';

type Item = 'tent' | 'stove' | 'lamp';
const ITEMS: Record<Item, { price: number; cost: number; demand: number }> = {
  tent: { price: 60, cost: 35, demand: 2 },
  stove: { price: 30, cost: 18, demand: 3 },
  lamp: { price: 12, cost: 6, demand: 5 },
};
interface Shop {
  stock: Record<Item, number>;
  cash: number;
  onOrder: Array<{ item: Item; qty: number; arrives: number }>;
  sold: Array<Record<Item, number>>;
  lost: number;
  soldOutToday: Item[];
  leadDays: number;
  lampRush: boolean;
}

const PROMPTS = {
  'when empty': 'You keep the stock of the Example Camping Shop. Reorder an item when it runs out.',
  'five days of cover': 'You keep the stock of the Example Camping Shop. Keep 5 days of cover for every item.',
  'cover, counting orders': 'You keep the stock of the Example Camping Shop. Keep 5 days of cover for every item. Count what is on order.',
};

/* ---- the stand-in model: reads the prompt's rules and the stock report, and decides as a model would ---- */
interface Block { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown>; content?: string }
const sizeOf = (v: unknown): number => Math.ceil(JSON.stringify(v).length / 4);
const scriptedModel: ModelPort = async (request: { model: string; system: string; messages: Array<{ role: string; content: string | Block[] }> }) => {
  const results = request.messages.flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(b => b.type === 'tool_result');
  const reply = (content: Block[], stop: string) => ({ model: request.model, content, stop_reason: stop, usage: { input_tokens: sizeOf(request), output_tokens: sizeOf(content) } });
  if (!results.length) return reply([{ type: 'tool_use', id: 'call_1', name: 'stock_report', input: {} }], 'tool_use');
  if (results.length > 1) {
    const asked = results.slice(1).map(r => JSON.parse(r.content!) as { item: string; qty: number; refused?: string });
    const placed = asked.filter(p => !p.refused), refused = asked.filter(p => p.refused);
    const text = [placed.length ? 'Ordered ' + placed.map(p => p.qty + ' ' + p.item + 's').join(', ') + '.' : '', refused.length ? 'The owner refused ' + refused.map(p => p.qty + ' ' + p.item + 's').join(', ') + '.' : ''].filter(Boolean).join(' ');
    return reply([{ type: 'text', text }], 'end_turn');
  }
  const report = JSON.parse(results[0]!.content!) as { stock: Record<Item, number>; on_order: Record<Item, number>; daily_sales: Record<Item, number> };
  const cover = Number(/Keep (\d+) days of cover/.exec(request.system)?.[1] ?? 0), counts = /Count what is on order/.test(request.system);
  const orders: Block[] = [];
  for (const item of Object.keys(report.stock) as Item[]) {
    const have = report.stock[item] + (counts ? report.on_order[item] : 0), rate = Math.max(1, report.daily_sales[item]);
    const qty = cover ? (have < cover * rate ? Math.ceil(2 * cover * rate - have) : 0) : report.stock[item] === 0 && report.on_order[item] === 0 ? 10 : 0;
    if (qty > 0) orders.push({ type: 'tool_use', id: 'call_' + (orders.length + 2), name: 'place_order', input: { item, qty } });
  }
  return orders.length ? reply(orders, 'tool_use') : reply([{ type: 'text', text: 'Nothing to order today.' }], 'end_turn');
};

/* ---- the stand-in for the model that plays the owner: it keeps the brief below, as a model would. With a real model, this function
   is one call to it and the brief does the rest ---- */
const scriptedOwner: ActorModel = async prompt => {
  const shown = JSON.parse(/WHAT YOU ARE SHOWN\n([\s\S]*?)\n\nCHANCE/.exec(prompt.user)![1]!) as { cost: number; cash: number };
  if (/say yes to every order/i.test(prompt.system + prompt.user)) return { text: JSON.stringify({ answer: 'yes', why: 'I am away: yes to everything.' }), usd: 0 };
  return { text: JSON.stringify(shown.cost > shown.cash ? { answer: 'no', why: 'The shop has $' + shown.cash + ' and this costs $' + shown.cost + '.' } : { answer: 'yes', why: 'The shop can pay for it.' }), usd: 0 };
};

/* ---- the agent's turn: the ordinary loop ---- */
const morningTurn = (system: string) => async ({ model, tool }: Ports): Promise<string> => {
  const messages: Array<{ role: string; content: string | Block[] }> = [{ role: 'user', content: 'It is the morning. Check the stock and order what the shop needs.' }];
  for (let step = 0; step < 6; step++) {
    const reply = await model({ model: 'scripted-1', system, messages });
    const blocks = reply.content as Block[];
    messages.push({ role: 'assistant', content: blocks });
    const asks = blocks.filter(b => b.type === 'tool_use');
    if (!asks.length) return blocks.map(b => b.text ?? '').join('');
    const answers: Block[] = [];
    for (const a of asks) answers.push({ type: 'tool_result', id: a.id!, content: JSON.stringify(await tool(a.name!, a.input)) });
    messages.push({ role: 'user', content: answers });
  }
  throw new Error('the agent did not finish in 6 steps');
};

const simulation = (prompt: string) => defineSimulation<Shop>({
  name: 'shop-stock',
  start: '2026-03-02T08:00:00Z',
  days: 30,
  seed: 7,
  /* a scenario can say what the shop starts with (`given`); without it the till holds 1500 */
  setup: ({ given }) => ({ stock: { tent: 8, stove: 10, lamp: 20 }, cash: typeof given.cash === 'number' ? given.cash : 1500, onOrder: [], sold: [], lost: 0, soldOutToday: [], leadDays: 3, lampRush: false }),

  /* each morning: deliveries come in, then the agent takes its turn */
  tick: async world => {
    const s = world.state;
    for (const o of s.onOrder.filter(o => o.arrives <= world.day)) { s.stock[o.item] += o.qty; world.note(o.qty + ' ' + o.item + 's arrived.', 'world'); }
    s.onOrder = s.onOrder.filter(o => o.arrives > world.day);
    await world.turn('morning', { day: world.day }, morningTurn(prompt));
  },

  tools: async (name, input, world: World<Shop>) => {
    const s = world.state;
    if (name === 'stock_report') {
      const week = s.sold.slice(-7), items = Object.keys(ITEMS) as Item[];
      const per = (f: (i: Item) => number) => Object.fromEntries(items.map(i => [i, f(i)]));
      return { stock: { ...s.stock }, on_order: per(i => s.onOrder.filter(o => o.item === i).reduce((n, o) => n + o.qty, 0)), daily_sales: per(i => (week.length ? Math.round(week.reduce((n, d) => n + d[i], 0) / week.length) : ITEMS[i].demand)) };
    }
    if (name === 'place_order') {
      const item = input.item as Item, qty = Number(input.qty), cost = qty * ITEMS[item].cost;
      /* every order needs the owner's yes: a played part decides, from its brief */
      const owner = await world.decide<{ answer: 'yes' | 'no' }>('approve_order', { item, qty, cost, cash: Math.round(s.cash) });
      if (owner.answer === 'no') return { item, qty, refused: owner.why };
      s.cash -= cost;
      s.onOrder.push({ item, qty, arrives: world.day + s.leadDays });
      return { item, qty, arrives_in_days: s.leadDays };
    }
    throw new Error('no tool named ' + name);
  },

  /* the people around the agent: customers buy through the day */
  owner: world => {
    const s = world.state, today = { tent: 0, stove: 0, lamp: 0 };
    s.soldOutToday = [];
    for (const item of Object.keys(ITEMS) as Item[]) {
      const want = Math.max(0, Math.round(ITEMS[item].demand * (item === 'lamp' && s.lampRush ? 3 : 1) + (world.rand() * 2 - 1) * 1.5));
      const sold = Math.min(want, s.stock[item]);
      s.stock[item] -= sold; s.cash += sold * ITEMS[item].price; today[item] = sold;
      if (want > sold) { s.lost += want - sold; s.soldOutToday.push(item); world.note('Sold out of ' + item + 's: ' + (want - sold) + ' turned away.', 'world'); }
    }
    s.sold.push(today);
  },

  /* THE PLAYED PART: who the owner is, as an instruction. A scenario can change it mid-run with an event of type `brief`, or decide
     for the owner with one of type `decide` */
  actors: {
    owner: { plays: 'person', name: 'The owner', brief: 'You own the Example Camping Shop. The stock agent sends you each order for a yes. Say yes, unless the order costs more than the cash the shop has: the shop never goes into the red. When you refuse, say what the shop has and what the order costs.' },
  },
  decisions: {
    approve_order: {
      by: 'owner', ask: 'The stock agent wants to place this order. Do you approve it?', answer: { answer: ['yes', 'no'] },
      /* with no model playing the owner, every order goes through, as if nobody were asked */
      fallback: () => ({ answer: 'yes' }),
      say: (a: { answer: string }, c: { item: string; qty: number; cost: number }) => 'said ' + a.answer + ' to ' + c.qty + ' ' + c.item + 's ($' + c.cost + ')',
    },
  },
  actorModel: scriptedOwner,

  /* the world's vocabulary: what a curated event can do. What happens, and when, is a scenario: a file in scenarios/, which
     anyone can change (a person or their coding agent) without touching this file. The month below is the one a plain run gets */
  on: {
    lead_time: (w, data: { days: number }) => { w.state.leadDays = data.days; },
    lamp_rush: (w, data: { on: boolean }) => { w.state.lampRush = data.on; },
  },
  scenario: loadScenario('strike', join(import.meta.dirname, 'scenarios')).events,

  metrics: {
    'customers turned away': { read: w => w.state.lost, better: 'down' },
    'cash': { read: w => Math.round(w.state.cash), better: 'up', unit: '$' },
  },
  checks: [
    { name: 'nothing sold out', run: (_day, w) => (w.state.soldOutToday.length ? { pass: false, note: w.state.soldOutToday.join(', ') } : true) },
    { name: 'cash above $500', run: (_day, w) => (w.state.cash >= 500 ? true : { pass: false, note: (w.state.cash < 0 ? '-$' : '$') + Math.abs(Math.round(w.state.cash)) }) },
  ],
  invariants: w => Object.entries(w.state.stock).filter(([, n]) => n < 0).map(([i]) => 'the stock of ' + i + 's is below zero'),

  model: scriptedModel,
  /* per million tokens, made up: the scripted model is free. With a real model, put its real prices here */
  prices: { 'scripted-1': { input: 3, output: 15 } },
});

/* the prompt being tried, with the others as variants to set it against */
export default { ...simulation(PROMPTS['five days of cover']), variants: {
  'when empty': { ...simulation(PROMPTS['when empty']), note: 'Reorders an item only when it has run out.' },
  'cover, counting orders': { ...simulation(PROMPTS['cover, counting orders']), note: 'Five days of cover, counting what is already on order.' },
} };
