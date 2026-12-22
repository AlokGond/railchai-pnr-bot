import { selectRouteStops } from './confirmtkt.js'

const BERTH_LABELS = {
  LB: 'Lower',
  UB: 'Upper',
  MB: 'Middle',
  SL: 'Side lower',
  SU: 'Side upper',
  WS: 'Window side',
}

const CLASS_NAMES = {
  SL: 'Sleeper',
  '3A': 'AC 3 Tier',
  '2A': 'AC 2 Tier',
  '1A': 'AC First',
  CC: 'AC Chair Car',
  EC: 'Executive Chair Car',
  '2S': 'Second Sitting',
  FC: 'First Class',
}

const QUOTA_NAMES = {
  GN: 'General',
  TQ: 'Tatkal',
  LD: 'Ladies',
  SS: 'Senior Citizen',
  HP: 'Handicapped',
  DF: 'Defence',
  FT: 'Foreign Tourist',
  LP: 'Lower Berth',
  YU: 'Yuva',
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const IST_OFFSET_MS = 330 * 60 * 1000
const MAX_ROUTE_STOPS = 24

const clean = (value) =>
  value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()

export function escapeHtml(value) {
  return clean(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function titleCase(value) {
  return clean(value)
    .toLowerCase()
    .split(/\s+/)
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ')
}

function parseIndianDate(value) {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(clean(value))
  if (!match) return null
  const date = new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])))
  return Number.isNaN(date.getTime()) ? null : date
}

