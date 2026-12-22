const API_BASE = 'https://api.telegram.org'

export class TelegramApiError extends Error {
  constructor(method, description, code = 'telegram_error') {
    super(`${method}: ${description}`)
    this.name = 'TelegramApiError'
    this.method = method
    this.description = description
    this.code = code
  }
}

/**
 * Small typed wrapper around the Bot API methods the bot needs.
 * `fetchImpl` is injectable so tests never touch the real Telegram API.
 */
export function createTelegramApi(token, { fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  async function call(method, params = {}) {
    let response
    try {
      response = await fetchImpl(`${API_BASE}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new TelegramApiError(
        method,
        error?.name === 'TimeoutError' ? 'Telegram request timed out' : 'Telegram request failed',
        'network',
      )
    }

    let json = null
    try {
      json = await response.json()
    } catch {
      // Handled below with the HTTP status.
    }

    if (!response.ok || !json?.ok) {
      throw new TelegramApiError(
        method,
        json?.description || `Telegram returned HTTP ${response.status}`,
        json?.error_code || response.status,
      )
    }
    return json.result
  }

  return {
    call,
    sendMessage: (chatId, text, extra = {}) =>
      call('sendMessage', { chat_id: chatId, text, ...extra }),
    editMessageText: (chatId, messageId, text, extra = {}) =>
      call('editMessageText', { chat_id: chatId, message_id: messageId, text, ...extra }),
    answerCallbackQuery: (callbackQueryId, extra = {}) =>
      call('answerCallbackQuery', { callback_query_id: callbackQueryId, ...extra }),
    sendChatAction: (chatId, action) => call('sendChatAction', { chat_id: chatId, action }),
  }
}
