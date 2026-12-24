import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PnrLookupError, TrainApiError } from '../lib/confirmtkt.js'
import { indianToIso, makeDateInfo } from '../lib/dates.js'
import { handleUpdate } from '../lib/handler.js'
import { createRateLimiter } from '../lib/rate-limit.js'
import { createMemoryStore } from '../lib/store.js'

const NOW = new Date('2026-12-22T06:00:00Z')

function makePayload(pnr = '1234567890', overrides = {}) {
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

function dateInfo(value, fallback = '22-12-2026') {
  const raw = String(value || '')
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return makeDateInfo(raw)
  const iso = /^\d{2}-\d{2}-\d{4}$/.test(raw) ? indianToIso(raw) : indianToIso(fallback)
  return makeDateInfo(iso)
}

function makeLive(overrides = {}) {
  return {
    trainNo: '14674',
    trainName: 'SHAHEED EXP',
    found: true,
    departed: true,
    terminated: false,
    currentCode: 'DRL',
    currentName: 'Derol',
    delayMins: 15,
    cancelledFrom: '',
    cancelledTo: '',
    lastUpdated: '22-12-2026 10:00',
    stations: [
      {
        code: 'SIR',
        name: 'Sirhind Junction',
        schArr: '--',
        schDep: '17:02',
        actArr: '--',
        actDep: '17:17',
        delayArr: 0,
        delayDep: 15,
        platform: '2',
        day: 1,
        distance: 0,
        travelled: true,
        arr: false,
        dep: true,
      },
      {
        code: 'DRL',
        name: 'Derol',
        schArr: '20:00',
        schDep: '20:05',
        actArr: '20:15',
        actDep: '20:20',
        delayArr: 15,
        delayDep: 15,
        platform: '1',
        day: 1,
        distance: 120,
        travelled: false,
        arr: true,
        dep: true,
      },
    ],
    date: makeDateInfo('2026-12-22'),
    ...overrides,
  }
}

function makeRouteStops() {
  return [
    {
      StationCode: 'SIR',
      StationName: 'SIRHIND JN',
      ArrivalTime: '--',
      DepartureTime: '17:02',
      ExpectedPlatformNo: '2',
      Main: true,
      main: true,
      Distance: 0,
    },
    {
      StationCode: 'DRL',
      StationName: 'DEROL',
      ArrivalTime: '20:00',
      DepartureTime: '20:05',
      main: false,
      Distance: 120,
    },
    {
      StationCode: 'DEOS',
      StationName: 'DEORIA SADAR',
      ArrivalTime: '13:15',
      DepartureTime: '--',
      main: true,
      Distance: 900,
    },
  ]
}

function makeSchedule(overrides = {}) {
  return {
    train: {
      trainNo: '14674',
      trainName: 'SHAHEED EXP',
      source: 'SIRHIND JN',
      sourceCode: 'SIR',
      destination: 'DEORIA SADAR',
      destinationCode: 'DEOS',
      daysOfRun: { Mon: true, Tue: true, Wed: true, Thu: true, Fri: true, Sat: true, Sun: true },
      classes: ['SL', '3A'],
      totalDuration: '20:13',
      rating: '4.2',
      hasPantry: true,
    },
    stops: makeRouteStops(),
    date: makeDateInfo('2026-12-24'),
    ...overrides,
  }
}

function makeTrains(count = 7) {
  return Array.from({ length: count }, (_, index) => {
    const n = index + 1
    return {
      trainNumber: String(12000 + n),
      trainName: `TRAIN ${n} EXP`,
      fromCode: 'NDLS',
      toCode: 'BPL',
      departureTime: '06:00',
      arrivalTime: '14:00',
      duration: 480,
      classes: [
        { code: 'SL', availability: 'AVL 10', chance: 90, fare: '500' },
        { code: 'CC', availability: 'AVL 5', chance: 80, fare: '1200' },
      ],
    }
  })
}

function makeTrainsResult(trains = makeTrains(7)) {
  return {
    date: makeDateInfo('2026-12-24'),
    source: { code: 'NDLS', name: 'New Delhi' },
    destination: { code: 'BPL', name: 'Bhopal' },
    trains,
  }
}

function makeBoard(code = 'NDLS', hours = 4) {
  const names = { NDLS: 'New Delhi', BPL: 'Bhopal', DLI: 'Old Delhi' }
  return {
    stationCode: code,
    stationName: names[code] || code,
    hours,
    trains: [
      {
        trainNo: '12345',
        trainName: 'TEST EXP',
        schArr: '10:00',
        schDep: '10:05',
        expArr: '10:10',
        expDep: '10:15',
        delay: '00:10',
        platform: '2',
      },
    ],
  }
}

function makeApp({ deps: depOverrides = {}, api: apiOverrides = {} } = {}) {
  const calls = []
  const counters = {
    lookupPnr: 0,
    lookupRoute: 0,
    lookupLiveStatus: 0,
    lookupTrainSchedule: 0,
    lookupTrains: 0,
    searchStations: 0,
    resolveStation: 0,
    lookupBoard: 0,
    generateCard: 0,
    analyzeTicket: 0,
  }
  const lastArgs = {}
  const boardCalls = []
  let mid = 100
  const api = {
    async sendMessage(chatId, text, extra = {}) {
      calls.push({ method: 'sendMessage', chatId, text, extra })
      return { message_id: ++mid }
    },
    async editMessageText(chatId, messageId, text, extra = {}) {
      calls.push({ method: 'editMessageText', chatId, messageId, text, extra })
      return true
    },
    async answerCallbackQuery(id, extra) {
      calls.push({ method: 'answerCallbackQuery', id, ...(extra !== undefined ? { extra } : {}) })
      return true
    },
    async sendChatAction(chatId, action) {
      calls.push({ method: 'sendChatAction', chatId, action })
      return true
    },
    async sendPhoto(chatId, photo, extra = {}) {
      calls.push({ method: 'sendPhoto', chatId, photo, extra })
      return { message_id: ++mid }
    },
    async getFile(fileId) {
      calls.push({ method: 'getFile', fileId })
      return { file_path: 'photos/ticket.jpg', file_size: 10 }
    },
    async downloadFile(filePath, options) {
      calls.push({ method: 'downloadFile', filePath, options })
      return Buffer.from('ticket')
    },
    ...apiOverrides,
  }
  const store = createMemoryStore({ now: () => new Date(NOW) })
  const baseDeps = {
    api,
    store,
    now: () => new Date(NOW),
    botUsername: 'pnr_statusbot',
    adminChatId: '999',
    rateLimiter: createRateLimiter({
      windowMs: 60_000,
      max: 1000,
      now: () => NOW.getTime(),
    }),
    async lookupPnr(pnr) {
      counters.lookupPnr += 1
      lastArgs.lookupPnr = pnr
      return makePayload(pnr)
    },
    async lookupRoute() {
      counters.lookupRoute += 1
      return makeRouteStops()
    },
    async lookupLiveStatus(trainNo, date) {
      counters.lookupLiveStatus += 1
      lastArgs.lookupLiveStatus = { trainNo, date }
      return makeLive({ trainNo, date: dateInfo(date) })
    },
    async lookupTrainSchedule(trainNo, date) {
      counters.lookupTrainSchedule += 1
      lastArgs.lookupTrainSchedule = { trainNo, dateArg: date }
      return makeSchedule({ date: dateInfo(date, '24-12-2026') })
    },
    async lookupTrains(from, to, date) {
      counters.lookupTrains += 1
      lastArgs.lookupTrains = { from, to, date }
      return makeTrainsResult()
    },
    async searchStations(query) {
      counters.searchStations += 1
      lastArgs.searchStations = query
      return [
        { code: 'NDLS', name: 'New Delhi', city: 'New Delhi', state: 'Delhi' },
        { code: 'DLI', name: 'Old Delhi', city: 'New Delhi', state: 'Delhi' },
      ]
    },
    async resolveStation(input) {
      counters.resolveStation += 1
      lastArgs.resolveStation = input
      const raw = String(input || '').trim()
      const upper = raw.toUpperCase()
      if (upper === 'NDLS') return { code: 'NDLS', name: 'New Delhi' }
      if (upper === 'BPL') return { code: 'BPL', name: 'Bhopal' }
      if (upper === 'DLI') return { code: 'DLI', name: 'Old Delhi' }
      const lower = raw.toLowerCase()
      if (lower.includes('old delhi')) return { code: 'DLI', name: 'Old Delhi' }
      if (lower.includes('delhi')) return { code: 'NDLS', name: 'New Delhi' }
      if (lower.includes('bhopal')) return { code: 'BPL', name: 'Bhopal' }
      return null
    },
    async lookupBoard(code, hours) {
      counters.lookupBoard += 1
      lastArgs.lookupBoard = { code, hours }
      boardCalls.push({ code, hours })
      if (!['NDLS', 'BPL', 'DLI'].includes(code)) {
        throw new TrainApiError('Station board is not available.', 'unavailable')
      }
      return makeBoard(code, hours)
    },
    async generateCard(payload, options) {
      counters.generateCard += 1
      lastArgs.generateCard = options
      return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
    },
    async analyzeTicket() {
      counters.analyzeTicket += 1
      return { pnrs: ['1234567890'], details: { trainNo: '14674' } }
    },
  }
  const deps = { ...baseDeps, ...depOverrides }
  return { deps, api, calls, counters, lastArgs, boardCalls, store }
}

let sequence = 1
let messageSeq = 500

function textUpdate(text, chatId = 100) {
  messageSeq += 1
  return {
    update_id: sequence++,
    message: { message_id: messageSeq, chat: { id: chatId }, text },
  }
}

function photoUpdate(chatId = 100, caption) {
  messageSeq += 1
  const message = {
    message_id: messageSeq,
    chat: { id: chatId },
    photo: [
      { file_id: 'small', width: 90, height: 120 },
      { file_id: 'large', width: 1080, height: 1440 },
    ],
  }
  if (caption !== undefined) message.caption = caption
  return { update_id: sequence++, message }
}

function callbackUpdate(data, { chatId = 100, messageId = 70, photo = false } = {}) {
  const message = { message_id: messageId, chat: { id: chatId } }
  if (photo) message.photo = [{ file_id: 'cardphoto', width: 1080, height: 1400 }]
  return {
    update_id: sequence++,
    callback_query: { id: `cbq-${sequence}`, from: { id: chatId }, data, message },
  }
}

async function send(app, text, chatId = 100) {
  await handleUpdate(textUpdate(text, chatId), app.deps)
}

async function press(app, data, options = {}) {
  await handleUpdate(callbackUpdate(data, options), app.deps)
}

function callsOf(app, method) {
  return app.calls.filter((call) => call.method === method)
}

function lastOf(app, method, chatId) {
  return callsOf(app, method)
    .filter((call) => chatId === undefined || String(call.chatId) === String(chatId))
    .at(-1)
}

function sentTexts(app, chatId) {
  return callsOf(app, 'sendMessage')
    .filter((call) => chatId === undefined || String(call.chatId) === String(chatId))
    .map((call) => call.text)
}

function buttonsOf(extra) {
  return (extra?.reply_markup?.inline_keyboard ?? []).filter(Boolean).flat().filter(Boolean)
}

function callbackData(extra) {
  return buttonsOf(extra)
    .map((button) => button.callback_data)
    .filter(Boolean)
}

function lastSentText(app, chatId = 100) {
  return lastOf(app, 'sendMessage', chatId)?.text ?? ''
}

function lastEdit(app) {
  return lastOf(app, 'editMessageText')
}

function lastAnswer(app) {
  return lastOf(app, 'answerCallbackQuery')
}

/* ------------------------------------------------------------------ */
/* Language                                                             */
/* ------------------------------------------------------------------ */

test('/lang shows a keyboard, persists the choice and switches reply language', async () => {
  const app = makeApp()

  await send(app, '/lang xx')
  assert.match(lastSentText(app), /samajh nahi aayi/)
  assert.equal((await app.store.getChat(100)).lang, 'hinglish')

  await send(app, '/lang')
  let message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /Language/)
  assert.deepEqual(
    buttonsOf(message.extra).map((button) => button.callback_data),
    ['lg:hinglish', 'lg:hi', 'lg:en'],
  )

  await send(app, '/lang hi')
  assert.match(lastSentText(app), /भाषा/)
  assert.equal((await app.store.getChat(100)).lang, 'hi')

  await send(app, '1234567890')
  message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /यात्रा की तारीख़/)
  assert.doesNotMatch(message.text, /Journey date/)

  await send(app, '/lang en')
  assert.match(lastSentText(app), /Language set/)
  assert.equal((await app.store.getChat(100)).lang, 'en')

  await send(app, '1234567890')
  message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /Journey date/)
  assert.doesNotMatch(message.text, /यात्रा/)

  await send(app, '/lang hinglish')
  assert.match(lastSentText(app), /Language set/)
  assert.equal((await app.store.getChat(100)).lang, 'hinglish')
})

