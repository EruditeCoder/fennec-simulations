# fennec-simulations: working notes

fennec-simulations runs an AI agent for many simulated days and grades each day. The README says what it is for; this file is how
to work in the code. It builds on fennec-evals (tapes, the recorder, the digest), which lives beside it.

## The shape

- `src/clock.ts` the pretend clock and the seeded dice.
- `src/cache.ts` the reply cache: replies filed under the digest of their request.
- `src/scenario.ts` saved scenarios: a file's shape, one built on another (`extends`, `drop`, an event replaced by its id), the
  folder they live in, the mark of what one makes happen, and how two differ in sentences.
- `src/actors.ts` the played parts: an actor's brief, a decision's shape and its check, the prompt an actor is sent.
- `src/trial.ts` tools on trial: tools the agent does not have yet, offered to its model, run by the simulation when called,
  and put back into the conversation before each later request (the agent never saw them, so its own requests do not hold them).
- `src/simulate.ts` the day loop: rules, the agent's beat, the owner, then the day's metrics, invariants, checks and verdict.
  `world.turn` wraps a turn in a fennec-evals recorder, answers from the cache, keeps the spend cap and writes the tape.
- `src/compare.ts` run against run. `src/report.ts` and `src/page/` the report as one HTML file. `src/cli.ts` the command.

The source runs as it is under Node 24 (type stripping), so imports end in `.ts` and only erasable TypeScript is used.
`npm run build` writes `dist/`. fennec-evals is a `file:` dependency until both are published: build it first.

## Rules

- **A run is repeatable.** Nothing in `src/` reads the real clock for the simulated world or calls `Math.random`: time comes from
  the pretend clock and chance from the seeded dice. (`Run.at`, when the run was made, is the one real timestamp.)
- **A day's order is fixed**: the step's scenario events (by hour), due rules, the beat, the owner, the clock moves; at the
  day's end metrics, invariants, checks.
- **The world is curated as data.** What can happen is code (`on` handlers); what happens when is a `scenario` (JSON) that a person
  or their coding agent writes. An event of an unknown type is refused before anything runs.
- **A run keeps the scenario it ran, whole** (`Run.scenario`): everything it was built on folded in, with the days, seed and start
  the run really had. Running it again needs nothing but the run. Its digest leaves out the name, so a renamed copy is the same
  scenario. A file with a key a scenario does not have is refused, never read past.
- **A tool on trial never reaches the agent.** The agent's request on its tape is the one it sent; the reply it gets holds only
  calls to its own tools. A call the model makes to an agent tool in the same step as a tool on trial is dropped from that step
  and the model is told to make it again, so no call is ever left without a result. The reply cache is keyed by the request really
  sent, and a tool on trial runs again on a cached run: its effect on the world is part of the run, not of the model's reply.
- **A played part decides only what it is asked.** Precedence is fixed: a scenario's `decide` event, then the actor's model, then
  the decision's `fallback`. Every decision draws a chance from the decisions' own dice (never the world's), is recorded with
  who decided, and counts against the cap. An answer is used only if it has the decision's shape and passes its check.
- **Every event carries its time and whose doing it was** (`world`, `person`, `agent`, `note`): the calendar is drawn from that.
- **No number is guessed.** A cost is `null` when a paid call had no price; a metric with nothing to read is `null` and is drawn as
  a gap, never as zero.
- **A cap that is hit is said.** A stopped run carries `stopped` with the day and the reason, and its last day is `unfinished`.
- **Nothing from a run is ever set as HTML.** The page draws with `textContent`; its data block has every `<` escaped.
- **Every check can fail.** A new behaviour gets a test, and a line in `scripts/mutations.mjs` that breaks it and expects the tests
  to go red.
- **Copy:** plain sentences, sentence case, no em dash. A verdict is a shape first and a colour second. Nothing on the report page
  animates on its own, and nothing casts a shadow. The stylesheet's first half is shared with fennec-evals: change both.
- **This repository is written to be public.** No secrets, no absolute home paths, no names of private projects or people; examples
  use made-up names and data. Runs are never committed.

## Before a commit

```sh
npm run typecheck && npm test && node scripts/mutations.mjs && npm run example
```

Commit messages are one sentence ending in a full stop.
