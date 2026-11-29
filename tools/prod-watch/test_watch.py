#!/usr/bin/env python3
"""Unit tests for tools/prod-watch/watch.py (no network, no SSH)."""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import watch


def make_stats_stub(
    summary_20m=None,
    failures_20m=None,
    summary_24h=None,
    failures_24h=None,
    limits=None,
):
    summary_20m = {"health": {}, "usage": {}} if summary_20m is None else summary_20m
    failures_20m = [] if failures_20m is None else failures_20m
    summary_24h = {"health": {}, "usage": {}} if summary_24h is None else summary_24h
    failures_24h = [] if failures_24h is None else failures_24h
    limits = {"limits": []} if limits is None else limits

    def _stats(*args):
        if args == ("summary", "--since", watch.WINDOW):
            return summary_20m
        if args == ("failures", "--since", watch.WINDOW):
            return failures_20m
        if args == ("summary", "--since", watch.FEEDBACK_WINDOW):
            return summary_24h
        if args == ("failures", "--since", watch.FEEDBACK_WINDOW):
            return failures_24h
        if args == ("limits",):
            return limits
        raise AssertionError(f"unexpected stats call: {args!r}")

    return _stats


class WatchChecksTest(unittest.TestCase):
    def test_all_clear(self):
        with (
            mock.patch.object(watch, "site_up", return_value=True),
            mock.patch.object(watch, "stats", side_effect=make_stats_stub()),
        ):
            self.assertEqual(watch.checks(), {})

    def test_feedback_token_opens_on_24h_summary_github_error(self):
        stub = make_stats_stub(
            summary_24h={"usage": {"feedback_rejected": {"reason=github_error": 2.0}}},
            failures_24h=[
                {
                    "kind": "upstream",
                    "code": "refused",
                    "message": "github issues refused",
                    "count": 2,
                }
            ],
        )
        with (
            mock.patch.object(watch, "site_up", return_value=True),
            mock.patch.object(watch, "stats", side_effect=stub),
        ):
            problems = watch.checks()
        self.assertIn("feedback_token", problems)
        self.assertIn("2 github_error(s) in last 24h", problems["feedback_token"])
        self.assertIn("refused ×2", problems["feedback_token"])
        self.assertIn("token may have expired", problems["feedback_token"])
        # 20m window had no failures, so generic "failures" stays clear.
        self.assertNotIn("failures", problems)

    def test_feedback_token_opens_on_github_failure_row_alone(self):
        stub = make_stats_stub(
            failures_24h=[
                {
                    "kind": "upstream",
                    "code": "refused",
                    "message": "github issues refused",
                    "count": 1,
                }
            ]
        )
        with (
            mock.patch.object(watch, "site_up", return_value=True),
            mock.patch.object(watch, "stats", side_effect=stub),
        ):
            problems = watch.checks()
        self.assertIn("feedback_token", problems)
        self.assertIn("1 github_error(s) in last 24h", problems["feedback_token"])

    def test_feedback_token_ignores_non_github_rejections(self):
        stub = make_stats_stub(
            summary_24h={
                "usage": {
                    "feedback_rejected": {
                        "reason=invalid": 5.0,
                        "reason=rate_limited": 3.0,
                    }
                }
            },
            failures_24h=[
                {
                    "kind": "upstream",
                    "code": "rate_limited",
                    "message": "deadlock-api salts rate_limited",
                    "count": 4,
                }
            ],
        )
        with (
            mock.patch.object(watch, "site_up", return_value=True),
            mock.patch.object(watch, "stats", side_effect=stub),
        ):
            self.assertEqual(watch.checks(), {})

    def test_plan_and_limit_alerts_on_replay_and_match_caches(self):
        gib = 1024**3
        mib512 = 512 * 1024**2
        stub = make_stats_stub(
            limits={
                "limits": [
                    # Replay cache at 65% (>= 60% PLAN_FRACTION) -> plan:replay cache
                    {
                        "name": "replay cache",
                        "now": 0.65 * gib,
                        "cap": float(gib),
                        "week_ago": 0.64 * gib,
                    },
                    # Match cache at 30% but growing 15%/week (~14 days to cap < 30d) -> plan:match cache
                    {
                        "name": "match cache",
                        "now": 0.30 * mib512,
                        "cap": float(mib512),
                        "week_ago": 0.05 * mib512,
                    },
                    # Database at 90% (>= 85% LIMIT_FRACTION) -> limit:database
                    {
                        "name": "database",
                        "now": 900.0,
                        "cap": 1000.0,
                        "week_ago": 800.0,
                    },
                    # Memory at 70% should NOT open a plan: alert (excluded)
                    {
                        "name": "memory, server",
                        "now": 70.0,
                        "cap": 100.0,
                        "week_ago": 10.0,
                    },
                ]
            }
        )
        with (
            mock.patch.object(watch, "site_up", return_value=True),
            mock.patch.object(watch, "stats", side_effect=stub),
        ):
            problems = watch.checks()
        self.assertIn("plan:replay cache", problems)
        self.assertIn("65%", problems["plan:replay cache"])
        self.assertIn("plan:match cache", problems)
        self.assertIn("on course to reach it", problems["plan:match cache"])
        self.assertIn("limit:database", problems)
        self.assertNotIn("plan:memory, server", problems)

    def test_existing_health_checks_and_user_codes(self):
        stub = make_stats_stub(
            summary_20m={
                "health": {
                    "http_5xx": 3.0,
                    "unit_oom_kills": {"unit=mapcro": 1.0, "unit=mapcro-replay": 0.0},
                    "deadlock_api_backoff_peak_s": 2400.0,
                }
            },
            failures_20m=[
                {"kind": "replay_job", "code": "brawl", "message": "replay uploaded brawl", "count": 4},
                {"kind": "storage", "code": "compaction", "message": "compaction failed", "count": 1},
            ],
        )
        with (
            mock.patch.object(watch, "site_up", return_value=False),
            mock.patch.object(watch, "stats", side_effect=stub),
        ):
            problems = watch.checks()
        self.assertIn("site_down", problems)
        self.assertIn("http_5xx", problems)
        self.assertIn("oom:unit=mapcro", problems)
        self.assertNotIn("oom:unit=mapcro-replay", problems)
        self.assertIn("deadlock_api_backoff", problems)
        self.assertIn("failures", problems)
        self.assertNotIn("brawl", problems["failures"])
        self.assertIn("storage/compaction", problems["failures"])

    def test_stats_unreachable_short_circuits(self):
        with (
            mock.patch.object(watch, "site_up", return_value=True),
            mock.patch.object(watch, "stats", return_value=None),
        ):
            self.assertEqual(set(watch.checks().keys()), {"stats_unreachable"})


