import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  EXPIRY_DAYS,
  LIMITS,
  StoreError,
  blobConfigured,
  chatPathFor,
  createDefaultBackend,
  createMemoryBackend,
  createMemoryStore,
  createStore,
  normalizeChatId,
  trackedExpiry,
  tripExpiry,
} from '../lib/store.js'

const DEFAULT_NOW = new Date('2026-12-01T06:00:00Z')

function makeStore(start = DEFAULT_NOW) {
  let current = new Date(start)
  const store = createMemoryStore({ now: () => new Date(current) })
  return {
    store,
    advance(ms) {
      current = new Date(current.getTime() + ms)
    },
    advanceDays(days) {
      current = new Date(current.getTime() + days * 86_400_000)
    },
    set(date) {
      current = new Date(date)
    },
  }
}

function pnrFor(index) {
  return String(1000000000 + index)
}

function snapshot(overrides = {}) {
  return {
    trainNo: '14674',
    trainName: 'SHAHEED EXP',
    doj: '24-12-2026',
    chartPrepared: false,
    trainCancelled: false,
    cancelledFrom: '',
    cancelledTo: '',
    platform: '2',
    passengers: [
      {
        number: 1,
        bookingStatus: 'GNWL 86',
        currentStatus: 'RAC S1 63',
        coach: 'S1',
        berth: '63',
        berthCode: 'LB',
      },
    ],
    ...overrides,
  }
}

function tracked(pnr, overrides = {}) {
  return {
    pnr,
    doj: '24-12-2026',
    trainNo: '14674',
    trainName: 'SHAHEED EXP',
    fromCode: 'SIR',
    fromName: 'Sirhind Junction',
    toCode: 'DEOS',
    toName: 'Deoria Sadar',
    travelClass: 'SL',
    quota: 'GN',
    departureTime: '17:02',
    arrivalTime: '13:15',
    snapshot: snapshot(),
    ...overrides,
  }
}

function trip(pnr, overrides = {}) {
  return {
    pnr,
    label: 'Ghar',
    doj: '24-12-2026',
    trainNo: '14674',
    trainName: 'SHAHEED EXP',
    fromCode: 'SIR',
    fromName: 'Sirhind Junction',
    toCode: 'DEOS',
    toName: 'Deoria Sadar',
    travelClass: 'SL',
    departureTime: '17:02',
    ...overrides,
  }
}

/* ------------------------------------------------------------------ */
/* Paths and config                                                     */
/* ------------------------------------------------------------------ */

test('chat paths hash the chat id and never contain it', () => {
  const pathname = chatPathFor(123456789)
  assert.match(pathname, /^chats\/[0-9a-f]{64}\.json$/)
  assert.ok(!pathname.includes('123456789'))
  assert.equal(chatPathFor('123456789'), pathname)
  assert.notEqual(chatPathFor(123456789), chatPathFor(123456788))
  assert.throws(() => normalizeChatId('abc'), StoreError)
  assert.throws(() => chatPathFor('12 34'), StoreError)
  assert.equal(normalizeChatId(' 777 '), '777')
})

test('blobConfigured detects Blob env vars and default backend falls back to memory', () => {
  assert.equal(blobConfigured({}), false)
  assert.equal(blobConfigured({ BLOB_READ_WRITE_TOKEN: 'token' }), true)
  assert.equal(blobConfigured({ BLOB_STORE_ID: 'store_123' }), true)
  assert.equal(blobConfigured({ VERCEL_OIDC_TOKEN: 'oidc' }), true)
  assert.equal(createDefaultBackend({}).name, 'memory')
  assert.equal(createStore({ backend: 'memory' }).backendName, 'memory')
})

test('backend failures surface as StoreError storage errors', async () => {
  const broken = {
    async getText() {
      throw new Error('network down')
    },
    async putText() {
      throw new Error('network down')
    },
    async deletePath() {
      throw new Error('network down')
    },
    async listPaths() {
      throw new Error('network down')
    },
  }
  const store = createStore({ backend: broken, now: () => DEFAULT_NOW })
  await assert.rejects(() => store.getChat(777), (error) => {
    assert.ok(error instanceof StoreError)
    assert.equal(error.code, 'storage')
    return true
  })
  await assert.rejects(() => store.addTracked(777, tracked(pnrFor(1))), StoreError)
  await assert.rejects(() => store.listChatStates(), StoreError)
})

