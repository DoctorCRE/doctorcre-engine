from contextlib import contextmanager, redirect_stdout
from datetime import timedelta
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from studio.mail.engine import Reply
from studio.mail.outbox import Pending, Prepared, draft_key, sweep, text_digest
from studio.mail.state import locked, save

from test_lead_outreach import DUE
from test_live import run_cycles
from test_runtime import ACCOUNT, CONFIG, DEAL, DRAFT, Engine, NOW, PARTNER, SENDER


HOME_RELEASES = "/jobs/reply-draft-releases"
DOC_RELEASES = "/jobs/doc-email-releases"
DOC_COPY = "00000000-0000-4000-8000-000000000003"
DOCUMENT = "00000000-0000-4000-8000-000000000004"
PDF = b"%PDF-fixture\n%%EOF"


class OutboxRecoveryTests(unittest.TestCase):
    draft = {"draft_id": DRAFT, "version": 15, "subject": "Fixture reply",
             "body": "Thanks for the fixture update.", "to": SENDER, "cc": PARTNER}

    def sent_copy(self, **changes):
        return {"sent_item_id": "fixture-sent", "sender": ACCOUNT, "subject": self.draft["subject"],
                "recipients": SENDER, "cc": PARTNER, "body_kind": "full", "body": self.draft["body"],
                "sent_unix": int((NOW - timedelta(days=3)).timestamp()), **changes}

    def door(self, *, drafts=()):
        return Engine(**{"/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": list(drafts)},
                         "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
                         HOME_RELEASES: {"releases": [], "next_cursor": None}})

    def release_door(self):
        door = self.door()
        manifest = {key: value for key, value in self.draft.items() if key != "version"}
        manifest.update(approved_revision=15, mailbox_user_id=DEAL, attachments=[])
        self.add_release(door, HOME_RELEASES, manifest)
        return door

    def add_release(self, door, route, manifest):
        ident, version = manifest["draft_id"], manifest["approved_revision"]
        endpoint = f"/jobs/reply-drafts/{ident}"
        door.routes[route] = {"releases": [{"draft_id": ident, "version": version}], "next_cursor": None}
        door.routes[endpoint + "/claim"] = {
            "manifest": manifest,
            "manifest_sha256": sha256(json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()).hexdigest(),
            "claim_expires_at": (NOW + timedelta(minutes=5)).isoformat(), "claim_token": DEAL, "attempt_id": None,
        }

        def receipt(payload, **extra):
            return Reply(200, {"draft_id": ident, "version": payload["version"],
                               "attempt_id": payload["attempt_id"], **extra})

        door.routes[endpoint + "/dispatch"] = lambda body: receipt(body, granted=True)
        door.routes[endpoint + "/binding"] = lambda body: receipt(body, binding_id=body["binding_id"])

    def add_doc_release(self, door, cc=PARTNER):
        manifest = {"kind": "doc_new_email", "draft_id": DOC_COPY, "approved_revision": 1,
                    "doc_email_draft_id": DRAFT, "mailbox_user_id": DEAL, "approval_id": DRAFT,
                    "target_kind": "deal", "target_id": DEAL, "subject": "Fixture requirements",
                    "body": "See the attached requirements.", "to": SENDER, "cc": cc,
                    "attachments": [{"document_id": DOCUMENT, "name": "requirements.pdf",
                                     "content_type": "application/pdf", "bytes": len(PDF),
                                     "sha256": sha256(PDF).hexdigest()}]}
        self.add_release(door, DOC_RELEASES, manifest)
        query = f"/jobs/reply-drafts/{DOC_COPY}/documents/{DOCUMENT}?version=1&claim_token={DEAL}"
        door.routes[query] = lambda _: Reply(200, data=PDF, content_type="application/pdf")
        return query

    def test_doc_release_stages_attachment_and_registers_binding_before_sending_once(self):
        door = self.release_door()
        document = self.add_doc_release(door)
        endpoint = f"/jobs/reply-drafts/{DOC_COPY}"
        sends = []

        @contextmanager
        def transport(draft, files):
            ident = draft["draft_id"]
            if ident == DOC_COPY:
                self.assertEqual((draft["to"], draft["cc"], draft["subject"], draft["body"]),
                                 (SENDER, PARTNER, "Fixture requirements", "See the attached requirements."))
                self.assertEqual([(file.name, file.read_bytes()) for file in files], [("requirements.pdf", PDF)])

            def send():
                method, path, payload = door.calls[-1]
                self.assertEqual((method, path, payload["binding_id"]),
                                 ("POST", f"/jobs/reply-drafts/{ident}/binding", "binding-" + ident))
                sends.append(ident)

            yield Prepared("binding-" + ident, send)

        with TemporaryDirectory() as directory:
            for _ in range(2):
                self.assertEqual(sweep(CONFIG, Path(directory), door, list, self.fail, lambda _: True,
                                       lambda: NOW, transport), Pending(0))
        self.assertCountEqual(sends, [DRAFT, DOC_COPY])
        calls = [(method, path) for method, path, _ in door.calls if path.startswith(endpoint + "/")]
        self.assertEqual(calls, [("POST", endpoint + "/claim"), ("GET", document),
                                 ("POST", endpoint + "/dispatch"), ("POST", endpoint + "/binding")])

    def test_doc_release_with_wrong_partner_copy_stops_before_transport(self):
        door = self.door()
        self.add_doc_release(door, cc="wrong@example.test")
        with TemporaryDirectory() as directory:
            self.assertEqual(sweep(CONFIG, Path(directory), door, list, self.fail, lambda _: True,
                                   lambda: NOW, lambda *_: self.fail("transport received a wrong partner CC")),
                             Pending.UNRESOLVED)
        self.assertEqual([path for method, path, _ in door.calls if method == "POST"],
                         [f"/jobs/reply-drafts/{DOC_COPY}/claim"])

    def test_failure_in_either_release_feed_preserves_the_other_release_and_outreach_poll(self):
        for failed, sent in ((HOME_RELEASES, DOC_COPY), (DOC_RELEASES, DRAFT)):
            with self.subTest(feed=failed), TemporaryDirectory() as directory:
                door = self.release_door()
                self.add_doc_release(door)
                door.routes[failed] = lambda _: Reply(503)
                outreach = Engine(**{DUE: {"schema_version": "lead-outreach-due.v1", "sends": []}})
                sends = []

                @contextmanager
                def transport(draft, _):
                    yield Prepared("fixture-binding", lambda: sends.append(draft["draft_id"]))

                self.assertEqual(sweep(CONFIG, Path(directory), door, list, self.fail, lambda _: True,
                                       lambda: NOW, transport, outreach=outreach), Pending.POLL | Pending.UNRESOLVED)
                self.assertEqual(sends, [sent])
                self.assertEqual([path for _, path, _ in outreach.calls], [DUE])

    def test_bad_doc_attachment_leaves_delivery_unresolved_and_outreach_polling(self):
        door = self.release_door()
        document = self.add_doc_release(door)
        door.routes[document] = lambda _: Reply(200, data=PDF.lower(), content_type="application/pdf")
        outreach = Engine(**{DUE: {"schema_version": "lead-outreach-due.v1", "sends": []}})
        sends = []

        @contextmanager
        def transport(draft, _):
            self.assertEqual(draft["draft_id"], DRAFT)
            yield Prepared("fixture-binding", lambda: sends.append(DRAFT))

        with TemporaryDirectory() as directory:
            self.assertEqual(sweep(CONFIG, Path(directory), door, list, self.fail, lambda _: True,
                                   lambda: NOW, transport, outreach=outreach), Pending.POLL | Pending.UNRESOLVED)
        self.assertEqual(sends, [DRAFT])
        self.assertNotIn(f"/jobs/reply-drafts/{DOC_COPY}/dispatch", [path for _, path, _ in door.calls])

    def test_unavailable_transport_reports_pending_releases_once_per_sweep(self):
        for home_pending in (False, True):
            with self.subTest(home_pending=home_pending), TemporaryDirectory() as directory:
                door = self.release_door() if home_pending else self.door()
                self.add_doc_release(door)
                output = StringIO()
                with redirect_stdout(output):
                    self.assertEqual(sweep(CONFIG, Path(directory), door, self.fail, self.fail,
                                           self.fail, lambda: NOW), Pending.UNRESOLVED)
                self.assertEqual(output.getvalue().splitlines(), ["outlook-outbox managed_transport_unavailable"])
                self.assertTrue({HOME_RELEASES, DOC_RELEASES} <= {path for _, path, _ in door.calls})
                self.assertFalse(any(method == "POST" for method, _, _ in door.calls))

    def test_outreach_only_sweep_skips_pending_doc_releases(self):
        door = self.door()
        self.add_doc_release(door)
        outreach = Engine(**{DUE: {"schema_version": "lead-outreach-due.v1", "sends": []}})
        with TemporaryDirectory() as directory:
            self.assertEqual(sweep(CONFIG, Path(directory), door, list, self.fail, lambda _: True, lambda: NOW,
                                   outreach=outreach, deliveries=False), Pending.POLL)
        self.assertNotIn(DOC_RELEASES, [path for _, path, _ in door.calls])
        self.assertEqual([path for _, path, _ in outreach.calls], [DUE])

    def test_doc_release_with_an_unresolved_receipt_is_not_claimed(self):
        door = self.door()
        self.add_doc_release(door)
        receipt = {"proposal_id": DOC_COPY, "base_version": 1, "status": "sent", "sent_item_id": "fixture-sent",
                   "sha256": "a" * 64}
        with TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / "outbox"
            folder.mkdir()
            save(folder / (draft_key({"draft_id": DOC_COPY, "version": 1}) + ".json"), receipt)
            self.assertEqual(sweep(CONFIG, root, door, list, self.fail, self.fail, lambda: NOW, self.fail),
                             Pending.UNRESOLVED)
        self.assertIn(("GET", DOC_RELEASES, None), door.calls)
        self.assertFalse(any(method == "POST" for method, _, _ in door.calls))

    def test_failed_preflight_defers_before_legacy_claim_and_ledger(self):
        draft = self.draft | {"sha256": text_digest(self.draft)}
        door = self.door(drafts=[draft])
        sends = []
        with TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertTrue(sweep(CONFIG, root, door, list, self.fail, lambda _: True, lambda: NOW,
                                  preflight=lambda: False))
            self.assertFalse((root / "ledger.jsonl").exists())
            self.assertFalse(list(root.glob("outbox/claims/*.json")))
            sweep(CONFIG, root, door, list, sends.append, lambda _: True, lambda: NOW, preflight=lambda: True)
        self.assertEqual(sends, [draft])

    def test_outreach_polling_is_not_an_unresolved_delivery(self):
        outreach = Engine(**{DUE: {"schema_version": "lead-outreach-due.v1", "sends": []}})
        draft = self.draft | {"sha256": text_digest(self.draft)}
        with TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertEqual(sweep(CONFIG, root, self.door(), list, self.fail, lambda _: True, lambda: NOW,
                                   outreach=outreach), Pending.POLL)
            self.assertEqual(sweep(CONFIG, root, self.door(drafts=[draft]), list, self.fail, lambda _: True,
                                   lambda: NOW, outreach=outreach, preflight=lambda: False),
                             Pending.POLL | Pending.UNRESOLVED)
            self.assertEqual(sweep(CONFIG, root, self.door(), list, self.fail, lambda _: True, lambda: NOW),
                             Pending(0))

    def test_an_outreach_only_sweep_leaves_unresolved_delivery_for_its_retry(self):
        outreach = Engine(**{DUE: {"schema_version": "lead-outreach-due.v1", "sends": []}})
        door = self.door(drafts=[self.draft | {"sha256": text_digest(self.draft)}])
        with TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertEqual(sweep(CONFIG, root, door, list, self.fail, lambda _: True, lambda: NOW,
                                   outreach=outreach, deliveries=False), Pending.POLL)
            self.assertEqual(door.calls, [])
            with locked(root / "lock"):
                self.assertEqual(sweep(CONFIG, root, door, list, self.fail, lambda _: True, lambda: NOW,
                                       outreach=outreach), Pending.POLL | Pending.UNRESOLVED)

    def test_a_failed_outreach_request_keeps_its_minute_and_the_delivery_backoff(self):
        door = self.door(drafts=[self.draft | {"sha256": text_digest(self.draft)}])
        due, calls = {"schema_version": "lead-outreach-due.v1", "sends": []}, []

        def outreach_reply(_):
            return Reply(503, {}) if calls[-1] == 960 else Reply(200, due)

        outreach = Engine(**{DUE: outreach_reply})
        with TemporaryDirectory() as directory:
            root = Path(directory)

            def cycle(deliveries, at):
                calls.append(at)
                return sweep(CONFIG, root, door, list, self.fail, lambda _: True, lambda: NOW, outreach=outreach,
                             preflight=lambda: False, deliveries=deliveries)

            sweeps, waits = run_cycles(cycle, 26)
            self.assertEqual([at for at, _ in sweeps], list(range(0, 1560, 60)))
            self.assertEqual([at for at, full in sweeps if full], [0, 60, 180, 420, 900, 1500])
            self.assertEqual(waits, [60, 120, 240, 480, 600, 600])
            calls.append(960)
            self.assertEqual(sweep(CONFIG, root, self.door(), list, self.fail, lambda _: True, lambda: NOW,
                                   outreach=outreach), Pending.POLL)

    def test_failed_preflight_defers_before_managed_claim_and_preparation(self):
        door = self.release_door()
        with TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertTrue(sweep(CONFIG, root, door, list, self.fail, lambda _: True, lambda: NOW,
                                  managed=self.fail, preflight=lambda: False))
            self.assertFalse(list(root.glob("outbox/managed/*.json")))
        self.assertFalse(any(method == "POST" for method, _, _ in door.calls))

    def test_legacy_send_replay_with_an_old_sent_copy_does_not_press_again(self):
        draft = self.draft | {"sha256": text_digest(self.draft)}
        door = self.door(drafts=[draft])
        sends = []
        with TemporaryDirectory() as directory:
            root = Path(directory)
            for _ in range(2):
                sweep(CONFIG, root, door, lambda: [self.sent_copy()], sends.append,
                      lambda _: True, lambda: NOW)
            self.assertEqual(sends, [])
            self.assertFalse((root / "ledger.jsonl").exists())
            self.assertFalse(any(method == "POST" for method, _, _ in door.calls))
            sweep(CONFIG, root, door, lambda: [self.sent_copy(body="Other reply")], sends.append,
                  lambda _: True, lambda: NOW)
        self.assertEqual(sends, [draft])

    def test_managed_release_defers_a_sent_copy_before_preparing_or_dispatching(self):
        door = self.release_door()
        effects = []

        @contextmanager
        def transport(draft, _):
            effects.append("prepared")
            yield Prepared("fixture-binding", lambda: effects.append("sent"))

        with TemporaryDirectory() as directory:
            for _ in range(2):
                sweep(CONFIG, Path(directory), door, lambda: [self.sent_copy()], self.fail,
                      lambda _: True, lambda: NOW, transport)
        self.assertEqual(effects, [])
        self.assertFalse(any(path.endswith(("/dispatch", "/binding")) for _, path, _ in door.calls))

    def test_managed_release_with_an_exact_sent_binding_never_presses_send(self):
        door = self.release_door()

        @contextmanager
        def transport(_, __):
            yield Prepared("fixture-binding", self.fail)

        with TemporaryDirectory() as directory:
            sweep(CONFIG, Path(directory), door,
                  lambda: [self.sent_copy(subject="Other reply", binding_id="fixture-binding")],
                  self.fail, lambda _: True, lambda: NOW, transport)
        self.assertFalse(any(path.endswith(("/dispatch", "/binding")) for _, path, _ in door.calls))

    def test_completed_engine_release_returns_without_local_outlook_effects(self):
        door = self.release_door()
        door.routes[f"/jobs/reply-drafts/{DRAFT}/claim"] = lambda _: Reply(409, {"error": "draft_changed"})
        with TemporaryDirectory() as directory:
            self.assertFalse(sweep(CONFIG, Path(directory), door, self.fail, self.fail,
                                   self.fail, lambda: NOW, self.fail))
        self.assertFalse(any(path.endswith(("/dispatch", "/binding")) for _, path, _ in door.calls))
