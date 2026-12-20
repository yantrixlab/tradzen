"""The Bot page's data: what the extension reports is cleaned, stored once, updated in place, and summarised honestly (win rate against break-even, per account)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import auth, botlog as B  # noqa: E402
from app.db import open_db, open_user_db  # noqa: E402

NOW = 1_800_000_000.0                      # a fixed "now"; 2027-01-15 08:00 UTC


def trade(sig, status="win", net=8.5, account="demo", ts=NOW - 100, stake=10.0, payout=85.0, **kw):
    return {"sig": sig, "ts": ts, "account": account, "symbol": "EURUSD_otc", "name": "EUR/USD (OTC)", "side": "CALL", "stake": stake, "payout": payout, "status": status, "net": net,
            "strategy": "Zone", "why": "3 factors agree", **kw}


def decision(sig, code="payout", action="skip", ts=NOW - 100, **kw):
    return {"sig": sig, "ts": ts, "name": "EUR/USD (OTC)", "side": "CALL", "action": action, "code": code, "why": "payout too low", "explain": "A bias, not a forecast.", "account": "demo", **kw}


def log():
    return B.BotLog(open_db(":memory:"))


def test_a_trade_is_stored_once_and_updated_in_place():
    b = log()
    assert b.report([trade("1", status="open", net=None)], [], None, now=NOW)["trades"] == 1
    b.report([trade("1", status="win", net=8.5)], [], None, now=NOW)                        # the same signal, now settled
    o = b.overview(now=NOW)
    assert len(o["trades"]) == 1 and o["trades"][0]["status"] == "win" and o["trades"][0]["net"] == 8.5 and o["all"]["wins"] == 1


def test_the_same_decision_reported_twice_is_stored_once():
    b = log()
    b.report([], [decision("1"), decision("1")], None, now=NOW)
    b.report([], [decision("1")], None, now=NOW)
    assert b.overview(now=NOW)["looked_at"] == 1


def test_unusable_rows_are_dropped_and_odd_values_are_clamped():
    b = log()
    bad = [{"sig": "", "symbol": "X", "side": "CALL", "ts": NOW, "stake": 1}, {"sig": "2", "symbol": "X", "side": "SIDEWAYS", "ts": NOW, "stake": 1}, {"sig": "3", "symbol": "X", "side": "PUT", "ts": NOW, "stake": -5},
           {"sig": "4", "symbol": "X", "side": "PUT", "ts": NOW, "stake": float("nan")}, "junk", None,
           trade("5", status="exploded", account="paper", why="x" * 5000)]
    assert b.report(bad, [{"sig": "", "ts": NOW}, {"ts": "now"}, 7], None, now=NOW) == {"ok": True, "trades": 1, "decisions": 0}
    t = b.overview(now=NOW)["trades"][0]
    assert t["status"] == "unknown" and t["account"] == "demo" and len(t["why"]) == 400


def test_the_record_is_judged_against_break_even_and_says_unclear_when_it_is():
    b = log()
    b.report([trade(str(i), "win" if i < 6 else "loss", 8.5 if i < 6 else -10) for i in range(10)], [], None, now=NOW)
    a = b.overview(now=NOW)["all"]
    assert a["finished"] == 10 and a["wins"] == 6 and a["losses"] == 4 and a["win_rate"] == 0.6
    assert abs(a["break_even"] - 1 / 1.85) < 1e-9 and a["net"] == round(6 * 8.5 - 40, 2)
    assert a["verdict"] == "unclear"                                                         # 10 trades can never prove an edge
    big = log()
    big.report([trade(str(i), "win" if i % 2 else "loss", 8.5 if i % 2 else -10) for i in range(400)], [], None, now=NOW)
    assert big.overview(now=NOW)["all"]["verdict"] in ("unclear", "below")                   # 50% at 85% payout is below the 54% needed
    losing = log()
    losing.report([trade(str(i), "win" if i % 5 == 0 else "loss", 8.5 if i % 5 == 0 else -10) for i in range(300)], [], None, now=NOW)
    assert losing.overview(now=NOW)["all"]["verdict"] == "below"


def test_demo_and_live_are_kept_apart():
    b = log()
    b.report([trade("1", account="demo", net=8.5), trade("2", "loss", -10, account="live"), trade("3", account="live", net=8.5)], [], None, now=NOW)
    o = b.overview(now=NOW)
    assert o["by_account"]["demo"]["trades"] == 1 and o["by_account"]["live"]["trades"] == 2 and o["by_account"]["live"]["net"] == -1.5
    only = b.overview("live", now=NOW)
    assert {t["account"] for t in only["trades"]} == {"live"} and only["all"]["trades"] == 2


def test_open_and_unconfirmed_trades_do_not_count_as_results():
    b = log()
    b.report([trade("1", "open", None), trade("2", "unconfirmed", None), trade("3", "refund", 0.0), trade("4", "win", 8.5)], [], None, now=NOW)
    a = b.overview(now=NOW)["all"]
    assert a["open"] == 1 and a["unconfirmed"] == 1 and a["refunds"] == 1 and a["finished"] == 1 and a["win_rate"] == 1.0 and a["net"] == 8.5


def test_skips_are_counted_by_reason_and_today_follows_the_callers_clock():
    b = log()
    b.report([trade("1", ts=NOW - 100), trade("2", ts=NOW - 3 * 86400)], [decision("1", "payout"), decision("2", "payout", ts=NOW - 50), decision("3", "late"), decision("4", "trade", "trade")], None, now=NOW)
    o = b.overview(now=NOW)
    assert o["skips"][0] == {"code": "payout", "n": 2} and o["taken"] == 1 and o["looked_at"] == 4
    assert o["today"]["trades"] == 1 and len(o["per_day"]) == 2
    assert b.overview(days=1, now=NOW)["all"]["trades"] == 1


def test_status_is_online_only_while_the_extension_keeps_reporting():
    b = log()
    assert b.status(NOW) == {"seen": None, "online": False}
    b.report([], [], {"enabled": True, "account": "live", "mode": "auto", "killed": None, "armed": True, "version": "0.1.0", "balance": 123.4, "text": "waiting"}, now=NOW)
    s = b.status(NOW + 5)
    assert s["online"] and s["account"] == "live" and s["enabled"] and s["armed"] and s["balance"] == 123.4
    assert not b.status(NOW + 120)["online"]
    b.report([], [], {"account": "weird", "mode": "x", "killed": "y" * 999}, now=NOW)
    s = b.status(NOW)
    assert s["account"] == "demo" and s["mode"] == "confirm" and len(s["killed"]) == 300


def test_old_rows_are_trimmed_and_clear_forgets_everything():
    b = log()
    for k in range(3):
        b.report([trade(f"{k}-{i}", ts=NOW - i) for i in range(400)], [], None, now=NOW)
    n = len(b.overview(limit=1000, now=NOW)["trades"])
    assert n == 1000                                         # the page asks for at most 1000
    assert b.clear() == 1200 and b.overview(now=NOW)["all"]["trades"] == 0


def test_every_user_has_their_own_log():
    a, c = B.BotLog(open_user_db(":memory:")), B.BotLog(open_user_db(":memory:"))
    a.report([trade("1")], [], None, now=NOW)
    assert a.overview(now=NOW)["all"]["trades"] == 1 and c.overview(now=NOW)["all"]["trades"] == 0


def test_the_routes_are_behind_sign_in_and_their_own_switch():
    assert auth.match("POST", "/api/bot/report") == ("any", "menu.bot")
    assert auth.match("GET", "/api/bot") == ("any", "menu.bot")
    assert auth.match("DELETE", "/api/bot/log") == ("any", "menu.bot")


def test_the_record_is_also_totalled_per_strategy():
    b = log()
    b.report([trade("1", strategy="Zone"), trade("2", "loss", -10, strategy="Zone"), trade("3", strategy="Scalper"), trade("4", strategy="")], [decision("9", strategy="Scalper")], None, now=NOW)
    o = b.overview(now=NOW)
    by = {r["strategy"]: r for r in o["by_strategy"]}
    assert set(by) == {"Zone", "Scalper", "unknown"} and by["Zone"]["finished"] == 2 and by["Zone"]["wins"] == 1 and by["Zone"]["net"] == -1.5
    assert o["by_strategy"][0]["strategy"] == "Zone", "the one with most finished trades first"
    assert o["decisions"][0]["strategy"] == "Scalper"