/* ------------------------------------------------------------------ */
/* Chat state, language and mutations                                   */
/* ------------------------------------------------------------------ */

test('new chats start in Hinglish and language changes persist', async () => {
  const { store } = makeStore()
  const initial = await store.getChat(777)
  assert.equal(initial.chatId, '777')
  assert.equal(initial.lang, 'hinglish')
  assert.deepEqual(initial.tracked, [])
  assert.deepEqual(initial.trips, [])
  assert.deepEqual(initial.sentReminders, {})

  assert.equal(await store.setLang(777, 'hi'), 'hi')
  assert.equal((await store.getChat(777)).lang, 'hi')
  assert.equal(await store.setLang(777, 'en'), 'en')
  assert.equal((await store.getChat(777)).lang, 'en')
  // Unknown languages fall back to Hinglish.
  assert.equal(await store.setLang(777, 'fr'), 'hinglish')
  assert.equal((await store.getChat(777)).lang, 'hinglish')
})

test('forget removes the chat file and returns defaults afterwards', async () => {
  const { store } = makeStore()
  await store.setLang(777, 'hi')
  await store.addTracked(777, tracked(pnrFor(1)))
  await store.forget(777)
  const fresh = await store.getChat(777)
  assert.equal(fresh.lang, 'hinglish')
  assert.equal(fresh.tracked.length, 0)
  const cleanup = await store.cleanupChats()
  assert.equal(cleanup.scanned, 0)
})

test('mutateChat persists changes, supports persist:false and expires old reminder markers', async () => {
  const { store, set } = makeStore()
  await store.setLang(777, 'hi')
  const value = await store.mutateChat(777, (state, ctx) => {
    state.sentReminders.fresh = '2026-11-25T00:00:00.000Z'
    state.sentReminders.old = '2026-10-01T00:00:00.000Z'
    return { value: ctx.todayIso }
  })
  assert.equal(value, '2026-12-01')
  const after = await store.getChat(777)
  assert.deepEqual(Object.keys(after.sentReminders), ['fresh'])

  await store.mutateChat(777, (state) => {
    state.lang = 'en'
    return { persist: false, value: null }
  })
  assert.equal((await store.getChat(777)).lang, 'hi')

  // A marker older than 30 days is dropped when the state is normalised.
  set('2027-01-05T06:00:00Z')
  assert.deepEqual((await store.getChat(777)).sentReminders, {})
})

/* ------------------------------------------------------------------ */
/* Tracked PNRs                                                         */
/* ------------------------------------------------------------------ */

test('addTracked adds, dedupes, updates and enforces the per-chat limit', async () => {
  const { store } = makeStore()
  const first = await store.addTracked(777, tracked(pnrFor(1)))
  assert.deepEqual(first, { status: 'added', max: LIMITS.tracked })
  const addedAt = (await store.getChat(777)).tracked[0].addedAt

  const again = await store.addTracked(777, tracked(pnrFor(1), { snapshot: snapshot({ chartPrepared: true }) }))
  assert.deepEqual(again, { status: 'already', max: LIMITS.tracked })
  const state = await store.getChat(777)
  assert.equal(state.tracked.length, 1)
  assert.equal(state.tracked[0].addedAt, addedAt)
  assert.equal(state.tracked[0].snapshot.chartPrepared, true)
  assert.equal(state.tracked[0].expiresOn, '2026-12-26')

  for (let index = 2; index <= LIMITS.tracked; index += 1) {
    const result = await store.addTracked(777, tracked(pnrFor(index)))
    assert.equal(result.status, 'added')
  }
  const limit = await store.addTracked(777, tracked(pnrFor(LIMITS.tracked + 1)))
  assert.deepEqual(limit, { status: 'limit', max: LIMITS.tracked })
  assert.equal((await store.getChat(777)).tracked.length, LIMITS.tracked)
})

