import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import jsQR from 'jsqr'

/**
 * Ticket PDF/photo analysis. QR codes printed on a ticket are decoded first
 * (jsQR over a sharp-normalised RGBA bitmap, full image plus overlapping
 * tiles); if no usable QR is found, PDFs with a real text layer are read
 * directly and photos/screenshots/scanned PDFs go through a bundled Tesseract
 * WASM engine. Nothing is sent to a third-party OCR service and files are
 * never written to disk.
 */

export const MAX_TICKET_FILE_BYTES = 10 * 1024 * 1024

const MODEL_PATH = fileURLToPath(new URL('../assets/eng.traineddata', import.meta.url))
const MAX_PDF_PAGES = 3
const MAX_PDF_OCR_IMAGES = 4
const MIN_PDF_IMAGE_PIXELS = 120_000
const MAX_OCR_DIMENSION = 1600
const MAX_QR_DIMENSION = 1400
const MAX_IMAGE_PIXELS = 50_000_000
const MIN_LABELED_DIGITS = 5
const MAX_EXTRACTED_PNRS = 10

const OCR_CONFUSIONS = {
  O: '0',
  o: '0',
  D: '0',
  Q: '0',
  I: '1',
  l: '1',
  i: '1',
  '|': '1',
  '!': '1',
  Z: '2',
  z: '2',
  A: '4',
  S: '5',
  s: '5',
  G: '6',
  b: '6',
  T: '7',
  g: '9',
  q: '9',
  B: '8',
}

const PNR_LABEL_RE = /\bP\s*N\s*R\s*(?:Number|No\.?|#)?\s*[:\-–—]?\s*(.*)$/i
const NON_PNR_CONTEXT_RE =
  /(?:mobile|phone|contact|whatsapp|aadhaar|aadhar|gstin?|invoice|bill|transaction|txn|utr|account|ticket\s*(?:no|number|id)|https?:\/\/|www\.)/i

let enginePromise = null
let sharpPromise = null

export class TicketAnalysisError extends Error {
  constructor(message, code = 'unreadable_file') {
    super(message)
    this.name = 'TicketAnalysisError'
    this.code = code
  }
}

function cleanLine(value) {
  return value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim()
}

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  if (input instanceof ArrayBuffer) return Buffer.from(input)
  return null
}

async function loadSharp() {
  if (!sharpPromise) {
    sharpPromise = import('sharp').then((module) => module.default ?? module)
    sharpPromise.catch(() => {
      sharpPromise = null
    })
  }
  return sharpPromise
}

function startsWithBytes(buffer, bytes, offset = 0) {
  if (buffer.length < offset + bytes.length) return false
  for (let index = 0; index < bytes.length; index += 1) {
    if (buffer[offset + index] !== bytes[index]) return false
  }
  return true
}

function hasImageSignature(buffer) {
  if (startsWithBytes(buffer, [0xff, 0xd8, 0xff])) return true // JPEG
  if (startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return true // PNG
  if (startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38])) return true // GIF
  if (
    startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46]) && // RIFF....WEBP
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return true
  }
  if (
    startsWithBytes(buffer, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWithBytes(buffer, [0x4d, 0x4d, 0x00, 0x2a]) ||
    startsWithBytes(buffer, [0x42, 0x4d])
  ) {
    return true // TIFF / BMP
  }
  // AVIF / HEIC: ....ftyp<brand>
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('latin1')
    if (/^(?:avif|avis|heic|heix|hevc|hevx|mif1|msf1)$/.test(brand)) return true
  }
  return false
}

export function detectTicketFileKind(input, { fileName = '', mimeType = '' } = {}) {
  const buffer = toBuffer(input)
  if (!buffer || buffer.length === 0) return null

  if (buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) return 'pdf'
  if (hasImageSignature(buffer)) return 'image'

  if (/pdf/i.test(mimeType) || /\.pdf$/i.test(fileName)) return 'pdf'
  if (
    /^image\//i.test(mimeType) ||
    /\.(?:jpe?g|png|gif|webp|tiff?|bmp|avif|heic|heif)$/i.test(fileName)
  ) {
    return 'image'
  }
  return null
}

