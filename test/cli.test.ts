import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

/* every folder a test makes is removed when this file's tests end, so runs leave nothing behind in the system's temp folder */
const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix: string): string => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };

const here = import.meta.dirname;
const CLI = join(here, '..', 'src', 'cli.ts');
const OLD_NODE = join(here, 'fixtures', 'old-node.mjs');
const VERSION = (JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version: string }).version;

/* a small simulation with no imports: a counter of finished work, a model that finishes nothing on day 3, and a played part */
const SIM = `export default {
  name: 'tally',
  start: '2026-03-02T09:00:00Z',
  days: 4,
  setup: ({ given }) => ({ done: 0, step: given.step ?? 1 }),
  tick: async w => {
    await w.turn('work', { day: w.day }, async ({ model, tool }) => {
      const r = await model({ model: 'm', day: w.day, step: w.state.step });
      await tool('finish', { n: r.n });
      return 'Finished ' + r.n + ' on day ' + w.day + '.';
    });
    await w.decide('approve', { day: w.day });
  },
  tools: (name, input, w) => { w.state.done += input.n; return { done: w.state.done }; },
  model: async req => ({ model: 'm', n: req.day === 3 ? 0 : req.step }),
  actors: { boss: { plays: 'person', name: 'The boss', brief: 'Approve the odd days.' } },
  decisions: { approve: { by: 'boss', ask: 'Approve the day?', answer: { answer: ['yes', 'no'] }, fallback: c => ({ answer: c.day % 2 ? 'yes' : 'no' }) } },
  on: { rush: (w, data) => { w.state.step = data.step; } },
  metrics: { done: { read: w => w.state.done, better: 'up' } },
  checks: [{ name: 'something finished', run: day => day.turns.some(t => !t.text.startsWith('Finished 0')) ? true : { pass: false, note: 'nothing finished' } }],
  variants: { idle: { model: async () => ({ model: 'm', n: 0 }), note: 'Finishes nothing.' } },
};
`;

