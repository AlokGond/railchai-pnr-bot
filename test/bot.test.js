import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import webhookHandler from '../api/telegram.js'
import {
  PnrLookupError,
  fetchPnr,
  fetchSchedule,
  flattenSchedule,
  isValidPnr,
  parsePnrResponse,
  selectRouteStops,
} from '../lib/confirmtkt.js'
import {
  formatPnrStatus,
  formatRoute,
  escapeHtml,
} from '../lib/format.js'
import { HELP_TEXT, WELCOME_TEXT, errorText, handleUpdate } from '../lib/handler.js'
import { TelegramApiError, createTelegramApi } from '../lib/telegram.js'
import { MAX_TICKET_FILE_BYTES, TicketAnalysisError } from '../lib/ticket.js'

const FIXED_NOW = new Date('2026-12-22T12:00:00Z') // 5:30 pm IST
const TEST_PNR = '1234567890'

const payload = {
  pnr: TEST_PNR,
  trainNo: 14674,
  trainName: 'SHAHEED EXP',
  doj: '22-12-2026',
  sourceDoj: '22-12-2026',
  destinationDoj: '23-12-2026',
  from: 'SIR',
  to: 'DEOS',
  boardingPoint: 'SIR',
  boardingStationName: 'Sirhind Junction',
  sourceName: 'Sirhind',
  destinationName: 'Deoria',
  reservationUpto: 'DEOS',
  reservationUptoName: 'Deoria Sadar',
  departureTime: '17:02',
  arrivalTime: '13:15',
  class: 'SL',
  quota: 'GN',
  expectedPlatformNo: '2',
  chartPrepared: true,
  trainCancelledFlag: false,
  bookingFare: '505',
  passengerStatus: [
    {
      number: 1,
      coach: 'S1',
      berth: 63,
      bookingStatus: 'GNWL  86',
      currentStatus: 'RAC S1 63',
      currentCoachId: 'S1',
      currentBerthNo: '63',
    },
  ],
}

const flatStops = [
  { StationCode: 'ASR', StationName: 'Amritsar Jn', ArrivalTime: '', DepartureTime: '13:05', Day: 1, ExpectedPlatformNo: '5', main: true, distance: 0 },
  { StationCode: 'MOW', StationName: 'Mananwala', ArrivalTime: '13:12', DepartureTime: '13:12', Day: 1, main: false, distance: 10 },
  { StationCode: 'SIR', StationName: 'Sirhind Jn', ArrivalTime: '16:55', DepartureTime: '17:02', Day: 1, ExpectedPlatformNo: '2', main: true, distance: 200 },
  { StationCode: 'RPJ', StationName: 'Rajpura Jn', ArrivalTime: '17:30', DepartureTime: '17:32', Day: 1, ExpectedPlatformNo: '2', main: true, distance: 230 },
  { StationCode: 'UMB', StationName: 'Ambala Cant Jn', ArrivalTime: '18:10', DepartureTime: '18:15', Day: 1, ExpectedPlatformNo: '4', main: true, distance: 300 },
  { StationCode: 'DEOS', StationName: 'Deoria Sadar', ArrivalTime: '13:15', DepartureTime: '13:17', Day: 2, ExpectedPlatformNo: '3', main: true, distance: 1100 },
  { StationCode: 'GKP', StationName: 'Gorakhpur Jn', ArrivalTime: '14:10', DepartureTime: '14:20', Day: 2, ExpectedPlatformNo: '1', main: true, distance: 1150 },
].map((stop) => ({ ...stop }))

function makeFakeApi(overrides = {}) {
  const calls = []
  const api = {
    sendMessage: async (...args) => calls.push(['sendMessage', ...args]),
    editMessageText: async (...args) => calls.push(['editMessageText', ...args]),
    answerCallbackQuery: async (...args) => calls.push(['answerCallbackQuery', ...args]),
    sendChatAction: async (...args) => calls.push(['sendChatAction', ...args]),
    ...overrides,
  }
  return { api, calls }
}

function makeDeps(overrides = {}) {
  const { api, calls } = makeFakeApi(overrides.api)
  const deps = {
    api,
    lookupPnr: async () => structuredClone(payload),
    lookupRoute: async () => structuredClone(flatStops),
    now: () => new Date(FIXED_NOW),
    ...overrides,
  }
  if (overrides.api) deps.api = api
  return { deps, calls, api }
}

/* ------------------------------------------------------------------ */
/* Endpoint helpers                                                     */
/* ------------------------------------------------------------------ */

test('isValidPnr accepts only 10 digit strings', () => {
  assert.equal(isValidPnr(TEST_PNR), true)
  assert.equal(isValidPnr('0000000000'), true)
  assert.equal(isValidPnr('12345'), false)
  assert.equal(isValidPnr('12345678901'), false)
  assert.equal(isValidPnr('12345abcde'), false)
  assert.equal(isValidPnr(1234567890), false)
})

test('parsePnrResponse normalizes train number and pnr', () => {
  const parsed = parsePnrResponse({ data: { pnrResponse: payload } }, TEST_PNR)
  assert.equal(parsed.trainNo, '14674')
  assert.equal(parsed.pnr, TEST_PNR)
})

