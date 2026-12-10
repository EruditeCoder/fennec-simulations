/**
 * A scenario: one saved situation to run a simulation in. It says how long the run is, what the agent is given at the start, how each
 * played part is instructed, and what happens when. It is a JSON file, so a person or their coding agent can write one, keep it,
 * run it again next month and change one thing in it.
 *
 * Scenarios live in a folder and are named by their file. A scenario can build on another (`extends`) and say only what differs:
 * other instructions for a played part, an event more, an event less, more days. That is how a situation is tweaked without
 * copying it: the tweak stays a few lines, and a fix to the scenario it builds on reaches it.
 *
 * A run keeps the scenario it ran, whole, with everything it was built on folded in (`Run.scenario`). So a run can be run again as it
 * was even after the files changed, and two runs can say how their scenarios differ before anyone compares their days.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { ScenarioEvent } from './simulate.ts';

/** how a scenario changes one played part's instructions: `brief` replaces them, `add` goes after them */
export interface ScenarioPart { brief?: string; add?: string | string[] }

/** a scenario as it is written in a file */
export interface ScenarioFile {
  /** where an editor finds the file's schema (schema/scenario.schema.json). Read past by everything else: it never changes what runs */
  $schema?: string;
  /** its name; the file's name when not given */
  name?: string;
  /** one line on what it is for */
  about?: string;
  /** the scenario this one builds on: a name in the same folder, or a path from this file */
  extends?: string;
  days?: number;
  seed?: number;
  /** when day 1 begins, in place of the simulation's own start */
  start?: string;
  /** a variant of the simulation to run it with */
  variant?: string;
  /** what the world is given at the start; the simulation's `setup` receives it as `given` */
  given?: Record<string, unknown>;
  /** the played parts' instructions, by the actor's key */
  actors?: Record<string, ScenarioPart>;
  /** what happens when. An event with the `id` of one this scenario builds on takes that one's place */
  events?: ScenarioEvent[];
  /** the ids of events it builds on that are left out */
  drop?: string[];
}

/** a scenario ready to run: everything it builds on is folded in */
export interface Scenario {
  name: string | null;
  about?: string;
  /** the scenarios it was built on, the first one first; empty when it stands alone */
  from: string[];
  days?: number;
  seed?: number;
  start?: string;
  variant?: string;
  given: Record<string, unknown>;
  actors: Record<string, { brief?: string; add: string[] }>;
  events: ScenarioEvent[];
}

