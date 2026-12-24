import {
  PnrLookupError,
  TrainApiError,
  fetchLiveStatus,
  fetchPnr,
  fetchSchedule,
  fetchStationBoard,
  fetchTrainSchedule,
  fetchTrainsBetween,
  isValidPnr,
  isValidTrainNo,
  resolveStation as resolveStationLookup,
  searchStations as searchStationsLookup,
} from './confirmtkt.js'
import { generateStatusCard } from './card.js'
import {
  compactToIso,
  formatIstDateTime,
  formatTravelDate,
  istTodayIso,
  makeDateInfo,
  parseDateInput,
} from './dates.js'
import {
  backKeyboard,
  classFilterValue,
  errorText,
  escapeHtml,
  formatCardCaption,
  formatLiveStatus,
  formatMultiPnr,
  formatPnrStatus,
  formatRoute,
  formatSavedTrips,
  formatStationBoard,
  formatStationSearch,
  formatTrackedList,
  formatTrainInfo,
  formatTrainsPage,
  formatTripOffline,
  languageKeyboard,
  retryKeyboard,
  snapshotFromPayload,
  statusKeyboard,
  titleCase,
} from './format.js'
import {
  LANGUAGES,
  helpText,
  helplineText,
  normalizeLang,
  t,
  welcomeText,
} from './i18n.js'
import { createRateLimiter } from './rate-limit.js'
import { LIMITS, createMemoryStore } from './store.js'
import {
  MAX_TICKET_FILE_BYTES,
  TicketAnalysisError,
  analyzeTicketBuffer,
  extractPnrFromText,
  extractPnrsFromText,
} from './ticket.js'

const HTML = { parse_mode: 'HTML', disable_web_page_preview: true }
const MAX_MULTI_FETCH = 4
const MAX_PNRS_PARSED = 10

export const WELCOME_TEXT = welcomeText('hinglish')
export const HELP_TEXT = helpText('hinglish')
export { errorText }

const clean = (value) =>
  value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()

