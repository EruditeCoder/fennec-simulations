#!/usr/bin/env node
/**
 * The command line.
 *   fennec-simulations run       run the simulation and write a report
 *   fennec-simulations compare   set two finished runs side by side
 *   fennec-simulations show      a finished run, or one of its days, as plain text
 *   fennec-simulations scenarios the saved scenarios, listed
 *   fennec-simulations scenario  one scenario as it would run, or how two differ
 *   fennec-simulations init      write a starter simulation and keep runs out of git
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { folderCache } from './cache.ts';
import { compareRuns, span, worse } from './compare.ts';
import { loadRun, runSummary, writeRun } from './report.ts';
import { asFile, buildOn, emptyScenario, isFolder, listScenarios, loadScenario, saveScenario, scenarioDiff, scenarioDigest, scenarioNames, type Scenario, type ScenarioFile } from './scenario.ts';
import { simulate, type DayRecord, type Run, type Simulation } from './simulate.ts';

/** the oldest Node that runs this: it runs TypeScript as it is, and a config can be a .ts file */
const NODE_MAJOR = 24;

type Command = 'run' | 'compare' | 'show' | 'scenarios' | 'scenario' | 'init';
const USAGE: Record<Command, string> = {
  run: `  fennec-simulations run [options]
      run the simulation, write run.json, report.html and report.md, and print a line a day
      --config <file>       the simulation (default: fennec.sim.ts, .mjs or .js here)
      --variant <name>      a variant named in the simulation
      --days <n>            how many days (default: the simulation's own)
      --seed <n>            the seed for the world's dice, a whole number (default: the simulation's own, else 1)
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
      --json                print one JSON object (the totals, each day's verdict and failed checks, the metrics'
                            last readings) in place of the lines
      --out <dir>           where the run goes (default: runs/<name>/<time>)
`,
  compare: `  fennec-simulations compare <before> <after> [--out <dir>]
      set two finished runs (each a folder or a run.json) side by side, and write a report of the second against the first
      --out <dir>           where the report goes (default: runs/<name>/compare-<time>)
`,
  show: `  fennec-simulations show <run> [--day <n>]
      print a finished run (its folder or run.json) as plain text: a line a day, or with --day all of one day
      (its verdict, checks, events, the agent's turns, the decisions, the calls to tools on trial)
      --day <n>             the day, counted from 1
`,
  scenarios: `  fennec-simulations scenarios [--scenarios <dir>]
      list the saved scenarios, each as it would run
      --scenarios <dir>     the scenarios folder (default: scenarios)
`,
  scenario: `  fennec-simulations scenario <name|file|run> [--scenarios <dir>]
  fennec-simulations scenario diff <a> <b> [--scenarios <dir>]
      print one scenario as it would run, with everything it builds on folded in, or say how two differ
      --scenarios <dir>     the scenarios folder (default: scenarios)
`,
  init: `  fennec-simulations init
      write a starter fennec.sim.ts here and add runs/ to .gitignore; what is already there is left as it is
`,
};
const EXITS = `Exit codes
  0  nothing got worse
  1  something got worse (run with --against or --rerun, or compare), or a scenario could not be read (scenarios)
  2  a usage error, or a failure
`;
const HELP = `fennec-simulations: run an agent for many simulated days, grade each day, and compare run against run.

` + Object.values(USAGE).join('\n') + `
  fennec-simulations --version
  fennec-simulations <command> --help

` + EXITS;

