# Deploying Papertrade (portfolio demo)

Four pieces, each on a free or cheap tier:

| Piece | Where | Notes |
|---|---|---|
| Web (`apps/web`, Next.js) | **Vercel** | Proxies `/api/*` to the API, so cookies stay first-party |
| API (`apps/api`, Fastify) | **Railway** (Docker) | Runs migrations on start; **exactly one instance** |
| Postgres | **Neon** (or Railway Postgres) | Postgres 16+; point-in-time restore on Neon |
| market-intel (`../market-intel`) | **Railway** (Docker), optional | Company data panels; the app works without it |

Redis is not needed. Everything below is done in the providers' dashboards; nothing here creates
accounts for you.

## 0. Before you start

- Push both repos to GitHub (`trading-app` and `market-intel`).
- Generate **new** production secrets; don't reuse the dev ones:
  - `BETTER_AUTH_SECRET` and `DATA_KEY_SECRET`: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` (run twice)
  - VAPID keys: `cd apps/api && npx web-push generate-vapid-keys`
  - `MARKET_INTEL_API_KEY`: another random string as above (used by both API and market-intel)
- Decide the public address of the web app, e.g. `https://papertrade.example.dev` (a custom domain
  on Vercel, or the `*.vercel.app` one). This is `WEB_ORIGIN` below.

## 1. Database (Neon)

Already set up: Neon project `orange-pond-49532720`, branch `production`, linked from this repo
(`neon.ts` declares Postgres only; `.neon` and `.env.neon` are local and git-ignored). All
migrations are applied.

- `.env.neon` holds `DATABASE_URL` (pooled, `-pooler` host) and `DATABASE_URL_UNPOOLED` (direct).
  Refresh it with `neon env pull --file .env.neon`. Don't pull into `.env`: that would point
  local dev and tests at production.
- The API uses the **pooled** URL for app traffic (prepared statements are switched off
  automatically for `-pooler` hosts) and the **direct** URL for migrations.
- To run the API locally against Neon: `node --env-file=../../.env --env-file=.env.neon …`
  (later files win), as in step 5 of the Neon setup.

## 2. market-intel (Railway, optional)

1. New service → Deploy from GitHub → `market-intel`. Railway picks up `railway.json` and the Dockerfile.
2. Variables:
   - `MI_API_KEYS` = your `MARKET_INTEL_API_KEY`
   - `MI_SEC_USER_AGENT` = `Papertrade <your contact email>` (SEC requires a real contact)
   - any other `MI_*` settings from its `.env.example`
3. Optional: attach a volume at `/data` so its cache survives redeploys.
4. Keep it private: don't generate a public domain. The API reaches it over Railway's private
   network at `http://<service-name>.railway.internal:<port>` (Railway shows the address).

## 3. API (Railway)

1. New service → Deploy from GitHub → `trading-app`.
2. Settings → **Config-as-code path**: `apps/api/railway.json` (Dockerfile build from the repo root,
   one replica, health check on `/health`). Leave the root directory empty.
3. Variables:

   | Variable | Value |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DATABASE_URL` | Neon pooled connection string (`DATABASE_URL` in `.env.neon`) |
   | `DATABASE_URL_UNPOOLED` | Neon direct connection string, used for migrations |
   | `BETTER_AUTH_SECRET` | new secret |
   | `WEB_ORIGIN` | `https://…` address of the web app (must be https) |
   | `RESEND_API_KEY` | a Resend key with sending access to your domain |
   | `EMAIL_FROM` | `Papertrade <alerts@trading-app.mail.brightbench.dev>` |
   | `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY`, `ALPACA_FEED` | your Alpaca keys, `iex`; leave the keys out to run on sample data |
   | `DATA_KEY_SECRET` | new secret (enables "bring your own key") |
   | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | new VAPID pair, `mailto:` contact |
   | `MARKET_INTEL_URL`, `MARKET_INTEL_API_KEY` | private URL from step 2 and the shared key (omit both to run without it) |

   Railway sets `PORT`; the API uses it and listens on all interfaces automatically.
4. **Settings → Networking → Generate domain** (e.g. `papertrade-api.up.railway.app`). Note it for
   step 4. The browser never calls it directly, only Vercel does.
5. Deploy. The logs should show `migrations applied`, then the server listening. `GET /health`
   returns `{"status":"ok",…}` with `postgres: "ok"`.

**Never scale the API above one replica.** The order engine, alert checks, screener jobs and
equity snapshots run on timers inside the process; two copies would process orders twice.

## 4. Web (Vercel)

1. Add New → Project → import `trading-app`.
2. **Root Directory**: `apps/web`. Vercel detects Next.js and pnpm and installs the whole workspace.
3. Environment variable: `API_INTERNAL_URL` = `https://<API domain from step 3.4>`
   (used by the `/api/*` rewrite at build time, so redeploy after changing it).
4. Deploy, then add your custom domain if you use one. It must match `WEB_ORIGIN` exactly
   (scheme + host, no trailing slash). If you change it, update `WEB_ORIGIN` on the API too.

## 5. After the first deploy

- Sign in with a magic link, set a starting balance, place a paper order.
- Settings → Notifications → turn on push and **Send test** (needs https, which Vercel provides).
- Resend: add a DMARC record (`_dmarc.trading-app.mail.brightbench.dev` TXT `v=DMARC1; p=none;`)
  so sign-in emails don't land in spam.
- Anyone with an email address can create an account. Resend's free plan sends 100 emails a day,
  which is plenty for a portfolio demo.

## Things to know

- **Data**: Alpaca's free (IEX) data and the market-intel sources are fine for a personal/portfolio
  demo. A public product with real users would need a market-data licence that allows display to
  others. The footer already says the data is not investment advice.
- **Cold starts**: Neon's free tier sleeps when idle; the first request after a pause takes a
  second or two longer.
- **Neon's free quota** (100 CU-hours a month, 400 hours at 0.25 CU): background jobs only query
  during market hours or when something changed, about 7 hours on a trading day. Cap the compute at
  0.25 CU, and don't add jobs that query on a timer around the clock. If the quota runs out, sign-in
  fails with "Could not send the link" and the API logs SQLSTATE `53000`. The API keeps open-order
  and alert state in memory, so rows edited by hand in the database need an API restart.
- **Changing secrets**: a new `DATA_KEY_SECRET` makes stored user keys unreadable (users re-enter
  them); new VAPID keys mean everyone turns push on again.
- **Rollbacks**: Railway and Vercel both keep previous deployments; migrations are additive, so
  rolling the API back one version is safe.