function plainText(value) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function toastText(value, max = 190) {
  const text = plainText(value)
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/* ------------------------------------------------------------------ */
/* Dependencies                                                         */
/* ------------------------------------------------------------------ */

const fallbackRuntime = new WeakMap()

function runtimeFor(deps) {
  let runtime = fallbackRuntime.get(deps)
  if (!runtime) {
    runtime = { store: createMemoryStore(), limiter: createRateLimiter() }
    fallbackRuntime.set(deps, runtime)
  }
  return runtime
}

function resolveContext(rawDeps) {
  const deps = rawDeps && typeof rawDeps === 'object' ? rawDeps : {}
  const fallbacks = runtimeFor(deps)
  const now = typeof deps.now === 'function' ? deps.now : () => new Date()

  const lookupPnr = deps.lookupPnr || ((pnr) => fetchPnr(pnr))
  const lookupRoute =
    deps.lookupRoute ||
    (async (payload) => {
      try {
        const stops = await fetchSchedule(payload.trainNo, payload.sourceDoj || payload.doj, {
          now: now(),
        })
        if (!Array.isArray(stops) || stops.length === 0) {
          throw new PnrLookupError('Train schedule is not available right now.', 'schedule_unavailable')
        }
        return stops
      } catch (error) {
        if (error instanceof PnrLookupError && error.code === 'schedule_unavailable') throw error
        throw new PnrLookupError('Train schedule is not available right now.', 'schedule_unavailable')
      }
    })
  const lookupLiveStatus =
    deps.lookupLiveStatus || ((trainNo, date) => fetchLiveStatus(trainNo, date, { now: now() }))
  const lookupTrainSchedule =
    deps.lookupTrainSchedule ||
    ((trainNo, date) => fetchTrainSchedule(trainNo, date, { now: now() }))
  const lookupTrains =
    deps.lookupTrains ||
    ((fromCode, toCode, date) => fetchTrainsBetween(fromCode, toCode, date, { now: now() }))
  const searchStations = deps.searchStations || ((query) => searchStationsLookup(query))
  const resolveStation = deps.resolveStation || ((input) => resolveStationLookup(input))
  const lookupBoard = deps.lookupBoard || ((code, hours) => fetchStationBoard(code, { hours }))

  return {
    api: deps.api,
    store: deps.store || fallbacks.store,
    rateLimiter: deps.rateLimiter || fallbacks.limiter,
    now,
    lookupPnr,
    lookupRoute,
    lookupLiveStatus,
    lookupTrainSchedule,
    lookupTrains,
    searchStations,
    resolveStation,
    lookupBoard,
    analyzeTicket: deps.analyzeTicket || analyzeTicketBuffer,
    generateCard: deps.generateCard || generateStatusCard,
    botUsername:
      typeof deps.botUsername === 'string' && deps.botUsername.trim()
        ? deps.botUsername.trim().replace(/^@/, '')
        : 'pnr_statusbot',
    adminChatId: deps.adminChatId === undefined || deps.adminChatId === null ? '' : String(deps.adminChatId).trim(),
  }
}

function emptyState() {
  return { lang: 'hinglish', tracked: [], trips: [], sentReminders: {} }
}

async function loadState(store, chatId) {
  try {
    return { state: await store.getChat(chatId), error: null }
  } catch (error) {
    return { state: emptyState(), error }
  }
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                        */
/* ------------------------------------------------------------------ */

async function send(api, chatId, text, extra = {}) {
  await api.sendMessage(chatId, text, { ...HTML, ...extra })
}

async function typing(api, chatId, action = 'typing') {
  if (typeof api.sendChatAction !== 'function') return
  try {
    await api.sendChatAction(chatId, action)
  } catch {
    // Typing/upload indicator is optional.
  }
}

async function answerCallback(api, id, text) {
  try {
    if (text === undefined) await api.answerCallbackQuery(id)
    else await api.answerCallbackQuery(id, { text: toastText(text) })
  } catch {
    // The callback query may already have expired.
  }
}

async function editOrIgnore(api, chatId, messageId, text, replyMarkup) {
  try {
    await api.editMessageText(chatId, messageId, text, {
      ...HTML,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    })
  } catch (error) {
    const detail = String(error?.description || error?.message || '')
    if (!/message is not modified/i.test(detail)) throw error
  }
}

function isMediaMessage(message) {
  return Boolean(
    message &&
      (Array.isArray(message.photo) ||
        message.document ||
        typeof message.caption === 'string' ||
        message.video ||
        message.animation ||
        message.audio ||
        message.voice),
  )
}

/**
 * Text-status callbacks edit the card in place. Callbacks originating from a
 * photo message (e.g. the PNG card) or a caption-only message get a new text
 * message instead, because a photo message has no text to edit.
 */
async function editOrSend(api, query, text, replyMarkup) {
  const message = query?.message
  const chatId = message?.chat?.id
  if (chatId === undefined) return
  if (message?.message_id !== undefined && !isMediaMessage(message)) {
    await editOrIgnore(api, chatId, message.message_id, text, replyMarkup)
  } else {
    await send(api, chatId, text, replyMarkup ? { reply_markup: replyMarkup } : {})
  }
}

function trainLabel(entry) {
  const trainNo = clean(entry?.trainNo)
  const trainName = titleCase(clean(entry?.trainName) || (trainNo ? `Train ${trainNo}` : 'Train'))
  return `${escapeHtml(trainName)}${trainNo ? ` · Train ${escapeHtml(trainNo)}` : ''}`
}

function routeLabel(entry) {
  const from = clean(entry?.fromName) || clean(entry?.fromCode).toUpperCase()
  const to = clean(entry?.toName) || clean(entry?.toCode).toUpperCase()
  if (!from && !to) return '—'
  return `${escapeHtml(from || '—')} → ${escapeHtml(to || '—')}`
}

function dateLabel(entry, lang) {
  const text = formatTravelDate(entry?.doj, lang)
  return text ? escapeHtml(text) : '—'
}

function tripFieldsFromPayload(payload) {
  return {
    pnr: clean(payload?.pnr),
    doj: clean(payload?.doj || payload?.sourceDoj),
    trainNo: clean(payload?.trainNo),
    trainName: clean(payload?.trainName),
    fromCode: clean(payload?.boardingPoint || payload?.from).toUpperCase(),
    fromName: clean(payload?.boardingStationName) || clean(payload?.sourceName),
    toCode: clean(payload?.to || payload?.reservationUpto).toUpperCase(),
    toName: clean(payload?.reservationUptoName) || clean(payload?.destinationName),
    travelClass: clean(payload?.class).toUpperCase(),
    quota: clean(payload?.quota).toUpperCase(),
    departureTime: clean(payload?.departureTime),
    arrivalTime: clean(payload?.arrivalTime),
  }
}

function trackedEntryFromPayload(pnr, payload) {
  return {
    ...tripFieldsFromPayload(payload),
    pnr,
    snapshot: snapshotFromPayload(payload),
  }
}

/* ------------------------------------------------------------------ */
/* PNR parsing                                                          */
/* ------------------------------------------------------------------ */

function parsePnrCommand(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return { type: 'usage' }

  if (/^[\d\s,;/.-]+$/.test(text)) {
    const tokens = text
      .split(/[\s,;/]+/)
      .map((token) => token.replace(/-/g, ''))
      .filter(Boolean)
    if (tokens.length === 0) return { type: 'usage' }
    if (tokens.length === 1) {
      const only = tokens[0]
      if (!/^\d+$/.test(only)) return { type: 'digitsOnly' }
      return only.length === 10
        ? { type: 'pnrs', pnrs: [only] }
        : { type: 'length', count: only.length }
    }
    if (tokens.every((token) => /^\d{10}$/.test(token))) {
      return { type: 'pnrs', pnrs: [...new Set(tokens)].slice(0, MAX_PNRS_PARSED) }
    }
    const joined = tokens.join('')
    if (/^\d+$/.test(joined) && joined.length === 10) {
      return { type: 'pnrs', pnrs: [joined] }
    }
    const invalid = tokens.find((token) => !/^\d{10}$/.test(token))
    return { type: 'length', count: invalid ? invalid.replace(/\D/g, '').length : joined.length }
  }

  const pnrs = []
  for (const match of text.matchAll(/(?<!\d)(\d{10})(?!\d)/g)) {
    if (!pnrs.includes(match[1])) pnrs.push(match[1])
  }
  for (const match of text.matchAll(/(?<!\d)(?:\d[\s-]*){9}\d(?!\d)/g)) {
    const candidate = match[0].replace(/\D/g, '')
    if (/^\d{10}$/.test(candidate) && !pnrs.includes(candidate)) pnrs.push(candidate)
  }
  if (pnrs.length > 0) return { type: 'pnrs', pnrs: pnrs.slice(0, MAX_PNRS_PARSED) }
  return { type: 'digitsOnly' }
}

function singlePnrFromArg(raw) {
  const parsed = parsePnrCommand(raw)
  if (parsed.type !== 'pnrs' || parsed.pnrs.length !== 1) return null
  return parsed.pnrs[0]
}

function extractMessagePnrs(text) {
  const raw = String(text ?? '').trim()
  if (/^[\d\s,;/.-]+$/.test(raw)) {
    const parsed = parsePnrCommand(raw)
    if (parsed.type === 'pnrs' || parsed.type === 'length') return parsed
    return { type: 'noPnr' }
  }
  const pnrs = extractPnrsFromText(raw).slice(0, MAX_PNRS_PARSED)
  if (pnrs.length > 0) return { type: 'pnrs', pnrs }
  return { type: 'noPnr' }
}

/* ------------------------------------------------------------------ */
/* PNR status sending                                                   */
/* ------------------------------------------------------------------ */

async function sendStatus(chatId, pnr, context, { lead = '', typing: showTyping = true, lang = 'hinglish' } = {}) {
  const { api } = context
  const prefix = lead ? `${lead}\n\n` : ''
  if (showTyping) await typing(api, chatId, 'typing')

  try {
    const payload = await context.lookupPnr(pnr)
    const { text, reply_markup } = formatPnrStatus(payload, {
      now: context.now(),
      pnr,
      lang,
      botUsername: context.botUsername,
    })
    await send(api, chatId, prefix + text, reply_markup ? { reply_markup } : {})
  } catch (error) {
    await send(api, chatId, prefix + errorText(pnr, error, lang))
  }
}

async function sendPnrList(chatId, pnrs, context, { lead = '', lang = 'hinglish', typing: showTyping = true } = {}) {
  const { api } = context
  const unique = []
  for (const pnr of pnrs) {
    if (isValidPnr(pnr) && !unique.includes(pnr)) unique.push(pnr)
  }
  if (unique.length === 0) {
    await send(api, chatId, t(lang, 'err.noPnrDigits'))
    return
  }
  if (unique.length === 1) {
    await sendStatus(chatId, unique[0], context, { lead, lang, typing: showTyping })
    return
  }

  const total = unique.length
  const slice = unique.slice(0, MAX_MULTI_FETCH)
  if (showTyping) await typing(api, chatId, 'typing')

  const items = await Promise.all(
    slice.map(async (pnr) => {
      try {
        return { pnr, payload: await context.lookupPnr(pnr) }
      } catch (error) {
        return { pnr, error }
      }
    }),
  )

  const { text, reply_markup } = formatMultiPnr(items, {
    now: context.now(),
    lang,
    botUsername: context.botUsername,
    total,
  })
  const prefix = lead ? `${lead}\n\n` : ''
  await send(api, chatId, prefix + text, reply_markup ? { reply_markup } : {})
}

async function sendCard(chatId, pnr, context, { lang = 'hinglish' } = {}) {
  const { api } = context
  await typing(api, chatId, 'upload_photo')

  let payload
  try {
    payload = await context.lookupPnr(pnr)
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'card_failed',
        stage: 'lookup',
        code: typeof error?.code === 'string' && /^[a-z0-9_]{1,40}$/i.test(error.code) ? error.code : '',
      }),
    )
    await send(api, chatId, errorText(pnr, error, lang))
    return
  }

  let buffer
  try {
    buffer = await context.generateCard(payload, {
      lang,
      pnr,
      now: context.now(),
      botUsername: context.botUsername,
    })
  } catch {
    console.error(JSON.stringify({ event: 'card_failed', stage: 'render' }))
    await send(api, chatId, t(lang, 'card.error'))
    return
  }

  if (typeof api.sendPhoto !== 'function') {
    console.error(JSON.stringify({ event: 'card_failed', stage: 'no_photo_api' }))
    await send(api, chatId, t(lang, 'card.error'))
    return
  }

  try {
    await api.sendPhoto(chatId, buffer, {
      caption: formatCardCaption(payload, { pnr, lang }),
      parse_mode: 'HTML',
      reply_markup: statusKeyboard(pnr, { payload, lang, botUsername: context.botUsername }),
    })
    console.log(JSON.stringify({ event: 'card_sent', lang }))
  } catch {
    console.error(JSON.stringify({ event: 'card_failed', stage: 'upload' }))
    await send(api, chatId, t(lang, 'card.error'))
  }
}

