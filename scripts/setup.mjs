#!/usr/bin/env node
/**
 * One-time Telegram wiring after deployment:
 *   node scripts/setup.mjs --url https://your-project.vercel.app
 *
 * Reads TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET from the environment or
 * .env.local, sets the webhook with a secret token, registers commands and
 * bot descriptions, then prints the webhook info.
 */
import fs from 'node:fs'
import path from 'node:path'

const envFile = path.resolve(process.cwd(), '.env.local')
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!match) continue
    const [, key, rawValue] = match
    if (process.env[key] !== undefined) continue
    process.env[key] = rawValue.replace(/^['"]|['"]$/g, '')
  }
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

const args = process.argv.slice(2)
let cliUrl = ''
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--url') cliUrl = args[index + 1] ?? ''
  if (args[index].startsWith('--url=')) cliUrl = args[index].slice('--url='.length)
}

const baseUrl = (cliUrl || process.env.BOT_BASE_URL || '').replace(/\/+$/, '')
const token = process.env.TELEGRAM_BOT_TOKEN
const secret = process.env.TELEGRAM_WEBHOOK_SECRET

if (!token) fail('TELEGRAM_BOT_TOKEN is missing.')
if (!secret) fail('TELEGRAM_WEBHOOK_SECRET is missing.')
if (!baseUrl) fail('Pass --url https://your-project.vercel.app or set BOT_BASE_URL.')
if (!/^https:\/\//.test(baseUrl)) fail('BOT_BASE_URL must start with https://.')
if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
  fail('TELEGRAM_WEBHOOK_SECRET may only contain A-Z, a-z, 0-9, _ and -.')
}

async function call(method, payload = {}) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const json = await response.json().catch(() => null)
  if (!response.ok || !json?.ok) {
    throw new Error(`${method} failed: ${json?.description || `HTTP ${response.status}`}`)
  }
  return json.result
}

try {
  const me = await call('getMe')
  console.log(`Bot: @${me.username} (${me.first_name})`)

  await call('setWebhook', {
    url: `${baseUrl}/api/telegram`,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  })
  console.log(`Webhook set: ${baseUrl}/api/telegram`)

  await call('setMyCommands', {
    commands: [
      { command: 'pnr', description: 'PNR status check karein — /pnr 10-digit PNR' },
      { command: 'help', description: 'Kaise use karein' },
      { command: 'start', description: 'Bot shuru karein' },
    ],
  })

  const optionalCalls = [
    [
      'setMyDescription',
      {
        description:
          'Apna 10-digit PNR bhejiye aur turant train, chart status, platform aur passenger status paayein. Live data via ConfirmTkt.',
      },
    ],
    [
      'setMyShortDescription',
      {
        short_description:
          '10-digit PNR bhejiye, turant PNR status paayein — train, chart, platform aur passenger status.',
      },
    ],
  ]
  for (const [method, payload] of optionalCalls) {
    try {
      await call(method, payload)
    } catch (error) {
      console.warn(`Optional ${method} skipped: ${error.message}`)
    }
  }

  const info = await call('getWebhookInfo')
  console.log(
    JSON.stringify(
      {
        url: info.url,
        pending_update_count: info.pending_update_count,
        last_error_date: info.last_error_date ?? null,
        last_error_message: info.last_error_message ?? null,
        max_connections: info.max_connections,
      },
      null,
      2,
    ),
  )
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