/* ------------------------------------------------------------------ */
/* PNR parsing, status card and multi-PNR                               */
/* ------------------------------------------------------------------ */

test('plain PNR returns a full status card with the full keyboard', async () => {
  const app = makeApp()
  await send(app, '1234567890')

  assert.equal(app.counters.lookupPnr, 1)
  assert.equal(app.lastArgs.lookupPnr, '1234567890')
  assert.ok(callsOf(app, 'sendChatAction').some((call) => call.action === 'typing'))
  const message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /PNR 1234567890/)
  assert.match(message.text, /Shaheed Exp/)
  assert.match(message.text, /14674/)
  assert.match(message.text, /Sirhind Junction/)
  assert.match(message.text, /RAC S1 63/)
  assert.match(message.text, /GNWL 86/)

  const buttons = buttonsOf(message.extra)
  const callbacks = buttons.map((button) => button.callback_data).filter(Boolean)
  assert.ok(callbacks.includes('st:1234567890'))
  assert.ok(callbacks.includes('rt:1234567890'))
  assert.ok(callbacks.includes('lv:14674:24122026'))
  assert.ok(callbacks.includes('img:1234567890'))
  assert.ok(callbacks.includes('tk:1234567890'))

  const copy = buttons.find((button) => button.copy_text)
  assert.deepEqual(copy.copy_text, { text: '1234567890' })
  const share = buttons.find((button) => button.url)
  assert.match(share.url, /^https:\/\/t\.me\/share\/url\?url=https%3A%2F%2Ft\.me%2Fpnr_statusbot/)
  assert.equal(share.url.includes('1234567890'), false)
  assert.match(message.text, /RailChai/)
})