function ocrDigit(ch) {
  if (ch >= '0' && ch <= '9') return { value: ch, real: true }
  const value = OCR_CONFUSIONS[ch]
  return value ? { value, real: false } : null
}

function readLeadingOcrDigits(segment) {
  const text = String(segment ?? '')
  let index = 0
  while (index < text.length && /[\s:;.*_#–—-]/.test(text[index])) index += 1

  let raw = ''
  let realDigits = 0
  while (index < text.length && raw.length < 10) {
    const ch = text[index]
    const mapped = ocrDigit(ch)
    if (mapped) {
      raw += ch
      if (mapped.real) realDigits += 1
      index += 1
      continue
    }
    if (/[\s.—-]/.test(ch)) {
      index += 1
      continue
    }
    break
  }

  if (raw.length !== 10 || realDigits < MIN_LABELED_DIGITS) return null
  // Reject an 11+ character numeric run rather than taking its first 10 digits.
  if (index < text.length && ocrDigit(text[index])) return null

  let digits = ''
  for (const ch of raw) digits += ocrDigit(ch).value
  return digits
}

/**
 * Finds every likely 10-digit PNR in ticket text or OCR output, in order of
 * confidence: labelled PNRs first, then standalone 10-digit numbers that are
 * not phone numbers, invoice ids and similar. Duplicates are removed.
 */
export function extractPnrsFromText(text) {
  const source = String(text ?? '')
    .normalize('NFKC')
    .replace(/\r/g, '')
  const lines = source.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trim())
  const found = []
  const add = (candidate) => {
    if (!candidate || !/^\d{10}$/.test(candidate)) return false
    if (found.includes(candidate) || found.length >= MAX_EXTRACTED_PNRS) return false
    found.push(candidate)
    return true
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line) continue
    const labeled = PNR_LABEL_RE.exec(line)
    if (!labeled) continue

    let candidate = readLeadingOcrDigits(labeled[1])
    if (!candidate) {
      // Some PDF text layers put the label and the number on separate lines.
      for (let next = index + 1; next < Math.min(index + 3, lines.length); next += 1) {
        if (!lines[next]) continue
        candidate = readLeadingOcrDigits(lines[next])
        break
      }
    }
    if (candidate) add(candidate)
  }

  const exactPnr = /(?<!\d)(\d{10})(?!\d)/g
  for (const line of lines) {
    if (!line) continue
    exactPnr.lastIndex = 0
    let match
    while ((match = exactPnr.exec(line))) {
      const context = line.slice(Math.max(0, match.index - 36), match.index)
      if (NON_PNR_CONTEXT_RE.test(context)) continue
      add(match[1])
    }
  }
  return found
}

/** Backwards-compatible helper returning the most likely PNR or null. */
export function extractPnrFromText(text) {
  return extractPnrsFromText(text)[0] ?? null
}

function normalizeDate(value) {
  const raw = cleanLine(value)
  let match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(raw)
  if (match) {
    return `${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')}-${match[3]}`
  }
  match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw)
  if (match) {
    return `${match[3].padStart(2, '0')}-${match[2].padStart(2, '0')}-${match[1]}`
  }
  return raw
}

function parseStation(value) {
  const text = cleanLine(value)
    .replace(/[;.]+$/g, '')
    .replace(/\s+(?:Class|Quota|Date|PNR|Train|Chart)\s*[:\-].*$/i, '')
    .trim()
  if (!text) return { name: '', code: '' }
  const match = /^(.*?)\s*\(([A-Za-z]{2,6})\)\s*$/.exec(text)
  if (match) {
    return { name: cleanLine(match[1]).toUpperCase(), code: match[2].toUpperCase() }
  }
  return { name: text.toUpperCase(), code: '' }
}

