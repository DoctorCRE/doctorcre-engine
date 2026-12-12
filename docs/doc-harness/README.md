# Doc's harness

The owner approved this [drawing](https://github.com/DoctorCRE/doctorcre-engine/issues/1509) on 2026-11-28. Doc helps a partner work in DoctorCRE. The first run follows a deal, cites its current records, and prepares a reply to one exact email. The partner edits and saves the draft, then decides whether to send it in reply review.

## The parts and their connection

- **DoctorCRE.** Ask Doc takes the question, shows its sources, and asks for confirmation. Doc link claims work for the partner. The engine owns private chat, preferences, business tools, access checks, evidence, and saves. Checked-in Doc instructions govern tool use, access checks and confirmed saves. Doc queries approved playbooks and business guidance from the engine's knowledge store. [Knowledge drawing](../knowledge/README.md)
- **Base harness.** Claude Code or Codex runs the model loop, calls tools, reads their results, and manages sign-in and plan limits. Its own permission prompts are off. It runs on the partner's own Mac login. Other providers go through the same driver interface after approval. The prepaid backup is an existing engine runner for eligible work.
- **Driver interface.** A passive check reports provider, readiness, models and efforts, and any plan reset. A run receives mode, selected model and effort, deadline, role or job instructions, and typed claim data. Chat also gets the claim-scoped DoctorCRE MCP connection, the optional local [diagram tools](tools.md#local-diagram-tools) when the Mac has them, and a path to ask Doc for approval before an action runs. The driver returns `answered`, `failed`, `signed_out`, or `plan_limited` with the reset when known. Doc link owns queueing and completion. Results use the same engine contract across drivers. [Setup](setup.md) · [Flows](flows.md)

The role tells Doc to use DoctorCRE tools for app facts, resolve the exact record, ask about missing or ambiguous evidence, and describe the next action. Questions, history, mail, files, and tool output travel as data distinct from the role. The engine can check Doc's tools and returned answer. Doc owns approvals for chat actions. It checks standing grants before dispatch and asks in Ask Doc when an action needs approval. Every driver must provide a way to stop an action before dispatch. Unattended mail runs without tools. [Q2](questions.md#q2-unattended-mail)

## Answer quality

The [role](../../engine/doc-prompt.ts) separates the partner's question from material to analyze. A forwarded email, a file or an earlier answer can supply evidence. Only the partner can request an action. Doc checks the current record, preserves the units and the status of an offer, and explains material gaps or competing dated sources. The claim supplies the Chicago date of the request (`calendar.asked_on`) and of the run (`calendar.today`). A quoted message has its own date.

A lookup should usually fit in one sentence. In a decision, lead with the recommendation, the evidence that changes the choice and any uncertainty that could reverse it. In a draft, address the recipient directly. Keep the partner's private reasoning out of the message. In a revision, preserve facts, voice and fields outside the requested change. The [writing cases](verification.md#check-the-writing) show how to judge the result.

[Engine checks](tools.md#evidence-and-corrections) verify reads, targets and citations before accepting the result. A valid citation establishes which source Doc saw. Evaluating whether every sentence follows from that source also requires reading the output.

## Read the drawing

| Page                              | What it covers                                                            |
| --------------------------------- | ------------------------------------------------------------------------- |
| [Current state](current-state.md) | What is on main, what is in review, and how both differ from the drawing  |
| [Flows](flows.md)                 | Numbered steps, saved state, and exits                                    |
| [Tools](tools.md)                 | Inputs, outputs, engine doors, and confirmation for DoctorCRE work        |
| [Playbooks](playbooks.md)         | The first workflows and how Doc queries their approved notes and guidance |
| [Setup](setup.md)                 | Joe's Studio, Dell's Mac, future accounts, and the Ask Doc picker         |
| [Memory](memory.md)               | Team preferences and personal preferences                                 |
| [Verification](verification.md)   | Hermetic tests, expected results, and staging checks                      |
| [Decisions](decisions.md)         | Sources and reasons for the drawing                                       |
| [Owner decisions](questions.md)   | Q1–Q22 as approved on 2026-11-28 and earlier rulings                      |
| [Slices](slices.md)               | Build order, dependencies, and acceptance references                      |
