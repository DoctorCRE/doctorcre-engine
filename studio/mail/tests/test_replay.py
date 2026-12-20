from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from studio.mail.intake import requeue_refused
from studio.mail.replay import main
from studio.mail.state import locked, read, save

from test_runtime import DRAFT


def row(sent, outcome, **fields):
    return {"sent": sent, "request": {"idempotency_key": f"key-{sent}-{outcome}"}, "outcome": outcome, **fields}


def book():
    return {"engine_mail": {
        "emails": {
            "early": row(100, "refused"), "late": row(300, "refused"),
            "refused": row(200, "refused", refusal_status=422, refusal_error="invalid_field_value",
                           refused_at=250, refusal_attempts=5),
            "stored": row(200, "stored", activity_id=DRAFT), "nothing": row(200, "about_nothing"),
        },
        "notes": {"note": row(200, "refused")},
        "files": {"file": row(200, "refused")},
    }}


class RequeueRefusedTests(unittest.TestCase):
    def test_requeues_refused_rows_sent_in_the_window_and_keeps_their_requests(self):
        state = book()
        self.assertEqual(requeue_refused(state, since=200, until=300), 3)
        mail = state["engine_mail"]
        self.assertEqual(mail["emails"]["refused"], {
            "sent": 200, "request": {"idempotency_key": "key-200-refused"},
            "refusal_status": 422, "refusal_error": "invalid_field_value", "refused_at": 250,
        })
        self.assertEqual((mail["notes"]["note"], mail["files"]["file"]),
                         ({"sent": 200, "request": {"idempotency_key": "key-200-refused"}},) * 2)
        untouched = book()["engine_mail"]["emails"]
        for name in ("early", "late", "stored", "nothing"):
            self.assertEqual(mail["emails"][name], untouched[name])
        self.assertEqual(requeue_refused(state, since=200, until=300), 0)
        self.assertEqual(requeue_refused(state), 2)

    def test_command_rewrites_the_intake_state_only_while_intake_is_idle(self):
        path = Path(self.enterContext(TemporaryDirectory())) / "intake.json"
        save(path, book())
        with locked(path.parent / "lock") as acquired:
            self.assertTrue(acquired)
            with redirect_stdout(StringIO()):
                self.assertEqual(main(["--requeue-refused", str(path)]), 1)
        self.assertEqual(read(path), book())
        with redirect_stdout(StringIO()) as printed:
            self.assertEqual(main(["--requeue-refused", str(path), "--since", "1970-01-01T00:02:30+00:00",
                                   "--until", "1970-01-01T00:05:00+00:00"]), 0)
        self.assertEqual(printed.getvalue(), '{"requeued": 3}\n')
        self.assertEqual(read(path)["engine_mail"]["emails"]["early"]["outcome"], "refused")
        self.assertNotIn("outcome", read(path)["engine_mail"]["emails"]["refused"])


if __name__ == "__main__":
    unittest.main()
