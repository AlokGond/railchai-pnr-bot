import { isValidPnr } from './confirmtkt.js'
import {
  backKeyboard,
  escapeHtml,
  formatPnrStatus,
  formatRoute,
  retryKeyboard,
} from './format.js'

const HTML = { parse_mode: 'HTML', disable_web_page_preview: true }

export const WELCOME_TEXT = [
  '👋 <b>Namaste! Main PNR Status Bot hoon.</b>',
  '',
  'Apna <b>10-digit PNR</b> bhejiye — main train, chart status, platform aur har passenger ka booking/current status bata dunga.',
  '',
  '<b>Kaise use karein</b>',
  '• Seedha 10-digit PNR message karein',
  '• Ya /pnr 1234567890 likhein',
  '• Status ke neeche Refresh aur Route aur stops buttons milenge',
  '',
  '<i>Live data via ConfirmTkt.</i>',
].join('\n')

export const HELP_TEXT = [
  '<b>PNR Status Bot — madad</b>',
  '',
  '1. 10-digit PNR seedha bhejein (sirf digits).',
  '2. Ya /pnr 1234567890 likhein.',
  '3. Status message ke buttons:',
  '   • Refresh status — latest status dobara laayein',
  '   • Route aur stops — train ke scheduled stops dekhein',
  '',
  '<b>Dhyan dein</b>',
  '• Chart prepare hone se pehle PNR invalid ya flushed aa sakta hai.',
  '• Data live ConfirmTkt se aata hai; service busy ho toh thodi der baad try karein.',
  '• Yeh bot aapka PNR save nahi karta.',
].join('\n')

function lengthErrorText(digits) {
  const count = String(digits).length
  return `⚠️ PNR <b>10 digit</b> ka hota hai — aapne <b>${count}</b> digit bheje hain.\n\nSahi PNR dobara bhejiye.`
}

export function errorText(pnr, error) {
  const header = `🚆 <b>PNR ${escapeHtml(pnr)}</b>\n\n`
  const code = error && typeof error === 'object' ? error.code : ''

  switch (code) {
    case 'flushed':
      return (
        header +
        '⏳ Yeh PNR abhi fetch nahi ho paya — chart prepare nahi hua hai ya PNR invalid/flushed hai.\n\nThodi der baad dobara try karein.'
      )
    case 'invalid':
      return header + '❌ Yeh PNR valid nahi lag raha. 10 digit check karke dobara bhejiye.'
    case 'rate_limited':
      return header + '⏳ Live service abhi busy hai. 1–2 minute baad dobara try karein.'
    case 'timeout':
      return header + '⌛ Live PNR service ne time le liya. Thodi der baad dobara try karein.'
    case 'network':
      return header + '📡 Live PNR service se connect nahi ho paya. Thodi der baad dobara try karein.'
    case 'schedule_unavailable':
      return header + '🛤 Train ka schedule abhi nahi mil raha. Thodi der baad route button dobara dabayein.'
    default: {
      const detail =
        error instanceof Error && error.message && code !== 'no_payload' && code !== 'http' && code !== 'upstream' && code !== 'bad_response'
          ? `\n\n<i>${escapeHtml(error.message)}</i>`
          : ''
      return header + '⚠️ PNR check nahi ho paya. Thodi der baad dobara try karein.' + detail
    }
  }
}

async function sendStatus(chatId, pnr, deps) {
  const { api, lookupPnr, now = () => new Date() } = deps
  if (typeof api.sendChatAction === 'function') {
    try {
      await api.sendChatAction(chatId, 'typing')
    } catch {
      // Typing indicator is optional.
    }
  }

  try {
    const payload = await lookupPnr(pnr)
    const { text, reply_markup } = formatPnrStatus(payload, { now: now(), pnr })
    await api.sendMessage(chatId, text, { ...HTML, ...(reply_markup ? { reply_markup } : {}) })
  } catch (error) {
    await api.sendMessage(chatId, errorText(pnr, error), HTML)
  }
}

async function handleMessage(message, deps) {
  const { api } = deps
  const chatId = message.chat.id

  if (typeof message.text !== 'string') {
    await api.sendMessage(chatId, '📝 Sirf text me 10-digit PNR bhejiye. /help dekhein.', HTML)
    return
  }

  const text = message.text.trim()
  if (!text) {
    await api.sendMessage(chatId, '10-digit PNR bhejiye. /help dekhein.', HTML)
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
          'PNR sirf digits me hota hai. Jaise: <code>/pnr 1234567890</code>',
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
      'Yeh command samajh nahi aaya. /help dekhein ya seedha 10-digit PNR bhejein.',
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
    '10-digit PNR bhejiye (sirf digits) — jaise <code>1234567890</code>. /help dekhein.',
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
        text: 'Yeh button purana ho gaya. PNR dobara bhejein.',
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
