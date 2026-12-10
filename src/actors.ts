/**
 * Actors: the parts of a simulation that are played, not scripted.
 *
 * A rule can say "orders arrive three days later". It cannot say whether a careful owner would approve this particular order, or
 * how late a supplier would be with this particular delivery. An actor can: it is a part (a person the agent works for, or the world around it)
 * played by a model from a BRIEF you write. The brief is the instruction: who this is, what they want, what they refuse, what the
 * odds are. The simulation asks the actor to DECIDE at each point where a rule would be a guess, and gets back a typed answer and
 * the reason for it.
 *
 * What keeps a played part honest:
 *   - it decides only what the simulation asks (a `Decision`: a question, the shape of its answer, a check on that answer). It never
 *     acts on its own and is shown only what its part would see
 *   - every decision is handed a CHANCE, a number drawn from the run's seeded dice, so where a brief gives odds ("about half of these
 *     work") the outcome follows the odds and not the model's wish to please
 *   - a scenario can force a decision, and that always wins: what you tell it to do, it does
 *   - a decision whose answer cannot be read, or breaks its check, is asked once more and then falls back to the decision's own
 *     rule, and the record says which of the three decided: the model, the scenario, or the rule
 *   - every decision is recorded with what the actor was shown, what it answered and why, and the report shows each actor's brief
 */

/** the shape of an answer: each field a string, a number, a boolean, or one of a list of words */
export type Shape = Record<string, 'string' | 'number' | 'boolean' | readonly string[]>;

export interface Actor {
  /** what kind of part this is: a person the agent works for or with, or the world around it */
  plays: 'person' | 'world';
  /** the instruction the part is played from: who this is, what they want, what they refuse, what the odds are */
  brief: string;
  /** how the report names the part; its key when not given */
  name?: string;
}

export interface Decision<W = any, C = any, A = Record<string, unknown>> {
  /** which actor decides */
  by: string;
  /** what is being decided, said to the actor in a sentence or two */
  ask: string;
  /** the shape of the answer. A `why` (one sentence) is always asked for besides */
  answer: Shape;
  /** what the actor is shown of the context; the whole context when not given. Show only what the part would see */
  show?: (context: C, w: W) => unknown;
  /** the rule that decides when no model plays the part, or its answer cannot be used. Required: a simulation always runs */
  fallback: (context: C, w: W) => A;
  /** a reason the answer is impossible here ("more arrived than were ordered"), or null. A failing answer is asked once more */
  check?: (answer: A, context: C, w: W) => string | null;
  /** the decision in words, for the day's record ("said yes to 10 tents ($350)") */
  say?: (answer: A, context: C) => string;
}

/** who decided: the actor's model, a scenario's `decide` event, or the decision's own fallback rule */
export type DecidedBy = 'model' | 'scenario' | 'rule';

export interface DecisionRecord {
  at: string;
  actor: string;
  decision: string;
  /** what the actor was shown, cut short */
  shown: string;
  answer: Record<string, unknown>;
  why: string;
  by: DecidedBy;
  /** when a model plays the part and did not decide: why its answer was not used */
  note?: string;
  /** the chance this decision was handed */
  chance: number;
  /** dollars paid for it; 0 when the reply cache answered or no model was asked; null when the model's cost is not known */
  usd: number | null;
}

/** the model that plays the actors: a prompt in, text out (with what it cost, when you know) */
export type ActorModel = (prompt: { system: string; user: string }, actor: string) => Promise<string | { text: string; usd?: number | null }>;

const fieldSays = (t: Shape[string]): string => (Array.isArray(t) ? t.map(x => JSON.stringify(x)).join(' | ') : t === 'string' ? 'a string' : t === 'number' ? 'a number' : 'true | false');
export const shapeSays = (shape: Shape): string => '{ ' + [...Object.entries(shape).map(([k, t]) => JSON.stringify(k) + ': ' + fieldSays(t)), '"why": one sentence'].join(', ') + ' }';

