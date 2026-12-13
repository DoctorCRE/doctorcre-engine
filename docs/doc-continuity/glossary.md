# Glossary

| Term                  | Meaning                                                                                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AppThread             | The canonical `next.doc_conversation`, its own `doc_turn` rows, and the visible prefix inherited on a branch. Its history lives in Postgres.                                                   |
| Branch prefix         | The inherited turns before the exclusive edit anchor, resolved using `branchHistory` in `engine/doc-history.ts`. A turn's UUID and position identify its place relative to a candidate cursor. |
| Claim                 | An owner-scoped, expiring lease to run one queued turn. The Mac uses its Doc Link credential and the current `Doc-Claim-Id` for claim tools.                                                   |
| Current-claim source  | A citation key backed by a successful read in the active claim's `sources` map. Search-only cards and native memory are not citation keys.                                                     |
| Delta                 | Authorized answered turn pairs strictly after the native cursor and before the current turn, sent in branch order.                                                                             |
| Doc Link              | The partner's paired Mac runner. `doc_link` holds pairing and readiness information. `doc_link_provider` holds per-provider readiness and catalog data.                                        |
| Gate 0                | The validation rule that requires a current read for answers whose context or stale references require fresh evidence.                                                                         |
| Layer 4 working state | The bounded `doc_turn.working_state` snapshot frozen at an accepted answer. Its four groups carry structured continuity without raw source text.                                               |
| Live RLS              | PostgreSQL row-level security evaluated under the current partner. Email also requires current membership in `email_mailbox` for that exact message.                                           |
| Native session        | A resumable Claude Code session or Codex thread on the paired Mac, identified by its CLI event.                                                                                                |
| Observed sources      | The cumulative IDs of source content the native session has seen, including input history and tool results. These references are private and used to decide whether that session can resume.   |
| Prompt boundary       | The deployed prompt and tool-contract version the Link and engine check before invoking a native session.                                                                                      |
| ProviderThread        | The proposed `next.doc_provider_thread` row scoped to a provider and AppThread. It records the native session pointer, last accepted turn, prompt boundary, source inventory, and expiry.      |
| Safe history          | Model-facing canonical history projected under current access. An unverified or revoked turn can cut off the later portion of the history.                                                     |
| Stale refs            | Authorized refs needing current evidence because a source changed, expired, retired, or lacks a current revision proof. Stored in the active claim, never used as citation keys.               |
| TTL                   | Time to live for the native pointer. The engine compares its expiry with the claim clock. It is separate from the turn's claim lease.                                                          |
| Worker backup         | The existing prepaid Anthropic Messages runner. It shares the canonical history and claim validation and has no native session resume API.                                                     |
