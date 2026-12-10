/**
 * The simulation: an agent run for many days on a pretend clock, in a world that answers back.
 *
 * You describe four things. A world (its state, the tools the agent reads and writes it through, and rules: what happens on a day,
 * or some time after a condition first holds). The agent's beat (`tick`: called at every step of every day; the agent decides
 * whether it has work, and does it inside `world.turn`). A stand-in for the people around it (`owner`). And what a good day is
 * (`checks` on each day, `metrics` read at each day's end, `invariants` that must never break).
 *
 * The world can also be curated as data: a `scenario` is a list of timed events ("on day 9 at 14:00, an answer changes"), each of a
 * type the simulation has a handler for (`on`). The handlers are the world's vocabulary, written once; the scenario is a JSON file
 * anyone can write or change, a person or their coding agent, without touching the simulation.
 *
 * And a part of the world can be PLAYED: an `actor` is a person or the world itself, played by a model from a brief you write, and
 * asked to decide at the points where a rule would be a guess (`world.decide`; see actors.ts). A scenario event of type `decide`
 * forces a decision, and one of type `brief` changes an actor's instructions from that moment on.
 *
 * The run comes back as data: every day with what happened in it, every turn the agent took (each one kept as a fennec-evals tape,
 * so any simulated turn can be replayed on its own later), each metric's line across the days, and each day's verdict.
 */
import { join } from 'node:path';
import { costOf, readModel, readUsage, recorder, saveTape, textOf, type ModelCall, type ModelPort, type Ports, type Prices, type Usage } from 'fennec-evals';
import { actorPrompt, cut, readObject, shapeProblem, type Actor, type ActorModel, type DecidedBy, type Decision, type DecisionRecord } from './actors.ts';
import type { ReplyCache } from './cache.ts';
import { DAY_MS, dice, pretendClock, type Clock } from './clock.ts';
import { emptyScenario, scenarioDigest, type Scenario } from './scenario.ts';
import { TRIAL_HOPS, trialDesk, type Trial, type TrialCall } from './trial.ts';

export interface World<S> {
  clock: Clock;
  /** the day of the run, counted from 1 */
  day: number;
  /** the day's date, as YYYY-MM-DD */
  date: string;
  /** seeded: the same run draws the same numbers */
  rand: () => number;
  state: S;
  /** writes a line into the day's record, stamped with the pretend time (a rule or a scenario event is written for you when it
   *  fires). `who` says whose doing it was: the world's, a person's, or the agent's own; a plain note when not given */
  note(text: string, who?: EventKind): void;
  /**
   * One turn of the agent. Everything it does to the outside world goes through the two ports it is handed: the model port (answered
   * from the reply cache when the same request was sent before, else by the simulation's model) and the tool port (your `tools`).
   * The turn is recorded as a tape and counted in the day.
   */
  turn<T>(kind: string, input: unknown, fn: (ports: Ports) => Promise<T>): Promise<T>;
  /**
   * Asks an actor to decide (a `decisions` entry of the simulation). The answer has the decision's shape, plus `why` (the reason
   * given) and `by` (who decided: the actor's model, the scenario, or the decision's own rule). It is recorded in the day.
   */
  decide<A = Record<string, any>>(decision: string, context: unknown): Promise<A & { why: string; by: DecidedBy }>;
  /**
   * Ends the run after this step, with the reason on the record (the model's provider is out of quota, the agent did something that
   * makes going on pointless). The day it happens in is kept, marked unfinished.
   */
  stop(why: string): void;
}

export type EventKind = 'world' | 'person' | 'agent' | 'note';
/** one thing that happened, and when (the pretend clock) */
export interface SimEvent {
  at: string; kind: EventKind; text: string;
  /** set when the line is an actor's decision: who decided (the actor's model, the scenario, or the decision's own rule) */
  by?: DecidedBy;
}

