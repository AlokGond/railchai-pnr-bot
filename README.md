# RailChai PNR Bot

**Telegram bot:** [@pnr_statusbot](https://t.me/pnr_statusbot) · **Webhook service:** [railchai-pnr-bot.vercel.app](https://railchai-pnr-bot.vercel.app) · **Source:** [github.com/AlokGond/railchai-pnr-bot](https://github.com/AlokGond/railchai-pnr-bot)

An always-on Telegram bot that turns a 10-digit Indian Railways PNR into a clean, easy-to-read RailChai status card. It runs on Vercel as a secret-verified webhook, so no laptop, VPS or polling process is needed.

## What it does

- Branded Telegram profile: name **RailChai PNR Status**, short description, about text and a custom RailChai chai-and-rail profile photo from `assets/profile.jpg`.
- Send any 10-digit PNR (or `/pnr 1234567890`) and get a simple labelled card:
  - train name and number
  - journey date, class and quota
  - route, departure/arrival timing and platform
  - chart status and fare
  - each passenger's booking status, current status, coach and berth
- Inline **Refresh Status** button for the latest status.
- Inline **Route & Stops** button for the train's scheduled stops between boarding and destination, with a **Back to Status** button.
- Friendly, jargon-free Hinglish messages for missing charts, invalid PNRs, timeouts and rate limits.
- Every card is signed **RailChai** with the update time; the underlying data provider is never named in user-facing copy.
- `/start`, `/help` and `/pnr` commands, plus a menu of commands in Telegram.
- Replies use HTML formatting and never store PNRs in a database.

## Architecture

- **Telegram Bot API** sends updates to a Vercel serverless function via webhook (`POST /api/telegram`), verified with `X-Telegram-Bot-Api-Secret-Token`.
- **ConfirmTkt public web endpoints** (the same ones RailChai uses client-side) are called server-side for PNR and schedule data; no API key is needed.
- **No database, no polling, no long-running process.** Vercel keeps the webhook endpoint available 24x7 and scales per request.
- `GET /api/health` reports whether the bot token and webhook secret are configured.
- `GET /` returns a small JSON service card.

```
api/
  index.js       service card at /
  health.js      /api/health
  telegram.js    Telegram webhook (POST only, secret-verified)
lib/
  confirmtkt.js  PNR + schedule lookups and normalization
  format.js      Telegram HTML status cards, route cards and keyboards
  handler.js     update routing: messages, commands, callbacks, errors
  telegram.js    small Bot API client
scripts/
  setup.mjs      one-time webhook + profile + commands setup
assets/
  profile.jpg    512x512 RailChai bot profile photo
test/
  bot.test.js    unit tests for parsing, formatting, callbacks and webhook security
```

## Deploy

1. Create a bot with [@BotFather](https://t.me/BotFather) → `/newbot` → copy the token.
2. Deploy this repo to Vercel (project auto-detects the `/api` functions; no build step).
3. Add environment variables in Vercel for Production, Preview and Development:

   | Variable | Value |
   | --- | --- |
   | `TELEGRAM_BOT_TOKEN` | Token from BotFather |
   | `TELEGRAM_WEBHOOK_SECRET` | Long random string (`A-Z a-z 0-9 _ -`) |

4. Register the webhook and bot profile:

   ```bash
   TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... \
     node scripts/setup.mjs --url https://your-project.vercel.app
   ```

   The script calls `setWebhook` with the secret token, `setMyName` (`RailChai PNR Status`), `setMyDescription`, `setMyShortDescription`, `setMyCommands`, uploads `assets/profile.jpg` through `setMyProfilePhoto`, then prints the live `getWebhookInfo`. Pass `--photo path/to/photo.jpg` to use a different 512x512 JPEG.

5. Open the bot in Telegram and send a 10-digit PNR.

## Local development

Requires Node 20+ (uses built-in `fetch`, `node:test`; no runtime dependencies).

```bash
npm test
```

To point the local script at a deployed URL, copy `.env.example` to `.env.local` and fill in the values, then run `npm run setup -- --url https://your-project.vercel.app`.

## Notes

- The data endpoints are public but undocumented; if they change, update `lib/confirmtkt.js`. They are named in this README for maintainers only — bot messages and the Telegram profile show the RailChai brand.
- Passenger names are not always available from the data source; the bot shows booking/current status, coach and berth exactly as returned.
- PNRs are processed transiently. The bot does not write PNRs to a database or log them; Vercel runtime logs only record `update_id` and update kind.
- PNR data is personal travel information. Use the bot responsibly and share status cards only with people who need them.
- RailChai PNR Bot is not affiliated with Indian Railways, IRCTC or the underlying data provider.