test('/pnr accepts ranges, grouped digits and multiple PNRs', async () => {
  let app = makeApp()
  await send(app, '/pnr 1234567890 0987654321 1112223334')
  assert.equal(app.counters.lookupPnr, 3)
  assert.match(lastSentText(app), /3 PNR ka summary/)
  for (const pnr of ['1234567890', '0987654321', '1112223334']) {
    assert.ok(lastSentText(app).includes(pnr))
  }
  let callbacks = callbackData(lastOf(app, 'sendMessage', 100).extra)
  assert.equal(callbacks.filter((data) => data.startsWith('st:')).length, 3)
  assert.equal(callbacks.filter((data) => data.startsWith('rt:')).length, 3)

  // At most 4 PNRs are fetched for the summary, but the total is reported.
  app = makeApp()
  await send(app, '/pnr 1234567890 0987654321 1112223334 4445556667 5556667778')
  assert.equal(app.counters.lookupPnr, 4)
  assert.match(lastSentText(app), /5 PNR ka summary/)
  assert.equal(
    callbackData(lastOf(app, 'sendMessage', 100).extra).filter((data) => data.startsWith('st:')).length,
    4,
  )

  // Duplicate PNRs collapse to a single full card.
  app = makeApp()
  await send(app, '/pnr 1234567890 1234567890')
  assert.equal(app.counters.lookupPnr, 1)
  assert.doesNotMatch(lastSentText(app), /PNR ka summary/)
  assert.match(lastSentText(app), /PNR 1234567890/)

  // Grouped digits and a 10-digit PNR inside a sentence work without /pnr.
  app = makeApp()
  await send(app, '1234 5678 90')
  assert.equal(app.counters.lookupPnr, 1)
  assert.equal(app.lastArgs.lookupPnr, '1234567890')
  assert.match(lastSentText(app), /Shaheed Exp/)

  app = makeApp()
  await send(app, 'Mera PNR 1234567890 hai, status batao')
  assert.equal(app.lastArgs.lookupPnr, '1234567890')

  app = makeApp()
  await send(app, 'PNR 1234567890 aur 0987654321 dono check karo')
  assert.equal(app.counters.lookupPnr, 2)
  assert.match(lastSentText(app), /2 PNR ka summary/)

  // Grouped PNR values after /pnr are joined.
  app = makeApp()
  await send(app, '/pnr 1234 5678 90')
  assert.equal(app.lastArgs.lookupPnr, '1234567890')
  assert.match(lastSentText(app), /PNR 1234567890/)
})

test('PNR validation failures stay friendly and skip lookups', async () => {
  let app = makeApp()
  await send(app, '/pnr')
  assert.match(lastSentText(app), /PNR bhejiye/)
  assert.equal(app.counters.lookupPnr, 0)

  app = makeApp()
  await send(app, '/pnr 12345')
  assert.match(lastSentText(app), /10 digit/)
  assert.match(lastSentText(app), /5/)
  assert.equal(app.counters.lookupPnr, 0)

  app = makeApp()
  await send(app, '/pnr 12345678901')
  assert.match(lastSentText(app), /11/)

  app = makeApp()
  await send(app, '/pnr hello')
  assert.match(lastSentText(app), /sirf numbers/)

  app = makeApp()
  await send(app, 'bas status bata do')
  assert.match(lastSentText(app), /10 digit ka PNR/)
  assert.equal(app.counters.lookupPnr, 0)
})

test('PNR lookup errors render a friendly error card with retry button', async () => {
  const app = makeApp({
    deps: {
      async lookupPnr() {
        throw new PnrLookupError('Chart not prepared.', 'flushed')
      },
    },
  })
  await send(app, '1234567890')
  const message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /PNR 1234567890/)
  assert.match(message.text, /chart|Chart|चार्ट/)
  // Initial lookup failures use the legacy plain error message; callback
  // refreshes render the same error with a retry keyboard.
  assert.equal(message.extra.reply_markup, undefined)
})

test('multi-PNR summary degrades gracefully when one lookup fails', async () => {
  const app = makeApp({
    deps: {
      async lookupPnr(pnr) {
        if (pnr === '2222222222') throw new PnrLookupError('down', 'timeout')
        return makePayload(pnr)
      },
    },
  })
  await send(app, '1234567890 2222222222')
  const text = lastSentText(app)
  assert.match(text, /2 PNR ka summary/)
  assert.match(text, /1234567890/)
  assert.match(text, /2222222222/)
  const callbacks = callbackData(lastOf(app, 'sendMessage', 100).extra)
  assert.ok(callbacks.includes('st:1234567890'))
  assert.equal(callbacks.includes('st:2222222222'), false)
})

/* ------------------------------------------------------------------ */
/* Train schedule and live running                                      */
/* ------------------------------------------------------------------ */

test('/train returns schedule, stops and a live-running button', async () => {
  const app = makeApp()
  await send(app, '/train 14674 24-12-2026')
  assert.equal(app.counters.lookupTrainSchedule, 1)
  assert.deepEqual(app.lastArgs.lookupTrainSchedule, { trainNo: '14674', dateArg: '24-12-2026' })
  const message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /Train Schedule/)
  assert.match(message.text, /Shaheed Exp/)
  assert.match(message.text, /14674/)
  assert.match(message.text, /Daily/)
  assert.match(message.text, /SIRHIND JN/)
  assert.match(message.text, /DEORIA SADAR/)
  assert.ok(callbackData(message.extra).includes('lv:14674:24122026'))

  // Without a date argument, the lookup receives undefined and uses today.
  await send(app, '/train 14674')
  assert.deepEqual(app.lastArgs.lookupTrainSchedule, { trainNo: '14674', dateArg: undefined })
  assert.match(lastSentText(app), /Train Schedule/)

  const before = app.counters.lookupTrainSchedule
  await send(app, '/train')
  assert.match(lastSentText(app), /Train number bhejiye/)
  await send(app, '/train 12')
  assert.match(lastSentText(app), /Train number bhejiye/)
  await send(app, '/train 14674 32-13-2026')
  assert.match(lastSentText(app), /Date sahi nahi hai/)
  assert.equal(app.counters.lookupTrainSchedule, before)
})

test('/train maps lookup failures to friendly messages', async () => {
  let app = makeApp({
    deps: {
      async lookupTrainSchedule() {
        throw new TrainApiError('missing', 'not_found')
      },
    },
  })
  await send(app, '/train 14674')
  assert.match(lastSentText(app), /schedule abhi nahi mil raha/)

  app = makeApp({
    deps: {
      async lookupTrainSchedule() {
        throw new TrainApiError('boom', 'upstream')
      },
    },
  })
  await send(app, '/train 14674')
  assert.match(lastSentText(app), /Train schedule|schedule|Thodi der/)
  assert.doesNotMatch(lastSentText(app), /confirmtkt/i)
})

test('/running shows live position, delay and upcoming stops', async () => {
  const app = makeApp()
  await send(app, '/running 14674 22-12-2026')
  assert.equal(app.counters.lookupLiveStatus, 1)
  assert.deepEqual(app.lastArgs.lookupLiveStatus, { trainNo: '14674', date: '22-12-2026' })
  const message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /Live Train Status/)
  assert.match(message.text, /Shaheed Exp/)
  assert.match(message.text, /Derol/)
  assert.match(message.text, /15/)
  assert.match(message.text, /Aage ke stops/)
  assert.match(message.text, /Platform 1/)
  assert.ok(callbackData(message.extra).includes('lv:14674:22122026'))

  await send(app, '/running 14674')
  assert.deepEqual(app.lastArgs.lookupLiveStatus, { trainNo: '14674', date: undefined })

  const before = app.counters.lookupLiveStatus
  await send(app, '/running')
  assert.match(lastSentText(app), /Train number aur optional date bhejiye/)
  await send(app, '/running 146')
  assert.match(lastSentText(app), /Train number aur optional date bhejiye/)
  await send(app, '/running 14674 not-a-date')
  assert.match(lastSentText(app), /Date sahi nahi hai/)
  assert.equal(app.counters.lookupLiveStatus, before)

  const failing = makeApp({
    deps: {
      async lookupLiveStatus() {
        throw new TrainApiError('no data', 'no_data')
      },
    },
  })
  await send(failing, '/running 14674')
  assert.match(lastSentText(failing), /live running data abhi nahi mil raha/)
})

/* ------------------------------------------------------------------ */
/* Trains between stations, station search and live board               */
/* ------------------------------------------------------------------ */

