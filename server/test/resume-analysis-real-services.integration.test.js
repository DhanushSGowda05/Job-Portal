import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import request from 'supertest'
import { createApp } from '../app.js'
import { createSyntheticPdf } from '../test-support/syntheticPdf.js'
import { extractResumePdf } from '../utils/resumePdfExtractionService.js'
import { buildResumePresenceChecklist } from '../utils/resumePresenceChecklistService.js'
import { FakeRedisClient } from './helpers/fakeRedisClient.js'

const testUserHeader = 'x-test-clerk-user-id'
const testUserId = 'clerk_test_resume_analyzer'

const expectedChecklistLabels = [
  'Standard Section Headings',
  'Contact Information',
  'Keywords & Skills',
  'Quantified Achievements',
  'Action Verbs',
  'Professional Experience',
  'Education Section',
]

const syntheticResumePdf = createSyntheticPdf([{
  lines: [
    'SYNTHETIC_RESUME_MARKER',
    'Email: synthetic.candidate@example.test',
    'Professional Experience',
    'Software Engineer at Example Systems',
    'Developed JavaScript and React applications for 200 customers.',
    'Improved system reliability by 35 percent and led five engineers.',
    'Education',
    'Bachelor of Science in Computer Science',
    'Skills: JavaScript, React, Node.js, AWS.',
  ],
}])

