# Mac call capture adapter

The local recorder owns audio, consent, transcription, and extraction. This adapter publishes its finished report and checks Outlook approval. It uses the [Engine capture contract](../../docs/new-database.md#native-deal-call-capture).

Set `DOCTORCRE_ENGINE_ORIGIN`, `DOCTORCRE_JOBS_CLIENT_ID`, `DOCTORCRE_JOBS_CLIENT_SECRET` and `DOCTORCRE_CALL_PARTNER` for the recorder's own Jobs Access identity. Set `DOCTORCRE_OUTLOOK_DRAFT_EXECUTABLE` to the local create-only Outlook command. It accepts `to`, `subject` and `body` as JSON on stdin and exits successfully only once the draft is saved.

At cutover, run `adapter.py claim <session-dir>` once the recorder saves the deal context. Pass the recording's original `started_at` and the `deal_ids` from that context as JSON on stdin. Run `adapter.py publish <session-dir>` with the same inputs once extraction writes `post-call-report.json`. Keep the private report and `engine-capture.json` in the recording directory. The latter holds the Engine source UUID, the claim and the draft receipts.

Keep the companion bound to loopback. Preserve its exact browser-origin allowlist and required Call Mode header. Resolve the requested local session name inside the configured recordings directory before running the adapter.

| Companion request                              | Adapter command                                                                              |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET /api/post-call?session={session}`         | `adapter.py report <session-dir>`                                                            |
| `POST /api/post-call/sync`                     | Replay `adapter.py publish <session-dir>` with the original context, then read the report    |
| `POST /api/post-call/drafts/{draft_id}/create` | `adapter.py create-draft <session-dir>` with `draft_id` and `approved_content_hash` on stdin |

For pending legacy reports, keep the exact deal and match each saved recipient to the recorded roster before changing writers. When a saved item has only a P-ref, map it through that deal's one matching context entry to the Engine party UUID and verify its address. Leave ambiguous items with the old writer for reconciliation. Drain existing draft intents before switching. A native draft with a lost creation receipt needs an Outlook check before another attempt.

Run the adapter's fixture tests with `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/call-capture -v`.
