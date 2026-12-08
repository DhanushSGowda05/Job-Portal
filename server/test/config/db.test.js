import assert from 'node:assert/strict'
import { it } from 'node:test'
import mongoose from 'mongoose'
import connectDB from '../../config/db.js'

it('uses the original MongoDB URI and explicitly selects the test database', async (t) => {
  const uri = 'mongodb://localhost:27017/test?retryWrites=true&w=majority&appName=job-portal-test'
  const originalUri = process.env.MONGODB_URI
  const connect = t.mock.method(mongoose, 'connect', async () => mongoose)

  process.env.MONGODB_URI = uri

  try {
    await connectDB()

    assert.equal(connect.mock.callCount(), 1)
    assert.equal(connect.mock.calls[0].arguments[0], uri)
    assert.deepEqual(connect.mock.calls[0].arguments[1], { dbName: 'test' })
  } finally {
    if (originalUri === undefined) {
      delete process.env.MONGODB_URI
    } else {
      process.env.MONGODB_URI = originalUri
    }
  }
})