/* ------------------------------------------------------------------ */
/* Ticket attachments                                                   */
/* ------------------------------------------------------------------ */

function getAttachment(message) {
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const photo = message.photo.reduce((best, item) => {
      const bestArea = (Number(best?.width) || 0) * (Number(best?.height) || 0)
      const itemArea = (Number(item?.width) || 0) * (Number(item?.height) || 0)
      return itemArea >= bestArea ? item : best
    }, message.photo[0])
    if (photo?.file_id) {
      return {
        fileId: photo.file_id,
        fileSize: Number(photo.file_size) || 0,
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
        caption: typeof message.caption === 'string' ? message.caption : '',
      }
    }
  }

  const doc = message.document
  if (doc && typeof doc === 'object' && doc.file_id) {
    return {
      fileId: doc.file_id,
      fileSize: Number(doc.file_size) || 0,
      fileName: typeof doc.file_name === 'string' ? doc.file_name : '',
      mimeType: typeof doc.mime_type === 'string' ? doc.mime_type : '',
      caption: typeof message.caption === 'string' ? message.caption : '',
    }
  }
  return null
}

function attachmentErrorText(error, lang) {
  switch (error?.code) {
    case 'file_too_large':
      return t(lang, 'file.tooLarge')
    case 'unsupported_type':
      return t(lang, 'file.unsupported')
    case 'password_protected':
      return t(lang, 'file.password')
    case 'empty_file':
    case 'file_missing':
      return t(lang, 'file.empty')
    case 'ocr_failed':
    case 'unreadable_file':
      return t(lang, 'file.ocr')
    default:
      if (error instanceof TicketAnalysisError) return t(lang, 'file.ocr')
      return t(lang, 'file.default')
  }
}

function ticketSummary(details) {
  if (!details || typeof details !== 'object') return ''
  const bits = []
  if (details.trainNo) {
    bits.push(`Train ${details.trainNo}${details.trainName ? ` ${details.trainName}` : ''}`)
  }
  if (details.journeyDate) bits.push(`Journey ${details.journeyDate}`)
  const from = details.fromCode || details.from
  const to = details.toCode || details.to
  if (from && to) bits.push(`${from} → ${to}`)
  if (details.travelClass) bits.push(`Class ${details.travelClass}`)
  return bits.join(' · ')
}

function noPnrText(details, lang) {
  const summary = ticketSummary(details)
  const lines = [t(lang, 'file.readNoPnr')]
  if (summary) lines.push('', t(lang, 'file.detailsSeen', { summary: escapeHtml(summary) }))
  lines.push('', t(lang, 'file.askAgain'))
  return lines.join('\n')
}

async function handleAttachment(chatId, attachment, context, lang) {
  const { api } = context
  if (attachment.fileSize > MAX_TICKET_FILE_BYTES) {
    await send(api, chatId, t(lang, 'file.tooLarge'))
    return
  }

  await typing(api, chatId, 'typing')
  const captionPnr = extractPnrFromText(attachment.caption)
  let analysis

  try {
    const file = await api.getFile(attachment.fileId)
    if (Number(file?.file_size) > MAX_TICKET_FILE_BYTES) {
      await send(api, chatId, t(lang, 'file.tooLarge'))
      return
    }
    const buffer = await api.downloadFile(file.file_path, { maxBytes: MAX_TICKET_FILE_BYTES })
    analysis = await context.analyzeTicket(buffer, {
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
    })
  } catch (error) {
    if (captionPnr) {
      await sendStatus(chatId, captionPnr, context, {
        lead: t(lang, 'lead.captionPnr'),
        typing: false,
        lang,
      })
      return
    }
    await send(api, chatId, attachmentErrorText(error, lang))
    return
  }

  const found = []
  if (Array.isArray(analysis?.pnrs)) {
    for (const pnr of analysis.pnrs) {
      if (isValidPnr(pnr) && !found.includes(pnr)) found.push(pnr)
    }
  }
  if (found.length === 0 && isValidPnr(analysis?.pnr)) found.push(analysis.pnr)

  if (found.length > 0) {
    await sendPnrList(chatId, found, context, {
      lead: t(lang, 'lead.ticketPnr'),
      lang,
      typing: false,
    })
    return
  }

  if (captionPnr) {
    await sendStatus(chatId, captionPnr, context, {
      lead: t(lang, 'lead.captionPnr'),
      typing: false,
      lang,
    })
    return
  }

  await send(api, chatId, noPnrText(analysis?.details, lang))
}

