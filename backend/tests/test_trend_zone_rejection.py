"""The "Trend Zone Rejection (Demand/Supply)" built-in: trade WITH the trend from a FRESH zone.

CALL = Supertrend up + this candle touches a demand zone for the first time + it went into the zone and closed back above it (green). PUT is the mirror with a supply zone in a
down-trend. The candle that just closed is the signal candle; the bot trades the next one.

Run from backend/:  .venv\\Scripts\\python tests\\test_trend_zone_rejection.py"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

from app import evaluator  # noqa: E402
from app.builtins import BUILTINS  # noqa: E402
from app.spec import validate_spec  # noqa: E402
from test_supertrend_sr import mirror, row, uptrend_bounce  # noqa: E402

B = next(b for b in BUILTINS if b["key"] == "trend-zone-rejection")
SPEC = validate_spec(B["spec"])["spec"]


def ev(rows):
    return evaluator.evaluate(SPEC, rows, None, {})


def second_visit(seed=1):
    """The same set-up, but price already came back to the zone once (and bounced off it) before this candle: the zone is spent."""
    rows = uptrend_bounce(seed, last="bounce")
    p = rows[-1]["c"]
    base = rows[70:78]
    hi, lo = max(r["h"] for r in base), min(r["l"] for r in base)
    for _ in range(3):                                       # leave the zone upwards
        rows.append(row(len(rows), p, p + 0.5, p - 0.05, p + 0.45))
        p += 0.45
    while p - 0.4 > hi + 0.2:                                # come back slowly
        rows.append(row(len(rows), p, p + 0.1, p - 0.5, p - 0.4))
        p -= 0.4
    rows.append(row(len(rows), p, hi + 1.0, lo + 0.1, hi + 0.9))     # and bounce off it a second time
    return rows


def test_a_first_visit_rejection_of_a_demand_zone_in_an_up_trend_is_a_call():
    for seed in range(1, 6):
        r = ev(uptrend_bounce(seed))
        assert r.direction == "CALL" and r.agree == 3, (seed, r.direction, r.reason)
        assert [f["key"] for f in r.factors] == ["trend", "fresh", "reject"]


def test_the_mirror_a_first_visit_rejection_of_a_supply_zone_in_a_down_trend_is_a_put():
    for seed in range(1, 6):
        r = ev(mirror(uptrend_bounce(seed)))
        assert r.direction == "PUT" and r.agree == 3, (seed, r.direction, r.reason)


def test_a_zone_that_was_already_visited_is_not_traded_again():
    rows = second_visit()
    first = ev(rows[:len([r for r in rows if r["t"] <= uptrend_bounce(1)[-1]["t"]])])
    assert first.direction == "CALL", "the first visit is a signal"
    assert ev(rows).direction == "SKIP", ev(rows).reason


def test_every_missing_piece_means_no_signal():
    assert ev(uptrend_bounce(1, last="inside")).direction == "SKIP", "no closing back out of the zone"
    assert ev(uptrend_bounce(1, last="far")).direction == "SKIP", "price is nowhere near a zone"
    down = uptrend_bounce(1)
    for r in down[-14:-1]:
        for k in ("o", "h", "l", "c"):
            r[k] -= 6.6
    assert ev(down).direction != "CALL", "a trend that is already down: a demand zone is not traded"
    assert ev(uptrend_bounce(1)[:50]).direction == "SKIP", "too few candles: the strategy needs 60"


def test_it_fits_any_price_scale():
    for k in (0.001, 1000.0):
        rows = [{**r, "o": r["o"] * k, "h": r["h"] * k, "l": r["l"] * k, "c": r["c"] * k} for r in uptrend_bounce(2)]
        assert ev(rows).direction == "CALL", k


def test_it_is_a_paper_strategy_in_the_library():
    assert B["status"] == "paper" and "support resistance" in B["tags"] and B["spec"]["timeframes"] == [60, 300, 900]



def test_the_probe_tells_which_conditions_held_and_which_zones_the_server_saw(tmp_path):
    from app.engine import Engine
    eng = Engine(tmp_path / 'probe.db')
    d = next(x for x in eng.strategies.values() if x['key'] == 'trend-zone-rejection')
    eng.strategy_meta[d['id']]['bot'] = True
    rows = uptrend_bounce(1)
    for r in rows:
        eng._series('EURUSD_otc', 60).put({k: r[k] for k in ('t', 'o', 'h', 'l', 'c', 'n')})
    eng._run_strategies('EURUSD_otc', 60, rows[-1])
    p = eng.bot_probe[d['id']]
    assert [f['k'] for f in p['facs']] == ['trend', 'fresh', 'reject'] and all(f['v'] > 0 for f in p['facs']), p['facs']
    z = p['zones']
    assert z['candle']['close'] > 0 and z['dz'] and z['dz']['lo'] < z['dz']['hi'] and z['dz']['tests'] == 1 and z['dz']['since'] == 0, z
    assert z['sz'] is None or z['sz']['lo'] is not None
    assert p['candles'] == len(rows) and p['dir'] == 'CALL'
    eng.close()

if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
    print("trend zone rejection tests passed")
