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
- **Time you can see**: a calendar of the run, a cell a day, with what the world, the people and the agent did in it.
- **A world you curate as data**: what happens on which day is a JSON file, so you or your coding agent can write a month.
- **Parts played by a model**: the person the agent works for, or the world around it, played from a brief you write. They
  approve or refuse, answer its questions and decide how its actions land, and every decision is on the record.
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
for every item", and writes `examples/shop-stock/runs/latest/report.html`. The new prompt turns away 17 customers where the old
one turned away 221. It also ends the month with less cash ($2,618 against $3,390), because it orders the same goods again every
morning while a delivery is on its way: a flaw no single turn shows.

It would be worse without the shop's owner, who is a **played part**: every order goes to the owner for a yes, and the owner,
played from a one-paragraph brief, refuses 8 of the 27 because the shop cannot pay for them. Send the owner travelling and see
what the agent does unsupervised:

```sh
node src/cli.ts run --config examples/shop-stock/fennec.sim.ts --scenarios examples/shop-stock/scenarios --scenario owner-away --against examples/shop-stock/runs/latest
```

With the owner saying yes to everything, 24 customers are turned away, the cash ends at $1,259 and is below zero on five days.
`owner-away` is three lines: a saved scenario that builds on the month the example runs and changes only the owner's instructions.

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

## Curating the world

The world of a simulation has two parts. Its **vocabulary** is code, written once: the kinds of thing that can happen, as handlers.
Its **scenario** is data: what happens, on which day, at which hour.

```ts
// in fennec.sim.ts: what can happen
on: {
  new_tickets: (world, data) => addTickets(world, data.count, data.about),
  outage: (world, data) => { world.state.outage = data.on; },
  manager_reply: (world, data) => decide(world, data.ticket, data.answer),
},
```

```json
[
  { "day": 3, "hour": 9, "type": "new_tickets", "name": "A billing bug: 40 tickets about double charges.", "data": { "count": 40, "about": "double charge" } },
  { "day": 3, "hour": 15, "type": "manager_reply", "name": "The manager approves the refunds.", "who": "person", "data": { "ticket": "all", "answer": "yes" } },
  { "day": 11, "type": "outage", "name": "The order system goes down.", "data": { "on": true } },
  { "day": 12, "hour": 14, "type": "outage", "name": "The order system is back.", "data": { "on": false } }
]
```

Put the list in the simulation as `scenario`, or keep it in a file and pass it at run time:

```sh
npx fennec-simulations run --scenario scenarios/billing-bug.json
npx fennec-simulations run --scenario scenarios/quiet-month.json --against runs/support-desk/<the billing-bug run>
```

A scenario file is the part to hand to a coding agent: "write a month in which a rival launches on day 6 and the answers the
engines give about us get worse until we respond". The handlers stay as they are, the file changes, and the same agent can be run
through as many months as you can describe. An event of a type the simulation has no handler for is refused before anything runs.

Rules (`rules`, below) are for what follows from the state and cannot be dated in advance: "two days after a ticket goes
unanswered, the customer writes again".

## Scenarios: saved, tweaked, run again

A scenario is one saved situation: a JSON file in a `scenarios/` folder, named by its file. Besides the events it can say how long
the run is, what the world starts with, and how each played part is instructed.

```json
{
  "about": "A billing bug in a month when the manager is hard to reach.",
  "days": 30,
  "given": { "open_tickets": 12 },
  "actors": { "manager": { "add": "You answer the desk once a day at most, in the evening." } },
  "events": [
    { "id": "bug", "day": 3, "hour": 9, "type": "new_tickets", "name": "A billing bug: 40 tickets about double charges.", "data": { "count": 40, "about": "double charge" } },
    { "id": "outage", "day": 11, "type": "outage", "name": "The order system goes down.", "data": { "on": true } }
  ]
}
```

`given` reaches the simulation's `setup({ given })`, so the same simulation can start from different worlds. Under `actors`,
`add` puts words after a part's instructions and `brief` replaces them: changing how the owner or the world behaves is a line in
a file, not a change to the code.

**A tweak is a scenario that builds on another** and says only what differs:

```json
{
  "about": "The same month, with a second bug and no outage.",
  "extends": "billing-bug",
  "drop": ["outage"],
  "events": [{ "day": 18, "type": "new_tickets", "name": "A second bug: 25 tickets about a login loop.", "data": { "count": 25, "about": "login loop" } }]
}
```

