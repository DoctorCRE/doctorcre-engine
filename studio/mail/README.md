# Move Outlook jobs to the Studio mail runtime

Use a private checkout of this repository on the Mac Studio. Each configured job runs for one partner and reads that partner's existing Outlook profile. The intake job runs at login and at every tenth minute of the hour around the clock (`RunAtLoad` and a `StartCalendarInterval` schedule, serialized by its exclusive lock file), so a login or a wake from sleep catches up at once. It starts Outlook in the background if the process is absent. It captures through a disposable profile copy, replaces the mailbox's agenda, and runs the Engine router. The triage label runs the same router in the evening.

## When a reply or next step needs Doc

For each proposed reply or next step, the Engine checks the mailbox partner’s access, the message’s filed deals, current Knowledge for the task, required rules and any required reply template. The router gets no Knowledge text. An ambiguous filing, missing authority or applicable guidance leaves the message for partner review. The job receives `review_in_doc` without a stored draft or suggested step. A single filed deal gets one private Home reminder with a link to that email in Doc. For mail without a single deal, Doc can find the exact message in the partner’s mail priorities for seven days while mailbox access remains. The Engine checks guidance again before accepting a pending machine suggestion or approving a pending machine draft. A newly required rule leaves it pending for review. Filing and evidence extraction continue independently.

The prepaid follow-up worker checks both reply and deal follow-up guidance before calling its provider and again before saving a pending reply. If review is required, the unanswered mail remains eligible for the existing deal warning. No outbound authorization changes.

## Prepare the new jobs

1. Apply [the job registration migration](../../schema/add-carr-retirement-jobs.sql). The live connection needs `Engine-Job: outlook-outbox`. Mail and reply requests use the existing `mail_capture` job with `Engine-For-User` set to the configured partner.
2. Obtain the approved `hxprobe` executable for the profile. The existing installation builds it outside the old checkout. Keep its tested version and record its SHA-256 for the rehearsal. Set `decoder` to the absolute path of that executable. The runtime uses its `db <store-copy> <database> <files-copy>` command.
3. Use an independent Python 3.11 or later environment on the Studio. Install the pinned dependencies from [requirements.txt](requirements.txt). Give the intake interpreter Full Disk Access. Install and verify the signed outbox launcher below for each Studio login.
4. Create a 0700 work directory on the Outlook profile's APFS volume, a 0700 log directory, and a 0600 JSON config file. Keep these outside the repository. Use the existing signed-in Claude CLI for the Engine router. When Claude fails or its plan is limited, the router retries the email once with a `codex` binary installed beside `claude`, signed in with ChatGPT. It runs without tools, under Doc link's Codex isolation settings and verified model catalog, and API keys are removed from its environment. Use the installed `engine_credentials` file if it is private and still valid. It carries `ENGINE_URL`, `ENGINE_ACCESS_CLIENT_ID`, and `ENGINE_ACCESS_CLIENT_SECRET`.
5. Carry forward the mailbox settings from the installed Outlook configuration. Use the same Outlook profile, account address, folder account ID, mailbox owner slug, business domain, time zone, and partner copy address. Preserve the original private state and any unacknowledged delivery receipts. Use separate state paths for each partner.

This example shows private settings with synthetic values.

```json
{
	"owner": "joe",
	"account": "owner@example.test",
	"partner_cc": "partner@example.test",
	"internal_domain": "example.test",
	"folder_account_id": 1,
	"timezone": "America/Chicago",
	"profile": "~/Library/Group Containers/UBF8T346G9.Office/Outlook/Outlook 15 Profiles/Main Profile",
	"decoder": "~/studio-local/tools/hxprobe",
	"engine_credentials": "~/.config/doctorcre/engine.env",
	"intake_state": "~/studio-local/joe/outlook-intake/state.json",
	"router_state": "~/studio-local/joe/email-router/state.json",
	"send_state": "~/studio-local/joe/outlook-send",
	"work_root": "~/studio-local/joe/work",
	"claude": "~/studio-local/tools/claude",
	"model": "haiku",
	"attachment_max_bytes": 26214400
}
```

The state paths have these migration sources.

| Setting        | Preserve from the installed runtime                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `intake_state` | The old checkout's `out/outlook-intake/state.json` and its adjacent `binding.json`. Keep the existing Engine and calendar state in that file.                                                                       |
| `router_state` | The old checkout's `out/email-router/state.json`.                                                                                                                                                                   |
| `send_state`   | The directory named by the old `send_state` setting. Keep `ledger.jsonl`, `outbox/engine-reconcile-cursor`, saved receipts, and the managed attempt records. Point both runners at the same directory for rollback. |