function formatTravelDate(value) {
  const date = parseIndianDate(value)
  if (!date) return ''
  return `${WEEKDAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
}

function dayDifference(from, to) {
  const start = parseIndianDate(from)
  const end = parseIndianDate(to)
  if (!start || !end) return 0
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 86400000))
}

function formatIstTime(date) {
  const valid = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  const ist = new Date(valid.getTime() + IST_OFFSET_MS)
  const hours24 = ist.getUTCHours()
  const hours12 = hours24 % 12 || 12
  const minutes = String(ist.getUTCMinutes()).padStart(2, '0')
  const suffix = hours24 >= 12 ? 'pm' : 'am'
  return `${ist.getUTCDate()} ${MONTHS[ist.getUTCMonth()]}, ${hours12}:${minutes} ${suffix}`
}

function isUsableTime(value) {
  const text = clean(value)
  return Boolean(text) && !/^[-—]+$/.test(text)
}

function stationLabel(name, code) {
  const safeName = clean(name)
  const safeCode = clean(code).toUpperCase()
  if (safeName && safeCode && safeName.toUpperCase() !== safeCode) {
    return `<b>${escapeHtml(safeName)}</b> (${escapeHtml(safeCode)})`
  }
  if (safeName) return `<b>${escapeHtml(safeName)}</b>`
  if (safeCode) return `<b>${escapeHtml(safeCode)}</b>`
  return '<b>—</b>'
}

export function statusKeyboard(pnr) {
  if (!/^\d{10}$/.test(pnr || '')) return null
  return {
    inline_keyboard: [
      [
        { text: '🔄 Refresh status', callback_data: `st:${pnr}` },
        { text: '🛤 Route & stops', callback_data: `rt:${pnr}` },
      ],
    ],
  }
}

export function backKeyboard(pnr) {
  if (!/^\d{10}$/.test(pnr || '')) return null
  return {
    inline_keyboard: [[{ text: '⬅️ Back to status', callback_data: `st:${pnr}` }]],
  }
}

export function retryKeyboard(pnr) {
  if (!/^\d{10}$/.test(pnr || '')) return null
  return {
    inline_keyboard: [[{ text: '🔄 Try again', callback_data: `st:${pnr}` }]],
  }
}

export function formatPnrStatus(payload, { now = new Date(), pnr: fallbackPnr = '' } = {}) {
  const rawPnr = clean(payload?.pnr) || clean(fallbackPnr)
  const pnr = /^\d{10}$/.test(rawPnr) ? rawPnr : ''
  const trainNo = clean(payload?.trainNo)
  const trainName = titleCase(clean(payload?.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
  const lines = []

  lines.push(`🚆 <b>PNR ${escapeHtml(rawPnr || '—')}</b>`)
  lines.push(`<b>${escapeHtml(trainName)}</b>${trainNo ? ` · <code>${escapeHtml(trainNo)}</code>` : ''}`)

  const cancelled =
    payload?.trainCancelledFlag === true ||
    payload?.trainCancelledFlag === 'true' ||
    payload?.trainCancelledFlag === 1
  if (cancelled) lines.push('⚠️ <b>Train cancelled</b>')
  lines.push('')

  const travelDate = formatTravelDate(payload?.doj || payload?.sourceDoj)
  const travelClass = clean(payload?.class).toUpperCase()
  const quota = clean(payload?.quota).toUpperCase()
  const meta = []
  if (travelDate) meta.push(`📅 <b>${escapeHtml(travelDate)}</b>`)
  if (travelClass) {
    meta.push(
      `${escapeHtml(travelClass)}${CLASS_NAMES[travelClass] ? ` · ${escapeHtml(CLASS_NAMES[travelClass])}` : ''}`,
    )
  }
  if (quota) meta.push(escapeHtml(QUOTA_NAMES[quota] || quota))
  if (meta.length) lines.push(meta.join(' · '))

  const fromCode = clean(payload?.boardingPoint || payload?.from).toUpperCase()
  const toCode = clean(payload?.to || payload?.reservationUpto).toUpperCase()
  const fromName =
    clean(payload?.boardingStationName) || clean(payload?.sourceName) || fromCode
  const toName =
    clean(payload?.reservationUptoName) || clean(payload?.destinationName) || toCode
  if (fromName || toName) {
    lines.push(`🛤 ${stationLabel(fromName, fromCode)} → ${stationLabel(toName, toCode)}`)
  }

  const dep = clean(payload?.departureTime)
  const arr = clean(payload?.arrivalTime)
  const dayOffset = dayDifference(payload?.sourceDoj || payload?.doj, payload?.destinationDoj)
  const timing = []
  if (dep) timing.push(`Dep ${escapeHtml(dep)}`)
  if (arr) {
    timing.push(
      `Arr ${escapeHtml(arr)}${dayOffset > 0 ? ` (+${dayOffset} day${dayOffset > 1 ? 's' : ''})` : ''}`,
    )
  }
  if (timing.length) lines.push(`🕒 ${timing.join(' · ')}`)

  const platform = clean(payload?.expectedPlatformNo)
  const chart =
    payload?.chartPrepared === true
      ? 'Chart prepared ✅'
      : payload?.chartPrepared === false
        ? 'Chart not prepared yet'
        : ''
  const fare = clean(payload?.bookingFare) || clean(payload?.ticketFare)
  const notes = []
  if (platform) notes.push(`📍 Platform ${escapeHtml(platform)}`)
  if (chart) notes.push(`📋 ${escapeHtml(chart)}`)
  if (/^\d+(\.\d+)?$/.test(fare)) notes.push(`💰 ₹${escapeHtml(fare)}`)
  if (notes.length) lines.push(notes.join(' · '))

  const passengers = Array.isArray(payload?.passengerStatus) ? payload.passengerStatus : []
  lines.push('', `👥 <b>Passengers${passengers.length ? ` (${passengers.length})` : ''}</b>`)
  if (passengers.length === 0) {
    lines.push('<i>Passenger details live service me nahi mile.</i>')
  } else {
    passengers.forEach((passenger, index) => {
      const number = passenger?.number ?? index + 1
      const booking =
        clean(passenger?.bookingStatus) || clean(passenger?.bookingStatusNew) || '—'
      const current =
        clean(passenger?.currentStatus) || clean(passenger?.currentStatusNew) || '—'
      lines.push(`<b>${escapeHtml(number)}.</b> Booking: <code>${escapeHtml(booking)}</code>`)
      lines.push(`    Current: <code>${escapeHtml(current)}</code>`)

      const coach = clean(passenger?.currentCoachId) || clean(passenger?.coach)
      const berthNo =
        clean(passenger?.currentBerthNo) ||
        (passenger?.berth !== null && passenger?.berth !== undefined ? clean(passenger.berth) : '')
      const berthCode = clean(passenger?.currentBerthCode) || clean(passenger?.bookingBerthCode)
      const berthBits = []
      if (coach) berthBits.push(`Coach <b>${escapeHtml(coach)}</b>`)
      if (berthNo) berthBits.push(`Berth <b>${escapeHtml(berthNo)}</b>`)
      if (berthCode && BERTH_LABELS[berthCode]) berthBits.push(escapeHtml(BERTH_LABELS[berthCode]))
      if (berthBits.length) lines.push(`    ${berthBits.join(' · ')}`)
      if (index < passengers.length - 1) lines.push('')
    })
  }

  lines.push(
    '',
    `<i>Updated ${escapeHtml(formatIstTime(now))} IST · Live data via ConfirmTkt</i>`,
  )

  return { text: lines.join('\n'), reply_markup: statusKeyboard(pnr) }
}

function formatStopLine(stop, number) {
  const code = clean(stop?.StationCode).toUpperCase()
  const name = clean(stop?.StationName) || code || 'Stop'
  const bits = []
  if (isUsableTime(stop?.ArrivalTime)) bits.push(`Arr ${escapeHtml(stop.ArrivalTime)}`)
  if (isUsableTime(stop?.DepartureTime)) bits.push(`Dep ${escapeHtml(stop.DepartureTime)}`)
  const platform = clean(stop?.ExpectedPlatformNo)
  if (platform) bits.push(`PF ${escapeHtml(platform)}`)
  const day = Number(stop?.Day)
  if (Number.isFinite(day) && day > 1) bits.push(`Day ${day}`)

  const label = `${String(number).padStart(2, '0')}. <b>${escapeHtml(name)}</b>${
    code && code !== name.toUpperCase() ? ` (${escapeHtml(code)})` : ''
  }`
  return bits.length ? `${label} · ${bits.join(' · ')}` : label
}

export function formatRoute(
  payload,
  flatStops,
  { now = new Date(), pnr: fallbackPnr = '' } = {},
) {
  const rawPnr = clean(payload?.pnr) || clean(fallbackPnr)
  const pnr = /^\d{10}$/.test(rawPnr) ? rawPnr : ''
  const trainNo = clean(payload?.trainNo)
  const trainName = titleCase(clean(payload?.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
  const { stops, betweenEndpoints } = selectRouteStops(payload, flatStops)

  const fromCode = clean(payload?.boardingPoint || payload?.from).toUpperCase()
  const toCode = clean(payload?.to || payload?.reservationUpto).toUpperCase()
  const fromName =
    clean(payload?.boardingStationName) || clean(payload?.sourceName) || fromCode || 'Boarding'
  const toName =
    clean(payload?.reservationUptoName) || clean(payload?.destinationName) || toCode || 'Destination'
  const travelDate = formatTravelDate(payload?.doj || payload?.sourceDoj)

  const lines = []
  lines.push(
    `🛤 <b>${escapeHtml(trainName)}${trainNo ? ` (${escapeHtml(trainNo)})` : ''}</b> — Route &amp; stops`,
  )
  lines.push(`${stationLabel(fromName, fromCode)} → ${stationLabel(toName, toCode)}`)
  if (travelDate) lines.push(`📅 ${escapeHtml(travelDate)}`)
  lines.push('')

  if (stops.length === 0) {
    lines.push('<i>Train ka schedule abhi nahi mil raha.</i>')
  } else {
    if (!betweenEndpoints) {
      lines.push(
        '<i>Boarding/destination stop schedule me nahi mila — train ke major stops dikhaye ja rahe hain.</i>',
        '',
      )
    }

    if (stops.length <= MAX_ROUTE_STOPS) {
      stops.forEach((stop, index) => lines.push(formatStopLine(stop, index + 1)))
    } else {
      const headCount = MAX_ROUTE_STOPS - 2
      stops.slice(0, headCount).forEach((stop, index) => lines.push(formatStopLine(stop, index + 1)))
      lines.push(`<i>… ${stops.length - MAX_ROUTE_STOPS} aur stops beech me</i>`)
      stops.slice(-2).forEach((stop, index) => {
        lines.push(formatStopLine(stop, stops.length - 1 + index))
      })
    }
  }

  lines.push(
    '',
    `<i>${stops.length} stops${betweenEndpoints ? '' : ' (major)'} · Updated ${escapeHtml(formatIstTime(now))} IST</i>`,
  )

  return { text: lines.join('\n'), reply_markup: backKeyboard(pnr) }
}
