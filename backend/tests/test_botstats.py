"""The Bot page's analytics (app/botstats.py): streaks, clicks joined into entries, stake bands, groups and the route that serves them."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import botlog as B, botstats as S  # noqa: E402
from app.db import open_db  # noqa: E402

NOW = 1_800_000_000.0                      # 2027-01-15 08:00 UTC


def row(i, status="win", stake=100.0, side="CALL", symbol="EURUSD", net=None, payout=85.0, closed=None, **kw):
    ts = NOW - 10_000 + i * 120 if "ts" not in kw else kw.pop("ts")
    net = (stake * payout / 100 if status == "win" else -stake if status == "loss" else 0.0) if net is None else net
    return {"ts": ts, "closed": ts + 60 if closed is None else closed, "symbol": symbol, "name": symbol, "side": side, "stake": stake, "payout": payout, "status": status,
            "net": net, "strategy": "Zone", "step": 0, "sec": 60, "delay": None, "trend": None, "setup": None, "clicks": 1, **kw}


def test_streaks_ignore_draws_and_are_counted_and_priced():
    rows = [row(i, s) for i, s in enumerate(["win", "loss", "draw", "loss", "loss", "win", "win", "loss"])]
    r = S.build(rows, {}, now=NOW)
    st = r["streaks"]
    assert (st["loss"]["max"], st["win"]["max"], st["loss"]["count"], st["win"]["count"]) == (3, 2, 2, 2), "the draw inside the three losses does not break them"
    assert st["series"] and [n for _, n in st["series"]] == [1, -3, 2, -1]
    assert st["longest_loss"][0]["len"] == 3 and st["longest_loss"][0]["net"] == -300.0
    assert [(c["len"], c["count"], c["total"]) for c in st["loss_costs"]] == [(1, 1, 100.0), (3, 1, 300.0)]
    assert [x[:2] for x in st["loss_runs"]] == [[3, 300.0], [1, 100.0]], "every losing run, in time order, with what it lost"
    assert st["histogram"] == [{"len": 1, "win": 1, "loss": 1}, {"len": 2, "win": 1, "loss": 0}, {"len": 3, "win": 0, "loss": 1}]
    assert r["kpi"]["current"] == {"kind": "loss", "n": 1}


def test_after_losses_looks_at_the_trade_that_followed_exactly_k_losses():
    rows = [row(i, s) for i, s in enumerate(["loss", "loss", "win", "loss", "loss", "loss"])]
    assert S.after_losses(rows) == [{"k": 1, "n": 2, "wins": 0}, {"k": 2, "n": 2, "wins": 1}]


def test_clicks_on_one_trade_become_one_entry_and_raw_streaks_stay():
    base = NOW - 1000
    rows = [row(0, "loss", ts=base, closed=base + 60, strategy=None), row(1, "loss", ts=base + 2, closed=base + 62, strategy=None),
            row(2, "loss", ts=base + 3, closed=base + 63, strategy=None),
            row(3, "win", ts=base + 4, closed=base + 64, side="PUT", strategy=None),                      # the other direction: its own trade
            row(4, "win", ts=base + 90, closed=base + 150, strategy=None)]                                # after the first had closed
    r = S.build(rows, {}, now=NOW)
    assert r["counts"] == {"clicks": 5, "entries": 3, "open": 0, "unconfirmed": 0}
    assert r["kpi"]["staked"] == 500.0 and r["streaks"]["loss"]["max"] == 1 and r["raw_streaks"]["loss"]["max"] == 3
    assert r["streaks"]["longest_loss"][0]["max_stake"] == 300.0, "the clicks of one entry are added together"
    worst = next(x for x in r["raw_runs"] if x["kind"] == "loss")
    assert (worst["len"], worst["entries"], worst["stake_min"], worst["net"]) == (3, 1, 100.0, -300.0), "three losing clicks were one trade"
    assert S.build([row(0), row(1, closed=NOW)], {}, now=NOW)["counts"]["entries"] == 2, "the bot's trades are one per signal: never joined"


def test_money_stake_bands_and_recovery():
    rows = [row(0, "loss", 100), row(1, "loss", 220, step=1), row(2, "win", 480, step=2), row(3, "win", 100), row(4, "loss", 100), row(5, "loss", 100)]
    r = S.build(rows, {"open": 1}, now=NOW)
    k = r["kpi"]
    assert k["net"] == -27.0 and k["staked"] == 1100.0 and k["max_drawdown"] == 320.0 and k["lowest"]["net"] == -320.0
    assert k["best"]["net"] == 408.0 and k["profit_factor"] == round(493 / 520, 2)
    assert r["stakes"]["base"] == 100 and [(b["from"], b["to"], b["entries"]) for b in r["stakes"]["bands"]] == [(0.0, 100, 4), (100, 250, 1), (250, 600, 1)]
    assert r["stakes"]["recovery"] == {"losses": 3, "bigger": 2, "ratio": 2.19}
    assert r["stakes"]["flat_net"] == -230.0, "two wins at 85 and four losses of 100"
    assert [s["key"] for s in r["steps"]] == ["0", "1", "2"] and r["counts"]["open"] == 1
    assert r["equity"][-1][1] == -27.0


def test_direction_timing_trend_and_calendar_groups():
    rows = [row(0, "win", side="CALL", delay=1.0, trend=1, setup="zone"), row(1, "loss", side="PUT", delay=-1.0, trend=1, sec=15), row(2, "win", side="PUT", delay=30.0, trend=0, symbol="GBPJPY")]
    r = S.build(rows, {}, tz_min=330, now=NOW)
    assert [(g["key"], g["entries"]) for g in r["sides"]] == [("CALL", 1), ("PUT", 2)]
    assert [g["key"] for g in r["delay"]] == ["Before the close", "0-2 s after the open", "Later than 15 s"]
    assert [g["key"] for g in r["trend"]] == ["With the trend", "Against the trend", "No clear trend"] and r["setups"][0]["key"] == "zone"
    assert [g["key"] for g in r["expiry"]] == ["Up to 30 seconds", "About 1 minute"]
    assert [p["key"] for p in r["pairs"]] == ["GBPJPY", "EURUSD"] and r["pairs"][1]["max_loss"] == 1
    assert len(r["hours"]) == 24 and sum(h["entries"] for h in r["hours"]) == 3 and sum(c["entries"] for c in r["cells"]) == 3
    assert r["days"][0]["clicks"] == 3 and r["values"]["stake"] == {"max": 100, "min": 100, "avg": 100.0, "median": 100}


def test_a_long_history_is_thinned_and_keeps_its_extremes():
    rows = [row(i, "loss" if i != 700 else "win", stake=1.0, net=-1.0 if i != 700 else 500.0) for i in range(2000)]
    eq = S.build(rows, {}, now=NOW)["equity"]
    assert len(eq) <= 520 and {-700.0, -200.0} <= {v for _, v in eq} and eq[-1][1] == -1499.0, "the bottom, the jump and the end are kept"


def test_a_quotex_pair_is_named_even_when_the_feed_never_named_it():
    db = open_db(":memory:")
    db.execute("INSERT INTO broker_trades (id, symbol, direction, amount, open_t, close_t, payout, profit, status, is_demo) VALUES ('1', 'EURNZD_otc', 'PUT', 10, ?, ?, 88, 8.8, 'win', 1)", (NOW - 90, NOW - 30))
    rows, _ = S.quotex_rows(db, "demo")
    assert rows[0]["name"] == "EUR/NZD (OTC)" and S.quotex_rows(db, "demo", names={"EURNZD_otc": "Euro Kiwi"})[0][0]["name"] == "Euro Kiwi"
    assert S.quotex_rows(db, "live")[0] == [] and S.pretty("Chainlink") == "Chainlink"


def test_nothing_finished_is_an_empty_report():
    r = S.build([], {"open": 2}, now=NOW)
    assert r["kpi"] is None and r["counts"]["open"] == 2


def test_the_extensions_report_feeds_the_analytics():
    db = open_db(":memory:")
    t = {"sig": "c5-60-1799990000", "ts": 1799990061.5, "symbol": "EURUSD_otc", "name": "EUR/USD (OTC)", "side": "PUT", "stake": 220, "payout": 88, "status": "draw",
         "why": "▼ PUT - With the trend · MTG step 2", "closedAt": 1799990120, "strategy": "Zone"}
    B.BotLog(db).report([t], [], {"pair": "EUR/USD (OTC)", "trend": -1, "step": 2, "owed": 320}, now=NOW)
    rows, other = S.bot_rows(db)
    assert rows[0]["status"] == "draw", "the extension's draw is a refund, not an unconfirmed trade"
    assert rows[0]["delay"] == 1.5 and rows[0]["step"] == 2 and rows[0]["sec"] == 58.5 and other == {"open": 0, "unconfirmed": 0}
    s = B.BotLog(db).status(now=NOW)
    assert (s["pair"], s["trend"], s["step"], s["owed"]) == ("EUR/USD (OTC)", -1, 2, 320)


def test_the_analytics_route():
    from test_auth import _cleanup
    try:
        _route_checks()
    finally:
        _cleanup()


def _route_checks():
    from test_auth import ADMIN, ADMIN_PW, H, _client, _main
    main = _main(QXS_ENV="production", QXS_SECRET_KEY="k" * 32, QXS_ADMIN_USER=ADMIN, QXS_ADMIN_PASSWORD=ADMIN_PW)
    adm = _client(main)
    assert _client(main).get("/api/bot/analytics").status_code == 401
    assert adm.post("/api/auth/login", json={"username": ADMIN, "password": ADMIN_PW}).status_code == 200
    tok = {"Authorization": f"Bearer {adm.post('/api/tokens', json={'label': 'bot'}, headers=H).json()['secret']}"}
    assert _client(main).get("/api/bot/analytics", headers={**tok, **H}).status_code in (401, 403), "the extension's token reaches no other private page"
    got = adm.get("/api/bot/analytics").json()
    assert got["source"] == "bot" and got["kpi"] is None
    assert adm.get("/api/bot/analytics?source=quotex&account=demo&days=7&tz=330").json()["source"] == "quotex"
    assert adm.get("/api/bot/analytics?source=other").status_code == 400