test('removeTracked deletes by PNR and reports missing entries', async () => {
  const { store } = makeStore()
  await store.addTracked(777, tracked(pnrFor(1)))
  await store.addTracked(777, tracked(pnrFor(2)))
  assert.deepEqual(await store.removeTracked(777, pnrFor(1)), { removed: true, pnr: pnrFor(1) })
  assert.deepEqual(await store.removeTracked(777, pnrFor(1)), { removed: false, pnr: pnrFor(1) })
  const state = await store.getChat(777)
  assert.deepEqual(state.tracked.map((entry) => entry.pnr), [pnrFor(2)])
  // Removing the last tracked PNR leaves a default, deletable file.
  await store.removeTracked(777, pnrFor(2))
  assert.equal((await store.cleanupChats()).scanned, 0)
  assert.equal((await store.getChat(777)).tracked.length, 0)
})

test('tracked PNR expiry follows the journey date or the 14 day fallback', async () => {
  assert.equal(trackedExpiry({ doj: '2026-12-01' }), '2026-12-03')
  assert.equal(trackedExpiry({ doj: '01-12-2026' }), '2026-12-03')
  assert.equal(trackedExpiry({ addedAt: '2026-12-01T06:00:00.000Z' }), '2026-12-15')
  assert.equal(EXPIRY_DAYS.trackedAfterJourney, 2)
  assert.equal(EXPIRY_DAYS.trackedWithoutDate, 14)

  const { store, set } = makeStore()
  const expired = await store.addTracked(777, tracked(pnrFor(9), { doj: '28-11-2026' }))
  assert.deepEqual(expired, { status: 'expired' })
  assert.equal((await store.getChat(777)).tracked.length, 0)

  const added = await store.addTracked(777, tracked(pnrFor(10), { doj: '' }))
  assert.equal(added.status, 'added')
  assert.equal((await store.getChat(777)).tracked[0].expiresOn, '2026-12-15')

  set('2026-12-15T06:00:00Z')
  assert.equal((await store.getChat(777)).tracked.length, 1)
  set('2026-12-16T06:00:00Z')
  assert.equal((await store.getChat(777)).tracked.length, 0)
})

test('cleanupChats drops expired tracked entries, keeps active ones and deletes empty files', async () => {
  const { store, set } = makeStore()
  await store.setLang(777, 'hi')
  await store.addTracked(777, tracked(pnrFor(1), { doj: '01-12-2026' })) // expires 03-12
  await store.addTracked(777, tracked(pnrFor(2), { doj: '10-12-2026' })) // expires 12-12
  await store.addTracked(888, tracked(pnrFor(3), { doj: '10-12-2026' })) // expires 12-12

  set('2026-12-04T06:00:00Z')
  const partial = await store.cleanupChats()
  assert.deepEqual(partial, { scanned: 2, deleted: 0, changed: 1 })
  const afterPartial = await store.getChat(777)
  assert.deepEqual(afterPartial.tracked.map((entry) => entry.pnr), [pnrFor(2)])
  assert.equal(afterPartial.lang, 'hi')
  assert.equal((await store.cleanupChats()).changed, 0)

  set('2026-12-13T06:00:00Z')
  const removed = await store.cleanupChats()
  assert.deepEqual(removed, { scanned: 2, deleted: 1, changed: 1 })
  // Chat 777 keeps its language preference even though all tracked PNRs expired.
  const withLang = await store.getChat(777)
  assert.equal(withLang.lang, 'hi')
  assert.equal(withLang.tracked.length, 0)
  // Chat 888 had nothing but tracked PNRs, so its file is deleted.
  const empty = await store.getChat(888)
  assert.equal(empty.lang, 'hinglish')
  assert.equal(empty.tracked.length, 0)
  assert.equal((await store.cleanupChats()).changed, 0)
})

test('cleanupChat deletes an expired chat file on its own', async () => {
  const { store, set } = makeStore()
  await store.addTracked(777, tracked(pnrFor(1), { doj: '01-12-2026' }))
  set('2026-12-10T06:00:00Z')
  const result = await store.cleanupChat(777)
  assert.equal(result.deleted, true)
  assert.equal(result.changed, true)
  assert.equal(result.state, null)
})

