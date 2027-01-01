"""The admin's Users page: who is on right now, who has the bot open or running, and one user's trading record. Read-only.

Everything here comes from what each user's own extension reported into that user's private database (botlog.py, broker_trades.py), plus the time of
their last request. Only admin routes call it (auth.py lists no rule for them, so they stay admin-only).

online    a request from the user in the last 90 s: the website, or the extension (which asks every few seconds while their Quotex tab is open)
bot_open  the bot panel is on their Quotex page and reporting
trading   bot_open, and they pressed Start (and nothing stopped it)
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from . import botstats
from .botlog import ACCOUNTS, ONLINE_WITHIN, BotLog


def day_start(tz_min: int, now: float) -> float:
    """Midnight of the admin's own today, in epoch seconds."""
    tz = timezone(timedelta(minutes=max(-840, min(840, tz_min))))
    return datetime.fromtimestamp(now, tz).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def balances(ctx, status: dict) -> dict:
    """{live, demo, live_at, demo_at, currency}: from the balance messages of the user's Quotex page; where there is none yet, what the bot itself last read."""
    info = ctx.trades.account_info()
    out = {k: info.get(k) for k in ("live", "demo", "live_at", "demo_at", "currency")}
    which = status.get("account")
    if which in ACCOUNTS and out.get(which) is None and status.get("balance") is not None:
        out[which], out[which + "_at"] = status["balance"], status.get("seen")
    return out


def live_row(user: dict, ctx, seen: dict | None, bot_allowed: bool, tz_min: int, now: float) -> dict:
    """ctx: the user's private data, or None when they have none yet (never connected)."""
    seen = seen or {}
    web, ext = seen.get("web"), seen.get("ext")
    status = BotLog(ctx.db).status(now) if ctx else {"seen": None, "online": False}
    bot_open = bot_allowed and bool(status.get("online"))
    trading = bot_open and bool(status.get("enabled")) and not status.get("killed")
    today = BotLog(ctx.db).by_account(day_start(tz_min, now)) if ctx else None
    on_web, on_ext = bool(web and now - web < ONLINE_WITHIN), bool(ext and now - ext < ONLINE_WITHIN)
    return {"id": user["id"], "username": user["username"], "role": user["role"], "active": user["active"], "bot_allowed": bot_allowed,
            "online": on_web or on_ext or bot_open, "on_web": on_web, "on_extension": on_ext or bot_open,
            "last_seen": max((t for t in (web, ext, status.get("seen"), user.get("last_login")) if t), default=None),
            "bot_open": bot_open, "trading": trading, "bot": status, "balances": balances(ctx, status) if ctx else None, "today": today}


PARTS = ("counts", "kpi", "pairs", "setups", "sides", "hours", "days", "trend", "steps", "strategies", "delay")          # of one account's report, what the comparison shows
TRADES_EACH = 40                             # newest trades of each account in the merged list


def compare_row(user: dict, ctx, source: str, account: str, since: float | None, until: float | None, tz_min: int, names: dict, now: float, strategy: str = "") -> dict:
    """One account beside the others: the same analysis its own Bot page shows, without the long series. source: bot | quotex."""
    log = BotLog(ctx.db)
    status = log.status(now)
    if source == "bot":
        rows, other = botstats.bot_rows(ctx.db, account, since, until, strategy)
    else:
        rows, other = botstats.quotex_rows(ctx.db, account, since, names, until)
    report = botstats.build(rows, other, tz_min)
    streaks = report.get("streaks")
    view = log.overview(account, tz_min, 0, TRADES_EACH, now, since=since, until=until, strategy=strategy if source == "bot" else "")
    return {"id": user["id"], "username": user["username"], "role": user["role"], "status": status, "balances": balances(ctx, status),
            **{k: report.get(k) for k in PARTS},
            "streaks": None if not streaks else {"win": streaks["win"]["max"], "loss": streaks["loss"]["max"]},
            "usual_stake": report["stakes"]["base"] if report.get("stakes") else None,
            "looked_at": view["looked_at"], "taken": view["taken"], "trades": view["trades"], "by_strategy": view["by_strategy"]}


def counts(rows: list[dict]) -> dict:
    """The numbers at the top of the page. Money is not added up across users: their accounts can be in different currencies."""
    trading = [r for r in rows if r["trading"]]
    done = lambda r, k: sum((r["today"] or {}).get(a, {}).get(k, 0) for a in ACCOUNTS)      # noqa: E731
    return {"users": len(rows), "online": sum(r["online"] for r in rows), "bot_open": sum(r["bot_open"] for r in rows), "trading": len(trading),
            "trading_live": sum(1 for r in trading if r["bot"].get("account") == "live"), "trading_demo": sum(1 for r in trading if r["bot"].get("account") != "live"),
            "trades_today": sum(done(r, "trades") for r in rows), "wins_today": sum(done(r, "wins") for r in rows), "losses_today": sum(done(r, "losses") for r in rows)}