The intake job writes `agenda.json` beside `state.json` with mode `0600` after each successful calendar decode. Local assistants can read the same agenda, including attendees, that intake sends to the Engine. If calendar decoding fails, the last good file stays in place.

Deal PDF intake needs page text and stable character positions for citations. `pypdf` supplies those through a pure-Python dependency. `pdfplumber` adds layout and table tooling, while PyMuPDF ships a native library and PDFKit would require a compiled Swift helper. [pypdf text extraction](https://pypdf.readthedocs.io/en/stable/user/extract-text.html)

With Claude configured, Studio sends the page text of any filed deal PDF to Claude when the Engine permits a fresh structured extraction attempt.

The runtime checks each recipient through the Engine's Jobs Access door at `POST /jobs/mail-contact-policy` under the `mail_capture` job. A failed check, missing answer, active person or current firm restriction, prospect do-not-contact suppression or outreach opt-out prevents dispatch. An opt-out blocks the original address before promotion and follows a known or uniquely matched party to their other addresses. A shared address alone cannot identify a party. The answer contains only the requested addresses and their blocked flags. Verify the door against both copied mailboxes before enabling the sender.

The AppleScript sender supports the existing approved-draft path. Managed drafts, including scheduled replies, need a saved-item transport whose binding the Outlook decoder can prove in the selected account's Sent folder. The installed decoder does not yet emit that binding. The runtime reports `managed_transport_unavailable` for due managed releases. Complete and rehearse that transport before switching managed delivery. The Engine owns the due time and publishes the wake notice.

The Engine leaves `OUTLOOK_REPLY_SENDER` unbound. Its mailbox-specific readiness check requires one matching profile with a verified saved item and Sent copy and an unexpired check. The App reads only the verified sender or a hold reason. Missing or conflicting profiles block managed reply approval, retry, scheduling, claim and dispatch. Owners can still edit pending drafts and cancel before dispatch. Existing direct approved drafts and reconciliation stay on their own paths.

Before binding a sender, rehearse on disposable Outlook profiles with synthetic recipients. Verify that a changed account cannot inherit another sender’s approval. Recheck the exact recipients, newest partner reply, suppression and frozen attachment bytes before release. Prove a single saved-item dispatch and its exact Sent copy, including a delayed copy and a lost receipt. An unknown outcome must remain pending. Do not switch to a different sender or retry automatically.

## Install the outbox and verify Outlook access

From the Engine checkout, build the app with the macOS Command Line Tools. Keep the installed bundle in place across Python updates. If you rebuild it, check both permissions again.

```sh
studio/mail/launchd/build-outbox-app.sh "$HOME/Applications"
app="$HOME/Applications/DoctorCREOutbox.app"
codesign -dvv "$app/Contents/MacOS/DoctorCREOutbox"
```

Check for `Identifier=com.doctorcre.outlook-outbox` and a positive `Info.plist entries` count. In **System Settings > Privacy & Security > Full Disk Access**, add the app. Render the [outbox template](launchd/com.doctorcre.outlook-outbox.plist) in a private staging directory. Set `{{OUTBOX_APP}}` to the absolute path of the installed app and `{{PYTHON}}` to the virtual environment's Python executable.

With the sender stopped, run this one-time check in the signed-in GUI session. Set `staged` to the rendered plist. For a second mailbox use its own label and rendered file. The temporary agent asks Outlook for its `working offline` status. Either answer confirms that Outlook received the AppleEvent. Running the command directly in Terminal could test Terminal's consent instead.

```sh
label=com.doctorcre.outlook-outbox
staged="$HOME/studio-local/staging/$label.plist"
domain="gui/$(id -u)"
check=$(mktemp -d)
python3 - "$staged" "$check" <<'PY'
import pathlib, plistlib, sys
source, folder = map(pathlib.Path, sys.argv[1:])
job = plistlib.loads(source.read_bytes())
probe = """from studio.mail.outlook import outlook_automation_ready
if not outlook_automation_ready(timeout=60):
    raise SystemExit(1)
print('Outlook Automation ready')"""
job["ProgramArguments"] = job["ProgramArguments"][:3] + ["-c", probe]
job["KeepAlive"] = False
job["StandardOutPath"] = job["StandardErrorPath"] = str(folder / "result")
(folder / "check.plist").write_bytes(plistlib.dumps(job))
PY
launchctl bootstrap "$domain" "$check/check.plist" && launchctl kickstart "$domain/$label"
```

Allow DoctorCREOutbox to control Microsoft Outlook when prompted. Verify the grant under **Privacy & Security > Automation**. Wait for the job to exit, then check the result and unload the test agent.

```sh
cat "$check/result"
launchctl bootout "$domain/$label"
```

Require `Outlook Automation ready` before installing the live agent. A failed preflight leaves new sends queued. If a send times out, preserve its state until the sender reconciles it against Sent.

## Rehearse and cut over

1. Render the three `com.doctorcre.outlook-*.plist` files in [launchd](launchd/) into a private staging directory. Replace `{{PYTHON}}`, `{{OUTBOX_APP}}`, `{{CONFIG}}`, `{{ENGINE_CHECKOUT}}`, and `{{LOG_DIR}}` with absolute paths. Use a plist editor or an XML-aware renderer. Run `plutil -lint` on each rendered file.
2. In the Studio's GUI launchd domain, rehearse with a disposable copy of the account profile and state. Give the rehearsal launcher the same Full Disk Access as the new intake launcher. Temporarily render the intake command with `inspect` in place of `intake`, remove its schedule, and give the rehearsal plist a different label and log file. Bootstrap that plist, kickstart it, read the counts, and boot it out. `inspect` opens a disposable copy and prints only mailbox, message, Sent, attachment, agenda, and follow-up counts. It leaves existing state and the Engine untouched.
3. Compare those counts with the corresponding scoped legacy snapshot for each partner. On staging, use synthetic addresses and a synthetic approval to rehearse a late Sent copy and a lost delivery receipt. Verify that the candidate mailbox, links and attachments, and changed occurrence agree between the two runners. Reload the synthetic WebSocket peer and verify resume and reset. The hermetic tests exercise these paths with fake Outlook and Engine ports.
4. At the approved cutover, back up the installed plists. Stop the old intake and sender and verify both have exited. Take the final intake and router state copies after they exit.

   ```sh
   domain="gui/$(id -u)"
   launchctl bootout "$domain/com.carr.outlook-intake"
   launchctl bootout "$domain/com.carr.outlook-outbox"
   launchctl print "$domain/com.carr.outlook-intake"
   launchctl print "$domain/com.carr.outlook-outbox"
   ```

   The two `print` commands should report that the services are absent. The old launch command was `~/carr-local/bin/outlook-intake-copy`. Keep that helper and its consent for rollback until verification finishes.

   Complete the [final copy reconciliation](../../docs/system.md#retirement-rollout). Before starting the new sender, verify that its Engine contact policy blocks recipients with reconciled active holds.
5. Install the rendered plists with mode 0600 in `~/Library/LaunchAgents`. Set `staging` to the directory containing the verified plists. The outbox starts at load and stays up through `KeepAlive`.

   ```sh
   domain="gui/$(id -u)"
   staging="$HOME/studio-local/staging"
   for job in intake outbox triage
   do
     label="com.doctorcre.outlook-$job"
     install -m 600 "$staging/$label.plist" "$HOME/Library/LaunchAgents/$label.plist"
     launchctl bootstrap "$domain" "$HOME/Library/LaunchAgents/$label.plist"
     launchctl print "$domain/$label"
   done
   launchctl kickstart "$domain/com.doctorcre.outlook-intake"
   ```

6. Check the job logs and the partner's Engine mailbox and agenda. Confirm Outlook starts in the background when closed and the next run completes. Check one authorized reply and its exact Sent copy. Pause the cutover on any blocked prerequisite or mailbox discrepancy.

The legacy `com.carr.outlook-triage` moves messages in Outlook. Leave its disposition to the owner. The on-demand `com.carr.outlook-research-copy` also has a separate owner disposition. The new intake and router use copies and write to the Engine.

To roll back, boot out the three new labels and verify the sender has exited before restoring either old mail label. Reconcile unsettled attempts against Sent and keep the original ledger, cursor, and receipt files. Carry forward the current intake state and its binding before restarting the old intake. Bootstrap the saved `com.carr.outlook-intake` and `com.carr.outlook-outbox` plists only after reviewing that state and confirming that the new sender is stopped.

## Second partner mailbox

Enable Dell’s jobs after the Joe-only first week and at the approved cutover. Set up Dell’s intake and outbox in the GUI domain of the Studio login that can access Dell’s Outlook account.

1. Create a private config file with mode 0600 and set `"owner": "dell"`. Use Dell’s Outlook profile, account address and folder account ID. Set the partner copy address and leave the time zone on `America/Chicago`.
2. Set `intake_state`, `router_state`, `send_state` and `work_root` under a Dell-only private directory. Use a separate log directory. Carry forward Dell’s existing state and binding files if present. Rehearse with the exact interpreter and config using the `inspect` command in the disposable profile procedure above. Confirm the reported mailbox is `dell` and compare the intake and Sent counts against Dell’s mailbox.
3. Render the [intake](launchd/com.doctorcre.outlook-intake.plist) and [outbox](launchd/com.doctorcre.outlook-outbox.plist) templates with Dell’s config and log paths. Set their internal `Label` values and file names to `com.doctorcre.outlook-intake-dell` and `com.doctorcre.outlook-outbox-dell`. Run `plutil -lint` and install both files with mode 0600 in `~/Library/LaunchAgents`.

   ```sh
   domain="gui/$(id -u)"
   for job in intake outbox
   do
     label="com.doctorcre.outlook-$job-dell"
     launchctl bootstrap "$domain" "$HOME/Library/LaunchAgents/$label.plist"
     launchctl print "$domain/$label"
   done
   launchctl kickstart "$domain/com.doctorcre.outlook-intake-dell"
   ```

4. Check Dell’s logs, Engine mailbox and agenda. Confirm both services point to Dell’s config and use Dell’s bound state. Dell’s lead outreach starts after Dell approves a batch. Verify the first authorized send in Dell’s Sent folder and the Engine receipt.

For rollback, boot out only Dell’s labels and use `launchctl print` to confirm both are absent. Keep Dell’s state and reconcile unsettled attempts against Dell’s Sent folder before restarting. Joe’s labels and state stay in place throughout.

```sh
domain="gui/$(id -u)"
launchctl bootout "$domain/com.doctorcre.outlook-outbox-dell"
launchctl bootout "$domain/com.doctorcre.outlook-intake-dell"
launchctl print "$domain/com.doctorcre.outlook-outbox-dell"
launchctl print "$domain/com.doctorcre.outlook-intake-dell"
```

## Resume interrupted routing

The router checkpoints each acknowledged write in the private state file. A retry keeps the original request and idempotency key for each unanswered write. The next run verifies the mailbox, message, filing and current deal access against the Engine queue before resuming. A confirmed filing can satisfy a lost receipt. Changes such as a removed link, reassigned deal, partner edit or new filing review hold prevent stale writes. A requested or thread filing that was refused or only proposed still blocks the reply draft and step after a restart. An unanswered thread filing rechecks the thread before it retries, and a message filed by its thread keeps the thread's limits through a classifier outage. Its key names the deal, so a thread moved to another deal files under a new key.

A suggested step or reply draft needs the Doc split of what the sender wrote. The router proposes one only for an affirmed, unconditional request or promise it can quote once from that authored text, with a single direct recipient and a grounded human author. Mail sent by the mailbox partner counts as the partner's own. Each request carries the Engine's source revision, and a changed message, split or recipient list retires it. Without a split, or in a body longer than the 12,000 characters the classifier reads, the router abstains, files as before and does not retry. The Engine owns the task for the mailbox partner and derives any due date from the quoted words. Legacy saved requests keep their original keys.

Normal intake covers three days. When a pending message is missing, the router checks up to seven days for that exact ID. An interrupted scan keeps the remaining work. Each run reserves up to ten of its 25 slots for the least attempted retries. An edit to a step, its date or its record prevents automatic settlement.

Review the private router state’s `routing_review` entries against the original mailbox. They identify messages needing review after a refusal, changed target, unconfirmed filing, unavailable source or expired seven-day recovery period. Old pending lists lack a verifiable binding and also require review. These entries store a reason code and activity ID only. The sender’s delivery ledger is separate.

## Run the hermetic suite

From the Engine checkout, run this command.

```sh
uv run --with pypdf --with websockets==16.0 python3 -B -m unittest discover -s studio/mail/tests -v
```

The jobs use the existing Engine HTTP and WebSocket routes and macOS utilities. The WebSocket client uses the same pinned dependency as CARR #3330. Python's standard library supplies the HTTP client and state storage. [WebSocket client API](https://websockets.readthedocs.io/en/16.0/reference/sync/client.html)

## Replay an inbound filing against the Engine

From the Engine checkout, install the locked Node dependencies with `npm ci`. Use `uv`, OpenSSL, and the Node version in `.node-version`. Start Docker, or set `TEST_DATABASE_URL` to a disposable local PostgreSQL 18 server with permission to create databases and extensions.

```sh
uv run --with-requirements studio/mail/requirements.txt python3 -B -m studio.mail.replay
```

The replay starts the Engine on a free loopback HTTPS port. It uses synthetic Outlook input, classifier output, and a fixed Studio clock for the run. It drops its test database, stops its Engine process, and stops the PostgreSQL container when it starts one.

The command emits one JSON object. `fixture` names the golden scenario and `status` is `passed` or `failed`. Each entry in `steps` records the observed result and ordered HTTP operations as `[caller, method, route, status, reason]`. The durable readback includes the filing, PDF versions, offers, recipients, and delivery counts. A mismatch exits with status 1 and names the first failing step in `failure`.