test('expired tracked entries are pruned on read even without cleanup', async () => {
  const { store, set } = makeStore()
  await store.addTracked(777, tracked(pnrFor(1), { doj: '01-12-2026' }))
  await store.addTracked(777, tracked(pnrFor(2), { doj: '20-12-2026' }))
  set('2026-12-05T06:00:00Z')
  const state = await store.getChat(777)
  assert.deepEqual(state.tracked.map((entry) => entry.pnr), [pnrFor(2)])
})

/* ------------------------------------------------------------------ */
/* Saved trips                                                          */
/* ------------------------------------------------------------------ */

test('saveTrip saves, updates with the original savedAt, and enforces limits', async () => {
  const { store, advanceDays } = makeStore()
  const result = await store.saveTrip(777, trip(pnrFor(1)))
  assert.equal(result.status, 'saved')
  assert.equal(result.max, LIMITS.trips)
  assert.equal(result.trip.label, 'Ghar')
  assert.equal(result.trip.doj, '2026-12-24')
  assert.equal(result.trip.expiresOn, '2026-12-31')

  advanceDays(1)
  const updated = await store.saveTrip(777, trip(pnrFor(1), { label: 'Ghar se office' }))
  assert.equal(updated.status, 'updated')
  const state = await store.getChat(777)
  assert.equal(state.trips.length, 1)
  assert.equal(state.trips[0].label, 'Ghar se office')
  assert.equal(state.trips[0].savedAt, '2026-12-01T06:00:00.000Z')
  assert.equal(state.trips[0].savedAt.slice(0, 10), '2026-12-01')

  for (let index = 2; index <= LIMITS.trips; index += 1) {
    const added = await store.saveTrip(777, trip(pnrFor(index), { label: `Trip ${index}` }))
    assert.equal(added.status, 'saved')
  }
  const limit = await store.saveTrip(777, trip(pnrFor(LIMITS.trips + 1)))
  assert.deepEqual(limit, { status: 'limit', max: LIMITS.trips })
  assert.equal((await store.getChat(777)).trips.length, LIMITS.trips)

  const longLabel = await store.saveTrip(777, trip(pnrFor(1), { label: 'x'.repeat(80) }))
  assert.equal(longLabel.status, 'updated')
  assert.equal(longLabel.trip.label.length, LIMITS.labelChars)
})

test('removeTrip accepts a PNR, a 1-based trip number or #number', async () => {
  const { store } = makeStore()
  await store.saveTrip(777, trip(pnrFor(1), { label: 'One' }))
  await store.saveTrip(777, trip(pnrFor(2), { label: 'Two' }))
  await store.saveTrip(777, trip(pnrFor(3), { label: 'Three' }))

  assert.deepEqual(await store.removeTrip(777, '#2'), { removed: true, pnr: pnrFor(2), label: 'Two' })
  assert.deepEqual(await store.removeTrip(777, '1'), { removed: true, pnr: pnrFor(1), label: 'One' })
  assert.deepEqual(await store.removeTrip(777, pnrFor(3)), {
    removed: true,
    pnr: pnrFor(3),
    label: 'Three',
  })
  assert.deepEqual(await store.removeTrip(777, '99'), { removed: false })
  assert.deepEqual(await store.removeTrip(777, pnrFor(1)), { removed: false })
})

test('trip expiry follows the journey date or the 30 day fallback', async () => {
  assert.equal(tripExpiry({ doj: '2026-12-01' }), '2026-12-08')
  assert.equal(tripExpiry({ doj: '01-12-2026' }), '2026-12-08')
  assert.equal(tripExpiry({ savedAt: '2026-12-01T06:00:00.000Z' }), '2026-12-31')
  assert.equal(EXPIRY_DAYS.tripAfterJourney, 7)
  assert.equal(EXPIRY_DAYS.tripWithoutDate, 30)

  const { store, set } = makeStore()
  const past = await store.saveTrip(777, trip(pnrFor(8), { doj: '20-11-2026' }))
  assert.deepEqual(past, { status: 'expired' })

  await store.saveTrip(777, trip(pnrFor(9), { doj: '' }))
  set('2026-12-31T06:00:00Z')
  assert.equal((await store.getChat(777)).trips.length, 1)
  set('2027-01-01T06:00:00Z')
  assert.equal((await store.getChat(777)).trips.length, 0)
  assert.deepEqual(await store.saveTrip(777, trip(pnrFor(10), { doj: '20-11-2026' })), {
    status: 'expired',
  })
})

