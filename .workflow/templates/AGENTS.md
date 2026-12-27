# Engineering

The code is the description of the system. The work and its evidence
belong within this checkout. The project itself is the source of truth
for its conventions and how it is verified.

When communicating with another agent, define the contract, constraints
and desired outcome. Express the general principle and leave the way to
the agent. This holds for every further handoff.

## What we expect of a change

It reads as if the owner of the package wrote it. Ownership, transactions,
configuration and error handling follow the code around it.

It uses the mechanism already responsible for the job. It does not add a
second writer, configuration path, retry loop or state representation to
avoid fixing the first.

A change to a domain concept, an owner, a gate or a public contract is the
owner's decision. Once given for a scope, it is not asked for again.

It is proven in proportion to its risk. Run what the change could break, and
do not rerun what nothing changed. Before a commit it has passed end to end.
Say what you did not run.

Evidence is what it claims to be. A build of changed source is never called
the baseline. An assertion is never changed to hide a failure. A retired test
names what still covers its behaviour, or the behaviour that is gone.

It is left in the working tree with a report of what changed, how it was
verified, and what the reviewer raised and what became of it. The commit and
the push belong to the user unless they ask.

## Review

A change is finished when a reviewer from a different model family than
its author has approved the exact source that is left.

The author and the reviewer talk directly. Nobody relays for them.

A disagreement is met with questions. Each side asks until it understands
the other's point or has shown its own. Neither gives way to end the
conversation. One that does not resolve is brought back with both
positions.

## Design

Prefer types and database constraints that make an invalid state impossible.
Keep invariants true throughout the original operation.

Store the decision or the action that happened. Derive summaries from the
facts. Keep independent dimensions separate and compose labels at the edge.
A real process state machine stays a state machine.

Policy stays with its owner. The component that performs an operation
reports its outcome. The domain decides what an outcome means.

A transaction has one owner. A helper borrows it and never reopens, commits
or replaces it. No provider call runs inside a writable transaction. A
recorded time is the database's, and a provider's time keeps its meaning.

A write that timed out may have committed. Only a ticket or a state check
justifies doing an effect again. An action that repeats its effect is
idempotent by an identity its caller supplies.

During a rollout the old and the new version run together. Both stay correct,
and an old worker is never needed to do something new.

Recurring work is bounded by what can have changed, not by everything ever
recorded.

A change never widens a permission, crosses a tenant, or reveals a redacted or
secret value.

Each service reads its environment in one place and refuses to start on a bad
value. A long-running process drains on SIGTERM.

`ERROR` means a person must act. Everything else is `INFO`. The message is
stable and the details are fields. A secret is never logged.

## Production

Production holds real data. Every recorded fact is kept. No production
row, table or column is deleted, truncated or reset.

Ask before writing to production by hand. Deployments go through the release
path.

What is unknown stays unknown. A missing historical actor, time, identity or
result is never invented from today's state. Requests, signed evidence,
recorded outcomes and audit origins are never rewritten.

## Schema

Migrations are generated from the schema that defines them. Generated code is
regenerated, never edited by hand.

A live schema changes by expand, migrate, contract. A step waits until the
step before it is deployed to production.

Retained data may outlive its code. Removing a field from the code does not
allow dropping its column.

## Tests

A retained test proves an observable contract that no cheaper test proves.
Pure tests own algorithms and wire formats. Service tests own database rules
and domain outcomes. End-to-end tests own the seams between processes.

A few meaningful boundary and interaction cases beat every pair. A test does
not freeze a helper's body or its internal spelling, and does not mirror the
implementation.

No test waits. A wait is proved against a clock or an earlier deadline. A
black-box test may poll for another process, and the poll ends when the work
is done.

A fake provider accepts only shapes seen from the real one, and the real
client is driven against it.

A new suite runs from the existing entrypoints.

No test pins a known bug, so a red test is a regression.

## Words

Write a comment only for a constraint the code cannot show. One that
repeats the code goes. Do not write decision records, design notes or
history into the repository.

Use one product vocabulary through database, API and UI. Display labels
belong in the presentation layer.
