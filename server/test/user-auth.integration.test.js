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
const testUserId = 'clerk_test_candidate_001'
const testUserHeader = 'x-test-clerk-user-id'
const protectedCandidateRoutes = [
  ['GET', '/api/users/user'],
  ['POST', '/api/users/apply'],
  ['GET', '/api/users/applications'],
  ['POST', '/api/users/update-resume'],
]

let app

const seedCandidate = () => User.create({
  _id: testUserId,
  name: 'Test Candidate',
  email: 'candidate@example.test',
  image: 'https://example.test/candidate.png',
  resume: 'https://example.test/old-resume.pdf',
})

const seedCompany = () => Company.create({
  name: 'Test Company',
  email: 'company@example.test',
  image: 'https://example.test/company.png',
  password: 'test-only-password-hash',
})

const seedJob = async (companyId) => Job.create({
  title: 'Test Job',
  description: 'Test job description',
  location: 'Test location',
  category: 'Engineering',
  level: 'Mid',
  salary: 100000,
  date: Date.now(),
  companyId,
})

const syntheticClerkMiddleware = (req, res, next) => {
  const userId = req.get(testUserHeader) || null
  const authObject = { userId, tokenType: 'session_token' }
  const auth = () => authObject
  Object.assign(auth, authObject)
  req.auth = auth
  next()
}

describe('Candidate route authentication integration', {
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

  for (const [method, endpoint] of protectedCandidateRoutes) {
    it(`rejects a missing Clerk identity for ${method} ${endpoint}`, async () => {
      let httpRequest = request(app)[method.toLowerCase()](endpoint)
      if (method === 'POST') {
        httpRequest = httpRequest.send({})
      }

      const response = await httpRequest

      assert.equal(response.status, 401)
      assert.deepEqual(response.body, {
        success: false,
        message: 'Authentication required',
      })
    })
  }

  it('passes the authenticated identity to the candidate profile controller', async () => {
    const candidate = await seedCandidate()

    const response = await request(app)
      .get('/api/users/user')
      .set(testUserHeader, testUserId)

    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(response.body.user._id, candidate._id)
  })

  it('uses the authenticated identity when creating a job application', async () => {
    await seedCandidate()
    const company = await seedCompany()
    const job = await seedJob(company._id)

    const response = await request(app)
      .post('/api/users/apply')
      .set(testUserHeader, testUserId)
      .send({ jobId: job._id.toString() })

    const application = await JobApplication.findOne({ jobId: job._id })
    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(application.userId, testUserId)
  })

  it('passes the authenticated identity to the application listing controller', async () => {
    await seedCandidate()
    const company = await seedCompany()
    const job = await seedJob(company._id)
    const application = await JobApplication.create({
      userId: testUserId,
      companyId: company._id,
      jobId: job._id,
      date: Date.now(),
    })

    const response = await request(app)
      .get('/api/users/applications')
      .set(testUserHeader, testUserId)

    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(response.body.applications.length, 1)
    assert.equal(response.body.applications[0]._id, application._id.toString())
  })

  it('passes the authenticated identity to the resume controller without uploading a file', async () => {
    await seedCandidate()

    const response = await request(app)
      .post('/api/users/update-resume')
      .set(testUserHeader, testUserId)
      .send({})

    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(response.body.resume, 'https://example.test/old-resume.pdf')
  })
})
