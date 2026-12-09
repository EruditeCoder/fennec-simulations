#!/usr/bin/env node
/**
 * The command line.
 *   fennec-simulations run       run the simulation and write a report
 *   fennec-simulations compare   set two finished runs side by side
 *   fennec-simulations init      write a starter simulation and keep runs out of git
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { folderCache } from './cache.ts';
import { compareRuns, worse } from './compare.ts';
import { loadRun, writeRun } from './report.ts';
import { simulate, type Run, type ScenarioEvent, type Simulation } from './simulate.ts';

const HELP = `fennec-simulations: run an agent for many simulated days, grade each day, and compare run against run.

  fennec-simulations run [options]
      --config <file>       the simulation (default: fennec.sim.ts, .mjs or .js here)
      --variant <name>      a variant named in the simulation
      --days <n>            how many days (default: the simulation's own)
      --seed <n>            the seed for the world's dice (default: the simulation's own, else 1)
      --scenario <file>     a curated world: a JSON list of timed events, in place of the simulation's own
      --against <run>       an earlier run (its folder or run.json) to set this one against; exit 1 when this one is worse
      --max-usd <x>         never spend more than this; the run stops there and says so
      --stop-after-bad <n>  stop after n bad days in a row
      --no-cache            call the model for every request, even one sent before
      --out <dir>           where the run goes (default: runs/<name>/<time>)

  fennec-simulations compare <before> <after> [--out <dir>]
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

/** a scenario file: a JSON list of events, or an object with an `events` list */
function readScenario(file: string): ScenarioEvent[] {
  if (!existsSync(file)) throw new Error('No scenario at ' + file + '.');
  const j = JSON.parse(readFileSync(file, 'utf8')) as ScenarioEvent[] | { events?: ScenarioEvent[] };
  const events = Array.isArray(j) ? j : j.events;
  if (!Array.isArray(events)) throw new Error(file + ' must hold a list of events, or an object with an `events` list.');
  return events;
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
    options: { config: { type: 'string' }, variant: { type: 'string' }, days: { type: 'string' }, seed: { type: 'string' }, against: { type: 'string' }, scenario: { type: 'string' }, 'max-usd': { type: 'string' }, 'stop-after-bad': { type: 'string' }, 'no-cache': { type: 'boolean' }, out: { type: 'string' } },
  });
  const sim = await loadSim(a.config);
  const whole = (v: string | undefined, name: string): number | undefined => { if (v === undefined) return undefined; const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new Error('--' + name + ' takes a whole number, 1 or more.'); return n; };
  const maxUsd = a['max-usd'] !== undefined ? Number(a['max-usd']) : undefined;
  if (maxUsd !== undefined && !(maxUsd >= 0)) throw new Error('--max-usd takes an amount in dollars.');
  const before = a.against ? loadRun(resolve(a.against)) : null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = resolve(a.out ?? join('runs', slug(sim.name), stamp + (a.variant ? '-' + slug(a.variant) : '')));
  const result = await simulate(sim, {
    variant: a.variant, days: whole(a.days, 'days'), scenario: a.scenario ? readScenario(resolve(a.scenario)) : undefined, seed: a.seed !== undefined ? Number(a.seed) : undefined, maxUsd, stopAfterBad: whole(a['stop-after-bad'], 'stop-after-bad'), out,
    cache: a['no-cache'] ? undefined : folderCache(resolve('runs', '.cache', slug(sim.name))),
    onDay: d => process.stdout.write('  ' + SIGN[d.verdict] + ' day ' + String(d.day).padStart(2) + '  ' + d.date + '  ' + (d.checks.filter(c => !c.pass).map(c => c.name).join(', ') || d.events[0]?.text || '') + '\n'),
  });
  const page = writeRun(result, out, before);
  process.stdout.write('\n' + summary(result) + '\n');
  let code = 0;
  if (before) {
    const c = compareRuns(before, result);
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

const STARTER = `import { defineSimulation } from 'fennec-simulations';

export default defineSimulation({
  name: 'my-agent',
  start: '2026-01-05T09:00:00Z',
  days: 30,
  // The world as it is on day 1. Use \`rand\` for anything random, so a run can be repeated.
  setup: ({ rand }) => ({ inbox: [] as string[], done: 0 }),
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
  if (cmd === 'init') return init();
  process.stdout.write(HELP);
  return cmd && cmd !== 'help' && cmd !== '--help' && cmd !== '-h' ? 2 : 0;
}

main().then(code => { process.exitCode = code; }, e => { process.stderr.write((e instanceof Error ? e.message : String(e)) + '\n'); process.exitCode = 2; });
