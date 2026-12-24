/**
 * Persistent per-chat state for RailChai.
 *
 * Production uses a private Vercel Blob store. Each chat is stored at a
 * hashed pathname (never the raw chat id) and expires automatically:
 *   - a tracked PNR is kept until 2 days after the journey date
 *   - a saved trip is kept until 7 days after the journey date
 *   - feedback is kept for 30 days
 *
 * Tests and local runs without Blob env vars use an in-memory backend with
 * the same interface.
 */
import { createHash, randomUUID } from 'node:crypto'
import { del, get, list, put } from '@vercel/blob'

import { addDaysIso, indianToIso, istTodayIso } from './dates.js'
import { resolveLang } from './i18n.js'

export const LIMITS = {
  tracked: 8,
  trips: 10,
  labelChars: 32,
  feedbackChars: 1000,
}

export const EXPIRY_DAYS = {
  trackedAfterJourney: 2,
  tripAfterJourney: 7,
  trackedWithoutDate: 14,
  tripWithoutDate: 30,
  feedback: 30,
}

export class StoreError extends Error {
  constructor(message, code = 'storage') {
    super(message)
    this.name = 'StoreError'
    this.code = code
  }
}

const clean = (value) =>
  value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()

const CHAT_PREFIX = 'chats/'
const FEEDBACK_PREFIX = 'feedback/'

export function normalizeChatId(value) {
  const text = String(value ?? '').trim()
  if (!/^-?\d+$/.test(text)) throw new StoreError('Invalid chat id.', 'invalid_chat')
  return text
}

export function chatPathFor(chatId) {
  const normalized = normalizeChatId(chatId)
  const hash = createHash('sha256').update(normalized).digest('hex')
  return `${CHAT_PREFIX}${hash}.json`
}

function normalizeDoj(value) {
  const raw = clean(value)
  if (!raw) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) return indianToIso(raw) || ''
  return ''
}

function expiresOnOrNull(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(clean(value)) ? clean(value) : null
}

export function trackedExpiry(entry) {
  const doj = normalizeDoj(entry?.doj)
  if (doj) return addDaysIso(doj, EXPIRY_DAYS.trackedAfterJourney)
  const addedIso = normalizeDoj(String(entry?.addedAt ?? '').slice(0, 10))
  const base = addedIso || istTodayIso()
  return addDaysIso(base, EXPIRY_DAYS.trackedWithoutDate)
}

export function tripExpiry(entry) {
  const doj = normalizeDoj(entry?.doj)
  if (doj) return addDaysIso(doj, EXPIRY_DAYS.tripAfterJourney)
  const savedIso = normalizeDoj(String(entry?.savedAt ?? '').slice(0, 10))
  const base = savedIso || istTodayIso()
  return addDaysIso(base, EXPIRY_DAYS.tripWithoutDate)
}

function normalizeDojValue(value) {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) return indianToIso(raw) || ''
  return ''
}

function cleanLabel(value) {
  return clean(value).slice(0, LIMITS.labelChars)
}

function normalizeSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null
  return {
    trainNo: clean(snapshot.trainNo),
    trainName: clean(snapshot.trainName),
    doj: clean(snapshot.doj),
    chartPrepared: snapshot.chartPrepared === true,
    trainCancelled: snapshot.trainCancelled === true,
    cancelledFrom: clean(snapshot.cancelledFrom),
    cancelledTo: clean(snapshot.cancelledTo),
    platform: clean(snapshot.platform),
    passengers: (Array.isArray(snapshot.passengers) ? snapshot.passengers : []).map(
      (passenger, index) => ({
        number: passenger?.number ?? index + 1,
        bookingStatus: clean(passenger?.bookingStatus),
        currentStatus: clean(passenger?.currentStatus),
        coach: clean(passenger?.coach),
        berth:
          passenger?.berth === null || passenger?.berth === undefined
            ? ''
            : String(passenger.berth),
        berthCode: clean(passenger?.berthCode),
      }),
    ),
  }
}

function normalizeTimestamp(value, fallback) {
  const raw = clean(value)
  if (!raw) return fallback
  return Number.isFinite(Date.parse(raw)) ? raw : fallback
}

