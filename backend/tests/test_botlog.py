"""The Bot page's data: what the extension reports is cleaned, stored once, updated in place, and summarised honestly (win rate against break-even, per account)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import botstats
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
    z = b.overview(now=NOW, strategy="Zone")
    assert z["all"]["finished"] == 2 and {t["strategy"] for t in z["trades"]} == {"Zone"} and z["looked_at"] == 0
    assert {r["strategy"] for r in z["by_strategy"]} == {"Zone", "Scalper", "unknown"}, "every strategy stays listed, so another can be picked"
    assert b.overview(now=NOW, strategy="unknown")["all"]["finished"] == 1 and b.overview(now=NOW, strategy="Scalper")["looked_at"] == 1
    assert [r["strategy"] for r in botstats.bot_rows(b.db, strategy="Zone")[0]] == ["Zone", "Zone"]


def test_a_strategy_is_not_available_to_the_bot_until_someone_makes_it_so():
    from app.engine import Engine
    e = Engine(":memory:", seed_builtins=True)
    sid = e.repo.list()[0]["id"]
    assert e.repo.get(sid)["bot"] is False and e.strategy_meta[sid]["bot"] is False and all(not s["bot"] for s in e.repo.list())
    e.set_strategy_bot(sid, True)
    assert e.repo.get(sid)["bot"] is True and e.strategy_meta[sid]["bot"] is True
    assert [s["id"] for s in e.repo.list() if s["bot"]] == [sid] and [x for x in e.strategy_summary() if x["id"] == sid][0]["bot"] is True
    e.set_strategy_bot(sid, False)
    assert e.strategy_meta[sid]["bot"] is False
    try:
        e.set_strategy_bot(99999, True)
        assert False, "an unknown strategy must be refused"
    except Exception as ex:
        assert "not found" in str(ex)


def test_the_extension_token_reaches_only_the_bots_own_routes():
    assert "/api/bot/report" in auth.BEARER_PATHS and "/api/bot/setup" in auth.BEARER_PATHS
    for private in ("/api/bot", "/api/bot/log", "/api/guard", "/api/moneymgmt", "/api/strategies", "/api/trades"):
        assert private not in auth.BEARER_PATHS, private
    assert auth.match("GET", "/api/bot/setup") == ("any", "menu.bot")


def test_the_bot_setup_route_works_with_an_extension_token_and_lists_only_what_was_made_available():
    from test_auth import _cleanup
    try:
        _setup_route_checks()
    finally:
        _cleanup()


def _setup_route_checks():
    from test_auth import ADMIN, ADMIN_PW, H, _client, _main
    main = _main(QXS_ENV="production", QXS_SECRET_KEY="k" * 32, QXS_ADMIN_USER=ADMIN, QXS_ADMIN_PASSWORD=ADMIN_PW)
    adm = _client(main)
    assert adm.post("/api/auth/login", json={"username": ADMIN, "password": ADMIN_PW}).status_code == 200
    assert adm.post("/api/users", json={"username": "tina", "password": "tina-pass-12345", "role": "trader", "must_change_pw": False}, headers=H).status_code == 200
    tr = _client(main)
    assert tr.post("/api/auth/login", json={"username": "tina", "password": "tina-pass-12345"}).status_code == 200
    secret = tr.post("/api/tokens", json={"label": "bot"}, headers=H).json()["secret"]
    tok = {"Authorization": f"Bearer {secret}"}
    ext = _client(main)

    sid = next(s["id"] for s in adm.get("/api/strategies").json() if s["status"] in ("live", "paper"))
    assert ext.get("/api/bot/setup", headers=tok).status_code == 200, "the token reaches the bot's own route"
    assert ext.get("/api/bot/setup?account=nope", headers=tok).status_code == 400
    assert ext.get("/api/bot/setup").status_code == 401, "no token, no answer"
    for path in ("/api/guard", "/api/moneymgmt", "/api/strategies", "/api/library", "/api/bot"):
        assert ext.get(path, headers=tok).status_code == 401, f"a token must not reach {path}"
    assert ext.put(f"/api/strategies/{sid}/bot", json={"on": True}, headers={**tok, **H}).status_code == 401

    # nothing is available until staff switch it on, and a trader cannot switch a shared strategy on
    assert ext.get("/api/bot/setup", headers=tok).json()["strategies"] == []
    assert tr.put(f"/api/strategies/{sid}/bot", json={"on": True}, headers=H).status_code in (403, 404)
    assert adm.put(f"/api/strategies/{sid}/bot", json={"on": True}, headers=H).status_code == 200
    assert next(s for s in adm.get("/api/strategies").json() if s["id"] == sid)["bot"] is True

    # on, but this trader must also be one who receives the strategy (staff-only testing strategies stay hidden from them)
    assert adm.post(f"/api/strategies/{sid}/audience", json={"audience": "admin"}, headers=H).status_code == 200
    assert ext.get("/api/bot/setup", headers=tok).json()["strategies"] == []
    assert adm.post(f"/api/strategies/{sid}/audience", json={"audience": "everyone"}, headers=H).status_code == 200
    got = ext.get("/api/bot/setup?account=live&tz=330", headers=tok).json()
    assert [s["id"] for s in got["strategies"]] == [sid] and got["chart"] is None

    # the timeframe of the chart open on the trader's own Quotex tab
    uid = ext.get("/api/me", headers=tok).json()["user"]["id"]
    main.engine.user_sel[uid] = {"symbol": "EURUSD_otc", "period": 300, "at": __import__("time").time() - 4}
    chart = ext.get("/api/bot/setup", headers=tok).json()["chart"]
    assert chart["tf"] == 300 and chart["symbol"] == "EURUSD_otc" and 3 <= chart["age"] < 30

    # a 15 second chart is reported as it is (signals exist only for 1, 5 and 15 minutes; the bot does not filter by it)
    main.engine.user_sel[uid]["shown"] = 15
    assert ext.get("/api/bot/setup", headers=tok).json()["chart"]["tf"] == 15
    assert ext.get("/api/bot/setup", headers=tok).json()["activity"] == {}, "nothing made yet: the panel can say the strategy has not fired"

    assert ext.get("/api/bot/setup", headers=tok).json()["probe"] == {}
    main.engine.bot_probe[sid] = {"n": 12, "reason": "no confluence", "dir": "SKIP", "sym": "EURUSD_otc", "tf": 60, "t": 1.0}
    assert ext.get("/api/bot/setup", headers=tok).json()["probe"][str(sid)]["reason"] == "no confluence", "what the strategy last answered"
    # the answer for the pair and timeframe on the user's own chart wins over the latest answer for some other pair
    main.engine.bot_probe_pairs[(sid, "NZDJPY_otc", 15)] = {"n": 30, "reason": "mine", "dir": "SKIP", "sym": "NZDJPY_otc", "tf": 15, "t": __import__("time").time()}
    main.engine.user_sel[uid]["symbol"], main.engine.user_sel[uid]["shown"] = "NZDJPY_otc", 15
    p = ext.get("/api/bot/setup", headers=tok).json()["probe"][str(sid)]
    assert p["reason"] == "mine" and p["mine"] is True, p
    main.engine.user_sel[uid]["symbol"] = "OTHER_otc"
    p = ext.get("/api/bot/setup?symbol=NZDJPY_otc&tf=15", headers=tok).json()["probe"][str(sid)]
    assert p["reason"] == "mine" and p["mine"] is True, "the pair the bot reads off the page decides which answer is shown"
    assert main.engine.bot_wanted.get(("NZDJPY_otc", 15)), "and it is judged on fast candles for a while"
    assert ext.get("/api/bot/setup?symbol=NZDJPY_otc&tf=15", headers=tok).json()["hist"] is None, "no history received for the pair yet"
    main.engine.hist_notes["NZDJPY_otc"] = {"asset": "NZDJPY_otc", "rows": 195, "tf": 15, "new": 190, "to": 1_700_000_000, "at": 1_700_000_100, "result": "seeded"}
    assert ext.get("/api/bot/setup?symbol=NZDJPY_otc&tf=15", headers=tok).json()["hist"] == {"rows": 195, "tf": 15, "new": 190, "to": 1_700_000_000, "at": 1_700_000_100, "result": "seeded"}
    main.engine.contrib_seen[int(uid)] = {"state": "wait", "at": 1_700_000_050, "items": 2}
    assert ext.get("/api/bot/setup", headers=tok).json()["hist_seen"] == {"state": "wait", "at": 1_700_000_050, "items": 2}, "what the Sniffer's last history was answered with"
    assert ext.get("/api/bot/setup?symbol=bad%20name!&tf=15", headers=tok).status_code == 200 and ("bad name!", 15) not in main.engine.bot_wanted
    p = ext.get("/api/bot/setup", headers=tok).json()["probe"][str(sid)]
    assert p["reason"] == "no confluence" and p["mine"] is False, p

    # the bot's signal feed is reachable with the token, and nobody else's strategies are in it
    main.engine._bot_feed([_sig(sid)])
    feed = ext.get("/api/bot/signals?after=0", headers=tok).json()
    assert [x["strategy_id"] for x in feed["events"]] == [sid] and feed["seq"] == 1 and "feed_age" in feed
    assert ext.get("/api/bot/setup", headers=tok).json()["activity"][str(sid)]["n"] == 1, "what the server made lately, per strategy"
    assert tr.get("/api/bot/signals").status_code == 200 and ext.get("/api/bot/signals").status_code == 401
    # long poll: a signal that already exists is answered at once; an empty feed is held for `wait`; a new signal ends the wait early
    import threading
    import time as _t
    t0 = _t.time(); got = ext.get("/api/bot/signals?after=0&wait=5", headers=tok).json(); assert _t.time() - t0 < 1.0 and len(got["events"]) == 1, "already there: no waiting"
    t0 = _t.time(); got = ext.get(f"/api/bot/signals?after={feed['seq']}&wait=0.6", headers=tok).json(); assert 0.5 <= _t.time() - t0 < 2.0 and got["events"] == [], "nothing new: held for about wait"
    threading.Timer(0.3, lambda: main.engine._bot_feed([_sig(sid)])).start()
    t0 = _t.time(); got = ext.get(f"/api/bot/signals?after={feed['seq']}&wait=10", headers=tok).json(); dt = _t.time() - t0
    assert 0.2 <= dt < 2.0 and len(got["events"]) == 1 and got["seq"] == feed["seq"] + 1, ("a new signal ends the wait at once", dt)

    # the admin switches "Bot" off for this user: the same token is refused on every bot route at once, and /api/me tells the extension so
    uid = next(u["id"] for u in adm.get("/api/users").json() if u["username"] == tr.get("/api/me").json()["user"]["username"])
    assert ext.get("/api/me", headers=tok).json()["features"]["menu.bot"] is True
    assert adm.put(f"/api/users/{uid}/features", json={"overrides": {"menu.bot": False}}, headers=H).status_code == 200
    assert ext.get("/api/me", headers=tok).json()["features"]["menu.bot"] is False
    off = [ext.get("/api/bot/signals?after=0", headers=tok), ext.get("/api/bot/setup", headers=tok), ext.post("/api/bot/report", json={"trades": [], "decisions": [], "status": None}, headers={**H, **tok}),
           ext.post("/api/bot/chart", json={"symbol": "EURUSD_otc", "tf": 60, "candles": []}, headers={**H, **tok})]
    assert [r.status_code for r in off] == [403, 403, 403, 403], [r.text for r in off]
    assert adm.put(f"/api/users/{uid}/features", json={"overrides": {}}, headers=H).status_code == 200
    assert ext.get("/api/bot/signals?after=0", headers=tok).status_code == 200

    # the bot's settings are saved to the account with the token, and only that account gets them back
    got = ext.get("/api/bot/settings", headers=tok).json()
    assert got == {"user": uid, "settings": {}}
    demo = {"stake": 500, "recovery": "mtg", "mtgSteps": 1}
    assert ext.post("/api/bot/settings", json={"settings": {"demo": demo, "panel": {"voice": "off"}}}, headers=tok).status_code == 200
    assert ext.post("/api/bot/settings", json={"settings": {"panel": {"voice": "all"}}}, headers=tok).status_code == 200
    assert ext.get("/api/bot/settings", headers=tok).json()["settings"] == {"demo": demo, "panel": {"voice": "all"}}, "only the groups sent are replaced"
    assert tr.get("/api/bot/settings").json()["settings"]["demo"] == demo, "the same account, signed in on the website"
    assert adm.get("/api/bot/settings").json()["settings"] == {}, "another account sees its own"
    for bad in ({"settings": {"enabled": {"on": True}}}, {"settings": {"demo": {"allow": "x" * 5000}}}, {"settings": {"demo": "500"}}):
        assert ext.post("/api/bot/settings", json=bad, headers=tok).status_code in (400, 422), bad
    assert ext.get("/api/bot/settings").status_code == 401
    assert adm.put(f"/api/users/{uid}/features", json={"overrides": {"menu.bot": False}}, headers=H).status_code == 200
    assert ext.get("/api/bot/settings", headers=tok).status_code == 403, "the bot switched off for this user"
    assert adm.put(f"/api/users/{uid}/features", json={"overrides": {}}, headers=H).status_code == 200

    # withdrawing it takes it off the list again
    assert adm.put(f"/api/strategies/{sid}/bot", json={"on": False}, headers=H).status_code == 200
    assert ext.get("/api/bot/setup", headers=tok).json()["strategies"] == []


def _sig(sid, sym="EURUSD_otc", direction="CALL", mode="live", n=1):
    return {"id": 1000 + n, "strategy_id": sid, "symbol": sym, "tf": 60, "direction": direction, "tier": "A", "strength": 0.7, "score": 0.7, "agree": 3, "status": "pending", "entry": 1.1,
            "exit": None, "basis_t": 100, "target_t": 160, "sentiment": None, "factors": [{"name": "rsi", "vote": 1.0, "weight": 1.0, "note": "oversold"}], "mode": mode}


def test_the_bot_feed_carries_every_signal_of_the_strategies_made_available_to_it():
    from app.engine import Engine
    e = Engine(":memory:", seed_builtins=True)
    a, b, c = [s["id"] for s in e.repo.list()][:3]
    e.set_strategy_bot(a, True); e.set_strategy_bot(b, True)
    e._bot_feed([_sig(a, n=1), _sig(b, mode="paper", n=2), _sig(c, n=3)])            # same pair and side: an alert would show only one of them, and c is not available to the bot
    got = e.bot_events_since(0)
    assert [x["strategy_id"] for x in got] == [a, b], "both, not only the strongest; the unavailable one never"
    assert all(x["bot"] is True and x["kind"] == "signal" and x["also"] == [] for x in got)
    assert got[0]["mode"] == "live" and got[1]["mode"] == "paper", "a paper strategy reaches the bot, labelled as paper"
    assert e.notify_log == [] and e.seq == 0, "nothing reaches the alert feed (no card, no sound)"
    e._bot_feed([_sig(a, n=4)])
    assert [x["seq"] for x in e.bot_events_since(2)] == [3] and e.bot_events_since(99) == [] and e.bot_events_since(None) == []
    e.is_muted = lambda sid: sid == a                                                     # a muted strategy is still delivered, and says so
    e._bot_feed([_sig(a, n=5)])
    assert e.bot_events_since(3)[-1]["muted"] is True


def test_the_preview_chart_route_needs_the_token_and_the_strategy_to_be_offered_to_the_bot():
    from test_auth import _cleanup
    try:
        _preview_route_checks()
    finally:
        _cleanup()


def _preview_route_checks():
    from test_auth import ADMIN, ADMIN_PW, H, _client, _main
    main = _main(QXS_ENV="production", QXS_SECRET_KEY="k" * 32, QXS_ADMIN_USER=ADMIN, QXS_ADMIN_PASSWORD=ADMIN_PW)
    adm = _client(main)
    assert adm.post("/api/auth/login", json={"username": ADMIN, "password": ADMIN_PW}).status_code == 200
    tok = {"Authorization": f"Bearer {adm.post('/api/tokens', json={'label': 'bot'}, headers=H).json()['secret']}"}
    ext = _client(main)
    url, body = "/api/bot/chart", {"symbol": "NZDJPY_otc", "tf": 15, "candles": [[1_700_000_010 + 15 * i, 1.0, 1.2, 0.9, 1.1] for i in range(5)]}
    assert ext.post(url, json=body, headers=H).status_code == 401
    got = ext.post(url, json=body, headers={**tok, **H}).json()
    assert got["ok"] is False and "not available" in got["why"], "not until staff offer the strategy to the bot"
    sid = next(s["id"] for s in adm.get("/api/strategies").json() if s["key"] == "structure-shift-zones")
    assert adm.put(f"/api/strategies/{sid}/bot", json={"on": True}, headers=H).status_code == 200
    got = ext.post(url, json=body, headers={**tok, **H}).json()
    assert got["ok"] is True and got["symbol"] == "NZDJPY_otc" and got["tf"] == 15 and got["have"] == 5 and got["signals"] == []
    assert main.engine.bot_wanted.get(("NZDJPY_otc", 15)), "a previewed chart is judged on fast candles too"
    judged = ext.post(url, json={**body, "strategy": sid}, headers={**tok, **H}).json()
    assert judged["ok"] and judged["judged"]["supported"] and judged["judged"]["signal"] is None and "zones" not in judged, judged
    assert ext.post(url, json={**body, "strategy": 999999}, headers={**tok, **H}).json()["ok"] is False
    # the candle meter: the newest candle is still running. Zones are read from the finished ones; any other strategy says how much of its rule the running one meets
    long = {**body, "candles": [[1_700_000_010 + 15 * i, 1.0 + i % 7 * 0.01, 1.2, 0.9, 1.05 + i % 5 * 0.01] for i in range(90)], "look": True}
    zones = ext.post(url, json={**long, "strategy": sid}, headers={**tok, **H}).json()
    assert zones["look"] is True and zones["judged"]["watch"] is not None and "meter" not in zones["judged"] and zones["judged"]["signal"] is None, zones
    assert zones["judged"]["t"] == long["candles"][-2][0], "judged on the finished candles"
    for key in ("trap-trading", "confluence-5"):
        other = next(s["id"] for s in adm.get("/api/strategies").json() if s["key"] == key)
        assert adm.put(f"/api/strategies/{other}/bot", json={"on": True}, headers=H).status_code == 200
        got = ext.post(url, json={**long, "strategy": other}, headers={**tok, **H}).json()
        meter = got["judged"]["meter"]
        assert got["judged"]["signal"] is None and 0 <= meter["pct"] <= 100 and meter["side"] in (None, "CALL", "PUT") and meter["checks"] and all(c["name"] for c in meter["checks"]), got
        assert bool(meter["note"]) is (key == "trap-trading"), meter
    assert ("NZDJPY_otc", 15) not in main.engine.series, "looking stores nothing"
    assert ("NZDJPY_otc", 15) not in main.engine.series, "the candles sent for the preview are not stored"
    assert ext.post(url, json={**body, "symbol": "bad name!"}, headers={**tok, **H}).status_code == 422
    assert ext.post(url, json={**body, "candles": [[1, 0, 1, 1, 1]]}, headers={**tok, **H}).status_code == 400
    assert ext.post(url, json={**body, "candles": body["candles"] * 300}, headers={**tok, **H}).status_code == 422
