import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { handleUpdate } from '../lib/handler.js'
import {
  MAX_TICKET_FILE_BYTES,
  TicketAnalysisError,
  analyzeTicketBuffer,
  detectTicketFileKind,
  extractPnrFromText,
  extractTicketDetails,
} from '../lib/ticket.js'

const FIXTURE_PNR = '4829173650'
const photoFixture = readFileSync(fileURLToPath(new URL('./fixtures/ticket-photo.jpg', import.meta.url)))
const scanFixture = readFileSync(fileURLToPath(new URL('./fixtures/ticket-scan.pdf', import.meta.url)))

function makeTextPdf(lines) {
  const escape = (line) =>
    line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
  const content = [
    'BT',
    '/F1 12 Tf',
    '72 720 Td',
    '14 TL',
    ...lines.map((line, index) => `${index ? 'T* ' : ''}(${escape(line)}) Tj`),
    'ET',
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ]

  let out = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'))
    out += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let index = 1; index <= objects.length; index += 1) {
    out += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/* ------------------------------------------------------------------ */
/* Text extraction                                                      */
/* ------------------------------------------------------------------ */

test('extractPnrFromText handles labelled, grouped, confused and embedded PNRs', () => {
  assert.equal(extractPnrFromText('PNR No : 2301091072'), '2301091072')
  assert.equal(extractPnrFromText('Your PNR Number: 2301 0910 72'), '2301091072')
  assert.equal(extractPnrFromText('PNR No : 23O1O91O72'), '2301091072')
  assert.equal(extractPnrFromText('Mera PNR 1234567890 hai, status batao'), '1234567890')
  assert.equal(extractPnrFromText('PNR No :\n2301091072\nTrain No : 14674'), '2301091072')
  assert.equal(extractPnrFromText('Ticket PNR: 4829173650 Train No 14674'), '4829173650')
})

test('extractPnrFromText ignores phone numbers, ticket numbers and invalid runs', () => {
  assert.equal(extractPnrFromText('Mobile: 9876543210'), null)
  assert.equal(extractPnrFromText('Contact 9876543210 for queries'), null)
  assert.equal(extractPnrFromText('Ticket No : 1234567890'), null)
  assert.equal(extractPnrFromText('GSTIN 27ABCDE1234F1Z5 Invoice 1234567890'), null)
  assert.equal(extractPnrFromText('PNR: 12345678901'), null)
  assert.equal(extractPnrFromText('PNR No : 12O4'), null)
  assert.equal(extractPnrFromText('No travel details here'), null)
  assert.equal(extractPnrFromText(''), null)
})

test('extractTicketDetails reads the common printed ticket fields', () => {
  const details = extractTicketDetails(
    [
      'Indian Railways Electronic Reservation Slip',
      'PNR No : 4829173650',
      'Train No : 14674 SHAHEED EXP',
      'Date of Journey : 22-12-2026',
      'From : SIRHIND JN (SIR)',
      'To : DEORIA SADAR (DEOS)',
      'Class : SL   Quota : GENERAL',
      'Chart Status : CHART PREPARED',
    ].join('\n'),
  )

  assert.deepEqual(details, {
    trainNo: '14674',
    trainName: 'SHAHEED EXP',
    journeyDate: '22-12-2026',
    from: 'SIRHIND JN',
    fromCode: 'SIR',
    to: 'DEORIA SADAR',
    toCode: 'DEOS',
    travelClass: 'SL',
    quota: 'GENERAL',
    chartStatus: 'CHART PREPARED',
  })
  assert.deepEqual(extractTicketDetails(''), {})
})

/* ------------------------------------------------------------------ */
/* File type + validation                                               */
/* ------------------------------------------------------------------ */

test('detectTicketFileKind uses magic bytes before names or MIME types', () => {
  assert.equal(detectTicketFileKind(Buffer.from('%PDF-1.7\n')), 'pdf')
  assert.equal(detectTicketFileKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image')
  assert.equal(
    detectTicketFileKind(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    'image',
  )
  assert.equal(detectTicketFileKind(Buffer.from('hello'), { fileName: 'ticket.pdf' }), 'pdf')
  assert.equal(
    detectTicketFileKind(Buffer.from('hello'), { mimeType: 'application/pdf' }),
    'pdf',
  )
  assert.equal(detectTicketFileKind(Buffer.from('hello'), { fileName: 'photo.jpg' }), 'image')
  assert.equal(
    detectTicketFileKind(Buffer.from('hello'), { mimeType: 'image/png' }),
    'image',
  )
  assert.equal(detectTicketFileKind(Buffer.from('hello'), { fileName: 'notes.txt' }), null)
  assert.equal(detectTicketFileKind(Buffer.alloc(0)), null)
})

test('analyzeTicketBuffer rejects empty, oversized, unsupported and corrupt files with codes', async () => {
  await assert.rejects(
    analyzeTicketBuffer(Buffer.alloc(0)),
    (error) => error instanceof TicketAnalysisError && error.code === 'empty_file',
  )
  await assert.rejects(
    analyzeTicketBuffer(Buffer.alloc(MAX_TICKET_FILE_BYTES + 1)),
    (error) => error instanceof TicketAnalysisError && error.code === 'file_too_large',
  )
  await assert.rejects(
    analyzeTicketBuffer(Buffer.from('plain notes'), { fileName: 'notes.txt' }),
    (error) => error instanceof TicketAnalysisError && error.code === 'unsupported_type',
  )
  await assert.rejects(
    analyzeTicketBuffer(Buffer.from('%PDF-1.4\nthis is not a real pdf'), {
      fileName: 'broken.pdf',
      mimeType: 'application/pdf',
    }),
    (error) => error instanceof TicketAnalysisError && error.code === 'unreadable_file',
  )
  await assert.rejects(
    analyzeTicketBuffer(Buffer.from('not really an image'), {
      fileName: 'broken.jpg',
      mimeType: 'image/jpeg',
    }),
    (error) => error instanceof TicketAnalysisError && error.code === 'unreadable_file',
  )
})

/* ------------------------------------------------------------------ */
/* Real OCR + PDF extraction                                            */
/* ------------------------------------------------------------------ */

test('ticket photo fixture is OCRed into a PNR and ticket details', async () => {
  const result = await analyzeTicketBuffer(photoFixture, {
    fileName: 'ticket-photo.jpg',
    mimeType: 'image/jpeg',
  })
  assert.equal(result.pnr, FIXTURE_PNR)
  assert.equal(result.fileType, 'image')
  assert.equal(result.details.trainNo, '14674')
  assert.match(result.details.trainName, /SHAHEED EXP/)
  assert.equal(result.details.journeyDate, '22-12-2026')
  assert.equal(result.details.fromCode, 'SIR')
  assert.equal(result.details.toCode, 'DEOS')
  assert.equal(result.details.travelClass, 'SL')
})

test('scanned PDF fixture without a text layer is OCRed from its embedded image', async () => {
  const result = await analyzeTicketBuffer(scanFixture, { mimeType: 'application/pdf' })
  assert.equal(result.pnr, FIXTURE_PNR)
  assert.equal(result.fileType, 'pdf-scan')
  assert.equal(result.details.trainNo, '14674')
  assert.equal(result.details.travelClass, 'SL')
})

test('digital PDF fixture is read from its text layer without OCR', async () => {
  const pdf = makeTextPdf([
    'Indian Railways Electronic Reservation Slip',
    'PNR No : 4829173650',
    'Train No : 14674 SHAHEED EXP',
    'Date of Journey : 22-12-2026',
    'From : SIRHIND JN (SIR)',
    'To : DEORIA SADAR (DEOS)',
    'Class : SL Quota : GENERAL',
  ])
  const result = await analyzeTicketBuffer(pdf, {
    fileName: 'ticket.pdf',
    mimeType: 'application/pdf',
  })
  assert.equal(result.pnr, FIXTURE_PNR)
  assert.equal(result.fileType, 'pdf-text')
  assert.equal(result.details.trainNo, '14674')
  assert.equal(result.details.toCode, 'DEOS')
  assert.equal(result.details.travelClass, 'SL')
})

test('photo sent through the update handler produces a branded RailChai status card', async () => {
  const sent = []
  let pnrLookedUp = ''
  const api = {
    sendMessage: async (...args) => sent.push(args),
    sendChatAction: async () => {},
    getFile: async () => ({ file_path: 'photos/ticket_photo.jpg', file_size: photoFixture.length }),
    downloadFile: async () => photoFixture,
  }
  const payload = {
    pnr: FIXTURE_PNR,
    trainNo: '14674',
    trainName: 'SHAHEED EXP',
    doj: '22-12-2026',
    sourceDoj: '22-12-2026',
    from: 'SIR',
    to: 'DEOS',
    boardingPoint: 'SIR',
    boardingStationName: 'Sirhind Jn',
    reservationUpto: 'DEOS',
    reservationUptoName: 'Deoria Sadar',
    class: 'SL',
    quota: 'GN',
    chartPrepared: true,
    passengerStatus: [
      {
        number: 1,
        bookingStatus: 'GNWL 86',
        currentStatus: 'RAC S1 63',
        currentCoachId: 'S1',
        currentBerthNo: '63',
      },
    ],
  }

  await handleUpdate(
    {
      update_id: 30,
      message: {
        message_id: 301,
        chat: { id: 777 },
        photo: [{ file_id: 'photo-large', width: 1000, height: 1300, file_size: photoFixture.length }],
      },
    },
    {
      api,
      lookupPnr: async (pnr) => {
        pnrLookedUp = pnr
        return payload
      },
      now: () => new Date('2026-12-22T12:00:00Z'),
    },
  )

  assert.equal(pnrLookedUp, FIXTURE_PNR)
  assert.equal(sent.length, 1)
  const [chatId, text, extra] = sent[0]
  assert.equal(chatId, 777)
  assert.match(text, /^📄 <b>Ticket se PNR mil gaya<\/b>\n\n🚆 <b>PNR 4829173650<\/b>/)
  assert.match(text, /Shaheed Exp<\/b> · Train 14674/)
  assert.match(text, /Current: <code>RAC S1 63<\/code>/)
  assert.match(text, /RailChai · Updated/)
  assert.equal(extra.reply_markup.inline_keyboard[0][0].callback_data, 'st:4829173650')
  assert.ok(!/confirmtkt/i.test(text))
})
