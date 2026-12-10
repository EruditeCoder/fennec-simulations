## What this changes, and why

## Checklist

- [ ] `npm run typecheck && npm test && node scripts/mutations.mjs && npm run example` all pass.
- [ ] Every new behaviour has a test, and a line in `scripts/mutations.mjs` that breaks it and is caught.
- [ ] A new scenario key is in `schema/scenario.schema.json` too (a test holds the two together).
- [ ] No run, tape, report or real data is committed, and no secret is in any file, tests included.
- [ ] Copy is plain sentences in sentence case, with no em dash.