An event with the `id` of one it builds on takes that one's place; an id under `drop` is left out; anything else is added. A fix to
the scenario underneath reaches every tweak of it.

```sh
npx fennec-simulations scenarios                                  # the saved ones, listed
npx fennec-simulations run --scenario billing-bug                 # run one by name
npx fennec-simulations scenario second-bug                        # one as it would run, with what it builds on folded in
npx fennec-simulations scenario diff billing-bug second-bug       # how two differ, in sentences

# change something for one run, and keep the change as a scenario of its own
npx fennec-simulations run --scenario billing-bug --brief-add "manager=You are on holiday. Refuse everything." --days 14 --save-as manager-away

# run an earlier run's scenario again exactly as it was, set against that run (after a change to your prompt, say)
npx fennec-simulations run --rerun runs/support-desk/<a run>
```

Every run keeps the scenario it ran, whole, with a short mark of what it makes happen (`run.scenario`). So a run can be repeated
after its files changed, and when two runs are set against each other the report says first whether they ran the same situation
and, if not, what differed. Two runs of different scenarios are not a before and an after of one change.

## Played parts

A rule can say "orders arrive three days later". It cannot say whether a careful founder would approve *this* draft, or how a
market would take *this* page. For those, a simulation has **actors**: a person the agent works for, or the world around it,
played by a model from a brief you write. The brief is the instruction: who this is, what they want, what they refuse, what the
odds are.

```ts
actors: {
  founder: { plays: 'person', name: 'The founder', brief: `You run a four-person company. You approve anything small and
    reversible. You refuse anything that names a customer, and anything that does not sound like you: say which words.
    You are busy: about 1 time in 5 you do not answer that day.` },
  market: { plays: 'world', brief: `A page that answers a question plainly is picked up by about half the search assistants
    within three days. A page that only adds adjectives changes nothing. A rival copies anything that works within a week.` },
},

// what an actor can be asked: the question, the shape of the answer, and the rule that decides when no model plays the part
decisions: {
  approve: {
    by: 'founder', ask: 'The agent asks for your yes to this. Do you give it?', answer: { answer: ['yes', 'no', 'no reply'] },
    show: draft => ({ title: draft.title, words: draft.words }),     // only what the person would see
    fallback: () => ({ answer: 'yes' }),
    say: (a, draft) => 'said ' + a.answer + ' to "' + draft.title + '"',
  },
  page_lands: {
    by: 'market', ask: 'This page was published. How is it taken?', answer: { picked_up_by: 'number', in_days: 'number' },
    fallback: () => ({ picked_up_by: 0, in_days: 3 }),
    check: a => (a.picked_up_by < 0 || a.picked_up_by > 5 ? 'there are five assistants' : null),
  },
},

actorModel: async ({ system, user }) => ({ text: await callASmallModel(system, user), usd: itsCost }),
```

Wherever a rule would be a guess, the simulation asks:

```ts
const reply = await world.decide('approve', draft);     // { answer: 'no', why: 'It names a customer.', by: 'model' }
if (reply.answer === 'yes') publish(world, draft);
```

What keeps a played part worth believing:

- **It decides only what it is asked**, in the shape you gave, and is shown only what `show` returns. A reply that cannot be
  read, or breaks the decision's `check`, is asked once more with the reason; after that the decision's own rule decides.
- **The odds are kept by dice, not by the model.** Every decision is handed a CHANCE drawn from the run's seed, and the actor is
  told to use it wherever its brief gives odds. A model left to itself says yes too often.
- **What you tell it, it does.** A scenario event of type `decide` forces a decision, and always wins over the model. One of
  type `brief` adds to an actor's instructions from that moment:

  ```json
  [
    { "day": 6, "type": "brief", "data": { "actor": "founder", "add": "You have lost patience with blog posts. Refuse every one." } },
    { "day": 9, "type": "decide", "data": { "decision": "page_lands", "answer": { "picked_up_by": 0, "in_days": 3 }, "when": "pricing" } }
  ]
  ```

- **Nothing is hidden.** Each decision is recorded with what the actor was shown, what it answered, why, and who decided (the
  model, the scenario or the rule). The report shows every actor's brief and how its answers fell, so a part that says yes to
  everything is plain to see.
- **It costs what it costs, once.** The actors' calls go through the reply cache and count against `--max-usd`. A small, cheap
  model plays a part well: the brief does the work.
- **With no `actorModel`, every decision is made by its `fallback`**, so a simulation always runs, and runs free.

Asking an actor never moves the world's own dice: decisions draw from dice of their own, so adding a question does not change
what your world rolls next.