/**
 * Pulls the useful human-readable fields printed on a ticket. These are only
 * used to make the "PNR not found" reply more helpful, so a failure to read
 * any field is fine.
 */
export function extractTicketDetails(text) {
  const lines = String(text ?? '')
    .normalize('NFKC')
    .split(/\r?\n/)
    .map(cleanLine)
  const details = {}

  for (const line of lines) {
    if (!line) continue

    if (!details.trainNo) {
      const match = line.match(/\bTrain\s*(?:No\.?|Number|#)?\s*[:\-]?\s*(\d{3,5})\b\s*(.*)$/i)
      if (match) {
        details.trainNo = match[1]
        const name = cleanLine(match[2]).replace(
          /\s+(?:Date|Class|Quota|From|To|PNR|Chart)\s*[:\-].*$/i,
          '',
        )
        if (name && name.length <= 60) details.trainName = name
      }
    }

    if (!details.journeyDate) {
      const match = line.match(
        /\b(?:Date\s*of\s*Journey|Journey\s*Date|DOJ|D\.O\.J\.?)\s*[:\-]?\s*(\d{1,4}[-/.]\d{1,2}[-/.]\d{4})/i,
      )
      if (match) details.journeyDate = normalizeDate(match[1])
    }

    if (!details.fromCode && !details.from) {
      const match =
        line.match(/\b(?:From|Boarding(?:\s*Point|\s*Station)?)\s*[:\-]\s*(.+)$/i) ||
        (/^(?:From|Source)\s+\S/i.test(line) ? line.match(/^(?:From|Source)\s+(.+)$/i) : null)
      if (match) {
        const station = parseStation(match[1])
        if (station.name) details.from = station.name
        if (station.code) details.fromCode = station.code
      }
    }

    if (!details.toCode && !details.to) {
      const match = line.match(/\b(?:To|Destination|Reservation\s*Upto)\s*[:\-]\s*(.+)$/i)
      if (match) {
        const station = parseStation(match[1])
        if (station.name) details.to = station.name
        if (station.code) details.toCode = station.code
      }
    }

    if (!details.travelClass) {
      const match = line.match(/\bClass\s*[:\-]?\s*(SL|3A|3E|2A|1A|CC|EC|2S|FC)\b/i)
      if (match) details.travelClass = match[1].toUpperCase()
    }

    if (!details.quota) {
      const match = line.match(/\bQuota\s*[:\-]?\s*([A-Za-z]{2,12})\b/i)
      if (match) details.quota = match[1].toUpperCase()
    }

    if (!details.chartStatus) {
      const match = line.match(/\bChart\s*Status\s*[:\-]?\s*(.+)$/i)
      if (match) details.chartStatus = cleanLine(match[1])
    }
  }

  return details
}

/* ------------------------------------------------------------------ */
/* QR decoding (QR-first)                                               */
/* ------------------------------------------------------------------ */

/**
 * Decodes every distinct QR payload found in an image. The full image is
 * scanned first, then overlapping 2x2 tiles (and 3x3 if nothing was found) so
 * small QR codes in a ticket photo or several QR codes on a group ticket are
 * still picked up. Never throws; returns [] when no QR is readable.
 */
export async function decodeQrPayloads(input) {
  const buffer = toBuffer(input)
  if (!buffer || buffer.length === 0) return []

  let sharp
  try {
    sharp = await loadSharp()
  } catch {
    return []
  }

  let raw
  try {
    raw = await sharp(buffer, {
      failOn: 'error',
      limitInputPixels: MAX_IMAGE_PIXELS,
      animated: false,
    })
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({
        width: MAX_QR_DIMENSION,
        height: MAX_QR_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
  } catch {
    return []
  }

  const { data, info } = raw
  const width = info?.width || 0
  const height = info?.height || 0
  if (width < 20 || height < 20 || info.channels !== 4) return []
  if (data.length !== width * height * 4) return []

  const pixels = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length)
  const found = []
  const seen = new Set()

  const tryDecode = (view, w, h) => {
    if (w < 20 || h < 20) return
    let value = ''
    try {
      value = jsQR(view, w, h, { inversionAttempts: 'attemptBoth' })?.data || ''
    } catch {
      value = ''
    }
    if (value && !seen.has(value)) {
      seen.add(value)
      found.push(value)
    }
  }

  tryDecode(pixels, width, height)

  const scanGrid = (grid) => {
    const tileWidth = Math.ceil(width / grid)
    const tileHeight = Math.ceil(height / grid)
    const overlapX = Math.floor(tileWidth * 0.18)
    const overlapY = Math.floor(tileHeight * 0.18)
    for (let row = 0; row < grid; row += 1) {
      for (let col = 0; col < grid; col += 1) {
        const left = Math.max(0, col * tileWidth - overlapX)
        const top = Math.max(0, row * tileHeight - overlapY)
        const right = Math.min(width, (col + 1) * tileWidth + overlapX)
        const bottom = Math.min(height, (row + 1) * tileHeight + overlapY)
        const tileW = right - left
        const tileH = bottom - top
        if (tileW < 20 || tileH < 20) continue
        if (left === 0 && top === 0 && tileW === width && tileH === height) continue
        const tile = new Uint8ClampedArray(tileW * tileH * 4)
        for (let y = 0; y < tileH; y += 1) {
          const srcStart = ((top + y) * width + left) * 4
          tile.set(pixels.subarray(srcStart, srcStart + tileW * 4), y * tileW * 4)
        }
        tryDecode(tile, tileW, tileH)
      }
    }
  }

  scanGrid(2)
  if (found.length === 0) scanGrid(3)
  return found
}

/**
 * Extracts PNRs from a decoded QR payload. Ticket QR payloads are usually JSON,
 * a URL or a pipe-delimited string; the PNR may be labelled and there may be
 * more than one on a group ticket.
 */
export function extractPnrsFromQrPayload(payload) {
  const raw = String(payload ?? '').trim()
  if (!raw) return []
  const variants = [raw]
  try {
    const decoded = decodeURIComponent(raw.replace(/\+/g, ' '))
    if (decoded && decoded !== raw) variants.push(decoded)
  } catch {
    // Not URI-encoded; use the raw text only.
  }

  const found = []
  const add = (candidate) => {
    if (!candidate || !/^\d{10}$/.test(candidate)) return
    if (found.includes(candidate) || found.length >= MAX_EXTRACTED_PNRS) return
    found.push(candidate)
  }

  // 1. A labelled PNR field (JSON key, query parameter or "PNR No: ...").
  const labelled = /(?:^|[^a-z0-9])pnr[a-z0-9_]{0,16}[^0-9]{0,14}(\d{10})(?!\d)/gi
  for (const text of variants) {
    for (const match of text.matchAll(labelled)) add(match[1])
  }
  if (found.length > 0) return found

  // 2. Any standalone 10-digit number in the payload.
  for (const text of variants) {
    for (const match of text.matchAll(/(?<!\d)(\d{10})(?!\d)/g)) add(match[1])
  }
  if (found.length > 0) return found

  // 3. Grouped or OCR-like PNR text carried inside the QR payload.
  for (const text of variants) {
    for (const match of text.matchAll(/(?<!\d)(?:\d[ \t-]*){9}\d(?!\d)/g)) {
      add(match[0].replace(/\D/g, ''))
    }
    for (const candidate of extractPnrsFromText(text)) add(candidate)
  }
  return found
}

async function decodeQrPnrs(buffer) {
  try {
    const payloads = await decodeQrPayloads(buffer)
    const pnrs = []
    for (const payload of payloads) {
      for (const pnr of extractPnrsFromQrPayload(payload)) {
        if (!pnrs.includes(pnr) && pnrs.length < MAX_EXTRACTED_PNRS) pnrs.push(pnr)
      }
    }
    return pnrs
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ */
/* OCR                                                                  */
/* ------------------------------------------------------------------ */

async function getOcrEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      const [{ createOCREngine }, { loadWasmBinary }, model] = await Promise.all([
        import('tesseract-wasm'),
        import('tesseract-wasm/node'),
        fs.readFile(MODEL_PATH),
      ])
      const wasmBinary = await loadWasmBinary()
      const engine = await createOCREngine({ wasmBinary })
      engine.loadModel(model)
      return engine
    })()
    enginePromise.catch(() => {
      enginePromise = null
    })
  }
  return enginePromise
}

async function prepareImage(buffer) {
  let sharp
  try {
    sharp = await loadSharp()
  } catch {
    throw new TicketAnalysisError('Image decoder is unavailable.', 'unreadable_file')
  }

  try {
    const { data, info } = await sharp(buffer, {
      failOn: 'error',
      limitInputPixels: MAX_IMAGE_PIXELS,
      animated: false,
    })
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({
        width: MAX_OCR_DIMENSION,
        height: MAX_OCR_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })

    if (
      !info.width ||
      !info.height ||
      info.channels !== 4 ||
      data.length !== info.width * info.height * 4
    ) {
      throw new Error('Unexpected image shape')
    }
    return {
      data: new Uint8ClampedArray(data),
      width: info.width,
      height: info.height,
    }
  } catch {
    throw new TicketAnalysisError('The image could not be read.', 'unreadable_file')
  }
}

async function ocrImageBuffer(buffer) {
  const image = await prepareImage(buffer)

  let engine
  try {
    engine = await getOcrEngine()
  } catch {
    throw new TicketAnalysisError('OCR engine could not be started.', 'ocr_failed')
  }

  try {
    engine.loadImage(image)
    return String(engine.getText() ?? '')
  } catch {
    enginePromise = null
    throw new TicketAnalysisError('OCR could not read the image.', 'ocr_failed')
  }
}

async function analyzeImage(buffer) {
  // QR first: a decodable ticket QR is instant and exact, and skips OCR.
  const qrPnrs = await decodeQrPnrs(buffer)
  if (qrPnrs.length > 0) {
    return {
      pnr: qrPnrs[0],
      pnrs: qrPnrs,
      details: {},
      fileType: 'image',
      source: 'qr',
    }
  }

  const text = await ocrImageBuffer(buffer)
  const pnrs = extractPnrsFromText(text)
  return {
    pnr: pnrs[0] ?? null,
    pnrs,
    details: extractTicketDetails(text),
    fileType: 'image',
    source: 'ocr',
  }
}

async function extractPdfImages(unpdf, pdf, pages) {
  const images = []
  for (const page of pages) {
    let pageImages = []
    try {
      pageImages = await unpdf.extractImages(pdf, page, { format: 'png' })
    } catch {
      pageImages = []
    }
    for (const image of pageImages) {
      const width = Number(image?.width) || 0
      const height = Number(image?.height) || 0
      if (!image?.data?.length || width * height < MIN_PDF_IMAGE_PIXELS) continue
      images.push({ data: image.data, area: width * height })
    }
  }
  images.sort((a, b) => b.area - a.area)
  return images.slice(0, MAX_PDF_OCR_IMAGES)
}

async function analyzePdf(buffer) {
  let unpdf
  try {
    unpdf = await import('unpdf')
  } catch {
    throw new TicketAnalysisError('PDF reader is unavailable.', 'unreadable_file')
  }

  let pdf
  try {
    pdf = await unpdf.getDocumentProxy(new Uint8Array(buffer), {
      maxImageSize: 16_777_216,
      verbosity: 0,
    })
  } catch (error) {
    if (/password/i.test(String(error?.name ?? '')) || /password/i.test(String(error?.message ?? ''))) {
      throw new TicketAnalysisError('The PDF is password protected.', 'password_protected')
    }
    throw new TicketAnalysisError('The PDF could not be opened.', 'unreadable_file')
  }

  try {
    const pageCount = Math.min(Math.max(Number(pdf.numPages) || 1, 1), MAX_PDF_PAGES)
    const pages = Array.from({ length: pageCount }, (_, index) => index + 1)

    let text = ''
    try {
      const extracted = await unpdf.extractText(pdf, { mergePages: true, pages })
      text = Array.isArray(extracted.text) ? extracted.text.join('\n') : String(extracted.text ?? '')
    } catch {
      text = ''
    }

    const textPnrs = extractPnrsFromText(text)
    if (textPnrs.length > 0) {
      return {
        pnr: textPnrs[0],
        pnrs: textPnrs,
        details: extractTicketDetails(text),
        fileType: 'pdf-text',
        source: 'text',
      }
    }

    // No text layer: try QR codes in the embedded page images before OCR.
    const images = await extractPdfImages(unpdf, pdf, pages)
    const qrPnrs = []
    for (const image of images) {
      const found = await decodeQrPnrs(Buffer.from(image.data))
      for (const pnr of found) {
        if (!qrPnrs.includes(pnr) && qrPnrs.length < MAX_EXTRACTED_PNRS) qrPnrs.push(pnr)
      }
    }
    if (qrPnrs.length > 0) {
      return {
        pnr: qrPnrs[0],
        pnrs: qrPnrs,
        details: extractTicketDetails(text),
        fileType: 'pdf-qr',
        source: 'qr',
      }
    }

    // Scanned ticket PDFs: OCR the embedded page images.
    let combinedText = text
    for (const image of images) {
      let ocrText = ''
      try {
        ocrText = await ocrImageBuffer(Buffer.from(image.data))
      } catch (error) {
        if (error instanceof TicketAnalysisError && error.code === 'ocr_failed') throw error
        continue
      }
      if (!ocrText.trim()) continue
      combinedText += `${combinedText ? '\n' : ''}${ocrText}`
      const ocrPnrs = extractPnrsFromText(ocrText)
      if (ocrPnrs.length > 0) {
        return {
          pnr: ocrPnrs[0],
          pnrs: ocrPnrs,
          details: extractTicketDetails(ocrText),
          fileType: 'pdf-scan',
          source: 'ocr',
        }
      }
    }

    return {
      pnr: null,
      pnrs: [],
      details: extractTicketDetails(combinedText),
      fileType: images.length ? 'pdf-scan' : 'pdf-text',
    }
  } finally {
    try {
      await pdf.loadingTask?.destroy?.()
    } catch {
      // Cleanup failure should not change the user-facing outcome.
    }
  }
}

/**
 * Reads a ticket buffer (PDF or image) and returns any PNRs and ticket details
 * it can find. Throws TicketAnalysisError with a friendly `code` when the
 * file itself cannot be processed.
 */
export async function analyzeTicketBuffer(input, options = {}) {
  const buffer = toBuffer(input)
  if (!buffer || buffer.length === 0) {
    throw new TicketAnalysisError('The file is empty.', 'empty_file')
  }
  if (buffer.length > MAX_TICKET_FILE_BYTES) {
    throw new TicketAnalysisError('The file is too large.', 'file_too_large')
  }

  const kind = detectTicketFileKind(buffer, options)
  if (!kind) {
    throw new TicketAnalysisError('This file type is not supported.', 'unsupported_type')
  }

  const result = kind === 'pdf' ? await analyzePdf(buffer) : await analyzeImage(buffer)
  const pnrs = Array.isArray(result.pnrs)
    ? result.pnrs.filter((pnr) => /^\d{10}$/.test(pnr)).slice(0, MAX_EXTRACTED_PNRS)
    : []
  return {
    ...result,
    pnrs,
    pnr: pnrs[0] ?? result.pnr ?? null,
  }
}