/* ------------------------------------------------------------------ */
/* Commands                                                             */
/* ------------------------------------------------------------------ */

async function handleCommand({ chatId, text, context, state, stateError, lang }) {
  const { api } = context
  const firstSpace = text.search(/\s/)
  const rawCommand = firstSpace === -1 ? text : text.slice(0, firstSpace)
  const command = rawCommand.split('@')[0].toLowerCase()
  const argText = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim()
  const args = argText ? argText.split(/\s+/) : []

  switch (command) {
    case '/start':
      await send(api, chatId, welcomeText(lang))
      return

    case '/help':
      await send(api, chatId, helpText(lang))
      return

    case '/helpline':
      await send(api, chatId, helplineText(lang))
      return

    case '/cancel':
      await send(api, chatId, t(lang, 'forget.cancelled'))
      return

    case '/pnr': {
      const parsed = parsePnrCommand(argText)
      if (parsed.type === 'usage') {
        await send(api, chatId, t(lang, 'err.pnrUsage'))
        return
      }
      if (parsed.type === 'digitsOnly') {
        await send(api, chatId, t(lang, 'err.pnrDigitsOnly'))
        return
      }
      if (parsed.type === 'length') {
        await send(api, chatId, t(lang, 'err.length', { count: parsed.count }))
        return
      }
      await sendPnrList(chatId, parsed.pnrs, context, { lang })
      return
    }

    case '/lang': {
      if (!argText) {
        const label = LANGUAGES[lang] || LANGUAGES.hinglish
        const textLang = `${t(lang, 'lang.title')}\n\n${t(lang, 'lang.current', { lang: label })}\n${t(lang, 'lang.choose')}`
        await send(api, chatId, textLang, { reply_markup: languageKeyboard(lang, { lang }) })
        return
      }
      const nextLang = normalizeLang(args[0])
      if (!nextLang) {
        await send(api, chatId, t(lang, 'lang.invalid'))
        return
      }
      if (stateError) {
        await send(api, chatId, t(lang, 'err.storage'))
        return
      }
      try {
        await context.store.setLang(chatId, nextLang)
        await send(api, chatId, t(nextLang, 'lang.changed', { lang: LANGUAGES[nextLang] }))
      } catch {
        await send(api, chatId, t(lang, 'err.storage'))
      }
      return
    }

    case '/train': {
      if (!argText || !isValidTrainNo(args[0])) {
        await send(api, chatId, t(lang, 'train.usage'))
        return
      }
      const trainNo = args[0]
      const dateArg = args[1] || ''
      if (dateArg && !parseDateInput(dateArg, { now: context.now() })) {
        await send(api, chatId, t(lang, 'trains.invalidDate'))
        return
      }
      try {
        const info = await context.lookupTrainSchedule(trainNo, dateArg || undefined)
        const out = formatTrainInfo(info, { now: context.now(), lang })
        await send(api, chatId, out.text, out.reply_markup ? { reply_markup: out.reply_markup } : {})
      } catch (error) {
        if (error instanceof TrainApiError && error.code === 'not_found') {
          await send(api, chatId, t(lang, 'train.notFound'))
        } else if (error instanceof TrainApiError && error.code === 'invalid_date') {
          await send(api, chatId, t(lang, 'trains.invalidDate'))
        } else if (error instanceof TrainApiError && error.code === 'invalid_train') {
          await send(api, chatId, t(lang, 'train.usage'))
        } else {
          await send(api, chatId, t(lang, 'trains.lookupFailed'))
        }
      }
      return
    }

    case '/running': {
      if (!argText || !isValidTrainNo(args[0])) {
        await send(api, chatId, t(lang, 'live.usage'))
        return
      }
      const trainNo = args[0]
      const dateArg = args[1] || ''
      if (dateArg && !parseDateInput(dateArg, { now: context.now() })) {
        await send(api, chatId, t(lang, 'trains.invalidDate'))
        return
      }
      try {
        const data = await context.lookupLiveStatus(trainNo, dateArg || undefined)
        const out = formatLiveStatus(data, { now: context.now(), lang, trainNo })
        await send(api, chatId, out.text, out.reply_markup ? { reply_markup: out.reply_markup } : {})
      } catch (error) {
        if (error instanceof TrainApiError && error.code === 'invalid_date') {
          await send(api, chatId, t(lang, 'trains.invalidDate'))
        } else if (error instanceof TrainApiError && error.code === 'invalid_train') {
          await send(api, chatId, t(lang, 'live.usage'))
        } else {
          await send(api, chatId, t(lang, 'live.noData'))
        }
      }
      return
    }

    case '/trains': {
      if (args.length < 3) {
        await send(api, chatId, t(lang, 'trains.usage'))
        return
      }
      const [fromInput, toInput, dateInput, classToken] = args
      let filter = ''
      if (classToken !== undefined) {
        const parsedClass = classFilterValue(classToken)
        if (!parsedClass) {
          await send(api, chatId, t(lang, 'trains.usage'))
          return
        }
        filter = parsedClass
      }
      const parsedDate = parseDateInput(dateInput, { now: context.now() })
      if (!parsedDate) {
        await send(api, chatId, t(lang, 'trains.invalidDate'))
        return
      }
      if (parsedDate.iso < istTodayIso(context.now())) {
        await send(api, chatId, t(lang, 'trains.dateInPast'))
        return
      }

      let fromStation
      let toStation
      try {
        ;[fromStation, toStation] = await Promise.all([
          context.resolveStation(fromInput),
          context.resolveStation(toInput),
        ])
      } catch {
        await send(api, chatId, t(lang, 'trains.lookupFailed'))
        return
      }
      if (!fromStation) {
        await send(api, chatId, t(lang, 'trains.stationNotFound', { query: escapeHtml(fromInput) }))
        return
      }
      if (!toStation) {
        await send(api, chatId, t(lang, 'trains.stationNotFound', { query: escapeHtml(toInput) }))
        return
      }
      if (fromStation.code === toStation.code) {
        await send(api, chatId, t(lang, 'trains.sameStation'))
        return
      }

      try {
        const result = await context.lookupTrains(fromStation.code, toStation.code, parsedDate.indian)
        const dateInfo = result?.date || parsedDate
        const out = formatTrainsPage({
          from: {
            code: fromStation.code,
            name: fromStation.name || result?.source?.name || fromStation.code,
          },
          to: {
            code: toStation.code,
            name: toStation.name || result?.destination?.name || toStation.code,
          },
          date: makeDateInfo(dateInfo.iso) || dateInfo || parsedDate,
          trains: result?.trains || [],
          classFilter: filter || 'ALL',
          page: 0,
          pageSize: 5,
          now: context.now(),
          lang,
        })
        await send(api, chatId, out.text, out.reply_markup ? { reply_markup: out.reply_markup } : {})
      } catch (error) {
        if (error instanceof TrainApiError && error.code === 'date_in_past') {
          await send(api, chatId, t(lang, 'trains.dateInPast'))
        } else if (error instanceof TrainApiError && error.code === 'invalid_date') {
          await send(api, chatId, t(lang, 'trains.invalidDate'))
        } else if (error instanceof TrainApiError && error.code === 'invalid_station') {
          await send(api, chatId, t(lang, 'trains.lookupFailed'))
        } else {
          await send(api, chatId, t(lang, 'trains.lookupFailed'))
        }
      }
      return
    }

    case '/station': {
      if (!argText) {
        await send(api, chatId, t(lang, 'station.usage'))
        return
      }
      try {
        const stations = await context.searchStations(argText)
        const out = formatStationSearch(argText, stations, { now: context.now(), lang })
        await send(api, chatId, out.text, out.reply_markup ? { reply_markup: out.reply_markup } : {})
      } catch {
        await send(api, chatId, t(lang, 'station.failed'))
      }
      return
    }

    case '/board': {
      if (!argText) {
        await send(api, chatId, t(lang, 'board.usage'))
        return
      }
      let hours = 4
      let tokens = args
      const lastToken = tokens[tokens.length - 1]
      if (tokens.length >= 2 && /^\d+$/.test(lastToken)) {
        if (lastToken !== '2' && lastToken !== '4') {
          await send(api, chatId, t(lang, 'board.usage'))
          return
        }
        hours = Number(lastToken)
        tokens = tokens.slice(0, -1)
      }
      const query = clean(tokens.join(' '))
      if (!query) {
        await send(api, chatId, t(lang, 'board.usage'))
        return
      }
      const upperQuery = query.toUpperCase()
      const looksLikeCode = /^[A-Z0-9]{2,6}$/.test(upperQuery)

      let board = null
      let code = ''
      if (looksLikeCode) {
        // A short token may be a station code (NDLS) or a short city name
        // (Delhi). Try the board directly first, then fall back to search.
        try {
          board = await context.lookupBoard(upperQuery, hours)
          code = upperQuery
        } catch {
          board = null
        }
      }
      if (!board) {
        let station = null
        try {
          station = await context.resolveStation(query)
        } catch {
          await send(api, chatId, t(lang, 'board.unavailable'))
          return
        }
        const resolvedCode = String(station?.code || '').toUpperCase()
        if (!/^[A-Z0-9]{2,6}$/.test(resolvedCode)) {
          await send(api, chatId, t(lang, looksLikeCode ? 'board.unavailable' : 'board.usage'))
          return
        }
        code = resolvedCode
        try {
          board = await context.lookupBoard(code, hours)
        } catch {
          await send(api, chatId, t(lang, 'board.unavailable'))
          return
        }
      }
      const out = formatStationBoard(board, { now: context.now(), lang, hours, stationCode: code })
      await send(api, chatId, out.text, out.reply_markup ? { reply_markup: out.reply_markup } : {})
      return
    }

    case '/track': {
      if (stateError) {
        await send(api, chatId, t(lang, 'err.storage'))
        return
      }
      if (!argText) {
        const out = formatTrackedList(state, { now: context.now(), lang })
        await send(api, chatId, out.text, out.reply_markup ? { reply_markup: out.reply_markup } : {})
        return
      }
      const pnr = singlePnrFromArg(argText)
      if (!pnr) {
        await send(api, chatId, t(lang, 'track.invalid'))
        return
      }
      let payload
      try {
        payload = await context.lookupPnr(pnr)
      } catch {
        await send(api, chatId, t(lang, 'track.failed'))
        return
      }
      try {
        const entry = trackedEntryFromPayload(pnr, payload)
        const result = await context.store.addTracked(chatId, entry)
        if (result.status === 'added') {
          await send(
            api,
            chatId,
            t(lang, 'track.added', {
              pnr: escapeHtml(pnr),
              train: trainLabel(entry),
              date: dateLabel(entry, lang),
              route: routeLabel(entry),
            }),
          )
        } else if (result.status === 'already') {
          await send(api, chatId, t(lang, 'track.already'))
        } else if (result.status === 'limit') {
          await send(api, chatId, t(lang, 'track.limit', { max: result.max }))
        } else if (result.status === 'expired') {
          await send(api, chatId, t(lang, 'track.expired'))
        } else {
          await send(api, chatId, t(lang, 'err.actionFailed'))
        }
      } catch {
        await send(api, chatId, t(lang, 'err.storage'))
      }
      return
    }

    case '/untrack': {
      if (!argText) {
        await send(api, chatId, t(lang, 'track.untrackUsage'))
        return
      }
      const pnr = singlePnrFromArg(argText)
      if (!pnr) {
        await send(api, chatId, t(lang, 'track.invalid'))
        return
      }
      if (stateError) {
        await send(api, chatId, t(lang, 'err.storage'))
        return
      }
      try {
        const result = await context.store.removeTracked(chatId, pnr)
        await send(
          api,
          chatId,
          result.removed ? t(lang, 'track.untracked', { pnr: escapeHtml(pnr) }) : t(lang, 'track.notTracked'),
        )
      } catch {
        await send(api, chatId, t(lang, 'err.storage'))
      }
      return
    }

    case '/save': {
      if (!argText) {
        await send(api, chatId, t(lang, 'trip.usage'))
        return
      }
      const [pnrToken, ...labelTokens] = args
      const pnr = singlePnrFromArg(pnrToken)
      if (!pnr) {
        await send(api, chatId, t(lang, 'trip.invalid'))
        return
      }
      if (stateError) {
        await send(api, chatId, t(lang, 'err.storage'))
        return
      }
      const label = clean(labelTokens.join(' ')).slice(0, LIMITS.labelChars)
      let payload
      try {
        payload = await context.lookupPnr(pnr)
      } catch {
        await send(api, chatId, t(lang, 'trip.lookupFailed'))
        return
      }
      try {
        const fields = trackedEntryFromPayload(pnr, payload)
        const result = await context.store.saveTrip(chatId, { ...fields, label })
        if (result.status === 'saved' || result.status === 'updated') {
          const entry = result.trip || { ...fields, label }
          const labelSuffix = clean(entry.label) ? ` · ${escapeHtml(clean(entry.label))}` : ''
          await send(
            api,
            chatId,
            t(lang, result.status === 'saved' ? 'trip.saved' : 'trip.updated', {
              label: labelSuffix,
              pnr: escapeHtml(pnr),
              train: trainLabel(entry),
              route: routeLabel(entry),
              date: dateLabel(entry, lang),
            }),
          )
        } else if (result.status === 'limit') {
          await send(api, chatId, t(lang, 'trip.limit', { max: result.max }))
        } else if (result.status === 'expired') {
          await send(api, chatId, t(lang, 'trip.expired'))
        } else {
          await send(api, chatId, t(lang, 'err.actionFailed'))
        }
      } catch {
        await send(api, chatId, t(lang, 'err.storage'))
      }
      return
    }

    case '/trips': {
      if (stateError) {
        await send(api, chatId, t(lang, 'err.storage'))
        return
      }
      const out = formatSavedTrips(state, { now: context.now(), lang })
      await send(api, chatId, out.text, out.reply_markup ? { reply_markup: out.reply_markup } : {})
      return
    }

    case '/unsave': {
      if (!argText) {
        await send(api, chatId, t(lang, 'trip.unsaveUsage'))
        return
      }
      if (stateError) {
        await send(api, chatId, t(lang, 'err.storage'))
        return
      }
      try {
        const result = await context.store.removeTrip(chatId, args[0])
        await send(
          api,
          chatId,
          result.removed ? t(lang, 'trip.removed', { pnr: escapeHtml(result.pnr) }) : t(lang, 'trip.notFound'),
        )
      } catch {
        await send(api, chatId, t(lang, 'err.storage'))
      }
      return
    }

    case '/forget': {
      if (stateError) {
        await send(api, chatId, t(lang, 'err.storage'))
        return
      }
      const trackedCount = Array.isArray(state.tracked) ? state.tracked.length : 0
      const tripsCount = Array.isArray(state.trips) ? state.trips.length : 0
      if (trackedCount === 0 && tripsCount === 0) {
        await send(api, chatId, t(lang, 'forget.nothing'))
        return
      }
      const keyboard = {
        inline_keyboard: [
          [
            { text: t(lang, 'btn.forgetYes'), callback_data: 'fg:yes' },
            { text: t(lang, 'btn.forgetNo'), callback_data: 'fg:no' },
          ],
        ],
      }
      await send(
        api,
        chatId,
        t(lang, 'forget.confirm', { tracked: trackedCount, trips: tripsCount }),
        { reply_markup: keyboard },
      )
      return
    }

    case '/feedback': {
      if (!argText) {
        await send(api, chatId, t(lang, 'feedback.usage'))
        return
      }
      if (argText.length > LIMITS.feedbackChars) {
        await send(api, chatId, t(lang, 'feedback.tooLong'))
        return
      }
      if (stateError) {
        await send(api, chatId, t(lang, 'err.storage'))
        return
      }
      try {
        await context.store.addFeedback({ chatId, lang, text: argText })
      } catch (error) {
        if (error?.code === 'feedback_too_long') {
          await send(api, chatId, t(lang, 'feedback.tooLong'))
        } else {
          await send(api, chatId, t(lang, 'feedback.failed'))
        }
        return
      }
      const admin = clean(context.adminChatId)
      if (/^-?\d+$/.test(admin)) {
        try {
          await send(
            api,
            admin,
            t('en', 'feedback.adminHeader', {
              chatId: escapeHtml(chatId),
              lang: escapeHtml(lang),
              text: escapeHtml(argText),
            }),
          )
        } catch {
          // Feedback is already stored in Blob; admin forwarding is best-effort.
        }
      }
      await send(api, chatId, t(lang, 'feedback.thanks'))
      return
    }

    case '/inbox': {
      const admin = clean(context.adminChatId)
      if (!admin || String(chatId) !== admin) {
        await send(api, chatId, t(lang, 'feedback.inboxDenied'))
        return
      }
      if (stateError) {
        await send(api, chatId, t(lang, 'err.storage'))
        return
      }
      try {
        const records = await context.store.listFeedback({ limit: 5 })
        if (records.length === 0) {
          await send(api, chatId, t(lang, 'feedback.inboxEmpty'))
          return
        }
        const lines = [t(lang, 'feedback.inboxTitle')]
        records.forEach((record, index) => {
          const created = new Date(record.createdAt)
          const date = Number.isNaN(created.getTime()) ? '—' : formatIstDateTime(created, lang)
          lines.push(
            '',
            t(lang, 'feedback.inboxItem', {
              number: index + 1,
              date: escapeHtml(date),
              chatId: escapeHtml(record.chatId),
              lang: escapeHtml(record.lang),
              text: escapeHtml(String(record.text ?? '').slice(0, 500)),
            }),
          )
        })
        await send(api, chatId, lines.join('\n'))
      } catch {
        await send(api, chatId, t(lang, 'err.storage'))
      }
      return
    }

    case '/card': {
      if (!argText) {
        await send(api, chatId, t(lang, 'card.usage'))
        return
      }
      const parsed = parsePnrCommand(argText)
      if (parsed.type === 'length') {
        await send(api, chatId, t(lang, 'err.length', { count: parsed.count }))
        return
      }
      if (parsed.type !== 'pnrs' || parsed.pnrs.length !== 1) {
        await send(api, chatId, t(lang, 'card.usage'))
        return
      }
      await sendCard(chatId, parsed.pnrs[0], context, { lang })
      return
    }

    default:
      await send(api, chatId, t(lang, 'err.unknownCommand'))
  }
}

