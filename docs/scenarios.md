# Scenarios

[Back to the README](../README.md)

## The world: a vocabulary in code, a scenario in data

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

A scenario file is the part to hand to a coding agent: "write a month in which a supplier goes quiet on day 6 and orders pile
up until the desk responds". The handlers stay as they are, the file changes, and the same agent can be run through as many months
as you can describe. An event of a type the simulation has no handler for is refused before anything runs.

Rules (`rules`, below) are for what follows from the state and cannot be dated in advance: "two days after a ticket goes
unanswered, the customer writes again".

## Saved scenarios, tweaks and reruns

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

## The file, field by field

| Field | What it is |
|---|---|
| `$schema` | Optional. The path or URL of [`schema/scenario.schema.json`](../schema/scenario.schema.json), so an editor can check the file. |
| `about` | One line on what the scenario is for. |
| `extends` | The scenario it builds on: a name in the same folder, or a path from this file. |
| `days`, `seed`, `start` | How long the run is, the dice's seed, and when day 1 begins. The command line's own `--days` and `--seed` win. |
| `variant` | A variant of the simulation to run it with. |
| `given` | What the world starts with. Your `setup({ given })` receives it. |
| `actors` | Per played part: `brief` replaces its instructions, `add` (text or a list) goes after them. |
| `events` | `{ id?, day, hour?, type, name?, data?, who? }` each. `type` is a handler in your `on`, or `decide` or `brief`. |
| `drop` | Ids of events it builds on that are left out. |

A file with a key that is not one of these is refused, with the keys there are.
