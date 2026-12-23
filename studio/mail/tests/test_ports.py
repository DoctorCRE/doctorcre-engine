from collections import Counter
from contextlib import contextmanager
from datetime import timedelta
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import plistlib
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from urllib.error import HTTPError
from uuid import NAMESPACE_URL, uuid5
from zipfile import ZipFile

from studio.mail.__main__ import policy, run_intake
from studio.mail.engine import JobError, Reply, http_door
from studio.mail.intake import capture
from studio.mail.live import listen
from studio.mail.outbox import ATTACHMENT_FILE_MAX, Prepared, stage_documents, sweep
from studio.mail.outlook import press_outlook, sender_ready, snapshot, start_outlook
from studio.mail.router import route
from studio.mail.state import read, save

from test_runtime import ACCOUNT, CONFIG, DEAL, DRAFT, Engine, NOW, PARTNER, SENDER


class BoundaryTests(unittest.TestCase):
    def test_start_uses_background_launch_before_capture(self):
        calls = []
        statuses = iter([1, 0, 0])
        def run(command, **kwargs):
            calls.append((command, kwargs))
            return SimpleNamespace(returncode=next(statuses))
        start_outlook(run, lambda _: self.fail("Outlook was already ready"))
        self.assertEqual(calls[1][0], ["/usr/bin/open", "-g", "-a", "Microsoft Outlook"])
        self.assertTrue(calls[1][1]["check"])

    def test_subprocesses_receive_script_on_stdin_and_verify_default_account(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            config = SimpleNamespace(**vars(CONFIG), profile=root)
            prefs = root / "ProfilePreferences.plist"
            prefs.write_bytes(plistlib.dumps({"DefaultAccountIdentifier": ACCOUNT + "_test"}))
            calls = []
            def run(cmd, **kwargs):
                calls.append((cmd, kwargs))
                return SimpleNamespace(stdout='"HIDIdleTime" = 300000000000' if "ioreg" in cmd[0] else "pressed")
            self.assertTrue(sender_ready(config, run))
            self.assertEqual(press_outlook({"subject": 'Review "draft"', "body": "Line one\nLine two",
                                           "to": SENDER, "cc": PARTNER}, run), "pressed")
            self.assertEqual(calls[1][0], ["/usr/bin/osascript", "-"])
            self.assertIn("linefeed", calls[1][1]["input"])
            self.assertIn(f'make new cc recipient at draftMessage with properties {{email address:{{address:("{PARTNER}")}}}}',
                          calls[1][1]["input"])
            self.assertIn("count of cc recipients of draftMessage) is not 1", calls[1][1]["input"])
            self.assertIn("send draftMessage", calls[1][1]["input"])
            prefs.write_bytes(plistlib.dumps({"DefaultAccountIdentifier": PARTNER + "_test"}))
            with self.assertRaisesRegex(RuntimeError, "default_sender_mismatch"):
                sender_ready(config, run)

    def test_press_attaches_each_verified_file_and_checks_exact_counts_before_send(self):
        draft = {"subject": "Example plan", "body": "Attached.", "to": SENDER, "cc": PARTNER}
        scripts = []
        def run(cmd, **kwargs):
            scripts.append(kwargs["input"])
            return SimpleNamespace(stdout="pressed")
        files = [Path("/private/example/0/plan.pdf"), Path('/private/example/1/site "map".pdf')]
        self.assertEqual(press_outlook(draft, run, files), "pressed")
        script = scripts[0]
        self.assertIn('set attachmentFile0 to POSIX file ("/private/example/0/plan.pdf")', script)
        self.assertIn('set attachmentFile1 to POSIX file ("/private/example/1/site \\"map\\".pdf")', script)
        self.assertEqual(script.count("make new attachment at draftMessage"), 2)
        self.assertIn("if (count of attachments of draftMessage) is not 2 then error", script)
        checks = script.index("count of attachments of draftMessage")
        self.assertLess(script.index("count of bcc recipients"), checks)
        self.assertLess(checks, script.index("on error"))
        self.assertLess(script.index("delete draftMessage"), script.index("send draftMessage"))

        self.assertEqual(press_outlook(draft, run), "pressed")
        self.assertNotIn("make new attachment", scripts[1])
        self.assertIn("if (count of attachments of draftMessage) is not 0 then error", scripts[1])
        with self.assertRaisesRegex(ValueError, "attachment_path_not_absolute"):
            press_outlook(draft, run, [Path("plan.pdf")])
        self.assertEqual(len(scripts), 2)

    def test_policy_denies_unavailable_duplicate_and_blocked_recipients(self):
        draft = {"to": SENDER, "cc": PARTNER}
        for reply, error in [
            (Reply(503), "policy_unavailable"),
            (Reply(200, {"recipients": [{"email": SENDER, "blocked": False}] * 2}), "policy_unreadable"),
            (Reply(200, {"recipients": [{"email": SENDER, "blocked": True}, {"email": PARTNER, "blocked": False}]}),
             "blocks_recipient"),
        ]:
            def door(method, path, body):
                self.assertEqual((method, path, body),
                                 ("POST", "/jobs/mail-contact-policy", {"emails": sorted([SENDER, PARTNER])}))
                return reply
            with self.assertRaisesRegex(JobError, error):
                policy(CONFIG, draft, door, lambda *_args, **_kwargs: self.fail("sender should stay idle"))

    def test_http_uses_owner_and_job_stamp_and_surfaces_errors(self):
        with TemporaryDirectory() as directory:
            file = Path(directory) / "engine.env"
            file.write_text("ENGINE_URL=https://engine.example.test\n"
                            "ENGINE_ACCESS_CLIENT_ID=fixture-id\nENGINE_ACCESS_CLIENT_SECRET=fixture-value\n")
            file.chmod(0o600)
            errors = iter([403, 503, None])
            def open_request(request, timeout):
                headers = {key.lower(): val for key, val in request.header_items()}
                self.assertEqual(headers["engine-job"], "mail_capture")
                self.assertEqual(headers["engine-for-user"], "dell")
                self.assertEqual(request.get_method(), "POST")
                self.assertEqual(json.loads(request.data), {"example": True})
                status = next(errors)
                if status:
                    raise HTTPError(request.full_url, status, "fixture", {}, BytesIO(b'{"error":"refused"}'))
                raise ConnectionResetError
            door = http_door(file, "dell", opener=open_request)
            self.assertEqual([door("POST", "/jobs/activities", {"example": True}).status
                              for _ in range(3)], [403, 503, 0])

    def test_intake_checks_outlook_before_copy_and_keeps_private_state(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            config = SimpleNamespace(**vars(CONFIG), intake_state=root / "intake" / "state.json", binding={
                "schema": "outlook-ledger-binding/v1", "mailbox_owner": "joe", "mailbox_account": ACCOUNT},
                send_state=root / "send")
            order = []
            @contextmanager
            def copy(_):
                order.append("copy")
                yield SimpleNamespace(messages=[], events=[], meta={}, sent=[], attachments=[]), self.fail
            door = Engine(**{"/jobs/leads/sources": {"senders": []},
                             "/jobs/invoice-emails/senders": {"senders": []},
                             "/jobs/filed-emails?limit=200": {"emails": []}, "/jobs/calendar/agenda": {}})
            self.assertTrue(run_intake(config, door, copy=copy, start=lambda: order.append("start"), clock=lambda: NOW))
            self.assertEqual(order, ["start", "copy"])
            self.assertEqual(read(config.intake_state)["high_water"], int(NOW.timestamp()))
            self.assertEqual(config.intake_state.stat().st_mode & 0o777, 0o600)

    def test_decoder_and_attachment_read_only_use_disposable_copies(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            profile = root / "profile"
            cached = profile / "Files/S0/1/Attachments/1/example.pdf"
            cached.parent.mkdir(parents=True)
            cached.write_bytes(b"%PDF-synthetic\n%%EOF")
            (profile / "HxStore.hxd").write_bytes(b"snapshot source")
            config = SimpleNamespace(**vars(CONFIG), profile=profile, work_root=root, decoder=Path("/opt/example-decoder"))
            def clone(source, target):
                target.write_bytes(source.read_bytes())

            def run(args, **_):
                self.assertEqual(Path(args[2]).read_bytes(), b"snapshot source")
                self.assertNotEqual(Path(args[2]).parent, profile)
                with sqlite3.connect(args[3]) as db:
                    db.executescript("""
                        CREATE TABLE messages(id, sender, folder_links_unresolved, sent_item_id);
                        INSERT INTO messages VALUES(1,'owner@example.test',0,'local-sent-1');
                        CREATE TABLE folders(id, account_id, name);
                        INSERT INTO folders VALUES(1,1,'Sent Items');
                        CREATE TABLE message_folders(message_id,folder_id);
                        INSERT INTO message_folders VALUES(1,1);
                        CREATE TABLE events(id);
                        CREATE TABLE event_attendees(event_id,name,email);
                        CREATE TABLE meta(key,value);
                    """)
            with snapshot(config, run, clone) as (copied, attachment):
                self.assertEqual(len(copied.sent), 1)
                self.assertEqual(attachment("~/Files/S0/1/Attachments/1/example.pdf"), cached.read_bytes())
                self.assertIsNone(attachment("~/Files/S0/1/Attachments/1/.."))
                target = cached.with_name("linked.pdf")
                target.symlink_to(cached)
                with self.assertRaisesRegex(ValueError, "source_symlink"):
                    attachment("~/Files/S0/1/Attachments/1/linked.pdf")
            self.assertEqual((profile / "HxStore.hxd").read_bytes(), b"snapshot source")
            self.assertEqual(list(root.iterdir()), [profile])


class IntakeAgendaTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.config = SimpleNamespace(**vars(CONFIG), intake_state=root / "intake" / "state.json",
                                      binding={"schema": "outlook-ledger-binding/v1", "mailbox_owner": "joe",
                                               "mailbox_account": ACCOUNT}, send_state=root / "send")
        self.path = self.config.intake_state.with_name("agenda.json")
        self.copied = SimpleNamespace(messages=[], sent=[], events=[], attachments=[], meta={"event_identities": 0})
        self.door = Engine(**{"/jobs/leads/sources": {"senders": []},
                              "/jobs/invoice-emails/senders": {"senders": []},
                              "/jobs/filed-emails?limit=200": {"emails": []}, "/jobs/calendar/agenda": {}})

    def intake(self, observed=NOW):
        @contextmanager
        def copy(_):
            yield self.copied, self.fail

        return run_intake(self.config, self.door, copy=copy, start=lambda: None, clock=lambda: observed)

    def test_writes_and_refreshes_private_agenda_even_if_engine_rejects_refresh(self):
        self.copied.events = [dict(goid="visit", start_unix=NOW.timestamp() + 3600,
                                   end_unix=NOW.timestamp() + 5400, subject="Sample visit",
                                   organizer_email=ACCOUNT, attendees=[("Sample Guest", SENDER)])]
        self.copied.meta["event_identities"] = 1

        def put(payload):
            self.assertEqual(json.loads(self.path.read_text()), payload)
            return Reply(200)

        self.door.routes["/jobs/calendar/agenda"] = put
        self.assertTrue(self.intake())
        payload = json.loads(self.path.read_text())
        self.assertEqual(self.door.calls[-1], ("PUT", "/jobs/calendar/agenda", payload))
        self.assertEqual(payload["items"][0]["attendees"], [{"name": "Sample Guest", "email": SENDER}])
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)

        self.copied.events.clear()
        self.copied.meta["event_identities"] = 0
        self.door.routes["/jobs/calendar/agenda"] = lambda _: Reply(503)
        next_run = NOW + timedelta(minutes=30)
        with self.path.open() as previous:
            self.assertFalse(self.intake(next_run))
            self.assertEqual(json.load(previous), payload)
        refreshed = json.loads(self.path.read_text())
        self.assertEqual(refreshed["observed_at"], next_run.isoformat())
        self.assertEqual(refreshed["items"], [])
        self.assertEqual(self.door.calls[-1], ("PUT", "/jobs/calendar/agenda", refreshed))
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)

    def test_failed_calendar_decode_leaves_agenda_absent_or_untouched(self):
        self.copied.meta["event_identities"] = 1
        self.assertFalse(self.intake())
        self.assertFalse(self.path.exists())

        save(self.path, {"items": [{"title": "Prior visit"}]})
        previous = self.path.read_bytes()
        info = self.path.stat()
        self.assertFalse(self.intake())
        self.assertEqual(self.path.read_bytes(), previous)
        self.assertEqual(self.path.stat().st_ino, info.st_ino)
        self.assertEqual(self.path.stat().st_mtime_ns, info.st_mtime_ns)
        self.assertFalse(any(path == "/jobs/calendar/agenda" for _, path, _ in self.door.calls))

    def test_moved_and_cancelled_occurrences_use_the_agenda_key(self):
        start = NOW + timedelta(hours=1)
        end = start + timedelta(minutes=30)
        event = dict(goid="one", start_unix=start.timestamp(), end_unix=end.timestamp(),
                     subject="Example meeting", organizer_email=ACCOUNT, attendees=[])
        skipped = dict(event, goid="foreign", organizer_email=PARTNER)
        self.copied.events = [event, skipped]
        self.assertTrue(self.intake())
        payload = self.door.calls[-1][2]
        occurrence = {"key": payload["items"][0]["key"], "start": start.isoformat(),
                      "end": end.isoformat(), "status": "scheduled"}
        self.assertEqual(payload.get("occurrences"), [occurrence])

        move = timedelta(hours=2)
        moved = dict(event, start_unix=(start + move).timestamp(), end_unix=(end + move).timestamp())
        self.copied.events = [moved]
        self.assertTrue(self.intake())
        occurrence.update(start=(start + move).isoformat(), end=(end + move).isoformat())
        self.assertEqual(self.door.calls[-1][2]["occurrences"], [occurrence])

        self.copied.events = [dict(moved, lifecycle_status="canceled")]
        self.assertTrue(self.intake())
        self.assertEqual(self.door.calls[-1][2]["occurrences"], [dict(occurrence, status="cancelled")])
        self.assertEqual(self.door.calls[-1][2]["items"], [])

    def test_agenda_sends_all_occurrences_within_the_request_limit(self):
        past = NOW - timedelta(days=7)
        meeting = dict(start_unix=past.timestamp(), end_unix=past.timestamp() + 60,
                       subject="Example meeting", organizer_email=ACCOUNT, attendees=[])
        self.copied.events = [dict(meeting, goid=f"event-{i}") for i in range(500)]
        self.copied.events.append(dict(meeting, goid="event-500", start_unix=NOW.timestamp(),
                                       end_unix=NOW.timestamp() + 60))
        self.assertTrue(self.intake())
        uploads = [payload for method, path, payload in self.door.calls
                   if (method, path) == ("PUT", "/jobs/calendar/agenda")]
        self.assertEqual([len(payload["occurrences"]) for payload in uploads], [500, 1])
        self.assertEqual({event["key"] for payload in uploads for event in payload["occurrences"]},
                         {sha256(f"event-{i}".encode()).hexdigest()[:16] for i in range(501)})
        self.assertEqual(uploads[-1]["occurrences"][0]["start"], NOW.isoformat())
        self.assertEqual(uploads[0]["items"], uploads[1]["items"])

    def test_rejects_a_link_or_a_public_agenda_file(self):
        self.path.parent.mkdir(mode=0o700)
        target = self.path.parent / "target.json"
        for target_exists in (False, True):
            with self.subTest(target_exists=target_exists):
                if target_exists:
                    save(target, {"fixture": True})
                self.path.symlink_to(target)
                try:
                    with self.assertRaises(PermissionError):
                        self.intake()
                    self.assertEqual(self.path.readlink(), target)
                    self.assertEqual(read(target), {"fixture": True} if target_exists else None)
                finally:
                    self.path.unlink(missing_ok=True)

        save(self.path, {"fixture": True})
        self.path.chmod(0o644)
        with self.assertRaises(PermissionError):
            self.intake()
        self.assertEqual(json.loads(self.path.read_text()), {"fixture": True})


class FilingTests(unittest.TestCase):
    def test_verified_attachment_waits_for_an_engine_link_and_replays_by_message(self):
        buffer = BytesIO()
        with ZipFile(buffer, "w") as archive:
            archive.writestr("[Content_Types].xml", "")
            archive.writestr("word/document.xml", "")
        data = buffer.getvalue()
        digest = sha256(data).hexdigest()
        message_id = "attachment@example.net"
        mail = {"id": 1, "message_id": "<" + message_id + ">", "sent_unix": int(NOW.timestamp()),
                "body": "An example attachment", "body_kind": "full", "sender": SENDER,
                "folders": ["Inbox"]}
        item = {"id": 2, "message_id": 1, "name": "example.docx", "size": len(data),
                "name_verified": 1, "path": "~/Files/S0/1/Attachments/1/example.docx"}
        copy = SimpleNamespace(messages=[mail], attachments=[item], events=[], meta={}, sent=[])
        receipts = iter([Reply(202, {"status": "waiting_for_link"}),
                         Reply(201, {"status": "filed", "deal_id": DEAL, "document_id": DRAFT, "existing": False})])
        door = Engine(**{"/jobs/leads/sources": {"senders": []}, "/jobs/activities": {"status": "stored"},
                         "/jobs/invoice-emails/senders": {"senders": []},
                         "/jobs/filed-emails?limit=200": {"emails": []}, "/jobs/calendar/agenda": {},
                         f"/jobs/files/{digest}": {}, "/jobs/attachments": lambda _: next(receipts)})
        state = {}
        self.assertTrue(capture(CONFIG, state, lambda: None, door, copy, NOW, lambda _: data))
        self.assertEqual(len([b for _, p, b in door.calls if p == "/jobs/attachments"]), 1)
        waiting = json.loads(json.dumps(state))
        copy.attachments = []
        for day in (1, 2):
            self.assertTrue(capture(CONFIG, state, lambda: None, door, copy, NOW + timedelta(days=day), self.fail))
        self.assertEqual([(m, b) for m, p, b in door.calls if p == f"/jobs/files/{digest}"], [("PUT", data)])
        links = [b for _, p, b in door.calls if p == "/jobs/attachments"]
        self.assertEqual(links, [links[0]] * 2)
        self.assertEqual(set(links[0]), {"idempotency_key", "sha256", "name", "kind", "message_id",
                                         "attachment_key", "bytes"})
        self.assertEqual((links[0]["sha256"], links[0]["message_id"], links[0]["bytes"]),
                         (digest, message_id, len(data)))
        self.assertTrue(capture(CONFIG, waiting, lambda: None, door, copy, NOW + timedelta(days=31), self.fail))
        self.assertEqual(waiting["engine_mail"]["files"], {})

    def test_invoice_capture_uses_the_allowlist_and_message_reference(self):
        trusted = {"sender": SENDER.upper(), "subject": " Re: FWD: Example Deal ",
                   "message_id": "<invoice@example.net>", "sent_unix": NOW.timestamp(),
                   "body": "Synthetic invoice notice", "body_kind": "full"}
        untrusted = dict(trusted, sender="other@example.net", message_id="untrusted@example.net")
        copy = SimpleNamespace(messages=[trusted, dict(trusted), untrusted], attachments=[],
                               events=[], meta={}, sent=[])
        door = Engine(**{"/jobs/leads/sources": {"senders": []}, "/jobs/activities": {"status": "stored"},
                         "/jobs/invoice-emails/senders": {"senders": [SENDER]}, "/jobs/invoice-emails": {},
                         "/jobs/filed-emails?limit=200": {"emails": []}, "/jobs/calendar/agenda": {}})
        state = {}
        for _ in range(2):
            self.assertTrue(capture(CONFIG, state, lambda: None, door, copy, NOW, self.fail))
            state = json.loads(json.dumps(state))
        ref = "mail:" + sha256(b"invoice@example.net").hexdigest()
        self.assertEqual([body for method, path, body in door.calls
                          if method == "POST" and path == "/jobs/invoice-emails"], [{
            "idempotency_key": str(uuid5(NAMESPACE_URL, f"invoice-email|{ref}")), "evidence_ref": ref,
            "sender": SENDER, "deal_name": "Example Deal", "occurred_at": NOW.isoformat(),
        }])

    def test_sent_binding_requires_exact_mailbox_and_becomes_unbound_on_conflicting_items(self):
        mail = {"id": 1, "message_id": "sent@example.test", "sent_unix": NOW.timestamp(), "body": "Example body",
                "body_kind": "full", "sender": ACCOUNT, "recipients": SENDER, "cc": PARTNER,
                "sent_at": NOW.isoformat(), "sent_item_id": "sent-1", "binding_id": "binding", "mailbox_user_id": DRAFT}
        competing = {**mail, "id": 2, "sent_item_id": "sent-2", "binding_id": None}
        for rows, expected in [([mail], "binding"), ([mail, competing], None)]:
            copy = SimpleNamespace(messages=rows, sent=rows, events=[], meta={}, attachments=[])
            door = Engine(**{"/jobs/leads/sources": {"senders": []}, "/jobs/activities": {"status": "stored"},
                             "/jobs/invoice-emails/senders": {"senders": []},
                             "/jobs/filed-emails?limit=200": {"emails": []}, "/jobs/calendar/agenda": {}})
            self.assertTrue(capture(CONFIG, {}, lambda: None, door, copy, NOW, self.fail,
                                    bindings=Counter({(DRAFT, "binding"): 1})))
            writes = [b for _, p, b in door.calls if p == "/jobs/activities"]
            self.assertEqual(len(writes), 1)
            self.assertEqual(writes[0]["email"]["sent_capture"]["binding_id"], expected)

    def test_router_retries_same_grounded_proposal_and_leaves_other_mailbox_alone(self):
        question = "Can you send the listing details?"
        source = {"activity_id": DRAFT, "mailbox_user": "joe", "body": question,
                  "subject": "Listing", "happened_at": NOW.isoformat(), "sender": {"address": SENDER},
                  "recipients": [{"address": ACCOUNT, "kind": "to", "internal": True}],
                  "mail_source": {"revision": "c" * 64, "authored": [{"start": 0, "end": len(question)}]}}
        statuses = iter([503, 200])
        door = Engine(**{"/jobs/router-queue/recheck-filings": {"examined": 0, "filed": 0, "next": None},
                         "/jobs/router-queue?days=3&limit=200": {"emails": [source], "open_deals": []},
                         "/jobs/reply-drafts": lambda _: Reply(next(statuses), {})})
        state = {}
        model_calls = []
        def model(*args):
            model_calls.append(args)
            return {"response": {"event": "human", "intent": "other", "proof": {"quote": question}}, "proposals": [
                {"kind": "phase_move", "evidence": "Nothing in the email", "confidence": 1},
                {"kind": "reply_draft", "evidence": question, "confidence": .9, "body": "I can send the details.",
                 "duty": {"act": "request", "speaker": "sender", "obligor": "to", "beneficiary": "sender",
                          "polarity": "affirmed", "condition": "unconditional", "statement": {"quote": question},
                          "object": {"quote": "the listing details"}, "date": None, "draft_intent": "answer"}},
            ]}
        self.assertFalse(route(CONFIG, state, lambda: None, door, model, NOW))
        self.assertTrue(route(CONFIG, state, lambda: None, door, model, NOW))
        self.assertEqual(len(model_calls), 1)
        writes = [body for _, path, body in door.calls if path == "/jobs/reply-drafts"]
        self.assertEqual(len(writes), 2)
        self.assertEqual(writes[0], writes[1])
        source["mailbox_user"] = "dell"
        with self.assertRaisesRegex(JobError, "mailbox_mismatch"):
            route(CONFIG, {}, lambda: None, door, self.fail, NOW)


class ReleaseTests(unittest.TestCase):
    def test_scheduled_release_dispatches_only_when_due_and_validated(self):
        endpoint = f"/jobs/reply-drafts/{DRAFT}"
        elapsed = [NOW]
        due = NOW + timedelta(minutes=10)
        sent = []
        token = "00000000-0000-4000-8000-000000000003"
        document = "00000000-0000-4000-8000-000000000004"
        doc_bytes = b"%PDF-fixture\n%%EOF"
        entry = {"document_id": document, "name": "example.pdf", "content_type": "application/pdf",
                 "bytes": len(doc_bytes), "sha256": sha256(doc_bytes).hexdigest()}
        manifest = {"draft_id": DRAFT, "approved_revision": 15, "mailbox_user_id": DEAL,
                    "subject": "Draft subject", "body": "A scheduled example reply.",
                    "to": SENDER, "cc": PARTNER, "attachments": [entry]}
        claim = {"manifest": manifest, "manifest_sha256": sha256(
            json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()).hexdigest(),
            "claim_expires_at": (due + timedelta(minutes=5)).isoformat(), "claim_token": token, "attempt_id": None}
        @contextmanager
        def transport(draft, documents):
            self.assertEqual(documents[0].read_bytes(), doc_bytes)
            yield Prepared("proved-binding", lambda: sent.append(draft["draft_id"]))

        def reply(payload, **extra):
            return Reply(200, {k: payload[k] for k in ("version", "attempt_id")} | {"draft_id": DRAFT} | extra)

        door = Engine(**{"/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": []},
                         "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
                         "/jobs/reply-draft-releases": lambda _: Reply(200, {
                             "releases": [{"draft_id": DRAFT, "version": 15}] if elapsed[0] >= due else []}),
                         endpoint + "/claim": claim,
                         endpoint + f"/documents/{document}?version=15&claim_token={token}":
                             lambda _: Reply(200, data=doc_bytes, content_type="application/pdf"),
                         endpoint + "/dispatch": lambda p: reply(p, granted=True),
                         endpoint + "/binding": lambda p: reply(p, binding_id=p["binding_id"])})
        with TemporaryDirectory() as directory:
            root = Path(directory)
            def run():
                sweep(CONFIG, root, door, list, self.fail, lambda _: True, lambda: elapsed[0], transport)
            run()
            self.assertFalse(sent)
            self.assertFalse(any(path.endswith("/claim") for _, path, _ in door.calls))
            elapsed[0] = due
            run()
            run()
        self.assertEqual(sent, [DRAFT])
        actions = [p.rsplit("/", 1)[1] for m, p, _ in door.calls if m == "POST"]
        self.assertEqual(actions, ["claim", "dispatch", "binding"])
        dispatch = next(payload for _, path, payload in door.calls if path == endpoint + "/dispatch")
        self.assertEqual(dispatch["idempotency_key"], "00c763f4-2610-5f40-8c62-95c9f88805a3")

        sent.clear()
        door.calls.clear()
        door.routes[endpoint + "/dispatch"] = lambda p: reply(p, granted=False)
        with TemporaryDirectory() as directory:
            root = Path(directory)
            run()
            run()
        self.assertEqual(sent, [])
        self.assertFalse(any(path.endswith("/binding") for _, path, _ in door.calls))

    def test_staging_verifies_each_attachment_and_leaves_no_file_behind(self):
        endpoint = f"/jobs/reply-drafts/{DRAFT}"
        token = "00000000-0000-4000-8000-000000000003"
        document = "00000000-0000-4000-8000-000000000005"
        data = b"%PDF-example\n%%EOF"
        entry = {"document_id": document, "name": "example.pdf", "content_type": "application/pdf",
                 "bytes": len(data), "sha256": sha256(data).hexdigest()}
        path = endpoint + f"/documents/{document}?version=4&claim_token={token}"
        served = [data]
        door = Engine(**{path: lambda _: Reply(200, data=served[0], content_type="application/pdf")})
        config = SimpleNamespace(attachment_max_bytes=ATTACHMENT_FILE_MAX * 2)
        stage = lambda files, directory: stage_documents(config, door, endpoint, 4, token, files, directory)
        with TemporaryDirectory() as directory:
            [staged] = stage([entry], Path(directory))
            self.assertEqual(staged.read_bytes(), data)
            self.assertEqual(staged.name, "example.pdf")
            self.assertEqual(staged.stat().st_mode & 0o777, 0o600)
            self.assertEqual(staged.parent.stat().st_mode & 0o777, 0o700)
        for bad in ({"name": "../example.pdf"}, {"name": ".."}, {"name": "a/b.pdf"}, {"name": "a\x00.pdf"},
                    {"bytes": 0}, {"bytes": ATTACHMENT_FILE_MAX + 1}, {"bytes": "18"},
                    {"sha256": ""}, {"sha256": "A" * 64}, {"sha256": None}):
            with TemporaryDirectory() as directory, self.subTest(bad=bad):
                with self.assertRaisesRegex(ValueError, "invalid_release_attachment"):
                    stage([{**entry, **bad}], Path(directory))
        with TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "release_attachments_too_large"):
                stage([{**entry, "bytes": ATTACHMENT_FILE_MAX}] * 3, Path(directory))
        for wrong in (b"%PDF-swapped\n%%EOF", data + b"x"):
            served[0] = wrong
            with TemporaryDirectory() as directory, self.subTest(wrong=wrong):
                with self.assertRaisesRegex(JobError, "release_attachment_unverified"):
                    stage([entry], Path(directory))
                self.assertEqual(list(Path(directory).iterdir()), [])
        self.assertEqual(stage([], Path("/nonexistent")), [])

    def test_release_files_are_removed_when_the_transport_fails(self):
        endpoint = f"/jobs/reply-drafts/{DRAFT}"
        token = "00000000-0000-4000-8000-000000000003"
        document = "00000000-0000-4000-8000-000000000006"
        data = b"%PDF-example\n%%EOF"
        entry = {"document_id": document, "name": "example.pdf", "content_type": "application/pdf",
                 "bytes": len(data), "sha256": sha256(data).hexdigest()}
        manifest = {"draft_id": DRAFT, "approved_revision": 15, "mailbox_user_id": DEAL,
                    "subject": "Draft subject", "body": "An example reply.",
                    "to": SENDER, "cc": PARTNER, "attachments": [entry]}
        claim = {"manifest": manifest, "manifest_sha256": sha256(
            json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()).hexdigest(),
            "claim_expires_at": (NOW + timedelta(minutes=5)).isoformat(), "claim_token": token, "attempt_id": None}
        door = Engine(**{"/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": []},
                         "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
                         "/jobs/reply-draft-releases": {"releases": [{"draft_id": DRAFT, "version": 15}]},
                         endpoint + "/claim": claim,
                         endpoint + f"/documents/{document}?version=15&claim_token={token}":
                             lambda _: Reply(200, data=data, content_type="application/pdf")})
        staged = []
        @contextmanager
        def transport(draft, documents):
            staged.extend(documents)
            self.assertTrue(all(path.exists() for path in documents))
            raise OSError("outlook_unavailable")
            yield
        with TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertTrue(sweep(CONFIG, root, door, list, self.fail, lambda _: True, lambda: NOW, transport))
            self.assertEqual(len(staged), 1)
            self.assertFalse(staged[0].exists())
            self.assertEqual(list(root.glob("release-*")), [])

    def test_local_cursor_resumes_the_legacy_unconfirmed_page(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            cursor = root / "outbox" / "engine-reconcile-cursor"
            save(cursor, {"after": DRAFT, "unresolved": True})
            door = Engine(**{"/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": []},
                             f"/jobs/reply-drafts?limit=100&unconfirmed=true&after={DRAFT}": {"owner": "joe", "drafts": []},
                             "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
                             "/jobs/reply-draft-releases": {"releases": []}})
            self.assertTrue(sweep(CONFIG, root, door, self.fail, self.fail, self.fail, lambda: NOW))
            self.assertEqual(read(cursor), {})
            self.assertFalse(sweep(CONFIG, root, door, self.fail, self.fail, self.fail, lambda: NOW))


class HeartbeatTests(unittest.TestCase):
    def test_idle_heartbeat_reconnects_without_extra_startup_or_periodic_sweep(self):
        current, sent, wakes, opened = [0], [], [], []
        @contextmanager
        def connect(after):
            opened.append(after)
            if len(opened) > 1:
                raise LookupError("stop fake")
            def receive(timeout):
                if current[0] == 0:
                    current[0] += 1
                    return '{"type":"hello","epoch":"one","seq":0}'
                current[0] += timeout
                raise TimeoutError
            yield SimpleNamespace(recv=receive, send=sent.append)
        with self.assertRaises(LookupError):
            listen(connect, lambda: wakes.append("sweep"), now=lambda: current[0], pause=lambda _: None)
        self.assertEqual(sent, ["ping"])
        self.assertEqual(wakes, ["sweep"])
        self.assertEqual(opened, [None, "one:0"])