/* ------------------------------------------------------------------ */
/* Snapshots and listChatStates                                         */
/* ------------------------------------------------------------------ */

test('snapshots are normalised and listChatStates skips empty chats', async () => {
  const { store, advanceDays } = makeStore()
  await store.addTracked(777, {
    ...tracked(pnrFor(1)),
    snapshot: {
      trainNo: 14674,
      trainName: '  SHAHEED   EXP ',
      chartPrepared: 1,
      passengers: [{ bookingStatus: 'GNWL 86', currentStatus: 'CNF S1 12', coach: 'S1', berth: 12 }],
    },
    addedAt: 'not-a-date',
  })
  const state = await store.getChat(777)
  assert.equal(state.tracked[0].snapshot.trainNo, '14674')
  assert.equal(state.tracked[0].snapshot.chartPrepared, false)
  assert.equal(state.tracked[0].snapshot.passengers[0].berth, '12')
  assert.match(state.tracked[0].addedAt, /^\d{4}-\d{2}-\d{2}T/)

  const listed = await store.listChatStates()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].chatId, '777')

  // An expired tracked-only chat disappears from listChatStates.
  advanceDays(30)
  assert.equal((await store.listChatStates()).length, 0)
  // A chat with language set still appears until cleanup removes the file.
  await store.setLang(888, 'en')
  const withLang = await store.listChatStates()
  assert.equal(withLang.length, 1)
  assert.equal(withLang[0].chatId, '888')
})

/* ------------------------------------------------------------------ */
/* Feedback                                                             */
/* ------------------------------------------------------------------ */

test('feedback is stored newest first, validated and cleaned after 30 days', async () => {
  const { store, advanceDays } = makeStore()
  const first = await store.addFeedback({ chatId: 777, lang: 'hinglish', text: '  Pehla feedback  ' })
  assert.match(first.id, /^\d{13}-[0-9a-f]{8}$/)
  assert.equal(first.text, 'Pehla feedback')
  assert.equal(first.lang, 'hinglish')
  assert.equal(first.chatId, '777')

  advanceDays(1)
  const second = await store.addFeedback({ chatId: 888, lang: 'hi', text: 'Doosra feedback' })
  assert.ok(second.id > first.id)
  const latest = await store.listFeedback({ limit: 1 })
  assert.equal(latest.length, 1)
  assert.equal(latest[0].text, 'Doosra feedback')
  const all = await store.listFeedback()
  assert.deepEqual(all.map((item) => item.text), ['Doosra feedback', 'Pehla feedback'])

  await assert.rejects(() => store.addFeedback({ chatId: 777, lang: 'en', text: '   ' }), (error) => {
    assert.ok(error instanceof StoreError)
    assert.equal(error.code, 'empty_feedback')
    return true
  })
  await assert.rejects(
    () => store.addFeedback({ chatId: 777, lang: 'en', text: 'x'.repeat(LIMITS.feedbackChars + 1) }),
    (error) => {
      assert.ok(error instanceof StoreError)
      assert.equal(error.code, 'feedback_too_long')
      return true
    },
  )

  // First record is 31 days old now and is removed; the newer one stays.
  advanceDays(30)
  assert.equal(await store.cleanupFeedback(), 1)
  const remaining = await store.listFeedback()
  assert.deepEqual(remaining.map((item) => item.text), ['Doosra feedback'])
})

test('memory backend exposes the same primitive interface', async () => {
  const backend = createMemoryBackend()
  assert.equal(backend.name, 'memory')
  await backend.putText('a/one.json', '{"x":1}')
  await backend.putText('b/two.json', '{}')
  assert.equal(await backend.getText('a/one.json'), '{"x":1}')
  assert.deepEqual(await backend.listPaths('a/'), ['a/one.json'])
  await backend.deletePath('a/one.json')
  assert.equal(await backend.getText('a/one.json'), null)
})
