# Verification

`tw check-gate1 docs/lead-management-batch2 --at <drawing commit>` checks this folder. Its `GATE1 PASS` line goes in the Gate 1 packet and in every dispatch brief, not in this folder.

## Synthetic scenario

One run on a synthetic database seeded from the Batch 1 scenario: 15 reservoir candidates (6 Dental/Optometry Associates with emails, 3 no-email Lease Renewals, 2 Practice Owners, 2 Relocating Doctors, 1 DNC match, 1 invalid email) plus partners Joe and Dell. Fixtures are made up and use `example.test`, NPIs from the CMS test range, and fictional Sunbiz document numbers. No network: every collector gets a stub fetcher or a stub SFTP client.

| Checkpoint | Step | Expected |
| --- | --- | --- |
| Migration applies on the Batch 1 state and again as a no-op | LM-2 | Six generated columns exist and are filled for all 15 rows. `sunbiz-fl-daily` and `practice-website` exist. PECOS and FL DOH are enabled. Two duplicate drafts for one email collapse to one, and the other is `stopped_manual` / `draft_superseded`. |
| Categories and candidates match Batch 1 | LM-15 | Tile counts and the Dental filter equal the Batch 1 expected counts. The Batch 1 classifier fixtures give the same play, vertical and channel from the SQL functions. |
| PECOS: two releases (previous 3 FL rows, newest 5 FL rows plus 1 AL row outside the territory) | LM-3, LM-6 | 2 new candidates (1 `associate`, 1 `startup`). The AL row is dropped. 1 reassignment signal attaches to an existing NPI candidate with no duplicate. A rerun of the same release posts nothing (`no_new_release`). |
| PECOS first run with no previous release | LM-3, LM-6 | 0 new candidates. Signals attach to known NPIs. The receipt counts `items_unmatched`. |
| Sunbiz: fixed-width file with 6 records | LM-4 | Kept: `GULF COAST DENTAL PLLC` (32502) and `SMITH DDS PA` (32541). Dropped: `SMITH LAW PLLC` (no healthcare word), an Orlando clinic (ZIP 328), an inactive filing, and a Mobile AL clinic. A missing Saturday file is skipped. A host-key mismatch posts nothing. |
| FL DOH: TSV upload and CSV CLI of the same 8 rows | LM-5 | Both keep the same 3 rows: 2 new Panhandle dentists → `associate`, 1 office registration → `startup`. They give the same `source_key`s, `read: 8, kept: 3, skipped: 5`. A 9 MiB upload refuses `413`. |
| One CoStar file through CLI and upload | LM-14 | Byte-identical items and `source_key`s. A row with an unreadable lease date is skipped and counted, not refused. |
| NPPES ZIP with an endpoint file | LM-7 | A provider with `https://www.smithdental.example.test` gets `website_url`. A Direct address only sets `direct_address_present`. |
| Website check against stub pages | LM-8 | Homepage `mailto:drsmith@smithdental.example.test` is saved and the candidate becomes `email`. `info@` is dropped. A stub resolving to `10.0.0.5` is refused before connecting. A `403` challenge page is skipped with `challenge`. A no-email result writes a signal so the next day skips it. |
| Paid verifier upgrade | LM-9 | With a stub paid verifier, the enrolled `mx_ok` recipient is rechecked. `invalid` stops the active enrollment (`email_invalid`) and cancels its sends. Sources shows `provider: "millionverifier"` and no key. |
| Holds | LM-16 | Joe drafts candidate #2. Dell's preview excludes it as `held_by_partner` (Joe). Joe's second preview supersedes his first draft, and approving the first batch refuses `batch_superseded`. A Dell draft aged 25 hours is retired when Joe enrolls. |
| Send-window race | LM-13 | Bounce NDR arrives while Touch 1 is still `queued`: the send becomes `bounced`, and its later sent receipt answers `status: "bounced"`. A second in-flight bounce trips the breaker. A reply lands 40 s before the receipt: the enrollment stops, Touch 2 is cancelled, and Touch 1's receipt saves `sent`. A reply saved through ordinary capture just before the receipt is caught by the receipt's look-back. |
| Scorecard | LM-11 | Dental/Opto sequence: Touch 1 sent 6, bounced 1. Touch 2 replied 1, positive 1, promoted 1, deals opened 1 after a synthetic deal is opened with the promoted party. The County breakdown lists Escambia. |
| Home warm reply | LM-12, LM-21 | Joe's v6 dashboard lists the promoted replier with `open_url` `/leads/<party id>`. After Joe logs a call note, it is gone. Dell's dashboard never lists it. |
| Ask Doc | LM-10 | `search_lead_reservoir({ play: "associate", vertical: "dental", county: "Escambia" })` returns the right `total`, at most 25 rows with `/leads/` links, and no email or phone values. No rows change. |

## Projection on the integrated head

| Assertion | Step | How it is checked |
| --- | --- | --- |
| `leadRadarItemSchema` accepts `match_only`. `leadRadarEnrichSchema`, `leadCampaignScorecardSchema` and `leadProfileV2Schema` parse the scenario payloads. | LM-1 | `engine/lead-management/shared-parsers.test.ts`, `routes.test.ts` |
| Generated columns, held indexes and the source rows exist with the drawn names. The JSON segment and vertical indexes are gone. | LM-2 | `engine/lead-management/schema.test.ts` |
| Categories and candidates are answered without the 250-row JS scan, with unchanged response shapes | LM-15 | `engine/lead-management/hub.test.ts` |
| `GET /profile/:id` stays `lead-profile.v1`. `?contract=lead-profile.v2` adds `enrolled_by`. | LM-16 | `engine/lead-management/routes.test.ts`, App `lead-management.test.ts` |
| `home-inbox.v6` carries `warm_replies` and the preceding App parser still accepts the answer | LM-12, LM-21 | `engine/home-inbox.test.ts`, `app/src/ui/home/warm-replies.test.ts` |
| Studio collectors make no network or disk writes in tests | LM-3, LM-4, LM-7, LM-8 | `studio/lead-radar/batch2-collectors.test.ts` through `engine/lead-management/studio-collector.test.ts` |
| Whole batch | all | `npm run check`, then `uv run --with pypdf --with websockets==16.0 python3 -B -m unittest discover -s studio/mail/tests -v` (no Python change is drawn, so this only confirms the outbox untouched) |
