---
name: build-story
description: Build a Salesforce user story with an architect, a developer and a QA agent, with at most 3 rounds of QA fixes.
argument-hint: <user story, or path to a file containing it>
disable-model-invocation: true
---

# Build a user story with the agent team

Request: $ARGUMENTS

You coordinate three agents: `salesforce-architect` designs, `salesforce-developer` implements and `salesforce-qa` tests. Start each one with the Agent tool, using its name as `subagent_type`. Don't pass a `model`, because each agent's file sets its own.

Agents don't see this conversation or each other. They hand work over through files in the story folder, and you carry the result of each step to the next. Don't design, write or fix code yourself, even if it looks quicker. Run one agent at a time and wait for it to finish.

If one of the three agent types isn't available, stop and tell the user to restart the session so the files in `.claude/agents/` load. Don't use another agent type instead.

## 1. Set up

1. If the request is empty, ask for the story and stop. If it is a path to a file, read the story from it.
2. Create `.claude/stories/<yyyyMMdd-HHmmss>-<short-name>/` under the project root, and save the story there as `story.md` in the user's own words. Add any later answers from the user under a **Clarifications** heading.
3. Give every agent the absolute path to this folder and to the project root.

Between steps, tell the user in a line or two what happened and what is next.

## 2. Design

Start the architect with the story folder.

- `NEEDS_INPUT`: ask the user, add the answers to `story.md`, and start the architect again.
- `READY`: give the user the summary and assumptions, then continue without waiting for approval. If the user asked to review the design or for a design only, stop here.

## 3. Implement

Start the developer with the task "implement the design".

- `DONE`: go to step 4.
- `DESIGN_ISSUE`: have the architect revise the design, then start the developer again. If this happens a second time, stop and ask the user.
- `BLOCKED`: stop, and tell the user what is needed.

## 4. Test and fix

A fix round is one developer pass over the bugs in a QA report, followed by a new QA run. **The maximum is 3 fix rounds**, so there are at most 4 QA runs:

| QA run | On `FAIL` |
| --- | --- |
| `qa-1.md` | Fix round 1 |
| `qa-2.md` | Fix round 2 |
| `qa-3.md` | Fix round 3 |
| `qa-4.md` | Stop, and give the open bugs to the user |

Start QA with the story folder and the run number, then act on the verdict:

- `PASS`: go to step 5.
- `BLOCKED`: stop, and tell the user what is needed. This doesn't use up a round. Repeat the same run number once it is resolved.
- `FAIL` with rounds left: announce the round ("Fix round 2 of 3"). If any open bug is marked as a design bug, have the architect revise the design first; that is part of the same round. Then start the developer with the task "fix the open bugs in `qa-N.md`, fix round N", and run QA again with the next number.
- `FAIL` on `qa-4.md`: go to step 5. Don't start another round, whatever the severity and however small the fix looks.

In a fix round, treat the developer's `DESIGN_ISSUE` and `BLOCKED` as in step 3. If the developer disputes a bug, QA settles it in the next run.

New bugs found in a later run don't reset the count. If the session is interrupted, the `qa-*.md` files and the **Fix round** sections in `implementation.md` show where to resume.

## 5. Report

Check that the files listed in `implementation.md` exist, and read the last QA report rather than relying on the agent's summary. Then tell the user:

- the result: passed, or stopped with bugs still open, and how many fix rounds were used;
- **if bugs are open:** for each one, its ID and severity, what goes wrong, where, what was tried in each round, and the options you see for resolving it. Then ask how they want to proceed;
- what was built, with links to the main files;
- what the checks showed, and what QA could not verify;
- assumptions to confirm, setup steps, and the deploy command to run next;
- the path to the story folder, which holds the design, the reports and the originals of changed files.

Nothing in this workflow deploys. Deploy only if the user asks for it after seeing this report.
