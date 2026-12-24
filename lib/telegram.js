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
export function createTelegramApi(
  token,
  {
    fetchImpl = fetch,
    timeoutMs = 10000,
    fileTimeoutMs = 15000,
    maxFileBytes = 10 * 1024 * 1024,
  } = {},
) {
  async function request(method, init, requestTimeoutMs = timeoutMs) {
    let response
    try {
      response = await fetchImpl(`${API_BASE}/bot${token}/${method}`, {
        method: 'POST',
        ...init,
        signal: AbortSignal.timeout(requestTimeoutMs),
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

  async function call(method, params = {}) {
    return request(method, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    })
  }

  /**
   * Uploads a locally generated PNG (Buffer/Uint8Array) as multipart form
   * data. String photos (file_id or URL) are sent as plain JSON instead.
   */
  async function sendPhoto(chatId, photo, extra = {}) {
    const isBinary = Buffer.isBuffer(photo) || photo instanceof Uint8Array || photo instanceof ArrayBuffer
    if (!isBinary) {
      const { mimeType: _mimeType, fileName: _fileName, ...rest } = extra
      return call('sendPhoto', { chat_id: chatId, photo: String(photo ?? ''), ...rest })
    }

    const { mimeType = 'image/png', fileName = 'railchai-status.png', ...rest } = extra
    const bytes = Buffer.isBuffer(photo) ? photo : Buffer.from(photo)
    const form = new FormData()
    form.append('chat_id', String(chatId))
    form.append('photo', new Blob([bytes], { type: mimeType }), fileName)
    for (const [key, value] of Object.entries(rest)) {
      if (value === undefined || value === null) continue
      form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
    }
    return request('sendPhoto', { body: form }, Math.max(timeoutMs, 20_000))
  }

  async function getFile(fileId) {
    const result = await call('getFile', { file_id: fileId })
    if (!result || typeof result.file_path !== 'string' || !result.file_path) {
      throw new TelegramApiError('getFile', 'Telegram did not return a file path', 'file_missing')
    }
    return result
  }

  async function downloadFile(filePath, { maxBytes = maxFileBytes } = {}) {
    const safePath = String(filePath ?? '')
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/')
    if (!safePath) {
      throw new TelegramApiError('downloadFile', 'A file path is required', 'file_missing')
    }

    let response
    try {
      response = await fetchImpl(`${API_BASE}/file/bot${token}/${safePath}`, {
        method: 'GET',
        signal: AbortSignal.timeout(fileTimeoutMs),
      })
    } catch (error) {
      throw new TelegramApiError(
        'downloadFile',
        error?.name === 'TimeoutError'
          ? 'Telegram file download timed out'
          : 'Telegram file download failed',
        'network',
      )
    }

    if (!response.ok) {
      throw new TelegramApiError(
        'downloadFile',
        `Telegram file download returned HTTP ${response.status}`,
        response.status === 413 ? 'file_too_large' : 'file_download',
      )
    }

    const declaredLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new TelegramApiError('downloadFile', 'Telegram file is too large', 'file_too_large')
    }

    let buffer
    try {
      buffer = Buffer.from(await response.arrayBuffer())
    } catch (error) {
      throw new TelegramApiError(
        'downloadFile',
        error?.name === 'TimeoutError'
          ? 'Telegram file download timed out'
          : 'Telegram file download failed',
        'network',
      )
    }

    if (buffer.length > maxBytes) {
      throw new TelegramApiError('downloadFile', 'Telegram file is too large', 'file_too_large')
    }
    if (buffer.length === 0) {
      throw new TelegramApiError('downloadFile', 'Telegram returned an empty file', 'file_empty')
    }
    return buffer
  }

  return {
    call,
    getFile,
    downloadFile,
    sendMessage: (chatId, text, extra = {}) =>
      call('sendMessage', { chat_id: chatId, text, ...extra }),
    sendPhoto,
    editMessageText: (chatId, messageId, text, extra = {}) =>
      call('editMessageText', { chat_id: chatId, message_id: messageId, text, ...extra }),
    answerCallbackQuery: (callbackQueryId, extra = {}) =>
      call('answerCallbackQuery', { callback_query_id: callbackQueryId, ...extra }),
    sendChatAction: (chatId, action) => call('sendChatAction', { chat_id: chatId, action }),
  }
}
