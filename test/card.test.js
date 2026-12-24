import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CardError,
  buildStatusCard,
  cardPlainText,
  generateStatusCard,
} from '../lib/card.js'

const NOW = new Date('2026-12-22T06:00:00Z')

function payload(overrides = {}) {
  return {
    pnr: '1234567890',
    trainNo: '14674',
    trainName: 'SHAHEED EXP',
    doj: '24-12-2026',
    sourceDoj: '24-12-2026',
    destinationDoj: '25-12-2026',
    from: 'SIR',
    to: 'DEOS',
    boardingPoint: 'SIR',
    boardingStationName: 'Sirhind Junction',
    reservationUptoName: 'Deoria Sadar',
    class: 'SL',
    quota: 'GN',
    departureTime: '17:02',
    arrivalTime: '13:15',
    expectedPlatformNo: '2',
    chartPrepared: false,
    bookingFare: '505',
    passengerStatus: [
      {
        number: 1,
        bookingStatus: 'GNWL 86',
        currentStatus: 'RAC S1 63',
        currentCoachId: 'S1',
        currentBerthNo: 63,
        currentBerthCode: 'LB',
      },
      {
        number: 2,
        bookingStatus: 'GNWL 86',
        currentStatus: 'CNF S2 12',
        currentCoachId: 'S2',
        currentBerthNo: 12,
        currentBerthCode: 'UB',
      },
    ],
    ...overrides,
  }
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  visit(node)
  const children = node.props?.children
  if (Array.isArray(children)) for (const child of children) walk(child, visit)
  else if (children && typeof children === 'object') walk(children, visit)
}

test('cardPlainText strips HTML and emoji while decoding entities', () => {
  assert.equal(cardPlainText('<b>A &amp; B</b> 🚆'), 'A & B')
  assert.equal(cardPlainText('📅 <b>Journey date:</b> &lt;today&gt;'), 'Journey date: <today>')
  assert.equal(cardPlainText(null), '')
})

test('buildStatusCard produces a Satori-safe tree with all content', () => {
  const { element, width, height } = buildStatusCard(payload(), {
    lang: 'hinglish',
    now: NOW,
    botUsername: '@pnr_statusbot',
  })
  assert.equal(width, 1080)
  assert.ok(height >= 1040)
  const rootStyle = element.props.style
  assert.equal(rootStyle.width, '1080px')
  assert.equal(rootStyle.height, `${height}px`)
  assert.equal(rootStyle.boxSizing, 'border-box')
  assert.equal(rootStyle.display, 'flex')

  // Satori requires every div with element children to be a flex container.
  let elementNodes = 0
  let divsWithElementChildren = 0
  walk(element, (node) => {
    assert.equal(node.type, 'div')
    const children = node.props.children
    if (Array.isArray(children)) {
      divsWithElementChildren += 1
      assert.equal(
        node.props.style.display,
        'flex',
        `missing display:flex (${JSON.stringify(children.slice(0, 2))})`,
      )
      for (const child of children) {
        assert.ok(child && typeof child === 'object' && child.type === 'div')
      }
    } else if (typeof children === 'string') {
      elementNodes += 1
    } else {
      // The footer spacer is an intentionally empty flex div.
      assert.equal(children, undefined)
      assert.equal(node.props.style.display, 'flex')
    }
  })
  assert.ok(divsWithElementChildren > 10)
  assert.ok(elementNodes > 20)

  const serialised = JSON.stringify(element)
  assert.match(serialised, /RailChai/)
  assert.match(serialised, /1234567890/)
  assert.match(serialised, /Shaheed Exp/)
  assert.match(serialised, /Sirhind Junction \(SIR\)/)
  assert.match(serialised, /Deoria Sadar \(DEOS\)/)
  assert.match(serialised, /RAC S1 63/)
  assert.match(serialised, /CNF S2 12/)
  assert.match(serialised, /t\.me\/pnr_statusbot/)
  assert.doesNotMatch(serialised, /confirmtkt|ConfirmTkt/i)
})

test('buildStatusCard localises Hindi and English labels and shows cancellation', () => {
  const hi = buildStatusCard(payload({ chartPrepared: true }), { lang: 'hi', now: NOW })
  const hiText = JSON.stringify(hi.element)
  assert.match(hiText, /यात्रा की तारीख़/)
  assert.match(hiText, /रूट/)
  assert.match(hiText, /तैयार/)

  const en = buildStatusCard(payload({ chartPrepared: true }), { lang: 'en', now: NOW })
  const enText = JSON.stringify(en.element)
  assert.match(enText, /Journey date/)
  assert.match(enText, /Route/)
  assert.match(enText, /Prepared|prepared/)

  const baseHeight = buildStatusCard(payload(), { lang: 'hinglish', now: NOW }).height
  const cancelled = buildStatusCard(
    payload({ trainCancelledFlag: true, passengerStatus: [] }),
    { lang: 'hinglish', now: NOW },
  )
  assert.ok(cancelled.height > 0)
  assert.match(JSON.stringify(cancelled.element), /Train|train/)

  // Helper text row is added for cancelled trains in all languages.
  const cancelledHi = buildStatusCard(payload({ trainCancelledFlag: 'true' }), {
    lang: 'hi',
    now: NOW,
  })
  assert.match(JSON.stringify(cancelledHi.element), /रद्द/)
  assert.ok(baseHeight >= 1040)
})

test('buildStatusCard handles missing passengers and optional fields', () => {
  const minimal = buildStatusCard(
    { pnr: '0987654321', trainNo: '12345', passengerStatus: [] },
    { lang: 'en', now: NOW },
  )
  const serialised = JSON.stringify(minimal.element)
  assert.match(serialised, /0987654321/)
  assert.match(serialised, /Train 12345/)
  assert.ok(minimal.height >= 1040)
})

test('generateStatusCard renders valid PNG data in every language', async () => {
  for (const lang of ['hinglish', 'hi', 'en']) {
    const png = await generateStatusCard(payload(), { lang, now: NOW, pnr: '1234567890' })
    assert.ok(Buffer.isBuffer(png))
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.equal(png.readUInt32BE(16), 1080)
    assert.ok(png.readUInt32BE(20) >= 1040)
    assert.ok(png.length > 15_000, `unexpectedly small ${lang} PNG (${png.length} bytes)`)
  }

  const cancelled = await generateStatusCard(
    payload({ trainCancelledFlag: true }),
    { lang: 'en', now: NOW },
  )
  assert.deepEqual([...cancelled.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])
  assert.equal(cancelled.readUInt32BE(16), 1080)
})

test('generateStatusCard rejects missing payloads with CardError', async () => {
  await assert.rejects(() => generateStatusCard(null), (error) => {
    assert.ok(error instanceof CardError)
    assert.equal(error.code, 'invalid_payload')
    return true
  })
})