/* ------------------------------------------------------------------ */
/* Messages                                                             */
/* ------------------------------------------------------------------ */

async function handleMessage(message, context) {
  const { api } = context
  const chatId = message.chat.id
  const { state, error: stateError } = await loadState(context.store, chatId)
  const lang = state.lang || 'hinglish'

  const attachment = getAttachment(message)
  if (attachment) {
    await handleAttachment(chatId, attachment, context, lang)
    return
  }

  if (typeof message.text !== 'string') {
    await send(api, chatId, t(lang, 'err.notText'))
    return
  }

  const text = message.text.trim()
  if (!text) {
    await send(api, chatId, t(lang, 'err.empty'))
    return
  }

  if (text.startsWith('/')) {
    await handleCommand({ chatId, text, context, state, stateError, lang })
    return
  }

  const parsed = extractMessagePnrs(text)
  if (parsed.type === 'length') {
    await send(api, chatId, t(lang, 'err.length', { count: parsed.count }))
    return
  }
  if (parsed.type === 'pnrs') {
    await sendPnrList(chatId, parsed.pnrs, context, { lang })
    return
  }
  await send(api, chatId, t(lang, 'err.noPnrDigits'))
}

/* ------------------------------------------------------------------ */
/* Callbacks                                                            */
/* ------------------------------------------------------------------ */

