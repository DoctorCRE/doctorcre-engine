# The system

Read this page first. It names the parts, how they connect today and after the switch, who owns which records, and where every topic is written down. Detail lives in the files the last table points to; this page links to it and does not repeat it.

## The parts

| Part         | Where                                                                                         | What it does                                                                                                                                                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App          | The Cloudflare Worker in app/ at app.doctorcre.com                                            | Serves partner screens. Page sign-in, reads and saves use the Engine’s named PartnerApp entrypoint.                                                                                                                                |
| Engine       | The Cloudflare Worker in engine/                                                              | PartnerApp serves partner routes. The public Worker serves Doc Link, Own Claude at /mcp, /jobs and /intake. Jobs and intake have separate Access audiences.                                                                        |
| Doc          | [Ask Doc](screens/doc.md) in the app shell, backed by the engine                              | The planned chat keeps private conversations in the new database. Doc uses the partner's chosen plan on their Mac first. The [prepaid backup](new-database.md#doc-backup) can answer eligible turns. A partner confirms each save. |
| Doc link     | Each partner's Mac, started by `launchd`                                                      | Listens on the live channel, claims work over HTTPS, and runs Claude Code or Codex for the partner's Doc questions and engine jobs that need judgment.                                                                             |
| Live channel | Planned: the `LiveChannel` Durable Object in the engine Worker                                | Will push a notice of each committed save to open app tabs and Doc links, in place of their polling. [Live channel](live-channel.md)                                                                                               |
| New database | The `next` schema in the same Neon database: `schema/next.sql`, filled by `schema/copy-*.sql` | Every record once, with its rules in constraints. Specified in `docs/new-database.md`.                                                                                                                                             |
| Old database | The old tables in that database, snapshot in `schema/business.sql`                            | Today's records. The old system owns them.                                                                                                                                                                                         |
| Files        | Cloudflare R2 bucket `carr-documents`, engine binding `DEAL_DOCUMENTS`                        | File bytes. The new database keeps each file's name, type and key, never the bytes.                                                                                                                                                |
| Old system   | `DoctorCRE/carr-system`                                                                       | The legacy API and Studio programs remain available during the operational cutover. Use the deployed retirement checks before removing their routes, jobs or database access.                                                      |

The engine reads through its `DATABASE` binding and saves through `DATABASE_WRITER`. Production and staging each bind their own writer Hyperdrive in `wrangler.jsonc`. The production writer connects as `engine_business_writer`, separate from the reader login.

