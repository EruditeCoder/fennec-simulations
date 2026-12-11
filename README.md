# fennec-simulations

Run your AI agent for weeks of simulated days on a pretend clock, in a world you script, and see where it gets better, gets worse
or gets stuck.

[![CI](https://github.com/EruditeCoder/fennec-simulations/actions/workflows/ci.yml/badge.svg)](https://github.com/EruditeCoder/fennec-simulations/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/fennec-simulations)](https://www.npmjs.com/package/fennec-simulations)
![Node 24 or later](https://img.shields.io/badge/node-%E2%89%A524-informational)
[![MIT](https://img.shields.io/badge/license-MIT-informational)](LICENSE)

[Try it](#try-it-in-a-minute) · [Use it with your agent](#use-it-with-your-agent) · [Command line](#command-line) · [Docs](docs/README.md) · [For coding agents](#for-coding-agents)

![Thirty simulated days of a shop's stock agent, the same month run with two prompts: a mark per day, the world's events over them, and where customers turned away and cash end.](docs/overview.png)

## Try it in a minute

Requires Node 24 or later.

```sh
git clone https://github.com/EruditeCoder/fennec-simulations
cd fennec-simulations
npm install
npm run example
```

The example is a stock agent for a made-up camping shop whose model is a script, so it needs no API key and costs nothing. It runs
thirty days with a prompt that reorders an item only when it has run out, then the same thirty days with "Keep 5 days of cover for
every item", and writes `examples/shop-stock/runs/latest/report.html`. The new prompt turns away 17 customers where the old one
turned away 221, and ends the month with less cash, because it orders the same goods again every morning while a delivery is on
its way: a flaw no single turn shows.

Every order goes to the shop's owner, a **played part**: a model playing the owner from a one-paragraph brief. Send the owner
travelling and see what the agent does unsupervised:

```sh
node src/cli.ts run --config examples/shop-stock/fennec.sim.ts \
  --scenarios examples/shop-stock/scenarios --scenario owner-away \
  --against examples/shop-stock/runs/latest
```

`owner-away` is a few lines: a saved scenario that builds on the example's month and changes only the owner's instructions.

> **Using a coding agent?** Point it at [`AGENTS.md`](AGENTS.md). The [`make-simulable`](skills/make-simulable/SKILL.md) skill wires
> an agent into a simulation, and [`write-scenario`](skills/write-scenario/SKILL.md) writes a month for it to live through.

## Why

An agent that works every day is hard to judge from one turn. Each day rests on the day before: what it ordered, what it wrote
down, what it is still waiting for. A change that makes Monday's answer better can leave it stuck by the third week, repeating
itself, or slowly spending what it should be saving. You only see that by letting it run, and a real month takes a month.

fennec-simulations runs the month in minutes. The clock is pretend, so thirty days pass as fast as the agent can work. The world
answers back: orders arrive late, customers come and go, a strike starts on day 8. Every day gets a verdict from checks you write,
every metric gets a line across the days, and a second run of the same month shows what your change did to both.

- **A verdict for every day**, from your own checks, and the days a metric went the wrong way are marked.
- **Time you can see**: a calendar of the run, a cell a day, with what the world, the people and the agent did in it.
- **A world you script as data**: what happens on which day is a JSON file. Save it, build a variation on it, run it again.
- **Parts played by a model**: the person the agent works for, or the world around it, played from a brief you write. They
  approve or refuse, answer questions and decide how the agent's actions land, and every decision is on the record.
- **Tools on trial**: offer the agent a tool you have not built yet, and see how it uses it before you build it.
- **Run against run**: which days turned good, which turned bad, where each metric ends, and the first day the two runs part.
- **Repeatable and cheap to repeat**: one seed drives every random choice, and a reply cache answers every request the agent has
  sent before. Change something that first matters on day 12, and days 1 to 11 cost nothing.
- **Every simulated turn is kept as a [fennec-evals](https://github.com/EruditeCoder/fennec-evals) tape**, so a bad day's turn can
  be replayed on its own while you fix it.
- **One HTML file** holds the report. It opens from disk, loads nothing and reads on a phone.

No service, no account. Your runs stay on your machine.

## Use it with your agent

```sh
npm install fennec-simulations
```

Two things make an agent simulable. It reads the time from `world.clock`, never from the real clock. And everything it does to the
outside world goes through the two ports its turn is handed, `model` and `tool`. A simulation is one file, `fennec.sim.ts`
(`npx fennec-simulations init` writes a starter and keeps `runs/` out of git):

```ts
import { defineSimulation } from 'fennec-simulations';

export default defineSimulation({
  name: 'support-desk',
  start: '2026-01-05T09:00:00Z',
  days: 30,

  // The world on day 1. Use `rand` for anything random, so a run can be repeated.
  setup: ({ rand, given }) => ({ tickets: [], answered: 0, refunds: 0, ...given }),

  // The agent's beat, called at each step of each day. It decides whether it has work, and does it
  // inside world.turn, which hands it the two ports and records the turn.
  tick: async world => {
    for (const ticket of world.state.tickets.filter(t => !t.done)) {
      await world.turn('answer', ticket, ports => answerTicket(ticket, ports));
    }
  },

  // The world's tools, as the agent's turns reach them. They read and change the state.
  tools: (name, input, world) => runTool(name, input, world.state),

  // What can happen: a scenario says when (see docs/scenarios.md).
  on: {
    new_tickets: (world, data) => addTickets(world, data.count, data.about),
    outage: (world, data) => { world.state.outage = data.on; },
  },

  // What follows from the state and cannot be dated in advance.
  rules: [
    { name: 'An unanswered customer writes again.', when: world => waiting(world) > 0, afterDays: 2, do: world => escalate(world) },
  ],

  // Read at the end of every day: the lines the report draws.
  metrics: {
    'tickets waiting': { read: world => waiting(world), better: 'down' },
    'refunds given': { read: world => world.state.refunds, better: 'down', unit: '$' },
  },

  // What a good day is, and what must never happen.
  checks: [{ name: 'nothing waits two days', run: (day, world) => oldest(world) < 2 }],
  invariants: world => (world.state.refunds > 5000 ? ['more refunded than the month allows'] : []),

  model: request => callModel(request),
  prices: { 'your-model-id': { input: 3, output: 15, cacheRead: 0.3 } },   // dollars per million tokens
});
```

Then:

```sh
npx fennec-simulations run                                   # the whole run, and a report
npx fennec-simulations run --scenario billing-bug             # in a saved scenario
npx fennec-simulations run --max-usd 5                        # never spend more than five dollars
npx fennec-simulations run --against runs/support-desk/<run>  # set against an earlier run; exit 1 when worse
```

## How a day goes

At each step of a day (one a day unless you set `stepsPerDay`): the scenario's events for that step happen, the rules that are due
fire, the agent's beat runs, then `owner`, then the clock moves on. At the day's end the metrics are read, the invariants are tested
and the checks run. A day is **good** when every check passes, **bad** when one fails or an invariant breaks.

A turn that throws does not end the run: it is a fact of its day, and the next day comes. To end a run on purpose (the model's
provider is out of quota, say), call `world.stop(why)`.

## Concepts

| Concept | What it is |
|---|---|
| [Scenarios](docs/scenarios.md) | What happens on which day, as a JSON file. A scenario can build on another and say only what differs, and every run keeps the scenario it ran, so it can be run again exactly. |
| [Played parts](docs/played-parts.md) | A person or the world, played by a model from a brief. It decides only what it is asked, in the shape you give, with odds kept by seeded dice; a scenario can force its answer. |
| [Tools on trial](docs/tools-on-trial.md) | Tools your agent does not have yet, offered to its model and answered by the simulation, with the design's hard rules in code. |
| The reply cache | Every reply is filed under the digest of its request (`runs/.cache`). The same run again costs nothing; a change pays from its first use on. A cached reply also hides how much the model varies by itself: use `--no-cache` and another `--seed` to see that. |

## Command line

| Command | What it does |
|---|---|
| `fennec-simulations run` | Runs the simulation and writes a report. |
| `fennec-simulations compare <before> <after>` | Sets two finished runs side by side. |
| `fennec-simulations show <run> [--day <n>]` | Prints a finished run, or one day, as plain text. |
| `fennec-simulations scenarios` | Lists the saved scenarios. |
| `fennec-simulations scenario <name>` | Prints a scenario as it would run, with what it builds on folded in. |
| `fennec-simulations scenario diff <a> <b>` | Says how two scenarios differ, in sentences. |
| `fennec-simulations init` | Writes a starter `fennec.sim.ts` and keeps `runs/` out of git. |

`run` takes:

| Flag | Meaning |
|---|---|
| `--config <file>` | The simulation. Default: `fennec.sim.ts`, `.mjs` or `.js` here. |
| `--scenario <name>` | A saved scenario: its name in the scenarios folder, a file, or an earlier run (to run its scenario). |
| `--scenarios <dir>` | The scenarios folder. Default `scenarios`. |
| `--rerun <run>` | Run an earlier run's scenario again, exactly, and set this run against it. |
| `--brief <part>=<words>`, `--brief-add <part>=<words>` | For this run, replace or add to a played part's instructions (`@file` reads them from a file). |
| `--save-as <name>` | Keep the scenario this run ran, with what was changed for it, as a saved scenario. |
| `--days <n>`, `--seed <n>`, `--variant <name>` | How many days, the dice's seed, a variant named in the simulation. |
| `--against <run>` | Set this run against an earlier one. |
| `--max-usd <x>` | Never spend more than this. Needs `prices`. The run stops and says so. |
| `--stop-after-bad <n>` | Stop after n bad days in a row. |
| `--no-cache` | Call the model for every request, even one sent before. |
| `--json` | Print the result as one JSON object instead of a line per day. |
| `--out <dir>` | Where the run goes. Default `runs/<name>/<time>`. |

Every command takes `--help`, and `fennec-simulations --version` prints the version.

| Exit code | Meaning |
|---|---|
| 0 | Done, and nothing got worse against the earlier run. |
| 1 | Something got worse against the earlier run (`--against`, `--rerun`, `compare`), or a saved scenario cannot be read (`scenarios`). |
| 2 | A usage error, or the run could not be done. |

## Configuration

| Field | What it is |
|---|---|
| `name`, `start`, `days` | The simulation's name, when day 1 begins, and how many days by default. |
| `setup({ clock, rand, given })` | The world on day 1. `given` is what the scenario says the world starts with. |
| `tick(world)` | The agent's beat, at each step of each day. |
| `stepsPerDay` | How many beats a day. Default 1. |
| `owner(world)` | The people around the agent, after the beat. |
| `tools(name, input, world)` | The world's tools, as the agent's turns reach them. |
| `on`, `scenario` | What a scenario event can do, by type; and the events a plain run gets. |
| `rules` | Events that follow from the state: on a day, on days a test names, or a set time after a condition first holds. |
| `actors`, `decisions`, `actorModel` | The played parts, what each can be asked, and the model that plays them. |
| `trial` | Tools on trial. |
| `metrics`, `checks`, `invariants` | What is read each day, what a good day is, what must never happen. |
| `model`, `prices`, `usageOf` | The agent's live model, dollars per million tokens, and a reader for a reply shaped its own way. |
| `variants` | Named alternatives, each overriding any field above. |
| `seed`, `zone` | The default seed, and the time zone the report shows times in. |

## What a run leaves behind

Each run writes a folder (`runs/<name>/<time>/` unless you pass `--out`):

| File | For |
|---|---|
| `report.html` | People. The calendar, the day marks, a line per metric, every day's turns, decisions and events. |
| `run.json` | Programs and coding agents. The run as data: each day's events, turns, decisions, metrics, checks and verdict, the scenario it ran, the totals. |
| `report.md` | Pull requests. The totals, the days that turned good or bad against an earlier run, each metric's first and last reading. |
| `tapes/` | Every turn as a fennec-evals tape, to replay one on its own. |

When the `GITHUB_STEP_SUMMARY` environment variable is set, as it is in a GitHub Actions job, the summary is also added to the
job's page.

## What a simulation cannot tell you

- **The world is yours.** A simulation measures how the agent behaves in the world you wrote: whether it stalls, repeats itself,
  recovers from a strike, keeps its own rules over weeks. It does not measure whether the real world answers the way yours does.
- **A played part is a model following your brief.** It is as true as the brief, and no truer. Read what it decided, and when a
  decision matters, force it both ways with a scenario and compare the runs.
- **A good day is what your checks say it is.** Thirty good days under weak checks is thirty unexamined days. Read some turns.
- **One seed is one month.** Before believing a difference, run a few seeds.

## Runs hold what your agent saw

A run, its tapes and the reply cache carry prompts, tool results and everything the agent wrote. `fennec-simulations init` adds
`runs/` to `.gitignore`. A tape that carries something shaped like a credential is not kept, and the day's record says so.
fennec-simulations makes no network request of its own: the only calls that leave are the ones your `model` and `actorModel` make.
See [SECURITY.md](SECURITY.md).

## The parts

| Import | What it is |
|---|---|
| `defineSimulation(sim)` | The simulation's shape, for a config file. |
| `simulate(sim, options)` | Runs it and returns the run as data: days, turns, metrics, verdicts. |
| `compareRuns(before, after)`, `worse(comparison)` | Run against run. |
| `renderRun(run, before?)`, `writeRun(run, dir, before?)`, `loadRun(path)` | The report as one HTML file, and a run read back. |
| `loadScenario`, `listScenarios`, `saveScenario`, `buildOn`, `scenarioDiff`, `scenarioDigest` | Saved scenarios. |
| `Actor`, `Decision`, `world.decide(name, context)`, `ActorModel` | Played parts. |
| `Trial`, `TrialTool`, `TrialCall` | Tools on trial. |
| `folderCache(dir)`, `memoryCache()`, `pretendClock(start)`, `dice(seed)` | The reply cache, the clock and the seeded dice. |

A scenario file's shape is published as a JSON Schema in [`schema/scenario.schema.json`](schema/scenario.schema.json).

## Questions

**What does a 30-day run cost?** What your agent's model calls cost: one turn a day is thirty turns, plus the played parts' calls if
a model plays them. Run it again unchanged and it costs nothing. Give `prices` and set `--max-usd`.

**Why is every day the same when I run it again?** The seed and the reply cache make a run repeatable. To see the model vary, use
`--no-cache` and another `--seed`.

**Which model APIs work?** Any, for the agent's own calls: `model` takes your provider's request body and returns its reply.
Tools on trial read requests in the Anthropic Messages shape.

**Which Node versions?** 24 or later. Configs are TypeScript files run directly, which needs Node's type stripping.

## For coding agents

- [`AGENTS.md`](AGENTS.md): how to use fennec-simulations in a project, and how to work in this repository.
- [`llms.txt`](llms.txt): a short map of the package for a model to read first.
- [`skills/make-simulable`](skills/make-simulable/SKILL.md) and [`skills/write-scenario`](skills/write-scenario/SKILL.md).
- `run.json` and `fennec-simulations show` give a run in a form an agent can read without opening the HTML.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). In short:

```sh
npm test                    # the tests
npm run typecheck
node scripts/mutations.mjs  # puts real bugs into a copy of the code, one at a time, and expects the tests to catch each
```

## License

[MIT](LICENSE)