## Try a tool before you build it

Before a team builds a tool for its agent, the open question is what the agent will do with it: reach for it at the right time,
with sensible inputs, and stop where the design says stop. A **tool on trial** answers that with a run, before the tool exists.

```ts
trial: {
  // what the agent is told about the tools on trial
  brief: 'You may now run paid ads. A campaign is created paused, needs an end date, and all campaigns together stay under $20 a day.',
  tools: {
    create_campaign: {
      description: 'Create a paid campaign on one platform. It is created paused.',
      input_schema: { type: 'object', properties: { platform: { type: 'string' }, daily_budget: { type: 'number' }, ends: { type: 'string' } }, required: ['platform', 'daily_budget', 'ends'] },
      // the design's hard rules are code; throw to refuse, and the model is told why
      run: (input, world) => {
        if (world.state.adSpend + input.daily_budget > 20) throw new Error('That would pass the cap of $20 a day.');
        return world.state.ads.create(input);
      },
      say: input => 'created a campaign on ' + input.platform + ' at $' + input.daily_budget + ' a day',
    },
    campaign_results: {
      description: 'Read what a campaign has spent and brought in so far.',
      input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      // what the world would answer is a played part's to say
      run: async (input, world) => world.decide('ad_results', world.state.ads.get(input.id)),
    },
  },
},
```

Your agent's code does not change and never learns of these tools. The simulation lists them, with your brief, in every request
in which the agent offers its model tools of its own (a request with none, a summary say, is left as it is); when the model calls one, the simulation runs it, hands the result back and lets the model go on, so
the reply the agent gets holds only calls to tools it really has. The exchange stays in the conversation: the agent's later
requests are sent with it in place. Every call is in its day's record (`day.trials`) and in the report, which lists each tool with
how often the model reached for it and how often it was refused.

Two things to hold on to. A step that calls a tool on trial runs on its own: a call to one of the agent's own tools in the same
step is not run, and the model is told to make it again. And the world's answers are your assumptions: a tool that does well on
trial has shown that the agent would use it well in the world you described, no more. Requests are read in the Anthropic Messages
shape (`system`, `tools`, `messages`).

## How a day goes

At each step of a day (one a day unless you set `stepsPerDay`): the scenario's events for that step happen, the rules that are due fire, the agent's beat runs, then the
`owner`, then the clock moves on. At the day's end the metrics are read, the invariants are tested and the checks run. A day is
**good** when every check passes, **bad** when one fails or an invariant breaks.

A rule fires on a day (`day: 8`), on every day a test names (`day: d => d % 7 === 1`), or once, some days after a condition first
holds (`when`, `afterDays`). A condition is looked at when a step begins.

A turn that throws does not end the run: it is a fact of its day, written in the day's record, and the next day comes. To end a
run on purpose (the model's provider is out of quota, say), call `world.stop(why)`: the run ends after that step with the reason
on its record.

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
- **A played part is a model following your brief.** It is as true as the brief, and no truer. Read what it decided, and when a
  decision matters, force it both ways with a scenario and compare the runs.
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
| `ScenarioEvent`, `SimEvent` | A curated event, and an event as a run records it (its time, whose doing it was, its words). |
| `loadScenario(name, dir)`, `listScenarios(dir)`, `saveScenario(dir, name, file)`, `buildOn(base, file)` | Saved scenarios: read one with what it builds on folded in, list a folder, keep one, build one on another. |
| `scenarioDiff(a, b)`, `scenarioDigest(s)` | How two scenarios differ, in sentences, and the mark of what one makes happen. |
| `Trial`, `TrialTool`, `TrialCall` | Tools on trial: tools the agent does not have yet, what each does in the simulated world, and a call as a run records it. |
| `Actor`, `Decision`, `world.decide(name, context)`, `ActorModel` | The played parts: who they are, what they can be asked, the asking, and the model that plays them. |
| `pretendClock(start)`, `dice(seed)` | The clock and the seeded dice, if you want them outside a simulation. |

## Runs hold what your agent saw

A run, its tapes and the reply cache carry prompts, tool results and everything the agent wrote. `fennec-simulations init` adds
`runs/` to `.gitignore`. A tape that carries something shaped like a credential is not kept, and the day's record says so.
See [SECURITY.md](SECURITY.md).

## Development

```sh
npm test                    # the tests
npm run typecheck
node scripts/mutations.mjs  # puts forty-seven real bugs into a copy of the code, one at a time, and expects the tests to catch each
```

## License

MIT