/** the keys a scenario file may have; schema/scenario.schema.json lists the same ones, and a test holds the two together */
export const SCENARIO_KEYS: readonly string[] = ['$schema', 'name', 'about', 'extends', 'days', 'seed', 'start', 'variant', 'given', 'actors', 'events', 'drop'];
const KEYS = new Set(SCENARIO_KEYS);
/** the keys an event in a scenario file may have; the schema's event lists the same ones */
export const EVENT_KEYS: readonly string[] = ['id', 'day', 'hour', 'type', 'name', 'data', 'who'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const listOf = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const label = (e: ScenarioEvent): string => '"' + (e.name ?? e.type) + '" (day ' + e.day + ')';

/** a scenario with nothing in it: the simulation as it is */
export const emptyScenario = (): Scenario => ({ name: null, from: [], given: {}, actors: {}, events: [] });

/** reads what a file holds as a scenario and refuses what it does not understand, so a mistyped key is said and not ignored */
export function parseScenario(text: unknown, where: string): ScenarioFile {
  let j = text;
  /* JSON.parse quotes the text it could not read: a file that is not JSON is said to be so, and none of it is repeated */
  if (typeof text === 'string') try { j = JSON.parse(text) as unknown; } catch (e) { if (e instanceof SyntaxError) throw new Error(where + ' is not JSON.'); throw e; }
  if (Array.isArray(j)) return checked({ events: j as ScenarioEvent[] }, where);
  if (!isObject(j)) throw new Error(where + ' must hold a scenario (an object) or a list of events.');
  return checked(j as ScenarioFile, where);
}

function checked(f: ScenarioFile, where: string): ScenarioFile {
  const unknown = Object.keys(f).filter(k => !KEYS.has(k));
  if (unknown.length) throw new Error(where + ' has ' + (unknown.length === 1 ? 'a key' : 'keys') + ' a scenario does not have: ' + unknown.join(', ') + '. A scenario has: ' + [...KEYS].join(', ') + '.');
  for (const k of ['$schema', 'name', 'about', 'extends', 'variant', 'start'] as const) if (f[k] !== undefined && typeof f[k] !== 'string') throw new Error(where + ': `' + k + '` is text.');
  if (f.days !== undefined && !(Number.isInteger(f.days) && f.days >= 1)) throw new Error(where + ': `days` is a whole number, 1 or more.');
  if (f.seed !== undefined && !Number.isFinite(f.seed)) throw new Error(where + ': `seed` is a number.');
  if (f.start !== undefined && (!/^\d{4}-\d{2}-\d{2}/.test(f.start) || Number.isNaN(Date.parse(f.start)))) throw new Error(where + ': `start` is not a date (write it as 2026-03-02T09:00:00Z).');
  if (f.given !== undefined && !isObject(f.given)) throw new Error(where + ': `given` is an object.');
  if (f.events !== undefined && !Array.isArray(f.events)) throw new Error(where + ': `events` is a list.');
  for (const e of f.events ?? []) {
    const said = JSON.stringify(e)?.slice(0, 120);
    if (!isObject(e)) throw new Error(where + ': an event is an object: ' + said);
    const odd = Object.keys(e).filter(k => !EVENT_KEYS.includes(k));
    if (odd.length) throw new Error(where + ': an event has ' + (odd.length === 1 ? 'a key' : 'keys') + ' an event does not have: ' + odd.join(', ') + '. An event has: ' + EVENT_KEYS.join(', ') + '.');
    if (!(Number.isInteger(e.day) && e.day >= 1)) throw new Error(where + ': an event\'s `day` is a whole number, 1 or more: ' + said);
    if (typeof e.type !== 'string') throw new Error(where + ': an event\'s `type` is the name of its handler, as text: ' + said);
    if (e.hour !== undefined && !(typeof e.hour === 'number' && e.hour >= 0 && e.hour < 24)) throw new Error(where + ': an event\'s `hour` is a number from 0 up to 24: ' + said);
    if ((e.id !== undefined && typeof e.id !== 'string') || (e.name !== undefined && typeof e.name !== 'string')) throw new Error(where + ': an event\'s `id` and `name` are text: ' + said);
    if (e.who !== undefined && e.who !== 'world' && e.who !== 'person') throw new Error(where + ': an event\'s `who` is "world" or "person": ' + said);
  }
  if (f.drop !== undefined && !(Array.isArray(f.drop) && f.drop.every(x => typeof x === 'string'))) throw new Error(where + ': `drop` is a list of event ids.');
  if (f.actors !== undefined) {
    if (!isObject(f.actors)) throw new Error(where + ': `actors` is an object, one entry a played part.');
    for (const [k, p] of Object.entries(f.actors)) {
      const bad = !isObject(p) || Object.keys(p).some(x => x !== 'brief' && x !== 'add') || (p.brief !== undefined && typeof p.brief !== 'string') || !listOf(p.add as string | string[] | undefined).every(x => typeof x === 'string');
      if (bad) throw new Error(where + ': the part "' + k + '" takes `brief` (its instructions, replaced) and `add` (words put after them), each as text.');
    }
  }
  const ids = (f.events ?? []).map(e => e.id).filter((x): x is string => x !== undefined);
  const twice = ids.find((x, i) => ids.indexOf(x) !== i);
  if (twice !== undefined) throw new Error(where + ' has two events with the id "' + twice + '".');
  return f;
}

/** one scenario built on another: the second says what differs, and wins wherever both speak */
export function buildOn(base: Scenario, next: ScenarioFile, where = 'The scenario'): Scenario {
  const out: Scenario = {
    name: next.name ?? null, from: base.name ? [...base.from, base.name] : [...base.from],
    given: { ...base.given, ...(next.given ?? {}) }, actors: {}, events: [],
  };
  const about = next.about ?? base.about, days = next.days ?? base.days, seed = next.seed ?? base.seed, start = next.start ?? base.start, variant = next.variant ?? base.variant;
  if (about !== undefined) out.about = about;
  if (days !== undefined) out.days = days;
  if (seed !== undefined) out.seed = seed;
  if (start !== undefined) out.start = start;
  if (variant !== undefined) out.variant = variant;
  for (const k of new Set([...Object.keys(base.actors), ...Object.keys(next.actors ?? {})])) {
    const b = base.actors[k], n = next.actors?.[k];
    /* new instructions take the place of the old ones and of what had been added to them: an addition was written for the old text */
    out.actors[k] = n?.brief !== undefined ? { brief: n.brief, add: listOf(n.add) } : { ...(b?.brief !== undefined ? { brief: b.brief } : {}), add: [...(b?.add ?? []), ...listOf(n?.add)] };
  }
  const drop = new Set(next.drop ?? []);
  for (const id of drop) if (!base.events.some(e => e.id === id)) throw new Error(where + ' drops the event "' + id + '", and what it builds on has no event with that id. It has: ' + (base.events.map(e => e.id).filter(Boolean).join(', ') || 'none with an id') + '.');
  const mine = new Map((next.events ?? []).filter(e => e.id !== undefined).map(e => [e.id!, e]));
  const placed = new Set<string>();
  for (const e of base.events) {
    if (e.id !== undefined && drop.has(e.id)) continue;
    if (e.id !== undefined && mine.has(e.id)) { out.events.push(mine.get(e.id)!); placed.add(e.id); } else out.events.push(e);
  }
  for (const e of next.events ?? []) if (e.id === undefined || !placed.has(e.id)) out.events.push(e);
  return out;
}

/** a reference that is a path to a file, not a name in the folder */
const isPath = (ref: string): boolean => ref.endsWith('.json') || ref.includes('/') || ref.includes('\\');
const fileOf = (ref: string, dir: string): string | null => {
  const asPath = isAbsolute(ref) ? ref : resolve(dir, ref);
  if (isPath(ref)) return existsSync(asPath) ? asPath : null;
  const named = join(dir, ref + '.json');
  return existsSync(named) ? named : null;
};

/** the names of the scenarios in a folder */
export const scenarioNames = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort() : [];

/**
 * Reads a scenario by its name in a folder, or by its path, and folds in everything it builds on.
 * A scenario that builds on itself, however far round, is refused.
 */
export function loadScenario(ref: string, dir = 'scenarios'): Scenario {
  const walk = (r: string, from: string, seen: string[]): Scenario => {
    const file = fileOf(r, from);
    if (!file) {
      const have = scenarioNames(from);
      throw new Error('No scenario "' + r + '" in ' + from + '.' + (have.length ? ' It has: ' + have.join(', ') + '.' : ' The folder holds none.'));
    }
    if (seen.includes(file)) throw new Error('The scenario ' + basename(file) + ' builds on itself: ' + [...seen, file].map(f => basename(f, '.json')).join(' -> ') + '.');
    /* `extends` can name any file by its path. One that is not a scenario is said to be so, and nothing in it (its keys, its
       events) is repeated: it may be a file the person never meant to show. A file named directly is told about in full */
    const byPath = seen.length > 0 && isPath(r), text = readFileSync(file, 'utf8');
    let f: ScenarioFile;
    try { f = parseScenario(text, basename(file)); } catch (e) {
      if (byPath && !(e instanceof Error && e.message === basename(file) + ' is not JSON.')) throw new Error(basename(file) + ' is not a scenario.');
      throw e;
    }
    const base = f.extends !== undefined ? walk(f.extends, dirname(file), [...seen, file]) : emptyScenario();
    return buildOn(base, { ...f, name: f.name ?? basename(file, '.json') }, basename(file));
  };
  return walk(ref, resolve(dir), []);
}

export interface ScenarioLine { name: string; about: string | null; extends: string | null; days: number | null; events: number; error?: string }
/** every scenario in a folder, each as it would run; one that cannot be read is listed with why */
export function listScenarios(dir = 'scenarios'): ScenarioLine[] {
  return scenarioNames(dir).map(name => {
    try {
      const s = loadScenario(name, dir);
      return { name, about: s.about ?? null, extends: s.from[s.from.length - 1] ?? null, days: s.days ?? null, events: s.events.length };
    } catch (e) { return { name, about: null, extends: null, days: null, events: 0, error: e instanceof Error ? e.message : String(e) }; }
  });
}

/** keeps a scenario in a folder under a name. One already there is left alone unless `replace` is set */
export function saveScenario(dir: string, name: string, f: ScenarioFile, o: { replace?: boolean } = {}): string {
  if (!NAME.test(name)) throw new Error('A scenario\'s name is letters, digits, dots, dashes and underscores: "' + name + '" is not.');
  const file = join(dir, name + '.json');
  if (existsSync(file) && !o.replace) throw new Error('A scenario named "' + name + '" is already in ' + dir + '. Give another name, or say it may be replaced.');
  mkdirSync(dir, { recursive: true });
  const { name: _n, ...rest } = checked(f, name);
  writeFileSync(file, JSON.stringify(rest, null, 2) + '\n');
  return file;
}

/** a ready scenario written back as a file that stands alone */
export function asFile(s: Scenario): ScenarioFile {
  const actors = Object.fromEntries(Object.entries(s.actors).filter(([, p]) => p.brief !== undefined || p.add.length).map(([k, p]) => [k, { ...(p.brief !== undefined ? { brief: p.brief } : {}), ...(p.add.length ? { add: p.add } : {}) }]));
  return {
    ...(s.about !== undefined ? { about: s.about } : {}), ...(s.days !== undefined ? { days: s.days } : {}), ...(s.seed !== undefined ? { seed: s.seed } : {}),
    ...(s.start !== undefined ? { start: s.start } : {}), ...(s.variant !== undefined ? { variant: s.variant } : {}),
    ...(Object.keys(s.given).length ? { given: s.given } : {}), ...(Object.keys(actors).length ? { actors } : {}), ...(s.events.length ? { events: s.events } : {}),
  };
}

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, canon(v[k])])) : v;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/**
 * A short mark of what a scenario makes happen: two scenarios with the same mark run the same situation. Its name, its one line
 * and what it was built on are left out, so a renamed copy keeps its mark.
 */
