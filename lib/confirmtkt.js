/**
 * Public train-data web endpoints used by RailChai. They need no API key,
 * are undocumented and can change without notice. All responses are
 * normalised here; user-facing copy never names the upstream provider.
 */
import { randomBytes, randomUUID } from 'node:crypto'

import {
  addDaysIso,
  formatDurationMinutes,
  indianToIso,
  isoToIndian,
  istTodayIso,
  parseDateInput,
} from './dates.js'

const PNR_ENDPOINT = 'https://cttrainsapi.confirmtkt.com/api/v2/ctpro/mweb'
const SCHEDULE_ENDPOINT = 'https://api.confirmtkt.com/api/trains/schedulewithintermediatestn'
const LIVE_ENDPOINT = 'https://api.confirmtkt.com/api/trains/livestatusall'
const TRAINS_SEARCH_ENDPOINT = 'https://cttrainsapi.confirmtkt.com/api/v1/trains/search'
const STATIONS_ENDPOINT = 'https://cttrainsapi.confirmtkt.com/api/v2/trains/stations/auto-suggestion'
const STATION_BOARD_PAGE = 'https://www.confirmtkt.com/train-between-stations'
const REQUEST_TIMEOUT_MS = 9000
const TRAINS_TIMEOUT_MS = 18000
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
const CT_DEVICE_ID = randomUUID()
const STATION_CACHE_TTL_MS = 5 * 60 * 1000
const stationCache = new Map()

export class PnrLookupError extends Error {
  constructor(message, code = 'lookup_failed') {
    super(message)
    this.name = 'PnrLookupError'
    this.code = code
  }
}

export class TrainApiError extends Error {
  constructor(message, code = 'upstream') {
    super(message)
    this.name = 'TrainApiError'
    this.code = code
  }
}

const clean = (value) =>
  value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()

function titleCaseWords(value) {
  return clean(value)
    .toLowerCase()
    .split(' ')
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ')
}

function clampPercent(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isFinite(number)) return null
  return Math.max(0, Math.min(100, Math.round(number)))
}

export function isValidPnr(value) {
  return typeof value === 'string' && /^\d{10}$/.test(value)
}

export function isValidTrainNo(value) {
  return typeof value === 'string' && /^\d{4,5}$/.test(value.trim())
}

/**
 * Converts a raw PNR response into the payload shape the bot uses,
 * or throws a PnrLookupError with a friendly `code`.
 */
export function parsePnrResponse(json, pnr = '') {
  const payload = json?.data?.pnrResponse
  if (!payload || typeof payload !== 'object') {
    throw new PnrLookupError('The live service did not return ticket details.', 'no_payload')
  }

  const rawError = clean(payload.error)
  if (payload.error || !payload.pnr || !payload.trainNo) {
    if (/flushed|not yet generated/i.test(rawError)) {
      throw new PnrLookupError(
        'That PNR has been flushed or its chart is not generated yet.',
        'flushed',
      )
    }
    if (/invalid/i.test(rawError)) {
      throw new PnrLookupError('That PNR is not valid on the live service.', 'invalid')
    }
    throw new PnrLookupError(rawError || 'That PNR could not be read live.', 'unreadable')
  }

  return {
    ...payload,
    pnr: clean(payload.pnr) || pnr,
    trainNo: String(payload.trainNo),
  }
}

async function requestJson(
  url,
  init,
  { fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS, errorClass = PnrLookupError } = {},
) {
  let response
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new errorClass('The live service timed out.', 'timeout')
    }
    throw new errorClass('The live service could not be reached.', 'network')
  }

  if (response.status === 429) {
    throw new errorClass('The live service is rate-limiting requests.', 'rate_limited')
  }
  if (!response.ok) {
    let detail = ''
    try {
      const body = await response.text()
      try {
        const parsed = JSON.parse(body)
        detail = clean(parsed?.error?.message || parsed?.error || parsed?.message || parsed?.Message)
      } catch {
        detail = clean(body).slice(0, 200)
      }
    } catch {
      detail = ''
    }
    const failure = new errorClass(
      `The live service returned HTTP ${response.status}.`,
      response.status >= 500 ? 'upstream' : 'http',
    )
    failure.detail = detail
    throw failure
  }

  try {
    return await response.json()
  } catch {
    throw new errorClass('The live service returned an unreadable response.', 'bad_response')
  }
}

