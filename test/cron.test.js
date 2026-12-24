import assert from 'node:assert/strict'
import { test } from 'node:test'

import cronHandler from '../api/cron.js'
import { runCleanup, runTrackedAlerts, runTripReminders } from '../lib/cron.js'
import { snapshotFromPayload } from '../lib/format.js'
import { createMemoryStore } from '../lib/store.js'

const FIXED_NOW = new Date('2026-12-22T06:00:00Z')

function payload(pnr = '1234567890', overrides = {}) {
  return {
    pnr,
    trainNo: '14674',
    trainName: 'SHAHEED EXP',
    doj: '24-12-2026',
    sourceDoj: '24-12-2026',
    destinationDoj: '25-12-2026',
    from: 'SIR',
    to: 'DEOS',
    boardingPoint: 'SIR',
    boardingStationName: 'Sirhind Junction',
    reservationUptoName: 'Deoria Sadar',
    class: 'SL',
    quota: 'GN',
    departureTime: '17:02',
    arrivalTime: '13:15',
    chartPrepared: false,
    expectedPlatformNo: '2',
    bookingFare: '505',
    passengerStatus: [
      {
        number: 1,
        bookingStatus: 'GNWL 86',
        currentStatus: 'RAC S1 63',
        currentCoachId: 'S1',
        currentBerthNo: 63,
        currentBerthCode: 'LB',
      },
    ],
    ...overrides,
  }
}

function trackedEntry(pnr, data) {
  return {
    pnr,
    doj: data.doj,
    trainNo: data.trainNo,
    trainName: data.trainName,
    fromCode: data.boardingPoint,
    fromName: data.boardingStationName,
    toCode: data.to,
    toName: data.reservationUptoName,
    travelClass: data.class,
    quota: data.quota,
    departureTime: data.departureTime,
    arrivalTime: data.arrivalTime,
    snapshot: snapshotFromPayload(data),
  }
}

