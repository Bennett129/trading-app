# Trading App — Project Plan (v2)

A paper-trading web app. Users sign up with an email magic link, pick a starting balance, and trade simulated money against real market data.

**Changes from v1**
- **No Alpaca Broker sandbox.** Alpaca is used only for market data. Users, balances, orders and positions live in our own database, and our own **paper-trading engine** fills orders.
- **Two repos, not three:**
  - `trading-app` (this repo): Next.js frontend and Node backend in one monorepo.
  - `market-intel` (`../market-intel`): standalone Python Yahoo Finance service. See its own `PLAN.md`.
- Auth is **Better Auth magic links sent with Resend**.
- Users **choose their starting balance** at sign-up and again when they reset their account.

---

## 1. Decisions and their reasons

### 1.1 Why the frontend and backend share one repo
The Node API exists only to serve this app. The web app and the API share request/response types, zod schemas and websocket message formats, and most features change both at once (e.g. "add trailing stop" touches the engine, the API and the chart).
- **In one repo:** one PR per feature and types that can't drift apart.
- **In separate repos:** shared types would need publishing as a versioned package, every feature becomes two coordinated PRs, and nothing is gained because no other project uses the API.

They are still **separate apps that deploy separately** (`apps/web` → Vercel, `apps/api` → a long-running host).

`market-intel` is different. It's meant for other projects (e.g. a trading bot), so it gets its own repo, its own release cycle and a versioned HTTP contract.

### 1.2 Why our own paper-trading engine instead of the Broker sandbox
| | Broker API sandbox | Own engine + Alpaca data only (chosen) |
|---|---|---|
| Email-only sign-up | Needs fake KYC data for every user | Works as is |
| Per-user balances | Journals from a firm account | One row in our DB, any amount |
| Order types | Alpaca's set; diagonal-line sells still need our code | Everything goes through one engine: horizontal, diagonal, conditional |
| Reset account / custom start balance | Awkward | Trivial |
| Portfolio history and calendar data | Alpaca endpoint, limited detail | Our own ledger, as detailed as we like |
| Fill realism | Alpaca's simulator | We must model it (see §4); simpler than real |
| Sandbox reliability | Data may be wiped; behaviour can change | We control it |
| Work required | Provisioning plus KYC hacks | Engine, ledger, corporate actions |

The engine is more work, but it removes the most fragile and awkward part of v1. It also enables features the sandbox couldn't support, such as **bar replay** (§3.3).

### 1.3 Alpaca terms of service: read this
- **Using Alpaca only for data is not itself a problem.** Many Alpaca users take only data.
- **Showing that data to other users is.** Alpaca's support article states that [you cannot redistribute data from the Alpaca API](https://alpaca.markets/support/redistribute-alpaca-api). One free key feeding prices to every user of a public app counts as redistribution.
- **The Broker sandbox would not have fixed this.** Displaying data to end users is meant to go through a Broker API partner agreement. A sandbox hack is not that agreement.
- **Yahoo has the same issue.** Yahoo's terms are for personal, non-commercial use, and `yfinance` is unofficial.