const validAnalysis = {
  documentType: 'resume',
  overallScore: '8/10',
  strengths: ['Clear experience', 'Relevant skills', 'Measurable results'],
  improvements: ['Clarify scope', 'Improve keywords', 'Tighten formatting'],
  keywords: ['Node.js', 'React', 'AWS'],
  summary: 'A focused synthetic engineering resume.',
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

const testClerkMiddleware = (req, res, next) => {
  const userId = req.get(testUserHeader) || null
  const authObject = { userId, tokenType: 'session_token' }
  const auth = () => authObject
  Object.assign(auth, authObject)
  req.auth = auth
  next()
}

const createIntegrationApp = ({
  pdfExtractor = extractResumePdf,
  geminiAnalyzer = async () => validAnalysis,
  checklistBuilder = buildResumePresenceChecklist,
  resumeAnalysisRedisClient = new FakeRedisClient(),
} = {}) => createApp({
  clerkAuthMiddleware: testClerkMiddleware,
  setupSentryErrorHandler: () => {},
  resumeAnalysisPdfExtractor: pdfExtractor,
  resumeAnalysisGeminiAnalyzer: geminiAnalyzer,
  resumeAnalysisChecklistBuilder: checklistBuilder,
  resumeAnalysisRedisClient,
})

const postResume = (app, buffer, { authenticated = true } = {}) => {
  const upload = request(app)
    .post('/api/users/analyze-resume')

  if (authenticated) {
    upload.set(testUserHeader, testUserId)
  }

  return upload.attach('resume', buffer, {
    filename: 'synthetic-resume.pdf',
    contentType: 'application/pdf',
  })
}

const digest = (value) => createHash('sha256').update(value).digest('hex')

describe('Resume Analyser real PDF/checklist route integration', () => {
  it('extracts an in-memory PDF, passes the same text to mocked Gemini and the real checklist, and returns a combined response', async () => {
    let uploadedFile
    let geminiInput
    let checklistInput
    const calls = []

    const app = createIntegrationApp({
      pdfExtractor: async (file) => {
        uploadedFile = file
        return extractResumePdf(file)
      },
      geminiAnalyzer: async (text) => {
        geminiInput = text
        calls.push('gemini')
        return validAnalysis
      },
      checklistBuilder: (text) => {
        checklistInput = text
        calls.push('checklist')
        return buildResumePresenceChecklist(text)
      },
    })

    const response = await postResume(app, syntheticResumePdf)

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
    assert.equal(
      response.body.data.presenceChecklist.every(({ present }) => present),
      true,
    )
    assert.deepEqual(calls, ['gemini', 'checklist'])

    assert.equal(Buffer.isBuffer(uploadedFile.buffer), true)
    assert.equal(uploadedFile.fieldname, 'resume')
    assert.equal(uploadedFile.mimetype, 'application/pdf')
    assert.equal(Object.hasOwn(uploadedFile, 'path'), false)

    assert.equal(typeof geminiInput, 'string')
    assert.equal(typeof checklistInput, 'string')
    assert.ok(geminiInput.length > 100)
    assert.ok(geminiInput.includes('SYNTHETIC_RESUME_MARKER'))
    assert.equal(digest(geminiInput), digest(checklistInput))
    assert.equal(
      JSON.stringify(response.body).includes('SYNTHETIC_RESUME_MARKER'),
      false,
    )
  })

  it('maps invalid PDF signatures through the real extractor without invoking analysis', async () => {
    let geminiCalled = false
    let checklistCalled = false
    const app = createIntegrationApp({
      geminiAnalyzer: async () => {
        geminiCalled = true
        return validAnalysis
      },
      checklistBuilder: (text) => {
        checklistCalled = true
        return buildResumePresenceChecklist(text)
      },
    })

    const response = await postResume(app, Buffer.from('not a PDF'))

    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'INVALID_PDF_SIGNATURE')
    assert.equal('data' in response.body, false)
    assert.equal(geminiCalled, false)
    assert.equal(checklistCalled, false)
  })

  it('maps an empty upload through the real extractor without invoking analysis', async () => {
    let geminiCalled = false
    let checklistCalled = false
    const app = createIntegrationApp({
      geminiAnalyzer: async () => {
        geminiCalled = true
        return validAnalysis
      },
      checklistBuilder: (text) => {
        checklistCalled = true
        return buildResumePresenceChecklist(text)
      },
    })

    const response = await postResume(app, Buffer.alloc(0))

    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'EMPTY_PDF_FILE')
    assert.equal('data' in response.body, false)
    assert.equal(geminiCalled, false)
    assert.equal(checklistCalled, false)
  })

  it('returns a controlled failure when the mocked Gemini analyzer rejects real extracted text', async () => {
    let checklistCalled = false
    const app = createIntegrationApp({
      geminiAnalyzer: async () => {
        throw Object.assign(new Error('Private mocked provider detail'), {
          code: 'GEMINI_UNAVAILABLE',
        })
      },
      checklistBuilder: (text) => {
        checklistCalled = true
        return buildResumePresenceChecklist(text)
      },
    })

    const response = await postResume(app, syntheticResumePdf)

    assert.equal(response.status, 503)
    assert.equal(response.body.code, 'GEMINI_UNAVAILABLE')
    assert.equal('data' in response.body, false)
    assert.equal(checklistCalled, false)
    assert.equal(
      JSON.stringify(response.body).includes('SYNTHETIC_RESUME_MARKER'),
      false,
    )
    assert.equal(
      JSON.stringify(response.body).includes('Private mocked provider detail'),
      false,
    )
  })

  it('returns no partial analysis when checklist generation fails after real extraction', async () => {
    let geminiCalled = false
    const app = createIntegrationApp({
      geminiAnalyzer: async () => {
        geminiCalled = true
        return validAnalysis
      },
      checklistBuilder: () => {
        throw new Error('Private mocked checklist detail')
      },
    })

    const response = await postResume(app, syntheticResumePdf)

    assert.equal(response.status, 500)
    assert.equal(response.body.code, 'CHECKLIST_GENERATION_FAILED')
    assert.equal('data' in response.body, false)
    assert.equal(geminiCalled, true)
    assert.equal(
      JSON.stringify(response.body).includes('SYNTHETIC_RESUME_MARKER'),
      false,
    )
    assert.equal(
      JSON.stringify(response.body).includes('Private mocked checklist detail'),
      false,
    )
  })
})
