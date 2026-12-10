#!/usr/bin/env node
/**
 * The command line.
 *   fennec-simulations run       run the simulation and write a report
 *   fennec-simulations compare   set two finished runs side by side
 *   fennec-simulations scenarios the saved scenarios, listed
 *   fennec-simulations scenario  one scenario as it would run, or how two differ
 *   fennec-simulations init      write a starter simulation and keep runs out of git
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { folderCache } from './cache.ts';
import { compareRuns, worse } from './compare.ts';
import { loadRun, writeRun } from './report.ts';
import { asFile, buildOn, emptyScenario, isFolder, listScenarios, loadScenario, saveScenario, scenarioDiff, scenarioDigest, scenarioNames, type Scenario, type ScenarioFile } from './scenario.ts';
import { simulate, type Run, type Simulation } from './simulate.ts';

const HELP = `fennec-simulations: run an agent for many simulated days, grade each day, and compare run against run.

  fennec-simulations run [options]
      --config <file>       the simulation (default: fennec.sim.ts, .mjs or .js here)
      --variant <name>      a variant named in the simulation
      --days <n>            how many days (default: the simulation's own)
      --seed <n>            the seed for the world's dice (default: the simulation's own, else 1)
      --scenario <name>     a saved scenario: its name in the scenarios folder, or a file, or an earlier run (to run its scenario)
      --scenarios <dir>     the scenarios folder (default: scenarios)
      --rerun <run>         run an earlier run's scenario again, exactly as it was, and set this run against it
      --brief <part>=<words>      for this run, replace a played part's instructions (@file reads them from a file)
      --brief-add <part>=<words>  for this run, add to a played part's instructions
      --save-as <name>      keep the scenario this run ran, with what was changed for it, in the scenarios folder
      --against <run>       an earlier run (its folder or run.json) to set this one against; exit 1 when this one is worse
      --max-usd <x>         never spend more than this; the run stops there and says so
      --stop-after-bad <n>  stop after n bad days in a row
      --no-cache            call the model for every request, even one sent before
      --out <dir>           where the run goes (default: runs/<name>/<time>)

  fennec-simulations compare <before> <after> [--out <dir>]
  fennec-simulations scenarios [--scenarios <dir>]
  fennec-simulations scenario <name|file|run> [--scenarios <dir>]
  fennec-simulations scenario diff <a> <b> [--scenarios <dir>]
  fennec-simulations init
`;

const CONFIG_NAMES = ['fennec.sim.ts', 'fennec.sim.mjs', 'fennec.sim.js'];
const slug = (s: string): string => s.replace(/[^A-Za-z0-9_-]+/g, '_');

async function loadSim(file: string | undefined): Promise<Simulation> {
  const path = file ? resolve(file) : CONFIG_NAMES.map(n => resolve(n)).find(existsSync);
  if (!path || !existsSync(path)) throw new Error(file ? 'No simulation at ' + file + '.' : 'No simulation here. Run "fennec-simulations init" to write one, or pass --config.');
  const mod = await import(pathToFileURL(path).href) as { default?: Simulation; simulation?: Simulation };
  const sim = mod.default ?? mod.simulation;
  if (!sim || typeof sim.tick !== 'function' || typeof sim.setup !== 'function') throw new Error(path + ' must export a simulation with `setup` and `tick` (as its default export).');
  return sim;
}

/** a scenario by what the command names: a finished run (its folder or run.json), a file, or a name in the scenarios folder */
function scenarioOf(ref: string, dir: string): Scenario {
  const path = resolve(ref);
  if (isFolder(path) ? existsSync(join(path, 'run.json')) : path.endsWith('run.json') && existsSync(path)) {
    const run = loadRun(path);
    if (!run.scenario) throw new Error(ref + ' was made before runs kept their scenario: it cannot be run again from the run alone.');
    const { digest: _digest, ...scenario } = run.scenario;
    return scenario;
  }
  return loadScenario(ref, dir);
}

/** `part=words` or `part=@file`, as --brief and --brief-add take them */
function partWords(v: string, flag: string): [string, string] {
  const i = v.indexOf('=');
  if (i < 1) throw new Error('--' + flag + ' takes <part>=<words>, or <part>=@<file>.');
  const words = v.slice(i + 1);
  if (!words.startsWith('@')) return [v.slice(0, i), words];
  const file = resolve(words.slice(1));
  if (!existsSync(file)) throw new Error('--' + flag + ': no file at ' + words.slice(1) + '.');
  return [v.slice(0, i), readFileSync(file, 'utf8').trim()];
}

const SIGN = { good: '+', bad: 'v', unchecked: 'o', unfinished: '-' } as const;

function summary(run: Run): string {
  const t = run.totals;
  return run.days.length + ' day' + (run.days.length === 1 ? '' : 's') + (run.checks.length ? ': ' + t.good + ' good, ' + t.bad + ' bad' : '') + '. ' + t.calls + ' model call' + (t.calls === 1 ? '' : 's') + (t.cached ? ', ' + t.cached + ' from the cache' : '')
    + (t.usd !== null ? '. Spent $' + t.usd.toFixed(4) : '') + '.' + (run.stopped ? ' Stopped on day ' + run.stopped.day + ': ' + run.stopped.why + '.' : '');
}