/** why a value is not an answer of this shape, or null when it is one */
export function shapeProblem(shape: Shape, v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'it is not a JSON object';
  const o = v as Record<string, unknown>;
  for (const [k, t] of Object.entries(shape)) {
    const x = o[k];
    if (x === undefined || x === null) return 'it has no "' + k + '"';
    if (Array.isArray(t)) { if (!t.includes(x as string)) return '"' + k + '" must be one of ' + t.join(', ') + ', and it is ' + JSON.stringify(x); }
    else if (t === 'number') { if (typeof x !== 'number' || !Number.isFinite(x)) return '"' + k + '" must be a number'; }
    else if (typeof x !== t) return '"' + k + '" must be ' + fieldSays(t);
  }
  return null;
}

/** the JSON object in a model's reply: the reply itself, or the first object inside it (a model sometimes wraps it in words) */
export function readObject(text: string): unknown {
  const s = String(text ?? '').trim();
  try { return JSON.parse(s); } catch { /* look inside */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return undefined;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return undefined; }
}

const short = (v: unknown, max: number): string => { const s = typeof v === 'string' ? v : JSON.stringify(v ?? null, null, 1); return s.length > max ? s.slice(0, max) + ' ...(cut)' : s; };

/**
 * What an actor is sent. The system part is the same for every decision an actor makes (the part and its brief), so a provider's
 * prompt cache can hold it; what changes (the day, what it has decided so far, this decision) comes after.
 */
export function actorPrompt(o: {
  actor: Actor; decision: Decision; name: string; shown: unknown; chance: number; when: string;
  /** instructions added to the brief since the run began, oldest first */
  added: string[];
  /** what this actor has decided so far, oldest first */
  so_far: string[];
  /** what was wrong with its last reply to this same decision, when it is being asked again */
  again?: string;
}): { system: string; user: string } {
  const part = o.actor.plays === 'world'
    ? 'You play THE WORLD around the agent: the people, systems and markets it acts on. You decide how they respond.'
    : 'You play A PERSON the agent works for or with. You decide as that person would.';
  const system = [
    'You are playing a part in a simulation that tests an AI agent over many days. You are not the agent, and you are not on its side or against it: you play your part truthfully to the brief, also when that is inconvenient for the agent. A simulation that flatters the agent is worthless.',
    part,
    '', 'YOUR BRIEF', o.actor.brief.trim(),
    '', 'HOW YOU ANSWER',
    'You are asked one decision at a time and shown only what your part would see. Reply with ONE JSON object and nothing else.',
    'Each decision comes with a CHANCE, a number from 0 to 1 drawn for it. Where your brief gives odds, keep them with it: something the brief says happens about 3 times in 10 happens when CHANCE is under 0.3. Where the brief is certain, ignore it.',
    'Stay consistent with what you have decided before, unless your brief or new instructions say otherwise. Do not invent a past: what you decided before is listed for you, and you said and did nothing else.',
  ].join('\n');
  const user = [
    'NOW: ' + o.when,
    ...(o.added.length ? ['', 'INSTRUCTIONS ADDED TO YOUR BRIEF SINCE THE START (newest last; they override the brief where they differ)', ...o.added.map(a => '- ' + a)] : []),
    '', 'WHAT YOU HAVE DECIDED SO FAR', ...(o.so_far.length ? o.so_far.slice(-30).map(l => '- ' + l) : ['- nothing yet']),
    '', 'THE DECISION (' + o.name + ')', o.decision.ask.trim(),
    '', 'WHAT YOU ARE SHOWN', short(o.shown, 6000),
    '', 'CHANCE: ' + o.chance.toFixed(2),
    '', 'ANSWER WITH: ' + shapeSays(o.decision.answer),
    ...(o.again ? ['', 'Your last reply could not be used: ' + o.again + '. Reply again, with the JSON object only.'] : []),
  ].join('\n');
  return { system, user };
}

export const cut = short;
