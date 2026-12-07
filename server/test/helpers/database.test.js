import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import mongoose from 'mongoose'
import Company from '../../models/Company.js'
import Job from '../../models/Job.js'
import JobApplication from '../../models/jobApplication.js'
import User from '../../models/User.js'
import {
  cleanupTestDatabase,
  clearTestCollections,
  connectTestDatabase,
  validateTestMongoUri,
} from '../../test-support/database.js'

const validTestUri = 'mongodb://localhost:27017/job-portal-test'

const restoreEnvironmentVariable = (name, value) => {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

describe('MongoDB test database helper', () => {
  it('rejects a missing test URI', () => {
    assert.throws(() => validateTestMongoUri(undefined), /MONGODB_TEST_URI is required/)
  })

  it('rejects a malformed URI', () => {
    assert.throws(() => validateTestMongoUri('mongodb://[invalid'), /valid MongoDB URI/)
  })

  it('rejects a non-loopback host', () => {
    assert.throws(
      () => validateTestMongoUri('mongodb://db.example.com:27017/job-portal-test'),
      /localhost or 127\.0\.0\.1/,
    )
  })

  it('rejects a database name other than job-portal-test', () => {
    assert.throws(
      () => validateTestMongoUri('mongodb://localhost:27017/production'),
      /job-portal-test database/,
    )
  })

  it('rejects a URI equal to MONGODB_URI', () => {
    assert.throws(
      () => validateTestMongoUri(validTestUri, validTestUri),
      /distinct, valid test URI/,
    )
  })

  it('accepts a valid localhost test URI', () => {
    assert.equal(validateTestMongoUri(validTestUri), validTestUri)
    assert.equal(
      validateTestMongoUri('mongodb://127.0.0.1:27017/job-portal-test'),
      'mongodb://127.0.0.1:27017/job-portal-test',
    )
  })

  it('connects with MONGODB_TEST_URI using the default Mongoose connection', async (t) => {
    const originalTestUri = process.env.MONGODB_TEST_URI
    const originalProductionUri = process.env.MONGODB_URI
    const connect = t.mock.method(mongoose, 'connect', async () => mongoose)

    process.env.MONGODB_TEST_URI = validTestUri
    process.env.MONGODB_URI = 'mongodb://localhost:27017/production'

    try {
      await connectTestDatabase()
      assert.equal(connect.mock.callCount(), 1)
      assert.equal(connect.mock.calls[0].arguments[0], validTestUri)
    } finally {
      restoreEnvironmentVariable('MONGODB_TEST_URI', originalTestUri)
      restoreEnvironmentVariable('MONGODB_URI', originalProductionUri)
    }
  })

  it('clears only User, Company, Job, and JobApplication collections', async (t) => {
    const calls = []
    const models = [
      ['User', User],
      ['Company', Company],
      ['Job', Job],
      ['JobApplication', JobApplication],
    ]

    for (const [modelName, model] of models) {
      t.mock.method(model, 'deleteMany', async (filter) => {
        calls.push({ modelName, filter })
      })
    }

    await clearTestCollections()

    assert.deepEqual(calls, models.map(([modelName]) => ({ modelName, filter: {} })))
  })

  it('disconnects Mongoose during cleanup', async (t) => {
    const disconnect = t.mock.method(mongoose, 'disconnect', async () => mongoose)

    await cleanupTestDatabase()

    assert.equal(disconnect.mock.callCount(), 1)
  })
})