**What that means in practice:**
1. **Portfolio or demo with a handful of invited users:** low practical risk, but technically outside the terms. Say so in the README, keep the app non-commercial, and don't promote it as a public product.
2. **Bring your own key (recommended, built in from the start):** in Settings a user can paste their **own free Alpaca API key**. Their data then comes from their own account, which is not redistribution. It also gives each user their own rate limit. Sign-up stays email-only; the key is optional and stored encrypted.
3. **Shared demo key** as the fallback for users without a key. It can be switched off with an env flag if the app ever goes public.
4. **Before any public or commercial launch:** swap the market-data provider for one licensed for display (e.g. Polygon/Massive or Alpaca's Broker/business data plans, after written confirmation from their sales team). The `MarketDataProvider` interface (§5.2) makes this a config change, not a rewrite.

> I'm not a lawyer. The Alpaca support article is dated 2022 and I could not find current primary terms covering this case. If it ever matters commercially, get written confirmation from Alpaca.

---

## 2. Architecture

```
          trading-app repo                                         market-intel repo
┌──────────────────────┐  HTTPS / server actions ┌─────────────────────────────┐   REST + webhooks  ┌────────────────────┐
│ apps/web (Next.js)   │ ──────────────────────▶ │ apps/api (Node, Fastify)    │ ─────────────────▶ │ market-intel (Py)  │
│ UI, magic-link auth, │ ◀──── WebSocket ─────── │ • Market data gateway       │ ◀───────────────── │ yfinance → normal. │
│ CRUD via actions     │  prices, fills, notifs  │ • Paper-trading engine      │                    │ snapshots, signals │
└──────────┬───────────┘                         │ • Alert / line engine       │                    └────────────────────┘
           │                                     │ • Notifications (Resend)    │
           ▼                                     │ • Jobs (BullMQ)             │ ── REST + WS ──▶ Alpaca Market Data
     ┌──────────┐  ┌───────┐                     └─────────────────────────────┘
     │ Postgres │  │ Redis │  cache, pub/sub, queues, price bus
     └──────────┘  └───────┘
```

### Repo layout
```
trading-app/
├── apps/
│   ├── web/                 Next.js 15 (App Router)
│   └── api/                 Fastify + workers
│       └── src/
│           ├── market/      MarketDataProvider (alpaca impl), stream hub, symbol index
│           ├── engine/      orders, fills, ledger, positions, corporate actions, equity snapshots
│           ├── rules/       alert / line evaluation (pure functions)
│           ├── notify/      in-app, email (Resend), web push
│           └── intel/       market-intel client + cache
├── packages/
│   ├── shared/              zod schemas, DTOs, ws message types, widget registry types
│   └── intel-client/        TS client generated from market-intel's OpenAPI (pinned version)
├── docker-compose.yml       postgres, redis (+ market-intel image for local dev)
└── PLAN.md
```

### Tech choices
| Concern | Choice |
|---|---|
| Monorepo | pnpm workspaces + Turborepo |
| UI | Next.js 15, Tailwind, shadcn/ui (Radix) |
| Client data | TanStack Query + Zustand |
| Price chart | TradingView lightweight-charts v5 (custom primitives for draggable lines; attribution link required) |
| Other charts | Recharts / visx |
| Dashboard grid | react-grid-layout |
| Auth | **Better Auth** with the **magic-link plugin**, Postgres adapter |
| Email | **Resend** + React Email (magic links, alerts, fills, digests) |
| DB / ORM | Postgres + Drizzle (money as `numeric`, never float) |
| Queue / cache | Redis + BullMQ |
| Tests | Vitest, Playwright |

---

## 3. Frontend

### 3.1 Shell
- **Collapsible sidebar:** Dashboard, Portfolio, Calendar, Search, Alerts, Settings. Collapses to icons; becomes a drawer on mobile.
- **Top bar:**
  - **Search** (`/` or `Ctrl+K`): top 5 results with symbol, name, price, % change and sparkline. Ranking: exact symbol > prefix > fuzzy name, weighted by popularity and by whether the user holds or watches it. Searched against an in-memory index of Alpaca's asset list, refreshed daily.
  - **Market status pill:** open, pre-market, after-hours or closed, from Alpaca's clock and calendar.
  - **Theme toggle.**
  - **Notifications bell:** live over websocket with an unread badge (fills, alerts, earnings for holdings, insider buys).

### 3.2 Sign-up and onboarding
1. Enter email → **magic link** (Resend) → signed in.
2. First run: **choose a starting balance**. Presets are $1k, $10k, $100k, $1M, or a custom amount within limits. Optionally connect your own Alpaca key (§1.3).
3. A default dashboard layout and a starter watchlist are created.

The balance can be reset at any time in Settings. A reset archives the old account history, so the calendar can still show past runs.

### 3.3 Dashboard
Widgets register `{ id, title, defaultSize, minSize, settingsSchema (zod), Component }`. The settings panel is generated from the schema. Layouts are saved per breakpoint per user.

| # | Widget | Data source |
|---|---|---|
| 1 | **Watchlist** (multiple lists, live prices, sparklines) | Alpaca |
| 2 | **Stock shortcuts** (pinned tiles) | Alpaca |
| 3 | **Portfolio performance** (equity curve vs SPY, P&L) | Our ledger + equity snapshots |
| 4 | **Trending** (movers / most active / Yahoo trending tabs) | Alpaca screener + market-intel |
| 5 | **Market heatmap** (holdings or sectors treemap) | Alpaca + market-intel sectors |
| 6 | **Upcoming events** (earnings, ex-div, splits for holdings and watchlist) | market-intel |
| 7 | **Insider & smart-money feed** | market-intel |
| 8 | **Analyst moves** (upgrades, downgrades, targets) | market-intel |
| 9 | **Positions & open orders** (one-click close or cancel) | Our engine |
| 10 | **Market pulse** (indices, VIX, yields, DXY, BTC) | market-intel |
| 11 | **News** for holdings | Alpaca news |
| 12 | **Active lines & alerts** (distance to trigger) | Our rules engine |

### 3.4 Stock page `/stocks/[symbol]`

**Chart and ranges**

| Button | Bar size |
|---|---|
| **1D** | 1-min bars, pre/post market shaded |
| **1W** | 5-min |
| **1M** | 1-hour |
| **6M** | daily |
| **1Y** | daily |
| **All** | weekly |
| **Custom** | date pickers + brush on an overview mini-chart |

The **"Between" panel** for the selected range shows:
- return, max drawdown, high/low
- your fills
- earnings (beat/miss), dividends, splits
- analyst actions, insider trades
- alerts that fired, your notes

Clicking any item jumps the chart to that date.

**Data layers (toggle chips)**
- **Your trades:** buy and sell arrows at fill prices, with a line joining each entry to its exit and coloured by P&L.
- **Earnings `E`:** green or red for beat or miss; tooltip shows the surprise %.
- **Dividends `D`, splits `S`.**
- **Analyst ▲/▼:** upgrades and downgrades.
- **Insiders 👤:** marker size scaled by $ value; hover shows who and their role.
- **Price-target band:** analyst low, mean and high projected 12 months ahead.
- **Earnings expected-move cone:** options-implied ± move up to the next earnings date.
- **Auto support/resistance and trend channels:** from market-intel `/levels`, with a touch count shown on each line.
- **Indicators:** SMA, EMA, VWAP, Bollinger, RSI, MACD, volume profile.

**Action lines.** These are draggable lines saved in the DB. **All of them are run by our engine**, so horizontal and diagonal lines behave the same way.

| Tool | What it does | Visual |
|---|---|---|
| 🔔 **Alert line** | Notify when price crosses. Direction: up, down, either. Trigger: *touch* or *bar close beyond*. | Bell icon on the axis; pulses when it fires |
| 📐 **Trendline alert** | Diagonal line. The threshold at any moment is the line's value at that time. Can also be drawn on an indicator (e.g. RSI crosses 30). | Dashed line extending right, with "now: $182.40" |
| 🛑 **Stop line** | Creates or edits a stop or stop-limit order on the position. Can be **diagonal** ("sell if it breaks the uptrend"). | Red zone below: "−$412 (−3.1%) if hit" |
| 🎯 **Take-profit line** | Limit sell. Can be **diagonal** too. | Green zone: "+$860 (+6.4%)" |
| 📦 **Risk/Reward box** | Drag out entry, stop and target. Shows the R multiple and a position size based on your risk %. One click places the **bracket** (entry + stop + target as an OCO group). | Long/short box like TradingView's position tool |
| 🪜 **Trailing stop** | Trailing by % or $. The ribbon shows where it would have trailed over the visible history. | Stepped red ribbon |
| ⏰ **Time stop** | "Close the position if the target isn't hit by this date." A vertical line on the chart. | Vertical dashed line with a countdown |
| 🧮 **What-if ghost** | Hover anywhere to see "if you had bought N shares here, P&L now = …". Nothing is placed. | Ghost marker + P&L tooltip |
| 📌 **Note pin** | Note attached to a candle. Also appears on the Calendar. | Pin icon |

Clicking a line opens a mini ticket: edit price/anchors, convert alert ↔ order, set expiry, and choose which channels to notify.

**Bar replay mode** (only possible because we run our own engine). Pick a past date and the chart hides everything after it. Bars then play forward at 1×, 5× or 20×, and you trade in a **separate practice account** that the same engine fills against historical bars. It's good for learning and for testing the line tools.

**Side panel tabs:**
- Order ticket (market, limit, stop, stop-limit, trailing, bracket; day/GTC; extended hours toggle; shows cost, resulting cash and position size)
- Key stats
- Fundamentals
- Analysts
- Ownership & insiders
- Events
- News
- Signals (market-intel score with a reason for each factor)

### 3.5 Portfolio page
- Positions: avg cost, market value, unrealised P&L, % of portfolio.
- Open orders with cancel and replace.
- Order history and fills.
- Cash ledger (deposits, buys, sells, dividends, split adjustments).
- Realised P&L by symbol.
- Performance stats: total return, vs SPY, max drawdown, win rate, average win/loss, Sharpe.
- Allocation donut by sector.

### 3.6 Calendar page
Three views share the same date range and filters:
- **Calendar view:** month grid. Each day shows a **daily P&L heatmap** colour plus icons for trades, earnings, dividends, alerts, notes and macro events. Clicking a day opens a drawer with:
  - start and end equity
  - an intraday equity mini-chart
  - fills
  - events for holdings and watchlist
  - notifications and notes
- **Graph view:** equity curve or daily P&L bars, with event markers.
- **Mixed view:** graph on top and a calendar strip below, **linked**. Hovering one highlights the other, and brushing the graph selects days.

Data comes from our own `equity_snapshots`, `fills`, `ledger_entries`, `notifications`, `notes`, plus market-intel event calendars.

### 3.7 Search page (screener)
- Filter rows: sector, market cap, P/E, analyst upside, insider net buying, earnings within N days, short % of float, RSI, price vs SMA200.
- Free-text chips that turn into filters.
- Sortable results with a sparkline column and bulk add to watchlist.
- Saved screens, plus **screen alerts** (re-run daily; notify on new matches).
- Presets: "Insider cluster buys", "Estimate upgrades", "Oversold quality", "Short-squeeze candidates", "Big expected earnings move".
- The coarse filtering happens in market-intel `/v1/screen`; the API then adds technical filters from Alpaca bars.

### 3.8 Settings
- **Appearance:** theme and accent; **font size** (root rem scale); density; up/down colours (with colour-blind presets); reduced motion.
- **Charts:** default range, chart type, default indicators and layers, timezone.
- **Trading:** default order type, confirm before submitting, risk % for the R/R tool, simulated slippage (off / realistic).
- **Notifications:** in-app, email, web push per category; quiet hours; daily digest.
- **Data:** connect your own Alpaca key (optional), with a status indicator showing which key is in use.
- **Account:** reset paper account (new starting balance), export CSV, delete account.

Settings are stored in the DB and mirrored to a cookie so the first page load already has the right theme and font size.

---

## 4. Paper-trading engine (`apps/api/src/engine`)

This is the core of the new approach. It is built as **pure, deterministic functions** around a small DB layer, so the same code handles live paper trading and bar replay.

### 4.1 Ledger model
- `accounts`: one active per user (plus archived and replay accounts); cash balance; starting balance; created and reset dates.
- `orders`: symbol, side, type, qty (fractional allowed), limit/stop/trail params, TIF, extended_hours, status, parent_id / oco_group_id, source (`ticket` | `line:{id}` | `bracket`).
- `fills`: order_id, qty, price, timestamp, the price source used (quote/trade/bar), and slippage applied.
- `positions`: materialised from fills; qty, avg cost, realised P&L.
- `ledger_entries`: append-only cash movements (`deposit`, `buy`, `sell`, `dividend`, `split_adjust`, `reset`). **The balance always equals the sum of the entries.** A nightly job checks this invariant.
- `equity_snapshots`: one row per account at the 16:00 ET close, plus 5-minute intraday points for the current day (older intraday points are rolled up after 30 days).

### 4.2 Fill rules (v1, kept simple and stated plainly in the UI)
| Order | Fills when | Fill price |
|---|---|---|
| Market (market open) | Immediately | Buy at the latest **ask**, sell at the **bid** (falls back to last trade), ± optional slippage |
| Market (market closed) | Queued until the open (or extended hours if enabled) | First trade or the opening price |
| Limit | Price trades through the limit, **checked against 1-min bar high/low** so brief crossings aren't missed | The limit price (or the open, if it gapped through) |
| Stop / stop-limit | Trigger is crossed, then the order becomes a market/limit order | As above. **A gap through the stop fills at the open, not the stop price.** |
| Trailing | High-water mark is tracked; trigger = HWM − trail | As stop |
| Bracket / OCO | Children activate when the parent fills; when one child fills, the other is cancelled | — |
| Line-based (diagonal) | Line value at the bar timestamp is crossed (by bar or close, per setting) | As stop or limit |

- **Out of scope for v1:** shorting, margin, options, partial fills, queue position. Buying power = cash minus reserved cash for open buy orders.
- Orders are validated against the asset list (tradable, fractionable) and the market calendar (holidays, early closes).
- **Corporate actions:** a daily job pulls splits and cash dividends (Alpaca corporate-actions endpoint; market-intel as a cross-check). It adjusts positions and open orders and credits dividends as ledger entries. Without this, P&L would be wrong after a split.

### 4.3 Price watching under free-tier limits
- One upstream Alpaca websocket for the whole server, managed by a **reference-counted subscription hub**.
- The free (IEX) plan limits websocket symbol subscriptions (around 30; check the current limit). Symbols are prioritised as follows:
  1. symbols with open orders or active lines
  2. symbols users are currently viewing
  3. everything else is **polled** with batched multi-symbol snapshot requests every ~10 s
- The engine also reconciles every minute against **1-min bars**. Even a polled symbol can't miss a crossing; it is just noticed up to about a minute late. Fills are timestamped at the bar where the crossing happened.
- **Users with their own key** get their own stream for their symbols. This takes load off the shared key's limit.

### 4.4 Execution flow
`price tick or bar` → `rules.evaluate(symbol, price/bar)` → matching orders/lines → **BullMQ job** with an idempotency key → transaction (fill + ledger entry + position update + order status) → websocket push + notification.

The transaction is serialised per account, so two triggers can't spend the same cash.

---

## 5. Backend API (`apps/api`)

### 5.1 Endpoints (sketch)
```
POST /auth/*                          (Better Auth: magic link via Resend)
POST /me/onboarding                   { startingBalance }
POST /me/account/reset                { startingBalance }
GET  /me/account | /me/positions | /me/orders | /me/fills | /me/ledger
POST /me/orders  (+ /preview)         PATCH /me/orders/:id   DELETE /me/orders/:id
GET  /me/equity?range=                from equity_snapshots
GET  /me/calendar?from=&to=           merged day-level data
CRUD /me/lines | /me/watchlists | /me/layouts | /me/notes | /me/screens | /me/settings
PUT  /me/data-key                     own Alpaca key (encrypted at rest)
GET  /market/search?q=                top-5
GET  /market/bars/:symbol?range=|from=&to=
GET  /market/snapshot?symbols=        batched
GET  /market/movers | /market/news
GET  /stocks/:symbol/overview         Alpaca snapshot + intel profile/fundamentals (merged)
GET  /stocks/:symbol/events?from=&to=
GET  /stocks/:symbol/levels
POST /screener/query
POST /replay/sessions                 bar replay
WS   /ws                              subscribe, prices, fills, notifications
```

### 5.2 `MarketDataProvider` interface
`bars()`, `latestQuote()`, `snapshots()`, `stream()`, `assets()`, `clock()`, `calendar()`, `corporateActions()`, `news()`, `movers()`.

The Alpaca implementation comes first. The provider is chosen per request (shared key or the user's own key), which keeps a future switch to a licensed provider small.

### 5.3 Other tables
`users`, `sessions`, `verification_tokens` (Better Auth), `user_settings`, `user_data_keys`, `dashboard_layouts`, `watchlists`, `watchlist_items`, `chart_lines` (type, symbol, anchors[], params, linked_order_id, status), `alert_events`, `notifications`, `notes`, `saved_screens`, `replay_sessions`.

### 5.4 Data used from each source
| Need | Source |
|---|---|
| Bars, quotes, trades, live stream, snapshots | Alpaca Market Data |
| Asset list, market clock and calendar | Alpaca |
| Splits and dividends (for the ledger) | Alpaca corporate actions, cross-checked with market-intel |
| News, movers, most active | Alpaca |
| Insiders, ownership, analysts, estimates, events, fundamentals, options-implied move, short interest, ESG, sectors, screener, macro tickers, signals, S/R levels | market-intel |
| Users, accounts, orders, fills, positions, P&L, equity history | **Our DB** |

---

## 6. Cross-cutting
- **Secrets:** the shared Alpaca key lives only in `apps/api`. User keys are encrypted (AES-GCM, key from env) and never sent back to the browser. market-intel uses a per-app API key.
- **Disclaimers:** "Simulated trading. Fills are approximations. Data from IEX via Alpaca and Yahoo Finance. Not investment advice." Shown in the footer and on the order ticket.
- **Tests:**
  - **Property tests for the engine:** the ledger always balances; no negative cash; OCO never fills both sides; split adjustments keep total value unchanged.
  - Golden-file tests for fill rules against recorded bars.
  - Playwright: magic link → choose balance → buy → set stop line → replayed price drop → fill + notification.
- **Observability:** pino logs, request IDs passed through to market-intel, `/metrics`.
- **Accessibility:** keyboard alternative for moving widgets, colour-blind palettes, font scaling.

---

## 7. Phases
| Phase | Deliverable |
|---|---|
| 0 ✅ | Monorepo, docker-compose, CI, app shell (sidebar, top bar, theme, font size) |
| 1 ✅ | Magic-link auth (Better Auth + Resend), onboarding with starting balance |
| 2 ✅ | Market data gateway + symbol search + stock page chart with ranges |
| 3 ✅ | **Engine v1:** market/limit orders, ledger, positions, Portfolio page, equity snapshots |
| 4 ✅ | Engine v2: stop, stop-limit, trailing, bracket/OCO, corporate actions |
| 5 ✅ | Action lines + alert engine + notifications (in-app, email) + Alerts page |
| 6 ✅ | market-intel integration: data layers, side panels, auto S/R |
| 7 ✅ | Dashboard + widgets |
| 8 ✅ | Calendar (three views) |
| 9 ✅ | Screener |
| 10 ✅ | Bar replay, bring-your-own-key, web push, NYSE holidays, glass UI polish |

market-intel is built in parallel in its own repo (see `../market-intel/PLAN.md`).

---

## 8. Risks
| Risk | Mitigation |
|---|---|
| Alpaca/Yahoo terms (redistribution) | Non-commercial demo, BYOK, provider interface, swap provider before any public launch |
| Fills look "too good" | Bid/ask fills, gap-through stops, optional slippage, "fills are simulated" note |
| Free-tier websocket symbol cap | Prioritised subscriptions + batched polling + 1-min bar reconciliation; BYOK streams |
| Ledger bugs corrupt balances | Append-only ledger, per-account serialisation, invariant checks, property tests |
| Missed corporate actions distort P&L | Daily job, cross-check with market-intel, admin re-run |
| Scope | Phases above |

---

## 9. Open decisions (defaults in brackets)
1. Limits on starting balance [$1k – $10M]
2. Fractional shares [yes]
3. Extended-hours trading [allowed if the user enables it per order]
4. Hosting [Vercel for web; Railway/Fly for api; Neon Postgres; Upstash Redis]

Sources: [Alpaca support: redistributing Alpaca API data](https://alpaca.markets/support/redistribute-alpaca-api) · [Alpaca Market Data docs](https://docs.alpaca.markets/docs/about-market-data-api) · [Alpaca Broker API FAQ](https://docs.alpaca.markets/docs/broker-api-faq)
