export class FakeRedisClient {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now
    this.values = new Map()
  }

  eval(_script, _keyCount, key, windowMs, maxRequests) {
    if (this.commandError) {
      return Promise.reject(this.commandError)
    }

    const now = this.now()
    const window = Number(windowMs)
    const limit = Number(maxRequests)
    let entry = this.values.get(key)

    if (!entry || entry.expiresAt <= now) {
      entry = { count: 0, expiresAt: now + window }
    }

    entry.count += 1
    this.values.set(key, entry)

    if (entry.count > limit) {
      return Promise.resolve([0, Math.max(0, entry.expiresAt - now)])
    }

    return Promise.resolve([1, Math.max(0, entry.expiresAt - now)])
  }

  clear() {
    this.values.clear()
  }
}