export async function fetchPnr(pnr, options = {}) {
  const normalized = String(pnr ?? '').trim()
  if (!isValidPnr(normalized)) {
    throw new PnrLookupError('That PNR is not valid.', 'invalid')
  }

  const url = `${PNR_ENDPOINT}/${encodeURIComponent(normalized)}?querysource=ct-web&locale=en&getHighChanceText=true&livePnr=false`
  const json = await requestJson(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: 'ct-web!2$',
        clientid: 'ct-web',
      },
      body: JSON.stringify({ proPlanName: 'CP1', emailId: '', tempToken: '' }),
    },
    options,
  )
  return parsePnrResponse(json, normalized)
}

export function isoDateFromIndian(value, now = new Date()) {
  const raw = clean(value)
  const indian = /^(\d{2})-(\d{2})-(\d{4})$/.exec(raw)
  if (indian) return `${indian[3]}-${indian[2]}-${indian[1]}`
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  return istTodayIso(now)
}

export function flattenSchedule(schedule) {
  const list = []
  for (const main of schedule ?? []) {
    if (!main) continue
    const mainDistance = Number(main.Distance ?? 0)
    list.push({ ...main, main: true, distance: Number.isFinite(mainDistance) ? mainDistance : 0 })
    for (const intermediate of main.intermediateStations ?? []) {
      if (!intermediate) continue
      const distance = Number(intermediate.Distance ?? 0)
      list.push({ ...intermediate, main: false, distance: Number.isFinite(distance) ? distance : 0 })
    }
  }
  list.sort((a, b) => a.distance - b.distance)

  const seen = new Set()
  return list.filter((stop) => {
    const code = clean(stop.StationCode).toUpperCase()
    if (!code || seen.has(code)) return false
    seen.add(code)
    return true
  })
}

function normalizeSchedulePayload(json, trainNo) {
  if (json?.ErrorMsg || !Array.isArray(json?.Schedule) || json.Schedule.length === 0) {
    throw new TrainApiError('Train schedule was not found.', 'not_found')
  }
  const stops = flattenSchedule(json.Schedule)
  if (stops.length === 0) {
    throw new TrainApiError('Train schedule was not found.', 'not_found')
  }
  return {
    train: {
      trainNo: clean(json.TrainNo) || trainNo,
      trainName: clean(json.TrainName),
      source: clean(json.Source),
      sourceCode: clean(json.SourceCode).toUpperCase(),
      destination: clean(json.Destination),
      destinationCode: clean(json.DestinationCode).toUpperCase(),
      daysOfRun: json.DaysOfRun && typeof json.DaysOfRun === 'object' ? json.DaysOfRun : null,
      classes: Array.isArray(json.Classes) ? json.Classes.map((item) => clean(item).toUpperCase()) : [],
      totalDuration: clean(json.TotalDuration),
      trainType: clean(json.TrainType),
      rating: clean(json.Rating),
      hasPantry: json.HasPantry === true,
    },
    stops,
  }
}

/**
 * Full train schedule: train metadata plus flattened stops. Throws
 * TrainApiError with `not_found`, `timeout`, `network`, `upstream` or `http`.
 */
export async function fetchTrainSchedule(trainNo, date, options = {}) {
  const normalized = String(trainNo ?? '').trim()
  if (!isValidTrainNo(normalized)) {
    throw new TrainApiError('That train number is not valid.', 'invalid_train')
  }
  const parsedDate = parseDateInput(date, { now: options.now, defaultToday: true })
  if (!parsedDate) throw new TrainApiError('That date is not valid.', 'invalid_date')

  const url = `${SCHEDULE_ENDPOINT}?date=${parsedDate.iso}&trainNo=${encodeURIComponent(normalized)}&locale=en`
  const json = await requestJson(
    url,
    { method: 'GET', headers: { 'User-Agent': MOBILE_UA, Accept: 'application/json' } },
    { ...options, errorClass: TrainApiError },
  )
  return { ...normalizeSchedulePayload(json, normalized), date: parsedDate }
}