/* text from a run, a scenario or an error printed to a terminal: no control character but the newline and the tab survives, so a
   run cannot move the cursor or recolour the screen, and no bidi control either, so it cannot reorder what a line seems to say */
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;
const plain = (s: string): string => s.replace(CONTROLS, '?');
/* JSON for a terminal or a program: the same characters written as escapes, so nothing is lost and nothing raw is printed */
const jsonOut = (v: unknown): string => JSON.stringify(v, null, 2).replace(CONTROLS, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n';

const isCommand = (s: string | undefined): s is Command => s !== undefined && Object.hasOwn(USAGE, s);
const help = (cmd: Command): number => { process.stdout.write(USAGE[cmd] + '\n' + EXITS); return 0; };
/* the version in package.json, found from this file: src/ and dist/ both sit one folder below it */
const version = (): string => (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/** parses a command's arguments; a flag it does not take, or one missing its value, is a usage error that points to --help */
function parsed<T>(cmd: Command, parse: () => T): T {
  try { return parse(); } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (typeof code !== 'string' || !code.startsWith('ERR_PARSE_ARGS')) throw e;
    const what = /'(-[^'\s]+)/.exec((e as Error).message)?.[1], arg = /'([^']*)'/.exec((e as Error).message)?.[1];
    const said = code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' ? cmd + ' has no option ' + what + '.'
      : code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL' ? cmd + ' does not take "' + arg + '".'
      : code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && /argument missing/.test((e as Error).message) ? 'The option ' + what + ' needs a value.'
      : (e as Error).message.split('\n')[0]!.replace(/\.?$/, '.');
    throw new Error(said + ' See: fennec-simulations ' + cmd + ' --help');
  }
}

const CONFIG_NAMES = ['fennec.sim.ts', 'fennec.sim.mjs', 'fennec.sim.js'];
const slug = (s: string): string => s.replace(/[^A-Za-z0-9_-]+/g, '_');

async function loadSim(file: string | undefined): Promise<Simulation> {
  const path = file ? resolve(file) : CONFIG_NAMES.map(n => resolve(n)).find(existsSync);
  if (!path || !existsSync(path)) throw new Error(file ? 'No simulation at ' + file + '.' : 'No simulation here. Run "fennec-simulations init" to write one, or pass --config.');
  let mod: { default?: Simulation; simulation?: Simulation };
  try { mod = await import(pathToFileURL(path).href) as typeof mod; } catch (e) {
    /* a Node that cannot run TypeScript as it is says only that it does not know the extension */
    if ((e as { code?: unknown }).code === 'ERR_UNKNOWN_FILE_EXTENSION' && /\.[cm]?ts$/.test(path)) throw new Error(path + ' is TypeScript: a .ts config needs Node ' + NODE_MAJOR + ' or later, with its TypeScript support on (this is ' + process.version + '). Or write the config as fennec.sim.mjs.');
    throw e;
  }
  const sim = mod.default ?? mod.simulation;
  if (!sim || typeof sim.tick !== 'function' || typeof sim.setup !== 'function') throw new Error(path + ' must export a simulation with `setup` and `tick` (as its default export).');
  return sim;
}

/** a scenario by what the command names: a finished run (its folder or run.json), a file, or a name in the scenarios folder.
 *  A file is found from the folder the command runs in, as any path on a command line is; a name, in the scenarios folder */
function scenarioOf(ref: string, dir: string): Scenario {
  const path = resolve(ref);
  if (isFolder(path) ? existsSync(join(path, 'run.json')) : path.endsWith('run.json') && existsSync(path)) {
    const run = loadRun(path);
    if (!run.scenario) throw new Error(ref + ' was made before runs kept their scenario: it cannot be run again from the run alone.');
    const { digest: _digest, ...scenario } = run.scenario;
    return scenario;
  }
  if ((ref.endsWith('.json') || ref.includes('/') || ref.includes('\\')) && existsSync(path) && !isFolder(path)) return loadScenario(path, dir);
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
const WORDS = { good: 'good', bad: 'bad', unchecked: 'not checked', unfinished: 'not finished' } as const;
const dayLine = (d: DayRecord): string => '  ' + SIGN[d.verdict] + ' day ' + String(d.day).padStart(2) + '  ' + d.date + '  ' + (d.checks.filter(c => !c.pass).map(c => c.name).join(', ') || d.events[0]?.text || '');
const failed = (d: DayRecord): Array<{ name: string; note?: string }> => d.checks.filter(c => !c.pass).map(c => ({ name: c.name, ...(c.note !== undefined ? { note: c.note } : {}) }));

/** when GITHUB_STEP_SUMMARY names a file (in a GitHub Actions job), the run's report.md is added to it */
function stepSummary(page: string): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, readFileSync(join(dirname(page), 'report.md'), 'utf8') + '\n');
}