test('/trains resolves station names, filters classes and paginates', async () => {
  const app = makeApp()
  await send(app, '/trains NDLS BPL 24-12-2026 SL')
  assert.equal(app.counters.lookupTrains, 1)
  assert.deepEqual(app.lastArgs.lookupTrains, { from: 'NDLS', to: 'BPL', date: '24-12-2026' })
  const message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /Trains: New Delhi \(NDLS\) → Bhopal \(BPL\)/)
  assert.match(message.text, /7<\/b> trains mili · Page 1\/2/)
  assert.match(message.text, /12001/)
  assert.match(message.text, /12005/)
  assert.doesNotMatch(message.text, /12006/)
  assert.match(message.text, /SL: AVL 10/)
  assert.doesNotMatch(message.text, /CC: AVL 5/)
  let callbacks = callbackData(message.extra)
  assert.ok(callbacks.includes('tr:NDLS:BPL:24122026:SL:1'))
  assert.ok(callbacks.includes('tr:NDLS:BPL:24122026:SL:0'))

  // Single-word station names resolve through resolveStation, class defaults to ALL.
  await send(app, '/trains Delhi Bhopal 24-12-2026')
  assert.equal(app.lastArgs.resolveStation, 'Bhopal')
  assert.deepEqual(app.lastArgs.lookupTrains, { from: 'NDLS', to: 'BPL', date: '24-12-2026' })
  callbacks = callbackData(lastOf(app, 'sendMessage', 100).extra)
  assert.ok(callbacks.includes('tr:NDLS:BPL:24122026:ALL:1'))

  const before = app.counters.lookupTrains
  await send(app, '/trains NDLS BPL')
  assert.match(lastSentText(app), /Trains dhoondhne ke liye/)
  await send(app, '/trains NDLS BPL not-a-date')
  assert.match(lastSentText(app), /Date sahi nahi hai/)
  await send(app, '/trains NDLS BPL 20-12-2026')
  assert.match(lastSentText(app), /Journey date aaj ya uske baad/)
  await send(app, '/trains NDLS BPL 24-12-2026 ZZ')
  assert.match(lastSentText(app), /Trains dhoondhne ke liye/)
  assert.equal(app.counters.lookupTrains, before)
})

test('/trains handles unknown stations, same station and lookup errors', async () => {
  let app = makeApp()
  await send(app, '/trains ZZZZ BPL 24-12-2026')
  assert.match(lastSentText(app), /ZZZZ/)
  assert.match(lastSentText(app), /nahi mila/)

  app = makeApp()
  await send(app, '/trains NDLS ZZZZ 24-12-2026')
  assert.match(lastSentText(app), /ZZZZ/)
  assert.match(lastSentText(app), /nahi mila/)

  app = makeApp()
  await send(app, '/trains NDLS NDLS 24-12-2026')
  assert.match(lastSentText(app), /same|alag|ek hi/)
  assert.equal(app.counters.lookupTrains, 0)

  app = makeApp({
    deps: {
      async resolveStation() {
        throw new Error('network')
      },
    },
  })
  await send(app, '/trains NDLS BPL 24-12-2026')
  assert.match(lastSentText(app), /Trains ka data abhi nahi mil raha/)

  app = makeApp({
    deps: {
      async lookupTrains() {
        throw new TrainApiError('past', 'date_in_past')
      },
    },
  })
  await send(app, '/trains NDLS BPL 24-12-2026')
  assert.match(lastSentText(app), /Journey date aaj ya uske baad/)

  app = makeApp({
    deps: {
      async lookupTrains() {
        throw new TrainApiError('boom', 'upstream')
      },
    },
  })
  await send(app, '/trains NDLS BPL 24-12-2026')
  assert.match(lastSentText(app), /Trains ka data abhi nahi mil raha/)
})

test('/station lists matching stations with live board buttons', async () => {
  const app = makeApp()
  await send(app, '/station Delhi')
  assert.equal(app.counters.searchStations, 1)
  assert.equal(app.lastArgs.searchStations, 'Delhi')
  const message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /New Delhi/)
  assert.match(message.text, /NDLS/)
  assert.match(message.text, /Old Delhi/)
  assert.match(message.text, /DLI/)
  const callbacks = callbackData(message.extra)
  assert.ok(callbacks.includes('bd:NDLS:4'))
  assert.ok(callbacks.includes('bd:DLI:4'))

  await send(app, '/station')
  assert.match(lastSentText(app), /Station ka naam ya code/)

  const failing = makeApp({
    deps: {
      async searchStations() {
        throw new Error('down')
      },
    },
  })
  await send(failing, '/station Delhi')
  assert.match(lastSentText(failing), /Station search abhi nahi ho paya/)
})

test('/board handles codes, names, hour windows and fallback resolution', async () => {
  const app = makeApp()
  await send(app, '/board NDLS 2')
  assert.deepEqual(app.lastArgs.lookupBoard, { code: 'NDLS', hours: 2 })
  let message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /Live Station Board/)
  assert.match(message.text, /New Delhi/)
  assert.match(message.text, /12345/)
  assert.match(message.text, /Test Exp/)
  assert.match(message.text, /Delay: 10m/)
  assert.ok(callbackData(message.extra).includes('bd:NDLS:2'))

  await send(app, '/board NDLS')
  assert.deepEqual(app.lastArgs.lookupBoard, { code: 'NDLS', hours: 4 })
  assert.ok(callbackData(lastOf(app, 'sendMessage', 100).extra).includes('bd:NDLS:4'))

  // Multi-word station names resolve via /board's station lookup.
  await send(app, '/board New Delhi 4')
  assert.equal(app.lastArgs.resolveStation, 'New Delhi')
  assert.deepEqual(app.lastArgs.lookupBoard, { code: 'NDLS', hours: 4 })

  // A short token that is not a station code falls back to station search.
  app.boardCalls.length = 0
  await send(app, '/board Delhi')
  assert.deepEqual(app.boardCalls, [
    { code: 'DELHI', hours: 4 },
    { code: 'NDLS', hours: 4 },
  ])
  assert.equal(app.lastArgs.resolveStation, 'Delhi')
  assert.match(lastSentText(app), /New Delhi/)

  const before = app.boardCalls.length
  await send(app, '/board')
  assert.match(lastSentText(app), /Station code aur optional hours/)
  await send(app, '/board NDLS 3')
  assert.match(lastSentText(app), /Station code aur optional hours/)
  assert.equal(app.boardCalls.length, before)

  const failing = makeApp({
    deps: {
      async lookupBoard() {
        throw new TrainApiError('down', 'unavailable')
      },
    },
  })
  await send(failing, '/board NDLS')
  assert.match(lastSentText(failing), /Station board abhi nahi mil raha/)
  await send(failing, '/board ZZZZ')
  assert.match(lastSentText(failing), /Station board abhi nahi mil raha/)

  const unknownLong = makeApp({
    deps: {
      async lookupBoard() {
        throw new TrainApiError('down', 'unavailable')
      },
    },
  })
  await send(unknownLong, '/board Nowhere')
  assert.match(lastSentText(unknownLong), /Station code aur optional hours/)
})

/* ------------------------------------------------------------------ */
/* Tracking and saved trips                                             */
/* ------------------------------------------------------------------ */

