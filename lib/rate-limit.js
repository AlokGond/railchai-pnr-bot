/**
 * Small in-memory sliding-window rate limiter, keyed per chat.
 *
 * Serverless instances are ephemeral, so this is a best-effort abuse guard
 * rather than a billing boundary: it stops one chat from hammering commands,
 * ticket OCR or upstream train lookups in a burst while keeping the normal
 * experience (status checks, multi-PNR summaries) comfortably inside the
 * limit.
 */
export const DEFAULT_RATE_LIMIT = {
  windowMs: 60_000,
  max: 12,
  maxKeys: 5000,
}

export function createRateLimiter({
  windowMs = DEFAULT_RATE_LIMIT.windowMs,
  max = DEFAULT_RATE_LIMIT.max,
  maxKeys = DEFAULT_RATE_LIMIT.maxKeys,
  now = () => Date.now(),
} = {}) {
  const safeWindow = Math.max(1000, Number(windowMs) || DEFAULT_RATE_LIMIT.windowMs)
  const safeMax = Math.max(1, Math.floor(Number(max) || DEFAULT_RATE_LIMIT.max))
  const safeMaxKeys = Math.max(16, Math.floor(Number(maxKeys) || DEFAULT_RATE_LIMIT.maxKeys))
  const buckets = new Map()

  function pruneExpired(nowMs) {
    const cutoff = nowMs - safeWindow
    for (const [key, hits] of buckets) {
      if (hits.length === 0 || hits[hits.length - 1] <= cutoff) buckets.delete(key)
    }
  }

  function pruneOverflow() {
    while (buckets.size > safeMaxKeys) {
      const oldestKey = buckets.keys().next().value
      buckets.delete(oldestKey)
    }
  }

  function check(rawKey, { cost = 1 } = {}) {
    const key = String(rawKey ?? 'unknown')
    const nowMs = Number(now())
    const weight = Math.max(1, Math.min(safeMax, Math.floor(Number(cost) || 1)))
    const cutoff = nowMs - safeWindow
    const existing = buckets.get(key)
    const recent = existing ? existing.filter((stamp) => stamp > cutoff) : []
    const remaining = Math.max(0, safeMax - recent.length)

    if (recent.length + weight > safeMax) {
      // Refresh recency so an active offender is not the first key evicted.
      buckets.delete(key)
      buckets.set(key, recent)
      if (buckets.size > safeMaxKeys) {
        pruneExpired(nowMs)
        pruneOverflow()
      }
      const oldest = recent[0] ?? nowMs
      const retryAfterMs = Math.max(0, oldest + safeWindow - nowMs)
      return {
        allowed: false,
        limit: safeMax,
        remaining,
        cost: weight,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
        resetAt: oldest + safeWindow,
      }
    }

    for (let index = 0; index < weight; index += 1) recent.push(nowMs)
    buckets.delete(key)
    buckets.set(key, recent)
    if (buckets.size > safeMaxKeys) {
      pruneExpired(nowMs)
      pruneOverflow()
    }
    return {
      allowed: true,
      limit: safeMax,
      remaining: Math.max(0, safeMax - recent.length),
      cost: weight,
      retryAfterSeconds: 0,
      resetAt: nowMs + safeWindow,
    }
  }

  function reset(rawKey) {
    if (rawKey === undefined) {
      buckets.clear()
      return
    }
    buckets.delete(String(rawKey))
  }

  function size() {
    return buckets.size
  }

  return { check, reset, size, windowMs: safeWindow, max: safeMax }
}

let defaultLimiter = null

export function getDefaultRateLimiter() {
  if (!defaultLimiter) defaultLimiter = createRateLimiter()
  return defaultLimiter
}