function tripEntry(pnr, overrides = {}) {
  return {
    pnr,
    label: 'Ghar',
    doj: '22-12-2026',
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

function fakeApi() {
  const messages = []
  const state = { fail: false }
  return {
    messages,
    state,
    api: {
      async sendMessage(chatId, text, extra) {
        if (state.fail) throw new Error('telegram down')
        messages.push({ chatId, text, extra })
        return { message_id: messages.length }
      },
    },
  }
}

function res() {
  const response = {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) {
      response.headers[name.toLowerCase()] = value
    },
    status(code) {
      response.statusCode = code
      return response
    },
    json(body) {
      response.body = body
      return response
    },
  }
  return response
}

function silenceConsole() {
  const original = { log: console.log, error: console.error }
  console.log = () => {}
  console.error = () => {}
  return () => {
    console.log = original.log
    console.error = original.error
  }
}

/* ------------------------------------------------------------------ */
/* Tracked PNR alerts                                                   */
/* ------------------------------------------------------------------ */

test('runTrackedAlerts sends an alert on change and stores the new snapshot', async () => {
  const store = createMemoryStore({ now: () => new Date(FIXED_NOW) })
  const base = payload()
  await store.addTracked('777', trackedEntry('1234567890', base))
  const { api, messages, state } = fakeApi()

  let current = payload('1234567890', {
    chartPrepared: true,
    passengerStatus: [
      {
        number: 1,
        bookingStatus: 'GNWL 86',
        currentStatus: 'CNF S1 12',
        currentCoachId: 'S1',
        currentBerthNo: 12,
        currentBerthCode: 'LB',
      },
    ],
  })
  let result = await runTrackedAlerts({
    store,
    api,
    now: () => new Date(FIXED_NOW),
    lookupPnr: async () => current,
  })
  assert.deepEqual(result, {
    chats: 1,
    queued: 1,
    checks: 1,
    alerts: 1,
    failures: 0,
    updated: 1,
  })
  assert.equal(messages.length, 1)
  assert.equal(messages[0].chatId, '777')
  assert.match(messages[0].text, /1234567890/)
  assert.match(messages[0].text, /CNF S1 12/)
  assert.match(messages[0].text, /14674/)
  assert.equal(messages[0].extra.parse_mode, 'HTML')
  assert.ok(messages[0].extra.reply_markup.inline_keyboard.length > 0)

  let stateAfter = await store.getChat('777')
  assert.equal(stateAfter.tracked[0].snapshot.chartPrepared, true)
  assert.equal(stateAfter.tracked[0].snapshot.passengers[0].currentStatus, 'CNF S1 12')
  assert.equal(stateAfter.tracked[0].lastCheckedAt, FIXED_NOW.toISOString())

  // A second run with the same data updates lastCheckedAt but sends nothing.
  const later = new Date(FIXED_NOW.getTime() + 5 * 60_000)
  result = await runTrackedAlerts({
    store,
    api,
    now: () => later,
    lookupPnr: async () => current,
  })
  assert.equal(result.alerts, 0)
  assert.equal(result.updated, 1)
  assert.equal(result.failures, 0)
  assert.equal(messages.length, 1)
  stateAfter = await store.getChat('777')
  assert.equal(stateAfter.tracked[0].lastCheckedAt, later.toISOString())
  assert.equal(stateAfter.tracked[0].snapshot.chartPrepared, true)
})

test('runTrackedAlerts keeps the previous snapshot when the alert fails and retries later', async () => {
  const store = createMemoryStore({ now: () => new Date(FIXED_NOW) })
  const base = payload('1234567890')
  await store.addTracked('777', trackedEntry('1234567890', base))
  const { api, messages, state } = fakeApi()
  state.fail = true
  const changed = payload('1234567890', { chartPrepared: true })

  let result = await runTrackedAlerts({
    store,
    api,
    now: () => new Date(FIXED_NOW),
    lookupPnr: async () => changed,
  })
  assert.equal(result.alerts, 0)
  assert.equal(result.failures, 1)
  assert.equal(result.updated, 0)
  assert.equal(messages.length, 0)
  let stored = await store.getChat('777')
  assert.equal(stored.tracked[0].snapshot.chartPrepared, false)
  assert.equal(stored.tracked[0].lastCheckedAt, FIXED_NOW.toISOString())

  // Retry succeeds: the alert is delivered and the snapshot catches up.
  state.fail = false
  const later = new Date(FIXED_NOW.getTime() + 60_000)
  result = await runTrackedAlerts({
    store,
    api,
    now: () => later,
    lookupPnr: async () => changed,
  })
  assert.equal(result.alerts, 1)
  assert.equal(result.failures, 0)
  assert.equal(result.updated, 1)
  assert.equal(messages.length, 1)
  stored = await store.getChat('777')
  assert.equal(stored.tracked[0].snapshot.chartPrepared, true)
  assert.equal(stored.tracked[0].lastCheckedAt, later.toISOString())
})

test('runTrackedAlerts tolerates lookup failures, missing snapshots and multiple chats', async () => {
  const store = createMemoryStore({ now: () => new Date(FIXED_NOW) })
  const first = payload('1111111111')
  const second = payload('2222222222', { trainNo: '12951', trainName: 'MUMBAI RAJDHANI' })
  await store.addTracked('777', trackedEntry('1111111111', first))
  await store.addTracked('888', trackedEntry('2222222222', second))
  // Simulate an entry saved without an initial snapshot.
  await store.mutateChat('888', (chatState) => {
    chatState.tracked[0].snapshot = null
    return { value: null }
  })
  const { api, messages } = fakeApi()
  const lookups = []

  const result = await runTrackedAlerts({
    store,
    api,
    now: () => new Date(FIXED_NOW),
    lookupPnr: async (pnr) => {
      lookups.push(pnr)
      if (pnr === '1111111111') throw new Error('upstream timeout')
      return second
    },
  })
  assert.equal(result.queued, 2)
  assert.equal(result.checks, 2)
  assert.equal(result.failures, 1)
  assert.equal(result.alerts, 0)
  assert.equal(result.updated, 1)
  assert.equal(result.chats, 2)
  assert.deepEqual(lookups.sort(), ['1111111111', '2222222222'])
  assert.equal(messages.length, 0)

  const storedFirst = await store.getChat('777')
  assert.equal(storedFirst.tracked[0].lastCheckedAt, FIXED_NOW.toISOString())
  const storedSecond = await store.getChat('888')
  assert.equal(storedSecond.tracked[0].snapshot.trainNo, '12951')
  assert.equal(storedSecond.tracked[0].lastCheckedAt, FIXED_NOW.toISOString())
})

test('runTrackedAlerts respects maxChecks and uses each chat language', async () => {
  const store = createMemoryStore({ now: () => new Date(FIXED_NOW) })
  await store.setLang('777', 'en')
  const base = payload('1234567890')
  await store.addTracked('777', trackedEntry('1234567890', base))
  await store.addTracked('888', trackedEntry('9876543210', payload('9876543210')))
  const { api, messages } = fakeApi()

  const result = await runTrackedAlerts({
    store,
    api,
    now: () => new Date(FIXED_NOW),
    maxChecks: 2,
    lookupPnr: async (pnr) => payload(pnr, { trainCancelledFlag: true }),
  })
  assert.equal(result.checks, 2)
  assert.equal(result.queued, 2)
  assert.equal(result.alerts, 2)
  assert.equal(messages.length, 2)
  const english = messages.find((message) => message.chatId === '777')
  const hinglish = messages.find((message) => message.chatId === '888')
  assert.ok(english)
  assert.ok(hinglish)
  assert.match(english.text, /Update for PNR 1234567890/)
  assert.match(english.text, /cancelled/i)
  assert.match(hinglish.text, /PNR 9876543210/)
})

/* ------------------------------------------------------------------ */
/* Trip reminders                                                       */
/* ------------------------------------------------------------------ */

test('runTripReminders sends day-before and day-of reminders once each', async () => {
  let current = new Date('2026-12-21T06:00:00Z') // 21 Dec, 11:30 IST
  const store = createMemoryStore({ now: () => new Date(current) })
  await store.saveTrip('777', tripEntry('1111111111', { doj: '22-12-2026', label: 'Ghar' }))
  await store.saveTrip('777', tripEntry('2222222222', { doj: '21-12-2026', label: 'Office' }))
  await store.saveTrip('777', tripEntry('3333333333', { doj: '25-12-2026', label: 'Later' }))
  const { api, messages, state } = fakeApi()

  let result = await runTripReminders({ store, api, now: () => new Date(current) })
  assert.deepEqual(result, { chats: 1, reminders: 2, failures: 0 })
  assert.equal(messages.length, 2)
  const textFor = (pnr) => messages.find((message) => message.text.includes(pnr))?.text
  assert.match(textFor('1111111111'), /Kal|kal|कल/)
  assert.match(textFor('2222222222'), /Aaj|aaj|आज/)
  assert.equal(textFor('3333333333'), undefined)
  for (const message of messages) {
    assert.equal(message.chatId, '777')
    assert.equal(message.extra.parse_mode, 'HTML')
    assert.ok(message.extra.reply_markup.inline_keyboard.length > 0)
  }

  // Re-running on the same day must not duplicate either reminder.
  result = await runTripReminders({ store, api, now: () => new Date(current) })
  assert.deepEqual(result, { chats: 0, reminders: 0, failures: 0 })
  assert.equal(messages.length, 2)
  let markers = (await store.getChat('777')).sentReminders
  assert.deepEqual(Object.keys(markers).sort(), [
    'today:2222222222:2026-12-21',
    'tomorrow:1111111111:2026-12-22',
  ])

  // The next morning the day-before trip becomes a day-of reminder.
  current = new Date('2026-12-22T06:00:00Z')
  result = await runTripReminders({ store, api, now: () => new Date(current) })
  assert.deepEqual(result, { chats: 1, reminders: 1, failures: 0 })
  assert.equal(messages.length, 3)
  assert.match(messages[2].text, /1111111111/)
  assert.match(messages[2].text, /Aaj|aaj|आज/)
  markers = (await store.getChat('777')).sentReminders
  assert.ok(markers['today:1111111111:2026-12-22'])
  assert.equal(markers['today:2222222222:2026-12-21'], '2026-12-21T06:00:00.000Z')
})

test('runTripReminders does not record a marker when delivery fails', async () => {
  const now = new Date('2026-12-21T06:00:00Z')
  const store = createMemoryStore({ now: () => now })
  await store.saveTrip('777', tripEntry('4444444444', { doj: '22-12-2026' }))
  const { api, messages, state } = fakeApi()
  state.fail = true

  let result = await runTripReminders({ store, api, now: () => now })
  assert.deepEqual(result, { chats: 1, reminders: 0, failures: 1 })
  assert.deepEqual((await store.getChat('777')).sentReminders, {})

  state.fail = false
  result = await runTripReminders({ store, api, now: () => now })
  assert.deepEqual(result, { chats: 1, reminders: 1, failures: 0 })
  assert.equal(messages.length, 1)
  assert.ok((await store.getChat('777')).sentReminders['tomorrow:4444444444:2026-12-22'])
})

test('runTripReminders ignores invalid dates, past trips and unsaved trips', async () => {
  const now = new Date('2026-12-21T06:00:00Z')
  const store = createMemoryStore({ now: () => now })
  await store.saveTrip('777', tripEntry('1111111111', { doj: '22-12-2026' }))
  await store.mutateChat('777', (chatState) => {
    // Simulate a malformed record that bypassed normalisation.
    chatState.trips.push({ pnr: '2222222222', doj: 'bad-date' })
    chatState.trips.push({ pnr: 'not-a-pnr', doj: '2026-12-22' })
    return { value: null }
  })
  const { api, messages } = fakeApi()
  const result = await runTripReminders({ store, api, now: () => now })
  assert.deepEqual(result, { chats: 1, reminders: 1, failures: 0 })
  assert.equal(messages.length, 1)
  assert.match(messages[0].text, /1111111111/)
})

/* ------------------------------------------------------------------ */
/* Cleanup                                                              */
/* ------------------------------------------------------------------ */

test('runCleanup expires tracked chats, old feedback and keeps recent feedback', async () => {
  let current = new Date('2026-12-22T06:00:00Z')
  const store = createMemoryStore({ now: () => new Date(current) })
  // Expires 2 days after 20-12-2026, i.e. on 22-12-2026; gone after that.
  await store.addTracked('777', trackedEntry('1234567890', payload('1234567890', { doj: '20-12-2026' })))
  await store.addFeedback({ chatId: 777, lang: 'hinglish', text: 'old feedback' })

  current = new Date('2026-12-23T06:00:00Z')
  await store.addFeedback({ chatId: 888, lang: 'en', text: 'new feedback' })

  // 30 days 23 hours after the old feedback: old is expired, new is 30 days
  // minus one hour old and must be kept.
  current = new Date('2027-01-22T05:00:00Z')
  const result = await runCleanup({ store })
  assert.deepEqual(result, { scanned: 1, deleted: 1, changed: 0, feedbackDeleted: 1 })
  const feedback = await store.listFeedback()
  assert.deepEqual(feedback.map((item) => item.text), ['new feedback'])
})

/* ------------------------------------------------------------------ */
/* /api/cron                                                            */
/* ------------------------------------------------------------------ */

function withEnv(values, fn) {
  const previous = {}
  for (const key of Object.keys(values)) previous[key] = process.env[key]
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    })
}