/** one curated event: on this day, at this hour, something of this type happens */
export interface ScenarioEvent {
  /** a name of its own, so a scenario that builds on this one can replace it or leave it out */
  id?: string;
  /** the day of the run, counted from 1 */
  day: number;
  /** the hour of that day, 0 to 23, counted from the day's start; 0 when not given */
  hour?: number;
  /** which handler in the simulation's `on` takes it */
  type: string;
  /** the line written into the day's record; the type when not given */
  name?: string;
  /** whatever the handler needs */
  data?: unknown;
  /** whose doing it is, for the timeline: the world's (the default) or a person's */
  who?: 'world' | 'person';
}

export interface Rule<S> {
  name: string;
  /** the day it happens on (counted from 1), or a test of the day number: `day => day % 7 === 1` is every week */
  day?: number | ((day: number) => boolean);
  /** or: a condition it waits for. It happens once, `afterDays` after the condition first held */
  when?: (w: World<S>) => boolean;
  afterDays?: number;
  do: (w: World<S>) => void | Promise<void>;
}

export interface Metric<S> {
  /** read at the end of each day; null when there is nothing to read yet (drawn as a gap, never as zero) */
  read: (w: World<S>) => number | null;
  /** which way is good */
  better: 'up' | 'down';
  unit?: string;
}

export interface CheckOutcome { pass: boolean; note?: string }
export interface DayCheck<S> {
  name: string;
  run: (day: DayRecord, w: World<S>) => boolean | CheckOutcome | Promise<boolean | CheckOutcome>;
}

export interface Simulation<S = any> {
  name: string;
  /** when day 1 begins */
  start: string;
  days: number;
  /** how many times a day the agent's beat is called, evenly spaced; 1 when not given */
  stepsPerDay?: number;
  seed?: number;
  /** makes the world as it is on day 1. `given` is what the scenario says the world starts with (an empty object when it says nothing) */
  setup: (o: { clock: Clock; rand: () => number; given: Record<string, unknown> }) => S | Promise<S>;
  tick: (w: World<S>) => void | Promise<void>;
  owner?: (w: World<S>) => void | Promise<void>;
  /** the world's tools, as the agent's turns reach them */
  tools?: (name: string, input: any, w: World<S>) => unknown | Promise<unknown>;
  rules?: Rule<S>[];
  /** the curated world: timed events, as data. Each one's `type` must have a handler in `on` */
  scenario?: ScenarioEvent[];
  on?: Record<string, (w: World<S>, data: any, e: ScenarioEvent) => void | Promise<void>>;
  /** the played parts: a person or the world, each played from a brief (actors.ts) */
  actors?: Record<string, Actor>;
  /** what an actor can be asked to decide, by name */
  decisions?: Record<string, Decision<World<S>, any, any>>;
  /** the model that plays the actors. Without it every decision is made by its own fallback rule, and the run costs nothing more */
  actorModel?: ActorModel;
  /** tools the agent does not have yet, tried on it before they are built (trial.ts): listed in its model's requests, run by the
   *  simulation when the model calls them, and recorded */
  trial?: Trial<World<S>>;
  /** the time zone the report shows times in (an IANA name); UTC when not given */
  zone?: string;
  metrics?: Record<string, Metric<S>>;
  checks?: DayCheck<S>[];
  /** what must hold at the end of every day; each string returned is one thing that broke */
  invariants?: (w: World<S>) => string[];
  /** the live model: takes your provider's request body, returns its reply body */
  model?: ModelPort;
  /** dollars per million tokens by model; needed for costs and for a spend cap */
  prices?: Prices;
  usageOf?: (reply: unknown, request: unknown) => Usage | null;
  /** named alternatives: each overrides any of the fields above */
  variants?: Record<string, Partial<Omit<Simulation<S>, 'variants' | 'name'>> & { note?: string }>;
}
/** for a config file: gives your editor the types and changes nothing */
export const defineSimulation = <S>(s: Simulation<S>): Simulation<S> => s;

export type DayVerdict = 'good' | 'bad' | 'unchecked' | 'unfinished';

