import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test'
import bcrypt from 'bcryptjs'
import { v2 as cloudinary } from 'cloudinary'
import jwt from 'jsonwebtoken'
import request from 'supertest'
import { createApp } from '../app.js'
import Company from '../models/Company.js'
import {
  cleanupTestDatabase,
  clearTestCollections,
  connectTestDatabase,
} from '../test-support/database.js'

const integrationEnabled = process.env.RUN_MONGODB_INTEGRATION_TESTS === '1'
const testJwtSecret = 'test-only-company-auth-flow-secret'
const recruiterPassword = 'test-only-recruiter-password'
const recruiterEmail = 'recruiter@example.test'
const fakeImageUrl = 'https://example.test/cloudinary/company-logo.png'
const temporaryUploadPaths = new Set()
const createWriteStream = fs.createWriteStream.bind(fs)

let app
let originalJwtSecret

const seedRecruiter = async (email = recruiterEmail) => {
  const password = await bcrypt.hash(recruiterPassword, 10)
  return Company.create({
    name: 'Test Recruiter',
    email,
    image: 'https://example.test/company.png',
    password,
  })
}

const trackMulterTemporaryFiles = () => {
  mock.method(fs, 'createWriteStream', (...args) => {
    const [filePath] = args
    if (typeof filePath === 'string' && path.dirname(filePath) === os.tmpdir()) {
      temporaryUploadPaths.add(filePath)
    }

    return createWriteStream(...args)
  })
}

const mockCloudinaryUpload = (upload = async () => ({ secure_url: fakeImageUrl })) => {
  const uploadedPaths = []
  mock.method(cloudinary.uploader, 'upload', async (filePath) => {
    uploadedPaths.push(filePath)
    assert.equal(fs.existsSync(filePath), true)
    return upload(filePath)
  })
  return uploadedPaths
}

const registerRecruiterRequest = () => request(app)
  .post('/api/company/register')
  .field('name', 'New Test Recruiter')
  .field('email', 'new-recruiter@example.test')
  .field('password', recruiterPassword)
  .attach('image', Buffer.from('fake image data'), {
    filename: 'company-logo.png',
    contentType: 'image/png',
  })

describe('Recruiter login and registration API integration', {
  concurrency: false,
  skip: integrationEnabled
    ? false
    : 'Set RUN_MONGODB_INTEGRATION_TESTS=1 and MONGODB_TEST_URI to run MongoDB integration tests',
}, () => {
  before(async () => {
    originalJwtSecret = process.env.JWT_SECRET
    process.env.JWT_SECRET = testJwtSecret

    await connectTestDatabase()

    app = createApp({
      clerkAuthMiddleware: (req, res, next) => next(),
      setupSentryErrorHandler: () => {},
    })
  })

  beforeEach(async () => {
    await clearTestCollections()
  })

  afterEach(async () => {
    mock.restoreAll()
    const paths = [...temporaryUploadPaths]
    temporaryUploadPaths.clear()
    await Promise.all(paths.map((filePath) => rm(filePath, { force: true })))
    for (const filePath of paths) {
      assert.equal(fs.existsSync(filePath), false)
    }
  })

  after(async () => {
    try {
      await cleanupTestDatabase()
    } finally {
      if (originalJwtSecret === undefined) {
        delete process.env.JWT_SECRET
      } else {
        process.env.JWT_SECRET = originalJwtSecret
      }
    }
  })

  it('logs in with valid credentials and returns a valid JWT without a password', async () => {
    const company = await seedRecruiter()

    const response = await request(app)
      .post('/api/company/login')
      .send({ email: recruiterEmail, password: recruiterPassword })

    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(response.body.company._id, company._id.toString())
    assert.equal(response.body.company.email, recruiterEmail)
    assert.equal(Object.hasOwn(response.body, 'password'), false)
    assert.equal(Object.hasOwn(response.body.company, 'password'), false)
    assert.equal(jwt.verify(response.body.token, testJwtSecret).id, company._id.toString())
  })

  it('rejects an incorrect password', async () => {
    await seedRecruiter()

    const response = await request(app)
      .post('/api/company/login')
      .send({ email: recruiterEmail, password: 'incorrect-test-password' })

    assert.equal(response.status, 401)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Invalid email or password',
    })
  })

  it('rejects an unknown email', async () => {
    await seedRecruiter()

    const response = await request(app)
      .post('/api/company/login')
      .send({ email: 'unknown@example.test', password: recruiterPassword })

    assert.equal(response.status, 401)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Invalid email or password',
    })
  })

  it('registers a recruiter, hashes the password, uploads the image, and returns a valid JWT', async () => {
    trackMulterTemporaryFiles()
    const uploadedPaths = mockCloudinaryUpload()

    const response = await registerRecruiterRequest()
    const company = await Company.findOne({ email: 'new-recruiter@example.test' })

    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(response.body.company._id, company._id.toString())
    assert.equal(response.body.company.image, fakeImageUrl)
    assert.equal(Object.hasOwn(response.body, 'password'), false)
    assert.equal(Object.hasOwn(response.body.company, 'password'), false)
    assert.equal(company.password === recruiterPassword, false)
    assert.equal(await bcrypt.compare(recruiterPassword, company.password), true)
    assert.equal(uploadedPaths.length, 1)
    assert.equal(temporaryUploadPaths.has(uploadedPaths[0]), true)
    assert.equal(fs.existsSync(uploadedPaths[0]), false)
    assert.equal(jwt.verify(response.body.token, testJwtSecret).id, company._id.toString())
  })

  it('removes the temporary logo when Cloudinary upload fails', async () => {
    trackMulterTemporaryFiles()
    const uploadedPaths = mockCloudinaryUpload(async () => {
      throw new Error('controlled Cloudinary failure')
    })

    const response = await registerRecruiterRequest()

    assert.equal(response.status, 500)
    assert.equal(response.body.success, false)
    assert.equal(response.body.error, 'controlled Cloudinary failure')
    assert.equal(await Company.findOne({ email: 'new-recruiter@example.test' }), null)
    assert.equal(uploadedPaths.length, 1)
    assert.equal(temporaryUploadPaths.has(uploadedPaths[0]), true)
    assert.equal(fs.existsSync(uploadedPaths[0]), false)
  })

  it('rejects duplicate email registration before uploading the image', async () => {
    await seedRecruiter('new-recruiter@example.test')
    trackMulterTemporaryFiles()
    const uploadedPaths = mockCloudinaryUpload()

    const response = await registerRecruiterRequest()

    assert.equal(response.status, 400)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Company already registered',
    })
    assert.equal(uploadedPaths.length, 0)
    assert.equal(temporaryUploadPaths.size, 1)
    assert.equal(fs.existsSync([...temporaryUploadPaths][0]), false)
  })

  it('rejects registration with missing required fields', async () => {
    const response = await request(app)
      .post('/api/company/register')
      .field('name', 'Incomplete Recruiter')
      .field('email', 'incomplete@example.test')

    assert.equal(response.status, 400)
    assert.deepEqual(response.body, {
      success: false,
      message: 'All fields are required',
    })
    assert.equal(await Company.countDocuments(), 0)
  })
})
