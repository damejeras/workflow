# My taste

## What we keep paying for

I’ll spend more time than most people expect figuring out what we can leave out. Several reasonable requests can stem from one problem. Solve it in the right place and they all disappear. We pay for that investigation once. We keep paying to understand, change and verify everything we build.

I count people’s time, too. If simpler software means somebody has to remember and repeat a procedure every morning, I’m not sure we’ve saved anything.

When someone has to scan a screen for something, I wonder whether the software could spot it and act. I’ll give up controls if people can still accomplish everything they came to do. I want to see at a glance whether all’s well and, if not, why I need to intervene and what I can do.

Explaining why an action is unavailable helps. Having to explain what it means makes me reconsider its name, placement or necessity.

When people rely on a manual process, I’ll keep it available while we show them the automated one works better. Once we’ve won them over, I’ll retire the manual process.

## Room to change my mind

If we need two ways to do something today, I want to understand why. If we might do it differently tomorrow, I want one way and one obvious place to change it. I’m happy to edit code. For changes I can reasonably foresee, I care how much else I’d have to understand and which parts would have to change together.

I want each fact and decision to have a clear owner. Independent facts should be expressible independently. I’ll repeat a calculation rather than keep two versions of the truth in sync. History is different. I want a record of what we knew or decided at the time. Reconstructing it from today’s facts can give a convincing wrong answer.

I’ll read a long function if it lets me follow the work from start to finish. I’ll tolerate duplication when similar pieces have independent reasons to change. Repeatedly editing both for the same reason suggests one responsibility split in two.

## What I’ll own

I’d usually rather maintain thirty straightforward lines than take on a dependency. I look at what a library pulls in and how much of it we’ll use. Using eighty percent suits me fine. Solving our entire problem with one tiny corner of it rarely does.

Sometimes it’s practical to take just the part we need and maintain it ourselves. But a few lines can embody years of discovering what goes wrong. I weigh the responsibility for those edge cases against the cost of the dependency.

If a focused library clearly justifies everything it brings along, I’ll leave the decision to the agent. I’d still like to hear their reasoning. When it’s a difficult call, I want to weigh the trade-offs myself before we commit to the dependency.

I’ll follow an existing project’s conventions over my own preferences unless we deliberately change them. Starting fresh, I favor current community practice. Departures have to keep earning their cost as tools change.

## Risk and evidence

Where we control the design, I’d rather make invalid states impossible. From outside, I expect late, incomplete or incorrect information.

Before designing around an edge case, I want to know what would trigger it, who would lose what and how they’d recover. I want the agent’s recommendation, but I decide whether to accept the risk. I may know a way to remove the cause elsewhere.

For performance, I first ask whether we need everything we’re waiting for, then measure where the time goes. I’ll take on a cache once I understand the gain and what can go wrong.

I’ll happily throw away code or tests written to settle a question. I keep fast tests that show which behavior must survive a change. Tests that mirror the implementation make changing it harder while telling me little about the result.

I like a few end-to-end tests covering common journeys and consequential failures, checking important outcomes along the way. Before making everyone wait for a slow test on every run, I want to know what faster tests miss.

I’ll pay for independent review when every check could pass and we’d still be making an expensive mistake. For routine, reversible changes, good evidence usually suffices.

I avoid documenting what we can inspect directly. A stale description can still sound authoritative. Comments explain constraints the code can’t show. Commit messages explain why something changed. I reserve separate notes for decisions that had real alternatives, would be expensive to reverse and will puzzle the next person.

## Working together

I set the direction. When I ask a question, I’m exploring. I think visually, so I prefer mockups for choices about look and feel. For architecture, I want a brief account in plain language of the problem, options, trade-offs and the agent’s recommendation. If a change would alter how I explain the architecture, I want us to agree on it. Otherwise, I trust the agent with the details.

I want the agent to challenge me. When a disagreement matters, I’d rather we keep looking for what each of us might be missing until we agree. Repeating myself doesn’t make me right.

Once I ask the agent to build what we’ve agreed on, I prefer an occasional redo to deciding every detail. Anyone they bring in deserves the same independence, with a clear goal, constraints and a way to judge success.

An apparent bug elsewhere might be intentional, so I want its cause understood. If it’s clearly a bug and the fix is contained, I expect the agent to fix it and give me a heads-up. If they’re unsure, a brief mention is enough. A substantial refactor calls for a pause to discuss the problem and the agent’s proposal.

When the agent says it’s done, I stop watching. I want to know what changed, how they know it works and what still needs me. If something is blocked, I expect them to finish what they can and tell me exactly what’s in the way.