const folder = (): string => {
  const dir = tempDir('fennec-cli-');
  writeFileSync(join(dir, 'fennec.sim.mjs'), SIM);
  return dir;
};
/* the command as a person runs it, in a folder of its own. A step summary the test did not ask for never reaches the real one */
function cli(dir: string, args: string[], o: { env?: Record<string, string>; old?: boolean } = {}): { code: number | null; out: string; err: string } {
  const env: Record<string, string | undefined> = { ...process.env, ...o.env };
  if (!o.env?.GITHUB_STEP_SUMMARY) delete env.GITHUB_STEP_SUMMARY;
  const r = spawnSync(process.execPath, [...(o.old ? ['--import', OLD_NODE] : []), CLI, ...args], { cwd: dir, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('--version prints the version in package.json; --help and every command\'s --help print the help with the exit codes', () => {
  const dir = folder();
  for (const v of ['--version', '-v']) assert.deepEqual([cli(dir, [v]).code, cli(dir, [v]).out], [0, VERSION + '\n']);
  const top = cli(dir, ['--help']);
  assert.equal(top.code, 0);
  for (const cmd of ['run', 'compare', 'show', 'scenarios', 'scenario', 'init']) assert.match(top.out, new RegExp('fennec-simulations ' + cmd + '\\b'));
  assert.match(top.out, /Exit codes\n {2}0 {2}nothing got worse\n {2}1 {2}something got worse.*\n {2}2 {2}a usage error, or a failure/);
  for (const cmd of ['run', 'compare', 'show', 'scenarios', 'scenario', 'init']) {
    for (const h of ['--help', '-h']) {
      const r = cli(dir, [cmd, h]);
      assert.equal(r.code, 0, cmd + ' ' + h);
      assert.match(r.out, new RegExp('^ {2}fennec-simulations ' + cmd + '\\b'));
      assert.match(r.out, /Exit codes\n/);
      assert.equal(r.err, '');
    }
  }
  assert.match(cli(dir, ['run', '--help']).out, /--seed <n> .*whole number[\s\S]*--json/);
  assert.ok(!existsSync(join(dir, 'runs')), 'asking for help runs nothing');
});

test('an unknown command prints the help to stderr and exits 2; an unknown flag is named and points to --help', () => {
  const dir = folder();
  const bad = cli(dir, ['rnu']);
  assert.equal(bad.code, 2);
  assert.equal(bad.out, '');
  assert.match(bad.err, /^Unknown command "rnu"\.\n\n[\s\S]*fennec-simulations run \[options\][\s\S]*Exit codes\n/);
  for (const [args, flag] of [[['run', '--dayz', '3'], '--dayz'], [['show', 'x', '-q'], '-q'], [['scenarios', '--scenario', 'x'], '--scenario'], [['init', '--force'], '--force']] as const) {
    const r = cli(dir, [...args]);
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.err, new RegExp('has no option ' + flag + '\\. See: fennec-simulations ' + args[0] + ' --help'));
  }
  assert.match(cli(dir, ['run', 'now']).err, /run does not take "now"\. See: fennec-simulations run --help/);
  assert.equal(cli(dir, ['run', '--seed']).err, 'The option --seed needs a value. See: fennec-simulations run --help\n');
  assert.equal(cli(dir, ['show', 'x', '--day']).err, 'The option --day needs a value. See: fennec-simulations show --help\n');
  assert.equal(cli(dir, []).code, 0);
});

test('--seed takes a whole number: anything else is refused before anything runs, as --days is', () => {
  const dir = folder();
  for (const seed of ['abc', '1.5', '', '7x', '1e3']) {
    const r = cli(dir, ['run', '--seed', seed, '--no-cache']);
    assert.equal(r.code, 2, 'seed ' + JSON.stringify(seed));
    assert.match(r.err, /--seed takes a whole number\./);
  }
  assert.match(cli(dir, ['run', '--days', 'two']).err, /--days takes a whole number/);
  assert.ok(!existsSync(join(dir, 'runs')), 'nothing ran');
  const ok = cli(dir, ['run', '--seed=-12', '--no-cache', '--out', 'runs/seeded']);
  assert.equal(ok.code, 0, ok.err);
  assert.equal((JSON.parse(readFileSync(join(dir, 'runs', 'seeded', 'run.json'), 'utf8')) as { seed: number }).seed, -12);
});

test('below Node 24 the command and the npm scripts stop at once and say why', () => {
  const dir = folder();
  const r = cli(dir, ['run', '--no-cache'], { old: true });
  assert.deepEqual([r.code, r.err], [2, 'fennec-simulations needs Node 24 or later (this is v22.1.0).\n']);
  assert.ok(!existsSync(join(dir, 'runs')), 'nothing ran');
  assert.equal(cli(dir, ['--version'], { old: true }).code, 2);
  const check = join(here, '..', 'scripts', 'node-check.mjs');
  const old = spawnSync(process.execPath, ['--import', OLD_NODE, check], { encoding: 'utf8' });
  assert.deepEqual([old.status, old.stderr], [1, 'fennec-simulations needs Node 24 or later (this is v22.1.0).\n']);
  const now = spawnSync(process.execPath, [check], { encoding: 'utf8' });
  assert.deepEqual([now.status, now.stderr], [0, '']);
});

test('init twice is harmless: the second leaves the simulation and .gitignore as they were', () => {
  const dir = tempDir('fennec-cli-');
  writeFileSync(join(dir, '.gitignore'), 'node_modules/');
  assert.equal(cli(dir, ['init']).code, 0);
  const sim = readFileSync(join(dir, 'fennec.sim.ts'), 'utf8'), ignore = readFileSync(join(dir, '.gitignore'), 'utf8');
  assert.match(ignore, /^node_modules\/\n# fennec-simulations[^\n]*\nruns\/\n$/);
  writeFileSync(join(dir, 'fennec.sim.ts'), sim + '// mine\n');
  const again = cli(dir, ['init']);
  assert.equal(again.code, 0);
  assert.match(again.out, /already here: left as it is/);
  assert.equal(readFileSync(join(dir, 'fennec.sim.ts'), 'utf8'), sim + '// mine\n');
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), ignore);
});

test('scenarios exits 1 and says why when a file cannot be read, and 0 when every one can', () => {
  const dir = folder(), sc = join(dir, 'scenarios');
  mkdirSync(sc);
  writeFileSync(join(sc, 'busy.json'), JSON.stringify({ about: 'A busy week.', events: [{ day: 2, type: 'rush', data: { step: 2 } }] }));
  const fine = cli(dir, ['scenarios']);
  assert.deepEqual([fine.code, /busy +the simulation's days · 1 event · A busy week\./.test(fine.out)], [0, true]);
  writeFileSync(join(sc, 'typo.json'), JSON.stringify({ dayz: 3 }));
  writeFileSync(join(sc, 'broken.json'), '{ "days": ');
  const r = cli(dir, ['scenarios']);
  assert.equal(r.code, 1);
  assert.match(r.out, /typo +cannot be read: .*dayz/);
  assert.match(r.out, /broken +cannot be read: /);
  assert.match(r.out, /busy +the simulation's days/);
});

test('run --json prints one JSON object in place of the lines: the totals, each day\'s verdict and failed checks, the metrics\' last readings', () => {
  const dir = folder();
  const r = cli(dir, ['run', '--json', '--no-cache', '--out', 'runs/one']);
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out) as { tool: string; version: string; name: string; totals: { good: number; bad: number; turns: number }; stopped: unknown; days: Array<{ day: number; verdict: string; failed: Array<{ name: string; note?: string }> }>; metrics: Record<string, { last: number | null; first: number | null; better: string }>; against: unknown; report: { html: string; json: string; md: string } };
  assert.deepEqual([j.tool, j.version], ['fennec-simulations', VERSION]);
  const at = join(realpathSync(dir), 'runs', 'one');
  assert.deepEqual(j.report, { html: join(at, 'report.html'), json: join(at, 'run.json'), md: join(at, 'report.md') });
  assert.deepEqual([j.name, j.totals.good, j.totals.bad, j.totals.turns, j.stopped, j.against], ['tally', 3, 1, 4, null, null]);
  assert.deepEqual(j.days.map(d => d.verdict), ['good', 'good', 'bad', 'good']);
  assert.deepEqual(j.days[2]!.failed, [{ name: 'something finished', note: 'nothing finished' }]);
  assert.deepEqual(j.metrics.done, { better: 'up', first: 1, last: 3 });
  for (const f of Object.values(j.report)) assert.ok(existsSync(f), f);
  /* set against an earlier run, the comparison is in it and the exit code says whether anything got worse */
  const worse = cli(dir, ['run', '--json', '--no-cache', '--variant', 'idle', '--against', 'runs/one', '--out', 'runs/idle']);
  assert.equal(worse.code, 1);
  const w = JSON.parse(worse.out) as { against: { broke: number; worse: boolean; metrics: Array<{ change: string }> } };
  assert.deepEqual([w.against.broke, w.against.worse, w.against.metrics[0]!.change], [3, true, 'worse']);
  /* without it, the human lines */
  const lines = cli(dir, ['run', '--no-cache', '--out', 'runs/two']);
  assert.match(lines.out, /^ {2}\+ day {2}1 {2}2026-03-02/);
  assert.throws(() => JSON.parse(lines.out));
});

test('every run writes report.md beside report.html, and adds it to the file GITHUB_STEP_SUMMARY names', () => {
  const dir = folder(), summary = join(dir, 'step-summary.md');
  writeFileSync(summary, 'Earlier steps.\n');
  const first = cli(dir, ['run', '--no-cache', '--variant', 'idle', '--out', 'runs/idle'], { env: { GITHUB_STEP_SUMMARY: summary } });
  assert.equal(first.code, 0, first.err);
  const md = readFileSync(join(dir, 'runs', 'idle', 'report.md'), 'utf8');
  assert.ok(existsSync(join(dir, 'runs', 'idle', 'report.html')));
  assert.match(md, /^## fennec-simulations: tally, idle\n\n4 days: 0 good, 4 bad\./);
  assert.match(md, /\| done \(higher is better\) \| 0 \| 0 \|/);
  assert.match(md, /Report: `runs\/idle\/report\.html`/);
  assert.equal(readFileSync(summary, 'utf8'), 'Earlier steps.\n' + md + '\n');
  const second = cli(dir, ['run', '--no-cache', '--against', 'runs/idle', '--out', 'runs/now'], { env: { GITHUB_STEP_SUMMARY: summary } });
  assert.equal(second.code, 0, second.err);
  const now = readFileSync(join(dir, 'runs', 'now', 'report.md'), 'utf8');
  assert.match(now, /Against the earlier run \(idle\): 3 days turned good, 0 turned bad\./);
  assert.match(now, /\| 1 \| bad \| good \| {2}\|/);
  assert.match(now, /\| done \(higher is better\) \| 1 \| 3 \| 0 \| better \|/);
  assert.equal(readFileSync(summary, 'utf8'), 'Earlier steps.\n' + md + '\n' + now + '\n');
  /* compare writes one too */
  const c = cli(dir, ['compare', 'runs/idle', 'runs/now', '--out', 'runs/cmp'], { env: { GITHUB_STEP_SUMMARY: summary } });
  assert.equal(c.code, 0, c.err);
  assert.ok(existsSync(join(dir, 'runs', 'cmp', 'report.md')));
  assert.ok(readFileSync(summary, 'utf8').endsWith(readFileSync(join(dir, 'runs', 'cmp', 'report.md'), 'utf8') + '\n'));
  /* and without the variable, nothing is added */
  cli(dir, ['run', '--no-cache', '--out', 'runs/quiet']);
  assert.ok(existsSync(join(dir, 'runs', 'quiet', 'report.md')));
  assert.equal(readFileSync(summary, 'utf8').split('## fennec-simulations').length, 4);
});

test('show prints a run a line a day, and with --day all of one day: verdict, checks, events, turns, decisions', () => {
  const dir = folder();
  assert.equal(cli(dir, ['run', '--no-cache', '--out', 'runs/one']).code, 0);
  const all = cli(dir, ['show', 'runs/one']);
  assert.equal(all.code, 0, all.err);
  assert.match(all.out, /^tally: 4 of 4 days, 2026-03-02 to 2026-03-05\. Seed 1\.\n4 days: 3 good, 1 bad\./);
  assert.match(all.out, / {2}v day {2}3 {2}2026-03-04 {2}something finished\n/);
  assert.match(all.out, /show runs\/one --day <n>/);
  const day = cli(dir, ['show', join('runs', 'one', 'run.json'), '--day', '3']);
  assert.equal(day.code, 0, day.err);
  assert.match(day.out, /^Day 3 of 4, 2026-03-04: bad\. Cost not known\.\n/);
  assert.match(day.out, /Checks\n {2}fails {3}something finished: nothing finished\n/);
  assert.match(day.out, /What happened\n {2}09:00 {2}person {2}The boss: approve: \{\n {6} "answer": "yes"\n {6}\} \(decided by rule\)\n/);
  assert.match(day.out, /The agent's turns\n {2}09:00 {2}work {2}day03-01-work {2}1 model call; tools: finish; cost not known\n {4}Finished 0 on day 3\.\n {4}tape: tapes\/day03-01-work\.tape\.json/);
  assert.match(day.out, /Decisions\n {2}09:00 {2}boss {2}approve, by rule \(chance 0\.\d{3}\): \{"answer":"yes"\}\n/);
  assert.match(day.out, /Readings at the end of the day\n {2}done {2}2 {2}\(higher is better\)/);
  for (const bad of ['0', '5', 'three']) {
    const r = cli(dir, ['show', 'runs/one', '--day', bad]);
    assert.deepEqual([r.code, /--day takes a day of the run: 1 to 4\./.test(r.err)], [2, true], bad);
  }
  assert.equal(cli(dir, ['show', 'runs/none']).code, 2);
  assert.equal(cli(dir, ['show']).code, 2);
});

/* a control character or a bidi control that reached a terminal raw: the newline and the tab are the two that may */
const RAW = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/;

test('text from a run, a scenario or an error never reaches the terminal with a control character or a bidi control in it', () => {
  const dir = folder();
  mkdirSync(join(dir, 'scenarios'));
  writeFileSync(join(dir, 'scenarios', 'odd.json'), JSON.stringify({
    name: 'odd\u001b[31m‮name', about: 'About \u001b[2J⁦it.', events: [{ day: 1, type: 'rush', name: 'A rush \u001b]0;title\u0007 ‮here', data: { step: 1 } }],
  }));
  const ran = cli(dir, ['run', '--scenario', 'odd', '--no-cache', '--out', 'runs/odd']);
  assert.equal(ran.code, 0, ran.err);
  assert.doesNotMatch(ran.out, RAW);
  assert.match(ran.out, /day {2}1 {2}2026-03-02 {2}A rush \?\]0;title\? \?here\n/);
  const all = cli(dir, ['show', 'runs/odd']);
  assert.doesNotMatch(all.out, RAW);
  assert.match(all.out, /Scenario odd\?\[31m\?name\./);
  const day = cli(dir, ['show', 'runs/odd', '--day', '1']);
  assert.doesNotMatch(day.out, RAW);
  assert.match(day.out, / {2}09:00 {2}world {3}A rush \?\]0;title\? \?here\n/);
  const list = cli(dir, ['scenarios']);
  assert.doesNotMatch(list.out, RAW);
  assert.match(list.out, /About \?\[2J\?it\./);
  /* JSON keeps the text, written as escapes */
  const one = cli(dir, ['scenario', 'odd']);
  assert.doesNotMatch(one.out, RAW);
  assert.equal((JSON.parse(one.out) as { name: string }).name, 'odd\u001b[31m‮name');
  const json = cli(dir, ['run', '--scenario', 'odd', '--json', '--no-cache', '--out', 'runs/odd-json']);
  assert.doesNotMatch(json.out, RAW);
  assert.equal((JSON.parse(json.out) as { scenario: string }).scenario, 'odd\u001b[31m‮name');
  /* an error that repeats what it was given, and an unknown command */
  const err = cli(dir, ['scenario', 'no\u001b[2Jpe⁧']);
  assert.equal(err.code, 2);
  assert.doesNotMatch(err.err, RAW);
  assert.match(err.err, /^No scenario "no\?\[2Jpe\?"/);
  const cmd = cli(dir, ['r\u001b[2Jun']);
  assert.doesNotMatch(cmd.err, RAW);
  assert.match(cmd.err, /^Unknown command "r\?\[2Jun"/);
});

/* just enough of a DOM for the report page's script to draw into: elements hold children and text, and nothing parses markup */
interface FakeNode { tag: string; text: string; className: string; children: FakeNode[]; attrs: Record<string, string>; textContent: string; [k: string]: unknown }
function fakeNode(tag: string, text = ''): FakeNode {
  const n = {
    tag, text, className: '', children: [] as FakeNode[], attrs: {} as Record<string, string>, style: {}, dataset: {}, title: '', onclick: null as null | (() => void),
    get textContent(): string { return n.text + n.children.map(c => c.textContent).join(''); },
    set textContent(v: string) { n.text = String(v); n.children = []; },
    get childNodes(): FakeNode[] { return n.children; },
    appendChild(c: FakeNode) { n.children.push(c); return c; },
    setAttribute(k: string, v: unknown) { n.attrs[k] = String(v); },
    getAttribute(k: string) { return n.attrs[k] ?? null; },
    remove() {}, scrollIntoView() {}, focus() {}, click() { n.onclick?.(); },
  };
  return n as unknown as FakeNode;
}
/** draws a report.html's page in the fake DOM and returns its head's line of facts */
function headOf(html: string): string {
  const data = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)![1]!;
  const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
  const main = fakeNode('main'), theme = fakeNode('button');
  const document = {
    documentElement: { dataset: {} },
    getElementById: (id: string) => (id === 'data' ? { textContent: data } : id === 'theme' ? theme : null),
    querySelector: (q: string) => (q === 'main' ? main : null),
    createElement: (t: string) => fakeNode(t), createElementNS: (_ns: string, t: string) => fakeNode(t), createTextNode: (s: string) => fakeNode('#text', s),
  };
  runInNewContext(script, { document, matchMedia: () => ({ matches: false }), localStorage: { getItem: () => null, setItem: () => {} } });
  return main.children.find(c => c.tag === 'p' && c.className === 'meta')!.textContent;
}

test('the report page says what it is set against: a variant by name, or an earlier run', () => {
  const dir = folder();
  cli(dir, ['run', '--no-cache', '--variant', 'idle', '--out', 'runs/idle']);
  cli(dir, ['run', '--no-cache', '--against', 'runs/idle', '--out', 'runs/now']);
  cli(dir, ['run', '--no-cache', '--against', 'runs/now', '--out', 'runs/again']);
  assert.match(headOf(readFileSync(join(dir, 'runs', 'now', 'report.html'), 'utf8')), / · set against the variant "idle" \(4 days\)$/);
  assert.match(headOf(readFileSync(join(dir, 'runs', 'again', 'report.html'), 'utf8')), / · set against an earlier run of 4 days$/);
  assert.match(headOf(readFileSync(join(dir, 'runs', 'idle', 'report.html'), 'utf8')), /2026 · seed 1$/);
});