The staging reader and writer Hyperdrives point to the Neon rehearsal branch used for [practice sign-in](sign-in.md#serve-pages-and-partner-calls-through-the-app). Their bindings are in `env.staging` in `wrangler.jsonc`.

Which old program reads and writes what, with file and line: `docs/new-database.md` § "Who reads and writes the three features' records".

## Working in this repository

Install the Engine with `npm ci` and the App with `npm --prefix app ci`. The Engine uses root `engine/`, `schema/`, `scripts/` and `wrangler.jsonc`. App commands run in `app/` with its own package, configuration and lockfile. Engine response types and runtime schemas in `shared/` compile in both packages. The App artifact rebuilds its browser bundles from committed App and shared source.

Run `npm run check` with disposable PostgreSQL to check the Engine and run the quick App suite. Pull requests, merge groups and pushes to main report the same required `check`. The Engine lane runs on every change. Changes that can reach the App also run its committed artifact verification, browser shards, fixture journeys, regressions, native call-review journeys and performance measurements. The local Foreman check writes `out/junit.xml` and `app/out/junit.xml`.

App source came from a history-free export of `DoctorCRE/doctorcre-app`, pinned in [the import source file](../app/IMPORT-SOURCE.md). The public tree contains synthetic fixtures.

## Releasing the App and Engine

A successful main-push `check` triggers one deploy of the checked commit. GitHub Actions publishes Engine staging, App staging, Engine production, and App production in that order. Staging must pass before production changes. The workflow records each prior Worker version. It verifies the Engine through `/health` and the App through `/app-release`, `/status`, signed-out route checks, and production Chromium smoke. `/status` stays ungated for this check. Partners see the same read in Settings under App status, which **Status** in the account menu opens; it shows the build, environment, when the release was published and when it was checked.

The App Worker keeps retired addresses working: `/calls` and `/calls.html` go to Deals, old tour pages go to Deals (or a named deal's Tours tab), and `/deal-workflow` goes to Knowledge's Workflow playbook tab with its `deal`.

App production requires one active version at 100% whose source is the checked commit or an ancestor in this repository. The publisher reads the active version and source again after upload before promoting.

A failed App release restores that App Worker's prior version when the attempted version is active. A healthy Engine can stay live if it is compatible with the restored App. Durable Object migration failures require a forward fix. Foreman confirms production when both live version IDs match the verification of the merge commit or a descendant.

## How they connect

```text
partner ─▶ App ─▶ PartnerApp ─▶ next schema
Studio programs ─▶ Engine /jobs ─▶ next schema
client website ─▶ share Worker ─▶ Engine ClientWebsiteAccess ─▶ next schema
Doc Link and Own Claude ─▶ their authenticated public Engine routes
Engine ─▶ R2
```

The public Engine refuses browser partner API requests. App sign-in and its same-origin API use [the partner session](sign-in.md). Installed clients use the named or public entrypoint documented for their role. The old comparison relay is closed. The Access-protected Engine comparison remains available.

With [Own Claude](sign-in.md#connect-claude-through-the-app-origin) configured, Claude calls the engine's public HTTPS `/mcp` resource. The app origin serves OAuth and consent through the named `PartnerApp` binding. The uncached auth Hyperdrive holds connector grants alongside Google-backed browser sessions. The engine checks the live grant, audience, scope, and partner eligibility for each MCP call.

Outlook stays the source of mail and calendar. Which mail the database keeps, and how older mail without a Message-ID is matched: `docs/new-database.md` § "Activity, emails and next steps" and § "Copying today's emails". The agenda is one snapshot per partner, replaced whole (§ "25. Calendar agenda, review dismissals and meeting confirmations").

Mail capture queues a summary for each new mailbox copy of an unsummarized email, except lead notices. The mailbox partner's Doc link can supply the summary and an action title for Home, with [prepaid backup](new-database.md#doc-backup) for eligible jobs. Enqueueing starts once the judgment queue and [summary enqueue migration](../schema/add-queue-email-summary.sql) are installed. An email stored without its message and earlier text split also gets one split job, run only on the partner's own Mac ([Split by judgment](new-database.md#split-by-judgment)). [Mail judgment jobs](new-database.md#mail-judgment-jobs)

## When mail, calendar, and Doc last ran

`GET /api/engine/job-runs` returns `{ jobs: [{ job, last_success_at, source }] }` for the signed-in partner. Each entry gives a UTC timestamp in ISO 8601 format, or `null` if the read has no recorded stamp. Signed-out requests return `401`.

| Job        | What the timestamp records                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mail`     | The latest Outlook mail copy or filing save for the partner's mailbox, including filing moved to Leads. Quiet runs with no new mail do not advance it. |
| `calendar` | When Outlook observed the partner's latest stored agenda.                                                                                              |
| `doc`      | The last recorded Doc Link heartbeat from the partner's Mac claim door.                                                                                |

Mail freshness includes the original time of a copied Outlook filing when the filing names the signed-in partner and the email is in that partner's mailbox.

## App rollout settings

The Engine serves partner reads from the next schema. The App routes supported reads and saves to PartnerApp without transport switches. Tours and prospective work keep their existing rollout settings in App KV. `/app-release` identifies the App source commit, Worker version and route contract.

The former phone capture and client portal bookmarks show their moved pages. Per-deal watch settings are retired. The Engine evaluates all-deal watches and schedules phone delivery through the live channel after committed changes.

The Deal workflow playbook reads shared, approved workflow revisions through `GET /api/engine/knowledge/workflow-playbook`. `GET /api/engine/deals/{id}/workflow-playbook` adds deal progress and advisory checks. Existing to-do and phase save routes record partner choices. Apply the playbook migration before deploying the readers. Approved brokerage content comes from a private seed. [Deal workflow playbook](screens/knowledge.md#deal-workflow-playbook), [playbook migration](../schema/add-deal-workflow-playbook.sql)

## Who owns which records

- Until the switch, the old system owns every old table. The engine saves deal fields, notes, next steps, overdue holds and closings into them, and changes no schema there (decision 1).
- After the switch, the engine owns every record in the new database. The app, the Studio programs and the assistant change records only through engine doors. Who each save names: § "Users, jobs and who changed what".
- Which old kind goes to which new table, and what is left behind: § "Where each populated kind goes" and § "Kinds not moved or empty".

## Retirement rollout

Apply the [partner push migration](../schema/add-partner-push-devices.sql), [website contents migration](../schema/add-client-website-contents.sql) and [job registration migration](../schema/add-carr-retirement-jobs.sql) before enabling the affected paths. Provision the App-origin VAPID key and verify registration and revocation with the named Engine entrypoint. Verify the Studio's Outlook connection and contact policy using the [Studio mail setup](../studio/mail/README.md).

Stage and verify each writer separately against a production copy. Before moving authority, record compatible App, Engine and share versions and the Studio runner version, settings, cursors, queues and receipts. Pause affected writers while applying the final copy and confirm roles, constraints and row counts. Stage the [Deal Room hostname bridge](../engine/dealroom-redirect/README.md) and verify its root and deep bookmarks, HEAD, API, asset and POST cases while the previous route remains available.

Check the final copy's `not_copied` results and resolve outstanding corrections before moving authority. Before moving Studio sender ownership, reconcile legacy `do_not_contact` and `paused` holds omitted for a missing reason or end date. Verify that `next.do_not_contact` preserves the active recipient holds.

## Going back

Before the first committed effect, pause both writers, reconcile in-flight requests, and verify zero effects before restoring the recorded versions, settings and cursors. An uncertain effect keeps both sides paused for reconciliation. After the first committed effect the new authority stays in place. Reversing that boundary requires owner approval and an accounting of the saves and external effects since the change.

## Open decisions

The owner's open questions live on one list, "What we need from you" on the roadmap in the private plans repo. A brief or pull request never answers one. It reports the question to the coordinator, who adds it there.

## Where to find it

| Topic                                                    | File § section                                                                                                                      |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Words to use on screens and in code                      | `docs/glossary.md`                                                                                                                  |
| Partner sign-in, sessions, and page gates                | [Partner sign-in](sign-in.md)                                                                                                       |
| Deal questions and saves from your own Claude            | [Ask from your own Claude](own-claude.md)                                                                                           |
| Lasting decisions, numbered                              | `docs/decisions.md`                                                                                                                 |
| Running the check, local database, comparing old and new | `README.md`                                                                                                                         |
| Database tables and foreign key drawings                 | [Database drawings](database/README.md)                                                                                             |
| The new database's tables, one line each                 | `docs/new-database.md` § "Records"                                                                                                  |
| Users, jobs and save stamps                              | § "Users, jobs and who changed what"; § "Change history"                                                                            |
| Rules the database enforces                              | § "Rules the database enforces"; `schema/next.sql`                                                                                  |
| Who may change what                                      | § "Who may change what"                                                                                                             |
| People, companies, emails and phone numbers              | § "Emails and phone numbers"; § "Do not contact, NPIs and outside ids"; § "Merging duplicates"                                      |
| Clients, national accounts, leads                        | § "Clients, brands and national accounts"; § "Leads and clients"                                                                    |
| Deals, phases, parking                                   | § "Deals"; § "When a deal falls apart"                                                                                              |
| Markets and territories                                  | § "Markets and territories"                                                                                                         |
| Vendors and introductions                                | § "Vendors"; § "Who knows whom"                                                                                                     |
| Leases, critical dates, offers                           | § "Leases and options"; § "Critical dates"; § "Offer rounds"                                                                        |
| Buildings, suites, space needs                           | § "Space needs, suites and building owners"                                                                                         |
| Deal and client files                                    | § "Deal files and extracted text"; § "Client files"                                                                                 |
| Activity, emails, next steps                             | § "Activity, emails and next steps"; § "Worked example: an LOI response by email"                                                   |
| Suggestions and reply drafts                             | § "Suggestions from mail, calls and meetings"; § "Reply drafts"                                                                     |
| Home marks and preferences                               | § "Users' preferences and Home marks"; § "24. Home marks saved"                                                                     |
| Updates page and Settings                                | § "Updates and notification settings"                                                                                               |
| Tours and marketing                                      | § "Tours as meetings"; § "Marketing"                                                                                                |
| Commissions and invoices                                 | § "Commissions"; § "Invoices found in email"                                                                                        |
| The copies: order, reruns and each copy's file           | § "Running the copies"                                                                                                              |
| The copy of the three features' records                  | § "Copying today's deals"; § "Copying today's activity"; § "Copying today's emails"; § "Copying today's deal and vendor next steps" |
| Which program reads and writes what                      | § "Who reads and writes the three features' records" and its tables                                                                 |
| Slice numbers                                            | § "Slices named above"                                                                                                              |
| Doors: shared rules                                      | § "What every door shares"                                                                                                          |
| Door 19, 20, 21, 22, 25, 16, 18                          | § "Doors the old system calls", the heading with that number                                                                        |
| What each old program can start on                       | § "What can start when this merges"                                                                                                 |
| Invoice capture, application and payment                 | § "Invoice email capture and list"; § "Invoice application"; § "Mark paid"                                                          |
| Deals reads, their switch and cutover needs              | § "Deals reads for the app"                                                                                                         |
| Deal page people and company search                      | § "People and company search for the deal page"                                                                                     |
| Deal plan, typical lengths and the Deals timeline        | § "Deal plan"                                                                                                                       |
| Add and edit people and companies                        | § "Add and edit people and companies"                                                                                               |
| Add and edit clients and vendors                         | § "Add and edit clients and vendors"                                                                                                |
| Link people and companies                                | § "Link people and companies"                                                                                                       |
| Record introductions and referrals                       | § "Record introductions"                                                                                                            |
| Owner decisions the doors raised                         | § "Owner decisions"                                                                                                                 |
| Pushed change notices, replacing polling                 | [Live channel](live-channel.md)                                                                                                     |
| How every screen looks, with a test for each rule        | [Design principles](design-principles.md)                                                                                           |
| Home screen                                              | `docs/screens/home-inbox.md`                                                                                                        |
| Deals screen                                             | `docs/screens/deals.md`                                                                                                             |
| Calendar screen                                          | [Calendar](screens/calendar.md)                                                                                                     |
| Clients screen                                           | [Clients](screens/clients.md)                                                                                                       |
| Relationships screen                                     | [Relationships](screens/relationships.md)                                                                                           |
| Leads screen                                             | `docs/screens/leads.md`                                                                                                             |
| Vendors screen                                           | [Vendors](screens/vendors.md)                                                                                                       |
| Invoices screen                                          | [Invoices](screens/invoices.md)                                                                                                     |
| Global Search screen                                     | [Search](screens/search.md)                                                                                                         |
| Doc screen and engine contract                           | [Doc](screens/doc.md) and [Doc conversations and turns](new-database.md#doc-conversations-and-turns)                                |
| Doc harness drawing                                      | [Doc harness](doc-harness/README.md)                                                                                                |
| Knowledge screen                                         | [Knowledge](screens/knowledge.md)                                                                                                   |
| Industry and company knowledge drawing                   | [Deal workflow and sourced knowledge](knowledge/README.md)                                                                          |
| Prospects lane and Monday review                         | `docs/screens/deals.md` § "Prospects" and § "Monday review"; § "Prospects and the Monday review"                                    |

Every `§` without a file is in `docs/new-database.md`.

[Ask Doc](screens/doc.md) is the planned app chat for deals, leads, clients, and a partner's own mail. The engine's [Doc contract](new-database.md#doc-conversations-and-turns) covers private history, sourced answers, retries, and confirmed saves. Pending replies open in the existing review for the partner to decide.
