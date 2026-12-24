import { timingSafeEqual } from 'node:crypto'

import { fetchPnr } from '../lib/confirmtkt.js'
import { runCleanup, runTrackedAlerts, runTripReminders } from '../lib/cron.js'
import { getDefaultStore } from '../lib/store.js'
import { createTelegramApi } from '../lib/telegram.js'

const JOBS = new Set(['all', 'alerts', 'reminders', 'cleanup'])

function isAuthorized(req, secret) {
  if (!secret) return false
  const raw = req?.headers?.authorization ?? req?.headers?.Authorization
  const header = Array.isArray(raw) ? raw[0] : raw
  if (typeof header !== 'string') return false
  const provided = Buffer.from(header)
  const expected = Buffer.from(`Bearer ${secret}`)
  if (provided.length !== expected.length) return false
  return timingSafeEqual(provided, expected)
}

function requestUrl(req) {
  try {
    return new URL(req?.url || '/api/cron', 'https://railchai.local')
  } catch {
    return new URL('/api/cron', 'https://railchai.local')
  }
}

export default async function handler(req, res) {
  const method = String(req?.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    res.status(405).json({ ok: false, error: 'method_not_allowed' })
    return
  }

  const secret = process.env.CRON_SECRET
  if (!secret) {
    console.error(JSON.stringify({ ok: false, event: 'cron_not_configured' }))
    res.status(500).json({ ok: false, error: 'cron_not_configured' })
    return
  }
  if (!isAuthorized(req, secret)) {
    res.status(401).json({ ok: false, error: 'unauthorized' })
    return
  }

  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) {
    console.error(JSON.stringify({ ok: false, event: 'cron_no_bot_token' }))
    res.status(503).json({ ok: false, error: 'not_configured' })
    return
  }

  const url = requestUrl(req)
  const rawJob = req?.query?.job ?? url.searchParams.get('job') ?? 'all'
  const job = String(rawJob).toLowerCase()
  if (!JOBS.has(job)) {
    res.status(400).json({ ok: false, error: 'unknown_job' })
    return
  }

  const startedAt = Date.now()
  const store = getDefaultStore()
  const api = createTelegramApi(token)
  const now = () => new Date()
  const result = { job }

  try {
    if (job === 'alerts' || job === 'all') {
      result.alerts = await runTrackedAlerts({ store, api, now, lookupPnr: fetchPnr, budgetMs: 35_000 })
    }
    if (job === 'reminders' || job === 'all') {
      result.reminders = await runTripReminders({ store, api, now })
    }
    if (job === 'cleanup' || job === 'all') {
      result.cleanup = await runCleanup({ store })
    }
  } catch (error) {
    const name =
      error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(error.name)
        ? error.name
        : 'Error'
    const code =
      error && typeof error === 'object' && typeof error.code === 'string' && /^[a-z0-9_]{1,40}$/i.test(error.code)
        ? error.code
        : ''
    console.error(JSON.stringify({ ok: false, event: 'cron_failed', job, error: name, code }))
    res.status(500).json({ ok: false, error: 'cron_failed' })
    return
  }

  const summary = { ok: true, ...result, durationMs: Date.now() - startedAt }
  console.log(JSON.stringify({ event: 'cron_run', ...summary }))
  res.status(200).json(summary)
}
