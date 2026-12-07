import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test'
import { v2 as cloudinary } from 'cloudinary'
import mongoose from 'mongoose'
import request from 'supertest'
import { createApp } from '../app.js'
import Company from '../models/Company.js'
import Job from '../models/Job.js'
import JobApplication from '../models/jobApplication.js'
import User from '../models/User.js'
import {
  cleanupTestDatabase,
  clearTestCollections,
  connectTestDatabase,
} from '../test-support/database.js'

const integrationEnabled = process.env.RUN_MONGODB_INTEGRATION_TESTS === '1'
const userHeader = 'x-test-clerk-user-id'
const candidateAId = 'clerk_test_candidate_a'
const candidateBId = 'clerk_test_candidate_b'
const fakeResumeUrl = 'https://example.test/cloudinary/resume.pdf'
const temporaryUploadPaths = new Set()
const createWriteStream = fs.createWriteStream.bind(fs)

let app

const seedCandidate = (userId, suffix) => User.create({
  _id: userId,
  name: `Candidate ${suffix.toUpperCase()}`,
  email: `candidate-${suffix}@example.test`,
  image: `https://example.test/candidate-${suffix}.png`,
  resume: `https://example.test/old-resume-${suffix}.pdf`,
})

const seedCompany = () => Company.create({
  name: 'Test Company',
  email: 'company@example.test',
  image: 'https://example.test/company.png',
  password: 'test-only-password-hash',
})

const seedJob = (companyId, options = {}) => Job.create({
  title: 'Test Job',
  description: 'Test job description',
  location: 'Test location',
  category: 'Engineering',
  level: 'Mid',
  salary: 100000,
  date: Date.now(),
  visible: options.visible ?? true,
  companyId,
})

