# The system

DoctorCRE is business-management software used by commercial real estate partners to run their practice. It currently serves a two-partner brokerage. The partners use the App for shared work and private tasks. The Engine owns the business records and decides what each caller can read or change.

## How they connect

The App sends signed-in partner work through the Engine's named PartnerApp binding. The App origin owns the browser experience and the Engine owns [partner sign-in](sign-in.md) and the decision to serve a record. Installed Doc links, Own Claude, intake and Studio jobs have their own authenticated entry points and authority. The client portal has its own sign-in origin and serves approved content through the Engine’s ClientPortal binding. The share Worker handles legacy website links. [Own Claude](own-claude.md), [Studio mail](../studio/mail/README.md), [Live channel](live-channel.md), [mail summary migration](../schema/add-queue-email-summary.sql)

## Who owns which records

The Engine owns the brokerage's current shared records. The App, Studio and agents change them through Engine operations. The Engine attributes human approvals and job effects separately. Outlook is authoritative for the original mailbox and calendar. An Outlook filing is shared only within its approved scope. The mailbox owner retains authority to edit and send drafts.

[Ask Doc](screens/doc.md) keeps chat and attachments private to the signed-in partner. The Mac link uses the partner's chosen local plan first. The [prepaid backup](new-database.md#doc-backup) can take eligible waiting work. A partner confirms changes in live chat. A [Home card note](screens/doc.md#leave-a-note-on-home) can authorize one internal change to the selected item while the partner is away. A separately approved client website or chat share exposes the exact reviewed result to its intended audience. [Doc harness](doc-harness/README.md)

The Engine reads a filed deal PDF, Word file or spreadsheet with Workers AI Markdown Conversion right after the filing, and the 15-minute tick reads up to ten files still unread. It never sends images, whose conversion runs paid models; a file whose name, stored object type or leading bytes say image is saved unreadable instead. The Mac still reads each deal PDF for lease review. [Document reading](../engine/deals/document-reading.ts)

## Territory Radar

The Studio collector reads sources and recent signals and posts its weekly batch under `/jobs/territory-radar`. Signed-in partners use `/api/engine/territory-radar` to read the feed, any stored week's snapshot and the list of stored weeks, and manage their private watch, pin and dismiss choices. The Engine saves the snapshot on its first eligible Monday tick from 6:30 a.m. Central, or earlier when the Studio posts that week's Weekly Edition after the Sunday harvest, and emails each partner through the existing portal mail binding.

## Working in this repository

Use the [local check](../README.md#local-check-with-docker) and [App setup](../app/README.md). The [App import pin](../app/IMPORT-SOURCE.md) identifies the source export. Tests and public discussion use synthetic business data.

## Releasing the App and Engine

The App and Engine release from one checked source. Keep compatibility with the preceding App during the Engine-first release. If a release stops between the two, verify the live pair before continuing. A Durable Object migration failure requires a forward fix. Check the exact deployed Engine and App versions and the user behavior the change affects.

The App's `/status` remains ungated for release checks. Partners can open it through **System** in the account menu to see the build, environment, publication and check times. Signed in, it also lists System jobs: each Engine scheduled job and each Mac job that reports to `/jobs/heartbeat`, with its last run. The Doc weekly scoreboard shows how drafts, suggestions and automatic actions fared for each partner over the past seven days. The Engine emails Joe, never a phone, when a job fails twice in a row or misses its expected interval, repeats after six hours, and sends one note when it runs again. Each partner's Doc mail and Doc work queues appear there too, and one check that finds mail waiting over two hours or work waiting over a day counts as a failure. A failed mail judgment goes back to the queue after 15 minutes and again after an hour, then stays failed. A failed email filing asks the partner where to file instead. [Job run ledger](../schema/add-job-run-ledger.sql) Retired `/calls` and `/calls.html` addresses go to Deals; `/updates`, `/notifications` and `/notifications.html` go to Home; old tour addresses go to Deals or Client tours in the named deal's Client portal tab; `/deal-workflow` goes to Knowledge's Workflow playbook and preserves `deal`.

<a name="the-switch-plan"></a>

The share Worker serves the approved client website revision. The Engine decides whether the exact publication can be retrieved. Verify both the deployed assets and their Engine access before calling a publication live. [Website contents migration](../schema/add-client-website-contents.sql)

## Retirement rollout

CARR is archived. Its former data remains subject to a separate retention decision. For the legacy Studio sender handoff record, see the [retirement closeout](https://github.com/DoctorCRE/doctorcre-engine/issues/1898#issuecomment-7386195419). Check the Engine's current recipient holds before enabling any replacement writer. [Studio mail setup](../studio/mail/README.md)

## Open decisions

The coordinator reports unresolved owner choices on the private roadmap. Use the approved drawing for the design decision when one exists.

## Where to find it

- [Brokerage vocabulary](glossary.md) and [business record boundaries](new-database.md).
- [Partner devices](../schema/add-partner-push-devices.sql) and [deal workflow guidance](../schema/add-deal-workflow-playbook.sql).
- [Database drawings](database/README.md), [schema](../schema/next.sql) and [decisions](decisions.md).
- [Screen design principles](design-principles.md) and briefs for [Home](screens/home-inbox.md), [Deals](screens/deals.md), [Calendar](screens/calendar.md), [Clients](screens/clients.md), [Leads](screens/leads.md), [Vendors](screens/vendors.md), [Relationships](screens/relationships.md), [Invoices](screens/invoices.md), [Search](screens/search.md), [Doc](screens/doc.md), [Knowledge](screens/knowledge.md), [Marketing](screens/marketing.md) and [Settings](screens/settings.md).
- [Industry and company knowledge](knowledge/README.md) and [the brokerage ontology](ontology/model.md).
