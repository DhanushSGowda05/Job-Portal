import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import request from 'supertest'
import Redis from 'ioredis'
import { createApp } from '../app.js'
import { createRedisClient } from '../config/redis.js'

const testUserHeader = 'x-test-clerk-user-id'

const syntheticClerkMiddleware = (req, res, next) => {
  const userId = req.get(testUserHeader) || null
  const authObject = { userId, tokenType: 'session_token' }
  const auth = () => authObject
  Object.assign(auth, authObject)
  req.auth = auth
  next()
}

const attachResume = (httpRequest) => httpRequest.attach(
  'resume',
  Buffer.from('%PDF-1.7\nsynthetic'),
  { filename: 'resume.pdf', contentType: 'application/pdf' },
)

const makeRedisApp = (redisClient) => createApp({
  clerkAuthMiddleware: syntheticClerkMiddleware,
  setupSentryErrorHandler: () => {},
  resumeAnalysisRedisClient: redisClient,
  resumeAnalysisPdfExtractor: async () => ({ text: 'synthetic', pageCount: 1, pages: ['synthetic'] }),
  resumeAnalysisGeminiAnalyzer: async () => ({
    documentType: 'resume',
    overallScore: '8/10',
    strengths: [],
    improvements: [],
    keywords: [],
    summary: 'synthetic',
    performanceMetrics: {},
    actionItems: [],
    proTips: [],
  }),
  resumeAnalysisChecklistBuilder: () => [],
})

const getRedisClient = async () => {
  const redisUrl =
    process.env.REDIS_TEST_URL ||
    process.env.REDIS_URL ||
    'redis://127.0.0.1:6379'
  const client = createRedisClient({ redisUrl, lazyConnect: true })
  client.on('error', () => {})

  try {
    await client.connect()
    await client.ping()
    return client
  } catch (error) {
    client.disconnect()
    throw error
  }
}

describe('Resume analysis Redis integration', () => {
  it('shares quota, enforces concurrency, and derives Retry-After', { timeout: 10000 }, async (t) => {
    let redisClient
    try {
      redisClient = await getRedisClient()
    } catch (error) {
      const redisConfigured = Boolean(
        process.env.REDIS_TEST_URL || process.env.REDIS_URL,
      )
      if (redisConfigured) {
        throw error
      }
      t.skip('Redis is unavailable locally and no Redis test environment is configured')
      return
    }

    const redisClientForRoutes = redisClient
    const firstApp = makeRedisApp(redisClientForRoutes)
    const secondApp = makeRedisApp(redisClientForRoutes)
    const userId = 'clerk_test_redis_concurrent'
    await redisClient.del(`resume-analysis:${userId}`)

    try {
      const concurrentResponses = await Promise.all(
        Array.from({ length: 20 }, (_, index) => attachResume(
          request(index % 2 === 0 ? firstApp : secondApp)
            .post('/api/users/analyze-resume')
            .set(testUserHeader, userId),
        )),
      )

      const successCount = concurrentResponses.filter(({ status }) => status === 200).length
      const limitedResponses = concurrentResponses.filter(({ status }) => status === 429)
      assert.equal(
        successCount,
        5,
        JSON.stringify(concurrentResponses.map(({ status, body }) => ({ status, body }))),
      )
      assert.equal(
        limitedResponses.length,
        15,
        JSON.stringify(concurrentResponses.map(({ status, body }) => ({ status, body }))),
      )
      assert.ok(limitedResponses.every(({ headers }) => Number(headers['retry-after']) > 0))

      const retryKey = `resume-analysis:${userId}`
      await redisClient.del(retryKey)

      const resetResponse = await attachResume(
        request(firstApp)
          .post('/api/users/analyze-resume')
          .set(testUserHeader, userId),
      )
      assert.equal(resetResponse.status, 200)
    } finally {
      await redisClient.quit()
    }
  })

  it('returns 503 for an unavailable Redis client', async () => {
    const client = new Redis('redis://127.0.0.1:1', {
      lazyConnect: true,
      retryStrategy: null,
    })
    client.on('error', () => {})
    const app = makeRedisApp(client)

    const response = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, 'clerk_test_redis_down'),
    )

    assert.equal(response.status, 503)
    assert.equal(response.body.code, 'RATE_LIMIT_SERVICE_UNAVAILABLE')
    client.disconnect()
  })
})
