from contextlib import redirect_stdout
from io import StringIO
import re
import unittest

from studio.mail.live import retry_sweeps
from studio.mail.outbox import Pending


class Finished(Exception):
    pass


def run_cycles(results, cycles):
    clock, sweeps = [0], []

    def wait(timeout):
        if len(sweeps) == cycles:
            raise Finished
        if sweeps:
            clock[0] += timeout
        return not sweeps

    def sweep(deliveries=True):
        sweeps.append((clock[0], deliveries))
        return results(deliveries, clock[0])

    with redirect_stdout(StringIO()) as log:
        try:
            retry_sweeps(sweep, wait, now=lambda: clock[0], idle_interval=600)
        except Finished:
            pass
    waits = [int(seconds) for seconds in re.findall(r"retrying unresolved delivery in (\d+)s", log.getvalue())]
    return sweeps, waits


class RetryScheduleTests(unittest.TestCase):
    def test_unresolved_delivery_backs_off_to_the_idle_sweep_and_resets_once_delivered(self):
        results = iter([Pending.UNRESOLVED] * 6 + [Pending(0), Pending(0)])
        sweeps, waits = run_cycles(lambda *_: next(results), 8)
        self.assertEqual([at for at, _ in sweeps], [0, 60, 180, 420, 900, 1500, 2100, 2700])
        self.assertEqual(waits, [60, 120, 240, 480, 600, 600])

    def test_outreach_keeps_its_minute_while_unresolved_delivery_waits_for_its_own_retry(self):
        sweeps, waits = run_cycles(lambda deliveries, _: Pending.POLL | (Pending.UNRESOLVED if deliveries else 0), 8)
        self.assertEqual(sweeps, [(0, True), (60, True), (120, False), (180, True),
                                  (240, False), (300, False), (360, False), (420, True)])
        self.assertEqual(waits, [60, 120, 240, 480])
        deliveries = [at for at, full in sweeps if full]
        self.assertEqual([later - earlier for earlier, later in zip(deliveries, deliveries[1:])], waits[:3])


if __name__ == "__main__":
    unittest.main()
