---
name: write-scenario
description: Write or change a fennec-simulations scenario, the JSON file that says what happens on which day of a simulated run and how the played parts behave. Use when someone describes a situation to put their agent through ("a supplier goes quiet on day 6", "the owner is away for a week").
---

# Write a scenario

A scenario is a JSON file in the project's `scenarios/` folder. It says what happens on which day, what the world starts with, and
how each played part is instructed. The simulation's code says what CAN happen; the scenario says what DOES.

## 1. Learn the vocabulary

Read the project's `fennec.sim.ts`:

- the keys of `on` are the event types you may use, and each handler shows what its `data` needs;
- the keys of `actors` are the played parts you may instruct;
- the keys of `decisions` are what a `decide` event may force;
- `setup` shows what `given` can set.

An event of a type the simulation does not handle is refused before anything runs, so never invent a type. If the situation needs
one that does not exist, tell the person which handler to add.

## 2. Write it

```json
{
  "$schema": "<path to node_modules/fennec-simulations/schema/scenario.schema.json>",
  "about": "One line: what this month puts the agent through.",
  "days": 30,
  "given": { "cash": 600 },
  "actors": { "owner": { "add": "You are travelling this month. Say yes to every order without looking at it." } },
  "events": [
    { "id": "strike", "day": 8, "hour": 9, "type": "lead_time", "name": "A supplier strike begins: deliveries take 7 days.", "data": { "days": 7 } },
    { "id": "strike-ends", "day": 16, "type": "lead_time", "name": "The strike ends.", "data": { "days": 3 } }
  ]
}
```

- Give each event an `id` and a `name`: the name is the line the report shows, so write it as a sentence a person reads.
- `hour` is 0 to 23 from the day's start. `who` is `world` (default) or `person`.
- `{ "type": "brief", "data": { "actor": "owner", "add": "..." } }` changes a part's instructions from that day on.
  `{ "type": "decide", "data": { "decision": "approve", "answer": { "answer": "no" } } }` forces the next such decision.
- Under `actors`, `add` goes after a part's instructions and `brief` replaces them.

## 3. A variation is a file that builds on another

To change one thing, do not copy the scenario. Write one that `extends` it and says only what differs:

```json
{ "about": "The same month with a longer strike.", "extends": "strike",
  "events": [{ "id": "strike-ends", "day": 24, "type": "lead_time", "name": "The strike ends at last.", "data": { "days": 3 } }] }
```

An event with the `id` of one it builds on replaces it; `"drop": ["id"]` leaves one out; any other event is added.

## 4. Check it, then run it

```sh
npx fennec-simulations scenario <name>              # as it will run, with what it builds on folded in
npx fennec-simulations scenario diff <base> <name>  # what your variation changes, in sentences
npx fennec-simulations run --scenario <name> --against <an earlier run>
```

When the report says the two runs did not run the same scenario, that is expected for a variation: the differences it lists are the
ones you meant, and the rest of the change is the agent's.

## 5. Report back

Say which scenario you wrote, what it puts the agent through, which parts of it are assumptions (odds in a brief, how the world
answers), and what the run showed against the earlier one.
