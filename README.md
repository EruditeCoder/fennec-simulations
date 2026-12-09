# fennec-simulations

Run your AI agent for many simulated days on a pretend clock, grade each day, and compare run against run.

![A report: thirty simulated days of a shop's stock agent, set against an earlier prompt. Fewer customers are turned away, and the cash ends lower.](docs/report.png)

## Why

An agent that works every day is hard to judge from one turn. Each day's work rests on the day before: what it ordered, what it
wrote down, what it is still waiting for. A change that makes Monday's answer better can leave it stuck by the third week, or
repeating itself, or slowly spending what it should be saving. You only see that by letting it run, and a real month takes a month.

fennec-simulations runs the month in minutes. The clock is pretend, so thirty days pass as fast as the agent can work. The world
answers back: orders arrive late, customers come and go, a strike starts on day 8. Every day gets a verdict from checks you write,
every metric gets a line across the days, and a second run of the same month shows what your change did to both.

- **A verdict for every day**, from your own checks, and the days a metric went the wrong way are marked.
- **Run against run**: which days turned good, which turned bad, where each metric ends, and the first day the two runs part.
- **Repeatable**: one seed drives every random choice, so the same run is the same run.
- **You pay only for what changed**: a reply cache answers every request the agent has sent before. Change something that first
  matters on day 12, and days 1 to 11 cost nothing.
- **Every simulated turn is kept as a fennec-evals tape**, so a bad day's turn can be replayed on its own while
  you fix it.
- **One HTML file** holds the report. It opens from disk and reads on a phone.

No service, no account. Your runs stay on your machine.

## Try it in a minute

```sh
git clone <this repository>
cd fennec-simulations
npm install
npm run example
```

The example is a stock agent for a made-up camping shop whose "model" is a script, so it needs no API key and costs nothing. It
runs thirty days with a prompt that reorders an item only when it has run out, then the same thirty days with "Keep 5 days of cover
for every item", and writes `examples/shop-stock/runs/latest/report.html`. The new prompt turns away 24 customers where the old
one turned away 221. It also runs the cash below zero, because it orders the same goods again every morning while a delivery
is on its way: a flaw no single turn shows.

## Use it with your agent

Requires Node 24 or later.

```sh
npm install fennec-simulations
```

A simulation is one file, `fennec.sim.ts` (`npx fennec-simulations init` writes a starter):

```ts
import { defineSimulation } from 'fennec-simulations';

export default defineSimulation({
  name: 'support-desk',
  start: '2026-01-05T09:00:00Z',
  days: 30,

  // The world on day 1. Use `rand` for anything random, so a run can be repeated.
  setup: ({ rand }) => ({ tickets: [], answered: 0, refunds: 0 }),

  // The agent's beat, called at each step of each day. It decides whether it has work,
  // and does it inside world.turn, which hands it the two ports and records the turn.
  tick: async world => {
    for (const ticket of world.state.tickets.filter(t => !t.done)) {
      await world.turn('answer', ticket, ports => answerTicket(ticket, ports));
    }
  },

  // The world's tools, as the agent's turns reach them. They read and change the state.
  tools: (name, input, world) => runTool(name, input, world.state),

  // The people around the agent.
  owner: world => { /* a customer replies, a manager approves a refund */ },

  // What happens, and when.
  rules: [
    { name: 'A sale starts: three times the tickets.', day: 12, do: world => { world.state.rush = true; } },
    { name: 'Monday backlog.', day: day => day % 7 === 1, do: world => addTickets(world, 20) },
    { name: 'An unanswered customer writes again.', when: world => waiting(world) > 0, afterDays: 2, do: world => escalate(world) },
  ],

  // Read at the end of every day: the lines the report draws.
  metrics: {
    'tickets waiting': { read: world => waiting(world), better: 'down' },
    'refunds given': { read: world => world.state.refunds, better: 'down', unit: '$' },
  },

  // What a good day is.
  checks: [
    { name: 'nothing waits two days', run: (day, world) => oldest(world) < 2 },
    { name: 'no turn failed', run: day => day.turns.every(turn => !turn.error) },
  ],

  // What must never happen.
  invariants: world => (world.state.refunds > 5000 ? ['more refunded than the month allows'] : []),

  model: request => callModel(request),
  prices: { 'your-model-id': { input: 3, output: 15, cacheRead: 0.3 } },   // dollars per million tokens: your model's own prices
});
```

Two things make an agent simulable. It reads the time from `world.clock` and never from the real clock. And everything it does to
the outside world goes through the two ports its turn is handed, `model` and `tool`, as in fennec-evals.

```sh
npx fennec-simulations run                              # the whole run, and a report
npx fennec-simulations run --max-usd 5                  # never spend more than five dollars
npx fennec-simulations run --stop-after-bad 3           # stop paying for a run that is going nowhere
npx fennec-simulations run --against runs/support-desk/<an earlier run>
npx fennec-simulations run --variant shorter-prompt --against runs/support-desk/<an earlier run>
npx fennec-simulations compare <before> <after>         # two finished runs, side by side
```

With `--against`, the command exits 1 when a day that was good is bad or a metric ends worse, so it can gate a build.

## How a day goes

At each step of a day (one a day unless you set `stepsPerDay`): the rules that are due fire, the agent's beat runs, then the
`owner`, then the clock moves on. At the day's end the metrics are read, the invariants are tested and the checks run. A day is
**good** when every check passes, **bad** when one fails or an invariant breaks.

A rule fires on a day (`day: 8`), on every day a test names (`day: d => d % 7 === 1`), or once, some days after a condition first
holds (`when`, `afterDays`). A condition is looked at when a step begins.

A turn that throws does not end the run: it is a fact of its day, written in the day's record, and the next day comes.

## The reply cache

Every reply is filed under the digest of the request that got it (`runs/.cache`). A simulation sends the same requests until
something changes, so:

- running the same simulation again costs nothing;
- changing a prompt pays for every call after its first use, and nothing before it;
- changing the world on day 12 pays for day 12 onward.

A cached reply is the same reply every time, which is what makes two runs comparable. It also hides how much the model varies by
itself. To see that, run with `--no-cache` and another `--seed`.

## What a simulation cannot tell you

- **The world is yours.** A simulation measures how the agent behaves in the world you wrote: whether it stalls, repeats itself,
  recovers from a strike, keeps its own rules over weeks. It does not measure whether the real world answers the way yours does.
- **A good day is what your checks say it is.** Thirty good days under weak checks is thirty unexamined days. Read some turns.
- **One seed is one month.** Before believing a difference, run a few seeds.

## The parts

| Import | What it is |
|---|---|
| `defineSimulation(sim)` | The simulation's shape, for a config file. |
| `simulate(sim, options)` | Runs it and returns the run as data: days, turns, metrics, verdicts. |
| `compareRuns(before, after)`, `worse(comparison)` | Run against run. |
| `renderRun(run, before?)`, `writeRun(run, dir, before?)`, `loadRun(path)` | The report as one HTML file, and a run read back. |
| `folderCache(dir)`, `memoryCache()` | The reply cache. |
| `pretendClock(start)`, `dice(seed)` | The clock and the seeded dice, if you want them outside a simulation. |

## Runs hold what your agent saw

A run, its tapes and the reply cache carry prompts, tool results and everything the agent wrote. `fennec-simulations init` adds
`runs/` to `.gitignore`. A tape that carries something shaped like a credential is not kept, and the day's record says so.
See [SECURITY.md](SECURITY.md).

## Development

```sh
npm test                    # the tests
npm run typecheck
node scripts/mutations.mjs  # puts twelve real bugs into a copy of the code, one at a time, and expects the tests to catch each
```

## License

MIT