function normalizeTrackedEntry(entry, nowIso) {
  if (!entry || typeof entry !== 'object') return null
  const pnr = clean(entry.pnr)
  if (!/^\d{10}$/.test(pnr)) return null
  const addedAt = normalizeTimestamp(entry.addedAt, nowIso)
  const normalized = {
    pnr,
    label: cleanLabel(entry.label),
    addedAt,
    doj: normalizeDojValue(entry.doj),
    trainNo: clean(entry.trainNo),
    trainName: clean(entry.trainName),
    fromCode: clean(entry.fromCode).toUpperCase(),
    fromName: clean(entry.fromName),
    toCode: clean(entry.toCode).toUpperCase(),
    toName: clean(entry.toName),
    travelClass: clean(entry.travelClass).toUpperCase(),
    quota: clean(entry.quota).toUpperCase(),
    departureTime: clean(entry.departureTime),
    arrivalTime: clean(entry.arrivalTime),
    snapshot: normalizeSnapshot(entry.snapshot),
    lastCheckedAt: normalizeTimestamp(entry.lastCheckedAt, addedAt),
  }
  normalized.expiresOn = trackedExpiry(normalized)
  return normalized
}

function normalizeTripEntry(entry, nowIso) {
  if (!entry || typeof entry !== 'object') return null
  const pnr = clean(entry.pnr)
  if (!/^\d{10}$/.test(pnr)) return null
  const savedAt = normalizeTimestamp(entry.savedAt, nowIso)
  const normalized = {
    pnr,
    label: cleanLabel(entry.label),
    savedAt,
    doj: normalizeDojValue(entry.doj),
    trainNo: clean(entry.trainNo),
    trainName: clean(entry.trainName),
    fromCode: clean(entry.fromCode).toUpperCase(),
    fromName: clean(entry.fromName),
    toCode: clean(entry.toCode).toUpperCase(),
    toName: clean(entry.toName),
    travelClass: clean(entry.travelClass).toUpperCase(),
    quota: clean(entry.quota).toUpperCase(),
    departureTime: clean(entry.departureTime),
    arrivalTime: clean(entry.arrivalTime),
  }
  normalized.expiresOn = tripExpiry(normalized)
  return normalized
}

function normalizeReminders(value, nowMs) {
  const out = {}
  if (!value || typeof value !== 'object') return out
  const cutoff = nowMs - 30 * 86_400_000
  for (const [key, rawTime] of Object.entries(value)) {
    if (!key) continue
    const time = Date.parse(String(rawTime))
    if (!Number.isFinite(time) || time < cutoff) continue
    out[String(key)] = String(rawTime)
  }
  return out
}

function normalizeState(raw, chatId, nowDate) {
  const nowMs = nowDate.getTime()
  const nowIso = nowDate.toISOString()
  const todayIso = istTodayIso(nowDate)
  const source = raw && typeof raw === 'object' ? raw : {}
  const state = {
    version: 1,
    chatId,
    lang: resolveLang(source.lang),
    tracked: [],
    trips: [],
    sentReminders: normalizeReminders(source.sentReminders, nowMs),
    createdAt: clean(source.createdAt) || nowIso,
    updatedAt: clean(source.updatedAt) || nowIso,
  }

  const seenTracked = new Set()
  for (const entry of Array.isArray(source.tracked) ? source.tracked : []) {
    const normalized = normalizeTrackedEntry(entry, nowIso)
    if (!normalized || seenTracked.has(normalized.pnr)) continue
    if (normalized.expiresOn < todayIso) continue
    seenTracked.add(normalized.pnr)
    state.tracked.push(normalized)
  }
  if (state.tracked.length > LIMITS.tracked) {
    state.tracked = state.tracked.slice(-LIMITS.tracked)
  }

  const seenTrips = new Set()
  for (const entry of Array.isArray(source.trips) ? source.trips : []) {
    const normalized = normalizeTripEntry(entry, nowIso)
    if (!normalized || seenTrips.has(normalized.pnr)) continue
    if (normalized.expiresOn < todayIso) continue
    seenTrips.add(normalized.pnr)
    state.trips.push(normalized)
  }
  if (state.trips.length > LIMITS.trips) {
    state.trips = state.trips.slice(-LIMITS.trips)
  }

  return state
}

