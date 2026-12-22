import { selectRouteStops } from './confirmtkt.js'

const BERTH_LABELS = {
  LB: 'Lower',
  UB: 'Upper',
  MB: 'Middle',
  SL: 'Side Lower',
  SU: 'Side Upper',
  WS: 'Window Side',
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
        { text: '🔄 Refresh Status', callback_data: `st:${pnr}` },
        { text: '🛤 Route & Stops', callback_data: `rt:${pnr}` },
      ],
    ],
  }
}

export function backKeyboard(pnr) {
  if (!/^\d{10}$/.test(pnr || '')) return null
  return {
    inline_keyboard: [[{ text: '⬅️ Back to Status', callback_data: `st:${pnr}` }]],
  }
}

export function retryKeyboard(pnr) {
  if (!/^\d{10}$/.test(pnr || '')) return null
  return {
    inline_keyboard: [[{ text: '🔄 Try Again', callback_data: `st:${pnr}` }]],
  }
}

export function formatPnrStatus(payload, { now = new Date(), pnr: fallbackPnr = '' } = {}) {
  const rawPnr = clean(payload?.pnr) || clean(fallbackPnr)
  const pnr = /^\d{10}$/.test(rawPnr) ? rawPnr : ''
  const trainNo = clean(payload?.trainNo)
  const trainName = titleCase(clean(payload?.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
  const lines = []

  lines.push(`🚆 <b>PNR ${escapeHtml(rawPnr || '—')}</b>`)
  lines.push(`<b>${escapeHtml(trainName)}</b>${trainNo ? ` · Train ${escapeHtml(trainNo)}` : ''}`)

  const cancelled =
    payload?.trainCancelledFlag === true ||
    payload?.trainCancelledFlag === 'true' ||
    payload?.trainCancelledFlag === 1
  if (cancelled) lines.push('⚠️ <b>Train cancelled</b>')

  const detailLines = []

  const travelDate = formatTravelDate(payload?.doj || payload?.sourceDoj)
  if (travelDate) detailLines.push(`📅 <b>Journey date:</b> ${escapeHtml(travelDate)}`)

  const travelClass = clean(payload?.class).toUpperCase()
  const quota = clean(payload?.quota).toUpperCase()
  if (travelClass || quota) {
    const classValue = travelClass
      ? `${travelClass}${CLASS_NAMES[travelClass] ? ` (${CLASS_NAMES[travelClass]})` : ''}`
      : ''
    const quotaValue = quota ? QUOTA_NAMES[quota] || quota : ''
    const classText = [classValue, quotaValue].filter(Boolean).join(' · ')
    detailLines.push(`🎫 <b>Class:</b> ${escapeHtml(classText)}`)
  }

  const fromCode = clean(payload?.boardingPoint || payload?.from).toUpperCase()
  const toCode = clean(payload?.to || payload?.reservationUpto).toUpperCase()
  const fromName =
    clean(payload?.boardingStationName) || clean(payload?.sourceName) || fromCode
  const toName =
    clean(payload?.reservationUptoName) || clean(payload?.destinationName) || toCode
  if (fromName || toName) {
    detailLines.push(`🛤 <b>Route:</b> ${stationLabel(fromName, fromCode)} → ${stationLabel(toName, toCode)}`)
  }

  const dep = clean(payload?.departureTime)
  const arr = clean(payload?.arrivalTime)
  const dayOffset = dayDifference(payload?.sourceDoj || payload?.doj, payload?.destinationDoj)
  const timing = []
  if (dep) timing.push(`Departure ${escapeHtml(dep)}`)
  if (arr) {
    timing.push(
      `Arrival ${escapeHtml(arr)}${dayOffset > 0 ? ` (+${dayOffset} day${dayOffset > 1 ? 's' : ''})` : ''}`,
    )
  }
  if (timing.length) detailLines.push(`🕒 <b>Timing:</b> ${timing.join(' · ')}`)

  const platform = clean(payload?.expectedPlatformNo)
  if (platform) detailLines.push(`📍 <b>Platform:</b> ${escapeHtml(platform)}`)

  if (payload?.chartPrepared === true) {
    detailLines.push('📋 <b>Chart:</b> Prepared ✅')
  } else if (payload?.chartPrepared === false) {
    detailLines.push('📋 <b>Chart:</b> Not prepared yet')
  }

  const fare = clean(payload?.bookingFare) || clean(payload?.ticketFare)
  if (/^\d+(\.\d+)?$/.test(fare)) detailLines.push(`💰 <b>Fare:</b> ₹${escapeHtml(fare)}`)

  if (detailLines.length) lines.push('', ...detailLines)

  const passengers = Array.isArray(payload?.passengerStatus) ? payload.passengerStatus : []
  lines.push('', `👥 <b>Passengers (${passengers.length})</b>`)
  if (passengers.length === 0) {
    lines.push('<i>Passenger details abhi nahi mil payi.</i>')
  } else {
    passengers.forEach((passenger, index) => {
      const number = passenger?.number ?? index + 1
      const booking =
        clean(passenger?.bookingStatus) || clean(passenger?.bookingStatusNew) || '—'
      const current =
        clean(passenger?.currentStatus) || clean(passenger?.currentStatusNew) || '—'
      lines.push('', `<b>Passenger ${escapeHtml(number)}</b>`)
      lines.push(`Booking: <code>${escapeHtml(booking)}</code>`)
      lines.push(`Current: <code>${escapeHtml(current)}</code>`)

      const coach = clean(passenger?.currentCoachId) || clean(passenger?.coach)
      const berthNo =
        clean(passenger?.currentBerthNo) ||
        (passenger?.berth !== null && passenger?.berth !== undefined ? clean(passenger.berth) : '')
      const berthCode = clean(passenger?.currentBerthCode) || clean(passenger?.bookingBerthCode)
      const berthLabel = berthCode && BERTH_LABELS[berthCode] ? BERTH_LABELS[berthCode] : ''
      const seatBits = []
      if (coach) seatBits.push(`Coach <b>${escapeHtml(coach)}</b>`)
      if (berthNo) {
        seatBits.push(
          `Berth <b>${escapeHtml(berthNo)}</b>${berthLabel ? ` (${escapeHtml(berthLabel)})` : ''}`,
        )
      }
      if (seatBits.length) lines.push(`Seat: ${seatBits.join(' · ')}`)
    })
  }

  lines.push('', `<i>RailChai · Updated ${escapeHtml(formatIstTime(now))} IST</i>`)

  return { text: lines.join('\n'), reply_markup: statusKeyboard(pnr) }
}

function formatStop(stop, number) {
  const code = clean(stop?.StationCode).toUpperCase()
  const name = clean(stop?.StationName) || code || 'Stop'
  const heading = `${String(number).padStart(2, '0')}. <b>${escapeHtml(name)}</b>${
    code && code !== name.toUpperCase() ? ` (${escapeHtml(code)})` : ''
  }`

  const details = []
  if (isUsableTime(stop?.ArrivalTime)) details.push(`Arrival: ${escapeHtml(stop.ArrivalTime)}`)
  if (isUsableTime(stop?.DepartureTime)) details.push(`Departure: ${escapeHtml(stop.DepartureTime)}`)
  const platform = clean(stop?.ExpectedPlatformNo)
  if (platform) details.push(`Platform: ${escapeHtml(platform)}`)
  const day = Number(stop?.Day)
  if (Number.isFinite(day) && day > 1) details.push(`Day ${day}`)

  const lines = [heading]
  if (details.length) lines.push(details.join(' · '))
  return lines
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
  lines.push('🛤 <b>Route &amp; Stops</b>')
  lines.push(
    `<b>${escapeHtml(trainName)}</b>${trainNo ? ` · Train ${escapeHtml(trainNo)}` : ''}`,
  )
  lines.push(`${stationLabel(fromName, fromCode)} → ${stationLabel(toName, toCode)}`)
  if (travelDate) lines.push(`📅 ${escapeHtml(travelDate)}`)
  lines.push('')

  if (stops.length === 0) {
    lines.push('<i>Train ka route abhi nahi mil raha.</i>')
  } else {
    if (!betweenEndpoints) {
      lines.push(
        '<i>Aapke boarding ya destination station ka stop schedule me nahi mila — isliye train ke main stops dikhaye ja rahe hain.</i>',
        '',
      )
    }

    const visibleStops = []
    if (stops.length <= MAX_ROUTE_STOPS) {
      stops.forEach((stop, index) => visibleStops.push([stop, index + 1]))
    } else {
      const headCount = MAX_ROUTE_STOPS - 2
      stops.slice(0, headCount).forEach((stop, index) => visibleStops.push([stop, index + 1]))
      visibleStops.push(null)
      stops.slice(-2).forEach((stop, index) => {
        visibleStops.push([stop, stops.length - 1 + index])
      })
      const hiddenCount = stops.length - MAX_ROUTE_STOPS
      visibleStops.splice(headCount, 0, { note: `… ${hiddenCount} aur stops is beech me` })
    }

    visibleStops.forEach((entry, index) => {
      if (entry && entry.note) {
        lines.push(`<i>${escapeHtml(entry.note)}</i>`)
        return
      }
      if (entry === null || !entry) return
      lines.push(...formatStop(entry[0], entry[1]))
      if (index < visibleStops.length - 1) lines.push('')
    })
  }

  const stopCount = stops.length
  const stopKind = betweenEndpoints ? 'stops' : 'main stops'
  lines.push(
    '',
    `<i>RailChai · ${stopCount} ${stopKind} · Updated ${escapeHtml(formatIstTime(now))} IST</i>`,
  )

  return { text: lines.join('\n'), reply_markup: backKeyboard(pnr) }
}
