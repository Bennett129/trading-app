# Papertrade

Paper-trading web app: a Next.js frontend and Fastify API in one monorepo. Market data comes
from Alpaca; company intelligence comes from the separate [`market-intel`](../market-intel)
service. See [`PLAN.md`](PLAN.md) for the full design and roadmap.

```
apps/web         Next.js app (UI, magic-link auth from phase 1)
apps/api         Fastify API (market data, paper-trading engine, alerts, notifications)
packages/shared  Types, zod schemas and helpers shared by web and api
```

## Getting started

```bash
corepack enable          # provides the pinned pnpm version
pnpm install
cp .env.example .env
docker compose up -d     # postgres + redis (add `--profile intel` for market-intel)
pnpm dev                 # web on :3000, api on :4000
```

| Command                     | What it does                   |
| --------------------------- | ------------------------------ |
| `pnpm dev`                  | Run web + api with hot reload  |
| `pnpm build`                | Production build               |
| `pnpm typecheck`            | TypeScript across all packages |
| `pnpm test`                 | Unit tests (Vitest)            |
| `pnpm lint` / `pnpm format` | Biome lint / auto-fix          |

## Status

Phase 0 is done: monorepo, CI, API skeleton (`/health`, `/market/status`), and the app shell.
The shell has a collapsible sidebar, top bar with ticker search, market status, theme toggle and
notifications, plus an appearance settings page (theme, accent, font size, density, price
colours, reduced motion).

> Simulated trading for education. Market data © its providers; not investment advice.