function isDefaultEmptyState(state) {
  return (
    state.tracked.length === 0 &&
    state.trips.length === 0 &&
    state.lang === 'hinglish' &&
    Object.keys(state.sentReminders).length === 0
  )
}

/* ------------------------------------------------------------------ */
/* Storage backends                                                     */
/* ------------------------------------------------------------------ */

export function createMemoryBackend() {
  const files = new Map()
  return {
    name: 'memory',
    async getText(pathname) {
      return files.has(pathname) ? files.get(pathname) : null
    },
    async putText(pathname, text) {
      files.set(pathname, text)
    },
    async deletePath(pathname) {
      files.delete(pathname)
    },
    async listPaths(prefix) {
      return [...files.keys()].filter((key) => key.startsWith(prefix)).sort()
    },
  }
}

export function createBlobBackend() {
  const wrap = (error) => {
    if (error instanceof StoreError) return error
    return new StoreError('Persistent storage is not available right now.', 'storage')
  }
  return {
    name: 'blob',
    async getText(pathname) {
      try {
        const result = await get(pathname, { access: 'private', useCache: false })
        if (!result || result.statusCode !== 200 || !result.stream) return null
        return await new Response(result.stream).text()
      } catch (error) {
        throw wrap(error)
      }
    },
    async putText(pathname, text) {
      try {
        await put(pathname, text, {
          access: 'private',
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: 'application/json',
        })
      } catch (error) {
        throw wrap(error)
      }
    },
    async deletePath(pathname) {
      try {
        await del(pathname)
      } catch (error) {
        throw wrap(error)
      }
    },
    async listPaths(prefix) {
      try {
        const paths = []
        let cursor
        do {
          const result = await list({ prefix, limit: 1000, cursor })
          for (const blob of result.blobs ?? []) paths.push(blob.pathname)
          cursor = result.hasMore ? result.cursor : undefined
        } while (cursor)
        return paths.sort()
      } catch (error) {
        throw wrap(error)
      }
    },
  }
}

let memoryBackendSingleton = null
let blobWarned = false

function memoryBackend() {
  if (!memoryBackendSingleton) memoryBackendSingleton = createMemoryBackend()
  return memoryBackendSingleton
}

export function blobConfigured(env = process.env) {
  return Boolean(env.BLOB_READ_WRITE_TOKEN || env.VERCEL_OIDC_TOKEN || env.BLOB_STORE_ID)
}

export function createDefaultBackend(env = process.env) {
  if (blobConfigured(env)) return createBlobBackend()
  if ((env.VERCEL || env.NODE_ENV === 'production') && !blobWarned) {
    blobWarned = true
    console.warn('Blob storage is not configured; using ephemeral in-memory state.')
  }
  return memoryBackend()
}

