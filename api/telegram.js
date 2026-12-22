import { PnrLookupError, fetchPnr, fetchSchedule } from '../lib/confirmtkt.js'
import { handleUpdate } from '../lib/handler.js'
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

async function lookupRoute(payload) {
  try {
    const flatStops = await fetchSchedule(payload.trainNo, payload.sourceDoj || payload.doj)
    if (!flatStops.length) {
      throw new PnrLookupError('Train schedule is not available right now.', 'schedule_unavailable')
    }
    return flatStops
  } catch (error) {
    if (error instanceof PnrLookupError && error.code === 'schedule_unavailable') throw error
    throw new PnrLookupError('Train schedule is not available right now.', 'schedule_unavailable')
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
  if (!secret || provided !== secret) {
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

  try {
    const api = createTelegramApi(token)
    await handleUpdate(update, {
      api,
      lookupPnr: (pnr) => fetchPnr(pnr),
      lookupRoute,
    })
    console.log(
      JSON.stringify({
        ok: true,
        event: 'update_handled',
        update_id: update.update_id ?? null,
        kind: update.callback_query ? 'callback' : 'message',
      }),
    )
  } catch (error) {
    console.error(
      'Telegram update failed:',
      error instanceof Error ? error.message : String(error),
    )
  }

  // Always acknowledge valid webhook deliveries so Telegram does not retry
  // a request whose failure has already been reported to the user.
  res.status(200).json({ ok: true })
}
