import { isValidPnr } from './confirmtkt.js'
import {
  backKeyboard,
  escapeHtml,
  formatPnrStatus,
  formatRoute,
  retryKeyboard,
} from './format.js'
import {
  MAX_TICKET_FILE_BYTES,
  TicketAnalysisError,
  analyzeTicketBuffer,
  extractPnrFromText,
} from './ticket.js'

const HTML = { parse_mode: 'HTML', disable_web_page_preview: true }

export const WELCOME_TEXT = [
  '👋 <b>Namaste! Main RailChai PNR Bot hoon.</b>',
  '',
  'Apna <b>10 digit ka PNR</b> bhejiye ya <b>ticket ki PDF/photo</b> — turant status paayein:',
  '• Train ka naam aur number',
  '• Journey date, class aur platform',
  '• Chart ban gaya ya nahi',
  '• Har passenger ka booking aur current status',
  '',
  '<b>Aise use karein</b>',
  '• Seedha 10 digit ka PNR likh kar bhejiye',
  '• Ya ticket ki PDF, photo ya screenshot bhejiye',
  '• Ya <code>/pnr 1234567890</code> bhejiye',
  '',
  '<i>RailChai — aapka PNR status, ek hi message me.</i>',
].join('\n')

export const HELP_TEXT = [
  '<b>RailChai PNR Bot — Madad</b>',
  '',
  '1. 10 digit ka PNR seedha likh kar bhejiye.',
  '2. Ya <code>/pnr 1234567890</code> bhejiye.',
  '3. Ticket ki PDF, photo ya screenshot bhi bhejiye — usme se PNR dhoondh kar status dikhaya jayega.',
  '',
  'Status message me 2 buttons milenge:',
  '   • 🔄 Refresh Status — taaza status dekhein',
  '   • 🛤 Route &amp; Stops — train kahan-kahan rukegi',
  '',
  '<b>Dhyan rakhein</b>',
  '• PNR sirf 10 digit ka hota hai (sirf numbers).',
  '• File 10 MB tak ki bhejiye aur PNR wala hissa saaf dikhna chahiye.',
  '• Chart banne se pehle status "not available" aa sakta hai. Thodi der baad dobara try karein.',
  '• Aapka PNR aur file kahin save nahi ki jati.',
  '',
  '<i>RailChai</i>',
].join('\n')

function lengthErrorText(digits) {
  const count = String(digits).length
  return `⚠️ PNR <b>10 digit</b> ka hota hai, lekin aapne <b>${count}</b> digit bheje hain.\n\nSahi PNR dobara bhejiye.`
}

export function errorText(pnr, error) {
  const header = `🚆 <b>PNR ${escapeHtml(pnr)}</b>\n\n`
  const code = error && typeof error === 'object' ? error.code : ''

  switch (code) {
    case 'flushed':
      return (
        header +
        '⏳ Is PNR ka status abhi nahi mil raha.\n\nHo sakta hai chart abhi tayyar na hua ho, ya PNR galat ho. Thodi der baad dobara try karein.'
      )
    case 'invalid':
      return header + '❌ Yeh PNR sahi nahi lag raha. 10 digit check karke dobara bhejiye.'
    case 'rate_limited':
      return header + '⏳ Abhi bahut zyada requests aa rahi hain. 1–2 minute baad dobara try karein.'
    case 'timeout':
      return header + '⌛ Status lene me zyada samay lag raha hai. Thodi der baad dobara try karein.'
    case 'network':
      return header + '📡 Abhi status check nahi ho paya. Thodi der baad dobara try karein.'
    case 'schedule_unavailable':
      return (
        header +
        '🛤 Train ka route abhi nahi mil raha. Thodi der baad "Route & Stops" button dobara dabayein.'
      )
    default:
      return header + '⚠️ PNR check nahi ho paya. Thodi der baad dobara try karein.'
  }
}

function fileTooLargeText() {
  return [
    '📎 File <b>10 MB</b> se badi hai.',
    '',
    'Chhoti PDF/photo bhejiye ya 10 digit ka PNR text me likh kar bhejiye.',
  ].join('\n')
}

