/**
 * Date helpers for the bot. Everything user-facing is in IST (UTC+5:30);
 * month/day strings use English abbreviations for Hinglish/English and
 * Devanagari abbreviations for Hindi.
 */
export const IST_OFFSET_MS = 330 * 60 * 1000
export const MS_DAY = 86_400_000

const WEEKDAYS = {
  hinglish: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  hi: ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'],
}

const MONTHS = {
  hinglish: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  hi: ['जन॰', 'फ़र॰', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुल॰', 'अग॰', 'सित॰', 'अक्तू॰', 'नव॰', 'दिस॰'],
}

const clean = (value) =>
  value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()

function validIso(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

function isoFromParts(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function istTodayIso(now = new Date()) {
  const valid = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()
  const ist = new Date(valid.getTime() + IST_OFFSET_MS)
  return isoFromParts(ist.getUTCFullYear(), ist.getUTCMonth() + 1, ist.getUTCDate())
}

export function istHour(now = new Date()) {
  const valid = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()
  return new Date(valid.getTime() + IST_OFFSET_MS).getUTCHours()
}

export function indianToIso(value) {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(clean(value))
  if (!match) return null
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  return validIso(year, month, day) ? isoFromParts(year, month, day) : null
}

export function isoToIndian(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean(value))
  if (!match) return ''
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (!validIso(year, month, day)) return ''
  return `${String(day).padStart(2, '0')}-${String(month).padStart(2, '0')}-${String(year).padStart(4, '0')}`
}

/** Compact callback form DDMMYYYY, e.g. 22122026 for 22-12-2026. */
export function isoToCompact(value) {
  const indian = isoToIndian(value)
  return indian ? indian.replace(/-/g, '') : ''
}

export function compactToIso(value) {
  const match = /^(\d{2})(\d{2})(\d{4})$/.exec(clean(value))
  if (!match) return null
  return validIso(Number(match[3]), Number(match[2]), Number(match[1]))
    ? `${match[3]}-${match[2]}-${match[1]}`
    : null
}

/**
 * Parses user date input (DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY, DDMMYYYY or
 * YYYY-MM-DD) into ISO and Indian forms. Returns null for invalid dates.
 */
export function parseDateInput(value, { now = new Date(), defaultToday = false } = {}) {
  const raw = clean(value)
  if (!raw) {
    if (!defaultToday) return null
    return makeDateInfo(istTodayIso(now))
  }

  let year
  let month
  let day
  let match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(raw)
  if (match) {
    day = Number(match[1])
    month = Number(match[2])
    year = Number(match[3])
  } else if (/^\d{8}$/.test(raw)) {
    day = Number(raw.slice(0, 2))
    month = Number(raw.slice(2, 4))
    year = Number(raw.slice(4, 8))
  } else {
    match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw)
    if (!match) return null
    year = Number(match[1])
    month = Number(match[2])
    day = Number(match[3])
  }

  if (!validIso(year, month, day)) return null
  return makeDateInfo(isoFromParts(year, month, day))
}

export function makeDateInfo(iso) {
  const indian = isoToIndian(iso)
  if (!indian) return null
  return { iso, indian, compact: isoToCompact(iso) }
}

export function addDaysIso(iso, days) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean(iso))
  if (!match) return ''
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days))
  return isoFromParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
}

/** Whole days from `fromIso` to `toIso` (positive when `toIso` is later). */
export function daysBetweenIso(fromIso, toIso) {
  const from = indianToIso(isoToIndian(fromIso)) || (/^\d{4}-\d{2}-\d{2}$/.test(clean(fromIso)) ? fromIso : null)
  const to = indianToIso(isoToIndian(toIso)) || (/^\d{4}-\d{2}-\d{2}$/.test(clean(toIso)) ? toIso : null)
  if (!from || !to) return null
  const fromDate = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)))
  const toDate = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)))
  return Math.round((toDate - fromDate) / MS_DAY)
}

function isoFromAny(value) {
  const raw = clean(value)
  if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) return indianToIso(raw)
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return isoToIndian(raw) ? raw : null
  return null
}

/** Formats 22-12-2026 as "Tue, 22 Dec 2026" (localised weekday/month for Hindi). */
export function formatTravelDate(value, lang = 'hinglish') {
  const iso = isoFromAny(value)
  if (!iso) return ''
  const date = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))))
  const days = WEEKDAYS[lang] || WEEKDAYS.hinglish
  const months = MONTHS[lang] || MONTHS.hinglish
  return `${days[date.getUTCDay()]}, ${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`
}

/** Formats a moment as "22 Dec, 5:30 pm" in IST. */
export function formatIstTime(date, lang = 'hinglish') {
  const valid = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  const ist = new Date(valid.getTime() + IST_OFFSET_MS)
  const hours24 = ist.getUTCHours()
  const hours12 = hours24 % 12 || 12
  const minutes = String(ist.getUTCMinutes()).padStart(2, '0')
  const suffix = hours24 >= 12 ? 'pm' : 'am'
  const months = MONTHS[lang] || MONTHS.hinglish
  return `${ist.getUTCDate()} ${months[ist.getUTCMonth()]}, ${hours12}:${minutes} ${suffix}`
}

/** Formats a moment as "23 Dec 2026, 9:30 pm" in IST for reminders/alerts. */
export function formatIstDateTime(date, lang = 'hinglish') {
  const valid = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  const ist = new Date(valid.getTime() + IST_OFFSET_MS)
  const hours24 = ist.getUTCHours()
  const hours12 = hours24 % 12 || 12
  const minutes = String(ist.getUTCMinutes()).padStart(2, '0')
  const suffix = hours24 >= 12 ? 'pm' : 'am'
  const months = MONTHS[lang] || MONTHS.hinglish
  return `${ist.getUTCDate()} ${months[ist.getUTCMonth()]} ${ist.getUTCFullYear()}, ${hours12}:${minutes} ${suffix}`
}

export function formatDurationMinutes(value) {
  const total = Math.max(0, Math.round(Number(value) || 0))
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  if (hours && minutes) return `${hours}h ${minutes}m`
  if (hours) return `${hours}h`
  return `${minutes}m`
}
