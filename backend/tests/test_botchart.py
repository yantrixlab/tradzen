"""The Bot page's chart of one trade (app/botchart.py) and the admin's side-by-side comparison of accounts. Each account sees only its own trades; comparing is admin only."""
import time


def test_a_bot_trade_on_its_chart_and_the_accounts_side_by_side():
    from test_auth import _cleanup
    try:
        _checks()
    finally:
        _cleanup()


def _checks():
    from test_auth import ADMIN, ADMIN_PW, H, _client, _main
    from test_takeover import at, frame
    main = _main(QXS_ENV="production", QXS_SECRET_KEY="k" * 32, QXS_ADMIN_USER=ADMIN, QXS_ADMIN_PASSWORD=ADMIN_PW)
    adm = _client(main)
    assert adm.post("/api/auth/login", json={"username": ADMIN, "password": ADMIN_PW}).status_code == 200
    for name in ("tina", "nina"):
        assert adm.post("/api/users", json={"username": name, "password": f"{name}-pass-12345", "role": "trader", "must_change_pw": False}, headers=H).status_code == 200
    ids = {u["username"]: u["id"] for u in adm.get("/api/users").json()}
    tr = _client(main)
    assert tr.post("/api/auth/login", json={"username": "tina", "password": "tina-pass-12345"}).status_code == 200
    tok = {"Authorization": "Bearer " + tr.post("/api/tokens", json={"label": "bot"}, headers=H).json()["secret"]}
    ext = _client(main)

    # the server holds the chart of test_takeover; a CALL was signalled on the 07:58 candle
    sid = next(i for i, d in main.engine.strategies.items() if d["key"] == "structure-shift-zones")
    name, t0 = main.engine.names[sid], int(time.time() // 60 - 200) * 60
    df = frame()
    with main.engine.db:
        main.engine.db.executemany("INSERT INTO candles (symbol, tf, ts, o, h, l, c, ticks, source) VALUES ('USDBRL_otc', 60, ?, ?, ?, ?, ?, 1, 'test')",
                                   [(t0 + int(r.t), r.open, r.high, r.low, r.close) for r in df.itertuples()])
    basis = t0 + at("07:58") * 60
    sig = f"c{sid}-60-{basis}"
    trade = {"sig": sig, "ts": basis + 60.6, "account": "demo", "symbol": "USDBRL_otc", "name": "USD/BRL (OTC)", "side": "CALL", "stake": 100, "payout": 90, "status": "win",
             "net": 90, "strategy": name, "sec": 59, "why": "short line"}
    decision = {"sig": sig, "ts": basis + 60.6, "account": "demo", "name": "USD/BRL (OTC)", "side": "CALL", "action": "trade", "code": "trade", "why": "CALL", "explain": "the long explanation"}
    send = lambda trades, decisions=(): ext.post("/api/bot/report", json={"trades": trades, "decisions": list(decisions), "status": {"account": "demo"}}, headers={**H, **tok})     # noqa: E731
    assert send([trade], [decision]).status_code == 200

    d = tr.get(f"/api/bot/trade?sig={sig}").json()
    assert (d["tf"], d["signal_t"], d["strategy"]["id"]) == (60, basis, sid) and d["candles"][0][0] <= basis < d["candles"][-1][0]
    assert d["decision"]["explain"] == "the long explanation" and d["strategy"]["description"]
    # with no price reported and no broker record, the candles give the nearest one, and say so
    assert d["entry"] == {"price": float(df.open.iloc[at("07:59")]), "source": "candle"} and d["exit"] == {"price": float(df.close.iloc[at("07:59")]), "source": "candle"}
    an = d["analysis"]
    assert an["ok"] and an["read"] == "CALL" and an["setups"] and all(s["text"] for s in an["setups"]), an
    assert an["candle"]["colour"] == "green" and an["candle"]["close"] == float(df.close.iloc[at("07:58")]) and an["swings"] and an["zones"] and an["trend"] in (-1, 1)

    assert send([{**trade, "price": 0.1617}]).status_code == 200
    assert tr.get(f"/api/bot/trade?sig={sig}").json()["entry"] == {"price": 0.1617, "source": "bot"}
    main.engine.user(ids["tina"]).trades.on_item({"n": "s_orders/close", "dir": "in", "d": {"deals": [{
        "id": "q1", "asset": "USDBRL_otc", "amount": 100, "command": 0, "isDemo": 1, "profit": 90, "percentProfit": 90, "openPrice": 0.16171, "closePrice": 0.16188,
        "openTimestamp": basis + 61, "closeTimestamp": basis + 120}]}})
    d = tr.get(f"/api/bot/trade?sig={sig}").json()
    assert d["entry"] == {"price": 0.16171, "source": "broker"} and d["exit"] == {"price": 0.16188, "source": "broker"} and d["end_t"] == basis + 120, d

    # a strategy without zones has a chart but no reading of it
    other = {**trade, "sig": f"c999999-60-{basis}", "strategy": "Something else", "ts": basis + 61}
    assert send([other]).status_code == 200
    d = tr.get(f"/api/bot/trade?sig={other['sig']}").json()
    assert d["analysis"] is None and d["candles"] and d["decision"] is None

    # each account sees its own; the admin may look at anyone's
    assert tr.get("/api/bot/trade?sig=nothing").status_code == 404 and adm.get(f"/api/bot/trade?sig={sig}").status_code == 404
    assert adm.get(f"/api/users/{ids['tina']}/bot-trade?sig={sig}").json()["entry"]["source"] == "broker"
    assert adm.get(f"/api/users/{ids['nina']}/bot-trade?sig={sig}").status_code == 404 and adm.get(f"/api/users/999/bot-trade?sig={sig}").status_code == 404

    rows = {u["username"]: u for u in adm.get("/api/users/compare?tz=0").json()["users"]}
    assert "nina" not in rows, "never connected: nothing to compare, and no database is made for them"
    t = rows["tina"]
    assert (t["kpi"]["wins"], t["kpi"]["net"], t["streaks"]["win"], t["looked_at"], t["taken"]) == (2, 180, 2, 1, 1) and t["pairs"][0]["key"] == "USD/BRL (OTC)" and len(t["trades"]) == 2
    empty = {u["username"]: u for u in adm.get("/api/users/compare?account=live&tz=0").json()["users"]}["tina"]
    assert empty["kpi"] is None and empty["streaks"] is None and empty["trades"] == []
    assert adm.get("/api/users/compare?source=x").status_code == 400
    assert {a["target"] for a in adm.get("/api/audit?n=20").json() if a["action"] == "viewed-report"} == {"all accounts", "tina", "nina"}

    for path in ("/api/users/compare", f"/api/users/{ids['tina']}/bot-trade?sig={sig}"):
        assert tr.get(path).status_code == 403 and ext.get(path, headers=tok).status_code == 401 and ext.get(path).status_code == 401, path
    assert ext.get(f"/api/bot/trade?sig={sig}", headers=tok).status_code == 401, "the extension's token reaches no page data"
    assert adm.put(f"/api/users/{ids['tina']}/features", json={"overrides": {"menu.bot": False}}, headers=H).status_code == 200
    assert tr.get(f"/api/bot/trade?sig={sig}").status_code == 403
