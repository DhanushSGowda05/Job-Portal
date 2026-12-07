import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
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

let app

const seedCandidate = (userId, suffix) => User.create({
  _id: userId,
  name: `Candidate ${suffix.toUpperCase()}`,
  email: `candidate-${suffix}@example.test`,
  image: `https://example.test/candidate-${suffix}.png`,
})

const seedApplication = async (userId, suffix) => {
  const company = await Company.create({
    name: `Company ${suffix.toUpperCase()}`,
    email: `company-${suffix}@example.test`,
    image: `https://example.test/company-${suffix}.png`,
    password: `test-only-password-${suffix}`,
  })
  const job = await Job.create({
    title: `Job ${suffix.toUpperCase()}`,
    description: 'Test job description',
    location: 'Test location',
    category: 'Engineering',
    level: 'Mid',
    salary: 100000,
    date: Date.now(),
    companyId: company._id,
  })
  const application = await JobApplication.create({
    userId,
    companyId: company._id,
    jobId: job._id,
    date: Date.now(),
  })

  return { company, job, application }
}

const syntheticClerkMiddleware = (req, res, next) => {
  const userId = req.get(userHeader) || null
  const authObject = { userId, tokenType: 'session_token' }
  const auth = () => authObject
  Object.assign(auth, authObject)
  req.auth = auth
  next()
}

describe('Candidate profile and application ownership integration', {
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

  after(async () => {
    await cleanupTestDatabase()
  })

  it('returns the authenticated candidate their own profile', async () => {
    const candidateA = await seedCandidate(candidateAId, 'a')
    await seedCandidate(candidateBId, 'b')

    const response = await request(app)
      .get('/api/users/user')
      .set(userHeader, candidateAId)

    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(response.body.user._id, candidateA._id)
    assert.equal(response.body.user.email, candidateA.email)
  })

  it('does not allow a request-supplied user ID to select another profile', async () => {
    const candidateA = await seedCandidate(candidateAId, 'a')
    const candidateB = await seedCandidate(candidateBId, 'b')

    const response = await request(app)
      .get('/api/users/user')
      .set(userHeader, candidateAId)
      .query({ userId: candidateB._id })

    assert.equal(response.status, 200)
    assert.equal(response.body.user._id, candidateA._id)
    assert.notEqual(response.body.user._id, candidateB._id)
  })

  it('returns 404 when the authenticated candidate has no profile', async () => {
    await seedCandidate(candidateBId, 'b')

    const response = await request(app)
      .get('/api/users/user')
      .set(userHeader, candidateAId)

    assert.equal(response.status, 404)
    assert.deepEqual(response.body, {
      success: false,
      message: 'User not found',
    })
  })

  it('returns only the authenticated candidate applications', async () => {
    await seedCandidate(candidateAId, 'a')
    await seedCandidate(candidateBId, 'b')
    const candidateAApplication = await seedApplication(candidateAId, 'a')
    await seedApplication(candidateBId, 'b')

    const response = await request(app)
      .get('/api/users/applications')
      .set(userHeader, candidateAId)
      .query({ userId: candidateBId })

    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(response.body.applications.length, 1)
    assert.equal(response.body.applications[0]._id, candidateAApplication.application._id.toString())
    assert.equal(response.body.applications[0].userId, candidateAId)
  })

  it('returns the existing 404 response when the candidate has no applications', async () => {
    await seedCandidate(candidateAId, 'a')
    await seedCandidate(candidateBId, 'b')
    await seedApplication(candidateBId, 'b')

    const response = await request(app)
      .get('/api/users/applications')
      .set(userHeader, candidateAId)

    assert.equal(response.status, 404)
    assert.deepEqual(response.body, {
      success: false,
      message: 'No job applications found',
    })
  })

  it('uses the authenticated identity rather than a spoofed user ID when applying', async () => {
    await seedCandidate(candidateAId, 'a')
    await seedCandidate(candidateBId, 'b')
    const company = await Company.create({
      name: 'Spoof Test Company',
      email: 'company-spoof@example.test',
      image: 'https://example.test/company-spoof.png',
      password: 'test-only-password-spoof',
    })
    const job = await Job.create({
      title: 'Spoof Test Job',
      description: 'Test job description',
      location: 'Test location',
      category: 'Engineering',
      level: 'Mid',
      salary: 100000,
      date: Date.now(),
      companyId: company._id,
    })

    const response = await request(app)
      .post('/api/users/apply')
      .set(userHeader, candidateAId)
      .send({ jobId: job._id.toString(), userId: candidateBId })

    const application = await JobApplication.findOne({
      jobId: job._id,
      userId: candidateAId,
    })
    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(application.userId, candidateAId)
    assert.equal(await JobApplication.exists({ jobId: job._id, userId: candidateBId }), null)
  })
})
