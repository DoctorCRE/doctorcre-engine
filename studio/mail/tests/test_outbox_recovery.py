from contextlib import contextmanager
from datetime import timedelta
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from studio.mail.engine import Reply
from studio.mail.outbox import Pending, Prepared, sweep, text_digest
from studio.mail.state import locked

from test_lead_outreach import DUE
from test_live import run_cycles
from test_runtime import ACCOUNT, CONFIG, DEAL, DRAFT, Engine, NOW, PARTNER, SENDER


class OutboxRecoveryTests(unittest.TestCase):
    draft = {"draft_id": DRAFT, "version": 15, "subject": "Fixture reply",
             "body": "Thanks for the fixture update.", "to": SENDER, "cc": PARTNER}

    def sent_copy(self, **changes):
        return {"sent_item_id": "fixture-sent", "sender": ACCOUNT, "subject": self.draft["subject"],
                "recipients": SENDER, "cc": PARTNER, "body_kind": "full", "body": self.draft["body"],
                "sent_unix": int((NOW - timedelta(days=3)).timestamp()), **changes}

    def door(self, *, drafts=(), releases=()):
        return Engine(**{"/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": list(drafts)},
                         "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
                         "/jobs/reply-draft-releases": {"releases": list(releases)}})

    def release_door(self):
        endpoint = f"/jobs/reply-drafts/{DRAFT}"
        door = self.door(releases=[{key: self.draft[key] for key in ("draft_id", "version")}])
        manifest = {**self.draft, "approved_revision": 15, "mailbox_user_id": DEAL, "attachments": []}
        door.routes[endpoint + "/claim"] = {
            "manifest": manifest,
            "manifest_sha256": sha256(json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()).hexdigest(),
            "claim_expires_at": (NOW + timedelta(minutes=5)).isoformat(), "claim_token": DEAL, "attempt_id": None,
        }

        def receipt(payload, **extra):
            return Reply(200, {"draft_id": DRAFT, "version": payload["version"],
                               "attempt_id": payload["attempt_id"], **extra})

        door.routes[endpoint + "/dispatch"] = lambda body: receipt(body, granted=True)
        door.routes[endpoint + "/binding"] = lambda body: receipt(body, binding_id=body["binding_id"])
        return door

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