const syntheticClerkMiddleware = (req, res, next) => {
  const userId = req.get(userHeader) || null
  const authObject = { userId, tokenType: 'session_token' }
  const auth = () => authObject
  Object.assign(auth, authObject)
  req.auth = auth
  next()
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

const mockCloudinaryUpload = (upload) => {
  mock.method(cloudinary.uploader, 'upload', upload)
}

const attachResume = (httpRequest) => httpRequest.attach(
  'resume',
  Buffer.from('fake resume contents'),
  { filename: 'resume.pdf', contentType: 'application/pdf' },
)

describe('Candidate job application and resume integration', {
  concurrency: false,
  skip: integrationEnabled
    ? false
    : 'Set RUN_MONGODB_INTEGRATION_TESTS=1 and MONGODB_TEST_URI to run MongoDB integration tests',
}, () => {
  before(async () => {
    await connectTestDatabase()
    app = createApp({
      clerkAuthMiddleware: syntheticClerkMiddleware,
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
    await cleanupTestDatabase()
  })

  it('applies to a visible job using the authenticated candidate and stores the correct references and default status', async () => {
    await seedCandidate(candidateAId, 'a')
    await seedCandidate(candidateBId, 'b')
    const company = await seedCompany()
    const job = await seedJob(company._id)

    const response = await request(app)
      .post('/api/users/apply')
      .set(userHeader, candidateAId)
      .send({ jobId: job._id.toString(), userId: candidateBId })

    const application = await JobApplication.findOne({ jobId: job._id })
    assert.equal(response.status, 200)
    assert.deepEqual(response.body, {
      success: true,
      message: 'Job application submitted successfully',
    })
    assert.equal(application.userId, candidateAId)
    assert.equal(application.companyId.toString(), company._id.toString())
    assert.equal(application.jobId.toString(), job._id.toString())
    assert.equal(application.status, 'Pending')
  })

  it('rejects a sequential duplicate application', async () => {
    await seedCandidate(candidateAId, 'a')
    const company = await seedCompany()
    const job = await seedJob(company._id)
    const firstResponse = await request(app)
      .post('/api/users/apply')
      .set(userHeader, candidateAId)
      .send({ jobId: job._id.toString() })

    const duplicateResponse = await request(app)
      .post('/api/users/apply')
      .set(userHeader, candidateAId)
      .send({ jobId: job._id.toString() })

    assert.equal(firstResponse.status, 200)
    assert.equal(duplicateResponse.status, 400)
    assert.deepEqual(duplicateResponse.body, {
      success: false,
      message: 'User has already applied for this job',
    })
    assert.equal(await JobApplication.countDocuments({ jobId: job._id }), 1)
  })

  it('returns 404 when applying to a nonexistent job', async () => {
    await seedCandidate(candidateAId, 'a')

    const response = await request(app)
      .post('/api/users/apply')
      .set(userHeader, candidateAId)
      .send({ jobId: new mongoose.Types.ObjectId().toString() })

    assert.equal(response.status, 404)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Job not found',
    })
    assert.equal(await JobApplication.countDocuments(), 0)
  })

  it('returns 400 for a malformed job ID', async () => {
    const response = await request(app)
      .post('/api/users/apply')
      .set(userHeader, candidateAId)
      .send({ jobId: 'malformed-job-id' })

    assert.equal(response.status, 400)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Invalid job ID',
    })
    assert.equal(await JobApplication.countDocuments(), 0)
  })

  it('rejects hidden jobs without creating an application', async () => {
    await seedCandidate(candidateAId, 'a')
    const company = await seedCompany()
    const hiddenJob = await seedJob(company._id, { visible: false })

    const response = await request(app)
      .post('/api/users/apply')
      .set(userHeader, candidateAId)
      .send({ jobId: hiddenJob._id.toString() })

    assert.equal(response.status, 404)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Job not found',
    })
    assert.equal(await JobApplication.countDocuments({ jobId: hiddenJob._id }), 0)
  })

  it('uploads and saves the deterministic resume URL for the authenticated candidate', async () => {
    await seedCandidate(candidateAId, 'a')
    trackMulterTemporaryFiles()
    const uploadedPaths = []
    mockCloudinaryUpload(async (filePath) => {
      uploadedPaths.push(filePath)
      assert.equal(fs.existsSync(filePath), true)
      return { secure_url: fakeResumeUrl }
    })

    const response = await attachResume(
      request(app)
        .post('/api/users/update-resume')
        .set(userHeader, candidateAId),
    )
    const savedCandidate = await User.findById(candidateAId)

    assert.equal(response.status, 200)
    assert.deepEqual(response.body, {
      success: true,
      message: 'User resume updated successfully',
      resume: fakeResumeUrl,
    })
    assert.equal(savedCandidate.resume, fakeResumeUrl)
    assert.equal(uploadedPaths.length, 1)
    assert.equal(temporaryUploadPaths.has(uploadedPaths[0]), true)
    assert.equal(fs.existsSync(uploadedPaths[0]), false)
  })

  it('returns 500 and preserves the existing resume when Cloudinary upload fails', async () => {
    await seedCandidate(candidateAId, 'a')
    trackMulterTemporaryFiles()
    const uploadedPaths = []
    mockCloudinaryUpload(async (filePath) => {
      uploadedPaths.push(filePath)
      assert.equal(fs.existsSync(filePath), true)
      throw new Error('controlled Cloudinary failure')
    })

    const response = await attachResume(
      request(app)
        .post('/api/users/update-resume')
        .set(userHeader, candidateAId),
    )
    const savedCandidate = await User.findById(candidateAId)

    assert.equal(response.status, 500)
    assert.equal(response.body.success, false)
    assert.equal(response.body.error, 'controlled Cloudinary failure')
    assert.equal(savedCandidate.resume, 'https://example.test/old-resume-a.pdf')
    assert.equal(uploadedPaths.length, 1)
    assert.equal(temporaryUploadPaths.has(uploadedPaths[0]), true)
    assert.equal(fs.existsSync(uploadedPaths[0]), false)
  })

  it('returns 404 without uploading when the authenticated candidate profile is missing', async () => {
    trackMulterTemporaryFiles()
    const uploadedPaths = []
    mockCloudinaryUpload(async (filePath) => {
      uploadedPaths.push(filePath)
      return { secure_url: fakeResumeUrl }
    })

    const response = await attachResume(
      request(app)
        .post('/api/users/update-resume')
        .set(userHeader, candidateAId),
    )

    assert.equal(response.status, 404)
    assert.deepEqual(response.body, {
      success: false,
      message: 'User not found',
    })
    assert.equal(uploadedPaths.length, 0)
    assert.equal(await User.countDocuments(), 0)
    assert.equal(temporaryUploadPaths.size, 1)
    assert.equal(fs.existsSync([...temporaryUploadPaths][0]), false)
  })
})