test('/api/cron rejects unsupported methods, bad auth and bad jobs', async () => {
  const restore = silenceConsole()
  try {
    await withEnv({ CRON_SECRET: 'test-cron-secret', TELEGRAM_BOT_TOKEN: '123:test-token' }, async () => {
      let response = res()
      await cronHandler({ method: 'DELETE', headers: {} }, response)
      assert.equal(response.statusCode, 405)
      assert.equal(response.headers.allow, 'GET, POST')
      assert.deepEqual(response.body, { ok: false, error: 'method_not_allowed' })

      // Missing CRON_SECRET on the server.
      await withEnv({ CRON_SECRET: undefined }, async () => {
        response = res()
        await cronHandler({ method: 'GET', headers: {} }, response)
        assert.equal(response.statusCode, 500)
        assert.deepEqual(response.body, { ok: false, error: 'cron_not_configured' })
      })

      // Wrong or missing bearer token.
      for (const authorization of [undefined, 'Bearer wrong', 'test-cron-secret', 'bearer test-cron-secret']) {
        response = res()
        await cronHandler({ method: 'GET', headers: { authorization } }, response)
        assert.equal(response.statusCode, 401)
        assert.deepEqual(response.body, { ok: false, error: 'unauthorized' })
      }

      // Valid auth but the bot token is missing.
      await withEnv({ TELEGRAM_BOT_TOKEN: undefined }, async () => {
        response = res()
        await cronHandler(
          { method: 'GET', headers: { authorization: 'Bearer test-cron-secret' } },
          response,
        )
        assert.equal(response.statusCode, 503)
        assert.deepEqual(response.body, { ok: false, error: 'not_configured' })
      })

      // Unknown job name.
      response = res()
      await cronHandler(
        {
          method: 'GET',
          url: '/api/cron?job=explode',
          headers: { authorization: 'Bearer test-cron-secret' },
        },
        response,
      )
      assert.equal(response.statusCode, 400)
      assert.deepEqual(response.body, { ok: false, error: 'unknown_job' })
    })
  } finally {
    restore()
  }
})

