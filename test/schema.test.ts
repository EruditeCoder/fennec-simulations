import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asFile, EVENT_KEYS, loadScenario, parseScenario, SCENARIO_KEYS, scenarioDigest } from '../src/index.ts';

/* every folder a test makes is removed when this file's tests end, so runs leave nothing behind in the system's temp folder */
const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix: string): string => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };

const here = import.meta.dirname;
type Schema = { [k: string]: any };
const SCHEMA = JSON.parse(readFileSync(join(here, '..', 'schema', 'scenario.schema.json'), 'utf8')) as Schema;

/*
 * Just enough of a JSON Schema validator for the keywords scenario.schema.json uses. A keyword it does not know is an error, never
 * passed over: a schema that grows a rule this cannot check would otherwise read as agreeing with the parser.
 */
const KNOWN = new Set(['$schema', '$id', '$defs', '$ref', 'title', 'description', 'type', 'properties', 'additionalProperties', 'required', 'items', 'minimum', 'exclusiveMaximum', 'enum', 'pattern']);
const typeOf = (v: unknown): string[] => (v === null ? ['null'] : Array.isArray(v) ? ['array'] : typeof v === 'number' ? (Number.isInteger(v) ? ['number', 'integer'] : ['number']) : [typeof v]);
function problems(s: Schema, v: unknown, at = '$'): string[] {
  for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error('The test\'s validator does not know the keyword ' + k + ' (at ' + at + ').');
  if (s.$ref) return problems(String(s.$ref).replace('#/', '').split('/').reduce((x: Schema, p: string) => x[p], SCHEMA), v, at);
  const out: string[] = [];
  if (s.type && !([] as string[]).concat(s.type).some(t => typeOf(v).includes(t))) return [at + ' is not ' + ([] as string[]).concat(s.type).join(' or ')];
  if (s.enum && !s.enum.includes(v)) out.push(at + ' is not one of ' + s.enum.join(', '));
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) out.push(at + ' is below ' + s.minimum);
    if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) out.push(at + ' is not below ' + s.exclusiveMaximum);
  }
  if (typeof v === 'string' && s.pattern && !new RegExp(s.pattern, 'u').test(v)) out.push(at + ' does not match ' + s.pattern);
  if (Array.isArray(v) && s.items) v.forEach((x, i) => out.push(...problems(s.items, x, at + '[' + i + ']')));
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    for (const r of s.required ?? []) if (!(r in o)) out.push(at + ' has no ' + r);
    for (const [k, x] of Object.entries(o)) {
      if (s.properties?.[k]) out.push(...problems(s.properties[k], x, at + '.' + k));
      else if (s.additionalProperties === false) out.push(at + ' has the key ' + k + ', which the schema does not list');
      else if (s.additionalProperties && typeof s.additionalProperties === 'object') out.push(...problems(s.additionalProperties, x, at + '.' + k));
    }
  }
  return out;
}

const fixtures = (kind: 'valid' | 'invalid'): Array<[string, unknown]> => {
  const dir = join(here, 'fixtures', 'scenarios', kind);
  return readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => [f, JSON.parse(readFileSync(join(dir, f), 'utf8'))]);
};
const reads = (v: unknown): boolean => { try { parseScenario(JSON.stringify(v), 'fixture'); return true; } catch { return false; } };

