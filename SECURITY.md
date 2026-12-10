# Security

## What this package handles

fennec-simulations runs your agent, on your machine, against a world you wrote. The sensitive things are the data that passes
through: a **run** holds what the agent wrote on every simulated day, its **tapes** hold every prompt, reply and tool result, and
the **reply cache** holds every request and reply it has seen.

It makes no network request of its own. The only calls that leave are the ones your `model` function makes, and anything your own
`tools`, `owner` and rules do.

## What protects what

| Risk | Defence |
|---|---|
| A run, its tapes or the cache committed to a repository | `fennec-simulations init` adds `runs/` to `.gitignore`, and the cache lives under it. This repository ignores `runs/` and `*.tape.json` everywhere. |
| A credential recorded into a tape | Tapes are written with fennec-evals' `saveTape`, which refuses a tape carrying a credential shape. The turn still counts; the day's record says a tape was not kept, naming the place and never the value. The reply cache is not scanned: do not put secrets in prompts. |
| A simulation doing something real (sending an email, charging a card) | A simulation only does what your `tools` do. Write tools that change the simulated state, never the real system. Nothing here can tell the two apart for you. |
| A run spending more than you meant | `--max-usd` is checked before every paid model call: the run stops once the cap is reached, or when the next call, at the average so far, would cross it. One call can still carry it a little past, since a call's cost is known only once it returns. It needs `prices`, and is refused without them. `--stop-after-bad` ends a run that is going nowhere. |
| A played part seeing more than its part would | An actor's model is sent its brief, what it has decided before, and what the decision's `show` returns for this one decision: nothing else of the simulation's state. Write `show` for every decision whose context holds more than the part should see. If the actors' model is at another provider, that is where those words go. |
| A played part doing something | An actor cannot act. It returns an answer of a fixed shape, which is checked; your simulation decides what follows from it. Its words are data, and reach the report as text. |
| A scenario reading a file it should not | A scenario can name another file by path (`extends`). That file is read as JSON and never run, and when it is not a scenario the error names the file and repeats nothing in it. Still, read a scenario from someone else before running it. |
| Text from a run or a scenario taking over the terminal | Everything the command prints from a run, a scenario or an error has its control characters and bidi controls replaced with `?` (in JSON output, written as escapes), so it cannot move the cursor, recolour the screen or reorder a line. |
| Text from a run running as script when the report is opened | The report's data is embedded as JSON with every `<` escaped, and the page draws it with `textContent` only. The page loads nothing from the network. |

## What it does not protect

- **A simulation file is code.** `fennec-simulations run` imports your `fennec.sim.ts` and runs it. Do not run one you have not read.
- **A stale cache answers.** A cached reply is served for as long as the request is byte for byte the same. If your model changed
  behind the same model id, delete the cache or run with `--no-cache`.

## Reporting a problem

Please open a private security advisory on the repository rather than a public issue.
