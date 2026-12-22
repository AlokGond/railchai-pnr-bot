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
  '👋 <b>Namaste! Main RailChai PNR Bot hoon.</b>',
  '',
  'Apna <b>10 digit ka PNR</b> bhejiye aur turant status paayein:',
  '• Train ka naam aur number',
  '• Journey date, class aur platform',
  '• Chart ban gaya ya nahi',
  '• Har passenger ka booking aur current status',
  '',
  '<b>Aise use karein</b>',
  '• Neeche seedha 10 digit ka PNR likh kar bhejiye',
  '• Ya <code>/pnr 1234567890</code> bhejiye',
  '',
  '<i>RailChai — aapka PNR status, ek hi message me.</i>',
].join('\n')

export const HELP_TEXT = [
  '<b>RailChai PNR Bot — Madad</b>',
  '',
  '1. 10 digit ka PNR seedha likh kar bhejiye.',
  '2. Ya <code>/pnr 1234567890</code> bhejiye.',
  '3. Status message me 2 buttons milenge:',
  '   • 🔄 Refresh Status — taaza status dekhein',
  '   • 🛤 Route &amp; Stops — train kahan-kahan rukegi',
  '',
  '<b>Dhyan rakhein</b>',
  '• PNR sirf 10 digit ka hota hai (sirf numbers).',
  '• Chart banne se pehle status "not available" aa sakta hai. Thodi der baad dobara try karein.',
  '• Aapka PNR kahin save nahi kiya jata.',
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
    await api.sendMessage(chatId, '📝 Kripya PNR text me bhejiye (10 digit, sirf numbers). /help dekhein.', HTML)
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
