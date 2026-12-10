# Changelog

## 0.1.0

The first release.

- Run an agent for many simulated days on a pretend clock, with a verdict for each day from your checks, metrics read each evening
  and invariants that must hold.
- Scenarios as JSON: timed events, what the world starts with, the played parts' instructions. A scenario can build on another,
  and every run keeps the scenario it ran so it can be run again exactly.
- Played parts: a person or the world played by a model from a brief, deciding only what it is asked, with odds kept by seeded dice.
- Tools on trial: tools the agent does not have yet, offered to its model and answered by the simulation.
- Run against run, a reply cache that makes reruns free, a spend cap, and stop after bad days in a row.
- One self-contained HTML report with a calendar of the run, with run.json and report.md beside it; every turn kept as a fennec-evals tape.
- The scenario format as a JSON Schema.
