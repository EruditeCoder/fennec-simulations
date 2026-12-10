# Played parts

[Back to the README](../README.md)

A rule can say "orders arrive three days later". It cannot say whether a careful owner would approve *this* order, or how late
a supplier would be with *this* delivery. For those, a simulation has **actors**: a person the agent works for, or the world
around it, played by a model from a brief you write. The brief is the instruction: who this is, what they want, what they refuse,
what the odds are.

The example below is a small shop whose stock agent orders goods. The owner approves each order, and the supplier, played by
the world, says when it arrives.

```ts
actors: {
  owner: { plays: 'person', name: 'The owner', brief: `You own a small hardware shop. The stock agent sends you each order
    for a yes. You approve anything the shop can pay for. You refuse any order over $800, and say what it costs.
    You are often out: about 1 day in 5 you do not answer that day.` },
  supplier: { plays: 'world', name: 'The supplier', brief: `You deliver the shop's orders. A delivery usually takes 3 days.
    About 1 time in 4 it is a day or two late, and about 1 time in 10 it is a week late. A large order is never early.` },
},

// what an actor can be asked: the question, the shape of the answer, and the rule that decides when no model plays the part
decisions: {
  approve_order: {
    by: 'owner', ask: 'The stock agent wants to place this order. Do you approve it?',
    answer: { answer: ['yes', 'no', 'no reply'] },
    // only what the owner would see: the order and the cash, not the agent's notes
    show: (order, world) => ({ item: order.item, qty: order.qty, cost: order.cost, cash: world.state.cash }),
    fallback: () => ({ answer: 'yes' }),
    say: (a, order) => 'said ' + a.answer + ' to ' + order.qty + ' ' + order.item + 's ($' + order.cost + ')',
  },
  delivery: {
    by: 'supplier', ask: 'The shop placed this order. In how many days does it arrive?', answer: { days: 'number' },
    fallback: () => ({ days: 3 }),
    check: a => (Number.isInteger(a.days) && a.days >= 1 && a.days <= 14 ? null : 'a delivery takes 1 to 14 whole days'),
    say: (a, order) => order.qty + ' ' + order.item + 's arrive in ' + a.days + ' days',
  },
},

actorModel: async ({ system, user }) => ({ text: await callASmallModel(system, user), usd: itsCost }),
```

Wherever a rule would be a guess, the simulation asks:

```ts
const owner = await world.decide('approve_order', order);  // { answer: 'no', why: 'It costs $950, over $800.', by: 'model' }
if (owner.answer === 'yes') {
  const { days } = await world.decide('delivery', order);  // { days: 5, why: 'A day or two late this time.', by: 'model' }
  placeOrder(world, order, days);
}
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
    { "day": 6, "type": "brief", "data": { "actor": "owner", "add": "Cash is tight this month. Refuse every order over $300." } },
    { "day": 9, "type": "decide", "data": { "decision": "delivery", "answer": { "days": 10 }, "when": "tent" } }
  ]
  ```

  `when` forces the next such decision in which the actor is shown those words: here, the next order of tents takes ten days.

- **Nothing is hidden.** Each decision is recorded with what the actor was shown, what it answered, why, and who decided (the
  model, the scenario or the rule). The report shows every actor's brief and how its answers fell, so a part that says yes to
  everything is plain to see.
- **It costs what it costs, once.** The actors' calls go through the reply cache and count against `--max-usd`. A small, cheap
  model plays a part well: the brief does the work.
- **With no `actorModel`, every decision is made by its `fallback`**, so a simulation always runs, and runs free.

Asking an actor never moves the world's own dice: decisions draw from dice of their own, so adding a question does not change
what your world rolls next.
