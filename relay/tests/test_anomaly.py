"""python3 -m unittest relay/tests/test_anomaly.py（在仓库根目录跑）"""
import sys
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import anomaly as A  # noqa: E402

OK = {"temp_c": 20.0, "rh_pct": 70.0, "lux": 280.0, "soil1_raw": 9300, "soil2_raw": 13300,
      "light_on": True, "uptime_s": 1000, "pump_today_ms": 0}


class Base(unittest.TestCase):
    def setUp(self):
        self.now, self.events, self.posts, self.status, self.want = 1_000_000.0, [], [], 200, True
        self.up = 1000
        self.w = A.AnomalyWatcher(lambda *a: self.events.append(a), lambda now: self.want, "https://x", "k",
                                  post=lambda p: (self.posts.append(p), self.status)[1], clock=lambda: self.now)

    def feed(self, n=1, tick=True, **kw):
        for _ in range(n):
            self.now += 30
            self.up += 30
            self.w.on_telemetry({**OK, "uptime_s": self.up, **kw})
            if tick:
                self.w.tick()

    def kinds(self):
        return [[a["kind"] for a in p["anomalies"]] for p in self.posts]


class TestAnomaly(Base):
    def test_normal_noise_never_wakes(self):
        for i in range(200):
            self.feed(soil1_raw=9300 + (i % 7) * 30, temp_c=20 + (i % 5) * 0.2)
        self.assertEqual((self.events, self.posts), ([], []))

    def test_light_off_wakes_once_then_resolves(self):
        self.feed(3)
        self.feed(10, light_on=False, lux=0.8)
        self.assertEqual(self.kinds(), [["light_off"]])
        self.feed(2)
        self.assertEqual(self.events[-1][1], "anomaly.light_off_resolved")

    def test_light_off_on_purpose_is_fine(self):
        self.want = False
        self.feed(10, light_on=False, lux=0)
        self.assertEqual(self.posts, [])

    def test_lamp_on_but_dark(self):
        self.feed(3)
        self.feed(5, lux=0.5)
        self.assertEqual(self.kinds(), [["light_dark"]])

    def test_soil_jump_reported_once(self):
        self.feed(5, soil1_raw=21100)
        self.feed(20, soil1_raw=9300)
        self.assertEqual(self.kinds(), [["soil1_raw_jump"]])

    def test_wet_after_watering_is_expected_but_drying_is_not(self):
        self.feed(5, soil1_raw=21100)
        self.feed(5, soil1_raw=12000, pump_today_ms=3000)
        self.assertEqual(self.posts, [])
        self.feed(5, soil1_raw=21000, pump_today_ms=3000)
        self.assertEqual(self.kinds(), [["soil1_raw_jump"]])

    def test_caller_body_not_mutated(self):
        a, b = {**OK, "soil1_raw": 21000}, dict(OK)
        self.w.on_telemetry(a)
        self.w.on_telemetry(b)
        self.assertEqual((a["soil1_raw"], b), (21000, OK))

    def test_offline_and_recovery(self):
        self.feed(3)
        for _ in range(40):
            self.now += 15
            self.w.tick()
        self.assertEqual(self.kinds(), [["offline"]])
        self.feed()
        self.assertEqual(self.events[-1][1], "anomaly.offline_resolved")

    def test_persistent_anomaly_repeats_hourly(self):
        self.feed(3)
        self.feed(125, light_on=False)
        self.assertEqual(len(self.posts), 2)

    def test_wakes_merged_within_gap(self):
        self.feed(3)
        self.feed(2, light_on=False)
        self.feed(1, light_on=False, soil1_raw=20000)
        self.feed(12, light_on=False, soil1_raw=20000, temp_c=25)
        self.assertEqual(self.kinds(), [["light_off"], ["soil1_raw_jump", "temp_c_jump"]])

    def test_failed_webhook_retries_without_losing_it(self):
        self.status = 500
        self.feed(3)
        self.feed(2, light_on=False)
        self.status = 200
        self.feed(4, light_on=False)
        self.assertEqual(self.kinds(), [["light_off"], ["light_off"]])
        self.assertNotIn("https://x", str(self.events))

    def test_daily_cap(self):
        for i in range(60):
            self.feed(12, soil1_raw=9300 if i % 2 else 20000)
        self.assertEqual(len(self.posts), A.MAX_WAKES_PER_DAY)

    def test_sensor_lost_and_reboots(self):
        self.feed(3)
        self.feed(3, temp_c=None)
        self.assertEqual(self.kinds(), [["sensor_temp_c"]])
        self.now += 400
        for _ in range(3):
            self.up = -28   # 重启后 2 s 就上报
            self.feed()
            self.feed()
        self.assertIn("reboots", sum(self.kinds(), []))

    def test_no_webhook_only_events(self):
        self.w.url = ""
        self.feed(3)
        self.feed(3, light_on=False)
        self.assertEqual((self.posts, self.events[0][1]), ([], "anomaly.light_off"))


class TestLightIntent(unittest.TestCase):
    def cmd(self, ts, on, minutes, **kw):
        return {"ts_s": ts, "status": "done", "command": {"action": "light", "on": on, "minutes": minutes, **kw}}

    def test_intent(self):
        on = self.cmd(1000, True, 10)
        self.assertTrue(A.light_should_be_on([on], None, False, 1300))
        self.assertFalse(A.light_should_be_on([on], None, False, 1700))
        self.assertFalse(A.light_should_be_on([on, self.cmd(1200, False, 60)], None, False, 1300))
        self.assertTrue(A.light_should_be_on([on, self.cmd(1200, False, 60, source="human")], None, False, 1300))
        self.assertIsNone(A.light_should_be_on([], None, False, 1300))

    def test_plan(self):
        at = lambda h: datetime(2026, 12, 18, h, tzinfo=A.CST).timestamp()
        plan = {"light": [["06:00", "22:00"]]}
        self.assertTrue(A.light_should_be_on([], plan, True, at(12)))
        self.assertFalse(A.light_should_be_on([], plan, True, at(23)))


if __name__ == "__main__":
    unittest.main()