test('/api/cron runs jobs and returns sanitised summaries', async () => {
  const restore = silenceConsole()
  try {
    await withEnv({ CRON_SECRET: 'test-cron-secret', TELEGRAM_BOT_TOKEN: '123:test-token' }, async () => {
      let response = res()
      await cronHandler(
        {
          method: 'GET',
          url: '/api/cron?job=cleanup',
          headers: { authorization: 'Bearer test-cron-secret' },
        },
        response,
      )
      assert.equal(response.statusCode, 200)
      assert.equal(response.body.ok, true)
      assert.equal(response.body.job, 'cleanup')
      assert.deepEqual(response.body.cleanup, {
        scanned: 0,
        deleted: 0,
        changed: 0,
        feedbackDeleted: 0,
      })
      assert.equal(typeof response.body.durationMs, 'number')
      assert.equal(JSON.stringify(response.body).includes('123:test-token'), false)

      // POST is accepted as well, and `job=all` runs every job.
      response = res()
      await cronHandler(
        {
          method: 'POST',
          url: '/api/cron?job=all',
          headers: { Authorization: 'Bearer test-cron-secret' },
        },
        response,
      )
      assert.equal(response.statusCode, 200)
      assert.equal(response.body.ok, true)
      assert.equal(response.body.job, 'all')
      assert.deepEqual(response.body.alerts, {
        chats: 0,
        queued: 0,
        checks: 0,
        alerts: 0,
        failures: 0,
        updated: 0,
      })
      assert.deepEqual(response.body.reminders, { chats: 0, reminders: 0, failures: 0 })
      assert.equal(typeof response.body.cleanup.scanned, 'number')

      // req.query takes precedence over the URL.
      response = res()
      await cronHandler(
        {
          method: 'GET',
          url: '/api/cron?job=alerts',
          query: { job: 'REMINDERS' },
          headers: { authorization: 'Bearer test-cron-secret' },
        },
        response,
      )
      assert.equal(response.statusCode, 200)
      assert.equal(response.body.job, 'reminders')
      assert.equal(response.body.alerts, undefined)
      assert.ok(response.body.reminders)
    })
  } finally {
    restore()
  }
})
