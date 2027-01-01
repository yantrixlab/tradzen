/* Tradzen on-page alert cards (ISOLATED content script, top frame, Shadow DOM so Quotex CSS cannot touch it).
 * Receives {__qxsNotify: event, settings} from the background worker. Read-only: it never clicks or trades.
 */
(() => {
  if (window.__qxsNotifyLoaded) return;
  window.__qxsNotifyLoaded = true;

  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  /* the cards sit side by side in a row, the first one at the corner and the next ones beside it; when the row is full the next line starts above (below at the top) */
  .stack { position: fixed; z-index: 2147483647; display: flex; flex-direction: row; flex-wrap: wrap-reverse; align-items: flex-end; gap: 10px; width: max-content; max-width: calc(100vw - 24px);
           pointer-events: none; font: 13px/1.4 "Inter", "Segoe UI", system-ui, -apple-system, sans-serif; color: #e9ecf8; }
  .stack.bl { bottom: 16px; left: 12px; }
  .stack.br { bottom: 16px; right: 12px; flex-direction: row-reverse; }
  .stack.tc { top: 76px; left: 50%; transform: translateX(-50%); flex-wrap: wrap; align-items: flex-start; justify-content: center; }
  .stack.tr { top: 76px; right: 12px; flex-direction: row-reverse; flex-wrap: wrap; align-items: flex-start; }
  /* glossy glass card, tinted by the direction (green = call, red = put), with a sheen, a curved glow at the bottom and a faint candle backdrop */
  .card { flex: none; width: 344px; max-width: calc(100vw - 24px); pointer-events: auto; position: relative; overflow: hidden; border-radius: 22px; --c: #3ddc1f; --cs: rgba(61,220,31,.24);
          background: radial-gradient(120% 70% at 0% 0%, color-mix(in srgb, var(--c) 26%, transparent), transparent 62%), linear-gradient(180deg, color-mix(in srgb, var(--c) 9%, #0b1124), #070a15);
          border: 1px solid color-mix(in srgb, var(--c) 58%, transparent);
          box-shadow: 0 24px 64px rgba(0,0,0,.65), 0 0 0 1px rgba(0,0,0,.5), 0 0 36px var(--cs), inset 0 1px 0 rgba(255,255,255,.16), inset 0 0 30px color-mix(in srgb, var(--c) 10%, transparent);
          animation: in .42s cubic-bezier(.18,.9,.28,1.15) both; }
  .card::before { content: ""; position: absolute; inset: 0; pointer-events: none; border-radius: inherit; z-index: 1;
                  background: linear-gradient(125deg, rgba(255,255,255,.14) 0%, rgba(255,255,255,.04) 22%, rgba(255,255,255,0) 42%); }
  .card::after { content: ""; position: absolute; left: -12%; right: -12%; bottom: -36px; height: 100px; border-radius: 50%; pointer-events: none; z-index: 0;
                 border-top: 2px solid color-mix(in srgb, var(--c) 70%, transparent); box-shadow: 0 -10px 28px color-mix(in srgb, var(--c) 30%, transparent); opacity: .5; }
  .card.put { --c: #ef4444; --cs: rgba(239,68,68,.24); }
  .card.out { animation: out .28s ease-in both; }
  .card.win { --c: #3ddc1f; } .card.loss { --c: #ef4444; } .card.draw { --c: #94a3b8; --cs: rgba(148,163,184,.12); }
  .bgc { position: absolute; left: 0; right: 0; bottom: 0; width: 100%; height: 86px; z-index: 0; pointer-events: none; opacity: .2; }
  .bgc rect, .bgc line { fill: var(--c); stroke: var(--c); }
  .accent { height: 3px; background: linear-gradient(90deg, var(--c), transparent 85%); position: relative; z-index: 2; }
  .pad { position: relative; z-index: 2; padding: 13px 16px 11px; }
  .top { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .brand { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 800; letter-spacing: .1em; color: #e3e8fb; }
  .brand .mark { width: 18px; height: 18px; border-radius: 5px; }
  .brand svg { width: 14px; height: 14px; fill: #c2f23a; filter: drop-shadow(0 0 4px rgba(194,242,58,.7)); }
  .tier { font-size: 10px; font-weight: 800; letter-spacing: .08em; padding: 3px 9px; border-radius: 999px; border: 1px solid; }
  .tier.A { color: #c9edff; border-color: rgba(23,168,255,.7); background: linear-gradient(180deg, rgba(23,168,255,.34), rgba(23,168,255,.14)); box-shadow: inset 0 1px 0 rgba(255,255,255,.16); }
  .tier.B { color: #e9fbb0; border-color: rgba(194,242,58,.6); background: linear-gradient(180deg, rgba(194,242,58,.26), rgba(194,242,58,.1)); box-shadow: inset 0 1px 0 rgba(255,255,255,.14); }
  .live { margin-left: auto; display: flex; align-items: center; gap: 6px; font-size: 11px; color: #b4bcd9; letter-spacing: .06em; }
  .live i { width: 8px; height: 8px; border-radius: 50%; background: var(--c); box-shadow: 0 0 8px var(--c); animation: pulse 1.6s infinite; }
  .sig { display: inline-flex; align-items: flex-end; gap: 2px; height: 13px; margin-left: 2px; }
  .sig i { width: 3px; border-radius: 1px; background: rgba(255,255,255,.2); } .sig i:nth-child(1) { height: 5px; } .sig i:nth-child(2) { height: 7px; } .sig i:nth-child(3) { height: 10px; } .sig i:nth-child(4) { height: 13px; }
  .sig i.on { background: var(--c); box-shadow: 0 0 5px var(--c); }
  .x { all: unset; cursor: pointer; width: 22px; height: 22px; border-radius: 6px; display: grid; place-items: center; color: #8089ad; font-size: 16px; line-height: 1; }
  .x:hover { background: rgba(255,255,255,.1); color: #fff; }
  .main { display: flex; align-items: center; gap: 12px; }
  .arrow { position: relative; flex: none; width: 56px; height: 56px; border-radius: 17px; display: grid; place-items: center; overflow: hidden;
           background: linear-gradient(150deg, color-mix(in srgb, var(--c) 78%, #fff), var(--c) 45%, color-mix(in srgb, var(--c) 60%, #000));
           border: 1px solid color-mix(in srgb, var(--c) 60%, #fff); box-shadow: 0 10px 28px var(--cs), 0 0 22px var(--cs), inset 0 1px 0 rgba(255,255,255,.55), inset 0 -8px 14px rgba(0,0,0,.18); }
  .arrow::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 48%; background: linear-gradient(180deg, rgba(255,255,255,.34), rgba(255,255,255,0)); }
  .arrow svg { position: relative; width: 26px; height: 26px; fill: #fff; filter: drop-shadow(0 2px 3px rgba(0,0,0,.3)); }
  .dirwrap { min-width: 0; flex: 1; }
  .dir { font-size: 25px; font-weight: 900; letter-spacing: .01em; color: #fff; line-height: 1.1; white-space: nowrap; text-shadow: 0 2px 10px rgba(0,0,0,.4); }
  .dir b { color: var(--c); text-shadow: 0 0 14px var(--cs); }
  .sub { margin-top: 3px; color: #b8c0dc; font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub b { color: #fff; font-weight: 700; }
  .ring { flex: none; position: relative; width: 62px; height: 62px; }
  .ring svg { width: 62px; height: 62px; transform: rotate(-90deg); }
  .ring .bg { stroke: rgba(255,255,255,.1); } .ring .fg { stroke: var(--c); stroke-linecap: round; transition: stroke-dashoffset .25s linear; filter: drop-shadow(0 0 5px var(--c)); }
  .ring .cd { position: absolute; inset: 0; display: grid; place-items: center; font-weight: 800; font-size: 15px; font-variant-numeric: tabular-nums; color: #fff; }
  .pair { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 13px 0 9px; padding-top: 12px; border-top: 1px solid rgba(255,255,255,.08); }
  .pair .name { font-size: 18px; font-weight: 800; letter-spacing: .005em; color: #fff; }
  .chip svg { width: 11px; height: 11px; vertical-align: -1px; margin-right: 4px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .cta { display: flex; align-items: center; justify-content: center; gap: 10px; height: 48px; margin: 4px 0 8px; border-radius: 15px; position: relative; overflow: hidden;
         font-size: 19px; font-weight: 900; letter-spacing: .07em; color: #fff; text-shadow: 0 1px 6px rgba(0,0,0,.4); pointer-events: none; user-select: none;
         background: linear-gradient(180deg, color-mix(in srgb, var(--c) 82%, #fff), var(--c) 40%, color-mix(in srgb, var(--c) 58%, #000));
         border: 1px solid color-mix(in srgb, var(--c) 55%, #fff); box-shadow: 0 8px 24px var(--cs), 0 0 20px var(--cs), inset 0 1px 0 rgba(255,255,255,.5), inset 0 -6px 12px rgba(0,0,0,.18); }
  .cta::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 50%; background: linear-gradient(180deg, rgba(255,255,255,.3), rgba(255,255,255,0)); }
  .cta svg { position: relative; width: 22px; height: 22px; fill: none; stroke: #fff; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; } .cta span { position: relative; }
  .meta { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; min-width: 0; }
  .meta .chip.strat { flex: 0 1 auto; min-width: 0; max-width: 170px; }
  .meta .badge { margin-left: auto; }
  .more { all: unset; box-sizing: border-box; cursor: pointer; width: 100%; display: flex; align-items: center; justify-content: center; gap: 7px; padding: 6px 0 3px;
          color: #aab2d0; font-size: 12px; font-weight: 700; letter-spacing: .03em; }
  .more .ic { display: inline-grid; place-items: center; width: 15px; height: 15px; border-radius: 50%; border: 1.5px solid currentColor; font-size: 9px; font-weight: 800; line-height: 1; }
  .more:hover { color: #fff; } .more:focus-visible { outline: 2px solid #17a8ff; outline-offset: 2px; border-radius: 6px; }
  .more .car { display: inline-block; transition: transform .2s; } .card.open .more .car { transform: rotate(180deg); }
  .details { display: none; padding-top: 8px; } .card.open .details { display: block; }
  .chip { font-size: 12px; font-weight: 700; padding: 4px 10px; border-radius: 11px; background: linear-gradient(180deg, rgba(255,255,255,.1), rgba(255,255,255,.04)); color: #d3d9ee; border: 1px solid rgba(255,255,255,.12); box-shadow: inset 0 1px 0 rgba(255,255,255,.08); }
  .chip.pay { color: color-mix(in srgb, var(--c) 55%, #fff); background: color-mix(in srgb, var(--c) 16%, transparent); border-color: color-mix(in srgb, var(--c) 45%, transparent); }
  .grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; margin-bottom: 10px; }
  .m { background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.06); border-radius: 11px; padding: 7px 9px; }
  .m .l { font-size: 9.5px; letter-spacing: .09em; color: #7f88ac; font-weight: 700; }
  .m .v { font-size: 14px; font-weight: 800; margin-top: 1px; font-variant-numeric: tabular-nums; }
  .bar { height: 6px; border-radius: 4px; background: rgba(255,255,255,.08); overflow: hidden; margin-top: 5px; }
  .bar i { display: block; height: 100%; border-radius: 4px; background: linear-gradient(90deg, color-mix(in srgb, var(--c) 60%, #000), var(--c)); }
  .acc { display: flex; align-items: center; gap: 10px; border-radius: 12px; padding: 9px 11px; margin-bottom: 10px; background: rgba(255,255,255,.035); border: 1px solid rgba(255,255,255,.07); }
  .acc .t { flex: 1; min-width: 0; } .acc .l { font-size: 9.5px; letter-spacing: .09em; color: #7f88ac; font-weight: 700; }
  .acc .v { font-size: 13px; font-weight: 700; margin-top: 1px; } .acc .v small { font-weight: 500; color: #9aa3c4; }
  .badge { flex: none; font-size: 10px; font-weight: 800; letter-spacing: .05em; padding: 4px 8px; border-radius: 8px; white-space: nowrap; }
  .badge.good { color: #86efac; background: rgba(61,220,31,.14); } .badge.bad { color: #fca5a5; background: rgba(239,68,68,.14); }
  .badge.mid { color: #cbd5e1; background: rgba(148,163,184,.14); } .badge.wait { color: #e2fa96; background: rgba(194,242,58,.14); }
  .chip.strat { color: #8fdcff; background: rgba(23,168,255,.12); border-color: rgba(23,168,255,.3); max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .also { font-size: 11px; color: #9aa3c4; margin: -2px 0 10px; } .also b { color: #cbd2ee; font-weight: 700; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .chips .f { font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 8px; background: rgba(255,255,255,.05); color: #cbd2ee; }
  .chips .f.up { color: #86efac; } .chips .f.dn { color: #fca5a5; }
  .foot { display: flex; justify-content: space-between; gap: 8px; font-size: 10.5px; color: #6f7899; }
  .result { display: none; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; padding: 12px 14px; border-radius: 14px; background: color-mix(in srgb, var(--c) 16%, transparent);
            border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); }
  .card.win .result, .card.loss .result, .card.draw .result { display: flex; }
  .card.win .main, .card.loss .main, .card.draw .main, .card.win .grid, .card.loss .grid, .card.draw .grid, .card.win .chips, .card.loss .chips, .card.draw .chips,
  .card.win .meta, .card.loss .meta, .card.draw .meta, .card.win .cta, .card.loss .cta, .card.draw .cta { display: none; }
  .result .big { font-size: 22px; font-weight: 900; color: var(--c); letter-spacing: .03em; white-space: nowrap; flex: none; }
  .result .det { color: #cbd2ee; font-size: 12px; flex: 1; min-width: 0; }
  .result .rec { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: -2px; padding-top: 9px; border-top: 1px solid color-mix(in srgb, var(--c) 28%, transparent); font-size: 11.5px; color: #b8c0dc; }
  .result .rec b { color: #fff; font-weight: 800; }
  .result .rec .v { font-size: 13px; font-weight: 800; } .result .rec .v.good { color: #86efac; } .result .rec .v.bad { color: #fca5a5; } .result .rec .v.mid { color: #e2e8f0; } .result .rec .v.wait { color: #e2fa96; }
  .result .rec .nm { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* trading guard card */
  .card.g-success { --c: #3ddc1f; --cs: rgba(61,220,31,.16); } .card.g-info { --c: #38bdf8; --cs: rgba(56,189,248,.14); }
  .card.g-warn { --c: #c2f23a; --cs: rgba(194,242,58,.16); } .card.g-danger { --c: #ef4444; --cs: rgba(239,68,68,.2); }
  .card.g-danger { animation: in .42s cubic-bezier(.18,.9,.28,1.15) both, shake .5s .45s 1; }
  .lvl { font-size: 10px; font-weight: 800; letter-spacing: .08em; padding: 2px 7px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--c) 55%, transparent); color: var(--c); background: color-mix(in srgb, var(--c) 14%, transparent); }
  .gmain { display: flex; gap: 11px; align-items: flex-start; margin: 4px 0 8px; }
  .gicon { flex: none; width: 40px; height: 40px; border-radius: 13px; display: grid; place-items: center; font-size: 20px; font-weight: 900; color: #fff;
           background: linear-gradient(145deg, var(--c), color-mix(in srgb, var(--c) 55%, #000)); box-shadow: 0 8px 24px var(--cs), inset 0 1px 0 rgba(255,255,255,.25); }
  .gtitle { font-size: 15px; font-weight: 800; line-height: 1.25; color: #fff; } .gmsg { margin-top: 3px; font-size: 12px; line-height: 1.45; color: #b9c0dc; }
  .gchips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; } .gchips .m { padding: 5px 9px; } .gchips .m .v { font-size: 13px; }
  .life { position: absolute; left: 0; bottom: 0; height: 3px; background: var(--c); opacity: .8; transform-origin: left; }
  /* live session started / ended: a dialog in the middle of the page, over a dimmed backdrop */
  .dback { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; padding: 16px; background: rgba(4,7,18,.64); backdrop-filter: blur(5px);
           font: 13px/1.45 "Inter", "Segoe UI", system-ui, -apple-system, sans-serif; color: #e9ecf8; animation: fade .25s ease-out both; }
  .dlg { --dc: #f43f5e; width: 410px; max-width: 100%; text-align: center; overflow: hidden; border-radius: 22px; position: relative;
         background: linear-gradient(180deg, #1a2140, #0b0f20); border: 1px solid color-mix(in srgb, var(--dc) 55%, transparent);
         box-shadow: 0 30px 90px rgba(0,0,0,.65), 0 0 0 1px rgba(0,0,0,.5), 0 0 64px color-mix(in srgb, var(--dc) 32%, transparent); animation: dlgin .4s cubic-bezier(.18,.9,.28,1.15) both; }
  .dlg.end { --dc: #17a8ff; }
  .dlg .top3 { height: 3px; background: linear-gradient(90deg, transparent, var(--dc), transparent); }
  .dlg .body { padding: 22px 26px 22px; }
  .dlg .ic { position: relative; width: 66px; height: 66px; margin: 0 auto 14px; display: grid; place-items: center; }
  .dlg .ic b { position: relative; width: 56px; height: 56px; border-radius: 50%; display: grid; place-items: center; font-size: 24px; color: #fff;
               background: linear-gradient(145deg, var(--dc), color-mix(in srgb, var(--dc) 50%, #000)); box-shadow: 0 8px 28px color-mix(in srgb, var(--dc) 50%, transparent), inset 0 1px 0 rgba(255,255,255,.3); }
  .dlg .ic i { position: absolute; inset: 0; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--dc) 65%, transparent); animation: ringout 1.9s ease-out infinite; }
  .dlg .ic i + i { animation-delay: .95s; }
  .dlg.end .ic i { display: none; }
  .dlg .livetag { display: inline-flex; align-items: center; gap: 6px; font-size: 10px; font-weight: 800; letter-spacing: .14em; color: #fda4af; padding: 3px 10px; border-radius: 999px;
                  background: rgba(244,63,94,.14); border: 1px solid rgba(244,63,94,.5); margin-bottom: 8px; }
  .dlg .livetag u { width: 7px; height: 7px; border-radius: 50%; background: #f43f5e; animation: livepulse 1.5s ease-out infinite; }
  .dlg h2 { margin: 0; font-size: 20px; font-weight: 900; letter-spacing: -.01em; color: #fff; }
  .dlg .who { display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 7px; color: #c5cbe6; font-weight: 700; }
  .dlg .who span { font-size: 10px; font-weight: 800; letter-spacing: .08em; padding: 2px 8px; border-radius: 999px; border: 1px solid rgba(255,255,255,.18); color: #9aa3c4; }
  .dlg .who span.prem { color: #d4f75e; border-color: rgba(194,242,58,.55); background: rgba(194,242,58,.1); }
  .dlg p { margin: 12px auto 0; max-width: 300px; font-size: 12.5px; color: #aab2d0; }
  .dlg .res { display: flex; justify-content: center; gap: 8px; margin-top: 14px; }
  .dlg .res .m { min-width: 70px; text-align: center; }
  .dlg .btns { display: grid; grid-template-columns: 1fr 1.4fr; gap: 10px; margin-top: 20px; }
  .dlg button { all: unset; box-sizing: border-box; cursor: pointer; text-align: center; padding: 11px 12px; border-radius: 12px; font-weight: 800; font-size: 13px; color: #cbd2ee;
                border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.05); }
  .dlg button:hover { background: rgba(255,255,255,.1); color: #fff; } .dlg button:focus-visible { outline: 2px solid #17a8ff; outline-offset: 2px; }
  .dlg button.go { color: #fff; border-color: #17a8ff; background: linear-gradient(145deg, #17a8ff, #0a74d9); box-shadow: 0 0 22px rgba(23,168,255,.5); }
  .dlg button.go:hover { filter: brightness(1.1); }
  .dlg .auto { position: absolute; left: 0; bottom: 0; height: 3px; background: var(--dc); opacity: .75; transform-origin: left; }
  @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes dlgin { from { opacity: 0; transform: translateY(22px) scale(.95); } to { opacity: 1; transform: none; } }
  @keyframes ringout { 0% { transform: scale(.82); opacity: .75; } 100% { transform: scale(1.95); opacity: 0; } }
  @keyframes livepulse { 0% { box-shadow: 0 0 0 0 rgba(244,63,94,.7); } 70% { box-shadow: 0 0 0 8px rgba(244,63,94,0); } 100% { box-shadow: 0 0 0 0 rgba(244,63,94,0); } }
  @keyframes shake { 20%, 60% { transform: translateX(-4px); } 40%, 80% { transform: translateX(4px); } }
  @keyframes in { from { opacity: 0; transform: translateY(-18px) scale(.94); } to { opacity: 1; transform: none; } }
  @keyframes out { to { opacity: 0; transform: translateY(-12px) scale(.96); } }
  @keyframes inb { from { opacity: 0; transform: translateY(18px) scale(.94); } to { opacity: 1; transform: none; } }
  .stack.bl .card:not(.out), .stack.br .card:not(.out) { animation-name: inb; }
  @keyframes pulse { 70% { box-shadow: 0 0 0 7px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
  @media (prefers-reduced-motion: reduce) { .card, .live i, .dback, .dlg, .dlg .ic i, .dlg .livetag u { animation: none; } }
  `;

  const SHORT = { 'Bollinger Band Bounce': 'Bollinger', 'RSI Divergence': 'RSI divergence', 'Stochastic %K/%D Cross': 'Stochastic',
                  'CCI Extreme + Reversal': 'CCI', 'Candlestick Pattern': 'Candle pattern' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hms = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const price = (p) => (p == null ? '–' : Math.abs(p) >= 1000 ? p.toFixed(2) : Math.abs(p) >= 10 ? p.toFixed(3) : p.toFixed(5));
  const pct = (x) => (x * 100).toFixed(1) + '%';
  const TFN = { 60: '1 min', 300: '5 min', 900: '15 min' };
  const C = 2 * Math.PI * 25;
  const MARK = '<canvas class="mark" aria-hidden="true"></canvas>';
  const BOLT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h6l-1 8 9-12h-6z"/></svg>';
  const HOUR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12M6 21h12M7 3c0 5 4 6 5 9-1 3-5 4-5 9M17 3c0 5-4 6-5 9 1 3 5 4 5 9"/></svg>';
  // a faint row of candles behind the card (decoration only; an inline SVG, so the page's CSP cannot block it)
  const CANDLES = '<svg class="bgc" viewBox="0 0 344 86" preserveAspectRatio="none" aria-hidden="true">' + [[20, 52, 30], [46, 40, 26], [72, 58, 20], [98, 34, 34], [124, 46, 24], [150, 30, 30], [176, 52, 22], [202, 38, 32],
    [228, 56, 18], [254, 28, 36], [280, 44, 26], [306, 32, 30], [332, 48, 22]].map(([x, y, h]) => `<line x1="${x}" x2="${x}" y1="${y - 8}" y2="${y + h + 8}" stroke-width="1.4"/><rect x="${x - 5}" y="${y}" width="10" height="${h}" rx="1.5"/>`).join('') + '</svg>';

  let host = null, root = null, stack = null, timer = null, settings = {}, detailsOpen = false, skew = null;
  const cards = new Map();   // signal id -> {el, ev, offset, dismissAt}

  function mount() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.setAttribute('data-qxs', 'notify');
    root = host.attachShadow({ mode: 'closed' });
    try {                                   // constructable stylesheet: not subject to the page's CSP
      const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); root.adoptedStyleSheets = [sheet];
    } catch (_) { const st = document.createElement('style'); st.textContent = CSS; root.appendChild(st); }
    stack = document.createElement('div'); stack.className = 'stack bl'; stack.setAttribute('aria-live', 'assertive'); root.appendChild(stack);
    (document.documentElement || document.body).appendChild(host);
  }

  function accuracy(ev) {
    const t = ev.tier_stats || { n: 0 }, be = ev.breakeven, p = ev.pair_stats || { n: 0 };
    const pairLine = p.n ? `This pair & timeframe: ${p.wins}W / ${p.losses}L` : 'No settled signals for this pair yet';
    if (!t.n) return { value: 'No settled signals yet', sub: pairLine, badge: 'BUILDING SAMPLE', cls: 'wait' };
    const base = `<b>${pct(t.acc)}</b> <small>· n=${t.n}${t.lo != null ? ` · 95% ${pct(t.lo)}–${pct(t.hi)}` : ''}</small>`;
    let badge = 'BUILDING SAMPLE', cls = 'wait';
    if (t.n >= 30 && be != null) {
      if (t.lo > be) { badge = 'ABOVE BREAK-EVEN'; cls = 'good'; }
      else if (t.hi < be) { badge = 'BELOW BREAK-EVEN'; cls = 'bad'; }
      else { badge = 'NEAR BREAK-EVEN'; cls = 'mid'; }
    }
    return { value: base + (be != null ? ` <small>· break-even ${pct(be)}</small>` : ''), sub: pairLine, badge, cls };
  }

  // after a result: how accurate the strategy that gave this signal has been (this tier of it, its settled signals including this one), and this pair
  function recordHtml(ev, acc) {
    const t = ev.tier_stats || { n: 0 }, p = ev.pair_stats || { n: 0 }, sess = ev.session_id != null;
    const who = esc(ev.strategy || 'Strategy');
    if (!t.n) return `<span class="nm"><b>${who}</b></span><span class="v wait">building sample</span>`;
    const be = ev.breakeven != null ? ` <span>· break-even ${pct(ev.breakeven)}</span>` : '';
    const pair = p.n ? `<span>· this pair ${p.wins}W / ${p.losses}L</span>` : '';
    return `<span class="nm"><b>${who}</b>${sess ? ' · this session' : ''}</span><span class="v ${acc.cls}" title="Share of its settled signals that won">${pct(t.acc)}</span><span>accuracy · n=${t.n}</span>${be}${pair}`;
  }

  function signalHtml(ev) {
    const sess = ev.session_id != null;                       // a live session's signal: same card, with the session's own words
    const call = ev.direction === 'CALL';
    const acc = accuracy(ev);
    const also = (ev.also && ev.also.length)
      ? `<div class="also">Also agreeing: ${ev.also.slice(0, 3).map((a) => `<b>${esc(a.name)}</b> (${esc(a.tier)}·${a.strength})`).join(' · ')}${ev.also.length > 3 ? ` +${ev.also.length - 3}` : ''}</div>` : '';
    const chips = (ev.factors || []).map((f) => `<span class="f ${f.vote > 0 ? 'up' : 'dn'}" title="${esc(f.note)}">${esc(SHORT[f.name] || f.name)} ${f.vote > 0 ? '▲' : '▼'}</span>`).join('');
    const bars = Math.max(1, Math.min(4, Math.ceil((typeof ev.strength === 'number' ? ev.strength : 60) / 25)));
    const sig = `<span class="sig" title="${typeof ev.strength === 'number' ? 'Strength ' + ev.strength + '/100' : 'Signal'}">${[1, 2, 3, 4].map((n) => `<i${n <= bars ? ' class="on"' : ''}></i>`).join('')}</span>`;
    return `
      ${CANDLES}
      <div class="pad">
        <div class="top"><span class="brand">${sess ? BOLT : MARK}${sess ? 'LIVE SESSION' : 'TRADZEN'}</span><span class="tier ${esc(ev.tier)}">${sess ? (ev.session_tier === 'premium' ? 'PREMIUM' : 'SESSION') : 'TIER ' + esc(ev.tier)}</span>
          <span class="live"><i></i>LIVE</span>${sig}<button class="x" title="Dismiss" aria-label="Dismiss">×</button></div>
        <div class="main">
          <div class="arrow"><svg viewBox="0 0 24 24" aria-hidden="true">${call ? '<path d="M12 4 22 19H2z"/>' : '<path d="M12 20 2 5h20z"/>'}</svg></div>
          <div class="dirwrap"><div class="dir">${call ? 'BUY' : 'SELL'} / <b>${call ? 'CALL' : 'PUT'}</b></div>
            <div class="sub">${sess && ev.entry_mode !== 'current' ? `<b>Enter at ${hms(ev.entry_t || ev.target_t)}</b> · until ${hms(ev.expire_t)}` : `<b>Enter now</b> · until ${hms(ev.expire_t)}`}</div></div>
          <div class="ring"><svg viewBox="0 0 56 56"><circle class="bg" cx="28" cy="28" r="25" fill="none" stroke-width="4"/>
            <circle class="fg" cx="28" cy="28" r="25" fill="none" stroke-width="4" stroke-dasharray="${C}" stroke-dashoffset="0"/></svg><div class="cd">–</div></div>
        </div>
        <div class="result"><div class="big"></div><div class="det"></div><div class="rec"></div></div>
        <div class="pair"><span class="name">${esc(ev.name)}</span>${ev.payout ? `<span class="chip pay">${ev.payout}% payout</span>` : ''}
          <span class="chip">${HOUR}${esc(TFN[ev.tf] || ev.tf + 's')}</span></div>
        <div class="meta">${ev.strategy ? `<span class="chip strat" title="Strategy">${esc(ev.strategy)}</span>` : ''}<span class="badge mini ${acc.cls}" title="Measured accuracy of this tier: open Details">${acc.badge}</span></div>
        <div class="cta" aria-hidden="true">${call ? '<svg viewBox="0 0 24 24"><polyline points="3 17 9 11 13 15 21 6"/><polyline points="15 6 21 6 21 12"/></svg>' : '<svg viewBox="0 0 24 24"><polyline points="3 7 9 13 13 9 21 18"/><polyline points="15 18 21 18 21 12"/></svg>'}<span>${call ? 'HIGHER' : 'LOWER'}</span></div>
        <button class="more" aria-expanded="false"><span class="ic">i</span><span class="lbl">Details</span><span class="car">▾</span></button>
        <div class="details">
        ${sess ? `<div class="grid">
          <div class="m"><div class="l">AREA</div><div class="v">${ev.area ? price(ev.area.lo) + ' – ' + price(ev.area.hi) : '–'}</div>${ev.area && ev.area.label ? `<div class="note">${esc(ev.area.label)}</div>` : ''}</div>
          <div class="m"><div class="l">CANDLES</div><div class="v">${ev.expiry_candles || 1}</div></div>
          <div class="m"><div class="l">PRICE NOW</div><div class="v">${price(ev.price != null ? ev.price : ev.entry)}</div></div>
        </div>${ev.note ? `<div class="also">${esc(ev.note)}</div>` : ''}` : `<div class="grid">
          <div class="m"><div class="l">STRENGTH</div><div class="v">${ev.strength}<span style="color:#7f88ac;font-weight:600">/100</span></div><div class="bar"><i style="width:${Math.min(100, ev.strength)}%"></i></div></div>
          <div class="m"><div class="l">CONFLUENCE</div><div class="v">${ev.agree} factors</div></div>
          <div class="m"><div class="l">ENTRY PRICE</div><div class="v">${price(ev.price != null ? ev.price : ev.entry)}</div></div>
        </div>`}
        <div class="acc"><div class="t"><div class="l">${sess ? 'THIS SESSION SO FAR' : 'MEASURED ACCURACY · TIER ' + esc(ev.tier)}</div><div class="v">${acc.value}</div><div class="v"><small>${esc(acc.sub)}</small></div></div></div>
        <div class="chips">${chips}</div>${also}
        <div class="foot"><span>${sess ? 'A signal from the live session. Not financial advice.' : 'Strength is a heuristic, not a win probability.'}</span><span>Signal ${hms(ev.target_t)}</span></div>
        </div>
      </div>
      <div class="life"></div>`;
  }

  // Details (strength, confluence, entry price, measured accuracy, factors) are folded away by default; the choice is remembered.
  function paintDetails(el) {
    el.classList.toggle('open', detailsOpen);
    const b = el.querySelector('.more');
    b.setAttribute('aria-expanded', String(detailsOpen));
    b.querySelector('.lbl').textContent = detailsOpen ? 'Hide details' : 'Details';
  }
  function setDetails(open) {
    detailsOpen = open;
    for (const c of cards.values()) paintDetails(c.el);
    try { chrome.storage.local.set({ cardDetailsOpen: open }); } catch (_) { /* storage unavailable: keep it for this page only */ }
  }
  try { chrome.storage.local.get('cardDetailsOpen').then((c) => { if (c && c.cardDetailsOpen) setDetails(true); }).catch(() => {}); } catch (_) { /* ignore */ }

  function dismiss(id) {
    const c = cards.get(id);
    if (!c) return;
    cards.delete(id);
    c.el.classList.add('out');
    setTimeout(() => c.el.remove(), 280);
  }

  function addSignal(ev) {
    mount();
    stack.className = 'stack ' + ({ 'top-center': 'tc', 'top-right': 'tr', 'bottom-right': 'br', 'bottom-left': 'bl' }[settings.position] || 'bl');
    if (cards.has(ev.id)) return;
    const el = document.createElement('div');
    el.className = 'card ' + (ev.direction === 'CALL' ? 'call' : 'put');
    el.setAttribute('role', 'alert');
    el.innerHTML = signalHtml(ev);
    { const m = el.querySelector('canvas.mark'); if (m && window.TZB_MARK) window.TZB_MARK(m); }
    el.querySelector('.x').addEventListener('click', () => dismiss(ev.id));
    el.querySelector('.more').addEventListener('click', () => setDetails(!detailsOpen));
    paintDetails(el);
    stack.append(el);                                 // the newest card goes beside the older ones
    // The card counts down to the candle's end on the server's clock. A live session's signal is sent by hand at any moment, so `ev.now` is the server's clock at that moment and
    // `skew` (server clock minus this computer's, measured by the worker on every answer) is the better offset: it does not include the seconds the event spent on its way here.
    const offset = ev.session_id != null && skew !== null ? skew : ev.now ? ev.now - Date.now() / 1000 : 0;
    cards.set(ev.id, { el, ev, offset, dismissAt: ev.brief ? Date.now() / 1000 + 10 : ev.expire_t + 25 });       // (brief: a signal that cannot be traded goes by itself)
    const sk = [...cards.keys()].filter((k) => !cards.get(k).guard);
    while (sk.length > 3) dismiss(sk.shift());
    start();
    tick();
  }

  function addResult(ev) {
    mount();
    let c = cards.get(ev.id);
    if (!c) {                                         // card was dismissed or never shown: show a compact result
      addSignal({ ...ev, kind: 'signal', price: ev.entry });
      c = cards.get(ev.id);
      if (!c) return;
    }
    const up = ev.exit > ev.entry;
    c.el.classList.remove('call', 'put');
    c.el.classList.add(ev.status);
    const big = ev.status === 'win' ? 'WIN ✓' : ev.status === 'loss' ? 'LOSS ✕' : 'DRAW';
    c.el.querySelector('.result .big').textContent = big;
    const profit = ev.status === 'win' && ev.payout ? ` · +${ev.payout}% on stake` : '';
    c.el.querySelector('.result .det').textContent =
      `${ev.direction === 'CALL' ? 'BUY' : 'SELL'} settled: price ${price(ev.entry)} → ${price(ev.exit)} (${up ? '▲' : '▼'})${profit}`;
    c.el.querySelector('.live').innerHTML = '<i></i>SETTLED';
    const acc = accuracy(ev);
    c.el.querySelector('.result .rec').innerHTML = recordHtml(ev, acc);
    c.el.querySelector('.acc .v').innerHTML = acc.value;
    c.el.querySelectorAll('.badge').forEach((b) => { b.className = 'badge ' + acc.cls + (b.classList.contains('mini') ? ' mini' : ''); b.textContent = acc.badge; });
    c.dismissAt = Date.now() / 1000 + 10;
    c.settled = true;
  }

  // ---- trading guard alerts (daily target / loss limit / streak / overtrading): a card like the signal cards, staying longer when it matters
  const GL = { success: ['✓', 'TARGET', 22], info: ['ℹ', 'HEADS-UP', 14], warn: ['!', 'WARNING', 30], danger: ['⛔', 'STOP', 60] };
  function addGuard(ev) {
    mount();
    stack.className = 'stack ' + ({ 'top-center': 'tc', 'top-right': 'tr', 'bottom-right': 'br', 'bottom-left': 'bl' }[settings.position] || 'bl');
    const key = 'g' + ev.id;
    if (cards.has(key)) return;
    const [icon, label, secs] = GL[ev.level] || GL.warn;
    const extra = ev.entry_t ? [{ l: 'Candle', v: hms(ev.entry_t) }] : [];
    const chips = [...(ev.chips || []), ...extra].slice(0, 4).map((x) => `<div class="m"><div class="l">${esc(String(x.l).toUpperCase())}</div><div class="v">${esc(x.v)}</div></div>`).join('');
    const prog = ev.progress != null ? `<div class="bar"><i style="width:${Math.max(3, Math.min(100, ev.progress * 100))}%"></i></div>` : '';
    const el = document.createElement('div');
    el.className = 'card g-' + (GL[ev.level] ? ev.level : 'warn');
    el.setAttribute('role', 'alert');
    el.innerHTML = `<div class="accent"></div><div class="pad">
      <div class="top"><span class="brand">${ev.kind === 'session' ? '⚡ LIVE SESSION' : ev.kind === 'headsup' ? '🎯 STRATEGY' : '🛡 TRADING GUARD'}</span><span class="lvl">${esc(ev.kind === 'headsup' ? 'GET READY' : ev.kind === 'session' && ev.stage ? ({ started: 'LIVE', headsup: 'GET READY', cancelled: 'CANCELLED', ended: 'ENDED' }[ev.stage] || label) : label)}</span><span class="live"></span><button class="x" title="Dismiss" aria-label="Dismiss">×</button></div>
      <div class="gmain"><div class="gicon">${icon}</div><div><div class="gtitle">${esc(ev.title)}</div><div class="gmsg">${esc(ev.message)}</div></div></div>
      ${chips ? `<div class="gchips">${chips}</div>` : ''}${prog}</div><div class="life"></div>`;
    el.querySelector('.x').addEventListener('click', () => dismiss(key));
    stack.append(el);
    cards.set(key, { el, ev, guard: true, dismissAt: Date.now() / 1000 + secs, secs });
    const gk = [...cards.keys()].filter((k) => cards.get(k).guard);
    while (gk.length > 3) dismiss(gk.shift());
    start();
    tick();
  }

  // ---- a live session has started / ended: a dialog in the middle of the page (the other stages stay small cards). One at a time; Esc, the backdrop or the buttons close it.
  let dlgEl = null, dlgTimer = null;
  function closeDialog() { clearTimeout(dlgTimer); if (dlgEl) { dlgEl.remove(); dlgEl = null; } document.removeEventListener('keydown', onDlgKey, true); }
  function onDlgKey(e) { if (e.key === 'Escape') { closeDialog(); e.stopPropagation(); } }
  function addSessionDialog(ev) {
    mount();
    closeDialog();
    const start = ev.stage === 'started', r = ev.result || {};
    const premium = ev.session_tier === 'premium';
    const net = typeof r.net === 'number' ? (r.net >= 0 ? '+' : '') + r.net.toFixed(2) : null;
    const res = !start && r.total
      ? `<div class="res"><div class="m"><div class="l">WINS</div><div class="v" style="color:#86efac">${r.wins || 0}</div></div><div class="m"><div class="l">LOSSES</div><div class="v" style="color:#fca5a5">${r.losses || 0}</div></div>${net ? `<div class="m"><div class="l">NET</div><div class="v">${esc(net)}</div></div>` : ''}</div>` : '';
    const back = document.createElement('div');
    back.className = 'dback';
    back.innerHTML = `<div class="dlg ${start ? 'start' : 'end'}" role="alertdialog" aria-modal="true" aria-label="${start ? 'Live session started' : 'Live session ended'}"><div class="top3"></div><div class="body">
      <div class="ic"><i></i><i></i><b>${start ? '◉' : '■'}</b></div>
      ${start ? '<div class="livetag"><u></u>LIVE NOW</div>' : ''}
      <h2>${start ? 'A live session has started' : 'The live session has ended'}</h2>
      <div class="who">${esc(ev.session_title || 'Live session')}<span class="${premium ? 'prem' : ''}">${premium ? 'PREMIUM' : 'FREE'}</span></div>
      <p>${start ? 'Signals come with the candle and the area marked on the chart. Open the session to follow along, and watch for the heads-up before each signal.'
        : (r.total ? 'Here is how it went. Every signal was counted, wins and losses.' : 'The host has wrapped up. The record is in the session history.')}</p>
      ${res}
      <div class="btns"><button class="no">${start ? 'Not now' : 'Close'}</button><button class="go">${start ? 'Join the session' : 'See the results'}</button></div></div><div class="auto"></div></div>`;
    back.addEventListener('mousedown', (e) => { if (e.target === back) closeDialog(); });
    back.querySelector('.no').addEventListener('click', closeDialog);
    back.querySelector('.go').addEventListener('click', () => { try { chrome.runtime.sendMessage({ __qxsOpenPanel: true }); } catch (_) { /* extension reloaded: the toolbar button still works */ } closeDialog(); });
    root.appendChild(back);
    dlgEl = back;
    document.addEventListener('keydown', onDlgKey, true);
    const secs = start ? 60 : 40, bar = back.querySelector('.auto');
    bar.style.transition = `transform ${secs}s linear`; requestAnimationFrame(() => { bar.style.transform = 'scaleX(0)'; });
    dlgTimer = setTimeout(closeDialog, secs * 1000);
    const go = back.querySelector('.go'); if (go && go.focus) go.focus({ preventScroll: true });
  }

  function tick() {
    const now = Date.now() / 1000;
    for (const [id, c] of cards) {
      if (c.guard) {
        const left = Math.max(0, c.dismissAt - now);
        const lf = c.el.querySelector('.life'); lf.style.display = ''; lf.style.width = Math.min(100, (left / c.secs) * 100) + '%';
        if (now > c.dismissAt) dismiss(id);
        continue;
      }
      if (!c.settled) {
        const rem = Math.max(0, c.ev.expire_t - (now + c.offset));
        const mm = Math.floor(rem / 60), ss = Math.floor(rem % 60);
        c.el.querySelector('.cd').textContent = rem <= 0 ? '…' : `${mm}:${String(ss).padStart(2, '0')}`;
        c.el.querySelector('.fg').setAttribute('stroke-dashoffset', String(C * (1 - Math.min(1, rem / c.ev.tf))));
        c.el.querySelector('.life').style.display = 'none';
      } else {
        const left = Math.max(0, c.dismissAt - now);
        const lf = c.el.querySelector('.life'); lf.style.display = ''; lf.style.width = Math.min(100, left * 10) + '%';
      }
      if (now > c.dismissAt) dismiss(id);
    }
    if (!cards.size) stop();
  }
  function start() { if (!timer) timer = setInterval(tick, 250); }
  function stop() { clearInterval(timer); timer = null; }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.__qxsNotify) return;
    settings = msg.settings || settings;
    if (typeof msg.skew === 'number') skew = msg.skew;
    if (msg.playHere && window.QXSound && settings.sound !== false) window.QXSound.play(msg.sound || 'call', settings.volume);
    if (settings.alerts === false) return;
    const ev = msg.__qxsNotify;
    if (ev.kind === 'signal') addSignal(ev); else if (ev.kind === 'result') addResult(ev); else if (ev.kind === 'guard' && settings.guard !== false) addGuard(ev); else if (ev.kind === 'headsup') addGuard(ev); else if (ev.kind === 'session' && settings.sessions !== false) { if (ev.stage === 'started' || ev.stage === 'ended') addSessionDialog(ev); else addGuard(ev); }
  });
})();
