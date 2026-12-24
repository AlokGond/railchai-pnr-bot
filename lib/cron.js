/**
 * Scheduled jobs behind /api/cron.
 *
 * Vercel Hobby cron jobs run once a day, so the same endpoint is scheduled a
 * few times at different UTC hours:
 *   - tracked-alerts: refresh tracked PNRs and message the chat when chart,
 *     cancellation or passenger status changes
 *   - reminders: day-before and day-of journey reminders for saved trips
 *   - cleanup: drop expired tracked PNRs, trips, reminders and old feedback
 *
 * Jobs only log counts. PNRs, chat ids and feedback text never appear in logs.
 */
import { fetchPnr, isValidPnr } from './confirmtkt.js'
import { addDaysIso, istTodayIso } from './dates.js'
import {
  formatReminder,
  formatTrackAlert,
  hasSnapshotChanges,
  snapshotFromPayload,
} from './format.js'

const HTML = { parse_mode: 'HTML', disable_web_page_preview: true }
const DEFAULT_BOT_USERNAME = 'pnr_statusbot'

function htmlOptions(out) {
  return out?.reply_markup ? { ...HTML, reply_markup: out.reply_markup } : { ...HTML }
}

/**
 * Refreshes every tracked PNR, alerts chats whose snapshot changed, and
 * stores the new snapshot. Failed alerts keep the previous snapshot so the
 * next run retries; transient lookup failures are skipped quietly.
 */
export async function runTrackedAlerts({
  store,
  api,
  now = () => new Date(),
  lookupPnr = fetchPnr,
  botUsername = DEFAULT_BOT_USERNAME,
  limit = 1000,
  maxChecks = 80,
  concurrency = 4,
  budgetMs = 40_000,
} = {}) {
  const states = await store.listChatStates({ limit })
  const queue = []
  for (const state of states) {
    for (const entry of Array.isArray(state.tracked) ? state.tracked : []) {
      if (isValidPnr(entry.pnr)) queue.push({ state, entry })
    }
  }

  const deadline = Date.now() + Math.max(1000, budgetMs)
  const pending = new Map()
  let nextIndex = 0
  let checks = 0
  let alerts = 0
  let failures = 0
  let updated = 0

  async function worker() {
    while (nextIndex < queue.length && checks < maxChecks) {
      if (Date.now() > deadline) return
      const { state, entry } = queue[nextIndex]
      nextIndex += 1
      checks += 1

      let payload
      try {
        payload = await lookupPnr(entry.pnr)
      } catch {
        failures += 1
        continue
      }
      if (!payload || typeof payload !== 'object') continue

      const checkedAt = now()
      const current = snapshotFromPayload(payload)
      const hadSnapshot = Boolean(entry.snapshot)
      const changed = hadSnapshot && hasSnapshotChanges(entry.snapshot, current)
      let notified = false

      if (changed) {
        try {
          const out = formatTrackAlert(payload, entry.snapshot, {
            now: checkedAt,
            lang: state.lang,
            pnr: entry.pnr,
            botUsername,
          })
          await api.sendMessage(state.chatId, out.text, htmlOptions(out))
          alerts += 1
          notified = true
        } catch {
          failures += 1
        }
      }

      if (!changed || notified) {
        let updates = pending.get(state.chatId)
        if (!updates) {
          updates = new Map()
          pending.set(state.chatId, updates)
        }
        updates.set(entry.pnr, {
          snapshot: current,
          lastCheckedAt: checkedAt.toISOString(),
        })
      }
    }
  }

  const workers = Math.max(1, Math.min(concurrency, queue.length))
  await Promise.all(Array.from({ length: workers }, () => worker()))

  for (const [chatId, updates] of pending) {
    try {
      await store.mutateChat(chatId, (freshState) => {
        let touched = 0
        for (const tracked of freshState.tracked) {
          const update = updates.get(tracked.pnr)
          if (!update) continue
          tracked.snapshot = update.snapshot
          tracked.lastCheckedAt = update.lastCheckedAt
          touched += 1
        }
        if (touched === 0) return { persist: false, value: 0 }
        updated += touched
        return { value: touched, deleteIfEmpty: true }
      })
    } catch {
      failures += 1
    }
  }

  return { chats: states.length, queued: queue.length, checks, alerts, failures, updated }
}

/**
 * Sends day-before ("kal") and day-of ("aaj") reminders for saved trips.
 * Each reminder is recorded in the chat state so repeated cron runs or a
 * retried invocation do not message twice.
 */
export async function runTripReminders({
  store,
  api,
  now = () => new Date(),
  botUsername = DEFAULT_BOT_USERNAME,
  limit = 1000,
} = {}) {
  const states = await store.listChatStates({ limit })
  const currentNow = now()
  const today = istTodayIso(currentNow)
  const tomorrow = addDaysIso(today, 1)
  let chats = 0
  let reminders = 0
  let failures = 0

  for (const state of states) {
    const due = []
    for (const trip of Array.isArray(state.trips) ? state.trips : []) {
      if (!isValidPnr(trip.pnr) || !/^\d{4}-\d{2}-\d{2}$/.test(trip.doj || '')) continue
      let kind = ''
      if (trip.doj === today) kind = 'today'
      else if (trip.doj === tomorrow) kind = 'tomorrow'
      if (!kind) continue
      const key = `${kind}:${trip.pnr}:${trip.doj}`
      if (state.sentReminders && state.sentReminders[key]) continue
      due.push({ trip, kind, key })
    }
    if (due.length === 0) continue
    chats += 1

    const delivered = []
    for (const item of due) {
      try {
        const out = formatReminder(item.trip, {
          kind: item.kind,
          now: currentNow,
          lang: state.lang,
          botUsername,
        })
        await api.sendMessage(state.chatId, out.text, htmlOptions(out))
        delivered.push(item.key)
        reminders += 1
      } catch {
        failures += 1
      }
    }

    if (delivered.length > 0) {
      try {
        await store.mutateChat(state.chatId, (freshState) => {
          let touched = 0
          for (const key of delivered) {
            const [kind, pnr, doj] = key.split(':')
            const stillSaved = freshState.trips.some(
              (trip) => trip.pnr === pnr && trip.doj === doj,
            )
            if (!stillSaved) continue
            const marker = `${kind}:${pnr}:${doj}`
            if (freshState.sentReminders[marker]) continue
            freshState.sentReminders[marker] = currentNow.toISOString()
            touched += 1
          }
          if (touched === 0) return { persist: false, value: 0 }
          return { value: touched }
        })
      } catch {
        failures += 1
      }
    }
  }

  return { chats, reminders, failures }
}

/** Deletes expired chat data and feedback older than the retention window. */
export async function runCleanup({ store, limit = 1000 } = {}) {
  const chatSummary = await store.cleanupChats({ limit })
  const feedbackDeleted = await store.cleanupFeedback()
  return { ...chatSummary, feedbackDeleted }
}