export async function fetchSchedule(trainNo, date, options = {}) {
  try {
    const { stops } = await fetchTrainSchedule(trainNo, date, options)
    return stops
  } catch (error) {
    if (error instanceof TrainApiError) {
      throw new PnrLookupError('Train schedule is not available right now.', 'schedule_unavailable')
    }
    throw error
  }
}

/**
 * Picks the scheduled stops between the ticket's boarding and destination
 * stations. Falls back to the train's major stops if the leg is not found.
 */
export function selectRouteStops(payload, flatStops) {
  const stops = Array.isArray(flatStops) ? flatStops : []
  if (stops.length === 0) return { stops: [], betweenEndpoints: false }

  const fromCode = clean(payload?.boardingPoint || payload?.from).toUpperCase()
  const toCode = clean(payload?.to || payload?.reservationUpto).toUpperCase()
  const fromIndex = stops.findIndex((stop) => clean(stop.StationCode).toUpperCase() === fromCode)
  const toIndex = stops.findIndex((stop) => clean(stop.StationCode).toUpperCase() === toCode)

  if (fromIndex >= 0 && toIndex > fromIndex) {
    const segment = stops.slice(fromIndex, toIndex + 1)
    const major = segment.filter(
      (stop, index) => stop.main || index === 0 || index === segment.length - 1,
    )
    return { stops: major, betweenEndpoints: true }
  }

  const major = stops.filter((stop) => stop.main)
  return { stops: major.length ? major : stops, betweenEndpoints: false }
}

/* ------------------------------------------------------------------ */
/* Live train running status                                            */
/* ------------------------------------------------------------------ */

