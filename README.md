# RailChai PNR Bot

**Telegram bot:** [@pnr_statusbot](https://t.me/pnr_statusbot) · **Webhook service:** [railchai-pnr-bot.vercel.app](https://railchai-pnr-bot.vercel.app) · **Source:** [github.com/AlokGond/railchai-pnr-bot](https://github.com/AlokGond/railchai-pnr-bot)

An always-on Telegram bot for Indian Railways PNR status, train running, station boards and saved trips. It runs on Vercel as a secret-verified webhook with scheduled cron jobs and a private Blob store, so no laptop, VPS or polling process is needed.

## What it does

- **PNR status cards** — send any 10-digit PNR (plain, grouped digits, inside a sentence, or with `/pnr`). `/pnr` also accepts multiple PNRs (`/pnr 1234567890 0987654321`); up to 10 are parsed and the first 4 are shown in a compact summary.
- **Ticket reading** — send a ticket **PDF, photo or screenshot**. QR codes are decoded first; PDFs with a text layer are read directly; photos and scanned PDFs are OCRed locally. Up to 10 PNRs can be found in one ticket. Everything runs inside the serverless function with bundled OCR data and fonts — no OCR or AI API key, and files are never saved.
- **Status card** — train name/number, journey date, class and quota, route, departure/arrival, platform, chart status, fare and each passenger's booking status, current status, coach and berth. Every reply is Hinglish by default; `/lang` switches to Hindi (Devanagari) or English.
- **Inline actions** — Refresh Status, Route & Stops, Live Running, Card Image (PNG), Copy PNR and Share.
- **PNG status card** — `/card <pnr>` or the 🖼 button renders the status as a branded RailChai PNG (1080px wide) in the chat's language.
- **Train tools**:
  - `/train <trainNo> [date]` — schedule, running days, classes, duration and main stops.
  - `/running <trainNo> [date]` — live running position, delay and upcoming stops.
  - `/trains <from> <to> <date> [class]` — trains between stations with availability, fare and confirmation chance, paginated.
  - `/station <query>` — station code search with one-tap live board buttons.
  - `/board <code|name> [2|4]` — live station board for the next 2 or 4 hours.
- **PNR tracking** — `/track <pnr>` stores a status snapshot; scheduled jobs check it and alert the chat when the chart is prepared, the train is cancelled or a passenger status changes. `/track` lists tracked PNRs, `/untrack <pnr>` stops alerts. Tracked PNRs are kept until 2 days after the journey (or 14 days when no journey date is known), then removed automatically.
- **Saved trips** — `/save <pnr> [label]` saves a labelled trip; `/trips` lists saved trips with View/Remove buttons; `/unsave <pnr|number>` removes one. Saved trips get a reminder on the day before and on the journey day. They are kept until 7 days after the journey (or 30 days without a date).
- **Feedback** — `/feedback <message>` stores the message in Blob (30-day retention); if `ADMIN_CHAT_ID` is set it is also forwarded there. `/inbox` lets the admin chat read the latest feedback.
- **Privacy controls** — `/forget` asks for confirmation and deletes the chat's stored Blob data immediately. `/helpline` shows verified numbers only: Rail Madad `139`, IRCTC `14646`, emergency `112`.
- **Friendly errors** — invalid PNRs, missing charts, unreadable files, oversized files, timeouts and rate limits get simple Hinglish/Hindi/English guidance. Upstream provider names never appear in bot copy.

### Bot commands

| Command | What it does |
| --- | --- |
| `/pnr <pnr...>` | Status for one or more 10-digit PNRs |
| `/card <pnr>` | PNG status card |
| `/train <trainNo> [date]` | Train schedule and main stops |
| `/running <trainNo> [date]` | Live running status |
| `/trains <from> <to> <date> [class]` | Trains between stations |
| `/station <query>` | Station search |
| `/board <code\|name> [2\|4]` | Live station board |
| `/track [pnr]`, `/untrack <pnr>` | Manage tracked PNR alerts |
| `/save <pnr> [label]`, `/trips`, `/unsave <pnr\|number>` | Manage saved trips |
| `/lang [hinglish\|hi\|en]` | Change reply language |
| `/feedback <message>` | Send feedback |
| `/forget`, `/cancel` | Delete or cancel deletion of saved data |
| `/helpline`, `/help`, `/start` | Helpline numbers, help and welcome |

## Architecture

- **Telegram webhook** (`POST /api/telegram`) verifies `X-Telegram-Bot-Api-Secret-Token`, passes updates to `lib/handler.js` and always acknowledges valid deliveries.
- **Cron jobs** (`GET /api/cron`, protected by `Authorization: Bearer $CRON_SECRET`) are scheduled in `vercel.json` at several UTC hours because Vercel Hobby cron jobs run once a day:
  - `?job=alerts` at 01:00, 07:00, 13:00 and 19:00 UTC — refresh tracked PNRs and send change alerts.
  - `?job=reminders` at 02:15 and 14:15 UTC — day-before and day-of reminders for saved trips.
  - `?job=cleanup` at 20:30 UTC — delete expired chat data and old feedback.
  - Omitting `job` (or `job=all`) runs all three in one invocation; this is useful for manual tests.
  - Vercel only runs cron jobs on production deployments.
- **State** (`lib/store.js`) lives in a private Vercel Blob store (`railchai-pnr-bot-store`). Each Telegram chat is stored at `chats/<sha256(chatId)>.json` — the raw chat id is never part of a pathname — with `lang`, `tracked` entries (with snapshot and expiry), `trips` (with expiry) and `sentReminders`. Feedback is stored at `feedback/<timestamp>-<id>.json` for 30 days. The webhook only reads/writes the Blob key for the current chat; the cron cleanup job lists keys in batches. Local runs and tests without Blob env vars use an in-memory backend with the same interface.
- **Ticket reading (`lib/ticket.js`)**: QR decoding with `jsqr` (full image plus overlapping tiles), PDF text extraction with `unpdf`, and local OCR with `sharp`, `tesseract-wasm` and the bundled `assets/eng.traineddata`. PNR extraction handles labelled, grouped and OCR-confused digits and skips phone/UTS/invoice numbers.
- **Status card (`lib/card.js`)**: composes a Satori element tree in Hinglish/Hindi/English and rasterises it to PNG with `sharp`, using the bundled Latin and Devanagari fonts in `assets/fonts/`.
- **Train data (`lib/confirmtkt.js`)**: public, keyless train-data web endpoints, normalised server-side. They are undocumented and can change; all user-facing copy stays RailChai-branded.
- **Rate limiting (`lib/rate-limit.js`)**: best-effort per-chat sliding window (12 requests/minute per warm instance; ticket attachments cost 3). It protects the bot from bursts without affecting normal use.
- **Logs** contain update ids, job counts and sanitised error names/codes only — never PNRs, chat ids, feedback text, file contents or secrets.

```
api/
  index.js       service card at /
  health.js      /api/health
  telegram.js    Telegram webhook (POST, secret-verified)
  cron.js        scheduled jobs (Bearer CRON_SECRET)
lib/
  card.js        PNG status card renderer (Satori + sharp)
  confirmtkt.js  PNR, schedule, live running, trains, station and board services
  cron.js        tracked-PNR alerts, trip reminders and cleanup jobs
  dates.js       IST/date helpers
  format.js      Telegram HTML formatters, keyboards, snapshots and alerts
  handler.js     commands, messages, attachments, callbacks and rate limiting
  i18n.js        Hinglish / Hindi / English catalog (239 keys)
  rate-limit.js  per-chat sliding-window rate limiter
  store.js       Blob + in-memory chat state store
  telegram.js    Bot API client, including multipart sendPhoto
  ticket.js      QR/PDF/OCR ticket analysis and PNR extraction
scripts/
  setup.mjs      webhook + profile + commands setup
assets/
  profile.jpg       512x512 RailChai bot profile photo
  eng.traineddata   English Tesseract OCR model (tessdata_fast, Apache-2.0)
  fonts/            RailChai Sans + RailChai Devanagari (Satori-rendered)
test/
  bot.test.js       formatting, callbacks, attachments and webhook security
  ticket.test.js    PNR parsing, QR/OCR, PDF extraction and fixtures
  ...               store, rate limit, card, cron, services and command tests
  fixtures/         synthetic ticket images/PDFs used by tests
```

## Deploy

1. Create a bot with [@BotFather](https://t.me/BotFather) → `/newbot` → copy the token.
2. Deploy the repo to Vercel (no build step; `vercel.json` bundles `assets/**` with the webhook function and registers the cron schedules). Node.js 26.x is selected by `engines.node`.
3. In the Vercel project, connect a **private Blob store** (Storage → Blob) so `BLOB_READ_WRITE_TOKEN` is injected for Production, Preview and Development.
4. Add environment variables in Vercel:

   | Variable | Required | Value |
   | --- | --- | --- |
   | `TELEGRAM_BOT_TOKEN` | Yes | Token from BotFather |
   | `TELEGRAM_WEBHOOK_SECRET` | Yes | Long random string (`A-Z a-z 0-9 _ -`) |
   | `CRON_SECRET` | Yes for cron | Long random string, e.g. `openssl rand -hex 32` |
   | `ADMIN_CHAT_ID` | No | Telegram chat id for `/feedback` copies and sanitised error alerts |
   | `BOT_USERNAME` | No | Bot username without `@` (defaults to `pnr_statusbot`) |

   No OCR, AI or train-data API key is needed.
5. Redeploy after adding/changing `CRON_SECRET` so `/api/cron` can authenticate Vercel's cron requests.
6. Register the webhook, commands and profile:

   ```bash
   TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... \
     node scripts/setup.mjs --url https://your-project.vercel.app
   ```

   The script sets the webhook with the secret token, updates the name, descriptions and command menu, uploads `assets/profile.jpg` through `setMyProfilePhoto`, then prints the live `getWebhookInfo`. Pass `--photo path/to/photo.jpg` to use another 512x512 JPEG.
7. Open the bot in Telegram and send a PNR, a ticket PDF/photo, or `/help`.

## Local development

Requires Node.js 26.x. Install dependencies and run the tests:

```bash
npm install
npm test
```

Tests use an in-memory store and fake Telegram API, so no secrets or network access are needed; OCR and card tests run against the checked-in assets and fixtures. To run setup against a deployment, copy `.env.example` to `.env.local`, fill in the values, then run `npm run setup -- --url https://your-project.vercel.app`.

To try the webhook or cron locally, set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` and `CRON_SECRET` (leave Blob unset to use memory) and call `/api/telegram` or `/api/cron?job=cleanup` with the matching secret header.

## Limits and notes

- Ticket files are processed transiently in memory, up to 10 MB; PDFs are inspected up to their first 3 pages and scanned PDFs OCR up to the 4 largest embedded page images. Password-protected PDFs are not supported.
- Ticket photos/documents can yield up to 10 PNRs; `/pnr` fetches at most 4 PNRs per message for the summary. A single PNR always gets the full status card.
- Stored data: up to 8 tracked PNRs and 10 saved trips per chat. Tracked PNRs expire 2 days after the journey date (14 days without a date), saved trips 7 days after the journey (30 days without a date), and feedback after 30 days. `/forget` removes everything immediately.
- Rate limiting is in-memory per serverless instance, so it is a burst guard rather than a hard global quota.
- Cron schedules use Vercel Hobby's daily limit; on Pro you can run `?job=alerts` more often. Cron jobs only run on production deployments.
- Train data comes from public, undocumented endpoints; availability, fares and confirmation chances are indicative. Passenger names are not always returned by the data source.
- PNR data is personal travel information. Share status cards only with people who need them. RailChai PNR Bot is not affiliated with Indian Railways or IRCTC.