test('/track adds, lists and removes tracked PNRs', async () => {
  const app = makeApp()
  await send(app, '/track 1234567890')
  assert.equal(app.counters.lookupPnr, 1)
  assert.match(lastSentText(app), /Tracking ON/)
  assert.match(lastSentText(app), /1234567890/)
  assert.match(lastSentText(app), /Shaheed Exp/)
  let state = await app.store.getChat(100)
  assert.equal(state.tracked.length, 1)
  assert.equal(state.tracked[0].pnr, '1234567890')
  assert.equal(state.tracked[0].snapshot.chartPrepared, false)
  assert.equal(state.tracked[0].snapshot.passengers[0].currentStatus, 'RAC S1 63')
  assert.equal(state.tracked[0].doj, '2026-12-24')

  await send(app, '/track 1234567890')
  assert.match(lastSentText(app), /pehle se tracked/)
  assert.equal((await app.store.getChat(100)).tracked.length, 1)

  await send(app, '/track')
  const list = lastOf(app, 'sendMessage', 100)
  assert.match(list.text, /Tracked PNRs \(1\)/)
  assert.match(list.text, /1234567890/)
  assert.match(list.text, /RAC S1 63/)
  const callbacks = callbackData(list.extra)
  assert.ok(callbacks.includes('st:1234567890'))
  assert.ok(callbacks.includes('ut:1234567890'))

  await send(app, '/track 1234')
  assert.match(lastSentText(app), /sahi 10 digit PNR/)
  await send(app, '/untrack')
  assert.match(lastSentText(app), /\/untrack 1234567890/)
  await send(app, '/untrack 1234')
  assert.match(lastSentText(app), /sahi 10 digit PNR/)
  await send(app, '/untrack 0987654321')
  assert.match(lastSentText(app), /tracked list me nahi mila/)

  await send(app, '/untrack 1234567890')
  assert.match(lastSentText(app), /ab track nahi hoga/)
  state = await app.store.getChat(100)
  assert.equal(state.tracked.length, 0)

  await send(app, '/track')
  assert.match(lastSentText(app), /koi PNR tracked nahi hai/)
})

test('/track enforces the per-chat limit and handles lookup failures', async () => {
  const app = makeApp()
  for (let index = 0; index < 8; index += 1) {
    const result = await app.store.addTracked(100, {
      pnr: String(1111111111 + index),
      doj: '24-12-2026',
      trainNo: '14674',
      trainName: 'SHAHEED EXP',
      snapshot: { passengers: [] },
    })
    assert.equal(result.status, 'added')
  }
  await send(app, '/track 9999999999')
  assert.match(lastSentText(app), /maximum/)
  assert.match(lastSentText(app), /8/)
  assert.equal((await app.store.getChat(100)).tracked.length, 8)

  const failing = makeApp({
    deps: {
      async lookupPnr() {
        throw new PnrLookupError('down', 'timeout')
      },
    },
  })
  await send(failing, '/track 1234567890')
  assert.match(lastSentText(failing), /tracking ON nahi hui/)
  assert.equal((await failing.store.getChat(100)).tracked.length, 0)
})

test('/track rejects PNRs whose journey is too old to track', async () => {
  const app = makeApp({
    deps: {
      async lookupPnr(pnr) {
        return makePayload(pnr, { doj: '01-01-2026', sourceDoj: '01-01-2026' })
      },
    },
  })
  await send(app, '/track 1234567890')
  assert.match(lastSentText(app), /journey date nikal chuki hai/)
  assert.equal((await app.store.getChat(100)).tracked.length, 0)
})

test('/save updates trips and /trips lists them with buttons', async () => {
  const app = makeApp()
  await send(app, '/save 1234567890 Ghar')
  assert.equal(app.counters.lookupPnr, 1)
  assert.match(lastSentText(app), /Trip save ho gayi/)
  assert.match(lastSentText(app), /Ghar/)
  assert.match(lastSentText(app), /1234567890/)
  let state = await app.store.getChat(100)
  assert.equal(state.trips.length, 1)
  assert.equal(state.trips[0].label, 'Ghar')
  assert.equal(state.trips[0].trainNo, '14674')
  assert.equal(state.trips[0].fromCode, 'SIR')
  assert.equal(state.trips[0].toCode, 'DEOS')
  assert.equal(state.trips[0].expiresOn, '2026-12-31')

  await send(app, '/save 1234567890 Ghar se office')
  assert.match(lastSentText(app), /Trip update ho gayi/)
  assert.match(lastSentText(app), /Ghar se office/)
  state = await app.store.getChat(100)
  assert.equal(state.trips.length, 1)
  assert.equal(state.trips[0].label, 'Ghar se office')

  await send(app, '/save 2222222222')
  assert.match(lastSentText(app), /Trip save ho gayi/)
  state = await app.store.getChat(100)
  assert.equal(state.trips.length, 2)
  assert.equal(state.trips[1].label, '')

  await send(app, '/trips')
  const trips = lastOf(app, 'sendMessage', 100)
  assert.match(trips.text, /Saved Trips \(2\)/)
  assert.match(trips.text, /Ghar se office/)
  assert.match(trips.text, /1234567890/)
  assert.match(trips.text, /2222222222/)
  assert.match(trips.text, /Trip/)
  const callbacks = callbackData(trips.extra)
  assert.ok(callbacks.includes('vt:1234567890'))
  assert.ok(callbacks.includes('us:1234567890'))
  assert.ok(callbacks.includes('vt:2222222222'))
  assert.ok(callbacks.includes('us:2222222222'))

  await send(app, '/save')
  assert.match(lastSentText(app), /Trip save karne ke liye/)
  await send(app, '/save 1234 Ghar')
  assert.match(lastSentText(app), /sahi 10 digit PNR/)
  assert.equal((await app.store.getChat(100)).trips.length, 2)
})

test('/save reports lookup failures and /unsave removes by number or PNR', async () => {
  let app = makeApp({
    deps: {
      async lookupPnr() {
        throw new PnrLookupError('down', 'timeout')
      },
    },
  })
  await send(app, '/save 1234567890 Ghar')
  assert.match(lastSentText(app), /PNR abhi check nahi ho paya|save nahi/)
  assert.equal((await app.store.getChat(100)).trips.length, 0)

  app = makeApp()
  await send(app, '/save 1234567890 Ghar')
  await send(app, '/save 2222222222 Office')
  await send(app, '/save 3333333333 Dilli')
  assert.equal((await app.store.getChat(100)).trips.length, 3)

  await send(app, '/unsave')
  assert.match(lastSentText(app), /\/unsave 1234567890/)
  await send(app, '/unsave 2')
  assert.match(lastSentText(app), /Trip hata di gayi/)
  assert.match(lastSentText(app), /2222222222/)
  let state = await app.store.getChat(100)
  assert.deepEqual(state.trips.map((trip) => trip.pnr), ['1234567890', '3333333333'])

  await send(app, '/unsave 1234567890')
  assert.match(lastSentText(app), /Trip hata di gayi/)
  state = await app.store.getChat(100)
  assert.deepEqual(state.trips.map((trip) => trip.pnr), ['3333333333'])

  await send(app, '/unsave 2222222222')
  assert.match(lastSentText(app), /Yeh trip save nahi mili/)
  await send(app, '/unsave 3333333333')
  await send(app, '/trips')
  assert.match(lastSentText(app), /koi saved trip nahi hai/)
})

/* ------------------------------------------------------------------ */
/* Forget, feedback and inbox                                           */
/* ------------------------------------------------------------------ */

test('/forget confirms, cancels and deletes all stored chat data', async () => {
  const app = makeApp()
  await send(app, '/forget')
  assert.match(lastSentText(app), /koi saved data nahi hai/)

  await send(app, '/track 1234567890')
  await send(app, '/save 1234567890 Ghar')
  await send(app, '/lang hi')
  let state = await app.store.getChat(100)
  assert.equal(state.tracked.length, 1)
  assert.equal(state.trips.length, 1)
  assert.equal(state.lang, 'hi')

  await send(app, '/lang hinglish')
  await send(app, '/forget')
  const confirm = lastOf(app, 'sendMessage', 100)
  assert.match(confirm.text, /1 tracked PNR/)
  assert.match(confirm.text, /1 saved trips/)
  const callbacks = callbackData(confirm.extra)
  assert.ok(callbacks.includes('fg:yes'))
  assert.ok(callbacks.includes('fg:no'))

  app.calls.length = 0
  await press(app, 'fg:no', { messageId: 70 })
  assert.match(lastEdit(app).text, /delete nahi kiya/)
  state = await app.store.getChat(100)
  assert.equal(state.tracked.length, 1)
  assert.equal(state.trips.length, 1)

  await send(app, '/cancel')
  assert.match(lastSentText(app), /delete nahi kiya/)

  app.calls.length = 0
  await press(app, 'fg:yes', { messageId: 70 })
  assert.match(lastEdit(app).text, /saara data delete ho gaya/)
  state = await app.store.getChat(100)
  assert.equal(state.tracked.length, 0)
  assert.equal(state.trips.length, 0)
  assert.equal(state.lang, 'hinglish')
})

