import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import request from 'supertest'
import { createApp } from '../app.js'
import companyRoutes from '../routes/companyRoutes.js'
import { createUserRoutes } from '../routes/userRoutes.js'
import diskUpload from '../config/multer.js'
import { resumeAnalysisUpload } from '../config/resumeAnalysisUpload.js'
import { FakeRedisClient } from './helpers/fakeRedisClient.js'

const testUserId = 'clerk_test_resume_analyzer'
const testUserHeader = 'x-test-clerk-user-id'

const syntheticClerkMiddleware = (req, res, next) => {
  const userId = req.get(testUserHeader) || null
  const authObject = { userId, tokenType: 'session_token' }
  const auth = () => authObject
  Object.assign(auth, authObject)
  req.auth = auth
  next()
}

const validAnalysis = {
  documentType: 'resume',
  overallScore: '8/10',
  strengths: ['Clear experience', 'Relevant skills', 'Measurable results'],
  improvements: ['Clarify scope', 'Improve keywords', 'Tighten formatting'],
  keywords: ['Node.js', 'React', 'AWS'],
  summary: 'A focused engineering resume.',
  performanceMetrics: {
    formatting: 8,
    contentQuality: 8,
    keywordUsage: 7,
    atsCompatibility: 8,
    quantifiableAchievements: 7,
  },
  actionItems: ['Add project scale', 'Tailor skills', 'Review older experience'],
  proTips: ['Use consistent tense', 'Prioritize relevance', 'Quantify outcomes'],
}

const expectedChecklistLabels = [
  'Standard Section Headings',
  'Contact Information',
  'Keywords & Skills',
  'Quantified Achievements',
  'Action Verbs',
  'Professional Experience',
  'Education Section',
]

const makeApp = ({
  pdfExtractor = async () => ({
    text: 'Synthetic extracted resume text',
    pages: ['Synthetic extracted resume text'],
    pageCount: 1,
  }),
  geminiAnalyzer = async () => validAnalysis,
  checklistBuilder,
  resumeAnalysisRedisClient = new FakeRedisClient(),
} = {}) => createApp({
  clerkAuthMiddleware: syntheticClerkMiddleware,
  setupSentryErrorHandler: () => {},
  resumeAnalysisPdfExtractor: pdfExtractor,
  resumeAnalysisGeminiAnalyzer: geminiAnalyzer,
  resumeAnalysisChecklistBuilder: checklistBuilder,
  resumeAnalysisRedisClient,
})

const attachResume = (httpRequest, buffer = Buffer.from('%PDF-1.7\nsynthetic resume')) => (
  httpRequest.attach('resume', buffer, {
    filename: 'resume.pdf',
    contentType: 'application/pdf',
  })
)

const makeServiceError = (code, message = 'Synthetic private provider detail') => (
  Object.assign(new Error(message), { code })
)