export function scenarioDigest(s: Scenario): string {
  const body = { days: s.days ?? null, seed: s.seed ?? null, start: s.start !== undefined ? new Date(s.start).toISOString() : null, variant: s.variant ?? null, given: s.given, actors: Object.fromEntries(Object.entries(s.actors).filter(([, p]) => p.brief !== undefined || p.add.length)), events: s.events };
  return createHash('sha256').update(JSON.stringify(canon(body))).digest('hex').slice(0, 12);
}

/** how the second scenario differs from the first, one plain sentence a difference; empty when they run the same situation */
export function scenarioDiff(before: Scenario, after: Scenario): string[] {
  const out: string[] = [];
  const said = (v: unknown): string => (v === undefined || v === null ? 'the simulation\'s own' : String(v));
  if ((before.days ?? null) !== (after.days ?? null)) out.push('Days: ' + said(before.days) + ' before, ' + said(after.days) + ' now.');
  if ((before.seed ?? null) !== (after.seed ?? null)) out.push('The seed: ' + said(before.seed) + ' before, ' + said(after.seed) + ' now.');
  const startOf = (s: Scenario): string | null => (s.start !== undefined ? new Date(s.start).toISOString() : null);
  if (startOf(before) !== startOf(after)) out.push('Day 1: ' + said(startOf(before)) + ' before, ' + said(startOf(after)) + ' now.');
  if ((before.variant ?? null) !== (after.variant ?? null)) out.push('The variant: ' + said(before.variant) + ' before, ' + said(after.variant) + ' now.');
  const given = [...new Set([...Object.keys(before.given), ...Object.keys(after.given)])].filter(k => !same(before.given[k], after.given[k]));
  if (given.length) out.push('What the world is given at the start differs at: ' + given.join(', ') + '.');
  const text = (s: Scenario, k: string): string => JSON.stringify([s.actors[k]?.brief ?? null, s.actors[k]?.add ?? []]);
  for (const k of [...new Set([...Object.keys(before.actors), ...Object.keys(after.actors)])].sort()) if (text(before, k) !== text(after, k)) out.push('The instructions of the part "' + k + '" differ.');
  /* an event is the same event when it has the same id; one without an id is the same only when nothing in it differs */
  const key = (e: ScenarioEvent): string => (e.id !== undefined ? 'id:' + e.id : JSON.stringify(canon(e)));
  const b = new Map(before.events.map(e => [key(e), e])), a = new Map(after.events.map(e => [key(e), e]));
  const added = after.events.filter(e => !b.has(key(e))), removed = before.events.filter(e => !a.has(key(e)));
  const changed = after.events.filter(e => e.id !== undefined && b.has(key(e)) && !same(b.get(key(e)), e));
  const some = (es: ScenarioEvent[]): string => es.slice(0, 4).map(label).join(', ') + (es.length > 4 ? ' and ' + (es.length - 4) + ' more' : '');
  if (added.length) out.push(added.length + ' event' + (added.length === 1 ? '' : 's') + ' only now: ' + some(added) + '.');
  if (removed.length) out.push(removed.length + ' event' + (removed.length === 1 ? '' : 's') + ' only before: ' + some(removed) + '.');
  if (changed.length) out.push(changed.length + ' event' + (changed.length === 1 ? '' : 's') + ' changed: ' + some(changed) + '.');
  if (!out.length && !same(before.events.map(key), after.events.map(key))) out.push('The same events, in another order.');
  return out;
}

/** true when the path is a folder (a finished run's, say) */
export const isFolder = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();