test('the schema is draft 2020-12 at its address on main, and every field it lists says what it is', () => {
  assert.equal(SCHEMA.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(SCHEMA.$id, 'https://raw.githubusercontent.com/EruditeCoder/fennec-simulations/main/schema/scenario.schema.json');
  const fields = [...Object.entries(SCHEMA.properties), ...Object.entries(SCHEMA.$defs.event.properties), ...Object.entries(SCHEMA.$defs.part.properties)] as Array<[string, Schema]>;
  assert.deepEqual(fields.filter(([, f]) => typeof f.description !== 'string' || f.description.length < 10).map(([k]) => k), []);
  /* the validator can fail: a file the schema plainly refuses is refused */
  assert.notDeepEqual(problems(SCHEMA, { days: 'many' }), []);
});

test('the schema and parseScenario agree on every fixture: each valid one is read and passes, each invalid one is refused by both', () => {
  const valid = fixtures('valid'), invalid = fixtures('invalid');
  assert.ok(valid.length >= 4 && invalid.length >= 20, 'the fixtures are there');
  for (const [name, v] of valid) {
    assert.deepEqual(problems(SCHEMA, v), [], name + ' passes the schema');
    assert.ok(reads(v), name + ' is read by parseScenario');
  }
  for (const [name, v] of invalid) {
    assert.notDeepEqual(problems(SCHEMA, v), [], name + ' is refused by the schema');
    assert.ok(!reads(v), name + ' is refused by parseScenario');
  }
});

test('the keys the schema lists are the keys parseScenario knows, for a scenario, an event and a played part', () => {
  assert.deepEqual(Object.keys(SCHEMA.properties).sort(), [...SCENARIO_KEYS].sort());
  assert.deepEqual(Object.keys(SCHEMA.$defs.event.properties).sort(), [...EVENT_KEYS].sort());
  assert.deepEqual(Object.keys(SCHEMA.$defs.part.properties).sort(), ['add', 'brief']);
  assert.equal(SCHEMA.additionalProperties, false);
  assert.equal(SCHEMA.$defs.event.additionalProperties, false);
  /* by behaviour, not only by the lists: each key of the whole fixture, alone, is read; a key the schema does not list is refused */
  const whole = JSON.parse(readFileSync(join(here, 'fixtures', 'scenarios', 'valid', 'whole.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(whole).sort(), [...SCENARIO_KEYS].sort(), 'the whole fixture has every key');
  for (const k of Object.keys(SCHEMA.properties)) assert.ok(reads({ [k]: whole[k] }), k + ' alone is read');
  const event = (whole.events as Array<Record<string, unknown>>)[0]!;
  assert.deepEqual(Object.keys(event).sort(), [...EVENT_KEYS].sort(), 'the whole fixture\'s first event has every key');
  for (const k of ['notes', 'Days', 'schema']) assert.ok(!reads({ [k]: 1 }) && problems(SCHEMA, { [k]: 1 }).length, k + ' is refused');
});

test('$schema is read past: a file that carries it runs the same scenario, with the same mark, as one that does not', () => {
  const dir = tempDir('fennec-schema-');
  const body = { about: 'A week.', days: 7, given: { cash: 10 }, events: [{ id: 'fair', day: 2, type: 'trade', data: { worth: 5 } }] };
  writeFileSync(join(dir, 'plain.json'), JSON.stringify(body));
  writeFileSync(join(dir, 'marked.json'), JSON.stringify({ $schema: '../schema/scenario.schema.json', ...body }));
  writeFileSync(join(dir, 'elsewhere.json'), JSON.stringify({ $schema: 'https://example.com/another.json', ...body }));
  const [plain, marked, elsewhere] = ['plain', 'marked', 'elsewhere'].map(n => loadScenario(n, dir));
  assert.equal(scenarioDigest(marked!), scenarioDigest(plain!));
  assert.equal(scenarioDigest(elsewhere!), scenarioDigest(plain!));
  assert.deepEqual(asFile(marked!), asFile(plain!));
  assert.ok(!JSON.stringify(marked).includes('schema'), 'nothing of it is kept in the scenario');
  /* the example's scenarios carry it, and every one of them is read */
  const examples = join(here, '..', 'examples', 'shop-stock', 'scenarios');
  for (const f of readdirSync(examples).filter(f => f.endsWith('.json'))) {
    const raw = JSON.parse(readFileSync(join(examples, f), 'utf8')) as Record<string, unknown>;
    assert.equal(raw.$schema, '../../../schema/scenario.schema.json', f + ' names the schema');
    assert.deepEqual(problems(SCHEMA, raw), [], f + ' passes the schema');
    assert.ok(loadScenario(f.slice(0, -5), examples).events.length > 0);
  }
});
