# Native Mac call companion

The recorder owns consent, audio, transcription, and extraction. The native companion claims the recording, files its extracted report through the [Engine capture contract](../../docs/new-database.md#native-deal-call-capture), and checks approval before creating an Outlook draft.
Before Start, confirm that every participant agreed to recording and a recap. The companion records that confirmation for the returned session only. Uploading candidates and filing the report require confirmation. A legacy recording without it stays local. Use manual notes for permitted follow-up. Update the App, companion and Engine together.

At cutover, run `python3 companion.py <recordings-dir>` on the recorder's Mac. It binds to `127.0.0.1:4682` and accepts the App origins listed in `companion.py`. Point `--recorder-port` at the local recorder control listener on a separate loopback port. The companion sends only state, start, and stop requests to that listener. Configure the local extraction process to stop after writing its report, and disable the legacy capture publisher for the recordings handed to this companion.

Set `DOCTORCRE_ENGINE_ORIGIN`, `DOCTORCRE_JOBS_CLIENT_ID`, `DOCTORCRE_JOBS_CLIENT_SECRET`, and `DOCTORCRE_CALL_PARTNER` to the device's Jobs Access identity. Set `DOCTORCRE_OUTLOOK_DRAFT_EXECUTABLE` to the local create-only Outlook command. It takes `to`, `subject`, and `body` as JSON on stdin and exits successfully once Outlook saves the draft.

| App request                                         | Companion action                                                                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/engine-capture/context`                  | Save the recorded context and claim its exact deals through Jobs Access. When status reports `claim_pending`, submit just `session` to retry the saved scope. |
| `GET /api/engine-capture/status?session={session}`  | Read the status, the source UUID of a confirmed claim, or whether a saved claim still needs a retry. The response carries no report or draft text.            |
| `POST /api/engine-capture/sync`                     | Check the Engine's recording grant, finish filing when an extracted report is available, and return the authorized review.                                    |
| `POST /api/engine-capture/drafts/{draft_id}/create` | Check the recording grant and the Engine's approval for the exact deal, recipient, address, and content hash before asking Outlook to save the draft.         |

To finish a recording without an App tab, call `python3 companion.py <recordings-dir> --publish <session>` after extraction has written `post-call-report.json`. It uses the same claim and filing path as sync. Keep the private report and `engine-capture.json` in the recording directory. The latter holds the source UUID, claim, and receipts. The adapter files every explicit deal in the report, including a deal with no write candidate.

Reconcile pending legacy drafts against the recorded deal roster before changing writers. For a recipient saved only as a P-ref, map the reference to the one matching Engine party UUID on that deal and verify its address. Keep ambiguous drafts with the legacy writer until reconciliation. A native draft with a lost creation receipt needs an Outlook check before another attempt.

Wave 3 owns removing the shared App Worker proxy and legacy capture callers. The native routes above reach the Mac directly.

Run the fixture tests with `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/call-capture -v`.