describe('Resume Analyser API route', () => {
  it('rejects unauthenticated upload with 401 before Multer processing', async (t) => {
    let multerInvoked = false
    t.mock.method(resumeAnalysisUpload, 'single', () => (req, res, next) => {
      multerInvoked = true
      return next()
    })

    const app = makeApp()
    const response = await request(app)
      .post('/api/users/analyze-resume')
      .attach('resume', Buffer.from('%PDF-1.7\nsynthetic resume'), {
        filename: 'resume.pdf',
        contentType: 'application/pdf',
      })

    assert.equal(response.status, 401)
    assert.deepEqual(response.body, {
      success: false,
      message: 'Authentication required',
    })
    assert.equal(multerInvoked, false)
  })

  it('passes an authenticated upload to the mocked extraction and Gemini services', async () => {
    let pdfFile
    let geminiText
    const extractedText = 'PRIVATE_SYNTHETIC_EXTRACTED_RESUME_TEXT'
    const app = makeApp({
      pdfExtractor: async (file) => {
        pdfFile = file
        return {
          text: extractedText,
          pages: [extractedText],
          pageCount: 1,
        }
      },
      geminiAnalyzer: async (text) => {
        geminiText = text
        return validAnalysis
      },
    })

    const response = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )

    assert.equal(response.status, 200)
    assert.equal(response.body.success, true)
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(response.body.data).filter(([key]) => key !== 'presenceChecklist'),
      ),
      validAnalysis,
    )
    assert.deepEqual(
      response.body.data.presenceChecklist.map(({ label }) => label),
      expectedChecklistLabels,
    )
    assert.equal(response.body.data.presenceChecklist.length, 7)
    for (const item of response.body.data.presenceChecklist) {
      assert.deepEqual(Object.keys(item).sort(), ['label', 'present'])
      assert.equal(typeof item.present, 'boolean')
    }
    assert.equal(JSON.stringify(response.body).includes(extractedText), false)
    assert.equal(pdfFile.fieldname, 'resume')
    assert.equal(pdfFile.mimetype, 'application/pdf')
    assert.equal(geminiText, extractedText)
  })

  it('rate limits resume analysis by Clerk user and isolates different users', async () => {
    const app = makeApp()

    for (let requestNumber = 1; requestNumber <= 5; requestNumber += 1) {
      const response = await attachResume(
        request(app)
          .post('/api/users/analyze-resume')
          .set(testUserHeader, testUserId),
      )
      assert.equal(response.status, 200)
    }

    const limitedResponse = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )
    assert.equal(limitedResponse.status, 429)
    assert.equal(limitedResponse.body.code, 'RESUME_ANALYSIS_RATE_LIMITED')
    assert.ok(limitedResponse.headers['retry-after'])

    const otherUserResponse = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, 'clerk_test_other_resume_analyzer'),
    )
    assert.equal(otherUserResponse.status, 200)
  })

  it('shares quota state across independently created app instances', async () => {
    const sharedRedis = new FakeRedisClient()
    const firstApp = makeApp({ resumeAnalysisRedisClient: sharedRedis })
    const secondApp = makeApp({ resumeAnalysisRedisClient: sharedRedis })

    for (let requestNumber = 1; requestNumber <= 5; requestNumber += 1) {
      const app = requestNumber % 2 === 0 ? firstApp : secondApp
      const response = await attachResume(
        request(app)
          .post('/api/users/analyze-resume')
          .set(testUserHeader, testUserId),
      )
      assert.equal(response.status, 200)
    }

    const limitedResponse = await attachResume(
      request(secondApp)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )
    assert.equal(limitedResponse.status, 429)
  })

  it('resets the quota after the configured window expires', async () => {
    let now = 1_000
    const sharedRedis = new FakeRedisClient({ now: () => now })
    const app = makeApp({ resumeAnalysisRedisClient: sharedRedis })

    for (let requestNumber = 1; requestNumber <= 5; requestNumber += 1) {
      const response = await attachResume(
        request(app)
          .post('/api/users/analyze-resume')
          .set(testUserHeader, testUserId),
      )
      assert.equal(response.status, 200)
    }

    const limitedResponse = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )
    assert.equal(limitedResponse.status, 429)

    now += 15 * 60 * 1000 + 1
    const resetResponse = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )
    assert.equal(resetResponse.status, 200)
  })

  it('returns 503 when no Redis client is configured', async () => {
    const app = createApp({
      clerkAuthMiddleware: syntheticClerkMiddleware,
      setupSentryErrorHandler: () => {},
    })
    const response = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )

    assert.equal(response.status, 503)
    assert.equal(response.body.code, 'RATE_LIMIT_SERVICE_UNAVAILABLE')
  })

  it('returns 503 and does not invoke Multer or analysis when Redis fails', async (t) => {
    let multerInvoked = false
    let pdfInvoked = false
    let geminiInvoked = false
    const failingRedis = new FakeRedisClient()
    failingRedis.commandError = new Error('private Redis connection detail')

    t.mock.method(resumeAnalysisUpload, 'single', () => (req, res, next) => {
      multerInvoked = true
      return next()
    })

    const app = makeApp({
      resumeAnalysisRedisClient: failingRedis,
      pdfExtractor: async () => {
        pdfInvoked = true
        return { text: 'synthetic' }
      },
      geminiAnalyzer: async () => {
        geminiInvoked = true
        return validAnalysis
      },
    })
    const response = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )

    assert.equal(response.status, 503)
    assert.deepEqual(response.body, {
      success: false,
      code: 'RATE_LIMIT_SERVICE_UNAVAILABLE',
      message: 'Resume analysis is temporarily unavailable.',
    })
    assert.equal(multerInvoked, false)
    assert.equal(pdfInvoked, false)
    assert.equal(geminiInvoked, false)
  })

  it('returns a controlled failure when checklist generation fails', async () => {
    const extractedText = 'PRIVATE_SYNTHETIC_EXTRACTED_RESUME_TEXT'
    const privateError = 'PRIVATE_CHECKLIST_EXCEPTION_DETAILS'
    let geminiCalled = false
    const app = makeApp({
      pdfExtractor: async () => ({ text: extractedText }),
      geminiAnalyzer: async () => {
        geminiCalled = true
        return validAnalysis
      },
      checklistBuilder: () => {
        throw new Error(privateError)
      },
    })

    const response = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )

    assert.equal(response.status, 500)
    assert.deepEqual(response.body, {
      success: false,
      code: 'CHECKLIST_GENERATION_FAILED',
      message: 'The resume checklist could not be generated.',
    })
    assert.equal(geminiCalled, true)
    assert.equal('data' in response.body, false)
    const serialized = JSON.stringify(response.body)
    assert.equal(serialized.includes(privateError), false)
    assert.equal(serialized.includes(extractedText), false)
  })

  it('returns 400 when an authenticated request has no resume file', async () => {
    const app = makeApp()
    const response = await request(app)
      .post('/api/users/analyze-resume')
      .set(testUserHeader, testUserId)

    assert.equal(response.status, 400)
    assert.deepEqual(response.body, {
      success: false,
      code: 'NO_RESUME_FILE',
      message: 'A resume PDF file is required.',
    })
  })

  it('returns 400 when the multipart request has no file field', async () => {
    const app = makeApp()
    const response = await request(app)
      .post('/api/users/analyze-resume')
      .set(testUserHeader, testUserId)

    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'NO_RESUME_FILE')
  })

  it('returns 413 when the resume exceeds 10 MB', async () => {
    const app = makeApp()
    const response = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
      Buffer.alloc(10 * 1024 * 1024 + 1),
    )

    assert.equal(response.status, 413)
    assert.deepEqual(response.body, {
      success: false,
      code: 'LIMIT_FILE_SIZE',
      message: 'The PDF exceeds the maximum supported file size.',
    })
  })

  it('returns 400 for an unexpected multipart field', async () => {
    const app = makeApp()
    const response = await request(app)
      .post('/api/users/analyze-resume')
      .set(testUserHeader, testUserId)
      .attach('document', Buffer.from('%PDF-1.7\nunexpected'), {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })

    assert.equal(response.status, 400)
    assert.deepEqual(response.body, {
      success: false,
      code: 'LIMIT_UNEXPECTED_FILE',
      message: 'Unexpected multipart field.',
    })
  })

  it('rejects duplicate resume files', async () => {
    const app = makeApp()
    const response = await request(app)
      .post('/api/users/analyze-resume')
      .set(testUserHeader, testUserId)
      .attach('resume', Buffer.from('%PDF-1.7\nfirst'), {
        filename: 'first.pdf',
        contentType: 'application/pdf',
      })
      .attach('resume', Buffer.from('%PDF-1.7\nsecond'), {
        filename: 'second.pdf',
        contentType: 'application/pdf',
      })

    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'LIMIT_FILE_COUNT')
  })

  it('rejects text fields in the resume multipart request', async () => {
    const app = makeApp()
    const response = await request(app)
      .post('/api/users/analyze-resume')
      .set(testUserHeader, testUserId)
      .attach('resume', Buffer.from('%PDF-1.7\nresume'), {
        filename: 'resume.pdf',
        contentType: 'application/pdf',
      })
      .field('unexpected', 'value')

    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'LIMIT_FIELD_COUNT')
  })

  it('returns the controlled invalid-PDF response', async () => {
    const app = makeApp({
      pdfExtractor: async () => {
        throw makeServiceError('INVALID_PDF_SIGNATURE', 'Private parser detail')
      },
    })
    const response = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )

    assert.equal(response.status, 400)
    assert.deepEqual(response.body, {
      success: false,
      code: 'INVALID_PDF_SIGNATURE',
      message: 'The uploaded file is not a valid PDF.',
    })
  })

  it('returns a Gemini error with the correct status and safe response', async () => {
    const app = makeApp({
      geminiAnalyzer: async () => {
        throw makeServiceError('GEMINI_RATE_LIMITED', 'Private quota detail')
      },
    })
    const response = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )

    assert.equal(response.status, 503)
    assert.deepEqual(response.body, {
      success: false,
      code: 'GEMINI_RATE_LIMITED',
      message: 'Resume analysis is temporarily rate limited. Please try again later.',
    })
  })

  it('does not expose sensitive provider or extraction content', async () => {
    const app = makeApp({
      geminiAnalyzer: async () => {
        throw makeServiceError(
          'GEMINI_AUTHENTICATION_FAILED',
          'PRIVATE RESUME API KEY RAW_PROVIDER_RESPONSE',
        )
      },
    })
    const response = await attachResume(
      request(app)
        .post('/api/users/analyze-resume')
        .set(testUserHeader, testUserId),
    )

    const serialized = JSON.stringify(response.body)
    assert.equal(response.status, 502)
    assert.equal(serialized.includes('PRIVATE RESUME'), false)
    assert.equal(serialized.includes('RAW_PROVIDER_RESPONSE'), false)
  })

  it('keeps existing disk upload routes separate from the analyser memory uploader', () => {
    const userRouter = createUserRoutes()
    const companyPaths = companyRoutes.stack
      .filter((layer) => layer.route)
      .map((layer) => layer.route.path)

    assert.equal(companyPaths.includes('/register'), true)

    const findRoute = (router, path) => router.stack.find(
      (layer) => layer.route?.path === path,
    )?.route

    const updateResumeRoute = findRoute(userRouter, '/update-resume')
    const analyzeResumeRoute = findRoute(userRouter, '/analyze-resume')
    const registerRoute = findRoute(companyRoutes, '/register')

    assert.ok(updateResumeRoute)
    assert.ok(analyzeResumeRoute)
    assert.ok(registerRoute)
    assert.ok(updateResumeRoute.stack.length >= 2)
    assert.ok(registerRoute.stack.length >= 2)
    assert.equal(
      diskUpload.storage.constructor.name,
      'DiskStorage',
    )
    assert.equal(
      resumeAnalysisUpload.storage.constructor.name,
      'MemoryStorage',
    )
    assert.equal(
      diskUpload.storage.constructor.name !== resumeAnalysisUpload.storage.constructor.name,
      true,
    )
  })
})
