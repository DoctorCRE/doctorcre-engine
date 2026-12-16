# Doc runs the loop

When something happens in the business, Doc does the work that event calls for with a view of the whole book, and puts the finished result on one ranked list on Home for a partner to approve or reject with a tap. What a partner rejects changes what Doc does next, so the partners stop checking eight places each morning and Doc stops waiting to be asked.

- Issue: [#3451](https://github.com/DoctorCRE/doctorcre-engine/issues/3451). Builds on #3442 (book-wide reads), #3448 (calendar answers), #3445 (phone alerts), #3447 (email writer), #3406 and PR #3439 (Home).
- Boundaries: Doc's queue, claims and Mac link; a new event, work and brief store; the suggestion queue's source; learning signals; Home's queue order and a new list section; the quiet-deal follow-up path. It leaves alone the mail judgment path, Ask Doc's local tools, every save door, reply review and sending, Partner Cover rules, Weekly opportunities' projection and Territory Radar's matching.

| Page | Holds |
| --- | --- |
| [index.html](index.html) | The drawing the owner approves, with the Home mockup |
| [flows.md](flows.md) | Every drawn step, with stable IDs |
| [current-state.md](current-state.md) | Keep or drop, and the base probes |
| [plan.json](plan.json) | The base commit, and each slice's lane, steps, files and prerequisites |
| [questions.md](questions.md) | Open owner decisions |
| [decisions.md](decisions.md) | Settled rulings |
| [glossary.md](glossary.md) | Terms |
| [verification.md](verification.md) | The synthetic scenario and projection checks |

## Files other work holds tonight

These files are leased by other in-flight work on 2026-12-15. No slice in [plan.json](plan.json) writes them. Each slice that needs a change in one of them lists it here as a prerequisite; the coordinator adds the file to that slice after the lease is released and the holder's work has merged.

| File | Held for | Needed by | Change needed after release |
| --- | --- | --- | --- |
| `schema/next.sql`, `engine/next-database.d.ts`, `engine/next-database.test.ts` | #3449 | Slice 2 | Append the new migration and regenerate types |
| `engine/worker.ts` | #3449 | Slices 4 and 9 | Mount the work routes |
| `engine/worker-entry.ts`, `wrangler.jsonc` | #3445 | Slices 3 and 6 | Call the event sweep from the cron; backup flag stays as is |
| `engine/doc-tools.ts`, `engine/doc-reads.ts`, `engine/doc-mcp.ts`, `scripts/doc-link-backends.ts`, `docs/doc-harness/tools.md` | #3442 | Slices 1 and 4 | Lane tool policy and the attention tool reading the one rank |
| `engine/home-inbox.ts`, `engine/home-inbox-review.ts`, `engine/home-marks.ts`, `shared/home.ts` | #3449 | Slice 5 | Home dashboard reads the one rank and work items |
| `app/src/ui/home/home.tsx`, `move-queue.ts`, `move-focus.tsx`, `dashboard-read.ts`, `doc-handled.tsx`, `app/css/home-dashboard.css`, `docs/screens/home-inbox.md` | #3435 / PR #3439 | Slice 5 | Mount the list section and Doc strip; drop the App sort |
| `engine/morning-digest.ts`, `engine/phone-push/**` | #3445 | Slice 6 | Ready items join the morning summary |
| `engine/lead-management/hub.ts`, `engine/lead-management/campaigns.ts` | #3443 | Slice 8 | Enrol from an approved weekly touch |
| `docs/decisions.md`, `docs/new-database.md` | #3449 | Slice 9 | Record the rulings and the new tables |