async function run(argv: string[]): Promise<number> {
  const { values: a } = parsed('run', () => parseArgs({
    args: argv,
    options: { config: { type: 'string' }, variant: { type: 'string' }, days: { type: 'string' }, seed: { type: 'string' }, against: { type: 'string' }, scenario: { type: 'string' }, scenarios: { type: 'string' }, rerun: { type: 'string' }, brief: { type: 'string', multiple: true }, 'brief-add': { type: 'string', multiple: true }, 'save-as': { type: 'string' }, 'max-usd': { type: 'string' }, 'stop-after-bad': { type: 'string' }, 'no-cache': { type: 'boolean' }, json: { type: 'boolean' }, out: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  }));
  if (a.help) return help('run');
  /* the numbers first: a mistyped one is refused before the simulation is even loaded */
  const whole = (v: string | undefined, name: string): number | undefined => { if (v === undefined) return undefined; const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new Error('--' + name + ' takes a whole number, 1 or more.'); return n; };
  const days = whole(a.days, 'days'), stopAfterBad = whole(a['stop-after-bad'], 'stop-after-bad');
  if (a.seed !== undefined && !(/^-?\d+$/.test(a.seed) && Number.isSafeInteger(Number(a.seed)))) throw new Error('--seed takes a whole number.');
  const seed = a.seed !== undefined ? Number(a.seed) : undefined;
  const maxUsd = a['max-usd'] !== undefined ? Number(a['max-usd']) : undefined;
  if (maxUsd !== undefined && !(maxUsd >= 0)) throw new Error('--max-usd takes an amount in dollars.');
  if (a.rerun && a.scenario) throw new Error('--rerun runs an earlier run\'s scenario: it does not go with --scenario.');
  const json = !!a.json, say = (s: string): void => { if (!json) process.stdout.write(plain(s)); };
  const sim = await loadSim(a.config);
  const before = a.against ? loadRun(resolve(a.against)) : a.rerun ? loadRun(resolve(a.rerun)) : null;
  const dir = resolve(a.scenarios ?? 'scenarios');
  /* the scenario: the one named, or the earlier run's; then what this command changes in it */
  const base = a.rerun ? scenarioOf(a.rerun, dir) : a.scenario ? scenarioOf(a.scenario, dir) : null;
  const tweak: ScenarioFile = {};
  for (const [flag, key] of [['brief', 'brief'], ['brief-add', 'add']] as const) for (const v of a[flag] ?? []) {
    const [part, words] = partWords(v, flag), mine = (tweak.actors ??= {})[part] ??= {};
    if (key === 'brief') mine.brief = words; else mine.add = [...(Array.isArray(mine.add) ? mine.add : []), words];
  }
  if (a['save-as']) { if (days !== undefined) tweak.days = days; if (seed !== undefined) tweak.seed = seed; }
  let scenario: Scenario | undefined = base ?? undefined, saved: string | undefined;
  if (tweak.actors || a['save-as']) {
    const from = base ?? { ...emptyScenario(), events: [...(sim.scenario ?? [])] };
    scenario = buildOn(from, { ...tweak, ...(a['save-as'] ? { name: a['save-as'] } : {}) });
    if (a['save-as']) {
      /* kept as the few lines that differ when it builds on a saved scenario, and whole when it does not */
      const kept = base?.name && scenarioNames(dir).includes(base.name);
      saved = saveScenario(dir, a['save-as'], kept ? { extends: base!.name!, ...tweak } : asFile(scenario));
      say('Kept as the scenario "' + a['save-as'] + '": ' + saved + '\n');
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = resolve(a.out ?? join('runs', slug(sim.name), stamp + (a.variant ? '-' + slug(a.variant) : '')));
  const result = await simulate(sim, {
    variant: a.variant, days, scenario, seed, maxUsd, stopAfterBad, out,
    cache: a['no-cache'] ? undefined : folderCache(resolve('runs', '.cache', slug(sim.name))),
    onDay: d => say(dayLine(d) + '\n'),
  });
  const page = writeRun(result, out, before);
  stepSummary(page);
  say('\n' + runSummary(result) + '\n');
  const c = before ? compareRuns(before, result) : null;
  if (c) {
    if (c.scenario?.length) say('The two runs did not run the same scenario: ' + c.scenario.join(' ') + '\n');
    say('Against the earlier run: ' + c.fixed + ' day' + (c.fixed === 1 ? '' : 's') + ' turned good, ' + c.broke + ' turned bad' + c.metrics.map(m => '; ' + m.name + ' ' + (m.change === 'unknown' ? 'not read' : m.change)).join('') + '.\n');
  }
  say('Report: ' + page + '\n');
  if (json) {
    process.stdout.write(jsonOut({
      tool: 'fennec-simulations', version: version(), name: result.name, variant: result.variant, scenario: result.scenario.name, digest: result.scenario.digest, seed: result.seed,
      asked: result.asked, totals: result.totals, stopped: result.stopped,
      days: result.days.map(d => ({ day: d.day, date: d.date, verdict: d.verdict, failed: failed(d), broken: d.broken })),
      metrics: Object.fromEntries(Object.entries(result.metrics).map(([name, m]) => [name, { ...m, ...span(result, name) }])),
      against: c ? { fixed: c.fixed, broke: c.broke, worse: worse(c), scenario: c.scenario, metrics: c.metrics.map(m => ({ name: m.name, before: m.before, after: m.after, change: m.change })) } : null,
      report: { html: page, json: join(out, 'run.json'), md: join(out, 'report.md') }, ...(saved ? { saved } : {}),
    }));
  }
  return c && worse(c) ? 1 : 0;
}

function compare(argv: string[]): number {
  const { values: a, positionals } = parsed('compare', () => parseArgs({ args: argv, options: { out: { type: 'string' }, help: { type: 'boolean', short: 'h' } }, allowPositionals: true }));
  if (a.help) return help('compare');
  if (positionals.length !== 2) throw new Error('compare takes two runs: fennec-simulations compare <before> <after>.');
  const before = loadRun(resolve(positionals[0]!)), after = loadRun(resolve(positionals[1]!));
  const c = compareRuns(before, after);
  const page = writeRun(after, resolve(a.out ?? join('runs', slug(after.name), 'compare-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19))), before);
  stepSummary(page);
  process.stdout.write(plain(c.fixed + ' day' + (c.fixed === 1 ? '' : 's') + ' turned good, ' + c.broke + ' turned bad' + c.metrics.map(m => '; ' + m.name + ' ' + (m.change === 'unknown' ? 'not read' : m.change)).join('') + '.\nReport: ' + page + '\n'));
  return worse(c) ? 1 : 0;
}

/* ---- show: a run as plain text, for a person in a terminal or an agent that reads it ---- */
const indent = (s: string, by: string): string => s.split('\n').map(l => by + l).join('\n');
/* text that runs over several lines goes on under its first line, so the column it began in still reads as one entry */
const more = (s: string): string => s.split('\n').join('\n      ');
const usdOf = (n: number | null): string => (n === null ? 'cost not known' : '$' + n.toFixed(4));

function showRun(r: Run, ref: string): string {
  const out = [r.name + (r.variant ? ' as ' + r.variant : '') + ': ' + r.days.length + ' of ' + r.asked + ' day' + (r.asked === 1 ? '' : 's') + (r.days.length ? ', ' + r.days[0]!.date + ' to ' + r.days[r.days.length - 1]!.date : '') + '.'
    + (r.scenario?.name ? ' Scenario ' + r.scenario.name + '.' : '') + ' Seed ' + r.seed + '.'];
  if (r.note) out.push(r.note);
  out.push(runSummary(r));
  for (const d of r.days) out.push(dayLine(d));
  if (r.days.length) out.push('', 'One day in full: fennec-simulations show ' + ref + ' --day <n>');
  return out.join('\n') + '\n';
}

function showDay(r: Run, d: DayRecord): string {
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: r.zone ?? 'UTC' });
  const at = (iso: string): string => { const t = new Date(iso); return Number.isNaN(t.getTime()) ? '--:--' : time.format(t); };
  const out = ['Day ' + d.day + ' of ' + r.days.length + ', ' + d.date + ': ' + WORDS[d.verdict] + '.' + (d.usd === null ? ' Cost not known.' : d.usd ? ' Spent $' + d.usd.toFixed(4) + '.' : '')];
  if (d.checks.length) {
    out.push('', 'Checks');
    for (const k of d.checks) out.push('  ' + (k.pass ? 'passes' : 'fails ') + '  ' + k.name + (k.note ? ': ' + more(k.note) : ''));
  }
  if (d.broken.length) { out.push('', 'Broken at the end of the day'); for (const b of d.broken) out.push('  ' + b); }
  out.push('', d.events.length ? 'What happened' : 'Nothing happened.');
  for (const e of d.events) out.push('  ' + at(e.at) + '  ' + e.kind.padEnd(6) + '  ' + more(e.text) + (e.by && e.by !== 'model' ? (e.by === 'scenario' ? ' (the scenario decided)' : ' (decided by rule)') : ''));
  out.push('', d.turns.length ? 'The agent\'s turns' : 'The agent took no turn.');
  for (const t of d.turns) {
    out.push('  ' + at(t.at) + '  ' + t.kind + '  ' + t.id + '  ' + t.calls + ' model call' + (t.calls === 1 ? '' : 's') + (t.cached ? ', ' + t.cached + ' from the cache' : '') + (t.tools.length ? '; tools: ' + t.tools.join(', ') : '') + (t.usd ? '; ' + usdOf(t.usd) : t.usd === null ? '; cost not known' : ''));
    if (t.error) out.push('    error: ' + t.error);
    if (t.text) out.push(indent(t.text, '    '));
    if (t.tape) out.push('    tape: tapes/' + t.tape);
  }
  if (d.decisions.length) {
    out.push('', 'Decisions');
    for (const x of d.decisions) {
      out.push('  ' + at(x.at) + '  ' + x.actor + '  ' + x.decision + ', by ' + (x.by === 'model' ? 'the model' : x.by === 'scenario' ? 'the scenario' : 'rule') + ' (chance ' + x.chance.toFixed(3) + '): ' + JSON.stringify(x.answer));
      if (x.why) out.push('    why: ' + more(x.why));
      out.push('    shown: ' + more(x.shown));
      if (x.note) out.push('    note: ' + more(x.note));
    }
  }
  if (d.trials?.length) {
    out.push('', 'Calls to tools on trial');
    for (const x of d.trials) out.push('  ' + at(x.at) + '  ' + x.tool + ' in ' + x.turn + (x.error ? ', refused: ' + more(x.error) : ''), '    input: ' + more(x.input), '    result: ' + more(x.result));
  }
  const names = Object.keys(r.metrics);
  if (names.length) {
    out.push('', 'Readings at the end of the day');
    const wide = Math.max(...names.map(n => n.length));
    for (const n of names) {
      const m = r.metrics[n]!, v = d.metrics[n] ?? null;
      out.push('  ' + n.padEnd(wide) + '  ' + (v === null ? '–' : m.unit === '$' ? '$' + v : v + (m.unit ? ' ' + m.unit : '')) + '  (' + (m.better === 'up' ? 'higher' : 'lower') + ' is better)');
    }
  }
  return out.join('\n') + '\n';
}

function show(argv: string[]): number {
  const { values: a, positionals } = parsed('show', () => parseArgs({ args: argv, options: { day: { type: 'string' }, help: { type: 'boolean', short: 'h' } }, allowPositionals: true }));
  if (a.help) return help('show');
  if (positionals.length !== 1) throw new Error('show takes one run: its folder or its run.json. See: fennec-simulations show --help');
  if (!existsSync(resolve(positionals[0]!))) throw new Error('No run at ' + positionals[0] + '.');
  const r = loadRun(resolve(positionals[0]!));
  if (a.day === undefined) { process.stdout.write(plain(showRun(r, positionals[0]!))); return 0; }
  const d = /^\d+$/.test(a.day) ? r.days[Number(a.day) - 1] : undefined;
  if (!d) throw new Error('--day takes a day of the run: ' + (r.days.length ? '1 to ' + r.days.length : 'it has none') + '.');
  process.stdout.write(plain(showDay(r, d)));
  return 0;
}

function scenarios(argv: string[]): number {
  const { values: a } = parsed('scenarios', () => parseArgs({ args: argv, options: { scenarios: { type: 'string' }, help: { type: 'boolean', short: 'h' } } }));
  if (a.help) return help('scenarios');
  const dir = resolve(a.scenarios ?? 'scenarios'), all = listScenarios(dir);
  if (!all.length) { process.stdout.write(plain('No scenario in ' + dir + '. A scenario is a JSON file there: see the README.\n')); return 0; }
  const wide = Math.max(...all.map(x => x.name.length));
  for (const x of all) process.stdout.write(plain(x.name.padEnd(wide) + '  ' + (x.error ? 'cannot be read: ' + x.error : [x.days !== null ? x.days + ' days' : 'the simulation\'s days', x.events + ' event' + (x.events === 1 ? '' : 's'), x.extends ? 'builds on ' + x.extends : '', x.about ?? ''].filter(Boolean).join(' · ')) + '\n'));
  return all.some(x => x.error) ? 1 : 0;
}

function scenario(argv: string[]): number {
  const { values: a, positionals } = parsed('scenario', () => parseArgs({ args: argv, options: { scenarios: { type: 'string' }, help: { type: 'boolean', short: 'h' } }, allowPositionals: true }));
  if (a.help) return help('scenario');
  const dir = resolve(a.scenarios ?? 'scenarios');
  if (positionals[0] === 'diff') {
    if (positionals.length !== 3) throw new Error('scenario diff takes two scenarios: each a name, a file or a finished run.');
    const lines = scenarioDiff(scenarioOf(positionals[1]!, dir), scenarioOf(positionals[2]!, dir));
    process.stdout.write(plain(lines.length ? lines.join('\n') + '\n' : 'The two run the same situation.\n'));
    return 0;
  }
  if (positionals.length !== 1) throw new Error('scenario takes one scenario (a name, a file or a finished run), or: scenario diff <a> <b>.');
  const s = scenarioOf(positionals[0]!, dir);
  process.stdout.write(jsonOut({ name: s.name, ...(s.from.length ? { builds_on: s.from } : {}), digest: scenarioDigest(s), ...asFile(s) }));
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

function init(argv: string[]): number {
  const { values: a } = parsed('init', () => parseArgs({ args: argv, options: { help: { type: 'boolean', short: 'h' } } }));
  if (a.help) return help('init');
  if (existsSync('fennec.sim.ts')) process.stdout.write('fennec.sim.ts is already here: left as it is.\n');
  else { writeFileSync('fennec.sim.ts', STARTER); process.stdout.write('Wrote fennec.sim.ts.\n'); }
  const have = existsSync('.gitignore') ? readFileSync('.gitignore', 'utf8') : '';
  if (!have.split('\n').map(l => l.trim()).includes('runs/')) { appendFileSync('.gitignore', (have && !have.endsWith('\n') ? '\n' : '') + IGNORE.join('\n') + '\n'); process.stdout.write('Added runs/ to .gitignore.\n'); }
  return 0;
}

async function main(): Promise<number> {
  /* said before anything else is tried: on an older Node what fails next fails with a message about something else */
  if (!(Number(process.version.slice(1).split('.')[0]) >= NODE_MAJOR)) { process.stderr.write('fennec-simulations needs Node ' + NODE_MAJOR + ' or later (this is ' + process.version + ').\n'); return 2; }
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === '--version' || cmd === '-v') { process.stdout.write(version() + '\n'); return 0; }
  if (cmd === undefined || cmd === '--help' || cmd === '-h') { process.stdout.write(HELP); return 0; }
  if (cmd === 'help') return isCommand(rest[0]) ? help(rest[0]) : (process.stdout.write(HELP), 0);
  if (cmd === 'run') return run(rest);
  if (cmd === 'compare') return compare(rest);
  if (cmd === 'show') return show(rest);
  if (cmd === 'scenarios') return scenarios(rest);
  if (cmd === 'scenario') return scenario(rest);
  if (cmd === 'init') return init(rest);
  process.stderr.write('Unknown command "' + plain(cmd) + '".\n\n' + HELP);
  return 2;
}

main().then(code => { process.exitCode = code; }, e => { process.stderr.write(plain(e instanceof Error ? e.message : String(e)) + '\n'); process.exitCode = 2; });