function parseJson(text) {
  if (!text) return null
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* Store                                                                */
/* ------------------------------------------------------------------ */

export function createStore({ backend, now = () => new Date() } = {}) {
  const resolvedBackend =
    typeof backend === 'string' && backend === 'memory'
      ? createMemoryBackend()
      : backend && typeof backend === 'object'
        ? backend
        : createDefaultBackend()
  const locks = new Map()

  function withLock(key, task) {
    const previous = locks.get(key) || Promise.resolve()
    const run = previous.catch(() => {}).then(task)
    const tail = run.catch(() => {})
    locks.set(key, tail)
    tail.finally(() => {
      if (locks.get(key) === tail) locks.delete(key)
    })
    return run
  }

  function contextNow() {
    const date = now()
    const valid = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
    return { now: valid, nowIso: valid.toISOString(), todayIso: istTodayIso(valid) }
  }

  function wrap(error) {
    if (error instanceof StoreError) return error
    return new StoreError('Persistent storage is not available right now.', 'storage')
  }

  async function readRaw(pathname) {
    try {
      return parseJson(await resolvedBackend.getText(pathname))
    } catch (error) {
      throw wrap(error)
    }
  }

  async function writeRaw(pathname, value) {
    try {
      await resolvedBackend.putText(pathname, JSON.stringify(value))
    } catch (error) {
      throw wrap(error)
    }
  }

  async function deleteRaw(pathname) {
    try {
      await resolvedBackend.deletePath(pathname)
    } catch (error) {
      throw wrap(error)
    }
  }

  async function listRaw(prefix) {
    try {
      return await resolvedBackend.listPaths(prefix)
    } catch (error) {
      throw wrap(error)
    }
  }

  async function runMutation(chatId, mutator) {
    const normalizedId = normalizeChatId(chatId)
    const pathname = chatPathFor(normalizedId)
    return withLock(pathname, async () => {
      const ctx = contextNow()
      const raw = await readRaw(pathname)
      const state = normalizeState(raw, normalizedId, ctx.now)
      const outcome = await mutator(state, ctx)
      const result = outcome && typeof outcome === 'object' ? outcome : { value: outcome }
      if (result.persist === false) return result.value

      const saved = normalizeState(state, normalizedId, ctx.now)
      saved.updatedAt = ctx.nowIso
      if (result.deleteIfEmpty && isDefaultEmptyState(saved)) {
        await deleteRaw(pathname)
      } else {
        await writeRaw(pathname, saved)
      }
      return result.value
    })
  }

  async function getChat(chatId) {
    const normalizedId = normalizeChatId(chatId)
    const pathname = chatPathFor(normalizedId)
    return withLock(pathname, async () => {
      const ctx = contextNow()
      const raw = await readRaw(pathname)
      return normalizeState(raw, normalizedId, ctx.now)
    })
  }

  async function setLang(chatId, lang) {
    const nextLang = resolveLang(lang)
    return runMutation(chatId, (state) => {
      state.lang = nextLang
      return { value: nextLang }
    })
  }

  async function forget(chatId) {
    const normalizedId = normalizeChatId(chatId)
    const pathname = chatPathFor(normalizedId)
    return withLock(pathname, async () => {
      await deleteRaw(pathname)
      return true
    })
  }

  async function addTracked(chatId, entry) {
    return runMutation(chatId, (state, ctx) => {
      const pnr = clean(entry?.pnr)
      if (!/^\d{10}$/.test(pnr)) throw new StoreError('Invalid PNR.', 'invalid_pnr')
      const incoming = normalizeTrackedEntry(
        {
          ...entry,
          pnr,
          addedAt: entry?.addedAt || ctx.nowIso,
          lastCheckedAt: entry?.lastCheckedAt || ctx.nowIso,
        },
        ctx.nowIso,
      )
      if (!incoming) throw new StoreError('Invalid tracking entry.', 'invalid_entry')
      if (incoming.expiresOn < ctx.todayIso) {
        return { persist: false, value: { status: 'expired' } }
      }

      const existingIndex = state.tracked.findIndex((item) => item.pnr === pnr)
      if (existingIndex >= 0) {
        const previous = state.tracked[existingIndex]
        state.tracked[existingIndex] = {
          ...previous,
          ...incoming,
          label: entry?.label !== undefined ? cleanLabel(entry.label) : previous.label,
          addedAt: previous.addedAt,
        }
        return { value: { status: 'already', max: LIMITS.tracked } }
      }

      if (state.tracked.length >= LIMITS.tracked) {
        return {
          persist: false,
          value: { status: 'limit', max: LIMITS.tracked },
        }
      }
      state.tracked.push(incoming)
      return { value: { status: 'added', max: LIMITS.tracked } }
    })
  }

  async function removeTracked(chatId, pnr) {
    const target = clean(pnr)
    return runMutation(chatId, (state) => {
      const index = state.tracked.findIndex((item) => item.pnr === target)
      if (index < 0) return { persist: false, value: { removed: false, pnr: target } }
      const [removed] = state.tracked.splice(index, 1)
      return {
        value: { removed: true, pnr: removed.pnr },
        deleteIfEmpty: true,
      }
    })
  }

  async function saveTrip(chatId, trip) {
    return runMutation(chatId, (state, ctx) => {
      const pnr = clean(trip?.pnr)
      if (!/^\d{10}$/.test(pnr)) throw new StoreError('Invalid PNR.', 'invalid_pnr')
      const incoming = normalizeTripEntry(
        {
          ...trip,
          pnr,
          savedAt: trip?.savedAt || ctx.nowIso,
        },
        ctx.nowIso,
      )
      if (!incoming) throw new StoreError('Invalid trip entry.', 'invalid_entry')
      if (incoming.expiresOn < ctx.todayIso) {
        return { persist: false, value: { status: 'expired' } }
      }

      const existingIndex = state.trips.findIndex((item) => item.pnr === pnr)
      if (existingIndex >= 0) {
        const previous = state.trips[existingIndex]
        state.trips[existingIndex] = {
          ...incoming,
          savedAt: previous.savedAt,
        }
        return {
          value: {
            status: 'updated',
            max: LIMITS.trips,
            trip: state.trips[existingIndex],
          },
        }
      }

      if (state.trips.length >= LIMITS.trips) {
        return {
          persist: false,
          value: { status: 'limit', max: LIMITS.trips },
        }
      }
      state.trips.push(incoming)
      return { value: { status: 'saved', max: LIMITS.trips, trip: incoming } }
    })
  }

  async function removeTrip(chatId, identifier) {
    const raw = clean(identifier).replace(/^#/, '')
    return runMutation(chatId, (state) => {
      let index = -1
      if (/^\d{10}$/.test(raw)) {
        index = state.trips.findIndex((item) => item.pnr === raw)
      } else if (/^\d{1,2}$/.test(raw)) {
        const candidate = Number(raw) - 1
        if (candidate >= 0 && candidate < state.trips.length) index = candidate
      }
      if (index < 0) return { persist: false, value: { removed: false } }
      const [removed] = state.trips.splice(index, 1)
      return {
        value: { removed: true, pnr: removed.pnr, label: removed.label },
        deleteIfEmpty: true,
      }
    })
  }

  /**
   * Public mutation helper used by cron. The mutator receives (state, ctx)
   * and should return `{ value, persist?, deleteIfEmpty? }`; plain return
   * values are treated as `{ value }` and persisted.
   */
  async function mutateChat(chatId, mutator) {
    return runMutation(chatId, mutator)
  }

  async function listChatStates({ limit = 500 } = {}) {
    const paths = (await listRaw(CHAT_PREFIX)).slice(0, limit)
    const states = []
    for (const pathname of paths) {
      const raw = await readRaw(pathname)
      if (!raw) continue
      const ctx = contextNow()
      const chatId = clean(raw.chatId)
      if (!/^-?\d+$/.test(chatId)) continue
      const state = normalizeState(raw, chatId, ctx.now)
      if (isDefaultEmptyState(state)) continue
      states.push(state)
    }
    return states
  }

  async function cleanupChat(chatId) {
    const normalizedId = normalizeChatId(chatId)
    const pathname = chatPathFor(normalizedId)
    return withLock(pathname, async () => {
      const ctx = contextNow()
      const raw = await readRaw(pathname)
      if (!raw) return { deleted: false, changed: false, state: null }
      const state = normalizeState(raw, normalizedId, ctx.now)
      if (isDefaultEmptyState(state)) {
        await deleteRaw(pathname)
        return { deleted: true, changed: true, state: null }
      }
      const rawTracked = Array.isArray(raw.tracked) ? raw.tracked.length : 0
      const rawTrips = Array.isArray(raw.trips) ? raw.trips.length : 0
      const rawReminders = raw.sentReminders && typeof raw.sentReminders === 'object'
        ? Object.keys(raw.sentReminders).length
        : 0
      const changed =
        rawTracked !== state.tracked.length ||
        rawTrips !== state.trips.length ||
        rawReminders !== Object.keys(state.sentReminders).length ||
        (state.lang !== 'hinglish' && raw.lang === undefined)
      if (changed) {
        state.updatedAt = ctx.nowIso
        await writeRaw(pathname, state)
      }
      return { deleted: false, changed, state }
    })
  }

  /**
   * Cleanup sweep across every stored chat: deletes files that are empty
   * after expiry/pruning and rewrites files whose expired tracked PNRs,
   * trips or reminder markers were dropped in memory.
   */
  async function cleanupChats({ limit = 1000 } = {}) {
    const paths = (await listRaw(CHAT_PREFIX)).slice(0, limit)
    const summary = { scanned: 0, deleted: 0, changed: 0 }
    for (const pathname of paths) {
      await withLock(pathname, async () => {
        const raw = await readRaw(pathname)
        if (!raw) return
        summary.scanned += 1
        const ctx = contextNow()
        const chatId = clean(raw.chatId)
        if (!/^-?\d+$/.test(chatId)) return
        const state = normalizeState(raw, chatId, ctx.now)
        if (isDefaultEmptyState(state)) {
          await deleteRaw(pathname)
          summary.deleted += 1
          return
        }
        const rawTracked = Array.isArray(raw.tracked) ? raw.tracked.length : 0
        const rawTrips = Array.isArray(raw.trips) ? raw.trips.length : 0
        const rawReminders =
          raw.sentReminders && typeof raw.sentReminders === 'object'
            ? Object.keys(raw.sentReminders).length
            : 0
        const changed =
          rawTracked !== state.tracked.length ||
          rawTrips !== state.trips.length ||
          rawReminders !== Object.keys(state.sentReminders).length ||
          (state.lang !== 'hinglish' && raw.lang === undefined)
        if (changed) {
          state.updatedAt = ctx.nowIso
          await writeRaw(pathname, state)
          summary.changed += 1
        }
      })
    }
    return summary
  }

  async function addFeedback({ chatId, lang, text }) {
    const normalizedId = normalizeChatId(chatId)
    const body = String(text ?? '').trim()
    if (!body) throw new StoreError('Feedback is empty.', 'empty_feedback')
    if (body.length > LIMITS.feedbackChars) {
      throw new StoreError('Feedback is too long.', 'feedback_too_long')
    }
    const ctx = contextNow()
    const id = `${String(ctx.now.getTime()).padStart(13, '0')}-${randomUUID().slice(0, 8)}`
    const record = {
      id,
      chatId: normalizedId,
      lang: resolveLang(lang),
      text: body,
      createdAt: ctx.nowIso,
    }
    await writeRaw(`${FEEDBACK_PREFIX}${id}.json`, record)
    return record
  }

  async function listFeedback({ limit = 10 } = {}) {
    const paths = await listRaw(FEEDBACK_PREFIX)
    const sorted = [...paths].sort().reverse().slice(0, Math.max(1, limit))
    const records = []
    for (const pathname of sorted) {
      const record = await readRaw(pathname)
      if (!record || typeof record.text !== 'string') continue
      records.push(record)
    }
    return records
  }

  async function cleanupFeedback({ olderThanDays = EXPIRY_DAYS.feedback } = {}) {
    const paths = await listRaw(FEEDBACK_PREFIX)
    const cutoff = now().getTime() - olderThanDays * 86_400_000
    let deleted = 0
    for (const pathname of paths) {
      const base = pathname.slice(FEEDBACK_PREFIX.length)
      const timestamp = Number(base.split('-')[0])
      if (!Number.isFinite(timestamp) || timestamp >= cutoff) continue
      await deleteRaw(pathname)
      deleted += 1
    }
    return deleted
  }

  return {
    backendName: resolvedBackend.name || 'custom',
    getChat,
    setLang,
    forget,
    addTracked,
    removeTracked,
    saveTrip,
    removeTrip,
    mutateChat,
    listChatStates,
    cleanupChat,
    cleanupChats,
    addFeedback,
    listFeedback,
    cleanupFeedback,
  }
}

export function createMemoryStore(options = {}) {
  return createStore({ ...options, backend: createMemoryBackend() })
}

let defaultStore = null

export function getDefaultStore() {
  if (!defaultStore) defaultStore = createStore()
  return defaultStore
}