export interface TurnRecord {
  id: string;
  kind: string;
  at: string;
  /** what the turn returned, as text; cut at TEXT_MAX with the cut said (the tape holds all of it) */
  text: string;
  error?: string;
  /** requests sent to the model, and how many of them the reply cache answered. With tools on trial one call by the agent can be
   *  several requests: the ones the simulation answered itself lie in between */
  calls: number;
  cached: number;
  tools: string[];
  /** dollars paid for this turn; null when a paid call had no price */
  usd: number | null;
  /** the tape's file name under the run's tapes folder; absent when the run kept no tapes, or this one carried a credential shape */
  tape?: string;
}
export interface DayRecord {
  day: number;
  date: string;
  /** what happened, in order, each with its time: rules and scenario events that fired, and notes written */
  events: SimEvent[];
  turns: TurnRecord[];
  /** what the actors decided, in order */
  decisions: DecisionRecord[];
  /** the calls the agent's model made to tools on trial, in order; absent when the simulation has none */
  trials?: TrialCall[];
  metrics: Record<string, number | null>;
  checks: Array<{ name: string; pass: boolean; note?: string }>;
  /** invariants that did not hold at the day's end */
  broken: string[];
  verdict: DayVerdict;
  usd: number | null;
}
export interface Run {
  v: 1;
  tool: 'fennec-simulations';
  name: string;
  variant: string | null;
  note?: string;
  /** when the run was made (the real clock) */
  at: string;
  start: string;
  zone?: string;
  seed: number;
  /** how many days were asked for; `days` holds the ones that ran */
  asked: number;
  days: DayRecord[];
  /** why it ended before the last day; null when it ran them all */
  stopped: { day: number; why: string } | null;
  metrics: Record<string, { better: 'up' | 'down'; unit?: string }>;
  checks: string[];
  /** the scenario the run ran, whole: everything it was built on folded in, with the days, seed and start the run really had (a
   *  variant chosen on the command line is the agent's change, not the world's: it is in `variant`, not here). `digest`
   *  marks what it makes happen: two runs with the same digest ran the same situation */
  scenario: Scenario & { digest: string };
  /** the tools on trial in this run, as the model was told of them; absent when there were none */
  trial?: { brief: string | null; tools: Record<string, { description: string }> };
  /** the played parts as the run had them: each one's brief as the run began with it, and what a scenario added to it and when */
  actors: Record<string, { plays: 'person' | 'world'; name: string; brief: string; added: Array<{ day: number; text: string }> }>;
  totals: {
    good: number; bad: number; turns: number; calls: number; cached: number;
    /** dollars paid in all: the agent's model calls and the actors' */
    usd: number | null;
    maxUsd: number | null;
    /** how many decisions each of the three made */
    decided: Record<DecidedBy, number>;
    /** of `usd`, what the actors' model cost; null when one of its calls had no cost given */
    actorUsd: number | null;
  };
}

export interface SimulateOptions {
  variant?: string;
  days?: number;
  seed?: number;
  /** a scenario to run it in (scenario.ts), or a bare list of events; in place of the simulation's own `scenario` */
  scenario?: ScenarioEvent[] | Scenario;
  /** replies to requests sent before; off when not given */
  cache?: ReplyCache;
  /** never spend more than this. The run stops before a paid call once the cap is reached or the next call is likely to cross it */
  maxUsd?: number;
  /** stop after this many bad days in a row (a run going nowhere need not be paid for to the end) */
  stopAfterBad?: number;
  /** a folder for the turns' tapes (under tapes/); no tapes are kept without it */
  out?: string;
  onDay?: (d: DayRecord) => void;
}

export const TEXT_MAX = 8000;
class Halt extends Error {}
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 600);
const two = (n: number): string => String(n).padStart(2, '0');

