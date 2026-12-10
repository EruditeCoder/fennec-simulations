# Tools on trial

[Back to the README](../README.md)

Before a team builds a tool for its agent, the open question is what the agent will do with it: reach for it at the right time,
with sensible inputs, and stop where the design says stop. A **tool on trial** answers that with a run, before the tool exists.

```ts
trial: {
  // what the agent is told about the tools on trial
  brief: 'You may now run paid ads. A campaign is created paused, needs an end date, '
    + 'and all campaigns together stay under $20 a day.',
  tools: {
    create_campaign: {
      description: 'Create a paid campaign on one platform. It is created paused.',
      input_schema: {
        type: 'object',
        properties: { platform: { type: 'string' }, daily_budget: { type: 'number' }, ends: { type: 'string' } },
        required: ['platform', 'daily_budget', 'ends'],
      },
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
in which the agent offers its model tools of its own (a request with none, a summary say, is left as it is). When the model
calls one, the simulation runs it, hands the result back and lets the model go on, so the reply the agent gets holds only calls
to tools it really has. The exchange stays in the conversation: the agent's later requests are sent with it in place. Every
call is in its day's record (`day.trials`) and in the report, which lists each tool with how often the model reached for it and
how often it was refused.

Two things to hold on to. A step that calls a tool on trial runs on its own: a call to one of the agent's own tools in the same
step is not run, and the model is told to make it again. And the world's answers are your assumptions: a tool that does well on
trial has shown that the agent would use it well in the world you described, no more. Requests are read in the Anthropic Messages
shape (`system`, `tools`, `messages`).

## What it supports today

- Requests in the Anthropic Messages shape (`system`, `tools`, `messages` with `tool_use` and `tool_result` blocks). Other shapes
  are refused with a message saying so.
- Up to 12 tool-on-trial steps in a row inside one call of the agent; past that the turn fails, since a model that never comes
  back is a bug in the trial.
- The reply cache is keyed by the request really sent, so a cached run answers the same; a tool on trial still runs on a cached
  run, because its effect on the world is part of the run.