function attachmentErrorText(error) {
  switch (error?.code) {
    case 'file_too_large':
      return fileTooLargeText()
    case 'unsupported_type':
      return [
        '📎 Yeh file type support nahi hai.',
        '',
        'Ticket ki <b>PDF</b> ya <b>photo/image</b> bhejiye, ya 10 digit ka PNR text me likh kar bhejiye.',
      ].join('\n')
    case 'password_protected':
      return [
        '🔒 Yeh PDF password se protected hai.',
        '',
        'Bina password wali PDF/photo bhejiye ya 10 digit ka PNR text me likh kar bhejiye.',
      ].join('\n')
    case 'empty_file':
    case 'file_missing':
      return '📥 File khali ya missing hai. Kripya dobara bhejiye ya 10 digit ka PNR text me likh kar bhejiye.'
    case 'ocr_failed':
    case 'unreadable_file':
      return '📄 Yeh file padhi nahi ja payi. Dusri saaf PDF/photo bhejiye ya 10 digit ka PNR text me likh kar bhejiye.'
    default:
      if (error instanceof TicketAnalysisError) {
        return '📄 Yeh file padhi nahi ja payi. Dusri saaf PDF/photo bhejiye ya 10 digit ka PNR text me likh kar bhejiye.'
      }
      return '📥 File download nahi ho payi. Kripya dobara bhejiye ya 10 digit ka PNR text me likh kar bhejiye.'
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

function noPnrText(details) {
  const summary = ticketSummary(details)
  const lines = ['📄 <b>File padh li, lekin usme 10 digit ka PNR saaf nahi mila.</b>']
  if (summary) lines.push('', `Ticket me ye details dikhi: <i>${escapeHtml(summary)}</i>`)
  lines.push(
    '',
    'PNR wala hissa saaf PDF/photo me bhejiye ya 10 digit ka PNR text me likh kar bhejiye.',
  )
  return lines.join('\n')
}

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

async function sendStatus(chatId, pnr, deps, { lead = '', typing = true } = {}) {
  const { api, lookupPnr, now = () => new Date() } = deps
  const prefix = lead ? `${lead}\n\n` : ''
  if (typing && typeof api.sendChatAction === 'function') {
    try {
      await api.sendChatAction(chatId, 'typing')
    } catch {
      // Typing indicator is optional.
    }
  }

  try {
    const payload = await lookupPnr(pnr)
    const { text, reply_markup } = formatPnrStatus(payload, { now: now(), pnr })
    await api.sendMessage(chatId, prefix + text, {
      ...HTML,
      ...(reply_markup ? { reply_markup } : {}),
    })
  } catch (error) {
    await api.sendMessage(chatId, prefix + errorText(pnr, error), HTML)
  }
}

async function handleAttachment(chatId, attachment, deps) {
  const { api } = deps
  if (attachment.fileSize > MAX_TICKET_FILE_BYTES) {
    await api.sendMessage(chatId, fileTooLargeText(), HTML)
    return
  }

  if (typeof api.sendChatAction === 'function') {
    try {
      await api.sendChatAction(chatId, 'typing')
    } catch {
      // Typing indicator is optional.
    }
  }

  const captionPnr = extractPnrFromText(attachment.caption)
  let analysis

  try {
    const file = await api.getFile(attachment.fileId)
    if (Number(file?.file_size) > MAX_TICKET_FILE_BYTES) {
      await api.sendMessage(chatId, fileTooLargeText(), HTML)
      return
    }
    const buffer = await api.downloadFile(file.file_path, { maxBytes: MAX_TICKET_FILE_BYTES })
    const analyze = typeof deps.analyzeTicket === 'function' ? deps.analyzeTicket : analyzeTicketBuffer
    analysis = await analyze(buffer, {
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
    })
  } catch (error) {
    if (captionPnr) {
      await sendStatus(chatId, captionPnr, deps, {
        lead: '📄 <b>Caption se PNR mil gaya</b>',
        typing: false,
      })
      return
    }
    await api.sendMessage(chatId, attachmentErrorText(error), HTML)
    return
  }

  if (isValidPnr(analysis?.pnr)) {
    await sendStatus(chatId, analysis.pnr, deps, {
      lead: '📄 <b>Ticket se PNR mil gaya</b>',
      typing: false,
    })
    return
  }

  if (captionPnr) {
    await sendStatus(chatId, captionPnr, deps, {
      lead: '📄 <b>Caption se PNR mil gaya</b>',
      typing: false,
    })
    return
  }

  await api.sendMessage(chatId, noPnrText(analysis?.details), HTML)
}

async function handleMessage(message, deps) {
  const { api } = deps
  const chatId = message.chat.id

  const attachment = getAttachment(message)
  if (attachment) {
    await handleAttachment(chatId, attachment, deps)
    return
  }

  if (typeof message.text !== 'string') {
    await api.sendMessage(
      chatId,
      '📝 Kripya 10 digit ka PNR text me bhejiye ya ticket ki PDF/photo bhejiye. /help dekhein.',
      HTML,
    )
    return
  }

  const text = message.text.trim()
  if (!text) {
    await api.sendMessage(chatId, 'Kripya 10 digit ka PNR bhejiye. /help dekhein.', HTML)
    return
  }

  if (text.startsWith('/')) {
    const [rawCommand, ...rest] = text.split(/\s+/)
    const command = rawCommand.split('@')[0].toLowerCase()

    if (command === '/start') {
      await api.sendMessage(chatId, WELCOME_TEXT, HTML)
      return
    }
    if (command === '/help') {
      await api.sendMessage(chatId, HELP_TEXT, HTML)
      return
    }
    if (command === '/pnr') {
      const arg = rest.join(' ').trim()
      const compactArg = arg.replace(/[\s-]/g, '')
      if (!compactArg) {
        await api.sendMessage(chatId, 'PNR bhejiye, jaise: <code>/pnr 1234567890</code>', HTML)
        return
      }
      const digits = compactArg.match(/\d+/)?.[0]
      if (!digits) {
        await api.sendMessage(
          chatId,
          'PNR me sirf numbers hote hain. Jaise: <code>/pnr 1234567890</code>',
          HTML,
        )
        return
      }
      if (!isValidPnr(digits)) {
        await api.sendMessage(chatId, lengthErrorText(digits), HTML)
        return
      }
      await sendStatus(chatId, digits, deps)
      return
    }

    await api.sendMessage(
      chatId,
      '❓ Yeh command samajh nahi aaya.\n\n/help dekhein ya seedha 10 digit ka PNR bhejiye.',
      HTML,
    )
    return
  }

  const compact = text.replace(/[\s-]/g, '')
  if (/^\d+$/.test(compact)) {
    if (isValidPnr(compact)) {
      await sendStatus(chatId, compact, deps)
    } else {
      await api.sendMessage(chatId, lengthErrorText(compact), HTML)
    }
    return
  }

  const embedded = text.match(/(?<!\d)(\d{10})(?!\d)/)
  if (embedded) {
    await sendStatus(chatId, embedded[1], deps)
    return
  }

  await api.sendMessage(
    chatId,
    '🔢 Kripya 10 digit ka PNR bhejiye (sirf numbers) — jaise <code>1234567890</code>.\n\nMadad ke liye /help dekhein.',
    HTML,
  )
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

async function handleCallback(query, deps) {
  const { api, lookupPnr, lookupRoute, now = () => new Date() } = deps
  const data = typeof query.data === 'string' ? query.data : ''
  const [action, pnr] = data.split(':')
  const chatId = query.message?.chat?.id
  const messageId = query.message?.message_id
  const validAction = action === 'st' || action === 'rt'

  if (!validAction || !isValidPnr(pnr) || chatId === undefined || messageId === undefined) {
    try {
      await api.answerCallbackQuery(query.id, {
        text: 'Yeh button purana ho gaya hai. Kripya PNR dobara bhejiye.',
      })
    } catch {
      // Nothing else to do for an expired callback.
    }
    return
  }

  try {
    await api.answerCallbackQuery(query.id)
  } catch {
    // The callback may have already expired; still try to update the message.
  }

  if (action === 'st') {
    try {
      const payload = await lookupPnr(pnr)
      const { text, reply_markup } = formatPnrStatus(payload, { now: now(), pnr })
      await editOrIgnore(api, chatId, messageId, text, reply_markup)
    } catch (error) {
      await editOrIgnore(api, chatId, messageId, errorText(pnr, error), retryKeyboard(pnr))
    }
    return
  }

  try {
    const payload = await lookupPnr(pnr)
    const flatStops = await lookupRoute(payload)
    const { text, reply_markup } = formatRoute(payload, flatStops, { now: now(), pnr })
    await editOrIgnore(api, chatId, messageId, text, reply_markup)
  } catch (error) {
    await editOrIgnore(api, chatId, messageId, errorText(pnr, error), backKeyboard(pnr))
  }
}

export async function handleUpdate(update, deps) {
  if (!update || typeof update !== 'object') return
  if (update.callback_query) {
    await handleCallback(update.callback_query, deps)
    return
  }
  const message = update.message
  if (!message || !message.chat || message.chat.id === undefined) return
  await handleMessage(message, deps)
}