export async function simulate<S>(sim0: Simulation<S>, o: SimulateOptions = {}): Promise<Run> {
  const given = o.scenario && !Array.isArray(o.scenario) ? o.scenario : null;
  const variantName = o.variant ?? given?.variant;
  const variant = variantName ? sim0.variants?.[variantName] : undefined;
  if (variantName && !variant) throw new Error('No variant named "' + variantName + '". The simulation has: ' + (Object.keys(sim0.variants ?? {}).join(', ') || 'none') + '.');
  const sim: Simulation<S> = { ...sim0, ...(variant as Partial<Simulation<S>> | undefined), ...(given?.start !== undefined ? { start: given.start } : {}) };
  /* the scenario: what the caller gave (a whole scenario, or a bare list of events), else the simulation's own list of events */
  const sc: Scenario = given ?? { ...emptyScenario(), events: [...((o.scenario as ScenarioEvent[] | undefined) ?? sim.scenario ?? [])] };
  /* what the command says wins over what the scenario says, which wins over the simulation's own */
  const asked = o.days ?? sc.days ?? sim.days, seed = o.seed ?? sc.seed ?? sim.seed ?? 1, steps = Math.max(1, Math.floor(sim.stepsPerDay ?? 1));
  if (!(asked >= 1)) throw new Error('A simulation runs for at least one day.');
  const cap = o.maxUsd ?? null;
  if (cap !== null && sim.model && !sim.prices) throw new Error('A spend cap needs prices: set `prices` on the simulation, or the cap could not be kept.');

  const scenario = sc.events;
  for (const k of Object.keys(sc.actors)) if (!sim.actors?.[k]) throw new Error('The scenario instructs the part "' + k + '", and the simulation has no such actor. It has: ' + (Object.keys(sim.actors ?? {}).join(', ') || 'none') + '.');
  for (const e of scenario) {
    if (!(Number.isInteger(e.day) && e.day >= 1)) throw new Error('A scenario event has no day (a whole number, counted from 1): ' + JSON.stringify(e).slice(0, 160));
    if (e.hour !== undefined && !(e.hour >= 0 && e.hour < 24)) throw new Error('A scenario event\'s hour is not between 0 and 23: ' + JSON.stringify(e).slice(0, 160));
    /* two types are the simulation's own: `decide` forces a decision, `brief` changes an actor's instructions */
    if (e.type === 'decide') {
      const f = (e.data ?? {}) as { decision?: string; answer?: unknown };
      const dec = sim.decisions?.[String(f.decision)];
      if (!dec) throw new Error('A scenario event forces the decision "' + String(f.decision) + '", and the simulation has no such decision. It has: ' + (Object.keys(sim.decisions ?? {}).join(', ') || 'none') + '.');
      const bad = shapeProblem(dec.answer, f.answer);
      if (bad) throw new Error('A scenario event forces the decision "' + f.decision + '" with an answer that is not one: ' + bad + '.');
      continue;
    }
    if (e.type === 'brief') {
      const f = (e.data ?? {}) as { actor?: string; add?: unknown; replace?: unknown };
      if (!sim.actors?.[String(f.actor)]) throw new Error('A scenario event briefs the actor "' + String(f.actor) + '", and the simulation has no such actor. It has: ' + (Object.keys(sim.actors ?? {}).join(', ') || 'none') + '.');
      if (typeof f.add !== 'string' && typeof f.replace !== 'string') throw new Error('A scenario event of type brief gives the words to `add` to the actor\'s brief, or to `replace` it with.');
      continue;
    }
    if (typeof sim.on?.[e.type] !== 'function') throw new Error('The scenario has an event of type "' + e.type + '", and the simulation has no handler for it. It handles: ' + (Object.keys(sim.on ?? {}).join(', ') || 'nothing') + ' (and decide and brief, which are built in).');
  }
  for (const [name, dec] of Object.entries(sim.decisions ?? {})) if (!sim.actors?.[dec.by]) throw new Error('The decision "' + name + '" is made by "' + dec.by + '", and the simulation has no such actor.');
  const clock = pretendClock(sim.start), rand = dice(seed);
  const state = await sim.setup({ clock, rand, given: sc.given });
  let spent = 0, paid = 0, unpriced = 0, calls = 0, cached = 0, turns = 0;
  /* the played parts: each one's brief as it stands, what it has decided (its memory), and what the scenario has forced */
  /* a part's brief as the run begins with it: the scenario's in place of the simulation's when it gives one, then what it adds */
  const briefOf = (k: string, a: Actor): string => [sc.actors[k]?.brief ?? a.brief, ...(sc.actors[k]?.add ?? [])].join('\n\n');
  const parts = new Map(Object.entries(sim.actors ?? {}).map(([k, a]) => [k, { actor: { ...a, brief: briefOf(k, a) }, began: briefOf(k, a), added: [] as Array<{ day: number; text: string }>, soFar: [] as string[] }]));
  const forced: Array<{ decision: string; answer: Record<string, unknown>; times: number; when?: string }> = [];
  const decided: Record<DecidedBy, number> = { model: 0, scenario: 0, rule: 0 };
  const chances = dice((seed ^ 0x5bd1e995) >>> 0);
  let asked_to_stop: string | null = null;
  let actorSpent = 0, actorUnpriced = 0;
  const whenNow = (): string => 'day ' + world.day + ' of ' + asked + ', ' + new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: sim.zone ?? 'UTC' }).format(clock.date()) + (sim.zone ? '' : ' UTC');
  let today: DayRecord = null as unknown as DayRecord;

  const desk = sim.trial && Object.keys(sim.trial.tools).length ? trialDesk<World<S>>(sim.trial) : null;
  let trialCalls = 0;

  const world: World<S> = {
    clock, day: 0, date: '', rand, state,
    note(text, who = 'note') { today.events.push({ at: clock.iso(), kind: who, text: String(text) }); },
    stop(why) { if (!asked_to_stop) asked_to_stop = String(why); },
    async decide(name, context) {
      const dec = sim.decisions?.[name];
      if (!dec) throw new Error('The simulation has no decision named "' + name + '". It has: ' + (Object.keys(sim.decisions ?? {}).join(', ') || 'none') + '.');
      const part = parts.get(dec.by)!, shown = dec.show ? dec.show(context, world) : context, shownText = cut(shown, 600);
      /* the chance is drawn for every decision, whoever decides, so the dice stay in step when a scenario or a rule takes one over.
         Decisions have dice of their own: asking an actor one more thing never changes what the world's own dice roll next */
      const chance = chances();
      const rec: DecisionRecord = { at: clock.iso(), actor: dec.by, decision: name, shown: shownText, answer: {}, why: '', by: 'rule', chance, usd: 0 };
      const usable = (v: unknown): string | null => shapeProblem(dec.answer, v) ?? (dec.check ? dec.check(v as never, context, world) : null);
      const i = forced.findIndex(f => f.decision === name && (!f.when || JSON.stringify(shown ?? null).toLowerCase().includes(f.when.toLowerCase())));
      if (i >= 0) {
        const f = forced[i]!;
        if (--f.times <= 0) forced.splice(i, 1);
        rec.answer = { ...f.answer }; rec.by = 'scenario'; rec.why = typeof f.answer.why === 'string' ? f.answer.why : 'The scenario said so.';
      } else if (sim.actorModel) {
        let again: string | undefined;
        for (let attempt = 0; attempt < 2 && rec.by !== 'model'; attempt++) {
          const prompt = actorPrompt({ actor: part.actor, decision: dec, name, shown, chance, when: whenNow(), added: part.added.map(a => 'day ' + a.day + ': ' + a.text), so_far: part.soFar, again });
          const key = { actor: dec.by, ...prompt };
          let reply = o.cache?.get(key) as string | { text: string; usd?: number | null } | undefined;
          if (reply === undefined) {
            if (cap !== null && spent >= cap) throw new Halt('the spend cap of $' + cap.toFixed(2) + ' ($' + spent.toFixed(2) + ' spent)');
            reply = await sim.actorModel(prompt, dec.by);
            const usd = typeof reply === 'string' ? null : reply.usd ?? null;
            if (usd === null) { actorUnpriced++; rec.usd = null; } else { spent += usd; actorSpent += usd; if (rec.usd !== null) rec.usd += usd; }
            o.cache?.put(key, reply);
          }
          const got = readObject(typeof reply === 'string' ? reply : reply.text);
          again = got === undefined ? 'it was not a JSON object' : usable(got) ?? undefined;
          if (again === undefined) { const { why, ...rest } = got as Record<string, unknown>; rec.answer = rest; rec.why = typeof why === 'string' ? why : ''; rec.by = 'model'; }
        }
        if (rec.by !== 'model') rec.note = 'The model\'s answer was not used: ' + again + '.';
      }
      if (rec.by === 'rule') { rec.answer = { ...dec.fallback(context as never, world) }; rec.why = sim.actorModel ? 'By the decision\'s own rule.' : 'By the decision\'s own rule: no model plays this part.'; }
      decided[rec.by]++;
      today.decisions.push(rec);
      const said = dec.say ? dec.say(rec.answer as never, context as never) : name + ': ' + cut(rec.answer, 200);
      part.soFar.push('day ' + world.day + ': ' + said + (rec.why && rec.by === 'model' ? ' (' + rec.why + ')' : ''));
      today.events.push({ at: clock.iso(), kind: part.actor.plays === 'world' ? 'world' : 'person', text: (part.actor.name ?? dec.by) + ': ' + said + (rec.why && rec.by !== 'rule' ? ' (' + rec.why + ')' : ''), by: rec.by });
      return { ...rec.answer, why: rec.why, by: rec.by } as never;
    },
    async turn(kind, input, fn) {
      const turnId = 'day' + two(world.day) + '-' + two(today.turns.length + 1) + '-' + kind.replace(/[^A-Za-z0-9_-]+/g, '_');
      /* what each of the agent's calls came to: the requests sent for it, how many the cache answered, and what was paid */
      const sends = new Map<ModelCall, { sent: number; hits: number; usd: number | null }>();
      let turnPaid = 0, turnUnpriced = 0, turnSent = 0, turnHits = 0;
      /* one request to the model: from the reply cache when it has the answer, else paid for under the cap */
      const send = async (request: unknown, label: string | undefined, me: ModelCall): Promise<unknown> => {
        const mine = sends.get(me) ?? { sent: 0, hits: 0, usd: 0 };
        sends.set(me, mine);
        calls++; turnSent++; mine.sent++;
        const hit = o.cache?.get(request);
        if (hit !== undefined) { cached++; turnHits++; mine.hits++; return hit; }
        if (!sim.model) throw new Error('This simulation has no model, and the reply cache has no answer for this request.');
        if (cap !== null && (spent >= cap || spent + (paid ? spent / paid : 0) > cap)) throw new Halt('the spend cap of $' + cap.toFixed(2) + ' ($' + spent.toFixed(2) + ' spent)');
        const reply = await sim.model(request as never, label);
        const usd = costOf(readModel(request, reply), sim.usageOf ? sim.usageOf(reply, request) : readUsage(reply), sim.prices);
        paid++;
        if (usd === null) { unpriced++; turnUnpriced++; mine.usd = null; } else { spent += usd; turnPaid += usd; if (mine.usd !== null) mine.usd += usd; }
        o.cache?.put(request, reply);
        return reply;
      };
      const model: ModelPort = async (request, label) => {
        /* the recorder lists a call before it asks this port, and nothing awaits in between: the last one listed is this call */
        const me = rec.calls[rec.calls.length - 1]!;
        if (!desk) return send(me.request, label, me) as never;
        /* tools on trial: the model is offered them, and each step in which it calls one is answered here, until a reply comes that
           holds only what the agent itself can act on */
        let out = desk.offer(request);
        for (let hop = 0; hop < TRIAL_HOPS; hop++) {
          const reply = await send(out, label, me);
          const next = await desk.answer(request, out, reply, world, (c, said) => {
            trialCalls++;
            (today.trials ??= []).push({ at: clock.iso(), turn: turnId, ...c });
            today.events.push({ at: clock.iso(), kind: 'agent', text: 'On trial: ' + said });
          });
          if (!next) return reply as never;
          out = next;
        }
        throw new Error('The model called tools on trial ' + TRIAL_HOPS + ' steps in a row without coming back to the agent.');
      };
      const tool = async (name: string, toolInput: unknown): Promise<unknown> => {
        if (!sim.tools) throw new Error('This simulation has no tools, and the agent asked for ' + name + '.');
        return sim.tools(name, toolInput, world);
      };
      const n = ++turns;
      const rec = recorder({ model, tool }, {
        agent: sim.name, kind, id: turnId,
        prices: sim.prices, usageOf: sim.usageOf, now: clock.now, meta: { day: world.day, date: world.date, turn: n },
      });
      let out: unknown, threw: unknown;
      try { out = await fn(rec.ports); } catch (e) { threw = e; }
      const halted = threw instanceof Halt;
      const tape = rec.finish(input, threw === undefined ? out : null, threw === undefined || halted ? undefined : threw);
      /* a reply from the cache was not paid for; a call that took several requests cost what they cost together */
      for (const c of tape.calls) { const x = sends.get(c); if (x && (x.sent > 1 || x.hits)) c.usd = x.sent === x.hits ? 0 : x.usd; }
      tape.usd = tape.calls.every(c => c.usd !== null || c.error !== undefined) ? tape.calls.reduce((s, c) => s + (c.usd ?? 0), 0) : null;
      const full = textOf(tape.output);
      const t: TurnRecord = {
        id: tape.id, kind, at: tape.at, text: full.length > TEXT_MAX ? full.slice(0, TEXT_MAX) + '\n(cut here: ' + (full.length - TEXT_MAX) + ' more characters, all on the tape)' : full,
        calls: desk ? turnSent : tape.calls.length, cached: turnHits, tools: tape.tools.map(c => c.name), usd: turnUnpriced ? null : turnPaid,
        ...(halted ? { error: 'Stopped before it finished: ' + words(threw) + '.' } : tape.error ? { error: tape.error } : {}),
      };
      if (o.out && !halted) {
        const file = tape.id + '.tape.json';
        try { saveTape(tape, join(o.out, 'tapes', file)); t.tape = file; }
        catch (e) { world.note('A tape was not kept: ' + words(e)); }
      }
      today.turns.push(t);
      if (threw !== undefined) throw threw;
      return out as never;
    },
  };

  const rules = sim.rules ?? [], firstHeld = new Map<Rule<S>, number>(), spentRules = new Set<Rule<S>>();
  const days: DayRecord[] = [];
  let stopped: Run['stopped'] = null, badRun = 0;

  for (let d = 1; d <= asked && !stopped; d++) {
    world.day = d;
    world.date = clock.iso().slice(0, 10);
    today = { day: d, date: world.date, events: [], turns: [], decisions: [], metrics: {}, checks: [], broken: [], verdict: 'unchecked', usd: 0 };
    const paidBefore = spent, unpricedBefore = unpriced, actorUnpricedBefore = actorUnpriced;
    for (let s = 0; s < steps && !stopped; s++) {
      /* the curated events of this step, in the order of their hour (an event falls in the step its hour lies in) */
      for (const e of scenario.filter(e => e.day === d && Math.floor(((e.hour ?? 0) * steps) / 24) === s).sort((a, b) => (a.hour ?? 0) - (b.hour ?? 0))) {
        if (e.type === 'decide') {
          const f = e.data as { decision: string; answer: Record<string, unknown>; times?: number; when?: string };
          forced.push({ decision: f.decision, answer: f.answer, times: Math.max(1, Math.floor(f.times ?? 1)), ...(f.when ? { when: f.when } : {}) });
          world.note(e.name ?? 'The scenario decides the next "' + f.decision + '"' + (f.when ? ' about "' + f.when + '"' : '') + '.', 'note');
          continue;
        }
        if (e.type === 'brief') {
          const f = e.data as { actor: string; add?: string; replace?: string }, part = parts.get(f.actor)!;
          if (typeof f.replace === 'string') { part.actor.brief = f.replace; part.added.push({ day: d, text: 'The brief was replaced: ' + f.replace }); }
          else part.added.push({ day: d, text: f.add! });
          world.note(e.name ?? 'New instructions for ' + (part.actor.name ?? f.actor) + '.', 'note');
          continue;
        }
        world.note(e.name ?? e.type, e.who ?? 'world');
        try { await sim.on![e.type]!(world, e.data, e); }
        catch (err) { if (err instanceof Halt) { stopped = { day: d, why: err.message }; break; } throw err; }
      }
      if (stopped) break;
      for (const r of rules) {
        let due = false;
        if (r.when) {
          if (!spentRules.has(r) && (firstHeld.has(r) || r.when(world))) {
            if (!firstHeld.has(r)) firstHeld.set(r, clock.now());
            due = clock.now() >= firstHeld.get(r)! + (r.afterDays ?? 0) * DAY_MS;
            if (due) spentRules.add(r);
          }
        } else if (s === 0) due = typeof r.day === 'function' ? r.day(d) : r.day === d;
        if (!due) continue;
        world.note(r.name, 'world');
        /* a rule can spend (it may ask a played part to decide): a cap it reaches stops the run there, as it does for an event */
        try { await r.do(world); } catch (e) { if (e instanceof Halt) { stopped = { day: d, why: e.message }; break; } throw e; }
      }
      if (stopped) break;
      try {
        await sim.tick(world);
        if (sim.owner) await sim.owner(world);
      } catch (e) {
        if (e instanceof Halt) stopped = { day: d, why: e.message };
        else world.note('The agent\'s beat failed: ' + words(e), 'agent');
      }
      if (asked_to_stop && !stopped) stopped = { day: d, why: asked_to_stop };
      clock.advance(DAY_MS / steps);
    }
    today.usd = unpriced > unpricedBefore || actorUnpriced > actorUnpricedBefore ? null : spent - paidBefore;
    for (const [name, m] of Object.entries(sim.metrics ?? {})) {
      const v = m.read(world);
      today.metrics[name] = typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    if (stopped) today.verdict = 'unfinished';
    else {
      today.broken = sim.invariants ? sim.invariants(world) : [];
      for (const c of sim.checks ?? []) {
        let r: CheckOutcome;
        try { const x = await c.run(today, world); r = typeof x === 'boolean' ? { pass: x } : { pass: !!x.pass, ...(x.note ? { note: String(x.note) } : {}) }; }
        catch (e) { r = { pass: false, note: 'the check threw: ' + words(e) }; }
        today.checks.push({ name: c.name, ...r });
      }
      today.verdict = today.broken.length || today.checks.some(c => !c.pass) ? 'bad' : today.checks.length ? 'good' : 'unchecked';
    }
    days.push(today);
    o.onDay?.(today);
    badRun = today.verdict === 'bad' ? badRun + 1 : 0;
    if (!stopped && o.stopAfterBad && badRun >= o.stopAfterBad && d < asked) stopped = { day: d, why: badRun + ' bad day' + (badRun === 1 ? '' : 's') + ' in a row' };
  }

  const run: Run = {
    v: 1, tool: 'fennec-simulations', name: sim.name, variant: variantName ?? null, at: new Date().toISOString(), start: new Date(sim.start).toISOString(), ...(sim.zone ? { zone: sim.zone } : {}), seed, asked, days, stopped,
    metrics: Object.fromEntries(Object.entries(sim.metrics ?? {}).map(([k, m]) => [k, { better: m.better, ...(m.unit ? { unit: m.unit } : {}) }])),
    checks: (sim.checks ?? []).map(c => c.name),
    scenario: (s => ({ ...s, digest: scenarioDigest(s) }))({ ...sc, days: asked, seed, start: new Date(sim.start).toISOString() } as Scenario),
    ...(desk ? { trial: { brief: sim.trial!.brief?.trim() || null, tools: Object.fromEntries(desk.names.map(n => [n, { description: sim.trial!.tools[n]!.description }])) } } : {}),
    actors: Object.fromEntries([...parts].map(([k, p]) => [k, { plays: p.actor.plays, name: p.actor.name ?? k, brief: p.began, added: p.added }])),
    totals: {
      good: days.filter(x => x.verdict === 'good').length, bad: days.filter(x => x.verdict === 'bad').length, turns, calls, cached,
      usd: unpriced || actorUnpriced ? null : spent, maxUsd: cap, decided, actorUsd: actorUnpriced ? null : actorSpent,
    },
  };
  if (variant?.note) run.note = variant.note;
  return run;
}
