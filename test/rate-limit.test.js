import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_RATE_LIMIT,
  createRateLimiter,
  getDefaultRateLimiter,
} from '../lib/rate-limit.js'

function makeClock(start = 1_000_000) {
  let current = start
  return {
    now: () => current,
    advance(ms) {
      current += ms
    },
  }
}

test('allows requests up to the limit, then blocks with retryAfter', () => {
  const clock = makeClock()
  const limiter = createRateLimiter({ windowMs: 60_000, max: 3, now: clock.now })

  const first = limiter.check('chat:1')
  assert.deepEqual(first, {
    allowed: true,
    limit: 3,
    remaining: 2,
    cost: 1,
    retryAfterSeconds: 0,
    resetAt: clock.now() + 60_000,
  })
  assert.equal(limiter.check('chat:1').remaining, 1)
  assert.equal(limiter.check('chat:1').remaining, 0)

  const blocked = limiter.check('chat:1')
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.remaining, 0)
  assert.equal(blocked.retryAfterSeconds, 60)
  assert.equal(blocked.resetAt, clock.now() + 60_000)

  // Another chat has its own bucket.
  assert.equal(limiter.check('chat:2').allowed, true)

  // Halfway through the window the block still reports the remaining wait.
  clock.advance(25_500)
  const stillBlocked = limiter.check('chat:1')
  assert.equal(stillBlocked.allowed, false)
  assert.equal(stillBlocked.retryAfterSeconds, 35)

  // Once the first hit leaves the sliding window a request is allowed again.
  clock.advance(35_000)
  const allowed = limiter.check('chat:1')
  assert.equal(allowed.allowed, true)
  assert.equal(allowed.remaining, 2)
})

test('weighted costs consume multiple slots and are capped at the limit', () => {
  const clock = makeClock()
  const limiter = createRateLimiter({ windowMs: 30_000, max: 5, now: clock.now })

  const heavy = limiter.check('chat:1', { cost: 4 })
  assert.equal(heavy.allowed, true)
  assert.equal(heavy.cost, 4)
  assert.equal(heavy.remaining, 1)

  const blocked = limiter.check('chat:1', { cost: 2 })
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.cost, 2)
  assert.equal(blocked.remaining, 1)

  // A single-slot request still fits.
  assert.equal(limiter.check('chat:1').allowed, true)
  assert.equal(limiter.check('chat:1').allowed, false)

  // Cost larger than the limit is clamped to the limit.
  const clamped = createRateLimiter({ windowMs: 30_000, max: 4, now: clock.now })
  assert.equal(clamped.check('chat:9', { cost: 99 }).cost, 4)
  assert.equal(clamped.check('chat:9', { cost: 1 }).allowed, false)

  // Invalid costs fall back to 1.
  assert.equal(clamped.check('chat:10', { cost: 'abc' }).cost, 1)
  assert.equal(clamped.check('chat:10', { cost: -3 }).cost, 1)
})

test('reset clears one key or all keys', () => {
  const clock = makeClock()
  const limiter = createRateLimiter({ windowMs: 60_000, max: 1, now: clock.now })
  assert.equal(limiter.check('a').allowed, true)
  assert.equal(limiter.check('b').allowed, true)
  assert.equal(limiter.check('a').allowed, false)

  limiter.reset('a')
  assert.equal(limiter.check('a').allowed, true)
  assert.equal(limiter.size(), 2)

  limiter.reset()
  assert.equal(limiter.size(), 0)
  assert.equal(limiter.check('b').allowed, true)
})

test('bounded key map evicts old keys and refreshes active offenders', () => {
  const clock = makeClock()
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2, maxKeys: 16, now: clock.now })

  for (let index = 0; index < 16; index += 1) {
    assert.equal(limiter.check(`chat:${index}`).allowed, true)
  }
  assert.equal(limiter.size(), 16)

  // chat:0 is the oldest; checking it again would still be allowed, but we
  // hammer chat:1 until blocked so it is refreshed to the newest position.
  limiter.check('chat:1')
  limiter.check('chat:1')
  assert.equal(limiter.check('chat:1').allowed, false)
  assert.equal(limiter.size(), 16)

  limiter.check('chat:new')
  assert.equal(limiter.size(), 16)
  // Oldest (chat:0) was evicted; refreshed hot key chat:2..16 remain? At
  // least the map never grows beyond maxKeys and chat:1 is still present.
  assert.equal(limiter.check('chat:1').allowed, false)
})

test('expired buckets are pruned when over capacity', () => {
  const clock = makeClock()
  const limiter = createRateLimiter({ windowMs: 10_000, max: 5, maxKeys: 16, now: clock.now })
  for (let index = 0; index < 16; index += 1) limiter.check(`old:${index}`)
  clock.advance(11_000)
  // One active key triggers a prune of all expired buckets.
  limiter.check('fresh')
  assert.equal(limiter.size(), 1)
})

test('options are sanitised and the default limiter is a singleton', () => {
  const limiter = createRateLimiter({ windowMs: 1, max: 0, maxKeys: 1 })
  assert.equal(limiter.windowMs, 1000)
  assert.equal(limiter.max, DEFAULT_RATE_LIMIT.max)
  const first = getDefaultRateLimiter()
  assert.equal(getDefaultRateLimiter(), first)
  assert.equal(first.windowMs, DEFAULT_RATE_LIMIT.windowMs)
  assert.equal(first.max, DEFAULT_RATE_LIMIT.max)
})
