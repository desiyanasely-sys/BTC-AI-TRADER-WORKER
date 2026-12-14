# BTC AI Trader Worker

Cloudflare **Workers** application. This is not a Cloudflare Pages project.

## Local development
1. Install Node.js LTS.
2. Run `npm install`.
3. Copy `.dev.vars.example` to `.dev.vars` only if you want to test Telegram.
4. Run `npm run dev`.

## Cloudflare deployment
1. Authenticate with `npx wrangler login`.
2. Deploy with `npm run deploy` (runs `wrangler deploy`).
3. Add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as Worker secrets only if Telegram testing is needed.

## Included in this foundation
- Cloudflare Worker entrypoint at `src/index.js`.
- Static dashboard assets served from `public/` using the Workers assets binding.
- Binance public USDⓈ-M Futures snapshot (no paid API key).
- RSS headline aggregation from CoinDesk, Cointelegraph, and Bitcoin Magazine.
- Health endpoint and optional Telegram test endpoint.
- Paper-trading-only direction; no live exchange order execution.

## API endpoints
- `GET /api/health`
- `GET /api/market`
- `GET /api/news`
- `POST /api/telegram/test`

## Data integrity and safety
A single open-interest snapshot cannot determine OI direction; historical comparison is required. Missing data is returned as unavailable rather than fabricated. Headline sentiment is a simple keyword heuristic and must not be treated as verified context. Strategy revisions and trade decisions will be versioned and explainable. Live orders remain disabled.
