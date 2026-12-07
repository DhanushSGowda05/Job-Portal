import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import request from 'supertest'
import { Webhook } from 'svix'
import { createApp } from '../app.js'
import User from '../models/User.js'
import {
  cleanupTestDatabase,
  clearTestCollections,
  connectTestDatabase,
} from '../test-support/database.js'

const integrationEnabled = process.env.RUN_MONGODB_INTEGRATION_TESTS === '1'
const testWebhookSecret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
const userId = 'webhook-test-user'

const createUserEvent = (type, id = userId, changes = {}) => ({
  type,
  data: {
    id,
    first_name: 'Test',
    last_name: 'Candidate',
    email_addresses: [{ email_address: `${id}@example.test` }],
    image_url: `https://example.test/${id}.png`,
    ...changes,
  },
})

const signPayload = (payload) => {
  const messageId = 'msg_p5jXN8AQM9LWM0D4loKWxJek'
  const timestamp = Math.floor(Date.now() / 1000)
  const signingDate = new Date(timestamp * 1000)

  return {
    'svix-id': messageId,
    'svix-timestamp': String(timestamp),
    'svix-signature': new Webhook(testWebhookSecret).sign(
      messageId,
      signingDate,
      payload,
    ),
  }
}

const sendWebhook = (app, payload, headerOverrides = {}) => {
  const headers = {
    ...signPayload(payload),
    ...headerOverrides,
  }
  const httpRequest = request(app)
    .post('/webhooks')
    .set('Content-Type', 'application/json')

  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) {
      httpRequest.set(name, value)
    }
  }

  return httpRequest.send(payload)
}

let app
let originalWebhookSecret

describe('Clerk webhook integration', {
  concurrency: false,
  skip: integrationEnabled
    ? false
    : 'Set RUN_MONGODB_INTEGRATION_TESTS=1 and MONGODB_TEST_URI to run MongoDB integration tests',
}, () => {
  before(async () => {
    originalWebhookSecret = process.env.CLERK_WEBHOOK_SECRET
    process.env.CLERK_WEBHOOK_SECRET = testWebhookSecret

    await connectTestDatabase()

    app = createApp({
      clerkAuthMiddleware: (req, res, next) => next(),
      setupSentryErrorHandler: () => {},
    })
  })

  beforeEach(async () => {
    await clearTestCollections()
  })

  after(async () => {
    try {
      await cleanupTestDatabase()
    } finally {
      if (originalWebhookSecret === undefined) {
        delete process.env.CLERK_WEBHOOK_SECRET
      } else {
        process.env.CLERK_WEBHOOK_SECRET = originalWebhookSecret
      }
    }
  })

  it('verifies a valid signature and creates the user', async () => {
    const payload = JSON.stringify(createUserEvent('user.created'))

    const response = await sendWebhook(app, payload)
    const createdUser = await User.findById(userId)

    assert.equal(response.status, 200)
    assert.deepEqual(response.body, {})
    assert.equal(createdUser.email, `${userId}@example.test`)
    assert.equal(createdUser.name, 'Test Candidate')
    assert.equal(createdUser.image, `https://example.test/${userId}.png`)
    assert.equal(createdUser.resume, '')
  })

  it('updates the existing user for a valid user.updated event', async () => {
    await User.create({
      _id: userId,
      email: 'old@example.test',
      name: 'Old Candidate',
      image: 'https://example.test/old.png',
    })
    const payload = JSON.stringify(createUserEvent('user.updated', userId, {
      first_name: 'Updated',
      last_name: 'Candidate',
      email_addresses: [{ email_address: 'updated@example.test' }],
      image_url: 'https://example.test/updated.png',
    }))

    const response = await sendWebhook(app, payload)
    const updatedUser = await User.findById(userId)

    assert.equal(response.status, 200)
    assert.equal(updatedUser.email, 'updated@example.test')
    assert.equal(updatedUser.name, 'Updated Candidate')
    assert.equal(updatedUser.image, 'https://example.test/updated.png')
  })

  it('deletes the user for a valid user.deleted event', async () => {
    await User.create({
      _id: userId,
      email: `${userId}@example.test`,
      name: 'Test Candidate',
      image: `https://example.test/${userId}.png`,
    })
    const payload = JSON.stringify(createUserEvent('user.deleted'))

    const response = await sendWebhook(app, payload)

    assert.equal(response.status, 200)
    assert.equal(await User.findById(userId), null)
  })

  it('rejects an invalid signature', async () => {
    const payload = JSON.stringify(createUserEvent('user.created'))

    const response = await sendWebhook(app, payload, {
      'svix-signature': 'v1,invalid-signature',
    })

    assert.equal(response.status, 401)
    assert.equal(await User.findById(userId), null)
  })

  it('rejects a missing signature header', async () => {
    const payload = JSON.stringify(createUserEvent('user.created'))

    const response = await sendWebhook(app, payload, {
      'svix-signature': undefined,
    })

    assert.equal(response.status, 400)
    assert.equal(await User.findById(userId), null)
  })

  it('acknowledges unknown event types without processing them', async () => {
    const payload = JSON.stringify({
      type: 'session.created',
      data: { id: userId },
    })

    const response = await sendWebhook(app, payload)

    assert.equal(response.status, 200)
    assert.deepEqual(response.body, { received: true, ignored: true })
    assert.equal(await User.findById(userId), null)
  })

  it('returns a non-success status when event processing fails', async (t) => {
    t.mock.method(console, 'error', () => {})
    t.mock.method(User, 'create', async () => {
      throw new Error('test-only database failure')
    })
    const payload = JSON.stringify(createUserEvent('user.created'))

    const response = await sendWebhook(app, payload)

    assert.equal(response.status, 500)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Webhook processing failed',
    })
    assert.equal(JSON.stringify(response.body).includes('test-only'), false)
  })

  it('verifies the exact raw payload when JSON whitespace and formatting differ', async () => {
    const payload = `{
  "data": {
    "image_url": "https://example.test/${userId}.png",
    "email_addresses": [{"email_address": "${userId}@example.test"}],
    "last_name": "Candidate",
    "first_name": "Test",
    "id": "${userId}"
  },
  "type": "user.created"
}`

    const response = await sendWebhook(app, payload)
    const createdUser = await User.findById(userId)

    assert.equal(response.status, 200)
    assert.equal(createdUser.email, `${userId}@example.test`)
  })
})
