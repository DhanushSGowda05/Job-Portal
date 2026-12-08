import assert from 'node:assert/strict'
import { Server } from 'node:http'
import { describe, it } from 'node:test'
import mongoose from 'mongoose'
import { v2 as cloudinary } from 'cloudinary'
import request from 'supertest'

const createTestApp = async (options = {}) => {
  const { createApp } = await import('../app.js')

  return createApp({
    clerkAuthMiddleware: (req, res, next) => next(),
    setupSentryErrorHandler: () => {},
    ...options,
  })
}

describe('Express app factory', () => {
  it('imports and constructs the app without starting an HTTP listener', async (t) => {
    const listen = t.mock.method(Server.prototype, 'listen', () => {
      throw new Error('App construction must not start a listener')
    })

    const app = await createTestApp()

    assert.equal(typeof app, 'function')
    assert.equal(listen.mock.callCount(), 0)
  })

  it('returns the existing successful response from GET /', async () => {
    const app = await createTestApp()
    const response = await request(app).get('/')

    assert.equal(response.status, 200)
    assert.equal(response.text, 'api working')
  })

  it('allows the configured frontend origin with credentials', async () => {
    const previousOrigin = process.env.CLIENT_ORIGIN
    const origin = 'https://jobs.example.com'
    process.env.CLIENT_ORIGIN = origin

    try {
      const app = await createTestApp()
      const response = await request(app)
        .options('/api/jobs')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'GET')

      assert.equal(response.status, 204)
      assert.equal(response.headers['access-control-allow-origin'], origin)
      assert.equal(response.headers['access-control-allow-credentials'], 'true')
    } finally {
      if (previousOrigin === undefined) {
        delete process.env.CLIENT_ORIGIN
      } else {
        process.env.CLIENT_ORIGIN = previousOrigin
      }
    }
  })

  it('reports the app as unavailable when MongoDB is not connected', async () => {
    const app = await createTestApp()
    const response = await request(app).get('/health')

    assert.equal(response.status, 503)
    assert.deepEqual(response.body, { status: 'unavailable' })
  })

  it('does not connect to MongoDB or initialize Cloudinary during construction', async (t) => {
    const connect = t.mock.method(mongoose, 'connect', () => {
      throw new Error('App construction must not connect to MongoDB')
    })
    const configure = t.mock.method(cloudinary, 'config', () => {
      throw new Error('App construction must not configure Cloudinary')
    })

    await createTestApp()

    assert.equal(connect.mock.callCount(), 0)
    assert.equal(configure.mock.callCount(), 0)
  })

  it('uses the injected Clerk middleware', async () => {
    let middlewareCalled = false
    const app = await createTestApp({
      clerkAuthMiddleware: (req, res, next) => {
        middlewareCalled = true
        res.set('x-clerk-middleware', 'injected')
        next()
      },
    })
    const response = await request(app).get('/')

    assert.equal(response.status, 200)
    assert.equal(response.headers['x-clerk-middleware'], 'injected')
    assert.equal(middlewareCalled, true)
  })

  it('uses the injected Sentry error handler', async () => {
    let configuredApp
    const app = await createTestApp({
      setupSentryErrorHandler: (expressApp) => {
        configuredApp = expressApp
        expressApp.use((error, req, res, next) => {
          res.status(500).send('injected error handler')
        })
      },
    })
    const response = await request(app).get('/debug-sentry')

    assert.equal(configuredApp, app)
    assert.equal(response.status, 500)
    assert.equal(response.text, 'injected error handler')
  })
})