function cleanLastUpdated(value) {
  return clean(value)
    .replace(/,\s*\(Disclaimer[\s\S]*$/i, '')
    .replace(/\(Disclaimer[\s\S]*$/i, '')
    .replace(/[,\s]+$/, '')
}

export function parseLiveStatus(json, { trainNo = '' } = {}) {
  const data = json?.data && typeof json.data === 'object' && !json.trainNo ? json.data : json
  const found =
    data?.trainDataFound === 'trainRunningDataFound' &&
    Array.isArray(data?.stations) &&
    data.stations.length > 0
  if (!found) {
    throw new TrainApiError(clean(data?.Error) || 'Live running data is not available.', 'no_data')
  }

  const stations = data.stations
    .filter((station) => station && clean(station.stnCode))
    .map((station) => ({
      code: clean(station.stnCode).toUpperCase(),
      name: clean(station.stnCodeName),
      schArr: clean(station.schArrTime),
      schDep: clean(station.schDepTime),
      actArr: clean(station.actArr),
      actDep: clean(station.actDep),
      delayArr: Number(station.delayArr) || 0,
      delayDep: Number(station.delayDep) || 0,
      platform: clean(station.ExpectedPlatformNo),
      day: Number(station.dayCnt) || 1,
      distance: Number(station.distance) || 0,
      travelled: station.travelled === true,
      arr: station.arr !== false,
      dep: station.dep !== false,
    }))

  return {
    trainNo: clean(data.trainNo) || clean(trainNo),
    trainName: titleCaseWords(clean(data.trainName)),
    found: true,
    departed: data.departed === true,
    terminated: data.terminated === true,
    currentCode: clean(data.curStn).toUpperCase(),
    currentName: clean(data.curStnName),
    delayMins: Math.max(0, Math.round(Number(data.totalLateMins) || 0)),
    cancelledFrom: clean(data.cncldFrmStn).toUpperCase(),
    cancelledTo: clean(data.cncldToStn).toUpperCase(),
    lastUpdated: cleanLastUpdated(data.lastUpdated),
    stations,
  }
}

export async function fetchLiveStatus(trainNo, date, options = {}) {
  const normalized = String(trainNo ?? '').trim()
  if (!isValidTrainNo(normalized)) {
    throw new TrainApiError('That train number is not valid.', 'invalid_train')
  }
  const parsedDate = parseDateInput(date, { now: options.now, defaultToday: true })
  if (!parsedDate) throw new TrainApiError('That date is not valid.', 'invalid_date')

  const session = randomBytes(16).toString('hex')
  const url = `${LIVE_ENDPOINT}?trainno=${encodeURIComponent(normalized)}&doj=${parsedDate.indian}&locale=en&session=${session}`
  const json = await requestJson(
    url,
    { method: 'GET', headers: { 'User-Agent': MOBILE_UA, Accept: 'application/json' } },
    { fetchImpl: options.fetchImpl, timeoutMs: 15000, errorClass: TrainApiError },
  )
  const parsed = parseLiveStatus(json, { trainNo: normalized })
  return { ...parsed, date: parsedDate }
}

/* ------------------------------------------------------------------ */
/* Trains between stations, availability and fare                       */
/* ------------------------------------------------------------------ */

function ctHeaders() {
  return {
    'User-Agent': BROWSER_UA,
    Accept: 'application/json',
    clientid: 'ct-web',
    apikey: 'ct-web!2$',
    deviceid: CT_DEVICE_ID,
  }
}

const CLASS_ORDER = ['SL', '3A', '2A', '1A', '3E', 'CC', 'EC', '2S', 'FC']

function availabilityLabel(entry) {
  const display = clean(entry?.availabilityDisplayName)
  if (display) return display
  const raw = clean(entry?.availability)
  const available = /^AVAILABLE-(\d+)$/i.exec(raw)
  if (available) return `AVL ${Number(available[1])}`
  return raw || clean(entry?.predictionDisplayName) || 'Not Available'
}

function normalizeTrain(raw, index) {
  const cache = raw?.availabilityCache && typeof raw.availabilityCache === 'object'
    ? raw.availabilityCache
    : {}
  const preferredOrder = [
    ...(Array.isArray(raw?.avlClasses) ? raw.avlClasses.map((c) => clean(c).toUpperCase()) : []),
    ...Object.keys(cache).map((c) => c.toUpperCase()),
  ]
  const seen = new Set()
  const classes = []
  for (const code of preferredOrder) {
    if (seen.has(code)) continue
    const entry = cache[code] ?? Object.entries(cache).find(([key]) => key.toUpperCase() === code)?.[1]
    if (!entry || typeof entry !== 'object') continue
    seen.add(code)
    classes.push({
      code,
      availability: availabilityLabel(entry),
      prediction: clean(entry.predictionDisplayName || entry.prediction),
      chance: clampPercent(entry.predictionPercentage),
      status: clean(entry.confirmTktStatus),
      fare: clean(entry.fare).replace(/[^\d.]/g, ''),
      quota: clean(entry.quota).toUpperCase() || 'GN',
    })
  }
  classes.sort((a, b) => {
    const aIndex = CLASS_ORDER.indexOf(a.code)
    const bIndex = CLASS_ORDER.indexOf(b.code)
    return (aIndex < 0 ? 99 : aIndex) - (bIndex < 0 ? 99 : bIndex)
  })

  const trainNumber = clean(raw?.trainNumber) || clean(raw?.trainNo)
  if (!/^\d{3,5}$/.test(trainNumber)) return null
  return {
    trainNumber,
    trainName: titleCaseWords(clean(raw?.trainName)),
    fromCode: clean(raw?.fromStnCode).toUpperCase(),
    fromName: titleCaseWords(clean(raw?.fromStnName)),
    toCode: clean(raw?.toStnCode).toUpperCase(),
    toName: titleCaseWords(clean(raw?.toStnName)),
    departureTime: clean(raw?.departureTime),
    arrivalTime: clean(raw?.arrivalTime),
    duration: Number(raw?.duration) || 0,
    distance: Number(raw?.distance) || 0,
    runningDays: clean(raw?.runningDays),
    hasPantry: raw?.hasPantry === true,
    trainType: clean(raw?.trainType),
    trainRating: raw?.trainRating ?? null,
    hasDeparted: raw?.hasDeparted === true,
    classes,
    order: index,
  }
}

export async function fetchTrainsBetween(sourceCode, destinationCode, date, options = {}) {
  const source = clean(sourceCode).toUpperCase()
  const destination = clean(destinationCode).toUpperCase()
  if (!/^[A-Z0-9]{2,6}$/.test(source) || !/^[A-Z0-9]{2,6}$/.test(destination)) {
    throw new TrainApiError('Station code is not valid.', 'invalid_station')
  }
  const parsedDate = parseDateInput(date, { now: options.now, defaultToday: false })
  if (!parsedDate) throw new TrainApiError('That date is not valid.', 'invalid_date')

  const url = `${TRAINS_SEARCH_ENDPOINT}?sourceStationCode=${encodeURIComponent(source)}&destinationStationCode=${encodeURIComponent(destination)}&dateOfJourney=${parsedDate.indian}`
  let json
  try {
    json = await requestJson(
      url,
      { method: 'GET', headers: ctHeaders() },
      {
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs ?? TRAINS_TIMEOUT_MS,
        errorClass: TrainApiError,
      },
    )
  } catch (error) {
    if (error instanceof TrainApiError && /past/i.test(error.detail || '')) {
      throw new TrainApiError('Journey date cannot be in the past.', 'date_in_past')
    }
    if (error instanceof TrainApiError && /station/i.test(error.detail || '')) {
      throw new TrainApiError('Station code is not valid.', 'invalid_station')
    }
    throw error
  }

  const list = Array.isArray(json?.data?.trainList) ? json.data.trainList : []
  const trains = list
    .map((raw, index) => normalizeTrain(raw, index))
    .filter(Boolean)
  const first = trains[0]
  return {
    date: parsedDate,
    source: { code: source, name: first?.fromName || '' },
    destination: { code: destination, name: first?.toName || '' },
    trains,
  }
}

/* ------------------------------------------------------------------ */
/* Station search                                                       */
/* ------------------------------------------------------------------ */

function normalizeStation(raw) {
  const rawName = clean(raw?.stationName)
  const suffix = /\s*-\s*all stations$/i.test(rawName)
  const name = titleCaseWords(rawName.replace(/\s*-\s*all stations$/i, ''))
  return {
    code: clean(raw?.stationCode).toUpperCase(),
    name,
    city: titleCaseWords(clean(raw?.city)),
    state: titleCaseWords(clean(raw?.state)),
    major: raw?.majorStn === true,
    hadSuffix: suffix,
  }
}

export async function searchStations(query, options = {}) {
  const rawQuery = clean(query)
  if (!rawQuery) throw new TrainApiError('Station query is empty.', 'invalid_query')
  const useCache = options.fetchImpl === undefined
  const cacheKey = rawQuery.toLowerCase()
  if (useCache) {
    const cached = stationCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.stations)
  }

  const params = new URLSearchParams({
    searchString: rawQuery,
    sourceStnCode: '',
    popularStnListLimit: '15',
    preferredStnListLimit: '6',
    channel: 'mwebd',
    language: 'EN',
  })
  const json = await requestJson(
    `${STATIONS_ENDPOINT}?${params.toString()}`,
    { method: 'GET', headers: ctHeaders() },
    {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs ?? 12000,
      errorClass: TrainApiError,
    },
  )
  const rawList = Array.isArray(json?.data?.stationList) ? json.data.stationList : []
  const byCode = new Map()
  for (const raw of rawList) {
    const station = normalizeStation(raw)
    if (!station.code) continue
    const existing = byCode.get(station.code)
    if (!existing) {
      byCode.set(station.code, station)
      continue
    }
    // Prefer the plain station entry over "City - All stations" duplicates.
    if (existing.hadSuffix && !station.hadSuffix) byCode.set(station.code, station)
  }
  const stations = [...byCode.values()].slice(0, 10).map(({ hadSuffix: _suffix, ...station }) => station)
  if (useCache) {
    stationCache.set(cacheKey, { stations, expiresAt: Date.now() + STATION_CACHE_TTL_MS })
    if (stationCache.size > 200) {
      const oldest = stationCache.keys().next().value
      stationCache.delete(oldest)
    }
  }
  return stations
}

export async function resolveStation(input, options = {}) {
  const raw = clean(input)
  if (!raw) return null
  const upper = raw.toUpperCase()
  const stations = await searchStations(raw, options)
  if (stations.length === 0) return null
  const exact = stations.find((station) => station.code === upper)
  return exact || stations[0]
}

/* ------------------------------------------------------------------ */
/* Station live board (public station page, parsed server-side)         */
/* ------------------------------------------------------------------ */

function decodeEntities(value) {
  return String(value ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const number = Number(code)
      return Number.isFinite(number) && number > 0 && number < 0x110000 ? String.fromCodePoint(number) : ''
    })
}