test('parsePnrResponse classifies flushed, invalid and empty responses', () => {
  assert.throws(
    () =>
      parsePnrResponse({
        data: { pnrResponse: { pnr: null, error: 'Flushed PNR /PNR not yet generated', errorCode: 201 } },
      }),
    (error) => error instanceof PnrLookupError && error.code === 'flushed',
  )
  assert.throws(
    () =>
      parsePnrResponse({
        data: { pnrResponse: { pnr: null, error: 'Invalid PNR number' } },
      }),
    (error) => error instanceof PnrLookupError && error.code === 'invalid',
  )
  assert.throws(
    () => parsePnrResponse({}),
    (error) => error instanceof PnrLookupError && error.code === 'no_payload',
  )
})

test('fetchPnr calls the ConfirmTkt web endpoint with the expected request', async () => {
  let seenUrl = ''
  let seenInit = null
  const fakeFetch = async (url, init) => {
    seenUrl = url
    seenInit = init
    return new Response(JSON.stringify({ data: { pnrResponse: payload } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  const result = await fetchPnr(TEST_PNR, { fetchImpl: fakeFetch })
  assert.equal(result.trainNo, '14674')
  assert.match(seenUrl, /cttrainsapi\.confirmtkt\.com\/api\/v2\/ctpro\/mweb\/1234567890\?/)
  assert.equal(seenInit.method, 'POST')
  assert.equal(seenInit.headers.apikey, 'ct-web!2$')
  assert.equal(seenInit.headers.clientid, 'ct-web')
  assert.deepEqual(JSON.parse(seenInit.body), {
    proPlanName: 'CP1',
    emailId: '',
    tempToken: '',
  })
})

test('fetchPnr maps timeout, rate limit and server failures to codes', async () => {
  const timeoutFetch = async () => {
    const error = new Error('aborted')
    error.name = 'TimeoutError'
    throw error
  }
  await assert.rejects(
    fetchPnr(TEST_PNR, { fetchImpl: timeoutFetch }),
    (error) => error.code === 'timeout',
  )
  await assert.rejects(
    fetchPnr(TEST_PNR, { fetchImpl: async () => new Response('slow down', { status: 429 }) }),
    (error) => error.code === 'rate_limited',
  )
  await assert.rejects(
    fetchPnr(TEST_PNR, { fetchImpl: async () => new Response('down', { status: 503 }) }),
    (error) => error.code === 'upstream',
  )
  await assert.rejects(
    fetchPnr('123', { fetchImpl: async () => new Response('{}') }),
    (error) => error.code === 'invalid',
  )
})

test('flattenSchedule sorts by distance, dedupes and marks main stops', () => {
  const flat = flattenSchedule([
    {
      StationCode: 'B',
      StationName: 'B Station',
      Distance: '100',
      intermediateStations: [{ StationCode: 'A', StationName: 'A Station', Distance: '10' }],
    },
    { StationCode: 'B', StationName: 'B duplicate', Distance: '100' },
  ])
  assert.deepEqual(
    flat.map((stop) => [stop.StationCode, stop.main]),
    [
      ['A', false],
      ['B', true],
    ],
  )
})

test('fetchSchedule requests the date in YYYY-MM-DD and returns flattened stops', async () => {
  let seenUrl = ''
  const fakeFetch = async (url) => {
    seenUrl = url
    return new Response(
      JSON.stringify({
        Schedule: [
          {
            StationCode: 'ASR',
            StationName: 'Amritsar Jn',
            Distance: '0.0',
            intermediateStations: [
              { StationCode: 'MOW', StationName: 'Mananwala', Distance: '10.0' },
            ],
          },
          { StationCode: 'SIR', StationName: 'Sirhind Jn', Distance: '200.0', intermediateStations: [] },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }

  const stops = await fetchSchedule('14674', '22-12-2026', { fetchImpl: fakeFetch })
  assert.match(seenUrl, /date=2026-12-22/)
  assert.match(seenUrl, /trainNo=14674/)
  assert.deepEqual(
    stops.map((stop) => stop.StationCode),
    ['ASR', 'MOW', 'SIR'],
  )
})

test('selectRouteStops keeps major stops between boarding and destination', () => {
  const between = selectRouteStops(payload, flatStops)
  assert.equal(between.betweenEndpoints, true)
  assert.deepEqual(
    between.stops.map((stop) => stop.StationCode),
    ['SIR', 'RPJ', 'UMB', 'DEOS'],
  )

  const fallback = selectRouteStops({ ...payload, from: 'XXX', to: 'YYY' }, flatStops)
  assert.equal(fallback.betweenEndpoints, false)
  assert.deepEqual(
    fallback.stops.map((stop) => stop.StationCode),
    ['ASR', 'SIR', 'RPJ', 'UMB', 'DEOS', 'GKP'],
  )
})

/* ------------------------------------------------------------------ */
/* Formatting                                                           */
/* ------------------------------------------------------------------ */

test('escapeHtml escapes markup characters', () => {
  assert.equal(escapeHtml('<b>A & "B"</b>'), '&lt;b&gt;A &amp; &quot;B&quot;&lt;/b&gt;')
})

test('formatPnrStatus renders a clear, simple RailChai status card', () => {
  const { text, reply_markup } = formatPnrStatus(payload, { now: FIXED_NOW })
  assert.match(text, /PNR 1234567890/)
  assert.match(text, /Shaheed Exp<\/b> · Train 14674/)
  assert.match(text, /Journey date:<\/b> Tue, 22 Dec 2026/)
  assert.match(text, /Class:<\/b> SL \(Sleeper\) · General/)
  assert.match(
    text,
    /Route:<\/b> <b>Sirhind Junction<\/b> \(SIR\) → <b>Deoria Sadar<\/b> \(DEOS\)/,
  )
  assert.match(text, /Timing:<\/b> Departure 17:02 · Arrival 13:15 \(\+1 day\)/)
  assert.match(text, /Platform:<\/b> 2/)
  assert.match(text, /Chart:<\/b> Prepared ✅/)
  assert.match(text, /Fare:<\/b> ₹505/)
  assert.match(text, /Passengers \(1\)/)
  assert.match(text, /Passenger 1/)
  assert.match(text, /Booking: <code>GNWL 86<\/code>/)
  assert.match(text, /Current: <code>RAC S1 63<\/code>/)
  assert.match(text, /Seat: Coach <b>S1<\/b> · Berth <b>63<\/b>/)
  assert.match(text, /RailChai · Updated 22 Dec, 5:30 pm IST/)
  assert.ok(!/ConfirmTkt/i.test(text))
  assert.deepEqual(reply_markup, {
    inline_keyboard: [
      [
        { text: '🔄 Refresh Status', callback_data: 'st:1234567890' },
        { text: '🛤 Route & Stops', callback_data: 'rt:1234567890' },
      ],
      [
        { text: '🚆 Live Running', callback_data: 'lv:14674:22122026' },
        { text: '🖼 Card Image', callback_data: 'img:1234567890' },
      ],
      [
        { text: '📋 Copy PNR', copy_text: { text: '1234567890' } },
        {
          text: '📤 Share',
          url: 'https://t.me/share/url?url=https%3A%2F%2Ft.me%2Fpnr_statusbot&text=RailChai%20PNR%20Bot%20%E2%80%94%20PNR%20status%2C%20live%20train%20running%20aur%20station%20board%20ek%20hi%20jagah.',
        },
      ],
      [{ text: '🔔 Track PNR', callback_data: 'tk:1234567890' }],
    ],
  })
})

test('formatPnrStatus escapes untrusted train and station names', () => {
  const { text } = formatPnrStatus(
    {
      ...payload,
      trainName: 'TEST <b>EXP & CO',
      boardingStationName: 'A<B>C',
      passengerStatus: [{ number: 1, bookingStatus: 'GNWL <1>', currentStatus: 'WL & 2' }],
    },
    { now: FIXED_NOW },
  )
  assert.ok(text.includes('Test &lt;b&gt;exp &amp; Co'))
  assert.ok(text.includes('A&lt;B&gt;C'))
  assert.ok(text.includes('GNWL &lt;1&gt;'))
  assert.ok(text.includes('WL &amp; 2'))
  assert.ok(!text.includes('<b>EXP') && !text.includes('<code>WL & 2</code>'))
})

test('formatPnrStatus handles waitlisted tickets without a coach', () => {
  const { text } = formatPnrStatus(
    {
      ...payload,
      expectedPlatformNo: '',
      bookingFare: '',
      passengerStatus: [
        { number: 1, bookingStatus: 'GNWL 12', currentStatus: 'GNWL 8', coach: null, berth: null },
      ],
    },
    { now: FIXED_NOW },
  )
  assert.match(text, /Current: <code>GNWL 8<\/code>/)
  assert.ok(!text.includes('Seat:'))
  assert.ok(!text.includes('Coach <b>'))
  assert.ok(!text.includes('Platform'))
  assert.ok(!text.includes('₹'))
})

test('formatPnrStatus shows train cancelled and berth type clearly', () => {
  const { text } = formatPnrStatus(
    {
      ...payload,
      trainCancelledFlag: true,
      chartPrepared: false,
      passengerStatus: [
        {
          number: 2,
          bookingStatus: 'GNWL 20',
          currentStatus: 'CNF S2 14',
          currentCoachId: 'S2',
          currentBerthNo: '14',
          currentBerthCode: 'UB',
        },
      ],
    },
    { now: FIXED_NOW },
  )
  assert.match(text, /⚠️ <b>Train cancelled<\/b>/)
  assert.match(text, /Chart:<\/b> Not prepared yet/)
  assert.match(text, /Passengers \(1\)/)
  assert.match(text, /Passenger 2/)
  assert.match(text, /Seat: Coach <b>S2<\/b> · Berth <b>14<\/b> \(Upper\)/)
})

test('formatRoute renders clear stops between boarding and destination with a back button', () => {
  const { text, reply_markup } = formatRoute(payload, flatStops, {
    now: FIXED_NOW,
    pnr: TEST_PNR,
  })
  assert.match(text, /Route &amp; Stops/)
  assert.match(text, /Shaheed Exp<\/b> · Train 14674/)
  assert.match(text, /Sirhind Junction<\/b> \(SIR\) → <b>Deoria Sadar<\/b> \(DEOS\)/)
  assert.match(text, /01\. <b>Sirhind Jn<\/b> \(SIR\)\nArrival: 16:55 · Departure: 17:02 · Platform: 2/)
  assert.match(text, /Rajpura Jn<\/b> \(RPJ\)/)
  assert.match(
    text,
    /Deoria Sadar<\/b> \(DEOS\)\nArrival: 13:15 · Departure: 13:17 · Platform: 3 · Day 2/,
  )
  assert.ok(!text.includes('Amritsar'))
  assert.ok(!text.includes('Mananwala'))
  assert.ok(!text.includes('Gorakhpur'))
  assert.match(text, /RailChai · 4 stops · Updated 22 Dec, 5:30 pm IST/)
  assert.ok(!/ConfirmTkt/i.test(text))
  assert.deepEqual(reply_markup, {
    inline_keyboard: [[{ text: '⬅️ Back to Status', callback_data: 'st:1234567890' }]],
  })
})

test('formatRoute falls back to main stops when the leg is missing', () => {
  const { text } = formatRoute(
    { ...payload, boardingPoint: 'XXX', from: 'XXX', to: 'YYY' },
    flatStops,
    { pnr: TEST_PNR },
  )
  assert.match(text, /main stops dikhaye ja rahe hain/)
  assert.match(text, /Amritsar Jn/)
  assert.match(text, /Gorakhpur Jn/)
  assert.match(text, /RailChai · 6 main stops/)
})

test('formatRoute collapses very long routes and stays within Telegram message limits', () => {
  const longStops = [
    ...flatStops,
    ...Array.from({ length: 30 }, (_, index) => ({
      StationCode: `X${index}`,
      StationName: `Long Station Name ${index}`,
      ArrivalTime: '10:00',
      DepartureTime: '10:05',
      ExpectedPlatformNo: '1',
      Day: 2,
      main: true,
      distance: 500 + index * 10,
    })),
  ]
  // Put the extra stops before the destination so they fall within the leg.
  const leg = [
    flatStops[2],
    ...longStops.slice(flatStops.length),
    flatStops[3],
    flatStops[4],
    flatStops[5],
  ]
  const { text } = formatRoute(payload, leg, { now: FIXED_NOW, pnr: TEST_PNR })
  assert.match(text, /aur stops is beech me/)
  assert.ok(text.length < 4096, `route message too long: ${text.length}`)
})

/* ------------------------------------------------------------------ */
/* Update handler                                                       */
/* ------------------------------------------------------------------ */

function messageUpdate(text, chatId = 777) {
  return { update_id: 1, message: { message_id: 10, chat: { id: chatId }, text } }
}

test('plain 10-digit PNR triggers lookup, typing action and status reply', async () => {
  const { deps, calls } = makeDeps()
  await handleUpdate(messageUpdate(`  ${TEST_PNR}  `), deps)
  assert.equal(calls[0][0], 'sendChatAction')
  assert.deepEqual(calls[0].slice(1), [777, 'typing'])
  assert.equal(calls[1][0], 'sendMessage')
  const [, chatId, text, extra] = calls[1]
  assert.equal(chatId, 777)
  assert.match(text, /PNR 1234567890/)
  assert.equal(extra.parse_mode, 'HTML')
  assert.equal(extra.disable_web_page_preview, true)
  assert.equal(extra.reply_markup.inline_keyboard[0][0].callback_data, 'st:1234567890')
})

test('grouped digits and PNR inside a sentence are accepted', async () => {
  const { deps, calls } = makeDeps()
  await handleUpdate(messageUpdate('12345 67890'), deps)
  assert.equal(calls.at(-1)[0], 'sendMessage')
  assert.match(calls.at(-1)[2], /PNR 1234567890/)

  const second = makeDeps()
  await handleUpdate(messageUpdate('Mera PNR 1234567890 hai, status batao'), second.deps)
  assert.match(second.calls.at(-1)[2], /PNR 1234567890/)
})

test('/pnr command, /start and /help work, including @botname suffix', async () => {
  const start = makeDeps()
  await handleUpdate(messageUpdate('/start'), start.deps)
  assert.equal(start.calls[0][2], WELCOME_TEXT)

  const help = makeDeps()
  await handleUpdate(messageUpdate('/help'), help.deps)
  assert.equal(help.calls[0][2], HELP_TEXT)

  const command = makeDeps()
  await handleUpdate(messageUpdate('/pnr 1234567890'), command.deps)
  assert.match(command.calls.at(-1)[2], /PNR 1234567890/)

  const suffixed = makeDeps()
  await handleUpdate(messageUpdate('/pnr@MyPnrBot 1234567890'), suffixed.deps)
  assert.match(suffixed.calls.at(-1)[2], /PNR 1234567890/)
})

test('bot copy is branded RailChai, mentions PDF/photo tickets and never names the provider', () => {
  for (const text of [WELCOME_TEXT, HELP_TEXT]) {
    assert.match(text, /RailChai/)
    assert.match(text, /PDF\/photo|PDF, photo/)
    assert.ok(!/confirmtkt/i.test(text))
  }
  const errors = ['flushed', 'invalid', 'rate_limited', 'timeout', 'network', 'schedule_unavailable', 'other']
  for (const code of errors) {
    const text = errorText(TEST_PNR, new PnrLookupError('upstream technical detail', code))
    assert.ok(!/confirmtkt/i.test(text), `${code} mentions provider`)
    assert.ok(!/upstream technical detail/.test(text), `${code} leaks technical detail`)
  }
})

test('wrong digit lengths are rejected without calling the live service', async () => {
  let lookups = 0
  const lookupPnr = async () => {
    lookups += 1
    return payload
  }
  const short = makeDeps({ lookupPnr })
  await handleUpdate(messageUpdate('123456789'), short.deps)
  assert.match(short.calls.at(-1)[2], /aapne <b>9<\/b> digit/)
  assert.equal(lookups, 0)

  const long = makeDeps({ lookupPnr })
  await handleUpdate(messageUpdate('12345678901'), long.deps)
  assert.match(long.calls.at(-1)[2], /aapne <b>11<\/b> digit/)
  assert.equal(lookups, 0)

  const cmd = makeDeps({ lookupPnr })
  await handleUpdate(messageUpdate('/pnr 12345'), cmd.deps)
  assert.match(cmd.calls.at(-1)[2], /aapne <b>5<\/b> digit/)
  assert.equal(lookups, 0)

  const empty = makeDeps({ lookupPnr })
  await handleUpdate(messageUpdate('/pnr'), empty.deps)
  assert.match(empty.calls.at(-1)[2], /PNR bhejiye/)
  assert.equal(lookups, 0)
})

test('non-PNR text and non-text messages get clear guidance', async () => {
  const plain = makeDeps()
  await handleUpdate(messageUpdate('hello'), plain.deps)
  assert.match(plain.calls.at(-1)[2], /10 digit ka PNR bhejiye/)

  const unknown = makeDeps()
  await handleUpdate(messageUpdate('/foo'), unknown.deps)
  assert.match(unknown.calls.at(-1)[2], /command samajh nahi aaya/)

  const sticker = makeDeps()
  await handleUpdate({ update_id: 2, message: { chat: { id: 777 }, sticker: { file_id: 'x' } } }, sticker.deps)
  assert.match(sticker.calls.at(-1)[2], /PNR text me bhejiye/)
  assert.match(sticker.calls.at(-1)[2], /PDF\/photo/)
})

test('ticket photo is downloaded, analysed and answered with a RailChai status card', async () => {
  let requestedFileId = ''
  let download = null
  let analysed = null
  const { deps, calls } = makeDeps({
    api: {
      getFile: async (fileId) => {
        requestedFileId = fileId
        return { file_id: fileId, file_path: 'photos/ticket_1.jpg', file_size: 2048 }
      },
      downloadFile: async (filePath, options) => {
        download = { filePath, options }
        return Buffer.from('fake-jpeg-bytes')
      },
    },
    analyzeTicket: async (buffer, meta) => {
      analysed = { buffer, meta }
      return { pnr: TEST_PNR, details: { trainNo: '14674' }, fileType: 'image' }
    },
  })

  await handleUpdate(
    {
      update_id: 20,
      message: {
        message_id: 101,
        chat: { id: 777 },
        photo: [
          { file_id: 'small', width: 90, height: 120, file_size: 100 },
          { file_id: 'large', width: 900, height: 1200, file_size: 2048 },
        ],
      },
    },
    deps,
  )

  assert.equal(requestedFileId, 'large')
  assert.equal(download.filePath, 'photos/ticket_1.jpg')
  assert.equal(download.options.maxBytes, MAX_TICKET_FILE_BYTES)
  assert.deepEqual(analysed.buffer, Buffer.from('fake-jpeg-bytes'))
  assert.deepEqual(analysed.meta, { fileName: 'photo.jpg', mimeType: 'image/jpeg' })
  assert.equal(calls.filter(([name]) => name === 'sendChatAction').length, 1)

  const [, chatId, text, extra] = calls.at(-1)
  assert.equal(chatId, 777)
  assert.match(text, /^📄 <b>Ticket se PNR mil gaya<\/b>\n\n🚆 <b>PNR 1234567890<\/b>/)
  assert.match(text, /Shaheed Exp<\/b> · Train 14674/)
  assert.equal(extra.parse_mode, 'HTML')
  assert.equal(extra.disable_web_page_preview, true)
  assert.equal(extra.reply_markup.inline_keyboard[0][0].text, '🔄 Refresh Status')
  assert.equal(extra.reply_markup.inline_keyboard[0][0].callback_data, 'st:1234567890')
  assert.ok(!/confirmtkt/i.test(text))
})

test('PDF attachment without a readable PNR explains what was found and asks for a clearer file', async () => {
  let meta = null
  const { deps, calls } = makeDeps({
    api: {
      getFile: async () => ({ file_path: 'documents/ticket.pdf', file_size: 90000 }),
      downloadFile: async () => Buffer.from('%PDF-1.4 fake'),
    },
    analyzeTicket: async (_buffer, passedMeta) => {
      meta = passedMeta
      return {
        pnr: null,
        details: {
          trainNo: '14674',
          trainName: 'SHAHEED <EXP>',
          journeyDate: '22-12-2026',
          fromCode: 'SIR',
          toCode: 'DEOS',
          travelClass: 'SL',
        },
        fileType: 'pdf-scan',
      }
    },
  })

  await handleUpdate(
    {
      update_id: 21,
      message: {
        chat: { id: 777 },
        document: {
          file_id: 'pdf-1',
          file_name: 'ticket.pdf',
          mime_type: 'application/pdf',
          file_size: 90000,
        },
      },
    },
    deps,
  )

  assert.deepEqual(meta, { fileName: 'ticket.pdf', mimeType: 'application/pdf' })
  const text = calls.at(-1)[2]
  assert.match(text, /File padh li, lekin usme 10 digit ka PNR saaf nahi mila/)
  assert.match(
    text,
    /Train 14674 SHAHEED &lt;EXP&gt; · Journey 22-12-2026 · SIR → DEOS · Class SL/,
  )
  assert.ok(!text.includes('SHAHEED <EXP>'))
  assert.ok(!/confirmtkt/i.test(text))
})

test('PNR in a file caption is used when the attachment cannot be analysed', async () => {
  const { deps, calls } = makeDeps({
    api: {
      getFile: async () => ({ file_path: 'documents/scan.pdf' }),
      downloadFile: async () => Buffer.from('scan-bytes'),
    },
    analyzeTicket: async () => {
      throw new TicketAnalysisError('OCR engine could not be started.', 'ocr_failed')
    },
  })

  await handleUpdate(
    {
      update_id: 22,
      message: {
        chat: { id: 777 },
        caption: 'Mera PNR 1234567890 hai',
        document: { file_id: 'doc-2', file_name: 'scan.pdf', mime_type: 'application/pdf' },
      },
    },
    deps,
  )

  const text = calls.at(-1)[2]
  assert.match(text, /^📄 <b>Caption se PNR mil gaya<\/b>\n\n🚆 <b>PNR 1234567890<\/b>/)
  assert.ok(!/confirmtkt/i.test(text))
})

test('unsupported files, download failures and oversized files get friendly guidance', async () => {
  const unsupported = makeDeps({
    api: {
      getFile: async () => ({ file_path: 'documents/notes.txt' }),
      downloadFile: async () => Buffer.from('notes'),
    },
    analyzeTicket: async () => {
      throw new TicketAnalysisError('This file type is not supported.', 'unsupported_type')
    },
  })
  await handleUpdate(
    {
      update_id: 23,
      message: {
        chat: { id: 777 },
        document: { file_id: 'doc-3', file_name: 'notes.txt', mime_type: 'text/plain' },
      },
    },
    unsupported.deps,
  )
  const unsupportedText = unsupported.calls.at(-1)[2]
  assert.match(unsupportedText, /Yeh file type support nahi hai/)
  assert.match(unsupportedText, /PDF/)
  assert.ok(!/This file type is not supported|confirmtkt/i.test(unsupportedText))

  const failedDownload = makeDeps({
    api: {
      getFile: async () => ({ file_path: 'documents/ticket.pdf' }),
      downloadFile: async () => {
        throw new Error('socket hang up upstream technical detail')
      },
    },
  })
  await handleUpdate(
    {
      update_id: 24,
      message: {
        chat: { id: 777 },
        document: { file_id: 'doc-4', file_name: 'ticket.pdf', mime_type: 'application/pdf' },
      },
    },
    failedDownload.deps,
  )
  const failedText = failedDownload.calls.at(-1)[2]
  assert.match(failedText, /File download nahi ho payi/)
  assert.ok(!/socket hang up|upstream technical|confirmtkt/i.test(failedText))

  let getFileCalled = false
  const tooLarge = makeDeps({
    api: {
      getFile: async () => {
        getFileCalled = true
        return { file_path: 'documents/huge.pdf' }
      },
    },
  })
  await handleUpdate(
    {
      update_id: 25,
      message: {
        chat: { id: 777 },
        document: {
          file_id: 'doc-5',
          file_name: 'huge.pdf',
          mime_type: 'application/pdf',
          file_size: MAX_TICKET_FILE_BYTES + 1,
        },
      },
    },
    tooLarge.deps,
  )
  assert.equal(getFileCalled, false)
  assert.match(tooLarge.calls.at(-1)[2], /10 MB/)
  assert.match(tooLarge.calls.at(-1)[2], /Chhoti PDF\/photo/)
})

test('lookup failures send friendly messages instead of throwing', async () => {
  const flushed = makeDeps({
    lookupPnr: async () => {
      throw new PnrLookupError('That PNR has been flushed or its chart is not generated yet.', 'flushed')
    },
  })
  await handleUpdate(messageUpdate(TEST_PNR), flushed.deps)
  const [, , text, extra] = flushed.calls.at(-1)
  assert.match(text, /chart abhi tayyar na hua ho, ya PNR galat ho/)
  assert.equal(extra.reply_markup, undefined)

  const timeout = makeDeps({
    lookupPnr: async () => {
      throw new PnrLookupError('timed out', 'timeout')
    },
  })
  await handleUpdate(messageUpdate(TEST_PNR), timeout.deps)
  assert.match(timeout.calls.at(-1)[2], /samay lag raha hai/)

  const surprise = makeDeps({
    lookupPnr: async () => {
      throw new Error('unexpected')
    },
  })
  await handleUpdate(messageUpdate(TEST_PNR), surprise.deps)
  assert.match(surprise.calls.at(-1)[2], /PNR check nahi ho paya/)
})

test('refresh callback answers the query and edits the status message', async () => {
  const { deps, calls } = makeDeps()
  await handleUpdate(
    {
      update_id: 3,
      callback_query: {
        id: 'cb-1',
        data: `st:${TEST_PNR}`,
        message: { message_id: 55, chat: { id: 777 } },
      },
    },
    deps,
  )
  assert.deepEqual(calls[0], ['answerCallbackQuery', 'cb-1'])
  assert.equal(calls[1][0], 'editMessageText')
  const [, chatId, messageId, text, extra] = calls[1]
  assert.equal(chatId, 777)
  assert.equal(messageId, 55)
  assert.match(text, /PNR 1234567890/)
  assert.equal(extra.reply_markup.inline_keyboard[0][0].callback_data, 'st:1234567890')
})

test('route callback fetches PNR + schedule and edits to the route view', async () => {
  let routeCalls = 0
  const { deps, calls } = makeDeps({
    lookupRoute: async () => {
      routeCalls += 1
      return structuredClone(flatStops)
    },
  })
  await handleUpdate(
    {
      update_id: 4,
      callback_query: {
        id: 'cb-2',
        data: `rt:${TEST_PNR}`,
        message: { message_id: 56, chat: { id: 777 } },
      },
    },
    deps,
  )
  assert.equal(routeCalls, 1)
  assert.deepEqual(calls[0], ['answerCallbackQuery', 'cb-2'])
  const [, , , text, extra] = calls[1]
  assert.match(text, /Route &amp; Stops/)
  assert.match(text, /Rajpura Jn/)
  assert.equal(extra.reply_markup.inline_keyboard[0][0].callback_data, 'st:1234567890')
})

test('route callback failure shows an error card with a back button', async () => {
  const { deps, calls } = makeDeps({
    lookupRoute: async () => {
      throw new PnrLookupError('Train schedule is not available right now.', 'schedule_unavailable')
    },
  })
  await handleUpdate(
    {
      update_id: 5,
      callback_query: {
        id: 'cb-3',
        data: `rt:${TEST_PNR}`,
        message: { message_id: 57, chat: { id: 777 } },
      },
    },
    deps,
  )
  const [, , , text, extra] = calls[1]
  assert.match(text, /route abhi nahi mil raha/)
  assert.equal(extra.reply_markup.inline_keyboard[0][0].callback_data, `st:${TEST_PNR}`)
})

test('refresh callback ignores Telegram "message is not modified" errors', async () => {
  const calls = []
  const failingApi = {
    sendMessage: async () => {},
    sendChatAction: async () => {},
    answerCallbackQuery: async (...args) => calls.push(['answer', ...args]),
    editMessageText: async () => {
      const error = new Error('editMessageText: Bad Request: message is not modified')
      error.description = 'Bad Request: message is not modified'
      throw error
    },
  }
  const { deps } = makeDeps({ api: failingApi })
  await handleUpdate(
    {
      update_id: 6,
      callback_query: {
        id: 'cb-4',
        data: `st:${TEST_PNR}`,
        message: { message_id: 58, chat: { id: 777 } },
      },
    },
    deps,
  )
  assert.equal(calls[0][0], 'answer')
})

test('stale or malformed callback data is answered without editing', async () => {
  const { deps, calls } = makeDeps()
  await handleUpdate(
    {
      update_id: 7,
      callback_query: {
        id: 'cb-5',
        data: 'st:123',
        message: { message_id: 59, chat: { id: 777 } },
      },
    },
    deps,
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'answerCallbackQuery')
  assert.match(calls[0][2].text, /purana ho gaya/)
})

/* ------------------------------------------------------------------ */
/* Telegram API wrapper                                                 */
/* ------------------------------------------------------------------ */

test('createTelegramApi posts JSON to the Bot API and returns the result', async () => {
  let seenUrl = ''
  let seenBody = null
  const api = createTelegramApi('TEST-TOKEN', {
    fetchImpl: async (url, init) => {
      seenUrl = url
      seenBody = JSON.parse(init.body)
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await api.sendMessage(777, 'hello', { parse_mode: 'HTML' })
  assert.deepEqual(result, { message_id: 99 })
  assert.equal(seenUrl, 'https://api.telegram.org/botTEST-TOKEN/sendMessage')
  assert.deepEqual(seenBody, { chat_id: 777, text: 'hello', parse_mode: 'HTML' })
})

test('createTelegramApi surfaces Bot API descriptions and network failures', async () => {
  const bad = createTelegramApi('TEST-TOKEN', {
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ ok: false, description: 'Bad Request: chat not found', error_code: 400 }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
  })
  await assert.rejects(bad.sendMessage(1, 'hi'), (error) => {
    assert.ok(error instanceof TelegramApiError)
    assert.equal(error.description, 'Bad Request: chat not found')
    assert.equal(error.code, 400)
    return true
  })

  const offline = createTelegramApi('TEST-TOKEN', {
    fetchImpl: async () => {
      throw new TypeError('fetch failed')
    },
  })
  await assert.rejects(offline.sendMessage(1, 'hi'), (error) => error.code === 'network')
})

test('createTelegramApi getFile and downloadFile fetch the Telegram file bytes', async () => {
  const requests = []
  const api = createTelegramApi('TEST-TOKEN', {
    fetchImpl: async (url, init) => {
      requests.push({ url, method: init?.method, body: init?.body })
      if (url.endsWith('/getFile')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { file_id: 'f1', file_path: 'documents/my ticket.pdf' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-length': '3' },
      })
    },
  })

  const file = await api.getFile('f1')
  assert.equal(file.file_path, 'documents/my ticket.pdf')
  const bytes = await api.downloadFile(file.file_path)
  assert.deepEqual([...bytes], [1, 2, 3])
  assert.deepEqual(
    requests.map((request) => [request.url, request.method]),
    [
      ['https://api.telegram.org/botTEST-TOKEN/getFile', 'POST'],
      ['https://api.telegram.org/file/botTEST-TOKEN/documents/my%20ticket.pdf', 'GET'],
    ],
  )
  assert.deepEqual(JSON.parse(requests[0].body), { file_id: 'f1' })
})

test('createTelegramApi downloadFile rejects oversized, empty and failed downloads safely', async () => {
  const oversized = createTelegramApi('TEST-TOKEN', {
    fetchImpl: async () =>
      new Response('x', { status: 200, headers: { 'content-length': '11' } }),
  })
  await assert.rejects(oversized.downloadFile('a.pdf', { maxBytes: 10 }), (error) => {
    assert.ok(error instanceof TelegramApiError)
    assert.equal(error.code, 'file_too_large')
    assert.ok(!error.message.includes('TEST-TOKEN'))
    return true
  })

  const empty = createTelegramApi('TEST-TOKEN', {
    fetchImpl: async () => new Response(new Uint8Array(0), { status: 200 }),
  })
  await assert.rejects(
    empty.downloadFile('a.pdf'),
    (error) => error instanceof TelegramApiError && error.code === 'file_empty',
  )

  const missing = createTelegramApi('TEST-TOKEN', {
    fetchImpl: async () => new Response('missing', { status: 404 }),
  })
  await assert.rejects(
    missing.downloadFile('a.pdf'),
    (error) => error instanceof TelegramApiError && error.code === 'file_download',
  )

  const noPath = createTelegramApi('TEST-TOKEN', {
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true, result: { file_id: 'f1' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  })
  await assert.rejects(
    noPath.getFile('f1'),
    (error) => error instanceof TelegramApiError && error.code === 'file_missing',
  )
})

/* ------------------------------------------------------------------ */
/* Webhook HTTP handler                                                 */
/* ------------------------------------------------------------------ */

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
}

const savedEnv = {
  TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
}

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

test('webhook rejects wrong methods and missing/wrong secrets', async () => {
  process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret'
  process.env.TELEGRAM_BOT_TOKEN = 'TEST-TOKEN'

  const getRes = makeRes()
  await webhookHandler({ method: 'GET', headers: {} }, getRes)
  assert.equal(getRes.statusCode, 405)
  assert.equal(getRes.headers.allow, 'POST')

  const noSecret = makeRes()
  await webhookHandler({ method: 'POST', headers: {}, body: {} }, noSecret)
  assert.equal(noSecret.statusCode, 401)

  const wrongSecret = makeRes()
  await webhookHandler(
    { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'nope' }, body: {} },
    wrongSecret,
  )
  assert.equal(wrongSecret.statusCode, 401)
})

test('webhook acknowledges authorized requests even when bot token is absent', async () => {
  process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret'
  delete process.env.TELEGRAM_BOT_TOKEN

  const res = makeRes()
  await webhookHandler(
    {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'test-secret' },
      body: { update_id: 1, message: { chat: { id: 777 }, text: TEST_PNR } },
    },
    res,
  )
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { ok: true })
})
