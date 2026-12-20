# Verification

Gate 1 verifies the pinned source projection and this drawing ([current-state.md](current-state.md), results in [README](README.md#gate-1-proof)). Everything below applies to the build. Hermetic checks use disposable PostgreSQL loaded by `scripts/test-database.ts`, an in-process Turnstile verifier, a fake mail sender, an R2 stand-in and a frozen clock. Staging checks use synthetic records only. No test reads production data.

## Synthetic fixture

| Fixture  | Contents                                                                                                                                                                                                                                                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deals    | Deal A "New clinic · North market" (open), deal B "Second office · East market" (open), deal C (closed 30 days ago), deal D (closed 120 days ago).                                                                                                                                                              |
| Contacts | Contact A (`contact-a@example.test`) enrolled on A and C. Contact B (`contact-b@example.test`) enrolled on A. Contact C enrolled on B only. A shared mailbox `office@example.test` linked to two parties, enrolled for one. An unrelated party at the same company as contact A, never enrolled.                |
| Partners | Partner P owns deals A and B with a push device and quiet hours 21:00–07:00. Partner Q co-owns deal A.                                                                                                                                                                                                          |
| Records  | On deal A: a next step, two critical dates, one private and one released document version, a released Client Copy revision, two released properties and one private one, a tour plan with two stops and an internal note, a released website revision with two approved photos, one file request for contact A. |
| Files    | Synthetic PDF (1 page), JPEG, PNG, a 26 MiB PDF, an encrypted PDF, an SVG, an HTML file renamed `.pdf`, a PNG with a JPEG extension.                                                                                                                                                                            |

## Hermetic database and RLS checks (CP1)

| ID      | Check                                                                                                        | Expected                                                                                                                                            |
| ------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| V-DB-01 | Every `portal_*` table in `pg_class`                                                                         | `relrowsecurity` and `relforcerowsecurity` both true.                                                                                               |
| V-DB-02 | `engine_client_portal` role attributes and memberships                                                       | Login, NOBYPASSRLS, not superuser, member of exactly `client_portal` and `client_portal_preview`. Adding `engine` membership makes the guard raise. |
| V-DB-03 | As `client_portal` with `portal.session` unset, empty, or a revoked session, `select * from` each projection | Zero rows each.                                                                                                                                     |
| V-DB-04 | Contact C session, select every projection with no filter                                                    | Only deal B rows. Zero rows for deals A, C, D.                                                                                                      |
| V-DB-05 | Contact A session, select canonical `deal`, `document`, `activity`, `tour_plan`                              | Permission denied.                                                                                                                                  |
| V-DB-06 | Contact B session reads uploads on deal A                                                                    | Zero rows of contact A's upload until a partner releases its accepted document.                                                                     |
| V-DB-07 | Contact A inserts a reaction or message with another party ID                                                | Rejected by `with check`.                                                                                                                           |
| V-DB-08 | Preview role inserts, updates or deletes any portal table                                                    | Permission denied.                                                                                                                                  |
| V-DB-09 | One pooled connection runs a contact A transaction, rolls back, then a contact C transaction                 | Contact C sees only deal B rows.                                                                                                                    |
| V-DB-10 | Withdraw a release, read in the same session                                                                 | The item, its count and its file are gone.                                                                                                          |
| V-DB-11 | Contact A on deal C (closed 30 days) and deal D (closed 120 days)                                            | C readable and writes refused. D zero rows.                                                                                                         |
| V-DB-12 | Each definer function after revoking the caller's enrollment                                                 | Refuses with no row written.                                                                                                                        |

## Sign-in, Turnstile and scanner checks (CP2)

| ID      | Check                                                                                             | Expected                                                             |
| ------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| V-AU-01 | Siteverify returns success with a wrong hostname, wrong action, wrong cdata, or `success = false` | `422 challenge_failed`, no lookup, no mail.                          |
| V-AU-02 | Two parallel requests with the same valid token                                                   | One mail sent.                                                       |
| V-AU-03 | Four requests for one address in 15 minutes                                                       | Three mails. The fourth gets the same accepted response and no mail. |
| V-AU-04 | Enrolled, unknown, shared-mailbox-unchosen and revoked addresses                                  | Byte-identical response body and status.                             |
| V-AU-05 | Scanner-style GET and HEAD on the link five times, then the person confirms                       | Link still works once.                                               |
| V-AU-06 | `POST /confirm` with no Origin, `Origin: null`, or the App origin                                 | `403 origin_refused`.                                                |
| V-AU-07 | Two browsers confirm the same link                                                                | One session. The other gets `410 link_expired`.                      |
| V-AU-08 | Confirm at 15 minutes and 1 second                                                                | `410 link_expired`.                                                  |
| V-AU-09 | Revoke the email between issue and confirm                                                        | `410 link_expired`.                                                  |
| V-AU-10 | Session idle 12 hours, or 7 days old                                                              | Signed out to the sign-in page.                                      |
| V-AU-11 | Portal host requests to `/api/engine/deals`, `/mcp`, `/api/auth/*`, Doc Link and intake paths     | Neutral not-found. Partner cookies never forwarded.                  |
| V-AU-12 | Logs, traces and rows after a full sign-in                                                        | No raw token, address or body appears.                               |

## Partner preview checks (CP3)

| ID      | Check                                                                                           | Expected                                                      |
| ------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| V-PV-01 | Click "View as contact A" on deal A                                                             | Preview tab on deal A with the banner. No Turnstile or email. |
| V-PV-02 | Replay the exchange form, or post it after 61 seconds                                           | `410 link_expired`.                                           |
| V-PV-03 | Exchange with a missing or foreign Origin                                                       | `403 origin_refused`.                                         |
| V-PV-04 | Every portal POST in preview                                                                    | `403 preview_read_only`.                                      |
| V-PV-05 | Open every screen in preview, then read the client's unread, Home updates, Activity and notices | Unchanged.                                                    |
| V-PV-06 | Partner signs out of the App                                                                    | Next preview request shows "This preview ended".              |
| V-PV-07 | Real contact A session and a preview of contact B in one browser                                | Both work independently.                                      |

## Uploads, shortlist, tours, websites and messages

| ID      | Check                                                                                   | Expected                                                                                                |
| ------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| V-DC-01 | Upload the PDF, JPEG and PNG fixtures                                                   | Each reaches In review under `portal-quarantine/`.                                                      |
| V-DC-02 | 26 MiB declared, 26 MiB undeclared, encrypted PDF, SVG, renamed HTML, mismatched PNG    | `413` or `415`. No object remains.                                                                      |
| V-DC-03 | Revoke enrollment mid-stream                                                            | Finalize refused. Object removed.                                                                       |
| V-DC-04 | Accept, then retry the same accept                                                      | One `document` row.                                                                                     |
| V-TR-01 | Cost for 2,500 sq ft at $30 base and $8 op-ex                                           | $7,917 per month. Missing op-ex shows "Ask your broker".                                                |
| V-TR-02 | Partner edits a stop time and republishes while the client's tab shows the old revision | Confirm returns `409 stale_revision`. Screen shows "Tour changed — please confirm again".               |
| V-TR-03 | Published itinerary JSON                                                                | No internal tour note text.                                                                             |
| V-WS-01 | Render the released website revision                                                    | Structured content and approved photos only. No script element from content. CSP refuses inline script. |
| V-WS-02 | Old link for a migrated synthetic slug, its asset path, and an unmigrated slug          | `303` to the portal deep link, neutral page, pass-through.                                              |
| V-MS-01 | Client sends a message twice with one key                                               | One message, one Activity row, one Home update per owning partner, one push per device.                 |
| V-MS-02 | Force a failure after insert and before commit                                          | No live notice, push or email.                                                                          |
| V-MS-03 | Partner Q in quiet hours                                                                | Push delivered after 07:00 with generic text.                                                           |
| V-MS-04 | Internal note on deal A                                                                 | Not in the portal thread, counts or notices.                                                            |

## Phone journeys

Run on iPhone Safari and Android Chrome at 390 px width, and desktop at 1280 px, in light and dark, with a throttled network and one interruption (switch apps, return).

1. Open the sign-in email on the phone, tap the link, tap Continue, and reach "Your next step" within 10 seconds.
2. Scan a two-page document to PDF in Files and upload it to "Requested from you". See "Uploaded — checking file", then "In review".
3. Tap Love on one property and Pass on another with a note, standing outside on cellular.
4. Confirm a tour, have the partner change a time, return to the tab and see "Tour changed — please confirm again".
5. Reply to a partner message. Check primary actions are at least 44 px, focus is visible, and status changes are announced by VoiceOver and TalkBack.

## Staging mail delivery

Send sign-in and message notices from the staging sender to controlled test mailboxes at Outlook.com, Gmail and one mailbox behind Safe Links. Check SPF, DKIM and DMARC pass, the From name reads the partner's name (or "Client Portal" on sign-in mail with no single partner), the subject is generic, Safe Links rewriting leaves the link usable, and the Outlook partner inbox and inbound MX are unchanged.

## Response projection assertions on the integrated head

- The deal home JSON has exactly the drawn fields: next step wording, due day, owner name, phase label, shared dates, updated day. No note, reason, evidence, link or checklist field.
- Document list items have release ID, label, version day, size and type only. No R2 key.
- Tour itinerary has revision, date, time zone and ordered stops with time, address, suite and client-safe note.
- Message items have ID, author display name, author kind, body and time.
- Every portal response carries `private, no-store` and `nosniff`.

## Synthetic walkthrough for Gate 2 and Gate 3

One scenario covers the important hand-offs: partner P enrolls contacts A and B on deal A, shares the next step, a date, a document and a property, requests a file from A, and publishes a tour and a website. Contact A signs in through a scanned link, reacts, uploads, confirms the tour and sends a message. Partner P previews contact B and confirms the upload is hidden from B, accepts the upload, edits the tour and replies. Contact A re-confirms. Partner P stops sharing the document and contact A's next read omits it. The final state is the expected trace's first row.
