---
name: make-simulable
description: Wire an AI agent into fennec-simulations so it can run for many simulated days on a pretend clock, then prove the wiring with a free run. Use when someone wants to see how their agent behaves over days or weeks, or to try a tool on it before building it.
---

# Make an agent simulable

You are putting someone's agent into a simulation: a world on a pretend clock in which the agent takes its turns day after day. When
you are done, one command runs it for a month and writes a report with a verdict for each day.

## Before you start

- Node 24 or later (`node --version`). If it is older, stop and say so.
- Read the agent whole. Find: its turn (the function that calls a model, maybe with tools); every place it reads the time; every
  place it touches the outside world (APIs, a database, email, files).
- Ask the person what a good day looks like, if the code does not say. You need it for the checks.

## 1. Install

```sh
npm install fennec-simulations
npx fennec-simulations init
```

`init` writes `fennec.sim.ts` and adds `runs/` to `.gitignore`. A run holds prompts and everything the agent wrote: never commit one.

## 2. Two changes to the agent, and no others

1. **Time from the world.** Replace every `Date.now()` and `new Date()` the agent uses for its own decisions with a clock passed in.
   In the simulation that clock is `world.clock` (`world.clock.now()`, `world.clock.date()`).
2. **The outside world through two ports.** The turn takes `{ model, tool }`: `model` takes the provider's request body and returns
   its reply body; `tool` takes a name and an input. Send every model call and every tool call through them.

Verify: the agent still works in its own tests or a manual run, with the real clock and real ports passed in.

## 3. Build the world in fennec.sim.ts

- `setup({ rand, given })` returns the world's state on day 1. Anything random uses `rand`, so a run can be repeated.
- `tick(world)` is the agent's beat: when it has work, it calls `world.turn(kind, input, ports => theAgentsTurn(input, ports))`.
- `tools(name, input, world)` answers the agent's tool calls from the world's state. This is where an email "is sent", a ticket "is
  closed": in the state, never for real.
- `on` lists what can happen (`{ new_order: (world, data) => ... }`); a scenario says when.
- `metrics` (read each evening), `checks` (what a good day is), `invariants` (what must never happen).
- `model` and `prices` (dollars per million tokens) for the real run.

If someone in the agent's world decides things (an owner who approves, a supplier who is late), add them as played parts: see
[played parts](https://github.com/EruditeCoder/fennec-simulations/blob/main/docs/played-parts.md). Each decision needs a `fallback` rule, so the run works with no model playing the part.

## 4. Prove it for free

Run three days with a model that costs nothing: a `model` that returns a fixed reply, or a variant that sets one.

```sh
npx fennec-simulations run --days 3
```

Check `runs/<name>/<time>/run.json`: three days, each with its turns and its checks; no turn with an `error` you did not expect.

## 5. The real run

```sh
npx fennec-simulations run --days 30 --max-usd 5
```

Then hand the world a month to live through with the `write-scenario` skill, and set later runs against this one with `--against`.

## 6. Report back

Read `run.json` or `npx fennec-simulations show <run>`. Tell the person: good and bad days out of how many; the days it went wrong
and the check that failed; each metric's first and last reading; what it cost; where `report.html` is. Say that a played part's
decisions are assumptions from its brief, and that one seed is one sample.
