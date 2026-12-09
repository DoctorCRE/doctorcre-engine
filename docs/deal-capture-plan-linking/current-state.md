# Current behavior at the pinned base

The source pin is `af2290ab15e3dc30acda5e54b1eabacdacb3e5c5` on `origin/main`, the merge of Wave 1 ([#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138)), which is live on production. The projection below checks committed code only. It cannot attest to deployed Workers, production rows, Outlook archives or R2 objects. The private December 4 audit supplied the production coverage findings. Its counts and identifiers stay in the private plans repository.

## Keep-or-drop reconciliation for Wave 2

| Unit                                                                                                     | Starting behavior and evidence at the pin                                                                                                                                                      | Recommended disposition                                                                                                                   |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1 shared reads (`deal_state`, `deal_step_evidence`, `settleSteps`, `forecastChain`, `deal_invoice`) | Shipped and live. Every screen, Doc and Ontology read one deal state and one set of step proof.                                                                                                | **Keep** unchanged. DC-19 adds one source to the evidence read and one rule to the rule table.                                            |
| Message identity (`email.message_id` unique, `email_mailbox (activity_id, user_id)`)                     | One email row per message. Each mailbox that holds it adds its own `email_mailbox` row. A repeat changes nothing.                                                                              | **Keep** as the DC-12 mail identity.                                                                                                      |
| Conversation inheritance (`knownMailDestination` in `engine/activity/filing-evidence.ts`)                | Links new mail to the one deal its `conversation_id` is filed to, across every mailbox, with no time window or participant check, and only for deals not closed or dead.                       | **Drop.** Replace with DC-13 step 4: same mailbox, 180 days, no new outside address.                                                      |
| Open-deal-only comparison (`not in ('closed', 'dead')`)                                                  | Closed and lost deals are invisible to linking, so one open deal can hide a conflicting ended deal of the same client.                                                                         | **Drop.** DC-13 compares every `deal_state` cohort.                                                                                       |
| First-delivery vendor link (`sender_vendors` in `knownMailDestination`)                                  | A first delivery from one known vendor links that vendor party.                                                                                                                                | **Keep.** It links a vendor, not a deal.                                                                                                  |
| Remembered partner decisions (`partnerUnlinked`, dismissed `file_to_deal`)                               | A partner unlink or dismissal blocks relinking the same deal.                                                                                                                                  | **Keep** as DC-13 step 3, widened to block both inferred rungs for that message.                                                          |
| Filing judgment saves (`saveFilingJudgment` in `engine/activity/filing-judgment.ts`)                     | When the partners' Doc filing preference does not ask, a model judgment with quoted facts saves the deal link itself (`linkActivity`), and `EMAIL_FILING_JUDGMENT` is on in `wrangler.jsonc`.  | **Change** per ruling Q4: a judged deal becomes a `file_to_deal` proposal for partner review. Verified vendor filing stays.               |
| Model router proposals (`studio/mail/router.py`)                                                         | The local model proposes `file_to_deal` through `/jobs/proposals`. It never links.                                                                                                             | **Keep.**                                                                                                                                 |
| Job link door (`POST /jobs/activities/:activity_id/about`)                                               | A job can add a deal link beside a partner's reviewed link to another deal.                                                                                                                    | **Change.** Refuse with `409 link_conflict` (DC-13).                                                                                      |
| Attachment filing door (`POST /jobs/attachments`)                                                        | Requires the caller to name `deal_id`. Finds the message by `message_id` in any mailbox.                                                                                                       | **Change.** Without `deal_id`, file to the one accepted link or wait. Resolve the message through the acting mailbox only (DC-12, DC-14). |
| Studio folder rule (`linked_deal` in `studio/mail/intake.py`)                                            | Uploads attachments only from one `Active Deals` folder whose name matches one open deal of one client.                                                                                        | **Drop.** Studio posts by message and keeps waiting items (DC-14).                                                                        |
| Verified upload and hash dedupe (`PUT /jobs/files/:sha256`, `document_deal_hash`)                        | Bytes are checked and stored content-addressed. One document per deal and SHA-256.                                                                                                             | **Keep.**                                                                                                                                 |
| Document text (`document_extraction`)                                                                    | Filled only by the old-system copy (`schema/copy-deal-file-text.sql`). No live reader exists. The unique key already caches by method, version and model.                                      | **Keep** the table and key. **Add** the DC-15 job door and Studio reader.                                                                 |
| Lease records (`lease`, `lease_version`, `lease_suite`, `lease_option`)                                  | Versioned tables and constraints exist. No live door saves them. Copies and tests insert directly.                                                                                             | **Keep.** **Add** the DC-16 partner save.                                                                                                 |
| Date proposals (`propose_critical_dates`)                                                                | Proposes lease end, rent start, option notices and LOI expiry. `lease_commencement` is an allowed kind with no generator and no normal caller.                                                 | **Change** to propose commencement and call it from DC-16 (DC-17).                                                                        |
| Rolling agenda (`calendar_agenda`, `PUT /jobs/calendar/agenda`)                                          | One snapshot per mailbox, replaced on each upload. Studio hides cancelled meetings.                                                                                                            | **Keep** the snapshot and its display. **Add** durable occurrences beside it (DC-18).                                                     |
| Attendance (`activity.calendar_review_key`, unique per user and key)                                     | A partner confirms a meeting once through the calendar review.                                                                                                                                 | **Keep.** It is the only attendance record.                                                                                               |
| Call capture (`call_capture_*` in `schema/add-call-capture-sessions.sql`)                                | Scoped sessions, per-deal rosters and a report that files one call activity to its deals. The tables live only in that migration, not in `schema/next.sql`. No consent or purpose is recorded. | **Keep.** **Add** `consent`, `purposes` and the `call_purpose` table in `schema/next.sql`, keyed by the call activity (DC-19).            |
| Invoice capture door (`POST /jobs/invoice-emails`) and nightly dispatch                                  | The door exists for `mail_capture`, and the dispatch matches at installment grain since Wave 1. Nothing posts to the door.                                                                     | **Keep** both. **Add** the senders read and the Studio sender (DC-20).                                                                    |
| Hydration script (`scripts/deal-data-hydration.ts`)                                                      | Repeatable-read preview, scoped to open deals.                                                                                                                                                 | **Keep** for Wave 3.                                                                                                                      |

## Mounted routes and entry points at the pin

| Entry point                                                                                  | Baseline behavior                                                         |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `POST /jobs/activities`, `POST /jobs/activities/:activity_id/about`                          | Mail and activity capture with mailbox rows and conversation inheritance. |
| `PUT /jobs/files/:sha256`, `POST /jobs/attachments`                                          | Verified upload, then filing to a named deal.                             |
| `GET /deals/:deal/documents/:document/text` (`read-deal-document-text`)                      | Partner read of stored document text.                                     |
| `PUT /jobs/calendar/agenda`, `GET /calendar/agenda`, `POST /calendar/reviews/:key/dismissal` | Rolling snapshot, its read and review dismissal.                          |
| `POST /jobs/call-captures/:source`, `/candidates`, `/report`                                 | Scoped call capture and filing.                                           |
| `POST /jobs/invoice-emails`, `GET /jobs/invoice-emails`                                      | Invoice mail capture and the nightly dispatch read.                       |
| `studio/mail/intake.py` `capture`                                                            | Mail, folder-gated attachments and the agenda upload.                     |
| `studio/nightly/dispatch.py` `invoices`                                                      | Applies eligible captured invoice evidence.                               |
| `POST /jobs/deals/:deal/documents/:document/extractions`                                     | Not mounted. Added by DC-15.                                              |
| `GET /deals/:deal/documents/:document/lease-candidate`, `POST /deals/:deal/leases`           | Not mounted. Added by DC-15 and DC-16.                                    |
| `GET /jobs/invoice-emails/senders`                                                           | Not mounted. Added by DC-20.                                              |

## Executable source inventory

Each row is `id|repo|expected|path|extended regex`. Run the Bash block from the repository root. The verifier reads this drawing and the pinned Git objects. It never queries a database.

```text
SHIPPED-STATE-VIEW|engine|present|schema/next.sql|create view deal_state
SHIPPED-EVIDENCE-READ|engine|present|schema/next.sql|create function deal_step_evidence\(wanted_deal uuid\)
SHIPPED-SETTLE|engine|present|engine/deals/step-evidence.ts|export function settleSteps
SHIPPED-FORECAST|engine|present|engine/deals/plan.ts|export function forecastChain
SHIPPED-INVOICE-OCCURRENCE|engine|present|schema/next.sql|create table deal_invoice \(
SHIPPED-INSTALLMENT-DOOR|engine|present|engine/invoice-payment.ts|/deals/:deal/commission-installments
SHIPPED-NO-DATE-VETO|engine|absent|schema/next.sql|di\.invoiced_on <> evidence\.email_date
ID-MESSAGE-KEY|engine|present|schema/next.sql|message_id text unique check \(message_id = btrim\(message_id\)\)
ID-MAILBOX-TABLE|engine|present|schema/next.sql|create table email_mailbox \(
ID-CAPTURE-DOOR|engine|present|engine/activity/next-record.ts|\.post\("/activities", async
ID-MAILBOX-ROW|engine|present|engine/activity/next-record.ts|insert into email_mailbox \(activity_id, user_id\)
ID-MESSAGE-LOCK|engine|present|engine/activity/next-record.ts|export async function lockEmail
LINK-KNOWN-DESTINATION|engine|present|engine/activity/filing-evidence.ts|export async function knownMailDestination
LINK-THREAD-ANY-MAILBOX|engine|present|engine/activity/filing-evidence.ts|where email\.conversation_id = \$\{conversation_id\}
LINK-OPEN-DEALS-ONLY|engine|present|engine/activity/filing-evidence.ts|not in \('closed', 'dead'\)
LINK-FIRST-DELIVERY-VENDOR|engine|present|engine/activity/filing-evidence.ts|sender_vendors as \(
LINK-UNLINK-MEMORY|engine|present|engine/activity/filing-evidence.ts|function partnerUnlinked\(
LINK-DISMISS-MEMORY|engine|present|engine/activity/filing-evidence.ts|p\.kind = 'file_to_deal' and p\.status = 'dismissed'
LINK-ABOUT-DOOR|engine|present|engine/activity/next-record.ts|\.post\("/activities/:activity_id/about"
LINK-LADDER|engine|absent|engine/activity/next-record.ts|linkLadder|link_conflict
LINK-MODEL-PROPOSES|engine|present|studio/mail/router.py|endpoint = "/jobs/proposals"
LINK-FOLDER-RULE|engine|present|studio/mail/intake.py|def linked_deal\(mail, routed\)
ATT-FILES-DOOR|engine|present|engine/attachments.ts|attachmentFiles\.put\("/files/:sha256"
ATT-FILING-DOOR|engine|present|engine/attachments.ts|export const attachments = new Hono
ATT-CALLER-NAMES-DEAL|engine|present|engine/attachments.ts|const \{ sha256, name, deal_id, kind, message_id \} = request;
ATT-ANY-MAILBOX-MESSAGE|engine|present|engine/attachments.ts|\.where\("message_id", "=", message_id\)
ATT-OBJECT-CHECK|engine|present|engine/attachments.ts|"file_not_uploaded"
ATT-DEAL-HASH|engine|present|schema/next.sql|create unique index document_deal_hash on document \(deal_id, sha256\)
ATT-EMAIL-DOCUMENT|engine|present|schema/next.sql|create table email_document \(
ATT-WAITING|engine|absent|engine/attachments.ts|waiting_for_link
ATT-STUDIO-FOLDER-DEAL|engine|present|studio/mail/intake.py|deal = linked_deal\(mail, routing\.get\(mid\)\)
LEASE-VERSION|engine|present|schema/next.sql|create table lease_version \(
LEASE-SUITE|engine|present|schema/next.sql|create table lease_suite \(
LEASE-OPTION|engine|present|schema/next.sql|create table lease_option \(
LEASE-ACCEPTED-OFFER|engine|present|schema/next.sql|create function lease_from_accepted_offer\(\)
LEASE-EXTRACTION|engine|present|schema/next.sql|create table document_extraction \(
LEASE-EXTRACTION-KEY|engine|present|schema/next.sql|unique nulls not distinct \(document_id, method, extractor_version, model, text_format_version\)
LEASE-EXTRACTION-COPY|engine|present|schema/copy-deal-file-text.sql|insert into document_extraction
LEASE-PROPOSE|engine|present|schema/next.sql|create function propose_critical_dates\(wanted uuid\)
LEASE-COMMENCEMENT|engine|absent|schema/next.sql|'lease_commencement', l\.commencement_on
LEASE-COMMENCEMENT-KIND|engine|present|schema/next.sql|'option_notice', 'lease_commencement', 'rent_start', 'lease_end'
LEASE-GENERATED-ONCE|engine|present|schema/next.sql|create unique index critical_date_generated_once
LEASE-INTAKE-MOUNT|engine|absent|engine/worker.ts|leaseIntake|lease-intake
LEASE-PDF-READER|engine|absent|studio/mail/requirements.txt|pypdf
LEASE-DOC-DATES|engine|present|engine/doc-reads.ts|critical_dates: deal\.critical_dates\.map
CAL-AGENDA-TABLE|engine|present|schema/next.sql|create table calendar_agenda \(
CAL-AGENDA-DOOR|engine|present|engine/calendar/next-agenda.ts|nextAgenda\.put\("/calendar/agenda"
CAL-ATTENDANCE-KEY|engine|present|schema/next.sql|unique \(calendar_review_user_id, calendar_review_key\)
CAL-CANCELLED-HIDDEN|engine|present|studio/mail/agenda.py|warnings\["canceled_hidden"\] \+= 1
CAL-OCCURRENCE|engine|absent|schema/next.sql|create table calendar_occurrence
CALL-REPORT-DOOR|engine|present|engine/deals/call-capture.ts|\.post\("/call-captures/:source/report"
CALL-REPORT-INPUT|engine|present|engine/deals/call-capture.ts|const reportInput = z\.strictObject
CALL-PER-DEAL|engine|present|schema/add-call-capture-sessions.sql|create table if not exists call_capture_deal \(
CALL-OUTSIDE-NEXT|engine|absent|schema/next.sql|create table (if not exists )?call_capture_session
CALL-PURPOSE|engine|absent|schema/next.sql|create table call_purpose
CALL-RULE|engine|absent|engine/deals/step-evidence.ts|call_report
INV-CAPTURE-DOOR|engine|present|engine/invoice-evidence.ts|\.post\("/invoice-emails"
INV-CAPTURE-JOB|engine|present|engine/invoice-evidence.ts|stamp\.job !== "mail_capture"
INV-TRUSTED-SENDERS|engine|present|schema/next.sql|create table invoice_mailbox \(
INV-NIGHTLY|engine|present|studio/nightly/dispatch.py|def invoices\(engine
INV-STUDIO-SENDER|engine|absent|studio/mail/intake.py|invoice-emails|invoice_email
```

````bash
set -euo pipefail
root=$(git -C "${1:-.}" rev-parse --show-toplevel)
drawing=${2:-"$root/docs/deal-capture-plan-linking/current-state.md"}
pin=af2290ab15e3dc30acda5e54b1eabacdacb3e5c5

if ! rows=$(awk '
	$0 == "```text" { count++; open = 1; next }
	open && $0 == "```" { open = 0; next }
	open { print }
	END { if (count != 1 || open) exit 1 }
' "$drawing"); then
	echo "FAIL probe fence: expected one closed text fence" >&2
	exit 1
fi
expected_ids="SHIPPED-STATE-VIEW SHIPPED-EVIDENCE-READ SHIPPED-SETTLE SHIPPED-FORECAST SHIPPED-INVOICE-OCCURRENCE SHIPPED-INSTALLMENT-DOOR SHIPPED-NO-DATE-VETO ID-MESSAGE-KEY ID-MAILBOX-TABLE ID-CAPTURE-DOOR ID-MAILBOX-ROW ID-MESSAGE-LOCK LINK-KNOWN-DESTINATION LINK-THREAD-ANY-MAILBOX LINK-OPEN-DEALS-ONLY LINK-FIRST-DELIVERY-VENDOR LINK-UNLINK-MEMORY LINK-DISMISS-MEMORY LINK-ABOUT-DOOR LINK-LADDER LINK-MODEL-PROPOSES LINK-FOLDER-RULE ATT-FILES-DOOR ATT-FILING-DOOR ATT-CALLER-NAMES-DEAL ATT-ANY-MAILBOX-MESSAGE ATT-OBJECT-CHECK ATT-DEAL-HASH ATT-EMAIL-DOCUMENT ATT-WAITING ATT-STUDIO-FOLDER-DEAL LEASE-VERSION LEASE-SUITE LEASE-OPTION LEASE-ACCEPTED-OFFER LEASE-EXTRACTION LEASE-EXTRACTION-KEY LEASE-EXTRACTION-COPY LEASE-PROPOSE LEASE-COMMENCEMENT LEASE-COMMENCEMENT-KIND LEASE-GENERATED-ONCE LEASE-INTAKE-MOUNT LEASE-PDF-READER LEASE-DOC-DATES CAL-AGENDA-TABLE CAL-AGENDA-DOOR CAL-ATTENDANCE-KEY CAL-CANCELLED-HIDDEN CAL-OCCURRENCE CALL-REPORT-DOOR CALL-REPORT-INPUT CALL-PER-DEAL CALL-OUTSIDE-NEXT CALL-PURPOSE CALL-RULE INV-CAPTURE-DOOR INV-CAPTURE-JOB INV-TRUSTED-SENDERS INV-NIGHTLY INV-STUDIO-SENDER"
ids=$(printf '%s\n' "$rows" | cut -d '|' -f 1 | paste -sd ' ' -)
if [[ "$ids" != "$expected_ids" ]]; then
	echo "FAIL ordered probe IDs" >&2
	exit 1
fi

count=0
while IFS='|' read -r id repo expected file pattern; do
	[[ "$repo" == engine && "$expected" =~ ^(present|absent)$ && -n "$pattern" ]]
	git -C "$root" cat-file -e "$pin:$file"
	actual=present
	if git -C "$root" grep -q -E -e "$pattern" "$pin" -- "$file"; then
		:
	elif [[ $? -eq 1 ]]; then
		actual=absent
	else
		echo "FAIL $id: git grep failed" >&2
		exit 1
	fi
	if [[ "$actual" != "$expected" ]]; then
		echo "FAIL $id: expected $expected, found $actual" >&2
		exit 1
	fi
	count=$((count + 1))
done <<< "$rows"
printf 'PASS %s: %d/%d source probes\n' "$pin" "$count" "$count"
````

## Negative controls

Each control runs the verifier extracted from the unmodified drawing against a modified copy. Each must exit 1.

1. **Inverted expectation.** Flip `CAL-OCCURRENCE` from `absent` to `present`. The verifier fails on `CAL-OCCURRENCE`.
2. **Missing fence.** Remove the whole `text` fence. The verifier fails before any probe runs.
3. **Dropped row.** Delete the `INV-STUDIO-SENDER` row and keep the fence. The verifier fails the ordered ID check.

`````sh
set -eu
drawing=docs/deal-capture-plan-linking/current-state.md
scratch=$(mktemp -d "$PWD/.scratch.XXXXXX")
awk '$0 == "````bash" { run = 1; next } run && $0 == "````" { exit } run' "$drawing" > "$scratch/probe"
bash "$scratch/probe" . "$drawing"
sed 's/^CAL-OCCURRENCE|engine|absent|/CAL-OCCURRENCE|engine|present|/' "$drawing" > "$scratch/inverted"
awk '$0 == "```text" { skip = 1; next } skip && $0 == "```" { skip = 0; next } !skip' "$drawing" > "$scratch/missing-fence"
sed '/^INV-STUDIO-SENDER|/d' "$drawing" > "$scratch/dropped-row"
for control in inverted missing-fence dropped-row; do
	status=0
	result=$(bash "$scratch/probe" . "$scratch/$control" 2>&1) || status=$?
	printf '%s (exit %s)\n%s\n' "$control" "$status" "$result"
	test "$status" -eq 1
done
`````

The recorded results are in [verification](verification.md#gate-1-results).
