"""The admin's view of everyone (app/userwatch.py): who is online / running the bot right now, and one user's trading record. Admin only."""
import time


def test_the_admin_sees_who_is_on_the_bot_and_each_users_record():
    from test_auth import _cleanup
    try:
        _checks()
    finally:
        _cleanup()


def _checks():
    from test_auth import ADMIN, ADMIN_PW, H, _client, _main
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

    def live():
        d = adm.get("/api/users/live?tz=0").json()
        return d["counts"], {u["username"]: u for u in d["users"]}

    c, by = live()
    assert (c["users"], c["bot_open"], c["trading"]) == (3, 0, 0) and by["tina"]["on_web"] and not by["tina"]["bot_open"]
    assert not by["nina"]["online"] and by["nina"]["balances"] is None and by["nina"]["today"] is None
    assert not (main.engine.users_dir / f"{ids['nina']}.db").exists(), "looking at the list creates nothing for someone who never connected"

    now = time.time()
    trade = {"sig": "s1", "ts": now - 1, "account": "demo", "symbol": "EURUSD_otc", "name": "EUR/USD (OTC)", "side": "CALL", "stake": 1, "payout": 90, "status": "win", "net": 0.9, "strategy": "Zones"}
    report = lambda **s: ext.post("/api/bot/report", json={"trades": [trade], "decisions": [], "status": {"account": "demo", "balance": 50, "version": "0.39.0", **s}}, headers={**H, **tok})     # noqa: E731
    assert report(enabled=True).status_code == 200
    c, by = live()
    assert (c["bot_open"], c["trading"], c["trading_demo"], c["trading_live"], c["trades_today"], c["wins_today"]) == (1, 1, 1, 0, 1, 1), c
    t = by["tina"]
    assert t["online"] and t["on_extension"] and t["trading"] and t["balances"]["demo"] == 50 and t["balances"]["live"] is None and t["today"]["demo"]["net"] == 0.9
    assert report(enabled=False).status_code == 200
    c, _ = live()
    assert (c["bot_open"], c["trading"]) == (1, 0), "open, not started"

    url = f"/api/users/{ids['tina']}/report"
    d = adm.get(url + "?account=demo").json()
    assert d["user"]["username"] == "tina" and d["overview"]["all"]["wins"] == 1 and d["overview"]["trades"][0]["sig"] == "s1" and d["balances"]["demo"] == 50 and d["quotex"] is None
    assert d["report"]["source"] == "bot" and d["report"]["counts"]["entries"] == 1
    q = adm.get(url + "?source=quotex&account=live").json()
    assert q["quotex"]["total"] == 0 and q["quotex"]["rows"] == []
    main.engine.user(ids["tina"]).trades.on_item({"n": "s_orders/close", "dir": "in", "d": {"deals": [{"id": "q1", "asset": "EURUSD_otc", "amount": 100, "command": 0, "isDemo": 1, "profit": 88,
                                                                                                    "percentProfit": 88, "openTimestamp": int(now) - 90, "closeTimestamp": int(now) - 30}]}})
    q = adm.get(url + "?source=quotex&account=demo").json()["quotex"]
    assert q["total"] == 1 and (q["rows"][0]["status"], q["rows"][0]["amount"], q["rows"][0]["is_demo"]) == ("win", 100, 1) and q["rows"][0]["name"], q
    assert [a["target"] for a in adm.get("/api/audit?n=20").json() if a["action"] == "viewed-report"] == ["tina"], "written to the activity log, once"
    # an exact range: since / until pick the trades (until excluded), in the record, the analysis and the Quotex list; today's count does not move with it
    for span, n in ((f"since={now - 60}&until={now + 60}", 1), (f"since={now - 3600}&until={now - 600}", 0), (f"until={now - 1}", 0), (f"since={now - 1}", 1)):
        d = adm.get(f"{url}?account=demo&{span}").json()
        assert (len(d["overview"]["trades"]), d["report"]["counts"]["entries"], d["overview"]["today"]["trades"]) == (n, n, 1), (span, d["overview"]["trades"])
        for path in ("/api/bot", "/api/bot/analytics"):
            mine = tr.get(f"{path}?{span}").json()
            assert (len(mine["trades"]) if path == "/api/bot" else mine["counts"]["entries"]) == n, (path, span)
    assert adm.get(f"{url}?source=quotex&account=demo&until={now - 3600}").json()["quotex"]["total"] == 0
    assert adm.get("/api/users/999/report").status_code == 404 and adm.get(url + "?account=x").status_code == 400

    # only the admin: not another user's browser, not an extension token, not nobody
    for path in ("/api/users/live", url):
        assert tr.get(path).status_code == 403 and ext.get(path, headers=tok).status_code == 401 and ext.get(path).status_code == 401, path

    # switched off for the account: not counted as using the bot
    assert adm.put(f"/api/users/{ids['tina']}/features", json={"overrides": {"menu.bot": False}}, headers=H).status_code == 200
    c, by = live()
    assert c["bot_open"] == 0 and by["tina"]["bot_allowed"] is False
