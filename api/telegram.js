import { timingSafeEqual } from 'node:crypto'

import {
  PnrLookupError,
  fetchLiveStatus,
  fetchPnr,
  fetchSchedule,
  fetchStationBoard,
  fetchTrainSchedule,
  fetchTrainsBetween,
  resolveStation,
  searchStations,
} from '../lib/confirmtkt.js'
import { handleUpdate } from '../lib/handler.js'
import { getDefaultRateLimiter } from '../lib/rate-limit.js'
import { getDefaultStore } from '../lib/store.js'
import { createTelegramApi } from '../lib/telegram.js'

async function readUpdate(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      try {
        return JSON.parse(req.body)
      } catch {
        return null
      }
    }
    if (Buffer.isBuffer(req.body)) {
      try {
        return JSON.parse(req.body.toString('utf8'))
      } catch {
        return null
      }
    }
    if (typeof req.body === 'object') return req.body
  }

  try {
    const chunks = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function lookupRoute(payload) {
  let stops
  try {
    stops = await fetchSchedule(payload.trainNo, payload.sourceDoj || payload.doj)
  } catch {
    throw new PnrLookupError('Train schedule is not available right now.', 'schedule_unavailable')
  }
  if (!Array.isArray(stops) || stops.length === 0) {
    throw new PnrLookupError('Train schedule is not available right now.', 'schedule_unavailable')
  }
  return stops
}

function createDependencies(api) {
  const now = () => new Date()
  return {
    api,
    store: getDefaultStore(),
    rateLimiter: getDefaultRateLimiter(),
    now,
    lookupPnr: (pnr) => fetchPnr(pnr),
    lookupRoute: (payload) => lookupRoute(payload),
    lookupLiveStatus: (trainNo, date) => fetchLiveStatus(trainNo, date, { now: now() }),
    lookupTrainSchedule: (trainNo, date) => fetchTrainSchedule(trainNo, date, { now: now() }),
    lookupTrains: (fromCode, toCode, date) => fetchTrainsBetween(fromCode, toCode, date, { now: now() }),
    searchStations: (query) => searchStations(query),
    resolveStation: (input) => resolveStation(input),
    lookupBoard: (code, hours) => fetchStationBoard(code, { hours }),
    adminChatId: String(process.env.ADMIN_CHAT_ID ?? '').trim(),
    botUsername: String(process.env.BOT_USERNAME || 'pnr_statusbot').replace(/^@/, ''),
  }
}

/**
 * Error summaries deliberately carry only the error class name and a short
 * code. Telegram/upstream error messages can contain PNRs, chat data or
 * request URLs, so they never reach logs or the admin alert.
 */
function errorSummary(error) {
  const name =
    error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(error.name)
      ? error.name
      : 'Error'
  const code =
    error && typeof error === 'object' && typeof error.code === 'string' && /^[a-z0-9_]{1,40}$/i.test(error.code)
      ? error.code
      : ''
  return { name, code }
}

async function notifyAdmin(api, error, context) {
  const admin = String(process.env.ADMIN_CHAT_ID ?? '').trim()
  if (!/^-?\d+$/.test(admin)) return
  const { name, code } = errorSummary(error)
  const updateId = Number.isInteger(context?.updateId) ? context.updateId : null
  const lines = [
    '⚠️ <b>RailChai bot error</b>',
    `Type: <code>${name}</code>${code ? ` (<code>${code}</code>)` : ''}`,
    `Source: ${context?.kind === 'callback' ? 'callback' : 'message'}${updateId !== null ? ` #${updateId}` : ''}`,
  ]
  try {
    await api.sendMessage(admin, lines.join('\n'), {
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    })
  } catch {
    // Admin alerts are best-effort; the failure is already in the logs.
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    res.status(405).json({ ok: false, error: 'Method not allowed' })
    return
  }

  const secret = process.env.TELEGRAM_WEBHOOK_SECRET
  const provided = req.headers['x-telegram-bot-api-secret-token']
  if (!secret || !safeEqual(provided, secret)) {
    res.status(401).json({ ok: false, error: 'Unauthorized' })
    return
  }

  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) {
    console.error('TELEGRAM_BOT_TOKEN is not configured')
    res.status(200).json({ ok: true })
    return
  }

  const update = await readUpdate(req)
  if (!update || typeof update !== 'object') {
    res.status(200).json({ ok: true })
    return
  }

  const kind = update.callback_query ? 'callback' : 'message'
  const updateId = Number.isInteger(update.update_id) ? update.update_id : null
  const api = createTelegramApi(token)

  try {
    await handleUpdate(update, createDependencies(api))
    console.log(JSON.stringify({ ok: true, event: 'update_handled', update_id: updateId, kind }))
  } catch (error) {
    const summary = errorSummary(error)
    console.error(
      JSON.stringify({
        ok: false,
        event: 'update_failed',
        update_id: updateId,
        kind,
        error: summary.name,
        code: summary.code,
      }),
    )
    await notifyAdmin(api, error, { kind, updateId })
  }

  // Always acknowledge valid webhook deliveries so Telegram does not retry
  // a request whose failure has already been reported to the user.
  res.status(200).json({ ok: true })
}
