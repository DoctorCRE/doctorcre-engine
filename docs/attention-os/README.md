# Partner Attention OS

Batch 2B gives each partner three ways to catch up. Urgent work interrupts, routine decisions arrive in scheduled sweeps, and ordinary changes wait on the exact record. Each actionable proposal has one partner responsible for moving it forward.

Open the [interactive blueprint](index.html) for the statecharts and the Gate 1 reconciliation. The comparison pin is engine `9a51a442b7fc895676c301cdf7a9059e506d3ed9` and the paired app reference is `c846c4366b35cbf6739510407d5b4fae131aab56`. The drawing branch starts at engine `cc872551618ea7e445d14d5a7e6be7288df8a475`, which also includes the optional morning phone summary. Both engine commits are documented in [Current state](current-state.md).

The engine decides tier, recipient, release, badge eligibility, delivery and authorized record history. The app presents those decisions on Home, Updates, the Deal overview and Settings through its signed-in engine proxy. Existing Home groups, Cover, Updates marks, notification preferences, proposal decisions and record visit doors remain the starting contracts. The drawing introduces no parallel inbox, visit store or mail access path.

Work builds on [Home #1750](https://github.com/DoctorCRE/doctorcre-engine/issues/1750), [Updates #1736](https://github.com/DoctorCRE/doctorcre-engine/issues/1736), [record visits #1723](https://github.com/DoctorCRE/doctorcre-engine/issues/1723), [visit engine PR #1816](https://github.com/DoctorCRE/doctorcre-engine/pull/1816), [critical dates PR #1815](https://github.com/DoctorCRE/doctorcre-engine/pull/1815) and [morning summary PR #1825](https://github.com/DoctorCRE/doctorcre-engine/pull/1825). The coordinator assigns Batch 2B implementation issue IDs before dispatch.

| Page                              | What it contains                                                |
| --------------------------------- | --------------------------------------------------------------- |
| [Flows](flows.md)                 | AO-1 through AO-12 with state, wire contracts and access checks |
| [Current state](current-state.md) | Keep-or-drop table, pinned source probes and mounted routes     |
| [Slices](slices.md)               | Engine and app ownership, dependencies and acceptance           |
| [Lanes](lanes.md)                 | Shared file ownership and integration order                     |
| [Questions](questions.md)         | Unsettled behavior with examples and proposed rulings           |
| [Decisions](decisions.md)         | Owner-settled brief and inherited decisions                     |
| [Glossary](glossary.md)           | Terms used in the contracts                                     |
| [Verification](verification.md)   | Gate 1 checks and the paired synthetic run                      |
| [Statecharts](views/)             | Mermaid sources and rendered SVGs                               |
