/**
 * PNG status card for RailChai.
 *
 * The card is composed as a Satori element tree, rendered to SVG, then
 * rasterised to PNG with sharp. Satori embeds text as vector paths, so the
 * PNG is independent of fonts installed on the server; the two RailChai
 * fonts bundled in assets/fonts (Latin + Devanagari) are enough for Hinglish,
 * Hindi and English cards.
 */
import fs from 'node:fs/promises'

import {
  formatIstTime,
  formatTravelDate,
  isoToIndian,
} from './dates.js'
import { berthName, className, quotaName, resolveLang, t } from './i18n.js'

const CARD_WIDTH = 1080
const FONT_SANS = 'RailChai Sans'
const FONT_DEVANAGARI = 'RailChai Devanagari'

export class CardError extends Error {
  constructor(message, code = 'card_failed') {
    super(message)
    this.name = 'CardError'
    this.code = code
  }
}

const clean = (value) =>
  value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()

function titleCase(value) {
  return clean(value)
    .toLowerCase()
    .split(' ')
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ')
}

function decodeEntities(value) {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
}

/** Converts a catalog string (HTML + emoji) into plain card text. */
function plain(value) {
  return decodeEntities(String(value ?? '').replace(/<[^>]*>/g, ''))
    .replace(/[\u{1F000}-\u{1FAFF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function labelText(lang, key, vars = {}) {
  return plain(t(lang, key, vars)).replace(/:\s*$/, '')
}

function element(type, style, children) {
  const props = { style }
  if (children !== undefined) props.children = children
  return { type, props }
}

function text(value, style) {
  return element('div', style, value)
}

function dayDifference(from, to) {
  const parse = (value) => {
    const raw = clean(value)
    if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) {
      return Date.UTC(Number(raw.slice(6, 10)), Number(raw.slice(3, 5)) - 1, Number(raw.slice(0, 2)))
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return Date.UTC(Number(raw.slice(0, 4)), Number(raw.slice(5, 7)) - 1, Number(raw.slice(8, 10)))
    }
    return null
  }
  const start = parse(from)
  const end = parse(to)
  if (start === null || end === null) return 0
  return Math.max(0, Math.round((end - start) / 86_400_000))
}

function stationText(name, code) {
  const safeName = clean(name)
  const safeCode = clean(code).toUpperCase()
  if (safeName && safeCode && safeName.toUpperCase() !== safeCode) return `${safeName} (${safeCode})`
  return safeName || safeCode || '—'
}

function statusColor(value) {
  const status = clean(value).toUpperCase()
  if (/^CNF|CONFIRMED/.test(status)) return '#126149'
  if (/^RAC/.test(status)) return '#9A5A00'
  if (/^WL|WAITLIST|GNWL|PQWL|RLWL|TQWL|CAN\//.test(status)) return '#A3372A'
  if (/^CAN|CANCEL/.test(status)) return '#A3372A'
  return '#17243B'
}

function travelDateText(payload, lang) {
  const raw = clean(payload?.doj || payload?.sourceDoj)
  if (!raw) return ''
  const indian = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? isoToIndian(raw) : raw
  return formatTravelDate(indian, lang)
}

function buildInfoRows(payload, lang) {
  const rows = []
  const dateText = travelDateText(payload, lang)
  if (dateText) rows.push({ label: labelText(lang, 'label.journeyDate'), value: dateText })

  const travelClass = clean(payload?.class).toUpperCase()
  const quota = clean(payload?.quota).toUpperCase()
  if (travelClass || quota) {
    const clsName = travelClass ? className(lang, travelClass) : ''
    const classValue = travelClass
      ? `${travelClass}${clsName && clsName !== travelClass ? ` (${clsName})` : ''}`
      : ''
    const quotaValue = quota ? quotaName(lang, quota) : ''
    rows.push({
      label: labelText(lang, 'label.class'),
      value: [classValue, quotaValue].filter(Boolean).join(' · '),
    })
  }

  const fromCode = clean(payload?.boardingPoint || payload?.from).toUpperCase()
  const toCode = clean(payload?.to || payload?.reservationUpto).toUpperCase()
  const fromName = clean(payload?.boardingStationName) || clean(payload?.sourceName) || fromCode
  const toName = clean(payload?.reservationUptoName) || clean(payload?.destinationName) || toCode
  if (fromName || toName) {
    rows.push({
      label: labelText(lang, 'label.route'),
      value: `${stationText(fromName, fromCode)}  ›  ${stationText(toName, toCode)}`,
    })
  }

  const dep = clean(payload?.departureTime)
  const arr = clean(payload?.arrivalTime)
  const dayOffset = dayDifference(payload?.sourceDoj || payload?.doj, payload?.destinationDoj)
  const timing = []
  if (dep) timing.push(`${labelText(lang, 'label.departure')} ${dep}`)
  if (arr) {
    const unit = dayOffset > 1 ? labelText(lang, 'label.days') : labelText(lang, 'label.dayLower')
    timing.push(`${labelText(lang, 'label.arrival')} ${arr}${dayOffset > 0 ? ` (+${dayOffset} ${unit})` : ''}`)
  }
  if (timing.length) rows.push({ label: labelText(lang, 'label.timing'), value: timing.join('  ·  ') })

  const platform = clean(payload?.expectedPlatformNo)
  if (platform) rows.push({ label: labelText(lang, 'label.platform'), value: platform })

  if (payload?.chartPrepared === true) {
    rows.push({ label: labelText(lang, 'label.chart'), value: labelText(lang, 'label.prepared') })
  } else if (payload?.chartPrepared === false) {
    rows.push({ label: labelText(lang, 'label.chart'), value: labelText(lang, 'label.notPrepared') })
  }

  const fare = clean(payload?.bookingFare) || clean(payload?.ticketFare)
  if (/^\d+(?:\.\d+)?$/.test(fare)) {
    rows.push({ label: labelText(lang, 'label.fare'), value: `₹${fare}` })
  }

  return rows
}

function buildPassengers(payload, lang) {
  const source = Array.isArray(payload?.passengerStatus) ? payload.passengerStatus : []
  return source.map((passenger, index) => {
    const number = passenger?.number ?? index + 1
    const booking = clean(passenger?.bookingStatus) || clean(passenger?.bookingStatusNew) || '—'
    const current = clean(passenger?.currentStatus) || clean(passenger?.currentStatusNew) || '—'
    const coach = clean(passenger?.currentCoachId) || clean(passenger?.coach)
    const berthNo =
      clean(passenger?.currentBerthNo) ||
      (passenger?.berth !== null && passenger?.berth !== undefined ? clean(passenger.berth) : '')
    const berthCode = clean(passenger?.currentBerthCode) || clean(passenger?.bookingBerthCode)
    const berthLabel = berthName(lang, berthCode)
    const seatBits = []
    if (coach) seatBits.push(`${labelText(lang, 'label.coach')} ${coach}`)
    if (berthNo) {
      seatBits.push(`${labelText(lang, 'label.berth')} ${berthNo}${berthLabel ? ` (${plain(berthLabel)})` : ''}`)
    }
    return {
      title: labelText(lang, 'label.passenger', { number }),
      booking,
      current,
      seat: seatBits.join('  ·  '),
    }
  })
}

let fontsPromise = null
let rendererPromise = null

async function loadFonts() {
  if (!fontsPromise) {
    fontsPromise = Promise.all([
      fs.readFile(new URL('../assets/fonts/RailChaiSans-Regular.ttf', import.meta.url)),
      fs.readFile(new URL('../assets/fonts/RailChaiDevanagari-Regular.ttf', import.meta.url)),
    ]).then(([sans, devanagari]) => [
      { name: FONT_SANS, data: sans, weight: 400, style: 'normal' },
      { name: FONT_SANS, data: sans, weight: 700, style: 'normal' },
      { name: FONT_DEVANAGARI, data: devanagari, weight: 400, style: 'normal' },
      { name: FONT_DEVANAGARI, data: devanagari, weight: 700, style: 'normal' },
    ])
    fontsPromise.catch(() => {
      fontsPromise = null
    })
  }
  return fontsPromise
}

async function loadRenderer() {
  if (!rendererPromise) {
    rendererPromise = Promise.all([import('satori'), import('sharp')]).then(([satori, sharp]) => ({
      satori: satori.default ?? satori,
      sharp: sharp.default ?? sharp,
    }))
    rendererPromise.catch(() => {
      rendererPromise = null
    })
  }
  return rendererPromise
}

export function buildStatusCard(payload, { lang: rawLang = 'hinglish', now = new Date(), pnr: fallbackPnr = '', botUsername = 'pnr_statusbot' } = {}) {
  const lang = resolveLang(rawLang)
  const pnr = clean(payload?.pnr) || clean(fallbackPnr) || '—'
  const trainNo = clean(payload?.trainNo)
  const trainName = titleCase(clean(payload?.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
  const cancelled =
    payload?.trainCancelledFlag === true ||
    payload?.trainCancelledFlag === 'true' ||
    payload?.trainCancelledFlag === 1

  const infoRows = buildInfoRows(payload, lang)
  const passengers = buildPassengers(payload, lang)
  const footerLeft = plain(t(lang, 'brand.updated', { time: formatIstTime(now, lang) }))
  const username = clean(botUsername).replace(/^@/, '') || 'pnr_statusbot'

  // Generous height estimate; a flex spacer keeps the footer at the bottom.
  const longestInfo = Math.max(0, ...infoRows.map((row) => `${row.label}  ${row.value}`.length))
  const extraInfo = longestInfo > 58 ? 36 : 0
  const height = Math.max(
    1040,
    94 + 54 + 28 + 30 + 76 + 54 + 34 + (cancelled ? 74 : 8) + 26 + 52 + infoRows.length * 46 + Math.max(0, infoRows.length - 1) * 14 + extraInfo + 28 + 42 +
      (passengers.length > 0 ? passengers.length * 166 + (passengers.length - 1) * 14 : 62) + 26 + 28 + 40,
  )

  const children = []

  // Top bar
  children.push(
    element(
      'div',
      { display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
      [
        element(
          'div',
          {
            display: 'flex',
            backgroundColor: '#D95B2B',
            borderRadius: '999px',
            padding: '8px 24px',
            color: '#FFFFFF',
            fontSize: '30px',
            fontWeight: 700,
            lineHeight: 1.2,
          },
          'RailChai',
        ),
        text(plain(t(lang, 'card.header')), {
          fontSize: '24px',
          color: '#8B6F56',
          letterSpacing: '0.4px',
        }),
      ],
    ),
  )

  // Hero: PNR + train
  const hero = [
    text('PNR', { fontSize: '23px', fontWeight: 700, color: '#B46A34', letterSpacing: '4px', lineHeight: 1.2 }),
    text(pnr, {
      fontSize: pnr.length > 12 ? '48px' : '64px',
      fontWeight: 700,
      color: '#17243B',
      letterSpacing: '2px',
      lineHeight: 1.15,
      marginTop: '2px',
    }),
    text(trainName, {
      fontSize: '38px',
      fontWeight: 700,
      color: '#17243B',
      lineHeight: 1.25,
      marginTop: '10px',
    }),
  ]
  if (trainNo) {
    hero.push(
      text(`Train ${trainNo}`, {
        fontSize: '26px',
        color: '#8B6F56',
        marginTop: '4px',
        lineHeight: 1.3,
      }),
    )
  }
  children.push(
    element(
      'div',
      { display: 'flex', flexDirection: 'column', marginTop: '26px' },
      hero,
    ),
  )

  if (cancelled) {
    children.push(
      text(plain(t(lang, 'label.trainCancelled')), {
        marginTop: '16px',
        backgroundColor: '#FBE4DE',
        color: '#9E2F20',
        fontSize: '28px',
        fontWeight: 700,
        padding: '14px 24px',
        borderRadius: '16px',
        lineHeight: 1.25,
      }),
    )
  }

  // Info panel
  if (infoRows.length > 0) {
    const rowNodes = infoRows.map((row) =>
      element('div', { display: 'flex', flexDirection: 'row', alignItems: 'flex-start' }, [
        text(row.label, {
          width: '210px',
          flexShrink: 0,
          fontSize: '24px',
          fontWeight: 700,
          color: '#A65A2A',
          lineHeight: 1.35,
          paddingRight: '14px',
        }),
        text(row.value, {
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: 0,
          fontSize: '27px',
          color: '#17243B',
          lineHeight: 1.35,
        }),
      ]),
    )
    children.push(
      element(
        'div',
        {
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: '#FFFFFF',
          borderRadius: '26px',
          padding: '26px 30px',
          marginTop: '24px',
          gap: '14px',
        },
        rowNodes,
      ),
    )
  }

  // Passengers
  children.push(
    text(labelText(lang, 'label.passengers', { count: passengers.length }), {
      fontSize: '29px',
      fontWeight: 700,
      color: '#17243B',
      marginTop: '28px',
      lineHeight: 1.3,
    }),
  )

  if (passengers.length === 0) {
    children.push(
      text(labelText(lang, 'label.noPassengerDetails'), {
        marginTop: '14px',
        backgroundColor: '#FFFFFF',
        borderRadius: '22px',
        padding: '22px 26px',
        fontSize: '25px',
        color: '#7A6A58',
        lineHeight: 1.35,
      }),
    )
  } else {
    for (const passenger of passengers) {
      const topRow = element(
        'div',
        { display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
        [
          text(passenger.title, { fontSize: '27px', fontWeight: 700, color: '#17243B', lineHeight: 1.25 }),
          passenger.seat
            ? text(passenger.seat, {
                fontSize: '21px',
                fontWeight: 700,
                color: '#1C6B4B',
                backgroundColor: '#EAF5EE',
                borderRadius: '999px',
                padding: '6px 16px',
                lineHeight: 1.25,
              })
            : null,
        ].filter(Boolean),
      )
      const statusColumn = (label, value, color) =>
        element('div', { display: 'flex', flexDirection: 'column', flexGrow: 1, flexBasis: 0, gap: '2px' }, [
          text(label, {
            fontSize: '19px',
            fontWeight: 700,
            color: '#8B6F56',
            letterSpacing: '1.2px',
            lineHeight: 1.3,
          }),
          text(value, {
            fontSize: '27px',
            fontWeight: 700,
            color,
            lineHeight: 1.3,
          }),
        ])
      const bottomRow = element('div', { display: 'flex', flexDirection: 'row', gap: '24px' }, [
        statusColumn(labelText(lang, 'label.booking'), passenger.booking, '#17243B'),
        statusColumn(labelText(lang, 'label.current'), passenger.current, statusColor(passenger.current)),
      ])
      children.push(
        element(
          'div',
          {
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: '#FFFFFF',
            borderRadius: '24px',
            padding: '22px 26px',
            marginTop: '14px',
            gap: '14px',
          },
          [topRow, bottomRow],
        ),
      )
    }
  }

  // Spacer + footer
  children.push(element('div', { display: 'flex', flexGrow: 1, minHeight: '16px' }))
  children.push(
    element(
      'div',
      {
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: '18px',
      },
      [
        text(footerLeft, { fontSize: '22px', color: '#8B6F56', lineHeight: 1.3 }),
        text(`t.me/${username}`, { fontSize: '22px', fontWeight: 700, color: '#B46A34', lineHeight: 1.3 }),
      ],
    ),
  )

  return {
    element: element(
      'div',
      {
        width: `${CARD_WIDTH}px`,
        height: `${Math.round(height)}px`,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: '#FFF7EA',
        padding: '50px 54px 40px 54px',
        boxSizing: 'border-box',
        fontFamily: FONT_SANS,
        color: '#17243B',
      },
      children,
    ),
    width: CARD_WIDTH,
    height: Math.round(height),
  }
}

/**
 * Renders the PNG status card. Throws CardError when rendering fails so the
 * handler can show a friendly fallback message.
 */
export async function generateStatusCard(payload, options = {}) {
  if (!payload || typeof payload !== 'object') {
    throw new CardError('No PNR data to draw.', 'invalid_payload')
  }
  const lang = resolveLang(options.lang)

  let fonts
  let renderer
  try {
    ;[fonts, renderer] = await Promise.all([loadFonts(), loadRenderer()])
  } catch {
    throw new CardError('Card renderer is unavailable.', 'renderer')
  }

  const { element: tree, width, height } = buildStatusCard(payload, { ...options, lang })
  let svg
  try {
    svg = await renderer.satori(tree, { width, height, fonts })
  } catch {
    throw new CardError('The card could not be drawn.', 'render')
  }

  try {
    return await renderer.sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer()
  } catch {
    throw new CardError('The card image could not be encoded.', 'encode')
  }
}

export { plain as cardPlainText }
