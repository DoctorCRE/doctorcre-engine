# Lanes

- **Drawing.** This folder at the drawing commit recorded in the Gate 1 packet. Brief: [README](README.md). Plan index: [foreman-plan.yaml](foreman-plan.yaml).
- **Human Gate 1 approval.** Blank until the owner approves the drawing commit, the keep-or-drop table and the runner. No builder starts while blank.
- **Base.** `af2290ab15e3dc30acda5e54b1eabacdacb3e5c5`. 61 of 61 source probes pass. 3 of 3 negative controls fail as expected ([results](verification.md#gate-1-results)).
- **Agent cap.** Three builders at once, one per lane. W2-B starts on its lane after W2-A finishes.
- **Integration.** One batch branch combining the three lanes, then `npm run check` as the repository check and the Studio unit tests.

## Why three lanes

Every new refusal code is typed in `engine/answer.ts`, and both W2-A and W2-B add codes, so they share one lane and run in order. Every schema change edits `schema/next.sql`, the grants test and the database docs, so all Wave 2 schema work sits in W2-C on its own lane. The Studio adapters touch only Python and the invoice capture door, so they get the third lane. No file appears in two lanes.

## Lanes

| Lane                  | Starts from | Slices in order | Exclusive write files                                                                                                              |
| --------------------- | ----------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `lane-mail-and-lease` | The base    | W2-A, then W2-B | Every file listed for W2-A and W2-B in [slices](slices.md), including the only edits to `engine/answer.ts` and `engine/worker.ts`. |
| `lane-records`        | The base    | W2-C            | Every file listed for W2-C, including the only edits to `schema/next.sql`, `engine/next-database.test.ts` and `docs/database/**`.  |
| `lane-studio-capture` | The base    | W2-D            | Every file listed for W2-D, including the only edits to `studio/mail/**` and `engine/invoice-evidence.ts`.                         |

## Serialized shared files

| File               | Owner                 | Order                                                                                 |
| ------------------ | --------------------- | ------------------------------------------------------------------------------------- |
| `engine/answer.ts` | `lane-mail-and-lease` | W2-A adds `link_conflict` and `object_mismatch`. W2-B adds its lease codes and verbs. |

## Cross-lane contracts

The lanes meet only at drawn HTTP and SQL contracts, so each lane builds and tests against the drawing.

| Producer | Consumer | Contract that must match at integration                                                                                                                            |
| -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| W2-A     | W2-D     | `POST /jobs/attachments` without `deal_id`: `201 { status: "filed", document_id, existing }`, `202 { status: "waiting_for_link" }` and the drawn refusals (DC-14). |
| W2-B     | W2-D     | `POST /jobs/deals/:deal/documents/:document/extractions` body and `201 { extraction_id, existing, candidate }` (DC-15).                                            |
| W2-C     | W2-D     | `occurrences` in `PUT /jobs/calendar/agenda` (DC-18).                                                                                                              |
| W2-C     | W2-B     | `propose_critical_dates(deal)` keeps its signature. W2-B's save calls it. Commencement rows appear once W2-C is merged.                                            |
| W2-D     | Engine   | `GET /jobs/invoice-emails/senders` returns `{ senders: string[] }` (DC-20).                                                                                        |

## Integration order

1. Start the batch branch at W2-B's head, which contains W2-A.
2. Merge W2-C's head, then W2-D's head. The lanes share no file, so a textual conflict means a lane wrote outside its list. Stop and report it.
3. Run `npm run check`, `python3 -m unittest discover -s studio/mail/tests`, the base projection, the integrated-head projection in [verification](verification.md) and the Foreman replay on the combined head.