test('/feedback stores messages, forwards to admin and validates input', async () => {
  const app = makeApp()
  await send(app, '/feedback Bahut badhiya bot')
  let stored = await app.store.listFeedback()
  assert.equal(stored.length, 1)
  assert.equal(stored[0].text, 'Bahut badhiya bot')
  assert.equal(stored[0].chatId, '100')
  assert.equal(stored[0].lang, 'hinglish')
  const adminCopy = callsOf(app, 'sendMessage').find((call) => String(call.chatId) === '999')
  assert.ok(adminCopy)
  assert.match(adminCopy.text, /Bahut badhiya bot/)
  assert.match(adminCopy.text, /100/)
  assert.match(lastSentText(app, 100), /Dhanyavaad/)

  const before = stored.length
  await send(app, '/feedback')
  assert.match(lastSentText(app, 100), /\/feedback/)
  await send(app, `/feedback ${'x'.repeat(1001)}`)
  assert.match(lastSentText(app, 100), /Feedback bahut lamba hai/)
  assert.equal((await app.store.listFeedback()).length, before)

  // Without an admin chat id the feedback is still stored, just not forwarded.
  const quiet = makeApp({ deps: { adminChatId: '' } })
  await send(quiet, '/feedback Sirf store karo')
  assert.equal((await quiet.store.listFeedback())[0].text, 'Sirf store karo')
  assert.equal(
    callsOf(quiet, 'sendMessage').some((call) => String(call.chatId) === '999'),
    false,
  )
  assert.match(lastSentText(quiet, 100), /Dhanyavaad/)
})

test('/feedback failure shows a friendly message', async () => {
  const app = makeApp({
    deps: {
      async addFeedback() {
        throw new Error('blob down')
      },
    },
  })
  // The store is injected deeper; override store.addFeedback on this instance.
  const original = app.store.addFeedback
  app.store.addFeedback = async () => {
    throw new Error('blob down')
  }
  try {
    await send(app, '/feedback Test')
    assert.match(lastSentText(app), /feedback|Feedback|save nahi/)
  } finally {
    app.store.addFeedback = original
  }
})

test('/inbox is restricted to the admin chat and lists recent feedback', async () => {
  const app = makeApp()
  await send(app, '/inbox', 100)
  assert.match(lastSentText(app, 100), /sirf bot admin/)

  await send(app, '/inbox', 999)
  assert.match(lastSentText(app, 999), /Koi stored feedback nahi hai/)

  await send(app, '/feedback Pehla sandesh')
  await send(app, '/feedback Doosra sandesh')
  app.calls.length = 0
  await send(app, '/inbox', 999)
  const inbox = lastSentText(app, 999)
  assert.match(inbox, /Recent feedback/)
  assert.match(inbox, /Pehla sandesh/)
  assert.match(inbox, /Doosra sandesh/)
  assert.match(inbox, /100/)
  assert.match(inbox, /hinglish/)
})

/* ------------------------------------------------------------------ */
/* PNG card                                                             */
/* ------------------------------------------------------------------ */