function htmlToText(fragment) {
  return decodeEntities(String(fragment ?? '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseStationBoardHtml(html, { hours = 4, fallbackCode = '' } = {}) {
  const source = String(html ?? '')
  let stationCode = clean(fallbackCode).toUpperCase()
  let stationName = ''

  const titleMatch =
    /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(source) ||
    /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source)
  if (titleMatch) {
    const text = htmlToText(titleMatch[1])
    const named = /Live Station\s+(.+?)\s*\(([A-Za-z0-9]{2,6})\)/i.exec(text)
    const running = /Trains running from or to\s+(.+?)\s*\(([A-Za-z0-9]{2,6})\)/i.exec(text)
    const match = named || running
    if (match) {
      stationName = clean(match[1])
      stationCode = match[2].toUpperCase()
    }
  }

  const trains = []
  const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
  let row
  while ((row = rowRe.exec(source))) {
    const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => htmlToText(cell[1]))
    if (cells.length < 8) continue
    const [trainNo, trainName, schArr, schDep, expArr, expDep, delay, platform] = cells
    if (!/^\d{3,5}$/.test(trainNo)) continue
    trains.push({
      trainNo,
      trainName: titleCaseWords(trainName),
      schArr: schArr || '-',
      schDep: schDep || '-',
      expArr: expArr || '-',
      expDep: expDep || '-',
      delay: delay || '00:00',
      platform: platform || '-',
    })
  }

  return { stationCode, stationName, hours: hours === 2 ? 2 : 4, trains }
}

