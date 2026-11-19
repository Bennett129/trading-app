# Papertrade

Paper-trading web app: a Next.js frontend and Fastify API in one monorepo. Market data comes
from Alpaca; company intelligence comes from the separate [`market-intel`](../market-intel)
service. See [`PLAN.md`](PLAN.md) for the full design and roadmap.

```
apps/web         Next.js app (UI); proxies /api/* to the API so cookies stay first-party
apps/api         Fastify API (auth, paper-trading engine, market data, alerts, notifications)
packages/shared  Types, zod schemas and helpers shared by web and api
```

## Getting started

```bash
corepack enable          # provides the pinned pnpm version
pnpm install
cp .env.example .env     # then set BETTER_AUTH_SECRET (command in the file)
```

**Postgres**, either:
- a local install (e.g. PostgreSQL 18 on Windows):
  `psql -U postgres -h localhost -f scripts/create-local-db.sql`
- or Docker: `docker compose --profile db up -d`

Then:

```bash
pnpm --filter @trading/api db:migrate
pnpm dev                 # web on :3000, api on :4000
```

Without `ALPACA_KEY_ID`/`ALPACA_SECRET_KEY` the API serves deterministic **sample** prices, and
the UI labels them as such.

**Company data** (earnings, insiders, analysts, fundamentals, auto support/resistance) comes
from `market-intel`. Run it in a second terminal and point the API at it:

```bash
cd ../market-intel && uv run mi serve      # http://localhost:8001
# trading-app/.env: MARKET_INTEL_URL=http://localhost:8001
```

Without it the app works normally; the stock page's company panels explain what's missing.

Open http://localhost:3000 and sign in with any email. Without `RESEND_API_KEY` the magic link
is printed in the API terminal instead of emailed. With Resend's test sender
(`onboarding@resend.dev`), emails only reach the address that owns the Resend account; verify a
domain to send to anyone.

| Command                                 | What it does                                 |
| --------------------------------------- | -------------------------------------------- |
| `pnpm dev`                              | Run web + api with hot reload                |
| `pnpm build`                            | Production build                             |
| `pnpm typecheck`                        | TypeScript across all packages               |
| `pnpm test`                             | Unit tests (Vitest)                          |
| `pnpm lint` / `pnpm format`             | Biome lint / auto-fix                        |
| `pnpm --filter @trading/api db:generate` | New SQL migration from `src/db/schema.ts`    |
| `pnpm --filter @trading/api db:migrate`  | Apply migrations                             |

The API's auth/onboarding integration tests run when `TEST_DATABASE_URL` is set (they wipe that
database), e.g. `TEST_DATABASE_URL=postgres://trading:trading@localhost:5432/trading_test pnpm test`.

## Deploying

See [DEPLOY.md](DEPLOY.md): Vercel for the web app, Railway (Docker) for the API and
market-intel, Neon for Postgres. The API runs migrations on start and must run as one instance.

## Status

- **Phase 0:** monorepo, CI, app shell (sidebar, top bar with ticker search, market status,
  theme toggle, notifications) and appearance settings.
- **Phase 1:** email magic-link sign-in (Better Auth + Resend), onboarding with a chosen
  starting balance, account reset (old account archived), user menu with sign-out.
- **Phase 2:** market data behind a provider interface (Alpaca, or labelled synthetic sample
  data when no keys are set), top-bar search with live prices, and the stock page chart
  (1D/1W/1M/6M/1Y/All/custom, line or candles, volume, Eastern time axis).
- **Phase 3:** paper-trading engine: market and limit orders (shares or dollars, fractional),
  buying-power reservations, fills at bid/ask with 1-minute-bar reconciliation, day/GTC expiry,
  positions with average cost and realised P&L, an exact decimal ledger, equity snapshots, the
  order ticket and the Portfolio page.
- **Phase 4:** stop, stop-limit and trailing-stop orders; bracket orders (entry plus take-profit
  and stop-loss) and one-cancels-other exit pairs; gap-aware stop fills from 1-minute bars;
  splits and cash dividends from Alpaca applied to positions, open orders and cash; working
  orders drawn on the stock chart.
- **Phase 5:** price and trendline alerts (touch or 1-minute close), drawn and dragged on the
  chart; dragging order lines amends the order; in-app notifications for alerts, fills,
  rejections, expiries, dividends and splits, with optional alert emails; the Alerts page.
- **Phase 6:** market-intel integration: chart layers for your trades, earnings (beat/miss),
  dividends and splits, analyst up/downgrades, insider buys/sells, auto support/resistance, a
  trend channel and analyst price targets; Stats/Analysts/Insiders/Events panels; a "Between"
  summary (return, drawdown, high/low, events) for the range on screen.
- **Phase 7:** dashboard with a drag-and-drop, resizable widget grid saved per user (keyboard
  move/resize too): watchlists with sparklines, shortcuts, portfolio performance, trending
  movers, heatmap, upcoming events, insider and analyst feed, positions and orders, market
  pulse, news and active alerts. Watchlists can be managed from the dashboard or the stock page.
- **Phase 8:** Calendar with three linked views: a month grid with a daily P&L heatmap and icons
  (trades, earnings, dividends, alerts, notes), a graph view (equity curve or daily P&L bars) and
  a mixed view whose bars and day strip highlight each other and can be brushed to total a
  range. A day drawer shows start/end equity, an intraday curve, fills, events, cash, alerts and
  notes (add or delete). P&L spans account resets.
- **Phase 9:** screener over ~100 large caps plus your watchlists and holdings. Technicals
  (price, day/3M return, RSI, vs 200-day, distance from the 52-week high, volume) come from
  Alpaca daily bars; company data (sector, market cap, P/E, margin, analyst upside, insider
  buying, next earnings) is fetched slowly in the background from market-intel so SEC isn't
  flooded. Free-text filters (`rsi<35 pe<20 tech insider>100k`), presets, sortable results with
  sparklines, bulk add to a watchlist, and saved screens with a daily new-matches alert.
- **Phase 10:** bar replay (pick a past date; daily, hourly or 5-minute bars play forward at
  1×/5×/20× and you trade a separate practice account filled by the live engine's bar rules; the
  API never sends bars past the cursor) and bring-your-own Alpaca key (Settings → Market data;
  checked with Alpaca, stored AES-256-GCM encrypted with `DATA_KEY_SECRET`, used for that user's
  charts and quotes).
- **Web push:** Settings → Notifications turns on system notifications per browser for price
  alerts, fills, order updates and screen matches. A background sender picks up new in-app
  notifications every 3 seconds (so rolled-back changes never push), encrypts them per browser
  and sends them only to the browser vendors' push services (an allow-list, so the API can't be
  pointed at arbitrary URLs). Needs `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`.
- **Market holidays:** a rule-based NYSE calendar (holidays, 13:00 early closes) drives the
  fallback market status, sample data, day-order expiry and the daily jobs.

> Simulated trading for education. Market data © its providers; not investment advice.