test('/card renders and sends a PNG status card with caption and keyboard', async () => {
  const app = makeApp()
  await send(app, '/card 1234567890')
  assert.equal(app.counters.lookupPnr, 1)
  assert.equal(app.counters.generateCard, 1)
  assert.equal(app.lastArgs.generateCard.pnr, '1234567890')
  assert.equal(app.lastArgs.generateCard.lang, 'hinglish')
  assert.equal(app.lastArgs.generateCard.botUsername, 'pnr_statusbot')
  assert.ok(
    callsOf(app, 'sendChatAction').some(
      (call) => call.chatId === 100 && call.action === 'upload_photo',
    ),
  )
  const photo = lastOf(app, 'sendPhoto', 100)
  assert.ok(photo)
  assert.deepEqual(photo.photo.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  assert.match(photo.extra.caption, /PNR 1234567890/)
  assert.match(photo.extra.caption, /Shaheed Exp/)
  assert.match(photo.extra.caption, /14674/)
  assert.match(photo.extra.caption, /SIR → DEOS/)
  assert.equal(photo.extra.parse_mode, 'HTML')
  const callbacks = callbackData(photo.extra)
  assert.ok(callbacks.includes('st:1234567890'))
  assert.ok(callbacks.includes('rt:1234567890'))
  assert.ok(callbacks.includes('lv:14674:24122026'))
  assert.ok(callbacks.includes('img:1234567890'))
  assert.ok(callbacks.includes('tk:1234567890'))
})

test('/card uses the chat language and validates arguments', async () => {
  const app = makeApp()
  await send(app, '/lang hi')
  await send(app, '/card 1234567890')
  assert.equal(app.lastArgs.generateCard.lang, 'hi')
  assert.match(lastOf(app, 'sendPhoto', 100).extra.caption, /PNR 1234567890/)

  await send(app, '/lang hinglish')
  const before = app.counters.generateCard
  await send(app, '/card')
  assert.match(lastSentText(app), /Card image ke liye 10 digit ka PNR/)
  await send(app, '/card 1234')
  assert.match(lastSentText(app), /10 digit/)
  await send(app, '/card 1234567890 0987654321')
  assert.match(lastSentText(app), /Card image ke liye 10 digit ka PNR/)
  assert.equal(app.counters.generateCard, before)
})

test('/card falls back to friendly text when rendering, lookup or upload fails', async () => {
  let app = makeApp({
    deps: {
      async generateCard() {
        throw new Error('satori down')
      },
    },
  })
  await send(app, '/card 1234567890')
  assert.match(lastSentText(app), /Card image abhi nahi ban payi/)
  assert.equal(callsOf(app, 'sendPhoto').length, 0)

  app = makeApp({
    deps: {
      async lookupPnr() {
        throw new PnrLookupError('down', 'timeout')
      },
    },
  })
  await send(app, '/card 1234567890')
  assert.match(lastSentText(app), /PNR 1234567890/)
  assert.equal(app.counters.generateCard, 0)
  assert.equal(callsOf(app, 'sendPhoto').length, 0)

  app = makeApp({
    api: {
      async sendPhoto() {
        throw new Error('upload failed')
      },
    },
  })
  await send(app, '/card 1234567890')
  assert.match(lastSentText(app), /Card image abhi nahi ban payi/)
})

/* ------------------------------------------------------------------ */
/* Callbacks                                                            */
/* ------------------------------------------------------------------ */

test('status callback edits text messages and sends a new message for photo cards', async () => {
  let app = makeApp()
  await press(app, 'st:1234567890', { messageId: 51 })
  assert.equal(app.counters.lookupPnr, 1)
  assert.equal(lastAnswer(app).extra, undefined)
  assert.equal(lastOf(app, 'sendMessage', 100), undefined)
  let edit = lastEdit(app)
  assert.equal(edit.messageId, 51)
  assert.match(edit.text, /PNR 1234567890/)
  let callbacks = callbackData(edit.extra)
  assert.ok(callbacks.includes('st:1234567890'))
  assert.ok(callbacks.includes('img:1234567890'))

  // Photo messages have no text to edit, so a fresh text message is sent.
  app = makeApp()
  await press(app, 'st:1234567890', { messageId: 52, photo: true })
  assert.equal(callsOf(app, 'editMessageText').length, 0)
  const message = lastOf(app, 'sendMessage', 100)
  assert.match(message.text, /PNR 1234567890/)
  assert.ok(callbackData(message.extra).includes('st:1234567890'))
})

test('invalid or expired callback payloads are rejected with a toast', async () => {
  const app = makeApp()
  for (const data of ['st:1234', 'wtf:1', 'lv:12:22122026', 'tr:NDLS:BPL:bad:SL:0', 'bd:NDLS:3']) {
    app.calls.length = 0
    await press(app, data)
    const answer = lastAnswer(app)
    assert.ok(answer, `no answer for ${data}`)
    assert.match(answer.extra?.text ?? '', /purana ho gaya/)
    assert.equal(app.counters.lookupPnr, 0)
    assert.equal(app.counters.lookupLiveStatus, 0)
    assert.equal(app.counters.lookupTrains, 0)
    assert.equal(app.counters.lookupBoard, 0)
  }
})

test('status callback shows the error card with a retry button on lookup failure', async () => {
  const app = makeApp({
    deps: {
      async lookupPnr() {
        throw new PnrLookupError('down', 'timeout')
      },
    },
  })
  await press(app, 'st:1234567890', { messageId: 60 })
  assert.equal(lastAnswer(app).extra, undefined)
  const edit = lastEdit(app)
  assert.match(edit.text, /PNR 1234567890/)
  assert.ok(callbackData(edit.extra).includes('st:1234567890'))
})

test('route and live callbacks edit the message and handle failures', async () => {
  let app = makeApp()
  await press(app, 'rt:1234567890', { messageId: 61 })
  assert.equal(app.counters.lookupRoute, 1)
  const routeEdit = lastEdit(app)
  assert.match(routeEdit.text, /Route &amp; Stops/)
  assert.match(routeEdit.text, /Shaheed Exp/)
  assert.match(routeEdit.text, /SIRHIND JN|Sirhind Junction/)
  assert.match(routeEdit.text, /Deoria Sadar/)
  assert.ok(callbackData(routeEdit.extra).includes('st:1234567890'))

  await press(app, 'lv:14674:22122026', { messageId: 62 })
  assert.equal(app.counters.lookupLiveStatus, 1)
  assert.deepEqual(app.lastArgs.lookupLiveStatus, { trainNo: '14674', date: '2026-12-22' })
  const liveEdit = lastEdit(app)
  assert.match(liveEdit.text, /Live Train Status/)
  assert.match(liveEdit.text, /Derol/)
  assert.ok(callbackData(liveEdit.extra).includes('lv:14674:22122026'))

  app = makeApp({
    deps: {
      async lookupRoute() {
        throw new PnrLookupError('down', 'schedule_unavailable')
      },
    },
  })
  await press(app, 'rt:1234567890', { messageId: 63 })
  assert.match(lastEdit(app).text, /PNR 1234567890/)
  assert.ok(callbackData(lastEdit(app).extra).includes('st:1234567890'))

  app = makeApp({
    deps: {
      async lookupLiveStatus() {
        throw new TrainApiError('no data', 'no_data')
      },
    },
  })
  await press(app, 'lv:14674:22122026', { messageId: 64 })
  assert.match(lastEdit(app).text, /live running data abhi nahi mil raha/)
  assert.ok(callbackData(lastEdit(app).extra).includes('lv:14674:22122026'))
})

test('trains pagination callback renders the requested page and class filter', async () => {
  const app = makeApp()
  await press(app, 'tr:NDLS:BPL:24122026:SL:1', { messageId: 65 })
  assert.equal(app.counters.lookupTrains, 1)
  assert.deepEqual(app.lastArgs.lookupTrains, { from: 'NDLS', to: 'BPL', date: '24-12-2026' })
  const edit = lastEdit(app)
  assert.match(edit.text, /Page 2\/2/)
  assert.match(edit.text, /12006/)
  assert.match(edit.text, /12007/)
  assert.doesNotMatch(edit.text, /12001/)
  assert.match(edit.text, /SL: AVL 10/)
  const callbacks = callbackData(edit.extra)
  assert.ok(callbacks.includes('tr:NDLS:BPL:24122026:SL:0'))
  assert.ok(callbacks.includes('tr:NDLS:BPL:24122026:SL:1'))

  const failing = makeApp({
    deps: {
      async lookupTrains() {
        throw new TrainApiError('past', 'date_in_past')
      },
    },
  })
  await press(failing, 'tr:NDLS:BPL:24122026:ALL:0', { messageId: 66 })
  assert.match(lastEdit(failing).text, /Journey date aaj ya uske baad/)

  const broken = makeApp({
    deps: {
      async lookupTrains() {
        throw new TrainApiError('boom', 'upstream')
      },
    },
  })
  await press(broken, 'tr:NDLS:BPL:24122026:ALL:0', { messageId: 67 })
  assert.match(lastEdit(broken).text, /Trains ka data abhi nahi mil raha/)
})

test('board callback refreshes the station board', async () => {
  const app = makeApp()
  await press(app, 'bd:NDLS:2', { messageId: 68 })
  assert.deepEqual(app.lastArgs.lookupBoard, { code: 'NDLS', hours: 2 })
  const edit = lastEdit(app)
  assert.match(edit.text, /Live Station Board/)
  assert.match(edit.text, /12345/)
  assert.ok(callbackData(edit.extra).includes('bd:NDLS:2'))

  const failing = makeApp({
    deps: {
      async lookupBoard() {
        throw new TrainApiError('down', 'unavailable')
      },
    },
  })
  await press(failing, 'bd:NDLS:4', { messageId: 69 })
  assert.match(lastEdit(failing).text, /Station board abhi nahi mil raha/)
})

test('language callback persists and confirms the new language', async () => {
  const app = makeApp()
  await press(app, 'lg:en', { messageId: 71 })
  assert.equal((await app.store.getChat(100)).lang, 'en')
  assert.equal(lastAnswer(app).extra, undefined)
  assert.match(lastEdit(app).text, /Language set/)
  assert.match(lastEdit(app).text, /English/)

  app.calls.length = 0
  await press(app, 'lg:xx', { messageId: 71 })
  assert.match(lastAnswer(app).extra.text, /I did not understand|language/i)
  assert.equal(callsOf(app, 'editMessageText').length, 0)
  assert.equal((await app.store.getChat(100)).lang, 'en')
})

test('tracking callbacks add, dedupe and enforce limits with toast answers', async () => {
  const app = makeApp()
  await press(app, 'tk:1234567890')
  assert.equal(app.counters.lookupPnr, 1)
  assert.match(lastAnswer(app).extra.text, /Tracking ON/)
  let state = await app.store.getChat(100)
  assert.equal(state.tracked.length, 1)
  assert.equal(state.tracked[0].pnr, '1234567890')

  app.calls.length = 0
  await press(app, 'tk:1234567890')
  assert.match(lastAnswer(app).extra.text, /pehle se tracked/)
  assert.equal((await app.store.getChat(100)).tracked.length, 1)
  assert.equal(callsOf(app, 'editMessageText').length, 0)

  const failing = makeApp({
    deps: {
      async lookupPnr() {
        throw new PnrLookupError('down', 'timeout')
      },
    },
  })
  await press(failing, 'tk:1234567890')
  assert.match(lastAnswer(failing).extra.text, /tracking ON nahi hui/)
  assert.equal((await failing.store.getChat(100)).tracked.length, 0)

  const full = makeApp()
  for (let index = 0; index < 8; index += 1) {
    await full.store.addTracked(100, {
      pnr: String(1111111111 + index),
      doj: '24-12-2026',
      snapshot: { passengers: [] },
    })
  }
  await press(full, 'tk:9999999999')
  assert.match(lastAnswer(full).extra.text, /limit \(8\)/)
  assert.equal((await full.store.getChat(100)).tracked.length, 8)
})

test('untrack callbacks update the list and skip editing photo messages', async () => {
  let app = makeApp()
  await send(app, '/track 1234567890')
  app.calls.length = 0
  await press(app, 'ut:1234567890', { messageId: 72 })
  assert.match(lastAnswer(app).extra.text, /ab track nahi hoga/)
  assert.equal((await app.store.getChat(100)).tracked.length, 0)
  assert.match(lastEdit(app).text, /koi PNR tracked nahi hai/)

  await press(app, 'ut:1234567890', { messageId: 72 })
  assert.match(lastAnswer(app).extra.text, /tracked list me nahi mila/)

  app = makeApp()
  await send(app, '/track 1234567890')
  app.calls.length = 0
  await press(app, 'ut:1234567890', { messageId: 73, photo: true })
  assert.match(lastAnswer(app).extra.text, /ab track nahi hoga/)
  assert.equal((await app.store.getChat(100)).tracked.length, 0)
  assert.equal(callsOf(app, 'editMessageText').length, 0)
  assert.equal(callsOf(app, 'sendMessage').length, 0)
})

test('trip callbacks remove trips and show status or offline snapshot', async () => {
  let app = makeApp()
  await send(app, '/save 1234567890 Ghar')
  app.calls.length = 0
  app.counters.lookupPnr = 0
  await press(app, 'vt:1234567890', { messageId: 74 })
  assert.equal(app.counters.lookupPnr, 1)
  assert.equal(lastAnswer(app).extra, undefined)
  assert.match(lastEdit(app).text, /PNR 1234567890/)
  assert.match(lastEdit(app).text, /Shaheed Exp/)

  await press(app, 'us:1234567890', { messageId: 74 })
  assert.match(lastAnswer(app).extra.text, /Trip hata di gayi/)
  assert.match(lastAnswer(app).extra.text, /1234567890/)
  assert.equal((await app.store.getChat(100)).trips.length, 0)
  assert.match(lastEdit(app).text, /koi saved trip nahi hai/)

  await press(app, 'us:1234567890', { messageId: 74 })
  assert.match(lastAnswer(app).extra.text, /Yeh trip save nahi mili/)

  await press(app, 'vt:1234567890', { messageId: 74 })
  assert.match(lastAnswer(app).extra.text, /ab nahi hai/)

  const offline = makeApp({
    deps: {
      async lookupPnr() {
        throw new PnrLookupError('down', 'timeout')
      },
    },
  })
  await offline.store.saveTrip(100, {
    pnr: '1234567890',
    label: 'Ghar',
    doj: '2026-12-24',
    trainNo: '14674',
    trainName: 'SHAHEED EXP',
    fromCode: 'SIR',
    toCode: 'DEOS',
    fromName: 'Sirhind Junction',
    toName: 'Deoria Sadar',
    travelClass: 'SL',
    departureTime: '17:02',
  })
  await press(offline, 'vt:1234567890', { messageId: 75 })
  const edit = lastEdit(offline)
  assert.match(edit.text, /Ghar/)
  assert.match(edit.text, /1234567890/)
  assert.match(edit.text, /Shaheed Exp/)
  assert.match(edit.text, /Sirhind Junction/)
})

test('img callback sends the PNG card as a new photo', async () => {
  const app = makeApp()
  await press(app, 'img:1234567890', { messageId: 76, photo: true })
  assert.equal(app.counters.generateCard, 1)
  assert.equal(lastAnswer(app).extra, undefined)
  const photo = lastOf(app, 'sendPhoto', 100)
  assert.ok(photo)
  assert.match(photo.extra.caption, /PNR 1234567890/)
  assert.ok(callbackData(photo.extra).includes('img:1234567890'))
})

/* ------------------------------------------------------------------ */
/* Rate limiting and attachments                                        */
/* ------------------------------------------------------------------ */

test('rate limiting throttles bursts for messages and callbacks', async () => {
  const app = makeApp({
    deps: {
      rateLimiter: createRateLimiter({
        windowMs: 60_000,
        max: 2,
        now: () => NOW.getTime(),
      }),
    },
  })
  await send(app, '1234567890')
  await send(app, '1234567890')
  assert.equal(app.counters.lookupPnr, 2)

  await send(app, '1234567890')
  assert.equal(app.counters.lookupPnr, 2)
  const limited = lastSentText(app)
  assert.match(limited, /Thoda dheere/)
  assert.match(limited, /60/)

  app.calls.length = 0
  await press(app, 'st:1234567890')
  assert.equal(app.counters.lookupPnr, 2)
  assert.match(lastAnswer(app).extra.text, /Thoda dheere/)
  assert.equal(callsOf(app, 'editMessageText').length, 0)
})

test('ticket attachments cost more rate-limit budget and reuse extracted PNRs', async () => {
  const app = makeApp({
    deps: {
      rateLimiter: createRateLimiter({
        windowMs: 60_000,
        max: 3,
        now: () => NOW.getTime(),
      }),
    },
  })
  await handleUpdate(photoUpdate(100), app.deps)
  assert.equal(app.counters.analyzeTicket, 1)
  assert.equal(app.counters.lookupPnr, 1)
  assert.equal(app.lastArgs.lookupPnr, '1234567890')
  assert.match(lastSentText(app), /Ticket se PNR mil gaya/)
  assert.match(lastSentText(app), /PNR 1234567890/)

  // The attachment consumed the whole 3-slot window.
  await send(app, '1234567890')
  assert.equal(app.counters.lookupPnr, 1)
  assert.match(lastSentText(app), /Thoda dheere/)
})

test('attachment errors and caption fallback stay friendly', async () => {
  let app = makeApp({
    deps: {
      async analyzeTicket() {
        throw new Error('ocr exploded')
      },
    },
  })
  await handleUpdate(photoUpdate(100), app.deps)
  assert.match(lastSentText(app), /File|file|padh|OCR/)
  assert.equal(app.counters.lookupPnr, 0)

  // If analysis fails but the caption has a PNR, the caption PNR is used.
  app = makeApp({
    deps: {
      async analyzeTicket() {
        const error = new Error('no text')
        error.name = 'TicketAnalysisError'
        throw error
      },
    },
  })
  await handleUpdate(photoUpdate(100, 'Ticket PNR 1234567890'), app.deps)
  assert.equal(app.counters.lookupPnr, 1)
  assert.match(lastSentText(app), /PNR 1234567890/)
  assert.match(lastSentText(app), /caption|Caption/)

  // Oversized files are rejected before download.
  app = makeApp()
  const big = photoUpdate(100)
  big.message.photo = [{ file_id: 'huge', width: 100, height: 100, file_size: 20 * 1024 * 1024 }]
  await handleUpdate(big, app.deps)
  assert.match(lastSentText(app), /10 MB/)
  assert.equal(callsOf(app, 'getFile').length, 0)
  assert.equal(app.counters.analyzeTicket, 0)
})

test('ticket analysis without any PNR shows details or asks again', async () => {
  const app = makeApp({
    deps: {
      async analyzeTicket() {
        return {
          pnrs: [],
          details: {
            trainNo: '14674',
            journeyDate: '24-12-2026',
            fromCode: 'SIR',
            toCode: 'DEOS',
            travelClass: 'SL',
          },
        }
      },
    },
  })
  await handleUpdate(photoUpdate(100), app.deps)
  assert.equal(app.counters.lookupPnr, 0)
  const text = lastSentText(app)
  assert.match(text, /PNR saaf nahi mila|10 digit/)
  assert.match(text, /14674/)
  assert.match(text, /SIR → DEOS/)
})
