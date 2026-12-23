# RailChai PNR Bot

**Telegram bot:** [@pnr_statusbot](https://t.me/pnr_statusbot) · **Webhook service:** [railchai-pnr-bot.vercel.app](https://railchai-pnr-bot.vercel.app) · **Source:** [github.com/AlokGond/railchai-pnr-bot](https://github.com/AlokGond/railchai-pnr-bot)

An always-on Telegram bot that turns a 10-digit Indian Railways PNR — typed as text or read from a ticket PDF/photo — into a clean, easy-to-read RailChai status card. It runs on Vercel as a secret-verified webhook, so no laptop, VPS or polling process is needed.

## What it does

- Branded Telegram profile: name **RailChai PNR Status**, short description, about text and a custom RailChai chai-and-rail profile photo from `assets/profile.jpg`.
- Send any 10-digit PNR (or `/pnr 1234567890`) and get a simple labelled card:
  - train name and number
  - journey date, class and quota
  - route, departure/arrival timing and platform
  - chart status and fare
  - each passenger's booking status, current status, coach and berth
- Send a **ticket PDF, photo, screenshot or image** containing a PNR. The bot reads the PDF text layer first, or runs local OCR on photos, screenshots and scanned PDFs, finds the PNR, then replies with the live status card.
  - If no 10-digit PNR is readable, it shows the ticket details it could read and asks for a clearer PDF/photo or the PNR typed as text.
  - A PNR written in the file's caption is used as a fallback if the file itself cannot be read.
  - Files up to 10 MB are accepted. Supported ticket documents are PDF and common image formats; password-protected PDFs get a friendly hint.
  - Reading happens entirely in the bot's serverless function — no third-party OCR/vision API and no extra API key. Files are processed transiently in memory and never saved.
- Inline **Refresh Status** button for the latest status.
- Inline **Route & Stops** button for the train's scheduled stops between boarding and destination, with a **Back to Status** button.
- Friendly, jargon-free Hinglish messages for missing charts, invalid PNRs, unreadable files, timeouts and rate limits.
- Every card is signed **RailChai** with the update time; the underlying data provider is never named in user-facing copy.
- `/start`, `/help` and `/pnr` commands, plus a menu of commands in Telegram.
- Replies use HTML formatting and never store PNRs or files in a database.

## Architecture

- **Telegram Bot API** sends updates to a Vercel serverless function via webhook (`POST /api/telegram`), verified with `X-Telegram-Bot-Api-Secret-Token`.
- **Ticket reading (`lib/ticket.js`)**:
  - PDFs with a text layer are read with `unpdf`.
  - Photos, screenshots and scanned PDFs are normalised with `sharp` and OCRed with `tesseract-wasm` using the bundled English model `assets/eng.traineddata`.
  - PNR parsing prefers labelled PNRs, tolerates OCR digit mix-ups and grouped digits, and ignores likely phone/ticket/invoice numbers.
- **File download** goes through Telegram's `getFile`, then the Bot API file URL; files stay in memory and are never written to disk.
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
  handler.js     update routing: PNR text, files, commands, callbacks, errors
  telegram.js    small Bot API client, including getFile/downloadFile
  ticket.js      PDF text extraction, local OCR and ticket/PNR parsing
scripts/
  setup.mjs      one-time webhook + profile + commands setup
assets/
  profile.jpg       512x512 RailChai bot profile photo
  eng.traineddata   English Tesseract OCR model (tessdata_fast, Apache-2.0)
test/
  bot.test.js       tests for formatting, callbacks, attachments and webhook security
  ticket.test.js    tests for PNR parsing, OCR, PDF extraction and fixtures
  fixtures/         synthetic ticket photo + scanned PDF used by tests
```

## Deploy

1. Create a bot with [@BotFather](https://t.me/BotFather) → `/newbot` → copy the token.
2. Deploy this repo to Vercel (project auto-detects the `/api` functions; no build step). Vercel installs the packages in `package.json`, and `vercel.json` bundles `assets/eng.traineddata` with the webhook function.
3. Add environment variables in Vercel for Production, Preview and Development:

   | Variable | Value |
   | --- | --- |
   | `TELEGRAM_BOT_TOKEN` | Token from BotFather |
   | `TELEGRAM_WEBHOOK_SECRET` | Long random string (`A-Z a-z 0-9 _ -`) |

   No OCR or AI API key is needed.
4. Register the webhook and bot profile:

   ```bash
   TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... \
     node scripts/setup.mjs --url https://your-project.vercel.app
   ```

   The script calls `setWebhook` with the secret token, `setMyName` (`RailChai PNR Status`), `setMyDescription`, `setMyShortDescription`, `setMyCommands`, uploads `assets/profile.jpg` through `setMyProfilePhoto`, then prints the live `getWebhookInfo`. Pass `--photo path/to/photo.jpg` to use a different 512x512 JPEG.
5. Open the bot in Telegram and send a 10-digit PNR, a ticket PDF, or a ticket photo.

## Local development

Requires Node.js 26.x (the Vercel runtime selected by `engines.node`). Runtime packages are listed in `package.json`; install them before testing:

```bash
npm install
npm test
```

The OCR model is checked in at `assets/eng.traineddata`, so ticket reading works offline and needs no external OCR service. `npm test` covers parser logic plus real OCR/PDF extraction against synthetic fixtures in `test/fixtures/`.

To point the local script at a deployed URL, copy `.env.example` to `.env.local` and fill in the values, then run `npm run setup -- --url https://your-project.vercel.app`.

## Notes

- Ticket files are handled transiently in the function's memory; they are not written to disk or logged. Vercel runtime logs only record update ids/update kind and error summaries, not PNRs or file contents.
- The file limit is 10 MB; PDFs are inspected up to their first 3 pages, and scanned PDFs OCR up to the 4 largest embedded page images. Password-protected PDFs are not supported.
- The data endpoints are public but undocumented; if they change, update `lib/confirmtkt.js`. They are named in this README for maintainers only — bot messages and the Telegram profile show the RailChai brand.
- Passenger names are not always available from the data source; the bot shows booking/current status, coach and berth exactly as returned.
- PNR data is personal travel information. Use the bot responsibly and share status cards only with people who need them.
- RailChai PNR Bot is not affiliated with Indian Railways, IRCTC or the underlying data provider.
