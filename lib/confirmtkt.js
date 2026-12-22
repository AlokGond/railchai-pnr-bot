/**
 * ConfirmTkt public web endpoints, the same ones used by the RailChai site.
 * They need no API key, are undocumented and can change without notice.
 */
const PNR_ENDPOINT = 'https://cttrainsapi.confirmtkt.com/api/v2/ctpro/mweb'
const SCHEDULE_ENDPOINT = 'https://api.confirmtkt.com/api/trains/schedulewithintermediatestn'
const REQUEST_TIMEOUT_MS = 9000
const IST_OFFSET_MS = 330 * 60 * 1000

export class PnrLookupError extends Error {
  constructor(message, code = 'lookup_failed') {
    super(message)
    this.name = 'PnrLookupError'
    this.code = code
  }
}

const clean = (value) =>
  value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()

export function isValidPnr(value) {
  return typeof value === 'string' && /^\d{10}$/.test(value)
}

/**
 * Converts a raw ConfirmTkt PNR response into the payload shape the bot uses,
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

async function requestJson(url, init, { fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  let response
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new PnrLookupError('The live PNR service timed out.', 'timeout')
    }
    throw new PnrLookupError('The live PNR service could not be reached.', 'network')
  }

  if (response.status === 429) {
    throw new PnrLookupError('The live service is rate-limiting requests.', 'rate_limited')
  }
  if (!response.ok) {
    throw new PnrLookupError(
      `The live service returned HTTP ${response.status}.`,
      response.status >= 500 ? 'upstream' : 'http',
    )
  }

  try {
    return await response.json()
  } catch {
    throw new PnrLookupError('The live service returned an unreadable response.', 'bad_response')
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

  const ist = new Date(now.getTime() + IST_OFFSET_MS)
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0')
  const day = String(ist.getUTCDate()).padStart(2, '0')
  return `${ist.getUTCFullYear()}-${month}-${day}`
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

export async function fetchSchedule(trainNo, date, options = {}) {
  const isoDate = isoDateFromIndian(date)
  const url = `${SCHEDULE_ENDPOINT}?date=${isoDate}&trainNo=${encodeURIComponent(trainNo)}&locale=en`
  const json = await requestJson(url, { method: 'GET' }, options)
  return flattenSchedule(Array.isArray(json?.Schedule) ? json.Schedule : [])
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