export async function fetchStationBoard(stationCode, options = {}) {
  const code = clean(stationCode).toUpperCase()
  if (!/^[A-Z0-9]{2,6}$/.test(code)) {
    throw new TrainApiError('Station code is not valid.', 'invalid_station')
  }
  const hours = Number(options.hours) === 2 ? 2 : 4
  const url = `${STATION_BOARD_PAGE}?sourcestation=${encodeURIComponent(code)}&hours=${hours}`
  let response
  try {
    response = await (options.fetchImpl || fetch)(url, {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
    })
  } catch (error) {
    throw new TrainApiError(
      error?.name === 'TimeoutError' ? 'Station board timed out.' : 'Station board could not be reached.',
      error?.name === 'TimeoutError' ? 'timeout' : 'network',
    )
  }
  if (!response.ok) throw new TrainApiError('Station board is unavailable.', 'unavailable')
  const html = await response.text()
  const board = parseStationBoardHtml(html, { hours, fallbackCode: code })
  if (!board.stationName && board.trains.length === 0) {
    throw new TrainApiError('Station board is unavailable.', 'unavailable')
  }
  return board
}

/* Small helpers exported for formatting/tests. */
export function formatDurationCell(minutes) {
  return formatDurationMinutes(minutes)
}

export function addDaysToIso(value, days) {
  return addDaysIso(value, days)
}

export function normalizeDateInfo(value, options = {}) {
  return parseDateInput(value, options)
}

export function toIndianDate(value) {
  return isoToIndian(indianToIso(value) || value)
}
