# Glossary

| Term                          | Meaning                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Partner                       | Signed-in account partner. The current session identifies the actor.                                                                                        |
| Immediate Interrupt           | Tier 1, an urgent visible decision or signal that may push under the partner's preferences.                                                                 |
| Sweep                         | A scheduled release for one partner's eligible held work. Its identity is the partner and the normalized scheduled instant.                                 |
| Morning Sweep                 | First applicable release for queued quiet-hours Doc events. One grouped attention push may represent all eligible events in that window.                    |
| Morning summary               | Existing optional #1825 phone view of the day, with distinct preferences and delivery cutoff.                                                               |
| Quiet activity                | Tier 3, authorized record history available on demand and omitted from attention pushes and badge counts.                                                   |
| Quiet hours                   | Partner's configured local interval in which opted-in push delivery waits. Its end is exclusive.                                                            |
| `user_preference.sweep_times` | Proposed ordered array of wall-clock sweep times for one partner.                                                                                           |
| `home_update.held_until`      | Existing instant before which a materialized Home update is unavailable.                                                                                    |
| `doc_skill_push_event`        | Existing partner and event key with a delivery reservation and a link to the source Home update.                                                            |
| Reservation                   | Committed claim of one external send. Repeated delivery ticks honor the same claim.                                                                         |
| Ball-holder                   | The one partner currently responsible for a particular actionable proposal. Stored in the proposed `proposal.ball_user_id`.                                 |
| Proposal-backed ask           | Handoff ask attached by `partner_ask.proposal_id`. Its recipient is the new holder at that handoff.                                                         |
| Settlement                    | A proposal leaves pending. Dismissed is a decline. Superseded and withdrawn also leave the queue.                                                           |
| Cover                         | Signed-in partner sees selected information for the other partner's Home. A separate ordinary action is required to take their step.                        |
| Visit baseline                | Exact eligible record snapshot at the first visible visit. It establishes where future changes start, with zero backlog rows in the response.               |
| Visit receipt                 | Opaque response string binding partner, record and represented authorized changes. The app returns it with a save key.                                      |
| `record_seen`                 | Landed per-partner and per-record visit metadata, including baseline time and compatibility watermark.                                                      |
| `record_seen_change`          | Landed set of acknowledged native or imported identities for that partner and record.                                                                       |
| Compatibility watermark       | Monotonic numeric metadata returned through the existing visit wire fields. Only exact seen identities exclude changes from a later visit.                  |
| Source fence                  | Existing read/save policy for the underlying record or message. Email visibility requires current mailbox membership where the source contract requires it. |
| LiveChannel                   | The Decision 222 transport for content-free invalidation after commits, with its own delivery sequence.                                                     |
