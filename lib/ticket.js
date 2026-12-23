import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

/**
 * Ticket PDF/photo analysis. PDFs with a real text layer are read directly;
 * photos, screenshots and scanned PDFs go through a bundled Tesseract WASM
 * engine. Nothing is sent to a third-party OCR service and files are never
 * written to disk.
 */

export const MAX_TICKET_FILE_BYTES = 10 * 1024 * 1024

const MODEL_PATH = fileURLToPath(new URL('../assets/eng.traineddata', import.meta.url))
const MAX_PDF_PAGES = 3
const MAX_PDF_OCR_IMAGES = 4
const MIN_PDF_IMAGE_PIXELS = 120_000
const MAX_OCR_DIMENSION = 1600
const MAX_IMAGE_PIXELS = 50_000_000
const MIN_LABELED_DIGITS = 5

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
 * Finds the most likely 10-digit PNR in ticket text or OCR output.
 * Labelled PNRs win, allow common OCR digit confusions and grouped digits;
 * unlabelled 10-digit numbers are accepted only when they are not a phone
 * number, invoice id and similar.
 */
export function extractPnrFromText(text) {
  const source = String(text ?? '')
    .normalize('NFKC')
    .replace(/\r/g, '')
  const lines = source.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trim())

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
    if (candidate) return candidate
  }

  const exactPnr = /(?<!\d)(\d{10})(?!\d)/g
  for (const line of lines) {
    if (!line) continue
    exactPnr.lastIndex = 0
    let match
    while ((match = exactPnr.exec(line))) {
      const context = line.slice(Math.max(0, match.index - 36), match.index)
      if (NON_PNR_CONTEXT_RE.test(context)) continue
      return match[1]
    }
  }
  return null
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
    ;({ default: sharp } = await import('sharp'))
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
  const text = await ocrImageBuffer(buffer)
  return {
    pnr: extractPnrFromText(text),
    details: extractTicketDetails(text),
    fileType: 'image',
  }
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

    const textPnr = extractPnrFromText(text)
    if (textPnr) {
      return {
        pnr: textPnr,
        details: extractTicketDetails(text),
        fileType: 'pdf-text',
      }
    }

    // Scanned ticket PDFs have no text layer: OCR the embedded page images.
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

    let combinedText = text
    for (const image of images.slice(0, MAX_PDF_OCR_IMAGES)) {
      let ocrText = ''
      try {
        ocrText = await ocrImageBuffer(Buffer.from(image.data))
      } catch (error) {
        if (error instanceof TicketAnalysisError && error.code === 'ocr_failed') throw error
        continue
      }
      if (!ocrText.trim()) continue
      combinedText += `${combinedText ? '\n' : ''}${ocrText}`
      const ocrPnr = extractPnrFromText(ocrText)
      if (ocrPnr) {
        return {
          pnr: ocrPnr,
          details: extractTicketDetails(ocrText),
          fileType: 'pdf-scan',
        }
      }
    }

    return {
      pnr: null,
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
 * Reads a ticket buffer (PDF or image) and returns any PNR and ticket details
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

  return kind === 'pdf' ? analyzePdf(buffer) : analyzeImage(buffer)
}
