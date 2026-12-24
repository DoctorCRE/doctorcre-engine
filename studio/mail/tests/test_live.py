import unittest

from studio.mail.live import next_wait
from studio.mail.outbox import Pending


class RetryScheduleTests(unittest.TestCase):
    def test_unresolved_delivery_backs_off_to_the_idle_sweep(self):
        delays, backoff = [], 60
        for _ in range(6):
            delay, backoff = next_wait(Pending.UNRESOLVED, backoff, 600)
            delays.append(delay)
        self.assertEqual(delays, [60, 120, 240, 480, 600, 600])
        self.assertEqual(next_wait(Pending(0), backoff, 600), (600, 60))

    def test_outreach_polling_keeps_the_minute_without_counting_as_a_retry(self):
        self.assertEqual(next_wait(Pending.POLL, 480, 600), (60, 60))
        self.assertEqual(next_wait(Pending.POLL | Pending.UNRESOLVED, 240, 600), (60, 480))


if __name__ == "__main__":
    unittest.main()
