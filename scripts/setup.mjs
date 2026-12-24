#!/usr/bin/env node
/**
 * One-time Telegram wiring after deployment:
 *   node scripts/setup.mjs --url https://your-project.vercel.app
 *
 * Reads TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET from the environment or
 * .env.local, sets the webhook with a secret token, registers commands, name,
 * descriptions and the profile photo, then prints the live webhook info.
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
let cliPhoto = ''
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--url') cliUrl = args[index + 1] ?? ''
  if (args[index].startsWith('--url=')) cliUrl = args[index].slice('--url='.length)
  if (args[index] === '--photo') cliPhoto = args[index + 1] ?? ''
  if (args[index].startsWith('--photo=')) cliPhoto = args[index].slice('--photo='.length)
}

const baseUrl = (cliUrl || process.env.BOT_BASE_URL || '').replace(/\/+$/, '')
const token = process.env.TELEGRAM_BOT_TOKEN
const secret = process.env.TELEGRAM_WEBHOOK_SECRET
const photoPath = path.resolve(process.cwd(), cliPhoto || 'assets/profile.jpg')

if (!token) fail('TELEGRAM_BOT_TOKEN is missing.')
if (!secret) fail('TELEGRAM_WEBHOOK_SECRET is missing.')
if (!baseUrl) fail('Pass --url https://your-project.vercel.app or set BOT_BASE_URL.')
if (!/^https:\/\//.test(baseUrl)) fail('BOT_BASE_URL must start with https://.')
if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
  fail('TELEGRAM_WEBHOOK_SECRET may only contain A-Z, a-z, 0-9, _ and -.')
}

const BOT_PROFILE = {
  name: 'RailChai PNR Status',
  description:
    'RailChai PNR Bot\n\n10 digit ka PNR ya ticket ki PDF/photo bhejiye aur turant status paayein — train, journey date, platform, chart aur har passenger ka booking/current status.\n\nPNG status card, live train running, trains between stations, station live board, PNR tracking aur saved trips — sab ek hi jagah, free.',
  shortDescription:
    'PNR ya ticket ki PDF/photo bhejiye — status, PNG card, live running, station board aur PNR tracking. RailChai.',
  commands: [
    { command: 'pnr', description: 'PNR status check karein' },
    { command: 'card', description: 'PNR ka PNG status card paayein' },
    { command: 'train', description: 'Train schedule aur stops dekhein' },
    { command: 'running', description: 'Train ki live running dekhein' },
    { command: 'trains', description: 'Do stations ke beech trains dhoondein' },
    { command: 'station', description: 'Station code aur naam search karein' },
    { command: 'board', description: 'Station ki live board dekhein' },
    { command: 'track', description: 'PNR track karein aur auto-alert paayein' },
    { command: 'trips', description: 'Saved trips dekhein' },
    { command: 'save', description: 'Trip save karein' },
    { command: 'lang', description: 'Hinglish / Hindi / English badlein' },
    { command: 'feedback', description: 'RailChai ko feedback bhejein' },
    { command: 'helpline', description: 'Railway helpline numbers dekhein' },
    { command: 'help', description: 'Madad aur saare commands' },
    { command: 'start', description: 'Bot shuru karein' },
  ],
}

const apiUrl = (method) => `https://api.telegram.org/bot${token}/${method}`

async function call(method, payload = {}) {
  const response = await fetch(apiUrl(method), {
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

async function setProfilePhoto(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Profile photo not found: ${filePath}`)
  }
  const bytes = fs.readFileSync(filePath)
  const form = new FormData()
  form.append('photo', JSON.stringify({ type: 'static', photo: 'attach://profile_photo' }))
  form.append('profile_photo', new Blob([bytes], { type: 'image/jpeg' }), path.basename(filePath))
  const response = await fetch(apiUrl('setMyProfilePhoto'), { method: 'POST', body: form })
  const json = await response.json().catch(() => null)
  if (!response.ok || !json?.ok) {
    throw new Error(`setMyProfilePhoto failed: ${json?.description || `HTTP ${response.status}`}`)
  }
  return json.result
}

try {
  const me = await call('getMe')
  console.log(`Bot: @${me.username} (${me.first_name})`)

  await call('setMyName', { name: BOT_PROFILE.name })
  await call('setMyDescription', { description: BOT_PROFILE.description })
  await call('setMyShortDescription', { short_description: BOT_PROFILE.shortDescription })
  await call('setMyCommands', { commands: BOT_PROFILE.commands })
  await setProfilePhoto(photoPath)
  console.log(`Profile updated: ${BOT_PROFILE.name} + photo (${path.basename(photoPath)})`)

  await call('setWebhook', {
    url: `${baseUrl}/api/telegram`,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  })
  console.log(`Webhook set: ${baseUrl}/api/telegram`)

  const [name, description, shortDescription, commands, info] = await Promise.all([
    call('getMyName'),
    call('getMyDescription'),
    call('getMyShortDescription'),
    call('getMyCommands'),
    call('getWebhookInfo'),
  ])

  console.log(
    JSON.stringify(
      {
        name: name.name,
        description: description.description,
        short_description: shortDescription.short_description,
        commands: commands.map((item) => `/${item.command} — ${item.description}`),
        webhook: {
          url: info.url,
          pending_update_count: info.pending_update_count,
          last_error_date: info.last_error_date ?? null,
          last_error_message: info.last_error_message ?? null,
          max_connections: info.max_connections,
        },
      },
      null,
      2,
    ),
  )
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