async function run(argv: string[]): Promise<number> {
  const { values: a } = parseArgs({
    args: argv,
    options: { config: { type: 'string' }, variant: { type: 'string' }, days: { type: 'string' }, seed: { type: 'string' }, against: { type: 'string' }, scenario: { type: 'string' }, scenarios: { type: 'string' }, rerun: { type: 'string' }, brief: { type: 'string', multiple: true }, 'brief-add': { type: 'string', multiple: true }, 'save-as': { type: 'string' }, 'max-usd': { type: 'string' }, 'stop-after-bad': { type: 'string' }, 'no-cache': { type: 'boolean' }, out: { type: 'string' } },
  });
  const sim = await loadSim(a.config);
  const whole = (v: string | undefined, name: string): number | undefined => { if (v === undefined) return undefined; const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new Error('--' + name + ' takes a whole number, 1 or more.'); return n; };
  const maxUsd = a['max-usd'] !== undefined ? Number(a['max-usd']) : undefined;
  if (maxUsd !== undefined && !(maxUsd >= 0)) throw new Error('--max-usd takes an amount in dollars.');
  if (a.rerun && a.scenario) throw new Error('--rerun runs an earlier run\'s scenario: it does not go with --scenario.');
  const before = a.against ? loadRun(resolve(a.against)) : a.rerun ? loadRun(resolve(a.rerun)) : null;
  const dir = resolve(a.scenarios ?? 'scenarios'), days = whole(a.days, 'days'), seed = a.seed !== undefined ? Number(a.seed) : undefined;
  /* the scenario: the one named, or the earlier run's; then what this command changes in it */
  const base = a.rerun ? scenarioOf(a.rerun, dir) : a.scenario ? scenarioOf(a.scenario, dir) : null;
  const tweak: ScenarioFile = {};
  for (const [flag, key] of [['brief', 'brief'], ['brief-add', 'add']] as const) for (const v of a[flag] ?? []) {
    const [part, words] = partWords(v, flag), mine = (tweak.actors ??= {})[part] ??= {};
    if (key === 'brief') mine.brief = words; else mine.add = [...(Array.isArray(mine.add) ? mine.add : []), words];
  }
  if (a['save-as']) { if (days !== undefined) tweak.days = days; if (seed !== undefined) tweak.seed = seed; }
  let scenario: Scenario | undefined = base ?? undefined;
  if (tweak.actors || a['save-as']) {
    const from = base ?? { ...emptyScenario(), events: [...(sim.scenario ?? [])] };
    scenario = buildOn(from, { ...tweak, ...(a['save-as'] ? { name: a['save-as'] } : {}) });
    if (a['save-as']) {
      /* kept as the few lines that differ when it builds on a saved scenario, and whole when it does not */
      const saved = base?.name && scenarioNames(dir).includes(base.name);
      const file = saveScenario(dir, a['save-as'], saved ? { extends: base!.name!, ...tweak } : asFile(scenario));
      process.stdout.write('Kept as the scenario "' + a['save-as'] + '": ' + file + '\n');
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = resolve(a.out ?? join('runs', slug(sim.name), stamp + (a.variant ? '-' + slug(a.variant) : '')));
  const result = await simulate(sim, {
    variant: a.variant, days, scenario, seed, maxUsd, stopAfterBad: whole(a['stop-after-bad'], 'stop-after-bad'), out,
    cache: a['no-cache'] ? undefined : folderCache(resolve('runs', '.cache', slug(sim.name))),
    onDay: d => process.stdout.write('  ' + SIGN[d.verdict] + ' day ' + String(d.day).padStart(2) + '  ' + d.date + '  ' + (d.checks.filter(c => !c.pass).map(c => c.name).join(', ') || d.events[0]?.text || '') + '\n'),
  });
  const page = writeRun(result, out, before);
  process.stdout.write('\n' + summary(result) + '\n');
  let code = 0;
  if (before) {
    const c = compareRuns(before, result);
    if (c.scenario?.length) process.stdout.write('The two runs did not run the same scenario: ' + c.scenario.join(' ') + '\n');
    process.stdout.write('Against the earlier run: ' + c.fixed + ' day' + (c.fixed === 1 ? '' : 's') + ' turned good, ' + c.broke + ' turned bad' + c.metrics.map(m => '; ' + m.name + ' ' + (m.change === 'unknown' ? 'not read' : m.change)).join('') + '.\n');
    if (worse(c)) code = 1;
  }
  process.stdout.write('Report: ' + page + '\n');
  return code;
}

function compare(argv: string[]): number {
  const { values: a, positionals } = parseArgs({ args: argv, options: { out: { type: 'string' } }, allowPositionals: true });
  if (positionals.length !== 2) throw new Error('compare takes two runs: fennec-simulations compare <before> <after>.');
  const before = loadRun(resolve(positionals[0]!)), after = loadRun(resolve(positionals[1]!));
  const c = compareRuns(before, after);
  const page = writeRun(after, resolve(a.out ?? join('runs', slug(after.name), 'compare-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19))), before);
  process.stdout.write(c.fixed + ' day' + (c.fixed === 1 ? '' : 's') + ' turned good, ' + c.broke + ' turned bad' + c.metrics.map(m => '; ' + m.name + ' ' + (m.change === 'unknown' ? 'not read' : m.change)).join('') + '.\nReport: ' + page + '\n');
  return worse(c) ? 1 : 0;
}

function scenarios(argv: string[]): number {
  const { values: a } = parseArgs({ args: argv, options: { scenarios: { type: 'string' } } });
  const dir = resolve(a.scenarios ?? 'scenarios'), all = listScenarios(dir);
  if (!all.length) { process.stdout.write('No scenario in ' + dir + '. A scenario is a JSON file there: see the README.\n'); return 0; }
  const wide = Math.max(...all.map(x => x.name.length));
  for (const x of all) process.stdout.write(x.name.padEnd(wide) + '  ' + (x.error ? 'cannot be read: ' + x.error : [x.days !== null ? x.days + ' days' : 'the simulation\'s days', x.events + ' event' + (x.events === 1 ? '' : 's'), x.extends ? 'builds on ' + x.extends : '', x.about ?? ''].filter(Boolean).join(' · ')) + '\n');
  return all.some(x => x.error) ? 1 : 0;
}

function scenario(argv: string[]): number {
  const { values: a, positionals } = parseArgs({ args: argv, options: { scenarios: { type: 'string' } }, allowPositionals: true });
  const dir = resolve(a.scenarios ?? 'scenarios');
  if (positionals[0] === 'diff') {
    if (positionals.length !== 3) throw new Error('scenario diff takes two scenarios: each a name, a file or a finished run.');
    const lines = scenarioDiff(scenarioOf(positionals[1]!, dir), scenarioOf(positionals[2]!, dir));
    process.stdout.write(lines.length ? lines.join('\n') + '\n' : 'The two run the same situation.\n');
    return 0;
  }
  if (positionals.length !== 1) throw new Error('scenario takes one scenario (a name, a file or a finished run), or: scenario diff <a> <b>.');
  const s = scenarioOf(positionals[0]!, dir);
  process.stdout.write(JSON.stringify({ name: s.name, ...(s.from.length ? { builds_on: s.from } : {}), digest: scenarioDigest(s), ...asFile(s) }, null, 2) + '\n');
  return 0;
}

const STARTER = `import { defineSimulation } from 'fennec-simulations';

export default defineSimulation({
  name: 'my-agent',
  start: '2026-01-05T09:00:00Z',
  days: 30,
  // The world as it is on day 1. Use \`rand\` for anything random, so a run can be repeated.
  setup: ({ rand, given }) => ({ inbox: [] as string[], done: 0 }),
  // The agent's beat. It decides whether it has work, and does it inside world.turn so the turn is recorded.
  tick: async world => {
    if (!world.state.inbox.length) return;
    await world.turn('work', { inbox: world.state.inbox }, async ({ model, tool }) => {
      throw new Error('Put your agent\\'s turn here.');
    });
  },
  // The world's tools, as the agent reaches them.
  tools: (name, input, world) => { throw new Error('no tool named ' + name); },
  // What happens, and when.
  rules: [
    { name: 'A request arrives', day: day => day % 3 === 1, do: world => { world.state.inbox.push('a request'); } },
  ],
  // Read at the end of every day: the lines the report draws.
  metrics: { 'requests done': { read: world => world.state.done, better: 'up' } },
  // What a good day is.
  checks: [{ name: 'nothing left waiting', run: (day, world) => world.state.inbox.length === 0 }],
  // The live model: takes the request body your provider takes and returns its reply body.
  model: async request => { throw new Error('Call your model here.'); },
});
`;
const IGNORE = ['# fennec-simulations: runs hold whatever your agent wrote and read. They stay out of git.', 'runs/'];

function init(): number {
  if (existsSync('fennec.sim.ts')) process.stdout.write('fennec.sim.ts is already here: left as it is.\n');
  else { writeFileSync('fennec.sim.ts', STARTER); process.stdout.write('Wrote fennec.sim.ts.\n'); }
  const have = existsSync('.gitignore') ? readFileSync('.gitignore', 'utf8') : '';
  if (!have.split('\n').map(l => l.trim()).includes('runs/')) { appendFileSync('.gitignore', (have && !have.endsWith('\n') ? '\n' : '') + IGNORE.join('\n') + '\n'); process.stdout.write('Added runs/ to .gitignore.\n'); }
  return 0;
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'run') return run(rest);
  if (cmd === 'compare') return compare(rest);
  if (cmd === 'scenarios') return scenarios(rest);
  if (cmd === 'scenario') return scenario(rest);
  if (cmd === 'init') return init();
  process.stdout.write(HELP);
  return cmd && cmd !== 'help' && cmd !== '--help' && cmd !== '-h' ? 2 : 0;
}

main().then(code => { process.exitCode = code; }, e => { process.stderr.write((e instanceof Error ? e.message : String(e)) + '\n'); process.exitCode = 2; });
