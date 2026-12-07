import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import request from 'supertest'
import { createApp } from '../app.js'
import Company from '../models/Company.js'
import Job from '../models/Job.js'
import JobApplication from '../models/jobApplication.js'
import {
  cleanupTestDatabase,
  clearTestCollections,
  connectTestDatabase,
} from '../test-support/database.js'
import generateToken from '../utils/generateToken.js'

const integrationEnabled = process.env.RUN_MONGODB_INTEGRATION_TESTS === '1'
const testJwtSecret = 'test-only-company-auth-secret'
const protectedCompanyRoutes = [
  ['GET', '/api/company/company'],
  ['POST', '/api/company/post-job'],
  ['GET', '/api/company/applicants'],
  ['GET', '/api/company/list-jobs'],
  ['POST', '/api/company/change-status'],
  ['POST', '/api/company/change-visibility'],
]

const createCompany = (suffix) => Company.create({
  name: `Company ${suffix.toUpperCase()}`,
  email: `company-${suffix}@example.test`,
  image: `https://example.test/company-${suffix}.png`,
  password: `test-only-password-hash-${suffix}`,
})

const createJob = (companyId, suffix) => Job.create({
  title: `Test Job ${suffix}`,
  description: 'Test job description',
  location: 'Test location',
  category: 'Engineering',
  level: 'Mid',
  salary: 100000,
  date: Date.now(),
  companyId,
})

const createApplication = (companyId, jobId, status = 'Pending') =>
  JobApplication.create({
    userId: 'test-candidate',
    companyId,
    jobId,
    status,
    date: Date.now(),
  })

let app
let originalJwtSecret

describe('Recruiter authentication API integration', {
  concurrency: false,
  skip: integrationEnabled
    ? false
    : 'Set RUN_MONGODB_INTEGRATION_TESTS=1 to run MongoDB integration tests',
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

  for (const [method, endpoint] of protectedCompanyRoutes) {
    it(`rejects missing company tokens for ${method} ${endpoint}`, async () => {
      let httpRequest = request(app)[method.toLowerCase()](endpoint)
      if (method === 'POST') {
        httpRequest = httpRequest.send({})
      }

      const response = await httpRequest

      assert.equal(response.status, 401)
      assert.deepEqual(response.body, {
        success: false,
        message: 'Not authorized, no token',
      })
    })
  }

  it('rejects a malformed company JWT', async () => {
    const response = await request(app)
      .get('/api/company/company')
      .set('token', 'not-a-jwt')

    assert.equal(response.status, 401)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Not authorized, token failed',
    })
  })

  it('rejects a company JWT signed with a different secret', async () => {
    const token = jwt.sign(
      { id: new mongoose.Types.ObjectId().toString() },
      'different-test-only-secret',
    )
    const response = await request(app)
      .get('/api/company/company')
      .set('token', token)

    assert.equal(response.status, 401)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Not authorized, token failed',
    })
  })

  it('returns the authenticated company without its password', async () => {
    const company = await createCompany('a')
    const response = await request(app)
      .get('/api/company/company')
      .set('token', generateToken(company._id.toString()))

    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(response.body.company._id, company._id.toString())
    assert.equal(response.body.company.email, company.email)
    assert.equal(Object.hasOwn(response.body.company, 'password'), false)
  })

  it('rejects a valid JWT when its company no longer exists', async () => {
    const nonexistentCompanyId = new mongoose.Types.ObjectId().toString()
    const response = await request(app)
      .get('/api/company/company')
      .set('token', generateToken(nonexistentCompanyId))

    assert.equal(response.status, 401)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Not authorized, token failed',
    })
  })

  it('prevents Company A from changing Company B application status', async () => {
    const companyA = await createCompany('a')
    const companyB = await createCompany('b')
    const companyBJob = await createJob(companyB._id, 'b')
    const companyBApplication = await createApplication(
      companyB._id,
      companyBJob._id,
      'Pending',
    )

    const response = await request(app)
      .post('/api/company/change-status')
      .set('token', generateToken(companyA._id.toString()))
      .send({ id: companyBApplication._id.toString(), status: 'Accepted' })

    const unchangedApplication = await JobApplication.findById(companyBApplication._id)
    assert.equal(response.status, 404)
    assert.equal(unchangedApplication.status, 'Pending')
  })

  it('prevents Company A from changing Company B job visibility', async () => {
    const companyA = await createCompany('a')
    const companyB = await createCompany('b')
    const companyBJob = await createJob(companyB._id, 'b')

    const response = await request(app)
      .post('/api/company/change-visibility')
      .set('token', generateToken(companyA._id.toString()))
      .send({ id: companyBJob._id.toString() })

    const unchangedJob = await Job.findById(companyBJob._id)
    assert.equal(response.status, 404)
    assert.equal(unchangedJob.visible, true)
  })

  it('allows Company A to update its own application status', async () => {
    const companyA = await createCompany('a')
    const companyAJob = await createJob(companyA._id, 'a')
    const companyAApplication = await createApplication(companyA._id, companyAJob._id)

    const response = await request(app)
      .post('/api/company/change-status')
      .set('token', generateToken(companyA._id.toString()))
      .send({ id: companyAApplication._id.toString(), status: 'Accepted' })

    const updatedApplication = await JobApplication.findById(companyAApplication._id)
    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(updatedApplication.status, 'Accepted')
  })

  it('allows Company A to change its own job visibility', async () => {
    const companyA = await createCompany('a')
    const companyAJob = await createJob(companyA._id, 'a')

    const response = await request(app)
      .post('/api/company/change-visibility')
      .set('token', generateToken(companyA._id.toString()))
      .send({ id: companyAJob._id.toString() })

    const updatedJob = await Job.findById(companyAJob._id)
    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.equal(updatedJob.visible, false)
  })

  it('rejects an invalid application status without changing the application', async () => {
    const companyA = await createCompany('a')
    const companyAJob = await createJob(companyA._id, 'a')
    const companyAApplication = await createApplication(companyA._id, companyAJob._id)

    const response = await request(app)
      .post('/api/company/change-status')
      .set('token', generateToken(companyA._id.toString()))
      .send({ id: companyAApplication._id.toString(), status: 'InReview' })

    const unchangedApplication = await JobApplication.findById(companyAApplication._id)
    assert.equal(response.status, 400)
    assert.equal(unchangedApplication.status, 'Pending')
  })

  it('rejects invalid application and job IDs', async () => {
    const companyA = await createCompany('a')
    const token = generateToken(companyA._id.toString())

    const applicationResponse = await request(app)
      .post('/api/company/change-status')
      .set('token', token)
      .send({ id: 'invalid-application-id', status: 'Accepted' })
    const jobResponse = await request(app)
      .post('/api/company/change-visibility')
      .set('token', token)
      .send({ id: 'invalid-job-id' })

    assert.equal(applicationResponse.status, 400)
    assert.equal(jobResponse.status, 400)
  })
})
