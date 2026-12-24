import { formatDurationMinutes, formatIstTime, formatTravelDate, isoToCompact, isoToIndian } from './dates.js'
import { berthName, className, normalizeLang, quotaName, resolveLang, t } from './i18n.js'
import { isoDateFromIndian, isValidPnr, selectRouteStops } from './confirmtkt.js'

const WEEKDAY_LABELS = {
  hinglish: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  hi: ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'],
}
const RUNNING_DAY_KEYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MAX_ROUTE_STOPS = 24
const MAX_MULTI_PNRS = 4
const CLASS_FILTERS = ['SL', '3A', '2A', '1A', '3E', 'CC', 'EC', '2S', 'FC']

const clean = (value) =>
  value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()

export function escapeHtml(value) {
  return clean(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function titleCase(value) {
  return clean(value)
    .toLowerCase()
    .split(/\s+/)
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ')
}

function parseIndianOrIsoDate(value) {
  const raw = clean(value)
  if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) return raw
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return isoToIndian(raw)
  return ''
}

function formatTravelDateSafe(value, lang) {
  const indian = parseIndianOrIsoDate(value)
  return indian ? formatTravelDate(indian, lang) : ''
}

function dayDifference(from, to) {
  const start = parseIndianOrIsoDate(from)
  const end = parseIndianOrIsoDate(to)
  if (!start || !end) return 0
  const fromIso = isoDateFromIndian(start)
  const toIso = isoDateFromIndian(end)
  if (!fromIso || !toIso) return 0
  const delta =
    (Date.UTC(Number(toIso.slice(0, 4)), Number(toIso.slice(5, 7)) - 1, Number(toIso.slice(8, 10))) -
      Date.UTC(Number(fromIso.slice(0, 4)), Number(fromIso.slice(5, 7)) - 1, Number(fromIso.slice(8, 10)))) /
    86_400_000
  return Math.max(0, Math.round(delta))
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

function liveCallbackData(payload, pnr = '') {
  const trainNo = clean(payload?.trainNo)
  if (!/^\d{4,5}$/.test(trainNo)) return ''
  const rawDate = clean(payload?.doj || payload?.sourceDoj)
  const iso = isoDateFromIndian(rawDate)
  const compact = isoToCompact(iso)
  return compact ? `lv:${trainNo}:${compact}` : ''
}

function shareUrl(lang, botUsername = 'pnr_statusbot') {
  const username = clean(botUsername).replace(/^@/, '') || 'pnr_statusbot'
  return `https://t.me/share/url?url=${encodeURIComponent(`https://t.me/${username}`)}&text=${encodeURIComponent(t(lang, 'card.shareText'))}`
}

/* ------------------------------------------------------------------ */
/* Keyboards                                                            */
/* ------------------------------------------------------------------ */

export function statusKeyboard(pnr, options = {}) {
  if (!isValidPnr(pnr)) return null
  const { payload = null, lang: rawLang = 'hinglish', botUsername = 'pnr_statusbot' } = options
  const lang = resolveLang(rawLang)
  const rows = [
    [
      { text: t(lang, 'btn.refreshStatus'), callback_data: `st:${pnr}` },
      { text: t(lang, 'btn.routeStops'), callback_data: `rt:${pnr}` },
    ],
  ]

  const liveData = liveCallbackData(payload, pnr)
  const mediaRow = []
  if (liveData) mediaRow.push({ text: t(lang, 'btn.liveRunning'), callback_data: liveData })
  mediaRow.push({ text: t(lang, 'btn.cardImage'), callback_data: `img:${pnr}` })
  rows.push(mediaRow)

  rows.push([
    { text: t(lang, 'btn.copyPnr'), copy_text: { text: pnr } },
    { text: t(lang, 'btn.share'), url: shareUrl(lang, botUsername) },
  ])
  rows.push([{ text: t(lang, 'btn.trackPnr'), callback_data: `tk:${pnr}` }])

  return { inline_keyboard: rows }
}

export function backKeyboard(pnr, { lang: rawLang = 'hinglish' } = {}) {
  if (!isValidPnr(pnr)) return null
  const lang = resolveLang(rawLang)
  return {
    inline_keyboard: [[{ text: t(lang, 'btn.backToStatus'), callback_data: `st:${pnr}` }]],
  }
}

export function retryKeyboard(pnr, { lang: rawLang = 'hinglish' } = {}) {
  if (!isValidPnr(pnr)) return null
  const lang = resolveLang(rawLang)
  return {
    inline_keyboard: [[{ text: t(lang, 'btn.tryAgain'), callback_data: `st:${pnr}` }]],
  }
}

export function languageKeyboard(current, { lang: rawLang = 'hinglish' } = {}) {
  const uiLang = resolveLang(rawLang)
  return {
    inline_keyboard: [
      [
        { text: 'Hinglish', callback_data: 'lg:hinglish' },
        { text: 'हिंदी', callback_data: 'lg:hi' },
        { text: 'English', callback_data: 'lg:en' },
      ],
    ],
  }
}

/* ------------------------------------------------------------------ */
/* PNR error text                                                       */
/* ------------------------------------------------------------------ */

export function errorText(pnr, error, rawLang = 'hinglish') {
  const lang = resolveLang(rawLang)
  const header = `🚆 <b>PNR ${escapeHtml(pnr)}</b>\n\n`
  const code = error && typeof error === 'object' ? error.code : ''
  const known = ['flushed', 'invalid', 'rate_limited', 'timeout', 'network', 'schedule_unavailable']
  return header + t(lang, known.includes(code) ? `err.pnr.${code}` : 'err.pnr.default')
}

/* ------------------------------------------------------------------ */
/* PNR summary status card                                              */
/* ------------------------------------------------------------------ */

function ticketMeta(details, lang) {
  if (!details || typeof details !== 'object') return ''
  const bits = []
  if (details.trainNo) {
    const trainName = clean(details.trainName) ? ` ${titleCase(details.trainName)}` : ''
    bits.push(`Train ${details.trainNo}${trainName}`)
  }
  const date = formatTravelDateSafe(details.journeyDate, lang)
  if (date) bits.push(date)
  const from = clean(details.fromCode) || clean(details.from)
  const to = clean(details.toCode) || clean(details.to)
  if (from && to) bits.push(`${from} → ${to}`)
  if (details.travelClass) bits.push(`Class ${clean(details.travelClass).toUpperCase()}`)
  return escapeHtml(bits.join(' · '))
}

export function formatPnrStatus(
  payload,
  {
    now = new Date(),
    pnr: fallbackPnr = '',
    lang: rawLang = 'hinglish',
    ticket = null,
    botUsername = 'pnr_statusbot',
  } = {},
) {
  const lang = resolveLang(rawLang)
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
  if (cancelled) lines.push(t(lang, 'label.trainCancelled'))

  const ticketLine = ticketMeta(ticket, lang)
  if (ticketLine) lines.push(`${t(lang, 'label.ticket')} ${ticketLine}`)

  const detailLines = []

  const travelDate = formatTravelDateSafe(payload?.doj || payload?.sourceDoj, lang)
  if (travelDate) detailLines.push(`${t(lang, 'label.journeyDate')} ${escapeHtml(travelDate)}`)

  const travelClass = clean(payload?.class).toUpperCase()
  const quota = clean(payload?.quota).toUpperCase()
  if (travelClass || quota) {
    const classValue = travelClass
      ? `${travelClass}${className(lang, travelClass) && className(lang, travelClass) !== travelClass ? ` (${className(lang, travelClass)})` : ''}`
      : ''
    const quotaValue = quota ? quotaName(lang, quota) : ''
    const classText = [classValue, quotaValue].filter(Boolean).join(' · ')
    detailLines.push(`${t(lang, 'label.class')} ${escapeHtml(classText)}`)
  }

  const fromCode = clean(payload?.boardingPoint || payload?.from).toUpperCase()
  const toCode = clean(payload?.to || payload?.reservationUpto).toUpperCase()
  const fromName = clean(payload?.boardingStationName) || clean(payload?.sourceName) || fromCode
  const toName = clean(payload?.reservationUptoName) || clean(payload?.destinationName) || toCode
  if (fromName || toName) {
    detailLines.push(`${t(lang, 'label.route')} ${stationLabel(fromName, fromCode)} → ${stationLabel(toName, toCode)}`)
  }

  const dep = clean(payload?.departureTime)
  const arr = clean(payload?.arrivalTime)
  const dayOffset = dayDifference(payload?.sourceDoj || payload?.doj, payload?.destinationDoj)
  const timing = []
  if (dep) timing.push(`${t(lang, 'label.departure')} ${escapeHtml(dep)}`)
  if (arr) {
    const dayWord = dayOffset > 1 ? t(lang, 'label.days') : t(lang, 'label.dayLower')
    timing.push(
      `${t(lang, 'label.arrival')} ${escapeHtml(arr)}${dayOffset > 0 ? ` (+${dayOffset} ${dayWord})` : ''}`,
    )
  }
  if (timing.length) detailLines.push(`${t(lang, 'label.timing')} ${timing.join(' · ')}`)

  const platform = clean(payload?.expectedPlatformNo)
  if (platform) detailLines.push(`${t(lang, 'label.platform')} ${escapeHtml(platform)}`)

  if (payload?.chartPrepared === true) {
    detailLines.push(`${t(lang, 'label.chart')} ${t(lang, 'label.prepared')}`)
  } else if (payload?.chartPrepared === false) {
    detailLines.push(`${t(lang, 'label.chart')} ${t(lang, 'label.notPrepared')}`)
  }

  const fare = clean(payload?.bookingFare) || clean(payload?.ticketFare)
  if (/^\d+(\.\d+)?$/.test(fare)) detailLines.push(`${t(lang, 'label.fare')} ₹${escapeHtml(fare)}`)

  if (detailLines.length) lines.push('', ...detailLines)

  const passengers = Array.isArray(payload?.passengerStatus) ? payload.passengerStatus : []
  lines.push('', t(lang, 'label.passengers', { count: passengers.length }))
  if (passengers.length === 0) {
    lines.push(`<i>${escapeHtml(t(lang, 'label.noPassengerDetails'))}</i>`)
  } else {
    passengers.forEach((passenger, index) => {
      const number = passenger?.number ?? index + 1
      const booking = clean(passenger?.bookingStatus) || clean(passenger?.bookingStatusNew) || '—'
      const current = clean(passenger?.currentStatus) || clean(passenger?.currentStatusNew) || '—'
      lines.push('', `<b>${escapeHtml(t(lang, 'label.passenger', { number }))}</b>`)
      lines.push(`${t(lang, 'label.booking')}: <code>${escapeHtml(booking)}</code>`)
      lines.push(`${t(lang, 'label.current')}: <code>${escapeHtml(current)}</code>`)

      const coach = clean(passenger?.currentCoachId) || clean(passenger?.coach)
      const berthNo =
        clean(passenger?.currentBerthNo) ||
        (passenger?.berth !== null && passenger?.berth !== undefined ? clean(passenger.berth) : '')
      const berthCode = clean(passenger?.currentBerthCode) || clean(passenger?.bookingBerthCode)
      const berthLabel = berthName(lang, berthCode)
      const seatBits = []
      if (coach) seatBits.push(`${t(lang, 'label.coach')} <b>${escapeHtml(coach)}</b>`)
      if (berthNo) {
        seatBits.push(
          `${t(lang, 'label.berth')} <b>${escapeHtml(berthNo)}</b>${berthLabel ? ` (${escapeHtml(berthLabel)})` : ''}`,
        )
      }
      if (seatBits.length) lines.push(`${t(lang, 'label.seat')}: ${seatBits.join(' · ')}`)
    })
  }

  lines.push('', `<i>${escapeHtml(t(lang, 'brand.updated', { time: formatIstTime(now, lang) }))}</i>`)

  return {
    text: lines.join('\n'),
    reply_markup: statusKeyboard(pnr, { payload, lang, botUsername }),
  }
}

/* ------------------------------------------------------------------ */
/* Route card                                                           */
/* ------------------------------------------------------------------ */

function formatStop(stop, number, lang) {
  const code = clean(stop?.StationCode).toUpperCase()
  const name = clean(stop?.StationName) || code || 'Stop'
  const heading = `${String(number).padStart(2, '0')}. <b>${escapeHtml(name)}</b>${
    code && code !== name.toUpperCase() ? ` (${escapeHtml(code)})` : ''
  }`

  const details = []
  if (isUsableTime(stop?.ArrivalTime)) {
    details.push(`${t(lang, 'label.arrival')}: ${escapeHtml(stop.ArrivalTime)}`)
  }
  if (isUsableTime(stop?.DepartureTime)) {
    details.push(`${t(lang, 'label.departure')}: ${escapeHtml(stop.DepartureTime)}`)
  }
  const platform = clean(stop?.ExpectedPlatformNo)
  if (platform) details.push(`${t(lang, 'label.platformShort')}: ${escapeHtml(platform)}`)
  const day = Number(stop?.Day)
  if (Number.isFinite(day) && day > 1) details.push(`${t(lang, 'label.day')} ${day}`)

  const lines = [heading]
  if (details.length) lines.push(details.join(' · '))
  return lines
}

export function formatRoute(
  payload,
  flatStops,
  { now = new Date(), pnr: fallbackPnr = '', lang: rawLang = 'hinglish' } = {},
) {
  const lang = resolveLang(rawLang)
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
  const travelDate = formatTravelDateSafe(payload?.doj || payload?.sourceDoj, lang)

  const lines = []
  lines.push(t(lang, 'route.title'))
  lines.push(`<b>${escapeHtml(trainName)}</b>${trainNo ? ` · Train ${escapeHtml(trainNo)}` : ''}`)
  lines.push(`${stationLabel(fromName, fromCode)} → ${stationLabel(toName, toCode)}`)
  if (travelDate) lines.push(`📅 ${escapeHtml(travelDate)}`)
  lines.push('')

  if (stops.length === 0) {
    lines.push(`<i>${escapeHtml(t(lang, 'route.unavailable'))}</i>`)
  } else {
    if (!betweenEndpoints) {
      lines.push(`<i>${escapeHtml(t(lang, 'route.fallbackNote'))}</i>`, '')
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
      visibleStops.splice(headCount, 0, { note: t(lang, 'route.moreStops', { count: hiddenCount }) })
    }

    visibleStops.forEach((entry, index) => {
      if (entry && entry.note) {
        lines.push(`<i>${escapeHtml(entry.note)}</i>`)
        return
      }
      if (entry === null || !entry) return
      lines.push(...formatStop(entry[0], entry[1], lang))
      if (index < visibleStops.length - 1) lines.push('')
    })
  }

  const footerKey = betweenEndpoints ? 'route.footerStops' : 'route.footerMainStops'
  lines.push(
    '',
    `<i>${escapeHtml(t(lang, footerKey, { count: stops.length, time: formatIstTime(now, lang) }))}</i>`,
  )

  return { text: lines.join('\n'), reply_markup: backKeyboard(pnr, { lang }) }
}

/* ------------------------------------------------------------------ */
/* Live running status                                                  */
/* ------------------------------------------------------------------ */

function delayText(mins) {
  return Math.max(0, Math.round(Number(mins) || 0))
}

function liveStopLine(stop, current, lang) {
  const isCurrent = current && stop.code === current
  const heading = `${isCurrent ? '📍' : '•'} <b>${escapeHtml(stop.name || stop.code)}</b>${
    stop.code && stop.code !== stop.name.toUpperCase() ? ` (${escapeHtml(stop.code)})` : ''
  }${isCurrent ? ` · <i>${escapeHtml(t(lang, 'live.atStation'))}</i>` : ''}`
  const sch = []
  if (stop.arr && isUsableTime(stop.schArr)) sch.push(`${t(lang, 'live.arr')} ${escapeHtml(stop.schArr)}`)
  if (stop.dep && isUsableTime(stop.schDep)) sch.push(`${t(lang, 'live.dep')} ${escapeHtml(stop.schDep)}`)
  const exp = []
  if (stop.arr && isUsableTime(stop.actArr)) exp.push(`${t(lang, 'live.arr')} ${escapeHtml(stop.actArr)}`)
  if (stop.dep && isUsableTime(stop.actDep)) exp.push(`${t(lang, 'live.dep')} ${escapeHtml(stop.actDep)}`)
  const parts = []
  if (sch.length) parts.push(`${t(lang, 'live.sch')}: ${sch.join(' · ')}`)
  if (exp.length) parts.push(`${t(lang, 'live.exp')}: ${exp.join(' · ')}`)
  const delay = Math.max(delayText(stop.delayArr), delayText(stop.delayDep))
  if (delay > 0) parts.push(t(lang, 'live.lateBy', { mins: delay }))
  if (stop.platform && stop.platform !== '-') {
    parts.push(`${t(lang, 'label.platformShort')} ${escapeHtml(stop.platform)}`)
  }
  const lines = [heading]
  if (parts.length) lines.push(parts.join(' · '))
  return lines
}

export function formatLiveStatus(
  data,
  { now = new Date(), lang: rawLang = 'hinglish', trainNo: fallbackTrainNo = '' } = {},
) {
  const lang = resolveLang(rawLang)
  const trainNo = clean(data?.trainNo) || clean(fallbackTrainNo)
  const trainName = titleCase(clean(data?.trainName)) || (trainNo ? `Train ${trainNo}` : 'Train')
  const dateIndian = clean(data?.date?.indian) || clean(data?.dateLabel)
  const dateCompact = clean(data?.date?.compact) || (dateIndian ? isoToCompact(isoDateFromIndian(dateIndian)) : '')
  const dateText = dateIndian ? formatTravelDateSafe(dateIndian, lang) : ''

  const lines = [t(lang, 'live.title')]
  lines.push(`<b>${escapeHtml(trainName)}</b>${trainNo ? ` · Train ${escapeHtml(trainNo)}` : ''}`)
  if (dateText) lines.push(t(lang, 'live.date', { date: escapeHtml(dateText) }))

  const station = stationLabel(data?.currentName, data?.currentCode)
  if (clean(data?.cancelledFrom) && clean(data?.cancelledTo)) {
    lines.push(
      t(lang, 'live.cancelled', {
        from: escapeHtml(data.cancelledFrom),
        to: escapeHtml(data.cancelledTo),
      }),
    )
  } else if (data?.terminated) {
    lines.push(t(lang, 'live.terminated', { station }))
  } else if (!data?.departed) {
    const stations = Array.isArray(data?.stations) ? data.stations : []
    const origin = stations[0]
    const time = clean(origin?.schDep) || clean(origin?.actDep)
    const originLabel = origin ? stationLabel(origin.name, origin.code) : station
    lines.push(
      isUsableTime(time)
        ? t(lang, 'live.notStarted', { station: originLabel, time: escapeHtml(time) })
        : t(lang, 'live.notStartedNoTime'),
    )
  } else {
    const delay = delayText(data?.delayMins)
    lines.push(
      `${t(lang, 'live.position', { station })} · ${delay > 0 ? escapeHtml(t(lang, 'live.lateBy', { mins: delay })) : escapeHtml(t(lang, 'live.onTime'))}`,
    )
  }

  if (clean(data?.lastUpdated)) {
    lines.push(t(lang, 'live.lastUpdated', { time: escapeHtml(clean(data.lastUpdated)) }))
  }

  const stations = Array.isArray(data?.stations) ? data.stations : []
  let upcoming = []
  if (stations.length) {
    if (data?.terminated) {
      upcoming = []
    } else if (data?.departed) {
      const index = stations.findIndex((stop) => stop.code === clean(data?.currentCode).toUpperCase())
      upcoming = index >= 0 ? stations.slice(index, index + 6) : stations.filter((stop) => !stop.travelled).slice(0, 6)
    } else {
      upcoming = stations.slice(0, 6)
    }
  }

  if (upcoming.length) {
    lines.push('', t(lang, 'live.upcomingStops'))
    for (const stop of upcoming) {
      lines.push(...liveStopLine(stop, clean(data?.departed) ? clean(data?.currentCode).toUpperCase() : '', lang))
    }
  } else if (stations.length === 0) {
    lines.push('', `<i>${escapeHtml(t(lang, 'live.noStops'))}</i>`)
  }

  lines.push(
    '',
    `<i>${escapeHtml(t(lang, 'live.footer', { time: formatIstTime(now, lang) }))}</i>`,
    `<i>${escapeHtml(t(lang, 'live.refreshHint'))}</i>`,
  )

  let reply_markup
  if (/^\d{4,5}$/.test(trainNo) && /^\d{8}$/.test(dateCompact)) {
    reply_markup = {
      inline_keyboard: [
        [
          {
            text: t(lang, 'btn.refreshRunning'),
            callback_data: `lv:${trainNo}:${dateCompact}`,
          },
        ],
      ],
    }
  }
  return { text: lines.join('\n'), reply_markup }
}

/* ------------------------------------------------------------------ */
/* Train schedule (/train)                                              */
/* ------------------------------------------------------------------ */

function formatHmDuration(value) {
  const raw = clean(value)
  const match = /^(\d{1,3}):(\d{2})$/.exec(raw)
  if (match) return formatDurationMinutes(Number(match[1]) * 60 + Number(match[2]))
  return raw
}

function runningDaysText(days, lang) {
  if (!days || typeof days !== 'object') return ''
  const labels = WEEKDAY_LABELS[lang] || WEEKDAY_LABELS.hinglish
  const active = RUNNING_DAY_KEYS.map((key, index) => (days[key] ? labels[index] : null)).filter(Boolean)
  if (active.length === 0) return ''
  if (active.length === 7) return lang === 'hi' ? 'रोज़' : 'Daily'
  return active.join(', ')
}

export function formatTrainInfo(
  info,
  { now = new Date(), lang: rawLang = 'hinglish' } = {},
) {
  const lang = resolveLang(rawLang)
  const train = info?.train || {}
  const stops = Array.isArray(info?.stops) ? info.stops : []
  const trainNo = clean(train.trainNo)
  const trainName = titleCase(clean(train.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))

  const lines = [t(lang, 'train.title')]
  lines.push(`<b>${escapeHtml(trainName)}</b>${trainNo ? ` · Train ${escapeHtml(trainNo)}` : ''}`)
  if (train.source || train.destination) {
    lines.push(`${stationLabel(train.source, train.sourceCode)} → ${stationLabel(train.destination, train.destinationCode)}`)
  }

  const days = runningDaysText(train.daysOfRun, lang)
  if (days) lines.push(t(lang, 'train.runsOn', { days: escapeHtml(days) }))
  const classes = Array.isArray(train.classes) ? train.classes : []
  if (classes.length) {
    const text = classes
      .map((code) => {
        const upper = clean(code).toUpperCase()
        const name = className(lang, upper)
        return name && name !== upper ? `${upper} (${name})` : upper
      })
      .join(', ')
    lines.push(t(lang, 'train.classes', { classes: escapeHtml(text) }))
  }
  const duration = formatHmDuration(train.totalDuration)
  if (duration) lines.push(t(lang, 'train.duration', { duration: escapeHtml(duration) }))
  if (clean(train.rating)) lines.push(t(lang, 'train.rating', { rating: escapeHtml(clean(train.rating)) }))

  const mainStops = stops.filter((stop) => stop.main)
  const shownStops = mainStops.length ? mainStops : stops
  const maxShown = 16
  lines.push('', t(lang, 'train.stopsTitle', { count: shownStops.length }))
  if (shownStops.length === 0) {
    lines.push(`<i>${escapeHtml(t(lang, 'train.noStops'))}</i>`)
  } else {
    shownStops.slice(0, maxShown).forEach((stop, index) => {
      lines.push('', ...formatStop(stop, index + 1, lang))
    })
    if (shownStops.length > maxShown) {
      lines.push('', `<i>${escapeHtml(t(lang, 'route.moreStops', { count: shownStops.length - maxShown }))}</i>`)
    }
  }
  lines.push('', `<i>${escapeHtml(t(lang, 'train.footer', { time: formatIstTime(now, lang) }))}</i>`)

  const dateCompact = clean(info?.date?.compact) || isoToCompact(clean(info?.date?.iso))
  const reply_markup =
    /^\d{4,5}$/.test(trainNo) && /^\d{8}$/.test(dateCompact)
      ? {
          inline_keyboard: [
            [{ text: t(lang, 'btn.liveRunning'), callback_data: `lv:${trainNo}:${dateCompact}` }],
          ],
        }
      : undefined
  return { text: lines.join('\n'), ...(reply_markup ? { reply_markup } : {}) }
}

/* ------------------------------------------------------------------ */
/* Trains between stations                                              */
/* ------------------------------------------------------------------ */

export function trainSearchCallback({ from, to, compact, classFilter = 'ALL', page = 0 }) {
  const cls = classFilter && classFilter !== 'ALL' ? classFilter : 'ALL'
  return `tr:${from}:${to}:${compact}:${cls}:${Math.max(0, Number(page) || 0)}`
}

export function classFilterValue(value) {
  const upper = clean(value).toUpperCase()
  return CLASS_FILTERS.includes(upper) ? upper : null
}

function trainClassLine(entry, lang) {
  const availability = entry.availability || t(lang, 'trains.classUnavailable')
  const chance = entry.chance
  const fare = clean(entry.fare)
  const cls = escapeHtml(entry.code)
  if (/train departed/i.test(availability)) {
    return `${cls}: ${escapeHtml(t(lang, 'trains.departed'))}`
  }
  if (chance !== null && chance !== undefined && fare) {
    return escapeHtml(t(lang, 'trains.classLine', { cls: entry.code, availability, chance, fare }))
  }
  if (chance !== null && chance !== undefined) {
    return escapeHtml(t(lang, 'trains.classLineNoFare', { cls: entry.code, availability, chance }))
  }
  if (fare) {
    return escapeHtml(t(lang, 'trains.classLineNoChance', { cls: entry.code, availability, fare }))
  }
  return escapeHtml(t(lang, 'trains.classLinePlain', { cls: entry.code, availability }))
}

export function formatTrainsPage({
  from,
  to,
  date,
  trains = [],
  classFilter = '',
  page = 0,
  pageSize = 5,
  now = new Date(),
  lang: rawLang = 'hinglish',
}) {
  const lang = resolveLang(rawLang)
  const filter = classFilterValue(classFilter) || ''
  const fromLabel = `${clean(from?.name) || clean(from?.code || 'From')}${clean(from?.code) ? ` (${clean(from?.code)})` : ''}`
  const toLabel = `${clean(to?.name) || clean(to?.code || 'To')}${clean(to?.code) ? ` (${clean(to?.code)})` : ''}`
  const dateIndian = clean(date?.indian) || clean(date?.label)
  const compact = clean(date?.compact) || (dateIndian ? isoToCompact(isoDateFromIndian(dateIndian)) : '')
  const dateText = dateIndian ? formatTravelDateSafe(dateIndian, lang) : ''
  const fromCode = clean(from?.code).toUpperCase()
  const toCode = clean(to?.code).toUpperCase()

  let list = (Array.isArray(trains) ? trains : []).map((train) => ({
    ...train,
    classes: Array.isArray(train.classes) ? train.classes : [],
  }))
  if (filter) {
    list = list
      .map((train) => ({ ...train, classes: train.classes.filter((entry) => entry.code === filter) }))
      .filter((train) => train.classes.length > 0)
  }
  const upcoming = list.filter((train) => !train.hasDeparted)
  if (upcoming.length > 0) list = upcoming

  const total = list.length
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const currentPage = Math.min(Math.max(0, Number(page) || 0), pages - 1)
  const slice = list.slice(currentPage * pageSize, currentPage * pageSize + pageSize)

  const lines = [t(lang, 'trains.title', { from: escapeHtml(fromLabel), to: escapeHtml(toLabel) })]
  if (dateText) lines.push(t(lang, 'trains.date', { date: escapeHtml(dateText) }))

  if (total === 0) {
    lines.push('', escapeHtml(t(lang, 'trains.noTrains')))
  } else {
    lines.push(t(lang, 'trains.found', { count: total, page: currentPage + 1, pages }))
    slice.forEach((train, index) => {
      const number = currentPage * pageSize + index + 1
      const name = titleCase(train.trainName) || `Train ${train.trainNumber}`
      lines.push('', `<b>${number}. ${escapeHtml(train.trainNumber)} ${escapeHtml(name)}</b>`)
      const timing = []
      if (train.departureTime) timing.push(escapeHtml(train.departureTime))
      if (train.arrivalTime) timing.push(escapeHtml(train.arrivalTime))
      const timingText = timing.length === 2 ? `${timing[0]} → ${timing[1]}` : timing.join(' → ')
      const meta = []
      if (timingText) meta.push(`🕒 ${timingText}`)
      if (Number(train.duration) > 0) meta.push(formatDurationMinutes(train.duration))
      if (train.fromCode && train.toCode) meta.push(`${escapeHtml(train.fromCode)} → ${escapeHtml(train.toCode)}`)
      if (meta.length) lines.push(meta.join(' · '))
      const classLines = train.classes.slice(0, 5).map((entry) => trainClassLine(entry, lang))
      if (classLines.length) lines.push(...classLines)
      else lines.push(`<i>${escapeHtml(t(lang, 'trains.classUnavailable'))}</i>`)
    })
    lines.push('', `<i>${escapeHtml(t(lang, 'trains.footer', { time: formatIstTime(now, lang) }))}</i>`)
  }

  const rows = []
  if (total > 0 && pages > 1) {
    const nav = []
    if (currentPage > 0) {
      nav.push({
        text: t(lang, 'btn.prev'),
        callback_data: trainSearchCallback({ from: fromCode, to: toCode, compact, classFilter: filter || 'ALL', page: currentPage - 1 }),
      })
    }
    if (currentPage < pages - 1) {
      nav.push({
        text: t(lang, 'btn.next'),
        callback_data: trainSearchCallback({ from: fromCode, to: toCode, compact, classFilter: filter || 'ALL', page: currentPage + 1 }),
      })
    }
    if (nav.length) rows.push(nav)
  }
  if (fromCode && toCode && compact) {
    rows.push([
      {
        text: t(lang, 'btn.refresh'),
        callback_data: trainSearchCallback({ from: fromCode, to: toCode, compact, classFilter: filter || 'ALL', page: currentPage }),
      },
    ])
  }

  return {
    text: lines.join('\n'),
    ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
    page: currentPage,
    pages,
    total,
  }
}

/* ------------------------------------------------------------------ */
/* Station search + live station board                                  */
/* ------------------------------------------------------------------ */

export function formatStationSearch(
  query,
  stations,
  { now = new Date(), lang: rawLang = 'hinglish' } = {},
) {
  const lang = resolveLang(rawLang)
  const list = Array.isArray(stations) ? stations.slice(0, 10) : []
  const lines = [t(lang, 'station.title', { query: escapeHtml(query) }), '']
  if (list.length === 0) {
    lines.push(escapeHtml(t(lang, 'station.none')))
  } else {
    list.forEach((station, index) => {
      const place = [station.city, station.state].filter(Boolean).join(', ')
      lines.push(
        `${index + 1}. <b>${escapeHtml(station.name || station.code)}</b> (${escapeHtml(station.code)})${place ? `\n   ${escapeHtml(place)}` : ''}`,
      )
    })
    lines.push('', `<i>${escapeHtml(t(lang, 'station.boardHint'))}</i>`)
    lines.push('', `<i>${escapeHtml(t(lang, 'station.footer', { count: list.length, time: formatIstTime(now, lang) }))}</i>`)
  }

  const rows = []
  for (let index = 0; index < Math.min(list.length, 6); index += 2) {
    rows.push(
      list.slice(index, index + 2).map((station) => ({
        text: t(lang, 'btn.board', { code: station.code }),
        callback_data: `bd:${station.code}:4`,
      })),
    )
  }
  return {
    text: lines.join('\n'),
    ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
  }
}

function boardDelayLabel(value, lang) {
  const raw = clean(value)
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw)
  if (!match) return raw || '—'
  const total = Number(match[1]) * 60 + Number(match[2])
  return total === 0 ? t(lang, 'live.onTime') : formatDurationMinutes(total)
}

export function formatStationBoard(
  board,
  { now = new Date(), lang: rawLang = 'hinglish', hours = null, stationCode = '' } = {},
) {
  const lang = resolveLang(rawLang)
  const code = clean(board?.stationCode || stationCode).toUpperCase()
  const name = clean(board?.stationName) || code
  const windowHours = hours === 2 || hours === 4 ? hours : board?.hours === 2 ? 2 : 4
  const trains = Array.isArray(board?.trains) ? board.trains : []
  const shown = trains.slice(0, 12)

  const station = `${escapeHtml(name)}${code ? ` (${escapeHtml(code)})` : ''}`
  const lines = [t(lang, 'board.title', { station }), t(lang, 'board.window', { hours: windowHours }), '']
  if (shown.length === 0) {
    lines.push(escapeHtml(t(lang, 'board.none')))
  } else {
    shown.forEach((train, index) => {
      lines.push(t(lang, 'board.line', { trainNo: escapeHtml(train.trainNo), trainName: escapeHtml(titleCase(train.trainName)) }))
      const values = {
        schArr: escapeHtml(train.schArr || '-'),
        schDep: escapeHtml(train.schDep || '-'),
        expArr: escapeHtml(train.expArr || '-'),
        expDep: escapeHtml(train.expDep || '-'),
        delay: escapeHtml(boardDelayLabel(train.delay, lang)),
        platform: escapeHtml(train.platform || '-'),
      }
      const usePlatform = train.platform && train.platform !== '-'
      lines.push(t(lang, usePlatform ? 'board.timing' : 'board.timingNoPf', values))
      if (index < shown.length - 1) lines.push('')
    })
    if (trains.length > shown.length) {
      lines.push('', `<i>${escapeHtml(t(lang, 'board.more', { count: trains.length - shown.length }))}</i>`)
    }
  }
  lines.push('', `<i>${escapeHtml(t(lang, 'board.footer', { count: trains.length, time: formatIstTime(now, lang) }))}</i>`)

  const callbackCode = code || clean(stationCode).toUpperCase()
  const reply_markup = /^[A-Z0-9]{2,6}$/.test(callbackCode)
    ? {
        inline_keyboard: [
          [
            {
              text: t(lang, 'btn.boardRefresh'),
              callback_data: `bd:${callbackCode}:${windowHours}`,
            },
          ],
        ],
      }
    : undefined
  return { text: lines.join('\n'), ...(reply_markup ? { reply_markup } : {}) }
}

/* ------------------------------------------------------------------ */
/* Multi-PNR summary                                                    */
/* ------------------------------------------------------------------ */

export function formatMultiPnr(
  items,
  { now = new Date(), lang: rawLang = 'hinglish', botUsername = 'pnr_statusbot', total = null } = {},
) {
  const lang = resolveLang(rawLang)
  const allItems = Array.isArray(items) ? items : []
  const list = allItems.slice(0, MAX_MULTI_PNRS)
  const totalCount = Math.max(list.length, Number(total) || 0)
  const lines = [t(lang, 'multi.title', { count: totalCount }), '']
  const buttons = []

  list.forEach((item, index) => {
    const pnr = clean(item.pnr)
    lines.push(`🚆 <b>PNR ${escapeHtml(pnr)}</b>`)
    if (item.error || !item.payload) {
      lines.push(escapeHtml(t(lang, 'multi.failed')))
    } else {
      const payload = item.payload
      const trainNo = clean(payload.trainNo)
      const trainName = titleCase(clean(payload.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
      lines.push(`<b>${escapeHtml(trainName)}</b>${trainNo ? ` · Train ${escapeHtml(trainNo)}` : ''}`)
      const dateText = formatTravelDateSafe(payload.doj || payload.sourceDoj, lang)
      const fromCode = clean(payload.boardingPoint || payload.from).toUpperCase()
      const toCode = clean(payload.to || payload.reservationUpto).toUpperCase()
      const fromName = clean(payload.boardingStationName) || clean(payload.sourceName) || fromCode
      const toName = clean(payload.reservationUptoName) || clean(payload.destinationName) || toCode
      if (dateText || fromName || toName) {
        lines.push(
          [dateText ? `📅 ${escapeHtml(dateText)}` : '', fromName || toName ? `${escapeHtml(fromName)} → ${escapeHtml(toName)}` : '']
            .filter(Boolean)
            .join(' · '),
        )
      }
      const travelClass = clean(payload.class).toUpperCase()
      const chart = payload.chartPrepared === true ? t(lang, 'label.prepared') : t(lang, 'label.notPrepared')
      lines.push(
        [travelClass ? `🎫 ${escapeHtml(travelClass)}` : '', `📋 ${escapeHtml(chart)}`].filter(Boolean).join(' · '),
      )
      const cancelled =
        payload.trainCancelledFlag === true ||
        payload.trainCancelledFlag === 'true' ||
        payload.trainCancelledFlag === 1
      if (cancelled) lines.push(t(lang, 'label.trainCancelled'))
      const passengers = Array.isArray(payload.passengerStatus) ? payload.passengerStatus : []
      passengers.slice(0, 6).forEach((passenger, pIndex) => {
        const number = passenger?.number ?? pIndex + 1
        const current = clean(passenger?.currentStatus) || clean(passenger?.currentStatusNew) || clean(passenger?.bookingStatus) || '—'
        lines.push(`👤 ${escapeHtml(t(lang, 'label.passenger', { number }))}: <code>${escapeHtml(current)}</code>`)
      })
    }
    if (index < list.length - 1) lines.push('')
    if (item.payload) {
      buttons.push([
        { text: `🔄 ${pnr}`, callback_data: `st:${pnr}` },
        { text: `🛤 ${pnr}`, callback_data: `rt:${pnr}` },
      ])
    }
  })

  if (totalCount > list.length) {
    lines.push('', `<i>${escapeHtml(t(lang, 'multi.truncated', { count: list.length }))}</i>`)
  }
  lines.push('', `<i>${escapeHtml(t(lang, 'multi.refreshHint'))}</i>`)
  lines.push(`<i>${escapeHtml(t(lang, 'brand.updated', { time: formatIstTime(now, lang) }))}</i>`)
  return {
    text: lines.join('\n'),
    ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}),
  }
}

/* ------------------------------------------------------------------ */
/* Tracking snapshots, alerts and reminders                             */
/* ------------------------------------------------------------------ */

export function snapshotFromPayload(payload) {
  const cancelled =
    payload?.trainCancelledFlag === true ||
    payload?.trainCancelledFlag === 'true' ||
    payload?.trainCancelledFlag === 1
  const passengers = (Array.isArray(payload?.passengerStatus) ? payload.passengerStatus : []).map(
    (passenger, index) => ({
      number: passenger?.number ?? index + 1,
      bookingStatus: clean(passenger?.bookingStatus) || clean(passenger?.bookingStatusNew),
      currentStatus: clean(passenger?.currentStatus) || clean(passenger?.currentStatusNew),
      coach: clean(passenger?.currentCoachId) || clean(passenger?.coach),
      berth: clean(passenger?.currentBerthNo) || (passenger?.berth ?? ''),
      berthCode: clean(passenger?.currentBerthCode) || clean(passenger?.bookingBerthCode),
    }),
  )
  return {
    trainNo: clean(payload?.trainNo),
    trainName: clean(payload?.trainName),
    doj: clean(payload?.doj || payload?.sourceDoj),
    chartPrepared: payload?.chartPrepared === true,
    trainCancelled: cancelled,
    cancelledFrom: clean(payload?.cncldFrmStn),
    cancelledTo: clean(payload?.cncldToStn),
    platform: clean(payload?.expectedPlatformNo),
    passengers,
  }
}

function passengerText(passenger) {
  const status = passenger.currentStatus || passenger.bookingStatus || '—'
  const seat = [passenger.coach, passenger.berth].filter(Boolean).join(' ')
  return seat && !status.includes(passenger.coach || '\u0000') ? `${status} (${seat})` : status
}

function samePassenger(a, b) {
  return (
    (a.bookingStatus || '') === (b.bookingStatus || '') &&
    (a.currentStatus || '') === (b.currentStatus || '') &&
    (a.coach || '') === (b.coach || '') &&
    String(a.berth ?? '') === String(b.berth ?? '')
  )
}

export function diffSnapshots(previous, current) {
  const changes = []
  if (!current) return changes
  if (!previous) {
    changes.push({ type: 'new' })
    return changes
  }
  if (!previous.chartPrepared && current.chartPrepared) changes.push({ type: 'chart' })
  if (!previous.trainCancelled && current.trainCancelled) changes.push({ type: 'cancelled' })
  if (previous.trainCancelled && !current.trainCancelled) changes.push({ type: 'uncancelled' })

  const prevPassengers = Array.isArray(previous.passengers) ? previous.passengers : []
  const currPassengers = Array.isArray(current.passengers) ? current.passengers : []
  const prevByNumber = new Map(prevPassengers.map((passenger) => [String(passenger.number), passenger]))
  for (const passenger of currPassengers) {
    const before = prevByNumber.get(String(passenger.number))
    if (!before) {
      changes.push({ type: 'passenger_added', number: passenger.number, status: passengerText(passenger) })
    } else if (!samePassenger(before, passenger)) {
      changes.push({
        type: 'passenger_changed',
        number: passenger.number,
        from: passengerText(before),
        to: passengerText(passenger),
      })
    }
    prevByNumber.delete(String(passenger.number))
  }
  for (const removed of prevByNumber.values()) {
    changes.push({ type: 'passenger_removed', number: removed.number })
  }
  return changes
}

export function hasSnapshotChanges(previous, current) {
  return diffSnapshots(previous, current).length > 0
}

export function formatTrackAlert(
  payload,
  previous,
  { now = new Date(), lang: rawLang = 'hinglish', pnr: fallbackPnr = '', botUsername = 'pnr_statusbot' } = {},
) {
  const lang = resolveLang(rawLang)
  const current = snapshotFromPayload(payload)
  const changes = diffSnapshots(previous, current)
  const pnr = clean(payload?.pnr) || clean(fallbackPnr)
  const trainNo = clean(payload?.trainNo) || current.trainNo
  const trainName = titleCase(clean(payload?.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
  const dateText = formatTravelDateSafe(payload?.doj || payload?.sourceDoj, lang)
  const lines = [t(lang, 'alert.title', { pnr: escapeHtml(pnr) })]
  lines.push(
    t(lang, 'alert.trainLine', {
      train: `<b>${escapeHtml(trainName)}</b>${trainNo ? ` (${escapeHtml(trainNo)})` : ''}`,
      date: escapeHtml(dateText || '—'),
    }),
  )
  lines.push('')
  for (const change of changes) {
    if (change.type === 'chart') lines.push(t(lang, 'alert.chartPrepared'))
    else if (change.type === 'cancelled') lines.push(t(lang, 'alert.trainCancelled'))
    else if (change.type === 'uncancelled') lines.push(t(lang, 'alert.trainUncancelled'))
    else if (change.type === 'passenger_changed') {
      lines.push(
        t(lang, 'alert.passengerChanged', {
          number: escapeHtml(change.number),
          from: escapeHtml(change.from),
          to: escapeHtml(change.to),
        }),
      )
    } else if (change.type === 'passenger_added') {
      lines.push(
        t(lang, 'alert.passengerAdded', {
          number: escapeHtml(change.number),
          status: escapeHtml(change.status),
        }),
      )
    } else if (change.type === 'passenger_removed') {
      lines.push(t(lang, 'alert.passengerRemoved', { number: escapeHtml(change.number) }))
    }
  }
  lines.push('', `<i>${escapeHtml(t(lang, 'alert.footer', { time: formatIstTime(now, lang) }))}</i>`)
  return {
    text: lines.join('\n'),
    reply_markup: statusKeyboard(pnr, { payload, lang, botUsername }),
  }
}

export function formatReminder(
  trip,
  { kind = 'tomorrow', now = new Date(), lang: rawLang = 'hinglish', botUsername = 'pnr_statusbot' } = {},
) {
  const lang = resolveLang(rawLang)
  const dateText = formatTravelDateSafe(trip?.doj, lang)
  const trainNo = clean(trip?.trainNo)
  const trainName = titleCase(clean(trip?.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
  const fromCode = clean(trip?.fromCode || trip?.from).toUpperCase()
  const toCode = clean(trip?.toCode || trip?.to).toUpperCase()
  const fromName = clean(trip?.fromName) || fromCode
  const toName = clean(trip?.toName) || toCode
  const departure = clean(trip?.departureTime)
  const title = t(lang, kind === 'today' ? 'alert.reminderTodayTitle' : 'alert.reminderTomorrowTitle')
  const lines = [
    title,
    '',
    t(lang, 'alert.reminderBody', {
      pnr: escapeHtml(trip?.pnr || '—'),
      train: `${escapeHtml(trainName)}${trainNo ? ` (${escapeHtml(trainNo)})` : ''}`,
      route: `${stationLabel(fromName, fromCode)} → ${stationLabel(toName, toCode)}`,
      date: escapeHtml(dateText || '—'),
      departure: departure
        ? escapeHtml(t(lang, 'alert.reminderDeparture', { time: departure }))
        : '',
    }),
    '',
    `<i>${escapeHtml(t(lang, 'alert.reminderHint'))}</i>`,
    `<i>${escapeHtml(t(lang, 'brand.updated', { time: formatIstTime(now, lang) }))}</i>`,
  ]
  const syntheticPayload = {
    pnr: trip?.pnr,
    trainNo,
    trainName: trip?.trainName,
    doj: trip?.doj,
  }
  return {
    text: lines.join('\n'),
    reply_markup: statusKeyboard(clean(trip?.pnr), { payload: syntheticPayload, lang, botUsername }),
  }
}

export function formatCardCaption(payload, { pnr: fallbackPnr = '', lang: rawLang = 'hinglish' } = {}) {
  const lang = resolveLang(rawLang)
  const pnr = clean(payload?.pnr) || clean(fallbackPnr)
  const trainNo = clean(payload?.trainNo)
  const trainName = titleCase(clean(payload?.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
  const dateText = formatTravelDateSafe(payload?.doj || payload?.sourceDoj, lang)
  const fromCode = clean(payload?.boardingPoint || payload?.from).toUpperCase()
  const toCode = clean(payload?.to || payload?.reservationUpto).toUpperCase()
  const fromName = clean(payload?.boardingStationName) || clean(payload?.sourceName) || fromCode
  const toName = clean(payload?.reservationUptoName) || clean(payload?.destinationName) || toCode
  const route = [fromCode, toCode].filter(Boolean).join(' → ')
  return t(lang, 'card.caption', {
    pnr: escapeHtml(pnr),
    train: `${escapeHtml(trainName)}${trainNo ? ` (${escapeHtml(trainNo)})` : ''}`,
    date: escapeHtml(dateText || '—'),
    route: escapeHtml(route || [fromName, toName].filter(Boolean).join(' → ') || '—'),
  })
}

/* ------------------------------------------------------------------ */
/* Tracked PNRs, saved trips and offline trip snapshots                 */
/* ------------------------------------------------------------------ */

function entryTrainText(entry) {
  const trainNo = clean(entry?.trainNo)
  const trainName = titleCase(clean(entry?.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
  return `${escapeHtml(trainName)}${trainNo ? ` · Train ${escapeHtml(trainNo)}` : ''}`
}

function entryRouteText(entry) {
  const from = clean(entry?.fromName) || clean(entry?.fromCode).toUpperCase()
  const to = clean(entry?.toName) || clean(entry?.toCode).toUpperCase()
  if (!from && !to) return '—'
  return `${escapeHtml(from || '—')} → ${escapeHtml(to || '—')}`
}

function entryDateText(entry, lang) {
  const date = formatTravelDateSafe(entry?.doj, lang)
  return date ? escapeHtml(date) : '—'
}

function snapshotPrimaryStatus(snapshot, lang) {
  if (!snapshot) return ''
  const passenger = Array.isArray(snapshot.passengers) ? snapshot.passengers[0] : null
  const status = clean(passenger?.currentStatus) || clean(passenger?.bookingStatus)
  if (status) return status
  if (snapshot.trainCancelled) return t(lang, 'label.trainCancelled').replace(/<[^>]+>/g, '')
  return '—'
}

export function formatTrackedList(
  state,
  { now = new Date(), lang: rawLang = 'hinglish' } = {},
) {
  const lang = resolveLang(rawLang)
  const list = Array.isArray(state?.tracked) ? state.tracked : []
  if (list.length === 0) return { text: t(lang, 'track.empty') }

  const lines = [t(lang, 'track.listTitle', { count: list.length })]
  const rows = []
  list.forEach((entry) => {
    const pnr = clean(entry.pnr)
    if (!/^\d{10}$/.test(pnr)) return
    const label = clean(entry.label)
    lines.push(
      '',
      t(lang, 'track.itemTitle', {
        pnr: escapeHtml(pnr),
        label: label ? ` · <b>${escapeHtml(label)}</b>` : '',
      }),
    )
    lines.push(
      t(lang, 'track.itemLine', {
        train: entryTrainText(entry),
        route: entryRouteText(entry),
        date: entryDateText(entry, lang),
      }),
    )
    if (entry.snapshot) {
      const checkedDate = new Date(entry.lastCheckedAt || entry.addedAt || now)
      lines.push(
        t(lang, 'track.itemStatus', {
          status: escapeHtml(snapshotPrimaryStatus(entry.snapshot, lang)),
          checked: escapeHtml(
            Number.isNaN(checkedDate.getTime())
              ? '—'
              : formatIstTime(checkedDate, lang),
          ),
        }),
      )
    } else {
      lines.push(`<i>${escapeHtml(t(lang, 'track.itemNoSnapshot'))}</i>`)
    }
    rows.push([
      {
        text: `${t(lang, 'btn.viewStatus')} · ${pnr}`,
        callback_data: `st:${pnr}`,
      },
      { text: t(lang, 'btn.untrack'), callback_data: `ut:${pnr}` },
    ])
  })
  lines.push('', `<i>${escapeHtml(t(lang, 'brand.updated', { time: formatIstTime(now, lang) }))}</i>`)
  return {
    text: lines.join('\n'),
    ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
  }
}

export function formatSavedTrips(
  state,
  { now = new Date(), lang: rawLang = 'hinglish' } = {},
) {
  const lang = resolveLang(rawLang)
  const list = Array.isArray(state?.trips) ? state.trips : []
  if (list.length === 0) return { text: t(lang, 'trip.empty') }

  const lines = [t(lang, 'trip.listTitle', { count: list.length })]
  const rows = []
  list.forEach((trip, index) => {
    const pnr = clean(trip.pnr)
    if (!/^\d{10}$/.test(pnr)) return
    const label = clean(trip.label) || t(lang, 'trip.labelDefault')
    lines.push(
      '',
      t(lang, 'trip.listItem', {
        number: index + 1,
        label: escapeHtml(label),
        pnr: escapeHtml(pnr),
        train: entryTrainText(trip),
        route: entryRouteText(trip),
        date: entryDateText(trip, lang),
      }),
    )
    rows.push([
      { text: t(lang, 'btn.viewTrip'), callback_data: `vt:${pnr}` },
      { text: t(lang, 'btn.unsave'), callback_data: `us:${pnr}` },
    ])
  })
  lines.push('', `<i>${escapeHtml(t(lang, 'brand.updated', { time: formatIstTime(now, lang) }))}</i>`)
  return {
    text: lines.join('\n'),
    ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
  }
}

export function formatTripOffline(
  trip,
  { now = new Date(), lang: rawLang = 'hinglish' } = {},
) {
  const lang = resolveLang(rawLang)
  const pnr = clean(trip?.pnr)
  const label = clean(trip?.label) || t(lang, 'trip.labelDefault')
  const body = t(lang, 'trip.viewOffline', {
    train: entryTrainText(trip),
    date: entryDateText(trip, lang),
    route: entryRouteText(trip),
    cls: escapeHtml(clean(trip?.travelClass).toUpperCase() || '—'),
    dep: escapeHtml(clean(trip?.departureTime) || '—'),
  })
  return {
    text: [
      t(lang, 'trip.viewTitle', { label: escapeHtml(label), pnr: escapeHtml(pnr) }),
      '',
      body,
      '',
      `<i>${escapeHtml(t(lang, 'brand.updated', { time: formatIstTime(now, lang) }))}</i>`,
    ].join('\n'),
  }
}

export { className, normalizeLang, quotaName }