async function handleCallback(query, context) {
  const { api } = context
  const data = typeof query.data === 'string' ? query.data : ''
  const parts = data.split(':')
  const action = parts[0]
  const chatId = query.message?.chat?.id
  const { state, error: stateError } =
    chatId === undefined ? { state: emptyState(), error: null } : await loadState(context.store, chatId)
  const lang = state.lang || 'hinglish'

  const expired = async () => {
    await answerCallback(api, query.id, t(lang, 'err.callbackExpired'))
  }

  if (chatId === undefined || chatId === null) {
    await expired()
    return
  }

  switch (action) {
    case 'st': {
      const pnr = parts[1]
      if (!isValidPnr(pnr)) return expired()
      await answerCallback(api, query.id)
      try {
        const payload = await context.lookupPnr(pnr)
        const out = formatPnrStatus(payload, {
          now: context.now(),
          pnr,
          lang,
          botUsername: context.botUsername,
        })
        await editOrSend(api, query, out.text, out.reply_markup)
      } catch (error) {
        await editOrSend(api, query, errorText(pnr, error, lang), retryKeyboard(pnr, { lang }))
      }
      return
    }

    case 'rt': {
      const pnr = parts[1]
      if (!isValidPnr(pnr)) return expired()
      await answerCallback(api, query.id)
      try {
        const payload = await context.lookupPnr(pnr)
        const stops = await context.lookupRoute(payload)
        const out = formatRoute(payload, stops, { now: context.now(), pnr, lang })
        await editOrSend(api, query, out.text, out.reply_markup)
      } catch (error) {
        await editOrSend(api, query, errorText(pnr, error, lang), backKeyboard(pnr, { lang }))
      }
      return
    }

    case 'lv': {
      const trainNo = parts[1]
      const compact = parts[2]
      const iso = compactToIso(compact)
      if (!isValidTrainNo(trainNo) || !iso) return expired()
      await answerCallback(api, query.id)
      try {
        const live = await context.lookupLiveStatus(trainNo, iso)
        const out = formatLiveStatus(live, { now: context.now(), lang, trainNo })
        await editOrSend(api, query, out.text, out.reply_markup)
      } catch {
        await editOrSend(api, query, t(lang, 'live.noData'), {
          inline_keyboard: [
            [{ text: t(lang, 'btn.refreshRunning'), callback_data: `lv:${trainNo}:${compact}` }],
          ],
        })
      }
      return
    }

    case 'img': {
      const pnr = parts[1]
      if (!isValidPnr(pnr)) return expired()
      await answerCallback(api, query.id)
      await sendCard(chatId, pnr, context, { lang })
      return
    }

    case 'tk': {
      const pnr = parts[1]
      if (!isValidPnr(pnr)) return expired()
      let payload
      try {
        payload = await context.lookupPnr(pnr)
      } catch {
        await answerCallback(api, query.id, t(lang, 'track.failed'))
        return
      }
      if (stateError) {
        await answerCallback(api, query.id, t(lang, 'err.storage'))
        return
      }
      try {
        const entry = trackedEntryFromPayload(pnr, payload)
        const result = await context.store.addTracked(chatId, entry)
        if (result.status === 'added') {
          await answerCallback(api, query.id, t(lang, 'track.callbackAdded'))
        } else if (result.status === 'already') {
          await answerCallback(api, query.id, t(lang, 'track.callbackAlready'))
        } else if (result.status === 'limit') {
          await answerCallback(api, query.id, t(lang, 'track.callbackLimit', { max: result.max }))
        } else if (result.status === 'expired') {
          await answerCallback(api, query.id, t(lang, 'track.expired'))
        } else {
          await answerCallback(api, query.id, t(lang, 'err.actionFailed'))
        }
      } catch {
        await answerCallback(api, query.id, t(lang, 'err.storage'))
      }
      return
    }

    case 'ut': {
      const pnr = parts[1]
      if (!isValidPnr(pnr)) return expired()
      if (stateError) {
        await answerCallback(api, query.id, t(lang, 'err.storage'))
        return
      }
      try {
        const result = await context.store.removeTracked(chatId, pnr)
        if (!result.removed) {
          await answerCallback(api, query.id, t(lang, 'track.notTracked'))
          return
        }
        await answerCallback(api, query.id, t(lang, 'track.untracked', { pnr }))
        if (!isMediaMessage(query.message)) {
          const fresh = await context.store.getChat(chatId)
          const out = formatTrackedList(fresh, { now: context.now(), lang })
          await editOrSend(api, query, out.text, out.reply_markup)
        }
      } catch {
        await answerCallback(api, query.id, t(lang, 'err.storage'))
      }
      return
    }

    case 'us': {
      const pnr = parts[1]
      if (!isValidPnr(pnr)) return expired()
      if (stateError) {
        await answerCallback(api, query.id, t(lang, 'err.storage'))
        return
      }
      try {
        const result = await context.store.removeTrip(chatId, pnr)
        if (!result.removed) {
          await answerCallback(api, query.id, t(lang, 'trip.notFound'))
          return
        }
        await answerCallback(api, query.id, t(lang, 'trip.removed', { pnr: result.pnr }))
        if (!isMediaMessage(query.message)) {
          const fresh = await context.store.getChat(chatId)
          const out = formatSavedTrips(fresh, { now: context.now(), lang })
          await editOrSend(api, query, out.text, out.reply_markup)
        }
      } catch {
        await answerCallback(api, query.id, t(lang, 'err.storage'))
      }
      return
    }

    case 'vt': {
      const pnr = parts[1]
      if (!isValidPnr(pnr)) return expired()
      if (stateError) {
        await answerCallback(api, query.id, t(lang, 'err.storage'))
        return
      }
      const trip = (Array.isArray(state.trips) ? state.trips : []).find((item) => item.pnr === pnr)
      if (!trip) {
        await answerCallback(api, query.id, t(lang, 'trip.viewCallbackMissing'))
        return
      }
      await answerCallback(api, query.id)
      try {
        const payload = await context.lookupPnr(pnr)
        const out = formatPnrStatus(payload, {
          now: context.now(),
          pnr,
          lang,
          botUsername: context.botUsername,
        })
        await editOrSend(api, query, out.text, out.reply_markup)
      } catch {
        const out = formatTripOffline(trip, { now: context.now(), lang })
        await editOrSend(api, query, out.text)
      }
      return
    }

    case 'tr': {
      const from = String(parts[1] || '').toUpperCase()
      const to = String(parts[2] || '').toUpperCase()
      const compact = parts[3]
      const rawClass = String(parts[4] || 'ALL').toUpperCase()
      const page = Number(parts[5])
      const iso = compactToIso(compact)
      const filter = rawClass === 'ALL' ? '' : classFilterValue(rawClass)
      if (
        !/^[A-Z0-9]{2,6}$/.test(from) ||
        !/^[A-Z0-9]{2,6}$/.test(to) ||
        !iso ||
        (rawClass !== 'ALL' && !filter) ||
        !Number.isInteger(page) ||
        page < 0 ||
        page > 1000
      ) {
        return expired()
      }
      await answerCallback(api, query.id)
      try {
        const dateInfo = makeDateInfo(iso)
        const result = await context.lookupTrains(from, to, dateInfo.indian)
        const date = result?.date?.iso ? result.date : dateInfo
        const out = formatTrainsPage({
          from: { code: from, name: result?.source?.name || from },
          to: { code: to, name: result?.destination?.name || to },
          date,
          trains: result?.trains || [],
          classFilter: filter || 'ALL',
          page,
          pageSize: 5,
          now: context.now(),
          lang,
        })
        await editOrSend(api, query, out.text, out.reply_markup)
      } catch (error) {
        const text =
          error instanceof TrainApiError && error.code === 'date_in_past'
            ? t(lang, 'trains.dateInPast')
            : t(lang, 'trains.lookupFailed')
        await editOrSend(api, query, text)
      }
      return
    }

    case 'bd': {
      const code = String(parts[1] || '').toUpperCase()
      const hours = Number(parts[2])
      if (!/^[A-Z0-9]{2,6}$/.test(code) || (hours !== 2 && hours !== 4)) return expired()
      await answerCallback(api, query.id)
      try {
        const board = await context.lookupBoard(code, hours)
        const out = formatStationBoard(board, { now: context.now(), lang, hours, stationCode: code })
        await editOrSend(api, query, out.text, out.reply_markup)
      } catch {
        await editOrSend(api, query, t(lang, 'board.unavailable'))
      }
      return
    }

    case 'lg': {
      const nextLang = normalizeLang(parts[1])
      if (!nextLang) {
        await answerCallback(api, query.id, t(lang, 'lang.invalid'))
        return
      }
      if (stateError) {
        await answerCallback(api, query.id, t(lang, 'err.storage'))
        return
      }
      try {
        await context.store.setLang(chatId, nextLang)
      } catch {
        await answerCallback(api, query.id, t(lang, 'err.storage'))
        return
      }
      await answerCallback(api, query.id)
      await editOrSend(api, query, t(nextLang, 'lang.changed', { lang: LANGUAGES[nextLang] }))
      return
    }

    case 'fg': {
      const choice = parts[1]
      if (choice !== 'yes' && choice !== 'no') return expired()
      await answerCallback(api, query.id)
      if (choice === 'no') {
        await editOrSend(api, query, t(lang, 'forget.cancelled'))
        return
      }
      if (stateError) {
        await editOrSend(api, query, t(lang, 'err.storage'))
        return
      }
      try {
        await context.store.forget(chatId)
        await editOrSend(api, query, t(lang, 'forget.done'))
      } catch {
        await editOrSend(api, query, t(lang, 'err.storage'))
      }
      return
    }

    default:
      await expired()
  }
}

/* ------------------------------------------------------------------ */
/* Update entry point                                                   */
/* ------------------------------------------------------------------ */

export async function handleUpdate(update, deps) {
  if (!update || typeof update !== 'object') return
  const context = resolveContext(deps)
  if (!context.api) return

  const callback = update.callback_query
  const message = update.message
  const chatId = callback ? callback.message?.chat?.id : message?.chat?.id

  if (chatId !== undefined && chatId !== null) {
    const isAttachment = !callback && Boolean(getAttachment(message))
    const verdict = context.rateLimiter.check(`chat:${chatId}`, { cost: isAttachment ? 3 : 1 })
    if (!verdict.allowed) {
      const { state } = await loadState(context.store, chatId)
      const lang = state.lang || 'hinglish'
      const text = t(lang, 'err.rateLimited', { seconds: verdict.retryAfterSeconds })
      try {
        if (callback) await answerCallback(context.api, callback.id, text)
        else await send(context.api, chatId, text)
      } catch {
        // Rate-limit reply is best-effort.
      }
      return
    }
  }

  if (callback) {
    await handleCallback(callback, context)
    return
  }
  if (!message || !message.chat || message.chat.id === undefined) return
  await handleMessage(message, context)
}