class WatchMainLifecycleTest(unittest.TestCase):
    def test_feedback_token_opens_and_clears_and_concierge_override(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            conf = root / "conf"
            conf.mkdir()
            (conf / "lead").write_text("custom-lead-id\n")
            (conf / "concierge").write_text("custom-concierge-id\n")
            state_file = root / "state" / "watch.json"

            sent = []

            def fake_send(agent, text, dry):
                sent.append((agent, text, dry))

            with (
                mock.patch.object(watch, "CONF", conf),
                mock.patch.object(watch, "STATE", state_file),
                mock.patch.object(watch, "send", side_effect=fake_send),
                mock.patch.object(sys, "argv", ["watch.py"]),
            ):
                # 1. Open feedback_token + site_down -> alerts lead & overridden concierge
                with mock.patch.object(
                    watch,
                    "checks",
                    return_value={
                        "feedback_token": "feedback GitHub token failing (1 github_error(s) in last 24h); token may have expired",
                        "site_down": "down",
                    },
                ):
                    self.assertEqual(watch.main(), 0)
                self.assertEqual(len(sent), 2)
                self.assertEqual(sent[0][0], "custom-lead-id")
                self.assertIn("NEW: feedback GitHub token failing", sent[0][1])
                self.assertEqual(sent[1][0], "custom-concierge-id")

                # 2. Both clear -> clears state and sends cleared notice to lead only
                sent.clear()
                with mock.patch.object(watch, "checks", return_value={}):
                    self.assertEqual(watch.main(), 0)
                self.assertEqual(len(sent), 1)
                self.assertEqual(sent[0][0], "custom-lead-id")
                self.assertIn("cleared: feedback_token", sent[0][1])
                self.assertEqual(json.loads(state_file.read_text()), {})

    def test_default_concierge_id(self):
        self.assertEqual(watch.DEFAULT_CONCIERGE, "af0207ba-1cb6-44d5-bd6a-4251df13cca5")

    def test_empty_config_files_fall_back_to_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            conf = Path(tmp) / "conf"
            conf.mkdir()
            (conf / "lead").write_text("   \n\t ")
            (conf / "concierge").write_text("")
            with mock.patch.object(watch, "CONF", conf):
                self.assertEqual(watch.read_agent("lead", watch.DEFAULT_LEAD), watch.DEFAULT_LEAD)
                self.assertEqual(
                    watch.read_agent("concierge", watch.DEFAULT_CONCIERGE),
                    watch.DEFAULT_CONCIERGE,
                )

    def test_unrelated_alert_does_not_reping_concierge_during_site_down_cooldown(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            conf = root / "conf"
            conf.mkdir()
            state_file = root / "state" / "watch.json"
            sent = []

            def fake_send(agent, text, dry):
                sent.append((agent, text, dry))

            t0 = 1_700_000_000.0
            with (
                mock.patch.object(watch, "CONF", conf),
                mock.patch.object(watch, "STATE", state_file),
                mock.patch.object(watch, "send", side_effect=fake_send),
                mock.patch.object(sys, "argv", ["watch.py"]),
            ):
                # 1. site_down opens at t0 -> pings lead AND concierge.
                with (
                    mock.patch.object(watch.time, "time", return_value=t0),
                    mock.patch.object(watch, "checks", return_value={"site_down": "down"}),
                ):
                    self.assertEqual(watch.main(), 0)
                self.assertEqual([a for a, _, _ in sent], [watch.DEFAULT_LEAD, watch.DEFAULT_CONCIERGE])

                # 2. 10 minutes later (within REPEAT_S), feedback_token opens while site_down
                #    remains open -> alerts lead only, must NOT re-ping concierge.
                sent.clear()
                with (
                    mock.patch.object(watch.time, "time", return_value=t0 + 600),
                    mock.patch.object(
                        watch,
                        "checks",
                        return_value={
                            "site_down": "down",
                            "feedback_token": "feedback GitHub token failing (1 github_error(s) in last 24h)",
                        },
                    ),
                ):
                    self.assertEqual(watch.main(), 0)
                self.assertEqual([a for a, _, _ in sent], [watch.DEFAULT_LEAD])
                self.assertIn("NEW: feedback GitHub token failing", sent[0][1])

                # 3. Past REPEAT_S -> site_down repeats and pings concierge again.
                sent.clear()
                with (
                    mock.patch.object(watch.time, "time", return_value=t0 + watch.REPEAT_S + 1),
                    mock.patch.object(
                        watch,
                        "checks",
                        return_value={
                            "site_down": "down",
                            "feedback_token": "feedback GitHub token failing (1 github_error(s) in last 24h)",
                        },
                    ),
                ):
                    self.assertEqual(watch.main(), 0)
                self.assertEqual([a for a, _, _ in sent], [watch.DEFAULT_LEAD, watch.DEFAULT_CONCIERGE])


if __name__ == "__main__":
    unittest.main()
